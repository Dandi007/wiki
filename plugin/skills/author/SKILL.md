---
name: author
description: 仅在用户明确要求使用 Wiki 查询、入库或修改时调用。将材料、讨论或研究结论写成一页或一组 Wiki，并定向修订已有页面。用于概念写作、多页知识入库、定向改页和页面交互图；单篇推文或文章快吸（解读+思考+直接入库）使用 ingest，纯查询使用 query，多页整治使用 curate，想法讨论使用 idea，论文处理使用 paper，分享产物使用 share。
---

用户需要明确委托 Wiki 操作；普通记忆检索、保存进展或讨论想法不触发本 skill。已明确授权的 Wiki 工作流可继续执行，不重复索要确认。


# Wiki Author

本 skill 只管**怎么写**与**怎么正确提交**。权限、并发、幂等和数据合法性由 Wiki 服务执行（工具 `wiki_*`）；本 skill 不赋予任何权限，也不能替代服务端校验。

## 优先级

用户本次明确要求 > 用户长期偏好 > 本 skill 的默认结构。

各文体的章节结构都是**默认建议**。服务端不会因为章节名称、顺序或缺少某个分区而拒绝保存；没有模板目录，写作规则只在本 skill 的 references 里。用户要别的组织方式时，直接照做，不为了"合模板"补造内容或空骨架。

## 组织知识

先判断材料应进入哪些已有页、哪些判断值得独立成页、是否需要综述或索引入口。用户说“一篇或一系列”时按概念的独立性选择，不按原材料的章节机械拆页，也不默认每份材料都新建一页。

知识页保留问题、核心判断、推理、例子和适用边界，让以后没有对话上下文的读者能重新理解。材料原文、用户观点、Agent 推断和事实出处要能区分。执行过程与临时进度留在工作记录，服务入口与跨 session 操作事实留在 Memory；用户指定目的地时优先照做。

多页交付先明确页间关系；链接只指向实际存在的页面，必要时先创建基础页再补关联。复用同主题页时保留其独有内容与用户批注。

## 流程

工具名以客户端实际发现的 schema 为准（wiki MCP，前缀 `wiki_`）。

1. **查重**：`wiki_search` 找候选页，避免为同一主题另建副本。
2. **读取**：对候选与将被引用的页用 `wiki_get` 读全文；修改已有页时记下 `revision`。正文超过一页时按 `next_offset` 续读，不凭前半截下结论。
3. **成稿**：按下方"选文体"读取对应 reference 后写作。事实基于实际读过的材料；区分来源结论、自己的推断与教学用假设。
4. **提交**：新页 `wiki_create`（title + 完整正文 + summary / type / sources / tags）；已有页 `wiki_update`，携带 `id`、`expected_revision`，局部改动用 `edits`（每项 `old` 在正文中唯一匹配），只有整理全文才用 `body`。每个候选用一个稳定的 `request_id`；同一 `request_id` 重试时内容不变，内容变了就换新的。
5. **读回核对**：`wiki_get` 确认 revision、正文、元数据与相关内容确实如预期。连接中断、不确定是否已提交时先 `wiki_operation(request_id)` 查回执，不重复创建。

`REVISION_CONFLICT` 时重读页面、基于新正文重算改动，不强写。`INVALID_INPUT` 返回具体字段时修候选，不要删掉用户内容来绕过。

## 服务端硬校验

这些与文体无关，任何入口都会拒绝：

- 标题必填且全库唯一；正文不能为空（只有标题的空骨架会被拒绝）。
- `summary` 不超过 160 字符（放元数据，不写进正文）。
- `status` 只有 `active` / `archived`；归档用 `wiki_update` 改 status，删除用 `wiki_delete`（软删，历史保留）。
- 正文 ≤ 8 MiB 纯文本；图片、PDF、附件一律先上对象存储，正文只放 URL，不内嵌 `data:`。
- 调用身份的权限、`expected_revision`（CAS）、`request_id` 幂等；`protected_by` 置了别的 actor 的页不能改。

以下是产品约定，由呈现层消费，不是保存门槛，但写错了读者会看到坏页：

- `## 相关内容` 若存在：全页唯一、位于正文末尾；每行 `- [标题](/w/w-xxxxxx)：一句关联说明`（全角冒号）；只指向已存在的 Wiki，按 ID 去重。不用裸 URL、嵌套列表或段落串联。
- 库内链接用 `[[标题]]` 或 `/w/<id>`；`相关内容` 是库内关联，`References` 是事实依据（外部出处），两者不混用。
- 有据可查的内容把出处填进 `sources`（URL 或 file:line）；转写页在正文 References 里写明原始材料。

## 修改已有页

只在用户明确委托的范围内改动。既有个人思考、批注与讨论沉淀保留；可以移动并注明归属，不覆盖、不重复追加整篇。缺失的分区不因为"默认结构里有"就自行补齐。

## 选文体

按内容选择，读对应 reference 后再写：

| 内容 | reference |
|---|---|
| 深入讲懂一个概念（教学） | [references/concept-reading.md](references/concept-reading.md) |
| 一页一个可引用的概念定义 | [references/atomic-concept.md](references/atomic-concept.md) |
| 整理文章、访谈、讲稿等原始材料 | [references/material-note.md](references/material-note.md) |
| 论文全文翻译与导读 | [references/paper-reading.md](references/paper-reading.md) |
| 用户想法与讨论沉淀 | [references/idea.md](references/idea.md) |
| 索引、研究记录、创作及其他 | [references/free.md](references/free.md) |
| 需要"拖动参数看变化"的图 | [references/interactive-figures.md](references/interactive-figures.md) |

## 提交前自查

- 摘要忠实于正文；正文不重复页面标题、摘要或来源 header。
- 章节标题不带"整理者""清洗后"之类的过程标签；运行记录留在工作记录，不进正文。
- 读者视角通读：有没有未解释就使用的术语、符号或推理步骤。删空话，不删理解所必需的解释。
- 每条关联说明具体、有阅读价值；链接目标实际读过。
- 模型自报"已检查"不算验收；以读回的页面为准。
