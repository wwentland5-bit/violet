// ============================================================
// Violet phone app — Control center, part 2:
// security card, home/away line, weekly recap, print queue,
// game time (force-close a frozen game), deal watch, photo backup.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('msec-card')) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
  const hm = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  async function x(name, body, q) {
    const res = await app.api('/api/x/' + name + (q ? '?' + new URLSearchParams(q) : ''), body ? { method: 'POST', json: body } : undefined);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'The computer said no.');
    return j;
  }
  const soft = (label, fn) => { const b = el('button', 'btn-soft', label); b.type = 'button'; b.addEventListener('click', async () => { const t = b.textContent; b.textContent = '…'; try { await fn(b); app.native({ haptic: 'success' }); } catch (e) { b.textContent = t; alert(e.message); return; } if (b.textContent === '…') b.textContent = t; }); return b; };

  // ---------- Security ----------
  async function sec() {
    try {
      const v = await x('security');
      if (!v.on || !v.status) { $('msec-card').hidden = true; return; }
      $('msec-card').hidden = false;
      const sc = v.score;
      $('msec-card').dataset.level = sc.level;
      $('msec-title').textContent = sc.level === 'good' ? '🛡️ Protected' : sc.level === 'warn' ? '⚠️ Mostly protected' : '❗ Security needs attention';
      $('msec-sub').textContent = v.scanning ? 'scan running…' : v.engine;
      $('msec-issues').textContent = sc.issues.join(' ');
      const box = $('msec-events'); box.textContent = '';
      for (const e of v.events.filter(e => e.level !== 'info').slice(0, 3)) box.append(el('div', 'x-sub', `${e.level === 'alert' ? '❗' : '⚠️'} ${e.title} · ${ago(e.at)}`));
      $('msec-scan').disabled = !!v.scanning;
    } catch { $('msec-card').hidden = true; }
  }
  $('msec-scan').addEventListener('click', async () => { $('msec-scan').textContent = 'Scanning on the computer…'; try { await x('security', { scan: 'quick' }); } catch (e) { alert(e.message); } setTimeout(() => { $('msec-scan').textContent = 'Quick scan'; sec(); }, 1500); });

  // ---------- Home / away + recap ----------
  async function home() { try { const v = await x('home'); $('mb-home').textContent = v.on && v.state !== 'unknown' ? (v.state === 'home' ? '🏠 Home' : '🚶 Away') + ` since ${new Date(v.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''; } catch { } }
  async function recap(show) {
    if (!show && new Date().getDay() !== 0 && new Date().getDay() !== 1) { $('mr-card').hidden = true; return; }    // shows itself Sunday + Monday
    try {
      const r = await x('recap');
      $('mr-card').hidden = false;
      const list = $('mr-list'); list.textContent = '';
      if (!r.sections.length) list.append(el('div', 'mb-row', 'Quiet week.'));
      for (const s of r.sections) { const row = el('div', 'mb-row' + (s.level !== 'info' ? ' alert' : '')); row.append(el('span', '', s.icon), el('span', '', `${s.title}: ${s.text}`)); list.append(row); }
      if (show) $('mr-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch { }
  }
  $('mb-recap-btn').addEventListener('click', () => recap(true));

  // ---------- Print queue ----------
  async function queue() {
    try {
      const v = await x('models');
      $('mq-wrap').hidden = !v.queue.length;
      const box = $('mq-list'); box.textContent = '';
      for (const m of v.queue) {
        const c = el('div', 'mq-card');
        const pic = el('div', 'mq-pic'); if (m.thumb) { const im = el('img'); im.src = m.thumb; im.alt = ''; pic.append(im); } else pic.textContent = m.type.toUpperCase();
        c.append(pic, el('b', '', m.name), el('span', 'x-sub', m.info ? `${m.info.size.join(' × ')} mm` : ''));
        c.append(soft('Open on PC', async (b) => { await x('models', { open: m.id, fromQueue: true }); b.textContent = 'Opened ✓'; setTimeout(queue, 1500); }));
        box.append(c);
      }
    } catch { }
  }

  // ---------- Game time ----------
  async function games() {
    try {
      const v = await x('gametime');
      const week = v.week.reduce((a, g) => a + g.minutes, 0);
      $('mgt-wrap').hidden = !v.on || (!week && !v.playing.length);
      const c = $('mgt-card'); c.textContent = '';
      c.append(el('div', 'pp-top', v.playing.length ? `🎮 Playing ${v.playing.map(p => p.game).join(', ')}` : `🎮 ${hm(v.today.reduce((a, g) => a + g.minutes, 0))} today`));
      c.append(el('div', 'x-sub', `This week ${hm(week)}${v.week.length ? ': ' + v.week.slice(0, 3).map(g => `${g.game} ${hm(g.minutes)}`).join(', ') : ''}`));
      for (const f of v.frozen) {
        const row = el('div', 'x-row'); const info = el('div', 'x-info'); info.append(el('b', '', `🧊 ${f.game} is frozen`), el('span', 'x-sub', 'Not responding for 2+ minutes'));
        row.append(info, soft('Force close', async () => { if (!confirm(`Force-close ${f.game} on your computer? Unsaved progress is lost.`)) return; await x('gametime', { kill: f.pid }); games(); }));
        c.append(row);
      }
    } catch { }
  }

  // ---------- Deals ----------
  async function deals(v) {
    try {
      v = v || await x('deals');
      const box = $('md-list'); box.textContent = '';
      for (const w of v.watches) {
        const hit = w.found.find(f => f.price + f.shipping <= w.target);
        const row = el('div', 'x-row');
        const info = el('div', 'x-info');
        info.append(el('b', '', `${hit ? '🟢 ' : ''}${w.query} · max $${w.target}`), el('span', 'x-sub', w.running ? 'Searching…' : hit ? `$${(hit.price + hit.shipping).toFixed(2)} at ${hit.source}` : w.best ? `Best so far $${(w.best.price + w.best.shipping).toFixed(0)} · checked ${ago(w.lastRun)}` : 'First search running…'));
        row.append(info);
        if (hit) row.append(soft('Open', () => { window.open(hit.url, '_blank'); }));
        row.append(soft('✕', async () => deals(await x('deals', { remove: w.id }))));
        box.append(row);
      }
    } catch { }
  }
  $('md-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await deals(await x('deals', { query: $('md-q').value, target: $('md-max').value })); $('md-q').value = ''; $('md-max').value = ''; app.native({ haptic: 'success' }); }
    catch (err) { alert(err.message); }
  });

  // ---------- Photo backup (iPhone app 1.15+) ----------
  const nativeV = (window.VioletNative && window.VioletNative.version) || '';
  const [maj, min] = nativeV.split('.').map(Number);
  const canBackup = window.VioletNative && window.VioletNative.platform !== 'android' && (maj > 1 || (maj === 1 && min >= 15));
  if (canBackup) {
    $('mph-wrap').hidden = false;
    $('mph-on').checked = localStorage.getItem('violet.photoBackup') === '1';
    $('mph-on').addEventListener('change', () => {
      const on = $('mph-on').checked;
      if (on && !confirm('Back up your photos to this computer?\n\nNew photos and videos (plus the last 30 days) copy over home Wi-Fi when Violet is open. iPhone will ask to allow photo access.')) { $('mph-on').checked = false; return; }
      localStorage.setItem('violet.photoBackup', on ? '1' : '0');
      app.native({ photoBackup: { on, sinceDays: 30 } });
    });
    $('mph-now').addEventListener('click', () => app.native({ photoBackup: { now: true } }));
    // The app reports progress here
    window.__violetPhotos = (s) => {
      const t = s.state === 'running' ? `Backing up… ${s.done} of ${s.total}` : s.state === 'done' ? `Up to date${s.done ? ` (sent ${s.done} just now)` : ''}` :
        s.state === 'cellular' ? 'Waiting for Wi-Fi (no backups over cellular).' : s.state === 'denied' ? 'Photo access is off: iPhone Settings → Violet → Photos → Full Access.' : s.state === 'error' ? `Paused: ${s.error}` : '';
      $('mph-status').textContent = t;
    };
    x('photos').then(v => { if (!$('mph-status').textContent && v.count) $('mph-status').textContent = `${v.count.toLocaleString()} backed up · last ${ago(v.last)}`; }).catch(() => { });
  }

  // ---------- Missions ----------
  const t12 = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const openReports = new Set();
  async function missions(v) {
    try {
      v = v || await x('missions');
      const box = $('mmi-list'); box.textContent = '';
      const list = v.missions.filter(m => m.state === 'active' || m.endedAt > Date.now() - 86400000).slice(0, 6);
      if (!list.length) box.append(el('p', 'x-sub', 'Nothing running. Ask Violet to keep an eye on something.'));
      for (const m of list) {
        const card = el('div', 'pp-card mmi-card' + (m.state === 'active' ? '' : ' off'));
        const last = m.notes[m.notes.length - 1];
        card.append(el('div', 'pp-top', `${m.state !== 'active' ? '✓' : m.lastStatus === 'bad' ? '❗' : m.lastStatus === 'warn' ? '⚠️' : '🎯'} ${m.title}`));
        card.append(el('div', 'x-sub', m.state === 'active' ? `${m.busy ? 'Checking now…' : 'Next check ' + t12(m.nextCheck)} · every ${m.every} min${m.reportAt ? ' · report ' + t12(m.reportAt) : ''}` : (m.endNote || 'Done')));
        if (last) card.append(el('div', 'mmi-last', `${t12(last.at)}: ${last.text}`));
        const rep = m.reports[m.reports.length - 1];
        if (rep) {
          const d = el('details'); if (openReports.has(m.id)) d.open = true; d.addEventListener('toggle', () => d.open ? openReports.add(m.id) : openReports.delete(m.id));
          d.append(el('summary', '', `📋 Report (${t12(rep.at)})`), el('div', 'mmi-report', rep.text.replace(/\*\*/g, '')));
          card.append(d);
        }
        if (m.state === 'active') {
          const row = el('div', 'cc-row');
          row.append(soft('Report now', async (b) => { missions(await x('missions', { report: m.id })); b.textContent = 'Writing…'; }), soft('Stop', async () => missions(await x('missions', { stop: m.id }))));
          card.append(row);
        }
        box.append(card);
      }
    } catch { }
  }
  $('mmi-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      missions(await x('missions', { create: { goal: $('mmi-goal').value, every: Number($('mmi-every').value), report: $('mmi-report').value } }));
      $('mmi-goal').value = ''; $('mmi-report').value = ''; $('mmi-form').closest('details').open = false; app.native({ haptic: 'success' });
    } catch (err) { alert(err.message); }
  });
  setInterval(() => { if (!document.hidden && !$('cc-panel').closest('[hidden]')) missions(); }, 20000);

  // ---------- Answer style (mode) ----------
  async function mode() { try { const r = await x('mode'); $('mmode').value = r.mode || 'normal'; } catch { } }
  $('mmode').addEventListener('change', async () => { try { await x('mode', { mode: $('mmode').value }); app.native({ haptic: 'light' }); } catch (e) { alert(e.message); } });

  // ---------- Enclosure sensors ----------
  async function sensorsCard() {
    try {
      const v = await x('sensors');
      $('msn-wrap').hidden = !v.sensors.length;
      const box = $('msn-list'); box.textContent = '';
      for (const s of v.sensors) {
        const card = el('div', 'pp-card msn-card' + (s.problems.length || (s.error && !s.at) ? ' warn' : ''));
        const top = el('div', 'msn-top'); top.append(el('b', 'msn-temp', s.temp != null ? `${s.temp}°${v.unit}` : '–'), el('span', 'msn-hum', s.hum != null ? `${s.hum}%` : ''), el('span', 'msn-name', s.name));
        card.append(top);
        card.append(el('div', 'x-sub', s.error ? `⚠️ ${s.error}` : s.problems.length ? '⚠️ ' + s.problems.join(', ') : `Updated ${ago(s.at)}`));
        // 24 h temperature line
        const pts = s.hist.filter(p => p.temp != null);
        if (pts.length > 1) {
          const c = el('canvas', 'msn-chart'); c.width = 600; c.height = 90; card.append(c);
          const g = c.getContext('2d'); const mn = Math.min(...pts.map(p => p.temp)), mx = Math.max(...pts.map(p => p.temp)), t0 = pts[0].t, t1 = pts[pts.length - 1].t;
          g.strokeStyle = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#a78bfa'; g.lineWidth = 4; g.beginPath();
          pts.forEach((p, i) => { const X = 6 + 588 * (p.t - t0) / Math.max(1, t1 - t0), Y = 84 - 78 * (p.temp - mn) / Math.max(0.5, mx - mn); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
        }
        box.append(card);
      }
    } catch { }
  }
  // Ask on PC with a photo from the library (screenshots too)
  $('spc-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const q = prompt('Question for Violet on your PC (or leave empty to just attach it there):', ''); if (q === null) return;
    try {
      const bmp = await createImageBitmap(f); const sc = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      await x('pcchat', { text: q.trim(), image: c.toDataURL('image/jpeg', 0.85), send: !!q.trim() });
      app.native({ haptic: 'success' }); alert(q.trim() ? 'Sent. The answer shows up on your PC.' : 'It\'s in the chat box on your PC.');
    } catch (err) { alert('Couldn\'t send: ' + err.message); }
  });

  // ---------- Refresh when the Control center opens ----------
  function all() { mode(); sensorsCard(); missions(); sec(); home(); recap(false); queue(); games(); deals(); }
  const open = $('btn-personalize');
  if (open) open.addEventListener('click', all);
  setTimeout(() => { home(); recap(false); }, 3500);
})();
