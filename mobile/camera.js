// ============================================================
// Violet phone app — Live camera (like Gemini Live)
// Point your phone at something and talk. Each time you ask, Violet gets a
// picture of what the camera sees right then, and answers out loud.
//
// How it fits together:
//  - the camera runs here in the page (getUserMedia)
//  - VioletApp.frameProvider hands the current frame to send() in app.js,
//    which posts it to the computer with your words
//  - the mic button is Talk mode, so it's a hands-free back-and-forth
// ============================================================
(function () {
  const $ = (id) => document.getElementById(id);
  const app = window.VioletApp;
  if (!app || !$('cam')) return;

  const video = $('cam-video');
  let stream = null, facing = 'environment', torchOn = false, startedTalk = false, lastFrameAt = 0;

  // ---------- frames ----------
  /** The current view as a JPEG, longest side 1280 px (sharp enough to read labels, quick to send) */
  function frame() {
    if (!stream || !video.videoWidth) return null;
    const max = 1280, s = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(video.videoWidth * s); c.height = Math.round(video.videoHeight * s);
    const g = c.getContext('2d');
    if (facing === 'user') { g.translate(c.width, 0); g.scale(-1, 1); }   // selfie view: send it the way you see it
    g.drawImage(video, 0, 0, c.width, c.height);
    lastFrameAt = Date.now();
    flash();
    return c.toDataURL('image/jpeg', 0.72);
  }
  function flash() {
    const f = $('cam-flash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
    app.native({ haptic: 'light' });
  }

  // ---------- camera ----------
  async function startCamera() {
    stopCamera();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (err) {
      say(err && err.name === 'NotAllowedError'
        ? 'Violet isn\'t allowed to use the camera. Turn it on in your phone\'s Settings → Violet → Camera.'
        : 'Couldn\'t start the camera: ' + (err && err.message || 'unknown problem'));
      return false;
    }
    video.srcObject = stream;
    video.classList.toggle('mirror', facing === 'user');
    try { await video.play(); } catch { }
    setupExtras();
    return true;
  }
  function stopCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; torchOn = false;
    video.srcObject = null;
  }
  /** Flashlight and zoom, when the phone's camera offers them */
  function setupExtras() {
    const track = stream && stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    $('cam-torch').hidden = !caps.torch;
    $('cam-torch').setAttribute('aria-pressed', 'false');
    const z = $('cam-zoom');
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, caps.zoom.min * 8); z.step = caps.zoom.step || 0.1;
      z.value = (track.getSettings && track.getSettings().zoom) || caps.zoom.min;
      $('cam-zoom-wrap').hidden = false;
    } else $('cam-zoom-wrap').hidden = true;
  }

  // ---------- open / close ----------
  async function open() {
    $('cam').hidden = false;
    document.body.classList.add('cam-open');
    app.frameProvider = frame;
    say('Point at something and talk. Violet sees what you see.');
    $('cam-you').textContent = '';
    if (!(await startCamera())) return;
    // Start the hands-free conversation right away (like Gemini Live)
    const st = app.liveState();
    if (!st.talkMode) { startedTalk = true; app.toggleTalk(); }
    paintState();
  }
  function close() {
    app.frameProvider = null;
    stopCamera();
    if (startedTalk) { app.endTalk(); startedTalk = false; }
    $('cam').hidden = true;
    $('cam-form').hidden = true;
    document.body.classList.remove('cam-open');
  }

  // ---------- captions ----------
  function say(t) { $('cam-answer').textContent = t; }
  app.onReply((ev) => {
    if ($('cam').hidden) return;
    if (ev.type === 'user') { $('cam-you').textContent = '“' + ev.text + '”'; say('Looking…'); }
    else if (ev.type === 'delta') { const t = ev.text || ''; say(t.length > 320 ? '…' + t.slice(-320) : t); }
    else if (ev.type === 'done') { if (ev.error) say(ev.error); else if (ev.text) { const t = ev.text; say(t.length > 320 ? '…' + t.slice(-320) : t); } }
  });
  // Mic button / Live badge follow Talk mode: listening, thinking, speaking
  let raf = 0;
  function paintState() {
    cancelAnimationFrame(raf);
    const loop = () => {
      if ($('cam').hidden) return;
      const st = app.liveState();
      const mic = $('cam-mic');
      mic.classList.toggle('listening', st.state === 'listening');
      mic.classList.toggle('thinking', st.state === 'thinking');
      mic.style.setProperty('--lvl', String(Math.min(1, (st.level || 0) * 6)));
      $('cam-live-text').textContent = st.state === 'listening' ? 'Listening' : st.state === 'thinking' ? 'Looking' : st.state === 'speaking' ? 'Talking' : st.talkMode ? 'Live' : 'Paused';
      $('cam-live').classList.toggle('paused', !st.talkMode);
      raf = requestAnimationFrame(loop);
    };
    loop();
  }

  // ---------- buttons ----------
  $('btn-cam').addEventListener('click', open);
  $('cam-close').addEventListener('click', close);
  $('cam-flip').addEventListener('click', async () => { facing = facing === 'environment' ? 'user' : 'environment'; await startCamera(); });
  $('cam-torch').addEventListener('click', async () => {
    const track = stream && stream.getVideoTracks()[0]; if (!track) return;
    torchOn = !torchOn;
    try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch { torchOn = false; }
    $('cam-torch').setAttribute('aria-pressed', String(torchOn));
  });
  $('cam-zoom').addEventListener('input', async (e) => {
    const track = stream && stream.getVideoTracks()[0]; if (!track) return;
    try { await track.applyConstraints({ advanced: [{ zoom: Number(e.target.value) }] }); } catch { }
  });
  $('cam-mic').addEventListener('click', () => {
    const st = app.liveState();
    if (!st.talkMode) startedTalk = true;
    app.toggleTalk();
  });
  $('cam-what').addEventListener('click', () => {
    if (app.isBusy()) return;
    app.sendText('What am I looking at? Tell me what you notice.');
  });
  // Card scanner: identify the card, estimate its value, add it to the collection
  $('cam-card').addEventListener('click', () => {
    if (app.isBusy()) return;
    say('Hold the card flat, fill the frame, no glare…');
    setTimeout(() => app.sendText('Scan this card: what is it, what is it worth ungraded, and is it worth grading?', { mode: 'card' }), 600);
  });
  // Ask on PC: this frame goes to the desktop chat (handy for wiring, screens, parts)
  if ($('cam-pc')) $('cam-pc').addEventListener('click', async () => {
    const img = frame(); if (!img) return;
    const q = prompt('Question for Violet on your PC (or leave empty to just attach it there):', '');
    if (q === null) return;
    try {
      const res = await app.api('/api/x/pcchat', { method: 'POST', json: { text: q.trim(), image: img, send: !!q.trim() } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'The computer said no.');
      say(q.trim() ? 'Sent to your PC. The answer shows up there.' : 'It\'s in the chat box on your PC.');
      app.native({ haptic: 'success' });
    } catch (e) { say('Couldn\'t send to your PC: ' + e.message); }
  });
  // Sell helper: identify it, look up recent SOLD prices, write the listing
  if ($('cam-sell')) $('cam-sell').addEventListener('click', () => {
    if (app.isBusy()) return;
    say('Show the whole item, then the model label if it has one…');
    setTimeout(() => app.sendText('Help me sell this: what is it, what does it actually sell for used, and write the listing.', { mode: 'sell' }), 600);
  });
  app.onReply((ev) => { if (ev.type === 'card' && !$('cam').hidden) $('cam-you').textContent = `✓ ${ev.card.updated ? 'Updated' : 'Added'}: ${[ev.card.year, ev.card.set, ev.card.player].filter(Boolean).join(' ')} (${ev.card.count} in collection)`; });
  $('cam-type').addEventListener('click', () => { $('cam-form').hidden = !$('cam-form').hidden; if (!$('cam-form').hidden) $('cam-input').focus(); });
  $('cam-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('cam-input').value.trim();
    if (!t || app.isBusy()) return;
    $('cam-input').value = ''; $('cam-form').hidden = true;
    app.sendText(t);
  });
  // Pinch to zoom on the picture, when zoom is available
  let pinch = null;
  video.addEventListener('touchstart', (e) => { if (e.touches.length === 2 && !$('cam-zoom-wrap').hidden) pinch = { d: dist(e), z: Number($('cam-zoom').value) }; }, { passive: true });
  video.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    const z = $('cam-zoom'), v = Math.max(Number(z.min), Math.min(Number(z.max), pinch.z * dist(e) / pinch.d));
    z.value = v; z.dispatchEvent(new Event('input'));
  }, { passive: true });
  video.addEventListener('touchend', () => { pinch = null; });
  function dist(e) { const [a, b] = e.touches; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); }
  // Camera off while the app is in the background (saves battery, iOS stops it anyway)
  document.addEventListener('visibilitychange', () => {
    if ($('cam').hidden) return;
    if (document.hidden) stopCamera(); else startCamera();
  });
  // Escape key / Android back closes it
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('cam').hidden) close(); });

  window.VioletCamera = { open, close, isOpen: () => !$('cam').hidden };
})();
