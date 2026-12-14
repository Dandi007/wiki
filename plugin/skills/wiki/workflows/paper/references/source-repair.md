# 可信源提取修复

当 PDF 页图或可提取文本与 OCR 阅读视图不一致时，先停止该处译文交付。模型给出疑点不构成修复依据；协调者须读取原 PDF 对应页图，并在可用时交叉核对 PDF 文本。保留页码、错误片段、正确片段与实际证据引用；无法确认时保留缺口，不猜公式。

## 主机配置与 manifest

Capture Worker 从管理员配置的绝对目录 `INGEST_PAPER_REPAIRS_DIR` 读取修复记录，文件名为：

```text
sha256(account_id + '\0' + original_sha256) + '.json'
```

这里 `\0` 是一个 NUL 字符，不是反斜杠与数字零两个字符。哈希使用 UTF-8 字节。账号 ID 与原件 SHA256 必须来自当前任务及已封存 PDF；不得用 Wiki page id 或提取文本哈希代替原件哈希。

当前 schema 为严格的 version 1：

| 字段 | 含义 |
|---|---|
| `version` | 整数 `1` |
| `account_id` | 当前任务真实账号 ID |
| `original_sha256` | 原 PDF 字节的 SHA256，64 位小写十六进制 |
| `baseline_source_sha256` | 修复前 Worker `PackageSource.html` 阅读视图字符串的 UTF-8 SHA256；不是重新抽取一次 PDF 后得到的文本哈希 |
| `patches` | 1–100 个补丁对象，不接受额外字段 |
| `patches[].from` | 原始 baseline 中精确定位的非空片段，须恰好出现一次 |
| `patches[].to` | 经原 PDF 核实的非空替换片段，不能与 from 相同 |
| `patches[].pages` | 非空正整数页码数组，每个页码须存在于来源 coverage 中且不能重复 |
| `patches[].evidence` | 非空证据说明，写清原 PDF 页码、实际核对方式及证据引用 |

补丁都针对同一个原始 baseline 定位，区间不得重叠；服务按位置逆序替换，不把前一个补丁产出的文字继续当作下一个补丁的命中对象。from 零次或多次命中、错误账号/原件/baseline hash、无效页码或不合规文件均应拒绝，不能退回模糊替换。

目录与文件不能允许 group/other 写入，manifest 文件不能是符号链接，大小不得超过 1,000,000 字节。推荐目录 0700、文件 0600。没有配置目录或没有当前原件对应文件时维持原流程；发现无效文件时必须处理实际 `PAPER_REPAIR_*` 错误，不能删除校验字段强行续跑。

## 审计、重审与续跑

只修复供模型阅读的派生视图，不覆盖原 PDF、原始资源字节或封存 manifest。派生 DOM 与读取文本应一致；`source_overview.source_repair` 记录修复 manifest、baseline 与修复后文本哈希，以及页码和 `evidence_sha256`；对模型不暴露证据全文或路径。原 manifest 仍须填写完整 evidence，供协调者保留审计。可通过 `resource_read` 的 `source-repair-baseline` 读取原 baseline 供复核。

程序只证明身份绑定、定位与替换可复现，不能证明 evidence 内容真实。协调者核实证据后发布 manifest，模型仍须对修复后的源文与译文进行独立核对。源视图变化应触发受影响草稿的重新生成或核验；不直接编辑 ledger，不沿用旧哈希的“已通过”状态。

修复存在时不能仅凭“原 PDF hash 相同”自动 reuse 已有页；需要对修复视图重新审查并在正式授权范围内升级原页，不创建副本。继续同一个 capture 的正式重处理流程，不新造材料身份或复制成另一论文页。若先前已经进入 `needs_reconciliation` 终态，通过正式重处理产生新的 `processing_revision`，保留旧终态回执；不能用修改原请求正文、覆盖回执或盲目重试旧终态来续跑。内容规范仍是 wiki:author 的 paper-reading，修复配置不授予任何 Wiki 写权限。

## 多模型批次的权限边界

修复目录由协调者/管理员控制，不能挂载给模型写入，也不能让论文 worker 自行批准疑似 OCR 更正。Worker 回传疑点及证据候选，由协调者按账号、原件和 baseline 去重、核实并发布。批次记录修复 manifest 哈希、证据、受影响分段及复核结果；只续处理失效部分，不编辑 Wiki 数据文件或 ledger 绕过正常管线。

# References

- Capture Worker `src/paper-repairs.ts`：`PaperRepairManifest`、`paperRepairFilename`、`repairPaperText`、`applyPaperRepairs`。
- Capture Worker `src/package-source.ts`：修复阅读视图、baseline 资源与 source_repair 回执。
- [批次与恢复](batch-resume.md)：材料身份、唯一所有者及续跑记录。
- [验收样例](evaluation.md)：错误源文拦截与可信修复验证。
