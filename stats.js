// ============================================================
// Violet - live stats for this computer (shown on your phone)
// CPU %, memory, free disk, uptime, and temperatures where the
// computer offers them without admin rights:
//   - GPU: NVIDIA cards through nvidia-smi (Windows/Linux)
//   - CPU: Linux thermal sensors
// AMD/Intel GPU and Windows CPU temperatures need vendor tools,
// so they're simply left out instead of guessed.
// ============================================================
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let lastCpu = null;      // previous os.cpus() snapshot
let cpuPercent = null;
let sampler = null, lastAsked = 0;
let gpuCache = { at: 0, value: undefined };

function cpuTimes() {
  return os.cpus().reduce((a, c) => {
    const t = c.times;
    a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq;
    return a;
  }, { idle: 0, total: 0 });
}

function sample() {
  const now = cpuTimes();
  if (lastCpu) {
    const total = now.total - lastCpu.total, idle = now.idle - lastCpu.idle;
    if (total > 0) cpuPercent = Math.max(0, Math.min(100, Math.round(100 * (1 - idle / total))));
  }
  lastCpu = now;
  // Stop sampling a minute after nobody asked
  if (Date.now() - lastAsked > 60000 && sampler) { clearInterval(sampler); sampler = null; lastCpu = null; }
}

function ensureSampler() {
  lastAsked = Date.now();
  if (!sampler) { sample(); sampler = setInterval(sample, 2000); if (sampler.unref) sampler.unref(); }
}

function diskFree() {
  const root = process.platform === 'win32' ? (process.env.SystemDrive || 'C:') + '\\' : '/';
  try {
    const s = fs.statfsSync(root);
    return { path: root, freeGB: +(s.bavail * s.bsize / 1e9).toFixed(1), totalGB: +(s.blocks * s.bsize / 1e9).toFixed(1) };
  } catch { return null; }
}

function linuxCpuTemp() {
  if (process.platform !== 'linux') return null;
  try {
    const base = '/sys/class/thermal';
    let best = null;
    for (const z of fs.readdirSync(base).filter(n => n.startsWith('thermal_zone'))) {
      const type = fs.readFileSync(path.join(base, z, 'type'), 'utf8').trim();
      const t = parseInt(fs.readFileSync(path.join(base, z, 'temp'), 'utf8'), 10) / 1000;
      if (!(t > 0 && t < 130)) continue;
      const score = /x86_pkg|coretemp|k10temp|cpu|soc/i.test(type) ? 2 : 1;
      if (!best || score > best.score) best = { score, t };
    }
    return best ? Math.round(best.t) : null;
  } catch { return null; }
}

/** NVIDIA GPU temperature + load via nvidia-smi (cached 10 s; null when there's no NVIDIA card). */
function nvidia() {
  if (Date.now() - gpuCache.at < 10000) return Promise.resolve(gpuCache.value);
  const exe = process.platform === 'win32' && fs.existsSync('C:\\Windows\\System32\\nvidia-smi.exe') ? 'C:\\Windows\\System32\\nvidia-smi.exe' : 'nvidia-smi';
  return new Promise((resolve) => {
    execFile(exe, ['--query-gpu=name,temperature.gpu,utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (err, out) => {
      let v = null;
      if (!err && out) {
        const [name, temp, util] = String(out).split('\n')[0].split(',').map(s => s.trim());
        if (name) v = { name, tempC: Number(temp) || null, loadPercent: Number(util) };
      }
      gpuCache = { at: Date.now(), value: v };
      resolve(v);
    });
  });
}

async function read() {
  ensureSampler();
  const total = os.totalmem(), free = os.freemem();
  return {
    cpuPercent,                                   // null on the very first call (needs two samples)
    cpuModel: (os.cpus()[0] || {}).model || '',
    cores: os.cpus().length,
    cpuTempC: linuxCpuTemp(),
    memUsedGB: +((total - free) / 1e9).toFixed(1),
    memTotalGB: +(total / 1e9).toFixed(1),
    disk: diskFree(),
    gpu: await nvidia(),
    uptimeHours: +(os.uptime() / 3600).toFixed(1)
  };
}

/** One line for people (and for Violet's answers). */
function summary(s) {
  if (!s) return '';
  const bits = [];
  if (s.cpuPercent != null) bits.push(`CPU ${s.cpuPercent}%` + (s.cpuTempC ? ` ${s.cpuTempC}°C` : ''));
  bits.push(`RAM ${s.memUsedGB}/${s.memTotalGB} GB`);
  if (s.disk) bits.push(`${Math.round(s.disk.freeGB)} GB free`);
  if (s.gpu) bits.push(`GPU ${s.gpu.loadPercent}%` + (s.gpu.tempC ? ` ${s.gpu.tempC}°C` : ''));
  bits.push(`up ${s.uptimeHours < 48 ? s.uptimeHours + ' h' : Math.round(s.uptimeHours / 24) + ' days'}`);
  return bits.join(' · ');
}

module.exports = { read, summary, ensureSampler };
