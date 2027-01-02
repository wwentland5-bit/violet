// Settings → Tools (part 2): Violet Security, Home & away, PC health,
// 3D models, Game time, Buy & sell, Photo backup, Weekly recap.
(function () {
  const V = window.violet;
  if (!V || !V.labs || !document.getElementById('tl-sec')) return;
  const $ = (id) => document.getElementById(id);
  const call = async (name, action, body) => { const r = await V.labs.call(name, action, body || {}); if (!r.ok) throw new Error(r.error || 'Something went wrong.'); return r; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const toast = (msg) => { let t = $('tl-toast'); if (!t) { t = el('div', 'tl-toast'); t.id = 'tl-toast'; document.body.append(t); } t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500); };
  const btn = (label, cls, fn) => { const b = el('button', 'btn small ' + (cls || 'ghost'), label); b.addEventListener('click', async (e) => { e.stopPropagation(); const t = b.textContent; b.disabled = true; try { await fn(b); } catch (err) { toast(err.message); } finally { b.disabled = false; if (b.textContent === '…') b.textContent = t; } }); return b; };
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const hm = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  const size = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  const stat = (box, items) => { box.textContent = ''; for (const [n, l, cls] of items) { const d = el('div', 'tl-stat' + (cls ? ' ' + cls : '')); d.append(el('b', '', n), el('span', '', l)); box.append(d); } };
  const openUrl = (u) => { const w = V.window || V.win || {}; return w.openExternal ? w.openExternal(u) : window.open(u); };
  let S = {};
  const setting = (patch) => { Object.assign(S, patch); return V.settings.set(patch); };
  const toggle = (id, key, def, after) => { const e = $(id); e.checked = S[key] ?? def; e.onchange = () => { setting({ [key]: e.checked }); if (after) after(); }; };

  // ================= Security =================
  async function sec(v) {
    v = v || await call('security', 'view');
    const st = v.status || {}, sc = v.score;
    const box = $('ts-score'); box.textContent = ''; box.className = 'ts-score ' + sc.level;
    const head = el('div', 'ts-head');
    head.append(el('span', 'ts-shield', sc.level === 'good' ? '🛡️' : sc.level === 'warn' ? '⚠️' : '❗'), el('b', '', sc.level === 'good' ? 'You\'re protected' : sc.level === 'warn' ? 'Mostly protected' : 'Needs attention'));
    box.append(head);
    const facts = [];
    if (st.available) {
      facts.push(`${st.engine}${st.realtime != null && st.engine.includes('Defender') ? (st.realtime ? ' · real-time on' : ' · real-time OFF') : ''}`);
      if (st.definitionsAgeDays != null) facts.push(`definitions ${st.definitionsAgeDays === 0 ? 'updated today' : st.definitionsAgeDays + ' d old'}`);
      if (st.quickScanAgeDays != null) facts.push(`last quick scan ${st.quickScanAgeDays === 0 ? 'today' : st.quickScanAgeDays + ' d ago'}`);
      if (st.tamper != null) facts.push(`tamper protection ${st.tamper ? 'on' : 'off'}`);
    }
    const fallback = st.error || 'Checking…';
    box.append(el('div', 'hint', facts.join(' · ') || fallback));
    // The engine's error is often the same sentence as the only issue; don't print it twice
    for (const i of sc.issues) if (facts.length || i !== fallback) box.append(el('div', 'tl-note', '• ' + i));
    if (v.scanning) box.append(el('div', 'tl-note', `⏳ ${v.scanning.kind === 'full' ? 'Full' : 'Quick'} scan running since ${new Date(v.scanning.started).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}…`));
    $('ts-quick').disabled = $('ts-full').disabled = !!v.scanning;
    const ev = $('ts-events'); ev.textContent = '';
    if (!v.events.length) ev.append(el('p', 'hint', 'Nothing yet. New downloads and startup changes show up here.'));
    for (const e of v.events.slice(0, 12)) {
      const row = el('div', 'tl-item ' + (e.level === 'alert' ? 'ts-alert' : e.level === 'warn' ? 'unknown' : ''));
      const info = el('div', 'tl-info'); info.append(el('b', '', (e.level === 'alert' ? '❗ ' : e.level === 'warn' ? '⚠️ ' : '✓ ') + e.title), el('span', 'hint', `${e.text} · ${ago(e.at)}`));
      row.append(info);
      if (e.item && e.item.removable) row.append(btn('Remove from startup', 'ghost', async () => { await call('security', 'remove-startup', { id: e.item.id }); toast('Removed.'); startup(); }));
      ev.append(row);
    }
  }
  $('ts-quick').onclick = async () => { $('ts-quick').textContent = 'Scanning…'; try { const r = await call('security', 'scan', { kind: 'quick' }); toast(r.threats ? `${r.threats} threat(s) found` : r.ok ? 'Quick scan: no threats.' : r.error); } catch (e) { toast(e.message); } $('ts-quick').textContent = 'Quick scan'; sec(); };
  $('ts-full').onclick = async () => { if (!confirm('A full scan checks every file and can take an hour or more. Start it?')) return; call('security', 'scan', { kind: 'full' }).then(() => sec()).catch(e => toast(e.message)); setTimeout(sec, 800); };
  $('ts-file').onclick = async () => {
    $('ts-file').textContent = 'Checking…';
    try { const r = await call('security', 'check-file'); if (r.result) { const x = r.result; alert(`${x.name}\n\n${x.verdict === 'threat' ? '❗ DANGEROUS' : x.verdict === 'warn' ? '⚠️ Be careful' : '✓ Looks clean'}\n\n${x.issues.join('\n') || 'Nothing found.'}`); } } catch (e) { toast(e.message); }
    $('ts-file').textContent = 'Check a file…'; sec();
  };
  $('ts-update').onclick = async () => { $('ts-update').textContent = 'Updating…'; try { sec(await call('security', 'update')); toast('Definitions updated.'); } catch (e) { toast(e.message); } $('ts-update').textContent = 'Update definitions'; };
  async function startup() {
    const box = $('ts-startup-list'); box.textContent = 'Loading…';
    try {
      const { items } = await call('security', 'startup'); box.textContent = '';
      if (!items.length) box.append(el('p', 'hint', 'Nothing starts with this computer (that Violet can see).'));
      for (const i of items) {
        const row = el('div', 'tl-item'); const info = el('div', 'tl-info'); info.append(el('b', '', i.name), el('span', 'hint', `${i.where} · ${i.command.slice(0, 140)}`));
        row.append(info);
        if (i.removable) row.append(btn('Remove', 'ghost', async () => { if (confirm(`Stop "${i.name}" from starting with your computer? (Violet keeps a copy so it can be undone.)`)) { await call('security', 'remove-startup', { id: i.id }); startup(); } }));
        box.append(row);
      }
    } catch (e) { box.textContent = e.message; }
  }
  $('ts-startup-box').addEventListener('toggle', () => { if ($('ts-startup-box').open) startup(); });
  $('ts-threats-box').addEventListener('toggle', async () => {
    if (!$('ts-threats-box').open) return;
    const box = $('ts-threats'); box.textContent = 'Loading…';
    try { const { threats } = await call('security', 'threats'); box.textContent = ''; if (!threats.length) box.append(el('p', 'hint', 'No threats found on this computer.')); for (const t of threats) box.append(el('div', 'tl-item', `${t.handled ? '✓ handled' : '❗ needs action'} · ${t.name} · ${when(t.at)}${t.files.length ? ' · ' + t.files[0] : ''}`)); }
    catch (e) { box.textContent = e.message; }
  });
  $('ts-vt-save').onclick = async () => { try { await call('security', 'vt-key', { key: $('ts-vt').value }); $('ts-vt').value = ''; $('ts-vt-msg').textContent = S.secVirusTotal ? 'Saved (encrypted on this computer).' : 'Removed.'; S = await V.settings.get(); $('ts-vt-msg').textContent = S.secVirusTotal ? 'Saved (encrypted on this computer).' : 'Removed.'; } catch (e) { $('ts-vt-msg').textContent = e.message; } };

  // ================= Home & away =================
  async function home(v) {
    v = v || await call('home', 'view');
    const p = S.presence || {};
    $('th-on').checked = !!p.on;
    $('th-state').textContent = !p.on ? '' : !(p.phones || []).length ? '⚠️ Mark your phone in Network first.' : v.state === 'home' ? `🏠 You're home (since ${when(v.since)})` : v.state === 'away' ? `🚶 You're out (since ${when(v.since)})` : 'Checking…';
    const a = p.arrive || {}, l = p.leave || {};
    $('th-brief').checked = a.brief !== false; $('th-stop').checked = !!l.stopGames; $('th-away').checked = l.awayMode !== false;
    const checks = (box, title, items, sel, key) => {
      box.textContent = ''; if (!items.length) return;
      box.append(el('div', 'tl-sub', title));
      for (const it of items) { const lab = el('label', 'toggle'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = sel.includes(it.id); cb.onchange = () => saveHome(); cb.dataset.key = key; cb.dataset.id = it.id; lab.append(cb, el('span', '', it.label)); box.append(lab); }
    };
    checks($('th-wake'), 'Wake these computers', v.computers.map(c => ({ id: c.host, label: c.name })), a.wake || [], 'arrive.wake');
    const games = (await call('games', 'list').catch(() => ({ servers: [] }))).servers.filter(g => g.managed);
    checks($('th-games-on'), 'Start these game servers', games.map(g => ({ id: g.id, label: g.name })), a.games || [], 'arrive.games');
    const rts = (await V.routines.list().catch(() => [])) || [];
    const rlist = (Array.isArray(rts) ? rts : rts.items || []).map(r => ({ id: r.id, label: r.name || r.title || 'Routine' }));
    checks($('th-rt-arrive'), 'Run these routines', rlist, a.routines || [], 'arrive.routines');
    checks($('th-rt-leave'), 'Run these routines', rlist, l.routines || [], 'leave.routines');
    const log = $('th-log'); log.textContent = '';
    for (const x of v.log.slice(0, 6)) log.append(el('div', 'tl-item', `${x.state === 'home' ? '🏠 Came home' : '🚶 Left'} · ${when(x.at)}${x.how === 'test' ? ' (test)' : ''}${x.done.length ? ' · ' + x.done.join(', ') : ''}`));
  }
  async function saveHome() {
    const pick = (key) => [...document.querySelectorAll(`#tl-home input[data-key="${key}"]:checked`)].map(c => c.dataset.id);
    const p = { ...(S.presence || {}), on: $('th-on').checked,
      arrive: { brief: $('th-brief').checked, wake: pick('arrive.wake'), games: pick('arrive.games'), routines: pick('arrive.routines') },
      leave: { stopGames: $('th-stop').checked, awayMode: $('th-away').checked, routines: pick('leave.routines') } };
    S.presence = p;
    home(await call('home', 'save', p));
  }
  ['th-on', 'th-brief', 'th-stop', 'th-away'].forEach(id => { $(id).onchange = saveHome; });
  $('th-test-home').onclick = async () => { home(await call('home', 'test', { state: 'home' })); toast('Ran the "I\'m home" actions.'); };
  $('th-test-away').onclick = async () => { home(await call('home', 'test', { state: 'away' })); toast('Ran the "I left" actions.'); };
  document.addEventListener('violet-phone-changed', async () => { S = await V.settings.get(); home(); });

  // ================= PC health =================
  function health(v) {
    const box = $('tp-box'); box.textContent = '';
    if (!v.at) { box.append(el('p', 'hint', 'First check runs a minute after Violet starts.')); return; }
    for (const d of v.drives) {
      const row = el('div', 'tl-item' + (d.level === 'bad' ? ' ts-alert' : d.level === 'warn' ? ' unknown' : ''));
      const info = el('div', 'tl-info');
      info.append(el('b', '', `${d.level === 'bad' ? '❗' : d.level === 'warn' ? '⚠️' : '✓'} ${d.name}${d.sizeGB ? ` · ${d.sizeGB >= 1000 ? (d.sizeGB / 1000).toFixed(1) + ' TB' : d.sizeGB + ' GB'}` : ''}`),
        el('span', 'hint', [d.health, d.temp != null ? `${d.temp}°C` : '', d.wear != null ? `${d.wear}% worn` : '', d.hours ? `${Math.round(d.hours / 24)} days powered on` : '', d.errors ? `${d.errors} errors` : '', ...(d.problems || []), d.note || ''].filter(Boolean).join(' · ')));
      row.append(info); box.append(row);
    }
    for (const g of v.gpus || []) {
      const row = el('div', 'tl-item' + (g.old ? ' unknown' : ''));
      const info = el('div', 'tl-info'); info.append(el('b', '', `${g.old ? '⚠️' : '✓'} ${g.name}`), el('span', 'hint', `driver ${g.version}${g.ageDays != null ? ` · ${g.ageDays < 45 ? 'recent' : Math.round(g.ageDays / 30) + ' months old'}` : ''}`));
      row.append(info);
      if (g.old && g.url) row.append(btn('Get the new driver', 'ghost', () => openUrl(g.url)));
      box.append(row);
    }
    box.append(el('p', 'hint', `On for ${v.uptimeDays} day${v.uptimeDays === 1 ? '' : 's'}${v.uptimeDays >= 14 ? ', time for a restart' : ''}${v.cpuTemp != null ? ` · CPU ${v.cpuTemp}°C` : ''} · checked ${ago(v.at)}`));
  }
  $('tp-check').onclick = async () => { $('tp-check').textContent = 'Checking…'; try { health(await call('health', 'check')); } catch (e) { toast(e.message); } $('tp-check').textContent = 'Check now'; };

  // ================= 3D models =================
  // Draw an STL preview (flat-shaded, slightly from above) and save it as the thumbnail
  async function drawStl(id) {
    const { data } = await call('models', 'stl', { id });
    const bin = Uint8Array.from(atob(data), c => c.charCodeAt(0)), dv = new DataView(bin.buffer);
    let tris = [];
    const count = bin.length >= 84 ? dv.getUint32(80, true) : 0;
    if (84 + count * 50 === bin.length) {
      const step = Math.max(1, Math.floor(count / 60000));
      for (let i = 0; i < count; i += step) { const o = 84 + i * 50 + 12; const t = []; for (let v = 0; v < 3; v++) t.push([dv.getFloat32(o + v * 12, true), dv.getFloat32(o + v * 12 + 4, true), dv.getFloat32(o + v * 12 + 8, true)]); tris.push(t); }
    } else {
      const txt = new TextDecoder().decode(bin); const vs = [...txt.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map(m => [+m[1], +m[2], +m[3]]);
      for (let i = 0; i + 2 < vs.length; i += 3) tris.push([vs[i], vs[i + 1], vs[i + 2]]);
      if (tris.length > 60000) { const st = Math.ceil(tris.length / 60000); tris = tris.filter((_, i) => i % st === 0); }
    }
    if (!tris.length) throw new Error('Empty model');
    const W = 240, H = 180, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    const a = -Math.PI / 4, b = Math.PI / 5;
    const rot = ([x, y, z]) => { const x1 = x * Math.cos(a) - y * Math.sin(a), y1 = x * Math.sin(a) + y * Math.cos(a); return [x1, y1 * Math.cos(b) - z * Math.sin(b), y1 * Math.sin(b) + z * Math.cos(b)]; };
    const P = tris.map(t => t.map(rot));
    let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
    for (const t of P) for (const [x, , z] of t) { mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mny = Math.min(mny, z); mxy = Math.max(mxy, z); }
    const sc = 0.86 * Math.min(W / (mxx - mnx || 1), H / (mxy - mny || 1)), ox = W / 2 - sc * (mnx + mxx) / 2, oy = H / 2 + sc * (mny + mxy) / 2;
    P.sort((p, q) => (p[0][1] + p[1][1] + p[2][1]) - (q[0][1] + q[1][1] + q[2][1])).reverse();
    for (const t of P) {
      const u = t[1].map((v, i) => v - t[0][i]), w = t[2].map((v, i) => v - t[0][i]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; const len = Math.hypot(...n) || 1;
      const light = Math.abs((n[0] * 0.3 - n[1] * 0.5 + n[2] * 0.8) / len);
      const k = Math.round(70 + 160 * light);
      g.fillStyle = `rgb(${Math.round(k * 0.78)},${Math.round(k * 0.66)},${k})`; g.strokeStyle = g.fillStyle;
      g.beginPath(); g.moveTo(ox + sc * t[0][0], oy - sc * t[0][2]); g.lineTo(ox + sc * t[1][0], oy - sc * t[1][2]); g.lineTo(ox + sc * t[2][0], oy - sc * t[2][2]); g.closePath(); g.fill(); g.stroke();
    }
    const url = c.toDataURL('image/png');
    await call('models', 'save-thumb', { id, dataUrl: url });
    return url;
  }
  function modelCard(i, inQueue) {
    const card = el('div', 'tm-card');
    const pic = el('div', 'tm-pic'); pic.textContent = i.type.toUpperCase();
    card.append(pic);
    (async () => {
      try {
        const r = await call('models', 'prepare', { id: i.id });
        let src = r.thumb;
        if (!src && i.type === 'stl' && i.size < 40e6) src = await drawStl(i.id).catch(() => '');
        if (src) { pic.textContent = ''; const im = el('img'); im.src = src; im.alt = ''; pic.append(im); }
        if (r.item.info) meta.textContent = `${r.item.info.size.join(' × ')} mm · ${size(i.size)}`;
      } catch { }
    })();
    card.append(el('b', 'tm-name', i.name));
    const meta = el('span', 'hint', `${size(i.size)} · ${ago(i.modified)}`); card.append(meta);
    const tags = el('div', 'tm-tags'); for (const t of i.tags) tags.append(el('span', 'tm-tag', t)); card.append(tags);
    const row = el('div', 'tm-actions');
    row.append(btn('Open', '', () => call('models', 'open', { id: i.id, fromQueue: inQueue }).then(() => { if (inQueue) models(); })));
    if (inQueue) { row.append(btn('↑', 'ghost', async () => queue((await call('models', 'queue-move', { id: i.id, dir: -1 })).queue))); row.append(btn('✕', 'ghost', async () => queue((await call('models', 'queue-remove', { id: i.id })).queue))); }
    else row.append(btn(i.queued ? 'Queued ✓' : '+ Queue', 'ghost', async (b) => { await call('models', 'queue-add', { id: i.id }); b.textContent = 'Queued ✓'; queue((await call('models', 'queue')).queue); }));
    row.append(btn('🏷', 'ghost', async () => { const t = prompt('Tags, separated by commas (like cyd, meshtastic, gifts)', i.tags.join(', ')); if (t === null) return; await call('models', 'tags', { id: i.id, tags: t.split(',') }); models(); }));
    row.append(btn('📁', 'ghost', () => call('models', 'reveal', { id: i.id })));
    card.append(row);
    return card;
  }
  function queue(q) { const box = $('tm-queue'); box.textContent = ''; if (!q.length) box.append(el('p', 'hint', 'Empty. Add models with "+ Queue" (or tell Violet "add the CYD case to my print queue").')); q.forEach(i => box.append(modelCard(i, true))); }
  let mT;
  async function models() {
    const r = await call('models', 'list', { q: $('tm-q').value, tag: $('tm-tag').value, limit: 48 });
    const sel = $('tm-tag'), cur = sel.value; sel.textContent = ''; sel.append(new Option('All tags', '')); for (const t of r.tags) sel.append(new Option(`${t.tag} (${t.count})`, t.tag)); sel.value = cur;
    const box = $('tm-list'); box.textContent = '';
    r.items.forEach(i => box.append(modelCard(i, false)));
    $('tm-count').textContent = r.total > r.items.length ? `Showing ${r.items.length} of ${r.total}. Search to narrow it down.` : r.total ? `${r.total} model${r.total === 1 ? '' : 's'}.` : 'No 3D models found yet. Put some in Documents/Violet/3D models or your Downloads.';
    queue((await call('models', 'queue')).queue);
  }
  $('tm-q').addEventListener('input', () => { clearTimeout(mT); mT = setTimeout(models, 250); });
  $('tm-tag').onchange = models;
  $('tm-lib').onclick = () => call('models', 'library');

  // ================= Game time =================
  function gtime(v) {
    $('tg2-on').checked = v.on;
    const fz = $('tgt-frozen'); fz.textContent = '';
    for (const f of v.frozen) { const row = el('div', 'tl-item ts-alert'); row.append(el('span', 'tl-info', `🧊 ${f.game} isn't responding`), btn('Force close', '', async () => { if (confirm(`Force-close ${f.game}? Unsaved progress is lost.`)) gtime(await call('gametime', 'kill', { pid: f.pid })); })); fz.append(row); }
    const c = $('tgt-chart'), g = c.getContext('2d'), W = c.width, H = c.height; g.clearRect(0, 0, W, H);
    const max = Math.max(60, ...v.days.map(d => d.minutes)), bw = W / v.days.length;
    const css = getComputedStyle(document.body); g.fillStyle = css.getPropertyValue('--accent').trim() || '#a78bfa';
    v.days.forEach((d, i) => { const h = (H - 22) * d.minutes / max; g.globalAlpha = i === v.days.length - 1 ? 1 : 0.6; g.fillRect(i * bw + 3, H - 16 - h, bw - 6, h); });
    g.globalAlpha = 1; g.fillStyle = css.getPropertyValue('--muted').trim() || '#999'; g.font = '10px system-ui';
    v.days.forEach((d, i) => { if (i % 2 === 1 || i === v.days.length - 1) g.fillText(new Date(d.day + 'T12:00').toLocaleDateString([], { weekday: 'narrow' }), i * bw + bw / 2 - 3, H - 3); });
    const today = v.today.reduce((a, x) => a + x.minutes, 0), week = v.week.reduce((a, x) => a + x.minutes, 0);
    stat($('tgt-stats'), [[v.playing.length ? v.playing.map(p => p.game).join(', ') : '–', v.playing.length ? 'playing now' : 'not playing'], [hm(today), 'today'], [hm(week), 'last 7 days']]);
    const box = $('tgt-week'); box.textContent = '';
    for (const x of v.week) box.append(el('div', 'tl-item', `${x.game} · ${hm(x.minutes)}`));
  }

  // ================= Deals =================
  function deals(v) {
    const box = $('td-list'); box.textContent = '';
    if (!v.watches.length) box.append(el('p', 'hint', 'No watches yet. Or just tell Violet: "watch for a used RX 7800 XT under $350".'));
    for (const w of v.watches) {
      const card = el('div', 'tl-game');
      const head = el('div', 'tl-row'); const info = el('div', 'tl-info');
      info.append(el('b', '', `${w.query} · max $${w.target}`), el('span', 'hint', w.running ? 'Searching now…' : w.lastError ? `Last search failed: ${w.lastError}` : w.lastRun ? `Checked ${ago(w.lastRun)} · every ${w.everyHours} h${w.best ? ` · best seen $${(w.best.price + w.best.shipping).toFixed(2)}` : ''}` : 'First search soon…'));
      head.append(info, btn('Search now', 'ghost', async (b) => { b.textContent = '…'; deals(await call('deals', 'run', { id: w.id })); }), btn(w.on ? 'Pause' : 'Resume', 'ghost', async () => deals(await call('deals', 'update', { id: w.id, on: !w.on }))), btn('✕', 'ghost', async () => deals(await call('deals', 'remove', { id: w.id }))));
      card.append(head);
      for (const f of w.found.slice(0, 6)) {
        const row = el('div', 'tl-item' + (f.price + f.shipping <= w.target ? ' td-hit' : ''));
        const i2 = el('div', 'tl-info'); i2.append(el('b', '', `$${(f.price + f.shipping).toFixed(2)}${f.shipping ? ` (incl. $${f.shipping} shipping)` : ''} · ${f.source}`), el('span', 'hint', `${f.title}${f.condition ? ' · ' + f.condition : ''}${f.location ? ' · ' + f.location : ''} · found ${ago(f.seen)}`));
        row.append(i2, btn('Open', 'ghost', () => openUrl(f.url)));
        card.append(row);
      }
      box.append(card);
    }
  }
  $('td-add').onclick = async () => { try { deals(await call('deals', 'add', { query: $('td-q').value, target: $('td-max').value, condition: $('td-cond').value })); $('td-q').value = ''; $('td-max').value = ''; toast('Watching. First search starts now.'); } catch (e) { toast(e.message); } };

  // ================= Photos + recap =================
  async function photos() { const v = await call('photos', 'view'); stat($('tph-stats'), [[v.count.toLocaleString(), 'photos & videos backed up'], [`${v.gb} GB`, 'total'], [v.last ? ago(v.last) : 'never', v.lastName || 'last backup']]); }
  $('tph-open').onclick = () => call('photos', 'open');
  async function recap() {
    const box = $('trc-box');
    try {
      const r = await call('recap', 'get'); box.textContent = '';
      box.append(el('b', 'tl-hello', 'Your last 7 days'));
      if (!r.sections.length) box.append(el('p', 'hint', 'Quiet week so far.'));
      for (const s of r.sections) { const row = el('div', 'tl-bsec' + (s.level !== 'info' ? ' alert' : '')); row.append(el('span', 'tl-bicon', s.icon), el('b', '', s.title), el('span', '', s.text)); box.append(row); }
    } catch (e) { box.textContent = e.message; }
  }
  $('trc-refresh').onclick = recap;

  // ================= Live updates + load =================
  V.labs.on('security:changed', sec);
  V.labs.on('health:changed', health);
  V.labs.on('gametime:changed', gtime);
  V.labs.on('deals:changed', deals);
  V.labs.on('home:changed', () => home());
  async function load() {
    S = await V.settings.get();
    toggle('ts-dl', 'secDownloads', true); toggle('ts-startup', 'secStartup', true);
    toggle('tg2-on', 'gameTime', true); toggle('trc-on', 'recapOn', true);
    await Promise.allSettled([sec(), home(), call('health', 'view').then(health), models(), call('gametime', 'view').then(gtime), call('deals', 'list').then(deals), photos(), recap()]);
    call('security', 'status').then(sec).catch(() => { });
  }
  let loaded = false;
  document.querySelector('.tab[data-tab="tools"]').addEventListener('click', () => { if (!loaded) { loaded = true; load(); } else { sec(); recap(); } });
})();
