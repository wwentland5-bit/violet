// ============================================================
// Violet: Routines (Settings → General)
// The engine lives in the main process (routines.js); this is the card.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('rt-list') || !window.violet || !window.violet.routines) return;
  const api = window.violet.routines;
  const TEMPLATES = {
    brief: { name: 'Morning summary', prompt: 'Give me a short morning summary: today\'s weather where I live, my reminders for today, and anything on my dashboard worth knowing.', when: 'daily 07:00', alert: false },
    price: { name: 'Price watch', prompt: 'Check the current price of [ITEM] at [STORE]. If it is under $[PRICE], tell me the price and where.', when: 'every 3 hours', alert: true },
    site: { name: 'Home server', url: 'https://', when: 'every 15 minutes', site: true },
    custom: { name: '', prompt: '', when: 'daily 07:00', alert: false }
  };
  let kind = 'ai';
  const ago = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  const when = (t) => t ? new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';

  async function refresh() {
    const r = await api.list();
    render(r.items || []);
    $('rt-push').checked = !!r.ntfyTopic;
    $('rt-push-setup').hidden = !r.ntfyTopic;
    $('rt-topic').textContent = r.ntfyTopic || '';
  }
  function render(items) {
    const box = $('rt-list'); box.innerHTML = '';
    if (!items.length) { box.innerHTML = '<p class="hint">No routines yet. Add one above, or ask Violet.</p>'; return; }
    for (const r of items) {
      const card = document.createElement('div'); card.className = 'rt-card' + (r.enabled ? '' : ' off');
      const head = document.createElement('div'); head.className = 'rt-head';
      const title = document.createElement('b'); title.textContent = r.name;
      const sched = document.createElement('span'); sched.className = 'rt-sched';
      sched.textContent = `${r.kind === 'site' ? 'Website watch · ' : ''}${r.scheduleText}${r.notify === 'alert' ? ' · only when it matters' : ''}`;
      head.append(title, sched);
      const last = (r.runs || [])[0];
      const res = document.createElement('p'); res.className = 'rt-last' + (last && !last.ok ? ' bad' : last && last.alert ? ' alert' : '');
      res.textContent = r.running ? 'Running now…' : last ? `${ago(last.at)}: ${last.text}` : `First run: ${when(r.next)}`;
      const acts = document.createElement('div'); acts.className = 'rt-acts';
      const mk = (label, fn, cls = 'btn ghost small') => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.addEventListener('click', fn); acts.append(b); return b; };
      mk('Run now', async (e) => { e.target.disabled = true; e.target.textContent = 'Running…'; const x = await api.run(r.id); if (!x.ok) toast(x.error, 5000); refresh(); });
      mk(r.enabled ? 'Pause' : 'Resume', async () => { await api.update(r.id, { enabled: !r.enabled }); refresh(); });
      mk('Delete', async () => { if (confirm(`Delete "${r.name}"?`)) { await api.remove(r.id); refresh(); } });
      const next = document.createElement('span'); next.className = 'rt-next'; next.textContent = r.enabled && r.next ? `Next: ${when(r.next)}` : 'Paused';
      acts.append(next);
      card.append(head, res, acts); box.append(card);
    }
  }
  function openForm(t) {
    const tpl = TEMPLATES[t];
    kind = tpl.site ? 'site' : 'ai';
    $('rt-form').hidden = false;
    $('rt-name').value = tpl.name;
    $('rt-prompt').hidden = kind === 'site'; $('rt-prompt').value = tpl.prompt || '';
    $('rt-url').hidden = kind !== 'site'; $('rt-url').value = tpl.url || '';
    $('rt-when').value = tpl.when; $('rt-when-custom').hidden = true;
    $('rt-alert').checked = !!tpl.alert; $('rt-alert').closest('label').hidden = kind === 'site';
    (kind === 'site' ? $('rt-url') : $('rt-prompt')).focus();
    if (t === 'price') { const p = $('rt-prompt'); const i = p.value.indexOf('[ITEM]'); p.setSelectionRange(i, i + 6); }
  }
  document.querySelectorAll('[data-rt]').forEach((b) => b.addEventListener('click', () => openForm(b.dataset.rt)));
  $('rt-when').addEventListener('change', (e) => { $('rt-when-custom').hidden = e.target.value !== 'custom'; });
  $('rt-cancel').addEventListener('click', () => { $('rt-form').hidden = true; });
  $('rt-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (kind === 'ai' && /\[(ITEM|STORE|PRICE)\]/.test($('rt-prompt').value)) return toast('Fill in the [ITEM], [STORE] and [PRICE] parts first.', 5000);
    const schedule = $('rt-when').value === 'custom' ? $('rt-when-custom').value : $('rt-when').value;
    const r = await api.add({ kind, name: $('rt-name').value, prompt: $('rt-prompt').value, url: $('rt-url').value, schedule, notify: $('rt-alert').checked ? 'alert' : 'always' });
    if (!r.ok) return toast(r.error, 6000);
    $('rt-form').hidden = true;
    toast(`Routine saved: ${r.routine.name}`);
    refresh();
  });
  $('rt-push').addEventListener('change', async (e) => { const r = await api.push(e.target.checked); if (!r.ok) toast(r.error); refresh(); });
  $('rt-copy').addEventListener('click', () => { navigator.clipboard.writeText($('rt-topic').textContent); toast('Topic copied.'); });
  $('rt-test').addEventListener('click', async () => { const r = await api.testPush(); toast(r.ok ? 'Sent. Check your phone.' : r.error, 5000); });
  api.onChange(render);
  setInterval(() => { const panel = document.querySelector('[data-panel="general"]'); if (panel && !panel.hidden) refresh(); }, 30000);
  refresh();
})();
