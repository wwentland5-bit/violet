// Settings → Tools (part 3): Ask my files, Sensors, Downloads cleaner.
(function () {
  const V = window.violet;
  if (!V || !V.labs || !document.getElementById('tl-files')) return;
  const $ = (id) => document.getElementById(id);
  const call = async (name, action, body) => { const r = await V.labs.call(name, action, body || {}); if (!r.ok) throw new Error(r.error || 'Something went wrong.'); return r; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const toast = (msg) => { let t = $('tl-toast'); if (!t) { t = el('div', 'tl-toast'); t.id = 'tl-toast'; document.body.append(t); } t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500); };
  const btn = (label, cls, fn) => { const b = el('button', 'btn small ' + (cls || 'ghost'), label); b.addEventListener('click', async () => { b.disabled = true; try { await fn(b); } catch (e) { toast(e.message); } finally { b.disabled = false; } }); return b; };
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
  const size = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  const stat = (box, items) => { box.textContent = ''; for (const [n, l] of items) { const d = el('div', 'tl-stat'); d.append(el('b', '', n), el('span', '', l)); box.append(d); } };
  let S = {};
  const setting = (patch) => { Object.assign(S, patch); return V.settings.set(patch); };

  // ================= Ask my files =================
  function filesStatus(st) {
    stat($('tf-stats'), [[st.files.toLocaleString(), 'files'], [st.chunks.toLocaleString(), 'passages'], [st.meaning ? `${Math.round(100 * st.meaning / Math.max(1, st.chunks))}%` : 'off', st.meaning ? `meaning search (${st.model})` : 'meaning search'],
      [st.building ? `${st.done}/${st.total}` : st.at ? ago(st.at) : 'never', st.building ? 'updating…' : 'last update']]);
    const box = $('tf-folders'); box.textContent = '';
    if (!st.folders.length) box.append(el('p', 'hint', 'No folders yet. Add the folders with your manuals, notes and projects.'));
    for (const f of st.folders) { const r = el('div', 'tl-item'); r.append(el('span', 'tl-info', '📁 ' + f), btn('Remove', 'ghost', async () => filesStatus(await call('files', 'remove-folder', { folder: f })))); box.append(r); }
    if (st.error) box.append(el('p', 'tl-note', '⚠️ ' + st.error));
    if (st.building) setTimeout(() => call('files', 'status').then(filesStatus).catch(() => { }), 2500);
  }
  async function askFiles() {
    const q = $('tf-q').value.trim(); if (!q) return;
    const box = $('tf-results'); box.textContent = 'Searching…';
    try {
      const { results } = await call('files', 'search', { q });
      box.textContent = '';
      if (!results.length) { box.append(el('p', 'hint', 'Nothing matching in your files. Try other words, or add the folder it\'s in.')); return; }
      for (const r of results) {
        const card = el('div', 'tf-hit');
        const head = el('div', 'tl-row'); head.append(el('b', 'tl-info', r.name), el('span', 'hint', r.sem ? `match ${Math.round(r.sem * 100)}%` : 'keyword match'), btn('Show file', 'ghost', () => call('files', 'open', { file: r.file })));
        card.append(head, el('div', 'hint', r.file), el('p', 'tf-text', r.text.length > 600 ? r.text.slice(0, 600) + '…' : r.text));
        box.append(card);
      }
    } catch (e) { box.textContent = e.message; }
  }
  $('tf-go').onclick = askFiles;
  $('tf-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') askFiles(); });
  $('tf-add').onclick = async () => filesStatus(await call('files', 'add-folder'));
  $('tf-build').onclick = async () => { filesStatus(await call('files', 'build')); toast('Updating the index…'); };

  // ================= Sensors =================
  function spark(canvas, pts, key, color) {
    const g = canvas.getContext('2d'), W = canvas.width, H = canvas.height; g.clearRect(0, 0, W, H);
    const v = pts.filter(p => p[key] != null); if (v.length < 2) return;
    const min = Math.min(...v.map(p => p[key])), max = Math.max(...v.map(p => p[key])), t0 = v[0].t, t1 = v[v.length - 1].t;
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
    v.forEach((p, i) => { const x = 4 + (W - 8) * (p.t - t0) / Math.max(1, t1 - t0), y = H - 6 - (H - 12) * (p[key] - min) / Math.max(0.5, max - min); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }
  function sensors(v) {
    const box = $('ts2-list'); box.textContent = '';
    if (!v.sensors.length) box.append(el('p', 'hint', 'No sensors yet. Flash the ESP32 sketch, then add its address below.'));
    const css = getComputedStyle(document.body), accent = css.getPropertyValue('--accent').trim() || '#a78bfa';
    for (const s of v.sensors) {
      const card = el('div', 'tl-game ts2-card' + (s.problems.length ? ' warn' : '') + (s.error && !s.at ? ' bad' : ''));
      const head = el('div', 'tl-row');
      const big = el('div', 'ts2-big'); big.append(el('b', '', s.temp != null ? `${s.temp}°${v.unit}` : '–'), el('span', '', s.hum != null ? `${s.hum}%` : ''));
      const info = el('div', 'tl-info');
      const rng = [s.minT != null || s.maxT != null ? `temp ${s.minT ?? '…'}–${s.maxT ?? '…'}°` : '', s.minH != null || s.maxH != null ? `humidity ${s.minH ?? '…'}–${s.maxH ?? '…'}%` : ''].filter(Boolean).join(' · ');
      info.append(el('b', '', s.name), el('span', 'hint', `${s.error ? '⚠️ ' + s.error : s.at ? 'updated ' + ago(s.at) : 'waiting…'}${rng ? ' · range ' + rng : ''} · ${s.url}`));
      head.append(big, info, btn('✕', 'ghost', async () => { if (confirm(`Remove ${s.name}?`)) sensors(await call('sensors', 'remove', { id: s.id })); }));
      card.append(head);
      for (const p of s.problems) card.append(el('p', 'tl-note', '⚠️ ' + p));
      const row = el('div', 'ts2-charts');
      const c1 = el('canvas'); c1.width = 300; c1.height = 60; const c2 = el('canvas'); c2.width = 300; c2.height = 60;
      const w1 = el('div'); w1.append(el('span', 'hint', 'Temperature, 24 h'), c1); const w2 = el('div'); w2.append(el('span', 'hint', 'Humidity, 24 h'), c2);
      row.append(w1, w2); card.append(row);
      spark(c1, s.hist, 'temp', accent); spark(c2, s.hist, 'hum', '#5bc0eb');
      box.append(card);
    }
  }
  const sensorBody = () => ({ name: $('ts2-name').value, url: $('ts2-url').value, minT: $('ts2-mint').value, maxT: $('ts2-maxt').value, minH: $('ts2-minh').value, maxH: $('ts2-maxh').value });
  $('ts2-test').onclick = async (e) => { e.preventDefault(); $('ts2-msg').textContent = 'Asking the sensor…'; try { const r = await call('sensors', 'test', { url: $('ts2-url').value }); $('ts2-msg').textContent = r.ok ? `✓ It answered: ${r.temp != null ? r.temp + '°' + r.unit : ''}${r.hum != null ? ', ' + r.hum + '%' : ''}` : `✗ ${r.error} (${r.url})`; } catch (err) { $('ts2-msg').textContent = err.message; } };
  $('ts2-save').onclick = async () => { try { sensors(await call('sensors', 'save', sensorBody())); $('ts2-add').open = false; ['ts2-name', 'ts2-url', 'ts2-mint', 'ts2-maxt', 'ts2-minh', 'ts2-maxh'].forEach(id => { $(id).value = ''; }); $('ts2-msg').textContent = ''; toast('Sensor added.'); } catch (e) { $('ts2-msg').textContent = e.message; } };
  $('ts2-fw').onclick = async () => { const r = await call('sensors', 'firmware'); toast('Opened the folder with the sketch: open violet-sensor.ino in Arduino IDE.'); void r; };
  $('ts2-unit').onchange = async () => { await setting({ tempUnit: $('ts2-unit').value }); setTimeout(async () => sensors(await call('sensors', 'list')), 1500); };

  // ================= Downloads cleaner =================
  function tidy(v) {
    $('tt-on').checked = v.on; $('tt-auto').checked = v.auto; $('tt-days').value = String(v.days);
    $('tt-undo').disabled = !v.canUndo;
    const box = $('tt-box'); box.textContent = '';
    if (v.last && v.last.at) box.append(el('p', 'hint', v.last.undone ? `Last tidy (${ago(v.last.at)}) was undone.` : `Last tidy ${ago(v.last.at)}: moved ${v.last.moved} file${v.last.moved === 1 ? '' : 's'}${v.last.skipped ? `, ${v.last.skipped} skipped (in use)` : ''}.`));
    const p = v.plan; if (!p) return;
    const sum = Object.entries(p.byFolder).map(([k, n]) => `${n} → ${k}`).join(' · ');
    box.append(el('p', '', p.moves.length ? `Preview (${ago(p.at)}): ${p.moves.length} file${p.moves.length === 1 ? '' : 's'} older than ${p.olderThanDays} days to sort: ${sum}` : `Nothing to sort (no files older than ${p.olderThanDays} days at the top of Downloads).`));
    if (p.dupes.length || p.huge.length) box.append(el('p', 'hint', `Worth a look: about ${size(p.freeBytes || p.freeableGB * 1e9)} you could free. These are only moved to the Recycle Bin if you click.`));
    for (const d of p.dupes.slice(0, 15)) for (const x of d.extra) {
      const r = el('div', 'tl-item'); const info = el('div', 'tl-info');
      info.append(el('b', '', `Duplicate: ${x.name}`), el('span', 'hint', `${size(x.size)} · same as ${d.keep.split(/[\\/]/).pop()} (kept)`));
      r.append(info, btn('Recycle Bin', 'ghost', async () => tidy(await call('tidy', 'trash', { path: x.path })))); box.append(r);
    }
    for (const h of p.huge.slice(0, 10)) {
      const r = el('div', 'tl-item'); const info = el('div', 'tl-info');
      info.append(el('b', '', `Big old file: ${h.name}`), el('span', 'hint', `${size(h.size)} · last changed ${ago(h.mtime)}`));
      r.append(info, btn('Recycle Bin', 'ghost', async () => { if (confirm(`Move ${h.name} (${size(h.size)}) to the Recycle Bin?`)) tidy(await call('tidy', 'trash', { path: h.path })); })); box.append(r);
    }
  }
  $('tt-plan').onclick = async () => { $('tt-plan').textContent = 'Looking…'; try { tidy(await call('tidy', 'plan')); } catch (e) { toast(e.message); } $('tt-plan').textContent = 'Preview'; };
  $('tt-apply').onclick = async () => { try { const r = await call('tidy', 'apply'); tidy(r); toast(`Moved ${r.result.moved} file${r.result.moved === 1 ? '' : 's'}. You can undo it.`); } catch (e) { toast(e.message); } };
  $('tt-undo').onclick = async () => { const r = await call('tidy', 'undo'); tidy(r); toast(`Put ${r.undone} file${r.undone === 1 ? '' : 's'} back.`); };
  $('tt-open').onclick = () => call('tidy', 'open');
  ['tt-on', 'tt-auto'].forEach(id => { $(id).onchange = () => setting({ [id === 'tt-on' ? 'tidyOn' : 'tidyAuto']: $(id).checked }); });
  $('tt-days').onchange = () => setting({ tidyDays: Number($('tt-days').value) });

  // ================= Load =================
  V.labs.on('sensors:changed', sensors);
  async function load() {
    S = await V.settings.get();
    $('tf-on').checked = S.ragOn !== false; $('tf-embed').checked = S.ragEmbed !== false;
    $('tf-on').onchange = () => setting({ ragOn: $('tf-on').checked });
    $('tf-embed').onchange = () => setting({ ragEmbed: $('tf-embed').checked });
    $('ts2-unit').value = S.tempUnit === 'C' ? 'C' : 'F';
    await Promise.allSettled([call('files', 'status').then(filesStatus), call('sensors', 'list').then(sensors), call('tidy', 'view').then(tidy)]);
  }
  let loaded = false;
  document.querySelector('.tab[data-tab="tools"]').addEventListener('click', () => { if (!loaded) { loaded = true; load(); } });
})();
