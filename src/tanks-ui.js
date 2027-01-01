// Tools → Tank autopilot
(function () {
  const V = window.violet;
  const $ = (id) => document.getElementById(id);
  if (!V || !V.labs || !$('tk-list')) return;
  let view = { tanks: [], sensors: [], unit: 'F' };
  const call = (action, body) => V.labs.call('tanks', action, body || {});

  function sensorOptions(sel) {
    const s = $('tk-sensor'); s.textContent = '';
    s.append(new Option(view.sensors.length ? 'Pick a sensor' : 'Add a sensor above first', ''));
    for (const x of view.sensors) s.append(new Option(`${x.name}${x.temp != null ? ` (${x.temp}°${view.unit})` : ''}`, x.id));
    s.value = sel || '';
  }
  function paint() {
    const box = $('tk-list'); box.textContent = '';
    for (const t of view.tanks) {
      const row = document.createElement('div'); row.className = 'tk-row' + (t.on ? '' : ' off');
      const info = document.createElement('div'); info.className = 'tk-info';
      const b = document.createElement('b'); b.textContent = t.name;
      const why = document.createElement('span'); why.className = 'hint'; why.textContent = t.on ? (t.why || 'Starting…') : 'Autopilot off';
      info.append(b, why);
      const chips = document.createElement('div'); chips.className = 'tk-chips';
      if (t.heatPlug) { const c = document.createElement('span'); c.className = 'tk-chip ' + (t.heat === true ? 'on' : t.heat === false ? '' : 'unk'); c.textContent = `Heat ${t.heat === true ? 'on' : t.heat === false ? 'off' : '?'}`; chips.append(c); }
      if (t.lightPlug) { const c = document.createElement('span'); c.className = 'tk-chip ' + (t.light ? 'on light' : t.light === false ? '' : 'unk'); c.textContent = `Light ${t.light === true ? 'on' : t.light === false ? 'off' : '?'}`; chips.append(c); }
      const edit = document.createElement('button'); edit.className = 'btn small ghost'; edit.textContent = 'Edit';
      edit.addEventListener('click', () => fill(t));
      const del = document.createElement('button'); del.className = 'btn small ghost'; del.textContent = 'Remove';
      del.addEventListener('click', async () => { const r = await call('remove', { id: t.id }); if (r.ok) { view = { ...view, ...r }; paint(); } });
      row.append(info, chips, edit, del);
      box.append(row);
    }
  }
  function fill(t) {
    $('tk-add').open = true;
    $('tk-id').value = t ? t.id : '';
    $('tk-name').value = t ? t.name : '';
    sensorOptions(t ? t.sensorId : '');
    const hp = (t && t.heatPlug) || {}, lp = (t && t.lightPlug) || {};
    $('tk-hkind').value = hp.kind || 'shelly2'; $('tk-hhost').value = hp.host || ''; $('tk-hch').value = hp.channel || 0;
    $('tk-below').value = t && t.onBelow != null ? t.onBelow : ''; $('tk-above').value = t && t.offAbove != null ? t.offAbove : '';
    $('tk-lkind').value = lp.kind || 'shelly2'; $('tk-lhost').value = lp.host || ''; $('tk-lch').value = lp.channel || 0;
    $('tk-lon').value = (t && t.lightOn) || '08:00'; $('tk-loff').value = (t && t.lightOff) || '20:00';
    $('tk-on').checked = t ? t.on : true;
    $('tk-save').textContent = t ? 'Save changes' : 'Save tank';
    $('tk-cancel').hidden = !t;
    $('tk-msg').textContent = '';
    if (t) $('tk-add').scrollIntoView({ block: 'nearest' });
  }
  const heatPlug = () => ($('tk-hhost').value.trim() ? { kind: $('tk-hkind').value, host: $('tk-hhost').value.trim(), channel: Number($('tk-hch').value) || 0 } : null);
  const lightPlug = () => ($('tk-lhost').value.trim() ? { kind: $('tk-lkind').value, host: $('tk-lhost').value.trim(), channel: Number($('tk-lch').value) || 0 } : null);
  async function load() {
    const r = await call('view');
    if (!r.ok) return;
    view = r; paint();
    if (!$('tk-add').open) sensorOptions($('tk-sensor').value);
  }
  $('tk-save').addEventListener('click', async () => {
    const body = { id: $('tk-id').value || undefined, name: $('tk-name').value, sensorId: $('tk-sensor').value, on: $('tk-on').checked,
      heatPlug: heatPlug(), onBelow: $('tk-below').value, offAbove: $('tk-above').value,
      lightPlug: lightPlug(), lightOn: $('tk-lon').value, lightOff: $('tk-loff').value };
    if (!body.heatPlug && !body.lightPlug) { $('tk-msg').textContent = 'Add a heat plug, a light plug, or both.'; return; }
    const r = await call('save', body);
    if (!r.ok) { $('tk-msg').textContent = r.error || 'Could not save.'; return; }
    view = { ...view, ...r }; paint(); fill(null); $('tk-add').open = false;
  });
  $('tk-cancel').addEventListener('click', () => { fill(null); $('tk-add').open = false; });
  const test = async (on) => {
    const plug = heatPlug();
    if (!plug) { $('tk-msg').textContent = 'Type the heat plug address first.'; return; }
    $('tk-msg').textContent = 'Switching…';
    const r = await call('test', { plug, on });
    $('tk-msg').textContent = r.ok ? `Plug switched ${on ? 'on' : 'off'}. Did it click?` : (r.error || 'That didn\'t work.');
  };
  $('tk-htest-on').addEventListener('click', () => test(true));
  $('tk-htest-off').addEventListener('click', () => test(false));
  $('tk-add').addEventListener('toggle', () => { if ($('tk-add').open && !$('tk-id').value) sensorOptions($('tk-sensor').value); });
  if (V.labs.on) V.labs.on('tanks:changed', (v) => { view = { ...view, ...v }; paint(); });
  document.querySelectorAll('.tab[data-tab="tools"]').forEach(t => t.addEventListener('click', () => load().catch(() => {})));
  load().catch(() => {});
  setInterval(() => { if (!document.hidden && $('tk-list').offsetParent) load().catch(() => {}); }, 60000);
  window.VioletTanks = { load, paint, fill, get view() { return view; }, set view(v) { view = v; } };
})();
