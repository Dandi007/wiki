[简体中文](./PHILOSOPHY.md) | **English**

# Wiki Design Philosophy

> Agents author; humans read. Truth lives in Vellum; presentation stays minimal and safe.

---

## 1. Clear Reader / Writer Separation
- **Agents author & curate**: via MCP (`wiki_*`) and writing skills for synthesis, linking, atomic partial edits, and curation.
- **Humans read deeply**: the Web UI intentionally omits WYSIWYG editors and embedded chatbots—focusing purely on typography, fast search, source/export view, backlinks, reading position, and ★ favorites.

## 2. Pure Markdown as Single Source of Truth
- Each Wiki page maps to a single-file Vellum document in `namespace = "wiki"` (`uniqueTitle: true`, `maxBodyBytes: 8 MiB`).
- Raw YAML frontmatter (`---` or `template:`) at the start of the body is rejected; structured attributes (`summary`, `type`, `sources`, `collections`, `request_id`) live in `meta JSONB`.
- Favoriting writes `meta.collections` with `maintenance: true`, advancing `metaRevision` without touching `bodyRevision` or `updated_at`.

## 3. Rendering Security Invariants
- **`markdown-it({ html: false })` is non-negotiable**: raw HTML is never rendered inline.
- **Inline `svg` blocks are sanitized via `parse5` allowlist**: strips scripts, `foreignObject`, `iframe`, event handlers, and external `href`s; invalid SVGs degrade to code blocks.
- **`html-interactive` runs inside `sandbox="allow-scripts"` `srcdoc` iframes**, never in the host DOM.

## 4. Rebuildable, Tenant-Isolated Derivatives
- Link graphs (`[[wikilink]]` and `/w/<id>`), backlinks, and broken-link indexes are scoped strictly per `tenant` and invalidated immediately on writes—zero polling delay and zero cross-tenant leakage.
- Reading positions persist in Vellum's `wiki-ui` namespace scoped by `(tenant, actor)`, eliminating secondary state database files.
