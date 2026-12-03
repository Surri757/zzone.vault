// Paymory · 动效层：按压与抬起、页面转场（View Transitions）、便签展开、sheet 拖拽、滚动入场、数字滚动
// 原则：只动 transform 和 opacity；过渡用 CSS（不占主线程）；拖拽时直接写 transform，不走会继承的 CSS 变量
window.PM = window.PM || {};
PM.motion = (function () {
  const doc = document;
  const M = {};
  const $ = (id) => doc.getElementById(id);
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  M.reduced = reduced;
  let activeVT = null;
  let io = null;
  let cio = null;
  let hideTimer = 0;
  let toastTimer = 0;

  /** 触觉：切换 8ms，按压 10ms，成功 [15,40,25]。iOS Safari 没有 vibrate，静默跳过 */
  M.hap = (p) => { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* 不支持就算了 */ } };

  /* ================= 按压：按下快、松手弹 =================
     用事件委托加 is-down，不用 :active —— 触屏上手指一动 :active 就丢了，按住会闪 */
  M.initPress = function () {
    doc.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const el = e.target.closest('.pressable');
      if (el) el.classList.add('is-down');
    });
    const up = () => doc.querySelectorAll('.pressable.is-down').forEach((el) => el.classList.remove('is-down'));
    ['pointerup', 'pointercancel'].forEach((ev) => doc.addEventListener(ev, up, true));
    window.addEventListener('blur', up);
  };

  /* ================= View Transitions ================= */
  M.name = (el, n) => { if (el) el.style.viewTransitionName = n; };
  M.unname = (el) => { if (el) el.style.viewTransitionName = ''; };

  /* ================= 模态框焦点管理 =================
     sheet / 记忆卡 / 分享卡共用：打开后背景 inert、焦点移入、Tab 限制在框内，关闭后归还焦点。
     焦点延后一帧再动，避免程序化焦点环被拍进 View Transition 的快照 */
  const modals = [];
  const focusables = (root) => [...root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.getClientRects().length && !el.closest('[inert]'));
  const modalTarget = (m) => m.focus || m.el;
  M.modal = {
    open(el, opts) {
      if (!el || modals.some((m) => m.el === el)) return;
      const top = modals[modals.length - 1];
      if (top) top.el.inert = true;
      modals.push({ el, focus: opts && opts.focus, returnFocus: (opts && opts.returnFocus) || document.activeElement });
      const stack = doc.querySelector('.stack');
      if (stack) stack.inert = true;
      setTimeout(() => { const m = modals[modals.length - 1]; if (m && m.el === el) modalTarget(m).focus(); }, 60);
    },
    close(el) {
      const i = modals.findIndex((m) => m.el === el);
      if (i < 0) return;
      const [m] = modals.splice(i, 1);
      m.el.inert = false;
      const top = modals[modals.length - 1];
      if (top) {
        top.el.inert = false;
        setTimeout(() => modalTarget(top).focus(), 60);
      } else {
        const stack = doc.querySelector('.stack');
        if (stack) stack.inert = false;
        const back = m.returnFocus;
        setTimeout(() => { if (back && back.isConnected && !back.closest('[inert]')) back.focus(); }, 60);
      }
    },
  };
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !modals.length) return;
    const top = modals[modals.length - 1];
    const list = focusables(top.el);
    if (!list.length) { e.preventDefault(); top.el.focus(); return; }
    const first = list[0], last = list[list.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === top.el || !top.el.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !top.el.contains(active))) { e.preventDefault(); first.focus(); }
  });

  /** 把一次 DOM 更新包进 View Transition。type 写到 <html data-vt>，CSS 按它挑转场 */
  let live = false;   // 最近一次 vt 是不是真的走了转场（不支持或系统设了"减少动态效果"时直接更新）
  M.vt = function (type, update) {
    doc.documentElement.dataset.vt = type;
    live = !!doc.startViewTransition && !reduced();
    if (!live) { update(); return Promise.resolve(); }
    if (activeVT) { try { activeVT.skipTransition(); } catch (e) { /* 已经结束 */ } }
    const t = doc.startViewTransition(update);
    // 快速连续翻页会跳过上一段转场；ready 此时按规范 reject，finished 已经统一消化，这里也要接住，避免控制台出现未处理拒绝
    t.ready.catch(() => {});
    activeVT = t;
    return t.finished.catch(() => {}).then(() => { if (activeVT === t) activeVT = null; });
  };
  M.isLive = () => live;
  M.isTransitioning = () => !!activeVT;

  /* ================= 滚动入场与数字 ================= */
  // 回望页的数字跟着章节入场走，不再被独立的 50% 观察器提前触发；19 年那张等金线最后一条起跑后再滚
  const startReviewCounts = (section) => {
    section.querySelectorAll('.cnt[data-count]:not([data-done])').forEach((el) => {
      const delay = reduced() ? 0 : Number(el.dataset.countDelay) || 0;
      if (delay) setTimeout(() => M.countUp(el), delay);
      else M.countUp(el);
    });
  };
  M.revealReview = (section) => { section.classList.add('in'); startReviewCounts(section); };

  M.initObservers = function (root) {
    io = new IntersectionObserver((list) => {
      for (const en of list) if (en.isIntersecting) {
        en.target.classList.add('in');
        if (en.target.classList.contains('rv-s')) startReviewCounts(en.target);
        // 那天有内容进到视口，书脊就上墨（复用这个观察器，不另起 IO）
        const day = en.target.closest('.day');
        if (day) { const tick = day.querySelector('.atmo-tick'); if (tick) tick.classList.add('is-inked'); }
        io.unobserve(en.target);
      }
    }, { root, rootMargin: '0px 0px -6% 0px', threshold: 0.01 });
    cio = new IntersectionObserver((list) => {
      for (const en of list) if (en.isIntersecting) { M.countUp(en.target); cio.unobserve(en.target); }
    }, { root, threshold: 0.5 });
    // 一次性动画播完后把终态钉进内联样式，再撤掉动画本身。
    // 页面被摘下再挂回来（切标签）时 CSS 动画会从头重播，这样做就不会。
    // 便签自己的位移不能钉：它的终态就是基础样式，钉死就没法按压和抬起
    root.addEventListener('animationend', (e) => {
      const el = e.target;
      const cs = getComputedStyle(el);
      if (e.animationName !== 'noteIn') {
        el.style.opacity = cs.opacity;
        el.style.strokeDashoffset = cs.strokeDashoffset;
        if (!el.closest('.pressable')) el.style.transform = cs.transform;
        // 墨点与墨迹柱的 filter 是交互状态（高亮/选中），不能被动画终态钉死；拍立得的显影 filter 仍要钉
        if (!el.classList.contains('dot') && !el.matches('.ink12 i')) el.style.filter = cs.filter;
      }
      // noteIn 先结束（500ms）而显影/光扫要 1.13s：只有"那年今日"那张大拍立得等它们收尾再撤 .reveal，
      // 否则光扫会被半路取消；其余便签 noteIn 结束即钉终态防重播
      const holder = el.closest('.reveal') || el;
      const hasFlashPhoto = el.classList.contains('flash') ? !!el.querySelector('.ph') : !!el.querySelector('.flash .ph');
      if (e.animationName === 'noteIn' && hasFlashPhoto) return;
      holder.classList.add('anim-done');
      holder.classList.remove('reveal');
    });
  };

  /** 页面挂上来之后调用：还没入场的元素开始观察，还没起滚的数字开始观察。转场里停在中途的入场从这里接着播 */
  M.observe = function (scope) {
    scope.querySelectorAll('[data-staged]').forEach((el) => {
      delete el.dataset.staged;
      el.getAnimations({ subtree: true }).forEach((a) => { if (a.playState === 'paused') a.play(); });
    });
    scope.querySelectorAll('.reveal:not(.in), .rv-s:not(.in), .rv-a:not(.in)').forEach((el) => io.observe(el));
    M.prime(scope);
    scope.querySelectorAll('.rv-s.in').forEach(startReviewCounts);
    scope.querySelectorAll('.cnt[data-count]:not([data-done])').forEach((el) => { if (!el.closest('.rv-s')) cio.observe(el); });
    scope.querySelectorAll('.rv-key').forEach(splitKeyword);
  };

  /** 转场用。新页面是一张静止的快照，拍到什么、转场期间就一直是什么：
      拍"还没入场"的话，页面上会先空一阵；拍"已经入场"的话，转场结束后又没得动。
      所以把屏里看得见的待入场元素先走到入场的中途（八成左右）停住，拍下来；
      转场结束后 M.observe() 让它们把剩下那一点落定。屏外的照旧等滚动 */
  const STAGE_MS = 240;
  M.stage = function (scope) {
    if (!io) return;
    M.prime(scope);
    const box = io.root.getBoundingClientRect();
    const limit = box.bottom - box.height * 0.06;
    scope.querySelectorAll('.reveal:not(.in), .rv-s:not(.in), .rv-a:not(.in)').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.bottom <= box.top || r.top >= limit) return;
      el.classList.add('in');
      el.dataset.staged = '1';
    });
    // getAnimations 会先算一遍样式，入场动画这时才真的建出来；建出来就停在中途
    scope.querySelectorAll('[data-staged]').forEach((el) => {
      el.getAnimations({ subtree: true }).forEach((a) => { a.pause(); a.currentTime = STAGE_MS; });
    });
  };

  /** 把还没起滚的数字先归零。
      推页型转场里新页面是一张不透明的静止快照：快照拍到 0、转场结束后数字从 0 滚上去，两段才接得上；
      拍到终值的话，转场一结束数字会先跳回 0 再滚 */
  M.prime = function (scope) {
    scope.querySelectorAll('.cnt[data-count]:not([data-done])').forEach((el) => {
      if (el.dataset.prime) return;
      el.dataset.prime = '1';
      const target = Number(el.dataset.count) || 0;
      el.innerHTML = ((el.dataset.prefix || '') + target.toLocaleString('zh-CN')).replace(/\d/g, '<i>0</i>').replace(/,/g, '<b class="cnt__comma" style="visibility:hidden">,</b>');
    });
  };

  /** 数字滚动：easeOutExpo，600–900ms。每一位数字占一个定宽小格，滚动时不抖 */
  M.countUp = function (el) {
    if (!el || el.dataset.done) return;
    el.dataset.done = '1';
    const target = Number(el.dataset.count) || 0;
    const text = (el.dataset.prefix || '') + target.toLocaleString('zh-CN');
    if (!el.querySelector('i')) el.innerHTML = text.replace(/\d/g, '<i>0</i>').replace(/,/g, '<b class="cnt__comma">,</b>');
    const cells = [...el.querySelectorAll('i')];
    const commas = [...el.querySelectorAll('.cnt__comma')];
    const n = cells.length;
    const dur = reduced() ? 0 : Math.min(900, 420 + n * 110);
    const paint = (v) => {
      const s = String(v).padStart(n, ' ');
      for (let i = 0; i < n; i++) cells[i].textContent = s[i].trim();
      commas.forEach((c) => { c.style.visibility = v >= 1000 ? 'visible' : 'hidden'; });
    };
    if (!dur) { paint(target); settle(); return; }
    const t0 = performance.now();
    paint(0);
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      paint(Math.round(target * (p === 1 ? 1 : 1 - Math.pow(2, -10 * p))));
      if (p < 1) requestAnimationFrame(step);
      else settle();
    };
    function settle() {
      el.classList.add('is-set');
      const row = el.closest('.rv-ticket__t');
      if (row && PM.atmosphere) PM.atmosphere.stamp(row.closest('.rv-ticket'));   // 合计落定，盖章认账（reduced 也盖）
    }
    requestAnimationFrame(step);
  };

  /** 关键词逐字出现：一个字一个 span，CSS 按 --i 错开 */
  function splitKeyword(el) {
    if (el.dataset.split) return;
    el.dataset.split = '1';
    el.innerHTML = [...el.textContent].map((ch, i) => `<span style="--i:${i}">${ch === ' ' ? '&nbsp;' : ch}</span>`).join('');
  }

  /* ================= 便签展开成记忆卡 =================
     转场里各自命名的是：列表里那张便签（旧）→ 大卡的卡面（新），名字都叫 mcard，所以是同一张纸长出来的。
     新画面里列表那张便签要让位：撤名并先藏起来。不藏的话快照里原地还留着一张，看起来像是复制了一张拿走。
     卡下面那一栏（mcardfoot）和帘子（veil）在 CSS 里命名，它们浮在页面上面 */
  let stash = null;   // 被藏起来的那张列表便签

  /** 记忆卡没经过 closeMemory 就被关掉时（比如点"翻开档案"）调用：归还藏起来的便签、撤掉卡面的名字 */
  M.resetMemory = function () {
    const card = $('mcard');
    if (!card.hidden) M.modal.close(card);
    M.unname(card.querySelector('.mcard__note'));
    if (stash) { stash.style.visibility = ''; M.unname(stash); stash = null; }
  };

  // content-visibility 的 .day 不能直接包着参与转场的命名元素：临时把来源那天恢复成 visible，转场结束再放开
  const pinDay = (el) => {
    const day = el && el.closest('.day');
    if (day) day.classList.add('is-mcard-source');
    return day;
  };
  const unpinDay = (day) => { if (day) day.classList.remove('is-mcard-source'); };

  M.openMemory = function (id, el) {
    const card = $('mcard');
    if (!card.hidden) return;
    M.hap(10);
    M.resetMemory();
    card.innerHTML = PM.ui.memoryCard(PM.store.getMemory(id));
    let sourceDay = null;
    if (el) {
      // 转场前先把便签摆正（关掉过渡，立即生效），快照才不会带着倾斜去变形
      sourceDay = pinDay(el);
      el.style.transition = 'none';
      el.style.setProperty('--r', '0deg');
      M.name(el, 'mcard');
      void el.offsetWidth;
    }
    M.vt('card', () => {
      $('veil').hidden = false;
      card.hidden = false;
      M.modal.open(card, { returnFocus: el });
      M.name(card.querySelector('.mcard__note'), 'mcard');
      if (el) { M.unname(el); el.style.visibility = 'hidden'; stash = el; }
    }).then(() => {
      unpinDay(sourceDay);
      if (!el) return;
      el.style.transition = '';
      void el.offsetWidth;
      el.style.removeProperty('--r');
    });
  };

  M.stepMemory = function (dir) {
    const card = $('mcard');
    if (card.hidden || M.isTransitioning()) return;
    const holder = card.querySelector('.mcard__note');
    if (!holder) return;
    const list = PM.store.list();
    const at = list.findIndex((m) => m.id === holder.dataset.id);
    if (at < 0) return;
    const d = dir > 0 ? 1 : -1;
    const next = list[(at + d + list.length) % list.length];
    M.hap(8);
    holder.style.transition = 'none';
    holder.style.transform = '';
    $('veil').style.opacity = '';
    M.vt(d > 0 ? 'memory-next' : 'memory-prev', () => {
      card.innerHTML = PM.ui.memoryCard(next);
      M.name(card.querySelector('.mcard__note'), 'mcard');
    });
  };

  M.closeMemory = function () {
    const card = $('mcard');
    if (card.hidden) return;
    M.hap(8);
    const holder = card.querySelector('[data-id]');
    const id = holder ? holder.dataset.id : '';
    let target = null;
    let targetDay = null;
    M.vt('card-out', () => {
      M.unname(card.querySelector('.mcard__note'));
      $('veil').hidden = true;
      card.hidden = true;
      if (stash) { stash.style.visibility = ''; M.unname(stash); stash = null; }
      target = PM.main.findCard(id);
      if (target) {
        targetDay = pinDay(target);
        target.style.transition = 'none';
        target.style.setProperty('--r', '0deg');
        M.name(target, 'mcard');
        void target.offsetWidth;
      }
    }).then(() => {
      M.modal.close(card);
      unpinDay(targetDay);
      if (!target) return;
      M.unname(target);
      target.style.transition = '';
      void target.offsetWidth;
      target.style.removeProperty('--r');        // 带着回弹曲线歪回去，像被放回原处后自己落定
    });
  };

  /* ================= 底部 sheet（贴一张） ================= */
  M.sheetOpen = () => $('screen').classList.contains('is-sheet');

  M.openSheet = function () {
    const el = $('sheet');
    M.hap(10);
    clearTimeout(hideTimer);
    el.scrollTop = 0;
    el.hidden = false;
    void el.offsetWidth;                      // 先按"在屏幕外"的样式排一帧，接下来的位移才有起点
    $('screen').classList.add('is-sheet');
    M.modal.open(el, { returnFocus: doc.querySelector('[data-compose]') });
  };

  M.closeSheet = function () {
    const el = $('sheet');
    const screen = $('screen');
    if (!screen.classList.contains('is-sheet')) return;
    screen.classList.remove('is-sheet');      // 类一移除，transition 换成 300ms 加速曲线，从当前位置滑出
    el.style.transform = '';
    hideTimer = setTimeout(() => {
      if (!screen.classList.contains('is-sheet')) { el.hidden = true; M.modal.close(el); }
    }, 360);
  };

  M.initSheet = function () {
    const el = $('sheet');
    const scrim = $('scrim');
    // trail 是最近 100ms 内的几个采样点，甩动速度按这段位移算。只看最后一次移动的瞬时速度不行：
    // 手指停住时不会再有移动事件，速度就一直是停下之前的那个值，"拖一下、停住、再松手"会被当成甩
    const drag = { on: false, y0: 0, dy: 0, t: 0, trail: [] };
    const interactive = (t) => !!t.closest('input, textarea, button, select, a, label');

    const begin = (y) => {
      drag.on = true; drag.y0 = y; drag.dy = 0; drag.t = performance.now();
      drag.trail = [{ y, t: drag.t }];
      el.style.transition = 'none';
      scrim.style.transition = 'none';
    };
    const move = (y) => {
      if (!drag.on) return;
      drag.dy = y - drag.y0;
      if (drag.dy < 0) drag.dy *= .12;        // 往上拽过头顶：橡皮筋阻尼
      const now = performance.now();
      drag.trail.push({ y, t: now });
      while (drag.trail.length > 2 && now - drag.trail[0].t > 100) drag.trail.shift();
      el.style.transform = 'translate3d(0,' + drag.dy.toFixed(1) + 'px,0)';
      scrim.style.opacity = String(Math.max(0, 1 - drag.dy / (el.offsetHeight * .7)));
    };
    const end = () => {
      if (!drag.on) return;
      drag.on = false;
      const tr = drag.trail;
      const a = tr[0], b = tr[tr.length - 1];
      // 最后一次移动已经过去 80ms 以上，说明手指是停住了才松开的，不算甩
      const vel = b.t - a.t > 0 && performance.now() - b.t < 80 ? (b.y - a.y) / (b.t - a.t) : 0;
      const close = drag.dy > el.offsetHeight * .3 || vel > .5;   // 拉过三成，或者甩得够快
      el.style.transition = '';
      scrim.style.transition = '';
      scrim.style.opacity = '';
      drag.dy = 0; drag.trail = [];
      if (close) M.closeSheet();
      else {
        el.style.transition = 'transform .44s cubic-bezier(.34,1.56,.64,1)';
        el.style.transform = '';
        el.addEventListener('transitionend', () => { el.style.transition = ''; }, { once: true });
      }
    };

    // 鼠标和触控笔：走 pointer 事件
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || e.button !== 0 || interactive(e.target) || el.scrollTop > 0 || !M.sheetOpen()) return;
      begin(e.clientY);
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') move(e.clientY); });
    const pointerEnd = (e) => { if (e.pointerType !== 'touch') end(); };
    el.addEventListener('pointerup', pointerEnd);
    el.addEventListener('pointercancel', pointerEnd);

    // 手指：原生滚动会抢走 pointer 事件，所以用可以 preventDefault 的 touch 事件
    el.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || interactive(e.target) || el.scrollTop > 0 || !M.sheetOpen()) return;
      begin(e.touches[0].clientY);
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (!drag.on) return;
      const y = e.touches[0].clientY;
      if (y - drag.y0 < -6) { drag.on = false; el.style.transition = ''; scrim.style.transition = ''; return; }   // 往上：交给内容滚动
      if (y - drag.y0 > 4) e.preventDefault();
      move(y);
    }, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
  };

  /* ================= 其它 ================= */
  M.toast = function (msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-on'), 2400);
  };

  /* ================= 滚动、光照与手势 ================= */
  M.updateProgress = function () {
    const root = $('app');
    const rail = $('scrollProgress');
    if (!root || !rail) return;
    const page = root.querySelector('.page--night');
    if (!page) { rail.hidden = true; return; }
    rail.hidden = false;
    const whoEl = page.querySelector('.film__it.is-on');
    const who = whoEl ? whoEl.dataset.who : 'all';
    const titles = who === 'all'
      ? ['陪伴', '时间', '花销', '去向', '月份', '第一次', '留下来']
      : ['轮廓', '第一次', '花销', '特别', '月份', '最常做', '脚印', '留下来'];
    const sections = [...page.querySelectorAll('.rv-a, .rv-s')];
    if (!sections.length) { rail.hidden = true; return; }
    const box = root.getBoundingClientRect();
    let index = 0;
    sections.forEach((el, i) => {
      if (el.getBoundingClientRect().top <= box.top + box.height * .44) index = i;
    });
    const max = Math.max(1, root.scrollHeight - root.clientHeight);
    const p = Math.max(0, Math.min(1, root.scrollTop / max));
    $('progressNow').textContent = String(index + 1).padStart(2, '0');
    $('progressTotal').textContent = String(sections.length).padStart(2, '0');
    $('progressName').textContent = titles[Math.min(index, titles.length - 1)];
    $('progressBar').style.transform = `scaleY(${Math.max(.025, p).toFixed(3)})`;
  };

  /** 首屏拍立得与回望封面随滚动轻微移动，rAF 节流，直接写合成属性 */
  M.initParallax = function (root) {
    let raf = 0;
    const update = () => {
      raf = 0;
      const p = root.querySelector('.parallax');
      if (p && !reduced()) p.style.transform = 'translate3d(0,' + Math.min(44, root.scrollTop * .16).toFixed(1) + 'px,0)';
      const bg = root.querySelector('.rv-a__bg');
      if (bg && !reduced()) bg.style.transform = 'translate3d(0,' + Math.max(-24, Math.min(24, root.scrollTop * .045)).toFixed(1) + 'px,0) scale(1.08)';
      // 闪回的两张背照：比主照慢一点/快一点，旋转要合成进 transform，不能被位移抹掉
      const ba = root.querySelector('.flash-wrap__back.is-a');
      const bb = root.querySelector('.flash-wrap__back.is-b');
      if (!reduced()) {
        if (ba) ba.style.transform = 'translate3d(0,' + Math.min(30, root.scrollTop * .1).toFixed(1) + 'px,0) rotate(-8deg)';
        if (bb) bb.style.transform = 'translate3d(0,' + Math.max(-18, -root.scrollTop * .06).toFixed(1) + 'px,0) rotate(7deg)';
      }
      M.updateProgress();
    };
    root.addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(update);
    }, { passive: true });
  };

  /** 桌面展台的光照/倾斜/呼吸/磁吸/光标伴侣统一交给氛围层的共享 rAF（逐帧阻尼，避免与 CSS 过渡双重缓动） */
  M.initStage = function (stage) {
    if (stage && PM.atmosphere) PM.atmosphere.bindStage(stage);
  };

  /** 记忆卡：左右切换、下滑放回；按钮和方向键是同一动作的等价入口 */
  let memoryDragged = false;
  M.consumeMemoryDrag = function () { const v = memoryDragged; memoryDragged = false; return v; };
  M.initMemoryGestures = function () {
    const card = $('mcard');
    const veil = $('veil');
    let g = null;
    const end = (cancel) => {
      if (!g) return;
      const d = g; g = null;
      const note = d.note;
      const last = d.trail[d.trail.length - 1];
      const first = d.trail[0];
      const fresh = performance.now() - last.t < 80 && last.t > first.t;
      const vx = fresh ? (last.x - first.x) / (last.t - first.t) : 0;
      const vy = fresh ? (last.y - first.y) / (last.t - first.t) : 0;
      note.style.transition = '';
      note.style.transform = '';
      veil.style.opacity = '';
      memoryDragged = d.moved;
      if (memoryDragged) setTimeout(() => { memoryDragged = false; }, 400);
      if (!cancel && d.moved && Math.abs(d.dx) > Math.abs(d.dy) * 1.25 && (Math.abs(d.dx) > 64 || Math.abs(vx) > .55)) {
        M.stepMemory(d.dx < 0 ? 1 : -1);
      } else if (!cancel && d.dy > 0 && (d.dy > 88 || vy > .55)) {
        M.closeMemory();
      } else if (d.moved) {
        note.style.transition = reduced() ? 'none' : 'transform 350ms var(--ease-spring)';
        setTimeout(() => { note.style.transition = ''; }, 360);
      }
    };
    card.addEventListener('pointerdown', (e) => {
      if (card.hidden || e.button !== 0 || e.target.closest('button, a, input, textarea')) return;
      const note = e.target.closest('.mcard__note');
      if (!note || M.isTransitioning()) return;
      g = { note, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false, trail: [{ x: e.clientX, y: e.clientY, t: performance.now() }] };
      note.setPointerCapture(e.pointerId);
      note.style.transition = 'none';
    });
    card.addEventListener('pointermove', (e) => {
      if (!g) return;
      g.dx = e.clientX - g.x; g.dy = e.clientY - g.y;
      if (Math.abs(g.dx) < 4 && Math.abs(g.dy) < 4) return;
      g.moved = true;
      const horizontal = Math.abs(g.dx) > Math.abs(g.dy);
      const x = horizontal ? g.dx * .82 : 0;
      const y = horizontal ? 0 : (g.dy > 0 ? g.dy : g.dy * .12);
      const r = horizontal ? g.dx * .006 : 0;
      g.note.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) rotate(${r.toFixed(2)}deg)`;
      if (!horizontal) veil.style.opacity = String(Math.max(.2, 1 - y / 480));
      const now = performance.now();
      g.trail.push({ x: e.clientX, y: e.clientY, t: now });
      while (g.trail.length > 2 && now - g.trail[0].t > 100) g.trail.shift();
    });
    card.addEventListener('pointerup', () => end(false));
    card.addEventListener('pointercancel', () => end(true));
  };

  /** 档案封面横向翻页；下方始终有“上一份／下一份”按钮 */
  M.initArchiveSwipe = function (root, onStep) {
    let g = null;
    root.addEventListener('pointerdown', (e) => {
      const cover = e.target.closest('[data-archive-cover]');
      if (!cover || e.button !== 0 || M.isTransitioning()) return;
      g = { cover, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false };
      cover.setPointerCapture(e.pointerId);
    });
    root.addEventListener('pointermove', (e) => {
      if (!g) return;
      g.dx = e.clientX - g.x; g.dy = e.clientY - g.y;
      if (Math.abs(g.dx) < 5 || Math.abs(g.dx) < Math.abs(g.dy)) return;
      g.moved = true;
      g.cover.style.transition = 'none';
      g.cover.style.transform = `translate3d(${(g.dx * .22).toFixed(1)}px,0,0)`;
    });
    const end = () => {
      if (!g) return;
      const d = g; g = null;
      d.cover.style.transition = reduced() ? 'none' : 'transform 240ms var(--ease-out)';
      d.cover.style.transform = '';
      setTimeout(() => { d.cover.style.transition = ''; }, 250);
      if (d.moved && Math.abs(d.dx) > 56 && Math.abs(d.dx) > Math.abs(d.dy) * 1.25) onStep(d.dx < 0 ? 1 : -1);
    };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
  };

  return M;
})();
