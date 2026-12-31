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
const path = require('path');
const { Agent, parsePlan, describe, CONTROL_RULES } = require('./agent');
const { captureScreen, clearScreenshots } = require('./screen');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const LIVE_RULES = `LIVE MODE (extra rules, these win over the ones above):
- Be quick. Short "thought". Do 1 to 4 actions per turn and keep going; don't over-plan.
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
  }

  /** New words from the user while running. Returns false if not running. */
  steer(text) {
    const t = String(text || '').trim().slice(0, 600);
    if (!this.running || !t) return false;
    if (isStopWords(t)) { this.stop(); return true; }
    this.said.push(t);
    this.emit({ type: 'step', step: 0, thought: `You said: "${t}"`, actions: [] });
    this.overlay.status(`Got it: "${t.slice(0, 60)}"`);
    if (this.thinking) { this.interrupted = true; this.bridge.stop(); }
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

  async run(task) {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.said = [];
    this.expected = null;
    const settings = this.getSettings();
    const live = this.getLive();
    const fast = live.speed !== 'normal';
    const maxSteps = Math.max(5, Math.min(150, (Number(settings.maxSteps) || 25) * 2));
    const model = fast ? 'haiku' : settings.normalModel;
    const delay = fast ? 90 : 180;

    clearScreenshots(this.screensDir);
    this.overlay.show();
    this.overlay.mode('live');
    this.setEscGuard(true);
    this.overlay.status('Live: looking…');

    let feedback = null, badReplies = 0, step = 0, ended = false, pointed = false;

    try {
      await this.input.start();
      while (step < maxSteps && !this.stopped) {
        step++;
        const shot = await captureScreen(this.screensDir, `live-${step}`, this.shotWindows(), { maxWidth: fast ? 1024 : 1280, quality: fast ? 68 : 78 });
        const rel = path.join('screens', path.basename(shot.file)).replace(/\\/g, '/');
        const heard = this.said.splice(0);
        const heardText = heard.length ? `\n\nUSER SAID (newest last):\n${heard.map(h => `- "${h}"`).join('\n')}` : '';

        let prompt;
        if (step === 1) {
          prompt = `<violet_instructions>\n${this.buildInstructions(false)}\n\n${CONTROL_RULES}\n\n${LIVE_RULES}\n</violet_instructions>\n\n` +
            `TASK: ${task}${heardText}\n\nScreenshot: ${rel} (${shot.width}x${shot.height}). Open it with Read, then reply with the JSON.`;
        } else {
          prompt = `${feedback ? `Results of your last actions:\n${feedback}` : 'Keep going.'}${heardText}\n\nNew screenshot: ${rel} (${shot.width}x${shot.height}). ` +
            'Open it with Read, then reply with the JSON.';
        }

        this.thinking = true;
        this.interrupted = false;
        let res;
        try {
          res = await this.bridge.run({ input: prompt, model, allowedTools: ['Read'], onStatus: () => {} });
        } finally { this.thinking = false; }

        if (this.stopped) break;
        if (this.interrupted) {
          // Cut off mid-thought by something you said: look again with your words.
          this.interrupted = false;
          this.said.unshift(...heard);
          feedback = 'You were interrupted by the user before you finished. Do what they just said.';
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
        this.emit({ type: 'step', step, thought, actions: actions.map(a => (a.type === 'point' ? `Point at ${a.x}, ${a.y}${a.label ? ` (${a.label})` : ''}` : describe(a))) });
        if (thought) this.overlay.status(thought.slice(0, 90));

        // Points always show, even on done/ask ("where is the chart button?")
        for (const a of actions) if (a.type === 'point') { try { this.point(a, shot); pointed = true; } catch { /* bad x/y */ } }

        if (plan.status === 'done' || plan.status === 'ask') {
          // Something new was said while it was finishing? Then it isn't done.
          if (this.said.length && plan.status === 'done') { feedback = 'You said done, but the user just said something new.'; continue; }
          const msg = String(plan.message || (plan.status === 'done' ? 'Done!' : 'I need your input to continue.'));
          this.emit({ type: 'delta', text: msg });
          if (plan.status === 'ask') this.emit({ type: 'ask' });
          ended = true;
          break;
        }

        const results = [];
        let cutShort = false;
        for (const a of actions) {
          if (this.stopped) break;
          if (a.type === 'point') { results.push('OK: pointed'); continue; }
          if (this.said.length) { results.push('Skipped the rest: the user said something new.'); cutShort = true; break; }
          if (this.userHasMouse()) {
            await this.waitForMouse();
            results.push('Paused: the user moved the mouse, so the screen may have changed. Look again.');
            cutShort = true;
            break;
          }
          const label = describe(a);
          const hold = holdFor(a, thought);
          if (hold) {
            const go = await this.countdown(hold, live.holdSec);
            if (!go) {
              if (this.stopped) break;
              results.push(`CANCELLED by the user: ${label} (${hold}). Don't retry it unless they ask.`);
              cutShort = true;
              break;
            }
          }
          this.overlay.status(label);
          try {
            await this.exec(a, shot);
            this.track(a, shot);
            results.push(`OK: ${label}`);
          } catch (err) {
            results.push(`FAILED: ${label} (${err.message})`);
          }
          await sleep(delay);
        }
        feedback = results.length ? results.join('\n') : 'You sent no actions.';
        if (!cutShort) await sleep(fast ? 150 : 300);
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
      this.emit({ type: 'done' });
    }
  }
}

module.exports = { LiveAgent, LIVE_RULES, holdFor, isStopWords, RISKY_RE };
