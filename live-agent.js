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
const { Agent, parsePlan, describe, CONTROL_RULES } = require('./agent');
const { captureScreen, clearScreenshots } = require('./screen');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const LIVE_RULES = `LIVE MODE (extra rules, these win over the ones above):
- Be quick. Write the JSON keys in this order: "status", "thought", "actions", "message". Short "thought". Do 1 to 4 actions per turn and keep going; don't over-plan.
- The screenshot comes attached to each message (or as a file to Read if the message says so).
- The user may talk to you while you work. Lines marked USER SAID are new instructions from them: the newest one wins, even if it changes the whole task.
- To SHOW the user where something is without clicking, use {"type":"point","x":100,"y":200,"label":"Chart type is here"}. If they only asked where/how to do something, point at it and use status "done" with a one-line tip in "message".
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

  point(a, shot) {
    const [mx, my] = this.toScreen(shot, a.x, a.y);
    const p = this.toOverlay(mx, my);
    this.overlay.point(p.x, p.y, String(a.label || '').slice(0, 80));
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
    if (a.type === 'point') return { line: 'OK: pointed' };
    if (this.said.length) return { line: 'Skipped the rest: the user said something new.', cut: true };
    if (this.userHasMouse()) {
      await this.waitForMouse();
      return { line: 'Paused: the user moved the mouse, so the screen may have changed. Look again.', cut: true };
    }
    const label = describe(a);
    const hold = holdFor(a, thought);
    if (hold) {
      const go = await this.countdown(hold, live.holdSec);
      if (!go) {
        if (this.stopped) return { line: 'Stopped.', cut: true };
        return { line: `CANCELLED by the user: ${label} (${hold}). Don't retry it unless they ask.`, cut: true };
      }
    }
    this.overlay.status(label);
    let line;
    try { await this.exec(a, shot); this.track(a, shot); line = `OK: ${label}`; } catch (err) { line = `FAILED: ${label} (${err.message})`; }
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
      if (first && this.session.used) { this.session.close(); this.session.used = false; }
      this.session.start(model);
      this.session.used = true;
      const img = fs.readFileSync(shot.file).toString('base64');
      let queue = Promise.resolve(), queued = 0, status = null;
      const turnId = ++this.turnSeq;
      const live_ = () => turnId === this.turnSeq && !this.stopped && !ran.cut;
      const enqueue = (a) => {
        queued++;
        if (a.type === 'point') { try { this.point(a, shot); ran.pointed = true; } catch { /* bad x/y */ } }
        queue = queue.then(async () => {
          if (!live_()) return;
          if (a.type === 'point') { ran.results.push('OK: pointed'); ran.count++; return; }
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
          else if (pp.actions[i].type === 'point') enqueue(pp.actions[i]);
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
      if (res.error && !res.text) {
        // Couldn't use the fast engine (old Claude Code?): fall back for the rest of this task.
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
          if (status === 'continue' || plan.actions[i].type === 'point') enqueue(plan.actions[i]);
        }
      }
      await queue;
      ran.early = true;
      return { text: res.text, ran };
    } finally { this.thinking = false; }
  }

  async run(task) {
    if (this.running) return;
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
    const delay = fast ? 70 : 150;

    clearScreenshots(this.screensDir);
    this.overlay.show();
    this.overlay.mode('live');
    this.setEscGuard(true);
    this.overlay.status('Live: looking…');

    let feedback = null, badReplies = 0, step = 0, ended = false, pointed = false, sinceFresh = 0;
    const recent = [];

    try {
      await this.input.start();
      while (step < maxSteps && !this.stopped) {
        step++;
        // Fresh fast session every 20 steps so old screenshots don't slow it down.
        let first = step === 1;
        if (this.fastOk() && ++sinceFresh > 20) { sinceFresh = 1; first = true; if (this.session) this.session.used = true; }
        const shot = await captureScreen(this.screensDir, `live-${step}`, this.shotWindows(), { maxWidth: fast ? 1024 : 1280, quality: fast ? 65 : 78 });
        const rel = path.join('screens', path.basename(shot.file)).replace(/\\/g, '/');
        const heard = this.said.splice(0);
        const heardText = heard.length ? `\n\nUSER SAID (newest last):\n${heard.map(h => `- "${h}"`).join('\n')}` : '';

        let prompt;
        if (first) {
          const progress = step > 1 && recent.length ? `\n\nPROGRESS SO FAR (you already did this):\n${recent.slice(-6).map(r => `- ${r}`).join('\n')}` : '';
          prompt = `<violet_instructions>\n${this.buildInstructions(false)}\n\n${CONTROL_RULES}\n\n${LIVE_RULES}\n</violet_instructions>\n\nTASK: ${task}${progress}${feedback && step > 1 ? `\n\nResults of your last actions:\n${feedback}` : ''}${heardText}`;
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
        this.emit({ type: 'step', step, thought, actions: actions.map(a => (a.type === 'point' ? `Point at ${a.x}, ${a.y}${a.label ? ` (${a.label})` : ''}` : describe(a))) });
        if (thought && !res.ran.early) this.overlay.status(thought.slice(0, 90));

        if (res.ran.early) {
          // Fast engine already ran (or started) the actions while the reply streamed.
          if (res.ran.pointed) pointed = true;
        } else {
          // Old path: points always show, even on done/ask
          for (const a of actions) if (a.type === 'point') { try { this.point(a, shot); pointed = true; } catch { /* bad x/y */ } }
        }

        if (plan.status === 'done' || plan.status === 'ask') {
          if (this.said.length && plan.status === 'done') { feedback = 'You said done, but the user just said something new.'; continue; }
          const msg = String(plan.message || (plan.status === 'done' ? 'Done!' : 'I need your input to continue.'));
          this.emit({ type: 'delta', text: msg });
          if (plan.status === 'ask') this.emit({ type: 'ask' });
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

      if (this.stopped) this.emit({ type: 'delta', text: 'Stopped. You have control back.' });
      else if (!ended && step >= maxSteps) this.emit({ type: 'delta', text: `I stopped after ${maxSteps} live steps so I don't run forever. Tell me to keep going.` });
      if (pointed && !this.stopped) await sleep(3500); // leave the ring up long enough to see
    } catch (err) {
      this.emit({ type: 'error', text: `Live control stopped: ${err.message}` });
    } finally {
      this.setEscGuard(false);
      this.overlay.hold('', 0);
      this.overlay.mode('');
      this.overlay.hide();
      this.running = false;
      this.thinking = false;
      if (this.session) this.session.closeSoon(90000); // stays warm a bit for a follow-up
      this.emit({ type: 'done' });
    }
  }
}

module.exports = { LiveAgent, partialPlan, LIVE_RULES, holdFor, isStopWords, RISKY_RE };

