// ============================================================
// Home dashboard: live tiles on the start screen for the things
// you've set up (printer + last camera photo, tanks and sensors,
// what's scheduled, missions). Tiles you haven't set up don't show.
// Click a tile to jump to its settings.
// ============================================================
(function () {
  const V = window.violet;
  const box = document.getElementById('home-dash');
  const empty = document.getElementById('empty');
  if (!V || !box || !empty) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let on = true, busy = false;

  function openSettings(tab, target) {
    const btn = document.getElementById('btn-settings');
    if (btn) btn.click();
    setTimeout(() => {
      const t = document.querySelector(`.tab[data-tab="${tab}"]`); if (t) t.click();
      const x = target && document.getElementById(target); if (x) x.scrollIntoView({ block: 'center' });
    }, 250);
  }
  function tile(title, onClick) {
    const t = el('button', 'hd-tile'); t.type = 'button';
    t.append(el('span', 'hd-title', title));
    t.addEventListener('click', onClick);
    return t;
  }
  /** Next time a scheduled replay runs. */
  function nextRun(items) {
    let best = null;
    const now = new Date();
    for (const r of items) {
      const s = r.schedule; if (!s) continue;
      const [h, m] = s.time.split(':').map(Number);
      for (let d = 0; d < 8; d++) {
        const at = new Date(now); at.setDate(now.getDate() + d); at.setHours(h, m, 0, 0);
        if (at > now && s.days.includes(at.getDay())) { if (!best || at < best.at) best = { at, name: r.name }; break; }
      }
    }
    return best;
  }
  const when = (at) => { const today = new Date(); const tm = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); if (at.toDateString() === today.toDateString()) return `today ${tm}`; const t2 = new Date(today); t2.setDate(today.getDate() + 1); if (at.toDateString() === t2.toDateString()) return `tomorrow ${tm}`; return `${DAY[at.getDay()]} ${tm}`; };

  async function render() {
    if (busy) return;
    busy = true;
    try {
      const safe = (p) => p.then((r) => r).catch(() => null);
      const [st, watch, tanks, sensors, rp, ms, settings] = await Promise.all([
        safe(V.printer ? V.printer.status() : Promise.resolve(null)), safe(V.printer && V.printer.watch ? V.printer.watch() : Promise.resolve(null)),
        safe(V.labs.call('tanks', 'view', {})), safe(V.labs.call('sensors', 'list', {})),
        safe(V.replays ? V.replays.list() : Promise.resolve(null)), safe(V.labs.call('missions', 'list', {})), safe(V.settings.get())]);
      on = !settings || settings.homeDash !== false;
      const tiles = [];

      // Printer
      if (st && st.setup && st.on) {
        const t = tile('3D printer', () => openSettings('phone', 'wd-box'));
        t.classList.add('hd-printer');
        if (watch && watch.photo) { const img = el('img', 'hd-photo'); img.src = watch.photo; img.alt = 'Latest photo from the printer camera'; t.append(img); } // under the title, like the other tiles
        const printing = ['RUNNING', 'PAUSE', 'PREPARE'].includes(st.state);
        t.append(el('b', 'hd-big', !st.connected ? 'Offline' : printing ? `${st.percent || 0}%` : (st.stateText || 'Idle')));
        t.append(el('span', 'hd-sub', printing ? `${st.stateText}${st.job ? ` · ${st.job}` : ''}${st.minutesLeft ? ` · ${Math.floor(st.minutesLeft / 60)}h ${st.minutesLeft % 60}m left` : ''}` : (st.connected ? 'Ready' : 'Not connected')));
        if (printing) { const bar = el('span', 'hd-bar'); const i = el('i'); i.style.width = `${Math.max(2, st.percent || 0)}%`; bar.append(i); t.append(bar); }
        if (watch && watch.pausedBy) t.append(el('span', 'hd-warn', `Paused by the watchdog: ${watch.pausedBy.reason || watch.pausedBy.issue}`));
        tiles.push(t);
      }
      // Tanks / sensors
      const sens = (sensors && sensors.sensors) || [];
      if (sens.length) {
        const t = tile('Tanks', () => openSettings('tools', 'tl-tanks'));
        const list = el('span', 'hd-rows');
        const tk = (tanks && tanks.tanks) || [];
        for (const s of sens.slice(0, 4)) {
          const row = el('span', 'hd-row' + ((s.problems && s.problems.length) || (s.error && !s.at) ? ' bad' : ''));
          row.append(el('span', 'hd-name', s.name));
          row.append(el('b', '', s.temp != null ? `${s.temp}°${sensors.unit}` : '—'));
          if (s.hum != null) row.append(el('span', 'hd-dim', `${s.hum}%`));
          const tank = tk.find(x => x.sensorId === s.id && x.on);
          if (tank && tank.heatPlug) row.append(el('span', 'hd-chip' + (tank.heat ? ' on' : ''), tank.heat ? 'heat on' : 'heat off'));
          list.append(row);
        }
        t.append(list);
        tiles.push(t);
      }
      // Coming up: scheduled replays + missions
      const items = (rp && rp.items) || [];
      const next = nextRun(items);
      const active = ((ms && ms.missions) || []).filter(m => m.state === 'active');
      if (next || active.length) {
        const t = tile('Coming up', () => openSettings(next ? 'experimental' : 'tools', next ? 'rp-list' : null));
        const list = el('span', 'hd-rows');
        if (next) { const r = el('span', 'hd-row'); r.append(el('span', 'hd-name', `▶ ${next.name}`), el('span', 'hd-dim', when(next.at))); list.append(r); }
        for (const m of active.slice(0, 3)) {
          const r = el('span', 'hd-row'); r.append(el('span', 'hd-name', `🎯 ${m.title}`), el('span', 'hd-dim', m.reportAt ? `report ${new Date(m.reportAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : `every ${m.every} min`)); list.append(r);
        }
        t.append(list);
        tiles.push(t);
      }
      // Nudge: run the self-test once
      if (settings && !settings.lastSelfTest) {
        const t = tile('Check this computer', () => openSettings('general', 'selftest'));
        t.classList.add('hd-nudge');
        t.append(el('span', 'hd-sub', 'Run the 20-second self-test: mic, hotkeys, clicks, screenshots.'));
        tiles.push(t);
      }
      box.textContent = '';
      tiles.forEach(t => box.append(t));
      box.hidden = !on || !tiles.length;
      empty.classList.toggle('has-dash', !box.hidden);
    } finally { busy = false; }
  }

  // Refresh when the start screen is showing
  const visible = () => empty.offsetParent !== null && !document.hidden;
  setTimeout(() => render().catch(() => {}), 1500);
  setInterval(() => { if (visible()) render().catch(() => {}); }, 30000);
  new MutationObserver(() => { if (visible()) render().catch(() => {}); }).observe(empty, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  document.addEventListener('visibilitychange', () => { if (visible()) render().catch(() => {}); });

  const toggle = document.getElementById('home-dash-on');
  if (toggle) {
    V.settings.get().then((s) => { toggle.checked = s.homeDash !== false; }).catch(() => {});
    toggle.addEventListener('change', async () => { const p = { homeDash: toggle.checked }; if (typeof saveSettings === 'function') await saveSettings(p); else await V.settings.set(p); render().catch(() => {}); });
  }
  // The "Windows tip" suggestion should match this computer
  const tip = document.querySelector('.suggestion[data-prompt="Give me a quick Windows tip"]');
  const plat = String(navigator.platform || '');
  const os = /Mac/i.test(plat) ? 'Mac' : /Linux/i.test(plat) ? 'Linux' : '';
  if (tip && os) { tip.dataset.prompt = `Give me a quick ${os} tip`; tip.querySelector('b').textContent = `${os} tip`; }
  window.VioletHome = { render };
})();
