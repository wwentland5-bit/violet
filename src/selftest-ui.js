// Settings → General → Self-test
(function () {
  const V = window.violet;
  if (!V || !V.selftest || !document.getElementById('selftest')) return;
  const $ = (id) => document.getElementById(id);
  const ICON = { ok: '✓', warn: '!', fail: '✗', skip: '–', running: '…' };
  let report = '';
  const rows = {};

  function row(item) {
    let li = rows[item.id];
    if (!li) {
      li = document.createElement('li');
      li.innerHTML = '<span class="st-ic"></span><div><b></b><span class="st-detail"></span><span class="st-fix"></span></div>';
      rows[item.id] = li;
      $('st-list').appendChild(li);
    }
    li.className = `st-${item.status}`;
    li.querySelector('.st-ic').textContent = ICON[item.status] || '?';
    li.querySelector('b').textContent = item.name;
    li.querySelector('.st-detail').textContent = item.status === 'running' ? 'Checking…' : (item.detail || '');
    li.querySelector('.st-fix').textContent = item.fix && item.status !== 'ok' ? item.fix : '';
  }

  // The microphone is checked here, in the window (that's where Violet listens)
  async function micCheck() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      return { status: 'fail', detail: `Can't open the microphone (${e.name || e.message}).`, fix: 'Allow microphone access for Violet in your system privacy settings.' };
    }
    try {
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      let peak = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 1500) {
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (const v of buf) sum += v * v;
        peak = Math.max(peak, Math.sqrt(sum / buf.length));
        await new Promise(r => setTimeout(r, 50));
      }
      ctx.close();
      const label = (stream.getAudioTracks()[0] || {}).label || 'default mic';
      if (peak < 0.002) return { status: 'warn', detail: `${label} opened but heard total silence.`, fix: 'Check the mic isn\'t muted, or pick another one in your system sound settings.' };
      return { status: 'ok', detail: `${label} works.` };
    } finally { stream.getTracks().forEach(t => t.stop()); }
  }

  async function run() {
    const btn = $('st-run');
    btn.disabled = true; btn.textContent = 'Testing…';
    $('st-list').textContent = ''; for (const k in rows) delete rows[k];
    $('st-list').hidden = false; $('st-actions').hidden = true;
    row({ id: 'mic', name: 'Microphone', status: 'running' });
    try {
      const mic = await micCheck();
      row({ id: 'mic', name: 'Microphone', ...mic });
      const res = await V.selftest.run({ clicks: $('st-clicks').checked, speed: $('st-speed').checked, mic });
      if (!res.ok) { row({ id: 'err', name: 'Self-test', status: 'fail', detail: res.error }); return; }
      res.results.forEach(row);
      report = res.report;
      const n = (s) => res.results.filter(r => r.status === s).length;
      $('st-summary').textContent = `${n('ok')} passed, ${n('warn')} warnings, ${n('fail')} failed`;
      $('st-undo').hidden = !res.clickCal;
      $('st-actions').hidden = false;
    } catch (e) {
      row({ id: 'err', name: 'Self-test', status: 'fail', detail: e.message });
    } finally { btn.disabled = false; btn.textContent = 'Run again'; }
  }

  V.selftest.onProgress(row);
  $('st-run').addEventListener('click', run);
  $('st-copy').addEventListener('click', async () => { await V.selftest.copy(report); $('st-copy').textContent = 'Copied'; setTimeout(() => { $('st-copy').textContent = 'Copy report'; }, 2000); });
  $('st-undo').addEventListener('click', async () => { await V.selftest.undoCal(); $('st-undo').hidden = true; $('st-summary').textContent = 'Click fix removed.'; });
  // "What did I miss?" settings live next door
  if ($('missed-on')) {
    V.settings.get().then((st) => { $('missed-on').checked = st.missedOn !== false; $('missed-min').value = String([5, 10, 30, 60].includes(st.missedMin) ? st.missedMin : 10); });
    const saveM = (p) => (typeof saveSettings === 'function' ? saveSettings(p) : V.settings.set(p));
    $('missed-on').addEventListener('change', (e) => saveM({ missedOn: e.target.checked }));
    $('missed-min').addEventListener('change', (e) => saveM({ missedMin: Number(e.target.value) }));
    $('missed-now').addEventListener('click', async () => { const r = await V.missed.show(); if (!r.ok && typeof toast === 'function') toast('Nothing new since you came back.'); });
  }
  window.VioletSelfTest = { row, run, micCheck };
})();
