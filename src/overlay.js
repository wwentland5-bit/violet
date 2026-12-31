// Main process calls window.setStatus("Step 2: Click at 400, 300") via executeJavaScript.
window.setStatus = (text) => { document.getElementById('text').textContent = text; };
// Phone screen sharing swaps the "Esc to stop" hint for its own.
window.setHint = (key, text) => {
  const k = document.querySelector('kbd'); const t = document.querySelector('.stop');
  if (k) k.textContent = key; if (t) t.textContent = text;
};

// ----- Live control (experimental) -----
// "live" / "listening" / "" changes the glow.
window.setMode = (mode) => {
  document.body.classList.toggle('live', mode === 'live' || mode === 'listening');
  document.body.classList.toggle('listening', mode === 'listening');
  if (!mode) { document.getElementById('points').textContent = ''; window.setHold('', 0); }
};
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
