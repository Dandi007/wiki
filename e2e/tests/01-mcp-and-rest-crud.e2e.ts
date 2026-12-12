import { describe, expect, it } from "vitest";
import { callToolJson, connectMcp, postOp } from "./helpers.js";

const TOK_A_W = process.env["WIKI_TOKEN_A_WRITE"]!;
const TOK_A_R = process.env["WIKI_TOKEN_A_READ"]!;
const TOK_CASE = process.env["WIKI_TOKEN_CASE_ONLY"]!;
const DRV = process.env["WIKI_DRIVER"] ?? "unknown";

describe(`[${DRV}] 01. MCP 7-Tool Lifecycle, REST Ingestion & Guardrails`, () => {
  it("exercises MCP CRUD, frontmatter rejection, uniqueTitle, CAS edits, snapshots, and read-only trimming", async () => {
    const writer = await connectMcp(TOK_A_W);
    const reader = await connectMcp(TOK_A_R);
    try {
      // Read-only token only sees 4 read tools; write token sees all 7
      const rTools = (await reader.listTools()).tools.map((t) => t.name).sort();
      const wTools = (await writer.listTools()).tools.map((t) => t.name).sort();
      expect(rTools).toEqual(["wiki_get", "wiki_list", "wiki_search", "wiki_versions"]);
      expect(wTools).toHaveLength(7);

      // Read-only calling wiki_create -> FORBIDDEN
      const roCreate = await callToolJson(reader, "wiki_create", { title: "Denied", body: "nope" });
      expect(roCreate.isError).toBe(true);
      expect(roCreate.data["code"]).toBe("FORBIDDEN");

      // Leading YAML frontmatter rejected with INVALID_INPUT
      const fmErr = await callToolJson(writer, "wiki_create", {
        title: "Frontmatter Bad",
        body: "---\ntitle: bad\n---\nhello",
      });
      expect(fmErr.isError).toBe(true);
      expect(fmErr.data["code"]).toBe("INVALID_INPUT");

      // Create valid page with CJK text, tags, summary, sources
      const c1 = await callToolJson(writer, "wiki_create", {
        title: "分布式存储引擎设计",
        body: "第一段背景。\n第二段详细讨论多租户架构与切片策略。",
        summary: "核心架构笔记",
        type: "架构",
        tags: ["PostgreSQL", "Vellum"],
        sources: ["https://example.com/vellum-spec"],
      });
      expect(c1.isError).toBe(false);
      const id = String(c1.data["id"]);
      expect(id).toMatch(/^w-/);

      // Duplicate title within same tenant -> TITLE_CONFLICT
      const dup = await callToolJson(writer, "wiki_create", {
        title: "分布式存储引擎设计",
        body: "重复标题",
      });
      expect(dup.isError).toBe(true);
      expect(dup.data["code"]).toBe("TITLE_CONFLICT");

      // Atomic partial edit with CAS
      const u1 = await callToolJson(writer, "wiki_update", {
        id,
        expected_revision: 1,
        edits: [{ old: "多租户架构", new: "多租户隔离架构" }],
      });
      expect(u1.isError).toBe(false);
      expect(u1.data["revision"]).toBe(2);

      // Stale revision fails with REVISION_CONFLICT
      const stale = await callToolJson(writer, "wiki_update", {
        id,
        expected_revision: 1,
        body: "stale overwrite",
      });
      expect(stale.isError).toBe(true);
      expect(stale.data["code"]).toBe("REVISION_CONFLICT");

      // CJK search hits updated text with honest fts+jieba mode
      const sr = await callToolJson(reader, "wiki_search", { query: "隔离架构" });
      expect(sr.isError).toBe(false);
      expect(sr.data["mode"]).toBe("fts+jieba");
      expect(sr.data["degraded"]).toBe(false);
      expect((sr.data["items"] as Array<{ entryId: string }>).map((x) => x.entryId)).toContain(id);

      // Historical snapshot at_revision=1 preserved
      const snap1 = await callToolJson(reader, "wiki_get", { id, at_revision: 1 });
      expect(snap1.isError).toBe(false);
      expect(snap1.data["body"]).toContain("多租户架构");
      expect(snap1.data["body"]).not.toContain("多租户隔离架构");

      const vers = await callToolJson(reader, "wiki_versions", { id });
      expect((vers.data["items"] as Array<{ revision: number }>).map((v) => v.revision)).toEqual([2, 1]);
    } finally {
      await writer.close();
      await reader.close();
    }
  });

  it("supports REST ingestion idempotency (request_id + wiki.operation), indexed sources dedup, and namespace-scoped token rejection", async () => {
    // Case-only token rejected on wiki REST endpoints
    const denied = await postOp(TOK_CASE, "wiki.list", {});
    expect(denied.status).toBe(403);

    const reqId = `capture-req-${Date.now()}`;
    const before = await postOp(TOK_A_W, "wiki.operation", { request_id: reqId });
    expect(before.status).toBe(200);
    expect(before.json.data?.["state"]).toBe("not_found");

    const created = await postOp(TOK_A_W, "wiki.create", {
      request_id: reqId,
      title: "外部文章采集样例",
      body: "采集正文内容。",
      summary: "一句话摘要",
      type: "材料整理",
      tags: ["原始材料", "ai"],
      sources: ["https://example.com/article-42"],
    });
    expect(created.status).toBe(200);
    expect(created.json.data?.["replayed"]).toBe(false);
    const createdId = String(created.json.data?.["id"]);

    // Replay with same request_id returns replayed=true & identical id
    const replayed = await postOp(TOK_A_W, "wiki.create", {
      request_id: reqId,
      title: "外部文章采集样例",
      body: "采集正文内容。",
      sources: ["https://example.com/article-42"],
    });
    expect(replayed.status).toBe(200);
    expect(replayed.json.data?.["replayed"]).toBe(true);
    expect(replayed.json.data?.["id"]).toBe(createdId);

    // wiki.operation reports committed receipt
    const opRes = await postOp(TOK_A_W, "wiki.operation", { request_id: reqId });
    expect(opRes.json.data?.["state"]).toBe("committed");
    expect((opRes.json.data?.["receipt"] as { doc_id: string }).doc_id).toBe(createdId);

    // Indexed sources dedup via wiki.list(source) — zero full dump needed!
    const bySource = await postOp(TOK_A_W, "wiki.list", { source: "https://example.com/article-42" });
    expect(bySource.status).toBe(200);
    expect((bySource.json.data?.["items"] as Array<{ id: string }>).map((x) => x.id)).toEqual([createdId]);
  });
});
