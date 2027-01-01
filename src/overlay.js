// Main process calls window.setStatus("Step 2: Click at 400, 300") via executeJavaScript.
window.setStatus = (text) => { document.getElementById('text').textContent = text; };
// Phone screen sharing swaps the "Esc to stop" hint for its own.
window.setHint = (key, text) => {
  const k = document.querySelector('kbd'); const t = document.querySelector('.stop');
  if (k) k.textContent = key; if (t) t.textContent = text;
};

// ----- Live control (experimental) -----
// "live" / "listening" / "" changes the glow.
// "drawings" = task is over but drawings stay up (no glow, no pill).
window.setMode = (mode) => {
  document.body.classList.toggle('live', mode === 'live' || mode === 'listening');
  document.body.classList.toggle('listening', mode === 'listening');
  document.body.classList.toggle('drawonly', mode === 'drawings');
  if (!mode || mode === 'drawings') { document.getElementById('points').textContent = ''; window.setHold('', 0); }
};
// The Live bar shows the status itself, so the pill hides while it's open.
window.setBar = (on) => { document.body.classList.toggle('bar', !!on); };
// Countdown before sending/deleting. n = seconds left, 0 hides it.
window.setHold = (text, n) => {
  const box = document.getElementById('hold');
  if (!n) { box.hidden = true; return; }
  document.getElementById('hold-n').textContent = String(n);
  document.getElementById('hold-text').textContent = text;
  box.hidden = false;
};
// A ring that points at something (x, y in window pixels). Fades after 6 s.
window.addPoint = (x, y, label) => {
  const wrap = document.getElementById('points');
  while (wrap.children.length > 8) wrap.firstChild.remove();
  const ring = document.createElement('div');
  ring.className = 'ring';
  ring.style.left = `${x}px`; ring.style.top = `${y}px`;
  wrap.appendChild(ring);
  let tag = null;
  if (label) {
    tag = document.createElement('div');
    tag.className = 'ring-label';
    tag.textContent = label;
    tag.style.left = `${x}px`; tag.style.top = `${y}px`;
    wrap.appendChild(tag);
  }
  setTimeout(() => { ring.remove(); if (tag) tag.remove(); }, 6000);
};

// ----- Drawings: stay until cleared -----
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }
function drawLabel(x, y, text, cls) {
  if (!text) return;
  const tag = document.createElement('div');
  tag.className = cls || 'draw-label';
  tag.textContent = text;
  tag.style.left = `${x}px`; tag.style.top = `${y}px`;
  document.getElementById('draw').appendChild(tag);
}
function trim() { const svg = document.getElementById('draw-svg'); while (svg.children.length > 30) svg.children[1].remove(); }
// Circle (ellipse) around a box: x, y = top-left, w, h = size
window.addCircle = (x, y, w, h, label) => {
  const pad = 8;
  document.getElementById('draw-svg').appendChild(svgEl('ellipse', { cx: x + w / 2, cy: y + h / 2, rx: w / 2 + pad, ry: h / 2 + pad, class: 'draw-shape' }));
  drawLabel(x + w / 2, y + h + pad + 6, label);
  trim();
};
window.addArrow = (x1, y1, x2, y2, label) => {
  document.getElementById('draw-svg').appendChild(svgEl('line', { x1, y1, x2, y2, class: 'draw-shape', 'marker-end': 'url(#head)' }));
  // Label sits just behind the tail, pointing the same way, so it never covers the line
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  drawLabel(x1 - ((x2 - x1) / len) * 30, y1 - ((y2 - y1) / len) * 30 - 14, label);
  trim();
};
// A written note on screen (Violet's answer, right where you're looking)
window.addNote = (x, y, text) => { drawLabel(x, y, text, 'draw-note'); };
window.clearDrawings = () => {
  const svg = document.getElementById('draw-svg');
  while (svg.children.length > 1) svg.lastChild.remove();
  document.getElementById('draw').textContent = '';
  document.getElementById('points').textContent = '';
};
window.drawingCount = () => document.getElementById('draw-svg').children.length - 1 + document.getElementById('draw').querySelectorAll('.draw-note').length;

// Self-test: a solid square Violet looks for in its own screenshot (it should NOT find it).
window.testPattern = (on) => {
  let sq = document.getElementById('test-square');
  if (!on) { if (sq) sq.remove(); return; }
  if (!sq) { sq = document.createElement('div'); sq.id = 'test-square'; document.body.appendChild(sq); }
};
