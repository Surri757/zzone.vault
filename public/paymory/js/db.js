// Paymory · 持久层：IndexedDB。记忆、档案与设置都落在本机，不上传任何服务器。
// 没有 IndexedDB（隐私模式、老浏览器）时 available=false，应用退回"仅本次会话"并明确告知用户。
window.PM = window.PM || {};
PM.db = (function () {
  const NAME = 'paymory';
  const VERSION = 1;
  let handle = null;
  const api = { available: false, error: null };

  const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('blocked')); });
  const tx = (mode, names) => handle.transaction(names, mode);

  api.open = async function () {
    if (handle) return true;
    if (!('indexedDB' in window)) { api.error = 'no-indexeddb'; return false; }
    try {
      const open = indexedDB.open(NAME, VERSION);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('archives')) db.createObjectStore('archives', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('memories')) db.createObjectStore('memories', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      handle = await req(open);
      api.available = true;
      return true;
    } catch (e) { api.error = String(e && e.message || e); return false; }
  };

  const plain = (v) => JSON.parse(JSON.stringify(v));
  api.load = async function () {
    const t = tx('readonly', ['archives', 'memories', 'meta']);
    const [archives, memories, meta] = await Promise.all([
      req(t.objectStore('archives').getAll()), req(t.objectStore('memories').getAll()), req(t.objectStore('meta').getAll()),
    ]);
    const metaMap = {};
    (meta || []).forEach((m) => { metaMap[m.key] = m.value; });
    return { archives: archives || [], memories: memories || [], meta: metaMap };
  };
  api.putMemory = (m) => { const t = tx('readwrite', ['memories']); return req(t.objectStore('memories').put(plain(m))); };
  api.putArchive = (a) => { const t = tx('readwrite', ['archives']); return req(t.objectStore('archives').put(plain(a))); };
  api.removeArchive = (id, memIds) => {
    const t = tx('readwrite', ['archives', 'memories']);
    t.objectStore('archives').delete(id);
    (memIds || []).forEach((mid) => t.objectStore('memories').delete(mid));
    return new Promise((ok, no) => { t.oncomplete = () => ok(true); t.onerror = () => no(t.error); t.onabort = () => no(t.error); });
  };
  api.setMeta = (key, value) => { const t = tx('readwrite', ['meta']); return req(t.objectStore('meta').put({ key, value })); };
  api.clear = () => {
    const t = tx('readwrite', ['archives', 'memories']);
    t.objectStore('archives').clear(); t.objectStore('memories').clear();
    return new Promise((ok, no) => { t.oncomplete = () => ok(true); t.onerror = () => no(t.error); t.onabort = () => no(t.error); });
  };
  /** 整本替换：导入备份或首次播种 */
  api.replaceAll = async function (data) {
    const t = tx('readwrite', ['archives', 'memories']);
    const a = t.objectStore('archives'); const m = t.objectStore('memories');
    a.clear(); m.clear();
    (data.archives || []).forEach((x) => a.put(plain(x)));
    (data.memories || []).forEach((x) => m.put(plain(x)));
    return new Promise((ok, no) => { t.oncomplete = () => ok(true); t.onerror = () => no(t.error); t.onabort = () => no(t.error); });
  };
  /** 估算占用（给"存储"设置用） */
  api.usage = async function () {
    try { const e = await navigator.storage.estimate(); return { used: e.usage || 0, quota: e.quota || 0 }; } catch (err) { return { used: 0, quota: 0 }; }
  };
  /** 请求持久化存储：浏览器尽量别在空间紧张时清掉我们的数据 */
  api.persist = async function () {
    try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (err) { /* 不支持就算了 */ }
    return false;
  };
  return api;
})();
