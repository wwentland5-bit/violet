// Violet: Health check card (Settings → General). See health.js in the app folder.
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('hc-run')) return;
  const LABEL = { ok: 'OK', warn: 'Check', fail: 'Problem', skip: 'Off' };

  function openTab(tab) {
    const map = { brain: 'brain', general: 'general', phone: 'phone', voice: 'voice' };
    const b = document.querySelector(`[data-tab="${map[tab] || tab}"]`);
    if (b) b.click();
  }

  function render(r) {
    const { ok, warn, fail } = r.summary;
    $('hc-summary').textContent = fail ? `${fail} problem${fail === 1 ? '' : 's'} and ${warn} thing${warn === 1 ? '' : 's'} to check. ${ok} OK.`
      : warn ? `No problems. ${warn} thing${warn === 1 ? '' : 's'} worth a look. ${ok} OK.` : `Everything works (${ok} checks).`;
    $('hc-summary').className = 'hc-summary ' + (fail ? 'fail' : warn ? 'warn' : 'ok');
    const list = $('hc-list');
    list.innerHTML = '';
    let group = '';
    // Problems first inside each group
    const order = { fail: 0, warn: 1, ok: 2, skip: 3 };
    const groups = [...new Set(r.results.map(x => x.group))];
    for (const g of groups) {
      const h = document.createElement('h4'); h.textContent = g; list.append(h);
      for (const x of r.results.filter(y => y.group === g).sort((a, b) => order[a.status] - order[b.status])) {
        const row = document.createElement('div');
        row.className = 'hc-row ' + x.status;
        const dot = document.createElement('span'); dot.className = 'hc-dot'; dot.title = LABEL[x.status];
        const text = document.createElement('div');
        const b = document.createElement('b'); b.textContent = x.name;
        const p = document.createElement('p'); p.textContent = x.detail;
        text.append(b, p);
        row.append(dot, text);
        if (x.fix) {
          const btn = document.createElement('button');
          btn.className = 'btn small'; btn.textContent = x.fix.label;
          btn.addEventListener('click', async () => {
            const res = await window.violet.health.fix(x.fix.id);
            if (res.tab) openTab(res.tab);
            else if (res.ok) toast(res.text || 'Done.');
            else toast(res.error || 'That didn\'t work.', 5000);
          });
          row.append(btn);
        }
        list.append(row);
      }
      group = g;
    }
    $('hc-copy').hidden = false;
  }

  $('hc-run').addEventListener('click', async () => {
    $('hc-run').disabled = true;
    $('hc-summary').className = 'hc-summary';
    $('hc-summary').textContent = 'Checking everything… (about 10 to 30 seconds)';
    try { render(await window.violet.health.run()); }
    catch (err) { $('hc-summary').textContent = 'The health check failed: ' + err.message; }
    finally { $('hc-run').disabled = false; }
  });
  $('hc-copy').addEventListener('click', async () => {
    const text = await window.violet.health.report();
    try { await navigator.clipboard.writeText(text); toast('Report copied. Paste it to Claude to get help fixing things.', 4000); }
    catch { toast('Couldn\'t copy the report.', 4000); }
  });
})();
