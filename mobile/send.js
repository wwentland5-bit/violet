// ============================================================
// Violet phone app — Send between devices
//   → computer: text/links (land on its clipboard), photos and files (Downloads/Violet)
//   ← computer: things it sent you (copy, open, or save)
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('sx-form')) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const size = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  const flash = (t) => { const p = $('sx-progress'); p.hidden = false; p.querySelector('i').style.width = '100%'; p.querySelector('span').textContent = t; setTimeout(() => { p.hidden = true; }, 3500); };

  async function sendText(t) {
    t = String(t || '').trim(); if (!t) return;
    const res = await app.api('/api/send/text', { method: 'POST', json: { text: t } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'Couldn\'t send.');
    app.native({ haptic: 'success' });
    flash(j.item && j.item.kind === 'link' ? 'Link sent: it\'s on your computer\'s clipboard.' : 'Sent: it\'s on your computer\'s clipboard.');
  }
  $('sx-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await sendText($('sx-text').value); $('sx-text').value = ''; } catch (err) { flash(err.message); }
  });
  $('sx-paste').addEventListener('click', async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (!t) return flash('Your clipboard is empty (or has a picture: use Send photos).');
      await sendText(t);
    } catch { flash('Allow pasting when your phone asks, or paste into the box above.'); }
  });

  // Files: one at a time with a progress bar (XHR shows upload progress, fetch can't)
  function upload(file) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/send/file?name=' + encodeURIComponent(file.name || 'photo.jpg'));
      x.setRequestHeader('Authorization', 'Bearer ' + app.authToken());
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      const p = $('sx-progress'); p.hidden = false;
      x.upload.onprogress = (e) => { if (e.lengthComputable) { p.querySelector('i').style.width = Math.round(100 * e.loaded / e.total) + '%'; p.querySelector('span').textContent = `Sending ${file.name}… ${Math.round(100 * e.loaded / e.total)}%`; } };
      x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch { } x.status === 200 ? resolve(j) : reject(new Error(j.error || 'Upload failed.')); };
      x.onerror = () => reject(new Error('Lost the connection to your computer.'));
      x.send(file);
    });
  }
  $('sx-files').addEventListener('change', async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    let ok = 0;
    for (const f of files) {
      try { await upload(f); ok++; } catch (err) { flash(`${f.name}: ${err.message}`); return; }
    }
    app.native({ haptic: 'success' });
    flash(`Sent ${ok} file${ok === 1 ? '' : 's'} to Downloads/Violet on your computer.`);
  });

  // ----- From the computer -----
  let seen = new Set(JSON.parse(localStorage.getItem('violet.sx.seen') || '[]'));
  async function fetchFile(it) {
    const res = await app.api('/api/outbox/file?id=' + encodeURIComponent(it.id));
    if (!res.ok) throw new Error('That file is gone from the computer.');
    const blob = await res.blob();
    return new File([blob], it.name, { type: blob.type || 'application/octet-stream' });
  }
  async function got(it) { try { await app.api('/api/outbox/got', { method: 'POST', json: { id: it.id } }); } catch { } }
  function render(items) {
    const box = $('sx-in'); box.innerHTML = '';
    $('sx-in-h').hidden = !items.length;
    for (const it of items.slice(0, 10)) {
      const row = el('div', 'x-row');
      const info = el('div', 'x-info');
      info.append(el('b', '', it.kind === 'file' ? it.name : it.text.slice(0, 120)), el('span', 'x-sub', it.kind === 'file' ? size(it.size) : it.kind === 'link' ? 'link' : 'text'));
      row.append(info);
      if (it.kind === 'file') {
        const b = el('button', 'btn-soft', 'Save');
        b.addEventListener('click', async () => {
          b.textContent = '…';
          try {
            const f = await fetchFile(it);
            if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f] });   // Save to Files / Photos
            else { const a = el('a'); a.href = URL.createObjectURL(f); a.download = it.name; document.body.append(a); a.click(); a.remove(); }
            got(it); b.textContent = 'Saved';
          } catch (err) { b.textContent = 'Save'; if (err && err.name !== 'AbortError') flash(err.message); }
        });
        row.append(b);
      } else {
        const c = el('button', 'btn-soft', 'Copy');
        c.addEventListener('click', async () => { try { await navigator.clipboard.writeText(it.text); c.textContent = 'Copied'; app.native({ haptic: 'success' }); got(it); } catch { flash('Couldn\'t copy. Press and hold the text instead.'); } });
        row.append(c);
        if (it.kind === 'link') { const o = el('button', 'btn-soft', 'Open'); o.addEventListener('click', () => { got(it); window.open(it.text, '_blank'); }); row.append(o); }
      }
      box.append(row);
    }
  }
  async function check(openSheet) {
    try {
      const res = await app.api('/api/outbox'); if (!res.ok) return;
      const { items } = await res.json();
      render(items);
      const fresh = items.filter((i) => !i.got && !seen.has(i.id));
      if (fresh.length && !openSheet) {
        const b = $('sx-banner');
        const f = fresh[0];
        b.textContent = `📥 From your computer: ${f.kind === 'file' ? f.name : f.text.slice(0, 60)}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ''}`;
        b.hidden = false;
        app.native({ haptic: 'light' });
      }
      if (openSheet) { items.forEach((i) => seen.add(i.id)); localStorage.setItem('violet.sx.seen', JSON.stringify([...seen].slice(-200))); }
    } catch { /* computer offline */ }
  }
  window.VioletSend = { check };
  $('sx-banner').addEventListener('click', () => { $('sx-banner').hidden = true; const o = $('btn-personalize'); if (o) o.click(); });
  const open = $('btn-personalize');
  if (open) open.addEventListener('click', () => { $('sx-banner').hidden = true; check(true); });
  // ----- 3D printer (status only; set up on the computer) -----
  const left = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  async function printer() {
    try {
      const res = await app.api('/api/printer'); if (!res.ok) return;
      const s = await res.json();
      $('pp-wrap').hidden = !s.on;
      if (!s.on) return;
      $('pp-card').dataset.state = s.state || '';
      $('pp-state').textContent = s.connected ? s.stateText : 'Not connected';
      $('pp-job').textContent = s.connected ? (s.job || '') : (s.error || 'Trying…');
      const pct = s.printing || s.state === 'FINISH' ? s.percent : 0;
      $('pp-bar').style.width = pct + '%';
      $('pp-pct').textContent = s.printing ? `${s.percent}% · ${left(s.minutesLeft)} left` : s.state === 'FINISH' ? 'Done' : '';
      const bits = [];
      if (s.printing && s.finishAt) bits.push('Done around ' + new Date(s.finishAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      if (s.printing && s.layers) bits.push(`layer ${s.layer}/${s.layers}`);
      if (s.nozzle != null) bits.push(`nozzle ${s.nozzle}°C`);
      if (s.bed != null) bits.push(`bed ${s.bed}°C`);
      $('pp-meta').textContent = bits.join('  ·  ');
    } catch { }
  }
  let prTimer = null;
  if (open) open.addEventListener('click', () => { printer(); clearInterval(prTimer); prTimer = setInterval(() => { if (!document.hidden) printer(); }, 10000); });
  setTimeout(printer, 2500);
  setInterval(() => { if (!document.hidden) check(false); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(false); });
  setTimeout(() => check(false), 3000);
})();
