import { describe, expect, it } from "vitest";
import { BASE_URL, gateHeaders, postOp } from "./helpers.js";

const TOK_A_W = process.env["WIKI_TOKEN_A_WRITE"]!;
const DRV = process.env["WIKI_DRIVER"] ?? "unknown";

describe(`[${DRV}] 03. Web Reader Rendering Security & Maintenance Favorites`, () => {
  it("blocks raw HTML XSS, sanitizes SVG scripts, sandboxes html-interactive, and isolates favorite CAS from body edits", async () => {
    const created = await postOp(TOK_A_W, "wiki.create", {
      title: "安全渲染与收藏验证页",
      body: [
        "普通正文 <script>window.__xss=1</script> 必须被转义。",
        "",
        "```svg",
        '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/><script>alert(1)</script></svg>',
        "```",
        "",
        "```html-interactive",
        "<div>interactive chart</div><script>console.log('sandboxed')</script>",
        "```",
      ].join("\n"),
    });
    expect(created.status).toBe(200);
    const id = String(created.json.data?.["id"]);

    const initialDoc = await postOp(TOK_A_W, "wiki.get", { id });
    const initialUpdatedAt = String(initialDoc.json.data?.["updated_at"]);

    // 1. Inspect rendered HTML security invariants
    const pageRes = await fetch(`${BASE_URL}/w/${id}`, { headers: gateHeaders("alice") });
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("content-security-policy")).toContain("object-src 'none'");
    expect(pageRes.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await pageRes.text();

    // Raw HTML script MUST be escaped (markdown-it html: false)
    expect(html).not.toContain("<script>window.__xss=1</script>");
    expect(html).toContain("&lt;script&gt;window.__xss=1&lt;/script&gt;");
    // Malicious SVG <script> is stripped from rendered inline <svg>, keeping only safe <circle>
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain('<div class="svg-frame"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"></circle></svg></div>');
    // html-interactive source is strictly escaped in host DOM and mounted client-side by interactive.js into a sandboxed iframe
    expect(html).not.toContain("<script>console.log('sandboxed')</script>");
    expect(html).toContain('<figure class="interactive-block">');
    expect(html).toContain('class="interactive-source"');
    expect(html).toContain("/static/interactive.js");

    // 2. Toggle favorite on Web -> succeeds with maintenance: true (preserves updated_at AND does NOT collide with bodyRevision=1!)
    await new Promise((r) => setTimeout(r, 25));
    const favRes = await fetch(`${BASE_URL}/api/v1/pages/${id}/favorite`, {
      method: "POST",
      headers: { ...gateHeaders("alice"), "content-type": "application/json" },
      body: JSON.stringify({ favorite: true }),
    });
    expect(favRes.status).toBe(200);

    const afterFav = await postOp(TOK_A_W, "wiki.get", { id });
    expect(afterFav.json.data?.["updated_at"]).toBe(initialUpdatedAt);
    expect((afterFav.json.data?.["meta"] as { collections?: string[] }).collections).toEqual(["default"]);

    // Concurrent agent editing body with stale-looking bodyRevision=1 STILL succeeds because favorite only bumped metaRevision!
    const bodyEdit = await postOp(TOK_A_W, "wiki.update", {
      id,
      expected_body_revision: 1,
      edits: [{ old: "必须被转义。", new: "必须被严格转义。" }],
    });
    expect(bodyEdit.status).toBe(200);
    expect(bodyEdit.json.data?.["body_revision"]).toBe(2);

    // Export markdown works cleanly
    const exp = await fetch(`${BASE_URL}/w/${id}/export.md`, { headers: gateHeaders("alice") });
    expect(exp.status).toBe(200);
    expect(await exp.text()).toContain("必须被严格转义。");
  });
});
