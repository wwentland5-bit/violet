// ============================================================
// Violet health check: tests everything on THIS computer and says,
// in plain words, what works, what doesn't, and how to fix it.
// Settings → General → Health check. "Copy report" makes a text
// version (no secrets) to paste to whoever helps you.
// ============================================================
const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');

const run = (cmd, args, timeout = 15000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() }));
});
const ago = (t) => { const h = (Date.now() - t) / 3600000; return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`; };
function newer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/**
 * deps: getSettings, version(), updaterState(), claudePath(), listLocalModels(settings),
 *       runTailscale(args), phonePort(), voiceStatus(), input, stats, fleetList(), wakeInfo(), systemPreferences
 */
async function runHealthCheck(d) {
  const s = d.getSettings();
  const results = [];
  const add = (group, name, status, detail, fix) => results.push({ group, name, status, detail, fix: fix || null });
  const step = async (fn) => { try { await fn(); } catch (err) { add('Other', 'A check crashed', 'warn', err.message); } };

  // ---------- Violet ----------
  await step(async () => {
    const u = d.updaterState() || {};
    const v = d.version();
    if (u.state === 'ready') add('Violet', 'App version', 'warn', `${v}: ${u.version || 'an update'} is downloaded and waiting.`, { id: 'install-update', label: 'Restart and update' });
    else if (u.state === 'downloading' || u.state === 'available') add('Violet', 'App version', 'ok', `${v}: downloading ${u.version || 'an update'}.`);
    else if (u.state === 'error') add('Violet', 'App version', 'warn', `${v}: the last update check failed (${String(u.message || '').slice(0, 100)}).`, { id: 'check-update', label: 'Check again' });
    else add('Violet', 'App version', 'ok', `${v} (${os.platform() === 'win32' ? 'Windows' : os.platform() === 'darwin' ? 'macOS' : 'Linux'})`);
    // Errors Violet wrote down while running (crashes it survived)
    const errs = (d.recentErrors ? d.recentErrors() : []).filter(e => Date.now() - e.at < 86400000);
    if (errs.length) add('Violet', 'Errors', errs.length > 3 ? 'warn' : 'ok', `${errs.length} problem${errs.length === 1 ? '' : 's'} in the last day (Violet kept running). Latest: ${errs[errs.length - 1].text.split('\n')[0].slice(0, 140)}`, { id: 'copy-errors', label: 'Copy errors' });
  });

  // ---------- Brain ----------
  await step(async () => {
    if (s.brain === 'local') {
      const r = await d.listLocalModels(s);
      const where = s.localRemote ? `${s.localRemote.name}'s shared AI` : 'this computer';
      if (!r.ok) add('Brain', 'Local model', 'fail', `${where}: ${r.error}`, { id: 'open-brain', label: 'Open Brain settings' });
      else if (!r.models.some(m => m.name === s.localModel)) add('Brain', 'Local model', 'warn', `"${s.localModel || 'none'}" isn't on ${where}. Found: ${r.models.map(m => m.name).slice(0, 4).join(', ') || 'no models'}.`, { id: 'open-brain', label: 'Pick a model' });
      else {
        const caps = d.modelCapabilities ? await d.modelCapabilities(s, s.localModel).catch(() => null) : null;
        const tools = s.localTools === false ? 'tools are off' : !caps ? 'with tools' : caps.includes('tools') ? 'with built-in tool calling' : 'tools through Violet\'s text fallback (this model has no built-in tool calling; qwen3 is better at tools)';
        add('Brain', 'Local model', 'ok', `${s.localModel} on ${where}, ${tools}${caps && caps.includes('vision') ? ', can see pictures' : ''}.`);
      }
    }
    const p = d.claudePath();
    const r = await run(p, ['--version'], 20000);
    if (r.ok) add('Brain', 'Claude', 'ok', `Claude Code ${r.out.split(/\s+/)[0] || ''} found.`.trim());
    else add('Brain', 'Claude', s.brain === 'local' && !s.localFallback ? 'warn' : 'fail',
      `Couldn't run Claude Code (${p}). ${/ENOENT|not found|recognized/i.test(r.err) ? 'It isn\'t installed or isn\'t on PATH.' : r.err.slice(0, 140)}`,
      { id: 'open-general', label: 'Set the Claude command' });
  });

  // ---------- Phone & Tailscale ----------
  await step(async () => {
    if (!s.phoneEnabled) { add('Phone', 'Phone link', 'skip', 'Off (Settings → Phone & calls).'); return; }
    add('Phone', 'Phone server', d.phonePort() ? 'ok' : 'fail', d.phonePort() ? `Running on this computer (port ${d.phonePort()}).` : 'Not running.', d.phonePort() ? null : { id: 'open-phone', label: 'Open Phone settings' });
    let st;
    try { st = JSON.parse(await d.runTailscale(['status', '--json'])); }
    catch (err) { add('Phone', 'Tailscale', 'fail', err.message.slice(0, 160), { id: 'open-phone', label: 'Tailscale setup' }); return; }
    if (st.BackendState !== 'Running') { add('Phone', 'Tailscale', 'fail', `Tailscale is ${st.BackendState || 'not running'}. Open it and sign in.`); return; }
    const host = String((st.Self && st.Self.DNSName) || '').replace(/\.$/, '');
    add('Phone', 'Tailscale', 'ok', `Signed in. This computer is ${host || 'unnamed'}.`);
    // Is the phone app address actually answering?
    try {
      const res = await fetch(`https://${host}/api/info`, { signal: AbortSignal.timeout(8000) });
      const j = await res.json();
      add('Phone', 'Phone app address', j.app === 'Violet' ? 'ok' : 'warn', j.app === 'Violet' ? `https://${host} answers.` : 'Something else answers at that address.');
    } catch (err) {
      add('Phone', 'Phone app address', 'fail', `https://${host} doesn't answer (Tailscale Serve may be off). ${err.message.slice(0, 80)}`, { id: 'phone-connect', label: 'Turn it on' });
    }
    add('Phone', 'Paired phones', (s.phoneDevices || []).length ? 'ok' : 'warn', (s.phoneDevices || []).length ? `${s.phoneDevices.length} paired.` : 'None yet. Scan the QR code in Settings → Phone & calls.');
  });

  // ---------- Voice ----------
  await step(async () => {
    const v = d.voiceStatus();
    add('Voice', 'Speech to text (Whisper)', v.whisper && v.models.length ? 'ok' : 'fail', v.whisper ? (v.models.length ? `Model: ${v.models[0].id}.` : 'Whisper is here but no speech model.') : 'Not installed.', v.whisper && v.models.length ? null : { id: 'open-voice', label: 'Voice setup' });
    add('Voice', 'Violet\'s voice', v.piper ? 'ok' : 'fail', v.piper ? `${v.voices.length} voice${v.voices.length === 1 ? '' : 's'}.` : 'No voice installed.', v.piper ? null : { id: 'open-voice', label: 'Voice setup' });
  });

  // ---------- Screen control ----------
  await step(async () => {
    if (process.platform === 'linux') {
      const { linuxProblem } = require('./linux-input');
      const p = linuxProblem();
      const x = await run('which', ['xdotool']);
      add('Control', 'Mouse and keyboard', !p && x.ok ? 'ok' : 'fail', p || (x.ok ? 'xdotool ready (X11).' : 'xdotool is missing: sudo apt install xdotool'));
    } else if (process.platform === 'darwin') {
      const trusted = d.systemPreferences.isTrustedAccessibilityClient(false);
      add('Control', 'Mouse and keyboard', trusted ? 'ok' : 'fail', trusted ? 'Accessibility permission is on.' : 'Needs Accessibility permission.', trusted ? null : { id: 'mac-accessibility', label: 'Open Accessibility settings' });
      const scr = d.systemPreferences.getMediaAccessStatus('screen');
      add('Control', 'Seeing the screen', scr === 'granted' ? 'ok' : 'fail', scr === 'granted' ? 'Screen Recording permission is on.' : 'Needs Screen Recording permission.', scr === 'granted' ? null : { id: 'mac-screen', label: 'Open Screen Recording settings' });
    } else {
      try { await Promise.race([d.input.start(), new Promise((_, r) => setTimeout(() => r(new Error('took too long')), 15000))]); add('Control', 'Mouse and keyboard', 'ok', 'The control helper started.'); }
      catch (err) { add('Control', 'Mouse and keyboard', 'fail', `The control helper didn't start: ${err.message.slice(0, 120)}`); }
    }
    const screens = require('electron').screen.getAllDisplays();
    add('Control', 'Screens', 'ok', screens.map((x, i) => `${i + 1}: ${x.size.width}×${x.size.height}${x.scaleFactor !== 1 ? ` at ${Math.round(x.scaleFactor * 100)}%` : ''}`).join(', '));
  });

  // ---------- Your computers ----------
  await step(async () => {
    const list = await d.fleetList();
    const mine = d.version();
    if (!list.length) { add('Computers', 'Other computers', 'skip', 'No other Violet computers found on Tailscale.'); return; }
    for (const c of list.slice(0, 8)) {
      if (!c.online) add('Computers', c.name, c.canWake ? 'warn' : 'warn', c.canWake ? 'Asleep (can be woken).' : 'Offline.');
      else if (c.version && newer(mine, c.version)) add('Computers', c.name, 'warn', `Online, but on Violet ${c.version} (this one has ${mine}). Restart Violet there to update.`);
      else add('Computers', c.name, 'ok', `Online · ${c.os} · Violet ${c.version || '?'}`);
    }
  });

  // ---------- Wake / power / disk / backup ----------
  await step(async () => {
    const w = d.wakeInfo();
    add('Power', 'Wake from phone', w.macs.length ? 'ok' : 'warn', w.macs.length ? `Ready to be woken (${w.macs.length} network card${w.macs.length === 1 ? '' : 's'}). Also needs Wake-on-LAN on in the BIOS.` : 'No wired/Wi-Fi network card found to wake.');
    const ab = d.adblock ? d.adblock() : null;
    if (ab && ab.on) add('Power', 'Ad block', ab.running ? (ab.paused ? 'warn' : 'ok') : 'fail',
      ab.running ? (ab.paused ? 'Paused for now.' : `Blocking for your devices on ${ab.listening.join(', ')}. ${ab.today.blocked} of ${ab.today.queries} lookups blocked today.`)
        : `Not running: ${ab.error || 'unknown problem'}`, ab.running ? null : { id: 'open-phone', label: 'Open ad block settings' });
    const pr = d.printer ? d.printer() : null;
    if (pr && pr.on) add('Power', '3D printer', pr.connected ? 'ok' : 'fail',
      pr.connected ? `${pr.name}: ${pr.stateText}${pr.printing ? ` ${pr.percent}%, ${pr.minutesLeft} min left` : ''}.` : `${pr.name} not connected: ${pr.error || 'trying…'}`, pr.connected ? null : { id: 'open-phone', label: 'Open printer settings' });
    const L = d.labs ? d.labs() : null;
    if (L) for (const [n, lvl, t] of L.health()) add('Tools', n, lvl, t);
    if (s.serverMode) add('Power', 'Server mode', 'ok', 'On: starts with the computer and stays awake. Make sure it signs in by itself.');
    const st = await d.stats.read();
    if (st.disk) add('Power', 'Free disk space', st.disk.freeGB < 10 ? 'fail' : st.disk.freeGB < 30 ? 'warn' : 'ok', `${Math.round(st.disk.freeGB)} GB free of ${Math.round(st.disk.totalGB)} GB.`);
    const b = s.lastBackup;
    if (!b || !b.at) add('Power', 'Backup', 'warn', 'No backup yet.', { id: 'backup-now', label: 'Back up now' });
    else add('Power', 'Backup', Date.now() - b.at > 10 * 86400000 ? 'warn' : 'ok', `Last backup ${ago(b.at)}${b.locked ? ', locked' : ''}.`, Date.now() - b.at > 10 * 86400000 ? { id: 'backup-now', label: 'Back up now' } : null);
  });

  const count = (k) => results.filter(r => r.status === k).length;
  return { at: Date.now(), results, summary: { ok: count('ok'), warn: count('warn'), fail: count('fail') } };
}

/** Plain-text report (no secrets, no addresses beyond the Tailscale name). */
function reportText(r, version) {
  const icon = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
  const lines = [`Violet health check · ${new Date(r.at).toLocaleString()} · Violet ${version} · ${os.platform()} ${os.release()}`,
    `${r.summary.ok} OK, ${r.summary.warn} warnings, ${r.summary.fail} problems`, ''];
  let g = '';
  for (const x of r.results) {
    if (x.group !== g) { g = x.group; lines.push(`[${g}]`); }
    lines.push(`${icon[x.status]} ${x.name}: ${x.detail}`);
  }
  return lines.join('\n');
}

module.exports = { runHealthCheck, reportText };
