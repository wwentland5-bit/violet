// ============================================================
// Violet phone app — Control center extras:
//   Routines (run / pause / quick add), Server (stats + Docker),
//   Card collection, Memory (see / add / forget)
// Everything loads when the Control center opens.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('x-routines')) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  async function call(path, body) {
    const res = await app.api(path, body ? { method: 'POST', json: body } : undefined);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'That didn\'t work.');
    return j;
  }
  const ago = (t) => { if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  const fail = (box, err) => { box.innerHTML = ''; box.append(el('p', 'sheet-hint', err.message)); };

  // ---------- Routines ----------
  function renderRoutines(r) {
    const box = $('x-routines'); box.innerHTML = '';
    if (!r.items.length) { box.append(el('p', 'sheet-hint', 'No routines yet.')); return; }
    if (!r.push) box.append(el('p', 'sheet-hint', 'Tip: turn on phone notifications on the computer (Settings → General → Routines) to get results with the app closed.'));
    for (const it of r.items) {
      const row = el('div', 'x-row' + (it.enabled ? '' : ' off'));
      const info = el('div', 'x-info');
      info.append(el('b', '', it.name), el('span', 'x-sub', `${it.scheduleText}${it.runs && it.runs[0] ? ' · ' + ago(it.runs[0].at) + ': ' + it.runs[0].text : ''}`));
      const run = el('button', 'btn-soft', it.running ? '…' : 'Run');
      run.addEventListener('click', async () => { run.textContent = '…'; run.disabled = true; try { renderRoutines(await call('/api/routines', { run: it.id })); } catch (e) { run.textContent = 'Run'; alert(e.message); } });
      const tog = el('button', 'btn-soft', it.enabled ? 'Pause' : 'Resume');
      tog.addEventListener('click', async () => { try { renderRoutines(await call('/api/routines', { toggle: it.id, enabled: !it.enabled })); } catch (e) { alert(e.message); } });
      row.append(info, run, tog); box.append(row);
    }
  }
  async function loadRoutines() { try { renderRoutines(await call('/api/routines')); } catch (e) { fail($('x-routines'), e); } }
  $('x-rt-brief').addEventListener('click', async () => {
    try { renderRoutines(await call('/api/routines', { add: { name: 'Morning summary', schedule: 'daily 07:00', prompt: 'Give me a short morning summary: today\'s weather where I live, my reminders for today, and anything worth knowing.' } })); app.native({ haptic: 'success' }); }
    catch (e) { alert(e.message); }
  });
  $('x-rt-price').addEventListener('click', async () => {
    const item = prompt('What should Violet watch? (e.g. "RX 9070 at Micro Center")'); if (!item) return;
    const price = prompt('Tell you when it\'s under how many dollars?'); if (!price) return;
    try {
      renderRoutines(await call('/api/routines', { add: { name: `${item.slice(0, 40)} under $${price}`, schedule: 'every 3 hours', notify: 'alert',
        prompt: `Check the current price of ${item}. If it is under $${price}, tell me the price, the store and a link.` } }));
      app.native({ haptic: 'success' });
    } catch (e) { alert(e.message); }
  });

  // ---------- Server ----------
  function renderServer(s) {
    const st = s.stats || {}, box = $('x-stats'); box.innerHTML = '';
    const tile = (big, small) => { const d = el('div'); d.append(el('b', '', big), el('span', '', small)); box.append(d); };
    tile(st.cpuPercent != null ? `${st.cpuPercent}%` : '—', 'CPU' + (st.cpuTempC ? ` · ${st.cpuTempC}°C` : ''));
    tile(st.memTotalGB ? `${st.memUsedGB}/${st.memTotalGB}` : '—', 'RAM (GB)');
    tile(st.disk ? `${st.disk.freeGB} GB` : '—', 'disk free');
    tile(st.uptimeHours != null ? (st.uptimeHours > 48 ? `${Math.round(st.uptimeHours / 24)} d` : `${st.uptimeHours} h`) : '—', 'up');
    const dk = $('x-docker'); dk.innerHTML = '';
    if (s.dockerError) { dk.append(el('p', 'sheet-hint', /isn't installed/.test(s.dockerError) ? 'No Docker on this computer.' : s.dockerError)); return; }
    if (!s.containers.length) { dk.append(el('p', 'sheet-hint', 'Docker is running, no containers.')); return; }
    if (!s.canManage) dk.append(el('p', 'sheet-hint', 'To restart containers from here, turn on "Let my phone manage Docker" on the computer (Settings → Phone).'));
    for (const c of s.containers.slice(0, 30)) {
      const row = el('div', 'x-row');
      const info = el('div', 'x-info');
      const dot = el('i', 'x-dot ' + (c.state === 'running' ? 'up' : 'down'));
      const name = el('b'); name.append(dot, document.createTextNode(' ' + c.name));
      info.append(name, el('span', 'x-sub', `${c.status} · ${c.image}`));
      row.append(info);
      if (s.canManage) {
        const act = c.state === 'running' ? 'restart' : 'start';
        const b = el('button', 'btn-soft', act === 'restart' ? 'Restart' : 'Start');
        b.addEventListener('click', async () => {
          if (!(await app.confirmIdentity(`${act === 'restart' ? 'Restart' : 'Start'} ${c.name}`))) return;
          b.textContent = '…'; b.disabled = true;
          try { await call('/api/server', { action: act, name: c.name }); app.native({ haptic: 'success' }); loadServer(); }
          catch (e) { b.textContent = 'Retry'; b.disabled = false; alert(e.message); }
        });
        row.append(b);
      }
      dk.append(row);
    }
  }
  async function loadServer() { try { renderServer(await call('/api/server')); } catch (e) { fail($('x-docker'), e); } }

  // ---------- Cards ----------
  function renderCards(s) {
    const box = $('x-cards'); box.innerHTML = '';
    if (!s.count) { box.append(el('p', 'sheet-hint', 'No cards yet. Open the camera (next to the message box) → Scan card.')); return; }
    box.append(el('p', 'x-sum', `${s.count} card${s.count === 1 ? '' : 's'} · about $${s.low}–$${s.high} ungraded${s.gradeCandidates ? ` · ${s.gradeCandidates} worth grading` : ''}`));
    for (const c of s.recent) {
      const row = el('div', 'x-row');
      const info = el('div', 'x-info'); info.append(el('b', '', c.title), el('span', 'x-sub', [c.value, c.grade === 'yes' ? 'grade it' : ''].filter(Boolean).join(' · ')));
      const del = el('button', 'x-x', '×'); del.setAttribute('aria-label', `Remove ${c.title}`);
      del.addEventListener('click', async () => { if (confirm(`Remove ${c.title}?`)) { try { renderCards(await call('/api/cards', { remove: c.id })); } catch (e) { alert(e.message); } } });
      row.append(info, del); box.append(row);
    }
    box.append(el('p', 'sheet-hint', 'Spreadsheet on the computer: Documents → Violet → Card collection.csv'));
  }
  async function loadCards() { try { renderCards(await call('/api/cards')); } catch (e) { fail($('x-cards'), e); } }

  // ---------- Memory ----------
  function renderMemory(r) {
    const box = $('x-memory'); box.innerHTML = '';
    if (!r.items.length) { box.append(el('p', 'sheet-hint', 'Nothing remembered yet.')); return; }
    for (const m of r.items.slice(0, 80)) {
      const row = el('div', 'x-row');
      const info = el('div', 'x-info'); info.append(el('span', 'x-mem', m.text), el('span', 'x-sub', [m.category, ago(m.created)].filter(Boolean).join(' · ')));
      const del = el('button', 'x-x', '×'); del.setAttribute('aria-label', 'Forget this');
      del.addEventListener('click', async () => { try { renderMemory(await call('/api/memory', { remove: m.id })); app.native({ haptic: 'light' }); } catch (e) { alert(e.message); } });
      row.append(info, del); box.append(row);
    }
  }
  async function loadMemory() { try { renderMemory(await call('/api/memory')); } catch (e) { fail($('x-memory'), e); } }
  $('x-mem-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = $('x-mem-input').value.trim(); if (!t) return;
    try { renderMemory(await call('/api/memory', { add: t })); $('x-mem-input').value = ''; app.native({ haptic: 'success' }); } catch (err) { alert(err.message); }
  });

  const open = $('btn-personalize');
  if (open) open.addEventListener('click', () => { loadRoutines(); loadServer(); loadCards(); loadMemory(); });
})();
