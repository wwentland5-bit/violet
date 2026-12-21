// Settings → Tools: morning brief, find anything, clipboard history, print log,
// snake care, game servers, network watcher, Meshtastic.
(function () {
  const V = window.violet;
  if (!V || !V.labs || !document.getElementById('tl-brief')) return;
  const $ = (id) => document.getElementById(id);
  const call = async (name, action, body) => { const r = await V.labs.call(name, action, body || {}); if (!r.ok) throw new Error(r.error || 'Something went wrong.'); return r; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (label, cls, fn) => { const b = el('button', 'btn small ' + (cls || 'ghost'), label); b.addEventListener('click', async () => { const t = b.textContent; b.disabled = true; try { await fn(b); } catch (e) { toast(e.message); } finally { b.disabled = false; if (b.textContent === '…') b.textContent = t; } }); return b; };
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const size = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  function toast(msg) { let t = $('tl-toast'); if (!t) { t = el('div', 'tl-toast'); t.id = 'tl-toast'; document.body.append(t); } t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500); }
  let S = {};
  const setting = (patch) => { Object.assign(S, patch); return V.settings.set(patch); };
  const bindToggle = (id, key, def = true, after) => { const e = $(id); e.checked = S[key] ?? def; e.onchange = () => { setting({ [key]: e.checked }); if (after) after(); }; };

  // Jump links
  $('tl-nav').addEventListener('click', (e) => { const a = e.target.closest('a'); if (!a) return; e.preventDefault(); const t = document.querySelector(a.getAttribute('href')); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); });

  // ---------- Morning brief ----------
  async function brief() {
    const box = $('tl-brief-box');
    try {
      const b = await call('brief', 'get');
      box.textContent = '';
      box.append(el('b', 'tl-hello', b.hello));
      if (!b.sections.length) box.append(el('p', 'hint', 'Nothing needs you right now.'));
      for (const s of b.sections) { const r = el('div', 'tl-bsec' + (s.level === 'alert' ? ' alert' : '')); r.append(el('span', 'tl-bicon', s.icon), el('b', '', s.title), el('span', '', s.text)); box.append(r); }
    } catch (e) { box.textContent = e.message; }
  }
  $('tl-brief-refresh').onclick = brief;

  // ---------- Find ----------
  async function find() {
    const q = $('tl-find-q').value.trim(); const box = $('tl-find-results');
    if (!q) return;
    box.textContent = 'Searching…';
    try {
      const { groups } = await call('find', 'search', { q });
      box.textContent = '';
      let any = false;
      for (const g of groups) {
        if (!g.results.length && !g.error) continue;
        box.append(el('div', 'tl-sub', g.computer + (g.local ? ' (this computer)' : '') + (g.error ? ` – ${g.error}` : '')));
        for (const r of g.results.slice(0, 12)) {
          any = true;
          const row = el('div', 'tl-item');
          const info = el('div', 'tl-info'); info.append(el('b', '', r.name), el('span', 'hint', `${r.folder} · ${size(r.size)} · ${ago(r.modified)}`));
          row.append(info, btn('Send to phone', 'ghost', async (b) => { b.textContent = '…'; await call('find', 'send', { host: g.host, path: r.path }); b.textContent = 'Sent ✓'; }));
          if (g.local) row.append(btn('Show', 'ghost', () => call('find', 'reveal', { path: r.path })));
          box.append(row);
        }
      }
      if (!any) box.textContent = `Nothing matching "${q}". Try fewer or different words.`;
    } catch (e) { box.textContent = e.message; }
  }
  $('tl-find-go').onclick = find;
  $('tl-find-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') find(); });
  async function folders(st) {
    st = st || await call('find', 'status');
    const box = $('tl-find-folders'); box.textContent = '';
    box.append(el('p', '', st.files ? `${st.files.toLocaleString()} files indexed${st.builtAt ? `, updated ${ago(st.builtAt)}` : ''}. Updates every 30 minutes.` : 'Building the list…'));
    const extra = S.findFolders || [];
    for (const f of st.folders) {
      const r = el('div', 'tl-item'); r.append(el('span', 'tl-info', f));
      if (extra.includes(f)) r.append(btn('Remove', 'ghost', async () => folders(await call('find', 'remove-folder', { folder: f }))));
      box.append(r);
    }
  }
  $('tl-find-add').onclick = async () => folders(await call('find', 'add-folder').catch(e => toast(e.message)));
  $('tl-find-reindex').onclick = async () => { $('tl-find-reindex').textContent = 'Updating…'; await call('find', 'reindex').catch(() => {}); $('tl-find-reindex').textContent = 'Update the list now'; folders(); };

  // ---------- Clipboard ----------
  async function clips() {
    const { items } = await call('clips', 'list', { q: $('tl-clip-q').value });
    const box = $('tl-clip-list'); box.textContent = '';
    if (!items.length) box.append(el('p', 'hint', S.clipHistory === false ? 'History is off.' : 'Copy something and it shows up here.'));
    for (const c of items.slice(0, 40)) {
      const row = el('div', 'tl-item tl-clip');
      const t = el('div', 'tl-info'); t.append(el('span', 'tl-cliptext', c.text.length > 300 ? c.text.slice(0, 300) + '…' : c.text), el('span', 'hint', `${ago(c.at)} · ${c.from}`));
      t.title = 'Click to copy'; t.onclick = async () => { await call('clips', 'use', { id: c.id }); toast('Copied.'); clips(); };
      row.append(t, btn('✕', 'ghost', async () => { await call('clips', 'remove', { id: c.id }); clips(); }));
      box.append(row);
    }
  }
  let clipT; $('tl-clip-q').addEventListener('input', () => { clearTimeout(clipT); clipT = setTimeout(clips, 200); });
  $('tl-clip-clear').onclick = async () => { if (confirm('Clear your clipboard history on this computer?')) { await call('clips', 'clear'); clips(); } };

  // ---------- Print log ----------
  function stat(box, items) { box.textContent = ''; for (const [n, l] of items) { const d = el('div', 'tl-stat'); d.append(el('b', '', n), el('span', '', l)); box.append(d); } }
  async function prints(v) {
    v = v || await call('prints', 'view');
    const s = v.stats;
    stat($('tl-print-stats'), [[String(s.total), 'prints logged'], [s.successRate == null ? '–' : s.successRate + '%', 'succeed'], [String(s.hoursThisMonth), 'hours this month'], [String(s.failedThisMonth), 'failed this month']]);
    const pr = await V.printer.status().catch(() => null);
    const sp = $('tl-spools'); sp.textContent = '';
    for (const x of (pr && pr.spools) || []) {
      const d = el('div', 'tl-spool' + (x.active ? ' active' : ''));
      const dot = el('i'); dot.style.background = x.color || '#888';
      d.append(dot, el('b', '', x.slot === 'ext' ? 'External' : `Slot ${x.slot}`), el('span', '', `${x.name}${x.remain != null ? ` · ${x.remain}%` : ''}${x.active ? ' · in use' : ''}`));
      if (x.remain != null && x.remain <= 15) d.classList.add('low');
      sp.append(d);
    }
    const box = $('tl-print-list'); box.textContent = '';
    if (v.current) box.append(el('div', 'tl-item', `▶ Printing now: ${v.current.job} (since ${when(v.current.start)})`));
    if (!v.recent.length && !v.current) box.append(el('p', 'hint', 'No prints logged yet. They show up here automatically.'));
    for (const p of v.recent.slice(0, 15)) {
      const row = el('div', 'tl-item');
      const info = el('div', 'tl-info');
      info.append(el('b', '', `${p.result === 'done' ? '✅' : p.result === 'failed' ? '❌' : '⏹'} ${p.job}`),
        el('span', 'hint', `${when(p.end)} · ${p.minutes} min${p.result !== 'done' ? ` · stopped at ${p.percent}%` : ''}${p.spool ? ` · ${p.spool.name}` : ''}${p.spool && p.spool.remainEnd != null ? ` (${p.spool.remainStart}% → ${p.spool.remainEnd}%)` : ''}`));
      row.append(info, btn('✕', 'ghost', async () => prints(await call('prints', 'remove', { id: p.id }))));
      box.append(row);
    }
  }
  $('tl-print-export').onclick = async () => { const r = await call('prints', 'export').catch(e => toast(e.message)); if (r) toast('Saved to ' + r.file); };

  // ---------- Snake ----------
  const KIND = { feed: '🍽️', refused: '🚫', shed: '🐍', weight: '⚖️', clean: '🧽', water: '💧', note: '📝' };
  function snake(s) {
    if (document.activeElement !== $('tl-sn-name')) $('tl-sn-name').value = s.name;
    if (document.activeElement !== $('tl-sn-every')) $('tl-sn-every').value = s.feedEveryDays;
    $('tl-sn-remind').checked = s.remind;
    const st = $('tl-sn-status'); st.textContent = '';
    stat(st, [[s.daysSinceFed == null ? '–' : `${s.daysSinceFed} d`, 'since last meal'], [s.nextFeed ? new Date(s.nextFeed).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : '–', s.feedDue ? 'feeding day!' : 'next meal'],
      [s.daysSinceShed == null ? '–' : `${s.daysSinceShed} d`, 'since last shed'], [s.weight ? `${s.weight.grams} g` : '–', 'weight']]);
    if (s.feedDue) st.querySelectorAll('.tl-stat')[1].classList.add('due');
    for (const n of s.notes) st.append(el('p', 'tl-note', '⚠️ ' + n));
    // Weight chart
    const c = $('tl-sn-chart'); c.hidden = s.weights.length < 2;
    if (!c.hidden) {
      const g = c.getContext('2d'), W = c.width, H = c.height, w = s.weights;
      const min = Math.min(...w.map(x => x.grams)) * 0.97, max = Math.max(...w.map(x => x.grams)) * 1.03, t0 = w[0].at, t1 = w[w.length - 1].at || t0 + 1;
      g.clearRect(0, 0, W, H);
      const css = getComputedStyle(document.body);
      g.strokeStyle = css.getPropertyValue('--accent').trim() || '#a78bfa'; g.lineWidth = 2.5; g.beginPath();
      w.forEach((p, i) => { const x = 10 + (W - 20) * ((p.at - t0) / Math.max(1, t1 - t0)), y = H - 18 - (H - 30) * ((p.grams - min) / Math.max(1, max - min)); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.stroke();
      g.fillStyle = css.getPropertyValue('--muted').trim() || '#999'; g.font = '11px system-ui';
      g.fillText(`${w[0].grams} g`, 10, H - 4); const last = `${w[w.length - 1].grams} g`; g.fillText(last, W - 10 - g.measureText(last).width, H - 4);
    }
    const box = $('tl-sn-list'); box.textContent = '';
    for (const e of s.recent.slice(0, 15)) {
      const row = el('div', 'tl-item');
      row.append(el('span', 'tl-info', `${KIND[e.kind] || ''} ${e.label}${e.grams ? `: ${e.grams} g` : e.value ? `: ${e.value}` : ''}${e.note ? ` (${e.note})` : ''} · ${when(e.at)}`),
        btn('✕', 'ghost', async () => snake(await call('snake', 'remove', { id: e.id }))));
      box.append(row);
    }
  }
  document.querySelectorAll('[data-sn]').forEach(b => b.addEventListener('click', async () => {
    const kind = b.dataset.sn;
    try {
      const body = { kind };
      if (kind === 'feed' && $('tl-sn-food').value.trim()) body.value = $('tl-sn-food').value.trim();
      if (kind === 'weight') body.value = $('tl-sn-grams').value;
      snake(await call('snake', 'add', body));
      if (kind === 'weight') $('tl-sn-grams').value = '';
      toast('Logged.');
    } catch (e) { toast(e.message); }
  }));
  const snSave = async () => snake(await call('snake', 'settings', { name: $('tl-sn-name').value, feedEveryDays: Number($('tl-sn-every').value), remind: $('tl-sn-remind').checked }));
  $('tl-sn-name').onchange = snSave; $('tl-sn-every').onchange = snSave; $('tl-sn-remind').onchange = snSave;

  // ---------- Game servers ----------
  const openLogs = new Set();
  function games(list) {
    const box = $('tl-game-list'); box.textContent = '';
    if (!list.length) box.append(el('p', 'hint', 'No servers yet. Add one below.'));
    for (const s of list) {
      const card = el('div', 'tl-game');
      const head = el('div', 'tl-row');
      const dot = el('i', 'tl-dot ' + (s.up ? 'on' : s.running ? 'warn' : 'off'));
      const title = el('div', 'tl-info');
      title.append(el('b', '', s.name), el('span', 'hint', s.up ? `Online · ${s.online}/${s.max} players${s.players.length ? ': ' + s.players.join(', ') : ''}${s.version ? ' · ' + s.version : ''}` : s.running ? 'Starting… (the world is loading)' : (s.error || 'Stopped')));
      head.append(dot, title);
      if (s.managed) {
        if (!s.running) head.append(btn('Start', '', async () => games((await call('games', 'start', { id: s.id })).servers)));
        else { head.append(btn('Restart', 'ghost', async () => games((await call('games', 'restart', { id: s.id })).servers))); head.append(btn('Stop', 'ghost', async () => games((await call('games', 'stop', { id: s.id })).servers))); }
      }
      if (s.world) head.append(btn('Back up', 'ghost', async (b) => { b.textContent = '…'; const r = await call('games', 'backup', { id: s.id }); toast('Backed up to ' + r.folder); }));
      if (s.mode === 'command') head.append(btn(openLogs.has(s.id) ? 'Hide console' : 'Console', 'ghost', () => { openLogs.has(s.id) ? openLogs.delete(s.id) : openLogs.add(s.id); games(lastGames); }));
      head.append(btn('✕', 'ghost', async () => { if (confirm(`Remove ${s.name} from Violet? (Its files stay.)`)) games((await call('games', 'remove', { id: s.id })).servers); }));
      card.append(head);
      if (openLogs.has(s.id)) {
        const log = el('pre', 'tl-log', s.log.join('\n') || '(nothing yet)'); card.append(log);
        if (s.running) {
          const f = el('form', 'tl-row'); const inp = el('input', 'tl-in grow'); inp.placeholder = 'Console command, like: say Restarting in 5 minutes';
          f.append(inp, el('button', 'btn small', 'Send')); f.onsubmit = async (e) => { e.preventDefault(); try { await call('games', 'command', { id: s.id, text: inp.value }); inp.value = ''; } catch (err) { toast(err.message); } };
          card.append(f);
        }
        setTimeout(() => { log.scrollTop = log.scrollHeight; }, 0);
      }
      box.append(card);
    }
  }
  let lastGames = [];
  const gm = () => { const mode = $('tg-mode').value, kind = $('tg-kind').value; document.querySelectorAll('.tg-cmd').forEach(e => { e.hidden = mode !== 'command'; }); document.querySelectorAll('.tg-docker').forEach(e => { e.hidden = mode !== 'docker'; }); document.querySelectorAll('.tg-rust').forEach(e => { e.hidden = kind !== 'rust'; }); $('tg-port').placeholder = kind === 'rust' ? '28015' : '25565'; };
  $('tg-mode').onchange = gm; $('tg-kind').onchange = gm; gm();
  $('tg-pick').onclick = async (e) => { e.preventDefault(); const r = await call('games', 'pick-folder'); if (r.folder) { $('tg-folder').value = r.folder; if (!$('tg-world').value) $('tg-world').value = r.folder + (navigator.platform.startsWith('Win') ? '\\' : '/') + 'world'; } };
  $('tg-save').onclick = async () => {
    try {
      const r = await call('games', 'save', { name: $('tg-name').value, kind: $('tg-kind').value, mode: $('tg-mode').value, folder: $('tg-folder').value, command: $('tg-command').value, container: $('tg-container').value,
        host: $('tg-host').value, port: $('tg-port').value, queryPort: $('tg-qport').value, world: $('tg-world').value, autoRestart: $('tg-restart').checked, autoStart: $('tg-autostart').checked, backupOnStart: $('tg-backup').checked });
      lastGames = r.servers; games(r.servers); $('tg-msg').textContent = 'Added.'; $('tl-game-add').open = false;
      ['tg-name', 'tg-folder', 'tg-command', 'tg-container', 'tg-port', 'tg-qport', 'tg-world'].forEach(id => { $(id).value = ''; });
    } catch (e) { $('tg-msg').textContent = e.message; }
  };

  // ---------- Network ----------
  function netView(v) {
    const ls = v.lastSpeed;
    stat($('tl-net-stats'), [[v.online ? 'Up' : 'Down', v.online ? (v.latency ? `internet · ${v.latency} ms` : 'internet') : `since ${new Date(v.downSince).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`],
      [ls ? `${ls.down} Mbps` : '–', ls ? `download · ${ago(ls.at)}` : 'no speed test yet'], [String(v.outagesWeek), `outage${v.outagesWeek === 1 ? '' : 's'} this week${v.downMinutesWeek ? ` (${v.downMinutesWeek} min)` : ''}`],
      [String(v.onlineCount), `devices online${v.unknown ? ` · ${v.unknown} not marked` : ''}`]]);
    if (!v.online) $('tl-net-stats').firstChild.classList.add('due');
    const box = $('tl-net-devices'); box.textContent = '';
    for (const d of v.devices.slice(0, 60)) {
      const row = el('div', 'tl-item' + (d.trusted ? '' : ' unknown'));
      const info = el('div', 'tl-info');
      const name = el('input', 'tl-in tl-devname'); name.value = d.name; name.placeholder = d.hostname || (d.privateMac ? 'Phone/tablet? (private address)' : 'Unknown device');
      name.onchange = () => call('net', 'device', { mac: d.mac, name: name.value }).catch(e => toast(e.message));
      info.append(name, el('span', 'hint', `${d.here ? '● here now' : 'last seen ' + ago(d.lastSeen)} · ${d.ip} · ${d.mac}${d.trusted ? '' : ' · new'}`));
      row.append(info);
      if (!d.trusted) row.append(btn('It\'s mine', '', async () => netView((await call('net', 'device', { mac: d.mac, trusted: true })))));
      const phones = (S.presence && S.presence.phones) || [];
      const isPhone = phones.includes(d.mac);
      row.append(btn(isPhone ? 'My phone ✓' : 'This is my phone', 'ghost', async () => {
        const next = isPhone ? phones.filter(m => m !== d.mac) : [...phones, d.mac];
        S.presence = { ...(S.presence || {}), phones: next };
        await call('home', 'save', { phones: next });
        if (!isPhone) await call('net', 'device', { mac: d.mac, trusted: true, name: name.value || 'My phone' });
        netView(await call('net', 'view'));
        document.dispatchEvent(new CustomEvent('violet-phone-changed'));
      }));
      row.append(btn('✕', 'ghost', async () => netView(await call('net', 'forget', { mac: d.mac }))));
      box.append(row);
    }
    if (!v.devices.length) box.append(el('p', 'hint', 'No devices found yet. Scans run every 10 minutes.'));
  }
  $('tl-net-speed').onclick = async () => { $('tl-net-speed').textContent = 'Testing…'; try { netView(await call('net', 'speed')); } catch (e) { toast(e.message); } $('tl-net-speed').textContent = 'Run a speed test'; };
  $('tl-net-scan').onclick = async () => { $('tl-net-scan').textContent = 'Scanning…'; try { netView(await call('net', 'scan')); } catch (e) { toast(e.message); } $('tl-net-scan').textContent = 'Scan for devices'; };

  // ---------- Mesh ----------
  function mesh(v) {
    $('tl-mesh-state').textContent = !v.on ? '' : v.connected ? `● Connected${v.myNode ? ' as ' + v.myNode : ''}` : `Not connected: ${v.error || 'trying…'}`;
    $('tl-mesh-state').className = 'hint ' + (v.on && v.connected ? 'good' : v.on ? 'bad' : '');
    const box = $('tl-mesh-msgs'); const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 10; box.textContent = '';
    if (!v.messages.length) box.append(el('p', 'hint', v.on ? 'No messages yet.' : 'Connect a node to see mesh messages.'));
    for (const m of v.messages) {
      const d = el('div', 'tl-msg ' + (m.incoming ? 'in' : 'out'));
      d.append(el('span', 'hint', `${m.incoming ? m.fromName : 'You → ' + (m.toName || 'Everyone')}${m.dm && m.incoming ? ' (to you)' : ''} · ${new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`), el('div', '', m.text));
      box.append(d);
    }
    if (atBottom) box.scrollTop = box.scrollHeight;
    const to = $('tl-mesh-to'), cur = to.value; to.textContent = ''; to.append(new Option('Everyone (primary channel)', 'all'));
    for (const n of v.nodes) to.append(new Option(`${n.longName || n.shortName || n.id} (direct)`, n.num));
    to.value = [...to.options].some(o => o.value === cur) ? cur : 'all';
    const nb = $('tl-mesh-nodes'); nb.textContent = '';
    for (const n of v.nodes) {
      const row = el('div', 'tl-item'); row.append(el('span', 'tl-info', `${n.longName || '?'} (${n.shortName || ''}) · ${n.id}`));
      const lab = el('label', 'toggle'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = n.mine; cb.onchange = () => call('mesh', 'mine', { num: n.num, mine: cb.checked }).then(r => mesh(r)).catch(e => toast(e.message));
      lab.append(cb, el('span', '', 'Mine (can ask Violet)')); row.append(lab); nb.append(row);
    }
  }
  $('tl-mesh-send').onclick = async () => { try { mesh(await call('mesh', 'send', { text: $('tl-mesh-text').value, to: $('tl-mesh-to').value })); $('tl-mesh-text').value = ''; } catch (e) { toast(e.message); } };
  $('tl-mesh-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('tl-mesh-send').click(); });
  $('tl-mesh-host').onchange = () => setting({ meshHost: $('tl-mesh-host').value.trim() }).then(() => setTimeout(() => call('mesh', 'view').then(mesh), 1500));

  // ---------- Live updates + first load ----------
  V.labs.on('games:changed', (list) => { lastGames = list; games(list); });
  V.labs.on('net:changed', netView);
  V.labs.on('mesh:changed', mesh);
  V.labs.on('prints:changed', prints);
  V.labs.on('snake:changed', snake);
  async function load() {
    S = await V.settings.get();
    $('tl-brief-time').value = S.briefTime || '07:30';
    $('tl-brief-time').onchange = () => setting({ briefTime: $('tl-brief-time').value || '07:30' });
    bindToggle('tl-brief-on', 'briefOn', false);
    bindToggle('tl-clip-on', 'clipHistory', true, clips); bindToggle('tl-clip-secrets', 'clipSkipSecrets', true);
    bindToggle('tl-game-phone', 'phoneGames', false);
    bindToggle('tl-net-on', 'netWatch', true); bindToggle('tl-net-alerts', 'netAlerts', true);
    bindToggle('tl-mesh-on', 'meshOn', false, () => setTimeout(() => call('mesh', 'view').then(mesh), 1500)); bindToggle('tl-mesh-ask', 'meshAsk', true);
    $('tl-mesh-host').value = S.meshHost || '';
    await Promise.allSettled([brief(), folders(), clips(), prints(), call('snake', 'get').then(snake), call('games', 'list').then(r => { lastGames = r.servers; games(r.servers); }),
      call('net', 'view').then(netView), call('mesh', 'view').then(mesh)]);
  }
  // Load when the Tools tab is opened (and refresh the brief/clipboard each time)
  let loaded = false;
  document.querySelector('.tab[data-tab="tools"]').addEventListener('click', () => { if (!loaded) { loaded = true; load(); } else { brief(); clips(); prints(); } });
})();
