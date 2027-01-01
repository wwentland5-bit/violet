// ============================================================
// Settings → Experimental, and the voice side of Live control.
//
// Live control flow:
//   hotkey -> main tells us -> we listen (blue glow on screen)
//   first phrase (you pause for ~0.6 s) -> Live control starts
//   every phrase after that -> handed to Violet mid-task ("no, the red one")
//   "stop" / hotkey again / Esc -> stop
// Speech is cut into phrases on short pauses, so Violet can start on
// the first part while you're still saying the rest.
// ============================================================
(function () {
  const V = window.violet;
  const VV = window.VioletVoice;
  if (!V || !V.live) return;
  const $ = (id) => document.getElementById(id);
  const note = (msg) => { const n = $('exp-note'); if (!n) return; n.textContent = msg || ''; n.hidden = !msg; };
  const say = (msg, ms) => { if (typeof toast === 'function') toast(msg, ms || 3500); else note(msg); };
  const STOP_RE = /^\s*(?:ok(?:ay)?[\s,]*)?(?:stop|cancel|never ?mind|nevermind|abort|quit|that'?s enough)[\s.!]*$/i;
  const CLEAR_RE = /^\s*(?:ok(?:ay)?[\s,]*)?(?:clear|erase|remove|get rid of)(?: (?:the|those|that|all))?(?: (?:drawings?|circles?|arrows?|notes?|annotations?|marks?))?[\s.!]*$/i;

  // ================= Settings → Experimental =================
  let E = {};
  async function load() {
    const s = await V.settings.get();
    E = Object.assign({ liveControl: false, liveAck: false, liveHotkey: 'Control+Alt+Space', liveSpeed: 'fast', liveHoldSec: 4, liveTakeover: true,
      liveActionSpeed: 'balanced', liveInstructions: '', liveBarBg: '', liveBarText: '', liveBarPos: 'center', liveScreen: 'mouse', replayOffer: true }, s.experimental || {});
    loadReplays().catch(() => {});
    paint();
  }
  function paint() {
    if (!$('exp-live')) return;
    $('exp-live').checked = !!E.liveControl;
    $('exp-ack').checked = !!E.liveAck;
    $('exp-ack-row').hidden = !E.liveControl;
    $('exp-live-opts').hidden = !(E.liveControl && E.liveAck);
    $('exp-hotkey').value = E.liveHotkey;
    $('exp-speed').value = E.liveSpeed;
    const hold = String(E.liveHoldSec);
    if (![...$('exp-hold').options].some(o => o.value === hold)) $('exp-hold').append(new Option(`${hold} seconds`, hold));
    $('exp-hold').value = hold;
    $('exp-takeover').checked = E.liveTakeover !== false;
    $('exp-action').value = E.liveActionSpeed || 'balanced';
    if (document.activeElement !== $('exp-instr')) $('exp-instr').value = E.liveInstructions || '';
    $('exp-bg').value = E.liveBarBg || '#150f24';
    $('exp-fg').value = E.liveBarText || '#f3eefe';
    $('exp-pos').value = E.liveBarPos || 'center';
    $('exp-screen').value = E.liveScreen || 'mouse';
    $('exp-offer').checked = E.replayOffer !== false;
  }
  async function save(patch) {
    const body = { experimental: patch };
    const res = typeof saveSettings === 'function' ? await saveSettings(body) : await V.settings.set(body);
    if (res && res.settings && res.settings.experimental) E = Object.assign(E, res.settings.experimental);
    else Object.assign(E, patch);
    paint();
    return res || {};
  }

  function setupSettings() {
    if (!$('exp-live')) return;
    $('exp-live').addEventListener('change', (e) => save({ liveControl: e.target.checked }));
    $('exp-ack').addEventListener('change', (e) => save({ liveAck: e.target.checked }).then(() => {
      if (E.liveAck) say(`Live control is on. Press ${E.liveHotkey} and say what to do.`);
    }));
    $('exp-speed').addEventListener('change', (e) => save({ liveSpeed: e.target.value }));
    $('exp-hold').addEventListener('change', (e) => save({ liveHoldSec: Number(e.target.value) }));
    $('exp-takeover').addEventListener('change', (e) => save({ liveTakeover: e.target.checked }));
    $('exp-action').addEventListener('change', (e) => save({ liveActionSpeed: e.target.value }));
    $('exp-instr').addEventListener('change', (e) => save({ liveInstructions: e.target.value }).then(() => say('Live control instructions saved')));
    $('exp-bg').addEventListener('change', (e) => save({ liveBarBg: e.target.value }));
    $('exp-fg').addEventListener('change', (e) => save({ liveBarText: e.target.value }));
    $('exp-colors-reset').addEventListener('click', () => save({ liveBarBg: '', liveBarText: '' }));
    $('exp-pos').addEventListener('change', (e) => save({ liveBarPos: e.target.value }));
    $('exp-screen').addEventListener('change', (e) => save({ liveScreen: e.target.value }));
    $('exp-offer').addEventListener('change', (e) => save({ replayOffer: e.target.checked }));
    $('exp-try').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $('exp-try-text').value.trim();
      if (!text) return;
      note('');
      const res = await startTask(text);
      if (res && !res.ok) note(res.error);
      else $('exp-try-text').value = '';
    });

    // Hotkey box: click, then press a combo (same idea as Settings → General)
    const input = $('exp-hotkey');
    let rec = false;
    const done = () => { rec = false; input.classList.remove('recording'); input.value = E.liveHotkey; };
    input.addEventListener('click', () => { rec = true; input.classList.add('recording'); input.value = 'Press keys…'; });
    input.addEventListener('blur', done);
    input.addEventListener('keydown', async (e) => {
      if (!rec) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { done(); input.blur(); return; }
      const pressed = typeof acceleratorKey === 'function' ? acceleratorKey(e) : (/^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.code === 'Space' ? 'Space' : null);
      if (!pressed) return;
      const mods = [];
      if (e.ctrlKey) mods.push('Control');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      if (e.metaKey) mods.push('Super');
      if (!mods.length) { say('Add Ctrl, Alt, or Shift to the combo.'); return; }
      const acc = [...mods, pressed].join('+');
      const res = await save({ liveHotkey: acc });
      say(res.liveHotkeyOk === false ? `${acc} is taken by another app. Try another.` : `Live control hotkey set to ${acc}`);
      done(); input.blur();
    });

    document.querySelectorAll('.tab[data-tab="experimental"]').forEach(t => t.addEventListener('click', () => load().catch(() => {})));
    load().catch(() => {});
  }

  // ================= Replays list =================
  const ago = (t) => { if (!t) return 'never'; const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
  function paintReplays(items) {
    const box = $('rp-list');
    if (!box) return;
    box.textContent = '';
    if (!items.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'No replays yet. Finish a Live control task, then press "Save as replay" in the bar.'; box.append(p); return; }
    for (const r of items) {
      const row = document.createElement('div'); row.className = 'rp-row';
      const info = document.createElement('div'); info.className = 'rp-info';
      const name = document.createElement('b'); name.textContent = r.name;
      const meta = document.createElement('span'); meta.className = 'hint';
      meta.textContent = `${r.steps} step${r.steps === 1 ? '' : 's'} · ran ${r.runs}× · last ${ago(r.lastRun)}${r.lastResult && r.lastResult !== 'ok' ? ` (${r.lastResult})` : ''}`;
      info.append(name, meta);
      if (r.schedule) { const sc = document.createElement('span'); sc.className = 'rp-sched'; sc.textContent = `⏰ ${schedText(r.schedule)}`; info.append(sc); }
      const mk = (label, cls, fn) => { const b = document.createElement('button'); b.className = `btn small ${cls}`; b.textContent = label; b.addEventListener('click', fn); return b; };
      row.append(info,
        mk('Run', '', async () => { const res = await V.replays.run(r.id); if (!res.ok) say(res.error || 'Could not run it.'); }),
        mk('Rename', 'ghost', () => {
          const input = document.createElement('input'); input.className = 'rp-rename'; input.value = r.name; input.maxLength = 48;
          name.replaceWith(input); input.focus(); input.select();
          const done = async (keep) => { if (keep && input.value.trim() && input.value.trim() !== r.name) { const res = await V.replays.rename(r.id, input.value.trim()); paintReplays(res.items || []); } else paintReplays(items); };
          input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
          input.addEventListener('blur', () => done(true));
        }),
        mk('Schedule', 'ghost', () => openSchedule(r, row)),
        mk('Delete', 'ghost', async () => { const res = await V.replays.remove(r.id); paintReplays(res.items || []); }));
      box.append(row);
    }
  }
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function schedText(sc) {
    const d = sc.days.length === 7 ? 'Every day' : JSON.stringify(sc.days) === '[1,2,3,4,5]' ? 'Weekdays' : JSON.stringify(sc.days) === '[0,6]' ? 'Weekends' : sc.days.map(i => DAY[i]).join(', ');
    const [h, m] = sc.time.split(':').map(Number);
    return `${d} at ${new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${sc.handover ? ' · Live control finishes if needed' : ''}`;
  }
  // Inline editor under a replay row
  function openSchedule(r, row) {
    const old = document.querySelector('.rp-edit'); if (old) old.remove();
    const sc = r.schedule || { days: [1, 2, 3, 4, 5], time: '08:00', handover: false };
    const ed = document.createElement('div'); ed.className = 'rp-edit';
    const days = document.createElement('div'); days.className = 'rp-days'; days.setAttribute('role', 'group'); days.setAttribute('aria-label', 'Days');
    DAY.forEach((d, i) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'rp-day' + (sc.days.includes(i) ? ' on' : ''); b.textContent = d; b.setAttribute('aria-pressed', sc.days.includes(i) ? 'true' : 'false'); b.dataset.day = String(i);
      b.addEventListener('click', () => { b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on') ? 'true' : 'false'); }); days.append(b); });
    const time = document.createElement('input'); time.type = 'time'; time.value = sc.time; time.className = 'rp-time'; time.setAttribute('aria-label', 'Time');
    const hand = document.createElement('select'); hand.className = 'rp-hand';
    hand.append(new Option('If the screen looks different: stop and tell me', 'stop'), new Option('If the screen looks different: let Live control finish (uses your plan)', 'ai'));
    hand.value = sc.handover ? 'ai' : 'stop';
    const msg = document.createElement('span'); msg.className = 'hint';
    const save = document.createElement('button'); save.className = 'btn small'; save.textContent = r.schedule ? 'Save schedule' : 'Turn on schedule';
    save.addEventListener('click', async () => {
      const res = await V.replays.schedule(r.id, { on: true, days: [...days.querySelectorAll('.rp-day.on')].map(b => Number(b.dataset.day)), time: time.value, handover: hand.value === 'ai' });
      if (!res.ok) { msg.textContent = res.error; return; }
      paintReplays(res.items); say(`"${r.name}" is scheduled. Violet skips it if the computer is locked or busy, and tells your phone how it went.`, 5000);
    });
    const off = document.createElement('button'); off.className = 'btn small ghost'; off.textContent = r.schedule ? 'Turn off' : 'Cancel';
    off.addEventListener('click', async () => { if (r.schedule) { const res = await V.replays.schedule(r.id, { on: false }); paintReplays(res.items || []); } else ed.remove(); });
    const line = document.createElement('div'); line.className = 'rp-line'; line.append(time, hand);
    const btns = document.createElement('div'); btns.className = 'rp-line'; btns.append(save, off, msg);
    ed.append(days, line, btns);
    row.after(ed);
  }
  async function loadReplays() { if (!V.replays || !$('rp-list')) return; const res = await V.replays.list(); if (res && res.ok) paintReplays(res.items); }

  // ================= Voice: talk while it works =================
  const L = { on: false, started: false, starting: false, queue: [], working: false, off: null, quietTimer: null, pending: [] };

  async function startTask(text) {
    if (typeof window.startLiveTurn === 'function') return window.startLiveTurn(text);
    return V.live.start(text);
  }

  async function handlePhrase(text) {
    text = String(text || '').trim();
    if (!text || /^\[.*\]$/.test(text)) return; // [BLANK_AUDIO], (music) and the like
    if (STOP_RE.test(text)) { await V.live.stop(); stopListening(); return; }
    if (CLEAR_RE.test(text) && !L.started) { await V.live.clear(); return; }
    if (!L.started && !L.starting) {
      L.starting = true;
      clearTimeout(L.quietTimer);
      const res = await startTask(text);
      L.starting = false;
      if (!res || !res.ok) { say((res && res.error) || 'Could not start live control.', 5000); stopListening(); return; }
      L.started = true;
      for (const p of L.pending.splice(0)) await V.live.steer(p);
      return;
    }
    if (L.starting) { L.pending.push(text); return; }
    await V.live.steer(text);
  }

  async function work() {
    if (L.working) return;
    L.working = true;
    try {
      while (L.queue.length && L.on) {
        const wav = L.queue.shift();
        const res = await V.voice.transcribe(wav, false);
        if (res && res.ok && res.text && L.on) await handlePhrase(res.text);
        else if (res && !res.ok && !L.started) { say(res.error || 'Voice isn\'t set up yet (Settings → Voice).', 5000); stopListening(); }
      }
    } finally { L.working = false; }
  }

  async function startListening() {
    if (L.on || !VV) return;
    try { await VV.mic.acquire(); } catch (e) { say(`Can't use the microphone: ${e.message}`, 5000); return; }
    Object.assign(L, { on: true, started: false, starting: false, queue: [], pending: [] });
    if (typeof speaker !== 'undefined' && speaker && speaker.speaking) speaker.stop(); // don't hear itself
    if (typeof wake !== 'undefined' && wake) wake.paused = true;
    V.live.listening(true);
    const SR = 16000;
    let pre = [], seg = null, floor = 0.01;
    L.off = VV.mic.on((frame) => {
      const level = VV.rms(frame);
      const ms = (frame.length / SR) * 1000;
      const threshold = Math.max(0.015, floor * 3.5);
      if (!seg) {
        floor = Math.max(0.003, floor * 0.95 + level * 0.05);
        pre.push(frame); if (pre.length > 4) pre.shift();
        if (level > threshold) seg = { chunks: [...pre, frame], speech: ms, silence: 0 };
        return;
      }
      seg.chunks.push(frame);
      if (level > threshold) { seg.speech += ms; seg.silence = 0; } else seg.silence += ms;
      const total = seg.chunks.length * ms;
      // A short pause ends a phrase, so Violet can start before you finish talking.
      if (seg.silence >= 500 || total >= 6000) {
        const s = seg; seg = null; pre = [];
        if (s.speech >= 250) { L.queue.push(VV.encodeWav(s.chunks)); work(); }
      }
    });
    // Nothing said in 8 seconds: give up quietly.
    L.quietTimer = setTimeout(() => { if (L.on && !L.started && !L.starting && !L.queue.length && !L.working) stopListening(); }, 12000); // mic goes quiet; type in the Live bar or tap the mic
  }

  function stopListening() {
    if (!L.on) return;
    L.on = false;
    clearTimeout(L.quietTimer);
    if (L.off) { L.off(); L.off = null; }
    try { VV.mic.release(); } catch { /* already released */ }
    if (typeof wake !== 'undefined' && wake) wake.paused = false;
    L.queue = []; L.pending = [];
    V.live.listening(false);
  }

  V.live.onHotkey((d) => {
    if (d.stop) { stopListening(); if (d.cancel && !L.started) say('Live control cancelled.'); return; }
    if (L.on) { stopListening(); return; }
    startListening();
  });
  V.live.onEnded(() => { stopListening(); L.started = false; }); // mic turns off after each task; tap it or press Ctrl+D to talk again
  if (V.live.onTyped) V.live.onTyped((text) => { if (text) startTask(text).then((res) => { if (res && !res.ok) say(res.error || 'Could not start live control.', 5000); }); });
  if (V.live.onMic) V.live.onMic((on) => { if (on) startListening(); else stopListening(); });

  window.VioletLive = { paintReplays, loadReplays, startListening, stopListening, handlePhrase, state: L, STOP_RE, CLEAR_RE };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupSettings); else setupSettings();
})();
