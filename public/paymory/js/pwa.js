// Paymory · PWA：正式域名自动注册；本地默认不注册，?pwa=test 才启用，避免 SW 缓存干扰开发与最坏数据注入。
window.PM = window.PM || {};
PM.pwa = (function () {
  const bar = document.getElementById('pwaUpdate');
  const button = document.getElementById('pwaRefresh');
  const local = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
  const testMode = new URLSearchParams(location.search).get('pwa') === 'test';
  // SW 按路径接管，查询参数不会限定作用域；本地测试过后，无查询的开发页要主动摘掉测试 SW，避免读到旧 data.js
  if (local && !testMode && 'serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .then(() => ('caches' in window ? caches.keys() : []))
      .then((names) => Promise.all(names.filter((n) => n.startsWith('paymory-')).map((n) => caches.delete(n))))
      .catch(() => {});
  }
  const enabled = (!local || testMode) && ('serviceWorker' in navigator) && window.isSecureContext;
  let waiting = null;
  let hadController = !!navigator.serviceWorker.controller;
  let reloading = false;

  function show(worker) {
    waiting = worker || null;
    if (bar) bar.hidden = false;
  }

  function cacheResources() {
    const set = new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.startsWith(location.origin)));
    // 响应式图片的其它档位此刻没被取到，但换设备像素比或重排后会用到：一起补进离线缓存
    document.querySelectorAll('img[srcset]').forEach((img) => {
      img.getAttribute('srcset').split(',').forEach((part) => {
        const u = part.trim().split(/\s+/)[0];
        if (u) { try { set.add(new URL(u, location.href).href); } catch (e) { /* 忽略坏地址 */ } }
      });
    });
    const urls = [...set];
    if (urls.length && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'CACHE_URLS', urls });
  }

  function init() {
    if (!enabled || !bar || !button) return;
    button.addEventListener('click', () => {
      if (waiting) waiting.postMessage('SKIP_WAITING');
      else location.reload();
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // 首次安装也会 claim，但那时没有旧 controller：不刷新，只把页面已经取过的资源补进离线缓存
      if (!hadController) {
        hadController = true;
        if (document.readyState === 'complete') cacheResources();
        else addEventListener('load', cacheResources, { once: true });
        // 启动是异步的（先开库再渲染），首屏图片可能在 claim 之后才取：再补两次，页面隐藏时也补一次
        setTimeout(cacheResources, 2500);
        setTimeout(cacheResources, 6000);
        document.addEventListener('visibilitychange', () => { if (document.hidden) cacheResources(); });
        return;
      }
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js', { scope: './' }).then((reg) => {
      if (reg.waiting) show(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) show(worker);
        });
      });
    }).catch(() => { /* PWA 是增强，注册失败不阻塞本子 */ });
  }

  return { init, enabled, show, cache: cacheResources };
})();
PM.pwa.init();
