// Main process calls window.setStatus("Step 2: Click at 400, 300") via executeJavaScript.
window.setStatus = (text) => { document.getElementById('text').textContent = text; };
// Phone screen sharing swaps the "Esc to stop" hint for its own.
window.setHint = (key, text) => {
  const k = document.querySelector('kbd'); const t = document.querySelector('.stop');
  if (k) k.textContent = key; if (t) t.textContent = text;
};
