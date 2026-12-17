// ============================================================
// Violet phone HUD: full-screen voice core for Talk mode.
// Open: "HUD" in the Talk bar. Tap the core to talk / send.
// Shows the computer's live stats and the last exchange.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('mhud')) return;
  let reactor = null, tickT = 0, statsT = 0, stats = null;
  const TEXT = { idle: 'Standing by', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
  const HINT = { idle: 'Tap the core to talk', listening: 'Tap to send', thinking: 'Working on it…', speaking: 'Tap to talk again' };

  async function loadStats() {
    try {
      const res = await app.api('/api/stats');
      if (res.ok) {
        stats = await res.json();
        $('mhud-cpu').textContent = stats.cpuPercent == null ? '--' : stats.cpuPercent + '%';
        $('mhud-mem').textContent = Math.round(100 * stats.memUsedGB / stats.memTotalGB) + '%';
        $('mhud-disk').textContent = stats.disk ? Math.round(stats.disk.freeGB) + ' GB' : '--';
        $('mhud-up').textContent = stats.uptimeHours < 48 ? stats.uptimeHours + ' h' : Math.round(stats.uptimeHours / 24) + ' d';
      } else $('mhud-stats').hidden = true;      // older Violet on the computer
    } catch { }
    statsT = setTimeout(loadStats, 4000);
  }

  function lastText(role) {
    const all = document.querySelectorAll(`#messages .msg.${role}`);
    return all.length ? all[all.length - 1].textContent.trim().slice(0, 220) : '';
  }

  function tick() {
    const s = app.liveState();
    const now = new Date();
    $('mhud-time').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    $('mhud-date').textContent = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    $('mhud').dataset.state = s.state;
    $('mhud-state').textContent = TEXT[s.state] || 'Standing by';
    $('mhud-hint').textContent = HINT[s.state] || '';
    $('mhud-end').hidden = !s.talkMode;
    const you = lastText('user'), vi = lastText('assistant');
    if ($('mhud-you').textContent !== you) $('mhud-you').textContent = you;
    if ($('mhud-violet').textContent !== vi) $('mhud-violet').textContent = vi;
    tickT = setTimeout(tick, 200);
  }

  function open() {
    $('mhud').hidden = false;
    document.body.classList.add('mhud-on');
    const name = document.querySelector('.brand-name, #name')?.textContent?.trim() || 'Violet';
    $('mhud-name').textContent = name.toUpperCase();
    $('mhud-pc').textContent = document.getElementById('conn-text')?.textContent || '';
    if (!reactor) reactor = HudReactor($('mhud-canvas'), () => {
      const s = app.liveState();
      return { state: s.state, level: s.level, cpu: stats ? stats.cpuPercent : null, mem: stats ? 100 * stats.memUsedGB / stats.memTotalGB : null };
    });
    reactor.refreshColors(); reactor.start(); reactor.boot();
    app.native({ keepAwake: true });
    tick(); loadStats();
  }
  function close() {
    $('mhud').hidden = true;
    document.body.classList.remove('mhud-on');
    if (reactor) reactor.stop();
    clearTimeout(tickT); clearTimeout(statsT);
    app.native({ keepAwake: false });
  }

  $('btn-talk-hud').addEventListener('click', open);
  $('mhud-close').addEventListener('click', close);
  $('mhud-end').addEventListener('click', () => { app.endTalk(); close(); });
  $('mhud-core').addEventListener('click', () => { app.native({ haptic: 'medium' }); app.toggleTalk(); });
  window.VioletHud = { open, close };
})();
