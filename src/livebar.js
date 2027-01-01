// Floating Live bar. Main sends state; we show it and send back what you type.
(function () {
  const $ = (id) => document.getElementById(id);
  const B = window.bar;
  let S = {};

  function paint(s) {
    S = s;
    const body = document.body;
    body.classList.toggle('working', !!s.running && !s.asking);
    body.classList.toggle('listening', !!s.mic);
    body.classList.toggle('asking', !!s.asking);
    $('status').textContent = s.status || (s.mic ? 'Listening…' : s.running ? 'Working…' : 'Ready');
    const msg = s.asking ? s.question : s.message;
    $('msg').hidden = !msg;
    $('msg').textContent = msg || '';
    $('stop').hidden = !s.running;
    $('clear').hidden = !s.drawings;
    $('save').hidden = !s.canSave || !!s.running;
    $('mic').classList.toggle('on', !!s.mic);
    $('mic').setAttribute('aria-pressed', s.mic ? 'true' : 'false');
    $('input').placeholder = s.asking ? 'Type your answer…' : s.running ? 'Type to steer it ("no, the other one")' : 'Type what to do, or press Ctrl+D to talk';
    const c = s.colors || {};
    if (/^#[0-9a-f]{6}$/i.test(c.bg || '')) document.documentElement.style.setProperty('--bar-bg', c.bg);
    if (/^#[0-9a-f]{6}$/i.test(c.text || '')) document.documentElement.style.setProperty('--bar-text', c.text);
    sendSize();
  }

  function sendSize() { B.size(document.getElementById('bar').getBoundingClientRect().height + 12); }

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = $('input').value.trim();
    if (!t) return;
    $('input').value = '';
    await B.send(t);
  });
  $('stop').addEventListener('click', () => B.stop());
  $('clear').addEventListener('click', () => B.clear());
  $('save').addEventListener('click', () => B.saveReplay());
  $('close').addEventListener('click', () => B.close());
  $('mic').addEventListener('click', () => B.mic(!S.mic));
  document.addEventListener('keydown', (e) => {
    // Ctrl+D (Cmd+D on Mac) switches between voice and typing
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      if (S.mic) { B.mic(false); $('input').focus(); } else B.mic(true);
    }
    // Esc in the box clears what you typed
    if (e.key === 'Escape' && document.activeElement === $('input') && $('input').value) { $('input').value = ''; e.preventDefault(); }
  });
  B.onState(paint);
  B.onFocusInput(() => $('input').focus());
  new ResizeObserver(sendSize).observe(document.getElementById('bar'));
  window.__paint = paint; // for tests
})();
