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
    this.current = null;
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

  start(title, source = 'computer') {
    if (this.current) this.finish(false, 'Replaced by a new task');
    this.current = { id: ++this.seq, title: shorten(title), source, startedAt: Date.now(), phase: 'thinking', label: 'Thinking…',
      steps: [], plan: null, planAt: 0, text: '', percent: 2, writingChars: 0 };
    clearInterval(this.timer);
    this.timer = setInterval(() => this.changed(), 1000);   // keep the estimate moving
    this.changed(true);
    return this.current.id;
  }

  /** What Violet is doing right now ("Searching the web…") */
  step(label) {
    const c = this.current; if (!c || !label) return;
    label = shorten(label, 60);
    if (c.steps.length && c.steps[c.steps.length - 1].label === label) return;
    c.steps.push({ label, at: Date.now() });
    if (c.phase !== 'writing') { c.phase = /think/i.test(label) ? 'thinking' : 'working'; if (!c.plan || Date.now() - c.planAt > 4000) c.label = label; }
    this.changed(true);
  }

  /** Streamed answer text: picks up Violet's plan tags and notices when the answer is being written */
  text(t) {
    const c = this.current; if (!c) return;
    c.text += t;
    let m, plan = null;
    TAG.lastIndex = 0;
    while ((m = TAG.exec(c.text))) plan = { step: attr(m[1], 'step'), of: attr(m[1], 'of'), label: shorten(m[2], 60) };
    if (plan && plan.of > 0 && plan.step > 0 && (!c.plan || plan.step !== c.plan.step || plan.of !== c.plan.of)) {
      c.plan = { step: Math.min(plan.step, plan.of), of: Math.min(plan.of, 20) }; c.planAt = Date.now();
      if (plan.label) c.label = plan.label;
      c.phase = 'working';
      this.changed(true);
    }
    const visible = c.text.replace(TAG, '').replace(/<(violet_\w+|remember|forget)\b[\s\S]*?(<\/\1>|$)/g, '').trim();
    if (visible.length > 20) {
      if (c.phase !== 'writing') { c.phase = 'writing'; c.label = 'Writing the answer…'; this.changed(true); }
      c.writingChars = visible.length;
    }
  }

  finish(ok = true, error = '') {
    const c = this.current; if (!c) return;
    clearInterval(this.timer);
    const secs = (Date.now() - c.startedAt) / 1000;
    if (ok) { this.durations.push(secs); if (this.durations.length > 30) this.durations.shift(); }
    this.last = { id: c.id, title: c.title, source: c.source, ok: !!ok, error: error ? shorten(error, 120) : '', finishedAt: Date.now(), seconds: Math.round(secs), steps: c.steps.length };
    this.current = null;
    this.emit('change', this.snapshot());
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

  changed(now) {
    const c = this.current; if (!c) return;
    c.percent = this.estimate(c);
    const t = Date.now();
    if (!now && t - (this.sentAt || 0) < 900) return;
    this.sentAt = t;
    this.emit('change', this.snapshot());
  }

  snapshot() {
    const c = this.current;
    if (!c) return { active: false, last: this.last };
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

module.exports = { Progress, PROGRESS_PROMPT, TAG };
