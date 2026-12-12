/* 共享 UI 原语。head 里 defer 加载，先于阅读脚本执行。
 *
 * 这里只放「多个页面都要」的东西：系统栏配色、原生手势、提示条、收藏。
 * 阅读页专属的（目录高亮、位置记忆、阅读设置）在 reading.js。 */
(function () {
  var doc = window.document;
  if (!doc || !doc.querySelector || !window.getComputedStyle) return;
  var meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  function syncTheme() {
    var bg = window.getComputedStyle(doc.documentElement).getPropertyValue("--bg").trim();
    if (bg) meta.setAttribute("content", bg);
  }
  syncTheme();
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTheme);
  // 阅读设置里手动切主题时也要跟着换——否则 Android 上标题栏会留下一条旧色带
  window.addEventListener("wiki:theme", syncTheme);
  window.addEventListener("pageshow", syncTheme);
  window.addEventListener("resize", syncTheme);
  doc.addEventListener("visibilitychange", function () {
    if (doc.visibilityState === "visible") syncTheme();
  });
})();

/* 给同源 API 请求带上客户端指纹。
 *
 * **服务端分不出「装到主屏的 PWA」和「浏览器标签页」**——iOS 上两者
 * User-Agent 几乎一样。而这两者的行为差别很大（cookie 不共享、
 * 刷新不激活等待中的 SW），远端报问题时第一件要分清的就是它。
 * 顺带把这台设备手上的前端版本也报上去：服务端一比就知道它是不是
 * 还跑着旧 JS，不必再让人去描述屏幕。
 *
 * 只加两个头、只对 /api/ 生效，不改变任何请求语义。
 */
(function () {
  "use strict";
  var orig = window.fetch;
  var CLIENT =
    window.matchMedia("(display-mode: fullscreen)").matches || window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true
      ? "pwa"
      : "browser";

  window.fetch = function (input, init) {
    try {
      var url = typeof input === "string" ? input : input && input.url;
      if (url && url.indexOf("/api/") >= 0 && url.indexOf("://") < 0) {
        var opts = init || {};
        var h = new Headers(opts.headers || (typeof input !== "string" && input ? input.headers : undefined));
        h.set("x-wiki-client", CLIENT);
        h.set("x-wiki-version", window.__wikiAssetVersion || "-");
        opts.headers = h;
        return orig.call(this, input, opts);
      }
    } catch (_) {
      // 加不上头不该影响请求本身
    }
    return orig.apply(this, arguments);
  };
})();

/* —— 底部提示条。`action` 传了就带一个动作按钮。
   同一时刻只留一条——两条叠在一起谁也看不清。 */
(function () {
  "use strict";
  window.wikiToast = function (text, actionLabel, onAction, ttlMs) {
    var old = document.querySelector(".toast");
    if (old) old.remove();

    var box = document.createElement("div");
    box.className = "toast";
    box.setAttribute("role", "status");
    var span = document.createElement("span");
    span.textContent = text;
    box.appendChild(span);

    if (actionLabel) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = actionLabel;
      btn.addEventListener("click", function () {
        box.remove();
        onAction();
      });
      box.appendChild(btn);
    }
    var close = document.createElement("button");
    close.type = "button";
    close.className = "toast-x";
    close.setAttribute("aria-label", "关闭");
    close.textContent = "×";
    close.addEventListener("click", function () { box.remove(); });
    box.appendChild(close);

    document.body.appendChild(box);
    if (ttlMs) setTimeout(function () { box.remove(); }, ttlMs);
    return box;
  };
})();

/* —— 左缘右滑：返回上一层。装到主屏的 standalone PWA 没有浏览器的返回手势，
   这一下得自己补。只认从屏幕最左边缘（≤24px）起手、横移明显大于纵移的滑动——
   不抢表格横滚和普通滚动。
   测试环境的假 window 没有完整 document，全部经 window.document 并做能力判断。 */
(function () {
  "use strict";
  var doc = window.document;
  if (!doc || !doc.addEventListener) return;
  var sx = 0, sy = 0, fromEdge = false;
  doc.addEventListener("touchstart", function (e) {
    var t = e.touches[0];
    sx = t.clientX;
    sy = t.clientY;
    fromEdge = sx <= 24;
  }, { passive: true });
  doc.addEventListener("touchend", function (e) {
    if (!fromEdge) return;
    fromEdge = false;
    var t = e.changedTouches[0];
    var dx = t.clientX - sx;
    var dy = Math.abs(t.clientY - sy);
    if (dx > 70 && dy < 60) window.history.back();
  }, { passive: true });
})();

/* —— 下拉刷新。装到主屏的 PWA 没有地址栏，也就没有刷新键。这里自己补上：
   拉过阈值松手就重载。导航是网络优先的（sw.js），重载确实拿得到新内容。
   只认「单指 + 起手时容器已经在顶上 + 纵向为主」的拉动。 */
(function () {
  "use strict";
  var doc = window.document;
  if (!doc || !doc.addEventListener || !doc.body) return;

  /** 过了这条线松手就刷；再往下拉只跟一半的手，给个「到头了」的手感 */
  var TRIGGER = 72;
  var MAX = 108;

  var startX = 0, startY = 0, pulling = false, dist = 0, ind = null;

  function indicator() {
    if (!ind) {
      ind = doc.createElement("div");
      ind.className = "pull";
      ind.setAttribute("aria-hidden", "true");
      ind.appendChild(doc.createElement("i"));
      doc.body.appendChild(ind);
    }
    return ind;
  }

  /** 浮层自己就是滚动面，它们的下拉是它们自己的事，别劫走 */
  function inOverlay(node) {
    return !!(node && node.closest && node.closest(".lightbox, .reading-controls, .toast"));
  }

  /** 手指底下真正在滚的那一层 */
  function scrollerAt(node) {
    var el = node;
    while (el && el.nodeType === 1 && el !== doc.body) {
      if (el.scrollHeight > el.clientHeight + 1) {
        var oy = window.getComputedStyle ? window.getComputedStyle(el).overflowY : "";
        if (oy === "auto" || oy === "scroll" || oy === "overlay") return el;
      }
      el = el.parentElement;
    }
    return doc.scrollingElement || doc.documentElement || doc.body;
  }

  function draw(d) {
    var el = indicator();
    el.classList.add("live");
    el.style.opacity = String(Math.min(1, d / TRIGGER));
    el.style.transform = "translateY(" + (Math.min(d, MAX) - 44) + "px)";
    if (d >= TRIGGER) el.classList.add("ready");
    else el.classList.remove("ready");
  }

  function reset() {
    pulling = false;
    dist = 0;
    if (!ind) return;
    ind.classList.remove("live");
    ind.classList.remove("ready");
    ind.style.opacity = "0";
    ind.style.transform = "translateY(-44px)";
  }

  function refresh() {
    var el = indicator();
    el.classList.remove("live");
    el.classList.add("spin");
    el.style.opacity = "1";
    el.style.transform = "translateY(0)";
    window.location.reload();
  }

  doc.addEventListener("touchstart", function (e) {
    pulling = false;
    dist = 0;
    if (e.touches.length !== 1) return;
    var t = e.touches[0];
    if (inOverlay(t.target)) return;
    if (scrollerAt(t.target).scrollTop > 0) return;
    startX = t.clientX;
    startY = t.clientY;
    if (startX <= 24) return; // 左缘是返回手势的地盘
    pulling = true;
  }, { passive: true });

  doc.addEventListener("touchmove", function (e) {
    if (!pulling) return;
    var t = e.touches[0];
    var dy = t.clientY - startY;
    // 往上滑或横向为主，这一下就不是下拉了；本轮不再复活
    if (dy <= 0 || Math.abs(t.clientX - startX) > dy) { reset(); return; }
    dist = dy;
    draw(dy);
  }, { passive: true });

  doc.addEventListener("touchend", function () {
    if (!pulling) return;
    var far = dist >= TRIGGER;
    reset();
    if (far) refresh();
  }, { passive: true });

  doc.addEventListener("touchcancel", reset, { passive: true });
})();

/* 收藏 / 取消收藏。按钮由服务端渲染（views.ts favoriteButton），这里只接管点击：
   写回存储层的 meta.collections，成功后同步本页所有同 id 的按钮；
   首页分区是服务端算的，改完直接刷新让它重排。 */
(function () {
  var doc = window.document;
  if (!doc || !doc.addEventListener || !window.fetch) return;
  function setPressed(b, on) {
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", on ? "取消收藏" : "收藏");
    b.title = on ? "取消收藏" : "收藏";
    var label = b.querySelector(".label");
    if (label) label.textContent = on ? "已收藏" : "收藏";
  }
  doc.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("button[data-favorite]");
    if (!b || b.disabled) return;
    e.preventDefault();
    var id = b.dataset.favorite;
    var next = b.getAttribute("aria-pressed") !== "true";
    b.disabled = true;
    window.fetch("/api/v1/pages/" + encodeURIComponent(id) + "/favorite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ favorite: next }),
    })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { r: r, j: j }; }); })
      .then(function (x) {
        if (!x.r.ok || !x.j.ok) throw new Error(x.j.error || ("HTTP " + x.r.status));
        var escId = (window.CSS && typeof window.CSS.escape === "function") ? window.CSS.escape(id) : String(id).replace(/[^A-Za-z0-9_-]/g, "\\$&");
        doc.querySelectorAll('button[data-favorite="' + escId + '"]').forEach(function (el) { setPressed(el, next); });
        if (b.closest(".pagelist")) window.location.reload();
      })
      .catch(function (err) { if (window.wikiToast) window.wikiToast("收藏失败：" + err.message); })
      .then(function () { b.disabled = false; });
  });
})();
