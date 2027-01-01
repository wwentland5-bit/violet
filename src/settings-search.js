// Settings search: finds an option on any tab and jumps to it.
(function () {
  const input = document.getElementById('ss-input');
  const list = document.getElementById('ss-results');
  if (!input || !list) return;
  const view = document.getElementById('settings-view');
  // Other words people use for the same thing
  const ALIAS = { mic: 'microphone voice', microphone: 'mic voice', shortcut: 'hotkey', keybind: 'hotkey', key: 'hotkey', theme: 'look color', dark: 'theme look',
    ai: 'brain model claude local', ollama: 'local model brain', model: 'brain', phone: 'iphone android phone', notifications: 'ntfy alerts', printer: 'p1s bambu',
    skydive: 'live control experimental', control: 'live control mouse', calibrate: 'self-test click', test: 'self-test', replay: 'replays teach', backup: 'photos' };
  let index = null, hits = [], sel = 0;

  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  function build() {
    index = [];
    const tabName = {};
    document.querySelectorAll('.tab[data-tab]').forEach(t => { tabName[t.dataset.tab] = clean(t.textContent); });
    document.querySelectorAll('#settings-view .tab-panel').forEach(panel => {
      const tab = panel.dataset.panel;
      const seen = new Set();
      panel.querySelectorAll('h3, h4, label.field > span:first-child, label.toggle > span, summary').forEach(el => {
        const label = clean(el.textContent);
        if (!label || label.length > 90 || seen.has(label)) return;
        seen.add(label);
        // Nearby help text makes searching by meaning work ("burn-in", "ESP32"…)
        const box = el.closest('section, .exp-card, .st-card, details, label') || el.parentElement;
        let hint = '';
        const next = (el.closest('label') || el).nextElementSibling;
        if (next && next.classList && next.classList.contains('hint')) hint = clean(next.textContent);
        else if (box) { const h = box.querySelector('.hint'); if (h) hint = clean(h.textContent); }
        index.push({ label, hint: hint.slice(0, 160), tab, tabLabel: tabName[tab] || tab, el, heading: /^H[34]$/.test(el.tagName) });
      });
    });
  }

  function search(q) {
    if (!index) build();
    const words = clean(q).toLowerCase().split(' ').filter(Boolean);
    if (!words.length) return [];
    const expanded = words.map(w => [w, ...(ALIAS[w] || '').split(' ').filter(Boolean)]);
    const scored = [];
    for (const it of index) {
      const L = it.label.toLowerCase(), H = it.hint.toLowerCase(), T = it.tabLabel.toLowerCase();
      let score = 0, all = true;
      for (const alts of expanded) {
        let best = 0;
        for (const w of alts) {
          const alias = w !== alts[0] ? 0.6 : 1;
          // Words have to START with what you typed ("self" finds Self-test, not "itself")
          const re = new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
          if (L.startsWith(w)) best = Math.max(best, 10 * alias);
          else if (re.test(L)) best = Math.max(best, 7 * alias);
          else if (re.test(H)) best = Math.max(best, 2 * alias);
          else if (re.test(T)) best = Math.max(best, 1.5 * alias);
        }
        if (!best) { all = false; break; }
        score += best;
      }
      if (all) scored.push({ it, score: score + (it.heading ? 1 : 0) });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, 8).map(x => x.it);
  }

  function paint() {
    list.textContent = '';
    input.setAttribute('aria-expanded', hits.length || input.value ? 'true' : 'false');
    if (!input.value.trim()) { list.hidden = true; return; }
    list.hidden = false;
    if (!hits.length) { const li = document.createElement('li'); li.className = 'ss-none'; li.textContent = 'No setting matches. Try another word.'; list.append(li); return; }
    hits.forEach((h, i) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.className = i === sel ? 'active' : '';
      li.setAttribute('aria-selected', i === sel ? 'true' : 'false');
      const top = document.createElement('div'); top.className = 'ss-top';
      const b = document.createElement('b'); b.textContent = h.label;
      const tag = document.createElement('span'); tag.className = 'ss-tab'; tag.textContent = h.tabLabel;
      top.append(b, tag);
      li.append(top);
      if (h.hint) { const p = document.createElement('span'); p.className = 'ss-hint'; p.textContent = h.hint; li.append(p); }
      li.addEventListener('mousedown', (e) => { e.preventDefault(); go(h); });
      list.append(li);
    });
  }

  function go(h) {
    const tab = document.querySelector(`.tab[data-tab="${h.tab}"]`);
    if (tab) tab.click();
    let d = h.el.closest('details'); while (d) { d.open = true; d = d.parentElement && d.parentElement.closest('details'); }
    const target = h.el.closest('label, section, .exp-card, .st-card') || h.el;
    // Hidden sub-options (e.g. Live control options before it's turned on) can't be shown; jump to the nearest visible parent
    let show = target; while (show && show.offsetParent === null && show.parentElement) show = show.parentElement;
    show.scrollIntoView({ block: 'center', behavior: 'smooth' });
    show.classList.remove('ss-flash'); void show.offsetWidth; show.classList.add('ss-flash');
    setTimeout(() => show.classList.remove('ss-flash'), 2200);
    const focusable = target.querySelector && target.querySelector('input, select, textarea, button');
    if (focusable && focusable.offsetParent !== null) focusable.focus({ preventScroll: true });
    input.value = ''; hits = []; paint();
  }

  input.addEventListener('input', () => { hits = search(input.value); sel = 0; paint(); });
  input.addEventListener('focus', () => { index = null; });       // rebuild: settings can change
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); sel = (sel + 1) % hits.length; paint(); }
    else if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); sel = (sel - 1 + hits.length) % hits.length; paint(); }
    else if (e.key === 'Enter' && hits[sel]) { e.preventDefault(); go(hits[sel]); }
    else if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); input.value = ''; hits = []; paint(); } // clear first; Esc again closes Settings as usual
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && view && !view.hidden) { e.preventDefault(); input.focus(); input.select(); }
  });
  window.VioletSettingsSearch = { search, go, build };
})();
