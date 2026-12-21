// ============================================================
// Weekly recap: the last 7 days in one card, Sunday evening
// (notification + phone card + chat: "weekly recap").
// ============================================================

/** p: {prints, games, snake, net, health, security, deals, photos, home, storage} → recap */
function buildRecap(p) {
  const weekAgo = Date.now() - 7 * 86400000;
  const s = [];
  const add = (icon, title, text, level = 'info') => { if (text) s.push({ icon, title, text, level }); };
  const h = (m) => m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
  try {
    const pr = p.prints.since(weekAgo);
    if (pr.length) {
      const ok = pr.filter(i => i.result === 'done').length, failed = pr.filter(i => i.result === 'failed');
      add('🖨️', 'Prints', `${pr.length} print${pr.length === 1 ? '' : 's'} (${ok} done${failed.length ? `, ${failed.length} failed: ${failed.slice(0, 2).map(f => f.job).join(', ')}` : ''}), ${h(pr.reduce((a, i) => a + (i.minutes || 0), 0))} of printing.`, failed.length ? 'warn' : 'info');
    }
  } catch { }
  try { const g = p.games.view().week; if (g.length) add('🎮', 'Game time', `${h(g.reduce((a, x) => a + x.minutes, 0))} total: ${g.slice(0, 3).map(x => `${x.game} ${h(x.minutes)}`).join(', ')}.`); } catch { }
  try {
    const sn = p.snake.summary(), e = p.snake.data.entries.filter(x => x.at >= weekAgo);
    if (e.length || sn.notes.length) {
      const meals = e.filter(x => x.kind === 'feed').length, ref = e.filter(x => x.kind === 'refused').length, w = sn.weights.filter(x => x.at >= weekAgo - 30 * 86400000);
      add('🐍', sn.name, [meals ? `${meals} meal${meals === 1 ? '' : 's'}${ref ? `, ${ref} refused` : ''}` : ref ? `${ref} refused meal${ref === 1 ? '' : 's'}` : 'no meals logged', e.some(x => x.kind === 'shed') ? 'shed this week' : '', w.length >= 2 ? `weight ${w[0].grams} → ${w[w.length - 1].grams} g` : '', ...sn.notes].filter(Boolean).join(' · ') + '.', sn.notes.length ? 'warn' : 'info');
    }
  } catch { }
  try {
    const n = p.net.view();
    if (n.on) {
      const sp = n.speeds.filter(x => x.at >= weekAgo);
      add('📶', 'Internet', `${n.outagesWeek ? `${n.outagesWeek} outage${n.outagesWeek === 1 ? '' : 's'} (${n.downMinutesWeek} min down)` : 'no outages'}${sp.length ? `, average ${Math.round(sp.reduce((a, x) => a + x.down, 0) / sp.length)} Mbps (low ${Math.round(Math.min(...sp.map(x => x.down)))})` : ''}${n.unknown ? `, ${n.unknown} device${n.unknown === 1 ? '' : 's'} not marked as yours` : ''}.`, n.outagesWeek >= 3 ? 'warn' : 'info');
    }
  } catch { }
  try { const hl = p.health.view(); if (hl.at) add('🩺', 'PC health', hl.problems.length ? hl.problems.join('; ') : `drives healthy${hl.uptimeDays >= 14 ? `, on for ${hl.uptimeDays} days (restart soon)` : ''}.`, hl.problems.length ? 'alert' : 'info'); } catch { }
  try { const sc = p.security.score(); const ev = p.security.data.events.filter(e => e.at >= weekAgo); add('🛡️', 'Security', sc.level === 'good' ? (() => { const n = ev.filter(e => e.kind === 'download').length; return n ? `all good, ${n} download${n === 1 ? '' : 's'} checked.` : 'all good.'; })() : sc.issues.join(' ') + (sc.threatsThisWeek ? ` ${sc.threatsThisWeek} threat alert(s).` : ''), sc.level === 'good' ? 'info' : sc.level === 'bad' ? 'alert' : 'warn'); } catch { }
  try { const st = p.storage(); if (st) add('💾', 'Storage', st); } catch { }
  try { const ph = p.photos.view(); if (ph.count) add('📷', 'Photo backup', `${ph.count.toLocaleString()} photos backed up so far${ph.last ? `, last ${new Date(ph.last).toLocaleDateString([], { weekday: 'long' })}` : ''}.`); } catch { }
  try { const d = p.deals.view().watches.filter(w => w.found.some(f => f.seen >= weekAgo)); if (d.length) add('🏷️', 'Deals', d.map(w => `${w.query}: best $${(w.best.price + w.best.shipping).toFixed(0)}${w.under ? ` (${w.under} under your $${w.target})` : ''}`).join(' · ') + '.'); } catch { }
  try { const hm = p.home(); if (hm) add('🏠', 'Home', hm); } catch { }
  const text = 'Your week: ' + (s.length ? s.map(x => `${x.title}: ${x.text}`).join('\n') : 'quiet week, nothing to report.');
  return { at: Date.now(), sections: s, text };
}

const RECAP_RE = /^\s*(hey\s+violet[,\s]*)?((give me |show me |what'?s )?(my |the )?(weekly|week'?s?) (recap|summary|review)|how was my week|recap( my week)?)\s*[.!?]*\s*$/i;

module.exports = { buildRecap, RECAP_RE };
