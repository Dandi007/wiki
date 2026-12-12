/* 阅读页的交互：阅读设置（字体 / 字号 / 主题）、Aa 与 ··· 浮层、目录高亮、位置记忆。
 *
 * 全部是渐进增强：脚本没跑起来时，正文、目录链接、导出与源码链接都仍然可用。
 * 主题的首屏落地不在这里，在 views.ts 的内联脚本里（见那里为什么）。
 */
(function () {
  "use strict";
  var article = document.querySelector("article[data-page-id]");
  if (!article) return;

  /* —— 阅读设置：字体 / 字号 / 主题 —— */
  var controls = document.querySelector(".reading-controls");
  var toggles = document.querySelectorAll(".reading-toggle");
  var menu = document.querySelector(".page-menu");
  var moreToggles = document.querySelectorAll("[data-more-toggle]");
  var lastToggle = null;
  var PREF_KEY = "wiki.reading";
  var THEME_KEY = "wiki.theme";
  var THEMES = ["auto", "light", "sepia", "dark"];

  function readPref() {
    try {
      var v = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
      return {
        font: v.font === "sans" ? "sans" : "serif",
        size: Math.max(16, Math.min(26, Number(v.size) || 17)),
      };
    } catch (_) {
      return { font: "serif", size: 17 };
    }
  }

  var pref = readPref();

  function applyReadingPreference(save) {
    article.setAttribute("data-reading-font", pref.font);
    article.style.setProperty("--reading-size", pref.size + "px");
    if (controls) {
      controls.querySelectorAll("[data-reading-font]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.dataset.readingFont === pref.font));
      });
      var out = controls.querySelector(".reading-size");
      if (out) out.textContent = pref.size + "px";
      var minus = controls.querySelector('[data-reading-size="-1"]');
      var plus = controls.querySelector('[data-reading-size="1"]');
      if (minus) minus.disabled = pref.size <= 16;
      if (plus) plus.disabled = pref.size >= 26;
    }
    if (save) {
      try { localStorage.setItem(PREF_KEY, JSON.stringify(pref)); } catch (_) {}
    }
    // 字号变了，滚到的位置会变；让位置记忆重新量一次
    window.dispatchEvent(new Event("resize"));
  }

  function storedTheme() {
    try {
      var t = localStorage.getItem(THEME_KEY);
      return THEMES.indexOf(t) >= 0 ? t : "auto";
    } catch (_) {
      return "auto";
    }
  }

  function systemTheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyTheme(choice, save) {
    var resolved = choice === "auto" ? systemTheme() : choice;
    document.documentElement.dataset.theme = resolved;
    if (save) {
      try {
        if (choice === "auto") localStorage.removeItem(THEME_KEY);
        else localStorage.setItem(THEME_KEY, choice);
      } catch (_) {}
    }
    if (controls) {
      controls.querySelectorAll("[data-theme-choice]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice));
      });
    }
    syncThemeColor();
    // 图（mermaid / 交互图）要跟着换一套颜色，它们各自监听这个事件
    window.dispatchEvent(new CustomEvent("wiki:theme", { detail: { theme: resolved } }));
  }

  /** 系统栏跟随页面底色——换了主题不跟着换，Android 上就是一条割裂的色带 */
  function syncThemeColor() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    if (bg) meta.setAttribute("content", bg);
  }

  // Aa 设置与 ··· 菜单共用一套开合语义：点按钮开、点外面关、Esc 关，
  // 两者互斥；关闭后焦点回到打开它的那个按钮。
  function setExpanded(nodes, on) {
    nodes.forEach(function (n) { n.setAttribute("aria-expanded", String(on)); });
  }

  function openControls(open) {
    if (!controls) return;
    if (open && menu && !menu.hidden) openMenu(false);
    controls.hidden = !open;
    setExpanded(toggles, open);
    if (open) {
      var first = controls.querySelector("button");
      if (first) first.focus({ preventScroll: true });
    }
  }

  function openMenu(open) {
    if (!menu) return;
    if (open && controls && !controls.hidden) openControls(false);
    menu.hidden = !open;
    setExpanded(moreToggles, open);
    if (open) {
      // 菜单里收藏那一行在桌面是隐藏的，焦点要落到真正可见的第一项
      var items = Array.prototype.slice.call(menu.querySelectorAll("a, button, summary")).filter(function (el) {
        return el.offsetParent !== null;
      });
      if (items[0]) items[0].focus({ preventScroll: true });
    }
  }

  if (controls) {
    toggles.forEach(function (toggle) {
      toggle.addEventListener("click", function (e) {
        e.stopPropagation();
        lastToggle = toggle;
        openControls(controls.hidden);
      });
    });
    controls.addEventListener("click", function (e) { e.stopPropagation(); });
  }

  if (menu) {
    moreToggles.forEach(function (toggle) {
      toggle.addEventListener("click", function (e) {
        e.stopPropagation();
        lastToggle = toggle;
        openMenu(menu.hidden);
      });
    });
    menu.addEventListener("click", function (e) { e.stopPropagation(); });
    // 点菜单里的链接之后收起，避免返回时还挂着旧浮层
    menu.querySelectorAll("a[href]").forEach(function (a) {
      a.addEventListener("click", function () { openMenu(false); });
    });
  }

  document.addEventListener("click", function (e) {
    // 点到浮层与触发器之外就收起（触发器自己 stopPropagation，不会走到这里）
    if (controls && !controls.hidden && !controls.contains(e.target)) openControls(false);
    if (menu && !menu.hidden && !menu.contains(e.target)) openMenu(false);
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (controls && !controls.hidden) {
      openControls(false);
      if (lastToggle) lastToggle.focus({ preventScroll: true });
    } else if (menu && !menu.hidden) {
      openMenu(false);
      if (lastToggle) lastToggle.focus({ preventScroll: true });
    }
  });

  if (controls) {
    controls.querySelectorAll("[data-reading-font]").forEach(function (button) {
      button.addEventListener("click", function () {
        pref.font = button.dataset.readingFont;
        applyReadingPreference(true);
      });
    });
    controls.querySelectorAll("[data-reading-size]").forEach(function (button) {
      button.addEventListener("click", function () {
        pref.size = Math.max(16, Math.min(26, pref.size + Number(button.dataset.readingSize)));
        applyReadingPreference(true);
      });
    });
    controls.querySelectorAll("[data-theme-choice]").forEach(function (button) {
      button.addEventListener("click", function () { applyTheme(button.dataset.themeChoice, true); });
    });
  }

  applyReadingPreference(false);
  applyTheme(storedTheme(), false);

  // 选了「自动」的话，系统切主题时跟着切
  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    var onScheme = function () { if (storedTheme() === "auto") applyTheme("auto", false); };
    if (mq.addEventListener) mq.addEventListener("change", onScheme);
    else if (mq.addListener) mq.addListener(onScheme);
  }

  /* —— 目录：宽屏收起 / 展开 —— */
  var TOC_KEY = "wiki.toc";
  var tocToggles = document.querySelectorAll("[data-toc-toggle]");
  var tocClose = document.querySelector(".toc-close");
  var tocReopen = document.querySelector(".toc-reopen");

  function storedTocCollapsed() {
    try { return localStorage.getItem(TOC_KEY) === "collapsed"; }
    catch (_) { return false; }
  }

  function applyToc(collapsed, save) {
    if (collapsed) document.documentElement.dataset.toc = "collapsed";
    else delete document.documentElement.dataset.toc;
    tocToggles.forEach(function (b) { b.setAttribute("aria-expanded", String(!collapsed)); });
    if (save) {
      try {
        if (collapsed) localStorage.setItem(TOC_KEY, "collapsed");
        else localStorage.removeItem(TOC_KEY);
      } catch (_) {}
    }
  }

  if (tocToggles.length) {
    applyToc(storedTocCollapsed(), false);
    tocToggles.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var next = document.documentElement.dataset.toc !== "collapsed";
        applyToc(next, true);
        var target = next ? tocReopen : tocClose;
        if (target && target.offsetParent !== null) target.focus({ preventScroll: true });
      });
    });
  }

  /* —— 目录：当前章节高亮 —— */
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll("[data-toc-target]"));
  if (tocLinks.length) {
    var byId = {};
    tocLinks.forEach(function (a) { byId[a.dataset.tocTarget] = a; });
    var headings = tocLinks
      .map(function (a) { return document.getElementById(a.dataset.tocTarget); })
      .filter(Boolean);
    var active = null;
    function setActive(id) {
      if (active === id) return;
      active = id;
      tocLinks.forEach(function (a) {
        if (a.dataset.tocTarget === id) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      });
    }
    /** 视口上沿往下 20% 处作为「正在读哪里」的判定线 */
    function update() {
      var line = window.innerHeight * 0.2;
      var current = null;
      for (var i = 0; i < headings.length; i++) {
        var r = headings[i].getBoundingClientRect();
        if (r.top <= line) current = headings[i].id;
        else break;
      }
      if (current) setActive(current);
      else if (headings[0]) {
        // 还没滚过第一个标题：不标任何一条，避免一进来就误报
        tocLinks.forEach(function (a) { a.removeAttribute("aria-current"); });
        active = null;
      }
    }
    var ticking = false;
    window.addEventListener("scroll", function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () { ticking = false; update(); });
    }, { passive: true });
    update();

    // 点目录：平滑跳转（CSS scroll-behavior 负责动画，这里只负责改 hash 语义）
    tocLinks.forEach(function (a) {
      a.addEventListener("click", function (e) {
        var target = document.getElementById(a.dataset.tocTarget);
        if (!target) return;
        e.preventDefault();
        if (history.replaceState) history.replaceState(null, "", "#" + a.dataset.tocTarget);
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  /* —— 阅读位置记忆 —— */
  var pageId = article.dataset.pageId;
  var KEY = "wiki.pos." + pageId;
  /** 低于这个比例当作「还在开头」，不值得恢复也不值得记 */
  var MIN = 0.03;

  function scrollable() {
    return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  }
  function currentRatio() {
    var max = scrollable();
    return max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
  }

  function readLocal() {
    try {
      var v = parseFloat(localStorage.getItem(KEY));
      return isFinite(v) ? v : 0;
    } catch (_) {
      return 0; // 隐私模式下会抛
    }
  }
  function writeLocal(r) {
    try { localStorage.setItem(KEY, String(r)); } catch (_) {}
  }

  // —— 恢复
  var at = parseFloat(new URLSearchParams(location.search).get("at"));
  // 从首页「继续读」点进来时 ?at= 是权威的（它可能来自另一台设备）
  var target = isFinite(at) ? at : readLocal();

  // back/forward 交给浏览器自己的滚动恢复，别跟它抢
  var navType = (performance.getEntriesByType("navigation")[0] || {}).type;
  if (target > MIN && navType !== "back_forward" && !location.hash) {
    var go = function () { window.scrollTo(0, scrollable() * target); };
    go();
    // 字体/图片落位后高度会变，再对一次
    window.addEventListener("load", go, { once: true });
    if (document.fonts) document.fonts.ready.then(go);
    setTimeout(function () {
      window.wikiToast("已回到上次读到的位置", "回到顶部", function () {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }, 6000);
    }, 400);
  }

  // —— 记录
  var lastSent = target;
  function remember(force) {
    var r = currentRatio();
    if (!force && Math.abs(r - lastSent) < 0.02) return;
    lastSent = r;
    writeLocal(r);
  }

  var timer = null;
  window.addEventListener(
    "scroll",
    function () {
      if (timer) return;
      timer = setTimeout(function () { timer = null; remember(false); }, 400);
    },
    { passive: true },
  );

  /** 服务端只在离开这一页时写一次——它记的是「最近读的是哪一页」，不需要实时 */
  function push() {
    remember(true);
    var body = JSON.stringify({ page_id: pageId, ratio: currentRatio() });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/v1/state/position", new Blob([body], { type: "application/json" }));
        return;
      }
    } catch (_) {}
    // sendBeacon 不可用时退回 keepalive fetch；失败也不打扰人
    fetch("/api/v1/state/position", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body,
      keepalive: true,
    }).catch(function () {});
  }

  // pagehide 覆盖了「关标签 / 前进后退 / 切 app」；visibilitychange 兜手机后台
  window.addEventListener("pagehide", push);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") push();
  });
})();
