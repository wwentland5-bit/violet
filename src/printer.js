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
  P.onChange((s) => show(s));
  P.status().then(show);
})();
