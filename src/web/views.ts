/**
 * 页面外壳与视图。
 *
 * 家规：vanilla，无框架。禁令：不把全量索引 / 链接图内联进每页；CSS 走共享静态资源。
 *
 * 这一版把「阅读器」当成唯一的产品形态：壳只有三个入口（Wiki / 工作目录 / 搜索），
 * 阅读页围绕正文加一个宽屏目录，其余一律做减法。
 */
import type { Page, Store } from "../domain/store.js";
import { groupByDay, type HomeItem } from "../domain/recent-pages.js";
import { sections, relatedMarkdown } from "../domain/related-content.js";
import { renderMarkdown } from "./render.js";
import { ASSET_VERSION } from "./pwa.js";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type NavKey = "home" | "search" | "none";

/** 两个入口，顶栏与底栏共用同一份真相。 */
const NAV: Array<{ key: Exclude<NavKey, "none">; href: string; label: string; icon: string }> = [
  { key: "home", href: "/", label: "Wiki", icon: '<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H10v14H5.5A1.5 1.5 0 0 1 4 15.5v-11Z"/><path d="M10 3h4.5A1.5 1.5 0 0 1 16 4.5v11a1.5 1.5 0 0 1-1.5 1.5H10"/>' },
  { key: "search", href: "/search", label: "搜索", icon: '<circle cx="9" cy="9" r="5.5"/><path d="m13.5 13.5 3.5 3.5"/>' },
];

/** 底部标签栏。只在窄屏露面（CSS 决定）。 */
function tabBar(active: NavKey): string {
  const items = NAV.map(
    (n) => `<a class="tab${n.key === active ? " active" : ""}" href="${n.href}"${n.key === active ? ' aria-current="page"' : ""}>
      <svg viewBox="0 0 20 20" aria-hidden="true">${n.icon}</svg><span>${n.label}</span>
    </a>`,
  ).join("");
  return `<nav class="tabbar" aria-label="主导航">${items}</nav>`;
}

/** 桌面顶栏的同样的三个入口 */
function topNav(active: NavKey): string {
  return `<span class="topnav">${NAV.map(
    (n) => `<a class="navlink" href="${n.href}"${n.key === active ? ' aria-current="page"' : ""}>${n.label}</a>`,
  ).join("")}</span>`;
}

/**
 * 首屏主题。**必须内联在样式表之前**——否则先按亮色画一帧、
 * 再被脚本改成暗色，每次打开暗色阅读都在闪一下白。
 * 只做一件事：把 localStorage 里的选择落到 `<html data-theme>`，没有选择就跟随系统。
 */
const THEME_BOOT = `<script>(function(){try{var t=localStorage.getItem("wiki.theme");if(t!=="light"&&t!=="sepia"&&t!=="dark"){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t;if(localStorage.getItem("wiki.toc")==="collapsed"){document.documentElement.dataset.toc="collapsed"}}catch(e){document.documentElement.dataset.theme="light"}})()</script>`;

export interface ShellOpts {
  nav?: NavKey;
  bodyClass?: string;
  /** 追加在 </head> 前的标签（样式表、vendor 脚本） */
  head?: string;
  /** 追加在 body 末尾的脚本 */
  scripts?: string;
}

export function renderShell(title: string, main: string, opts: ShellOpts = {}): string {
  const nav = opts.nav ?? "none";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<!-- viewport-fit=cover：不加的话 env(safe-area-inset-*) 恒为 0，刘海与 home indicator 会压住内容。
     这里**不再关掉缩放**——阅读长文时双指放大是基本能力，之前为了「去网页感」
     关掉它，代价是读不清小字。 -->
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · wiki</title>
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fbfbfa">
${THEME_BOOT}
<link rel="stylesheet" href="/static/app.css?v=${ASSET_VERSION}">
<script>window.__wikiAssetVersion="${ASSET_VERSION}";</script>
<script src="/static/ui.js?v=${ASSET_VERSION}" defer></script>
<!-- crossorigin="use-credentials"：manifest 默认以 credentials:omit 拉取，
     站点在 gate-auth 后面时会因为不带 cookie 被重定向到登录页，装机静默失败 -->
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="/static/icons/apple-touch-icon.png">
<link rel="icon" href="/static/icons/icon-192.png" sizes="192x192" type="image/png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="wiki">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
${opts.head ?? ""}
</head>
<body class="${esc(opts.bodyClass ?? "")}">
<header class="topbar">
  <a class="brand" href="/">Wiki</a>
  ${topNav(nav)}
  <button type="button" id="install" class="install" hidden>装到主屏</button>
</header>
<main>${main}</main>
${tabBar(nav)}
<script src="/static/pwa.js?v=${ASSET_VERSION}" defer></script>
${opts.scripts ?? ""}
</body>
</html>`;
}

/** ISO → 本地（Asia/Shanghai）"YYYY-MM-DD HH:mm"；不是时间串就原样给 */
export function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(/\//g, "-").replace(",", "");
}

/** 阅读页标题下只留一行日期，不带时刻；拿不到有效日期就返回空串（行整条不画）。 */
export function fmtDay(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(fmtDate(iso));
  return m ? m[1]! : "";
}

const STAR_ICON = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M10 2.5l2.3 4.9 5.2.7-3.8 3.7.9 5.2L10 14.5 5.4 17l.9-5.2L2.5 8.1l5.2-.7z"/></svg>';

/**
 * 收藏按钮。首页每行与阅读页操作区共用：ui.js 按 data-favorite 接管点击，
 * 状态只看 aria-pressed；withLabel 时带「收藏 / 已收藏」文字（`···` 菜单用）。
 */
export function favoriteButton(id: string, favorite: boolean, withLabel = false): string {
  const title = favorite ? "取消收藏" : "收藏";
  return `<button type="button" class="${withLabel ? "tb-btn star-tb" : "star"}" data-favorite="${esc(id)}" aria-pressed="${favorite}" aria-label="${title}" title="${title}">${STAR_ICON}${withLabel ? `<span class="label">${favorite ? "已收藏" : "收藏"}</span>` : ""}</button>`;
}

/** frontmatter.sources 里的外部出处；非 URL 的照原样展示，不当链接。 */
function sourceLinks(page: Page): string {
  const sources = (Array.isArray(page.frontmatter["sources"]) ? (page.frontmatter["sources"] as unknown[]) : []).filter((x): x is string => typeof x === "string");
  return sources
    .map((u) => (/^https?:\/\//.test(u) ? `<a href="${esc(u)}" rel="noreferrer">${esc(u.replace(/^https?:\/\//, "").slice(0, 60))} <span aria-hidden="true">↗</span></a>` : `<span>${esc(u)}</span>`))
    .join("");
}

/**
 * `···` 菜单里的折叠元信息。阅读页默认不展示审计字段，
 * 但排查与溯源时仍需一条路能拿到：id / 类型 / 创建者 / 修改者 / 外部来源。
 */
function menuInfo(page: Page): string {
  const created = page.createdBy || "未知";
  const updated = page.updatedBy || created;
  const sources = sourceLinks(page);
  return `<details class="page-info">
    <summary>页面信息</summary>
    <dl>
      <div><dt>id</dt><dd><code>${esc(page.id)}</code></dd></div>
      <div><dt>类型</dt><dd>${esc(page.type)}</dd></div>
      <div><dt>创建者</dt><dd>${esc(created)}</dd></div>
      <div><dt>修改者</dt><dd>${esc(updated)}</dd></div>
      ${sources ? `<div><dt>来源</dt><dd class="page-info-sources">${sources}</dd></div>` : ""}
    </dl>
  </details>`;
}

/** 阅读页的 `···` 菜单：源码、导出、折叠元信息。 */
function moreMenu(page: Page, favorite: boolean): string {
  return `<div class="page-menu" id="page-menu" role="group" aria-label="更多操作" hidden>
    <div class="menu-fav">${favoriteButton(page.id, favorite, true)}</div>
    <a class="menu-item" href="/w/${esc(page.id)}?view=src">查看源码</a>
    <a class="menu-item" href="/w/${esc(page.id)}/export.md" data-export-url="/w/${esc(page.id)}/export.md" download>导出 Markdown</a>
    ${menuInfo(page)}
  </div>`;
}

/**
 * 正文首个 h1 是否与页标题重复。存量页里 70% 是这样，
 * 因为写作习惯就是正文开头再写一遍标题。
 *
 * 处理方式：去掉**渲染产物**里那个重复的 h1，保留外壳标题。
 * 渲染是投影，可以选择不显示什么；源内容一个字节不动。
 */
function bodyRepeatsTitle(body: string, title: string): boolean {
  const m = body.replace(/^\s+/, "").match(/^#\s+(.+)/);
  if (!m?.[1]) return false;
  const norm = (s: string) => s.replace(/[\s：:·\-—_]/g, "").toLowerCase();
  return norm(m[1]) === norm(title);
}

/**
 * 文末延伸阅读：只在 `## 相关内容` 真的有内容时渲染。
 * 空占位（「暂无相关内容」）是纯噪音，宁可什么都不画。
 */
export function renderRelated(page: Page, store: Store): string {
  const md = relatedMarkdown(page.body);
  if (!md.replace(/<!--[\s\S]*?-->/g, "").trim()) return "";
  const content = renderMarkdown(md, { resolveTitle: (t) => store.resolveTitle(t) });
  return `<section class="related-content" id="related-content"><div class="related-heading"><h2>相关内容</h2></div>${content}</section>`;
}

export interface TocEntry {
  level: 2 | 3;
  id: string;
  label: string;
}

/**
 * 从**渲染产物**里取 h2/h3 建目录。
 *
 * 为什么不从 Markdown 源取：锚点 id 是渲染时生成并去重的（render.ts），
 * 从源里再算一遍就是第二份真相，两遍算法漂一点，点目录就跳错地方。
 */
export function tocOf(html: string): TocEntry[] {
  const out: TocEntry[] = [];
  const re = /<h([23])(\s[^>]*)?>([\s\S]*?)<\/h\1>/gi;
  for (const m of html.matchAll(re)) {
    const attrs = m[2] ?? "";
    const id = /\bid="([^"]+)"/i.exec(attrs)?.[1];
    if (!id) continue;
    const label = m[3]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!label) continue;
    out.push({ level: Number(m[1]) as 2 | 3, id, label });
  }
  return out;
}

const TOC_CLOSE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';
const TOC_OPEN_ICON = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 5.5h12M4 10h9M4 14.5h11"/></svg>';

function tocNav(entries: TocEntry[]): string {
  if (entries.length < 2) return "";
  const items = entries
    .map((e) => `<li class="toc-l${e.level}"><a href="#${esc(e.id)}" data-toc-target="${esc(e.id)}">${esc(e.label)}</a></li>`)
    .join("");
  return `<aside class="toc-rail" id="toc-rail" aria-label="目录"><nav class="toc"><div class="toc-head"><p class="toc-title">目录</p><button type="button" class="toc-close" data-toc-toggle aria-expanded="true" aria-controls="toc-rail" aria-label="收起目录" title="收起目录">${TOC_CLOSE_ICON}</button></div><ol>${items}</ol></nav></aside><button type="button" class="toc-reopen" data-toc-toggle aria-expanded="true" aria-controls="toc-rail" aria-label="展开目录" title="展开目录">${TOC_OPEN_ICON}</button>`;
}

export function renderReadBody(page: Page, store: Store): string {
  const related = sections(page.body).find((s) => s.name === "相关内容");
  const splitRelated = related && related.end === page.body.length ? related : null;
  const body = splitRelated ? page.body.slice(0, splitRelated.start) : page.body;
  let html = renderMarkdown(body, {
    resolveTitle: (t) => store.resolveTitle(t),
    adjacentFootnotes: page.frontmatter.template === "paper-reading",
  });
  // 重复时去掉**渲染产物**里那个 h1，保留外壳标题——这样摘要与元信息的
  // 视觉顺序才对（标题 → 摘要 → 元信息 → 正文）。源内容一个字节没动。
  if (!page.frontmatter.template && bodyRepeatsTitle(page.body, page.title)) {
    html = html.replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/, "");
  }
  return html;
}

/** `Aa` 阅读设置面板。字体 / 字号 / 主题三件事收在一个浮层里。 */
function readingPanel(): string {
  return `<div class="reading-controls" id="reading-pop" role="group" aria-label="阅读设置" hidden>
    <div class="row"><span>主题</span><div class="seg">
      <button type="button" data-theme-choice="auto" aria-pressed="false">自动</button><button type="button" data-theme-choice="light" aria-pressed="true">亮</button><button type="button" data-theme-choice="sepia" aria-pressed="false">暖</button><button type="button" data-theme-choice="dark" aria-pressed="false">暗</button>
    </div></div>
    <div class="row"><span>字体</span><div class="seg"><button type="button" data-reading-font="serif" aria-pressed="true">宋体</button><button type="button" data-reading-font="sans" aria-pressed="false">黑体</button></div></div>
    <div class="row"><span>字号</span><div class="seg"><button type="button" data-reading-size="-1" aria-label="缩小正文字号">A−</button><output class="reading-size" aria-live="polite"></output><button type="button" data-reading-size="1" aria-label="放大正文字号">A＋</button></div></div>
  </div>`;
}

/** 桌面端：标题行右侧的极简操作区。收藏 / Aa / ···。 */
function pageActions(page: Page, favorite: boolean): string {
  return `<div class="page-actions" aria-label="页面操作">
    ${favoriteButton(page.id, favorite)}
    <button type="button" class="tb-btn reading-toggle" aria-expanded="false" aria-controls="reading-pop" aria-label="阅读设置" title="字体、字号与主题"><span class="aa">Aa</span></button>
    <button type="button" class="tb-btn more-toggle" data-more-toggle aria-expanded="false" aria-controls="page-menu" aria-haspopup="true" aria-label="更多操作" title="更多"><span aria-hidden="true">···</span></button>
  </div>`;
}

/** 移动端：返回 / 标题 / Aa / ···，收藏收进菜单，不再多一排按钮。 */
function readbar(page: Page): string {
  return `<div class="readbar" aria-label="页面操作">
    <a class="readbar-back" href="/" aria-label="返回首页">‹</a>
    <span class="readbar-title">${esc(page.title)}</span>
    <button type="button" class="tb-btn reading-toggle" aria-expanded="false" aria-controls="reading-pop" aria-label="阅读设置"><span class="aa">Aa</span></button>
    <button type="button" class="tb-btn more-toggle" data-more-toggle aria-expanded="false" aria-controls="page-menu" aria-haspopup="true" aria-label="更多操作"><span aria-hidden="true">···</span></button>
  </div>`;
}

export function renderReadView(page: Page, store: Store): string {
  const html = renderReadBody(page, store);
  const toc = tocOf(html);
  const backs = store.backlinksOf(page.id);
  const backHtml = backs.length
    ? `<section class="backlinks"><h2>提及此页 (${backs.length})</h2><ul>${backs
        .map((b) => `<li><a href="/w/${encodeURIComponent(b.fromId)}">${esc(b.fromTitle)}</a></li>`)
        .join("")}</ul></section>`
    : "";
  const badErr = page.error
    ? `<p class="notice error">此页 frontmatter 解析有问题：${esc(page.error)}。正文完好。</p>`
    : "";
  // 软删横幅：归档页仍可读（链接不该 404），但要说清它的身份
  const archived = page.archived
    ? `<p class="notice archived">此页已归档（软删）：不再出现在检索与列表里，内容与历史完整保留。</p>`
    : "";
  // 论文草稿只留极轻一行；正文之前不再有整块出处说明
  const paper = page.frontmatter["template"] === "paper-reading" && page.frontmatter["阅读状态"] !== "完整"
    ? `<p class="paper-hint" role="status">论文草稿：全文翻译尚未完成或尚待核对。</p>`
    : "";
  const day = fmtDay(page.updated);
  const updated = day ? `<p class="page-updated"><time datetime="${esc(page.updated)}">更新于 ${esc(day)}</time></p>` : "";
  const related = renderRelated(page, store);
  const tags = page.tags.length ? `<p class="page-tags">${page.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</p>` : "";
  // 文末只在真有东西可看时画一条分隔线；空占位一律不渲染
  const foot = related || backHtml || tags ? `<footer class="page-foot">${related}${backHtml}${tags}</footer>` : "";
  const favorite = (page.collections ?? []).includes("default");

  const main = `<div class="reader">
    ${readbar(page)}
    <div class="page-popovers">
      ${readingPanel()}
      ${moreMenu(page, favorite)}
    </div>
    <article class="prose${page.frontmatter.template === "paper-reading" ? " paper-reading" : ""}" data-page-id="${esc(page.id)}">
      <header class="page-head">
        <div class="page-head-top">
          <h1>${esc(page.title)}</h1>
          ${pageActions(page, favorite)}
        </div>
        ${updated}
        ${paper}
        ${archived}
        ${badErr}
      </header>
      <div class="wiki-body" id="wiki-body">${html}</div>
      ${foot}
    </article>
    ${tocNav(toc)}
  </div>`;

  return renderShell(page.title, main, {
    nav: "home",
    bodyClass: "page-read",
    head: `<link rel="stylesheet" href="/static/reading-fonts.css?v=${ASSET_VERSION}">${mathTags(html)}`,
    scripts: `            <script src="/static/interactive.js?v=${ASSET_VERSION}" defer></script>
        <script src="/static/reading.js?v=${ASSET_VERSION}" defer></script>
        <script src="/static/lightbox.js?v=${ASSET_VERSION}" defer></script>
        ${mermaidTags(html)}`,
  });
}

/**
 * 数学公式的样式只在这一页真有公式时才引。
 * 服务端已经把公式渲染成成品 HTML 了，这里只差一份 CSS。
 */
export function mathTags(html: string): string {
  if (!html.includes('class="katex')) return "";
  return `<link rel="stylesheet" href="/static/vendor/katex.min.css?v=${ASSET_VERSION}">`;
}

/**
 * mermaid 只在这一页真的画图时才加载 —— 那个包 3.3MB。
 * 两个 defer 脚本按文档顺序执行，所以 init 一定跑在库之后。
 */
export function mermaidTags(html: string): string {
  if (!html.includes('class="mermaid"')) return "";
  return `<script src="/static/vendor/mermaid.min.js" defer></script>
    <script src="/static/mermaid-init.js?v=${ASSET_VERSION}" defer></script>`;
}

/** 源码页是审计面：id / 类型 / 标签 / 创建者 / 修改者 / 来源一个不少。 */
function sourceAudit(page: Page): string {
  const created = page.createdBy || "未知";
  const updated = page.updatedBy || created;
  const tags = page.tags.length ? page.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(" ") : "<span>—</span>";
  const sources = sourceLinks(page);
  return `<dl class="source-meta">
    <div><dt>id</dt><dd><code>${esc(page.id)}</code></dd></div>
    <div><dt>类型</dt><dd>${esc(page.type)}</dd></div>
    <div><dt>标签</dt><dd>${tags}</dd></div>
    <div><dt>创建者</dt><dd>${esc(created)}</dd></div>
    <div><dt>修改者</dt><dd>${esc(updated)}</dd></div>
    <div><dt>更新时间</dt><dd>${esc(fmtDate(page.updated))}</dd></div>
    ${sources ? `<div><dt>来源</dt><dd class="source-links">${sources}</dd></div>` : ""}
  </dl>`;
}

export function renderSourceView(page: Page): string {
  return renderShell(
    page.title,
    `<div class="reader"><article class="prose">
      <p class="source-back"><a href="/w/${esc(page.id)}">← 返回阅读</a></p>
      <h1>${esc(page.title)} <small>源码</small></h1>
      ${sourceAudit(page)}
      <pre class="source"><code>${esc(page.raw)}</code></pre>
    </article></div>`,
    { nav: "home", bodyClass: "page-read" },
  );
}

interface ListData {
  total: number;
  items: Array<Omit<HomeItem, "favorite" | "updatedBy"> & { updatedBy?: string; favorite?: boolean }>;
}

export interface ResumeCard {
  id: string;
  title: string;
  /** 0–1 */
  ratio: number;
  at: string;
}

/**
 * 「继续读」。位置存在服务端，所以桌面读一半、手机打开就能接上。
 * 进度显示成百分比而不是「上次看到第 N 屏」——后者在换了字号/屏宽之后就是假的。
 */
function resumeCard(r: ResumeCard | null): string {
  if (!r) return "";
  const pct = Math.round(Math.min(1, Math.max(0, r.ratio)) * 100);
  return `<a class="resume" href="/w/${encodeURIComponent(r.id)}?at=${r.ratio.toFixed(3)}">
    <span class="resume-k">继续读</span>
    <span class="resume-t">${esc(r.title)}</span>
    <span class="resume-p" aria-label="上次读到 ${pct}%"><span class="bar"><i style="width:${pct}%"></i></span>${pct}%</span>
  </a>`;
}

function homeRow(p: ListData["items"][number]): string {
  return `<li>
        ${favoriteButton(p.id, p.favorite === true)}
        <a class="t" href="/w/${encodeURIComponent(p.id)}">${esc(p.title)}</a>
        <span class="d">${esc(fmtDate(p.updated))}</span>
        ${p.summary ? `<span class="s">${esc(p.summary)}</span>` : ""}
      </li>`;
}

/**
 * 首页按区域排：继续读 → 收藏夹（全量）→ 按更新日期分组（今天 / 昨天 / 日期）。
 * `now` 只为测试可控。
 */
export function renderIndexPage(
  data: ListData,
  stats: Record<string, number>,
  resume: ResumeCard | null = null,
  favorites: ListData["items"] = [],
  now: Date = new Date(),
): string {
  const favSection = `<section class="group fav">
        <h2>★ 收藏夹 <small>${favorites.length} 页</small></h2>
        ${favorites.length ? `<ul class="pagelist home">${favorites.map(homeRow).join("")}</ul>` : `<p class="empty">还没有收藏。在列表或阅读页点 ☆ 即可加入。</p>`}
      </section>`;
  const daySections = groupByDay(data.items, now)
    .map((g) => `<section class="group">
        <h2>${esc(g.label)}${g.label !== g.day && g.day ? ` <small>${g.day}</small>` : ""} <small>${g.items.length} 页</small></h2>
        <ul class="pagelist home">${g.items.map(homeRow).join("")}</ul>
      </section>`)
    .join("");
  return renderShell(
    "首页",
    `<section class="prose home">
      <h1>知识库</h1>
      ${resumeCard(resume)}
      <p class="stats">${stats["pages"] ?? 0} 页 · ${stats["links"] ?? 0} 条链接</p>
      ${favSection}
      ${daySections}
      <p class="muted">共 ${data.total} 页，此处只列最近 ${data.items.length} 条；收藏夹不受此限。索引按需拉，不整库内联。</p>
    </section>`,
    { nav: "home" },
  );
}

export interface QuickResults {
  mode: string;
  degraded: boolean;
  degradedReason: string | null;
  total: number;
  items: Array<{ id: string; title: string; summary: string; snippet: string }>;
}

/**
 * 即时全文检索。
 *
 * 检索模式一等可见：历史上向量臂两次静默死亡都因为它藏在注释里
 * （宪法第八条：降级与失败如实可见）。
 */
export function renderSearchPage(opts: { q: string; quick: QuickResults | null }): string {
  const { q, quick } = opts;
  const form = `<form class="searchform" method="get" action="/search" role="search">
    <div class="searchbar">
      <input type="search" name="q" value="${esc(q)}" placeholder="搜索全库…" aria-label="搜索" autofocus>
      <button type="submit">搜索</button>
    </div>
  </form>`;

  let results = `<p class="muted">输入关键词即在全库范围内实时检索（FTS5 + 中文分词）。</p>`;
  if (quick) {
    const rows = quick.items
      .map(
        (h) => `<li>
        <a class="t" href="/w/${encodeURIComponent(h.id)}">${esc(h.title)}</a>
        <span class="s">${esc(h.summary)}</span>
        <span class="snip">${esc(h.snippet)}</span>
      </li>`,
      )
      .join("");
    results = `<section class="search-results">
      <p class="stats">「${esc(q)}」命中 ${quick.total} 条 <span class="mode" title="当前检索模式">mode: ${esc(quick.mode)}</span>${quick.degraded ? ` <span class="degraded">降级：${esc(quick.degradedReason ?? "检索能力受限")}</span>` : ""}</p>
      ${quick.items.length ? `<ul class="pagelist">${rows}</ul>` : `<p class="muted">没有匹配的页面。</p>`}
    </section>`;
  }

  return renderShell(q ? `搜索 ${q}` : "搜索", `<div class="reader"><article class="prose page-search">
      ${form}
      ${results}
    </article></div>`, { nav: "search", bodyClass: "page-search" });
}

/**
 * 离线兜底页。Service Worker 在网络不可达且缓存没命中时给出它。
 *
 * 写清楚「什么还能用」比写「你离线了」有用：已读过的页在缓存里，
 * 检索必须联网（它本来就是服务端能力）。
 */
export function renderOfflinePage(): string {
  return renderShell(
    "离线",
    `<section class="prose">
      <h1>现在连不上</h1>
      <p class="muted">读过的页还在本地缓存里，回退或从首页进去仍能打开。</p>
      <p class="muted">搜索要联网——它跑在服务端。</p>
      <p><a href="/">← 回首页</a></p>
    </section>`,
  );
}
