// ============================================================
// Violet phone app — "Your PC": see and control your computer
//
// Gestures on the picture:
//   tap = click · tap twice = double-click · press and hold = right-click
//   two fingers up/down = scroll
//   Drag mode: one finger drags (move windows, select text)
//   Zoomed in (2×/3×): one finger pans the picture in Tap mode
// Frames are fetched one after another as fast as your connection allows.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  const wrap = $('scr-wrap'), img = $('scr-img'), statusEl = $('scr-status'), msg = $('scr-msg');
  let open = false, mode = 'tap', zoom = 1, display = 0, displays = [], canControl = false;
  let loopId = 0, lastUrl = null, frames = 0, fpsAt = Date.now(), errorStreak = 0;

  // ---------- Status / messages ----------
  function setStatus(t) { statusEl.textContent = t; }
  function showMsg(t) { msg.textContent = t || ''; msg.hidden = !t; }

  // ---------- Frames ----------
  async function frameLoop(id) {
    while (open && id === loopId) {
      if (document.hidden) { await sleep(500); continue; }
      const w = Math.min(2560, Math.round(wrap.clientWidth * (window.devicePixelRatio || 2) * zoom * 0.75));
      const q = zoom > 1 ? 70 : 55;
      try {
        const res = await app.api(`/api/screen?d=${display}&w=${w}&q=${q}`);
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw Object.assign(new Error(j.error || 'Couldn\'t get the screen.'), { status: res.status });
        }
        const blob = await res.blob();
        if (!open || id !== loopId) return;
        const url = URL.createObjectURL(blob);
        await new Promise((r) => { img.onload = img.onerror = r; img.src = url; });
        img.hidden = false;
        if (lastUrl) URL.revokeObjectURL(lastUrl);
        lastUrl = url;
        errorStreak = 0;
        showMsg('');
        frames++;
        if (Date.now() - fpsAt > 2000) {
          const fps = frames / ((Date.now() - fpsAt) / 1000);
          setStatus(`${canControl ? 'Live · control' : 'Live · see only'} · ${fps.toFixed(1)} fps`);
          frames = 0; fpsAt = Date.now();
        }
      } catch (err) {
        errorStreak++;
        if (err.status === 403) { showMsg(err.message); setStatus('Not allowed'); await sleep(3000); continue; }
        setStatus('Reconnecting…');
        if (errorStreak > 2) showMsg('Can\'t reach your PC. Is it on, with Violet running?');
        await sleep(Math.min(5000, 600 * errorStreak));
        continue;
      }
      await sleep(60); // tiny gap so the PC isn't pegged
    }
  }
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const haptic = (kind) => app.native({ haptic: kind });

  async function openScreen() {
    app.show('screen');
    open = true;
    app.native({ keepAwake: true });
    showMsg('');
    img.hidden = true; // no broken-image icon before the first picture arrives
    setStatus('Connecting…');
    try {
      const info = await (await app.api('/api/screen/info')).json();
      displays = info.displays || [];
      canControl = info.mode === 'control';
      $('scr-display').hidden = displays.length < 2;
      if (displays[display]) $('scr-display').textContent = displays[display].label;
      $('scr-bar').classList.toggle('view-only', !canControl);
      if (info.mode === 'off') showMsg('Screen sharing is off. On your PC, open Settings → Phone & calls and set "Phone can see this PC".');
    } catch { /* frame loop shows connection errors */ }
    loopId++;
    frameLoop(loopId);
  }

  function closeScreen() {
    open = false;
    app.native({ keepAwake: false });
    loopId++;
    $('scr-input').blur();
    app.show('chat');
  }

  // ---------- Sending actions ----------
  let actionChain = Promise.resolve();
  function act(a) {
    if (!canControl) { flash('See only: change it on your PC to control'); return; }
    // keep actions in order (a click must land before the typing after it)
    actionChain = actionChain.then(async () => {
      // Face ID once, then 10 minutes of control without asking again
      if (!(await app.confirmIdentity('Control your computer', { remember: 10 * 60000 }))) { flash('Not confirmed. Wait a moment, then tap to try again.'); return; }
      try {
        const res = await app.api('/api/input', { method: 'POST', json: { ...a, display } });
        if (!res.ok) { const j = await res.json().catch(() => ({})); flash(j.error || 'That didn\'t work.'); }
      } catch { flash('Can\'t reach your PC.'); }
    });
  }

  let flashTimer = null;
  function flash(t) {
    setStatus(t);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { frames = 0; fpsAt = Date.now() - 2001; }, 2500);
  }

  /** Touch point → 0..1 position on the PC's picture. */
  function pos(t) {
    const r = img.getBoundingClientRect();
    return { x: (t.clientX - r.left) / r.width, y: (t.clientY - r.top) / r.height, inside: t.clientX >= r.left && t.clientX <= r.right && t.clientY >= r.top && t.clientY <= r.bottom };
  }

  function ripple(t, cls = '') {
    const r = wrap.getBoundingClientRect();
    const d = document.createElement('span');
    d.className = 'scr-ripple ' + cls;
    d.style.left = `${t.clientX - r.left + wrap.scrollLeft}px`;
    d.style.top = `${t.clientY - r.top + wrap.scrollTop}px`;
    wrap.appendChild(d);
    setTimeout(() => d.remove(), 500);
  }

  // ---------- Trackpad mode: one finger moves a pointer, tap clicks ----------
  const pad = { x: 0.5, y: 0.5, lastSent: 0, timer: null };
  const cursorEl = $('scr-cursor');
  function drawCursor() {
    cursorEl.hidden = mode !== 'pad';
    if (mode !== 'pad') return;
    // position relative to the scrolled picture
    cursorEl.style.left = `${img.offsetLeft + pad.x * img.clientWidth}px`;
    cursorEl.style.top = `${img.offsetTop + pad.y * img.clientHeight}px`;
  }
  function padMove() {
    drawCursor();
    // send at most ~15 moves a second, always ending on the latest spot
    const now = Date.now();
    clearTimeout(pad.timer);
    if (now - pad.lastSent > 66) { pad.lastSent = now; act({ type: 'move', x: pad.x, y: pad.y }); }
    else pad.timer = setTimeout(() => { pad.lastSent = Date.now(); act({ type: 'move', x: pad.x, y: pad.y }); }, 70);
  }
  window.addEventListener('resize', drawCursor);

  // ---------- Gestures ----------
  let g = null; // current gesture
  img.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      const t = e.touches[0];
      g = { kind: 'one', sx: t.clientX, sy: t.clientY, start: pos(t), t0: Date.now(), moved: false, held: false, last: t };
      g.holdTimer = setTimeout(() => {
        if (!g || g.moved) return;
        g.held = true;
        haptic('medium');
        if (mode === 'pad') { act({ type: 'click', x: pad.x, y: pad.y, button: 'right' }); return; }
        ripple(g.last, 'right');
        act({ type: 'click', x: g.start.x, y: g.start.y, button: 'right' });
      }, 550);
      if (mode === 'drag' || mode === 'pad' || zoom === 1) e.preventDefault();
    } else if (e.touches.length === 2) {
      if (g && g.holdTimer) clearTimeout(g.holdTimer);
      const [a, b] = e.touches;
      g = { kind: 'two', y: (a.clientY + b.clientY) / 2, acc: 0, mid: pos({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }) };
      e.preventDefault();
    }
  }, { passive: false });

  img.addEventListener('touchmove', (e) => {
    if (!g) return;
    if (mode === 'pad' && g.kind === 'one' && e.touches.length === 1) {
      // Trackpad: move the pointer by how far the finger moved (a bit faster than 1:1)
      e.preventDefault();
      const t = e.touches[0];
      const dx = t.clientX - g.last.clientX, dy = t.clientY - g.last.clientY;
      g.last = t;
      if (Math.hypot(t.clientX - g.sx, t.clientY - g.sy) > 8) { g.moved = true; clearTimeout(g.holdTimer); }
      const w = img.clientWidth || 1, h = img.clientHeight || 1;
      pad.x = Math.min(1, Math.max(0, pad.x + (dx * 1.6) / w));
      pad.y = Math.min(1, Math.max(0, pad.y + (dy * 1.6) / h));
      padMove();
      return;
    }
    if (g.kind === 'one' && e.touches.length === 1) {
      const t = e.touches[0];
      g.last = t;
      if (Math.hypot(t.clientX - g.sx, t.clientY - g.sy) > 10) { g.moved = true; clearTimeout(g.holdTimer); }
      if (mode === 'drag' || zoom === 1) e.preventDefault(); // otherwise: native pan while zoomed
    } else if (g.kind === 'two' && e.touches.length === 2) {
      e.preventDefault();
      const [a, b] = e.touches;
      const y = (a.clientY + b.clientY) / 2;
      g.acc += y - g.y; g.y = y;
      // ~36 px of finger movement = one wheel notch; fingers up = page scrolls down (like a phone)
      while (Math.abs(g.acc) >= 36) {
        const dir = g.acc > 0 ? 1 : -1;
        g.acc -= dir * 36;
        act({ type: 'scroll', x: mode === 'pad' ? pad.x : g.mid.x, y: mode === 'pad' ? pad.y : g.mid.y, amount: dir });
      }
    }
  }, { passive: false });

  img.addEventListener('touchend', (e) => {
    if (!g) return;
    if (g.kind === 'one') {
      clearTimeout(g.holdTimer);
      const t = e.changedTouches[0];
      if (g.held) { /* right-click already sent */ }
      else if (!g.moved && Date.now() - g.t0 < 550) {
        haptic('light');
        if (mode === 'pad') { act({ type: 'click', x: pad.x, y: pad.y }); cursorEl.classList.add('tap'); setTimeout(() => cursorEl.classList.remove('tap'), 180); }
        else { ripple(t); act({ type: 'click', x: g.start.x, y: g.start.y }); }
      } else if (g.moved && mode === 'drag') {
        const end = pos(t);
        act({ type: 'drag', x: g.start.x, y: g.start.y, toX: Math.min(1, Math.max(0, end.x)), toY: Math.min(1, Math.max(0, end.y)) });
      }
    }
    if (e.touches.length === 0) g = null;
  });
  img.addEventListener('touchcancel', () => { if (g && g.holdTimer) clearTimeout(g.holdTimer); g = null; });
  img.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------- Toolbar ----------
  $('btn-screen').addEventListener('click', openScreen);
  $('scr-back').addEventListener('click', closeScreen);

  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    document.querySelectorAll('.seg button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    flash(mode === 'drag' ? 'Drag mode: one finger drags' : mode === 'pad' ? 'Trackpad: slide to move, tap to click, hold to right-click' : 'Tap mode: tap to click');
    drawCursor();
  }));

  $('scr-zoom').addEventListener('click', () => {
    // keep the same spot centred when zooming
    const cx = (wrap.scrollLeft + wrap.clientWidth / 2) / (img.clientWidth || 1);
    const cy = (wrap.scrollTop + wrap.clientHeight / 2) / (img.clientHeight || 1);
    zoom = zoom >= 3 ? 1 : zoom + 1;
    $('scr-zoom').textContent = `${zoom}×`;
    img.style.width = `${zoom * 100}%`;
    wrap.classList.toggle('zoomed', zoom > 1);
    requestAnimationFrame(() => {
      wrap.scrollLeft = cx * img.clientWidth - wrap.clientWidth / 2;
      wrap.scrollTop = cy * img.clientHeight - wrap.clientHeight / 2;
    });
  });

  $('scr-display').addEventListener('click', () => {
    if (displays.length < 2) return;
    display = (display + 1) % displays.length;
    $('scr-display').textContent = displays[display].label;
  });

  $('scr-keys-btn').addEventListener('click', () => {
    const k = $('scr-keys');
    k.hidden = !k.hidden;
    $('scr-keys-btn').classList.toggle('on', !k.hidden);
  });
  $('scr-keys').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-key]');
    if (b) { haptic('light'); act({ type: 'key', keys: b.dataset.key }); }
  });

  // ---------- Phone keyboard → PC ----------
  const input = $('scr-input');
  $('scr-kb').addEventListener('click', () => {
    if (document.activeElement === input) { input.blur(); return; }
    input.value = '';
    input.focus();
  });
  input.addEventListener('focus', () => $('scr-kb').classList.add('on'));
  input.addEventListener('blur', () => $('scr-kb').classList.remove('on'));
  // Letters are batched for a moment so fast typing becomes one request
  let pending = '', typeTimer = null;
  function flushTyping() { if (pending) { act({ type: 'type', text: pending }); pending = ''; } }
  input.addEventListener('beforeinput', (e) => {
    const k = e.inputType;
    if (k === 'insertText' || k === 'insertReplacementText' || k === 'insertFromPaste') {
      const text = e.data || (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
      if (text) { pending += text; clearTimeout(typeTimer); typeTimer = setTimeout(flushTyping, 120); }
    } else if (k === 'deleteContentBackward') { flushTyping(); act({ type: 'key', keys: 'backspace' }); }
    else if (k === 'insertLineBreak' || k === 'insertParagraph') { flushTyping(); act({ type: 'key', keys: 'enter' }); }
    else return; // let anything else through
    e.preventDefault();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); flushTyping(); act({ type: 'key', keys: 'enter' }); }
  });

  // Coming back to the app: pick the stream up again
  document.addEventListener('visibilitychange', () => { if (!document.hidden && open) { frames = 0; fpsAt = Date.now(); } });
})();
