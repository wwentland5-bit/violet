// ============================================================
// Task progress: how far along Violet is with what you asked.
//
// Two sources:
//  1. Violet's own plan. For multi-step jobs Violet writes
//     <violet_progress step="2" of="4">Comparing prices</violet_progress>
//     (hidden from the chat), so the bar knows exactly where it is.
//  2. What Violet is doing (searching, reading a page, writing the answer)
//     plus how long tasks usually take here, for an honest estimate
//     when there's no plan.
// The bar only ever moves forward, and only reaches 100% when it's done.
// ============================================================
const { EventEmitter } = require('events');

const TAG = /<violet_progress\b([^>]*)>([\s\S]*?)<\/violet_progress>/gi;

function attr(s, name) { const m = new RegExp(`${name}\\s*=\\s*"?(\\d+)`, 'i').exec(s); return m ? Number(m[1]) : 0; }
function shorten(t, n = 70) { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

class Progress extends EventEmitter {
  constructor() {
    super();
    this.tasks = new Map();   // id → task (the computer and the phone can both be working)
    this.last = null;
    this.durations = [];   // seconds of recent finished tasks → "usually takes"
    this.seq = 0;
    this.timer = null;
  }

  typical() {
    if (!this.durations.length) return 20;
    const s = [...this.durations].sort((a, b) => a - b);
    return Math.max(6, Math.min(240, s[Math.floor(s.length / 2)]));
  }

  /** The newest task still running (optionally from one source: 'computer' or 'phone') */
  active(source) {
    let best = null;
    for (const t of this.tasks.values()) {
      if (Date.now() - t.startedAt > 30 * 60000) { this.tasks.delete(t.id); if (!this.tasks.size) { clearInterval(this.timer); this.timer = null; } continue; }   // stuck for 30 min: drop it
      if ((!source || t.source === source) && (!best || t.startedAt > best.startedAt)) best = t;
    }
    return best;
  }
  get current() { return this.active(); }

  start(title, source = 'computer') {
    for (const t of [...this.tasks.values()]) if (t.source === source) this.finish(t.id, false, 'Replaced by a new task');
    const c = { id: ++this.seq, title: shorten(title), source, startedAt: Date.now(), phase: 'thinking', label: 'Thinking…',
      steps: [], plan: null, planAt: 0, text: '', percent: 2, writingChars: 0 };
    this.tasks.set(c.id, c);
    if (!this.timer) { this.timer = setInterval(() => { for (const id of this.tasks.keys()) this.changed(false, id); }, 1000); if (this.timer.unref) this.timer.unref(); }   // keep estimates moving
    this.changed(true, c.id);
    return c.id;
  }

  /** What Violet is doing right now ("Searching the web…") */
  step(id, label) {
    const c = this.tasks.get(id); if (!c || !label) return;
    label = shorten(label, 60);
    if (c.steps.length && c.steps[c.steps.length - 1].label === label) return;
    c.steps.push({ label, at: Date.now() });
    if (c.phase !== 'writing') { c.phase = /think/i.test(label) ? 'thinking' : 'working'; if (!c.plan || Date.now() - c.planAt > 4000) c.label = label; }
    this.changed(true, id);
  }

  /** Streamed answer text: picks up Violet's plan tags and notices when the answer is being written */
  text(id, t) {
    const c = this.tasks.get(id); if (!c) return;
    c.text += t;
    let m, plan = null;
    TAG.lastIndex = 0;
    while ((m = TAG.exec(c.text))) plan = { step: attr(m[1], 'step'), of: attr(m[1], 'of'), label: shorten(m[2], 60) };
    if (plan && plan.of > 0 && plan.step > 0 && (!c.plan || plan.step !== c.plan.step || plan.of !== c.plan.of)) {
      c.plan = { step: Math.min(plan.step, plan.of), of: Math.min(plan.of, 20) }; c.planAt = Date.now();
      if (plan.label) c.label = plan.label;
      c.phase = 'working';
      this.changed(true, id);
    }
    const visible = c.text.replace(TAG, '').replace(/<(violet_\w+|remember|forget)\b[\s\S]*?(<\/\1>|$)/g, '').trim();
    if (visible.length > 20) {
      if (c.phase !== 'writing') { c.phase = 'writing'; c.label = 'Writing the answer…'; this.changed(true, id); }
      c.writingChars = visible.length;
    }
  }

  finish(id, ok = true, error = '') {
    const c = this.tasks.get(id); if (!c) return;
    this.tasks.delete(id);
    if (!this.tasks.size) { clearInterval(this.timer); this.timer = null; }
    const secs = (Date.now() - c.startedAt) / 1000;
    if (ok) { this.durations.push(secs); if (this.durations.length > 30) this.durations.shift(); }
    this.last = { id: c.id, title: c.title, source: c.source, ok: !!ok, error: error ? shorten(error, 120) : '', finishedAt: Date.now(), seconds: Math.round(secs), steps: c.steps.length };
    this.emit('change', { active: false, id: c.id, source: c.source, last: this.last });
  }

  /** 0-100, never goes backwards, 100 only when finished */
  estimate(c) {
    const el = (Date.now() - c.startedAt) / 1000, T = this.typical();
    let p;
    if (c.plan) {
      const slice = 1 / c.plan.of, inStep = 1 - Math.exp(-((Date.now() - c.planAt) / 1000) / Math.max(5, T / c.plan.of));
      p = (c.plan.step - 1) * slice + slice * 0.85 * inStep;
    } else {
      p = 1 - Math.exp(-(el / T) * 1.1 - c.steps.length * 0.12);
      p = Math.min(p, 0.85);
    }
    if (c.phase === 'writing') p = Math.max(p, 0.88) + Math.min(0.09, c.writingChars / 4000);
    return Math.max(c.percent, Math.min(97, Math.round(p * 100)));
  }

  changed(now, id) {
    const c = this.tasks.get(id); if (!c) return;
    c.percent = this.estimate(c);
    const t = Date.now();
    if (!now && t - (c.sentAt || 0) < 900) return;
    c.sentAt = t;
    this.emit('change', this.view(c));
  }

  /** The newest running task (optionally only 'phone' or 'computer'), or the last finished one */
  snapshot(source) {
    const c = this.active(source);
    return c ? this.view(c) : { active: false, last: this.last };
  }

  view(c) {
    const el = Math.round((Date.now() - c.startedAt) / 1000);
    return {
      active: true, id: c.id, title: c.title, source: c.source, phase: c.phase, label: c.label, percent: c.percent,
      step: c.plan ? c.plan.step : 0, of: c.plan ? c.plan.of : 0, elapsed: el,
      usually: this.durations.length >= 3 ? Math.round(this.typical()) : 0,
      steps: c.steps.slice(-6).map(s => s.label), last: this.last
    };
  }

  /** Listen while a request is open; returns the "stop listening" function */
  subscribe(fn) { this.on('change', fn); return () => this.off('change', fn); }
}

/** Instructions for Violet: how to report its plan */
const PROGRESS_PROMPT = 'Progress: when a request will take several steps (several searches, comparing options, research, multi-part tasks), ' +
  'report your plan with hidden tags the user never sees: put <violet_progress step="1" of="N">short label, 2-5 words</violet_progress> before you start, ' +
  'and another one with the next step number before each new step. N is your honest estimate of the steps. Skip the tags for quick answers.';

/** Instructions for Violet: tappable follow-up suggestions */
const SUGGEST_PROMPT = 'Follow-ups: when it would help, end your answer with <violet_suggest>2-3 short next questions or actions the user might tap, ' +
  'each under 6 words, separated by |</violet_suggest> (written as the user would say them, e.g. "Show cheaper ones | Set a reminder"). Skip it for small talk and simple facts.';
/** "<violet_suggest>A | B</violet_suggest>" → ['A', 'B'] */
function suggestions(text) {
  const m = /<violet_suggest>([\s\S]*?)<\/violet_suggest>/i.exec(String(text || ''));
  return m ? m[1].split('|').map(s => s.replace(/[<>]/g, '').trim()).filter(s => s && s.length <= 60).slice(0, 3) : [];
}

module.exports = { Progress, PROGRESS_PROMPT, SUGGEST_PROMPT, suggestions, TAG };
