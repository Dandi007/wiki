**简体中文** | [English](./architecture.en.md)

# Wiki v1 架构、协议与多租户规范

---

## 1. Vellum 存储映射

| Vellum Namespace | 用途 | 关键配置 |
|---|---|---|
| `wiki` | 知识库页面（`w-<6hex>`） | `uniqueTitle: true`、`defaultFilename: "content.md"`、`maxBodyBytes: 8 MiB`；如存在历史富页投影，可作为同 Entry 下的 `rich.html` 附属文件无损留存 |
| `wiki-ui` | 阅读进度（每 `(tenant, actor)` 一条记录） | `uniqueTitle: false`、`defaultFilename: "state.json"` |

### 页面 `meta` 约定
- `summary?: string`（≤ 160 字符）
- `type?: string`（默认 `"卡片"`，可选如 `"索引"` / `"源码分析"` / `"架构"` / `"成果快照"` / `"idea"` / `"材料整理"` / `"论文阅读"`）
- `sources?: string[]`（外部来源 URL 或路径；PostgreSQL 下自动走 `GIN (meta jsonb_path_ops)` 毫秒级查重）
- `collections?: string[]`（收藏夹列表；默认收藏夹为 `"default"`）
- `request_id?: string`（可选幂等键，供采集 Worker 断线重试查重）

---

## 2. 多租户鉴权模型

### 2.1 MCP 与 REST（`/mcp`、`/v1/ops/*`、`/v1/dump/*`）
- 统一使用 `Authorization: Bearer <token>`，经 `vellum.tokens.resolve()` 解析出 `ActorContext { tenant, actor, scope, namespaces }`；
- `scope = "read"` 凭据在 MCP `tools/list` 中仅暴露读工具（`wiki_list` / `wiki_search` / `wiki_get` / `wiki_versions`），调用写工具返 `FORBIDDEN`；
- 带有 `namespaces` 白名单且不含 `"wiki"` 的 Token 全部拒绝（`FORBIDDEN`）。

### 2.2 Web 阅读面（`/`、`/w/:id`、`/p/:title`、`/search`、`/api/v1/*`）
支持两种明确模式（`WIKI_AUTH_MODE=gate|local`）：
1. **`gate` 模式（生产多租户默认）**：
   - 验证反向代理注入的 HMAC 签名头：`X-Auth-User-Id` + `X-Auth-Sig`（`<ts>.<hmac-sha256(GATE_INJECT_KEY, "uid|app|ts")>`，时间窗 ±300s，可配 `WIKI_GATE_APP` 默认 `"wiki"`）；
   - 将验签通过的 `uid` 经 `WIKI_TENANT_MAP`（JSON 对象，如 `{"alice":"acme","bob":"beta"}`）映射为目标 `tenant`；未在映射表中的账号默认拒绝 `403`（仅当显式开启 `WIKI_ALLOW_UNMAPPED_GATE_USERS=1` 时按 kebab-case 直接映射到同名租户）；
   - 同时接受合法 `Authorization: Bearer <token>`（直接取 Token 绑定 `tenant`）。
2. **`local` 模式（开源单机默认）**：
   - 仅允许绑定 `127.0.0.1` / `::1`（绑定非 loopback 时拒启，除非显式设 `WIKI_ALLOW_INSECURE_LOCAL_BIND=1`），固定 `tenant = WIKI_DEFAULT_TENANT`（默认 `"local"`）。

---

## 3. MCP 工具面（7 个核心工具）

| 工具 | 权限 | 说明 |
|---|---|---|
| `wiki_list` | read | 按 `updated_at` 倒序列出页面摘要（不含正文）；支持 `status`（`active\|archived`）、`tag`、`type`、`source`、`limit`、`cursor` |
| `wiki_search` | read | 单库 `fts+jieba` 中文检索，返回精确 1-based 行号、片段及 `mode` / `degraded`；支持 `include_archived`、`tag`、`type`、`limit` |
| `wiki_get` | read | 按 `id` 或 `title` 读正文（支持 `start_line` / `end_line` 渐进读取与 `at_revision` 历史快照） |
| `wiki_versions` | read | 列出页面完整历史版本快照清单 |
| `wiki_create` | write | 创建新页（拒绝开头 frontmatter、`summary <= 160`、同租户标题唯一；支持可选 `request_id` 幂等重放） |
| `wiki_update` | write | 携带 `expected_revision`（或分别指定 `expected_meta_revision` / `expected_body_revision`）更新元数据、局部 `edits` 或整篇 `body`；支持 `status`（`active\|archived`）与 `maintenance` |
| `wiki_delete` | write | 携带 `expected_revision` 软删页面（历史快照保留） |

---

## 4. 采集与批治理 REST 兼容面（`/v1/ops/wiki.*`）

为无缝承接外部采集 Worker 与批治理脚本，同进程暴露租户隔离的 REST 接口（一律 Bearer Token 鉴权）：
- `POST /v1/ops/wiki.list` / `wiki.get` / `wiki.search` / `wiki.create` / `wiki.update` / `wiki.delete` / `wiki.versions` / `wiki.operation`
- `GET /v1/dump/wiki_pages`：流式输出**当前 Token 所属租户**的存活页面 NDJSON（绝对隔离跨租户数据）。

---

## 5. 管理 CLI（`dist/cli.js`）
- `token issue|list|revoke`
- `migrate-legacy --input <export.ndjson> --tenant <t> [--rich <rich.ndjson>] [--dry-run] [--json]`：无损导入历史导出的 Wiki 页与历史版本快照（可选附带 `rich.html`），并产出 SHA-256 字节校验摘要。
- `rebuild-index`

---

## 6. 纯 Docker 双驱动黑盒验收门禁
- 同一套 E2E 在 `internal: true` 隔离网络内同时验证 **SQLite** 与 **PostgreSQL 16** 两种存储形态：
  1. MCP 全生命周期 CRUD、CAS 冲突、frontmatter 拒写、`uniqueTitle` 与 `at_revision` 回溯；
  2. 多租户零泄漏：租户 A 与租户 B 经 MCP、REST 与 Web（`gate-auth` HMAC 签名头）互不可见（含首页列表、`/w/:id`、`/p/:title`、`/search`、反链、收藏、阅读进度与 `/v1/dump/wiki_pages`）；
  3. Web 安全渲染与交互：`html: false` 防 XSS、SVG 消毒、`html-interactive` 沙箱 iframe、★ 收藏 `maintenance: true` 不刷 `updated_at` 且不与正文编辑冲突；
  4. 采集幂等（`request_id` + `wiki.operation`）与按 `sources` 精准查重；
  5. 真实容器重启持久化 + 历史 NDJSON 迁移字节守恒校验。
