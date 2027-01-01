// Draw the targets (positions come from main in the URL) and report every click.
(function () {
  let targets = [];
  try { targets = JSON.parse(new URLSearchParams(location.search).get('t') || '[]'); } catch { targets = []; }
  const box = document.getElementById('targets');
  const els = targets.map((t) => {
    const d = document.createElement('div');
    d.className = 'target';
    d.style.left = `${t.x}px`; d.style.top = `${t.y}px`;
    box.appendChild(d);
    return d;
  });
  document.addEventListener('mousedown', (e) => {
    window.cal.click(e.screenX, e.screenY);
    const dot = document.createElement('div');
    dot.className = 'dot';
    dot.style.left = `${e.clientX}px`; dot.style.top = `${e.clientY}px`;
    box.appendChild(dot);
    let best = null, bd = 1e9;
    els.forEach((el, i) => { const dd = Math.hypot(targets[i].x - e.clientX, targets[i].y - e.clientY); if (dd < bd) { bd = dd; best = el; } });
    if (best && bd < 40) best.classList.add('hit');
  });
})();
