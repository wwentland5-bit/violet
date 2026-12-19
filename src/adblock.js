// ============================================================
// Violet: Ad block for my devices (Settings → Phone)
// The computer answers DNS for your phone over Tailscale and says "nowhere"
// for ads and trackers (adblock.js in the main process does the work).
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('set-adblock')) return;
  let st = null, timer = null;
  const fmt = (n) => Number(n || 0).toLocaleString();
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

  function render() {
    if (!st) return;
    $('set-adblock').checked = st.on;
    $('ab-offdns').hidden = st.on || !st.running;
    $('ab-on').hidden = !st.on;
    $('ab-status').textContent = !st.on ? (st.running ? 'Blocking off.' : 'Off.')
      : st.running ? (st.paused ? `Paused until ${new Date(st.pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : `On. Listening on ${st.listening.join(' and ')} (Tailscale only), port 53.`)
      : `Not running: ${st.error || 'starting…'}`;
    $('ab-status').classList.toggle('bad', st.on && !st.running);
    $('ab-ip').textContent = (st.listening.find(ip => !ip.includes(':')) || st.listening[0] || 'this computer\'s Tailscale address');
    const devices = Object.entries(st.clients || {}).map(([n, c]) => `${n} ${fmt(c.blocked)}/${fmt(c.queries)}`).join(' · ');
    $('ab-stats').innerHTML = '';
    for (const [big, small] of [[fmt(st.today.blocked), 'blocked today'], [fmt(st.today.queries), 'lookups today'], [`${st.today.percent}%`, 'blocked'], [fmt(st.list.count), 'sites on the blocklist']]) {
      const d = document.createElement('div'); d.className = 'ab-stat';
      const b = document.createElement('b'); b.textContent = big; const s = document.createElement('span'); s.textContent = small;
      d.append(b, s); $('ab-stats').append(d);
    }
    if (devices) { const p = document.createElement('p'); p.className = 'hint ab-devices'; p.textContent = 'Devices (blocked/lookups): ' + devices; $('ab-stats').append(p); }
    if (st.list.error) { const p = document.createElement('p'); p.className = 'hint bad'; p.textContent = 'Blocklist: ' + st.list.error; $('ab-stats').append(p); }
    $('ab-pause5').hidden = $('ab-pause60').hidden = st.paused;
    $('ab-resume').hidden = !st.paused;
    $('ab-setup').open = st.running && !st.today.queries;   // first time: show the steps
    // allowed / my blocked sites
    const lists = $('ab-lists'); lists.innerHTML = '';
    for (const [label, items, key] of [['Allowed', st.allow, 'unallow'], ['Blocked by me', st.mine, 'unblock']]) {
      if (!items.length) continue;
      const row = document.createElement('div'); row.className = 'ab-chips';
      const l = document.createElement('span'); l.className = 'ab-chip-label'; l.textContent = label; row.append(l);
      for (const d of items) {
        const c = document.createElement('button'); c.className = 'ab-chip'; c.textContent = d + ' ×'; c.title = 'Remove';
        c.addEventListener('click', () => change({ [key]: d }));
        row.append(c);
      }
      lists.append(row);
    }
    const rec = $('ab-recent'); rec.innerHTML = '';
    if (!st.recentBlocked.length) { rec.innerHTML = '<p class="hint">Nothing yet.</p>'; return; }
    for (const r of st.recentBlocked.slice(0, 12)) {
      const row = document.createElement('div'); row.className = 'ls-row';
      const t = document.createElement('span'); t.textContent = `${r.name}  ·  ${r.who}  ·  ${ago(r.at)}`;
      const b = document.createElement('button'); b.className = 'btn ghost small'; b.textContent = 'Allow';
      b.addEventListener('click', () => change({ allow: r.name }));
      row.append(t, b); rec.append(row);
    }
  }

  async function refresh() { try { st = await window.violet.adblock.status(); render(); } catch { } }
  async function change(p) {
    const r = await window.violet.adblock.change(p);
    if (!r.ok) return toast(r.error, 5000);
    st = r; render();
  }

  $('set-adblock').addEventListener('change', async (e) => {
    $('ab-status').textContent = e.target.checked ? 'Starting…' : 'Off.';
    st = await window.violet.adblock.set(e.target.checked);
    render();
    if (st.on && st.running) toast('Ad block is on. Finish the one-time setup in Tailscale to use it on your phone.', 6000);
    if (st.on && !st.running) toast(st.error, 8000);
  });
  $('ab-stopdns').addEventListener('click', async () => {
    if (!confirm('Stop Violet DNS completely?\n\nIf Tailscale still lists this computer as a nameserver, websites will stop loading on your devices until you remove it there or turn Tailscale off.')) return;
    st = await window.violet.adblock.set('stop'); render();
  });
  $('ab-open-dns').addEventListener('click', () => window.violet.openExternal('https://login.tailscale.com/admin/dns'));
  $('ab-copy').addEventListener('click', () => { navigator.clipboard.writeText($('ab-ip').textContent); toast('Copied.'); });
  $('ab-pause5').addEventListener('click', () => change({ pauseMinutes: 5 }));
  $('ab-pause60').addEventListener('click', () => change({ pauseMinutes: 60 }));
  $('ab-resume').addEventListener('click', () => change({ pauseMinutes: 0 }));
  $('ab-update').addEventListener('click', async () => { toast('Updating the blocklist…'); await change({ updateList: true }); toast(`Blocklist updated: ${fmt(st && st.list.count)} sites.`); });
  const site = () => $('ab-site').value.trim();
  $('ab-allow').addEventListener('click', () => { if (site()) change({ allow: site() }).then(() => { $('ab-site').value = ''; }); });
  $('ab-block').addEventListener('click', () => { if (site()) change({ block: site() }).then(() => { $('ab-site').value = ''; }); });
  window.violet.adblock.onChange((s) => { st = s; render(); });

  // Live numbers while the Phone tab is open
  const panel = document.querySelector('[data-panel="phone"]');
  setInterval(() => { if (panel && !panel.hidden && st && st.on) refresh(); }, 5000);
  refresh();
})();
