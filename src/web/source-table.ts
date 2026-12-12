/** 仅为原文表格建立 HTML 白名单；正文仍保持 html:false。 */
import type MarkdownIt from 'markdown-it';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inlineTags = new Set(['br', 'em', 'strong', 'b', 'i', 'u', 's', 'sub', 'sup', 'span', 'code', 'a', 'img', 'p']);
const children: Record<string, Set<string>> = {
  table: new Set(['caption', 'thead', 'tbody', 'tfoot']),
  thead: new Set(['tr']), tbody: new Set(['tr']), tfoot: new Set(['tr']),
  tr: new Set(['th', 'td']),
  caption: inlineTags, th: inlineTags, td: inlineTags,
};
function safeUrl(value: string, image = false): boolean {
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return false;
  if (!image && (/^\/(?!\/)/.test(value) || value.startsWith('#'))) return true;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; }
}

function renderTable(source: string, md: InstanceType<typeof MarkdownIt>, env: Parameters<InstanceType<typeof MarkdownIt>["parse"]>[1]): string {
  if (source.length > 1_000_000) throw Error('表格过大');
  const errors: string[] = [];
  const tree = parseFragment(source, { sourceCodeLocationInfo: true, onParseError: e => {
    // 数学文本里的 x < y 会触发此诊断；parser 保留为文本，不发生结构修复。
    if (e.code !== 'invalid-first-character-of-tag-name') errors.push(e.code);
  } });
  if (errors.length) throw Error('HTML 结构异常');
  const roots = tree.childNodes.filter(n => !(n.nodeName === '#text' && !(n as DefaultTreeAdapterMap['textNode']).value.trim()));
  if (roots.length !== 1 || !('tagName' in roots[0]!) || roots[0].tagName !== 'table') throw Error('表格结构异常');
  let count = 0;
  function text(s: string): string {
    // 实体解码后的文本不能再次被识别为 HTML 表格。
    const cellEnv = { ...env, sourceTableCell: true };
    const tokens = s.includes('$$') ? md.parse(s, cellEnv) : md.parseInline(s, cellEnv);
    function check(ts: typeof tokens) {
      for (const t of ts) {
        if (t.type === 'image' && !safeUrl(String(t.attrGet('src') ?? ''), true)) throw Error('图片地址不安全');
        if (t.type === 'link_open' && !safeUrl(String(t.attrGet('href') ?? ''))) throw Error('链接地址不安全');
        if (t.children) check(t.children);
      }
    }
    check(tokens);
    return md.renderer.render(tokens, md.options, env);
  }
  function visit(n: Node, parent: string, depth: number): string {
    if (++count > 20_000 || depth > 50) throw Error('表格嵌套过深');
    if (n.nodeName === '#text') {
      const value = (n as DefaultTreeAdapterMap['textNode']).value;
      if (['table', 'thead', 'tbody', 'tfoot', 'tr'].includes(parent)) {
        if (value.trim()) throw Error('表格结构内出现非单元格文字');
        return '';
      }
      return parent === 'code' ? esc(value) : text(value);
    }
    if (!('tagName' in n) || n.namespaceURI !== 'http://www.w3.org/1999/xhtml') throw Error('不支持的表格元素');
    const tag = n.tagName;
    if (!(children[parent] ?? inlineTags).has(tag)) throw Error('不支持的表格元素');
    const loc = n.sourceCodeLocation;
    // 浏览器允许自动插入 tbody；其它自动修复不冒充保真呈现。
    if (!(tag === 'tbody' && !loc) && (!loc?.startTag || (!['br', 'img'].includes(tag) && !loc.endTag))) throw Error('表格标签未完整闭合');
    let attrs = '';
    for (const a of n.attrs) {
      if (a.namespace || a.prefix) throw Error('不支持的命名空间属性');
      if (['rowspan', 'colspan'].includes(a.name) && ['th', 'td'].includes(tag)) {
        const min = a.name === 'rowspan' ? 0 : 1, max = a.name === 'rowspan' ? 65534 : 1000;
        if (!/^\d+$/.test(a.value) || Number(a.value) < min || Number(a.value) > max) throw Error('合并单元格参数异常');
        attrs += ` ${a.name}="${Number(a.value)}"`;
      } else if (a.name === 'scope' && tag === 'th') {
        if (!['row', 'col', 'rowgroup', 'colgroup'].includes(a.value)) throw Error('表头范围异常');
        attrs += ` scope="${a.value}"`;
      } else if ((a.name === 'src' && tag === 'img') || (a.name === 'href' && tag === 'a')) {
        if (!safeUrl(a.value, tag === 'img')) throw Error('资源地址不安全');
        attrs += ` ${a.name}="${esc(a.value)}"`;
      } else if (a.name === 'title' || (a.name === 'alt' && tag === 'img')) {
        attrs += ` ${a.name}="${esc(a.value)}"`;
      }
      // 所有其余属性丢弃：包括事件、style、id、class、srcdoc。
    }
    if (tag === 'img' && !n.attrs.some(a => a.name === 'src')) throw Error('图片缺少地址');
    if (tag === 'a') attrs += ' rel="noreferrer"';
    if (tag === 'img') attrs += ' loading="lazy"';
    if (tag === 'br' || tag === 'img') return `<${tag}${attrs}>`;
    return `<${tag}${attrs}>${n.childNodes.map(c => visit(c, tag, depth + 1)).join('')}</${tag}>`;
  }
  const root = roots[0] as Element;
  if (!root.sourceCodeLocation?.startTag || !root.sourceCodeLocation.endTag) throw Error('表格未完整闭合');
  return `<div class="table-scroll"><table>${root.childNodes.map(n => visit(n, 'table', 1)).join('')}</table></div>\n`;
}

export function sourceTables(md: InstanceType<typeof MarkdownIt>): void {
  md.block.ruler.before('html_block', 'source_table', (state, start, end, silent) => {
    if (state.env?.sourceTableCell) return false;
    if (state.sCount[start]! - state.blkIndent >= 4) return false;
    const offset = state.bMarks[start]! + state.tShift[start]!;
    if (!/^<table(?:\s|>)/i.test(state.src.slice(offset))) return false;
    if (silent) return true;
    let next = start;
    while (next < end && next - start < 10_000) {
      const line = state.src.slice(state.bMarks[next], state.eMarks[next]);
      next++;
      if (/<\/table\s*>/i.test(line)) break;
    }
    const source = state.getLines(start, next, state.blkIndent, false).trim();
    const token = state.push('source_table', '', 0);
    token.block = true; token.map = [start, next]; token.content = source;
    state.line = next;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.source_table = (tokens, idx, _options, env) => {
    const source = tokens[idx]!.content;
    try { return renderTable(source, md, env ?? {}); }
    catch {
      return `<div class="source-table-error"><p>此表格包含不支持或异常的结构，以下保留原始内容供核对。</p><pre>${esc(source)}</pre></div>\n`;
    }
  };
}
