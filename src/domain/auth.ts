import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActorContext, Vellum } from "@dandi007/vellum";

export const SKEW_SECONDS = 300;
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface AuthConfig {
  mode: "gate" | "local";
  gateApp: string;
  gateInjectKey: string;
  tenantMap: Record<string, string>;
  allowUnmappedGateUsers: boolean;
  defaultTenant: string;
}

export function parseTenantMap(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === "") return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("WIKI_TENANT_MAP must be a JSON object mapping gate user IDs to tenant names");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v !== "string" || !TENANT_RE.test(v)) {
      throw new Error(`Invalid tenant '${String(v)}' in WIKI_TENANT_MAP for user '${k}'`);
    }
    out[k] = v;
  }
  return out;
}

export function verifyGateSignature(
  uid: string,
  app: string,
  sig: string,
  key: string,
  nowSeconds: number,
  skewSeconds = SKEW_SECONDS,
): boolean {
  if (!key || !uid || !sig) return false;
  const dotIdx = sig.indexOf(".");
  if (dotIdx <= 0) return false;
  const tsStr = sig.slice(0, dotIdx);
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > skewSeconds) return false;
  const expected = `${tsStr}.${createHmac("sha256", key).update(`${uid}|${app}|${tsStr}`).digest("hex")}`;
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isLoopback(addr: string | null | undefined): boolean {
  if (!addr) return false;
  const a = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  return a === "127.0.0.1" || a === "::1" || a.startsWith("127.");
}

export function extractBearerToken(authorization: string | null | undefined): string | null {
  if (!authorization) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return m ? m[1]! : null;
}

export type AuthResolution =
  | { ok: true; actor: ActorContext; via: "bearer" | "gate" | "local"; gateUserId?: string }
  | { ok: false; status: 401 | 403; code: string; message: string };

export async function resolveRequestActor(
  vellum: Vellum,
  config: AuthConfig,
  req: {
    authorization: string | null;
    gateUid: string | null;
    gateSig: string | null;
    remoteAddr: string | null;
    nowSeconds?: number;
  },
): Promise<AuthResolution> {
  // 1. Explicit Bearer token ALWAYS takes precedence; invalid token never falls back
  if (req.authorization !== null) {
    const token = extractBearerToken(req.authorization);
    if (!token) {
      return { ok: false, status: 401, code: "UNAUTHORIZED", message: "Malformed Authorization header" };
    }
    try {
      const actor = await vellum.tokens.resolve(token);
      if (actor.namespaces && !actor.namespaces.includes("wiki")) {
        return { ok: false, status: 403, code: "FORBIDDEN", message: "Token is not authorized for wiki namespace" };
      }
      return { ok: true, actor, via: "bearer" };
    } catch (err) {
      const code = typeof err === "object" && err && "code" in err ? String((err as { code: string }).code) : "UNAUTHORIZED";
      const message = err instanceof Error ? err.message : "Invalid token";
      return { ok: false, status: 401, code, message };
    }
  }

  // 2. Signed reverse-proxy identity headers (X-Auth-User-Id + X-Auth-Sig)
  if (req.gateUid || req.gateSig) {
    const now = req.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!req.gateUid || !req.gateSig || !verifyGateSignature(req.gateUid, config.gateApp, req.gateSig, config.gateInjectKey, now)) {
      return { ok: false, status: 401, code: "UNAUTHORIZED", message: "Invalid gateway identity signature" };
    }
    let tenant = config.tenantMap[req.gateUid];
    if (!tenant && config.allowUnmappedGateUsers) {
      const normalized = req.gateUid.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      if (TENANT_RE.test(normalized)) {
        tenant = normalized;
      }
    }
    if (!tenant) {
      return { ok: false, status: 403, code: "FORBIDDEN", message: "Account is not mapped to any Wiki tenant" };
    }
    return {
      ok: true,
      actor: { tenant, actor: `human:${req.gateUid}`, scope: "write", namespaces: ["wiki", "wiki-ui"] },
      via: "gate",
      gateUserId: req.gateUid,
    };
  }

  // 3. Local single-user mode (loopback only)
  if (config.mode === "local") {
    return {
      ok: true,
      actor: { tenant: config.defaultTenant, actor: "local:user", scope: "write", namespaces: ["wiki", "wiki-ui"] },
      via: "local",
    };
  }

  return { ok: false, status: 401, code: "UNAUTHORIZED", message: "Authentication required" };
}

const PUBLIC_PATHS = new Set(["/healthz", "/api/v1/health", "/metrics"]);
const PUBLIC_PREFIXES = ["/static/vendor/"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}
