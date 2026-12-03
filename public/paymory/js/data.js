// Paymory · 数据层：记忆（原子事件）+ 档案（任意主体），聚合值全部由记忆推导
// 持久化由 PM.db（IndexedDB）负责；本文件保持同步 API，变更后调用 db 落盘。
// 演示数据只在首次启动时播种一次，之后刷新不再还原——用户写下的就是他的。
window.PM = window.PM || {};
PM.store = (function () {
  const DAY = 86400000;
  const real = new Date();
  // 把"今天"固定在 15:20，示例里的时间先后才稳定
  const today = new Date(real.getFullYear(), real.getMonth(), real.getDate(), 15, 20);
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const daysSince = (d) => Math.max(0, Math.round((startOf(today) - startOf(d)) / DAY));
  const at = (daysAgo, h, m) => { const d = new Date(today); d.setDate(d.getDate() - daysAgo); d.setHours(h, m, 0, 0); return d; };

  /* ---------- 演示种子：只在空库首次启动时用 ---------- */
  const SEED_ARCHIVES = [
    { id: 'wangcai', name: '旺财', kind: '宠物', since: at(487, 10, 0), img: 'img/wangcai.jpg', tape: '#EFA9B4', first: '把它接回家', verb: '陪你的日子', quote: '它花掉你的每一笔，<br>换回的是摇尾巴。' },
    { id: 'laowang', name: '老王麻辣烫', kind: '食堂', since: at(1096, 13, 10), img: 'img/laowang.jpg', tape: '#A9C89A', first: '第一次走进这家店', verb: '认识你的日子', quote: '三年，一碗又一碗。<br>你是这家店最熟的一张脸。' },
    { id: 'guitar', name: '那把吉他', kind: '物品', since: at(1090, 16, 0), img: 'img/guitar.jpg', tape: '#F2D488', first: '从琴行抱回来', verb: '拥有它的日子', quote: '几套弦和无数个晚上，<br>教会你四个和弦。' },
    { id: 'music', name: '音乐会员', kind: '订阅', since: at(1362, 9, 0), img: 'img/music.jpg', tape: '#C3B3DE', first: '开了第一个月', verb: '陪着你的日子', quote: '每月 30 元，<br>买断通勤路上的三小时。' },
    { id: 'shows', name: '2026 演唱会', kind: '事件', since: at(250, 19, 0), img: 'img/shows.jpg', tape: '#F09C82', first: '第一场', verb: '开演以来的日子', quote: '三场，荧光棒还留着。<br>那是今年最吵的晚上。' },
    { id: 'ta', name: '林同学', kind: '朋友', since: at(809, 18, 0), img: 'img/ta.jpg', tape: '#EFA9B4', first: '第一顿饭', verb: '认识她的日子', quote: '她说下次她请。<br>那顿饭没有谈工作。' },
    { id: 'milk', name: '一点点', kind: '奶茶', since: at(926, 15, 0), img: 'img/milk.jpg', tape: '#9FC3DF', first: '第一杯', verb: '喝过来的日子', quote: '一杯又一杯。<br>第 97 杯已经在路上了。' },
    { id: 'barber', name: '阿强理发', kind: '服务', since: at(1012, 11, 0), img: 'img/barber.jpg', tape: '#9FD3C4', first: '第一次剪', verb: '找他剪头发的日子', quote: '每次都说：<br>稍微剪短一点。' },
  ];
  let seq = 0;
  // 没有封面照片的档案用一张纸色占位，避免出现空 src 的破图
  const PLACEHOLDER = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#E9DFCC"/><circle cx="48" cy="48" r="14" fill="none" stroke="#B5432F" stroke-width="2"/></svg>');
  const mem = (archive, what, amount, when, note, extra) => Object.assign(
    { id: 'm' + (++seq), archive, what, amount, note: note || '', when }, extra || {});
  const SEED_MEMORIES = () => [
    mem('wangcai', '宠物店洗澡', 120, at(0, 14, 20), '洗完香香的，在楼下疯狂甩毛', { kind: 'receipt', photo: 'img/bath.jpg' }),
    mem('laowang', '微辣加蛋', 23, at(1, 12, 40), '降温第一碗', { kind: 'receipt' }),
    mem('milk', '四季奶青 去冰三分糖', 16, at(2, 16, 5), '第 96 杯', { kind: 'polaroid', photo: 'img/milk.jpg' }),
    mem('music', '黑胶会员续费', 30, at(5, 8, 0), '第 36 个月，自动扣的', { kind: 'stamp' }),
    mem('wangcai', '江边跑步', 0, at(6, 17, 30), '没花钱，它很开心', { kind: 'polaroid', photo: 'img/run.jpg' }),
    mem('barber', '剪短', 60, at(8, 11, 15), '夏天剩下的最后一点', { kind: 'receipt' }),
    mem('ta', '太二酸菜鱼，我请', 158, at(11, 18, 50), '她说下次她请', { kind: 'polaroid', photo: 'img/fish.jpg' }),
    mem('shows', '五月天', 960, at(16, 19, 30), '第三排，荧光棒还留着', { kind: 'ticket', photo: 'img/shows.jpg', seat: '内场 C 区 · 3 排 11 号' }),
    mem('laowang', '加牛肉', 28, at(19, 13, 5), '这次多要了一勺蒜泥', { kind: 'receipt' }),
    mem('guitar', '换第 6 套弦', 45, at(23, 20, 10), '011 的手感果然亮', { kind: 'receipt' }),
  ];

  /* ---------- 运行时状态 ---------- */
  const archives = [];
  const memories = [];
  const byId = {};
  let months = {};           // id -> 12 个月的金额（当前年）
  let dirty = true;
  let rev = 0;                // 每次变更 +1：异步恢复数据时用它判断"用户是否已经动过手"
  let frozen = false;         // 测试 fixture 注入后冻结推导，保留它写死的边界值
  let db = null;             // PM.db，bind 之后才有
  let persistError = null;
  const listeners = [];
  const TAPES = ['#EFA9B4', '#A9C89A', '#F2D488', '#9FC3DF', '#C3B3DE', '#F09C82', '#9FD3C4'];

  const list = () => memories.slice().sort((a, b) => (b.when - a.when) || (Number(b.id.slice(1)) - Number(a.id.slice(1))));
  const getArchive = (id) => byId[id] || { id, name: '未归档', kind: '记忆', since: today, img: '', tape: '#C3B3DE', first: '', verb: '', quote: '', menu: [], marks: [] };
  const getMemory = (id) => memories.find((m) => m.id === id);
  const ofArchive = (id) => list().filter((m) => m.archive === id);

  /* ---------- 聚合：全部由记忆推导，绝不写死 ---------- */
  function derive() {
    if (frozen || !dirty) return;
    dirty = false;
    const year = today.getFullYear();
    const month = today.getMonth();
    months = {};
    for (const a of archives) {
      const ms = memories.filter((m) => m.archive === a.id);
      a.count = ms.length;
      a.total = ms.reduce((s, m) => s + (Number(m.amount) || 0), 0);
      a.marks = [...new Set(ms.filter((m) => m.when.getFullYear() === year && m.when.getMonth() === month).map((m) => m.when.getDate()))].sort((x, y) => x - y);
      months[a.id] = Array.from({ length: 12 }, (_, i) => ms.filter((m) => m.when.getFullYear() === year && m.when.getMonth() === i).reduce((s, m) => s + (Number(m.amount) || 0), 0));
      // 最常做的：按"做了什么"计数，取前 5
      const freq = new Map();
      ms.forEach((m) => { const k = (m.what || '').trim(); if (k) freq.set(k, (freq.get(k) || 0) + 1); });
      a.menu = [...freq.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
      const first = ms.slice().sort((x, y) => x.when - y.when)[0];
      if (first) a.first = first.what;
      // 第 N 次：同一档案里按时间排位
      const ordered = ms.slice().sort((x, y) => x.when - y.when);
      ordered.forEach((m, i) => { m.nth = i + 1; });
    }
  }
  const touch = () => { dirty = true; rev++; listeners.forEach((fn) => { try { fn(); } catch (e) { /* 监听器不该拦住保存 */ } }); };

  function stats(id) {
    const a = byId[id];
    if (!a) return { days: 0, total: 0, count: 0, avg: 0, first: today, last: today };
    derive();
    const ms = ofArchive(id);
    return {
      days: daysSince(a.since), total: a.total, count: a.count, avg: a.count > 0 ? Math.round(a.total / a.count) : 0,
      first: a.since, last: ms.length ? ms[0].when : a.since,
    };
  }
  function statsAll() {
    derive();
    const first = archives.length ? archives.reduce((min, a) => (a.since < min ? a.since : min), archives[0].since) : today;
    return { days: archives.length ? daysSince(first) : today, total: archives.reduce((s, a) => s + a.total, 0), count: archives.reduce((s, a) => s + a.count, 0) };
  }
  function groups() {
    const out = [];
    const key = (d) => d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
    for (const m of list()) {
      const k = key(m.when);
      const last = out[out.length - 1];
      if (last && last.key === k) last.list.push(m); else out.push({ key: k, when: m.when, list: [m] });
    }
    return out;
  }
  const monthTotal = (id) => { derive(); return (months[id] || []).reduce((s, v) => s + v, 0); };
  function allMonthTotal() {
    derive();
    return Array.from({ length: 12 }, (_, i) => archives.reduce((s, a) => s + ((months[a.id] || [])[i] || 0), 0));
  }
  /** 回望小票的行：按"做了什么"归类的金额前 5，其余合并 */
  function breakdown(id) {
    derive();
    const a = byId[id];
    if (!a) return [];
    const map = new Map();
    memories.filter((m) => m.archive === id).forEach((m) => { const k = (m.what || '其它').trim(); map.set(k, (map.get(k) || 0) + (Number(m.amount) || 0)); });
    const rows = [...map.entries()].filter((r) => r[1] > 0).sort((x, y) => y[1] - x[1]);
    const head = rows.slice(0, 5);
    const rest = rows.slice(5).reduce((s, r) => s + r[1], 0);
    if (rest > 0) head.push(['其它', rest]);
    return head.length ? head : [[a.name, 0]];
  }
  /** 峰值月的那句人话：有事件类档案的记忆就是"看了场演出" */
  function peakNote(monthIndex) {
    const year = today.getFullYear();
    return memories.some((m) => m.when.getFullYear() === year && m.when.getMonth() === monthIndex && (byId[m.archive] || {}).kind === '事件') ? '看了场演出' : '这个月日子贴得最满';
  }

  /* ---------- 变更：改完即落盘 ---------- */
  const save = (fn) => {
    touch();
    if (!db) return;
    try { const p = fn(db); if (p && p.catch) p.catch((e) => { persistError = e; }); } catch (e) { persistError = e; }
  };
  function addMemory(m) {
    m.id = 'm' + (++seq);
    m.when = m.when || new Date(today);
    m.amount = Number(m.amount) || 0;
    memories.push(m);
    save((d) => d.putMemory(m));
    return m;
  }
  function addArchive(a) {
    const id = a.id || ('a' + (++seq) + Date.now().toString(36));
    const arch = Object.assign({ id, kind: '陪伴', since: today, img: PLACEHOLDER, tape: TAPES[archives.length % TAPES.length], first: '', verb: '陪你的日子', quote: '钱花掉了，<br>日子留下来了。' }, a, { id });
    if (!arch.img) arch.img = PLACEHOLDER;
    if (typeof arch.ord !== 'number') arch.ord = archives.length;   // 顺序跟着建档先后，别让 IndexedDB 的键序打乱
    archives.push(arch);
    byId[id] = arch;
    save((d) => d.putArchive(arch));
    return arch;
  }
  function removeArchive(id) {
    const i = archives.findIndex((a) => a.id === id);
    if (i < 0) return;
    archives.splice(i, 1);
    delete byId[id];
    const gone = memories.filter((m) => m.archive === id).map((m) => m.id);
    for (let k = memories.length - 1; k >= 0; k--) if (memories[k].archive === id) memories.splice(k, 1);
    save((d) => d.removeArchive(id, gone));
  }
  function clearAll() {
    archives.length = 0; memories.length = 0;
    for (const k of Object.keys(byId)) delete byId[k];
    seq = 0;
    save((d) => d.clear());
  }
  function seedDemo() {
    archives.length = 0; memories.length = 0;
    for (const k of Object.keys(byId)) delete byId[k];
    seq = 0;
    SEED_ARCHIVES.forEach((a, i) => { const c = Object.assign({}, a, { since: new Date(a.since), ord: i }); archives.push(c); byId[c.id] = c; });
    SEED_MEMORIES().forEach((m) => memories.push(m));
    touch();
  }
  /** 导出：可读 JSON，照片以 data URL 随行 */
  function exportAll() {
    derive();
    return {
      app: 'paymory', version: 1, exportedAt: new Date().toISOString(),
      archives: archives.map((a) => Object.assign({}, a, { since: a.since.toISOString() })),
      memories: memories.map((m) => Object.assign({}, m, { when: m.when.toISOString() })),
    };
  }
  /** 导入：整本替换。校验失败返回 { ok:false, error }，成功返回 { ok:true, count } */
  function importAll(data) {
    try {
      if (!data || data.app !== 'paymory' || !Array.isArray(data.archives) || !Array.isArray(data.memories)) return { ok: false, error: '不是 Paymory 的备份文件' };
      const nextArchives = data.archives.map((a) => Object.assign({}, a, { since: new Date(a.since) })).sort((x, y) => (x.ord ?? 9999) - (y.ord ?? 9999));
      const nextMemories = data.memories.map((m) => Object.assign({}, m, { when: new Date(m.when) }));
      if (nextArchives.some((a) => !a.id || isNaN(a.since)) || nextMemories.some((m) => !m.id || !m.archive || isNaN(m.when))) return { ok: false, error: '备份里的日期或编号读不出来' };
      archives.length = 0; memories.length = 0;
      for (const k of Object.keys(byId)) delete byId[k];
      nextArchives.forEach((a) => { archives.push(a); byId[a.id] = a; });
      nextMemories.forEach((m) => memories.push(m));
      seq = Math.max(0, ...memories.map((m) => Number(String(m.id).replace(/\D/g, '')) || 0), ...archives.map((a) => Number(String(a.id).replace(/\D/g, '')) || 0));
      save((d) => d.replaceAll(exportAll()));
      return { ok: true, count: memories.length, archives: archives.length };
    } catch (e) { return { ok: false, error: '备份文件读不出来' }; }
  }

  /* ---------- 与持久层接线 ---------- */
  function bind(database) { db = database; }
  function hydrate(loaded) {
    archives.length = 0; memories.length = 0;
    for (const k of Object.keys(byId)) delete byId[k];
    (loaded.archives || []).slice().sort((x, y) => (x.ord ?? 9999) - (y.ord ?? 9999)).forEach((a) => { const c = Object.assign({}, a, { since: new Date(a.since) }); archives.push(c); byId[c.id] = c; });
    (loaded.memories || []).forEach((m) => memories.push(Object.assign({}, m, { when: new Date(m.when) })));
    seq = Math.max(0, ...memories.map((m) => Number(String(m.id).replace(/\D/g, '')) || 0), ...archives.map((a) => Number(String(a.id).replace(/\D/g, '')) || 0));
    touch();
  }
  const onChange = (fn) => { listeners.push(fn); };
  const persistFailed = () => persistError;

  /* ---------- 日期与数字的写法 ---------- */
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const CN = '〇一二三四五六七八九';
  const money = (n) => '¥' + Math.round(n).toLocaleString('zh-CN');
  const relDay = (d) => { const n = daysSince(d); return n === 0 ? '今天' : n === 1 ? '昨天' : n + ' 天前'; };
  const md = (d) => String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '.' + md(d);
  const weekday = (d) => WEEK[d.getDay()];
  const hm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const cnYear = (y) => String(y).split('').map((c) => CN[Number(c)]).join('');
  const cnNum = (n) => (n <= 10 ? '〇一二三四五六七八九十'[n] : String(n));
  function rng(seed) {
    let s = 2166136261 ^ seed;
    for (const ch of String(seed)) s = Math.imul(s ^ ch.charCodeAt(0), 16777619);
    return () => { s = Math.imul(s ^ (s >>> 15), 2246822519); s = Math.imul(s ^ (s >>> 13), 3266489917); return ((s ^= s >>> 16) >>> 0) / 4294967296; };
  }

  // 模块加载即播种演示数据并推导一次：fixture 在下面原地改它，DB 恢复时再整体替换
  seedDemo();
  derive();

  // __PAYMORY_FIXTURE_ANCHOR__ — tools/break-ui.cjs 在这里注入测试数据；不要删除或改这一行
  return {
    archives, memories, today, daysSince, list, getArchive, getMemory, ofArchive, addMemory, addArchive, removeArchive,
    stats, statsAll, groups, monthTotal, allMonthTotal, breakdown, peakNote, rng,
    get months() { derive(); return months; },
    money, relDay, md, ymd, weekday, hm, cnYear, cnNum,
    exportAll, importAll, clearAll, seedDemo, bind, hydrate, onChange, persistFailed, TAPES,
    freezeDerived: (on) => { frozen = !!on; },
    rev: () => rev,
  };
})();
