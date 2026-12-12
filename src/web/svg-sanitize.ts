/**
 * ` ```svg ` 代码块的白名单消毒。
 *
 * 为什么不直接把 SVG 塞进正文：SVG 在 HTML 里是**活跃内容**——它可以带
 * `<script>`、`<foreignObject>` 里塞一整张 HTML 文档、`on*` 事件属性，
 * 也能用 `href="javascript:"` 把链接变成执行入口。正文来自 agent，渲染面
 * 又是 `html: false` 的铁律，所以这一块必须自己把白名单做干净。
 *
 * 做法：parse5 解析成树 → 逐节点过白名单 → 序列化。**不用正则**——
 * 正则做标签白名单的经典失败是 `<scr<script>ipt>`、属性里藏 `>`、
 * 大小写与命名空间差异，这些在树模型上都不成问题。
 *
 * 三条硬规则：
 *  1. 元素与属性都按白名单保留，其余**整棵子树丢弃**（不是转义，也不是留下文字）。
 *  2. `href` / `xlink:href` 只认站内 `#id`；`javascript:` / `data:` / 任何外部
 *     URL 一律删属性，元素退化成静态图形。
 *  3. 超限（体积、节点数、嵌套深度）或解析失败 → 返回 null，调用方降级成普通代码块。
 */
import { parseFragment, serializeOuter, type DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

/** 源码体积上限。再大的「图」放进正文，读者也只会看到一坨滚动条 */
export const MAX_SVG_BYTES = 256 * 1024;
/** 节点总数上限：挡住用几万个 `<rect>` 堆出来的卡顿 */
export const MAX_SVG_NODES = 6000;
/** 嵌套深度上限：挡住刻意构造的深树 */
export const MAX_SVG_DEPTH = 40;

/**
 * 允许的元素（小写比较）。只收绘图、分组、渐变、滤镜、裁剪与文本——
 * 凡是「能执行」「能加载外部资源」「能变成另一张 HTML 文档」的一律不在里面：
 * script / foreignObject / iframe / object / embed / image / feImage /
 * animate / set / animateTransform / animateMotion。
 */
const ALLOWED_ELEMENTS = new Set([
  "svg", "g", "defs", "symbol", "use", "switch",
  "title", "desc", "style",
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "textpath",
  "marker", "pattern", "clippath", "mask",
  "lineargradient", "radialgradient", "stop",
  "filter", "fegaussianblur", "feoffset", "feblend", "fecolormatrix",
  "fecomposite", "feflood", "femerge", "femergenode", "femorphology",
  "feturbulence", "fedisplacementmap", "fedropshadow", "fetile",
  "feconvolvematrix", "fecomponenttransfer", "fefuncr", "fefuncg", "fefuncb",
  "fefunca", "fediffuselighting", "fespecularlighting", "fedistantlight",
  "fepointlight", "fespotlight",
]);

/** 允许的属性（小写比较）。`on*` 与 `data-*` 单独判断。 */
const ALLOWED_ATTRS = new Set([
  // 结构
  "id", "class", "role", "lang", "tabindex", "focusable",
  "aria-label", "aria-labelledby", "aria-describedby", "aria-hidden", "aria-roledescription",
  // 几何
  "x", "y", "width", "height", "cx", "cy", "r", "rx", "ry",
  "x1", "y1", "x2", "y2", "points", "d", "pathlength",
  "transform", "viewbox", "preserveaspectratio", "overflow",
  "dx", "dy", "rotate", "textlength", "lengthadjust",
  "offset", "startoffset", "method", "spacing", "side", "refx", "refy",
  "markerwidth", "markerheight", "markerunits", "orient",
  "gradientunits", "gradienttransform", "spreadmethod",
  "patternunits", "patterncontentunits", "patterntransform",
  "clippathunits", "maskunits", "maskcontentunits",
  "filterunits", "primitiveunits", "fy", "fx", "fr",
  // 呈现
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
  "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset",
  "stroke-miterlimit", "opacity", "color", "display", "visibility",
  "font-family", "font-size", "font-weight", "font-style", "font-variant",
  "font-stretch", "letter-spacing", "word-spacing", "text-anchor",
  "text-decoration", "dominant-baseline", "alignment-baseline", "baseline-shift",
  "paint-order", "shape-rendering", "text-rendering", "image-rendering",
  "color-interpolation", "color-interpolation-filters", "clip-path", "clip-rule",
  "mask", "filter", "marker-start", "marker-mid", "marker-end",
  "stop-color", "stop-opacity", "flood-color", "flood-opacity", "lighting-color",
  "mix-blend-mode", "isolation", "vector-effect", "white-space",
  "writing-mode", "direction", "unicode-bidi", "kerning", "cursor",
  "style",
  // 滤镜原语参数
  "in", "in2", "result", "stddeviation", "values", "type", "mode", "operator",
  "k1", "k2", "k3", "k4", "slope", "intercept", "amplitude", "exponent",
  "tablevalues", "radius", "scale", "xchannelselector", "ychannelselector",
  "basefrequency", "numoctaves", "seed", "stitchtiles", "surfacescale",
  "diffuseconstant", "specularconstant", "specularexponent",
  "limitingconeangle", "pointsatx", "pointsaty", "pointsatz", "z",
  "preservealpha", "targetx", "targety", "edgemode",
  "kernelmatrix", "divisor", "bias", "order", "kernelunitlength",
  // 命名空间声明
  "xmlns", "xmlns:xlink", "xml:space", "xml:lang",
]);

export interface SvgSanitizeOk {
  ok: true;
  /** 序列化后的 `<svg>…</svg>`，可直接内联进 HTML */
  svg: string;
}

export interface SvgSanitizeFail {
  ok: false;
  reason: string;
}

export type SvgSanitizeResult = SvgSanitizeOk | SvgSanitizeFail;

/** 属性值里允许出现的 CSS。只拦「会把浏览器带出这张图」的写法。 */
const CSS_DANGER = /@import|expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:/i;

function safeCss(value: string): boolean {
  if (CSS_DANGER.test(value)) return false;
  // 所有 url(...) 只允许指向本图内部的 #id
  for (const m of value.matchAll(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
    if (!m[2]!.trim().startsWith("#")) return false;
  }
  return true;
}

/** 站内锚点：`#id`。外链、data:、javascript: 一概不认。 */
function safeAnchor(value: string): boolean {
  return /^#[A-Za-z0-9_.:\-]+$/.test(value.trim());
}

function attrAllowed(el: Element, name: string, value: string): boolean {
  const lower = name.toLowerCase();
  // 事件属性一条都不留——这是最容易被忽略的那一类
  if (lower.startsWith("on")) return false;
  // data-* 无行为，方便作者挂钩子；长度也一并钳住
  if (lower.startsWith("data-")) return value.length <= 512;
  if (lower === "href" || lower === "xlink:href") return safeAnchor(value) && !value.includes("\n");
  if (!ALLOWED_ATTRS.has(lower)) return false;
  if (value.length > 8192) return false;
  if (value.includes("url(") || lower === "style") return safeCss(value);
  return true;
}

function textOf(el: Element): string {
  let out = "";
  for (const child of el.childNodes) {
    const n = child as Node;
    if (n.nodeName === "#text") out += (n as { value: string }).value;
    else if ((n as Element).tagName) out += textOf(n as Element);
  }
  return out;
}

interface Budget {
  nodes: number;
  ok: boolean;
  reason: string;
}

/**
 * 就地清洗一棵子树，返回它是否应当保留。
 * 被禁的元素返回 false，调用方把整棵子树摘掉（连同其中的文字）。
 */
function clean(node: Node, depth: number, budget: Budget): boolean {
  if (!budget.ok) return false;
  budget.nodes++;
  if (budget.nodes > MAX_SVG_NODES) {
    budget.ok = false;
    budget.reason = "节点数超限";
    return false;
  }
  if (depth > MAX_SVG_DEPTH) {
    budget.ok = false;
    budget.reason = "嵌套过深";
    return false;
  }

  if (node.nodeName === "#text") return true;

  const el = node as Element;
  if (!el.tagName) return false; // 注释、doctype 一律丢
  const tag = el.tagName.toLowerCase();

  if (!ALLOWED_ELEMENTS.has(tag)) return false;

  el.attrs = el.attrs.filter((a) => attrAllowed(el, a.name, a.value));

  // `<style>` 的内容也算 CSS 面：@import / 外部 url() 整块丢
  if (tag === "style" && !safeCss(textOf(el))) return false;

  const kept: Node[] = [];
  for (const child of el.childNodes) {
    if (clean(child as Node, depth + 1, budget)) kept.push(child as Node);
  }
  el.childNodes = kept as Element["childNodes"];
  return true;
}

function ensureViewBox(el: Element): void {
  const get = (name: string) => el.attrs.find((a) => a.name.toLowerCase() === name)?.value;
  if (get("viewbox")) return;
  const w = Number.parseFloat((get("width") ?? "").replace(/[^\d.]/g, ""));
  const h = Number.parseFloat((get("height") ?? "").replace(/[^\d.]/g, ""));
  // 只有两个都是「确定的像素值」时才补；百分比/em 补出来就是错的
  if (/^\s*[\d.]+\s*(px)?\s*$/i.test(get("width") ?? "") && /^\s*[\d.]+\s*(px)?\s*$/i.test(get("height") ?? "") && w > 0 && h > 0) {
    el.attrs.push({ name: "viewBox", value: `0 0 ${w} ${h}` });
  }
}

/**
 * 消毒一段 SVG 源码。
 *
 * 返回 `{ok:false}` 时调用方必须**降级成普通代码块**——那张图我们没把握
 * 安全地画出来，就把源码原样（转义后）交给读者。
 */
export function sanitizeSvg(src: string): SvgSanitizeResult {
  const bytes = new TextEncoder().encode(src).length;
  if (bytes > MAX_SVG_BYTES) return { ok: false, reason: `SVG 源码超过 ${Math.round(MAX_SVG_BYTES / 1024)}KB` };
  if (!/<svg[\s>]/i.test(src)) return { ok: false, reason: "没有 <svg> 根元素" };

  let fragment: DefaultTreeAdapterMap["documentFragment"];
  try {
    fragment = parseFragment(src);
  } catch {
    return { ok: false, reason: "无法解析" };
  }

  const root = fragment.childNodes.find((n): n is Element => !!(n as Element).tagName && (n as Element).tagName!.toLowerCase() === "svg");
  if (!root) return { ok: false, reason: "没有 <svg> 根元素" };

  const budget: Budget = { nodes: 0, ok: true, reason: "结构过于复杂" };
  const kept: Node[] = [];
  for (const child of fragment.childNodes) {
    if (clean(child as Node, 0, budget)) kept.push(child as Node);
  }
  if (!budget.ok) return { ok: false, reason: budget.reason };

  /**
   * 根之外还留着东西，说明解析时 SVG 被 HTML 元素（iframe / object / embed 之类）
   * 提前闭合了——此时那张「图」已经不是作者写的那张，按非法处理，降级成代码块。
   * 只放过空白文本节点。
   */
  const stray = kept.filter((n) => {
    const el = n as Element;
    if (el.tagName) return el.tagName.toLowerCase() !== "svg";
    return n.nodeName === "#text" && ((n as { value: string }).value ?? "").trim() !== "";
  });
  if (stray.length > 0) return { ok: false, reason: "SVG 结构被解析破坏" };

  const svgRoot = kept.find((n): n is Element => !!(n as Element).tagName && (n as Element).tagName!.toLowerCase() === "svg");
  if (!svgRoot) return { ok: false, reason: "没有可用的 <svg> 根元素" };

  ensureViewBox(svgRoot);

  try {
    return { ok: true, svg: serializeOuter(svgRoot) };
  } catch {
    return { ok: false, reason: "无法序列化" };
  }
}
