/* PWA 装配：注册 Service Worker、提示更新、引导装到主屏。
   每页都加载，体积要小；vanilla，无框架（家规）。 */
(function () {
  "use strict";
  if (!("serviceWorker" in navigator)) return;

  var toast = window.wikiToast;

  // 冷启动、从后台返回都检查更新；开始操作后才改为提示，避免刷新吞掉输入。
  var reloading = false, registration = null, checking = null;
  var freshEntry = true, notifiedWorker = null, pendingReload = false, approvedReload = false;
  function hasWork() {
    if (window.wikiSelectionActive && window.wikiSelectionActive()) return true;
    var stop = document.getElementById('stop');
    if (stop && !stop.hidden) return true;
    return Array.from(document.querySelectorAll('textarea, input, [contenteditable="true"]')).some(function (input) {
      if (['hidden', 'radio', 'checkbox', 'button', 'submit', 'reset', 'range', 'color'].indexOf(input.type) >= 0) return false;
      return (input.value || input.textContent || '').trim() !== '';
    });
  }
  function reload() {
    if (reloading) return;
    reloading = true; location.reload();
  }
  function safeEntry() { return freshEntry && document.visibilityState !== 'hidden' && !hasWork(); }
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    // 首次安装的 claim 不需要重载；其他窗口触发激活也不能打断当前输入。
    if (!hadController) { hadController = true; return; }
    pendingReload = true;
    if (approvedReload || safeEntry()) reload();
    else toast('有新版本', '刷新', reload);
  });
  var hadController = !!navigator.serviceWorker.controller;
  function offerUpdate(worker) {
    if (notifiedWorker === worker) return;
    notifiedWorker = worker;
    toast('有新版本', '刷新', function () {
      // 用户主动点刷新即允许本窗口切换，其他窗口仍保留自己的工作。
      approvedReload = true;
      pendingReload = true;
      worker.postMessage({ type: "skip-waiting" });
    });
  }
  function handleUpdate(worker) {
    if (!navigator.serviceWorker.controller) return;
    if (safeEntry()) worker.postMessage({ type: "skip-waiting" });
    else offerUpdate(worker);
  }
  function watch(worker) {
    if (!worker) return;
    if (worker.state === 'installed') handleUpdate(worker);
    else worker.addEventListener('statechange', function () {
      if (worker.state === 'installed') handleUpdate(worker);
    });
  }
  function checkUpdate() {
    if (!registration || checking) return;
    if (registration.waiting) handleUpdate(registration.waiting);
    checking = registration.update().catch(function () {}).finally(function () { checking = null; });
  }
  function enter() {
    if (document.visibilityState === 'hidden') return;
    freshEntry = true;
    if (pendingReload && safeEntry()) return reload();
    checkUpdate();
  }
  document.addEventListener('visibilitychange', enter);
  window.addEventListener('pageshow', enter);
  window.addEventListener('online', checkUpdate);
  // 不用固定 5 秒窗口：慢网下载完成时，只要还没操作就可直接更新。
  ['pointerdown', 'keydown', 'input'].forEach(function (name) {
    document.addEventListener(name, function () { freshEntry = false; }, {capture:true, passive:true});
  });
  navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'}).then(function (reg) {
    registration = reg;
    reg.addEventListener('updatefound', function () { watch(reg.installing); });
    watch(reg.installing);
    checkUpdate();
  }).catch(function () {});

  // —— 装到主屏
  var standalone =
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) return;

  var deferred = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    var btn = document.getElementById("install");
    if (!btn) return;
    btn.hidden = false;
    btn.addEventListener("click", function () {
      btn.hidden = true;
      deferred.prompt();
      deferred = null;
    });
  });

  // iOS Safari 没有 beforeinstallprompt，装主屏只能手动。
  // 提示一次就记住，不反复骚扰。
  var isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);
  if (isIOS) {
    try {
      if (!localStorage.getItem("wiki-a2hs-hinted")) {
        localStorage.setItem("wiki-a2hs-hinted", "1");
        toast("想常用？分享 → 添加到主屏幕", null, null);
      }
    } catch (_) {
      // 隐私模式下 localStorage 会抛，不提示就是了
    }
  }
})();
