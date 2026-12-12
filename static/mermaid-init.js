/**
 * mermaid 起手。只在页面真有图时被加载（views.ts 的 mermaidTags）。
 *
 * 两件事：
 *  1. 用 `mermaid.run()` 显式渲染而不是 startOnLoad —— 这个脚本是 defer 的，
 *     跑在 DOMContentLoaded 之前还是之后取决于库多久解析完（3.3MB，不好说），
 *     startOnLoad 押的正是这个时序。显式跑就没有这个赌。
 *  2. **主题跟着阅读页走**：亮 / 暖 / 暗三档各配一套 mermaid 主题，
 *     手动切换时重新渲染（源码在渲染前就存下来了，重画不需要网络）。
 */
(function () {
  if (typeof mermaid === "undefined") return;

  /** 渲染会吃掉原始文本，先存一份，换主题时用它重画 */
  var sources = [];
  document.querySelectorAll("pre.mermaid").forEach(function (el) {
    sources.push({ el: el, text: el.textContent });
  });

  function currentTheme() {
    var t = document.documentElement.dataset.theme;
    if (t === "dark") return "dark";
    if (t === "sepia") return "neutral";
    return "default";
  }

  mermaid.initialize({
    startOnLoad: false,
    theme: currentTheme(),
    /**
     * 字体栈跟正文一致。mermaid 默认是 `"trebuchet ms", verdana, arial`，
     * 里面没有任何中文字体 —— 它拿这个度量去算标签该占多宽，而浏览器
     * 渲染中文时 fallback 到系统字体。让测量与渲染用同一套，宽度才对得上。
     */
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    // 图的文本来自库里的页面，不是可信输入 —— 交给 mermaid 自己那道防线
    securityLevel: "strict",
  });

  /**
   * **让宽图横向滚，而不是被压扁。**
   *
   * mermaid 默认 `useMaxWidth: true`，会给 SVG 挂上 `max-width: <图宽>px`，
   * 于是一张 1171px 的流程图在手机屏上被缩到 28% —— 线还在、字读不出来。
   * 宽内容该在自己的容器里滚（表格和代码块都是这么处理的），
   * `pre` 已经有 `overflow-x: auto`，这里把 SVG 放回它的原始尺寸。
   */
  function unsqueeze() {
    document.querySelectorAll("pre.mermaid svg").forEach(function (svg) {
      var vb = svg.viewBox && svg.viewBox.baseVal;
      if (!vb || !vb.width) return;
      svg.style.maxWidth = "none";
      svg.style.width = vb.width + "px";
      svg.style.height = "auto";
    });
  }

  function run() {
    // 一张图画不出来不该拖垮整页：mermaid 会把出错的那块标红，其余照画
    mermaid.run({ querySelector: "pre.mermaid" }).then(unsqueeze, unsqueeze);
  }

  /** 换主题时把源码放回去、改主题，再画一次 */
  function rerender() {
    if (!sources.length) return;
    sources.forEach(function (s) {
      s.el.textContent = s.text;
      s.el.removeAttribute("data-processed");
    });
    try {
      mermaid.initialize({ startOnLoad: false, theme: currentTheme(), securityLevel: "strict" });
      run();
    } catch (_) {
      /* 重画失败就保留旧图，不白屏 */
    }
  }

  window.addEventListener("wiki:theme", rerender);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
