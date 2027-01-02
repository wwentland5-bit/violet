// ============================================================
// Violet widgets - UI. One file, one renderer per widget type.
// ============================================================
const $ = (id) => document.getElementById(id);
const body = $('body');
const LABELS = { clock: 'Clock', system: 'System', weather: 'Weather', notes: 'Notes', servers: 'Servers', brief: 'Morning brief', printer: '3D printer', tanks: 'Tanks' };
let type = null;
let options = { locked: false, clock24h: false };

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const errorView = (msg) => { body.innerHTML = ''; body.append(el('div', 'err', msg)); };

// ---------- Clock (runs locally, no data from main) ----------
function startClock() {
  const time = el('div', 'clock-time');
  const date = el('div', 'clock-date');
  body.append(time, date);
  const tick = () => {
    const d = new Date();
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const s = String(d.getSeconds()).padStart(2, '0');
    time.innerHTML = '';
    if (options.clock24h) {
      time.append(`${String(h).padStart(2, '0')}:${m}`, el('span', 'sec', s));
    } else {
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      time.append(`${h}:${m}`, el('span', 'ampm', ampm));
    }
    date.textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  };
  tick();
  setInterval(tick, 1000);
}

// ---------- System ----------
function meter(label, pct, right) {
  const m = el('div', 'meter');
  const top = el('div', 'meter-top');
  top.append(el('span', '', label), el('b', '', right));
  const bar = el('div', 'bar');
  const fill = el('i', pct >= 85 ? 'hot' : '');
  fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  bar.append(fill);
  m.append(top, bar);
  return m;
}
function formatUptime(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function renderSystem(d) {
  if (!d) { errorView('Reading…'); return; }
  if (!d.ok) { errorView(d.error); return; }
  body.innerHTML = '';
  body.append(
    meter('CPU', d.cpu, `${d.cpu}%`),
    meter('Memory', d.memPct, `${d.memUsed.toFixed(1)} / ${d.memTotal.toFixed(0)} GB`),
    el('div', 'sys-foot', `Up ${formatUptime(d.uptime)} · ${d.cores} threads · ${d.cpuName}`)
  );
}

// ---------- Weather ----------
function renderWeather(d) {
  if (!d) { errorView('Loading weather…'); return; }
  if (!d.ok) { errorView(d.error); return; }
  body.innerHTML = '';
  const main = el('div', 'wx-main');
  const temp = el('div', 'wx-temp', String(d.temp));
  temp.append(el('small', '', d.unit));
  main.append(el('div', 'wx-icon', d.icon), temp);
  const meta = el('div', 'wx-meta');
  meta.append(el('span', '', `H ${d.high}° L ${d.low}°`), el('span', '', `Feels ${d.feels}°`), el('span', '', `💨 ${d.wind} ${d.windUnit}`), el('span', '', `💧 ${d.humidity}%`));
  body.append(main, el('div', 'wx-desc', d.desc), meta, el('div', 'wx-place', d.place));
}

// ---------- Notes ----------
function startNotes(text) {
  const ta = el('textarea', 'notes');
  ta.placeholder = 'Jot something down…';
  ta.value = text || '';
  let t;
  ta.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => window.vwidget.saveNotes(ta.value), 400); // autosave
  });
  body.append(ta);
}

// ---------- Servers ----------
function renderServers(d) {
  if (!d) { errorView('Checking…'); return; }
  if (!d.ok) { errorView(d.error); return; }
  body.innerHTML = '';
  const list = el('div', 'srv-list');
  for (const s of d.items) {
    const row = el('div', 'srv');
    row.title = `${s.url} - ${s.up ? `HTTP ${s.status}` : 'not responding'}`;
    row.append(el('span', 'dot' + (s.up ? ' up' : '')), el('span', 'name', s.name), el('span', 'ms', s.up ? `${s.ms} ms` : 'down'));
    list.append(row);
  }
  const up = d.items.filter(s => s.up).length;
  body.append(list, el('div', 'srv-foot', `${up}/${d.items.length} up · checked ${new Date(d.checked).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`));
}

// ---------- Morning brief ----------
function renderBrief(d) {
  if (!d) { errorView('Loading…'); return; }
  if (!d.ok) { errorView(d.error); return; }
  body.innerHTML = '';
  const list = el('div', 'brief-list');
  if (!d.sections.length) list.append(el('div', 'brief-row', 'Nothing needs you right now.'));
  for (const s of d.sections) {
    const row = el('div', 'brief-row' + (s.level === 'alert' ? ' alert' : ''));
    row.append(el('span', 'brief-icon', s.icon), el('span', 'brief-text', s.text));
    list.append(row);
  }
  body.append(el('div', 'brief-hello', d.hello), list);
}

// ---------- 3D printer ----------
function clockAt(ms) { return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function renderPrinter(d) {
  if (!d) { errorView('Connecting…'); return; }
  if (!d.ok) { errorView(d.error); return; }
  if (!d.setup) { errorView('Set up your printer in Violet → Settings → Phone & calls.'); return; }
  body.innerHTML = '';
  const top = el('div', 'pr-top');
  top.append(el('span', 'dot' + (d.connected ? (d.state === 'FAILED' || d.errorCode ? ' bad' : ' up') : ''), ''), el('span', 'pr-state', d.stateText || (d.connected ? 'Connected' : 'Offline')));
  body.append(top);
  if (d.printing) {
    body.append(el('div', 'pr-job', d.job || 'Printing'));
    const pct = Math.max(0, Math.min(100, Math.round(d.percent || 0)));
    body.append(meter(d.layers ? `Layer ${d.layer}/${d.layers}` : 'Progress', pct, `${pct}%`));
    if (d.minutesLeft > 0) {
      const h = Math.floor(d.minutesLeft / 60), m = d.minutesLeft % 60;
      body.append(el('div', 'pr-eta', `${h ? h + 'h ' : ''}${m}m left · done ${clockAt(d.finishAt)}`));
    }
  } else if (!d.connected && d.error) {
    body.append(el('div', 'err', d.error));
  } else {
    body.append(el('div', 'muted', d.connected ? 'Nothing printing.' : 'Waiting for the printer…'));
  }
  const temps = [];
  if (d.nozzle != null) temps.push(`Nozzle ${d.nozzle}°${d.nozzleTarget ? ' → ' + d.nozzleTarget + '°' : ''}`);
  if (d.bed != null) temps.push(`Bed ${d.bed}°${d.bedTarget ? ' → ' + d.bedTarget + '°' : ''}`);
  if (temps.length) body.append(el('div', 'pr-temps', temps.join(' · ')));
}

// ---------- Tanks ----------
function renderTanks(d) {
  if (!d) { errorView('Reading…'); return; }
  if (!d.ok) { errorView(d.error); return; }
  const tanks = d.tanks || [], sensors = d.sensors || [];
  if (!tanks.length && !sensors.length) { errorView('Add a sensor or tank in Violet → Settings → Tools.'); return; }
  body.innerHTML = '';
  const list = el('div', 'tk-list');
  const shown = new Set();
  for (const t of tanks) {
    const s = sensors.find(x => x.id === t.sensor);
    if (s) shown.add(s.id);
    list.append(tankRow(t.name, s, d.unit, t));
  }
  for (const s of sensors) if (!shown.has(s.id)) list.append(tankRow(s.name, s, d.unit, null));
  body.append(list);
}
function tankRow(name, s, unit, t) {
  const row = el('div', 'tk');
  const bad = s && (s.problems && s.problems.length || (s.error && !s.at));
  if (bad) row.classList.add('bad');
  const left = el('div', 'tk-left');
  left.append(el('div', 'name', name));
  const sub = [];
  if (bad) sub.push('⚠️ ' + (s.problems && s.problems.length ? s.problems[0] : 'Sensor not answering')); // the warning goes first so it never gets cut off
  else if (t) { sub.push(!t.on ? 'Autopilot off' : t.heat == null ? 'Starting…' : t.heat ? '🔥 Heat' : 'Heat off'); if (t.on && t.light != null) sub.push(t.light ? '💡 Light' : 'Light off'); }
  left.append(el('div', 'tk-sub', sub.join(' · ') || ' '));
  const temp = el('div', 'tk-temp', s && s.temp != null ? `${s.temp}°` : '—');
  if (s && s.hum != null) temp.append(el('small', '', ` ${s.hum}%`));
  row.title = t && t.why ? t.why : '';
  row.append(left, temp);
  return row;
}

const RENDER = { system: renderSystem, weather: renderWeather, servers: renderServers, brief: renderBrief, printer: renderPrinter, tanks: renderTanks };

// ---------- Drag the widget window ----------
// Pointer capture keeps the moves coming even when the pointer leaves the
// small window during a fast drag. Buttons and text fields keep working.
(function setupDrag() {
  const box = $('widget');
  let dragging = false;
  box.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || options.locked || e.target.closest('button, textarea, input, select, a')) return;
    dragging = true;
    box.setPointerCapture(e.pointerId);
    box.classList.add('dragging');
    window.vwidget.dragStart(e.screenX, e.screenY);
  });
  box.addEventListener('pointermove', (e) => { if (dragging) window.vwidget.dragMove(e.screenX, e.screenY); });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    box.classList.remove('dragging');
    window.vwidget.dragEnd();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  box.addEventListener('lostpointercapture', end);
})();

function applyOptions(o) {
  options = { ...options, ...o };
  $('widget').classList.toggle('locked', !!options.locked);
}

async function init() {
  const d = await window.vwidget.init();
  if (!d) return;
  type = d.type;
  $('label').textContent = LABELS[type] || type;
  window.applyThemeColors(d.theme);
  applyOptions(d.options);
  $('btn-refresh').hidden = !['weather', 'servers', 'brief', 'printer', 'tanks'].includes(type);

  if (type === 'clock') startClock();
  else if (type === 'notes') startNotes(d.notes);
  else RENDER[type](d.data);

  window.vwidget.onData((data) => { if (RENDER[type]) RENDER[type](data); });
  window.vwidget.onTheme((t) => window.applyThemeColors(t));
  window.vwidget.onOptions((o) => applyOptions(o));
}

$('btn-hide').addEventListener('click', () => window.vwidget.hide());
$('btn-refresh').addEventListener('click', () => window.vwidget.refresh());
init();
