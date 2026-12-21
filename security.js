// ============================================================
// Violet Security
//
// Violet does NOT have its own virus engine (a homemade one would miss
// most real malware). It drives the real engine on each system and adds
// its own watchers on top:
//   Windows: Microsoft Defender (status, quick/full scans, file scans,
//            threat history, definition updates) via PowerShell + MpCmdRun
//   Mac/Linux: ClamAV (clamscan) when it's installed
// Violet's own layers:
//   - New downloads get checked: engine scan, disguise tricks
//     (invoice.pdf.exe, hidden right-to-left names), unsigned programs,
//     optional VirusTotal hash lookup (only the fingerprint is sent, never the file)
//   - Startup watcher: alerts when a new program sets itself to start with
//     the computer (Run keys, Startup folders, LaunchAgents, autostart)
//   - Protection watcher: alerts if real-time protection turns off or
//     definitions get old
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { execFile } = require('child_process');

const WIN = process.platform === 'win32';
const run = (cmd, args, timeout = 60000) => new Promise((res) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, out, errOut) => res({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(out || ''), err: String(errOut || ''), killed: !!(err && err.killed) })));
const ps = (script, timeout) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], timeout);
const NEVER = 4294967295;   // Defender's "never" for ages in days

// File types that can run code (worth checking when they land in Downloads)
const RISKY = new Set(['.exe', '.msi', '.msix', '.appx', '.bat', '.cmd', '.com', '.scr', '.pif', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.hta', '.jar', '.dll', '.lnk', '.reg',
  '.zip', '.rar', '.7z', '.iso', '.img', '.vhd', '.dmg', '.pkg', '.app', '.sh', '.command', '.deb', '.rpm', '.appimage', '.docm', '.xlsm', '.pptm', '.one']);
const EXEC = new Set(['.exe', '.msi', '.scr', '.com', '.pif', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.hta', '.jar', '.lnk', '.dmg', '.pkg', '.sh', '.command', '.appimage']);

/** Tricks malware uses to look harmless */
function disguise(name) {
  const issues = [];
  if (/[\u202E\u202D\u200E\u200F]/.test(name)) issues.push('The name hides its real ending with an invisible "right-to-left" character, a classic malware trick.');
  const m = /\.(pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|mp3|mp4|txt|zip)\s*\.(exe|scr|com|pif|bat|cmd|js|vbs|hta|lnk|msi)$/i.exec(name);
  if (m) issues.push(`It pretends to be a .${m[1].toLowerCase()} but is actually a .${m[2].toLowerCase()} program.`);
  if (/\s{6,}\.\w+$/.test(name)) issues.push('Lots of spaces hide the real file type at the end of the name.');
  return issues;
}
function sha256(file) { return new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); }); }

class Security {
  /** opts: file, getSettings(), getSecret(name) → string, notify(title, message, level), onChange(), downloadsDir */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { startup: null, events: [], checked: [], lastStatus: null, lastScan: null, scanning: null, alerted: {} };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    this.data.scanning = null;
    this.pending = new Map();
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ ...this.data, events: this.data.events.slice(-200), checked: this.data.checked.slice(-200) })); } catch { } }
  cfg() { const s = this.getSettings(); return { on: s.securityOn !== false, downloads: s.secDownloads !== false, startup: s.secStartup !== false, vt: !!s.secVirusTotal }; }
  change() { if (this.onChange) this.onChange(); }
  event(kind, title, text, level = 'info', extra = {}) {
    const e = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), at: Date.now(), kind, title, text, level, ...extra };
    this.data.events.push(e); this.save(); this.change();
    if (level !== 'info' && this.notify) this.notify(title, text, level);
    return e;
  }

  start() {
    if (!this.cfg().on) return;
    setTimeout(() => { this.status().catch(() => { }); this.checkStartup(true).catch(() => { }); }, 40000);
    this.t1 = setInterval(() => this.status().catch(() => { }), 30 * 60000);
    this.t2 = setInterval(() => this.checkStartup().catch(() => { }), 5 * 60000);
    this.watchDownloads();
  }
  stop() { clearInterval(this.t1); clearInterval(this.t2); if (this.watcher) this.watcher.close(); }

  // ---------- Engine ----------
  engineName() { return WIN ? 'Microsoft Defender' : 'ClamAV'; }
  async clamPath() {
    if (this._clam !== undefined) return this._clam;
    for (const p of ['/opt/homebrew/bin/clamscan', '/usr/local/bin/clamscan', '/usr/bin/clamscan']) if (fs.existsSync(p)) return (this._clam = p);
    const r = await run('which', ['clamscan']); return (this._clam = r.code === 0 ? r.out.trim() : null);
  }
  /** Protection status → {engine, available, realtime, definitionsAgeDays, ...} */
  async status() {
    let st;
    if (WIN) {
      const r = await ps('Get-MpComputerStatus | Select-Object AMServiceEnabled,AntivirusEnabled,RealTimeProtectionEnabled,BehaviorMonitorEnabled,IsTamperProtected,AntivirusSignatureAge,AntivirusSignatureLastUpdated,AntivirusSignatureVersion,QuickScanAge,FullScanAge,AMRunningMode | ConvertTo-Json -Compress', 30000);
      let j = null; try { j = JSON.parse(r.out); } catch { }
      if (!j) st = { engine: 'Microsoft Defender', available: false, error: 'Defender isn\'t answering. If you use another antivirus (Norton, McAfee, Bitdefender…), Defender steps aside; Violet can still watch downloads and startup programs.' };
      else st = {
        engine: 'Microsoft Defender', available: !!j.AMServiceEnabled, mode: j.AMRunningMode || '',
        realtime: !!j.RealTimeProtectionEnabled, antivirus: !!j.AntivirusEnabled, behavior: !!j.BehaviorMonitorEnabled, tamper: !!j.IsTamperProtected,
        definitionsAgeDays: j.AntivirusSignatureAge === NEVER ? null : j.AntivirusSignatureAge, definitionsVersion: j.AntivirusSignatureVersion || '',
        quickScanAgeDays: j.QuickScanAge === NEVER ? null : j.QuickScanAge, fullScanAgeDays: j.FullScanAge === NEVER ? null : j.FullScanAge
      };
    } else {
      const c = await this.clamPath();
      st = c ? { engine: 'ClamAV', available: true, realtime: false, note: 'ClamAV scans on demand; Violet checks new downloads with it.' }
        : { engine: 'ClamAV', available: false, error: process.platform === 'darwin' ? 'macOS has built-in protection (XProtect). For file scans too, install ClamAV: brew install clamav, then run freshclam once.' : 'Install ClamAV for file scans: sudo apt install clamav, then sudo freshclam.' };
    }
    st.at = Date.now();
    // Alert once when protection gets weaker
    const prev = this.data.lastStatus;
    if (WIN && st.available) {
      if (prev && prev.realtime && !st.realtime) this.event('protection', 'Real-time protection turned off', 'Microsoft Defender real-time protection is OFF. Turn it back on in Windows Security → Virus & threat protection, unless you did this on purpose.', 'alert');
      if (st.definitionsAgeDays != null && st.definitionsAgeDays >= 4 && this.data.alerted.defs !== new Date().toDateString()) {
        this.data.alerted.defs = new Date().toDateString();
        this.event('protection', 'Virus definitions are old', `Defender's definitions are ${st.definitionsAgeDays} days old. Violet will try to update them.`, 'warn');
        this.updateDefinitions().catch(() => { });
      }
    }
    this.data.lastStatus = st; this.save(); this.change();
    return st;
  }
  async updateDefinitions() {
    if (WIN) { const r = await ps('Update-MpSignature -ErrorAction Stop; "ok"', 300000); if (!/ok/.test(r.out)) throw new Error('Couldn\'t update: ' + (r.err.split('\n')[0] || 'unknown error')); }
    else { const r = await run('freshclam', [], 300000); if (r.code !== 0) throw new Error('Run "sudo freshclam" in a terminal to update ClamAV (it needs admin rights).'); }
    return this.status();
  }

  /** Quick or full scan of the whole computer (Defender only) */
  async scan(kind = 'quick') {
    if (this.data.scanning) throw new Error('A scan is already running.');
    if (!WIN) {
      const c = await this.clamPath(); if (!c) throw new Error('Install ClamAV first.');
      return this.scanPath(os.homedir(), true);
    }
    this.data.scanning = { kind, started: Date.now() }; this.change();
    try {
      const r = await ps(`Start-MpScan -ScanType ${kind === 'full' ? 'FullScan' : 'QuickScan'} -ErrorAction Stop; "ok"`, kind === 'full' ? 12 * 3600000 : 3600000);
      const ok = /ok/.test(r.out);
      const threats = await this.threats(this.data.scanning.started - 60000);
      this.data.lastScan = { kind, at: Date.now(), ok, threats: threats.length, error: ok ? '' : (r.err.split('\n')[0] || 'Scan failed') };
      if (threats.length) this.event('threat', 'Threats found', `${kind === 'full' ? 'Full' : 'Quick'} scan found ${threats.length} threat${threats.length === 1 ? '' : 's'}: ${threats.slice(0, 3).map(t => t.name).join(', ')}. Defender handled what it could; check Windows Security → Protection history.`, 'alert');
      else if (ok) this.event('scan', `${kind === 'full' ? 'Full' : 'Quick'} scan finished`, 'No threats found.', 'info');
      return this.data.lastScan;
    } finally { this.data.scanning = null; this.save(); this.change(); }
  }

  /** Scan one file or folder → {clean, threat, error} */
  async scanPath(p, folder = false) {
    if (WIN) {
      const exe = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe')].find(f => fs.existsSync(f));
      if (!exe) return { clean: null, error: 'Defender isn\'t available.' };
      const r = await run(exe, ['-Scan', '-ScanType', '3', '-File', p, '-DisableRemediation'], 15 * 60000);
      // 0 = nothing found; 2 = found OR the scan failed, so read what it printed
      if (r.code === 0) return { clean: true };
      const threat = /Threat\s*:\s*(.+)/i.exec(r.out) || /found\s+(\d+)\s+threats?/i.exec(r.out);
      if (threat && !/found no threats/i.test(r.out)) return { clean: false, threat: threat[1].trim() };
      return { clean: null, error: (r.out.split('\n').find(l => /fail|error/i.test(l)) || 'Scan didn\'t finish').trim() };
    }
    const c = await this.clamPath(); if (!c) return { clean: null, error: 'ClamAV not installed.' };
    const r = await run(c, ['--no-summary', '--infected', ...(folder ? ['-r'] : []), p], folder ? 6 * 3600000 : 10 * 60000);
    if (r.code === 0) return { clean: true };
    if (r.code === 1) { const m = /: (.+) FOUND/.exec(r.out); return { clean: false, threat: m ? m[1] : 'malware' }; }
    return { clean: null, error: (r.err || r.out).split('\n')[0] || 'ClamAV error' };
  }

  /** Defender's threat history */
  async threats(since = 0) {
    if (!WIN) return [];
    const r = await ps('$names=@{}; Get-MpThreat -ErrorAction SilentlyContinue | % { $names[[string]$_.ThreatID]=$_.ThreatName }; Get-MpThreatDetection -ErrorAction SilentlyContinue | Select-Object ThreatID,InitialDetectionTime,ActionSuccess,Resources,@{n="Name";e={$names[[string]$_.ThreatID]}} | ConvertTo-Json -Compress -Depth 3', 30000);
    let j = []; try { j = JSON.parse(r.out || '[]'); } catch { }
    if (!Array.isArray(j)) j = [j];
    const date = (v) => { const m = /\/Date\((\d+)\)\//.exec(String(v)); return m ? Number(m[1]) : Date.parse(v) || 0; };
    return j.map(t => ({ name: t.Name || 'Unknown threat', at: date(t.InitialDetectionTime), handled: !!t.ActionSuccess, files: (t.Resources || []).map(x => String(x).replace(/^file:_/, '')).slice(0, 3) }))
      .filter(t => t.at >= since).sort((a, b) => b.at - a.at).slice(0, 30);
  }

  // ---------- Downloads watcher ----------
  watchDownloads() {
    const dir = this.downloadsDir;
    if (!this.cfg().downloads || !dir || !fs.existsSync(dir)) return;
    try {
      this.watcher = fs.watch(dir, (ev, name) => {
        if (!name || /\.(crdownload|part|tmp|download|partial)$/i.test(name)) return;
        const full = path.join(dir, name);
        clearTimeout(this.pending.get(full));
        this.pending.set(full, setTimeout(() => { this.pending.delete(full); this.checkFile(full, true).catch(() => { }); }, 4000));   // wait for the download to finish
      });
    } catch { }
  }
  /** Check one file with every layer → result (also logged) */
  async checkFile(file, auto = false) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    const name = path.basename(file), ext = path.extname(name).toLowerCase();
    if (auto && !RISKY.has(ext) && !disguise(name).length) return null;
    if (auto && this.data.checked.some(c => c.file === file && c.size === st.size && c.mtime === st.mtimeMs)) return null;
    // Wait until the size stops changing (big downloads)
    for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 1500)); const s2 = fs.statSync(file); if (s2.size === st.size) break; st = s2; }
    const res = { file, name, size: st.size, mtime: st.mtimeMs, at: Date.now(), issues: [], verdict: 'clean' };
    res.issues.push(...disguise(name));
    const scan = await this.scanPath(file);
    res.engine = scan;
    if (scan.clean === false) { res.verdict = 'threat'; res.issues.unshift(`${this.engineName()} detected: ${scan.threat}.`); }
    // Is the program signed by its publisher?
    if (WIN && ['.exe', '.msi', '.dll', '.ps1', '.msix'].includes(ext) && fs.existsSync(file)) {
      const r = await ps(`$s=Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; [pscustomobject]@{Status=[string]$s.Status;Signer=$s.SignerCertificate.Subject} | ConvertTo-Json -Compress`, 30000);
      try { const j = JSON.parse(r.out); res.signed = j.Status === 'Valid'; res.signer = (/CN=("?)([^,"]+)\1/.exec(j.Signer || '') || [])[2] || ''; if (!res.signed) res.issues.push(j.Status === 'NotSigned' ? 'The program isn\'t signed, so there\'s no verified publisher. Common for small tools and mods, but be sure you trust where it came from.' : `Its signature is ${j.Status}: it may have been changed after it was signed.`); } catch { }
    }
    // Optional VirusTotal fingerprint lookup (the file itself is never uploaded)
    const key = this.cfg().vt && this.getSecret ? this.getSecret('virustotal') : '';
    if (key && fs.existsSync(file) && st.size < 650 * 1024 * 1024) {
      try { res.sha256 = await sha256(file); res.vt = await this.vtLookup(res.sha256, key); if (res.vt && res.vt.malicious >= 3) { res.verdict = 'threat'; res.issues.unshift(`VirusTotal: ${res.vt.malicious} of ${res.vt.total} engines flag it.`); } else if (res.vt && res.vt.malicious > 0) res.issues.push(`VirusTotal: ${res.vt.malicious} of ${res.vt.total} engines flag it (a few flags are often false alarms).`); } catch { }
    }
    if (res.verdict !== 'threat' && (disguise(name).length || (scan.clean === null && EXEC.has(ext)))) res.verdict = 'warn';
    if (res.verdict === 'clean' && res.signed === false && EXEC.has(ext)) res.verdict = 'note';
    this.data.checked.push(res); this.save();
    if (res.verdict === 'threat') this.event('download', `Dangerous download: ${name}`, res.issues.join(' ') + (WIN ? ' Defender will quarantine it; don\'t open it.' : ' Don\'t open it; delete it.'), 'alert', { file });
    else if (res.verdict === 'warn') this.event('download', `Be careful with ${name}`, res.issues.join(' '), 'warn', { file });
    else this.event('download', `Checked ${name}`, res.issues.length ? res.issues.join(' ') : `${this.engineName()} found nothing${res.signer ? `; signed by ${res.signer}` : ''}.`, 'info', { file });
    return res;
  }
  async vtLookup(hash, key) {
    return new Promise((resolve, reject) => {
      const req = https.get({ host: 'www.virustotal.com', path: '/api/v3/files/' + hash, headers: { 'x-apikey': key }, timeout: 15000 }, (res) => {
        let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => {
          if (res.statusCode === 404) return resolve({ known: false, malicious: 0, total: 0 });
          if (res.statusCode !== 200) return reject(new Error('VirusTotal said ' + res.statusCode));
          try { const s = JSON.parse(t).data.attributes.last_analysis_stats; resolve({ known: true, malicious: s.malicious || 0, suspicious: s.suspicious || 0, total: Object.values(s).reduce((a, b) => a + b, 0) }); } catch (e) { reject(e); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
    });
  }

  // ---------- Startup watcher ----------
  async startupItems() {
    const out = [];
    if (WIN) {
      for (const hive of ['HKCU', 'HKLM']) for (const k of ['Run', 'RunOnce']) {
        const key = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\${k}`;
        const r = await run('reg', ['query', key], 15000);
        for (const line of r.out.split(/\r?\n/)) { const m = /^\s{4}(.+?)\s{4}REG_(?:EXPAND_)?SZ\s{4}(.*)$/.exec(line); if (m) out.push({ id: `${key}\\${m[1]}`, where: `${hive} ${k}`, name: m[1], command: m[2], removable: hive === 'HKCU', kind: 'reg', key, value: m[1] }); }
      }
      const folders = [path.join(process.env.APPDATA || '', 'Microsoft\\Windows\\Start Menu\\Programs\\Startup'), path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs\\StartUp')];
      folders.forEach((d, i) => { try { for (const f of fs.readdirSync(d)) if (!/^desktop\.ini$/i.test(f)) out.push({ id: path.join(d, f), where: i ? 'Startup folder (all users)' : 'Startup folder', name: f, command: path.join(d, f), removable: i === 0, kind: 'file', file: path.join(d, f) }); } catch { } });
      const t = await ps("Get-ScheduledTask -ErrorAction SilentlyContinue | ? { $_.TaskPath -notlike '\\Microsoft\\*' -and $_.State -ne 'Disabled' } | % { [pscustomobject]@{N=$_.TaskName;P=$_.TaskPath;A=(($_.Actions | % { ($_.Execute + ' ' + $_.Arguments).Trim() }) -join '; ')} } | ConvertTo-Json -Compress", 30000);
      let j = []; try { j = JSON.parse(t.out || '[]'); } catch { } if (!Array.isArray(j)) j = [j];
      for (const x of j) if (x && x.N) out.push({ id: 'task:' + x.P + x.N, where: 'Scheduled task', name: x.N, command: x.A || '', removable: false, kind: 'task' });
    } else if (process.platform === 'darwin') {
      for (const d of [path.join(os.homedir(), 'Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons']) {
        try { for (const f of fs.readdirSync(d)) if (f.endsWith('.plist')) out.push({ id: path.join(d, f), where: d.replace(os.homedir(), '~'), name: f.replace(/\.plist$/, ''), command: path.join(d, f), removable: d.startsWith(os.homedir()), kind: 'file', file: path.join(d, f) }); } catch { }
      }
    } else {
      for (const d of [path.join(os.homedir(), '.config/autostart'), '/etc/xdg/autostart']) {
        try { for (const f of fs.readdirSync(d)) if (f.endsWith('.desktop')) { const txt = fs.readFileSync(path.join(d, f), 'utf8'); out.push({ id: path.join(d, f), where: d.replace(os.homedir(), '~'), name: (/^Name=(.+)$/m.exec(txt) || [])[1] || f, command: (/^Exec=(.+)$/m.exec(txt) || [])[1] || '', removable: d.startsWith(os.homedir()), kind: 'file', file: path.join(d, f) }); } } catch { }
      }
      const c = await run('crontab', ['-l'], 10000);
      for (const line of c.out.split('\n')) if (/^\s*@reboot/.test(line)) out.push({ id: 'cron:' + line.trim(), where: 'crontab @reboot', name: line.trim().split(/\s+/)[1] || 'cron job', command: line.trim(), removable: false, kind: 'cron' });
    }
    return out;
  }
  async checkStartup(first = false) {
    if (!this.cfg().startup) return;
    const items = await this.startupItems();
    const known = this.data.startup;
    if (!known) { this.data.startup = { items: items.map(i => i.id), at: Date.now() }; this.save(); return { items, fresh: [] }; }   // first run: learn what's there
    const fresh = items.filter(i => !known.items.includes(i.id));
    for (const i of fresh) this.event('startup', `New startup program: ${i.name}`, `Something added "${i.name}" to start with your computer (${i.where}): ${i.command.slice(0, 160)}. If you just installed it, that's normal. If not, remove it in Violet → Tools → Security.`, 'warn', { item: i });
    this.data.startup = { items: items.map(i => i.id), at: Date.now() }; this.save();
    if (fresh.length || first) this.change();
    return { items, fresh };
  }
  async removeStartup(id) {
    const i = (await this.startupItems()).find(x => x.id === id);
    if (!i) throw new Error('It\'s already gone.');
    if (!i.removable) throw new Error('This one needs admin rights. Remove it in Task Manager → Startup apps (or System Settings → Login Items on a Mac).');
    if (i.kind === 'reg') { const r = await run('reg', ['delete', i.key, '/v', i.value, '/f']); if (r.code) throw new Error('Windows wouldn\'t remove it.'); }
    else if (i.kind === 'file') {
      const backup = path.join(path.dirname(this.file), 'removed-startup'); fs.mkdirSync(backup, { recursive: true });
      fs.renameSync(i.file, path.join(backup, Date.now() + '-' + path.basename(i.file)));   // kept, not deleted, in case you want it back
    }
    this.data.startup.items = this.data.startup.items.filter(x => x !== id); this.save();
    this.event('startup', `Removed from startup: ${i.name}`, 'It won\'t start with your computer anymore.', 'info');
    return true;
  }

  // ---------- Views ----------
  score() {
    const st = this.data.lastStatus || {};
    const issues = [];
    if (!st.available) issues.push(st.error || `${this.engineName()} isn't available.`);
    if (WIN && st.available) {
      if (!st.realtime) issues.push('Real-time protection is off.');
      if (st.definitionsAgeDays != null && st.definitionsAgeDays >= 3) issues.push(`Definitions are ${st.definitionsAgeDays} days old.`);
      if (st.quickScanAgeDays == null || st.quickScanAgeDays > 14) issues.push('No quick scan in the last 2 weeks.');
      if (st.tamper === false) issues.push('Tamper protection is off (it stops malware from turning Defender off).');
    }
    const week = this.data.events.filter(e => e.at > Date.now() - 7 * 86400000);
    const threats = week.filter(e => e.level === 'alert' && (e.kind === 'threat' || e.kind === 'download')).length;
    const level = !st.available || threats || (WIN && !st.realtime) ? 'bad' : issues.length ? 'warn' : 'good';
    return { level, issues, threatsThisWeek: threats };
  }
  view() {
    return { on: this.cfg().on, engine: this.engineName(), status: this.data.lastStatus, scanning: this.data.scanning, lastScan: this.data.lastScan, score: this.score(),
      events: this.data.events.slice(-40).reverse(), checked: this.data.checked.slice(-15).reverse().map(c => ({ name: c.name, at: c.at, verdict: c.verdict, issues: c.issues })), startupKnown: this.data.startup ? this.data.startup.items.length : 0 };
  }
  line() {
    const s = this.score(), st = this.data.lastStatus;
    if (!st) return '';
    return s.level === 'good' ? `Security: ${this.engineName()} on, nothing found this week.` : `Security: ${s.issues.slice(0, 2).join(' ')}${s.threatsThisWeek ? ` ${s.threatsThisWeek} threat alert(s) this week.` : ''}`;
  }
}

module.exports = { Security, disguise, RISKY };
