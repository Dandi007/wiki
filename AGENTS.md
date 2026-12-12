# AGENTS.md

本仓库（Wiki）是基于 [Vellum](https://github.com/Dandi007/vellum) 的开源多租户 Agent-Native 知识库与阅读站。

## 核心纪律

1. **文档为真源**：核心哲学、数据契约、多租户模型、MCP/REST 工具面与安全渲染红线以 [PHILOSOPHY.md](./PHILOSOPHY.md) 与 [spec/architecture.md](./spec/architecture.md) 为准。
2. **安全与隔离红线**：
   - 正文渲染严格执行 `markdown-it({ html: false })`；内联 SVG 必须经 `parse5` 白名单消毒；`html-interactive` 仅允许落入 `sandbox="allow-scripts"` 的 `srcdoc` iframe。
   - 多租户零泄漏：Web 阅读面、反链图、收藏、阅读进度、MCP 与 REST 全部严格按 `tenant` 隔离，禁止跨租户共享任何派生物缓存。
   - 公开仓库严禁写入个人敏感标识、内网 IP、私有主机名或生产凭据。
3. **黑盒 E2E 红线**：
   - `e2e/` 在纯 Docker `internal: true` 隔离网络下通过真实 HTTP / MCP / 浏览器请求验收 SQLite 与 PostgreSQL 16 双驱动，严禁跳过或放宽既有断言。
4. **开发流程**：在独立 worktree 分支开发，走 PR 合并，不直接 commit 到 `main`；文档中英双语同步。
