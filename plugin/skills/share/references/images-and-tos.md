# 全文长图与公开下载

## 渲染

正文保存在任务 runtime 目录的 `article.md`，原图下载在同目录或其子目录，以相对路径引用。渲染器禁止网络图片与 raw HTML，避免静默漏图、远端脚本和任意本机文件读取。原文含 HTML 时先转换为等义 Markdown 格式，并对照 `source.md` 核验。

依赖按项目现有环境复用；没有时在 runtime 下建 venv，安装 `markdown-it-py` 与 `playwright`。浏览器可复用系统 Chrome，或在该 venv 运行 `python -m playwright install chromium`。不修改系统 Python。

从 skill 目录调用（路径按本次目录实际填写，不复制占位符执行）：

```bash
<渲染环境>/bin/python scripts/render_article.py \
  --input <任务目录>/article.md --output <任务目录>/article.png --paged
# 需要复用系统浏览器时追加 --browser <Chrome可执行路径>
```

默认输出 2160px 宽的高清分页图：720px CSS 窄版、26px 正文、3× 像素密度。`--paged` 根据真实段落高度分页，标题跟随下一块，页脚带编号，并校验合并文本与全文一致；超长段落独占一页，不裁切。附带 `.pages.json` 清单。机器必须有中文字体，检查实际图片，缺字时补字体。

长文章优先交付分页图，避免聊天软件或图片查看器把超长图整体缩小。需要单张全文时，另运行一次不带 `--paged` 的命令，`--scale 2` 可限制超长图的总像素；明确它适合下载后放大查看，不用整张缩略预览验收可读性。不要仅把旧 PNG 放大，要从 Markdown/HTML 以目标像素密度重新渲染。


检查手机阅读尺度的开头、中间与结尾，特别是代码、表格、原图、原文结尾。`render_article.py` 保证加载检查，但不能替代人工目视核验。

## TOS

优先复用已经配置的上传环境；脚本只接受环境变量，不读写凭证文件，也不把凭证作为 CLI 参数。需要发现本机配置且已安装 Memory 时，经 memory MCP 读取 `tos-public-download-bucket`与 `volcengine-api-access`，获取当前 bucket、region、凭证入口。Memory 是可选的配置发现来源，不是 Wiki 的安装依赖；无上传配置时保留本地分享稿与图片，说明缺少的配置，不猜凭据或桶。

执行时先核对配置卡片与服务实况获取公开下载桶与区域。不要用 restic 备份桶或私有视频桶。原生 SDK 使用 `tos-<region>.volces.com`，不使用 `tos-s3-…`。

上传依赖 `tos` Python SDK，可复用 volcengine 已有 venv。本机位置是运行态事实，以该 skill/事实卡为准；不要把整套云工具打包进本 skill。

```bash
<TOS环境>/bin/python scripts/publish_images.py <任务目录>/article.png \
  --bucket <公开桶> --region <区域> \
  --prefix article-share/<随机任务标识> \
  --receipt <任务目录>/publish.json
```

用户请求公开分享已授权该任务产物上传；不需要逐文件再问。无公开分享授权的单纯“整理”请求，只产本地稿件，上传前询问是否公开。工具不发送消息给其他人。

上传器只接受 PNG，对象名含顺序和 SHA256；对同一对象重试不会更换内容。每个对象上传后立即写回执，然后匿名下载校验。回执中 `verified:false` 表示尚未验证，不能作为完成证据。失败保留回执、修复后用同一前缀重跑；不改 bucket policy/ACL 来绕过失败。

测试可使用明确标注、不含用户内容的原创样例；有上传测试授权才上传。不要为演示而创建正式 Wiki 页。

# References

- 当前安装的 `volcengine` skill 与对应 errors.md。
- memory card `tos-public-download-bucket`（如已配置）。
- memory card `volcengine-tos-sdk-endpoint-gotcha`（m-decae3）。
- 本地官方 `tos` SDK 的 `TosClientV2.put_object_from_file` 签名。
