// ============================================================
// Violet phone app
//  • Pair once with the 6-digit code from your PC (token kept on this phone).
//  • Type or tap the mic. Speech is recorded as 16 kHz WAV right here and
//    turned into text by Violet's speech model on your PC.
//  • Replies stream in; "read aloud" plays them in Violet's own voice.
//  • Calls Violet proposes show a card: nothing dials until you tap Call.
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'violet.token';
  const SPEAK_KEY = 'violet.speak';
  let token = localStorage.getItem(TOKEN_KEY) || '';
  let speak = localStorage.getItem(SPEAK_KEY) !== 'off';
  let busy = false;
  let talkMode = false; // hands-free: listen → reply out loud → listen again
  let callPoll = null;
  const callEls = new Map();

  // ---------- API ----------
  async function api(path, opts = {}) {
    // opts.timeout (ms): give up instead of hanging while the phone's VPN wakes up
    const ctl = opts.timeout ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), opts.timeout) : null;
    const res = await fetch(path, {
      ...opts,
      signal: ctl ? ctl.signal : opts.signal,
      headers: { ...(opts.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.json ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.json ? JSON.stringify(opts.json) : opts.body
    }).finally(() => { if (timer) clearTimeout(timer); });
    if (res.status === 401) { forgetPairing(); throw new Error('This phone needs to be paired again.'); }
    return res;
  }

  function forgetPairing() {
    token = '';
    localStorage.removeItem(TOKEN_KEY);
    show('pair');
    autoPair();   // your own Tailscale account? reconnect without a code
  }

  // Same Tailscale account as the computer → it pairs us with no code (Violet 4.18+)
  let autoTried = false;
  async function autoPair() {
    if (autoTried) return false;
    autoTried = true;
    try {
      const res = await fetch('/api/pair-auto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: /Android/.test(navigator.userAgent) ? 'Android' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Phone' }) });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.token) return false;
      token = data.token;
      localStorage.setItem(TOKEN_KEY, token);
      start();
      return true;
    } catch { return false; }
  }

  function show(which) {
    $('pair').hidden = which !== 'pair';
    $('chat').hidden = which !== 'chat';
    $('screen').hidden = which !== 'screen';
  }
  // Inside the native iPhone app? (ios/ — it adds haptics, keep-awake, address change)
  const nativeBridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.violet;
  function native(msg) { try { if (nativeBridge) nativeBridge.postMessage(msg); } catch (_) { /* plain browser */ } }
  if (nativeBridge) {
    // ⚙ in the header opens the iPhone app's own settings (iOS app 1.3.0+)
    const gear = document.getElementById('btn-app-settings');
    const v = (window.VioletNative && window.VioletNative.version) || '0';
    const [maj, min] = v.split('.').map(Number);
    const android = window.VioletNative && window.VioletNative.platform === 'android';
    if (gear && (android || maj > 1 || (maj === 1 && min >= 3))) { gear.hidden = false; gear.addEventListener('click', () => native({ openSettings: true })); }
    const b = document.getElementById('pair-change');
    if (b) { b.hidden = false; b.addEventListener('click', () => native({ changeAddress: true })); }
  }
  // Shared with screen.js (the "Your PC" view)
  // Face ID / fingerprint check before risky things (only inside the apps; the app decides
  // whether to really ask, based on its Security setting). Resolves true/false.
  const authWait = {};
  let authSeq = 0, authOkUntil = 0, authDeniedUntil = 0, authPending = null;
  window.__violetAuth = (id, ok) => { const f = authWait[id]; if (f) { delete authWait[id]; f(!!ok); } };
  // Only ONE Face ID at a time: everything that asks while it's up shares that answer.
  // A "no" (or cancel) is remembered for 10 s so queued taps don't each ask again (the Face ID loop).
  function confirmIdentity(reason, { remember = 0 } = {}) {
    const N = window.VioletNative;
    if (!nativeBridge || !N || !N.auth) return Promise.resolve(true);
    if (remember && Date.now() < authOkUntil) return Promise.resolve(true);
    if (Date.now() < authDeniedUntil) return Promise.resolve(false);
    if (authPending) return authPending.then((ok) => { if (ok && remember) authOkUntil = Math.max(authOkUntil, Date.now() + remember); return ok; });
    const id = ++authSeq;
    authPending = new Promise((resolve) => {
      authWait[id] = (ok) => {
        authPending = null;
        if (ok && remember) authOkUntil = Date.now() + remember;
        if (!ok) authDeniedUntil = Date.now() + 10000;
        resolve(ok);
      };
      native({ auth: { id, reason: String(reason).slice(0, 120) } });
      setTimeout(() => window.__violetAuth(id, false), 90000);
    });
    return authPending;
  }

  // Reload: inside the apps, ask them (they show the newest phone screens, not this computer's copy)
  const reload = () => { if (nativeBridge) native({ reload: true }); else location.reload(); };
  // For the HUD: what Violet is doing right now
  function liveState() {
    const speakingNow = !player.paused || ('speechSynthesis' in window && speechSynthesis.speaking);
    return { state: rec ? 'listening' : busy ? 'thinking' : speakingNow ? 'speaking' : 'idle', level: rec ? micLevel : 0, talkMode };
  }
  window.VioletApp = { api, show: (w) => show(w), native, reload, confirmIdentity, liveState, frameProvider: null, authToken: () => token,
    toggleTalk: () => (talkMode ? (rec ? stopListening(true) : talkNext()) : startTalk()), endTalk: () => endTalk(),
    sendText: (t, o) => send(String(t || ''), o || {}), speak: (t) => { unlockAudio(); speakText(String(t || '')); }, onReply: (fn) => { replyHooks.push(fn); }, isBusy: () => busy,
    // Notes made in Offline Violet (iPhone app) → the computer's memory. Resolves with how many were added.
    syncNotes: async (items) => {
      const res = await api('/api/memory/import', { method: 'POST', json: { items: Array.isArray(items) ? items : [] } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'sync failed');
      return j.added || 0;
    },
    // Things saved in Offline Violet (iPhone app) → send them one by one now that the computer is back
    sendQueued: async (list) => {
      for (const t of (Array.isArray(list) ? list : []).slice(0, 50)) {
        while (busy) await new Promise(r => setTimeout(r, 400));
        await send('(Saved while I was offline) ' + String(t));
      }
    } };

  // The new iPhone app shows its own "Not connected" bar with Offline Violet
  if (window.VioletNative && window.VioletNative.offline) document.body.classList.add('native-offline');
  document.getElementById('nc-retry').addEventListener('click', () => { setConn(true, 'Connecting…'); start(); });
  if (window.VioletNative && window.VioletNative.offlineScreen) {
    document.getElementById('nc-offline').hidden = false;
    document.getElementById('nc-offline').addEventListener('click', () => native({ openOffline: true }));
  }
  let lastConn = null;
  function setConn(ok, text) {
    $('conn-dot').classList.toggle('off', !ok);
    $('conn-text').textContent = text;
    document.body.classList.toggle('not-connected', !ok);
    if (ok !== lastConn) { lastConn = ok; native({ connection: !!ok }); }   // iPhone app: "Not connected" bar + Offline Violet
  }

  // ---------- Pairing ----------
  $('pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('pair-error').textContent = '';
    const code = $('pair-code').value.replace(/\D/g, '');
    if (code.length !== 6) { $('pair-error').textContent = 'Enter the 6 digits shown on your PC.'; return; }
    try {
      const res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: /Android/.test(navigator.userAgent) ? 'Android' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Phone' }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Couldn\'t connect.');
      token = data.token;
      localStorage.setItem(TOKEN_KEY, token);
      start();
    } catch (err) {
      $('pair-error').textContent = err.message === 'Failed to fetch' ? 'Can\'t reach your PC. Is it on, with Violet and Tailscale running?' : err.message;
    }
  });

  // ---------- Messages ----------
  const messages = $('messages');
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Small, safe formatting: escape everything, then add code, bold and links. */
  function format(text) {
    let h = esc(text);
    h = h.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_, c) => `<pre>${c}</pre>`);
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
    return h;
  }

  function addMsg(role, text, cls = '') {
    messages.querySelector('.empty')?.remove();
    const el = document.createElement('div');
    el.className = `msg ${role} ${cls}`.trim();
    el.innerHTML = format(text);
    messages.append(el);
    messages.scrollTop = messages.scrollHeight;
    return el;
  }

  function emptyState() {
    if (messages.children.length) return;
    messages.innerHTML = '<div class="empty"><h2>Hey. What do you need?</h2>Tap the mic and talk, or type. Try:<ul>' +
      '<li>"What\'s on my reminders today?"</li><li>"Put a 10 minute timer on my dashboard"</li><li>"Call the pizza place and order a large pepperoni"</li></ul></div>';
  }

  // ---------- Sending ----------
  // Listeners for replies (a design's custom interface uses these, see design.js)
  const replyHooks = [];
  const emitReply = (ev) => replyHooks.forEach(f => { try { f(ev); } catch { } });

  async function send(text, opts = {}) {
    text = text.trim();
    if (!text || busy) return null;
    busy = true;
    setMicState();
    // Live camera open? Send what it sees right now along with the question
    let frame = null;
    try { frame = window.VioletApp.frameProvider ? window.VioletApp.frameProvider() : null; } catch { frame = null; }
    const userEl = addMsg('user', text);
    if (frame) {
      const img = document.createElement('img');
      img.className = 'msg-photo'; img.alt = 'What the camera saw'; img.src = frame;
      userEl.append(img);
    }
    emitReply({ type: 'user', text, frame: !!frame });
    const bubble = addMsg('assistant', 'Thinking…', 'thinking');
    if (talkMode) setTalkUi('Thinking…');
    const prog = window.VioletProgress ? window.VioletProgress.begin(bubble, text) : null;   // progress bar under the bubble
    let got = '';
    try {
      const res = await api('/api/chat', { method: 'POST', json: frame ? { text, images: [{ dataUrl: frame }], camera: true, mode: opts.mode || '' } : { text } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Violet couldn\'t answer.');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let final = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.t === 'delta') {
            got += ev.x;
            // Hide action tags while streaming (and stay on "Thinking…" until real words arrive)
            const shown = got.replace(/<(violet_\w+|remember|forget)\b[\s\S]*?(<\/\1>|$)/g, '').trim();
            if (shown) {
              bubble.classList.remove('thinking');
              bubble.innerHTML = format(shown);
              emitReply({ type: 'delta', text: shown });
              messages.scrollTop = messages.scrollHeight;
            }
          } else if (ev.t === 'progress') { if (prog) prog.update(ev.p); if (talkMode && ev.p && ev.p.label) setTalkUi(ev.p.label); }
          else if (ev.t === 'done') final = ev;
        }
      }
      if (final && final.error && !final.text) throw new Error(final.error);
      const answer = (final && final.text) || got;
      bubble.classList.remove('thinking');
      bubble.innerHTML = format(answer || '(no answer)');
      if (final && final.cards && final.cards.length) final.cards.forEach(renderCall);
      // Card scanner: it went into the collection
      if (final && final.card) {
        const note = document.createElement('div'); note.className = 'card-added';
        note.textContent = `${final.card.updated ? 'Updated' : 'Added'} in your card collection (${final.card.count} card${final.card.count === 1 ? '' : 's'})`;
        messages.append(note);
        emitReply({ type: 'card', card: final.card });
      }
      // Follow-ups Violet suggested: tap one to send it
      document.querySelectorAll('.suggest-row').forEach((r) => r.remove());
      if (final && Array.isArray(final.suggest) && final.suggest.length) {
        const row = document.createElement('div');
        row.className = 'suggest-row';
        for (const s of final.suggest.slice(0, 3)) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'suggest-chip'; b.textContent = String(s).slice(0, 60);
          b.addEventListener('click', () => { row.remove(); send(String(s)); });
          row.append(b);
        }
        messages.append(row);   // after the (fading) progress bar
        messages.scrollTop = messages.scrollHeight;
      }
      if (talkMode) setTalkUi('Violet is talking…');
      if (speak && answer) speakText(answer);
      else if (talkMode) setTimeout(talkNext, 300);
      setConn(true, 'Connected to your PC');
      if (prog) prog.end(true);
      emitReply({ type: 'done', text: answer || '' });
      return answer || '';
    } catch (err) {
      if (prog) prog.end(false);
      bubble.remove();
      addMsg('assistant', err.message === 'Failed to fetch' || err.message === 'Load failed' ? 'Can\'t reach your PC. Is it on, with Violet and Tailscale running?' : err.message, 'error');
      // One tap to send it again
      const again = document.createElement('div'); again.className = 'suggest-row';
      const tb = document.createElement('button'); tb.type = 'button'; tb.className = 'suggest-chip'; tb.textContent = '↻ Try again';
      tb.addEventListener('click', () => { again.remove(); send(text); });
      again.append(tb); messages.append(again);
      setConn(false, 'Not connected');
      if (talkMode) endTalk();
      emitReply({ type: 'done', text: '', error: err.message });
      return null;
    } finally {
      busy = false;
      setMicState();
    }
  }

  const input = $('input');
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(140, input.scrollHeight)}px`;
    const hasText = !!input.value.trim();
    $('btn-send').hidden = !hasText;
    $('btn-mic').hidden = hasText;
  });
  $('send-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = input.value;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    send(t);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('send-form').requestSubmit(); }
  });

  // ---------- Speaking (Violet's Piper voice from the PC) ----------
  const player = $('player');
  let audioUnlocked = false;
  /** iOS only plays audio started from a tap; play a silent clip on the first tap to unlock it. */
  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    const silent = new Uint8Array([82,73,70,70,38,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,1,0,64,31,0,0,128,62,0,0,2,0,16,0,100,97,116,97,2,0,0,0,0,0]);
    player.src = URL.createObjectURL(new Blob([silent], { type: 'audio/wav' }));
    player.play().catch(() => { audioUnlocked = false; });
  }
  document.addEventListener('touchend', unlockAudio, { passive: true });
  document.addEventListener('click', unlockAudio);

  async function speakText(text) {
    try {
      const res = await api('/api/tts', { method: 'POST', json: { text } });
      if (!res.ok) throw new Error('tts');
      const blob = await res.blob();
      const old = player.src;
      player.src = URL.createObjectURL(blob);
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
      if (talkMode) setTalkUi('Violet is talking… (tap the mic to interrupt)');
      await player.play();
    } catch {
      // Piper not available on the PC: fall back to the phone's own voice
      if ('speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(text.replace(/[*`#]/g, '').slice(0, 1200));
        u.onend = () => { if (talkMode) setTimeout(talkNext, 250); };
        speechSynthesis.speak(u);
      } else if (talkMode) talkNext();
    }
  }

  function setSpeakBtn() {
    $('btn-speak').classList.toggle('on', speak);
    $('btn-speak').setAttribute('aria-pressed', String(speak));
  }
  $('btn-speak').addEventListener('click', () => {
    speak = !speak;
    localStorage.setItem(SPEAK_KEY, speak ? 'on' : 'off');
    if (!speak) { player.pause(); if ('speechSynthesis' in window) speechSynthesis.cancel(); }
    setSpeakBtn();
  });

  // ---------- Listening: record 16 kHz mono WAV ----------
  let rec = null; // { ctx, stream, node, src, chunks, rate, heard, quietSince }
  let micLevel = 0;
  function setMicState() {
    const mic = $('btn-mic');
    mic.classList.toggle('listening', !!rec);
    mic.classList.toggle('busy', busy && !rec);
    mic.setAttribute('aria-label', rec ? 'Stop and send' : 'Talk');
    $('listen-hint').hidden = !rec || talkMode;
  }

  async function startListening() {
    if (busy) return;
    player.pause();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      rec = { ctx, stream, src, node, chunks: [], rate: ctx.sampleRate, heard: false, quietSince: 0, started: Date.now() };
      node.onaudioprocess = (e) => {
        if (!rec) return;
        const data = new Float32Array(e.inputBuffer.getChannelData(0));
        rec.chunks.push(data);
        // Simple end-of-speech detection: stop after ~1.3 s of quiet once you've spoken
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i] * data[i];
        const level = Math.sqrt(sum / (data.length / 4));
        const now = Date.now();
        micLevel = Math.min(1, level * 8);
        if (level > 0.02) { rec.heard = true; rec.quietSince = 0; }
        else if (rec.heard) { rec.quietSince = rec.quietSince || now; if (now - rec.quietSince > 1300) stopListening(true); }
        if (now - rec.started > 60000) stopListening(true);
      };
      src.connect(node);
      node.connect(ctx.destination);
      setMicState();
    } catch {
      if (talkMode) endTalk();
      addMsg('assistant', 'Violet needs microphone access. Allow it in Settings → Safari (or for this app) → Microphone, then try again.', 'error');
    }
  }

  function encodeWav(chunks, inRate) {
    const outRate = 16000;
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const ratio = inRate / outRate;
    const outLen = Math.floor(total / ratio);
    const pcm = new Int16Array(outLen);
    // Average each block of input samples (simple low-pass + downsample)
    const flat = new Float32Array(total);
    let off = 0;
    for (const c of chunks) { flat.set(c, off); off += c.length; }
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio), end = Math.min(total, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let j = start; j < end; j++) s += flat[j];
      const v = Math.max(-1, Math.min(1, s / Math.max(1, end - start)));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const dv = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, outRate, true); dv.setUint32(28, outRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
    new Int16Array(buf, 44).set(pcm);
    return new Blob([buf], { type: 'audio/wav' });
  }

  async function stopListening(sendIt) {
    if (!rec) return;
    const r = rec;
    rec = null;
    setMicState();
    try { r.node.disconnect(); r.src.disconnect(); } catch { /* already */ }
    r.stream.getTracks().forEach(t => t.stop());
    r.ctx.close().catch(() => {});
    if (!sendIt || !r.heard) { if (sendIt && talkMode) setTimeout(talkNext, 300); return; }
    const wav = encodeWav(r.chunks, r.rate);
    busy = true;
    setMicState();
    const note = addMsg('assistant', 'Listening back…', 'thinking');
    try {
      const res = await api('/api/stt', { method: 'POST', body: wav, headers: { 'Content-Type': 'audio/wav' } });
      const data = await res.json();
      note.remove();
      busy = false;
      if (!res.ok) throw new Error(data.error || 'Couldn\'t understand that.');
      if (data.text && data.text.trim()) send(data.text);
      else if (talkMode) talkNext();
      else addMsg('assistant', 'I didn\'t catch that. Try again?', 'error');
    } catch (err) {
      note.remove();
      busy = false;
      setMicState();
      if (talkMode) endTalk();
      addMsg('assistant', /speech|whisper|model/i.test(err.message) ? 'Speech recognition isn\'t set up on your PC yet (Settings → Voice → Download voice features).' : err.message, 'error');
    }
  }

  $('btn-mic').addEventListener('click', () => {
    if (rec) stopListening(true);
    else { if (talkMode) setTalkUi('Listening…'); startListening(); }
  });

  // ---------- Call cards ----------
  const STATUS = {
    pending: 'Waiting for you', dialing: 'Dialing…', ringing: 'Ringing…', 'in-progress': 'On the call',
    ended: 'Call ended', voicemail: 'Went to voicemail', busy: 'Line busy', 'no-answer': 'No answer',
    failed: 'Couldn\'t call', cancelled: 'Cancelled', blocked: 'Not allowed'
  };
  const LIVE = ['dialing', 'ringing', 'in-progress'];

  function renderCall(c) {
    let el = callEls.get(c.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'call-card';
      callEls.set(c.id, el);
      messages.append(el);
    }
    const st = STATUS[c.status] || c.status;
    el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'call-head';
    head.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg>';
    const name = document.createElement('b');
    name.textContent = `Call ${c.name}`;
    const status = document.createElement('span');
    status.className = 'call-status' + (LIVE.includes(c.status) ? ' live' : ['failed', 'blocked', 'busy', 'no-answer'].includes(c.status) ? ' bad' : '');
    status.textContent = st;
    head.append(name, status);
    el.append(head);
    const p = (cls, text) => { const x = document.createElement('p'); x.className = cls; x.textContent = text; el.append(x); };
    if (c.to) p('call-note', c.to);
    if (c.purpose && c.status === 'pending') p('call-purpose', `Violet will say it's an AI calling for you, then: "${c.purpose}"`);
    if (c.error) p('call-note', c.error);
    if (c.transcript && c.transcript.length && c.status !== 'pending') {
      const t = document.createElement('div');
      t.className = 'call-transcript';
      for (const line of c.transcript.slice(-12)) {
        const d = document.createElement('div');
        d.className = line.who === 'violet' ? 'violet' : 'them';
        d.textContent = `${line.who === 'violet' ? 'Violet' : c.name}: ${line.text}`;
        t.append(d);
      }
      el.append(t);
      t.scrollTop = t.scrollHeight;
    }
    if (c.summary) p('call-summary', c.summary);
    const actions = document.createElement('div');
    actions.className = 'call-actions';
    const btn = (label, cls, action) => {
      const b = document.createElement('button');
      b.className = cls; b.textContent = label;
      b.addEventListener('click', () => callAction(c.id, action, b));
      actions.append(b);
    };
    if (c.status === 'pending') { btn('Call', 'go', 'confirm'); btn('Cancel', '', 'cancel'); }
    else if (LIVE.includes(c.status)) btn('Hang up', 'stop', 'hangup');
    if (actions.children.length) el.append(actions);
    messages.scrollTop = messages.scrollHeight;
    if (LIVE.includes(c.status) && !callPoll) callPoll = setInterval(pollCalls, 2500);
  }

  async function callAction(id, action, button) {
    button.disabled = true;
    try {
      const res = await api(`/api/calls/${id}/${action}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'That didn\'t work.');
      (data.calls || []).filter(c => callEls.has(c.id)).forEach(renderCall);
    } catch (err) {
      addMsg('assistant', err.message, 'error');
      button.disabled = false;
    }
  }

  async function pollCalls() {
    try {
      const data = await (await api('/api/calls')).json();
      const list = (data.calls || []).filter(c => callEls.has(c.id));
      list.forEach(renderCall);
      if (!list.some(c => LIVE.includes(c.status))) { clearInterval(callPoll); callPoll = null; }
    } catch { /* try again next tick */ }
  }

  // ---------- Talk mode (free "call" with Violet over the internet) ----------
  function setTalkUi(state) {
    $('btn-talk').classList.toggle('on', talkMode);
    $('btn-talk').setAttribute('aria-pressed', String(talkMode));
    $('talk-bar').hidden = !talkMode;
    if (state) $('talk-state').textContent = state;
  }
  function talkNext() {
    if (!talkMode || busy || rec) return;
    setTalkUi('Listening…');
    startListening();
  }
  function startTalk() {
    unlockAudio();
    talkMode = true;
    if (!speak) { speak = true; localStorage.setItem(SPEAK_KEY, 'on'); setSpeakBtn(); } // talk mode always speaks
    setTalkUi('Listening…');
    talkNext();
  }
  function endTalk() {
    talkMode = false;
    if (rec) stopListening(false);
    player.pause();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    setTalkUi();
  }
  $('btn-talk').addEventListener('click', () => (talkMode ? endTalk() : startTalk()));
  $('btn-talk-end').addEventListener('click', endTalk);
  // When Violet finishes speaking, listen again
  player.addEventListener('ended', () => { if (talkMode) setTimeout(talkNext, 250); });

  // ---------- Start ----------
  // Last answer from this computer, kept on the phone so the chat shows up instantly next launch
  const HELLO_KEY = 'violet.hello.' + location.host;
  let retryTimer = null, startSeq = 0;
  function renderHello(data, fromCache) {
    window.__violetHello = data;   // for scripts that load after this (design.js)
    window.dispatchEvent(new CustomEvent('violet:hello', { detail: data }));  // personalize.js: match the PC theme
    if (!fromCache) native({ pcInfo: { name: data.pcName || '', os: data.pcOs || '', version: data.pcVersion || '' } });   // iPhone app: name this computer in its list
    if (busy) return;   // don't wipe a reply that's streaming in
    messages.innerHTML = '';
    for (const m of (data.history || []).slice(-20)) addMsg(m.role === 'user' ? 'user' : 'assistant', m.text);
    emptyState();
  }
  async function start() {
    const seq = ++startSeq;
    clearTimeout(retryTimer);
    show('chat');
    setSpeakBtn();
    setMicState();
    // 1. Show the chat from last time right away (no waiting on the network)
    if (seq === 1) {
      try {
        const cached = JSON.parse(localStorage.getItem(HELLO_KEY) || 'null');
        if (cached) { renderHello(cached, true); $('conn-text').textContent = 'Connecting…'; }
      } catch { /* no copy yet */ }
    }
    // 2. Then get the real thing
    try {
      const data = await (await api('/api/hello', { timeout: 10000 })).json();
      if (seq !== startSeq) return;
      renderHello(data, false);
      setConn(true, 'Connected to your PC');
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.violet && token) native({ authToken: token });   // iPhone app: lets the Apple Watch ask through it
      pullOtherChats();
      (data.calls || []).filter(c => LIVE.includes(c.status) || c.status === 'pending').forEach(renderCall);
      try {
        localStorage.setItem(HELLO_KEY, JSON.stringify({ history: (data.history || []).slice(-20), pcTheme: data.pcTheme || '',
          pcName: data.pcName || '', pcOs: data.pcOs || '', pcVersion: data.pcVersion || '', name: data.name, device: data.device }));
      } catch { /* storage full */ }
    } catch (err) {
      if (seq !== startSeq || !token) return;
      if (!messages.children.length) emptyState();
      setConn(false, 'Can\'t reach your PC');
      // Keep trying quietly; the moment the computer answers, you're connected
      retryTimer = setTimeout(() => { if (!document.hidden) start(); }, 6000);
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lastConn === false && token) start(); });

  // ---------- Chat follows your phone between computers ----------
  // The app knows every computer this phone uses. This computer copies their Violet chat over
  // (your own Tailscale account only) so the conversation carries on wherever you are.
  let chatPulled = false;
  function pullOtherChats() {
    if (chatPulled || !nativeBridge) return;
    chatPulled = true;
    native({ askComputers: true });   // app answers with window.__violetComputers([...urls])
  }
  window.__violetComputers = async (urls) => {
    const hosts = [...new Set((urls || []).map(u => { try { return new URL(u).host; } catch { return ''; } }))]
      .filter(h => h && h !== location.host);
    if (!hosts.length) return;
    try {
      const r = await (await api('/api/chat/import', { method: 'POST', json: { hosts }, timeout: 20000 })).json();
      if (!r || !r.added) return;
      if (!busy) {
        messages.innerHTML = '';
        for (const m of (r.history || []).slice(-20)) addMsg(m.role === 'user' ? 'user' : 'assistant', m.text);
        emptyState();
      }
      try {
        const c = JSON.parse(localStorage.getItem(HELLO_KEY) || '{}');
        c.history = (r.history || []).slice(-20);
        localStorage.setItem(HELLO_KEY, JSON.stringify(c));
      } catch { /* fine */ }
      const names = (r.from || []).map(f => f.name).join(' and ');
      const was = $('conn-text').textContent;
      $('conn-text').textContent = `Brought over ${r.added} message${r.added === 1 ? '' : 's'} from ${names || 'your other computer'}`;
      setTimeout(() => { if (lastConn) $('conn-text').textContent = was; }, 5000);
    } catch { /* other computer asleep or sharing off: try again next time */ }
  };

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // Opened from the PC's QR code (?pair=123456): pair by itself, then tidy the address bar.
  const autoCode = (new URLSearchParams(location.search).get('pair') || '').replace(/\D/g, '');
  if (autoCode) history.replaceState(null, '', location.pathname);
  if (autoCode.length === 6 && !token) {
    show('pair');
    $('pair-code').value = autoCode;
    $('pair-form').requestSubmit();
  } else if (token) start(); else { show('pair'); autoPair(); }
})();
