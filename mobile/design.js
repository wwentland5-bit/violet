// ============================================================
// Violet phone app: designs (restyle, new layout, whole new interface)
// The computer's AI makes them (see design-guide.js on the computer);
// the phone's active design is stored on the computer, so every phone
// paired with it (iPhone app, Android app, browser) gets the same look.
// Whole new interface: runs in ui-host.html (locked box) with the
// `violet` bridge answered here.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('pd-make')) return;

  // The preview bar and pill must sit above a custom interface: keep them at the top of <body>
  document.body.append($('pd-preview'), $('pd-pill'));

  let active = null;          // saved design { id, name, colors, phone }
  let preview = null, timer = 0, left = 0, sceneFrame = null, uiFrame = null, ui = null, uiHidden = false, stateT = 0, lastState = '';
  const VARS = { bg: '--bg', surface: '--surface', surface2: '--surface-2', text: '--text', muted: '--muted', accent: '--accent', accent2: '--accent-2', border: '--border' };
  const status = (t, err) => { $('pd-status').textContent = t || ''; $('pd-status').classList.toggle('err', !!err); };
  const call = async (path, json) => {
    const res = await app.api(path, json ? { method: 'POST', json } : {});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || (res.status === 404 ? 'Update Violet on the computer to use designs.' : 'That didn\'t work.'));
    return data;
  };

  // ---------- Applying a design ----------
  let cssEl = document.getElementById('pd-css');
  if (!cssEl) { cssEl = document.createElement('style'); cssEl.id = 'pd-css'; document.head.append(cssEl); }

  function apply(design) {
    const p = (design && design.phone) || null;
    const colors = Object.assign({}, design ? design.colors : {}, p && p.colors);
    for (const [k, v] of Object.entries(VARS)) {
      if (design && typeof colors[k] === 'string') document.body.style.setProperty(v, colors[k]);
      else document.body.style.removeProperty(v);
    }
    cssEl.textContent = (p && p.css) || '';
    document.body.classList.toggle('pd-on', !!design);
    scene(p && p.scene);
    setUi(p && p.ui);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && design && colors.bg) meta.content = colors.bg.startsWith('#') ? colors.bg : meta.content;
  }

  function scene(code) {
    if (sceneFrame) { sceneFrame.remove(); sceneFrame = null; }
    if (!code) return;
    const f = document.createElement('iframe');
    f.className = 'pd-scene'; f.setAttribute('sandbox', 'allow-scripts'); f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.src = 'scene.html';
    f.addEventListener('load', () => {
      const cs = getComputedStyle(document.body);
      f.contentWindow.postMessage({ violet: { accent: cs.getPropertyValue('--accent').trim(), accent2: cs.getPropertyValue('--accent-2').trim() } }, '*');
      f.contentWindow.postMessage({ type: 'code', code }, '*');
    });
    document.body.prepend(f);
    sceneFrame = f;
  }

  // ---------- Whole new interface ----------
  const post = (m) => { if (uiFrame && uiFrame.contentWindow) uiFrame.contentWindow.postMessage(m, '*'); };
  const event = (name, data) => post({ violetUi: 'event', name, data });
  function setUi(newUi) {
    if (uiFrame) { uiFrame.remove(); uiFrame = null; clearInterval(stateT); }
    $('pd-pill').hidden = true;
    ui = newUi && (newUi.html || newUi.js) ? newUi : null;
    uiHidden = false;
    if (ui) showUi();
  }
  function showUi() {
    if (!ui) return;
    uiFrame = document.createElement('iframe');
    uiFrame.className = 'pd-ui'; uiFrame.setAttribute('sandbox', 'allow-scripts allow-forms'); uiFrame.title = 'Custom interface';
    uiFrame.src = 'ui-host.html';
    document.body.append(uiFrame);
    $('pd-pill').hidden = true;
    stateT = setInterval(() => {
      const s = app.liveState(); const k = s.state + Math.round((s.level || 0) * 20);
      if (k !== lastState) { lastState = k; event('state', { state: s.state, level: s.level || 0 }); }
    }, 150);
  }
  function classic() {
    if (!uiFrame) return;
    uiFrame.remove(); uiFrame = null; clearInterval(stateT);
    uiHidden = true;
    $('pd-pill').hidden = false;
  }
  $('pd-pill').addEventListener('click', () => { uiHidden = false; showUi(); });

  app.onReply((ev) => {
    if (!uiFrame) return;
    if (ev.type === 'delta') event('delta', { text: ev.text });
    else if (ev.type === 'done') { event('done', { text: ev.text, error: ev.error || null }); if (ev.text) event('message', { role: 'assistant', text: ev.text }); }
    else if (ev.type === 'user') event('message', { role: 'user', text: ev.text });
  });

  async function handle(op, args) {
    switch (op) {
      case 'send': {
        if (app.isBusy()) throw new Error('Violet is still answering.');
        const text = String((args && args.text) || '').trim();
        if (!text) throw new Error('Nothing to send.');
        const answer = await app.sendText(text);
        if (answer == null) throw new Error('Couldn\'t reach your computer.');
        return answer;
      }
      case 'talk': app.toggleTalk(); return true;
      case 'stop': return true;
      case 'history': return [...document.querySelectorAll('#messages .msg.user, #messages .msg.assistant')].slice(-40)
        .map(m => ({ role: m.classList.contains('user') ? 'user' : 'assistant', text: m.textContent.trim() })).filter(m => m.text);
      case 'stats': return call('/api/stats');
      case 'computers': { const d = await call('/api/peers'); return (d.peers || []).map(c => ({ name: c.name, os: c.os, online: c.online !== false, version: c.version || '' })); }
      case 'widgets': return [];
      case 'newChat': return true;
      case 'settings': classic(); $('btn-personalize').click(); return true;
      case 'classic': classic(); return true;
      default: throw new Error('Unknown request: ' + op);
    }
  }
  window.addEventListener('message', async (e) => {
    if (!uiFrame || e.source !== uiFrame.contentWindow) return;
    const m = e.data || {};
    if (m.violetUi === 'hello') {
      const cs = getComputedStyle(document.body);
      post({ violetUi: 'load', html: ui.html, css: ui.css, js: ui.js, info: { platform: 'phone', name: 'Violet', accent: cs.getPropertyValue('--accent').trim(), accent2: cs.getPropertyValue('--accent-2').trim(), state: 'idle', level: 0 } });
    } else if (m.violetUi === 'call') {
      try { post({ violetUi: 'reply', id: m.id, value: await handle(m.op, m.args) }); }
      catch (err) { post({ violetUi: 'reply', id: m.id, error: err.message }); }
    } else if (m.violetUi === 'escape') classic();
  });

  // ---------- Load the saved design when the chat connects ----------
  async function loadSaved() {
    try { const d = await call('/api/design/current'); active = d.design || null; }
    catch { active = null; }
    if (!preview) apply(active);
    $('pd-reset').hidden = !active;
  }
  window.addEventListener('violet:hello', loadSaved);
  if (window.__violetHello) loadSaved();   // connected before this script loaded

  // ---------- Studio ----------
  let lastAsk = null;
  async function make(refine) {
    const desc = $('pd-desc').value.trim();
    if (!desc) { status(refine ? 'Say what to change, like "bigger buttons".' : 'Describe the look you want first.', true); return; }
    const scope = $('pd-scope').value;
    lastAsk = { desc, refine, scope };
    ['pd-make', 'pd-tweak'].forEach(id => { $(id).disabled = true; });
    const t0 = Date.now();
    const tick = setInterval(() => status(`Your computer is designing it… ${Math.round((Date.now() - t0) / 1000)} s (usually ${scope === 'interface' ? '1 to 3 min' : '20 to 60 s'})`), 500);
    try {
      const d = await call('/api/design/make', { description: desc, refine, scope });
      status('');
      show(d.design);
    } catch (err) { status(err.message, true); }
    finally { clearInterval(tick); ['pd-make', 'pd-tweak'].forEach(id => { $(id).disabled = false; }); }
  }
  function show(design) {
    preview = design;
    apply(design);
    $('pd-p-name').textContent = design.name;
    $('pd-preview').hidden = false;
    document.querySelector('.sheet-backdrop') && document.querySelector('.sheet-backdrop').click();
    const sheet = $('pz'); if (sheet && !sheet.hidden) { const close = sheet.querySelector('[data-close], .sheet-close'); if (close) close.click(); }
    left = 30; clearInterval(timer);
    const count = () => { $('pd-p-count').textContent = `· undoes in ${left} s`; };
    count();
    timer = setInterval(() => { if (--left <= 0) undo(); else count(); }, 1000);
    app.native({ haptic: 'success' });
  }
  function endPreview() { clearInterval(timer); $('pd-preview').hidden = true; preview = null; }
  function undo() { if (!preview) return; endPreview(); apply(active); }
  async function keep() {
    if (!preview) return;
    const d = preview; endPreview();
    try {
      const r = await call('/api/design/save', { design: d });
      active = { id: r.id, name: d.name, colors: d.colors, phone: d.phone };
      $('pd-reset').hidden = false;
      app.native({ haptic: 'success' });
    } catch (err) { apply(active); status('Couldn\'t save it: ' + err.message, true); }
  }
  $('pd-make').addEventListener('click', () => make(false));
  $('pd-tweak').addEventListener('click', () => make(true));
  $('pd-keep').addEventListener('click', keep);
  $('pd-undo').addEventListener('click', undo);
  $('pd-reset').addEventListener('click', async () => {
    if (!confirm('Go back to the normal phone look?')) return;
    try { await call('/api/design/reset', {}); active = null; apply(null); $('pd-reset').hidden = true; status('Back to the normal look.'); }
    catch (err) { status(err.message, true); }
  });
  $('pd-copy').addEventListener('click', async () => {
    try {
      const d = await call('/api/design/guide', { description: $('pd-desc').value.trim(), scope: $('pd-scope').value });
      await navigator.clipboard.writeText(d.text);
      status('Copied. Paste it into any AI, then use "Paste a design".');
    } catch (err) { status(err.message, true); }
  });
  $('pd-paste').addEventListener('click', () => { $('pd-pastebox').hidden = false; $('pd-paste-go').hidden = false; $('pd-pastebox').focus(); });
  $('pd-paste-go').addEventListener('click', async () => {
    try {
      const d = await call('/api/design/parse', { text: $('pd-pastebox').value });
      if (!d.design.phone) d.design.phone = { colors: d.design.colors, css: '', ui: d.design.ui };   // a computer design: use its colors and interface
      $('pd-pastebox').hidden = true; $('pd-paste-go').hidden = true; $('pd-pastebox').value = '';
      show(d.design);
    } catch (err) { status(err.message, true); }
  });

  window.VioletDesign = { apply, classic };
})();
