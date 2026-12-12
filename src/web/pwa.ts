/**
 * PWA 装配面：manifest、Service Worker 版本、预缓存清单。
 *
 * 三条设计约束：
 *
 * 1. **版本由内容算，不由人填**。Service Worker 的更新触发条件是
 *    `sw.js` 的字节变化——如果版本号是手写常量，改了 CSS 忘了改版本，
 *    用户就永远拿旧样式。所以这里对预缓存资产取 sha256，把摘要注入
 *    进 sw.js 的源码里：资产一变，sw.js 的字节就变，浏览器自然发现更新。
 *
 * 2. **manifest 由服务端下发**，不是静态文件——start_url / scope 要跟
 *    实际部署的 origin 走，写死会在换域名时静默失效。
 *
 * 3. 预缓存清单**显式列举**，不扫目录。扫目录会把将来新增的大资产
 *    （比如富页用的 mermaid）悄悄塞进安装期缓存，让首次装机变慢。
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** 安装期就要拿到的资产：没有它们页面不成形 */
export const PRECACHE = ["/", "/offline", "/static/app.css", "/static/reading-fonts.css", "/static/pwa.js", "/static/reading.js", "/static/lightbox.js", "/static/ui.js"] as const;

/** 参与版本计算的本地文件（相对 src/） */
const VERSIONED_FILES = [
  "../../static/reading-fonts.css",
  "../../static/app.css",
  "../../static/pwa.js",
  "../../static/reading.js",
  "../../static/lightbox.js",
  "../../static/ui.js",
  "../../static/sw.js",
  // 不在 PRECACHE 里（只有画图的页面才用它），但改了同样得让人拿到新的
  "../../static/mermaid-init.js",
  "../../static/interactive.js",
];

function read(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
}

/**
 * 资产版本 = 所有前端文件内容的 sha256 前 12 位。
 * 启动时算一次；文件在运行中不会变（改了要重启服务，与 systemd 部署一致）。
 */
export const ASSET_VERSION: string = (() => {
  const h = createHash("sha256");
  for (const f of VERSIONED_FILES) h.update(read(f));
  return h.digest("hex").slice(0, 12);
})();

export interface ManifestOpts {
  /** 站点显示名 */
  name?: string;
  shortName?: string;
}

export function buildManifest(opts: ManifestOpts = {}): Record<string, unknown> {
  return {
    name: opts.name ?? "知识库 wiki",
    short_name: opts.shortName ?? "wiki",
    description: "个人知识库：为 agent 维护的内容准备的极简长文阅读器。",
    // 相对路径 —— 跟着实际 origin 走，换域名不用改代码
    start_url: "/",
    scope: "/",
    id: "/",
    display: "fullscreen",
    orientation: "any",
    background_color: "#fbfbfa",
    // 与页面顶栏同色：standalone 下 Android 的标题栏才不会割出一条绿边
    theme_color: "#fbfbfa",
    lang: "zh-CN",
    dir: "ltr",
    icons: [
      { src: "/static/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/static/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      // maskable 与 any 用同一张：图形本来就画在中心 80% 安全区内，
      // 被裁成圆角/圆形都不会切到内容
      { src: "/static/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "搜索", short_name: "搜索", url: "/search", description: "全库检索" },
      { name: "工作目录", short_name: "目录", url: "/folders", description: "只读浏览工作目录" },
    ],
  };
}

/** 把版本与预缓存清单注入 sw.js 源码。占位符不存在就是装配出错，直接抛。 */
export function swSource(): string {
  const src = read("../../static/sw.js");
  if (!src.includes("__WIKI_VERSION__") || !src.includes("__WIKI_PRECACHE__")) {
    throw new Error("sw.js 缺少注入占位符（__WIKI_VERSION__ / __WIKI_PRECACHE__）");
  }
  return src
    .replace("__WIKI_VERSION__", ASSET_VERSION)
    .replace("__WIKI_PRECACHE__", JSON.stringify(PRECACHE.map(u => u.startsWith("/static/") ? `${u}?v=${ASSET_VERSION}` : u)));
}
