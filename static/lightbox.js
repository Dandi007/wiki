/* 图表灯箱：点 `svg-block` / mermaid 图放大查看。
 *
 * 为什么单开一个文件而不是塞进 reading.js：reading.js 只挂阅读页，
 * 而图也可能出现在工作目录的材料阅读面。这个脚本自己做存在性判断，
 * 没图就什么都不做。
 *
 * 交互约定（用户要求）：点击打开、ESC 或点背景关闭、放大 / 缩小 / 重置。
 * 内容是**克隆出来的同一个 SVG 节点**——不重新渲染、不发请求、不改原图。
 */
(function () {
  "use strict";
  if (typeof document === "undefined" || !document.addEventListener) return;

  var box = null, stage = null, svg = null, label = null, scale = 1, base = 1, opener = null;

  function nearestFigure(node) {
    if (!node || !node.closest) return null;
    return node.closest(".svg-block .svg-frame svg") || node.closest("pre.mermaid svg") || null;
  }

  function ensureBox() {
    if (box) return box;
    box = document.createElement("div");
    box.className = "lightbox";
    box.hidden = true;
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "图表放大查看");

    stage = document.createElement("div");
    stage.className = "lightbox-stage";

    var bar = document.createElement("div");
    bar.className = "lightbox-bar";
    var zoomOut = document.createElement("button");
    zoomOut.type = "button";
    zoomOut.textContent = "−";
    zoomOut.setAttribute("aria-label", "缩小");
    label = document.createElement("button");
    label.type = "button";
    label.textContent = "100%";
    label.setAttribute("aria-label", "重置为原始大小");
    var zoomIn = document.createElement("button");
    zoomIn.type = "button";
    zoomIn.textContent = "+";
    zoomIn.setAttribute("aria-label", "放大");
    var close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    close.setAttribute("aria-label", "关闭");

    bar.append(zoomOut, label, zoomIn, close);
    box.append(stage, bar);
    document.body.appendChild(box);

    zoomOut.addEventListener("click", function (e) { e.stopPropagation(); zoomBy(1 / 1.25); });
    zoomIn.addEventListener("click", function (e) { e.stopPropagation(); zoomBy(1.25); });
    label.addEventListener("click", function (e) { e.stopPropagation(); reset(); });
    close.addEventListener("click", function (e) { e.stopPropagation(); hide(); });

    // 点背景关；点图本身不关
    box.addEventListener("click", function (e) {
      if (!stage.contains(e.target)) hide();
    });
    // 背景是半透明黑，滚轮缩放更顺手
    box.addEventListener("wheel", function (e) {
      if (e.target.closest(".lightbox-bar")) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    }, { passive: false });

    return box;
  }

  function apply() {
    if (!svg) return;
    svg.style.width = Math.round(base * scale) + "px";
    svg.style.height = "auto";
    svg.style.maxWidth = "none";
    label.textContent = Math.round(scale * 100) + "%";
  }

  function zoomBy(factor) {
    scale = Math.max(0.2, Math.min(8, scale * factor));
    apply();
  }

  function reset() {
    scale = 1;
    apply();
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  }

  function open(source, trigger) {
    ensureBox();
    var vb = source.viewBox && source.viewBox.baseVal;
    var rect = source.getBoundingClientRect();
    base = (vb && vb.width) || rect.width || 800;
    scale = 1;

    stage.textContent = "";
    svg = source.cloneNode(true);
    // 克隆出来的图不带任何交互责任：去掉 id 太折腾，保留也不会重复注册
    svg.removeAttribute("style");
    svg.setAttribute("focusable", "false");
    stage.appendChild(svg);
    reset();

    opener = trigger || null;
    box.hidden = false;
    document.documentElement.style.overflow = "hidden";
    var closeBtn = box.querySelector(".lightbox-bar button:last-child");
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function hide() {
    if (!box || box.hidden) return;
    box.hidden = true;
    stage.textContent = "";
    svg = null;
    document.documentElement.style.overflow = "";
    if (opener && opener.focus) opener.focus({ preventScroll: true });
    opener = null;
  }

  document.addEventListener("click", function (e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (box && !box.hidden) return;
    // 图里的链接保持可点，别被当成「放大」
    if (e.target.closest && e.target.closest("a")) return;
    var source = nearestFigure(e.target);
    if (!source) return;
    e.preventDefault();
    open(source, e.target.closest(".svg-frame, pre.mermaid"));
  });

  document.addEventListener("keydown", function (e) {
    if (!box || box.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); hide(); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomBy(1.25); }
    else if (e.key === "-") { e.preventDefault(); zoomBy(1 / 1.25); }
    else if (e.key === "0") { e.preventDefault(); reset(); }
  });
})();
