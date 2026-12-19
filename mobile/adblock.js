// ============================================================
// Violet phone app — Ad block (in the Control center)
// The computer blocks ads/trackers for this phone over Tailscale (adblock.js there).
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!$('abm-seg') || !app) return;
  let st = null;
  const fmt = (n) => Number(n || 0).toLocaleString();

  async function call(body) {
    const res = await app.api('/api/adblock', body ? { method: 'POST', json: body } : undefined);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'That didn\'t work.');
    return j;
  }
  function render() {
    const show = !!st;
    $('abm-seg').hidden = $('abm-pause').hidden = !show;
    if (!st) return;
    $('abm-seg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b.dataset.v === 'on') === st.on));
    const mine = st.you && st.clients ? st.clients[st.you] : null;
    $('abm-nums').innerHTML = '';
    if (st.on && st.running) {
      for (const [big, small] of [[fmt(st.today.blocked), 'blocked today'], [`${st.today.percent}%`, 'of lookups'], [mine ? fmt(mine.blocked) : '0', 'on this phone']]) {
        const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = big;
        const s = document.createElement('span'); s.textContent = small; d.append(b, s); $('abm-nums').append(d);
      }
    }
    $('abm-text').textContent = !st.on ? (st.running ? 'Blocking is off. Websites still work through your computer.' : 'Off. Turn it on to block ads and trackers on this phone.')
      : !st.running ? `Not running on the computer: ${st.error || 'starting…'}`
      : st.paused ? 'Paused. Ads come back until you resume.'
      : mine ? `Working on this phone (${fmt(mine.queries)} lookups today).`
      : 'On. To use it on this phone, finish the one-time setup on the computer: Settings → Phone → Ad block.';
    $('abm-p5').hidden = $('abm-p60').hidden = !st.on || st.paused || !st.running;
    $('abm-resume').hidden = !st.paused;
    const rec = $('abm-recent'); rec.innerHTML = '';
    const list = (st.recentBlocked || []).filter(r => !st.you || r.who === st.you).slice(0, 6);
    if (st.on && list.length) {
      const h = document.createElement('p'); h.className = 'cc-label'; h.textContent = 'Recently blocked on this phone (tap Allow if something broke)'; rec.append(h);
      for (const r of list) {
        const row = document.createElement('div'); row.className = 'abm-row';
        const t = document.createElement('span'); t.textContent = r.name;
        const b = document.createElement('button'); b.className = 'btn-soft'; b.textContent = 'Allow';
        b.addEventListener('click', () => change({ allow: r.name }, `${r.name} allowed.`));
        row.append(t, b); rec.append(row);
      }
    }
  }
  async function refresh() { try { st = await call(); } catch (err) { st = null; $('abm-text').textContent = err.message; } render(); }
  async function change(body, okText) {
    try { st = await call(body); render(); app.native({ haptic: 'success' }); if (okText) $('abm-text').textContent = okText; }
    catch (err) { $('abm-text').textContent = err.message; }
  }
  $('abm-seg').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => change({ on: b.dataset.v === 'on' })));
  $('abm-p5').addEventListener('click', () => change({ pauseMinutes: 5 }));
  $('abm-p60').addEventListener('click', () => change({ pauseMinutes: 60 }));
  $('abm-resume').addEventListener('click', () => change({ pauseMinutes: 0 }));
  // Load when the Control center opens
  const open = $('btn-personalize');
  if (open) open.addEventListener('click', refresh);
})();
