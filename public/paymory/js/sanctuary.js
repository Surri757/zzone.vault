// Paymory · 三处净土：不是展板，是可以翻、可以坐一会儿的生活切片
window.PM = window.PM || {};
PM.sanctuary = (function () {
  const S = PM.store;
  const U = PM.ui;
  const M = PM.motion;
  const esc = U.esc;
  const ORDER = ['youth', 'worker', 'office'];
  const selected = { youth: 'listen', worker: 'food', office: 'music' };
  const WORLDS = {
    youth: {
      name: '课后天台', short: '天台', scene: 'img/world-youth.jpg', total: 45,
      time: '17:42', note: '风把试卷吹得哗啦响',
      title: '下课了，<br>先别回家。',
      intro: '同一首歌分她一只耳机。今天的晚霞，不用考得好也能看。',
      action: '吹 45 秒的风', writeTitle: '夹在课本里的一句',
      writeHint: '不用写成总结，记今天真心想留住的',
      prompts: ['同桌分了我一只耳机', '今天学会了一个小东西', '放学后的晚霞很好看'],
      restTitle: '听一会儿风', restCopy: '45 秒，不用回消息。声音只在你点开后响起。',
      restStart: '点开风声', restRunning: '风正吹着，可以什么都不想', restPaused: '先停在这里，声音也关掉了',
      memoryTitle: '这几天，值得留下的', memorySub: '左右翻翻，像翻桌肚里的照片',
      footer: '明天还要上课，今天先记到这里',
      picks: [
        { id: 'listen', label: '一人一只', sub: '路上的歌', memory: 'm4', caption: '第 36 个月。副歌响起来，就知道快到家了。' },
        { id: 'show', label: '那晚很吵', sub: '荧光棒还留着', memory: 'm8', caption: '第三排。大家一起唱的时候，跑调也没人听见。' },
        { id: 'chord', label: '终于按响了', sub: '换第 6 套弦', memory: 'm10', caption: '指尖还是有点疼，但这四个和弦已经连起来了。' },
        { id: 'free', label: '没花一分钱', sub: '江边跑步', memory: 'm5', caption: '它跑远了又折回来。这个傍晚，不用花钱买。' },
      ],
    },
    worker: {
      name: '交班以后', short: '交班', scene: 'img/world-worker.jpg', total: 90,
      time: '19:20', note: '椅子拉开，先坐一会儿',
      title: '先吃口热的。',
      intro: '汤还冒着热气，外套搭在椅背上。今天的班，到这里就交完了。',
      action: '坐下歇 90 秒', writeTitle: '今天也有一句想说',
      writeHint: '一句话就行，不用写全，也不算考核',
      prompts: ['今晚这碗面很热乎', '给家里打了个电话', '东西修好了，还能再用'],
      restTitle: '让这口热乎气多留一会儿', restCopy: '不记工时，不催你。想提前走，随时可以。',
      restStart: '坐一会儿', restRunning: '先吃饭，别的等会儿再说', restPaused: '椅子给你留着，回来再接着坐',
      memoryTitle: '日子不只有上下班', memorySub: '一张交班条，也夹着自己的生活',
      footer: '饭吃完了，慢慢走',
      picks: [
        { id: 'food', day: '昨天', label: '微辣加蛋', memory: 'm2', caption: '降温后的第一碗。汤很热，老板还是记得你不要香菜。' },
        { id: 'beef', day: '上周', label: '多一勺牛肉', memory: 'm9', caption: '今天给自己加了菜。多一勺蒜泥，日子就有滋味一点。' },
        { id: 'fresh', day: '八天前', label: '剪短一点', memory: 'm6', caption: '还是那句“稍微剪短一点”。走出店门，人也清爽了。' },
        { id: 'run', day: '六天前', label: '江边走走', memory: 'm5', caption: '没买东西。沿着江边走了一圈，风把一身味道吹散了。' },
      ],
    },
    office: {
      name: '城市书房', short: '书房', scene: 'img/world-office.jpg', total: 60,
      time: '22:16', note: '窗外的灯还亮着',
      title: '电脑合上了。<br>今晚到这里。',
      intro: '邮件留在明天。桌上的书翻开着，茶还温着，今晚还有自己的生活。',
      action: '把这一分钟留下', writeTitle: '写在今天这一页的页脚',
      writeHint: '不是周报，只写你真正想带走的生活',
      prompts: ['今晚没有打开电脑', '和老朋友慢慢吃了顿饭', '回家路上听完了一首歌'],
      restTitle: '留一盏灯，不看屏幕', restCopy: '这一分钟不看消息。想停下，随时把灯留在这里。',
      restStart: '关掉屏幕光', restRunning: '屏幕已经放下，只剩桌上的灯', restPaused: '时间停在这里，灯还给你留着',
      memoryTitle: '生活另有一本目录', memorySub: '抽出一本，里面不是工作',
      footer: '把今晚收好，明天再来',
      picks: [
        { id: 'music', label: '路上的歌', memory: 'm4', caption: '耳机里的歌放完，地铁刚好到站。今天不用再看一屏。' },
        { id: 'guitar', label: '四个和弦', memory: 'm10', caption: '没有写进周报的进步。洗完澡，又慢慢练了一遍。' },
        { id: 'show', label: '那天的现场', memory: 'm8', caption: '日程表上只写着“晚上有事”。那件重要的事，是去看演唱会。' },
        { id: 'friend', label: '和老朋友吃饭', memory: 'm7', caption: '她夹走最后一块鱼，说下次她请。那顿饭没有谈工作。' },
      ],
    },
  };

  let rest = null;
  let hold = null;
  let audio = null;
  const disposers = new WeakMap();
  const fmt = (seconds) => String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
  const isWorld = (tab) => ORDER.includes(tab);
  const name = (tab) => isWorld(tab) ? WORLDS[tab].name : '';
  function current(world) {
    const cfg = WORLDS[world];
    const pick = cfg.picks.find((p) => p.id === selected[world]) || cfg.picks[0];
    const memory = S.getMemory(pick.memory);
    return { cfg, pick, memory, archive: S.getArchive(memory.archive) };
  }

  function gate() {
    return `<nav class="world-gate reveal" aria-label="找一处坐坐" style="--i:0"><p><span>外面有点吵</span><b>进来坐坐</b></p><div>${ORDER.map((id) => `<button class="pressable" data-world-go="${id}"><span>${WORLDS[id].name}</span><i>${id === 'youth' ? '晚霞和一人一只耳机' : id === 'worker' ? '热汤面还在冒气' : '电脑合上，茶还温着'}</i></button>`).join('')}</div></nav>`;
  }

  function nav(world) {
    return `<div class="world-top"><button class="world-back pressable" data-world-back>${U.icon('back')}本子</button><span>${WORLDS[world].name}</span><button class="world-write-link pressable" data-world-compose>留一句</button></div><nav class="world-switch" aria-label="换个地方坐坐">${ORDER.map((id) => `<button class="pressable${id === world ? ' is-on' : ''}" data-world-go="${id}" aria-current="${id === world ? 'page' : 'false'}">${WORLDS[id].name}</button>`).join('')}</nav>`;
  }

  function hero(world) {
    const cfg = WORLDS[world];
    return `<header class="world-hero reveal" style="--i:0"><figure class="world-hero__scene" data-scene><img src="${cfg.scene}" alt="${world === 'youth' ? '晚霞下，摊开的手帐和随身听' : world === 'worker' ? '暖灯下，一碗正冒热气的汤面' : '合上电脑的书桌，台灯和温茶'}" width="1200" height="900" decoding="async" fetchpriority="high"><span class="world-hero__shade" aria-hidden="true"></span><span class="world-hero__warmth" aria-hidden="true"></span>${world === 'worker' ? '<span class="world-steam" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}</figure><div class="world-hero__caption"><p>${cfg.time} · ${cfg.note}</p><h1>${cfg.title}</h1><span>${cfg.intro}</span></div><div class="world-hero__foot"><button class="world-hero__do pressable" data-rest-jump>${cfg.action}${U.icon('chev')}</button>${world === 'office' ? '<button class="lamp-switch pressable" data-world-light aria-pressed="true"><i aria-hidden="true"></i>台灯亮着</button>' : `<span>${world === 'youth' ? '这一页不记分数' : '不谈产量，先吃饭'}</span>`}</div></header>`;
  }

  function picker(world) {
    const { cfg } = current(world);
    const buttons = cfg.picks.map((p) => {
      const m = S.getMemory(p.memory);
      const a = S.getArchive(m.archive);
      const on = p.id === selected[world];
      if (world === 'youth') return `<button class="youth-shot pressable${on ? ' is-on' : ''}" data-world-pick="${p.id}" aria-pressed="${on}">${U.img(m.photo || a.img, '', true, [192, 320])}<span>${p.label}</span><small>${p.sub}</small></button>`;
      if (world === 'worker') return `<button class="pressable${on ? ' is-on' : ''}" data-world-pick="${p.id}" aria-pressed="${on}"><span>${p.day}</span><b>${p.label}</b><i aria-hidden="true"></i></button>`;
      return `<button class="pressable${on ? ' is-on' : ''}" data-world-pick="${p.id}" aria-pressed="${on}" style="--book:${a.tape}"><span>${p.label}</span><i>${esc(a.name)}</i></button>`;
    }).join('');
    return `<div class="world-picks world-picks--${world}" aria-label="${cfg.memorySub}">${buttons}</div>`;
  }

  function memoryBlock(world) {
    const { memory: m, archive: a, pick } = current(world);
    return `<article class="world-recall" data-recall><div class="world-recall__picture"><button class="world-recall__photo pressable" data-hold-memory data-memory-id="${m.id}" aria-expanded="false" aria-controls="recall-${world}" aria-label="按住，翻回那天：${esc(m.what)}"><img src="${m.photo || a.img}" alt="${esc(m.what)}" width="720" height="540" loading="lazy" decoding="async" data-recall-img><span class="world-recall__hold"><i>按住，翻回那天</i><b><span data-hold-progress></span></b></span></button><span class="world-recall__pin" aria-hidden="true"></span></div><div class="world-recall__paper"><p class="world-recall__date" data-recall-meta>${S.relDay(m.when)} · ${esc(a.name)}</p><h3 data-recall-title>${esc(m.what)}</h3><p class="world-recall__caption" data-recall-caption>${esc(pick.caption)}</p><div class="world-recall__story" id="recall-${world}" data-recall-story hidden><span class="world-recall__fold" aria-hidden="true"></span><p data-recall-note>${esc(m.note || pick.caption)}</p><div><span data-recall-amount>${m.amount ? S.money(m.amount) : '没花钱'}</span><button class="pressable" data-world-open="${m.id}">打开这张记忆${U.icon('chev')}</button></div></div><p class="world-recall__hint">轻点也可以，不必一直按着</p></div></article>`;
  }

  function memory(world) {
    const cfg = WORLDS[world];
    return `<section class="world-memory reveal" aria-labelledby="memory-title-${world}"><header class="world-section-head"><p>${world === 'youth' ? '桌肚里的照片' : world === 'worker' ? '交班条背面' : '今晚读哪一页'}</p><h2 id="memory-title-${world}">${cfg.memoryTitle}</h2><span>${cfg.memorySub}</span></header>${picker(world)}${memoryBlock(world)}</section>`;
  }

  function restBlock(world) {
    const cfg = WORLDS[world];
    return `<section class="world-rest reveal" data-rest data-total="${cfg.total}" aria-labelledby="rest-title-${world}"><div class="world-rest__object" aria-hidden="true">${world === 'youth' ? '<span class="wind-object"><i></i><i></i><i></i></span>' : world === 'worker' ? '<span class="bowl-object"><i></i><b></b></span>' : '<span class="book-object"><i></i><b></b></span>'}</div><div class="world-rest__body"><p class="world-kicker">${world === 'youth' ? '声音要手动打开' : world === 'worker' ? '先把自己的时间拿回来' : '这一分钟没有未读消息'}</p><h2 id="rest-title-${world}">${cfg.restTitle}</h2><p class="world-rest__copy">${cfg.restCopy}</p><div class="world-rest__clock"><span data-rest-time>${fmt(cfg.total)}</span><i><b data-rest-progress></b></i></div><div class="world-rest__actions"><button class="world-btn world-btn--primary pressable" data-rest-toggle>${cfg.restStart}</button><button class="world-btn world-btn--quiet pressable" data-rest-stop hidden>先到这里</button></div><p class="world-rest__state" data-rest-state aria-live="polite">可以暂停，也可以随时结束</p><div class="world-rest__after" data-rest-after hidden><p data-rest-after-text>坐过这一会儿，就好</p><button class="world-text-btn pressable" data-world-compose>留一句</button><button class="world-text-btn pressable" data-world-home>回本子</button></div></div></section>`;
  }

  function lifeNote(world) {
    if (world === 'youth') return `<aside class="life-note life-note--youth reveal"><span>今天没有大事</span><p>只是风吹过来的时候，<br>我们刚好都没有说话。</p><button class="pressable" data-world-prompt="放学后的晚霞很好看">把这句留下来${U.icon('chev')}</button></aside>`;
    if (world === 'worker') return `<aside class="life-note life-note--worker reveal"><span>顺口一句，也算</span><button class="pressable" data-world-prompt="给家里打了个电话">“妈，我吃过饭了”</button><button class="pressable" data-world-prompt="东西修好了，还能再用">“修好了，不用买新的”</button><button class="pressable" data-world-prompt="今晚这碗面很热乎">“今晚吃得挺热乎”</button></aside>`;
    return `<aside class="life-note life-note--office reveal"><span>今晚的页脚</span><p>不追未读，不补周报。<br>那顿慢慢吃完的饭，也算今天。</p><button class="world-btn world-btn--night pressable" data-world-review>翻翻这一年的生活${U.icon('chev')}</button></aside>`;
  }

  function writeBlock(world) {
    const { cfg, archive } = current(world);
    return `<section class="world-write reveal" data-world-write data-archive="${archive.id}" aria-labelledby="write-title-${world}"><span class="world-write__tape" aria-hidden="true"></span><p class="world-kicker">不用写多，一句就够</p><h2 id="write-title-${world}">${cfg.writeTitle}</h2><p>${cfg.writeHint}</p><div class="world-prompts" aria-label="不知道怎么写时，选一句">${cfg.prompts.map((p) => `<button class="pressable" data-world-prompt="${p}">${p}</button>`).join('')}</div><label class="world-write__field"><span>今天想留住的</span><textarea data-world-note rows="2" maxlength="60" placeholder="想到哪句，就写哪句"></textarea></label><p class="world-write__error" data-write-error role="alert" hidden>先写一句，再夹进本子</p><div class="world-write__foot"><span>不填金额 · 刷新后还原</span><button class="world-btn world-btn--primary pressable" data-world-save>夹进本子</button></div><div class="world-write__saved" data-world-saved role="status" hidden><p>好了，夹在今天这一页</p><button class="world-text-btn pressable" data-world-open-new>看看这句${U.icon('chev')}</button></div></section>`;
  }

  function page(world) {
    const cfg = WORLDS[world];
    const sections = world === 'worker' ? [hero(world), restBlock(world), memory(world), lifeNote(world), writeBlock(world)] : [hero(world), memory(world), restBlock(world), lifeNote(world), writeBlock(world)];
    return `<div class="page page--world world--${world}" data-world-page="${world}"><div class="world-nav-wrap">${nav(world)}</div>${sections.join('')}<footer class="world-outro reveal"><span>${cfg.footer}</span><button class="world-text-btn pressable" data-world-home>合上这一页${U.icon('chev')}</button></footer></div>`;
  }

  function bindReel(root) {
    const reel = root.querySelector('.world-picks--youth');
    if (!reel) return;
    let raf = 0;
    let settling = 0;
    const buttons = [...reel.querySelectorAll('[data-world-pick]')];
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const mid = reel.getBoundingClientRect().left + reel.clientWidth / 2;
        let nearest = buttons[0]; let distance = Infinity;
        buttons.forEach((b) => { const r = b.getBoundingClientRect(); const d = Math.abs(r.left + r.width / 2 - mid); if (d < distance) { nearest = b; distance = d; } });
        if (nearest && nearest.dataset.worldPick !== selected.youth) select(nearest, false);
      });
    };
    const onScrollEnd = () => {
      clearTimeout(settling);
      settling = setTimeout(() => { const on = reel.querySelector('.is-on'); if (on) reel.scrollTo({ left: reel.scrollLeft + on.getBoundingClientRect().left + on.clientWidth / 2 - reel.getBoundingClientRect().left - reel.clientWidth / 2, behavior: M.reduced() ? 'auto' : 'smooth' }); }, 90);
    };
    reel.addEventListener('scroll', onScroll, { passive: true });
    reel.addEventListener('scrollend', onScrollEnd, { passive: true });
    disposers.set(root, () => { reel.removeEventListener('scroll', onScroll); reel.removeEventListener('scrollend', onScrollEnd); cancelAnimationFrame(raf); clearTimeout(settling); });
    requestAnimationFrame(() => { const on = reel.querySelector('.is-on'); if (on) reel.scrollLeft = on.offsetLeft - (reel.clientWidth - on.clientWidth) / 2; });
  }

  function select(button, center = true) {
    const root = button.closest('[data-world-page]'); if (!root) return;
    const world = root.dataset.worldPage; const next = button.dataset.worldPick;
    if (next === selected[world]) return;
    selected[world] = next;
    const { memory: m, archive: a, pick } = current(world);
    root.querySelectorAll('[data-world-pick]').forEach((b) => { const on = b === button; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); });
    const recall = root.querySelector('[data-recall]'); const photo = recall.querySelector('[data-hold-memory]');
    photo.dataset.memoryId = m.id; photo.setAttribute('aria-expanded', 'false'); photo.setAttribute('aria-label', '按住，翻回那天：' + m.what);
    recall.classList.remove('is-recalled');
    const image = recall.querySelector('[data-recall-img]'); image.src = m.photo || a.img; image.alt = m.what;
    recall.querySelector('[data-recall-meta]').textContent = S.relDay(m.when) + ' · ' + a.name;
    recall.querySelector('[data-recall-title]').textContent = m.what; recall.querySelector('[data-recall-caption]').textContent = pick.caption;
    recall.querySelector('[data-recall-note]').textContent = m.note || pick.caption; recall.querySelector('[data-recall-amount]').textContent = m.amount ? S.money(m.amount) : '没花钱';
    recall.querySelector('[data-world-open]').dataset.worldOpen = m.id; recall.querySelector('[data-recall-story]').hidden = true;
    root.querySelector('[data-world-write]').dataset.archive = a.id; root.querySelector('[data-world-saved]').hidden = true;
    if (!M.reduced()) recall.animate([{ opacity: .72, transform: 'translate3d(0,6px,0) rotate(.4deg)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.22,1,.36,1)' });
    if (center && world === 'youth') {
      const reel = root.querySelector('.world-picks--youth');
      reel.scrollTo({ left: reel.scrollLeft + button.getBoundingClientRect().left + button.clientWidth / 2 - reel.getBoundingClientRect().left - reel.clientWidth / 2, behavior: M.reduced() ? 'auto' : 'smooth' });
    }
    M.hap(8);
  }

  function recallMemory(button) {
    const root = button.closest('[data-recall]'); if (!root) return;
    if (root.classList.contains('is-recalled')) { openFromRecall(button); return; }
    const story = root.querySelector('[data-recall-story]'); root.classList.add('is-recalled'); button.setAttribute('aria-expanded', 'true'); story.hidden = false;
    if (!M.reduced()) {
      story.animate([{ opacity: 0, transform: 'translate3d(0,-18px,0)' }, { opacity: 1, transform: 'translate3d(0,0,0)' }], { duration: 350, easing: 'cubic-bezier(.22,1,.36,1)' });
      button.querySelector('img').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.035)' }], { duration: 350, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards' });
    }
    M.hap(10);
  }

  function openFromRecall(button) {
    const target = button.closest('.world-recall').querySelector('.world-recall__picture');
    PM.main.openMemory(button.dataset.memoryId, target);
  }

  function cancelHold() {
    if (!hold) return;
    const old = hold; hold = null; old.el.classList.remove('is-holding');
    try { old.animation.cancel(); } catch (e) { /* 已取消 */ }
  }

  function stopAudio() {
    if (!audio) return;
    const old = audio; audio = null;
    try { old.master.gain.setTargetAtTime(0, old.ctx.currentTime, .08); old.ctx.close().catch(() => {}); } catch (e) { /* 已关闭 */ }
  }

  function startWind() {
    stopAudio();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    try {
      const ctx = new AudioCtx(); const length = ctx.sampleRate * 3; const buffer = ctx.createBuffer(1, length, ctx.sampleRate); const data = buffer.getChannelData(0);
      let brown = 0;
      for (let i = 0; i < length; i++) { brown = (brown + (Math.random() * 2 - 1) * .025) / 1.025; data[i] = brown * 3; }
      const source = ctx.createBufferSource(); source.buffer = buffer; source.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 640;
      const master = ctx.createGain(); master.gain.value = 0;
      source.connect(filter); filter.connect(master); master.connect(ctx.destination); source.start(); master.gain.setTargetAtTime(.18, ctx.currentTime, .3);
      const lfo = ctx.createOscillator(); const depth = ctx.createGain(); lfo.frequency.value = .14; depth.gain.value = .05; lfo.connect(depth); depth.connect(master.gain); lfo.start();
      audio = { ctx, master }; ctx.resume().catch(() => {}); return true;
    } catch (e) { stopAudio(); return false; }
  }

  function init(doc) {
    doc.addEventListener('pointerdown', (e) => {
      const el = e.target.closest('[data-hold-memory]');
      if (!el || !el.closest('#app') || e.button !== 0 || e.isPrimary === false) return;
      cancelHold();
      if (M.reduced()) return; // 减少动态时由原生 click 展开，避免 pointerdown 与 click 连续触发两次
      const bar = el.querySelector('[data-hold-progress]'); el.classList.add('is-holding');
      const animation = bar.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 650, easing: 'linear', fill: 'forwards' });
      hold = { el, animation, x: e.clientX, y: e.clientY };
      animation.finished.then(() => { if (hold && hold.animation === animation) { recallMemory(el); cancelHold(); } }).catch(() => {});
    });
    doc.addEventListener('pointermove', (e) => { if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) cancelHold(); }, { passive: true });
    doc.addEventListener('pointerup', cancelHold); doc.addEventListener('pointercancel', cancelHold);
    doc.addEventListener('visibilitychange', () => { if (doc.hidden && rest && rest.running) pauseRest(); });
  }

  function resetRestView(root) {
    if (!root) return;
    const box = root.querySelector('[data-rest]'); if (!box) return;
    const cfg = WORLDS[root.dataset.worldPage];
    box.classList.remove('is-running', 'is-done'); box.querySelector('[data-rest-time]').textContent = fmt(Number(box.dataset.total)); box.querySelector('[data-rest-progress]').style.transform = 'scaleX(0)';
    const toggle = box.querySelector('[data-rest-toggle]'); toggle.hidden = false; toggle.textContent = cfg.restStart;
    box.querySelector('[data-rest-stop]').hidden = true; box.querySelector('[data-rest-after]').hidden = true; box.querySelector('[data-rest-state]').textContent = '可以暂停，也可以随时结束'; root.classList.remove('is-resting');
  }

  function clearTimer() { if (rest && rest.timer) clearInterval(rest.timer); if (rest) rest.timer = null; }
  function leave(app) {
    cancelHold(); clearTimer(); stopAudio();
    const root = app.querySelector('[data-world-page]');
    if (root) { const dispose = disposers.get(root); if (dispose) dispose(); disposers.delete(root); }
    rest = null; resetRestView(root);
  }
  function mount(root) { if (root) bindReel(root); }

  function tickRest() {
    if (!rest || !rest.root.isConnected) { clearTimer(); stopAudio(); rest = null; return; }
    rest.left = Math.max(0, Math.ceil((rest.endAt - Date.now()) / 1000));
    const box = rest.root.querySelector('[data-rest]'); box.querySelector('[data-rest-time]').textContent = fmt(rest.left); box.querySelector('[data-rest-progress]').style.transform = 'scaleX(' + (1 - rest.left / rest.total) + ')';
    if (rest.left <= 0) finishRest();
  }

  function startRest(root) {
    clearTimer(); stopAudio();
    const box = root.querySelector('[data-rest]'); const total = Number(box.dataset.total); const world = root.dataset.worldPage;
    rest = { root, world, total, left: total, endAt: Date.now() + total * 1000, running: true, timer: null };
    box.classList.add('is-running'); box.classList.remove('is-done'); root.classList.add('is-resting');
    box.querySelector('[data-rest-toggle]').textContent = '暂停一下'; box.querySelector('[data-rest-stop]').hidden = false; box.querySelector('[data-rest-after]').hidden = true;
    let state = WORLDS[world].restRunning;
    if (world === 'youth' && !startWind()) state = '这台设备不能播放风声，安静坐一会儿也好';
    if (world === 'youth' && PM.atmosphere) PM.atmosphere.gust();   // 声画同一个呼吸：风一起，萤火惊散
    box.querySelector('[data-rest-state]').textContent = state; rest.timer = setInterval(tickRest, 250); tickRest(); M.hap(10);
  }

  function pauseRest() {
    if (!rest || !rest.running) return;
    rest.left = Math.max(0, Math.ceil((rest.endAt - Date.now()) / 1000)); clearTimer(); stopAudio(); rest.running = false;
    const box = rest.root.querySelector('[data-rest]'); box.classList.remove('is-running'); rest.root.classList.remove('is-resting');
    box.querySelector('[data-rest-toggle]').textContent = '再坐一会儿'; box.querySelector('[data-rest-state]').textContent = WORLDS[rest.world].restPaused;
  }

  function resumeRest() {
    if (!rest || rest.running) return;
    rest.running = true; rest.endAt = Date.now() + rest.left * 1000;
    const box = rest.root.querySelector('[data-rest]'); box.classList.add('is-running'); rest.root.classList.add('is-resting'); box.querySelector('[data-rest-toggle]').textContent = '暂停一下';
    if (rest.world === 'youth') startWind(); box.querySelector('[data-rest-state]').textContent = WORLDS[rest.world].restRunning;
    if (rest.world === 'youth' && PM.atmosphere) PM.atmosphere.gust();
    rest.timer = setInterval(tickRest, 250); tickRest();
  }

  function toggleRest(app) {
    const root = app.querySelector('[data-world-page]'); if (!root) return;
    if (!rest) startRest(root); else if (rest.running) pauseRest(); else resumeRest();
  }

  function finishRest() {
    if (!rest) return;
    const root = rest.root; clearTimer(); stopAudio(); rest = null;
    const box = root.querySelector('[data-rest]'); box.classList.remove('is-running'); box.classList.add('is-done'); root.classList.remove('is-resting');
    box.querySelector('[data-rest-time]').textContent = '00:00'; box.querySelector('[data-rest-progress]').style.transform = 'scaleX(1)'; box.querySelector('[data-rest-toggle]').hidden = true; box.querySelector('[data-rest-stop]').hidden = true;
    box.querySelector('[data-rest-state]').textContent = '这一小段时间，没有人催你';
    box.querySelector('[data-rest-after-text]').textContent = root.dataset.worldPage === 'youth' ? '风声停了。想走的时候就走。' : root.dataset.worldPage === 'worker' ? '汤还热着，先吃饭。' : '灯还亮着，今晚不必再赶。'; box.querySelector('[data-rest-after]').hidden = false; M.hap([15, 40, 25]);
  }

  function stopRest(app) {
    if (!rest) return;
    const root = rest.root; clearTimer(); stopAudio(); const left = rest.left; rest = null;
    const box = root.querySelector('[data-rest]'); box.classList.remove('is-running'); box.classList.add('is-done'); root.classList.remove('is-resting'); box.querySelector('[data-rest-toggle]').hidden = true; box.querySelector('[data-rest-stop]').hidden = true;
    box.querySelector('[data-rest-state]').textContent = '不必坐满，也算歇过'; box.querySelector('[data-rest-after-text]').textContent = '还剩 ' + fmt(left) + '，留到下次也可以。'; box.querySelector('[data-rest-after]').hidden = false; M.hap(10);
  }

  function jumpRest(app) {
    const root = app.querySelector('[data-world-page]'); if (!root) return;
    if (root.querySelector('[data-rest]').classList.contains('is-done')) { clearTimer(); stopAudio(); rest = null; resetRestView(root); }
    root.querySelector('[data-rest]').scrollIntoView({ behavior: M.reduced() ? 'auto' : 'smooth', block: 'center' }); if (!rest) startRest(root);
  }

  function focusWrite(app) {
    const root = app.querySelector('[data-world-page]'); if (!root) return;
    const box = root.querySelector('[data-world-write]'); const input = box.querySelector('[data-world-note]');
    box.scrollIntoView({ behavior: M.reduced() ? 'auto' : 'smooth', block: 'center' }); setTimeout(() => input.focus({ preventScroll: true }), M.reduced() ? 0 : 350);
  }

  function usePrompt(button) {
    const root = button.closest('[data-world-page]'); const input = root.querySelector('[data-world-note]');
    input.value = button.dataset.worldPrompt; input.removeAttribute('aria-invalid'); root.querySelector('[data-write-error]').hidden = true; root.querySelector('[data-world-saved]').hidden = true; focusWrite(document.getElementById('app'));
  }

  function clearInput(input) {
    const root = input.closest('[data-world-page]'); input.removeAttribute('aria-invalid'); root.querySelector('[data-write-error]').hidden = true; root.querySelector('[data-world-saved]').hidden = true;
  }

  function save(app) {
    const root = app.querySelector('[data-world-page]'); if (!root) return null;
    const world = root.dataset.worldPage; const box = root.querySelector('[data-world-write]'); const input = box.querySelector('[data-world-note]'); const text = input.value.trim();
    if (!text) { input.setAttribute('aria-invalid', 'true'); box.querySelector('[data-write-error]').hidden = false; input.focus(); return null; }
    const memory = S.addMemory({ archive: box.dataset.archive, what: text, amount: 0, note: WORLDS[world].name + ' · 今天留下的一句', when: new Date(S.today), kind: 'line' });
    input.value = ''; input.removeAttribute('aria-invalid'); box.querySelector('[data-write-error]').hidden = true;
    const saved = box.querySelector('[data-world-saved]'); saved.hidden = false; saved.querySelector('[data-world-open-new]').dataset.worldOpenNew = memory.id;
    if (PM.atmosphere && !M.reduced()) {
      const sr = document.getElementById('screen').getBoundingClientRect();
      const r = box.getBoundingClientRect();
      PM.atmosphere.ink(r.left - sr.left + r.width / 2, r.top - sr.top + 40, S.getArchive(box.dataset.archive).tape);
    }
    return memory;
  }

  function toggleLight(button) {
    const root = button.closest('[data-world-page]'); const on = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(on)); root.classList.toggle('is-lamp-off', !on); button.lastChild.textContent = on ? '台灯亮着' : '台灯熄了';
    if (PM.atmosphere) PM.atmosphere.setLamp(on);
    if (!M.reduced()) root.querySelector('.world-hero__warmth').animate([{ opacity: on ? 0 : 1 }, { opacity: on ? 1 : 0 }], { duration: 350, easing: 'cubic-bezier(.22,1,.36,1)' }); M.hap(8);
  }

  return { isWorld, name, gate, page, select, recallMemory, openFromRecall, init, mount, leave, toggleRest, stopRest, jumpRest, focusWrite, usePrompt, clearInput, save, toggleLight };
})();
