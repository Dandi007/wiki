import type MarkdownIt from "markdown-it";
type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];

/** 只重排派生 token；定义、引用编号和回链仍由 markdown-it-footnote 解析。 */
export function adjacentFootnotes(md: InstanceType<typeof MarkdownIt>) {
  md.renderer.rules.paper_footnote_block_open = () =>
    '<section class="footnotes footnotes-adjacent" aria-label="脚注">\n<ol class="footnotes-list">\n';
  md.renderer.rules.paper_footnote_block_close = () => '</ol>\n</section>\n';
  md.renderer.rules.paper_footnote_open = (tokens, index, options, env, renderer) => {
    const id = renderer.rules.footnote_anchor_name!(tokens, index, options, env, renderer);
    // 每个相邻列表都显式保留全篇编号，不能在新的 ol 中重新从 1 开始。
    return `<li id="fn${md.utils.escapeHtml(id)}" value="${Number(tokens[index]!.meta?.id) + 1}" class="footnote-item">`;
  };

  md.core.ruler.after("footnote_tail", "paper_adjacent_footnotes", state => {
    if (!state.env.adjacentFootnotes) return;
    const start = state.tokens.findIndex(t => t.type === "footnote_block_open");
    if (start < 0) return;
    const end = state.tokens.findIndex((t, i) => i > start && t.type === "footnote_block_close");
    if (end < 0) return;
    const notes = new Map<number, Token[]>();
    for (let i = start + 1; i < end; i++) {
      if (state.tokens[i]!.type !== "footnote_open") continue;
      const first = i;
      while (i < end && state.tokens[i]!.type !== "footnote_close") i++;
      notes.set(Number(state.tokens[first]!.meta?.id), state.tokens.slice(first, i + 1));
    }
    const seen = new Set<number>();
    const wrap = (ids: number[]): Token[] => {
      const open = new state.Token("paper_footnote_block_open", "section", 1);
      const close = new state.Token("paper_footnote_block_close", "section", -1);
      return [open, ...ids.flatMap(id => {
        const items = notes.get(id)!;
        items[0]!.type = "paper_footnote_open";
        return place(items);
      }), close];
    };
    const references = (tokens: Token[]): number[] => tokens.flatMap(token =>
      token.type === "footnote_ref" ? [Number(token.meta?.id)] : references(token.children ?? []));
    const place = (tokens: Token[]): Token[] => {
      const ends = new Map<number, number>(), stack: number[] = [];
      tokens.forEach((token, i) => {
        if (token.nesting === 1) stack.push(i);
        if (token.nesting === -1) {
          const open = stack.pop();
          if (open !== undefined) ends.set(open, i);
        }
      });
      const insertions = new Map<number, number[]>(), result: Token[] = [];
      tokens.forEach((token, i) => {
        if (token.nesting === 1) stack.push(i);
        const ids = references(token.children ?? []).filter(id => {
          if (!notes.has(id) || seen.has(id)) return false;
          seen.add(id); return true;
        });
        if (ids.length) {
          // 段落后仍处于 li/blockquote 内，DOM 合法；表格单元格则等整表结束。
          const table = stack.find(open => tokens[open]!.type === "table_open");
          const paragraph = [...stack].reverse().find(open =>
            ["paragraph_open", "heading_open"].includes(tokens[open]!.type));
          const anchor = table ?? paragraph;
          const at = anchor === undefined ? i : ends.get(anchor) ?? i;
          insertions.set(at, [...(insertions.get(at) ?? []), ...ids]);
        }
        result.push(token);
        if (token.nesting === -1) stack.pop();
        const after = insertions.get(i);
        if (after) result.push(...wrap(after));
      });
      return result;
    };
    const body = [...state.tokens.slice(0, start), ...state.tokens.slice(end + 1)];
    state.tokens = place(body);
    // 防御性保留无法定位的定义，不让任何解析出的脚注内容消失。
    const remaining = [...notes.keys()].filter(id => !seen.has(id));
    remaining.forEach(id => seen.add(id));
    if (remaining.length) state.tokens.push(...wrap(remaining));
  });
}
