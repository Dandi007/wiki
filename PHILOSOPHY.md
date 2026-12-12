**简体中文** | [English](./PHILOSOPHY.en.md)

# Wiki 设计哲学

> 写作交给 Agent，阅读还给人类；真相留在 Vellum，呈现保持极简与安全。

---

## 1. 读写角色分离
- **Agent 是主要作者**：通过 MCP（`wiki_*`）与写作 Skills 完成调研整理、摘要提炼、双链关联、局部原子修订与批量治理。
- **人类是深度读者**：Web 端刻意不做富文本在线编辑器、不做内置聊天机器人——只保留专注阅读、即时检索、源码查看/导出、反链漫游、阅读进度记忆与 ★ 收藏。

## 2. 纯 Markdown 为唯一真相
- 每篇 Wiki 页底层落入 Vellum `namespace = "wiki"` 的单文件文档（`uniqueTitle: true`、`maxBodyBytes: 8 MiB`）。
- 禁止正文内混入 YAML frontmatter（`---` 或 `template:`），所有结构化属性（`summary`、`type`、`sources`、`collections`、`request_id`）全部走 `meta JSONB`。
- 收藏操作走 `maintenance: true` 更新 `entries.meta.collections`，推进 `metaRevision` 而不碰 `bodyRevision` 与 `updated_at`——人类点收藏绝不会撞冲突并发写作的 Agent，也不会把旧文章顶到首页「最近更新」。

## 3. 安全渲染铁律
- **`markdown-it({ html: false })` 不可妥协**：绝不放开裸 HTML 渲染。
- **内联 `svg` 代码块走白名单消毒**：经 `parse5` 建树并严格过滤 `<script>` / `<foreignObject>` / `iframe` / `on*` / 外链 `href`，不合格自动降级为普通代码块。
- **`html-interactive` 严格沙箱隔离**：仅放入 `sandbox="allow-scripts"` 的 `srcdoc` iframe，绝不插入宿主 DOM。

## 4. 派生物可重建、零跨租户泄漏
- 链接图（`[[wikilink]]` 与 `/w/<id>`）、反链与断链均按 **`tenant` 独立构建与缓存**，任何写操作立即精准失效该租户缓存，彻底消灭 10 秒同步延迟与跨租户信息泄露。
- 阅读进度（上次读到哪）同样持久化在 Vellum 的 `wiki-ui` 命名空间中，按 `(tenant, actor)` 隔离，不再维护额外本地 SQLite 状态文件。
