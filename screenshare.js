// ============================================================
// Violet — see and control this PC from your phone
//
// The phone app asks for screen frames (JPEG) and sends taps, drags,
// scrolls and keys. Coordinates come in as 0..1 fractions of the
// picture, so they work at any zoom or phone size; here they're turned
// into real screen pixels for Violet's mouse/keyboard driver.
//
// Safety:
//  • Off until you choose "See only" or "See and control" in Settings.
//  • While your phone is connected, the PC shows Violet's glowing border
//    with "Your phone is connected", and Ctrl+Alt+End disconnects it
//    (that also turns the setting off).
// ============================================================
const { desktopCapturer, screen } = require('electron');
const { parseKeys } = require('./input');

const IDLE_MS = 8000;

/**
 * The phone's key bar speaks Windows. On a Mac, turn those into what a Mac
 * person would press: Ctrl+C → Cmd+C, Alt+Tab → Cmd+Tab, Alt+F4 → Cmd+Q,
 * Win+D → F11 (show desktop), Win → Cmd+Space (Spotlight).
 */
function macCombo(combo) {
  const special = { 'alt+tab': 'cmd+tab', 'alt+f4': 'cmd+q', 'win+d': 'f11', win: 'cmd+space' };
  if (special[combo]) return special[combo];
  return combo.replace(/\bctrl\b/g, 'cmd');
}  // no frames/actions for this long = phone disconnected
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(Number(v) || 0, 0, 1);

class ScreenShare {
  /**
   * @param {object} o
   * @param {import('./input').InputDriver} o.input
   * @param {() => object} o.getSettings   phoneScreen: 'off' | 'view' | 'control'
   * @param {() => void} o.onActive        phone started watching
   * @param {() => void} o.onIdle          phone stopped
   */
  constructor(o) {
    Object.assign(this, o);
    this.active = false;
    this.idleTimer = null;
    this.capturing = null; // one capture at a time; extra requests share it
  }

  get mode() { const m = this.getSettings().phoneScreen; return m === 'view' || m === 'control' ? m : 'off'; }

  /** Monitors, main one first. */
  displays() {
    const primary = screen.getPrimaryDisplay();
    const all = screen.getAllDisplays().sort((a, b) => (b.id === primary.id) - (a.id === primary.id) || a.bounds.x - b.bounds.x);
    return all;
  }

  info() {
    return {
      mode: this.mode,
      displays: this.displays().map((d, i) => ({
        index: i, primary: i === 0,
        width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor),
        label: i === 0 ? 'Main screen' : `Screen ${i + 1}`
      }))
    };
  }

  pick(index) {
    const list = this.displays();
    return list[clamp(Math.floor(Number(index) || 0), 0, list.length - 1)];
  }

  touch() {
    if (!this.active) { this.active = true; try { this.onActive(); } catch { /* UI hook */ } }
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.disconnect(), IDLE_MS);
  }

  /** Phone went quiet, or you pressed Ctrl+Alt+End. */
  disconnect() {
    clearTimeout(this.idleTimer);
    if (!this.active) return;
    this.active = false;
    try { this.onIdle(); } catch { /* UI hook */ }
  }

  /**
   * One JPEG of a monitor.
   * @param {{display?: number, width?: number, quality?: number}} opts
   */
  async frame({ display = 0, width = 1280, quality = 60 } = {}) {
    if (this.mode === 'off') throw Object.assign(new Error('Screen sharing is off. On your PC: Settings → Phone & calls → "Phone can see this PC".'), { status: 403 });
    const d = this.pick(display);
    const physW = Math.round(d.size.width * d.scaleFactor);
    const physH = Math.round(d.size.height * d.scaleFactor);
    const w = clamp(Math.round(Number(width) || 1280), 320, Math.min(2560, physW));
    const h = Math.round(physH * (w / physW));
    const key = `${d.id}:${w}`;
    // Phone asks again before the last capture finished? Reuse that one.
    if (!this.capturing || this.capturing.key !== key) {
      const p = desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } })
        .finally(() => { if (this.capturing && this.capturing.p === p) this.capturing = null; });
      this.capturing = { key, p };
    }
    const sources = await this.capturing.p;
    const index = this.displays().indexOf(d);
    // Match the picture to the same monitor the taps go to. Windows usually labels
    // each screen; if not, pick by shape (width/height), then by position in the list.
    let src = sources.find(s => s.display_id && s.display_id === String(d.id));
    if (!src) {
      const want = d.size.width / d.size.height;
      const sameShape = sources.filter(s => { const z = s.thumbnail.getSize(); return z.height && Math.abs(z.width / z.height - want) < 0.02; });
      src = sameShape.length === 1 ? sameShape[0] : (sources[index] || sources[0]);
    }
    if (!src || src.thumbnail.isEmpty()) throw new Error('Couldn\'t capture the screen.');
    this.touch();
    const size = src.thumbnail.getSize();
    return { jpeg: src.thumbnail.toJPEG(clamp(Math.round(Number(quality) || 60), 25, 90)), width: size.width, height: size.height };
  }

  /** 0..1 picture position → real screen pixels for the mouse driver. */
  toScreen(d, nx, ny) {
    const p = { x: d.bounds.x + clamp01(nx) * d.bounds.width, y: d.bounds.y + clamp01(ny) * d.bounds.height };
    if (process.platform === 'win32' && typeof screen.dipToScreenPoint === 'function') {
      const s = screen.dipToScreenPoint(p);
      return { x: Math.round(s.x), y: Math.round(s.y) };
    }
    // Mac: the input helper takes points, the same units Electron uses
    if (process.platform === 'darwin') return { x: Math.round(p.x), y: Math.round(p.y) };
    return { x: Math.round(p.x * d.scaleFactor), y: Math.round(p.y * d.scaleFactor) };
  }

  /**
   * Do one action from the phone.
   * {type:'click', x, y, button?, count?} · {type:'move', x, y}
   * {type:'drag', x, y, toX, toY} · {type:'scroll', x, y, amount}  (+ up, − down)
   * {type:'type', text} · {type:'key', keys:'ctrl+c'}
   */
  async act(a = {}) {
    if (this.mode !== 'control') throw Object.assign(new Error(this.mode === 'view' ? 'Your PC is set to "See only". Change it in Settings → Phone & calls to control it.' : 'Screen sharing is off.'), { status: 403 });
    const d = this.pick(a.display);
    this.touch();
    switch (a.type) {
      case 'click': {
        const { x, y } = this.toScreen(d, a.x, a.y);
        const button = ['left', 'right', 'middle'].includes(a.button) ? a.button : 'left';
        return this.input.click(x, y, button, a.count === 2 ? 2 : 1);
      }
      case 'move': { const { x, y } = this.toScreen(d, a.x, a.y); return this.input.move(x, y); }
      case 'drag': {
        const s = this.toScreen(d, a.x, a.y), e = this.toScreen(d, a.toX, a.toY);
        return this.input.drag(s.x, s.y, e.x, e.y);
      }
      case 'scroll': {
        const { x, y } = this.toScreen(d, a.x, a.y);
        const amount = clamp(Math.round(Number(a.amount) || 0), -15, 15);
        return amount ? this.input.scroll(x, y, amount) : undefined;
      }
      case 'type': {
        const text = String(a.text || '').slice(0, 500);
        return text ? this.input.type(text) : undefined;
      }
      case 'key': {
        const combo = String(a.keys || '').toLowerCase();
        // Ctrl+Alt+Del can't be sent by any app (Windows blocks it); say so clearly.
        if (/ctrl\+alt\+(del|delete)/.test(combo)) throw Object.assign(new Error('Windows doesn\'t let apps press Ctrl+Alt+Del.'), { status: 400 });
        let keysToSend = combo;
        if (process.platform === 'darwin') keysToSend = macCombo(combo);
        let vks;
        try { vks = parseKeys(keysToSend); } catch (err) { throw Object.assign(err, { status: 400 }); }
        return this.input.keys(vks);
      }
      default: throw Object.assign(new Error('Unknown action.'), { status: 400 });
    }
  }
}

module.exports = { ScreenShare };
