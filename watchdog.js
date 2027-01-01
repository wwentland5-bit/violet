// ============================================================
// Violet - Print watchdog
//
// While a print runs, Violet takes a photo with the printer's camera
// every few minutes and asks the AI whether it has clearly failed
// (spaghetti, part knocked loose, blob on the nozzle, printing in air).
//
//  - "problem" with high confidence -> looks again a minute later; if it
//    still looks failed, Violet PAUSES the print (if you allowed that)
//    and sends the photo to your phone. One bad photo never pauses.
//  - "unsure" -> a photo to your phone, no pause (at most every 30 min)
//  - print finished -> a photo of the result
// What it found is written into the print log ("cause" of a failure).
// ============================================================
const fs = require('fs');
const path = require('path');

const PAUSE_AT = 0.8;          // confidence needed (twice in a row) to pause
const UNSURE_GAP = 30 * 60000; // don't nag more than every 30 minutes
const ISSUES = { spaghetti: 'spaghetti', detached: 'the part came loose', blob: 'a blob on the nozzle', air: 'printing in the air', empty: 'nothing on the bed', other: 'something looks wrong' };

const JUDGE_PROMPT = (st) => `You are checking one photo from the camera inside a 3D printer (Bambu Lab ${st.name || 'printer'}) during a print. The camera is low resolution, wide-angle and often dim.
Print: "${st.job || 'untitled'}", layer ${st.layer || '?'} of ${st.layers || '?'}, ${st.percent || 0}% done.
Decide if the print has CLEARLY failed. Failure signs: spaghetti (a tangle of loose strands), the part knocked loose or moved on the bed, a big blob of plastic around the nozzle, the nozzle printing in mid-air, nothing on the bed even though the print is well underway.
NOT failures: supports, a brim, the purge line, strings between parts, dim light, blur, reflections, the waste chute, tools or objects outside the bed.
If you can't see the bed or the part well enough, say "unsure".
Reply with ONLY this JSON: {"verdict":"ok|problem|unsure","confidence":0.0,"issue":"spaghetti|detached|blob|air|empty|other|none","reason":"one short sentence"}`;

/** Read the AI's answer (it may wrap the JSON in words or a code block). */
function parseVerdict(text) {
  const m = /\{[\s\S]*\}/.exec(String(text || ''));
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const verdict = ['ok', 'problem', 'unsure'].includes(j.verdict) ? j.verdict : null;
    if (!verdict) return null;
    const confidence = Math.max(0, Math.min(1, Number(j.confidence) || 0));
    const issue = Object.prototype.hasOwnProperty.call(ISSUES, j.issue) ? j.issue : verdict === 'problem' ? 'other' : 'none';
    return { verdict, confidence, issue, reason: String(j.reason || '').slice(0, 200) };
  } catch { return null; }
}

class PrintWatchdog {
  /**
   * opts:
   *   dir                       where photos go
   *   getSettings()             -> settings (uses settings.watchdog)
   *   status()                  -> printer status (printer.status())
   *   grab()                    -> Promise<Buffer> JPEG
   *   judge(jpeg, status)       -> Promise<{text}|{error}>  (the AI, with the image)
   *   pause()                   -> pause the print
   *   alert(title, msg, jpeg, level)
   *   onEvent(evt)              journal / UI
   *   now()                     for tests
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.now = opts.now || Date.now;
    this.last = null;       // last check {at, verdict, confidence, issue, reason, photo}
    this.lastCheck = 0;
    this.strike = null;     // first "problem" waiting for a second look
    this.lastUnsure = 0;
    this.busy = false;
    this.pausedBy = null;   // what Violet paused for, until the print resumes or ends
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch { /* fine */ }
  }
  cfg() {
    const w = (this.getSettings().watchdog) || {};
    return { on: !!w.on, autoPause: w.autoPause !== false, everyMin: Math.max(2, Math.min(60, Number(w.everyMin) || 10)), finishPhoto: w.finishPhoto !== false, model: w.model === 'normal' ? 'normal' : 'fast' };
  }
  start() { clearInterval(this.timer); this.timer = setInterval(() => this.tick().catch(() => {}), 30000); }
  stop() { clearInterval(this.timer); }

  /** Called every 30 s: time for a look? */
  async tick() {
    const c = this.cfg(), st = this.status();
    if (!c.on || !st || !st.connected || st.state !== 'RUNNING' || this.busy) return;
    if ((st.layer || 0) < 2) return; // first layer: purge line and nozzle wipe confuse it
    const due = this.strike ? this.now() - this.strike.at >= 60000 : this.now() - this.lastCheck >= c.everyMin * 60000;
    if (due) await this.check();
  }

  savePhoto(jpeg, tag) {
    const file = path.join(this.dir, `${tag}-${this.now()}.jpg`);
    fs.writeFileSync(file, jpeg);
    // keep the folder small: newest 60 photos
    try {
      const all = fs.readdirSync(this.dir).filter(f => f.endsWith('.jpg')).map(f => ({ f, t: fs.statSync(path.join(this.dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of all.slice(60)) fs.unlinkSync(path.join(this.dir, x.f));
    } catch { /* fine */ }
    return file;
  }

  /** Take a photo and judge it. Also used by "Check now". */
  async check() {
    if (this.busy) return this.last;
    this.busy = true;
    const c = this.cfg(), st = this.status();
    try {
      this.lastCheck = this.now();
      let jpeg;
      try { jpeg = await this.grab(); } catch (e) {
        this.last = { at: this.now(), verdict: 'error', reason: e.message };
        this.onEvent && this.onEvent({ type: 'watch', ...this.last });
        return this.last;
      }
      const photo = this.savePhoto(jpeg, 'check');
      const res = await this.judge(jpeg, st, c.model);
      const v = res && !res.error ? parseVerdict(res.text) : null;
      if (!v) {
        this.last = { at: this.now(), verdict: 'error', reason: (res && res.error) || 'The AI didn\'t give a clear answer.', photo };
        this.onEvent && this.onEvent({ type: 'watch', ...this.last });
        return this.last;
      }
      this.last = { at: this.now(), ...v, photo, layer: st.layer, percent: st.percent };
      this.onEvent && this.onEvent({ type: 'watch', ...this.last });

      if (v.verdict === 'problem' && v.confidence >= PAUSE_AT) {
        if (!this.strike) {
          // One photo is never enough: look again in a minute.
          this.strike = { at: this.now(), ...v, photo };
          return this.last;
        }
        // Two in a row: act.
        const what = ISSUES[v.issue] || ISSUES.other;
        this.strike = null;
        if (c.autoPause) {
          await this.pause();
          this.pausedBy = { issue: v.issue, reason: v.reason, at: this.now(), photo };
          this.alert(`${st.name || 'Printer'}: paused, looks like ${what}`, `Violet paused "${st.job || 'your print'}" at ${st.percent}% (layer ${st.layer}/${st.layers}). ${v.reason} Open Violet to resume or cancel.`, jpeg, 'alert');
          this.onEvent && this.onEvent({ type: 'paused', issue: v.issue, reason: v.reason, photo, at: this.now() });
        } else {
          this.alert(`${st.name || 'Printer'}: looks like ${what}`, `"${st.job || 'Your print'}" at ${st.percent}%: ${v.reason} Violet didn't pause it (auto-pause is off).`, jpeg, 'alert');
          this.onEvent && this.onEvent({ type: 'problem', issue: v.issue, reason: v.reason, photo, at: this.now() });
        }
        return this.last;
      }
      // The second look was fine: it was a false alarm.
      if (this.strike && v.verdict === 'ok') this.strike = null;
      if (v.verdict === 'unsure' || (v.verdict === 'problem' && v.confidence < PAUSE_AT)) {
        if (this.strike) this.strike = null;
        if (this.now() - this.lastUnsure >= UNSURE_GAP) {
          this.lastUnsure = this.now();
          this.alert(`${st.name || 'Printer'}: take a quick look?`, `Violet isn't sure about "${st.job || 'your print'}" (${st.percent}%): ${v.reason || 'hard to see'}. It kept printing.`, jpeg, 'info');
        }
      }
      return this.last;
    } finally { this.busy = false; }
  }

  /** Printer changed state: finish photo, reset, tell the print log why it failed. */
  async onTransition(from, to, st) {
    if (to === 'RUNNING' && from === 'PAUSE') this.pausedBy = null;
    if (to === 'RUNNING' && from !== 'PAUSE') { this.strike = null; this.lastCheck = this.now(); this.last = null; }
    if (['FINISH', 'FAILED', 'IDLE'].includes(to)) {
      this.strike = null;
      const c = this.cfg();
      if (to === 'FINISH' && c.on && c.finishPhoto) {
        try {
          const jpeg = await this.grab();
          const photo = this.savePhoto(jpeg, 'done');
          this.alert(`${st.name || 'Printer'}: "${st.job || 'print'}" is done`, 'Here\'s how it came out.', jpeg, 'good');
          this.onEvent && this.onEvent({ type: 'finished', photo, at: this.now() });
          return { photo };
        } catch { /* camera busy: the normal "finished" alert still goes out */ }
      }
    }
    return null;
  }

  /** Why Violet paused/flagged this print, for the print log. */
  cause() {
    if (this.pausedBy) return this.pausedBy.issue;
    return null;
  }
  view() { return { ...this.cfg(), last: this.last, pausedBy: this.pausedBy, waitingForSecondLook: !!this.strike }; }
}

module.exports = { PrintWatchdog, parseVerdict, JUDGE_PROMPT, ISSUES, PAUSE_AT };
