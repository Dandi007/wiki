import { createReadStream, existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { Hono, type Context as HonoContext } from "hono";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { VellumError, type ActorContext } from "@dandi007/vellum";
import { isPublicPath, resolveRequestActor, type AuthConfig } from "./domain/auth.js";
import { favoritePages, recentPages } from "./domain/recent-pages.js";
import { createWikiMcpServer } from "./mcp.js";
import type { WikiService } from "./service.js";
import { ASSET_VERSION, buildManifest, swSource } from "./web/pwa.js";
import {
  renderIndexPage,
  renderOfflinePage,
  renderReadView,
  renderSearchPage,
  renderShell,
  renderSourceView,
} from "./web/views.js";

interface AppEnv {
  Variables: {
    actor: ActorContext;
    authVia: "bearer" | "gate" | "local";
    gateUserId?: string;
  };
  Bindings: {
    incoming?: IncomingMessage;
    outgoing?: ServerResponse;
  };
}

const STATIC_FILES: Record<string, string> = {
  "reading-fonts.css": "text/css; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
  "mermaid-init.js": "text/javascript; charset=utf-8",
  "interactive.js": "text/javascript; charset=utf-8",
  "pwa.js": "text/javascript; charset=utf-8",
  "reading.js": "text/javascript; charset=utf-8",
  "lightbox.js": "text/javascript; charset=utf-8",
  "ui.js": "text/javascript; charset=utf-8",
};

const ICONS: Record<string, string> = {
  "icon-192.png": "../static/icons/icon-192.png",
  "icon-512.png": "../static/icons/icon-512.png",
  "apple-touch-icon.png": "../static/icons/apple-touch-icon.png",
};

const KATEX_FONT_RE = /^KaTeX_[A-Za-z0-9-]+\.(woff2|woff|ttf)$/;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function originOf(c: HonoContext<AppEnv>): string | null {
  const u = new URL(c.req.url);
  const host = c.req.header("host") ?? u.host;
  if (!host) return null;
  const proto = c.req.header("x-forwarded-proto") ?? u.protocol.replace(":", "");
  return `${proto}://${host}`;
}

export function readPageCsp(origin: string | null): string {
  const self = origin ? ` ${origin}` : "";
  return [
    `default-src 'self'${self}`,
    `script-src 'self' 'unsafe-inline'${self}`,
    `style-src 'self' 'unsafe-inline'${self}`,
    "img-src 'self' data: blob: https:",
    "media-src 'self' https:",
    `font-src 'self'${self}`,
    `connect-src 'self'${self}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

function streamLocalFile(url: URL, contentType: string, cacheControl: string): Response | null {
  const filePath = fileURLToPath(url);
  if (!existsSync(filePath)) return null;
  const webStream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
  return new Response(webStream, {
    status: 200,
    headers: { "content-type": contentType, "cache-control": cacheControl },
  });
}

function httpStatusForError(err: unknown): 400 | 401 | 403 | 404 | 409 | 500 {
  if (err instanceof VellumError) {
    switch (err.code) {
      case "INVALID_INPUT":
      case "EDIT_NOT_FOUND":
      case "EDIT_AMBIGUOUS":
        return 400;
      case "UNAUTHORIZED":
      case "TOKEN_EXPIRED":
        return 401;
      case "FORBIDDEN":
        return 403;
      case "NOT_FOUND":
        return 404;
      case "REVISION_CONFLICT":
      case "TITLE_CONFLICT":
        return 409;
    }
  }
  return 500;
}

export function createWikiApp(service: WikiService, authConfig: AuthConfig) {
  const app = new Hono<AppEnv>();
  const startedAt = Date.now();
  let requestsTotal = 0;

  // Metrics & Auth middleware
  app.use("*", async (c, next) => {
    requestsTotal += 1;
    const pathname = new URL(c.req.url).pathname;
    const remoteAddr = c.env?.incoming?.socket?.remoteAddress ?? null;

    const resolved = await resolveRequestActor(service.vellum, authConfig, {
      authorization: c.req.header("authorization") ?? null,
      gateUid: c.req.header("x-auth-user-id") ?? null,
      gateSig: c.req.header("x-auth-sig") ?? null,
      remoteAddr,
    });

    if (resolved.ok) {
      c.set("actor", resolved.actor);
      c.set("authVia", resolved.via);
      if (resolved.gateUserId) c.set("gateUserId", resolved.gateUserId);
      await next();
      return;
    }

    if (isPublicPath(pathname)) {
      await next();
      return;
    }

    return c.json({ ok: false, error: { code: resolved.code, message: resolved.message } }, resolved.status);
  });

  // Health & metrics
  app.get("/healthz", (c) =>
    c.json({ ok: true, status: "healthy", driver: service.vellum.driver, assets: ASSET_VERSION }),
  );
  app.get("/api/v1/health", async (c) => {
    const actor = c.get("actor");
    if (!actor) return c.json({ ok: true, data: { status: "ok" } });
    const graph = await service.getTenantGraph(actor);
    return c.json({
      ok: true,
      data: { status: "ok", driver: service.vellum.driver, tenant: actor.tenant, ...graph.stats(), assets: ASSET_VERSION },
    });
  });
  app.get("/metrics", (c) => {
    const upSeconds = Math.floor((Date.now() - startedAt) / 1000);
    return c.text(
      `# TYPE wiki_up gauge\nwiki_up 1\n# TYPE wiki_uptime_seconds gauge\nwiki_uptime_seconds ${upSeconds}\n# TYPE wiki_requests_total counter\nwiki_requests_total ${requestsTotal}\n`,
      200,
      { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
    );
  });

  // REST /v1/ops/wiki.<op> (ingestion & batch curation compatibility, strictly tenant-scoped)
  app.post("/v1/ops/:op", async (c) => {
    const actor = c.get("actor");
    const op = c.req.param("op");
    const args = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      switch (op) {
        case "wiki.list": {
          const filterObj = (args["filter"] && typeof args["filter"] === "object" ? args["filter"] : {}) as Record<
            string,
            unknown
          >;
          const res = await service.listPages(actor, {
            status: args["status"] as "active" | "archived" | undefined,
            tag: args["tag"] as string | undefined,
            type: (args["type"] ?? filterObj["type"]) as string | undefined,
            source: (args["source"] ?? filterObj["source"]) as string | undefined,
            limit: args["limit"] as number | undefined,
            cursor: args["cursor"] as string | undefined,
          });
          return c.json({ ok: true, data: res });
        }
        case "wiki.get": {
          const found = await service.getPage(
            actor,
            { id: args["id"] as string | undefined, title: args["title"] as string | undefined },
            {
              start_line: args["start_line"] as number | undefined,
              end_line: args["end_line"] as number | undefined,
              at_revision: args["at_revision"] as number | undefined,
              full: args["start_line"] === undefined && args["end_line"] === undefined,
            },
          );
          if (!found) {
            return c.json({ ok: false, error: { code: "NOT_FOUND", message: "Wiki page not found" } }, 404);
          }
          const p = found.page;
          return c.json({
            ok: true,
            data: {
              id: p.id,
              revision: p.bodyRevision,
              meta_revision: p.metaRevision,
              title: p.title,
              status: p.archived ? "archived" : "active",
              tags: p.tags,
              meta: {
                ...(p.summary ? { summary: p.summary } : {}),
                type: p.type,
                ...(p.sources.length ? { sources: p.sources } : {}),
                ...(p.collections.length ? { collections: p.collections } : {}),
              },
              body: p.body,
              body_total_chars: p.body.length,
              body_offset: 0,
              next_offset: null,
              created_at: p.created,
              updated_at: p.updated,
              created_by: p.createdBy,
              updated_by: p.updatedBy,
            },
          });
        }
        case "wiki.search": {
          const r = await service.searchPages(actor, {
            query: String(args["q"] ?? args["query"] ?? ""),
            include_archived: Boolean(args["include_archived"]),
            tag: args["tag"] as string | undefined,
            type: args["type"] as string | undefined,
            limit: args["limit"] as number | undefined,
          });
          return c.json({
            ok: true,
            data: {
              mode: r.mode,
              degraded: r.degraded,
              degraded_reason: r.degradedReason,
              query: String(args["q"] ?? args["query"] ?? ""),
              total: r.items.length,
              items: r.items.map((h) => ({
                id: h.entryId,
                title: h.title,
                line: h.line,
                snippet: h.snippet,
                score: h.score,
              })),
            },
          });
        }
        case "wiki.create": {
          const r = await service.createPage(actor, {
            id: args["id"] as string | undefined,
            title: String(args["title"] ?? ""),
            body: String(args["body"] ?? ""),
            summary: args["summary"] as string | undefined,
            type: args["type"] as string | undefined,
            tags: args["tags"] as string[] | undefined,
            sources: args["sources"] as string[] | undefined,
            collections: args["collections"] as string[] | undefined,
            request_id: args["request_id"] as string | undefined,
          });
          return c.json({ ok: true, data: r });
        }
        case "wiki.update": {
          const r = await service.updatePage(actor, String(args["id"] ?? ""), {
            expected_revision: args["expected_revision"] as number | undefined,
            expected_meta_revision: args["expected_meta_revision"] as number | undefined,
            expected_body_revision: args["expected_body_revision"] as number | undefined,
            title: args["title"] as string | undefined,
            body: args["body"] as string | undefined,
            edits: args["edits"] as Array<{ old: string; new: string }> | undefined,
            summary: args["summary"] as string | null | undefined,
            type: args["type"] as string | null | undefined,
            tags: args["tags"] as string[] | undefined,
            sources: args["sources"] as string[] | null | undefined,
            collections: args["collections"] as string[] | null | undefined,
            status: args["status"] as "active" | "archived" | undefined,
            maintenance: args["maintenance"] as boolean | undefined,
          });
          return c.json({ ok: true, data: r });
        }
        case "wiki.delete": {
          await service.deletePage(actor, String(args["id"] ?? ""), Number(args["expected_revision"]));
          return c.json({ ok: true, data: { id: String(args["id"] ?? ""), deleted: true } });
        }
        case "wiki.versions": {
          const items = await service.listVersions(actor, String(args["id"] ?? ""));
          return c.json({ ok: true, data: { items } });
        }
        case "wiki.operation": {
          const r = await service.checkOperation(actor, String(args["request_id"] ?? ""));
          return c.json({ ok: true, data: r });
        }
        default:
          return c.json({ ok: false, error: { code: "UNKNOWN_OP", message: `Unknown op '${op}'` } }, 404);
      }
    } catch (err) {
      const status = httpStatusForError(err);
      const payload =
        err instanceof VellumError
          ? err.toPayload()
          : { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) };
      return c.json({ ok: false, error: payload }, status);
    }
  });

  // Strictly tenant-scoped true streaming NDJSON dump (O(1) memory per page)
  app.get("/v1/dump/wiki_pages", (c) => {
    const actor = c.get("actor");
    const encoder = new TextEncoder();
    const iterator = service.dumpTenantPages(actor)[Symbol.asyncIterator]();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await iterator.next();
          if (next.done) {
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
        } catch (err) {
          controller.error(err);
        }
      },
      async cancel() {
        await iterator.return?.();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  });

  // Same-origin / Fetch-Metadata CSRF guard for cookie/gate/local mutating Web API routes.
  // Bearer-authenticated programmatic clients are inherently exempt from browser cookie CSRF.
  function checkSameOriginCsrf(c: {
    get(key: "authVia"): "bearer" | "gate" | "local";
    req: { header(name: string): string | undefined };
  }): string | null {
    if (c.get("authVia") === "bearer") return null;
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    if (!contentType.includes("application/json")) {
      return "CSRF check failed: expected application/json content-type";
    }
    const fetchSite = (c.req.header("sec-fetch-site") ?? "").toLowerCase();
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return `CSRF check failed: disallowed Sec-Fetch-Site '${fetchSite}'`;
    }
    const expectedHost = (c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "").split(",")[0]!.trim().toLowerCase();
    const origin = c.req.header("origin");
    const referer = c.req.header("referer");
    if (origin) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (!expectedHost || originHost !== expectedHost) {
          return "CSRF check failed: Origin host mismatch";
        }
      } catch {
        return "CSRF check failed: invalid Origin header";
      }
    } else if (referer) {
      try {
        const refHost = new URL(referer).host.toLowerCase();
        if (!expectedHost || refHost !== expectedHost) {
          return "CSRF check failed: Referer host mismatch";
        }
      } catch {
        return "CSRF check failed: invalid Referer header";
      }
    }
    return null;
  }

  // Reading progress & whoami APIs (per-tenant + per-actor)
  app.get("/api/v1/state", async (c) => {
    const actor = c.get("actor");
    const st = await service.getUiState(actor);
    const graph = await service.getTenantGraph(actor);
    const page = st.lastPage ? graph.get(st.lastPage.pageId) : null;
    return c.json({
      ok: true,
      data: {
        lastPage:
          page && st.lastPage ? { id: page.id, title: page.title, ratio: st.lastPage.ratio, at: st.lastPage.at } : null,
      },
    });
  });

  app.post("/api/v1/state/position", async (c) => {
    const csrfErr = checkSameOriginCsrf(c);
    if (csrfErr) return c.json({ ok: false, error: csrfErr }, 403);
    const actor = c.get("actor");
    const body = (await c.req.json().catch(() => ({}))) as { page_id?: string; ratio?: number };
    try {
      await service.setReadingPosition(actor, String(body.page_id ?? ""), Number(body.ratio ?? 0));
      return c.json({ ok: true, data: null });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, httpStatusForError(err));
    }
  });

  app.get("/api/v1/whoami", async (c) => {
    const actor = c.get("actor");
    const st = await service.getUiState(actor);
    return c.json({
      ok: true,
      data: {
        actor,
        via: c.get("authVia"),
        gateUserId: c.get("gateUserId") ?? null,
        lastPage: st.lastPage,
        assetVersion: ASSET_VERSION,
        serverTime: new Date().toISOString(),
      },
    });
  });

  app.post("/api/v1/pages/:id/favorite", async (c) => {
    const csrfErr = checkSameOriginCsrf(c);
    if (csrfErr) return c.json({ ok: false, error: csrfErr }, 403);
    const actor = c.get("actor");
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { favorite?: boolean };
    try {
      const r = await service.toggleFavorite(actor, id, body.favorite === true);
      return c.json({ ok: true, data: { favorite: r.favorite } });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, httpStatusForError(err));
    }
  });

  // Static & vendor assets
  app.get("/static/:name", (c) => {
    const name = c.req.param("name");
    const type = STATIC_FILES[name];
    if (!type) return c.notFound();
    return streamLocalFile(new URL(`../static/${name}`, import.meta.url), type, "public, max-age=300") ?? c.notFound();
  });

  app.get("/static/fonts/:name", (c) => {
    const name = c.req.param("name");
    if (!/^noto-serif-sc-400-\d+\.woff2$/.test(name)) return c.notFound();
    return (
      streamLocalFile(new URL(`../static/fonts/${name}`, import.meta.url), "font/woff2", "public, max-age=86400") ??
      c.notFound()
    );
  });

  app.get("/static/icons/:name", (c) => {
    const rel = ICONS[c.req.param("name")];
    if (!rel) return c.notFound();
    return streamLocalFile(new URL(rel, import.meta.url), "image/png", "public, max-age=604800, immutable") ?? c.notFound();
  });

  app.get("/static/vendor/mermaid.min.js", (c) => {
    return (
      streamLocalFile(
        new URL("../node_modules/mermaid/dist/mermaid.min.js", import.meta.url),
        "text/javascript; charset=utf-8",
        "public, max-age=604800",
      ) ?? c.notFound()
    );
  });

  app.get("/static/vendor/katex.min.css", (c) => {
    return (
      streamLocalFile(
        new URL("../node_modules/katex/dist/katex.min.css", import.meta.url),
        "text/css; charset=utf-8",
        "public, max-age=604800",
      ) ?? c.notFound()
    );
  });

  app.get("/static/vendor/fonts/:name", (c) => {
    const name = c.req.param("name");
    if (!KATEX_FONT_RE.test(name)) return c.text("Unknown font", 404);
    const ct = name.endsWith(".woff2") ? "font/woff2" : name.endsWith(".woff") ? "font/woff" : "font/ttf";
    return (
      streamLocalFile(
        new URL(`../node_modules/katex/dist/fonts/${name}`, import.meta.url),
        ct,
        "public, max-age=31536000, immutable",
      ) ?? c.notFound()
    );
  });

  // PWA
  app.get("/manifest.webmanifest", (c) =>
    c.json(buildManifest(), 200, {
      "content-type": "application/manifest+json; charset=utf-8",
      "cache-control": "public, max-age=300",
    }),
  );
  app.get("/sw.js", (c) =>
    c.body(swSource(), 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
      "service-worker-allowed": "/",
    }),
  );
  app.get("/offline", (c) => c.html(renderOfflinePage()));

  // Multi-tenant Web Reader pages
  app.get("/", async (c) => {
    const actor = c.get("actor");
    const graph = await service.getTenantGraph(actor);
    const allPages = graph.all();
    const recent = recentPages(allPages, 60);
    const st = await service.getUiState(actor);
    const page = st.lastPage ? graph.get(st.lastPage.pageId) : null;
    const resume = page && st.lastPage ? { id: page.id, title: page.title, ratio: st.lastPage.ratio, at: st.lastPage.at } : null;
    return c.html(renderIndexPage(recent, graph.stats(), resume, favoritePages(allPages)));
  });

  app.get("/search", async (c) => {
    const actor = c.get("actor");
    const q = (c.req.query("q") ?? "").trim();
    let quick = null;
    if (q) {
      const r = await service.searchPages(actor, { query: q, limit: 50 });
      const graph = await service.getTenantGraph(actor);
      quick = {
        mode: r.mode,
        degraded: r.degraded,
        degradedReason: r.degradedReason,
        total: r.items.length,
        items: r.items.map((h) => ({
          id: h.entryId,
          title: h.title,
          summary: graph.get(h.entryId)?.summary ?? "",
          snippet: h.snippet,
        })),
      };
    }
    return c.html(renderSearchPage({ q, quick }));
  });

  app.post("/search", async (c) => {
    const form = await c.req.formData();
    const q = String(form.get("q") ?? "").trim();
    return c.redirect(q === "" ? "/search" : `/search?q=${encodeURIComponent(q)}`, 302);
  });

  app.get("/w/:id/export.md", async (c) => {
    const actor = c.get("actor");
    const graph = await service.getTenantGraph(actor);
    const p = graph.get(c.req.param("id"));
    if (!p) return c.text("Page not found", 404);
    return c.body(p.raw, 200, {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": "attachment; filename=wiki.md",
      "cache-control": "no-store",
    });
  });

  app.get("/w/:id", async (c) => {
    const actor = c.get("actor");
    const id = c.req.param("id");
    const graph = await service.getTenantGraph(actor);
    const page = graph.get(id);
    if (!page) {
      return c.html(renderShell("未找到", `<p>没有 id 为 <code>${escapeHtml(id)}</code> 的页面。</p>`), 404);
    }
    const view = c.req.query("view") ?? "read";
    const html = view === "src" ? renderSourceView(page) : renderReadView(page, graph);
    return c.body(html, 200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": readPageCsp(originOf(c)),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    });
  });

  app.get("/p/:title", async (c) => {
    const actor = c.get("actor");
    const graph = await service.getTenantGraph(actor);
    const page = graph.getByTitle(decodeURIComponent(c.req.param("title")));
    if (!page) return c.notFound();
    return c.redirect(`/w/${page.id}`, 302);
  });

  return app;
}

/** Handle Streamable HTTP MCP directly on Node HTTP req/res before Hono so SDK owns streaming response cleanly. */
export async function handleMcpHttpRequest(
  service: WikiService,
  authConfig: AuthConfig,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const auth = await resolveRequestActor(service.vellum, authConfig, {
    authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : null,
    gateUid: typeof req.headers["x-auth-user-id"] === "string" ? req.headers["x-auth-user-id"] : null,
    gateSig: typeof req.headers["x-auth-sig"] === "string" ? req.headers["x-auth-sig"] : null,
    remoteAddr: req.socket.remoteAddress ?? null,
  });

  if (!auth.ok) {
    res.writeHead(auth.status, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: { code: auth.code, message: auth.message } }));
    return;
  }

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const mcpServer = createWikiMcpServer(service, auth.actor);
  await mcpServer.connect(transport);
  try {
    await transport.handleRequest(req, res);
  } finally {
    await mcpServer.close().catch(() => {});
  }
}
