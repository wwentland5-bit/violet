// ============================================================
// Violet Design studio (Settings → Look)
// Describe a look → Violet's AI writes a design (design-guide.js) →
// preview on the whole window for 30 s → Keep / Try again / Undo.
// Also: copy the guide for any other AI, and paste its design back.
// Ctrl+Shift+0 always goes back to the default look.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('ds-make')) return;
  let preview = null, prevTheme = null, timer = 0, left = 0, lastAsk = null;

  const status = (t, err) => { $('ds-status').textContent = t || ''; $('ds-status').classList.toggle('err', !!err); };
  const busy = (on) => ['ds-make', 'ds-tweak', 'ds-again'].forEach(id => { $(id).disabled = on; });
  const current = () => (typeof themes !== 'undefined' ? themes : []).find(t => t.id === settings.theme) || null;

  // Pick an idea → fill the box
  $('ds-ideas').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    $('ds-desc').value = e.target.textContent;
    $('ds-desc').focus();
  });

  async function make(refine) {
    const desc = $('ds-desc').value.trim();
    if (!desc) { status(refine ? 'Say what to change, like "make it darker" or "rounder buttons".' : 'Describe the look you want first.', true); $('ds-desc').focus(); return; }
    const opts = { scope: $('ds-scope').value, target: $('ds-phone').checked ? 'both' : 'computer' };
    lastAsk = { desc, refine, opts };
    busy(true);
    const t0 = Date.now();
    const slow = opts.scope === 'interface' || opts.target === 'both';
    const tick = setInterval(() => status(`Designing "${desc.slice(0, 60)}"… ${Math.round((Date.now() - t0) / 1000)} s (usually ${slow ? '1 to 3 min' : '20 to 60 s'})`), 500);
    try {
      const r = await window.violet.design.make(desc, refine, opts);
      if (!r.ok) { status(r.error, true); return; }
      status('');
      show(r.design);
    } finally { clearInterval(tick); busy(false); }
  }

  // Preview on the whole window, auto-undo after 30 s unless kept
  function show(design) {
    if (!preview) prevTheme = current();
    preview = design;
    applyTheme(design);
    $('ds-p-name').textContent = design.name;
    $('ds-preview').hidden = false;
    $('ds-again').hidden = !lastAsk;
    left = 30;
    clearInterval(timer);
    const count = () => { $('ds-p-count').textContent = `· undoes itself in ${left} s`; };
    count();
    timer = setInterval(() => { if (--left <= 0) undo(); else count(); }, 1000);
  }

  function endPreview() { clearInterval(timer); $('ds-preview').hidden = true; preview = null; }

  function undo() {
    if (!preview) return;
    endPreview();
    if (prevTheme) applyTheme(prevTheme);
    toast('Back to your previous look.');
  }

  async function keep() {
    if (!preview) return;
    const d = preview;
    endPreview();
    const r = await window.violet.design.save(d);
    if (!r.ok) { toast('Couldn\'t save it: ' + r.error, 6000); if (prevTheme) applyTheme(prevTheme); return; }
    settings.theme = r.id;
    if (typeof loadThemes === 'function') await loadThemes();
    if (typeof renderThemeGrid === 'function') renderThemeGrid();
    toast(d.phone ? `"${d.name}" saved. Your phone switches to it the next time Violet opens there.` : `"${d.name}" saved. It's in your themes now.`, 4000);
  }

  $('ds-make').addEventListener('click', () => make(false));
  $('ds-tweak').addEventListener('click', () => make(true));
  $('ds-keep').addEventListener('click', keep);
  $('ds-undo').addEventListener('click', undo);
  $('ds-again').addEventListener('click', () => { if (lastAsk) { const k = lastAsk; undo(); $('ds-desc').value = k.desc; $('ds-scope').value = k.opts.scope; $('ds-phone').checked = k.opts.target === 'both'; make(k.refine); } });

  // Another AI: copy the guide, paste its answer back
  $('ds-copy').addEventListener('click', async () => {
    const text = await window.violet.design.guide($('ds-desc').value.trim(), { scope: $('ds-scope').value, target: $('ds-phone').checked ? 'both' : 'computer' });
    try { await navigator.clipboard.writeText(text); }
    catch { window.violet.clipboard && window.violet.clipboard.write && window.violet.clipboard.write(text); }
    status('Copied. Paste it into ChatGPT, Gemini or any AI, then use "Paste a design from another AI".');
  });
  $('ds-paste').addEventListener('click', () => {
    $('ds-m-text').value = ''; $('ds-m-err').textContent = '';
    $('ds-modal').hidden = false; $('ds-m-text').focus();
  });
  $('ds-m-cancel').addEventListener('click', () => { $('ds-modal').hidden = true; });
  $('ds-m-ok').addEventListener('click', async () => {
    const r = await window.violet.design.parse($('ds-m-text').value);
    if (!r.ok) { $('ds-m-err').textContent = r.error; return; }
    $('ds-modal').hidden = true;
    lastAsk = null;
    show(r.design);
  });

  // Escape hatch: Ctrl+Shift+0 → undo the preview, or back to the default look
  document.addEventListener('keydown', async (e) => {
    if (!(e.ctrlKey && e.shiftKey && (e.key === '0' || e.code === 'Digit0'))) return;
    e.preventDefault();
    if (preview) return undo();
    const list = typeof themes !== 'undefined' ? themes : [];
    const def = list.find(t => t.id === 'midnight-violet') || list[0];
    if (!def) return;
    await saveSettings({ theme: def.id });
    applyTheme(def);
    if (typeof renderThemeGrid === 'function') renderThemeGrid();
    toast('Back to the default look.');
  }, true);
})();
