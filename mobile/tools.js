// ============================================================
// Violet phone app — Tools in the Control center:
// morning brief (top), print log + spools, find anything, snake,
// game servers, clipboard history, network, mesh.
// Everything comes from the computer's /api/x/<tool>.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('mf-form')) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
  const size = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  async function x(name, body, q) {
    const res = await app.api('/api/x/' + name + (q ? '?' + new URLSearchParams(q) : ''), body ? { method: 'POST', json: body } : undefined);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'The computer said no.');
    return j;
  }
  const soft = (label, fn) => { const b = el('button', 'btn-soft', label); b.type = 'button'; b.addEventListener('click', async () => { const t = b.textContent; b.textContent = '…'; try { await fn(b); app.native({ haptic: 'success' }); } catch (e) { b.textContent = t; flash(e.message); return; } if (b.textContent === '…') b.textContent = t; }); return b; };
  function flash(msg) { const p = $('sx-progress'); if (!p) return alert(msg); p.hidden = false; p.querySelector('i').style.width = '100%'; p.querySelector('span').textContent = msg; setTimeout(() => { p.hidden = true; }, 3500); p.scrollIntoView({ block: 'nearest' }); }

  // ---------- Morning brief (top card) ----------
  async function brief() {
    try {
      const b = await x('brief');
      $('mb-card').hidden = false;
      $('mb-hello').textContent = b.hello;
      const list = $('mb-list'); list.textContent = '';
      if (!b.sections.length) list.append(el('div', 'mb-row', 'Nothing needs you right now.'));
      for (const s of b.sections) { const r = el('div', 'mb-row' + (s.level === 'alert' ? ' alert' : '')); r.append(el('span', '', s.icon), el('span', '', s.text)); list.append(r); }
    } catch { $('mb-card').hidden = true; }
  }

  // ---------- Print log + spools (inside the 3D printer card) ----------
  async function prints() {
    try {
      const pr = await app.api('/api/printer').then(r => r.json());
      if (!pr.on) return;
      const v = await x('prints');
      const sp = $('pp-spools'); sp.textContent = '';
      for (const s of pr.spools || []) {
        const d = el('span', 'mt-spool' + (s.active ? ' active' : '') + (s.remain != null && s.remain <= 15 ? ' low' : ''));
        const dot = el('i'); dot.style.background = s.color || '#888';
        d.append(dot, document.createTextNode(`${s.slot === 'ext' ? 'Ext' : s.slot} ${s.name}${s.remain != null ? ' ' + s.remain + '%' : ''}`));
        sp.append(d);
      }
      const st = v.stats, last = v.recent[0];
      $('pp-log').textContent = st.total ? `${st.total} prints logged · ${st.successRate}% succeed · ${st.hoursThisMonth} h this month${last ? ` · last: ${last.result === 'done' ? '✅' : last.result === 'failed' ? '❌' : '⏹'} ${last.job} (${ago(last.end)})` : ''}` : '';
    } catch { }
  }

  // ---------- Print watchdog: last photo + Resume / Pause / Cancel ----------
  async function watch() {
    try {
      const v = await x('watch');
      const box = $('pp-watch');
      box.hidden = !v.photo && !['RUNNING', 'PAUSE', 'PREPARE'].includes(v.state);
      if (box.hidden) return;
      $('pp-photo').hidden = !v.photo;
      if (v.photo) $('pp-photo').src = v.photo;
      const last = v.pausedBy ? { verdict: 'problem', reason: `Violet paused it: ${v.pausedBy.reason || v.pausedBy.issue}`, at: v.pausedBy.at } : v.last;
      const words = { ok: '👁 Looks fine', problem: '⚠️ Looks like a problem', unsure: '🤔 Not sure', error: 'Couldn\'t check' };
      $('pp-verdict').textContent = last ? `${words[last.verdict] || last.verdict}${last.reason ? ': ' + last.reason : ''}${last.at ? ` (${ago(last.at)})` : ''}` : (v.on ? 'Watchdog is on. First photo after layer 2.' : '');
      const btns = $('pp-btns'); btns.textContent = '';
      if (v.state === 'PAUSE') btns.append(soft('Resume', async () => { await x('watch', { command: 'resume' }); setTimeout(watch, 2500); }));
      if (v.state === 'RUNNING') btns.append(soft('Pause', async () => { await x('watch', { command: 'pause' }); setTimeout(watch, 2500); }));
      if (['RUNNING', 'PAUSE', 'PREPARE'].includes(v.state)) btns.append(soft('Cancel print', async (b) => {
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to cancel'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Cancel print'; }, 4000); return; }
        await x('watch', { command: 'stop' }); setTimeout(watch, 2500);
      }));
      btns.append(soft('Check now', async () => { await x('watch', { check: true }); watch(); }));
    } catch { /* computer not reachable */ }
  }

  // ---------- Find anything ----------
  $('mf-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('mf-q').value.trim(); if (!q) return;
    $('mf-q').blur();
    const box = $('mf-results'); box.textContent = 'Searching your computers…';
    try {
      const { groups } = await x('find', null, { q });
      box.textContent = '';
      let any = false;
      for (const g of groups) for (const r of g.results.slice(0, 8)) {
        any = true;
        const row = el('div', 'x-row');
        const info = el('div', 'x-info'); info.append(el('b', '', r.name), el('span', 'x-sub', `${g.computer} · ${size(r.size)} · ${ago(r.modified)}`));
        row.append(info, soft('Get', async (b) => {
          await x('find', { host: g.host, path: r.path });
          b.textContent = '✓';
          if (window.VioletSend) window.VioletSend.check(true);    // shows up under "From your computer"
          flash(`${r.name} is ready under "From your computer" below. Tap Save.`);
        }));
        box.append(row);
      }
      if (!any) box.textContent = `Nothing called "${q}" on your computers.`;
    } catch (err) { box.textContent = err.message; }
  });

  // ---------- Snake ----------
  async function snake(s) {
    try {
      s = s || await x('snake');
      if (!s.lastFed && !s.weight && !s.recent.length) { $('ms-wrap').hidden = true; return; }    // not set up: stays out of the way
      $('ms-wrap').hidden = false;
      $('ms-title').textContent = s.name;
      $('ms-status').textContent = [s.daysSinceFed != null ? (s.feedDue ? `🍽️ Feeding day (last meal ${s.daysSinceFed} d ago)` : `Ate ${s.daysSinceFed === 0 ? 'today' : s.daysSinceFed + ' d ago'} · next ${new Date(s.nextFeed).toLocaleDateString([], { weekday: 'short' })}`) : '',
        s.daysSinceShed != null ? `shed ${s.daysSinceShed} d ago` : '', s.weight ? `${s.weight.grams} g` : ''].filter(Boolean).join(' · ');
      $('ms-notes').textContent = s.notes.map(n => '⚠️ ' + n).join(' ');
    } catch { }
  }
  document.querySelectorAll('[data-ms]').forEach(b => b.addEventListener('click', async () => {
    const kind = b.dataset.ms, body = { kind };
    if (kind === 'weight') { const g = prompt('Weight in grams'); if (!g) return; body.value = g; }
    if (kind === 'feed') { const f = prompt('What did they eat? (optional)', ''); if (f === null) return; if (f) body.value = f; }
    try { snake(await x('snake', body)); app.native({ haptic: 'success' }); } catch (e) { flash(e.message); }
  }));

  // ---------- Game servers ----------
  async function games(v) {
    try {
      v = v || await x('games');
      $('mg-wrap').hidden = !v.servers.length;
      const box = $('mg-list'); box.textContent = '';
      for (const s of v.servers) {
        const row = el('div', 'x-row');
        const info = el('div', 'x-info');
        info.append(el('b', '', `${s.up ? '🟢' : s.running ? '🟡' : '⚫'} ${s.name}`), el('span', 'x-sub', s.up ? `${s.online}/${s.max} online${s.players.length ? ': ' + s.players.join(', ') : ''}` : s.running ? 'Starting…' : 'Stopped'));
        row.append(info);
        if (s.managed) row.append(soft(s.running ? 'Stop' : 'Start', async () => {
          if (s.running && s.online && !confirm(`${s.online} player${s.online === 1 ? ' is' : 's are'} on ${s.name}. Stop it anyway?`)) return;
          games(await x('games', { action: s.running ? 'stop' : 'start', id: s.id }));
        }));
        box.append(row);
      }
    } catch { }
  }

  // ---------- Clipboard history ----------
  async function clips() {
    try {
      const { items } = await x('clips');
      const box = $('mc-list'); box.textContent = '';
      if (!items.length) { box.append(el('p', 'x-sub', 'Things you copy on your computers show up here.')); return; }
      for (const c of items.slice(0, 12)) {
        const row = el('div', 'x-row');
        const info = el('div', 'x-info'); info.append(el('b', 'mt-clip', c.text.slice(0, 140)), el('span', 'x-sub', `${c.computer} · ${ago(c.at)}`));
        row.append(info, soft('Copy', async (b) => { await navigator.clipboard.writeText(c.text); b.textContent = 'Copied'; }));
        box.append(row);
      }
    } catch { }
  }

  // ---------- Network ----------
  async function netw() {
    try {
      const v = await x('net');
      $('mn-wrap').hidden = !v.on;
      const c = $('mn-card'); c.textContent = '';
      c.append(el('div', 'pp-top', v.online ? `🟢 Internet up${v.latency ? ` · ${v.latency} ms` : ''}` : `🔴 Internet down since ${new Date(v.downSince).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`));
      c.append(el('div', 'x-sub', [v.lastSpeed ? `${v.lastSpeed.down} Mbps (${ago(v.lastSpeed.at)})` : '', `${v.outagesWeek} outage${v.outagesWeek === 1 ? '' : 's'} this week`, `${v.onlineCount} devices online`].filter(Boolean).join(' · ')));
      const fresh = v.devices.filter(d => !d.trusted).slice(0, 4);
      for (const d of fresh) {
        const row = el('div', 'x-row');
        const info = el('div', 'x-info'); info.append(el('b', '', `New: ${d.name || d.hostname || (d.privateMac ? 'phone/tablet?' : 'unknown device')}`), el('span', 'x-sub', `${d.ip} · first seen ${ago(d.firstSeen)}`));
        row.append(info, soft('Mine', async () => { await x('net', { mac: d.mac, trusted: true }); netw(); }));
        c.append(row);
      }
      c.append(soft('Speed test', async (b) => { b.textContent = 'Testing… (10-30 s)'; await x('net', { speed: true }); netw(); }));
    } catch { }
  }

  // ---------- Mesh ----------
  async function mesh(v) {
    try {
      v = v || await x('mesh');
      $('mm-wrap').hidden = !v.on;
      if (!v.on) return;
      const box = $('mm-msgs'); box.textContent = '';
      if (!v.connected) box.append(el('p', 'x-sub', 'Node not connected: ' + (v.error || 'trying…')));
      for (const m of v.messages.slice(-12)) {
        const d = el('div', 'mt-msg ' + (m.incoming ? 'in' : 'out'));
        d.append(el('span', 'x-sub', `${m.incoming ? m.fromName : 'You'} · ${new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`), el('div', '', m.text));
        box.append(d);
      }
      box.scrollTop = box.scrollHeight;
    } catch { }
  }
  $('mm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { mesh(await x('mesh', { text: $('mm-text').value, to: 'all' })); $('mm-text').value = ''; } catch (err) { flash(err.message); }
  });

  // ---------- Refresh when the Control center opens ----------
  function all() { brief(); prints(); watch(); snake(); games(); clips(); netw(); mesh(); }
  let timer = null;
  const open = $('btn-personalize');
  if (open) open.addEventListener('click', () => { all(); clearInterval(timer); timer = setInterval(() => { if (!document.hidden && !$('cc-panel').closest('[hidden]')) { games(); mesh(); prints(); watch(); } }, 15000); });
  setTimeout(brief, 3000);
})();
