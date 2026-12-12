/* wiki-v3 Service Worker。
 *
 * 目标只有两个：装到主屏后**离线也能打开已读过的页**，以及**换网络时不白屏**。
 * 不做后台同步、不做推送——没有需求就不引入这两块的失败面。
 *
 * 版本与预缓存清单由服务端在下发时注入（src/pwa.ts）：资产内容一变，
 * 这个文件的字节就变，浏览器才会认为 SW 有更新。
 */
const VERSION = "__WIKI_VERSION__";
const PRECACHE = __WIKI_PRECACHE__;
const CACHE = "wiki-v3-" + VERSION;

/** 这些路径永远走网络，缓存了只会给出错误答案 */
function isBypassed(url) {
  return (
    url.pathname.startsWith("/api/") ||
    // 工作目录的内容同样会被 agent 随时改写，缓存了只会给出过期答案
    url.pathname === "/folders" || url.pathname.startsWith("/folders/") ||
    url.pathname === "/sw.js" ||
    url.pathname === "/manifest.webmanifest"
  );
}

/**
 * 能不能把这个响应放进缓存。
 *
 * `res.redirected` 这条是**必须**的，不是防御性编程：
 * 缓存一个「重定向后」的响应，之后拿它去满足一次导航请求，浏览器会抛
 * "a redirected response was used for a request whose redirect mode is not follow"，
 * 页面直接打不开。本站 `/p/:title` → `/w/:id` 就是 302，正好踩这个坑。
 */
function shouldCache(request, response) {
  if (request.method !== "GET") return false;
  if (!response || !response.ok || response.status !== 200) return false;
  if (response.type !== "basic") return false; // 跨域 / opaque 不进缓存
  if (response.redirected) return false;
  return !isBypassed(new URL(request.url));
}

function isNavigation(request) {
  return request.mode === "navigate";
}

/**
 * 预缓存一个地址。
 *
 * **不能用 `cache.add()`**：它会把 fetch 到的东西无条件塞进去。
 * 本站在 gate-auth 后面，登录态过期时 `/` 会 302 到同源的 `/__gate/login`，
 * `cache.add("/")` 就把登录页当成首页存了下来——之后离线打开首页看到的是登录框。
 * 走 fetch + shouldCache，重定向过的响应直接不收。
 */
async function precacheOne(cache, url, fetchImpl) {
  try {
    const req = new Request(url, { cache: "reload" });
    const res = await (fetchImpl || fetch)(req);
    if (!shouldCache(req, res)) return false;
    await cache.put(req, res);
    return true;
  } catch (_) {
    // 单个资产拿不到不该让整次安装失败
    return false;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => Promise.all(PRECACHE.map((u) => precacheOne(c, u)))));
  // 不自动 skipWaiting：正在读的长文不该被一次静默换版打断。
  // 新版本停在 waiting，由页面上的提示条让人自己点（见 pwa.js）。
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("wiki-v3-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "skip-waiting") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isBypassed(url)) return;

  // 导航：**网络优先**。知识库的内容会被 agent 随时改写，
  // 缓存优先会让人读到旧页——离线可用不值得用「默认读旧」来换。
  if (isNavigation(req)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (shouldCache(req, res)) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match("/offline"))),
    );
    return;
  }

  // 静态资产：先给缓存里的，同时后台更新（stale-while-revalidate）。
  // 资产名不带 hash，靠这条保证下次打开就是新的。
  event.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req)
        .then((res) => {
          if (shouldCache(req, res)) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || net;
    }),
  );
});

// 纯函数导出给测试用；浏览器里挂一个属性没有副作用
self.__swInternals = { shouldCache, isNavigation, isBypassed, precacheOne, VERSION, CACHE };
