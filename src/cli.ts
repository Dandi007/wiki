#!/usr/bin/env node
import { closeSync, createReadStream, openSync, readSync } from "node:fs";
import { createInterface } from "node:readline";
import type { ExportEntryRow, ExportFileRow, ExportRow, ExportSnapshotRow } from "@dandi007/vellum";
import { WIKI_NAMESPACE } from "./service.js";
import { openWikiVellum, resolveStorageConfig } from "./storage.js";

function argVal(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

function parseDurationMs(raw: string): number {
  const m = /^(\d+)([dhm])$/.exec(raw.trim());
  if (!m) throw new Error(`Invalid duration '${raw}'; expected <n>d|<n>h|<n>m`);
  const n = Number(m[1]);
  const unit = m[2] as "d" | "h" | "m";
  return n * { d: 86_400_000, h: 3_600_000, m: 60_000 }[unit];
}

function parseLegacyIso(raw: unknown, fallback?: string): string {
  if (raw === null || raw === undefined) {
    if (fallback) return fallback;
    return new Date(0).toISOString();
  }
  if (typeof raw === "string") {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  if (typeof raw === "object" && raw !== null && "$date" in raw) {
    const inner = (raw as { $date: unknown }).$date;
    if (typeof inner === "string" || typeof inner === "number") {
      const ms = new Date(inner).getTime();
      if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    }
    if (typeof inner === "object" && inner !== null && "$numberLong" in inner) {
      const ms = Number((inner as { $numberLong: string }).$numberLong);
      if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    }
  }
  if (fallback) return fallback;
  throw new Error(`Invalid legacy timestamp: ${JSON.stringify(raw)}`);
}

function normalizeEjson(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => normalizeEjson(v));
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 1 && keys[0] === "$date") {
    return parseLegacyIso(obj);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = normalizeEjson(v);
  }
  return out;
}

interface LegacyWikiDoc {
  id?: string;
  _id?: string;
  tenant?: string;
  title: string;
  body: string;
  revision: number;
  tags?: string[];
  status?: string;
  meta?: Record<string, unknown>;
  created_at: unknown;
  updated_at: unknown;
  created_by?: string;
  updated_by?: string;
  deleted_at?: unknown;
  versions?: Array<{
    revision: number;
    body: string;
    created_at?: unknown;
    updated_at?: unknown;
    created_by?: string;
    updated_by?: string;
  }>;
}

interface LegacyRichDoc {
  id?: string;
  _id?: string;
  page_id?: string;
  tenant?: string;
  body: string;
  revision?: number;
  meta?: Record<string, unknown>;
  created_at?: unknown;
  updated_at?: unknown;
  created_by?: string;
  updated_by?: string;
  deleted_at?: unknown;
}

interface LegacyVersionRecord {
  doc_id?: string;
  tenant?: string;
  collection?: string;
  revision?: number;
  actor?: string;
  at?: unknown;
  snapshot?: {
    body?: string;
    created_at?: unknown;
    updated_at?: unknown;
    created_by?: string;
    updated_by?: string;
  };
}

function lineCount(body: string): number {
  return body.length === 0 ? 0 : body.split("\n").length;
}

function normalizeActor(raw: unknown, fallback: string): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(trimmed)) return trimmed;
  }
  return fallback;
}

async function indexRichFile(
  richPath: string,
  filterTenant?: string,
): Promise<{ fd: number; byPageId: Map<string, ByteSlice>; count: number }> {
  const byPageId = new Map<string, ByteSlice>();
  let offset = 0;
  let leftover = Buffer.alloc(0);

  const processLine = (lineBuf: Buffer, lineOffset: number) => {
    const trimmed = lineBuf.toString("utf8").trim();
    if (!trimmed) return;
    const doc = JSON.parse(trimmed) as LegacyRichDoc;
    if (filterTenant && doc.tenant !== filterTenant) return;
    if (doc.deleted_at) return;
    const pageId =
      doc.page_id ??
      (typeof doc.meta?.["page_id"] === "string" ? doc.meta["page_id"] : undefined) ??
      doc.id ??
      doc._id;
    if (pageId && typeof doc.body === "string") {
      byPageId.set(pageId, { offset: lineOffset, length: lineBuf.length });
    }
  };

  for await (const chunk of createReadStream(richPath)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const combined = leftover.length > 0 ? Buffer.concat([leftover, buf]) : buf;
    let start = 0;
    let nlIdx = combined.indexOf(0x0a, start);
    while (nlIdx !== -1) {
      processLine(combined.subarray(start, nlIdx), offset);
      offset += nlIdx - start + 1;
      start = nlIdx + 1;
      nlIdx = combined.indexOf(0x0a, start);
    }
    leftover = start < combined.length ? Buffer.from(combined.subarray(start)) : Buffer.alloc(0);
  }
  if (leftover.length > 0) {
    processLine(leftover, offset);
  }

  return { fd: openSync(richPath, "r"), byPageId, count: byPageId.size };
}

function readIndexedRich(
  richIndex: { fd: number; byPageId: Map<string, ByteSlice> } | undefined,
  pageId: string,
): LegacyRichDoc | undefined {
  if (!richIndex) return undefined;
  const slice = richIndex.byPageId.get(pageId);
  if (!slice) return undefined;
  const buf = Buffer.alloc(slice.length);
  const bytesRead = readSync(richIndex.fd, buf, 0, slice.length, slice.offset);
  if (bytesRead <= 0) return undefined;
  return JSON.parse(buf.subarray(0, bytesRead).toString("utf8").trim()) as LegacyRichDoc;
}

interface ByteSlice {
  offset: number;
  length: number;
}

/**
 * Builds an O(number_of_versions) byte-offset index without retaining snapshot bodies in RAM,
 * keeping RSS bounded even when migrating hundreds of megabytes of historical revisions.
 */
async function indexVersionsFile(
  versionsPath: string,
  filterTenant?: string,
): Promise<{ fd: number; byDocId: Map<string, ByteSlice[]>; count: number }> {
  const byDocId = new Map<string, ByteSlice[]>();
  let count = 0;
  let offset = 0;

  const stream = createReadStream(versionsPath);
  let leftover = Buffer.alloc(0);

  const processLine = (lineBuf: Buffer, lineOffset: number) => {
    const trimmed = lineBuf.toString("utf8").trim();
    if (!trimmed) return;
    const rec = JSON.parse(trimmed) as LegacyVersionRecord;
    if (rec.collection && rec.collection !== "wiki_pages") return;
    if (filterTenant && rec.tenant !== filterTenant) return;
    if (!rec.doc_id) return;
    const list = byDocId.get(rec.doc_id) ?? [];
    list.push({ offset: lineOffset, length: lineBuf.length });
    byDocId.set(rec.doc_id, list);
    count += 1;
  };

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const combined = leftover.length > 0 ? Buffer.concat([leftover, buf]) : buf;
    let start = 0;
    let nlIdx = combined.indexOf(0x0a, start);
    while (nlIdx !== -1) {
      const lineBuf = combined.subarray(start, nlIdx);
      processLine(lineBuf, offset);
      offset += nlIdx - start + 1;
      start = nlIdx + 1;
      nlIdx = combined.indexOf(0x0a, start);
    }
    leftover = start < combined.length ? Buffer.from(combined.subarray(start)) : Buffer.alloc(0);
  }
  if (leftover.length > 0) {
    processLine(leftover, offset);
  }

  return { fd: openSync(versionsPath, "r"), byDocId, count };
}

function readIndexedVersions(fd: number, slices: ByteSlice[] | undefined): LegacyVersionRecord[] {
  if (!slices || slices.length === 0) return [];
  const out: LegacyVersionRecord[] = [];
  for (const s of slices) {
    const buf = Buffer.alloc(s.length);
    const bytesRead = readSync(fd, buf, 0, s.length, s.offset);
    if (bytesRead > 0) {
      out.push(JSON.parse(buf.subarray(0, bytesRead).toString("utf8").trim()) as LegacyVersionRecord);
    }
  }
  return out;
}

async function* readLegacyWikiRows(
  inputPath: string,
  tenant: string,
  opts: {
    filterTenant?: string;
    skipDeleted?: boolean;
    allowEmptyBody?: boolean;
    richIndex?: { fd: number; byPageId: Map<string, ByteSlice> };
    versionsIndex?: { fd: number; byDocId: Map<string, ByteSlice[]> };
  },
): AsyncIterable<ExportRow> {
  const rl = createInterface({ input: createReadStream(inputPath, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const raw = JSON.parse(trimmed) as LegacyWikiDoc;
    if (opts.filterTenant && raw.tenant !== opts.filterTenant) continue;

    const id = String(raw.id ?? raw._id ?? "").trim();
    if (!id) continue;

    const deletedAt = raw.deleted_at ? parseLegacyIso(raw.deleted_at) : null;
    if (opts.skipDeleted && deletedAt !== null) continue;

    const rev = Math.max(1, Number(raw.revision) || 1);
    const createdAt = parseLegacyIso(raw.created_at);
    const updatedAt = parseLegacyIso(raw.updated_at, createdAt);
    const createdBy = normalizeActor(raw.created_by, "migration");
    const updatedBy = normalizeActor(raw.updated_by, createdBy);
    const body = typeof raw.body === "string" ? raw.body : "";
    if (deletedAt === null && body.trim().length === 0 && !opts.allowEmptyBody) {
      throw new Error(`Live legacy wiki page '${id}' has empty body (pass --allow-empty-body to permit)`);
    }

    const snapshotsByRev = new Map<number, ExportSnapshotRow>();

    for (const v of raw.versions ?? []) {
      const vRev = Number(v.revision);
      if (!Number.isInteger(vRev) || vRev < 1 || vRev > rev) continue;
      const vBody = typeof v.body === "string" ? v.body : "";
      snapshotsByRev.set(vRev, {
        revision: vRev,
        body: vBody,
        lines: lineCount(vBody),
        bytes: Buffer.byteLength(vBody, "utf8"),
        createdAt: v.created_at ? parseLegacyIso(v.created_at, createdAt) : createdAt,
        updatedAt: v.updated_at ? parseLegacyIso(v.updated_at, updatedAt) : updatedAt,
        createdBy: normalizeActor(v.created_by, createdBy),
        updatedBy: normalizeActor(v.updated_by, updatedBy),
      });
    }

    if (opts.versionsIndex) {
      for (const vr of readIndexedVersions(opts.versionsIndex.fd, opts.versionsIndex.byDocId.get(id))) {
        const vRev = Number(vr.revision);
        if (!Number.isInteger(vRev) || vRev < 1 || vRev > rev) continue;
        const snap = vr.snapshot ?? {};
        const vBody = typeof snap.body === "string" ? snap.body : "";
        const vUpdated = snap.updated_at ? parseLegacyIso(snap.updated_at, updatedAt) : vr.at ? parseLegacyIso(vr.at, updatedAt) : updatedAt;
        const vCreated = snap.created_at ? parseLegacyIso(snap.created_at, createdAt) : createdAt;
        const vUpdatedBy = normalizeActor(snap.updated_by ?? vr.actor, updatedBy);
        const vCreatedBy = normalizeActor(snap.created_by, createdBy);
        snapshotsByRev.set(vRev, {
          revision: vRev,
          body: vBody,
          lines: lineCount(vBody),
          bytes: Buffer.byteLength(vBody, "utf8"),
          createdAt: vCreated,
          updatedAt: vUpdated,
          createdBy: vCreatedBy,
          updatedBy: vUpdatedBy,
        });
      }
    }

    // Ensure current revision snapshot always exists and matches live body
    snapshotsByRev.set(rev, {
      revision: rev,
      body,
      lines: lineCount(body),
      bytes: Buffer.byteLength(body, "utf8"),
      createdAt,
      updatedAt,
      createdBy,
      updatedBy,
    });

    const files: ExportFileRow[] = [
      {
        filename: "content.md",
        body,
        revision: rev,
        lines: lineCount(body),
        bytes: Buffer.byteLength(body, "utf8"),
        nextSeq: 1,
        deletedAt,
        createdAt,
        updatedAt,
        createdBy,
        updatedBy,
        snapshots: [...snapshotsByRev.values()].sort((a, b) => a.revision - b.revision),
      },
    ];

    const rich = readIndexedRich(opts.richIndex, id);
    if (rich) {
      const rRev = Math.max(1, Number(rich.revision) || 1);
      const rCreated = rich.created_at ? parseLegacyIso(rich.created_at, createdAt) : createdAt;
      const rUpdated = rich.updated_at ? parseLegacyIso(rich.updated_at, updatedAt) : updatedAt;
      const rCreatedBy = normalizeActor(rich.created_by, createdBy);
      const rUpdatedBy = normalizeActor(rich.updated_by, updatedBy);
      files.push({
        filename: "rich.html",
        body: rich.body,
        revision: rRev,
        lines: lineCount(rich.body),
        bytes: Buffer.byteLength(rich.body, "utf8"),
        nextSeq: 1,
        deletedAt,
        createdAt: rCreated,
        updatedAt: rUpdated,
        createdBy: rCreatedBy,
        updatedBy: rUpdatedBy,
        snapshots: [
          {
            revision: rRev,
            body: rich.body,
            lines: lineCount(rich.body),
            bytes: Buffer.byteLength(rich.body, "utf8"),
            createdAt: rCreated,
            updatedAt: rUpdated,
            createdBy: rCreatedBy,
            updatedBy: rUpdatedBy,
          },
        ],
      });
    }

    const normalizedMeta =
      raw.meta && typeof raw.meta === "object" && !Array.isArray(raw.meta)
        ? (normalizeEjson(raw.meta) as Record<string, unknown>)
        : {};
    const title = typeof raw.title === "string" && raw.title.trim().length > 0 ? raw.title : id;

    const row: ExportEntryRow = {
      kind: "entry",
      tenant,
      namespace: WIKI_NAMESPACE,
      id,
      title,
      archived: raw.status === "archived",
      tags: Array.isArray(raw.tags) ? raw.tags.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [],
      meta: normalizedMeta,
      revision: 1,
      deletedAt,
      createdAt,
      updatedAt,
      createdBy,
      updatedBy,
      files,
    };
    yield row;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const sub = args[1];
  const storage = resolveStorageConfig(args);
  const vellum = await openWikiVellum(storage);

  try {
    if (cmd === "token" && sub === "issue") {
      const tenant = argVal(args, "--tenant");
      const actor = argVal(args, "--actor");
      const scope = (argVal(args, "--scope") ?? "write") as "read" | "write";
      const label = argVal(args, "--label") ?? "";
      const ttlRaw = argVal(args, "--ttl");
      const nsRaw = argVal(args, "--namespaces");
      if (!tenant || !actor) throw new Error("--tenant and --actor are required");
      const issued = await vellum.tokens.issue({
        tenant,
        actor,
        scope,
        label,
        ...(nsRaw ? { namespaces: nsRaw.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
        ...(ttlRaw ? { ttlMs: parseDurationMs(ttlRaw) } : {}),
      });
      console.log(JSON.stringify({ ...issued.record, token: issued.token }, null, 2));
      return;
    }

    if (cmd === "token" && sub === "list") {
      const tokens = await vellum.tokens.list({
        tenant: argVal(args, "--tenant"),
        actor: argVal(args, "--actor"),
      });
      console.log(JSON.stringify({ tokens }, null, 2));
      return;
    }

    if (cmd === "token" && sub === "revoke") {
      const id = argVal(args, "--id");
      if (!id) throw new Error("--id is required");
      const res = await vellum.tokens.revoke(id);
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (cmd === "migrate-legacy") {
      const input = argVal(args, "--input");
      const tenant = argVal(args, "--tenant");
      const richPath = argVal(args, "--rich");
      const versionsPath = argVal(args, "--versions");
      const filterTenant = argVal(args, "--filter-tenant");
      const dryRun = args.includes("--dry-run");
      const skipExisting = args.includes("--skip-existing");
      const skipDeleted = args.includes("--skip-deleted");
      const allowEmptyBody = args.includes("--allow-empty-body");
      if (!input || !tenant) throw new Error("--input and --tenant are required");
      const richIndex = richPath ? await indexRichFile(richPath, filterTenant) : undefined;
      const versionsIndex = versionsPath ? await indexVersionsFile(versionsPath, filterTenant) : undefined;
      try {
        const report = await vellum.importRows(
          readLegacyWikiRows(input, tenant, { filterTenant, skipDeleted, allowEmptyBody, richIndex, versionsIndex }),
          { dryRun, skipExisting },
        );
        const digests = dryRun ? null : await vellum.computeDigests({ tenant, namespace: WIKI_NAMESPACE });
        console.log(
          JSON.stringify(
            {
              ...report,
              rich_matched: richIndex?.count ?? 0,
              versions_indexed: versionsIndex?.count ?? 0,
              verified_entries: digests?.entries ?? 0,
              verified_files: digests?.files ?? 0,
              verified_snapshots: digests?.snapshots ?? 0,
            },
            null,
            2,
          ),
        );
      } finally {
        if (richIndex) closeSync(richIndex.fd);
        if (versionsIndex) closeSync(versionsIndex.fd);
      }
      return;
    }

    if (cmd === "rebuild-index") {
      const r = await vellum.rebuildSearchIndex();
      console.log(JSON.stringify({ ok: true, indexed_files: r.indexedFiles }));
      return;
    }

    throw new Error("Usage: wiki-cli <token issue|token list|token revoke|migrate-legacy|rebuild-index> [options]");
  } finally {
    await vellum.close();
  }
}

main().catch((err) => {
  console.error("[wiki-cli] error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
