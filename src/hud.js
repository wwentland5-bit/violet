// ============================================================
// Violet HUD mode: full-window heads-up display.
// Center: the reactor (hud-reactor.js), driven by Violet's real state.
// Left: live stats for this computer. Right: phone link, your other
// computers (online / asleep), reminders. Bottom: live captions.
// Open: ◎ HUD on the dashboard, or Ctrl+Shift+H. Close: Esc.
// Talk: click the core or press Space (same as the dashboard orb).
// ============================================================
(function () {
  const el = (id) => document.getElementById(id);
  const hud = el('hud-mode');
  const app = document.getElementById('app') || document.body;
  let reactor = null, statsTimer = 0, compTimer = 0, tickTimer = 0, logTimer = 0;
  let stats = null;
  // renderer.js keeps settings in a top-level `let` (not on window)
  const S = () => (typeof settings !== 'undefined' && settings) || {};

  const stateOf = () => app.classList.contains('listening') ? 'listening'
    : app.classList.contains('transcribing') ? 'transcribing'
      : app.classList.contains('speaking') ? 'speaking'
        : app.classList.contains('busy') ? 'thinking' : 'idle';
  const micLevel = () => {
    const b = document.getElementById('btn-mic') || document.querySelector('.mic-btn');
    return b ? parseFloat(b.style.getPropertyValue('--level')) || 0 : 0;
  };

  const STATE_TEXT = { idle: 'Standing by', listening: 'Listening', transcribing: 'Processing', thinking: 'Thinking', speaking: 'Speaking' };
  const HINT = {
    idle: 'Click the core or press Space to talk',
    listening: 'Go ahead, I\'m listening',
    transcribing: 'Got it…',
    thinking: 'Working on it…',
    speaking: 'Click the core to stop'
  };

  function pct(n) { return n == null || isNaN(n) ? '--' : Math.round(n) + '%'; }
  function bar(id, p) { el(id).style.width = Math.max(0, Math.min(100, p || 0)) + '%'; }

  async function loadStats() {
    try {
      stats = await window.violet.system.stats();
      el('hud-host').textContent = `${stats.host} · ${stats.os}`;
      el('hud-cpu').textContent = pct(stats.cpuPercent); bar('hud-cpu-bar', stats.cpuPercent);
      el('hud-cpu-sub').textContent = `${stats.cores} cores${stats.cpuTempC ? ` · ${stats.cpuTempC}°C` : ''}`;
      const memP = 100 * stats.memUsedGB / stats.memTotalGB;
      el('hud-mem').textContent = pct(memP); bar('hud-mem-bar', memP);
      el('hud-mem-sub').textContent = `${stats.memUsedGB} of ${stats.memTotalGB} GB`;
      if (stats.disk) {
        const used = 100 * (1 - stats.disk.freeGB / stats.disk.totalGB);
        el('hud-disk').textContent = pct(used); bar('hud-disk-bar', used);
        el('hud-disk-sub').textContent = `${Math.round(stats.disk.freeGB)} GB free on ${stats.disk.path}`;
      }
      el('hud-gpu-row').hidden = !stats.gpu;
      if (stats.gpu) {
        el('hud-gpu').textContent = pct(stats.gpu.loadPercent); bar('hud-gpu-bar', stats.gpu.loadPercent);
        el('hud-gpu-sub').textContent = `${stats.gpu.name}${stats.gpu.tempC ? ` · ${stats.gpu.tempC}°C` : ''}`;
      }
      el('hud-uptime').textContent = stats.uptimeHours < 48 ? `${stats.uptimeHours} hours` : `${Math.round(stats.uptimeHours / 24)} days`;
      el('hud-cpumodel').textContent = (stats.cpuModel || '').replace(/\(R\)|\(TM\)|CPU|Processor/gi, '').replace(/\s+/g, ' ').trim() || '--';
    } catch { /* keep the last values */ }
    statsTimer = setTimeout(loadStats, 2500);
  }

  async function loadComputers() {
    try {
      const list = await window.violet.system.computers();
      const ul = el('hud-computers');
      ul.innerHTML = '';
      if (!list.length) ul.innerHTML = '<li class="muted">Just this one so far</li>';
      for (const c of list.slice(0, 6)) {
        const li = document.createElement('li');
        li.className = c.online ? 'on' : 'off';
        li.innerHTML = '<i></i><b></b><small></small>';
        li.querySelector('b').textContent = c.name;
        li.querySelector('small').textContent = `${c.os || ''}${c.online ? (c.version ? ' · ' + c.version : '') : c.canWake ? ' · asleep' : ' · offline'}`;
        ul.append(li);
      }
    } catch { }
    compTimer = setTimeout(loadComputers, 20000);
  }

  // Mirrors the dashboard's own readouts, captions and reminders every 250 ms
  function tick() {
    const now = new Date();
    el('hud-clock-time').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    el('hud-clock-sec').textContent = String(now.getSeconds()).padStart(2, '0');
    el('hud-clock-date').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    const st = stateOf();
    hud.dataset.state = st;
    el('hud-state').textContent = STATE_TEXT[st];
    el('hud-hint').textContent = HINT[st];
    const copy = (from, to) => { const f = el(from); if (f && el(to).textContent !== f.textContent) el(to).textContent = f.textContent; };
    copy('hud-phone', 'hud-phone-link'); copy('hud-mic', 'hud-mic-state'); copy('hud-board', 'hud-board-count');
    const n = document.querySelectorAll('#dash-grid .widget-card').length;
    const nt = n ? `· ${n} widget${n === 1 ? '' : 's'}` : '· say "show me…" to add one';
    if (el('hud-board-n').textContent !== nt) el('hud-board-n').textContent = nt;
    copy('cap-you', 'hud-cap-you'); copy('cap-violet', 'hud-cap-violet');
    const chips = [...document.querySelectorAll('#dash-reminders .rem-chip')].slice(0, 3)
      .map(c => [...c.querySelectorAll('span')].map(s => s.textContent).join('  ·  '));
    const up = chips.length ? chips.join('\n') : 'Nothing scheduled';
    if (el('hud-upnext').textContent !== up) el('hud-upnext').textContent = up;
    tickTimer = setTimeout(tick, 250);
  }

  // Start-up log: types a few real status lines, then settles
  function bootLog() {
    const lines = [
      'Violet core starting',
      `Host ${stats ? stats.host : 'this computer'} linked`,
      `Phone link: ${(el('hud-phone') && el('hud-phone').textContent) || 'checking'}`,
      'Voice systems ready',
      'All systems online'
    ];
    const pre = el('hud-log');
    pre.textContent = '';
    let i = 0, j = 0;
    clearInterval(logTimer);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still) { pre.textContent = lines.map(l => '› ' + l).join('\n'); return; }
    logTimer = setInterval(() => {
      if (i >= lines.length) { clearInterval(logTimer); return; }
      if (j === 0) pre.textContent += (i ? '\n' : '') + '› ';
      pre.textContent += lines[i][j++] || '';
      if (j > lines[i].length) { i++; j = 0; }
    }, 22);
  }

  // ---------- The widget board inside the HUD ----------
  // The real board (same widgets, still draggable, Violet still adds/moves them) is
  // pinned over the HUD's Board frame. It isn't moved in the page, so videos and
  // websites keep playing. The HUD lives inside the dashboard so both share one layer.
  const board = document.querySelector('.dash-board');
  const slot = el('hud-board-slot');
  let slotObs = null;
  function placeBoard() {
    if (hud.hidden || !board) return;
    const r = slot.getBoundingClientRect();
    Object.assign(board.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }
  function boardIn() {
    if (!board) return;
    hud.classList.add('with-board');
    board.classList.add('in-hud');
    placeBoard();
    if (!slotObs) { slotObs = new ResizeObserver(placeBoard); slotObs.observe(slot); }
    window.addEventListener('resize', placeBoard);
    hud.addEventListener('scroll', placeBoard, { passive: true });
  }
  function boardOut() {
    if (!board) return;
    board.classList.remove('in-hud');
    Object.assign(board.style, { left: '', top: '', width: '', height: '' });
    window.removeEventListener('resize', placeBoard);
    hud.removeEventListener('scroll', placeBoard);
  }

  function open() {
    if (!hud.hidden) return;
    if (window.dashActive !== true && typeof openDashboard === 'function') openDashboard();
    const dv = document.getElementById('dashboard-view');
    if (dv && hud.parentElement !== dv) dv.append(hud);
    hud.hidden = false;
    document.body.classList.add('hud-on');
    boardIn();
    el('hud-cap-name').textContent = S().assistantName || 'Violet';
    el('hud-name').textContent = (S().assistantName || 'Violet').toUpperCase();
    if (!reactor) reactor = HudReactor(el('hud-canvas'), () => ({
      state: stateOf(), level: micLevel(),
      cpu: stats ? stats.cpuPercent : null,
      mem: stats ? 100 * stats.memUsedGB / stats.memTotalGB : null
    }));
    reactor.refreshColors();
    reactor.start(); reactor.boot();
    hud.classList.remove('booted'); void hud.offsetWidth; hud.classList.add('booted');
    loadStats().then(bootLog); loadComputers(); tick();
    try { window.violet.settings.set({ dashHud: true }); } catch { }
  }

  function close(toBoard = true) {
    if (hud.hidden) return;
    hud.hidden = true;
    document.body.classList.remove('hud-on');
    boardOut();
    if (reactor) reactor.stop();
    clearTimeout(statsTimer); clearTimeout(compTimer); clearTimeout(tickTimer); clearInterval(logTimer);
    try { window.violet.settings.set({ dashHud: false }); } catch { }
    if (!toBoard && typeof closeDashboard === 'function') closeDashboard();
  }

  const talk = () => { const orb = el('dash-orb'); if (orb) orb.click(); };
  el('hud-core').addEventListener('click', talk);
  el('dash-hud').addEventListener('click', open);
  el('hud-to-board').addEventListener('click', () => close(true));
  el('hud-close').addEventListener('click', () => close(false));
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); hud.hidden ? open() : close(true); return; }
    if (hud.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(true); }
    else if (e.key === ' ' && e.target === document.body || (e.key === ' ' && e.target === el('hud-core'))) { e.preventDefault(); talk(); }
  }, true);
  // Theme changed → new colors
  try { window.violet.settings.onChanged(() => reactor && reactor.refreshColors()); } catch { }
  // Opened the dashboard last time in HUD mode → open HUD again
  window.addEventListener('load', () => setTimeout(() => { if (S().dashHud && window.dashActive) open(); }, 600));
  const origOpen = window.openDashboard;
  if (typeof origOpen === 'function') {
    window.openDashboard = function () { origOpen.apply(this, arguments); if (S().dashHud) setTimeout(open, 50); };
  }
  window.violetHud = { open, close };
})();
