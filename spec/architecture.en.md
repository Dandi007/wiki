[简体中文](./architecture.md) | **English**

# Wiki v1 Architecture, Protocol & Multi-Tenant Specification

---

## 1. Vellum Storage Mapping

| Vellum Namespace | Purpose | Configuration |
|---|---|---|
| `wiki` | Knowledge pages (`w-<6hex>`) | `uniqueTitle: true`, `defaultFilename: "content.md"`, `maxBodyBytes: 8 MiB`; optional legacy HTML projections preserved as `rich.html` under the same entry |
| `wiki-ui` | Reading progress (per `(tenant, actor)`) | `uniqueTitle: false`, `defaultFilename: "state.json"` |

### Page `meta` Fields
- `summary?: string` (≤ 160 chars)
- `type?: string` (default `"卡片"`)
- `sources?: string[]` (external URLs / references; indexed via PostgreSQL `GIN (meta jsonb_path_ops)` for O(1) dedup)
- `collections?: string[]` (favorite collections; default `"default"`)
- `request_id?: string` (optional idempotency key for ingestion workers)

---

## 2. Multi-Tenant Auth Model

### 2.1 MCP & REST (`/mcp`, `/v1/ops/*`, `/v1/dump/*`)
- Authenticated via `Authorization: Bearer <token>` resolved through `vellum.tokens.resolve()` into `ActorContext { tenant, actor, scope, namespaces }`;
- Read-only tokens only see read tools in MCP `tools/list` and receive `FORBIDDEN` on write calls;
- Tokens scoped to namespaces excluding `"wiki"` are rejected with `FORBIDDEN`.

### 2.2 Web Reader (`/`, `/w/:id`, `/p/:title`, `/search`, `/api/v1/*`)
Supports two explicit modes (`WIKI_AUTH_MODE=gate|local`):
1. **`gate` mode (production multi-tenant default)**:
   - Verifies reverse-proxy HMAC headers `X-Auth-User-Id` + `X-Auth-Sig` (`<ts>.<hmac-sha256(GATE_INJECT_KEY, "uid|app|ts")>`, ±300s skew, configurable `WIKI_GATE_APP` default `"wiki"`);
   - Maps verified `uid` to `tenant` via `WIKI_TENANT_MAP` JSON (e.g., `{"alice":"acme","bob":"beta"}`); unmapped accounts receive `403` by default unless `WIKI_ALLOW_UNMAPPED_GATE_USERS=1` is explicitly enabled;
   - Also accepts valid `Authorization: Bearer <token>`.
2. **`local` mode (open-source single-user default)**:
   - Refuses non-loopback binds unless `WIKI_ALLOW_INSECURE_LOCAL_BIND=1`; maps to `tenant = WIKI_DEFAULT_TENANT` (default `"local"`).

---

## 3. MCP Tool Surface (7 Core Tools)

| Tool | Scope | Purpose |
|---|---|---|
| `wiki_list` | read | List page summaries ordered by `updated_at DESC`; filter by `status`, `tag`, `type`, `source`, `limit`, `cursor` |
| `wiki_search` | read | Single-DB `fts+jieba` CJK search returning 1-based lines, snippets, and honest `mode`/`degraded` |
| `wiki_get` | read | Read page by `id` or `title` with `start_line`/`end_line` slicing and `at_revision` snapshots |
| `wiki_versions` | read | List historical snapshots |
| `wiki_create` | write | Create page (rejects leading frontmatter, `summary <= 160`, per-tenant unique title, optional `request_id` idempotency) |
| `wiki_update` | write | Optimistic CAS update of metadata, atomic `edits`, or full `body`; supports `status` (`active\|archived`) and `maintenance` |
| `wiki_delete` | write | Soft-delete page with CAS (snapshots preserved) |

---

## 4. Ingestion & Curation REST Surface (`/v1/ops/wiki.*`)
- `POST /v1/ops/wiki.list|get|search|create|update|delete|versions|operation` (Bearer token, strictly tenant-scoped)
- `GET /v1/dump/wiki_pages`: tenant-scoped streaming NDJSON export.

---

## 5. Management CLI (`dist/cli.js`)
- `token issue|list|revoke`
- `migrate-legacy --input <export.ndjson> --tenant <t> [--rich <rich.ndjson>] [--dry-run] [--json]`
- `rebuild-index`

---

## 6. Pure-Docker Dual-Driver Black-Box E2E Matrix
Runs on an `internal: true` network against both **SQLite** and **PostgreSQL 16**:
1. Full MCP CRUD, CAS conflicts, frontmatter rejection, `uniqueTitle`, `at_revision` snapshots;
2. Zero cross-tenant leakage across MCP, REST, and HMAC-signed Web UI (home, `/w/:id`, `/p/:title`, `/search`, backlinks, favorites, reading progress, `/v1/dump/wiki_pages`);
3. Rendering security (`html: false`, SVG sanitizer, `html-interactive` sandbox iframe) and `maintenance: true` favoriting;
4. Ingestion idempotency (`request_id` + `wiki.operation`) and indexed `sources` deduplication;
5. Real container restart durability and lossless legacy NDJSON migration parity.
