#!/usr/bin/env node
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseTenantMap, type AuthConfig } from "./domain/auth.js";
import { createWikiMcpServer } from "./mcp.js";
import { createWikiApp, handleMcpHttpRequest } from "./server.js";
import { WIKI_NAMESPACE, WIKI_UI_NAMESPACE, WikiService } from "./service.js";
import { openWikiVellum, resolveStorageConfig } from "./storage.js";

function argVal(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const isStdio = args.includes("--stdio");
  const storage = resolveStorageConfig(args);
  const vellum = await openWikiVellum(storage);
  const service = new WikiService(vellum);

  if (isStdio) {
    const actor = {
      tenant: argVal(args, "--tenant") ?? process.env["WIKI_DEFAULT_TENANT"] ?? "local",
      actor: argVal(args, "--actor") ?? process.env["WIKI_ACTOR"] ?? "local:stdio",
      scope: "write" as const,
      namespaces: [WIKI_NAMESPACE, WIKI_UI_NAMESPACE],
    };
    const mcpServer = createWikiMcpServer(service, actor);
    const transport = new StdioServerTransport();
    await mcpServer.connect(transport);
    const shutdown = () => {
      void mcpServer.close().finally(() => void vellum.close().finally(() => process.exit(0)));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  const authMode = (process.env["WIKI_AUTH_MODE"] ?? "gate").toLowerCase() === "local" ? "local" : "gate";
  const defaultHost = authMode === "local" ? "127.0.0.1" : "0.0.0.0";
  const host = argVal(args, "--host") ?? process.env["WIKI_HOST"] ?? defaultHost;
  const port = Number(argVal(args, "--port") ?? process.env["WIKI_PORT"] ?? 8113);

  const isLoopbackHost = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (authMode === "local" && !isLoopbackHost && process.env["WIKI_ALLOW_INSECURE_LOCAL_BIND"] !== "1") {
    throw new Error(
      `Refusing to bind unauthenticated local mode to non-loopback host '${host}'. ` +
        `Use loopback, switch to WIKI_AUTH_MODE=gate, or set WIKI_ALLOW_INSECURE_LOCAL_BIND=1.`,
    );
  }

  const authConfig: AuthConfig = {
    mode: authMode,
    gateApp: process.env["WIKI_GATE_APP"] ?? "wiki",
    gateInjectKey: process.env["GATE_INJECT_KEY"] ?? "",
    tenantMap: parseTenantMap(process.env["WIKI_TENANT_MAP"]),
    allowUnmappedGateUsers: process.env["WIKI_ALLOW_UNMAPPED_GATE_USERS"] === "1",
    defaultTenant: process.env["WIKI_DEFAULT_TENANT"] ?? "local",
  };

  const app = createWikiApp(service, authConfig);
  const honoListener = getRequestListener(app.fetch);

  const server = createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?", 1)[0];
    if (urlPath === "/mcp") {
      void handleMcpHttpRequest(service, authConfig, req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: String(err) } }));
        }
      });
      return;
    }
    void honoListener(req, res);
  });

  server.listen(port, host, () => {
    console.log(`[wiki] listening on http://${host}:${port} (driver=${vellum.driver}, auth=${authMode})`);
  });

  const shutdown = () => {
    server.close(() => {
      void vellum.close().finally(() => process.exit(0));
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[wiki] fatal startup error:", err);
  process.exit(1);
});
