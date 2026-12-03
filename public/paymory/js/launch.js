// Paymory · 上线能力：设置与提示、首跑引导、新建档案、导出/导入/清空、存储与安装提醒
// 原则：数据只在本机；导出是用户主动行为；所有"删除"都要二次确认。
window.PM = window.PM || {};
PM.launch = (function () {
  const S = PM.store;
  const U = PM.ui;
  const M = PM.motion;
  const doc = document;
  let ctx = null;
  const meta = () => (PM.meta = PM.meta || {});
  const setMeta = (k, v) => { meta()[k] = v; if (PM.db && PM.db.available) PM.db.setMeta(k, v).catch(() => {}); };

  /* ---------- 通用对话框：走 M.modal，焦点与背景隔离都由它管 ---------- */
  function dialog(html, onMount) {
    const el = doc.createElement('div');
    el.className = 'dlg';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.tabIndex = -1;
    el.innerHTML = `<div class="dlg__box">${html}</div>`;
    ctx.screen.appendChild(el);
    const close = () => { el.remove(); M.modal.close(el); };
    el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-dlg-close]')) close(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    M.modal.open(el, { focus: el });
    if (onMount) onMount(el, close);
    return close;
  }
  const esc = (s) => U.esc(s);

  /* ---------- 首跑引导：三步说完两层模型，然后请你建第一个档案 ---------- */
  function onboard() {
    dialog(`<button class="dlg__x" data-dlg-close aria-label="关闭">${U.icon('x')}</button>
      <p class="dlg__k">第一次来</p>
      <h2 class="dlg__h">记的不是账，是日子</h2>
      <ol class="dlg__steps">
        <li><b>档案</b>是你生活里的一个主体：常去的店、宠物、一把琴、一段订阅、一个人。</li>
        <li><b>记忆</b>是发生的一次事：花了多少（可以不花）、做了什么、想说的话。</li>
        <li>记忆挂到档案上，陪伴天数、累计金额和回望都会自己长出来。</li>
      </ol>
      <p class="dlg__note">数据只存在这台设备上，不上传。记得偶尔在扉页导出一份备份。</p>
      <div class="dlg__row"><button class="btn-primary" data-dlg-go>建第一个档案</button><button class="dlg__ghost" data-dlg-close>先看看演示</button></div>`,
    (el, close) => {
      el.querySelector('[data-dlg-go]').addEventListener('click', () => { close(); newArchive(); });
    });
    setMeta('onboarded', 1);
  }

  /* ---------- 新建档案 ---------- */
  function newArchive() {
    dialog(`<button class="dlg__x" data-dlg-close aria-label="关闭">${U.icon('x')}</button>
      <p class="dlg__k">新档案</p>
      <h2 class="dlg__h">它是谁，或者是什么</h2>
      <label class="dlg__f"><span>名字</span><input data-a-name maxlength="24" placeholder="比如 楼下那家面馆"></label>
      <label class="dlg__f"><span>类型</span><input data-a-kind maxlength="12" placeholder="比如 食堂 / 宠物 / 订阅"></label>
      <label class="dlg__f"><span>从哪天开始</span><input data-a-since type="date"></label>
      <label class="dlg__f"><span>封面照片（可不填）</span><input data-a-photo type="file" accept="image/*"></label>
      <p class="dlg__err" data-a-err hidden>名字要写一个</p>
      <div class="dlg__row"><button class="btn-primary" data-a-save>建好</button><button class="dlg__ghost" data-dlg-close>算了</button></div>`,
    (el, close) => {
      const since = el.querySelector('[data-a-since]');
      since.value = S.today.toISOString().slice(0, 10);
      el.querySelector('[data-a-save]').addEventListener('click', async () => {
        const name = el.querySelector('[data-a-name]').value.trim();
        if (!name) { el.querySelector('[data-a-err]').hidden = false; return; }
        const file = el.querySelector('[data-a-photo]').files[0];
        const a = S.addArchive({
          name, kind: el.querySelector('[data-a-kind]').value.trim() || '陪伴',
          since: since.value ? new Date(since.value + 'T10:00:00') : new Date(S.today),
          img: file ? await toDataURL(file) : '',
        });
        close();
        ctx.refresh();
        M.hap([15, 40, 25]);
        M.toast(`「${a.name}」建好了，去贴第一张`);
      });
    });
  }
  function toDataURL(file) {
    return new Promise((ok) => {
      const r = new FileReader();
      r.onload = () => {
        const im = new Image();
        im.onload = () => {
          const k = Math.min(1, 1400 / Math.max(im.width, im.height));
          const c = doc.createElement('canvas');
          c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
          c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
          ok(c.toDataURL('image/jpeg', .82));
        };
        im.onerror = () => ok('');
        im.src = r.result;
      };
      r.onerror = () => ok('');
      r.readAsDataURL(file);
    });
  }

  /* ---------- 导出 / 导入 / 清空 ---------- */
  function exportBook() {
    const data = S.exportAll();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = doc.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `paymory-${S.today.toISOString().slice(0, 10)}.json`;
    doc.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    M.toast(`已导出 ${data.memories.length} 条记忆、${data.archives.length} 个档案`);
  }
  function importBook() {
    const input = doc.createElement('input');
    input.type = 'file'; input.accept = 'application/json,.json';
    input.addEventListener('change', () => {
      const f = input.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        let data = null;
        try { data = JSON.parse(r.result); } catch (e) { M.toast('这个文件不是 JSON'); return; }
        const res = S.importAll(data);
        if (!res.ok) { M.toast(res.error); return; }
        ctx.refresh();
        M.hap([15, 40, 25]);
        M.toast(`恢复了 ${res.count} 条记忆、${res.archives} 个档案`);
      };
      r.readAsText(f);
    });
    input.click();
  }
  function clearBook() {
    dialog(`<p class="dlg__k">清空本子</p><h2 class="dlg__h">确定要清空吗</h2>
      <p class="dlg__note">这台设备上的全部记忆与档案都会删掉，<b>删掉就找不回来</b>。先导出一份备份更稳妥。</p>
      <div class="dlg__row"><button class="dlg__danger" data-clear>清空</button><button class="dlg__ghost" data-dlg-close>算了</button></div>`,
    (el, close) => {
      el.querySelector('[data-clear]').addEventListener('click', () => {
        S.clearAll();
        close();
        ctx.refresh();
        M.toast('本子清空了');
      });
    });
  }

  /* ---------- 存储与安装提醒 ---------- */
  function storageNotice() {
    if (PM.state.storage === 'db') return;
    dialog(`<p class="dlg__k">存不了数据</p><h2 class="dlg__h">这台设备现在存不住你的本子</h2>
      <p class="dlg__note">浏览器没有给我们持久存储的权限（常见于隐私模式）。你写的记忆关掉页面就没了。<br>可以换普通模式打开，或者先导出一份备份。</p>
      <div class="dlg__row"><button class="dlg__ghost" data-dlg-close>知道了</button></div>`);
  }
  function iosNotice() {
    const ua = navigator.userAgent;
    const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    if (!iOS || standalone || meta().iosNotice) return;
    setMeta('iosNotice', 1);
    dialog(`<p class="dlg__k">iOS 提醒</p><h2 class="dlg__h">把本子加到主屏幕</h2>
      <p class="dlg__note">Safari 会在你 7 天没打开时清掉网站数据。加到主屏幕（分享 → 添加到主屏幕）就不会被清，图标也像一个真正的 App。</p>
      <div class="dlg__row"><button class="dlg__ghost" data-dlg-close>知道了</button></div>`);
  }
  let installEvent = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; doc.documentElement.classList.add('can-install'); });
  function install() {
    if (installEvent) { installEvent.prompt(); installEvent = null; return; }
    dialog(`<p class="dlg__k">安装</p><h2 class="dlg__h">把本子放到桌面</h2>
      <p class="dlg__note">iPhone / iPad：Safari 分享按钮 → 添加到主屏幕。<br>安卓 Chrome：菜单 → 添加到主屏幕 / 安装应用。<br>桌面 Chrome / Edge：地址栏右侧的安装图标。</p>
      <div class="dlg__row"><button class="dlg__ghost" data-dlg-close>知道了</button></div>`);
  }

  function act(name) {
    if (name === 'export') exportBook();
    else if (name === 'import') importBook();
    else if (name === 'clear') clearBook();
    else if (name === 'new-archive') newArchive();
    else if (name === 'onboard') onboard();
    else if (name === 'install') install();
    else if (name === 'report') {
      const on = !meta().report;
      setMeta('report', on ? 1 : 0);
      if (PM.report) PM.report.setEnabled(on);
      M.toast(on ? '已开启匿名错误上报' : '已关闭错误上报');
      ctx.refresh();
    }
  }

  function init(c) {
    ctx = c;
    if (PM.report) PM.report.setEnabled(!!meta().report);
    // 自动化测试（Playwright/WebDriver）不自动弹引导与提醒：它们会把背景置为 inert，挡住点击
    if (navigator.webdriver || window.__PM_SKIP_ONBOARD) return;
    // 首跑：先说清楚模型，再提醒存储；不要一次弹三个
    setTimeout(() => {
      if (PM.state.storage !== 'db') storageNotice();
      else if (!meta().onboarded) onboard();
      else iosNotice();
    }, 900);
  }
  return { init, act, dialog, newArchive, onboard, exportBook, importBook, clearBook, install, setMeta };
})();

/* ---------- 匿名错误上报（并入本文件，少一个请求） ---------- */
PM.report = (function () {
  let enabled = false;
  let endpoint = '';
  const isIPv4 = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
  const blocked = (host) => {
    const h = host.toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return true;
    if (!isIPv4(h)) return false;
    const p = h.split('.').map(Number);
    if (p.some((n) => n > 255)) return true;
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;             // 链路本地与云元数据地址
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;  // 运营商级 NAT
    if (p[0] >= 224) return true;                                 // 组播与保留
    return false;
  };
  function safeEndpoint(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (blocked(u.hostname)) return null;
      return u.href;
    } catch (e) { return null; }
  }
  function send(err) {
    if (!enabled || !endpoint) return;
    const url = safeEndpoint(endpoint);
    if (!url) return;
    const payload = {
      app: 'paymory', t: new Date().toISOString(),
      msg: String((err && err.message) || err || '').slice(0, 300),
      stack: String((err && err.stack) || '').slice(0, 600),
      path: location.pathname, ua: navigator.userAgent.slice(0, 120),
    };
    try { fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), keepalive: true, credentials: 'omit' }).catch(() => {}); } catch (e) { /* 上报失败不影响本子 */ }
  }
  function setEnabled(on) {
    enabled = !!on;
    endpoint = (PM.meta && PM.meta.reportEndpoint) || '';
    if (!enabled) return;
    if (!window.__pmReportWired) {
      window.__pmReportWired = true;
      addEventListener('error', (e) => send(e.error || e.message));
      addEventListener('unhandledrejection', (e) => send(e.reason));
    }
  }
  return { setEnabled, send, safeEndpoint, blocked };
})();
