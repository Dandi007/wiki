/**
 * Wikilink 解析。
 *
 * 语法（Obsidian 风格，GO-1 保留；但**解析语义由 v3 自己定义**，
 * 不再遵从 Obsidian 实现——GO-11 已确认 Obsidian 退役）：
 *   [[目标]]  [[目标|别名]]  [[目标#标题]]  [[目标^块]]  ![[嵌入]]
 *
 * 解析返回精确 offset，供 rename 事务做**按位置改写**——
 * 不用正则全文替换，避免误伤正文里讲解语法的示例文本。
 *
 * 两条从首轮 dry-run 实测反推出来的规则：
 *
 * 1. **代码区内不算链接。** TOML 的数组表语法就是 `[[tool.uv.index]]`，
 *    DPDK 配置里有 `[[segment.mempool]]`。不排除代码区，这些会被
 *    当成断链，制造几十条假阳性。
 * 2. **`\|` 是转义竖线，不是 alias 分隔符。** Markdown 表格里写
 *    `[[Ceph\|Ceph 存储]]` 是标准写法，`|` 必须转义否则会断表格。
 *    不处理就会解析出 `Ceph\` 这种带反斜杠的假目标。
 */

import MarkdownIt from 'markdown-it';
const inlineParser = new MarkdownIt();
export interface WikiLink {
  /** 标准Markdown库内URL的稳定ID；旧双链依然按标题解析。 */
  pageId?: string;
  /** 原始整段，含 [[ ]] 与可能的前导 ! */
  raw: string;
  /** 在源文本中的起始 offset */
  start: number;
  /** 结束 offset（不含） */
  end: number;
  /** 目标页标题，已剥离 alias / heading / block，并解转义 */
  target: string;
  /** 显示别名，无则 null */
  alias: string | null;
  /** 锚点标题，无则 null */
  heading: string | null;
  /** 块引用 id，无则 null */
  block: string | null;
  /** 是否是嵌入（![[...]]） */
  embed: boolean;
}

const LINK_RE = /(!?)\[\[([^\]\n]+)\]\]/g;

/**
 * 围栏代码块：``` 或 ~~~ 开头，同样标记收尾（或到文末）。
 *
 * 两处曾经写错、后果都不小：
 *
 * ① **收尾行不能带 info string**。原先写的是 `\2[^\n]*$`，于是
 *    ```` ```toml ```` 这样的**开**围栏也满足"收尾"条件 —— 相邻两个代码块里，
 *    第二个的开头被当成第一个的结尾，此后代码区整个错位，
 *    偶数位置的块根本不算代码区。实测 `uv.md` 里 ```` ```toml ```` 中的
 *    `[[tool.uv.index]]`（TOML 数组表）就这么被当成了 wikilink。
 *    CommonMark 说得很清楚：收尾围栏后面只允许空白。
 *
 * ② **JS 没有 `\z`**。原先拿它当"文件末尾"，可 JS 正则里它是 identity
 *    escape，等于字面字符 `z` —— 未闭合的围栏因此匹配不上，而内容里
 *    恰好有个 `z` 的话，非贪婪的 `[\s\S]*?` 会在那儿提前收尾。
 *    要文件末尾得写 `$(?![\s\S])`。
 */
const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:^[ \t]*\2[ \t]*$|$(?![\s\S]))/gm;
/** 行内代码：一到多个反引号包裹 */
const INLINE_CODE_RE = /(`+)(?:(?!\1)[\s\S])*?\1/g;

type Range = [number, number];

/** 找出所有代码区（围栏 + 行内），返回按起点排序的区间 */
export function codeRanges(text: string): Range[] {
  const ranges: Range[] = [];
  FENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE_RE.exec(text)) !== null) {
    ranges.push([m.index, m.index + m[0].length]);
    if (m[0].length === 0) FENCE_RE.lastIndex++;
  }
  INLINE_CODE_RE.lastIndex = 0;
  while ((m = INLINE_CODE_RE.exec(text)) !== null) {
    const start = m.index;
    // 落在围栏内的行内代码不必重复记
    if (ranges.some(([a, b]) => start >= a && start < b)) continue;
    ranges.push([start, start + m[0].length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

function inRanges(pos: number, ranges: Range[]): boolean {
  for (const [a, b] of ranges) {
    if (pos < a) return false; // 已排序，越过即可停
    if (pos < b) return true;
  }
  return false;
}

/** 解 wikilink 内部的转义：`\|` → `|`，`\\` → `\` */
function unescapeInner(s: string): string {
  return s.replace(/\\([|\\])/g, "$1");
}

/** 在不切开转义序列的前提下找分隔符位置；找不到返回 -1 */
function findUnescaped(s: string, ch: string): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") {
      i++; // 跳过被转义的下一个字符
      continue;
    }
    if (s[i] === ch) return i;
  }
  return -1;
}

/**
 * 找 alias 分隔符。
 *
 * 先找未转义的 `|`；找不到再退到第一个 `\|`。
 * 理由：Markdown 表格里 `|` **必须**转义否则会断表格，所以
 * `[[Ceph\|Ceph 存储]]` 里那个 `\|` 语义上仍是 alias 分隔符。
 * 反过来，标题里真含字面竖线的情况几乎不存在（`|` 本身就是
 * 文件系统保留字符，FILENAME_RISKY 会拦）。
 *
 * 返回 { idx, sepLen }；找不到返回 idx = -1。
 */
function findAliasSep(s: string): { idx: number; sepLen: number } {
  const plain = findUnescaped(s, "|");
  if (plain >= 0) return { idx: plain, sepLen: 1 };
  const esc = s.indexOf("\\|");
  if (esc >= 0) return { idx: esc, sepLen: 2 };
  return { idx: -1, sepLen: 0 };
}

export interface ParseLinksOptions {
  /** 是否跳过代码区，默认 true。设 false 用于「我就是要看原文里所有 [[ ]]」的场景 */
  skipCode?: boolean;
}

export function parseLinks(text: string, opts: ParseLinksOptions = {}): WikiLink[] {
  const skipCode = opts.skipCode !== false;
  const ranges = skipCode ? codeRanges(text) : [];
  const out: WikiLink[] = [];
  LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LINK_RE.exec(text)) !== null) {
    if (skipCode && inRanges(m.index, ranges)) continue;
    const inner = m[2];
    if (inner === undefined) continue;

    // 顺序要紧：先切 alias，再切 block（^），再切 heading（#）
    const sep = findAliasSep(inner);
    const head = sep.idx >= 0 ? inner.slice(0, sep.idx) : inner;
    const alias = sep.idx >= 0 ? inner.slice(sep.idx + sep.sepLen) : null;

    const caretIdx = findUnescaped(head, "^");
    const beforeCaret = caretIdx >= 0 ? head.slice(0, caretIdx) : head;
    const block = caretIdx >= 0 ? head.slice(caretIdx + 1) : null;

    const hashIdx = findUnescaped(beforeCaret, "#");
    const targetRaw = hashIdx >= 0 ? beforeCaret.slice(0, hashIdx) : beforeCaret;
    const heading = hashIdx >= 0 ? beforeCaret.slice(hashIdx + 1) : null;

    out.push({
      raw: m[0],
      start: m.index,
      end: m.index + m[0].length,
      target: unescapeInner(targetRaw).trim(),
      alias,
      heading,
      block,
      embed: m[1] === "!",
    });
  }
  const urlPattern=/(?<!!)\[((?:\\.|[^\]\\\n])+)\]\(\/w\/(w-[a-z0-9]+)\)/g;
  for(const match of text.matchAll(urlPattern)){
    if(skipCode&&inRanges(match.index!,ranges))continue;
    const label=inlineParser.parseInline(match[1]!,{})[0]?.children?.map(t=>t.content).join('')??match[1]!;
    out.push({raw:match[0],start:match.index!,end:match.index!+match[0].length,target:label,alias:null,heading:null,block:null,embed:false,pageId:match[2]!});
  }
  return out.sort((a,b)=>a.start-b.start);
}

/**
 * 按 offset 精确改写链接目标，body 其余字节不动。
 * edits 允许乱序传入，内部按位置倒序应用。
 */
export function rewriteLinkTargets(
  text: string,
  edits: Array<{ link: WikiLink; newTarget: string; newPageId?:string }>,
): string {
  const sorted = [...edits].sort((a, b) => b.link.start - a.link.start);
  let out = text;
  for (const { link, newTarget, newPageId } of sorted) {
    if(link.pageId){
      const label=newTarget.replace(/([\\\[\]`*_<>])/g,'\\$1');
      out=out.slice(0,link.start)+`[${label}](/w/${newPageId??link.pageId})`+out.slice(link.end);
      continue;
    }
    const bang = link.embed ? "!" : "";
    // 若原链接带 alias（说明可能身处表格），新目标里的 | 需重新转义
    const escaped = link.alias !== null ? newTarget.replace(/\|/g, "\\|") : newTarget;
    let inner = escaped;
    if (link.heading !== null) inner += `#${link.heading}`;
    if (link.block !== null) inner += `^${link.block}`;
    if (link.alias !== null) inner += `|${link.alias}`;
    out = out.slice(0, link.start) + `${bang}[[${inner}]]` + out.slice(link.end);
  }
  return out;
}
