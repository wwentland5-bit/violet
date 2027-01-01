// ============================================================
// Violet - screen capture
// Grabs the primary monitor, shrinks it (smaller image = faster
// replies and less of your usage limit), and saves it as a JPEG
// inside Claude's workspace so Claude's Read tool can open it.
// Also returns the scale needed to turn screenshot coordinates
// back into real screen pixels for clicking.
// ============================================================
const { desktopCapturer, screen } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX_WIDTH = 1280; // good balance: readable text, not too heavy

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * @param {string} dir        folder to save into
 * @param {string} name       file name without extension
 * @param {Array<BrowserWindow>} hideWindows  Violet windows to hide during the shot
 */
async function captureScreen(dir, name, hideWindows = [], opts = {}) {
  fs.mkdirSync(dir, { recursive: true });

  // Live control can pick another monitor (the one your mouse is on); everything else uses the main one.
  const display = opts.display || screen.getPrimaryDisplay();
  // Physical pixels (what the mouse driver uses, since it's DPI aware)
  const physW = Math.round(display.size.width * display.scaleFactor);
  const physH = Math.round(display.size.height * display.scaleFactor);
  const maxW = Math.max(640, Math.min(1920, Number(opts.maxWidth) || MAX_WIDTH)); // Live control uses smaller, faster shots
  const targetW = Math.min(maxW, physW);
  const targetH = Math.round(physH * (targetW / physW));

  // Hide Violet so it doesn't photograph itself.
  const wereVisible = hideWindows.filter(w => w && !w.isDestroyed() && w.isVisible());
  wereVisible.forEach(w => w.hide());
  if (wereVisible.length) await sleep(180); // give Windows a moment to repaint

  let sources;
  try {
    sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: targetW, height: targetH }
    });
  } finally {
    // showInactive = come back without stealing focus from the app being controlled
    wereVisible.forEach(w => { if (!w.isDestroyed()) w.showInactive(); });
  }

  const source = sources.find(s => s.display_id === String(display.id)) || sources[0];
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error('Could not capture the screen.');
  }

  const img = source.thumbnail;
  const { width, height } = img.getSize();
  const file = path.join(dir, `${name}.jpg`);
  fs.writeFileSync(file, img.toJPEG(Math.max(40, Math.min(95, Number(opts.quality) || 80))));

  // Mac moves the mouse in "points" (half the pixels on a Retina screen); Windows/Linux use pixels
  const mouseW = process.platform === 'darwin' ? display.size.width : physW;
  const mouseH = process.platform === 'darwin' ? display.size.height : physH;
  const origin = displayOrigin(display);
  return {
    file,
    width,
    height,
    displayId: display.id,
    // multiply screenshot coords by these (then add the offset) to get mouse coordinates
    scaleX: mouseW / width,
    scaleY: mouseH / height,
    offsetX: origin.x,
    offsetY: origin.y
  };
}

/**
 * Where a monitor's top-left corner is, in mouse coordinates.
 * The main monitor is 0,0. Mac: points. Windows: real pixels. Linux: pixels (same scale assumed).
 */
function displayOrigin(display) {
  const b = display.bounds || { x: 0, y: 0 };
  if (!b.x && !b.y) return { x: 0, y: 0 };
  if (process.platform === 'darwin') return { x: b.x, y: b.y };
  if (process.platform === 'win32' && typeof screen.dipToScreenPoint === 'function') {
    const p = screen.dipToScreenPoint({ x: b.x, y: b.y });
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return { x: Math.round(b.x * display.scaleFactor), y: Math.round(b.y * display.scaleFactor) };
}

// Delete old screenshots so the folder doesn't grow forever.
function clearScreenshots(dir) {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.jpg')) fs.unlinkSync(path.join(dir, f));
    }
  } catch { /* folder may not exist yet */ }
}

module.exports = { captureScreen, clearScreenshots, displayOrigin };
