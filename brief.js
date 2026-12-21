// ============================================================
// Morning brief: one screen with what matters this morning.
// Weather, today's reminders, overnight prints and the printer now,
// servers and game servers, internet and network, your snake, and
// anything waiting from your computer. Shown on the phone (top card),
// as a desktop widget, in chat ("brief me", also from the watch),
// and optionally pushed to your phone at a set time.
// ============================================================

/** providers: {weather, reminders, prints, printer, servers, games, net, snake, inbox} → each returns data or null */
async function buildBrief(p) {
  const now = new Date();
  const overnight = new Date(now); overnight.setDate(now.getDate() - 1); overnight.setHours(18, 0, 0, 0);
  const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999);
  const sections = [];
  const add = (key, icon, title, text, level = 'info') => { if (text) sections.push({ key, icon, title, text, level }); };
  const safe = async (f) => { try { return f ? await f() : null; } catch { return null; } };

  const w = await safe(p.weather);
  if (w && w.ok) add('weather', w.icon || '🌡️', 'Weather', `${w.temp}${w.unit} and ${w.desc.toLowerCase()} in ${w.place.split(',')[0]}. High ${w.high}, low ${w.low}.`);

  const rem = (await safe(p.reminders)) || [];
  const today = rem.filter(r => r.at <= endOfDay.getTime());
  if (today.length) add('reminders', '⏰', 'Today', today.slice(0, 5).map(r => `${new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${r.text}`).join(' · ') + (today.length > 5 ? ` (+${today.length - 5} more)` : ''));

  const prints = (await safe(() => p.prints(overnight.getTime()))) || [];
  const pr = await safe(p.printer);
  const printBits = [];
  for (const i of prints.slice(-3)) printBits.push(`${i.result === 'done' ? '✅' : i.result === 'failed' ? '❌' : '⏹'} "${i.job}" ${i.result === 'done' ? 'finished' : i.result === 'failed' ? `failed at ${i.percent}%` : 'was stopped'}`);
  if (pr && pr.on) {
    if (pr.printing) printBits.push(`now printing "${pr.job}" ${pr.percent}%, ${pr.minutesLeft} min left`);
    else if (!pr.connected) printBits.push('printer not connected');
    const low = (pr.spools || []).filter(s => s.remain != null && s.remain <= 15);
    if (low.length) printBits.push(`low spool: ${low.map(s => `slot ${s.slot} ${s.name} ${s.remain}%`).join(', ')}`);
  }
  if (printBits.length) add('printer', '🖨️', '3D printer', printBits.join(' · '), prints.some(i => i.result === 'failed') ? 'alert' : 'info');

  const sv = await safe(p.servers);
  if (sv) add('servers', '🖥️', 'Computer', sv.text, sv.level);
  const games = await safe(p.games);
  if (games) add('games', '🎮', 'Game servers', games);

  const net = await safe(p.net);
  if (net) {
    const bits = [];
    if (!net.online) bits.push('Internet is DOWN right now');
    const night = (net.outages || []).filter(o => o.to >= overnight.getTime());
    if (night.length) bits.push(`went down ${night.length}× overnight (${night.reduce((a, o) => a + o.minutes, 0)} min total)`);
    const fresh = (net.devices || []).filter(d => !d.trusted && d.firstSeen >= overnight.getTime());
    if (fresh.length) bits.push(`${fresh.length} new device${fresh.length === 1 ? '' : 's'} joined: ${fresh.slice(0, 3).map(d => d.hostname || d.ip).join(', ')}`);
    if (net.lastSpeed) bits.push(`speed ${net.lastSpeed.down} Mbps`);
    if (bits.length) add('net', '📶', 'Network', bits.join(' · '), !net.online || fresh.length ? 'alert' : 'info');
  }

  const sn = await safe(p.snake);
  if (sn && (sn.lastFed || sn.weight)) {
    const bits = [];
    if (sn.feedDue) bits.push(`feeding day (last meal ${sn.daysSinceFed} days ago)`);
    else if (sn.nextFeed) bits.push(`next meal ${new Date(sn.nextFeed).toLocaleDateString([], { weekday: 'long' })}`);
    if (sn.notes && sn.notes.length) bits.push(sn.notes[0]);
    if (bits.length) add('snake', '🐍', sn.name, bits.join(' · '), sn.feedDue || (sn.notes && sn.notes.length) ? 'alert' : 'info');
  }

  for (const e of (await safe(p.extra)) || []) add(e.key, e.icon, e.title, e.text, e.level);

  const inbox = await safe(p.inbox);
  if (inbox && inbox.count) add('inbox', '📥', 'Waiting for you', `${inbox.count} thing${inbox.count === 1 ? '' : 's'} sent to your phone: ${inbox.names.slice(0, 3).join(', ')}`);

  const hour = now.getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const alerts = sections.filter(s => s.level === 'alert');
  // Short line for widgets and the watch
  const line = [w && w.ok ? `${w.temp}${w.unit} ${w.icon}` : '', today.length ? `${today.length} reminder${today.length === 1 ? '' : 's'}` : '',
    pr && pr.printing ? `print ${pr.percent}%` : prints.length ? (prints.some(i => i.result === 'failed') ? 'print failed' : 'print done ✓') : '',
    alerts.length && !(prints.some(i => i.result === 'failed') && alerts.length === 1) ? `${alerts.length} heads-up` : ''].filter(Boolean).join(' · ');
  const text = `${hello}! ` + (sections.length ? sections.map(s => `${s.title}: ${s.text}`).join('\n') : 'Nothing needs you right now.');
  return { at: Date.now(), hello, sections, line: line || 'All quiet', text };
}

/** "brief me", "morning brief", "good morning", "what's my day look like" */
const BRIEF_RE = /^\s*(hey\s+violet[,\s]*)?(good morning|(give me |what'?s |show me )?(my |the )?(morning |daily )?brief(ing)?( me)?|brief me|what'?s (my day|today) look(ing)? like)\s*[.!?]*\s*$/i;

module.exports = { buildBrief, BRIEF_RE };
