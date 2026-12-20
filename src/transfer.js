// ============================================================
// Violet: Send between my phone and this computer (Settings → Phone)
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('tx-drop') || !window.violet || !window.violet.transfer) return;
  const T = window.violet.transfer;
  const size = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

  async function refresh() {
    const { outbox, received } = await T.list();
    const box = $('tx-list'); box.innerHTML = '';
    const section = (title, items, mine) => {
      if (!items.length) return;
      const h = document.createElement('h4'); h.className = 'ab-h'; h.textContent = title; box.append(h);
      for (const it of items.slice(0, 8)) {
        const row = document.createElement('div'); row.className = 'ls-row';
        const t = document.createElement('span');
        t.textContent = `${it.kind === 'file' ? '📄 ' + it.name + ' (' + size(it.size) + ')' : it.kind === 'link' ? '🔗 ' + it.text : '“' + it.text.slice(0, 80) + (it.text.length > 80 ? '…' : '') + '”'}  ·  ${ago(it.at)}${mine ? (it.got ? '  ·  picked up ✓' : '  ·  waiting for your phone') : ''}`;
        row.append(t);
        if (mine) { const b = document.createElement('button'); b.className = 'btn ghost small'; b.textContent = 'Remove'; b.addEventListener('click', async () => { await T.remove(it.id); refresh(); }); row.append(b); }
        box.append(row);
      }
    };
    section('Sent to your phone', outbox, true);
    section('From your phone', received, false);
  }
  async function done(r, what) { if (!r.ok) return toast(r.error, 5000); toast(`${what} Open Violet on your phone to get it.`); refresh(); }
  $('tx-send').addEventListener('click', async () => { const t = $('tx-text').value.trim(); if (!t) return; const r = await T.sendText(t); if (r.ok) $('tx-text').value = ''; done(r, 'Sent.'); });
  $('tx-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('tx-send').click(); });
  $('tx-files').addEventListener('click', async () => { const r = await T.pickFiles(); if (r.ok && !r.items.length) return; done(r, `Sent ${r.items ? r.items.length : 0} file(s).`); });
  $('tx-inbox').addEventListener('click', () => T.openInbox());
  // Drag and drop files onto the card
  const drop = $('tx-drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    const paths = [...(e.dataTransfer.files || [])].map((f) => T.pathFor(f)).filter(Boolean);
    if (paths.length) return done(await T.sendPaths(paths), `Sent ${paths.length} file(s).`);
    const text = e.dataTransfer.getData('text/plain');
    if (text) done(await T.sendText(text), 'Sent.');
  });
  T.onChange(refresh);
  refresh();
})();
