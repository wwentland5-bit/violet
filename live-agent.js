// ============================================================
// Violet - Live control (experimental, Skydive-style)
//
// Same safety model as Control mode (Claude only suggests actions
// from a fixed list, Violet runs them, Esc stops everything), but
// tuned to feel live:
//   - smaller, faster screenshots and shorter waits
//   - you can keep talking: each new thing you say is handed to
//     Violet mid-task ("no, the other one"), and if it is still
//     thinking, that thought is cut off and redone with your words
//   - touch the mouse and Violet backs off until you let go, then
//     looks again (the screen may have changed)
//   - "point" actions draw a ring on screen to show you where
//     something is, without clicking ("where do I change this?")
//   - sending, posting and deleting get a few-second countdown on
//     screen first; Esc or moving the mouse cancels it
// Buying, passwords and security settings still stop and ask.
// ============================================================
const fs = require('fs');
const path = require('path');
const { partialPlan } = require('./live-session');
const { patchDiff, REPLAYABLE, NEEDS_LOOK, MATCH } = require('./replays');
const { Agent, parsePlan, describe, CONTROL_RULES } = require('./agent');
const { captureScreen, clearScreenshots } = require('./screen');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const LIVE_RULES = `LIVE MODE (extra rules, these win over the ones above):
- Be quick. Write the JSON keys in this order: "status", "thought", "actions", "message". Short "thought". Do 1 to 4 actions per turn and keep going; don't over-plan.
- The screenshot comes attached to each message (or as a file to Read if the message says so).
- The user may talk to you while you work. Lines marked USER SAID are new instructions from them: the newest one wins, even if it changes the whole task.
- To SHOW the user where something is without clicking, use {"type":"point","x":100,"y":200,"label":"Chart type is here"}. If they only asked where/how to do something, point at it and use status "done" with a one-line tip in "message".
- You can also DRAW on screen to teach. Drawings stay until the user clears them:
  {"type":"circle","x":100,"y":200,"w":80,"h":30,"label":"Layer mask"} circles a box (x, y = top-left corner),
  {"type":"arrow","x":400,"y":300,"toX":120,"toY":210,"label":"Drag this"} draws an arrow,
  {"type":"note","x":500,"y":120,"text":"Short tip shown on screen"} writes a short note on screen,
  {"type":"clear_drawings"} removes them. Drawings never click anything, so they're fine with status "done".
- If you need something from the user to continue, use status "ask" with the question in "message". They'll answer and you'll keep going with the same task.
- Before an action that SENDS or POSTS something (message, email, comment, form) or DELETES something, add "hold":"what will happen" to that action, like {"type":"key","keys":"enter","hold":"Send the message to Sam"}. Violet shows a short countdown so the user can cancel. Don't use "ask" for those any more.
- Still use status "ask" before buying anything, entering a password, or changing account/security settings.`;

/** Words that mean "this action sends or deletes something" when the model forgot to add a hold. */
const RISKY_RE = /\b(send|sending|post|posting|publish|submit|reply|tweet|email|delete|deleting|remove|erase|empty (?:the )?(?:trash|recycle)|uninstall|wipe|format)\b/i;

/** Does this action need a countdown first? Returns the text to show, or ''. */
function holdFor(a, thought) {
  if (!a || typeof a !== 'object') return '';
  if (typeof a.hold === 'string' && a.hold.trim()) return a.hold.trim().slice(0, 120);
  const keys = String(a.keys || '').toLowerCase().replace(/\s+/g, '');
  // Enter / Ctrl+Enter sends, Shift+Delete / Cmd+Backspace deletes, and a click can hit a Send button.
  const sendKey = a.type === 'key' && /(^|\+)(enter|return)$/.test(keys);
  const deleteKey = a.type === 'key' && /(shift\+delete|cmd\+backspace|cmd\+delete|^delete)$/.test(keys);
  const isClick = a.type === 'click';
  if ((sendKey || deleteKey || isClick) && RISKY_RE.test(String(thought || ''))) {
    return String(thought).trim().slice(0, 120);
  }
  return '';
}

const DRAW_TYPES = new Set(['point', 'circle', 'arrow', 'note', 'clear_drawings']);
const isDrawing = (a) => !!a && DRAW_TYPES.has(a.type);
/** Human label for actions, drawings included. */
function label(a) {
  if (!a) return '';
  if (a.type === 'point') return `Point at ${a.x}, ${a.y}${a.label ? ` (${a.label})` : ''}`;
  if (a.type === 'circle') return `Circle ${a.label ? `"${a.label}"` : `at ${a.x}, ${a.y}`}`;
  if (a.type === 'arrow') return `Arrow to ${a.toX}, ${a.toY}${a.label ? ` (${a.label})` : ''}`;
  if (a.type === 'note') return `Note: ${String(a.text || '').slice(0, 60)}`;
  if (a.type === 'clear_drawings') return 'Clear drawings';
  return describe(a);
}
/** Action speed: how fast the pointer moves and keys go, separate from model speed. */
const ACTION_SPEED = {
  deliberate: { delay: 350, glide: 14, glideMs: 320 },
  balanced: { delay: 140, glide: 6, glideMs: 130 },
  fast: { delay: 60, glide: 0, glideMs: 0 }
};

/** "stop", "cancel", "never mind" on their own = stop. */
function isStopWords(text) {
  return /^\s*(?:ok(?:ay)?[\s,]*)?(?:stop|cancel|never ?mind|nevermind|abort|quit|that'?s enough|hold on|wait)[\s.!]*$/i.test(String(text || ''));
}

class LiveAgent extends Agent {
  /**
   * Extra options on top of Agent's:
   *   getCursor()      -> {x, y} in mouse coordinates (same space Violet clicks in)
   *   toOverlay(x, y)  -> {x, y} in overlay window coordinates
   *   getLive()        -> the live settings (speed, holdSec, takeover)
   *   shotWindows()    -> windows to hide while screenshotting
   */
  constructor(opts) {
    super(opts);
    this.getCursor = opts.getCursor || (() => null);
    this.toOverlay = opts.toOverlay || ((x, y) => ({ x, y }));
    this.getLive = opts.getLive || (() => ({}));
    this.shotWindows = opts.shotWindows || this.hideWindows;
    this.said = [];          // things the user said that Violet hasn't seen yet
    this.thinking = false;
    this.interrupted = false;
    this.expected = null;    // where Violet last left the mouse
    this.session = opts.session || null; // fast engine (LiveSession), optional
    this.beforeKeys = opts.beforeKeys || (async () => {});
    this.getDisplay = opts.getDisplay || (() => undefined); // which monitor (undefined = main)
    this.patchAt = opts.patchAt || null; // (shot, x, y) -> fingerprint, for replays
    this.recording = null;               // what this task did, for "Save as replay"
    this.lastRecording = null;
    this.replaying = false; // make sure the Live bar isn't holding keyboard focus
    this.askTimeoutMs = opts.askTimeoutMs || 180000;
    this.turnSeq = 0;
    this.wakeThink = null;
    this.fastBroken = false;
  }

  stop() {
    if (!this.running) return;
    this.stopped = true;
    this.bridge.stop();
    if (this.wakeThink) this.wakeThink({});
    if (this.session) { this.session.close(); this.session.used = false; } // stop it using your plan
  }

  /** New words from the user while running. Returns false if not running. */
  steer(text) {
    const t = String(text || '').trim().slice(0, 600);
    if (!this.running || !t) return false;
    if (isStopWords(t)) { this.stop(); return true; }
    this.said.push(t);
    if (this.recording && !this.asking) this.recording.clean = false; // corrected mid-task: don't offer it as a replay
    this.emit({ type: 'step', step: 0, thought: `You said: "${t}"`, actions: [] });
    this.overlay.status(`Got it: "${t.slice(0, 60)}"`);
    if (this.thinking) {
      this.interrupted = true;
      if (this.wakeThink) this.wakeThink({}); // fast engine: stop waiting, keep the process
      else this.bridge.stop();
    }
    return true;
  }

  /** Has the user grabbed the mouse since Violet last moved it? */
  userHasMouse() {
    if (this.getLive().takeover === false || !this.expected) return false;
    const c = this.getCursor();
    if (!c) return false;
    return Math.abs(c.x - this.expected.x) > 12 || Math.abs(c.y - this.expected.y) > 12;
  }

  /** Wait until the mouse has been still for a moment, then forget where it was. */
  async waitForMouse() {
    this.overlay.status('You have the mouse. I\'ll keep going when you let go…');
    let last = this.getCursor(), still = 0;
    while (!this.stopped && still < 1200) {
      await sleep(150);
      const c = this.getCursor();
      if (c && last && Math.abs(c.x - last.x) < 3 && Math.abs(c.y - last.y) < 3) still += 150; else still = 0;
      last = c;
    }
    this.expected = null;
  }

  /** Countdown before a risky action. Resolves true to go ahead. */
  async countdown(text, secs) {
    const total = Math.max(2, Math.min(15, Math.round(secs || 4)));
    const start = this.getCursor();
    for (let left = total; left > 0; left--) {
      if (this.stopped) return false;
      this.overlay.hold(`${text}`, left);
      for (let i = 0; i < 4; i++) {
        await sleep(250);
        if (this.stopped) { this.overlay.hold('', 0); return false; }
        const c = this.getCursor();
        if (start && c && (Math.abs(c.x - start.x) > 12 || Math.abs(c.y - start.y) > 12)) {
          this.overlay.hold('', 0);
          this.expected = null;
          return false;
        }
      }
    }
    this.overlay.hold('', 0);
    return true;
  }

  /** Remember where an action leaves the mouse. */
  track(a, shot) {
    try {
      if (a.type === 'click' || a.type === 'move' || a.type === 'scroll') {
        const [x, y] = this.toScreen(shot, a.x ?? shot.width / 2, a.y ?? shot.height / 2);
        this.expected = { x, y };
      } else if (a.type === 'drag') {
        const [x, y] = this.toScreen(shot, a.toX, a.toY);
        this.expected = { x, y };
      }
    } catch { /* bad coordinates: the action failed anyway */ }
  }

  point(a, shot) { return this.draw(a, shot); }

  /** Rings, circles, arrows and notes on the overlay. Never clicks. */
  draw(a, shot) {
    const at = (x, y) => { const [mx, my] = this.toScreen(shot, x, y); return this.toOverlay(mx, my); };
    const text = (v, n) => String(v || '').slice(0, n);
    if (a.type === 'clear_drawings') { this.overlay.clearDrawings(); return; }
    if (a.type === 'point') { const p = at(a.x, a.y); this.overlay.point(p.x, p.y, text(a.label, 80)); return; }
    if (a.type === 'circle') {
      const p1 = at(a.x, a.y), p2 = at(Number(a.x) + Math.max(4, Number(a.w) || 40), Number(a.y) + Math.max(4, Number(a.h) || 40));
      this.overlay.draw('circle', [p1.x, p1.y, p2.x - p1.x, p2.y - p1.y], text(a.label, 80));
      return;
    }
    if (a.type === 'arrow') { const p1 = at(a.x, a.y), p2 = at(a.toX, a.toY); this.overlay.draw('arrow', [p1.x, p1.y, p2.x, p2.y], text(a.label, 80)); return; }
    if (a.type === 'note') { const p = at(a.x, a.y); this.overlay.draw('note', [p.x, p.y], text(a.text, 240)); }
  }

  /** Glide the pointer to where it's going so you can follow it (Deliberate / Balanced). */
  async glideTo(a, shot) {
    const sp = ACTION_SPEED[this.getLive().actionSpeed] || ACTION_SPEED.balanced;
    if (!sp.glide || !['click', 'move', 'drag'].includes(a.type)) return;
    const from = this.getCursor();
    if (!from) return;
    let to;
    try { to = this.toScreen(shot, a.x, a.y); } catch { return; }
    for (let i = 1; i <= sp.glide; i++) {
      if (this.stopped) return;
      const t = i / sp.glide, e = t * t * (3 - 2 * t); // ease in-out
      await this.input.move(Math.round(from.x + (to[0] - from.x) * e), Math.round(from.y + (to[1] - from.y) * e));
      await sleep(sp.glideMs / sp.glide);
    }
    this.expected = { x: to[0], y: to[1] };
  }

  /** Start the fast engine early (while you're still talking). */
  prewarm() {
    if (!this.session || !this.fastOk()) return;
    if (this.session.used) { this.session.close(); this.session.used = false; }
    this.session.start(this.liveModel());
  }
  /** Nobody spoke after all: let the warm engine go after a while. */
  cool() { if (this.session && !this.running) this.session.closeSoon(45000); }

  liveModel() { return this.getLive().speed !== 'normal' ? 'haiku' : (this.getSettings().normalModel || ''); }
  /** The fast engine needs Claude (the local brain goes through the old path). */
  fastOk() { return !!this.session && this.getSettings().brain !== 'local' && !this.fastBroken; }

  /** One action with all the live checks. Returns { line, cut }. */
  async doAction(a, shot, thought, live, delay) {
    if (isDrawing(a)) return { line: `OK: ${label(a)}` };
    if (this.said.length) return { line: 'Skipped the rest: the user said something new.', cut: true };
    if (this.userHasMouse()) {
      await this.waitForMouse();
      if (this.recording) this.recording.clean = false;
      return { line: 'Paused: the user moved the mouse, so the screen may have changed. Look again.', cut: true };
    }
    const what = describe(a);
    const hold = holdFor(a, thought);
    if (hold) {
      const go = await this.countdown(hold, live.holdSec);
      if (!go) {
        if (this.stopped) return { line: 'Stopped.', cut: true };
        if (this.recording) this.recording.clean = false;
        return { line: `CANCELLED by the user: ${what} (${hold}). Don't retry it unless they ask.`, cut: true };
      }
    }
    this.overlay.status(what);
    let line;
    try {
      if (a.type === 'type' || a.type === 'key') await this.beforeKeys();
      await this.glideTo(a, shot);
      // Fingerprint the spot BEFORE acting (that's what the screen looks like when it's right to click)
      const patch = this.recording && !this.replaying && NEEDS_LOOK.has(a.type) && this.patchAt ? this.fingerprint(shot, a) : null;
      await this.exec(a, shot); this.track(a, shot); line = `OK: ${what}`;
      if (this.recording && !this.replaying && REPLAYABLE.has(a.type)) this.recording.steps.push({ a, thought, patch, w: shot.width, h: shot.height });
    } catch (err) { line = `FAILED: ${what} (${err.message})`; if (this.recording) this.recording.clean = false; }
    await sleep(delay);
    return { line };
  }

  /**
   * Ask for the next move.
   * Fast engine: screenshot goes in the message, actions start as they stream in.
   * Old path: a fresh `claude -p` that opens the screenshot with Read.
   * Returns { text, error, stopped, interrupted, ran: {results, cut, count} }
   */
  async think({ prompt, shot, rel, model, live, delay, first }) {
    const ran = { results: [], cut: false, count: 0, pointed: false, thought: '' };
    this.thinking = true;
    this.interrupted = false;
    try {
      if (!this.fastOk()) {
        const text = `${prompt}\n\nScreenshot: ${rel} (${shot.width}x${shot.height}). Open it with Read, then reply with the JSON.`;
        const res = await this.bridge.run({ input: text, model, allowedTools: ['Read'], onStatus: () => {} });
        return { ...res, interrupted: this.interrupted, ran };
      }

      // ---- fast engine ----
      if (first && this.session.used && !this.followUp) { this.session.close(); this.session.used = false; }
      this.session.start(model);
      this.session.used = true;
      const img = fs.readFileSync(shot.file).toString('base64');
      let queue = Promise.resolve(), queued = 0, status = null;
      const turnId = ++this.turnSeq;
      const live_ = () => turnId === this.turnSeq && !this.stopped && !ran.cut;
      const enqueue = (a) => {
        queued++;
        if (isDrawing(a)) { try { this.draw(a, shot); ran.pointed = true; } catch { /* bad x/y */ } }
        queue = queue.then(async () => {
          if (!live_()) return;
          if (isDrawing(a)) { ran.results.push(`OK: ${label(a)}`); ran.count++; return; }
          if (status !== 'continue') return;
          const r = await this.doAction(a, shot, ran.thought, live, delay);
          ran.results.push(r.line); ran.count++;
          if (r.cut) ran.cut = true;
        });
      };
      const onText = (full) => {
        if (!live_()) return;
        const pp = partialPlan(full);
        if (pp.status) status = pp.status;
        const th = /"thought"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(full);
        if (th && !ran.thought) { try { ran.thought = JSON.parse(`"${th[1]}"`); } catch { ran.thought = th[1]; } if (ran.thought) this.overlay.status(ran.thought.slice(0, 90)); }
        // Only act early when we already know it's a "continue" turn and know the thought
        // (the thought is what tells a risky Enter apart from a harmless one).
        if (!status) return;
        for (let i = queued; i < pp.actions.length && i < 6; i++) {
          if (status === 'continue' && ran.thought) enqueue(pp.actions[i]);
          else if (isDrawing(pp.actions[i])) enqueue(pp.actions[i]);
          else break;
        }
      };
      const text = first
        ? `${prompt}\n\nThe screenshot is attached (${shot.width}x${shot.height}). Reply with the JSON.`
        : `${prompt}\n\nNew screenshot attached (${shot.width}x${shot.height}). Reply with the JSON.`;
      const turnP = this.session.turn({ text, imageB64: img, onText });
      const stopP = new Promise((r) => { this.wakeThink = r; });
      const res = await Promise.race([turnP, stopP]);
      this.wakeThink = null;
      if (this.interrupted || this.stopped) {
        this.turnSeq++; // ignore whatever that turn still streams
        await queue;
        return { text: '', stopped: this.stopped, interrupted: this.interrupted, ran };
      }
      if (res.error && res.text) return { ...res, ran }; // Claude answered with an error (not signed in, usage limit…): say that, don't retry
      if (res.error && !res.text) {
        // Couldn't use the fast engine at all (old Claude Code?): fall back for the rest of this task.
        if (first) {
          this.fastBroken = true;
          this.session.close();
          return this.think({ prompt, shot, rel, model, live, delay, first });
        }
        return { ...res, ran };
      }
      // Anything the stream didn't start (status came late, or not JSON while streaming)
      const plan = parsePlan(res.text);
      if (plan) {
        status = plan.status;
        if (!ran.thought) ran.thought = String(plan.thought || '');
        for (let i = queued; i < Math.min(plan.actions.length, 6); i++) {
          if (status === 'continue' || isDrawing(plan.actions[i])) enqueue(plan.actions[i]);
        }
      }
      await queue;
      ran.early = true;
      return { text: res.text, ran };
    } finally { this.thinking = false; }
  }

  fingerprint(shot, a) {
    try { return this.patchAt(shot, a.x ?? shot.width / 2, a.y ?? shot.height / 2); } catch { return null; }
  }

  /**
   * Play a saved replay without asking the AI.
   * Returns { ok } or { ok: false, at, why } when the screen looked different (or you stepped in).
   */
  async replaySteps(rec, live, delay) {
    const n = rec.steps.length;
    let shot = null;
    this.replaying = true;
    try {
      for (let i = 0; i < n; i++) {
        if (this.stopped) return { ok: false, at: i, why: 'stopped' };
        const s = rec.steps[i];
        const grab = () => captureScreen(this.screensDir, `replay-${i}`, this.shotWindows(), { maxWidth: s.w || 1024, quality: 70, display: this.getDisplay() });
        if (NEEDS_LOOK.has(s.a.type)) {
          if (!s.patch || !this.patchAt) return { ok: false, at: i, why: 'this step has no saved picture to check against' };
          let matched = false;
          const t0 = Date.now();
          this.overlay.status(`Replay ${i + 1}/${n}: checking the screen…`);
          // Wait up to 6 s for it to look right (pages and menus take a moment to open)
          while (!this.stopped && Date.now() - t0 < 6000) {
            shot = await grab();
            if (s.w && (shot.width !== s.w || shot.height !== s.h)) return { ok: false, at: i, why: 'the screen size is different from when it was saved' };
            if (patchDiff(this.fingerprint(shot, s.a), s.patch) <= MATCH) { matched = true; break; }
            await sleep(400);
          }
          if (this.stopped) return { ok: false, at: i, why: 'stopped' };
          if (!matched) return { ok: false, at: i, why: `step ${i + 1} (${describe(s.a)}) didn't look the same as last time` };
        } else if (!shot) shot = await grab();
        this.overlay.status(`Replay ${i + 1}/${n}: ${label(s.a)}`);
        this.emit({ type: 'step', step: i + 1, thought: `Replay step ${i + 1} of ${n}`, actions: [label(s.a)] });
        const r = await this.doAction(s.a, shot, s.thought, live, delay); // countdown, mouse takeover and glide still apply
        if (r.cut || /^FAILED/.test(r.line)) return { ok: false, at: i, why: r.line.replace(/^(OK|FAILED): /, '') };
        await sleep(150);
      }
      return { ok: true };
    } finally { this.replaying = false; }
  }

  /**
   * @param {string} task
   * @param {{followUp?: boolean}} [opts] followUp = another task from the same open Live bar:
   *   keep the same Claude session so it remembers what you just did.
   */
  async run(task, opts = {}) {
    if (this.running) return;
    this.recording = opts.replay ? null : { task, steps: [], clean: true };
    this.doneOk = false;
    this.replayResult = '';
    this.lastRecording = null;
    this.running = true;
    this.stopped = false;
    this.said = [];
    this.expected = null;
    this.fastBroken = false;
    const settings = this.getSettings();
    const live = this.getLive();
    const fast = live.speed !== 'normal';
    const maxSteps = Math.max(5, Math.min(150, (Number(settings.maxSteps) || 25) * 2));
    const model = this.liveModel();
    const delay = (ACTION_SPEED[live.actionSpeed] || ACTION_SPEED.balanced).delay;
    this.followUp = !!opts.followUp && this.fastOk() && this.session.open && this.session.used;
    const prefs = String(live.instructions || '').trim().slice(0, 2000);

    clearScreenshots(this.screensDir);
    this.overlay.show();
    this.overlay.mode('live');
    this.setEscGuard(true);
    this.overlay.status('Live: looking…');

    let feedback = null, badReplies = 0, step = 0, ended = false, pointed = false, sinceFresh = 0;
    const recent = [];

    try {
      await this.input.start();
      if (opts.replay) {
        const rec = opts.replay;
        const r = await this.replaySteps(rec, live, delay);
        if (r.ok) {
          this.emit({ type: 'delta', text: `Replayed "${rec.name}": ${rec.steps.length} step${rec.steps.length === 1 ? '' : 's'}, no AI needed.` });
          this.replayResult = 'ok';
          ended = true;
        } else if (!this.stopped && opts.noHandover) {
          // Scheduled replay set to "stop and tell me": no AI
          this.replayResult = `stopped at step ${r.at + 1}`;
          this.emit({ type: 'delta', text: `Replay "${rec.name}" stopped at step ${r.at + 1} of ${rec.steps.length}: ${r.why}. Nothing else was done.` });
          ended = true;
        } else if (!this.stopped) {
          // The screen changed since it was saved: let Live control finish the job from here.
          this.replayResult = `handed over at step ${r.at + 1}`;
          this.emit({ type: 'step', step: 0, thought: `Replay stopped at step ${r.at + 1} of ${rec.steps.length}: ${r.why}. Handing the rest to Live control.`, actions: [] });
          task = rec.task || task;
          feedback = r.at > 0
            ? `A saved replay of this task already did steps 1 to ${r.at} of ${rec.steps.length}, then ${r.why}. Look at the screen and finish the task from here.`
            : `A saved replay of this task couldn't start because ${r.why}. Do the task yourself from what's on screen now.`;
        } else this.replayResult = 'stopped';
      }
      while (!ended && step < maxSteps && !this.stopped) {
        step++;
        // Fresh fast session every 20 steps so old screenshots don't slow it down.
        let first = step === 1;
        if (this.fastOk() && ++sinceFresh > 20) { sinceFresh = 1; first = true; if (this.session) this.session.used = true; }
        const shot = await captureScreen(this.screensDir, `live-${step}`, this.shotWindows(), { maxWidth: fast ? 1024 : 1280, quality: fast ? 65 : 78, display: this.getDisplay() });
        const rel = path.join('screens', path.basename(shot.file)).replace(/\\/g, '/');
        const heard = this.said.splice(0);
        const heardText = heard.length ? `\n\nUSER SAID (newest last):\n${heard.map(h => `- "${h}"`).join('\n')}` : '';

        let prompt;
        if (first) {
          const progress = step > 1 && recent.length ? `\n\nPROGRESS SO FAR (you already did this):\n${recent.slice(-6).map(r => `- ${r}`).join('\n')}` : '';
          prompt = this.followUp && step === 1
            ? `NEW TASK (the last one is finished, keep the same rules): ${task}`
            : `<violet_instructions>\n${this.buildInstructions(false)}\n\n${CONTROL_RULES}\n\n${LIVE_RULES}${prefs ? `\n\nTHE USER'S LIVE CONTROL PREFERENCES (follow these):\n${prefs}` : ''}\n</violet_instructions>\n\nTASK: ${task}${progress}${feedback ? `\n\n${step > 1 ? 'Results of your last actions:\n' : ''}${feedback}` : ''}`;
          prompt += heardText;
        } else {
          prompt = `${feedback ? `Results of your last actions:\n${feedback}` : 'Keep going.'}${heardText}`;
        }

        const res = await this.think({ prompt, shot, rel, model, live, delay, first });
        if (this.stopped) break;
        if (res.interrupted) {
          // Cut off mid-thought by something you said: look again with your words.
          this.interrupted = false;
          this.said.unshift(...heard);
          const did = res.ran.results.length ? `\nBefore that you did:\n${res.ran.results.join('\n')}` : '';
          feedback = `You were interrupted by the user before you finished. Do what they just said.${did}`;
          continue;
        }
        if (res.stopped) break;
        if (res.error) { this.emit({ type: 'error', text: res.error }); ended = true; break; }

        const plan = parsePlan(res.text);
        if (!plan) {
          if (++badReplies >= 3) { this.emit({ type: 'error', text: 'The model kept replying in the wrong format, so I stopped.' }); ended = true; break; }
          feedback = 'Your last reply was not valid JSON. Reply with ONLY the JSON object described in the rules.';
          continue;
        }
        badReplies = 0;
        const thought = String(plan.thought || '');
        const actions = plan.actions.slice(0, 6);
        if (thought) recent.push(thought.slice(0, 140));
        this.emit({ type: 'step', step, thought, actions: actions.map(label) });
        if (thought && !res.ran.early) this.overlay.status(thought.slice(0, 90));

        if (res.ran.early) {
          // Fast engine already ran (or started) the actions while the reply streamed.
          if (res.ran.pointed) pointed = true;
        } else {
          // Old path: points always show, even on done/ask
          for (const a of actions) if (isDrawing(a)) { try { this.draw(a, shot); pointed = true; } catch { /* bad x/y */ } }
        }

        if (plan.status === 'ask') {
          // Ask, then wait for your answer (voice or typed in the Live bar) and keep going.
          const q = String(plan.message || 'I need your input to continue.');
          this.emit({ type: 'question', text: q });
          this.asking = true;
          this.overlay.status(`Question: ${q.slice(0, 80)}`);
          const t0 = Date.now();
          while (!this.stopped && !this.said.length && Date.now() - t0 < this.askTimeoutMs) await sleep(150);
          this.asking = false;
          if (this.stopped) break;
          if (!this.said.length) { this.emit({ type: 'delta', text: q }); this.emit({ type: 'ask' }); ended = true; break; }
          feedback = `You asked: "${q.slice(0, 200)}". The user answered (see USER SAID). Keep going with the task.`;
          continue;
        }
        if (plan.status === 'done') {
          if (this.said.length) { feedback = 'You said done, but the user just said something new.'; continue; }
          this.doneOk = true;
          this.emit({ type: 'delta', text: String(plan.message || 'Done!') });
          ended = true;
          break;
        }

        let results = res.ran.results, cutShort = res.ran.cut;
        if (!res.ran.early) {
          results = [];
          for (const a of actions) {
            if (this.stopped) break;
            const r = await this.doAction(a, shot, thought, live, delay);
            results.push(r.line);
            if (r.cut) { cutShort = true; break; }
          }
        }
        if (this.stopped) break;
        feedback = results.length ? results.join('\n') : 'You sent no actions.';
        if (!cutShort) await sleep(fast ? 120 : 250);
      }

      if (ended && !this.stopped && this.doneOk && this.recording && this.recording.clean && this.recording.steps.length) {
        this.lastRecording = { task: this.recording.task, steps: this.recording.steps };
        this.emit({ type: 'recorded', steps: this.recording.steps.length });
      }
      if (this.stopped) this.emit({ type: 'delta', text: 'Stopped. You have control back.' });
      else if (!ended && step >= maxSteps) this.emit({ type: 'delta', text: `I stopped after ${maxSteps} live steps so I don't run forever. Tell me to keep going.` });
      if (pointed && !this.stopped) await sleep(3500); // leave the ring up long enough to see
    } catch (err) {
      this.emit({ type: 'error', text: `Live control stopped: ${err.message}` });
    } finally {
      this.setEscGuard(false);
      this.overlay.hold('', 0);
      if (this.overlay.end) this.overlay.end(); // keeps drawings up if there are any
      else { this.overlay.mode(''); this.overlay.hide(); }
      try { clearScreenshots(this.screensDir); } catch { /* fine */ } // like Skydive: screenshots aren't kept
      this.running = false;
      this.thinking = false;
      if (this.session) this.session.closeSoon(90000); // stays warm a bit for a follow-up
      this.emit({ type: 'done' });
    }
  }
}

module.exports = { LiveAgent, partialPlan, isDrawing, label, ACTION_SPEED, LIVE_RULES, holdFor, isStopWords, RISKY_RE };

