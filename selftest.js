// ============================================================
// Violet - Self-test (Settings → General → Self-test)
//
// Checks the things that only break on a real computer:
//   Claude Code, hotkeys, microphone, screenshots, whether Violet's
//   own overlay/bar stay out of its screenshots, click accuracy
//   (and fixes it), real Live control speed, the local model.
// Then builds a short plain-text report you can paste to Claude.
// This file is the logic only; main.js hands it the real checks.
// ============================================================

/**
 * Fit actual = a * expected + b for one axis (least squares).
 * Returns { a, b, worst } where worst = biggest miss before fixing.
 */
function fitAxis(expected, actual) {
  const n = expected.length;
  const worst = Math.max(0, ...expected.map((e, i) => Math.abs(actual[i] - e)));
  if (n < 2) return { a: 1, b: n ? actual[0] - expected[0] : 0, worst };
  const me = expected.reduce((s, v) => s + v, 0) / n;
  const ma = actual.reduce((s, v) => s + v, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (expected[i] - me) * (actual[i] - ma); den += (expected[i] - me) ** 2; }
  const a = den ? num / den : 1;
  return { a, b: ma - a * me, worst };
}

/**
 * Turn measured clicks into a calibration for Agent.toScreen.
 * points: [{ ex, ey, ax, ay }] in screen points (where it should land / where it did).
 * perPoint: mouse units per screen point (Mac 1, Windows/Linux = display scale).
 * Returns { needed, worst, cal: { sx, sy, dx, dy } } or { needed: false } when clicks are already good.
 */
function calibrationFrom(points, perPoint = 1, tolerance = 3) {
  const fx = fitAxis(points.map(p => p.ex), points.map(p => p.ax));
  const fy = fitAxis(points.map(p => p.ey), points.map(p => p.ay));
  const worst = Math.round(Math.max(fx.worst, fy.worst));
  if (worst <= tolerance) return { needed: false, worst };
  // Clicks land at a*e + b, so aim for (e - b) / a instead: scale 1/a, shift -b/a (in mouse units).
  const sane = (a) => Math.abs(a - 1) < 0.2;
  if (!sane(fx.a) || !sane(fy.a)) return { needed: true, worst, broken: true };
  return {
    needed: true,
    worst,
    cal: {
      sx: +(1 / fx.a).toFixed(4), sy: +(1 / fy.a).toFixed(4),
      dx: +((-fx.b / fx.a) * perPoint).toFixed(1), dy: +((-fy.b / fy.a) * perPoint).toFixed(1)
    }
  };
}

const ICON = { ok: '✓', warn: '!', fail: '✗', skip: '–' };

class SelfTest {
  /**
   * ctx: async functions, each may throw:
   *   claudeVersion() -> '2.1.358'
   *   hotkeys() -> [{ name, accel, ok }]
   *   capture() -> { width, height, displays }
   *   exclusion() -> { overlay: true|false|null, bar: true|false|null }   true = stays out of shots
   *   calibrate() -> { points, perPoint }   (moves the mouse)
   *   applyCalibration(cal|null)
   *   speed() -> { firstMs, totalMs }
   *   local() -> { ok, models, url } | null when the local brain isn't used
   *   meta() -> { version, os, brain }
   */
  constructor(ctx) { this.ctx = ctx; }

  async step(results, onProgress, id, name, fn) {
    onProgress && onProgress({ id, name, status: 'running' });
    let r;
    try { r = await fn(); } catch (e) { r = { status: 'fail', detail: e.message || String(e) }; }
    const out = { id, name, ...r };
    results.push(out);
    onProgress && onProgress(out);
    return out;
  }

  /** opts: { clicks: true, speed: false, mic: {status, detail} from the window } */
  async run(opts = {}, onProgress) {
    const c = this.ctx, results = [];
    if (opts.mic) results.push({ id: 'mic', name: 'Microphone', ...opts.mic });

    await this.step(results, onProgress, 'claude', 'Claude Code', async () => {
      const v = await c.claudeVersion();
      return { status: 'ok', detail: `Found version ${v}` };
    }).then((r) => { if (r.status === 'fail') r.fix = 'Install Claude Code (npm install -g @anthropic-ai/claude-code), then run "claude" once to sign in.'; });

    await this.step(results, onProgress, 'hotkeys', 'Hotkeys', async () => {
      const keys = await c.hotkeys();
      const bad = keys.filter(k => k.accel && !k.ok);
      if (!keys.length) return { status: 'skip', detail: 'No hotkeys set.' };
      if (bad.length) return { status: 'warn', detail: `Not working: ${bad.map(k => `${k.name} (${k.accel})`).join(', ')}`, fix: 'Another app probably took that combo. Pick a different one in Settings.' };
      return { status: 'ok', detail: keys.filter(k => k.accel).map(k => `${k.name} ${k.accel}`).join(', ') };
    });

    await this.step(results, onProgress, 'screen', 'Screenshots', async () => {
      const s = await c.capture();
      return { status: 'ok', detail: `Captured ${s.width}×${s.height}${s.displays > 1 ? ` (${s.displays} monitors found)` : ''}` };
    }).then((r) => { if (r.status === 'fail') r.fix = process.platform === 'darwin' ? 'Give Violet Screen Recording permission: System Settings → Privacy & Security → Screen Recording.' : 'Restart Violet and try again.'; });

    await this.step(results, onProgress, 'hidden', 'Violet stays out of its own screenshots', async () => {
      const ex = await c.exclusion();
      if (ex.overlay === null && ex.bar === null) return { status: 'skip', detail: 'On Linux, Violet hides its windows for a moment while it takes a screenshot instead.' };
      const leaks = [ex.overlay === false && 'the glow/drawings overlay', ex.bar === false && 'the Live bar'].filter(Boolean);
      if (leaks.length) return { status: 'warn', detail: `Showing up in screenshots: ${leaks.join(' and ')}.`, fix: 'Windows 10 before version 2004 can\'t hide windows from screenshots. Update Windows, or Violet may see its own drawings.' };
      return { status: 'ok', detail: 'Overlay and Live bar are invisible to screenshots.' };
    });

    if (opts.clicks !== false) {
      await this.step(results, onProgress, 'clicks', 'Click accuracy', async () => {
        const m = await c.calibrate();
        if (!m.points || m.points.length < 3) return { status: 'fail', detail: 'Not enough test clicks landed on the test screen.', fix: 'Don\'t move the mouse during the click test, then run it again.' };
        const fit = calibrationFrom(m.points, m.perPoint);
        if (!fit.needed) { await c.applyCalibration(null); return { status: 'ok', detail: `Clicks land within ${fit.worst} px of the target.` }; }
        if (fit.broken) return { status: 'fail', detail: `Clicks were off by up to ${fit.worst} px in a way Violet can't fix safely.`, fix: 'Check your display scaling (Settings → Display) and run the test again.' };
        await c.applyCalibration(fit.cal);
        return { status: 'warn', detail: `Clicks were off by up to ${fit.worst} px. Fixed: Violet now corrects for it.`, cal: fit.cal };
      });
    } else results.push({ id: 'clicks', name: 'Click accuracy', status: 'skip', detail: 'Skipped.' });

    if (opts.speed) {
      await this.step(results, onProgress, 'speed', 'Live control speed', async () => {
        const s = await c.speed();
        const first = (s.firstMs / 1000).toFixed(1), total = (s.totalMs / 1000).toFixed(1);
        const status = s.totalMs > 12000 ? 'warn' : 'ok';
        return { status, detail: `First reply started after ${first} s, finished in ${total} s (includes starting Claude Code).`, fix: status === 'warn' ? 'Slow. Set Live control → Model speed to Fast, and check your internet.' : undefined };
      });
    } else results.push({ id: 'speed', name: 'Live control speed', status: 'skip', detail: 'Skipped (turn on "Time a real Live control step").' });

    await this.step(results, onProgress, 'local', 'Local model', async () => {
      const l = await c.local();
      if (!l) return { status: 'skip', detail: 'Not using the local brain.' };
      if (!l.ok) return { status: 'warn', detail: `Couldn't reach ${l.url}.`, fix: 'Start Ollama (or LM Studio), or switch Brain back to Claude.' };
      return { status: 'ok', detail: `${l.url}: ${l.models} model${l.models === 1 ? '' : 's'} installed` };
    });
    return results;
  }

  /** Plain-text report. Never includes keys, paths under your user folder, or chat text. */
  static report(results, meta = {}) {
    const lines = [`Violet self-test, ${meta.version || '?'} on ${meta.os || process.platform}${meta.brain ? `, brain: ${meta.brain}` : ''}`, new Date(meta.at || Date.now()).toLocaleString(), ''];
    for (const r of results) {
      lines.push(`${ICON[r.status] || '?'} ${r.name}: ${r.detail || r.status}`);
      if (r.fix && r.status !== 'ok') lines.push(`    fix: ${r.fix}`);
    }
    const counts = ['ok', 'warn', 'fail'].map(s => `${results.filter(r => r.status === s).length} ${s === 'ok' ? 'passed' : s === 'warn' ? 'warnings' : 'failed'}`);
    lines.push('', counts.join(', '));
    return lines.join('\n').replace(/[A-Z]:\\Users\\[^\\\s]+|\/Users\/[^/\s]+|\/home\/[^/\s]+/g, '~');
  }
}

module.exports = { SelfTest, fitAxis, calibrationFrom };
