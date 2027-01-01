// ============================================================
// Violet - "What did I miss?"
// Violet keeps a short journal of what happened (alerts, prints,
// mission reports, phone messages, tank events). When you come back
// to the computer after a while (screen unlock, or no mouse/keyboard
// for a while and then activity), a small card sums up what happened.
// If nothing happened, nothing shows.
// ============================================================

const KEEP = 300;

class Journal {
  constructor(now = Date.now) { this.items = []; this.now = now; }
  /** kind: print | printer | watch | mission | phone | tank | sensor | replay | alert */
  add(kind, title, detail = '', level = 'info') {
    this.items.push({ t: this.now(), kind, title: String(title).slice(0, 140), detail: String(detail).slice(0, 300), level });
    if (this.items.length > KEEP) this.items.splice(0, this.items.length - KEEP);
  }
  since(t) { return this.items.filter(i => i.t >= t); }
}

const ICON = { print: '🖨', printer: '🖨', watch: '👁', mission: '🎯', phone: '📱', tank: '🐍', sensor: '🌡', replay: '▶', alert: '⚠' };
const away = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };

/**
 * Build the card. Repeats of the same alert are folded together ("×3").
 * @returns {null | { title, away, items: [{icon, text, level, count}] }}
 */
function summarize(journal, since, now = Date.now()) {
  const evts = journal.since(since);
  if (!evts.length) return null;
  const groups = new Map();
  for (const e of evts) {
    const key = `${e.kind}|${e.title}`;
    const g = groups.get(key);
    if (g) { g.count++; g.last = e; } else groups.set(key, { first: e, last: e, count: 1 });
  }
  const order = { alert: 0, info: 1, good: 2 };
  const items = [...groups.values()]
    .sort((a, b) => (order[a.last.level] ?? 1) - (order[b.last.level] ?? 1) || b.last.t - a.last.t)
    .slice(0, 8)
    .map(g => ({ icon: ICON[g.last.kind] || '•', text: g.last.detail ? `${g.last.title}: ${g.last.detail}` : g.last.title, level: g.last.level, count: g.count, kind: g.last.kind }));
  return { title: 'While you were away', away: away(now - since), items, alerts: items.filter(i => i.level === 'alert').length };
}

/**
 * Decides when "you're back". Call lock()/unlock() from the OS events where they exist,
 * and idle(seconds) every 30 s as a fallback (Linux has no lock events in Electron).
 */
class AwayWatcher {
  constructor({ minAwayMin = () => 10, onBack, now = Date.now }) {
    this.minAwayMin = minAwayMin; this.onBack = onBack; this.now = now;
    this.awaySince = 0;
  }
  lock() { if (!this.awaySince) this.awaySince = this.now(); }
  unlock() { this.back(); }
  /** seconds since the last mouse/keyboard input */
  idle(sec) {
    const needed = this.minAwayMin() * 60;
    if (sec >= needed && !this.awaySince) this.awaySince = this.now() - sec * 1000;
    else if (sec < 30 && this.awaySince) this.back();
  }
  back() {
    const since = this.awaySince;
    this.awaySince = 0;
    if (since && this.now() - since >= this.minAwayMin() * 60000) this.onBack(since);
  }
}

module.exports = { Journal, summarize, AwayWatcher };
