/**
 * Markdown -> reading view HTML renderer.
 *
 * Architectural invariants:
 *  - Never inline the full page index or link graph into every page.
 *  - Serve shared static assets (mermaid, highlight.js, katex) from same-origin.
 */
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import katex from "@vscode/markdown-it-katex";
import taskLists from "markdown-it-task-lists";
import hljs from "highlight.js";
import { sourceTables } from "./source-table.js";
import { adjacentFootnotes } from "./adjacent-footnotes.js";
import { sanitizeSvg } from "./svg-sanitize.js";

export interface RenderContext {
  /** 标题 → 稳定 id；解析不到返回 null，链接渲染成「待补页」 */
  resolveTitle(title: string): string | null;
  /** 阅读其他文档产品时，把相对材料链接映射到其阅读入口。 */
  resolveHref?(href: string): string;
  /** 论文阅读页将脚注放到首次引用段落后；普通页保持标准文末脚注。 */
  adjacentFootnotes?: boolean;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unwrapPlugin<T>(mod: T): T {
  if (typeof mod === "function") return mod;
  const def = (mod as { default?: T } | null | undefined)?.default;
  return typeof def === "function" ? def : mod;
}

function makeMd(): InstanceType<typeof MarkdownIt> {
  const md = new MarkdownIt({
    html: false, // 不放行裸 HTML —— 内容来自 agent，渲染面不做 HTML 逃逸口
    linkify: true,
    breaks: false,
    highlight(code, lang) {
      // mermaid 交给前端渲染，服务端只标记
      if (lang === "mermaid") {
        return `<pre class="mermaid">${escapeHtml(code)}</pre>`;
      }
      if (lang && hljs.getLanguage(lang)) {
        try {
          const out = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
          return `<pre class="hljs"><code class="language-${escapeHtml(lang)}">${out}</code></pre>`;
        } catch {
          /* 落到下面的纯文本分支 */
        }
      }
      return `<pre class="hljs"><code>${escapeHtml(code)}</code></pre>`;
    },
  });
  const defaultFence=md.renderer.rules.fence!;
  md.renderer.rules.fence=(tokens,idx,options,env,self)=>{
    const token=tokens[idx]!;
    const lang=token.info.trim().split(/\s+/)[0]?.toLowerCase()??"";
    if(lang==="svg"){
      /**
       * ` ```svg ` 是一等公民：消毒后内联成真正的图，源码收在 details 里。
       * 消毒不通过就**降级成普通代码块**——没把握安全画出来的图，
       * 不该赌，也不该假装它不存在。
       */
      const src=token.content;
      const clean=sanitizeSvg(src);
      if(!clean.ok) return `<pre class="hljs"><code class="language-svg">${escapeHtml(src)}</code></pre>`;
      return `<figure class="svg-block" data-svg-block><div class="svg-frame">${clean.svg}</div><details class="svg-source"><summary>查看 SVG 源码</summary><pre><code class="language-svg">${escapeHtml(src)}</code></pre></details></figure>`;
    }
    if(lang!=='html-interactive')return defaultFence(tokens,idx,options,env,self);
    // 源码始终是转义文本。浏览器只在隔离 iframe 中执行，绝不插入宿主 DOM。
    return `<figure class="interactive-block"><p class="interactive-status" role="status">交互图等待加载；也可展开源码阅读。</p><div class="interactive-host"></div><details><summary>查看交互图源码</summary><pre><code class="interactive-source">${escapeHtml(token.content)}</code></pre></details></figure>`;
  };
  // 用标准 Markdown 图片语法引用视频；保持 html:false，URL 不会变成任意 HTML。
  const defaultImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token=tokens[idx]!,src=String(token.attrGet("src")??"");
    let video=false;
    try {const url=new URL(src);video=url.protocol==="https:"&&!url.username&&!url.password&&(token.attrGet("title")==="video"||/\.(mp4|webm|ogv)$/i.test(url.pathname));}catch{}
    if(!video)return defaultImage(tokens,idx,options,env,self);
    const label=token.content||"视频",url=escapeHtml(src);
    return `<video controls preload="metadata" playsinline aria-label="${escapeHtml(label)}" src="${url}"></video><a href="${url}" rel="noreferrer">打开或下载视频：${escapeHtml(label)}</a>`;
  };
  md.use(sourceTables);
  md.use(unwrapPlugin(footnote));
  md.use(adjacentFootnotes);
  /**
   * Math formulas via server-side KaTeX (throwOnError: false so a single typo never 500s a page).
   */
  md.use(unwrapPlugin(katex), { throwOnError: false, errorColor: "#b45309" });
  /** Read-only GFM task lists */
  md.use(unwrapPlugin(taskLists), { enabled: false, label: true });

  /**
   * 表格单元格里的 `<br>`。
   *
   * `html: false` 会把它转义成字面的 `&lt;br&gt;`，单元格挤成一行
   * （实测「具身智能行业软硬件技术栈」那页 41 处）。
   * **只放行这一个标签**，用 inline rule 精确匹配 —— 不是把 html 打开，
   * 那等于给 agent 写的内容开一个 HTML 逃逸口。
   */
  md.inline.ruler.before("text", "br_tag", (state, silent) => {
    // 原文 HTML 表格的真实 br 已由 AST 重建；实体文本 &lt;br&gt; 必须保持字面。
    if (state.env?.sourceTableCell) return false;
    if (state.src.charCodeAt(state.pos) !== 0x3c /* < */) return false;
    const m = /^<br\s*\/?>/i.exec(state.src.slice(state.pos));
    if (!m) return false;
    if (!silent) state.push("hardbreak", "br", 0);
    state.pos += m[0].length;
    return true;
  });

  /**
   * Obsidian callout：`> [!note] 标题` —— 27 篇在用。
   * 不认它就退化成普通引用块，`[!note]` 还字面留在正文里。
   * 认出来给个 class，样式交给 app.css；类型名做白名单，
   * 不认识的按普通引用块处理（别让写错的语法变成一堆奇怪 class）。
   */
  const CALLOUTS = new Set(["note", "tip", "info", "warning", "caution", "danger", "example", "quote", "abstract", "success", "failure", "question", "bug", "todo", "important"]);
  const defaultBqOpen =
    md.renderer.rules.blockquote_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.blockquote_open = (tokens, idx, options, env, self) => {
    // 往后找这个引用块的第一段文字，看是不是 [!type] 开头
    for (let i = idx + 1; i < tokens.length && i < idx + 4; i++) {
      const t = tokens[i]!;
      if (t.type === "blockquote_close") break;
      if (t.type !== "inline") continue;
      const m = /^\[!([a-zA-Z]+)\]\s*/.exec(t.content);
      if (!m) break;
      const kind = m[1]!.toLowerCase();
      if (!CALLOUTS.has(kind)) break;
      // 把 [!type] 从正文里摘掉，剩下的是标题
      t.content = t.content.slice(m[0].length);
      if (t.children?.[0]?.type === "text") {
        t.children[0].content = t.children[0].content.replace(/^\[!([a-zA-Z]+)\]\s*/, "");
      }
      return `<blockquote class="callout callout-${kind}" data-callout="${kind}">`;
    }
    return defaultBqOpen(tokens, idx, options, env, self);
  };

  /**
   * 标题锚点 id。宽屏 Sticky 目录就是靠它跳转的——`h2`/`h3` 都算，
   * 因为长文真正的结构在二三级标题里（存量页的 h1 往往只是重复一遍页名）。
   *
   * id 从标题文本生成，同一页内去重（`-2`、`-3`…），空标题给 `section-n`。
   * 这条规则只影响**渲染产物**，源 Markdown 一个字节不动。
   */
  const headingIds = new WeakMap<object, Set<string>>();
  const defaultHeadingOpen =
    md.renderer.rules.heading_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!;
    const inline = tokens[idx + 1];
    const level = Number(token.tag.slice(1));
    if (level >= 2 && level <= 3 && inline?.type === "inline") {
      const seen = headingIds.get(env ?? MD) ?? new Set<string>();
      headingIds.set(env ?? MD, seen);
      const base = slugHeading(inline.content) || `section-${idx}`;
      let id = base;
      let n = 2;
      while (seen.has(id)) id = `${base}-${n++}`;
      seen.add(id);
      token.attrSet("id", id);
    }
    return defaultHeadingOpen(tokens, idx, options, env, self);
  };

  // 表格必须能横向滚动，页面本体不横向滚
  const defaultTableOpen =
    md.renderer.rules.table_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
    return `<div class="table-scroll">${defaultTableOpen(tokens, idx, options, env, self)}`;
  };
  const defaultTableClose =
    md.renderer.rules.table_close ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.table_close = (tokens, idx, options, env, self) => {
    return `${defaultTableClose(tokens, idx, options, env, self)}</div>`;
  };

  /**
   * 断链渲染成不可点的 `<span>`。
   *
   * **不能在预处理阶段直接拼 HTML 字符串**——`html: false` 会把我们自己
   * 注入的那段标签一并转义，读者看到的是一整行裸露的
   * `&lt;span class=&quot;wikilink-missing&quot;...`。实测全库 206 篇
   * （每一页只要有一条断链）都在这么显示。
   *
   * 改走 renderer：预处理只产出普通链接语法，href 打上哨兵前缀，
   * 到渲染这一步再换成 span。经过的是 markdown-it 自己的转义管道，
   * 不存在「自己注入的 HTML 被自己吃掉」这回事。
   */
  const linkStack: boolean[] = [];
  const defaultLinkOpen =
    md.renderer.rules.link_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = String(tokens[idx]!.attrGet("href") ?? "");
    if (href.startsWith(MISSING_HREF)) {
      linkStack.push(true);
      const target = decodeURIComponent(href.slice(MISSING_HREF.length));
      return `<span class="wikilink-missing" title="待补页：${escapeHtml(target)}">`;
    }
    linkStack.push(false);
    if (typeof env?.resolveHref === 'function') tokens[idx]!.attrSet('href', env.resolveHref(href));
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
  const defaultLinkClose =
    md.renderer.rules.link_close ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_close = (tokens, idx, options, env, self) => {
    if (linkStack.pop()) return "</span>";
    return defaultLinkClose(tokens, idx, options, env, self);
  };

  return md;
}

/** 标题 → 锚点 id：去掉行内标记，保留中英文与数字，其余压成 `-` */
function slugHeading(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 链接只留文字
    .replace(/[*_`~]/g, "")
    .replace(/&[a-z]+;|&#\d+;/gi, "")
    .trim()
    .toLowerCase()
    .replace(/[\s]+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

/** 断链的哨兵 href。渲染时被换成 span，不会有链接留在输出里 */
const MISSING_HREF = "#wiki-missing:";

/** markdown 链接文本里的 `[` `]` 不转义会把语法撑破 */
function escapeLinkLabel(s: string): string {
  return s.replace(/([\\[\]])/g, "\\$1");
}

const MD = makeMd();

/**
 * wikilink 预处理：在交给 markdown-it 之前把 `[[目标|别名]]` 换成普通链接。
 *
 * 用 links.ts 的解析（跳过代码区、认转义竖线），不是裸正则——
 * 否则 TOML 的 `[[tool.uv.index]]` 会被渲染成链接。
 */
import { parseLinks } from "../domain/links.js";

export function expandWikiLinks(body: string, ctx: RenderContext): string {
  const links = parseLinks(body);
  if (links.length === 0) return body;
  let out = "";
  let cursor = 0;
  for (const l of links) {
    out += body.slice(cursor, l.start);
    const label = l.alias ?? l.target + (l.heading ? `#${l.heading}` : "");
    if (l.pageId || l.target === "") {
      out += l.raw;
    } else {
      const id = ctx.resolveTitle(l.target);
      const anchor = l.heading ? `#${encodeURIComponent(l.heading)}` : "";
      const text = escapeLinkLabel(label);
      out += id
        ? `[${text}](/w/${id}${anchor})`
        : `[${text}](${MISSING_HREF}${encodeURIComponent(l.target)})`;
    }
    cursor = l.end;
  }
  out += body.slice(cursor);
  return out;
}

export function renderMarkdown(body: string, ctx: RenderContext): string {
  return MD.render(expandWikiLinks(body, ctx), { adjacentFootnotes: ctx.adjacentFootnotes === true, resolveHref: ctx.resolveHref });
}
