// ============================================================
// Violet - Replays ("teach once, replay free")
//
// After Live control finishes a task, you can save what it did.
// Next time, Violet repeats the same clicks and typing WITHOUT
// asking Claude (fast, and doesn't touch your plan). Before every
// click it checks that the spot looks the same as last time (a tiny
// 12x12 grayscale "fingerprint" around the target). If it doesn't,
// Violet hands the rest of the job to Live control.
// ============================================================
const fs = require('fs');

const MAX_REPLAYS = 50;
const MAX_STEPS = 80;
const MATCH = 24;   // average difference (0-255) that still counts as "looks the same"

/** Average difference between two fingerprints (0 = identical, 255 = opposite). */
function patchDiff(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 255;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}

/** Actions worth remembering (drawings and pure looking are skipped). */
const REPLAYABLE = new Set(['click', 'move', 'drag', 'scroll', 'type', 'key', 'wait', 'open']);
/** Actions that point somewhere on screen, so they get a fingerprint check. */
const NEEDS_LOOK = new Set(['click', 'move', 'drag', 'scroll']);

/** "replay morning setup", "run replay morning setup", "Replay: morning setup" -> "morning setup" */
function replayName(text) {
  const m = /^\s*(?:run |play |do )?(?:the )?replay:?\s+(.+?)[\s.!]*$/i.exec(String(text || ''));
  return m ? m[1].trim() : '';
}

class Replays {
  constructor({ file }) {
    this.file = file;
    this.items = [];
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(j.items)) this.items = j.items; } catch { /* first run */ }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ items: this.items })); } catch { /* disk full etc. */ } }

  /** Short view for the Settings list (no fingerprints). */
  list() {
    return this.items.map(r => ({ id: r.id, name: r.name, task: r.task, steps: r.steps.length, created: r.created, runs: r.runs || 0, lastRun: r.lastRun || 0, lastResult: r.lastResult || '', schedule: r.schedule && r.schedule.on ? { on: true, days: r.schedule.days, time: r.schedule.time, handover: !!r.schedule.handover } : null }))
      .sort((a, b) => (b.lastRun || b.created) - (a.lastRun || a.created));
  }
  get(id) { return this.items.find(r => r.id === id) || null; }

  /** Find by spoken/typed name: exact first, then "contains". */
  find(name) {
    const n = String(name || '').toLowerCase().trim();
    if (!n) return null;
    return this.items.find(r => r.name.toLowerCase() === n)
      || this.items.find(r => r.name.toLowerCase().includes(n) || n.includes(r.name.toLowerCase()))
      || null;
  }

  /** Save a recording from LiveAgent. Returns the new replay. */
  add(rec, name) {
    if (!rec || !Array.isArray(rec.steps) || !rec.steps.length) throw new Error('Nothing to save: that task didn\'t click or type anything.');
    const steps = rec.steps.filter(s => s && s.a && REPLAYABLE.has(s.a.type)).slice(0, MAX_STEPS).map(s => ({
      a: s.a, thought: String(s.thought || '').slice(0, 200),
      patch: Array.isArray(s.patch) ? s.patch.slice(0, 400) : null, w: s.w || 0, h: s.h || 0
    }));
    if (!steps.length) throw new Error('Nothing to save: that task didn\'t click or type anything.');
    let base = String(name || rec.task || 'Replay').replace(/\s+/g, ' ').trim().slice(0, 48) || 'Replay';
    let final = base;
    for (let i = 2; this.items.some(r => r.name.toLowerCase() === final.toLowerCase()); i++) final = `${base} (${i})`;
    const item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: final, task: String(rec.task || '').slice(0, 2000), created: Date.now(), runs: 0, steps };
    this.items.push(item);
    while (this.items.length > MAX_REPLAYS) this.items.shift();
    this.save();
    return item;
  }
  rename(id, name) {
    const r = this.get(id);
    const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!r || !n) return false;
    r.name = n; this.save(); return true;
  }
  remove(id) { this.items = this.items.filter(r => r.id !== id); this.save(); }
  /**
   * Schedule: { on, days: [0-6] (Sun=0), time: "HH:MM", handover: false }
   * handover false = if the screen looks different, stop and tell you (no AI, no plan use).
   */
  setSchedule(id, sch) {
    const r = this.get(id);
    if (!r) return false;
    if (!sch || !sch.on) { r.schedule = { ...(r.schedule || {}), on: false }; this.save(); return true; }
    const days = [...new Set((sch.days || []).map(Number).filter(d => d >= 0 && d <= 6))].sort();
    if (!days.length) throw new Error('Pick at least one day.');
    if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(sch.time || ''))) throw new Error('Pick a time, like 08:00.');
    r.schedule = { on: true, days, time: sch.time, handover: !!sch.handover, lastSlot: (r.schedule && r.schedule.lastSlot) || '' };
    this.save();
    return true;
  }
  /** Replays whose time has come (within the last `windowMin` minutes) and haven't run for this slot yet. */
  due(now = new Date(), windowMin = 15) {
    const out = [];
    for (const r of this.items) {
      const s = r.schedule;
      if (!s || !s.on) continue;
      const [h, m] = s.time.split(':').map(Number);
      const at = new Date(now); at.setHours(h, m, 0, 0);
      if (!s.days.includes(at.getDay())) continue;
      const diff = (now - at) / 60000;
      const slot = `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()} ${s.time}`;
      if (diff >= 0 && diff < windowMin && s.lastSlot !== slot) out.push({ replay: r, slot });
    }
    return out;
  }
  markSlot(id, slot) { const r = this.get(id); if (r && r.schedule) { r.schedule.lastSlot = slot; this.save(); } }
  noteRun(id, result) { const r = this.get(id); if (!r) return; r.runs = (r.runs || 0) + 1; r.lastRun = Date.now(); r.lastResult = result; this.save(); }
}

module.exports = { Replays, patchDiff, replayName, REPLAYABLE, NEEDS_LOOK, MATCH };
