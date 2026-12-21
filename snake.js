// ============================================================
// Snake care log: feedings (and refusals), sheds, weights, cleanings, notes.
// Reminds you when a feeding is due and points out things worth a look:
// no shed in a long time, weight dropping, several refusals in a row.
// You set the feeding interval; Violet doesn't guess for your snake.
// ============================================================
const fs = require('fs');

const DAY = 86400000;
const KINDS = { feed: 'Fed', refused: 'Refused food', shed: 'Shed', weight: 'Weighed', clean: 'Cleaned enclosure', water: 'Fresh water', note: 'Note' };

class SnakeLog {
  /** opts: file, notify(title, message, level) */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { name: 'My snake', species: 'California kingsnake', feedEveryDays: 10, shedWarnDays: 70, remind: true, entries: [], lastReminded: 0 };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  start() { this.timer = setInterval(() => this.check(), 30 * 60000); setTimeout(() => this.check(), 60000); }
  stop() { clearInterval(this.timer); }

  settings(patch) {
    for (const k of ['name', 'species']) if (typeof patch[k] === 'string') this.data[k] = patch[k].trim().slice(0, 60) || this.data[k];
    if (Number(patch.feedEveryDays) >= 1 && Number(patch.feedEveryDays) <= 60) this.data.feedEveryDays = Math.round(Number(patch.feedEveryDays));
    if (Number(patch.shedWarnDays) >= 14 && Number(patch.shedWarnDays) <= 365) this.data.shedWarnDays = Math.round(Number(patch.shedWarnDays));
    if (typeof patch.remind === 'boolean') this.data.remind = patch.remind;
    this.save();
    return this.summary();
  }

  /** Add an entry. kind: feed|refused|shed|weight|clean|water|note. value: grams for weight, food item for feed */
  add({ kind, value, note, at }) {
    if (!KINDS[kind]) throw new Error('Unknown entry type.');
    const e = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind, at: Number(at) || Date.now() };
    if (kind === 'weight') { const g = Number(String(value).replace(/[^\d.]/g, '')); if (!(g > 0 && g < 20000)) throw new Error('Weight should be in grams, like 412.'); e.grams = Math.round(g); }
    else if (value) e.value = String(value).slice(0, 80);
    if (note) e.note = String(note).slice(0, 300);
    this.data.entries.push(e);
    this.data.entries.sort((a, b) => a.at - b.at);
    this.save();
    return e;
  }
  remove(id) { this.data.entries = this.data.entries.filter(e => e.id !== id); this.save(); }

  last(kind) { for (let i = this.data.entries.length - 1; i >= 0; i--) if (this.data.entries[i].kind === kind) return this.data.entries[i]; return null; }

  /** Everything the screens need, plus plain-language heads-ups */
  summary() {
    const d = this.data, now = Date.now();
    const fed = this.last('feed'), shed = this.last('shed');
    const weights = d.entries.filter(e => e.kind === 'weight');
    const lastW = weights[weights.length - 1] || null;
    const nextFeed = fed ? fed.at + d.feedEveryDays * DAY : null;
    const notes = [];
    // Refusals in a row (since the last meal)
    const sinceMeal = d.entries.filter(e => !fed || e.at > fed.at);
    const refusals = sinceMeal.filter(e => e.kind === 'refused').length;
    if (refusals >= 2) notes.push(`${refusals} refused meals in a row. Common before a shed or in winter; if it keeps up or weight drops, check temps and talk to a reptile vet.`);
    if (shed && now - shed.at > d.shedWarnDays * DAY) notes.push(`No shed logged in ${Math.floor((now - shed.at) / DAY)} days.`);
    // Weight: compare with the highest weight in the last 90 days
    const recent = weights.filter(w => w.at > now - 90 * DAY);
    if (lastW && recent.length >= 2) {
      const top = Math.max(...recent.map(w => w.grams));
      const drop = Math.round(100 * (top - lastW.grams) / top);
      if (drop >= 10) notes.push(`Weight is down ${drop}% from ${top} g in the last 3 months.`);
    }
    return {
      name: d.name, species: d.species, feedEveryDays: d.feedEveryDays, shedWarnDays: d.shedWarnDays, remind: d.remind,
      lastFed: fed ? { at: fed.at, value: fed.value || '' } : null,
      daysSinceFed: fed ? Math.floor((now - fed.at) / DAY) : null,
      nextFeed, feedDue: !!(nextFeed && now >= nextFeed - 12 * 3600000),
      lastShed: shed ? shed.at : null, daysSinceShed: shed ? Math.floor((now - shed.at) / DAY) : null,
      weight: lastW ? { grams: lastW.grams, at: lastW.at } : null,
      weights: weights.slice(-24).map(w => ({ at: w.at, grams: w.grams })),
      notes,
      recent: d.entries.slice(-30).reverse().map(e => ({ ...e, label: KINDS[e.kind] }))
    };
  }

  /** One reminder per due feeding (morning or later, not at night) */
  check() {
    const s = this.summary(), h = new Date().getHours();
    if (!this.data.remind || !s.feedDue || h < 9 || h > 21) return;
    if (this.data.lastReminded > (s.lastFed ? s.lastFed.at : 0)) return;
    this.data.lastReminded = Date.now(); this.save();
    if (this.notify) this.notify(`${s.name}: feeding day`, s.daysSinceFed != null ? `Last meal was ${s.daysSinceFed} days ago. Log it in Violet when done.` : 'Time to feed.', 'info');
  }

  /** Short text for chat and the morning brief */
  line() {
    const s = this.summary();
    if (!this.data.entries.length) return '';
    const bits = [];
    if (s.daysSinceFed != null) bits.push(s.feedDue ? `${s.name} is due to eat (last meal ${s.daysSinceFed} days ago)` : `${s.name} ate ${s.daysSinceFed === 0 ? 'today' : s.daysSinceFed + ' days ago'}`);
    if (s.daysSinceShed != null) bits.push(`last shed ${s.daysSinceShed} days ago`);
    if (s.weight) bits.push(`${s.weight.grams} g`);
    return bits.join(', ') + (s.notes.length ? '. Heads-up: ' + s.notes.join(' ') : '.');
  }
}

module.exports = { SnakeLog, KINDS };
