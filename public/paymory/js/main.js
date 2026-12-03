// Paymory · 应用骨架：状态、导航、事件、启动、分享卡片
(function () {
  const doc = document;
  const S = PM.store;
  const U = PM.ui;
  const M = PM.motion;
  const W = PM.sanctuary;
  const $ = (id) => doc.getElementById(id);
  const app = $('app');
  const tabbar = $('tabbar');
  const screen = $('screen');

  PM.state = { tab: 'home', from: 'home', detail: null, opened: 'slide', paper: 'dot', who: 'all', filter: 'all', albumView: 'board' };
  // 每个标签页的 DOM 留在内存里：切回来不重画、图片不重新加载、滚动位置还在
  const cache = {};
  let detailEl = null;

  const MAKE = {
    home: U.pageHome, archives: U.pageArchives, review: () => U.pageReview(PM.state.who), me: U.pageMe,
    youth: () => W.page('youth'), worker: () => W.page('worker'), office: () => W.page('office'),
  };

  PM.main = {
    state: PM.state,
    findCard: (id) => app.querySelector('[data-memory-source="' + id + '"]') || app.querySelector('.card[data-id="' + id + '"]'),
    openArchive, back, openMemory, toast: (m) => M.toast(m),
    /** 任何数据变更后重画当前页：清掉所有页面缓存，档案夹/扉页/回望的聚合值跟着变 */
    refresh() {
      Object.keys(cache).forEach((k) => delete cache[k]);
      dropDetail();
      const c = get(PM.state.tab);
      show(c.el);
      app.scrollTop = 0;
      syncChrome();
      M.observe(c.el);
    },
  };

  /* ================= 页面切换 ================= */
  function get(tab) {
    if (!cache[tab]) {
      const box = doc.createElement('div');
      box.innerHTML = MAKE[tab]().trim();
      const el = box.firstElementChild;
      el.dataset.tab = tab;
      cache[tab] = { el, top: 0 };
    }
    return cache[tab];
  }
  function show(el) {
    [...app.children].forEach((c) => { if (c !== el) c.remove(); });
    if (el.parentNode !== app) app.appendChild(el);
  }
  function dropDetail() {
    if (detailEl) { detailEl.remove(); detailEl = null; }
    PM.state.detail = null;
  }
  function rememberScroll() {
    const cur = app.firstElementChild;
    if (cur && cur.dataset.tab && cache[cur.dataset.tab]) cache[cur.dataset.tab].top = app.scrollTop;
  }
  function syncChrome() {
    const active = PM.state.detail ? PM.state.from : PM.state.tab;
    tabbar.innerHTML = U.tabs(active);
    const night = active === 'review';
    screen.dataset.mood = night ? 'night' : 'day';
    doc.body.dataset.page = active;
    doc.querySelectorAll('.brand__index [data-world-go]').forEach((b) => {
      const on = W.isWorld(active);
      b.classList.toggle('is-on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    doc.querySelectorAll('[data-stage-tab]').forEach((b) => {
      const on = b.dataset.stageTab === active;
      b.classList.toggle('is-on', on);
      if (b.closest('.brand__index')) {
        if (on) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      }
    });
    const hint = $('stageHint');
    if (hint) {
      hint.textContent = active === 'home' ? `${S.today.getFullYear()} · ${S.list().length} 张记忆`
        : active === 'archives' ? `${S.archives.length} 段陪伴 · 各自装订`
        : active === 'review' ? `墨夜 · ${S.statsAll().days.toLocaleString('zh-CN')} 天`
        : W.isWorld(active) ? `${W.name(active)} · 歇息与回忆`
        : PM.state.storage === 'db' ? '数据只存在这台设备上' : '这台设备存不了数据';
    }
    M.updateProgress();
    if (PM.atmosphere) PM.atmosphere.sync(app);
  }

  /* 入场分两段，围着转场走。转场期间屏幕上是静止的快照：
     DOM 换上去的那一刻先 M.stage()——数字归零，屏里的便签走到入场的中途停住——快照拍的就是这个样子；
     转场结束再 M.observe()，让便签落定、数字滚上去、屏外的照旧等滚动。
     不这么做的话，动画会在快照底下偷跑，转场一结束画面就跳 */
  const noop = () => {};
  function enter(el) {
    if (M.isLive()) { M.stage(el); return () => M.observe(el); }
    M.prime(el);
    return () => M.observe(el);
  }

  function goTab(t) {
    if (!PM.state.detail && t === PM.state.tab) { app.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    M.hap(8);
    const was = PM.state.detail ? PM.state.from : PM.state.tab;
    const worldMove = W.isWorld(was) && W.isWorld(t);
    const worldOrder = ['youth', 'worker', 'office'];
    const worldForward = worldOrder.indexOf(t) > worldOrder.indexOf(was);
    const moodChange = was === 'review' || t === 'review';
    // 世界之间不整页模糊：根页面换章，同一扇场景窗与导航单独连续过渡
    const type = PM.state.detail ? (PM.state.opened === 'hero' ? 'close' : 'pop') : (worldMove ? 'world' : moodChange ? 'mood' : 'tab');
    if (worldMove) doc.documentElement.dataset.worldDir = worldForward ? 'forward' : 'back';
    let after = noop;
    M.vt(type, () => {
      if (W.isWorld(was)) W.leave(app);
      if (!PM.state.detail) rememberScroll();
      dropDetail();
      PM.state.tab = t;
      PM.state.from = t;
      const c = get(t);
      show(c.el);
      app.scrollTop = c.top;
      syncChrome();
      W.mount(c.el);
      after = enter(c.el);
    }).then(() => {
      after();
      // 选中的标签图标等转场结束再弹：转场期间标签栏是一张静止的快照，提前播了也看不见
      const b = tabbar.querySelector('.tab.is-active');
      if (b) b.classList.add('is-pop');
    });
  }

  function setFilter(id) {
    if (PM.state.filter === id) return;
    M.hap(8);
    let after = noop;
    M.vt('filter', () => {
      rememberScroll();
      PM.state.filter = id;
      delete cache.home;
      const c = get('home');
      c.top = 0;
      show(c.el);
      app.scrollTop = 0;
      syncChrome();
      after = enter(c.el);
    }).then(() => after());
  }

  function setAlbumView(view) {
    if (PM.state.albumView === view) return;
    M.hap(8);
    let after = noop;
    M.vt('filter', () => {
      rememberScroll();
      PM.state.albumView = view;
      delete cache.archives;
      const c = get('archives');
      c.top = 0;
      show(c.el);
      app.scrollTop = 0;
      syncChrome();
      after = enter(c.el);
    }).then(() => after());
  }

  /** 打开一个档案。src.kind 为 'hero' 时从贴纸展开（贴纸和封面是同一个元素），否则从右滑入 */
  function openArchive(id, src) {
    src = src || {};
    const kind = src.kind === 'hero' && src.el ? 'hero' : src.kind === 'back' ? 'back' : 'slide';
    M.hap(10);
    const from = PM.state.detail ? PM.state.from : PM.state.tab;
    M.name(src.el, 'hero');
    let after = noop;
    M.vt(kind === 'hero' ? 'open' : kind === 'back' ? 'pop' : 'push', () => {
      if (W.isWorld(from)) W.leave(app);
      if (!$('mcard').hidden) { $('mcard').hidden = true; $('veil').hidden = true; }
      M.resetMemory();                         // 记忆卡还开着时直接翻档案：归还藏起来的那张便签
      if (!PM.state.detail) rememberScroll();
      dropDetail();
      PM.state.from = from;
      PM.state.detail = id;
      PM.state.opened = kind;
      const box = doc.createElement('div');
      box.innerHTML = U.pageDetail(id).trim();
      detailEl = box.firstElementChild;
      show(detailEl);
      app.scrollTop = 0;
      syncChrome();
      if (kind === 'hero') M.name(detailEl.querySelector('.cover__paper'), 'hero');
      after = enter(detailEl);
    }).then(() => {
      M.unname(src.el);
      if (detailEl) M.unname(detailEl.querySelector('.cover__paper'));
      if (PM.state.detail === id) after();
    });
  }

  function stepArchive(dir) {
    if (!PM.state.detail) return;
    const i = S.archives.findIndex((a) => a.id === PM.state.detail);
    const next = S.archives[(i + dir + S.archives.length) % S.archives.length];
    openArchive(next.id, { kind: dir > 0 ? 'slide' : 'back' });
  }

  function back() {
    if (!PM.state.detail) return;
    M.hap(10);
    const hero = PM.state.opened === 'hero';
    const id = PM.state.detail;
    let target = null;
    let after = noop;
    // 封面在展开结束时撤过名。收回前先把它重新命名，旧画面里才有它，封面才缩得回贴纸
    const cover = detailEl ? detailEl.querySelector('.cover__paper') : null;
    if (hero) M.name(cover, 'hero');
    M.vt(hero ? 'close' : 'pop', () => {
      dropDetail();
      const c = get(PM.state.from);
      show(c.el);
      app.scrollTop = c.top;
      syncChrome();
      if (hero) {
        target = c.el.querySelector('.astick[data-archive="' + id + '"] .astick__paper');
        M.name(target, 'hero');
      }
      after = enter(c.el);
    }).then(() => {
      M.unname(target);
      M.unname(cover);
      if (!PM.state.detail) after();
    });
  }

  function openMemory(id, el) {
    const source = el || app.querySelector('[data-memory-id="' + id + '"]');
    if (source) source.dataset.memorySource = id;
    M.openMemory(id, source);
  }

  function toggleDots(btn) {
    const section = btn.closest('.rv-s');
    const dots = section.querySelector('.dots100');
    const say = section.querySelector('[data-dots-say]');
    if (!dots || !say) return;
    if (!say.dataset.original) say.dataset.original = say.innerHTML;
    const on = btn.getAttribute('aria-pressed') === 'true';
    M.hap(8);
    section.querySelectorAll('.dl[data-id]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    dots.classList.remove('has-focus');
    dots.querySelectorAll('.dot').forEach((d) => d.classList.remove('is-on'));
    if (on) { say.innerHTML = say.dataset.original; return; }
    btn.setAttribute('aria-pressed', 'true');
    dots.classList.add('has-focus');
    dots.querySelectorAll('.dot[data-id="' + btn.dataset.id + '"]').forEach((d) => d.classList.add('is-on'));
    say.innerHTML = `每 100 块，<b>${btn.dataset.share}</b> 块给了${U.esc(btn.dataset.name)}`;
  }

  function pickMonth(btn) {
    const section = btn.closest('.rv-s');
    const line = section.querySelector('[data-month-line]');
    if (!line) return;
    M.hap(8);
    section.querySelectorAll('button[data-month]').forEach((b) => {
      const on = b === btn;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    section.querySelectorAll('.ink12 i[data-month]').forEach((bar) => bar.classList.toggle('is-on', bar.dataset.month === btn.dataset.month));
    line.textContent = btn.dataset.label;
    if (PM.atmosphere) PM.atmosphere.flareMonth(Number(btn.dataset.month));
  }

  function setWho(id) {
    if (id === PM.state.who) return;
    M.hap(8);
    let after = noop;
    M.vt('tab', () => {
      PM.state.who = id;
      delete cache.review;
      const c = get('review');
      show(c.el);
      app.scrollTop = 0;
      syncChrome();
      after = enter(c.el);
    }).then(() => {
      if (PM.state.who === id) after();
      const on = app.querySelector('.film__it.is-on');
      const strip = app.querySelector('.film__track');
      if (on && strip) strip.scrollTo({ left: on.offsetLeft - (strip.clientWidth - on.clientWidth) / 2, behavior: M.reduced() ? 'auto' : 'smooth' });
    });
  }

  function setPaper(p) {
    if (PM.state.paper === p) return;
    M.hap(8);
    const apply = () => {
      PM.state.paper = p;
      screen.dataset.paper = p;
      app.querySelectorAll('.pp').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.paper === p)));
    };
    if (M.isTransitioning()) apply();
    else M.vt('paper', apply);
  }

  /* ================= 贴一张 ================= */
  function save() {
    const amount = Number(($('fAmt').value || '').replace(/[^\d.]/g, '')) || 0;
    const what = $('fWhat').value.trim() || '记了一笔';
    const note = $('fNote').value.trim();
    const on = $('fArc').querySelector('.chip.is-on');
    let archive = on ? on.dataset.arc : (S.archives[0] ? S.archives[0].id : null);
    if (!archive) archive = S.addArchive({ name: '我的本子', kind: '生活' }).id;   // 空本子的第一笔：自动开一页
    S.addMemory({ archive, what, amount, note, when: new Date(S.today), kind: amount ? 'receipt' : 'line' });
    PM.state.filter = 'all';
    const reviewTop = PM.state.tab === 'review' ? app.scrollTop : 0;
    Object.keys(cache).forEach((k) => delete cache[k]);   // 首页重画；档案夹/扉页/回望的聚合值也要跟着新记忆重画
    if (PM.state.tab === 'home' && !PM.state.detail) {
      const c = get('home');
      show(c.el);
      app.scrollTop = 0;
      M.observe(c.el);
    } else if (PM.state.tab === 'review' && !PM.state.detail) {
      const c = get('review');
      show(c.el);
      app.scrollTop = reviewTop;                // 留在原章节，不把用户从回望底部踹回封面
      M.observe(c.el);
    }
    if (PM.atmosphere) PM.atmosphere.sync(app);
    // 墨落入纸：等 sheet 收起、stack 缩放回正再量落点，晕成那张便签的胶带色
    if (PM.atmosphere && !M.reduced()) {
      const note = app.querySelector('.card.note');   // 先持有引用：320ms 内切页也不落错墨
      setTimeout(() => {
        if (!note || !note.isConnected) return;
        const sr = screen.getBoundingClientRect();
        const r = note.getBoundingClientRect();
        PM.atmosphere.ink(r.left - sr.left + r.width / 2, r.top - sr.top + 24, S.getArchive(archive).tape);
      }, 320);
    }
    M.closeSheet();
    M.hap([15, 40, 25]);
    M.toast(PM.state.storage === 'db' ? '贴好了' : '贴好了，但这台设备存不了数据，关掉页面就没了');
    $('fAmt').value = ''; $('fWhat').value = ''; $('fNote').value = '';
  }

  /* ================= 分享卡片 ================= */
  const loadImage = (src) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; });
  function cover(x, im, dx, dy, dw, dh, r) {
    const k = Math.max(dw / im.naturalWidth, dh / im.naturalHeight);
    const w = im.naturalWidth * k;
    const h = im.naturalHeight * k;
    x.save();
    x.beginPath();
    x.roundRect ? x.roundRect(dx, dy, dw, dh, r) : x.rect(dx, dy, dw, dh);
    x.clip();
    x.drawImage(im, dx + (dw - w) / 2, dy + (dh - h) / 2, w, h);
    x.restore();
  }

  /** 生成 1080×1440 的分享图。尺寸固定、不乘设备像素比：iOS 上单张画布太大会导出空白 */
  async function makePoster(who) {
    const a = who === 'all' ? null : S.getArchive(who);
    const st = a ? S.stats(who) : S.statsAll();
    const k = 1080 / 390;
    const px = (v) => Math.round(v * k);
    const c = doc.createElement('canvas');
    c.width = 1080;
    c.height = 1440;
    const x = c.getContext('2d');
    const num = `600 ${px(84)}px "Noto Serif SC", serif`;
    const hand = (v) => `400 ${px(v)}px "LXGW WenKai", "Kaiti SC", serif`;
    const quote = (a ? a.quote : '钱花掉了，<br>日子留下来了').split('<br>');
    const first = S.archives.reduce((min, o) => (o.since < min ? o.since : min), S.archives[0].since);
    const caption = a ? S.ymd(a.since) + ' · ' + a.first : S.ymd(first) + ' — ' + S.ymd(S.today);
    const words = 'Paymory 账忘录' + caption + (a ? a.name + a.kind + a.verb : '回望天每一笔都不白花段陪伴一本子的日子都记着条记忆') + quote.join('') + '〇一二三四五六七八九年月';
    try { await Promise.all([doc.fonts.load(num, '0123456789,'), doc.fonts.load(hand(40), words), doc.fonts.load(hand(18), words)]); } catch (e) { /* 字体没加载到就用系统字体 */ }
    const photo = await loadImage(a ? a.img : S.archives[0].img);

    x.fillStyle = '#1A1511';
    x.fillRect(0, 0, 1080, 1440);
    const vg = x.createRadialGradient(540, 620, 200, 540, 720, 1100);
    vg.addColorStop(0, 'rgba(230,198,132,.07)');
    vg.addColorStop(1, 'rgba(0,0,0,.28)');
    x.fillStyle = vg;
    x.fillRect(0, 0, 1080, 1440);

    /* 版式按 390×520 的设计稿排，px() 把设计稿尺寸换算到画布。所有坐标都写设计稿尺寸，不混用画布像素。
       从上到下：抬头（Paymory / 年月）→ 拍立得 → 名字 → 大数字 → 引文 */
    x.textBaseline = 'alphabetic';
    const t = new Date(S.today);
    const CNM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
    const when = [...String(t.getFullYear())].map((d) => '〇一二三四五六七八九'[+d]).join('') + '年 · ' + CNM[t.getMonth()] + '月';

    x.fillStyle = '#E6C684';
    x.font = hand(22);
    x.fillText('Paymory', px(32), px(44));
    x.fillStyle = '#B7A482';
    x.font = hand(13);
    x.textAlign = 'right';
    x.fillText(when, px(358), px(43));
    x.textAlign = 'left';
    x.fillText('账忘录 · 每一笔，都不白花', px(32), px(66));

    // 拍立得：白框 250 宽，照片 226×150，下边留一条手写日期
    x.save();
    x.translate(540, px(96));
    x.rotate(-0.022);
    x.shadowColor = 'rgba(0,0,0,.45)';
    x.shadowBlur = 70;
    x.shadowOffsetY = px(9);
    x.fillStyle = '#FFFCF4';
    x.fillRect(-px(125), 0, px(250), px(202));
    x.shadowColor = 'transparent';
    cover(x, photo, -px(113), px(12), px(226), px(150), 2);
    x.fillStyle = '#3B3228';
    x.font = hand(11);
    x.textAlign = 'center';
    x.fillText(caption, 0, px(181));
    x.textAlign = 'left';
    x.restore();

    x.fillStyle = '#EFE4CE';
    x.font = hand(27);
    x.fillText(a ? a.name : S.archives.length + ' 段陪伴，一本子的日子', px(32), px(338));
    x.fillStyle = '#B7A482';
    x.font = hand(13);
    x.fillText(a ? a.kind + ' · 一共 ' + S.money(st.total) : '一共 ' + S.money(st.total) + ' · ' + st.count + ' 条记忆', px(32), px(361));

    // 大数字用宋体，单位用手写体。先用数字字体量宽度，再换字体画单位——单位从数字右边缘起排
    const days = st.days.toLocaleString('zh-CN');
    x.fillStyle = '#E6C684';
    x.font = num;
    x.fillText(days, px(30), px(436));
    const nw = x.measureText(days).width;
    x.fillStyle = '#EFE4CE';
    x.font = hand(18);
    x.fillText(a ? '天，' + a.verb : '天，都记着', px(30) + nw + px(10), px(436));

    x.fillStyle = '#EFE4CE';
    x.font = hand(17);
    x.lineJoin = 'round';
    quote.forEach((line, i) => x.fillText(line, px(32), px(470 + i * 22)));
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    c.width = c.height = 0;
    if (!blob) throw new Error('canvas too large');
    return blob;
  }

  async function showPoster(who) {
    const btn = app.querySelector('[data-poster="' + who + '"]');
    if (btn) btn.disabled = true;
    M.hap(10);
    try {
      const blob = await makePoster(who);
      const url = URL.createObjectURL(blob);
      const pv = $('pveil');
      $('posterImg').src = url;
      $('posterDl').href = url;
      pv.hidden = false;
      void pv.offsetWidth;
      pv.classList.add('is-on');
      M.modal.open(pv, { returnFocus: btn });
    } catch (e) {
      M.toast('卡片没生成出来，再试一次');
    }
    if (btn) btn.disabled = false;
  }
  function hidePoster() { const pv = $('pveil'); pv.classList.remove('is-on'); setTimeout(() => { pv.hidden = true; M.modal.close(pv); }, 260); }

  /* ================= 事件 ================= */
  app.addEventListener('click', (e) => {
    const q = (s) => e.target.closest(s);
    let n;
    if ((n = q('[data-act]'))) return PM.launch && PM.launch.act(n.dataset.act, n);
    if ((n = q('[data-compose]'))) return M.openSheet();
    if ((n = q('[data-world-back]'))) return goTab('home');
    if ((n = q('[data-world-go]'))) return goTab(n.dataset.worldGo);
    if ((n = q('[data-world-pick]'))) return W.select(n);
    if ((n = q('[data-hold-memory]'))) return W.recallMemory(n);
    if ((n = q('[data-world-open], [data-world-open-new]'))) return openMemory(n.dataset.worldOpen || n.dataset.worldOpenNew, null);
    if ((n = q('[data-rest-jump]'))) return W.jumpRest(app);
    if ((n = q('[data-rest-toggle]'))) return W.toggleRest(app);
    if ((n = q('[data-rest-stop]'))) return W.stopRest(app);
    if ((n = q('[data-world-light]'))) return W.toggleLight(n);
    if ((n = q('[data-world-compose]'))) return W.focusWrite(app);
    if ((n = q('[data-world-prompt]'))) return W.usePrompt(n);
    if ((n = q('[data-world-save]'))) {
      const memory = W.save(app);
      if (memory) {
        Object.keys(cache).forEach((k) => delete cache[k]);
        M.hap([15, 40, 25]);
        M.toast(PM.state.storage === 'db' ? '贴好了' : '贴好了，但这台设备存不了数据，关掉页面就没了');
      }
      return;
    }
    if ((n = q('[data-world-review]'))) {
      PM.state.who = 'all';
      delete cache.review;
      return goTab('review');
    }
    if ((n = q('[data-world-home]'))) return goTab('home');
    if ((n = q('[data-back]'))) return back();
    if ((n = q('[data-filter]'))) return setFilter(n.dataset.filter);
    if ((n = q('[data-album-view]'))) return setAlbumView(n.dataset.albumView);
    if ((n = q('[data-archive-step]'))) return stepArchive(Number(n.dataset.archiveStep));
    if ((n = q('[data-who]'))) return setWho(n.dataset.who);
    if ((n = q('.astick'))) return openArchive(n.dataset.archive, { el: n.querySelector('.astick__paper'), kind: 'hero' });
    if ((n = q('.flash'))) return openArchive(n.dataset.archive, { kind: 'slide' });
    if ((n = q('.mini'))) return openMemory(n.dataset.id, null);
    if ((n = q('.card.note[data-id]'))) return openMemory(n.dataset.id, n);
    if ((n = q('button[data-month]'))) return pickMonth(n);
    if ((n = q('.dl[data-id]'))) return toggleDots(n);
    if ((n = q('.pp'))) return setPaper(n.dataset.paper);
    if ((n = q('.lines__r[data-id], .mini-pol[data-id]'))) return openArchive(n.dataset.id, { kind: 'slide' });
    if ((n = q('[data-poster]'))) return showPoster(n.dataset.poster);
    if ((n = q('[data-toast]'))) return M.toast(n.dataset.toast);
  });
  // article / figure 这些带 role=button 的元素，键盘也要能按
  app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"]')) { e.preventDefault(); e.target.click(); }
  });
  app.addEventListener('input', (e) => {
    if (e.target.matches('[data-world-note]')) W.clearInput(e.target);
  });
  tabbar.addEventListener('click', (e) => {
    if (e.target.closest('[data-compose]')) return M.openSheet();
    const b = e.target.closest('[data-tab]');
    if (b) goTab(b.dataset.tab);
  });

  $('stage').addEventListener('click', (e) => {
    const world = e.target.closest('[data-world-go]');
    // 页面里的净土入口由 app 自己处理；只接收展台外的入口，避免一次点击冒泡后导航两次、把第一段转场跳过
    if (world && !app.contains(world)) return goTab(world.dataset.worldGo);
    const memory = e.target.closest('[data-stage-memory]');
    if (memory) return openMemory(memory.dataset.stageMemory, null);
    const tab = e.target.closest('[data-stage-tab]');
    if (tab) return goTab(tab.dataset.stageTab);
  });

  $('scrim').addEventListener('click', () => M.closeSheet());
  $('veil').addEventListener('click', () => M.closeMemory());
  $('mcard').addEventListener('click', (e) => {
    if (M.consumeMemoryDrag()) return;
    const step = e.target.closest('[data-memory-step]');
    if (step) return M.stepMemory(Number(step.dataset.memoryStep));
    const b = e.target.closest('[data-archive]');
    if (b) return openArchive(b.dataset.archive, { kind: 'slide' });
    // 记忆卡的容器铺满整屏：点在卡片和下面那一栏以外的地方，就是"轻点旁边"
    if (!e.target.closest('.mcard__note, .mcard__meta')) M.closeMemory();
  });
  $('pveil').addEventListener('click', (e) => { if (!e.target.closest('.poster') && !e.target.closest('.poster__bar')) hidePoster(); });
  $('posterX').addEventListener('click', hidePoster);
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('pveil').hidden) return hidePoster();
      if (!$('mcard').hidden) return M.closeMemory();
      if (M.sheetOpen()) return M.closeSheet();
      return;
    }
    if (e.target.matches('input, textarea, [contenteditable="true"]')) return;
    const roleButton = e.target.closest('[role="button"]');
    if (roleButton && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); roleButton.click(); return; }
    if (!$('mcard').hidden && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      return M.stepMemory(e.key === 'ArrowRight' ? 1 : -1);
    }
    if (!$('pveil').hidden || M.sheetOpen()) return;
    if (e.key.toLowerCase() === 'n') { e.preventDefault(); return M.openSheet(); }
    const tabs = ['home', 'archives', 'review', 'me'];
    const i = Number(e.key) - 1;
    if (i >= 0 && i < tabs.length) { e.preventDefault(); goTab(tabs[i]); }
  });

  const sheet = $('sheet');
  sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) return M.closeSheet();
    const quick = e.target.closest('[data-amt]');
    if (quick) {
      $('fAmt').value = quick.dataset.amt;
      sheet.querySelectorAll('.quick-amounts button').forEach((b) => b.classList.toggle('is-on', b === quick));
      M.hap(8);
      return;
    }
    if (e.target.closest('[data-zero]')) {
      $('fAmt').value = '0';
      sheet.querySelectorAll('.quick-amounts button').forEach((b) => b.classList.toggle('is-on', b.hasAttribute('data-zero')));
      M.hap(8);
      return;
    }
    const chip = e.target.closest('.chip[data-arc]');
    if (chip) {
      sheet.querySelectorAll('.chip').forEach((c) => c.classList.toggle('is-on', c === chip));
      return M.hap(8);
    }
    if (e.target.closest('[data-sense]')) {
      M.hap(10);
      $('fAmt').value = '12.5';
      $('fWhat').value = '拌面 扁肉';
      const b = e.target.closest('[data-sense]');
      b.classList.add('is-hit');
      b.innerHTML = U.icon('sense') + '<span>感应到了：沙县小吃 · ¥12.50</span><i>补一句吃了什么就行</i>';
      return M.toast('感应到了一笔支付');
    }
    if (e.target.closest('[data-save]')) return save();
  });
  sheet.addEventListener('input', (e) => {
    if (e.target.id === 'fAmt') sheet.querySelectorAll('.quick-amounts button').forEach((b) => b.classList.remove('is-on'));
  });

  /* ================= 启动 ================= */
  function fitStage() {
    if (innerWidth <= 560) { doc.documentElement.style.removeProperty('--fit'); return; }
    // 桌面窗口不够高时，整机等比缩小，保证整台手机都在视野里
    const k = Math.min(1, (innerHeight - 40) / 812, (innerWidth - 80) / 390);
    doc.documentElement.style.setProperty('--fit', Math.max(.6, k).toFixed(3));
  }
  function tick() {
    const n = new Date();
    $('clock').textContent = String(n.getHours()).padStart(2, '0') + ':' + String(n.getMinutes()).padStart(2, '0');
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  (async function boot() {
    // 只读 innerWidth/innerHeight，不碰布局；放在最前面，第一次布局就带着正确的 --fit，不再整棵树重算一遍
    fitStage();
    M.initPress();
    M.initObservers(app);
    M.initSheet();
    M.initParallax(app);
    M.initStage($('stage'));
    M.initMemoryGestures();
    M.initArchiveSwipe(app, stepArchive);
    W.init(doc);
    // 持久化：先开库读库，再决定"播种演示"还是"恢复你的本子"。测试 fixture 与 ?demo=1 不落库。
    const fixture = !!window.__BREAK_SCENARIO__ || /[?&]demo=1\b/.test(location.search);
    PM.state.storage = 'memory';
    if (fixture) S.freezeDerived(true);
    else if (PM.db) {
      // 开库读库不阻塞首屏：最多等 250ms，超了就先用内存里的演示本子渲染，读到你的数据再换上
      const dbReady = PM.db.open().then((ok) => (ok ? PM.db.load() : null)).catch(() => null);
      const loaded = await Promise.race([dbReady, sleep(250)]);
      if (loaded && loaded.meta && loaded.meta.seeded) {
        S.hydrate(loaded); S.bind(PM.db); PM.meta = Object.assign({}, loaded.meta); PM.state.storage = 'db'; PM.db.persist();
      } else if (loaded) {
        S.bind(PM.db); PM.state.storage = 'db'; PM.state.seedWrite = true; PM.db.persist();
      } else {
        const revAtBoot = S.rev();
        dbReady.then((l) => {
          if (!l) return;
          S.bind(PM.db); PM.state.storage = 'db';
          if (l.meta && l.meta.seeded && S.rev() === revAtBoot) { S.hydrate(l); PM.meta = Object.assign({}, l.meta); PM.main.refresh(); }
          else if (!(l.meta && l.meta.seeded)) PM.state.seedWrite = true;
          PM.db.persist();
        });
      }
    }
    if (PM.launch) PM.launch.init({ app, screen, refresh: () => PM.main.refresh() });
    sheet.innerHTML = U.sheet();
    syncChrome();
    const c = get('home');
    show(c.el);
    // 纸、照片和入场先走；字用 is-font-wait 把 text-fill-color 压成透明藏着（base.css），
    // 等首屏用到的字体切片到了再显，否则会先闪一下系统楷体
    const waitEls = [...doc.querySelectorAll('.screen, .brand, .desk')];
    waitEls.forEach((el) => el.classList.add('is-font-wait'));
    doc.documentElement.classList.add('is-ready');
    // 片头：光起 → 纸现 → 一句话落定 → 交还本子。一次性；?overture=1 强制重看，?overture=0 关掉；
    // 自动化测试默认不播（除非强制），减少动态不播。播完摘类并记一次，下次不再播。
    const qs = new URLSearchParams(location.search);
    let seen = !!(PM.meta && PM.meta.overtureSeen);
    try { seen = seen || sessionStorage.getItem('paymory-overture') === '1'; } catch (e) { /* 隐私模式下没有 sessionStorage */ }
    const playOverture = qs.get('overture') !== '0' && !M.reduced() && (qs.get('overture') === '1' || (!seen && !navigator.webdriver));
    if (playOverture) {
      doc.documentElement.classList.add('is-overture');
      setTimeout(() => M.observe(c.el), 1300);   // 纸现之后才让便签落定，片头期间纸是空的
      setTimeout(() => {
        doc.documentElement.classList.remove('is-overture');
        doc.documentElement.classList.add('ov-done');   // 启动关键帧已经由片头演过，不再重播
        try { sessionStorage.setItem('paymory-overture', '1'); } catch (e) { /* 忽略 */ }
        if (PM.launch) PM.launch.setMeta('overtureSeen', 1);
      }, 2800);
    } else M.observe(c.el);
    if (PM.state.seedWrite && PM.db && PM.db.available) {
      // 只 put 不 clear：即使这 400ms 里用户已经写了东西，也不会被播种覆盖
      setTimeout(() => {
        const d = S.exportAll();
        Promise.all([...d.archives.map((a) => PM.db.putArchive(a)), ...d.memories.map((m) => PM.db.putMemory(m))])
          .then(() => PM.db.setMeta('seeded', 1)).catch(() => {});
      }, 400);
    }
    setTimeout(() => { if (PM.pwa && PM.pwa.cache) PM.pwa.cache(); }, 1200);   // 异步启动后首屏图片才取，补进离线缓存
    // 氛围层是 defer 脚本：启动脚本跑完它才执行，这里等 DOMContentLoaded 再接线
    const wireAtmosphere = () => {
      if (!PM.atmosphere) return;
      PM.atmosphere.init();
      PM.atmosphere.bindStage($('stage'));
      PM.atmosphere.sync(app);
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', wireAtmosphere);
    else wireAtmosphere();
    const showText = () => {
      doc.documentElement.classList.add('fonts-ready');
      waitEls.forEach((el) => el.classList.remove('is-font-wait'));
      if (PM.atmosphere) PM.atmosphere.recache();   // 字体到了行高才定，磁吸中心重缓存
    };
    if (doc.fonts && doc.fonts.load) {
      const sample = (c.el.textContent || '').replace(/\s+/g, '').slice(0, 500);
      // 包进 Promise.then：fonts.load 同步抛异常也不能把字永久藏住，任何失败都走 1.5s 兜底
      const loadFonts = () => Promise.all([doc.fonts.load('16px "LXGW WenKai"', sample), doc.fonts.load('600 64px "Noto Serif SC"', '0123456789,')]);
      Promise.race([Promise.resolve().then(loadFonts).catch(() => {}), sleep(1500)]).then(showText, showText);
    } else showText();
    tick();
    setInterval(tick, 20000);
    addEventListener('resize', fitStage);
  })();
})();
