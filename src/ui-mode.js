// ============================================================
// Violet "whole new interface" mode (computer app)
// A design's "ui" (made by the AI, see design-guide.js) runs in ui-host.html,
// a locked iframe under Violet's title bar. This file is the other end of
// its `violet` bridge: it answers calls and forwards replies and state.
// Classic interface: the design's Classic button, or Ctrl+Shift+0.
// ============================================================
(function () {
  const appEl = document.getElementById('app');
  let frame = null, ui = null, hiddenForSession = false, pill = null;
  let replyText = '', waitingSend = null, lastState = '', stateTimer = 0, msgObs = null;

  const strip = (t) => String(t || '').replace(/<(violet_\w+|remember|forget)\b[\s\S]*?(<\/\1>|$)/g, '').trim();

  function place() {
    if (!frame) return;
    const tb = document.querySelector('.titlebar');
    const top = tb ? Math.round(tb.getBoundingClientRect().bottom) : 0;
    frame.style.top = top + 'px';
    frame.style.height = Math.max(0, window.innerHeight - top) + 'px';   // iframes don't stretch by themselves
  }

  function stateNow() {
    const c = appEl.classList;
    const mic = document.getElementById('btn-mic');
    return {
      state: c.contains('listening') ? 'listening' : c.contains('speaking') ? 'speaking' : (c.contains('busy') || c.contains('transcribing')) ? 'thinking' : 'idle',
      level: mic ? parseFloat(mic.style.getPropertyValue('--level')) || 0 : 0
    };
  }
  const send = (m) => { if (frame && frame.contentWindow) frame.contentWindow.postMessage(m, '*'); };
  const event = (name, data) => send({ violetUi: 'event', name, data });

  function history() {
    return [...document.querySelectorAll('#messages .msg')].slice(-40).map(m => ({
      role: m.classList.contains('user') ? 'user' : 'assistant',
      text: ((m.querySelector('.msg-text') || m).textContent || '').trim()
    })).filter(m => m.text);
  }

  async function handle(op, args) {
    switch (op) {
      case 'send': {
        const text = String((args && args.text) || '').trim();
        if (!text) throw new Error('Nothing to send.');
        if (typeof busy !== 'undefined' && busy) throw new Error('Violet is still answering.');
        replyText = '';
        const p = new Promise((resolve, reject) => { waitingSend = { resolve, reject }; });
        sendMessage(text);
        return p;
      }
      case 'stop': window.violet.chat.stop(); return true;
      case 'talk': { const b = document.getElementById('btn-mic'); if (b) b.click(); return true; }
      case 'history': return history();
      case 'stats': return window.violet.system.stats();
      case 'computers': return (await window.violet.system.computers()).map(c => ({ name: c.name, os: c.os, online: !!c.online, version: c.version || '' }));
      case 'widgets': return ((await window.violet.dashboard.list()) || []).map(w => ({ id: w.id, type: w.type, title: w.title, items: w.items, text: w.text, url: w.url, endsAt: w.endsAt }));
      case 'newChat': { const b = document.getElementById('btn-new'); if (b) b.click(); return true; }
      case 'settings': classic(); const s = document.getElementById('nav-settings'); if (s) s.click(); return true;
      case 'classic': classic(); return true;
      default: throw new Error('Unknown request: ' + op);
    }
  }

  // Replies from Violet → the design
  window.violet.chat.onEvent((ev) => {
    if (!frame) return;
    if (ev.type === 'delta') { replyText += ev.text; event('delta', { text: strip(replyText) }); }
    else if (ev.type === 'error') { replyText += (replyText ? '\n\n' : '') + ev.text; }
    else if (ev.type === 'done') {
      const text = strip(replyText);
      event('done', { text, error: null });
      event('message', { role: 'assistant', text });
      if (waitingSend) { waitingSend.resolve(text); waitingSend = null; }
      replyText = '';
    }
  });

  window.addEventListener('message', async (e) => {
    if (!frame || e.source !== frame.contentWindow) return;
    const m = e.data || {};
    if (m.violetUi === 'hello') {
      const cs = getComputedStyle(document.documentElement);
      send({ violetUi: 'load', html: ui.html, css: ui.css, js: ui.js, info: {
        platform: 'desktop', name: (typeof settings !== 'undefined' && settings.assistantName) || 'Violet',
        accent: cs.getPropertyValue('--accent').trim(), accent2: cs.getPropertyValue('--accent-2').trim(), ...stateNow() } });
    } else if (m.violetUi === 'call') {
      try { send({ violetUi: 'reply', id: m.id, value: await handle(m.op, m.args) }); }
      catch (err) { send({ violetUi: 'reply', id: m.id, error: err.message }); }
    } else if (m.violetUi === 'escape') {
      classic();
      if (typeof toast === 'function') toast('Classic interface. Press Ctrl+Shift+0 again to go back to the default look.', 4500);
    }
  });

  function show(newUi) {
    hide();
    ui = newUi;
    hiddenForSession = false;
    frame = document.createElement('iframe');
    frame.className = 'custom-ui';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');   // no same-origin: it can't reach Violet directly
    frame.setAttribute('title', 'Custom interface');
    frame.src = 'ui-host.html';
    document.body.append(frame);
    document.body.classList.add('custom-ui-on');
    place();
    window.addEventListener('resize', place);
    stateTimer = setInterval(() => { const s = stateNow(); const k = s.state + Math.round(s.level * 20); if (k !== lastState) { lastState = k; event('state', s); } }, 150);
    // New user messages (typed or spoken in the classic box) → the design
    const box = document.getElementById('messages');
    msgObs = new MutationObserver((list) => {
      for (const r of list) for (const n of r.addedNodes) {
        if (n.nodeType === 1 && n.classList.contains('msg') && n.classList.contains('user')) {
          event('message', { role: 'user', text: ((n.querySelector('.msg-text') || n).textContent || '').trim() });
        }
      }
    });
    if (box) msgObs.observe(box, { childList: true });
    if (pill) pill.hidden = true;
  }

  function hide() {
    if (frame) frame.remove();
    frame = null;
    clearInterval(stateTimer);
    if (msgObs) msgObs.disconnect();
    window.removeEventListener('resize', place);
    document.body.classList.remove('custom-ui-on');
    if (waitingSend) { waitingSend.reject(new Error('Interface closed')); waitingSend = null; }
  }

  // Classic for now; a small pill brings the design back
  function classic() {
    if (!frame) return;
    const keep = ui;
    hide();
    ui = keep;
    hiddenForSession = true;
    if (!pill) {
      pill = document.createElement('button');
      pill.className = 'custom-ui-pill';
      pill.textContent = 'Back to my design';
      pill.addEventListener('click', () => { if (ui) show(ui); });
      document.body.append(pill);
    }
    pill.hidden = false;
  }

  // Called by applyTheme for every theme change (and once at start)
  window.applyUiDesign = function (newUi) {
    if (pill) pill.hidden = true;
    if (!newUi || (!newUi.html && !newUi.js)) { hide(); ui = null; return; }
    if (frame && ui && ui.html === newUi.html && ui.js === newUi.js && ui.css === newUi.css) return;
    show(newUi);
  };
  if (window.__currentThemeUi) window.applyUiDesign(window.__currentThemeUi);
})();
