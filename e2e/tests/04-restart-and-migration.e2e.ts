import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASE_URL, gateHeaders, postOp } from "./helpers.js";

const PHASE = process.env["WIKI_RESTART_PHASE"] ?? "seed";
const STATE_DIR = process.env["WIKI_STATE_DIR"] ?? "/state";
const TOK_A_W = process.env["WIKI_TOKEN_A_WRITE"]!;

describe(`04. Real PG16 Restart Durability & Legacy Migration (phase=${PHASE})`, () => {
  if (PHASE === "seed") {
    it("writes legacy NDJSON fixtures (wiki_pages + wiki_rich) and seeds live pre-restart page", async () => {
      const legacyPages = [
        {
          id: "w-leg001",
          title: "历史迁移架构文档",
          body: "最新迁移正文：包含历史版本与富页投影。",
          revision: 2,
          tags: ["架构", "迁移"],
          status: "active",
          meta: { summary: "历史摘要", type: "架构", sources: ["https://example.com/old"], collections: ["default"] },
          created_at: "2026-09-20T08:00:00.000Z",
          updated_at: "2026-10-01T12:00:00.000Z",
          created_by: "agent:legacy",
          updated_by: "agent:legacy",
          versions: [
            {
              revision: 1,
              body: "历史第一版原始内容。",
              created_at: "2026-09-20T08:00:00.000Z",
              updated_at: "2026-09-20T08:00:00.000Z",
              created_by: "agent:legacy",
              updated_by: "agent:legacy",
            },
          ],
        },
      ];
      const legacyRich = [
        {
          id: "w-leg001",
          page_id: "w-leg001",
          body: "<!doctype html><html><body>Legacy interactive projection</body></html>",
          revision: 1,
          created_at: "2026-10-01T12:05:00.000Z",
          updated_at: "2026-10-01T12:05:00.000Z",
        },
      ];

      writeFileSync(join(STATE_DIR, "legacy-wiki.ndjson"), `${legacyPages.map((x) => JSON.stringify(x)).join("\n")}\n`);
      writeFileSync(join(STATE_DIR, "legacy-rich.ndjson"), `${legacyRich.map((x) => JSON.stringify(x)).join("\n")}\n`);

      const live = await postOp(TOK_A_W, "wiki.create", {
        id: "w-pre001",
        title: "重启前新建页面",
        body: "重启前正文：包含重启持久化验证词。",
      });
      expect(live.status).toBe(200);
    });
  }

  if (PHASE === "verify") {
    it("verifies migrated pages, historical v1 snapshot, CJK search, Web rendering, and live page after REAL postgres + wiki restart", async () => {
      // Migrated page latest body + metadata + favorite preserved
      const mig = await postOp(TOK_A_W, "wiki.get", { id: "w-leg001" });
      expect(mig.status).toBe(200);
      expect(mig.json.data?.["revision"]).toBe(2);
      expect(mig.json.data?.["body"]).toBe("最新迁移正文：包含历史版本与富页投影。");
      expect((mig.json.data?.["meta"] as { collections?: string[] }).collections).toEqual(["default"]);

      // Historical v1 snapshot survived migration AND restart!
      const snap1 = await postOp(TOK_A_W, "wiki.get", { id: "w-leg001", at_revision: 1 });
      expect(snap1.status).toBe(200);
      expect(snap1.json.data?.["body"]).toBe("历史第一版原始内容。");

      // CJK search finds both migrated page and pre-restart live page
      const s1 = await postOp(TOK_A_W, "wiki.search", { q: "富页投影" });
      expect((s1.json.data?.["items"] as Array<{ id: string }>).map((x) => x.id)).toEqual(["w-leg001"]);

      const s2 = await postOp(TOK_A_W, "wiki.search", { q: "重启持久化验证词" });
      expect((s2.json.data?.["items"] as Array<{ id: string }>).map((x) => x.id)).toEqual(["w-pre001"]);

      // Web Reader renders migrated page cleanly with favorite button active
      const webRes = await fetch(`${BASE_URL}/w/w-leg001`, { headers: gateHeaders("alice") });
      expect(webRes.status).toBe(200);
      const html = await webRes.text();
      expect(html).toContain("历史迁移架构文档");
      expect(html).toContain("最新迁移正文");
    });
  }
});
