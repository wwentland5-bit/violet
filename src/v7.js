// ============================================================
// Violet v7 (renderer): phone app settings + phone call cards
// Loaded after renderer.js / v2-v6.js (uses $, toast, settings,
// saveSettings, messagesEl).
// ============================================================
(function () {
  // ---------- Settings → Phone & calls ----------
  const FIELDS = [
    ['set-caller-name', 'callerName'], ['set-contacts', 'contacts'], ['set-twilio-sid', 'twilioSid'],
    ['set-twilio-token', 'twilioToken'], ['set-twilio-from', 'twilioFrom'], ['set-calls-url', 'callsPublicUrl'],
    ['set-sip-user', 'sipUser'], ['set-sip-password', 'sipPassword'], ['set-sip-callto', 'sipCallTo']
  ];

  function fillPhoneSettings() {
    if (!settings) return;
    $('set-phone-enabled').checked = !!settings.phoneEnabled;
    $('set-calls-enabled').checked = !!settings.callsEnabled;
    $('set-sip-enabled').checked = !!settings.sipEnabled;
    $('set-phone-screen').value = settings.phoneScreen || 'off';
    $('set-server-mode').checked = !!settings.serverMode;
    if ($('set-phone-autopair')) $('set-phone-autopair').checked = settings.phoneAutoPair !== false;
    if ($('set-chat-share')) $('set-chat-share').checked = settings.chatShare !== false;
    if ($('set-phone-docker')) $('set-phone-docker').checked = !!settings.phoneDocker;
    if ($('set-fleet-allow')) $('set-fleet-allow').checked = settings.fleetAllow !== false;
    if ($('set-backupauto')) $('set-backupauto').checked = settings.backupAuto !== false;
    if ($('set-backupinstallers')) $('set-backupinstallers').checked = !!settings.backupInstallers;
    window.violet.callMe.status().then(showCallMe).catch(() => {});
    for (const [id, key] of FIELDS) { const el = $(id); if (el && document.activeElement !== el) el.value = settings[key] || ''; }
    refreshPhoneStatus();
  }

  async function refreshPhoneStatus() {
    const st = await window.violet.phone.status();
    const msg = !st.enabled ? 'Off.' : st.running
      ? `On. Listening on this PC only (port ${st.port}); Tailscale carries it to your phone.`
      : 'Starting… (if this stays, another app may be using the port)';
    $('phone-status').textContent = msg;
    const box = $('phone-devices');
    box.innerHTML = '';
    for (const d of st.devices) {
      const row = document.createElement('div');
      row.className = 'phone-device';
      const name = document.createElement('span');
      name.textContent = `${d.name}, last used ${d.lastSeen ? new Date(d.lastSeen).toLocaleString() : 'never'}`;
      const rm = document.createElement('button');
      rm.className = 'btn ghost small';
      rm.textContent = 'Remove';
      rm.addEventListener('click', async () => { await window.violet.phone.removeDevice(d.id); refreshPhoneStatus(); toast(`${d.name} removed. It can't reach Violet anymore.`); });
      row.append(name, rm);
      box.append(row);
    }
    showPairCode(st.pairing);
  }

  const CALL_WORDS = { idle: '', connecting: 'Connecting to Linphone…', ringing: 'Ringing your phone…', talking: 'On the call with you.', ended: 'Call ended.' };
  function showCallMe(st, e) {
    if (!st) return;
    const out = $('callme-status');
    if (e && e.type === 'call-ended') out.textContent = e.error ? e.error : 'Call ended.';
    else if (st.active) out.textContent = CALL_WORDS[st.state] || '';
    else if (!out.textContent || out.textContent.startsWith('Calling')) out.textContent = st.configured ? 'Ready.' : 'Fill in the three boxes above.';
    $('btn-callme-hangup').hidden = !st.active;
  }

  let pairTimer = null;
  function showPairCode(p) {
    const el = $('phone-pair-code');
    clearInterval(pairTimer);
    if (!p) { el.hidden = true; return; }
    el.hidden = false;
    const tick = () => {
      const left = Math.max(0, Math.round((p.expires - Date.now()) / 1000));
      if (!left) { el.hidden = true; clearInterval(pairTimer); return; }
      el.innerHTML = '';
      const code = document.createElement('b');
      code.textContent = `${p.code.slice(0, 3)} ${p.code.slice(3)}`;
      const note = document.createElement('span');
      note.textContent = `Type this on your phone. Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`;
      el.append(code, note);
    };
    tick();
    pairTimer = setInterval(tick, 1000);
  }

  function setupPhoneSettings() {
    $('set-phone-enabled').addEventListener('change', async (e) => {
      await saveSettings({ phoneEnabled: e.target.checked });
      setTimeout(refreshPhoneStatus, 400);
    });
    $('set-calls-enabled').addEventListener('change', (e) => saveSettings({ callsEnabled: e.target.checked }));
    for (const [id, key] of FIELDS) {
      $(id).addEventListener('change', (e) => saveSettings({ [key]: e.target.value.trim().slice(0, key === 'contacts' ? 4000 : 200) }));
    }
    $('btn-phone-pair').addEventListener('click', async () => {
      if (!settings.phoneEnabled) { toast('Turn on "Let my phone talk to Violet" first.'); return; }
      showPairCode((await window.violet.phone.pair()).pairing);
    });
    // ---- One-scan connect for the iPhone app ----
    let qrTimer = null;
    $('btn-phone-qr').addEventListener('click', async () => {
      if (!settings.phoneEnabled) { await saveSettings({ phoneEnabled: true }); $('set-phone-enabled').checked = true; await new Promise(r => setTimeout(r, 500)); }
      const btn = $('btn-phone-qr');
      btn.disabled = true; btn.textContent = 'Checking Tailscale…';
      let info;
      try { info = await window.violet.phone.connectInfo(); } finally { btn.disabled = false; btn.textContent = 'Connect iPhone app'; }
      const err = $('phone-qr-error');
      err.hidden = !info.error; err.textContent = info.error || '';
      if (info.host && !info.pairing && !info.error) { err.hidden = false; err.textContent = 'The phone connection is still starting. Click again in a second.'; }
      if (!info.host || !info.pairing) { $('phone-qr').hidden = true; return; }
      const link = `violet://connect?host=${encodeURIComponent(info.host)}&code=${info.pairing.code}`;
      $('phone-qr-img').innerHTML = window.VioletQR.svg(link, { size: 200 });
      $('phone-qr-host').textContent = info.host;
      $('phone-qr').hidden = false;
      $('phone-pair-code').hidden = true;
      clearInterval(qrTimer);
      const tick = () => {
        const left = Math.max(0, Math.round((info.pairing.expires - Date.now()) / 1000));
        if (!left) { $('phone-qr').hidden = true; clearInterval(qrTimer); return; }
        $('phone-qr-left').textContent = `Works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      };
      tick();
      qrTimer = setInterval(tick, 1000);
      setTimeout(refreshPhoneStatus, 400);
    });
    $('btn-phone-newchat').addEventListener('click', async () => { await window.violet.phone.newChat(); toast('Your phone starts a fresh conversation next time.'); });
    $('set-phone-docker').addEventListener('change', async (e) => {
      await saveSettings({ phoneDocker: e.target.checked });
      toast(e.target.checked ? 'Your phone can now manage Docker containers here (after Face ID).' : 'Your phone can only look at containers now.');
    });
    $('set-chat-share').addEventListener('change', async (e) => {
      await saveSettings({ chatShare: e.target.checked });
      toast(e.target.checked ? 'Your phone\'s Violet chat now follows you between your computers.' : 'This computer keeps its phone chat to itself.');
    });
    $('set-phone-autopair').addEventListener('change', async (e) => {
      await saveSettings({ phoneAutoPair: e.target.checked });
      toast(e.target.checked ? 'Phones on your Tailscale account connect without a code.' : 'Phones need the 6-digit code again.');
    });
    // ---- Backup of everything on GitHub ----
    const bkAgo = (t) => {
      const m = Math.round((Date.now() - t) / 60000);
      return m < 2 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
    };
    async function bkRefresh() {
      const i = await window.violet.backup.info();
      $('bk-where').textContent = `Folder: ${i.dir}`;
      const last = i.last;
      const ok = last && last.at;
      $('bk-dot').className = 'upd-dot ' + (i.running ? 'busy' : last && last.error && (!ok || last.failedAt > last.at) ? 'err' : ok ? 'ok' : '');
      if (!i.running) {
        $('bk-msg').textContent = last && last.error && (!ok || last.failedAt > last.at) ? `Last try failed: ${last.error}`
          : ok ? `Last backup ${bkAgo(last.at)} · ${last.message}` : 'No backup yet';
      }
      $('btn-bk-run').disabled = !!i.running;
    }
    $('set-backupauto').addEventListener('change', (e) => saveSettings({ backupAuto: e.target.checked }));
    $('set-backupinstallers').addEventListener('change', (e) => saveSettings({ backupInstallers: e.target.checked }));
    $('btn-bk-run').addEventListener('click', async () => {
      $('btn-bk-run').disabled = true;
      const r = await window.violet.backup.run();
      if (r.ok) toast(`Backed up: ${r.message}`); else toast('Backup failed: ' + r.error, 7000);
      bkRefresh();
    });
    $('btn-bk-open').addEventListener('click', () => window.violet.backup.open());
    $('btn-bk-folder').addEventListener('click', async () => { if (await window.violet.backup.chooseFolder()) bkRefresh(); });
    window.violet.backup.onProgress((st) => {
      $('bk-bar').hidden = !st.running;
      if (st.pct != null) $('bk-bar-fill').style.width = st.pct + '%';
      $('bk-msg').textContent = st.text || '';
      if (st.running) { $('bk-dot').className = 'upd-dot busy'; $('btn-bk-run').disabled = true; }
      else bkRefresh();
    });
    bkRefresh();

    // ---- Backup passcode ----
    // dialog({ title, text, code?, ask? }) → typed text (ask) / true (ok) / null (cancel)
    function bkDialog({ title, text, code = '', ask = false, okLabel = 'OK' }) {
      return new Promise((resolve) => {
        $('bk-m-title').textContent = title;
        $('bk-m-text').textContent = text;
        $('bk-m-code').hidden = !code; $('bk-m-code').textContent = code;
        $('bk-m-copy').hidden = !code;
        $('bk-m-input').hidden = !ask; $('bk-m-input').value = '';
        $('bk-m-err').textContent = '';
        $('bk-m-ok').textContent = okLabel;
        $('bk-m-cancel').hidden = !!code;   // a new passcode must be acknowledged
        $('bk-modal').hidden = false;
        (ask ? $('bk-m-input') : $('bk-m-ok')).focus();
        const done = (v) => { $('bk-modal').hidden = true; cleanup(); resolve(v); };
        const ok = () => done(ask ? $('bk-m-input').value : true);
        const cancel = () => done(null);
        const copy = async () => { try { await navigator.clipboard.writeText(code); toast('Copied. Paste it into your password manager.'); } catch { } };
        const key = (e) => { if (e.key === 'Enter') ok(); if (e.key === 'Escape' && !code) cancel(); };
        $('bk-m-ok').addEventListener('click', ok); $('bk-m-cancel').addEventListener('click', cancel);
        $('bk-m-copy').addEventListener('click', copy); document.addEventListener('keydown', key);
        function cleanup() {
          $('bk-m-ok').removeEventListener('click', ok); $('bk-m-cancel').removeEventListener('click', cancel);
          $('bk-m-copy').removeEventListener('click', copy); document.removeEventListener('keydown', key);
        }
      });
    }
    async function bkLockRefresh() {
      const i = await window.violet.backup.info();
      $('bk-lock-state').textContent = i.locked
        ? `🔒 New backups are locked with your passcode${i.osProtected ? '' : ' (this computer has no keyring, so the passcode is saved without OS protection)'}.`
        : 'Backups are not locked. Anyone who opens this computer\'s Documents folder can read them.';
      $('btn-bk-lock').hidden = i.locked; $('btn-bk-newcode').hidden = !i.locked; $('btn-bk-unlockoff').hidden = !i.locked;
    }
    async function showNewCode(code) {
      await bkDialog({ title: 'Your backup passcode', code, okLabel: 'I saved it',
        text: 'Save this somewhere safe now, like a password manager or written on paper. Violet shows it only this once. Without it, locked backups can\'t be opened, not even by me.' });
      bkLockRefresh();
    }
    $('btn-bk-lock').addEventListener('click', async () => {
      const r = await window.violet.backup.newPasscode('');
      if (r.ok) showNewCode(r.code); else toast(r.error, 6000);
    });
    $('btn-bk-newcode').addEventListener('click', async () => {
      const cur = await bkDialog({ title: 'New passcode', ask: true, okLabel: 'Make a new one',
        text: 'Type your current passcode. Backups you already made keep the OLD passcode; new backups use the new one.' });
      if (cur == null) return;
      const r = await window.violet.backup.newPasscode(cur);
      if (r.ok) showNewCode(r.code); else toast(r.error, 6000);
    });
    $('btn-bk-unlockoff').addEventListener('click', async () => {
      const cur = await bkDialog({ title: 'Stop locking backups?', ask: true, okLabel: 'Stop locking',
        text: 'Type your passcode. New backups will be normal folders. Locked backups you already made still need the passcode.' });
      if (cur == null) return;
      const r = await window.violet.backup.lockOff(cur);
      toast(r.ok ? 'New backups won\'t be locked.' : r.error, 5000);
      bkLockRefresh();
    });
    $('btn-bk-unlock').addEventListener('click', async () => {
      const file = await window.violet.backup.pickLocked();
      if (!file) return;
      const code = await bkDialog({ title: 'Unlock backup', ask: true, okLabel: 'Unlock',
        text: 'Type the passcode for this backup. It opens into a new folder next to it.' });
      if (code == null) return;
      toast('Unlocking…');
      const r = await window.violet.backup.unlock(file, code);
      toast(r.ok ? 'Unlocked. The folder is open.' : r.error, 6000);
    });
    bkLockRefresh();

    $('set-fleet-allow').addEventListener('change', async (e) => {
      await saveSettings({ fleetAllow: e.target.checked });
      toast(e.target.checked ? 'Your other computers can control this one again.' : 'Your other computers can no longer control this one.');
    });
    // ---- Server PC mode ----
    $('set-server-mode').addEventListener('change', async (e) => {
      await saveSettings({ serverMode: e.target.checked });
      toast(e.target.checked ? 'Server mode on: Violet will start with this computer and stay ready for your phone.' : 'Server mode off.', 5000);
    });

    // ---- Phone sees / controls this PC ----
    $('set-phone-screen').addEventListener('change', async (e) => {
      await saveSettings({ phoneScreen: e.target.value });
      if (e.target.value === 'control') toast('Your phone can now see and control this PC.');
    });
    window.violet.settings.onChanged((s) => {
      if (s && $('set-phone-screen')) $('set-phone-screen').value = s.phoneScreen || 'off';
      if (s && $('set-server-mode')) $('set-server-mode').checked = !!s.serverMode;
    });

    // ---- Violet calls you (Linphone) ----
    $('set-sip-enabled').addEventListener('change', (e) => saveSettings({ sipEnabled: e.target.checked }));
    $('btn-callme-now').addEventListener('click', async () => {
      if (!settings.sipEnabled) { toast('Turn on "Let Violet call my phone" first.'); return; }
      $('callme-status').textContent = 'Calling your phone…';
      const r = await window.violet.callMe.now();
      if (!r.ok) $('callme-status').textContent = r.error;
    });
    $('btn-callme-hangup').addEventListener('click', () => window.violet.callMe.hangup());
    window.violet.callMe.onEvent((e) => {
      if (e.error && !e.status) { toast(e.error, 6000); return; }
      showCallMe(e.status, e);
      if (e.type === 'call-ended' && e.error) toast(`Violet couldn't call you: ${e.error}`, 7000);
    });
    $('btn-calls-test').addEventListener('click', async () => {
      const out = $('calls-test-result');
      out.textContent = 'Checking…';
      const r = await window.violet.calls.test();
      if (!r.ok) { out.textContent = r.error; return; }
      const bits = [`Twilio account "${r.account}" is ${r.status}${r.trial ? ' (trial: you can only call numbers you verified)' : ''}.`];
      bits.push(r.numberOk ? 'Your number is on the account.' : 'That Twilio number isn\'t on this account. Check "Twilio number".');
      bits.push(r.serverRunning ? 'Call server is running.' : 'Turn on "Let Violet make phone calls for me".');
      out.textContent = bits.join(' ');
    });
    // Copy buttons for setup commands
    document.querySelectorAll('.setup-steps code.copy').forEach((c) => {
      c.title = 'Click to copy';
      c.addEventListener('click', () => { navigator.clipboard.writeText(c.textContent); toast('Copied'); });
    });
    window.violet.phone.onEvent((e) => {
      if (e.type === 'paired') toast(`${e.name} is paired. You can talk to Violet from it now.`, 5000);
      if (e.type === 'error') toast(e.text, 6000);
      if (e.type === 'local-share' && Date.now() - (window.__lsToast || 0) > 600000) { window.__lsToast = Date.now(); toast('Another of your computers is using this computer\'s local AI.', 5000); }
      if (e.type === 'fleet') toast(`${e.from} asked this computer to ${e.action === 'ask' ? 'answer a question' : e.action}.`, 6000);
      refreshPhoneStatus();
    });
    // Refresh whenever the tab opens
    document.querySelector('.tab[data-tab="phone"]').addEventListener('click', fillPhoneSettings);
  }

  // ---------- Call cards in chat ----------
  const STATUS = {
    pending: 'Waiting for you', dialing: 'Dialing…', ringing: 'Ringing…', 'in-progress': 'On the call',
    ended: 'Call ended', voicemail: 'Went to voicemail', busy: 'Line busy', 'no-answer': 'No answer',
    failed: 'Couldn\'t call', cancelled: 'Cancelled', blocked: 'Not allowed'
  };
  const LIVE = ['dialing', 'ringing', 'in-progress'];
  const cards = new Map();

  function renderCall(c) {
    let el = cards.get(c.id);
    if (!el) {
      if (!c.created || Date.now() - c.created > 6 * 3600 * 1000) return; // only fresh cards appear in chat
      el = document.createElement('div');
      el.className = 'call-card';
      cards.set(c.id, el);
      messagesEl.append(el);
    }
    el.innerHTML = '';
    el.classList.toggle('live', LIVE.includes(c.status));
    const head = document.createElement('div');
    head.className = 'call-head';
    head.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg>';
    const title = document.createElement('b');
    title.textContent = `Call ${c.name}${c.to ? ` · ${c.to}` : ''}`;
    const st = document.createElement('span');
    st.className = 'call-status' + (LIVE.includes(c.status) ? ' live' : ['failed', 'blocked', 'busy', 'no-answer'].includes(c.status) ? ' bad' : '');
    st.textContent = STATUS[c.status] || c.status;
    head.append(title, st);
    el.append(head);
    const p = (cls, text) => { const x = document.createElement('p'); x.className = cls; x.textContent = text; el.append(x); };
    if (c.status === 'pending' && c.purpose) p('call-purpose', `Violet will say it's an AI calling for you, then: "${c.purpose}"`);
    if (c.error) p('call-note', c.error);
    if (c.transcript && c.transcript.length && c.status !== 'pending') {
      const t = document.createElement('div');
      t.className = 'call-transcript';
      for (const line of c.transcript.slice(-14)) {
        const d = document.createElement('div');
        d.className = line.who === 'violet' ? 'violet' : 'them';
        d.textContent = `${line.who === 'violet' ? 'Violet' : c.name}: ${line.text}`;
        t.append(d);
      }
      el.append(t);
      t.scrollTop = t.scrollHeight;
    }
    if (c.summary) p('call-summary', c.summary);
    const row = document.createElement('div');
    row.className = 'call-actions';
    const btn = (label, cls, action) => {
      const b = document.createElement('button');
      b.className = `btn small ${cls}`;
      b.textContent = label;
      b.addEventListener('click', async () => {
        b.disabled = true;
        const r = await window.violet.calls.action(c.id, action);
        if (!r.ok) { toast(r.error, 6000); b.disabled = false; }
      });
      row.append(b);
    };
    if (c.status === 'pending') { btn('Call', 'call-go', 'confirm'); btn('Cancel', 'ghost', 'cancel'); }
    else if (LIVE.includes(c.status)) btn('Hang up', 'call-stop', 'hangup');
    if (row.children.length) el.append(row);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  window.violet.chat.onEvent((e) => { if (e && e.type === 'calls' && Array.isArray(e.calls)) e.calls.forEach(renderCall); });
  window.violet.calls.onEvent((e) => {
    if (e && (e.type === 'call' || e.type === 'call-done') && e.call) {
      if (cards.has(e.call.id)) renderCall(e.call);
      if (e.type === 'call-done' && e.call.summary) toast(`Call with ${e.call.name}: ${e.call.summary}`, 8000);
    }
  });

  // ---------- HUD readouts (themes with "hud": true) ----------
  let phoneState = 'Off';
  async function refreshPhoneLink() {
    try {
      const st = await window.violet.phone.status();
      phoneState = !st.enabled ? 'Off' : !st.running ? 'Starting' : st.devices.length ? `${st.devices.length} paired` : 'Ready';
    } catch { phoneState = 'Off'; }
  }
  const MIC = { idle: 'Standby', listening: 'Listening', transcribing: 'Processing', thinking: 'Thinking', speaking: 'Speaking' };
  function hudTick() {
    if (!document.body.classList.contains('hud') || !window.dashActive) return;
    const now = new Date();
    $('hud-time').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const st = $('dash-orb').dataset.state || 'idle';
    $('hud-mic').textContent = MIC[st] || 'Standby';
    $('hud-mic').classList.toggle('warn', st === 'listening');
    const n = document.querySelectorAll('#dash-grid .widget-card').length;
    $('hud-board').textContent = `${n} widget${n === 1 ? '' : 's'}`;
    $('hud-phone').textContent = phoneState;
  }
  setInterval(hudTick, 1000);
  setInterval(refreshPhoneLink, 30000);
  refreshPhoneLink();

  let ready = false;
  window.setupV7 = function () {
    if (ready) return;
    ready = true;
    setupPhoneSettings();
    fillPhoneSettings();
  };
})();
