// ============================================================
// Game time: notices which games are running (every minute) and keeps
// play time per game per day. Detects games by:
//   - their install folder: anything under steamapps/common/<Game>,
//     Epic Games/<Game>, GOG Galaxy/Games/<Game>, XboxGames/<Game>
//   - a short list of known launchers/executables (Minecraft, etc.)
// Also spots a frozen game (Windows says "not responding" two minutes in
// a row) and offers to force-close it.
// ============================================================
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const run = (cmd, args, timeout = 30000) => new Promise((res) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (e, out) => res(String(out || ''))));
const KNOWN = {
  'javaw.exe': null,               // could be Minecraft or anything Java: decided by the command line
  'minecraft.windows.exe': 'Minecraft (Bedrock)', 'gta5.exe': 'GTA V', 'gta5_enhanced.exe': 'GTA V', 'rustclient.exe': 'Rust', 'arma3_x64.exe': 'Arma 3', 'arma3.exe': 'Arma 3',
  'fortniteclient-win64-shipping.exe': 'Fortnite', 'robloxplayerbeta.exe': 'Roblox', 'valorant-win64-shipping.exe': 'Valorant', 'cs2.exe': 'Counter-Strike 2', 'r5apex.exe': 'Apex Legends',
  'eurotrucks2.exe': 'Euro Truck Simulator 2', 'amtrucks.exe': 'American Truck Simulator', 'beamng.drive.x64.exe': 'BeamNG.drive', 'vrchat.exe': 'VRChat'
};
const SKIP = /crash|report|launcher|helper|update|setup|install|unins|redist|easyanticheat|battleye|be_service|cefprocess|webhelper|overlay|dxsetup|vc_redist/i;
const DAY = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

/** Running processes → [{pid, name, path, cmd, responding}] */
async function processes() {
  if (process.platform === 'win32') {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-Process | ? { $_.Path -and $_.MainWindowHandle -ne 0 } | Select-Object Id,ProcessName,Path,Responding | ConvertTo-Json -Compress"]);
    let j = []; try { j = JSON.parse(out); } catch { } if (!Array.isArray(j)) j = j ? [j] : [];
    // javaw needs its command line to tell Minecraft apart
    const java = j.filter(p => /^javaw?$/i.test(p.ProcessName));
    let cmds = {};
    if (java.length) {
      const c = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='javaw.exe' or Name='java.exe'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`]);
      try { let x = JSON.parse(c); if (!Array.isArray(x)) x = [x]; for (const p of x) cmds[p.ProcessId] = p.CommandLine || ''; } catch { }
    }
    return j.map(p => ({ pid: p.Id, name: (p.ProcessName + '.exe').toLowerCase(), path: p.Path, cmd: cmds[p.Id] || '', responding: p.Responding !== false }));
  }
  const out = await run('ps', ['-axo', 'pid=,args=']);
  return out.split('\n').map(l => { const m = /^\s*(\d+)\s+(.+)$/.exec(l); if (!m) return null; const exe = m[2].split(' ')[0]; return { pid: +m[1], name: path.basename(exe).toLowerCase(), path: exe, cmd: m[2], responding: true }; }).filter(Boolean);
}

/** Which game is this process, if any? */
function gameOf(p) {
  const full = String(p.path || '').replace(/\\/g, '/');
  if (SKIP.test(p.name)) return null;
  let m = /\/steamapps\/common\/([^/]+)\//i.exec(full) || /\/Epic Games\/([^/]+)\//i.exec(full) || /\/GOG Galaxy\/Games\/([^/]+)\//i.exec(full) || /\/XboxGames\/([^/]+)\//i.exec(full);
  if (m && !/^(Steamworks Shared|SteamVR|Proton.*|Steam Linux Runtime.*)$/i.test(m[1])) return m[1];
  if (/^javaw?(\.exe)?$/.test(p.name) || p.name === 'java') {
    if (/net\.minecraft|minecraft|\.minecraft|forge|fabric|prismlauncher|curseforge|modrinth/i.test(p.cmd) && !/nogui|server\.jar|minecraft_server/i.test(p.cmd)) return /create/i.test(p.cmd) ? 'Minecraft (Create)' : 'Minecraft';
    return null;
  }
  return KNOWN[p.name] || null;
}

class GameTime {
  /** opts: file, getSettings(), notify(title, message, level), onChange */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { days: {}, sessions: [], current: {} };     // days[YYYY-MM-DD][game] = minutes
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    this.frozen = {};   // pid -> times seen not responding
  }
  save() {
    const keep = Object.keys(this.data.days).sort().slice(-400);
    this.data.days = Object.fromEntries(keep.map(k => [k, this.data.days[k]]));
    try { fs.writeFileSync(this.file, JSON.stringify({ ...this.data, sessions: this.data.sessions.slice(-300) })); } catch { }
  }
  on() { return this.getSettings().gameTime !== false; }
  start() { this.timer = setInterval(() => this.tick().catch(() => { }), 60000); setTimeout(() => this.tick().catch(() => { }), 30000); }
  stop() { clearInterval(this.timer); }
  async tick() {
    if (!this.on()) return;
    const procs = await processes();
    const now = Date.now(), day = DAY(now);
    const running = {};
    for (const p of procs) { const g = gameOf(p); if (g) (running[g] = running[g] || []).push(p); }
    // Count a minute for each running game
    for (const g of Object.keys(running)) {
      const d = this.data.days[day] = this.data.days[day] || {};
      d[g] = (d[g] || 0) + 1;
      if (!this.data.current[g]) this.data.current[g] = { start: now };
      this.data.current[g].last = now;
    }
    // Games that closed → finish the session
    for (const g of Object.keys(this.data.current)) if (!running[g]) {
      const s = this.data.current[g]; delete this.data.current[g];
      const minutes = Math.round(((s.last || now) - s.start) / 60000) + 1;
      if (minutes >= 2) this.data.sessions.push({ game: g, start: s.start, end: s.last || now, minutes });
    }
    // Frozen game check (Windows reports "not responding")
    this.frozenList = [];
    for (const [g, ps] of Object.entries(running)) for (const p of ps) {
      if (p.responding) { delete this.frozen[p.pid]; continue; }
      this.frozen[p.pid] = (this.frozen[p.pid] || 0) + 1;
      if (this.frozen[p.pid] >= 2) {
        this.frozenList.push({ game: g, pid: p.pid, name: p.name });
        if (this.frozen[p.pid] === 2 && this.notify) this.notify(`${g} looks frozen`, `It hasn't responded for 2 minutes. You can force-close it from Violet (Tools → Game time, or your phone).`, 'warn');
      }
    }
    this.save();
    if (this.onChange) this.onChange(this.view());
  }
  async forceClose(pid) {
    pid = Number(pid);
    if (!(this.frozenList || []).some(f => f.pid === pid) && !Object.values(await this.runningNow()).flat().some(p => p.pid === pid)) throw new Error('That game isn\'t running.');
    if (process.platform === 'win32') await run('taskkill', ['/PID', String(pid), '/T', '/F']); else process.kill(pid, 'SIGKILL');
    delete this.frozen[pid];
    setTimeout(() => this.tick().catch(() => { }), 3000);
    return { ok: true };
  }
  async runningNow() { const r = {}; for (const p of await processes()) { const g = gameOf(p); if (g) (r[g] = r[g] || []).push(p); } return r; }
  /** Minutes per game between two days (inclusive) */
  totals(fromDay, toDay = DAY()) {
    const t = {};
    for (const [d, games] of Object.entries(this.data.days)) if (d >= fromDay && d <= toDay) for (const [g, m] of Object.entries(games)) t[g] = (t[g] || 0) + m;
    return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([game, minutes]) => ({ game, minutes }));
  }
  view() {
    const today = DAY(), weekAgo = DAY(Date.now() - 6 * 86400000);
    const days = [];
    for (let i = 13; i >= 0; i--) { const d = DAY(Date.now() - i * 86400000); days.push({ day: d, minutes: Object.values(this.data.days[d] || {}).reduce((a, b) => a + b, 0) }); }
    return { on: this.on(), playing: Object.entries(this.data.current).map(([game, s]) => ({ game, since: s.start })), today: this.totals(today), week: this.totals(weekAgo),
      days, frozen: this.frozenList || [], sessions: this.data.sessions.slice(-15).reverse() };
  }
  line() {
    const v = this.view();
    const h = (m) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
    const bits = [];
    if (v.playing.length) bits.push(`playing ${v.playing.map(p => p.game).join(', ')} now`);
    if (v.week.length) bits.push(`this week: ${v.week.slice(0, 3).map(g => `${g.game} ${h(g.minutes)}`).join(', ')}`);
    return bits.length ? 'Game time: ' + bits.join('; ') + '.' : '';
  }
}

module.exports = { GameTime, gameOf, DAY };
