// Settings → Phone → 3D printer card (Bambu, status only)
(function () {
  const $ = (id) => document.getElementById(id);
  if (!window.violet || !window.violet.printer || !$('pr-on')) return;
  const P = window.violet.printer;
  const fmtLeft = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  function show(s) {
    $('pr-on').checked = !!s.on;
    if (document.activeElement !== $('pr-host')) $('pr-host').value = s.host || '';
    if (document.activeElement !== $('pr-serial')) $('pr-serial').value = s.serial || '';
    if (document.activeElement !== $('pr-name')) $('pr-name').value = s.name || 'P1S';
    $('pr-code').placeholder = s.hasCode ? 'Saved (type to change)' : '8 characters';
    if (typeof s.alerts === 'boolean') $('pr-alerts').checked = s.alerts;
    $('pr-live').hidden = !s.on;
    if (!s.on) return;
    if (!s.connected) {
      $('pr-state').textContent = s.error ? 'Not connected' : 'Connecting…';
      $('pr-job').textContent = s.error || '';
      $('pr-bar').style.width = '0'; $('pr-meta').textContent = '';
      return;
    }
    $('pr-state').textContent = s.stateText;
    $('pr-job').textContent = s.job || '';
    $('pr-bar').style.width = (s.printing || s.state === 'FINISH' ? s.percent : 0) + '%';
    $('pr-live').dataset.state = s.state || '';
    const bits = [];
    if (s.printing) {
      bits.push(`${s.percent}%`, `${fmtLeft(s.minutesLeft)} left`);
      if (s.finishAt) bits.push('done ~' + new Date(s.finishAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      if (s.layers) bits.push(`layer ${s.layer}/${s.layers}`);
    }
    if (s.nozzle != null) bits.push(`nozzle ${s.nozzle}°C`);
    if (s.bed != null) bits.push(`bed ${s.bed}°C`);
    $('pr-meta').textContent = bits.join('   ');
  }
  async function save(on) {
    $('pr-msg').textContent = 'Connecting…';
    const r = await P.save({ on, name: $('pr-name').value, host: $('pr-host').value, serial: $('pr-serial').value, code: $('pr-code').value, alerts: $('pr-alerts').checked });
    if (r.error) { $('pr-msg').textContent = r.error; if (on) $('pr-on').checked = false; return; }
    $('pr-code').value = '';
    $('pr-msg').textContent = on ? 'Saved.' : 'Stopped watching.';
    show({ ...r, alerts: $('pr-alerts').checked });
  }
  $('pr-save').addEventListener('click', () => save(true));
  $('pr-on').addEventListener('change', () => save($('pr-on').checked));
  $('pr-alerts').addEventListener('change', () => save($('pr-on').checked));
  let printerState = {}, W = null; // (watchdog below)
  P.onChange((s) => { show(s); printerState = s; paintWatchButtons(); });
  P.status().then((s) => { show(s); printerState = s; paintWatchButtons(); });

  // ---------- Print watchdog ----------
  const VERDICT = { ok: 'Looks fine', problem: 'Looks like a problem', unsure: 'Not sure', error: 'Couldn\'t check' };
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`; };
  function paintWatchButtons() {
    const st = printerState.state || (W && W.state) || '';
    $('wd-box').hidden = !printerState.on;
    $('wd-pausebtn').hidden = st !== 'RUNNING';
    $('wd-resume').hidden = st !== 'PAUSE';
    $('wd-cancel').hidden = !['RUNNING', 'PAUSE', 'PREPARE'].includes(st);
    $('wd-check').disabled = !printerState.connected;
  }
  function showWatch(v) {
    W = v;
    $('wd-on').checked = !!v.on;
    $('wd-opts').hidden = !v.on;
    $('wd-pause').checked = v.autoPause !== false;
    $('wd-finish').checked = v.finishPhoto !== false;
    $('wd-every').value = String(v.everyMin || 10);
    $('wd-model').value = v.model || 'fast';
    const last = v.pausedBy ? { verdict: 'problem', confidence: v.last && v.last.confidence, reason: `Violet paused it: ${v.pausedBy.reason || v.pausedBy.issue}`, at: v.pausedBy.at } : v.last;
    $('wd-last').hidden = !(v.on || last) || !printerState.on;
    if (v.photo) { $('wd-photo').src = v.photo; $('wd-photo').hidden = false; } else $('wd-photo').hidden = true;
    $('wd-verdict').textContent = last ? `${VERDICT[last.verdict] || last.verdict}${last.confidence != null && last.verdict !== 'error' ? ` (${Math.round(last.confidence * 100)}% sure)` : ''}` : 'No photo yet';
    $('wd-verdict').className = last ? `wd-${last.verdict}` : '';
    $('wd-reason').textContent = last ? `${last.reason || ''}${last.at ? ` · ${ago(last.at)}` : ''}${v.waitingForSecondLook ? ' · looking again in a minute' : ''}` : 'Violet takes the first photo after layer 2.';
    paintWatchButtons();
  }
  const saveWatch = async (patch) => showWatch(await P.watchSave(patch));
  $('wd-on').addEventListener('change', (e) => saveWatch({ on: e.target.checked }));
  $('wd-pause').addEventListener('change', (e) => saveWatch({ autoPause: e.target.checked }));
  $('wd-finish').addEventListener('change', (e) => saveWatch({ finishPhoto: e.target.checked }));
  $('wd-every').addEventListener('change', (e) => saveWatch({ everyMin: Number(e.target.value) }));
  $('wd-model').addEventListener('change', (e) => saveWatch({ model: e.target.value }));
  $('wd-check').addEventListener('click', async () => {
    $('wd-check').disabled = true; $('wd-check').textContent = 'Looking…';
    const r = await P.checkNow();
    $('wd-check').disabled = false; $('wd-check').textContent = 'Check now';
    if (!r.ok) $('wd-reason').textContent = r.error; else showWatch(r);
  });
  const cmd = async (c, btn) => { btn.disabled = true; const r = await P.command(c); btn.disabled = false; if (!r.ok) $('wd-reason').textContent = r.error; };
  $('wd-pausebtn').addEventListener('click', (e) => cmd('pause', e.currentTarget));
  $('wd-resume').addEventListener('click', (e) => cmd('resume', e.currentTarget));
  $('wd-cancel').addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to cancel the print'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Cancel print'; }, 4000); return; }
    b.dataset.sure = ''; b.textContent = 'Cancel print';
    cmd('stop', b);
  });
  if (P.onWatch) P.onWatch(showWatch);
  if (P.watch) P.watch().then(showWatch).catch(() => {});
})();
