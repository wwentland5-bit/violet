// ============================================================
// PC health doctor: warns BEFORE things break.
//  - Drives: the health status and wear/error counters drives report
//    (Windows: Storage reliability counters, Linux: smartctl if installed,
//    Mac: diskutil SMART status). A drive going from Healthy → Warning,
//    rising "reallocated"/uncorrected errors or high wear → alert.
//  - Temperatures: drive temps (Windows/Linux), CPU on Linux.
//  - Graphics driver age (Windows): a nudge when it's over ~4 months old.
//  - Uptime: a nudge to restart after 2+ weeks (updates need it).
// Checked every 6 hours (and on demand). Read-only, no admin needed.
// ============================================================
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const run = (cmd, args, timeout = 60000) => new Promise((res) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (e, out) => res(String(out || ''))));
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 60000);
const arr = (j) => (Array.isArray(j) ? j : j ? [j] : []);

async function drivesWindows() {
  const out = await ps("Get-PhysicalDisk | % { $r = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue; [pscustomobject]@{Name=$_.FriendlyName;Media=[string]$_.MediaType;Bus=[string]$_.BusType;SizeGB=[math]::Round($_.Size/1GB);Health=[string]$_.HealthStatus;Op=(($_.OperationalStatus) -join ',');Temp=$r.Temperature;TempMax=$r.TemperatureMax;Wear=$r.Wear;ReadErr=$r.ReadErrorsUncorrected;WriteErr=$r.WriteErrorsUncorrected;Hours=$r.PowerOnHours} } | ConvertTo-Json -Compress");
  let j = []; try { j = arr(JSON.parse(out)); } catch { }
  return j.map(d => ({ name: d.Name, media: d.Media, bus: d.Bus, sizeGB: d.SizeGB, health: d.Health || 'Unknown', status: d.Op, temp: d.Temp || null, tempMax: d.TempMax || null, wear: d.Wear != null ? d.Wear : null, errors: (d.ReadErr || 0) + (d.WriteErr || 0), hours: d.Hours || null }));
}
async function drivesLinux() {
  const list = await run('lsblk', ['-dno', 'NAME,TYPE,SIZE,MODEL']);
  const drives = [];
  for (const line of list.split('\n')) {
    const [name, type, size, ...model] = line.trim().split(/\s+/); if (type !== 'disk' || /^(loop|zram|ram)/.test(name)) continue;
    const d = { name: model.join(' ') || name, dev: '/dev/' + name, sizeGB: parseFloat(size) * (/T/.test(size) ? 1000 : 1) || null, health: 'Unknown', temp: null, wear: null, errors: 0, hours: null };
    const j = await run('smartctl', ['-j', '-a', d.dev]);
    try {
      const s = JSON.parse(j);
      if (s.smart_status) d.health = s.smart_status.passed ? 'Healthy' : 'Unhealthy';
      if (s.temperature) d.temp = s.temperature.current;
      if (s.power_on_time) d.hours = s.power_on_time.hours;
      const nv = s.nvme_smart_health_information_log;
      if (nv) { d.wear = nv.percentage_used; d.errors = nv.media_errors || 0; }
      for (const a of (s.ata_smart_attributes || {}).table || []) if ([5, 187, 197, 198].includes(a.id)) d.errors += a.raw.value || 0;
    } catch { d.note = 'Install smartmontools for drive health (sudo apt install smartmontools); it may need sudo.'; }
    drives.push(d);
  }
  return drives;
}
async function drivesMac() {
  const out = await run('diskutil', ['info', 'disk0']);
  const name = (/Device \/ Media Name:\s+(.+)/.exec(out) || [])[1] || 'Internal drive';
  const smart = (/SMART Status:\s+(.+)/.exec(out) || [])[1] || 'Not Supported';
  return [{ name, health: /Verified/i.test(smart) ? 'Healthy' : /Failing/i.test(smart) ? 'Unhealthy' : 'Unknown', smart, temp: null, wear: null, errors: 0 }];
}
async function gpuDriver() {
  if (process.platform !== 'win32') return null;
  const out = await ps("Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,DriverDate | ConvertTo-Json -Compress");
  let j = []; try { j = arr(JSON.parse(out)); } catch { }
  const date = (v) => { const m = /\/Date\((\d+)\)\//.exec(String(v)); return m ? Number(m[1]) : Date.parse(v) || 0; };
  return j.filter(g => g.Name && !/Basic Display|Remote|Virtual|Parsec|Meta/i.test(g.Name)).map(g => ({ name: g.Name, version: g.DriverVersion, date: date(g.DriverDate) }));
}
function cpuTempLinux() {
  try {
    for (const z of fs.readdirSync('/sys/class/thermal')) {
      if (!z.startsWith('thermal_zone')) continue;
      const type = fs.readFileSync(`/sys/class/thermal/${z}/type`, 'utf8').trim();
      if (/x86_pkg|cpu|k10|coretemp|acpitz/i.test(type)) return Math.round(Number(fs.readFileSync(`/sys/class/thermal/${z}/temp`, 'utf8')) / 1000);
    }
  } catch { }
  return null;
}
const DRIVER_URL = (name) => /amd|radeon/i.test(name) ? 'https://www.amd.com/en/support/download/drivers.html' : /nvidia|geforce|rtx|gtx/i.test(name) ? 'https://www.nvidia.com/en-us/geforce/drivers/' : /intel/i.test(name) ? 'https://www.intel.com/content/www/us/en/support/detect.html' : '';

class PcHealth {
  /** opts: file, notify(title, message, level), onChange */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { last: null, prev: {}, alerted: {} };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  start() { setTimeout(() => this.check().catch(() => { }), 90000); this.timer = setInterval(() => this.check().catch(() => { }), 6 * 3600000); }
  stop() { clearInterval(this.timer); }
  alertOnce(key, title, msg, level = 'warn', everyDays = 7) {
    const last = this.data.alerted[key] || 0;
    if (Date.now() - last < everyDays * 86400000) return;
    this.data.alerted[key] = Date.now();
    if (this.notify) this.notify(title, msg, level);
  }
  async check() {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      const drives = await (process.platform === 'win32' ? drivesWindows() : process.platform === 'darwin' ? drivesMac() : drivesLinux()).catch(() => []);
      const gpus = await gpuDriver().catch(() => null);
      const uptimeDays = Math.floor(os.uptime() / 86400);
      const cpuTemp = process.platform === 'linux' ? cpuTempLinux() : null;
      const problems = [];
      for (const d of drives) {
        const key = 'drive:' + d.name;
        const prev = this.data.prev[key];
        d.problems = [];
        if (/warning|unhealthy|fail/i.test(d.health)) d.problems.push(`reports "${d.health}"`);
        if (d.wear != null && d.wear >= 80) d.problems.push(`${d.wear}% worn out`);
        if (prev && d.errors > prev.errors) d.problems.push(`${d.errors - prev.errors} new uncorrectable error${d.errors - prev.errors === 1 ? '' : 's'}`);
        if (d.temp != null && d.temp >= (/nvme/i.test(d.bus || '') || /NVMe/i.test(d.name) ? 70 : 55)) d.problems.push(`running hot (${d.temp}°C)`);
        d.level = d.problems.some(p => /reports|errors|worn/.test(p)) ? 'bad' : d.problems.length ? 'warn' : 'good';
        if (d.level === 'bad') { problems.push(`${d.name}: ${d.problems.join(', ')}`); this.alertOnce(key, `Drive warning: ${d.name}`, `${d.problems.join(', ')}. Back up anything important on it now.`, 'alert', 3); }
        else if (d.level === 'warn') this.alertOnce(key + ':warn', `Check drive ${d.name}`, d.problems.join(', ') + '.', 'warn', 7);
        this.data.prev[key] = { errors: d.errors, health: d.health };
      }
      for (const g of gpus || []) {
        g.ageDays = g.date ? Math.floor((Date.now() - g.date) / 86400000) : null;
        g.old = g.ageDays != null && g.ageDays > 120;
        g.url = DRIVER_URL(g.name);
        if (g.old) this.alertOnce('gpu:' + g.name, 'Graphics driver is getting old', `${g.name} driver is ${Math.round(g.ageDays / 30)} months old. Newer drivers often fix game crashes and add performance.`, 'info', 30);
      }
      if (uptimeDays >= 14) this.alertOnce('uptime', 'Time for a restart', `This computer has been on for ${uptimeDays} days. A restart finishes updates and clears out slowdowns.`, 'info', 7);
      this.data.last = { at: Date.now(), drives, gpus, uptimeDays, cpuTemp, problems };
      this.save();
      if (this.onChange) this.onChange(this.data.last);
      return this.data.last;
    })().finally(() => { this.checking = null; });
    return this.checking;
  }
  view() { return this.data.last || { at: 0, drives: [], gpus: [], uptimeDays: Math.floor(os.uptime() / 86400), problems: [] }; }
  line() {
    const v = this.data.last; if (!v) return '';
    const bits = [v.problems.length ? `Drive problems: ${v.problems.join('; ')}` : `${v.drives.length} drive${v.drives.length === 1 ? '' : 's'} healthy`];
    for (const g of v.gpus || []) if (g.old) bits.push(`${g.name} driver ${Math.round(g.ageDays / 30)} months old`);
    if (v.uptimeDays >= 14) bits.push(`on for ${v.uptimeDays} days`);
    return bits.join(', ') + '.';
  }
}

module.exports = { PcHealth };
