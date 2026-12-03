// Paymory · 氛围层：让画面在两次交互之间也活着。一条共享 rAF，场景各自停笔。
// 原则：只动 transform/opacity；Canvas 用预渲染精灵，不在逐帧里建渐变或 shadowBlur；
//       指针值用与帧率无关的指数阻尼；屏外/标签隐藏/减少动态/步进冻结时停笔；换景拆干净，不叠 loop。
window.PM = window.PM || {};
PM.atmosphere = (function () {
  const doc = document;
  const reduced = () => !!(PM.motion && PM.motion.reduced());
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const DPR = Math.min(1.75, window.devicePixelRatio || 1);
  const TAU = Math.PI * 2;
  /* 极简档：每条动效都要对应一个产品事实（数据、动作、物理、声音），纯装饰的一律关掉。
     关掉的：展台尘光与光锥、笔意拖尾、光标伴侣、玻璃扫光、磁吸导航、空闲呼吸、流星雨、雾、指针镜头光、书房灯尘、装订墨痕。
     留下的：墨夜星图（数据成画）、保存墨落与盖章（写下去/认账）、显影光扫、交班蒸汽、天台萤火与阵风、台灯光向、接触阴影、整机微倾、按压墨晕。 */
  const CALM = true;
  // 颜色取自 tokens.css 的同一组值：金 / 奶白 / 墨，画布不参与对比度闸门但也不另起炉灶
  const GOLD = '230,198,132', CREAM = '239,228,206', INK = '59,50,40', WARM = '196,150,80';

  /* ---------- 预渲染精灵：一次建好，逐帧只 blit ---------- */
  const sprites = {};
  function glow(key, rgb, size) {
    if (sprites[key]) return sprites[key];
    const c = doc.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, `rgba(${rgb},.85)`);
    g.addColorStop(.35, `rgba(${rgb},.32)`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    x.fillStyle = g;
    x.fillRect(0, 0, size, size);
    sprites[key] = c;
    return c;
  }
  const rnd = (a, b) => a + Math.random() * (b - a);
  const showerSeen = new Set();
  // 整数坐标 blit：亚像素会逼软件光栅做抗锯齿，慢氛围不值得
  const put = (x, img, cx, cy, w, h) => x.drawImage(img, Math.round(cx), Math.round(cy), Math.round(w), Math.round(h));

  /* ---------- 引擎 ---------- */
  const scenes = new Map();
  let raf = 0, loops = 0, frames = 0, last = 0;
  let hidden = doc.hidden;
  const pointer = { x: -1e4, y: -1e4, nx: 0, ny: 0, moved: false, inside: false };
  let scrollCache = 0, scrollDirty = true;
  let stage = null, stageRect = null, appRect = null, screenRect = null;
  const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

  const sShadow = { dx: 0, dy: 0 };
  function releaseDom() {
    // 停笔/降级前把 JS 写过的 transform 交还 CSS，否则内联值被永久留下
    const phone = doc.getElementById('phone');
    if (phone) { phone.style.transform = ''; phone.style.transition = ''; }
    navEls.forEach((b) => { b.style.transform = ''; b.style.transition = ''; });
    if (glass) glass.style.opacity = '0';
    if (shadow) { shadow.style.opacity = '0'; shadow.style.transform = ''; }
    if (cursor) cursor.style.visibility = 'hidden';
    phoneDriven = false;
  }
  function reconcile() {
    // 极简档没有展台场景，但指针手感（微倾与接触阴影）仍要跑：没有场景时也要保持这一条 loop
    const feel = CALM && !!stage && innerWidth > 560 && fine.matches;
    const want = (scenes.size > 0 || feel) && !hidden && !reduced();
    if (want && !raf) { loops = 1; last = 0; raf = requestAnimationFrame(loop); }
    if (!want && raf) { cancelAnimationFrame(raf); raf = 0; loops = 0; releaseDom(); }
    if (!want && !raf) releaseDom();
  }  function loop(now) {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(.05, (now - (last || now)) / 1000);
    last = now;
    if (hidden || reduced() || window.__frozen) return;   // 步进器冻结时画布保持上一帧，逐帧证据才确定
    frames++;
    const vt = !!(PM.motion && PM.motion.isTransitioning());
    if (scrollDirty) { const app = doc.getElementById('app'); scrollCache = app ? app.scrollTop : 0; scrollDirty = false; }
    for (const s of scenes.values()) {
      if (!s.canvas.isConnected) { drop(s.name); continue; }
      if (!s.visible) continue;
      if (s.rectDirty) { s.rect = s.canvas.getBoundingClientRect(); s.rectDirty = false; }
      // 画布 30fps 就够慢氛围丝滑；DOM 手感（倾斜/磁吸/光标）仍每帧走，软件光栅下也省一半填充。
      // 转场期间屏幕上是快照：画布跳过重绘，只保留钉住，省填充也免揭开时跳变
      s.acc = (s.acc || 0) + dt;
      if (!vt && s.acc >= 1 / 30) { s.update(s.acc, now / 1000); s.draw(); s.acc = 0; }
      if (s.kind === 'night') s.canvas.style.transform = `translate3d(0,${scrollCache}px,0)`;
    }
    domUpdate(dt, vt);
  }

  function makeScene(name, host, kind, w, h, before, dpr) {
    const c = doc.createElement('canvas');
    c.className = 'atmo atmo--' + kind;
    c.dataset.atmo = name;
    c.setAttribute('aria-hidden', 'true');
    const d = dpr || DPR;
    c.width = Math.max(2, Math.round(w * d));
    c.height = Math.max(2, Math.round(h * d));
    host.insertBefore(c, before || null);
    const s = { name, kind, canvas: c, ctx: c.getContext('2d'), host, w, h, dpr: d, visible: true, rect: null, rectDirty: true, io: null };
    s.io = new IntersectionObserver((en) => { s.visible = en[0].isIntersecting; }, { root: kind === 'desk' ? null : doc.getElementById('app'), threshold: 0 });
    s.io.observe(kind === 'world' ? host : c);
    scenes.set(name, s);
    return s;
  }
  function drop(name) {
    const s = scenes.get(name);
    if (!s) return;
    if (s.io) s.io.disconnect();
    if (s.canvas.parentNode) s.canvas.parentNode.removeChild(s.canvas);
    scenes.delete(name);
    reconcile();
  }
  function resizeScene(s, w, h) {
    s.w = w; s.h = h;
    s.canvas.width = Math.max(2, Math.round(w * s.dpr));
    s.canvas.height = Math.max(2, Math.round(h * s.dpr));
    s.rectDirty = true;
    if (s.resize) s.resize(w, h);
    if (reduced()) s.draw();
  }

  /* ---------- 展台：光锥里的尘 ---------- */
  function deskScene() {
    const host = stage;
    const s = makeScene('desk', host, 'desk', host.clientWidth, host.clientHeight, null, Math.min(1.25, DPR));
    const motes = Array.from({ length: 34 }, () => ({ x: Math.random(), y: Math.random(), z: rnd(.3, 1), r: rnd(1, 2.6), p: rnd(0, TAU), v: rnd(.008, .02) }));
    let lx = .5, ly = .5;
    s.count = motes.length;
    s.lx = lx; s.ly = ly;
    s.trail = [];
    // 光锥按展台尺寸预渲染：逐帧把 256 精灵放大到千像素是软件光栅的主要填充成本
    const coneSize = () => Math.max(256, Math.min(1400, Math.round(s.w * .8)));
    s.cone = glow('cone' + coneSize(), CREAM, coneSize());
    s.resize = () => { s.cone = glow('cone' + coneSize(), CREAM, coneSize()); };
    s.update = (dt, t) => {
      const sr = stageRect || (stageRect = host.getBoundingClientRect());   // 指针进来才读几何
      const px = pointer.inside ? (pointer.x - sr.left) / sr.width : .5;
      const py = pointer.inside ? (pointer.y - sr.top) / sr.height : .5;
      lx = damp(lx, px, 6, dt); ly = damp(ly, py, 6, dt);
      for (const m of motes) {
        m.y -= m.v * m.z * dt;
        m.x += Math.sin(t * .12 + m.p) * .00012;
        if (m.y < -.02) { m.y = 1.02; m.x = Math.random(); }
        m.dx = (lx - .5) * 26 * (1 - m.z);
        m.dy = (ly - .5) * 18 * (1 - m.z);
      }
      s.lx = lx; s.ly = ly;
      // 笔意拖尾：最近 8 点环缓冲，停笔即消
      if (pointer.inside && pointer.moved) {
        s.trail.push({ x: px * s.w, y: py * s.h, t });
        if (s.trail.length > 8) s.trail.shift();
        pointer.moved = false;
      }
      while (s.trail.length && t - s.trail[0].t > .22) s.trail.shift();
    };
    s.draw = () => {
      const x = s.ctx;
      x.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      x.clearRect(0, 0, s.w, s.h);
      const cone = s.cone;
      x.globalAlpha = .10;
      const cw = s.w * .8;
      put(x, cone, s.w * (.5 + (s.lx - .5) * .12) - cw / 2, s.h * (.42 + (s.ly - .5) * .1) - cw / 2, cw, cw);
      const sp = glow('mote', CREAM, 32);
      for (const m of motes) {
        const tw = .45 + .4 * (Math.sin(performance.now() / 900 + m.p) + 1) / 2;
        x.globalAlpha = tw * m.z;
        const r = m.r * (2 - m.z) * 4;
        put(x, sp, m.x * s.w + (m.dx || 0) - r / 2, m.y * s.h + (m.dy || 0) - r / 2, r, r);
      }
      // 笔意拖尾：7 段 plain stroke，alpha 渐隐
      if (s.trail.length > 1) {
        x.lineWidth = 1.4;
        x.lineCap = 'round';
        for (let i = 1; i < s.trail.length; i++) {
          x.globalAlpha = .1 * (i / s.trail.length);
          x.strokeStyle = `rgba(${GOLD},.9)`;
          x.beginPath();
          x.moveTo(s.trail[i - 1].x, s.trail[i - 1].y);
          x.lineTo(s.trail[i].x, s.trail[i].y);
          x.stroke();
        }
      }
      x.globalAlpha = 1;
    };
    return s;
  }

  /* ---------- 墨夜：活星空 + 数据星图 ---------- */
  function nightScene(host) {
    const app = doc.getElementById('app');
    const s = makeScene('night', host, 'night', app.clientWidth, app.clientHeight);
    const layers = [
      { n: 44, f: .05, r: [0.6, 1.2], a: .35 },
      { n: 34, f: .11, r: [0.9, 1.7], a: .55 },
      { n: 22, f: .2, r: [1.2, 2.3], a: .9 },
    ];
    const stars = [];
    layers.forEach((L, li) => { for (let i = 0; i < L.n; i++) stars.push({ x: Math.random(), y: Math.random(), li, r: rnd(L.r[0], L.r[1]), p: rnd(0, TAU), tw: rnd(.4, 1.1) }); });
    let meteor = null, nextMeteor = 6 + Math.random() * 6;
    let gx = -1e4, gy = -1e4, gon = 0;
    s.count = stars.length;
    s.t = 0; s.px = gx; s.py = gy; s.gon = 0; s.meteor = null;
    // 星图连珠：总览的十二个月是十二颗星，半径 ∝ sqrt(当月/峰值)，金线逐段连；数据可追溯。
    // 单档案封面是满屏照片，星图只留给总览，避免金线压在照片上抢焦点
    const who = PM.state && PM.state.who;
    const months = (who && who !== 'all') ? null : PM.store.allMonthTotal();
    const peak = months ? Math.max(1, ...months) : 1;
    const con = months ? months.map((v, i) => ({ v, i, x: (i + .5) / 12, y: .32 - .06 * Math.sin(Math.PI * i / 11), r: 2 + 5 * Math.sqrt(v / peak) })) : [];
    s.con = con;
    s.conT0 = .6;
    s.flare = -1; s.flareT = 0;
    s.shower = [0, .35, .7].map((d) => ({ d, x: rnd(.15, .7), y: rnd(.05, .3), vx: rnd(240, 330), vy: rnd(130, 190) }));
    s.showerDone = CALM || showerSeen.has(who || 'all');   // 一次访问只揭幕一次，setWho/save 重建不重放
    showerSeen.add(who || 'all');
    s.flareMonth = (m) => { s.flare = m; s.flareT = s.t; };
    s.update = (dt, t) => {
      // 透镜原点用 app 的视口 rect：画布被钉住后与它恒等，且不受"带滚动位置创建场景"的时机影响
      const r = appRect || (appRect = doc.getElementById('app').getBoundingClientRect());
      const px = pointer.x - r.left, py = pointer.y - r.top;
      gx = damp(gx, px, 10, dt); gy = damp(gy, py, 10, dt);
      gon = damp(gon, pointer.inside && px > 0 && py > 0 && px < s.w && py < s.h ? 1 : 0, 6, dt);
      if (!meteor && t > nextMeteor) {
        meteor = { x: rnd(.1, .8) * s.w, y: rnd(0, .25) * s.h, vx: rnd(220, 320), vy: rnd(120, 180), life: 0 };
      }
      if (meteor) {
        meteor.life += dt;
        meteor.x += meteor.vx * dt; meteor.y += meteor.vy * dt;
        if (meteor.life > 1.1 || meteor.x > s.w + 60) { meteor = null; nextMeteor = t + rnd(9, 16); }
      }
      s.px = gx; s.py = gy; s.gon = gon; s.t = t; s.meteor = meteor;
    };
    s.draw = () => {
      const x = s.ctx;
      x.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      x.clearRect(0, 0, s.w, s.h);
      // 两团雾：预渲染大精灵，极低 alpha 贴在上下边缘，中段保持墨夜的深
      const fog = glow('fog', GOLD, 256);
      x.globalAlpha = CALM ? 0 : .018;
      const fw = s.w * .8;
      put(x, fog, -fw * .2 + Math.sin(s.t * .05) * 24, s.h * .02 - fw / 2 + Math.cos(s.t * .04) * 16, fw, fw);
      put(x, fog, s.w * .55 + Math.cos(s.t * .037) * 20, s.h * .86 - fw / 2, fw, fw);
      // 星：三层景深 + 滚动视差 + 指针透镜
      const sp = glow('star', CREAM, 24);
      const gp = glow('star-gold', GOLD, 24);
      for (const st of stars) {
        const L = layers[st.li];
        const sy = (st.y * s.h - scrollCache * L.f) % s.h;
        const yy = sy < 0 ? sy + s.h : sy;
        let xx = st.x * s.w + Math.sin(s.t * .03 + st.p) * 3;
        let ox = 0, oy = 0;
        if (s.gon > .02) {
          const dx = xx - s.px, dy = yy - s.py;
          const d = Math.hypot(dx, dy);
          if (d < 90 && d > .001) { const k = (1 - d / 90) * 7 * s.gon; ox = dx / d * k; oy = dy / d * k; }
        }
        const tw = .45 + .55 * (Math.sin(s.t * st.tw + st.p) + 1) / 2;
        x.globalAlpha = Math.min(1, L.a * tw * .8 * (st.li === 2 ? 1.3 : 1));
        const r = st.r * 3.4;
        put(x, st.li === 2 ? gp : sp, xx + ox - r / 2, yy + oy - r / 2, r, r);
      }
      // 指针镜头光晕
      if (s.gon > .02) {
        x.globalAlpha = CALM ? 0 : .07 * s.gon;
        const gw = 240;
        put(x, glow('lens', GOLD, 128), s.px - gw / 2, s.py - gw / 2, gw, gw);
      }
      // 流星：稀、暗、短
      if (s.meteor) {
        const m = s.meteor;
        const fade = Math.sin(Math.min(1, m.life / 1.1) * Math.PI);
        x.globalAlpha = .4 * fade;
        x.strokeStyle = `rgba(${GOLD},.8)`;
        x.lineWidth = 1.2;
        x.beginPath();
        x.moveTo(m.x, m.y);
        x.lineTo(m.x - m.vx * .16, m.y - m.vy * .16);
        x.stroke();
        x.globalAlpha = .4 * fade;
        put(x, gp, m.x - 5, m.y - 5, 10, 10);
      }
      // 进页一次流星雨揭幕（1.4s），之后回到稀流星
      if (!s.showerDone) {
        let alive = false;
        for (const m of s.shower) {
          const lt = s.t - m.d;
          if (lt < 0) { alive = true; continue; }
          if (lt > 1.1) continue;
          alive = true;
          const fade = Math.sin(Math.min(1, lt / 1.1) * Math.PI);
          const mx = m.x * s.w + m.vx * lt, my = m.y * s.h + m.vy * lt;
          x.globalAlpha = .35 * fade;
          x.strokeStyle = `rgba(${GOLD},.8)`;
          x.lineWidth = 1.1;
          x.beginPath();
          x.moveTo(mx, my);
          x.lineTo(mx - m.vx * .14, my - m.vy * .14);
          x.stroke();
        }
        if (!alive) s.showerDone = true;
      }
      // 星图：金线逐段连珠 + 月星；点月份时对应星 flare
      if (s.con && s.con.some((c) => c.v > 0)) {
        x.strokeStyle = `rgba(${GOLD},.35)`;
        x.lineWidth = 1;
        for (let i = 0; i < s.con.length - 1; i++) {
          const p = Math.max(0, Math.min(1, (s.t - s.conT0 - i * .06) / .5));
          if (p <= 0) continue;
          const a = s.con[i], b = s.con[i + 1];
          x.beginPath();
          x.moveTo(a.x * s.w, a.y * s.h);
          x.lineTo(a.x * s.w + (b.x - a.x) * s.w * p, a.y * s.h + (b.y - a.y) * s.h * p);
          x.stroke();
        }
        for (const c of s.con) {
          if (c.v <= 0) continue;
          const fl = s.flare === c.i ? Math.max(0, 1 - (s.t - s.flareT) / 1.2) : 0;
          const r = (c.r + fl * 5) * 3;
          x.globalAlpha = .5 + .5 * fl;
          put(x, gp, c.x * s.w - r / 2, c.y * s.h - r / 2, r, r);
        }
      }
      x.globalAlpha = 1;
    };
    return s;
  }

  /* ---------- 净土：一扇窗一幅活画 ---------- */
  function worldScene(world, host) {
    const s = makeScene(world, host, 'world', host.clientWidth, host.clientHeight);
    const insert = host.querySelector('.world-hero__shade');
    if (insert) host.insertBefore(s.canvas, insert);   // img 之上、shade/caption 之下
    const P = [];
    if (world === 'youth') for (let i = 0; i < 30; i++) P.push({ x: Math.random(), y: rnd(.45, .98), vx: 0, vy: 0, p: rnd(0, TAU), r: rnd(1.4, 3), cool: i % 5 === 0 });
    if (world === 'worker') {
      for (let i = 0; i < 14; i++) P.push({ steam: true, x: rnd(.3, .7), y: rnd(.5, 1), v: rnd(.05, .11), p: rnd(0, TAU), r: rnd(10, 22) });
      for (let i = 0; i < 12; i++) P.push({ bok: true, x: Math.random(), y: rnd(.05, .5), r: rnd(3, 9), p: rnd(0, TAU), tw: rnd(.2, .6) });
    }
    if (world === 'office') for (let i = 0; i < 26; i++) P.push({ x: rnd(.15, .85), y: Math.random(), z: rnd(.3, 1), r: rnd(.7, 1.8), p: rnd(0, TAU), v: rnd(.01, .03) });
    let gx = .5, gy = .4, gon = 0;
    s.count = P.length;
    s.t = 0; s.gx = gx; s.gy = gy; s.gon = 0;
    s.gustT = -1; s.lamp = !host.closest('[data-world-page]').classList.contains('is-lamp-off');
    s.gust = () => { s.gustT = s.t; };
    s.setLamp = (on) => { s.lamp = on; if (reduced()) s.draw(); };
    s.update = (dt, t) => {
      const r = s.rect;
      const px = r ? (pointer.x - r.left) / r.width : .5, py = r ? (pointer.y - r.top) / r.height : .4;
      const inWin = pointer.inside && px > 0 && py > 0 && px < 1 && py < 1;
      gx = damp(gx, px, 4, dt); gy = damp(gy, py, 4, dt);
      gon = damp(gon, inWin ? 1 : 0, 4, dt);
      for (const m of P) {
        if (m.steam) { m.y -= m.v * dt; if (m.y < .18) { m.y = 1.02; m.x = rnd(.3, .7); } continue; }
        if (m.bok) continue;
        if (world === 'youth') {
          const g = Math.max(0, 1 - (s.t - s.gustT) / 1.2);   // 风声一起，阵风把萤火吹散
          m.vx += Math.sin(t * .5 + m.p) * .0004 + .006 * g * dt * 30;
          m.vy += Math.cos(t * .4 + m.p) * .0003 - .002 * g * dt * 30;
          if (gon > .05) {
            const dx = m.x - gx, dy = m.y - gy;
            const d = Math.hypot(dx, dy);
            if (d < .16 && d > .0001) { const k = (1 - d / .16) * .004 * gon; m.vx += dx / d * k; m.vy += dy / d * k; }
          }
          m.vx *= .96; m.vy *= .96;
          m.x += m.vx * dt * 30; m.y += m.vy * dt * 30;
          if (m.x < 0) m.x = 0; if (m.x > 1) m.x = 1;
          if (m.y < .35) m.y = .35; if (m.y > 1) m.y = 1;
        } else {
          m.y -= m.v * m.z * dt;
          m.x += Math.sin(t * .1 + m.p) * .0001;
          if (!s.lamp) { m.x += .0005 * dt * 30; if (m.x > .95) m.x = .15; }   // 灯熄了，尘只剩窗光里那一侧
          if (m.y < -.02) { m.y = 1.02; m.x = rnd(.15, .85); }
        }
      }
      s.t = t; s.gx = gx; s.gy = gy; s.gon = gon;
    };
    s.draw = () => {
      const x = s.ctx;
      x.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      x.clearRect(0, 0, s.w, s.h);
      if (world === 'worker') {
        const st = glow('steam', CREAM, 64);
        for (const m of P) if (m.steam) {
          const life = (1 - m.y) / .84;
          x.globalAlpha = .10 * Math.sin(Math.min(1, Math.max(0, life)) * Math.PI);
          const r = m.r * (1 + life * 1.6);
          put(x, st, m.x * s.w + Math.sin(s.t * .6 + m.p) * 8 - r / 2, m.y * s.h - r / 2, r, r);
        }
        const bk = glow('bokeh', WARM, 48);
        for (const m of P) if (m.bok) {
          x.globalAlpha = .10 + .10 * (Math.sin(s.t * m.tw + m.p) + 1) / 2;
          const r = m.r * 4;
          put(x, bk, m.x * s.w - r / 2, m.y * s.h - r / 2, r, r);
        }
      } else if (world === 'youth') {
        const fg = glow('firefly', GOLD, 32), fc = glow('firefly-cool', '159,195,223', 32);
        for (const m of P) {
          const tw = .35 + .65 * (Math.sin(s.t * 1.3 + m.p) + 1) / 2;
          x.globalAlpha = Math.min(1, tw * 1.15);
          const r = m.r * 8;
          put(x, m.cool ? fc : fg, m.x * s.w - r / 2, m.y * s.h - r / 2, r, r);
        }
      } else {
        // 灯束：一道斜的暖光 + 束里的尘
        x.globalAlpha = (.07 + .06 * s.gon) * (s.lamp ? 1 : 0);
        const beam = glow('beam', WARM, 256);
        const bw = s.w * .9;
        put(x, beam, s.w * (.62 + (s.gx - .5) * .1) - bw / 2, s.h * .1 - bw / 2, bw, bw);
        const dm = glow('mote', CREAM, 32);
        for (const m of P) {
          x.globalAlpha = (.45 + .5 * (Math.sin(s.t * .8 + m.p) + 1) / 2) * m.z * (s.lamp ? 1 : .45) * (CALM ? 0 : 1);
          const r = m.r * 5;
          put(x, dm, m.x * s.w - r / 2, m.y * s.h - r / 2, r, r);
        }
      }
      x.globalAlpha = 1;
    };
    return s;
  }

  /* ---------- 页面场景的接线：sync 幂等，缓存重建后重绑 ---------- */
  function sync(app) {
    const page = app && app.firstElementChild;
    let want = null, host = null;
    if (page) {
      if (page.classList.contains('page--night')) { want = 'night'; host = page; }
      else if (page.dataset.worldPage) { want = page.dataset.worldPage; host = page.querySelector('.world-hero__scene'); }
    }
    const cur = [...scenes.keys()].find((k) => k !== 'desk');
    const curScene = cur ? scenes.get(cur) : null;
    // 缓存重建（setWho/save）会换掉整页 DOM：旧画布已脱离或宿主换了，就拆掉重绑，幂等不叠
    if (cur && (cur !== want || !curScene.canvas.isConnected || curScene.host !== host)) drop(cur);
    if (want && host && !scenes.has(want)) {
      if (want === 'night') nightScene(host); else worldScene(want, host);
      const s = scenes.get(want);
      if (reduced()) s.draw();
      reconcile();
    }
    if (app) reconcileDesk();
  }
  function reconcileDesk() {
    const on = !CALM && !!stage && innerWidth > 560 && fine.matches;
    if (on && !scenes.has('desk')) { const s = deskScene(); if (reduced()) s.draw(); }
    if (!on && scenes.has('desk')) drop('desk');
    reconcile();
  }

  /* ---------- 桌面 DOM 手感：阻尼倾斜 / 呼吸 / 磁吸 / 光标伴侣 / 玻璃扫光 ---------- */
  const tilt = { rx: 0, ry: 0, lx: 0, ly: 0, bx: 0, by: 0 };
  let cursor = null, glass = null, shadow = null, navRects = null, navEls = [], phoneDriven = false;
  function bindStage(el) {
    stage = el;
    stageRect = null;   // 启动阶段不读几何：desk 场景第一次指针进来才量
    const screen = doc.getElementById('screen');
    if (!CALM && screen && !glass) {
      glass = doc.createElement('span');
      glass.className = 'atmo-glass';
      glass.setAttribute('aria-hidden', 'true');
      screen.appendChild(glass);
    }
    if (!shadow) {
      shadow = doc.createElement('span');
      shadow.className = 'atmo-shadow';
      shadow.setAttribute('aria-hidden', 'true');
      const ph = doc.getElementById('phone');
      if (ph) ph.appendChild(shadow);   // 挂在手机里：位置由 CSS 给，JS 只写相对偏移，启动不读几何
    }
    if (!CALM && !cursor) {
      cursor = doc.createElement('span');
      cursor.className = 'atmo-cursor';
      cursor.setAttribute('aria-hidden', 'true');
      cursor.innerHTML = '<i></i><b></b>';
      doc.body.appendChild(cursor);
      doc.addEventListener('pointerover', (e) => {
        if (cursor) cursor.classList.toggle('is-hot', !!e.target.closest('button, a, [role="button"]'));
      }, { passive: true });
    }
    navEls = [...el.querySelectorAll('.brand__index button')];
    navRects = null;   // 磁吸中心在第一次指针移动时才读几何
    reconcileDesk();
  }
  function cacheNav() {
    navRects = navEls.map((b) => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  }
  function placeShadow() { /* 阴影位置交给 CSS，保留空函数以免调用点散落 */ }
  function domUpdate(dt, vt) {
    const on = innerWidth > 560 && fine.matches && !reduced();
    if (cursor) cursor.style.visibility = on && pointer.inside && !vt ? 'visible' : 'hidden';
    if (!on) {
      // 跨界/减少动态：把 JS 写过的 transform 交还给 CSS
      if (stage) { const ph = doc.getElementById('phone'); if (ph) { ph.style.transform = ''; ph.style.transition = ''; } }
      navEls.forEach((b) => { b.style.transform = ''; b.style.transition = ''; });
      return;
    }
    const phone = doc.getElementById('phone');
    const light = stage && stage.querySelector('.stage__light');
    const word = stage && stage.querySelector('.stage__word');
    const overPhone = pointer.inside && pointer.overPhone;
    const tx = overPhone ? 0 : pointer.nx, ty = overPhone ? 0 : pointer.ny;
    tilt.rx = damp(tilt.rx, -ty * 2.2, 6, dt);
    tilt.ry = damp(tilt.ry, tx * 3, 6, dt);
    tilt.lx = damp(tilt.lx, tx * 40, 5, dt);
    tilt.ly = damp(tilt.ly, ty * 30, 5, dt);
    const idle = pointer.inside ? 0 : 1;
    tilt.bx = damp(tilt.bx, idle, 2, dt);
    const breathe = CALM ? 0 : Math.sin(performance.now() / 2400) * 3 * tilt.bx;
    if (phone) {
      if (!phoneDriven) { phone.style.transition = 'box-shadow var(--t2) var(--ease-out)'; phoneDriven = true; }   // 逐帧驱动时收掉 transform 过渡，避免双重缓动；只写一次
      phone.style.transform = `perspective(1400px) rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg) translate3d(0,${breathe.toFixed(1)}px,0)`;
    }
    if (light) light.style.transform = `translate3d(${tilt.lx.toFixed(1)}px,${tilt.ly.toFixed(1)}px,0)`;
    if (shadow) {
      // 接触阴影：与倾斜反号、随呼吸微缩放，物理可信的"摆在桌上"
      const dx = -tilt.ry * 3.2, dy = 6 + tilt.rx * 2.4 + breathe * .6;
      const sc = 1 - breathe * .006;
      shadow.style.transform = `translate3d(${dx.toFixed(1)}px,${dy.toFixed(1)}px,0) scale(${sc.toFixed(3)})`;
      shadow.style.opacity = pointer.inside || tilt.bx > .05 ? '.55' : '.45';
      sShadow.dx = dx; sShadow.dy = dy;
    }
    if (word) word.style.transform = `translateY(-50%) translate3d(${(-tx * 10).toFixed(1)}px,${(-ty * 8).toFixed(1)}px,0)`;
    if (!CALM && glass) {
      if (!pointer.inside) { glass.style.opacity = '0'; }
      else {
        const sr = screenRect || (screenRect = doc.getElementById('screen').getBoundingClientRect());
        const gx = ((pointer.x - sr.left) / sr.width - .5) * 60;
        const gy = ((pointer.y - sr.top) / sr.height - .5) * 40;
        glass.style.transform = `translate3d(${gx.toFixed(1)}px,${gy.toFixed(1)}px,0)`;
        glass.style.opacity = vt ? '0' : '.5';
      }
    }
    // 磁吸：只拉导航，且与选中态的 4px 合成；偏移本身也阻尼，逐帧驱动时收掉它的 transform 过渡。
    // 首次指针移动前不写、不读几何：选中态的 4px 过渡完整留给 CSS
    if (!CALM && pointer.moved && !navRects) cacheNav();
    if (!CALM && navRects && pointer.moved) navEls.forEach((b, i) => {
      const c = navRects[i];
      const dx = pointer.x - c.x, dy = pointer.y - c.y;
      const d = Math.hypot(dx, dy);
      let tx = 0, ty = 0;
      if (pointer.inside && d < 110 && d > .001) { const k = (1 - d / 110) * 3; tx = dx / d * k; ty = dy / d * k; }
      c.mx = damp(c.mx || 0, tx, 8, dt);
      c.my = damp(c.my || 0, ty, 8, dt);
      const base = b.classList.contains('is-on') ? 4 : 0;
      c.base = damp(c.base || 0, base, 8, dt);   // 选中态的 4px 也阻尼，切换不瞬跳
      b.style.transition = 'color var(--t1) var(--ease-io), background-color var(--t1) var(--ease-io)';
      b.style.transform = `translate3d(${(c.base + c.mx).toFixed(2)}px,${c.my.toFixed(2)}px,0)`;
    });
    if (cursor && pointer.inside) {
      cursor.style.transform = `translate3d(${pointer.x}px,${pointer.y}px,0)`;
    }
  }

  /* ---------- 按压墨晕：纸上一圈墨、墨夜一圈金 ---------- */
  const pool = [];
  let poolAt = 0;
  function initRipple() {
    doc.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || reduced() || (PM.motion && PM.motion.isTransitioning())) return;
      if (!e.target.closest('.pressable')) return;
      let n = pool[poolAt++ % 4];
      if (!n) {
        n = doc.createElement('span');
        n.className = 'atmo-ripple';
        n.setAttribute('aria-hidden', 'true');
        n.addEventListener('animationend', () => n.classList.remove('is-on'));
        doc.body.appendChild(n);
        pool[pool.length] = n;
      }
      const night = !!e.target.closest('.page--night') || doc.getElementById('screen').dataset.mood === 'night';
      n.classList.toggle('is-night', night);
      n.style.left = e.clientX + 'px';
      n.style.top = e.clientY + 'px';
      n.classList.remove('is-on');
      void n.offsetWidth;
      n.classList.add('is-on');
    }, { passive: true });
  }

  /* ---------- 事件与生命周期 ---------- */
  function init() {
    initRipple();
    addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;   // 触屏没有悬停：倾斜/光标只回应鼠标与笔
      pointer.x = e.clientX; pointer.y = e.clientY;
      pointer.nx = (e.clientX / innerWidth - .5) * 2;
      pointer.ny = (e.clientY / innerHeight - .5) * 2;
      pointer.inside = true;
      pointer.overPhone = !!e.target.closest && !!e.target.closest('.phone');
      pointer.moved = true;
      const w = scenes.get([...scenes.keys()].find((k) => k !== 'desk' && k !== 'night') || '');
      if (w) w.rectDirty = true;
    }, { passive: true });
    doc.addEventListener('pointerleave', () => { pointer.inside = false; });
    addEventListener('blur', () => { pointer.inside = false; });
    addEventListener('scroll', () => { scrollDirty = true; const w = [...scenes.values()].find((s) => s.kind === 'world'); if (w) w.rectDirty = true; }, { passive: true, capture: true });
    addEventListener('resize', () => {
      stageRect = null;
      appRect = null;
      screenRect = null;
      navRects = null;
      // 没有场景时直接回：resize 在启动期会触发，读 clientWidth/几何会逼一次全量布局
      if (!scenes.size) return;
      const app = doc.getElementById('app');
      const d = scenes.get('desk');
      if (d && stage) resizeScene(d, stage.clientWidth, stage.clientHeight);
      const n = scenes.get('night');
      if (n && app) resizeScene(n, app.clientWidth, app.clientHeight);
      for (const s of scenes.values()) if (s.kind === 'world') resizeScene(s, s.host.clientWidth, s.host.clientHeight);
      reconcileDesk();
    });
    doc.addEventListener('visibilitychange', () => { hidden = doc.hidden; reconcile(); });
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const onMq = () => { if (reduced()) { for (const s of scenes.values()) s.draw(); } reconcile(); };
    if (mq.addEventListener) mq.addEventListener('change', onMq);
  }

  /* ---------- 仪式：墨落入纸 / 小票盖章 ---------- */
  const inkPool = [];
  let inkAt = 0;
  function inkDrop(x, y, color) {
    if (reduced()) return;
    const screen = doc.getElementById('screen');
    if (!screen) return;
    let n = inkPool[inkAt++ % 3];
    if (!n) {
      n = doc.createElement('span');
      n.className = 'atmo-ink';
      n.setAttribute('aria-hidden', 'true');
      n.addEventListener('animationend', () => n.classList.remove('is-on'));
      screen.appendChild(n);
      inkPool.push(n);
    }
    n.style.left = x + 'px';
    n.style.top = y + 'px';
    n.style.setProperty('--ink', color || 'rgba(59,50,40,.5)');
    n.classList.remove('is-on');
    void n.offsetWidth;
    n.classList.add('is-on');
  }
  function stamp(ticket) {
    if (!ticket || ticket.querySelector('.atmo-stamp')) return;
    const s = doc.createElement('span');
    s.className = 'atmo-stamp';
    s.setAttribute('aria-hidden', 'true');
    s.textContent = '认';
    ticket.appendChild(s);
  }
  function flareMonth(m) { const n = scenes.get('night'); if (n && n.flareMonth) n.flareMonth(m); }
  function gust() { const y = scenes.get('youth'); if (y && y.gust) y.gust(); }
  function setLamp(on) { const o = scenes.get('office'); if (o && o.setLamp) o.setLamp(on); }

  /* ---------- 装订墨痕：滚过的日子左缘上墨 ----------
     不另起 IO：复用 motion.js 里既有的 .reveal 观察器（见 M.initObservers），避免额外读几何逼布局 */

  function stats() {
    const drawing = [];
    for (const s of scenes.values()) if (s.visible && s.canvas.isConnected && !hidden && !reduced() && !window.__frozen) drawing.push(s.name);
    let particles = 0;
    for (const s of scenes.values()) particles += s.count || 0;
    const n = scenes.get('night');
    let con = { stars: 0, drawn: 0, flare: -1, showerDone: false };
    if (n && n.con) {
      const segs = n.con.length - 1;
      let done = 0;
      for (let i = 0; i < segs; i++) done += Math.max(0, Math.min(1, (n.t - n.conT0 - i * .06) / .5));
      con = { stars: n.con.length, drawn: segs ? done / segs : 0, flare: n.flare, showerDone: n.showerDone };
    }
    const y = scenes.get('youth');
    const o = scenes.get('office');
    return {
      frames, loops, scenes: [...scenes.keys()], drawing, particles,
      lens: n ? n.gon : 0, constellation: con, shadow: { dx: sShadow.dx, dy: sShadow.dy },
      gust: y ? Math.max(0, 1 - (y.t - y.gustT) / 1.2) : 0,
      lamp: o ? o.lamp : true,
      pointer: { x: pointer.x, y: pointer.y },
    };
  }

  return { init, sync, bindStage, stats, drop, recache: () => { navRects = null; }, flareMonth, gust, setLamp, ink: inkDrop, stamp };
})();