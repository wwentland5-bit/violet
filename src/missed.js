// "What did I miss?" card: shows, then hides by itself after 25 s unless you hover it.
(function () {
  const $ = (id) => document.getElementById(id);
  let left = 0, timer = null, hover = false;
  function tick() {
    if (hover) return;
    left--;
    $('m-timer').textContent = left > 0 ? `Closes in ${left}s` : '';
    if (left <= 0) { clearInterval(timer); window.missed.close(); }
  }
  window.missed.onCard((c) => {
    $('m-title').textContent = c.title || 'While you were away';
    const needs = c.alerts ? ` · ${c.alerts} need${c.alerts === 1 ? 's' : ''} a look` : '';
    $('m-away').textContent = c.note ? `${c.note}${needs}` : c.away ? `You were away ${c.away}${needs}` : '';
    const list = $('m-list'); list.textContent = '';
    for (const it of c.items || []) {
      const li = document.createElement('li');
      if (it.level === 'alert') li.className = 'alert';
      const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = it.icon || '•';
      const tx = document.createElement('span'); tx.className = 'tx'; tx.textContent = it.text;
      li.append(ic, tx);
      if (it.count > 1) { const n = document.createElement('span'); n.className = 'n'; n.textContent = `×${it.count}`; li.append(n); }
      list.append(li);
    }
    left = 25; clearInterval(timer); timer = setInterval(tick, 1000); tick();
    requestAnimationFrame(() => window.missed.size(document.getElementById('card').getBoundingClientRect().height + 14));
  });
  $('card').addEventListener('mouseenter', () => { hover = true; $('m-timer').textContent = ''; });
  $('card').addEventListener('mouseleave', () => { hover = false; });
  $('m-open').addEventListener('click', () => window.missed.open());
  $('m-close').addEventListener('click', () => window.missed.close());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.missed.close(); });
})();
