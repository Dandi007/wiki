---
name: wiki
description: 仅在用户明确要求使用 Wiki 时调用。知识库统一路由入口：按需加载快吸（ingest）、概念写作（author）、论文精读（paper）、分享出图（share）、想法讨论（idea）与批量整理（curate）指南；纯查询直接用 wiki_search / wiki_get。
---

# Wiki 知识库（统一路由入口）

仅在用户明确委托 Wiki 操作时触发；普通记忆检索、Folio 进展记录或日常闲聊不触发。

- **纯查询**：直接调用 `wiki_search` / `wiki_get` 读相关页全文并综合回答，附实际读取的页面链接与出处；不自动改页。
- **写作与整理工作流**（命中下方任一场景时，先读对应 `GUIDE.md` 并严格按其规范执行）：

| 场景 | 适用任务 | 指南入口 |
|---|---|---|
| **快吸（ingest）** | 贴入单篇推文、文章或 URL：对齐原意 + 提炼 takeaway + 独立思考，免二次确认直接入库 | [workflows/ingest/GUIDE.md](workflows/ingest/GUIDE.md) |
| **写作/改页（author）** | 概念写作、多页知识入库、定向改页、交互图及全部文体规范 | [workflows/author/GUIDE.md](workflows/author/GUIDE.md) |
| **论文精读（paper）** | 论文全文中文转写、已有论文页升级、批量处理与主题论文综述 | [workflows/paper/GUIDE.md](workflows/paper/GUIDE.md) |
| **分享出图（share）** | 总结 + 保留原文入库 Wiki，并渲染可公开下载的分享图片 | [workflows/share/GUIDE.md](workflows/share/GUIDE.md) |
| **想法讨论（idea）** | 从想法出发多轮讨论发展观点，按约定沉淀为 `type: idea` 页面 | [workflows/idea/GUIDE.md](workflows/idea/GUIDE.md) |
| **批量整理（curate）** | 整理指定主题下的一组 Wiki，处理重复、重叠、索引与关联 | [workflows/curate/GUIDE.md](workflows/curate/GUIDE.md) |
