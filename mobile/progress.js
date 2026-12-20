// ============================================================
// Violet phone app — task progress
// A bar under Violet's reply while it works, with or without words
// ("Searching the web… · step 2 of 4 · 0:12"), a Stop button, and the
// numbers handed to the iPhone app for its widgets.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app) return;
  const KEY = 'violet.progressMode';
  let mode = 'words';
  try { mode = localStorage.getItem(KEY) || 'words'; } catch { }
  const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  let lastNative = 0, lastPct = -1;

  // The iPhone app keeps the widgets up to date (only small, occasional updates)
  function toNative(p, force) {
    const now = Date.now();
    if (!force && now - lastNative < 4000 && Math.abs((p.percent || 0) - lastPct) < 15) return;
    lastNative = now; lastPct = p.percent || 0;
    app.native({ task: { active: !!p.active, title: p.title || '', label: p.label || '', percent: p.percent || 0, step: p.step || 0, of: p.of || 0, ok: p.ok !== false, words: mode !== 'bar' } });
  }

  function begin(bubble, title) {
    const box = document.createElement('div');
    box.className = 'task-prog' + (mode === 'bar' ? ' bar-only' : '');
    box.hidden = mode === 'off';
    box.innerHTML = '<div class="tp-bar" role="progressbar" aria-label="Violet\'s progress" aria-valuemin="0" aria-valuemax="100"><i></i></div>' +
      '<div class="tp-line"><span class="tp-label">Thinking…</span><span class="tp-meta"></span><button class="tp-stop" type="button">Stop</button></div>';
    bubble.insertAdjacentElement('afterend', box);
    const fill = box.querySelector('.tp-bar i'), bar = box.querySelector('.tp-bar');
    box.querySelector('.tp-stop').addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Stopping…';
      try { await app.api('/api/chat/stop', { method: 'POST', json: {} }); } catch { }
    });
    const started = Date.now();
    let pct = 2, shown = { percent: 2, label: 'Thinking…', title, active: true };
    toNative(shown, true);
    // Keep the clock moving between updates from the computer
    const tick = setInterval(() => { if (mode === 'words') render(); }, 1000);
    function render() {
      fill.style.width = pct + '%';
      bar.setAttribute('aria-valuenow', String(pct));
      if (mode !== 'words') return;
      box.querySelector('.tp-label').textContent = shown.label || 'Working…';
      const el = Math.round((Date.now() - started) / 1000);
      box.querySelector('.tp-meta').textContent = [shown.of ? `step ${shown.step} of ${shown.of}` : '', clock(el)].filter(Boolean).join(' · ');
    }
    render();
    return {
      update(p) {
        if (!p) return;
        shown = { ...shown, ...p, title: p.title || title };
        pct = Math.max(pct, Math.min(99, p.percent || 0));
        render();
        toNative(shown, false);
      },
      end(ok) {
        clearInterval(tick);
        pct = 100; shown = { ...shown, label: ok ? 'Done' : 'Stopped', of: 0 }; render();
        box.classList.add(ok ? 'done' : 'failed');
        toNative({ ...shown, active: false, percent: ok ? 100 : pct, ok }, true);
        setTimeout(() => box.remove(), ok ? 900 : 2500);
        if (ok) app.native({ haptic: 'success' });
      }
    };
  }

  // Personalize → Task progress
  const seg = $('prog-mode');
  function paint() { if (seg) seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === mode)); }
  if (seg) seg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.v;
    try { localStorage.setItem(KEY, mode); } catch { }
    paint();
    app.native({ progressMode: mode });   // widgets: with or without words
  }));
  paint();
  window.VioletProgress = { begin, mode: () => mode };
})();
