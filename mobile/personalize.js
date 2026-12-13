// ============================================================
// Violet phone app — Personalize: animated themes + "Make my prompt"
// The theme choice lives on this phone. "Match my PC" follows the PC app's theme.
// Your prompt is saved on the PC, so the PC app and phone share it.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  const THEME_KEY = 'violet.phoneTheme';
  const THEMES = ['violet', 'nebula', 'synthwave', 'arc', 'aurora'];
  // PC theme file → closest phone theme
  const FROM_PC = { 'midnight-violet': 'violet', 'lilac-light': 'violet', nebula: 'nebula', synthwave: 'synthwave',
    'synthwave-sunset': 'synthwave', 'arc-reactor': 'arc', hud: 'arc', aurora: 'aurora' };
  let pcTheme = '';

  // ---------- Themes ----------
  function chosen() { try { return localStorage.getItem(THEME_KEY) || 'match'; } catch { return 'match'; } }
  function applyTheme() {
    const pick = chosen();
    const theme = pick === 'match' ? (FROM_PC[pcTheme] || 'violet') : (THEMES.includes(pick) ? pick : 'violet');
    document.body.dataset.theme = theme;
    document.querySelectorAll('#pz-themes button').forEach((b) => {
      const on = b.dataset.theme === pick;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#0d0a1a';
  }
  $('pz-themes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-theme]');
    if (!b) return;
    try { localStorage.setItem(THEME_KEY, b.dataset.theme); } catch { /* private mode */ }
    applyTheme();
    app.native({ haptic: 'light' });
  });
  // The PC tells us its theme when the chat connects (see /api/hello)
  window.addEventListener('violet:hello', (e) => { pcTheme = (e.detail && e.detail.pcTheme) || ''; applyTheme(); });
  // Save battery: stop animations while the app is in the background
  document.addEventListener('visibilitychange', () => document.body.classList.toggle('bg-paused', document.hidden));
  applyTheme();

  // ---------- Sheet ----------
  function openSheet() {
    $('pz').hidden = false; $('pz-scrim').hidden = false;
    requestAnimationFrame(() => { $('pz').classList.add('open'); $('pz-scrim').classList.add('open'); });
    loadPrompt();
  }
  function closeSheet() {
    $('pz').classList.remove('open'); $('pz-scrim').classList.remove('open');
    document.activeElement && document.activeElement.blur();
    setTimeout(() => { $('pz').hidden = true; $('pz-scrim').hidden = true; }, 220);
  }
  $('btn-personalize').addEventListener('click', openSheet);
  $('pz-close').addEventListener('click', closeSheet);
  $('pz-scrim').addEventListener('click', closeSheet);

  // ---------- My prompt ----------
  const status = (t, bad) => { $('pz-status').textContent = t || ''; $('pz-status').classList.toggle('bad', !!bad); };
  async function loadPrompt() {
    try {
      const res = await app.api('/api/prompt');
      if (!res.ok) { status('Update Violet on your PC to use this.', true); return; }
      const info = await res.json();
      if (!$('pz-likes').value) $('pz-likes').value = info.likes || '';
      if (info.prompt) { $('pz-prompt').value = info.prompt; $('pz-result').hidden = false; }
      status(info.active ? 'Violet is using your prompt.' : '');
    } catch { status('Can\'t reach your PC.', true); }
  }
  async function make() {
    const likes = $('pz-likes').value.trim();
    if (!likes) { status('Write a few things you like first.', true); return; }
    [$('pz-make'), $('pz-redo')].forEach(b => { b.disabled = true; });
    status('Writing your prompt…');
    try {
      const res = await app.api('/api/prompt/make', { method: 'POST', json: { likes } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Couldn\'t write it.');
      $('pz-prompt').value = j.prompt;
      $('pz-result').hidden = false;
      status('Check it over, edit anything, then tap "Use it".');
    } catch (err) { status(err.message === 'Failed to fetch' ? 'Can\'t reach your PC.' : err.message, true); }
    finally { [$('pz-make'), $('pz-redo')].forEach(b => { b.disabled = false; }); }
  }
  $('pz-make').addEventListener('click', make);
  $('pz-redo').addEventListener('click', make);
  $('pz-use').addEventListener('click', async () => {
    try {
      const res = await app.api('/api/prompt/save', { method: 'POST', json: { likes: $('pz-likes').value, prompt: $('pz-prompt').value } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Couldn\'t save it.');
      status('Violet is using your prompt, here and on your PC.');
      app.native({ haptic: 'success' });
    } catch (err) { status(err.message === 'Failed to fetch' ? 'Can\'t reach your PC.' : err.message, true); }
  });
})();
