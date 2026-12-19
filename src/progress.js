// ============================================================
// Violet: task progress in the chat ("Searching the web…" + a bar)
// The main process (progress.js) works out how far along it is.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  if (!window.violet || !window.violet.progress || !$('status-bar')) return;
  let mode = 'words';
  const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  function show(p) {
    const bar = $('status-bar'), meta = $('status-meta');
    if (!p || !p.active || p.source !== 'computer' || mode === 'off') { bar.hidden = true; meta.textContent = ''; $('status').classList.remove('bar-only'); return; }
    bar.hidden = false;
    $('status-fill').style.width = p.percent + '%';
    $('status').classList.toggle('bar-only', mode === 'bar');
    if (mode === 'words') {
      if (p.label && p.phase !== 'writing') $('status-text').textContent = p.label;
      meta.textContent = [p.of ? `step ${p.step} of ${p.of}` : '', clock(p.elapsed), p.usually ? `usually ~${p.usually < 60 ? p.usually + ' s' : Math.round(p.usually / 60) + ' min'}` : ''].filter(Boolean).join(' · ');
    } else meta.textContent = '';
  }
  window.violet.settings.get().then((s) => { mode = (s && s.progressMode) || 'words'; if ($('set-progress')) $('set-progress').value = mode; }).catch(() => {});
  if ($('set-progress')) $('set-progress').addEventListener('change', async (e) => {
    mode = e.target.value;
    try { await window.violet.settings.set({ progressMode: mode }); } catch { }
  });
  window.violet.progress.onChange(show);
})();
