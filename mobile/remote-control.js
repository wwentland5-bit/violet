// ============================================================
// Violet phone app — Control center (the "Control" tab of the sheet)
// Talks to /api/control on the computer (control.js there).
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  let state = null;

  const status = (t, bad) => { $('cc-status').textContent = t || ''; $('cc-status').classList.toggle('bad', !!bad); };
  const friendly = (err) => (err && err.message === 'Failed to fetch' ? 'Can\'t reach the computer.' : (err && err.message) || 'That didn\'t work.');

  async function call(path, body) {
    const res = await app.api(path, body === undefined ? undefined : { method: 'POST', json: body });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'That didn\'t work.');
    return j;
  }

  // Change a setting on the computer and redraw
  async function post(patch) {
    try { state = await call('/api/control', patch); render(); status(patch.useRemoteLocal ? 'Switched to the shared local AI.' : patch.stopRemoteLocal ? 'Back to this computer\'s own AI.' : ''); app.native({ haptic: 'success' }); }
    catch (err) { status(friendly(err), true); }
  }

  // ---------- Tabs ----------
  document.querySelectorAll('.sheet-tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.sheet-tabs button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)); });
    $('cc-panel').hidden = b.dataset.tab !== 'cc';
    $('pz-panel').hidden = b.dataset.tab !== 'pz';
  }));

  // ---------- Show the computer's state ----------
  function render() {
    if (!state) return;
    $('cc-pc-name').textContent = state.pc.name;
    $('cc-pc-sub').textContent = `${state.pc.os} · Violet ${state.pc.version}${state.serverMode ? ' · server mode' : ''}`;
    $('cc-media').hidden = !state.can.media;
    $('cc-cancel-shutdown').hidden = !state.can.cancelShutdown;
    $('cc-server').hidden = !state.serverMode;
    document.querySelectorAll('.cc-seg[data-key]').forEach((seg) => {
      const key = seg.dataset.key;
      const order = ['off', 'view', 'control'];
      seg.querySelectorAll('button').forEach((b) => {
        b.classList.toggle('on', state[key] === b.dataset.v);
        // Screen access can only go down from the phone
        b.disabled = key === 'phoneScreen' && order.indexOf(b.dataset.v) > order.indexOf(state.phoneScreen);
      });
    });
    // Shared local AI: "using GAMING-PC's" / offers from your other computers
    const box = $('cc-local');
    box.innerHTML = '';
    const offers = state.localOffers || [];
    box.hidden = !state.localRemote && !offers.length;
    if (state.localRemote) {
      const p = document.createElement('p');
      p.textContent = `Using ${state.localRemote.name}'s local AI (${state.localModel || 'model'})`;
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Use this computer\'s own again';
      b.addEventListener('click', () => post({ stopRemoteLocal: true }));
      box.append(p, b);
    }
    for (const o of offers.slice(0, 3)) {
      const p = document.createElement('p');
      p.textContent = `${o.name} is sharing its local AI${o.model ? ` (${o.model})` : ''}. Use it on ${state.pc.name}?`;
      const b = document.createElement('button'); b.type = 'button'; b.textContent = `Use ${o.name}'s AI`;
      b.addEventListener('click', () => post({ useRemoteLocal: o.host }));
      box.append(p, b);
    }
    const sel = $('cc-theme');
    sel.innerHTML = '';
    for (const t of state.themes) {
      const o = document.createElement('option');
      o.value = t.id; o.textContent = t.name; o.selected = t.id === state.theme;
      sel.appendChild(o);
    }
  }

  async function load() {
    try { state = await call('/api/control'); render(); status(''); }
    catch (err) { $('cc-pc-sub').textContent = friendly(err); }
    loadStats();
  }

  // ---------- Live stats (Violet 4.20+ on the computer) ----------
  let statsTimer = null;
  async function loadStats() {
    clearTimeout(statsTimer);
    if ($('pz').hidden) return;   // sheet closed: stop polling
    try {
      const res = await app.api('/api/stats');
      if (res.ok) {
        const s = await res.json();
        const el = $('cc-stats');
        el.hidden = false;
        const bar = (label, pct, text) => `<div class="cc-stat"><span>${label}</span><i style="--p:${Math.max(0, Math.min(100, pct || 0))}%"></i><b>${text}</b></div>`;
        let html = '';
        if (s.cpuPercent != null) html += bar('CPU', s.cpuPercent, `${s.cpuPercent}%${s.cpuTempC ? ` · ${s.cpuTempC}°C` : ''}`);
        html += bar('Memory', 100 * s.memUsedGB / s.memTotalGB, `${s.memUsedGB} / ${s.memTotalGB} GB`);
        if (s.disk) html += bar('Disk', 100 * (1 - s.disk.freeGB / s.disk.totalGB), `${Math.round(s.disk.freeGB)} GB free`);
        if (s.gpu) html += bar('GPU', s.gpu.loadPercent, `${s.gpu.loadPercent}%${s.gpu.tempC ? ` · ${s.gpu.tempC}°C` : ''}`);
        html += `<p class="cc-uptime">On for ${s.uptimeHours < 48 ? s.uptimeHours + ' hours' : Math.round(s.uptimeHours / 24) + ' days'}</p>`;
        el.innerHTML = html;
      }
    } catch { /* older Violet on the computer: no stats */ }
    statsTimer = setTimeout(loadStats, 4000);
  }

  // Reload whenever the sheet opens
  $('btn-personalize').addEventListener('click', () => setTimeout(load, 50));

  // ---------- Settings ----------
  document.querySelectorAll('.cc-seg[data-key]').forEach((seg) => seg.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b || b.disabled) return;
    try {
      state = await call('/api/control', { [seg.dataset.key]: b.dataset.v });
      render();
      app.native({ haptic: 'light' });
      if (seg.dataset.key === 'brain') status(b.dataset.v === 'local' ? `Using the local model${state.localModel ? ` (${state.localModel})` : ''}.` : 'Using Claude.');
    } catch (err) { status(friendly(err), true); }
  }));
  $('cc-theme').addEventListener('change', async (e) => {
    try { state = await call('/api/control', { theme: e.target.value }); render(); status('Theme changed on the computer.'); }
    catch (err) { status(friendly(err), true); }
  });
  $('cc-server-off').addEventListener('click', async () => {
    if (!confirm('Turn server mode off? Violet stops starting with the computer and the computer may go to sleep.')) return;
    if (!(await app.confirmIdentity('Turn off server mode'))) return status('Not confirmed.', true);
    try { state = await call('/api/control', { serverMode: false }); render(); status('Server mode is off.'); }
    catch (err) { status(friendly(err), true); }
  });

  // ---------- Sound, media, power ----------
  document.querySelectorAll('[data-sys]').forEach((b) => b.addEventListener('click', async () => {
    const ask = b.dataset.confirm;
    if (ask && !confirm(ask)) return;
    if (ask && !(await app.confirmIdentity(b.textContent.trim() + ' the computer'))) return status('Not confirmed.', true);
    app.native({ haptic: ask ? 'heavy' : 'light' });
    try {
      await call('/api/control/system', { action: b.dataset.sys });
      const done = { lock: 'Locked.', sleep: 'Going to sleep.', restart: 'Restarting in 15 seconds.', shutdown: 'Shutting down in 15 seconds.', cancelShutdown: 'Cancelled.' };
      status(done[b.dataset.sys] || '');
    } catch (err) { status(friendly(err), true); }
  }));

  // ---------- Clipboard ----------
  $('cc-clip-get').addEventListener('click', async () => {
    try {
      const { text } = await call('/api/control/clipboard');
      $('cc-clip').value = text || '';
      // Also copy it onto the phone when allowed
      try { await navigator.clipboard.writeText(text || ''); status(text ? 'Copied the computer\'s clipboard to this phone.' : 'The computer\'s clipboard is empty.'); }
      catch { status(text ? 'Here\'s the computer\'s clipboard.' : 'The computer\'s clipboard is empty.'); }
    } catch (err) { status(friendly(err), true); }
  });
  $('cc-clip-send').addEventListener('click', async () => {
    const text = $('cc-clip').value;
    if (!text) { status('Type or paste something first.', true); return; }
    try { await call('/api/control/clipboard', { text }); status('Sent. Paste it on the computer with Ctrl+V (⌘V on Mac).'); app.native({ haptic: 'success' }); }
    catch (err) { status(friendly(err), true); }
  });

  // ---------- Open a link ----------
  $('cc-open').addEventListener('click', async () => {
    let url = $('cc-url').value.trim();
    if (!url) { status('Type a link first.', true); return; }
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try { await call('/api/control/open', { url }); status('Opened on the computer.'); $('cc-url').value = ''; }
    catch (err) { status(friendly(err), true); }
  });
})();
