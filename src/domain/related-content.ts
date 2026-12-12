import type { Page, Store } from "./store.js";
import { parseLinks } from "./links.js";
/** 一级标题（ATX 或 Setext）切出的分区；代码围栏内的同名文字不算（SPEC-001 INV-4）。 */
export interface Section {
  name: string;
  /** 标题行起点 */
  start: number;
  /** 标题行之后、正文起点 */
  contentStart: number;
  /** 分区终点（下一个一级标题起点或文末） */
  end: number;
}

export function sections(body: string): Section[] {
  const out: Section[] = [];
  const lines = body.split("\n");
  let offset = 0;
  let fence: string | null = null;
  let current: Section | null = null;
  const close = (end: number) => {
    if (current) {
      current.end = end;
      out.push(current);
      current = null;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineStart = offset;
    offset += line.length + 1;
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1]!;
      else if (line.trim().startsWith(fence[0]!) && line.trim().length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const atx = /^\s{0,3}#\s+(.+?)\s*#*\s*$/.exec(line);
    const next = lines[i + 1];
    const setext = !atx && next !== undefined && /^\s{0,3}=+\s*$/.test(next) && line.trim() !== "" ? line.trim() : null;
    if (atx || setext) {
      close(lineStart);
      const name = (atx ? atx[1]! : setext!).trim();
      const contentStart = atx ? Math.min(offset, body.length) : Math.min(offset + next!.length + 1, body.length);
      current = { name, start: lineStart, contentStart, end: body.length };
      if (setext) {
        i++;
        offset += next!.length + 1;
      }
    }
  }
  close(body.length);
  return out;
}

export interface RelatedItem {
  id: string;
  title: string;
  reason: string;
}
export function relatedSection(body: string) {
  const ss = sections(body).filter((s) => s.name === "相关内容");
  if (ss.length > 1) throw Error("RELATED_SECTION_AMBIGUOUS");
  return ss[0] ?? null;
}
export function contentWithoutRelated(body: string) {
  const s = relatedSection(body);
  return s ? body.slice(0, s.start) + body.slice(s.end) : body;
}
export function relatedMarkdown(body: string) {
  const s = relatedSection(body);
  return s ? body.slice(s.contentStart, s.end) : "";
}
export function relatedIds(
  body: string,
  resolve: (title: string) => string | null,
) {
  return new Set(
    parseLinks(relatedMarkdown(body))
      .map((link) => link.pageId??resolve(link.target))
      .filter((x): x is string => !!x),
  );
}
export function replaceRelated(body: string, markdown: string) {
  const s = relatedSection(body);
  if (s && s.end !== body.length) throw Error("RELATED_SECTION_NOT_LAST");
  if (!markdown.trim()) return s ? body.slice(0, s.start) : body;
  return s
    ? body.slice(0, s.contentStart) + markdown.trimEnd() + "\n"
    : body +
        (body.endsWith("\n") ? "\n" : "\n\n") +
        "# 相关内容\n\n" +
        markdown.trimEnd() +
        "\n";
}
/** 历史已有解释逐字保留，模型决定哪些历史关联进入同一节，程序只编码与去重。 */
export function mergeRelated(
  body: string,
  items: RelatedItem[],
  resolve: (title: string) => string | null,
  format: 'wikilink'|'url' = 'wikilink',
) {
  let md = relatedMarkdown(body);
  const have = relatedIds(body, resolve);
  for (const item of items) {
    if (have.has(item.id)) continue;
    have.add(item.id);
    if (/[\r\n]/.test(item.title)||(format==='wikilink'&&/[\[\]]/.test(item.title)))
      throw Error("RELATED_TITLE_UNREPRESENTABLE");
    const reason = item.reason
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/[\[\]*`_\\]/g, (c) => "&#" + c.charCodeAt(0) + ";")
      .replace(/\s+/g, " ")
      .trim();
    if (!reason || /https?:\/\//i.test(reason))
      throw Error("RELATED_REASON_INVALID");
    md +=
      (md.endsWith("\n") || !md ? "" : "\n") +
      (format==='url'?`- [${item.title.replace(/([\\\[\]`*_<>])/g,'\\$1')}](/w/${item.id})：${reason}\n`:`- [[${item.title}]]：${reason}\n`);
  }
  return replaceRelated(body, md);
}
export function readRelated(page: Page, store: Store) {
  return {
    page_id: page.id,
    markdown: relatedMarkdown(page.body),
    targets: [...relatedIds(page.body, (t) => store.resolveTitle(t))].map(
      (id) => ({ id, title: store.get(id)?.title ?? id }),
    ),
  };
}
