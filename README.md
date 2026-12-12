**简体中文** | [English](./README.en.md)

# Wiki

> 基于 [Vellum](https://github.com/Dandi007/vellum) 的开源、多租户、Agent-Native 知识库：MCP 写入协议 + 极简深度阅读 Web 合一（SQLite & PostgreSQL 16）。

---

## 核心理念

Wiki 面向**「AI Agent 负责写作与整理、人类负责深度阅读与检索」**的协作范式：

- **单一进程合一**：不再拆分独立的存储守护进程与定时轮询阅读站——Wiki 直接内嵌 `@dandi007/vellum`，Web 阅读面与 MCP/REST 同进程直连数据库，写入即刻可见，零 10 秒同步延迟。
- **开箱即用 & 生产多租户**：
  - 开源本地单人默认零依赖 **SQLite WAL**；
  - 团队与生产环境一键切换标准 **PostgreSQL 16+**（可与 [Folio](https://github.com/Dandi007/folio) 共享同一 PG 实例，按 `(tenant, namespace)` 严格隔离）。
- **端到端多租户**：MCP Bearer Token、REST 接口、Web 阅读页、反链图（Backlinks）、收藏夹（`maintenance: true` 不撞正文锁）与阅读进度全部按 `tenant` 彻底隔离。
- **克制、高品味的阅读器**：三档主题（亮色纸感 / 暖色护眼 / 暗色墨黑）、宽屏 Sticky 目录、Mermaid、KaTeX、白名单消毒内联 SVG、沙箱 `html-interactive`、`[[wikilink]]` 反链与 PWA 离线兜底。

---

## 接口总览

| 入口 | 定位 | 鉴权 |
|---|---|---|
| `POST /mcp`（及 `--stdio`） | Agent 读写协议：`wiki_list` / `wiki_search` / `wiki_get` / `wiki_create` / `wiki_update` / `wiki_delete` / `wiki_versions` | Bearer Token（`vellum.tokens`，支持 `read\|write` 与 `namespaces` 限制） |
| `POST /v1/ops/wiki.*` | 自动化采集与批治理 REST（含按 `sources` 精准查重与 `request_id` 幂等回执） | Bearer Token |
| `/`、`/w/:id`、`/p/:title`、`/search` | 人类只读阅读器（唯一写回：★ 收藏，走 `maintenance: true` 改 `meta.collections`） | 反代 HMAC 签名头（`X-Auth-User-Id` + `X-Auth-Sig` → `tenant` 映射）或本地单人模式 |
| `GET /healthz`、`/metrics` | 探活与 Prometheus 指标 | 公开 |

---

## 文档导航

- [PHILOSOPHY.md](./PHILOSOPHY.md)（[English](./PHILOSOPHY.en.md)）— Agent-Native 知识库设计哲学与渲染安全铁律
- [spec/architecture.md](./spec/architecture.md)（[English](./spec/architecture.en.md)）— 存储映射、多租户模型、MCP/REST 契约、Web 阅读面、迁移 CLI 与纯 Docker 双驱动 E2E 规范
