// Settings → Tools → Missions: background jobs that check on something and report.
(function () {
  const V = window.violet;
  if (!V || !V.labs || !document.getElementById('tl-missions')) return;
  const $ = (id) => document.getElementById(id);
  const call = async (action, body) => { const r = await V.labs.call('missions', action, body || {}); if (!r.ok) throw new Error(r.error || 'Something went wrong.'); return r; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const toast = (msg) => { let t = $('tl-toast'); if (!t) { t = el('div', 'tl-toast'); t.id = 'tl-toast'; document.body.append(t); } t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500); };
  const btn = (label, cls, fn) => { const b = el('button', 'btn small ' + (cls || 'ghost'), label); b.addEventListener('click', async () => { b.disabled = true; try { await fn(b); } catch (e) { toast(e.message); } finally { b.disabled = false; } }); return b; };
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const open = new Set();
  // Tiny, safe markdown for reports: **bold**, "- " bullets, line breaks
  function md(text) {
    const box = el('div', 'tmi-report');
    for (const line of String(text).split('\n')) {
      const t = line.trim(); if (!t) continue;
      const p = el(t.startsWith('- ') || t.startsWith('• ') ? 'li' : 'p');
      t.replace(/^[-•]\s+/, '').split(/(\*\*[^*]+\*\*)/).forEach(part => { if (/^\*\*[^*]+\*\*$/.test(part)) p.append(el('b', '', part.slice(2, -2))); else p.append(document.createTextNode(part)); });
      box.append(p);
    }
    return box;
  }
  function render(v) {
    const box = $('tmi-list'); box.textContent = '';
    if (!v.missions.length) { box.append(el('p', 'hint', 'No missions yet. Try asking in chat: "check on my project every 30 minutes and give me a report at 6".')); return; }
    for (const m of v.missions) {
      const card = el('div', 'tl-game tmi-card ' + (m.state === 'active' ? 'on' : 'off'));
      const head = el('div', 'tl-row');
      const dot = el('i', 'tl-dot ' + (m.state !== 'active' ? 'off' : m.lastStatus === 'bad' ? 'bad' : m.lastStatus === 'warn' ? 'warn' : 'on'));
      const info = el('div', 'tl-info');
      const sub = m.state === 'active'
        ? `${m.busy ? 'Checking now…' : `Next check ${time(m.nextCheck)}`} · every ${m.every} min${m.reportAt ? ` · report ${when(m.reportAt)}${m.daily ? ' (daily)' : ''}` : ''}${m.endAt && !m.endsWithReport ? ` · ends ${when(m.endAt)}` : ''} · ${m.checks} check${m.checks === 1 ? '' : 's'}`
        : `${m.endNote || 'Done'} ${m.endedAt ? when(m.endedAt) : ''} · ${m.checks} checks`;
      info.append(el('b', '', m.title), el('span', 'hint', sub + (m.folder ? ` · ${m.folder}` : '')));
      head.append(dot, info);
      if (m.state === 'active') {
        head.append(btn('Check now', 'ghost', async () => render(await call('check', { id: m.id }))));
        head.append(btn('Report now', 'ghost', async () => { render(await call('report', { id: m.id })); toast('Writing the report… it takes a minute or two.'); }));
        head.append(btn('Stop', 'ghost', async () => render(await call('stop', { id: m.id }))));
      } else head.append(btn('✕', 'ghost', async () => render(await call('remove', { id: m.id }))));
      card.append(head);
      if (m.lastError) card.append(el('p', 'tl-note', '⚠️ Last try failed: ' + m.lastError));
      const last = m.notes[m.notes.length - 1];
      if (last) card.append(el('p', 'tmi-last', `${last.status === 'bad' ? '❗' : last.status === 'warn' ? '⚠️' : '✓'} ${time(last.at)}: ${last.text}`));
      const rep = m.reports[m.reports.length - 1];
      if (rep) { const d = el('details', 'tl-more'); if (open.has(m.id + 'r')) d.open = true; d.addEventListener('toggle', () => d.open ? open.add(m.id + 'r') : open.delete(m.id + 'r')); d.append(el('summary', '', `📋 Report from ${when(rep.at)}`), md(rep.text)); card.append(d); }
      if (m.notes.length > 1) {
        const d = el('details', 'tl-more'); if (open.has(m.id)) d.open = true; d.addEventListener('toggle', () => d.open ? open.add(m.id) : open.delete(m.id));
        d.append(el('summary', '', `All checks (${m.notes.length})`));
        const list = el('div', 'tl-list');
        for (const n of m.notes.slice().reverse()) list.append(el('div', 'tl-item', `${n.status === 'bad' ? '❗' : n.status === 'warn' ? '⚠️' : '✓'} ${time(n.at)} · ${n.text}`));
        d.append(list); card.append(d);
      }
      card.append(el('p', 'hint tmi-goal', '“' + m.goal + '”'));
      box.append(card);
    }
  }
  $('tmi-pick').onclick = async () => { const r = await call('pick-folder'); if (r.folder) $('tmi-folder').value = r.folder; };
  // "Use my open project" asks main for the project folder without opening a dialog
  $('tmi-proj').onclick = async () => { const s = await V.settings.get(); const p = (s.projectRoots || [])[0]; if (p) $('tmi-folder').value = p; else toast('No project folder is open. Open one in Violet (Projects) or choose a folder.'); };
  $('tmi-start').onclick = async () => {
    const today = (t) => t ? t : '';
    try {
      render(await call('create', { goal: $('tmi-goal').value, every: Number($('tmi-every').value), report: today($('tmi-report').value), daily: $('tmi-daily').checked, until: today($('tmi-until').value), folder: $('tmi-folder').value }));
      $('tmi-goal').value = ''; $('tmi-msg').textContent = ''; $('tmi-new').open = false; toast('Mission started. First check in a few seconds.');
    } catch (e) { $('tmi-msg').textContent = e.message; }
  };
  V.labs.on('missions:changed', render);
  V.labs.on('missions:report', (r) => toast(`📋 Report ready: ${r.title} (Tools → Missions)`));
  let loaded = false;
  document.querySelector('.tab[data-tab="tools"]').addEventListener('click', async () => { if (loaded) return; loaded = true; render(await call('list')); });
})();
