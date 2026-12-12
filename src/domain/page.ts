/**
 * 页面解析 / 序列化。
 *
 * 铁律：**正文（body）永远是 opaque 字节**。
 * 解析只切分 frontmatter 与 body，绝不解析、重排、规范化 body。
 * 序列化把 body 原样写回。
 *
 * 依据（外部踩坑，见 wf-6a11a1/design.md §2.2）：
 *  - Dendron #572：Doctor 工具本该只改 frontmatter，却把正文重排版、
 *    剥掉转义符，导致外链失效。
 *  - Cherry Studio #9959：**仅"读"一篇笔记**就永久改坏了 YAML frontmatter。
 *  - obsidian-mcp-tools #83：patch 操作对非 ASCII（中日俄）标题直接失败。
 *
 * frontmatter 允许被规范化（它是结构化数据）；body 不允许，一个字节都不行。
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export type Frontmatter = Record<string, unknown>;

export interface ParsedPage {
  /** 解析出的 frontmatter；无 frontmatter 或解析失败时为 null */
  frontmatter: Frontmatter | null;
  /** frontmatter 原始文本（不含 --- 分隔符）；无则为 null */
  frontmatterRaw: string | null;
  /** 正文：`---\n` 之后的**精确字节**，不做任何处理 */
  body: string;
  /** frontmatter 解析失败时的错误信息（页面仍可用，body 完好）——坏页隔离的基础 */
  frontmatterError: string | null;
}

const FM_OPEN = /^---\r?\n/;

/**
 * 切分 frontmatter 与 body。
 * 解析失败**不抛异常**——返回 frontmatterError，让调用方决定隔离还是降级。
 * 这是「坏页隔离」不变量的地基：一个坏页不得阻塞任何其他页的操作。
 */
export function parsePage(raw: string): ParsedPage {
  const openMatch = raw.match(FM_OPEN);
  if (!openMatch) {
    return { frontmatter: null, frontmatterRaw: null, body: raw, frontmatterError: null };
  }
  const afterOpen = openMatch[0].length;
  // 找闭合分隔符：行首的 --- 后跟换行或字符串结束
  const closeRe = /^---[ \t]*(\r?\n|$)/m;
  const rest = raw.slice(afterOpen);
  const closeMatch = rest.match(closeRe);
  if (!closeMatch || closeMatch.index === undefined) {
    // 有开头没结尾 —— 整篇当 body，不猜
    return {
      frontmatter: null,
      frontmatterRaw: null,
      body: raw,
      frontmatterError: "frontmatter 有起始 --- 但缺少闭合 ---",
    };
  }
  const frontmatterRaw = rest.slice(0, closeMatch.index);
  const body = rest.slice(closeMatch.index + closeMatch[0].length);

  let frontmatter: Frontmatter | null = null;
  let frontmatterError: string | null = null;
  try {
    const parsed = parseYaml(frontmatterRaw);
    if (parsed === null || parsed === undefined) {
      frontmatter = {};
    } else if (typeof parsed === "object" && !Array.isArray(parsed)) {
      frontmatter = parsed as Frontmatter;
    } else {
      frontmatterError = `frontmatter 顶层不是映射，实际是 ${Array.isArray(parsed) ? "数组" : typeof parsed}`;
    }
  } catch (e) {
    frontmatterError = e instanceof Error ? e.message : String(e);
  }
  return { frontmatter, frontmatterRaw, body, frontmatterError };
}

/**
 * 写回。frontmatter 由结构化数据重新生成（允许规范化），
 * body **原样拼接，一个字节不动**。
 */
export function serializePage(frontmatter: Frontmatter | null, body: string): string {
  if (frontmatter === null) return body;
  const yaml = stringifyYaml(frontmatter, {
    lineWidth: 0,          // 不折行——折行会改动中文长句的可读性且制造无谓 diff
    defaultStringType: "QUOTE_DOUBLE",
    defaultKeyType: "PLAIN",
  });
  return `---\n${yaml}---\n${body}`;
}

/** body 往返必须字节相等——这是本模块的核心不变量，供测试与运行时自检使用 */
export function bodyRoundTripsExactly(raw: string): boolean {
  const p = parsePage(raw);
  return parsePage(serializePage(p.frontmatter, p.body)).body === p.body;
}
