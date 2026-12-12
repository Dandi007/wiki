# Wiki 交接

wiki MCP 的 `wiki_*` schema 是唯一契约，没有模板目录、预检或异步任务。

| 用途 | MCP 能力 |
|---|---|
| 查重、读原页 | wiki_search / wiki_get |
| 新建 | wiki_create(request_id, title, body, summary, sources, tags, type) |
| 修改 | wiki_update(request_id, id, expected_revision, edits | body, summary, …) |
| 不确定是否已写入 | wiki_operation(request_id) |

按 wiki:author 的 material-note 文体完成纯净标题、摘要、来源和正文，再提交。正文的核心takeaway、思考、原始内容依文体约定；独立推断不能冒充原作者结论。服务端只校验数据（标题唯一、摘要 ≤160、正文非空、纯文本），内容质量由自查保证。

已有正文只在用户授权范围内修改。`REVISION_CONFLICT` 重读后重算 edits。

每个确定候选使用稳定 request_id，重试保持内容不变。写入返回 revision 后仍用 wiki_get 读回核对原文边界、图片、References 与 revision。

分享图片作为明确授权任务的附件，放在原始内容之前的独立区域，不塞进原作者正文。先读当前 revision，用 wiki_update 的局部 edits 插入；已存在附件区只改该区。图片 URL 匿名下载通过后才写回。

# References

- wiki MCP 的 wiki_get、wiki_create、wiki_update、wiki_operation schema。
