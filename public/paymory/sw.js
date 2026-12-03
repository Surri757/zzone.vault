/* Paymory 离线外壳：安装时缓存应用骨架，导航 network-first，资产 stale-while-revalidate。
 * 新 SW 默认先等待，页面弹出非阻断提示；用户点“刷新看看”后 postMessage(SKIP_WAITING) 才激活。 */
const CACHE = 'paymory-v3';
const SCOPE = new URL('./', self.location.href).pathname;
const SHELL = [
  './', './index.html', './manifest.webmanifest', './privacy.html', './terms.html',
  './css/tokens.css', './css/base.css', './css/parts.css', './css/journal.css', './css/night.css', './css/sanctuary.css', './css/motion.css', './css/atmosphere.css',
  './js/db.js', './js/data.js', './js/stickers.js', './js/ui.js', './js/motion.js', './js/sanctuary.js', './js/launch.js', './js/pwa.js', './js/atmosphere.js', './js/main.js',
  './img/icon.svg', './img/icon-192.png', './img/icon-512.png', './img/icon-maskable-512.png', './img/icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('paymory-') && name !== CACHE).map((name) => caches.delete(name)));
    await clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE) || url.pathname.endsWith('/sw.js')) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) {
          const copy = res.clone();
          // 缓存写失败不能吞掉成功的网络响应；后台补写，失败忽略
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy)).catch(() => {});
        }
        return res;
      } catch {
        return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(req);
    const network = fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => null);
    return cached || (await network) || Response.error();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') return self.skipWaiting();
  // 首次激活时页面已经取过一批资源（字体、图片），它们没经过 SW；把这些 URL 补进 Cache API，离线重载才完整。
  if (event.data && event.data.type === 'CACHE_URLS' && Array.isArray(event.data.urls)) {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE);
      const urls = event.data.urls.filter((u) => {
        try { const x = new URL(u, self.location.href); return x.origin === self.location.origin && x.pathname.startsWith(SCOPE) && !x.pathname.endsWith('/sw.js'); }
        catch { return false; }
      });
      await Promise.all(urls.map((u) => cache.add(u).catch(() => {})));
    })());
  }
});
