import { createHmac } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const BASE_URL = process.env["WIKI_BASE_URL"] ?? "http://wiki:8113";
export const MCP_URL = process.env["WIKI_MCP_URL"] ?? `${BASE_URL}/mcp`;
export const GATE_KEY = process.env["WIKI_GATE_KEY"] ?? "e2e-test-hmac-secret-key-0123456789";

export function gateHeaders(uid: string, app = "wiki", key = GATE_KEY): Record<string, string> {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `${ts}.${createHmac("sha256", key).update(`${uid}|${app}|${ts}`).digest("hex")}`;
  return {
    "x-auth-user-id": uid,
    "x-auth-sig": sig,
  };
}

export async function connectMcp(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: {
      headers: { authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: "wiki-e2e-client", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

export async function callToolJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
  const res = await client.callTool({ name, arguments: args });
  const content = (res.content as Array<{ type: string; text?: string }>)[0];
  const text = content?.text ?? "{}";
  return {
    isError: Boolean(res.isError),
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

export async function postOp(
  token: string,
  op: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: { ok: boolean; data?: Record<string, unknown>; error?: Record<string, unknown> } }> {
  const r = await fetch(`${BASE_URL}/v1/ops/${op}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as { ok: boolean; data?: Record<string, unknown>; error?: Record<string, unknown> } };
}
