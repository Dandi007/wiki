import { describe, expect, it } from "vitest";
import { BASE_URL, callToolJson, connectMcp, gateHeaders, postOp } from "./helpers.js";

const TOK_A_W = process.env["WIKI_TOKEN_A_WRITE"]!;
const TOK_B_W = process.env["WIKI_TOKEN_B_WRITE"]!;
const DRV = process.env["WIKI_DRIVER"] ?? "unknown";

describe(`[${DRV}] 02. End-to-End Multi-Tenant Isolation (MCP + REST + Web + Backlinks + Dump)`, () => {
  it("isolates Acme (alice) and Beta (bob) completely across every surface", async () => {
    const mcpA = await connectMcp(TOK_A_W);
    const mcpB = await connectMcp(TOK_B_W);
    try {
      // Both tenants create pages with the EXACT SAME TITLE (allowed across tenants!)
      const pA = await callToolJson(mcpA, "wiki_create", {
        title: "共享标题概念页",
        body: "租户 Acme 专属机密密钥词 acme-secret-9988。\n引用 [[Acme 关联页]]。",
      });
      const pA2 = await callToolJson(mcpA, "wiki_create", {
        title: "Acme 关联页",
        body: "反向引用 [[共享标题概念页]]。",
      });
      const pB = await callToolJson(mcpB, "wiki_create", {
        title: "共享标题概念页",
        body: "租户 Beta 独立内容 beta-secret-7766。",
      });

      expect(pA.isError).toBe(false);
      expect(pA2.isError).toBe(false);
      expect(pB.isError).toBe(false);
      const idA = String(pA.data["id"]);
      const idB = String(pB.data["id"]);

      // 1. MCP & REST cross-tenant zero-leak
      const bGetA = await callToolJson(mcpB, "wiki_get", { id: idA });
      expect(bGetA.isError).toBe(true);
      expect(bGetA.data["code"]).toBe("NOT_FOUND");

      const bSearchA = await callToolJson(mcpB, "wiki_search", { query: "acme-secret-9988" });
      expect(bSearchA.data["items"]).toEqual([]);

      const bUpdateA = await postOp(TOK_B_W, "wiki.update", { id: idA, expected_revision: 1, body: "hijack" });
      expect(bUpdateA.status).toBe(404);

      // 2. Tenant-scoped /v1/dump/wiki_pages zero-leak
      const dumpB = await fetch(`${BASE_URL}/v1/dump/wiki_pages`, {
        headers: { authorization: `Bearer ${TOK_B_W}` },
      });
      expect(dumpB.status).toBe(200);
      const dumpBText = await dumpB.text();
      expect(dumpBText).toContain("beta-secret-7766");
      expect(dumpBText).not.toContain("acme-secret-9988");

      // 3. Web Reader with HMAC-signed gate headers: alice -> acme, bob -> beta, charlie -> 403
      const unauth = await fetch(`${BASE_URL}/`);
      expect(unauth.status).toBe(401);

      const forged = await fetch(`${BASE_URL}/`, {
        headers: { "x-auth-user-id": "alice", "x-auth-sig": "123.deadbeef" },
      });
      expect(forged.status).toBe(401);

      const unmapped = await fetch(`${BASE_URL}/`, { headers: gateHeaders("charlie") });
      expect(unmapped.status).toBe(403);

      // Alice sees Acme pages & backlinks, NEVER Beta
      const aliceHome = await fetch(`${BASE_URL}/`, { headers: gateHeaders("alice") });
      expect(aliceHome.status).toBe(200);
      const aliceHomeHtml = await aliceHome.text();
      expect(aliceHomeHtml).toContain("Acme 关联页");
      expect(aliceHomeHtml).not.toContain("beta-secret-7766");

      const aliceReadA = await fetch(`${BASE_URL}/w/${idA}`, { headers: gateHeaders("alice") });
      expect(aliceReadA.status).toBe(200);
      const aliceReadAHtml = await aliceReadA.text();
      expect(aliceReadAHtml).toContain("acme-secret-9988");
      expect(aliceReadAHtml).toContain("Acme 关联页"); // backlink visible for alice

      // Bob cannot open Alice's page ID and /p/共享标题概念页 redirects Bob strictly to idB!
      const bobReadA = await fetch(`${BASE_URL}/w/${idA}`, { headers: gateHeaders("bob") });
      expect(bobReadA.status).toBe(404);

      const bobByTitle = await fetch(`${BASE_URL}/p/${encodeURIComponent("共享标题概念页")}`, {
        headers: gateHeaders("bob"),
        redirect: "manual",
      });
      expect(bobByTitle.status).toBe(302);
      expect(bobByTitle.headers.get("location")).toBe(`/w/${idB}`);

      // Reading progress isolated per tenant/actor
      const posA = await fetch(`${BASE_URL}/api/v1/state/position`, {
        method: "POST",
        headers: { ...gateHeaders("alice"), "content-type": "application/json" },
        body: JSON.stringify({ page_id: idA, ratio: 0.42 }),
      });
      expect(posA.status).toBe(200);

      const stateA = (await (await fetch(`${BASE_URL}/api/v1/state`, { headers: gateHeaders("alice") })).json()) as {
        data: { lastPage: { id: string; ratio: number } | null };
      };
      const stateB = (await (await fetch(`${BASE_URL}/api/v1/state`, { headers: gateHeaders("bob") })).json()) as {
        data: { lastPage: { id: string; ratio: number } | null };
      };
      expect(stateA.data.lastPage?.id).toBe(idA);
      expect(stateB.data.lastPage).toBeNull();
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  });
});
