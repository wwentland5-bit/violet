// ============================================================
// Network watcher
//  - Devices: which devices are on your home network (from this computer's
//    ARP table, after a gentle sweep of the local subnet). A device Violet
//    hasn't seen before → alert. The first scan just learns what's there.
//  - Internet: checks every minute; logs outages and tells you how long it
//    was down once it's back (it can't reach your phone while it's down).
//  - Speed: a download speed test every few hours (about 25 MB each).
// ============================================================
const os = require('os');
const fs = require('fs');
const dgram = require('dgram');
const dns = require('dns');
const https = require('https');
const { execFile } = require('child_process');

const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 10000, windowsHide: true }, (e, out) => res(String(out || ''))));
const normMac = (m) => String(m || '').toLowerCase().replace(/-/g, ':').split(':').map(x => x.padStart(2, '0')).join(':');
/** Phones and tablets often use a random "private" address per network (locally administered bit) */
const isPrivateMac = (mac) => /^.[26ae]/.test(mac);

/** Read the ARP / neighbor table → [{ip, mac}] */
async function readNeighbors() {
  const out = [];
  if (process.platform === 'win32') {
    for (const m of (await run('arp', ['-a'])).matchAll(/(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s+dynamic/gi)) out.push({ ip: m[1], mac: normMac(m[2]) });
  } else if (process.platform === 'darwin') {
    for (const m of (await run('arp', ['-an'])).matchAll(/\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})/gi)) out.push({ ip: m[1], mac: normMac(m[2]) });
  } else {
    for (const m of (await run('ip', ['neigh'])).matchAll(/(\d+\.\d+\.\d+\.\d+) dev \S+ lladdr ([0-9a-f:]{17})/gi)) out.push({ ip: m[1], mac: normMac(m[2]) });
  }
  return out.filter(n => n.mac !== 'ff:ff:ff:ff:ff:ff' && !n.mac.startsWith('01:00:5e') && n.mac !== '00:00:00:00:00:00' && !/\.255$/.test(n.ip));
}

/** This computer's home-network addresses (private IPv4, not Tailscale 100.x) */
function lans() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) for (const a of addrs || []) {
    if (a.family !== 'IPv4' && a.family !== 4) continue;
    if (a.internal || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) continue;
    out.push({ name, ip: a.address, mask: a.netmask, mac: normMac(a.mac) });
  }
  return out;
}
const ipNum = (ip) => ip.split('.').reduce((a, x) => a * 256 + Number(x), 0);
const numIp = (n) => [24, 16, 8, 0].map(s => (n >>> s) & 255).join('.');

/** Poke every address on the subnet (max 1024) so the OS learns who's there */
async function sweep() {
  const sock = dgram.createSocket('udp4');
  await new Promise(r => sock.bind(0, r));
  for (const l of lans()) {
    const mask = ipNum(l.mask), net = ipNum(l.ip) & mask, size = (~mask >>> 0) + 1;
    if (size > 1024) continue;
    for (let i = 1; i < size - 1; i++) { sock.send(Buffer.alloc(1), 9, numIp((net + i) >>> 0), () => { }); if (i % 64 === 0) await new Promise(r => setTimeout(r, 30)); }
  }
  await new Promise(r => setTimeout(r, 2500));
  sock.close();
}
const reverse = (ip) => new Promise((res) => { const t = setTimeout(() => res(''), 1500); dns.reverse(ip, (e, names) => { clearTimeout(t); res(!e && names && names[0] ? names[0].replace(/\.(lan|local|home|localdomain)$/i, '') : ''); }); });

function get(url, { timeout = 6000, discard = false } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = https.get(url, { timeout, headers: { 'User-Agent': 'Violet' } }, (res) => {
      let bytes = 0, body = '';
      res.on('data', (c) => { bytes += c.length; if (!discard && body.length < 5000) body += c; });
      res.on('end', () => resolve({ status: res.statusCode, ms: Date.now() - t0, bytes, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

class NetWatch {
  /** opts: file, getSettings(), notify(title, message, level), onChange() */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { devices: {}, baselined: false, outages: [], speeds: [], online: true, downSince: 0, lastCheck: 0, latency: null };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    this.fails = 0;
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  cfg() { const s = this.getSettings(); return { on: s.netWatch !== false, devices: s.netDevices !== false, speedHours: Number(s.netSpeedHours ?? 6) }; }
  start() {
    this.t1 = setInterval(() => this.checkInternet(), 60000);
    this.t2 = setInterval(() => this.scan().catch(() => { }), 10 * 60000);
    this.t3 = setInterval(() => this.maybeSpeed(), 15 * 60000);
    setTimeout(() => { this.checkInternet(); this.scan().catch(() => { }); }, 30000);
  }
  stop() { clearInterval(this.t1); clearInterval(this.t2); clearInterval(this.t3); }

  // ---------- Devices ----------
  async scan() {
    const c = this.cfg(); if (!c.on || !c.devices || this.scanning) return;
    this.scanning = true;
    try {
      await sweep().catch(() => { });
      const mine = new Set(lans().map(l => l.mac));
      const found = (await readNeighbors()).filter(n => !mine.has(n.mac));
      const fresh = [];
      for (const n of found) {
        const d = this.data.devices[n.mac];
        if (d) { d.ip = n.ip; d.lastSeen = Date.now(); continue; }
        const nd = this.data.devices[n.mac] = { mac: n.mac, ip: n.ip, name: '', hostname: await reverse(n.ip), firstSeen: Date.now(), lastSeen: Date.now(), trusted: !this.data.baselined, privateMac: isPrivateMac(n.mac) };
        fresh.push(nd);
      }
      if (this.data.baselined && this.notify) for (const d of fresh)
        this.notify('New device on your network', `${d.hostname || 'Unknown device'} (${d.ip}, ${d.mac})${d.privateMac ? '. It uses a private address, so it may be a phone or tablet that changed its address.' : ''} Mark it as yours in Violet if you know it.`, 'alert');
      this.data.baselined = true;
      this.save();
      if (this.onChange) this.onChange();
      return fresh.length;
    } finally { this.scanning = false; }
  }
  setDevice(mac, patch) {
    const d = this.data.devices[normMac(mac)]; if (!d) throw new Error('Unknown device.');
    if (typeof patch.name === 'string') d.name = patch.name.trim().slice(0, 40);
    if (typeof patch.trusted === 'boolean') d.trusted = patch.trusted;
    this.save(); return d;
  }
  forget(mac) { delete this.data.devices[normMac(mac)]; this.save(); }

  // ---------- Internet ----------
  async checkInternet() {
    if (!this.cfg().on) return;
    let ok = false, ms = null;
    try { const r = await get('https://www.cloudflare.com/cdn-cgi/trace'); ok = r.status === 200; ms = r.ms; }
    catch { try { const r = await get('https://www.google.com/generate_204'); ok = r.status === 204; ms = r.ms; } catch { } }
    this.data.lastCheck = Date.now();
    if (ok) {
      this.fails = 0; this.data.latency = ms;
      if (!this.data.online) {
        const mins = Math.max(1, Math.round((Date.now() - this.data.downSince) / 60000));
        this.data.outages.push({ from: this.data.downSince, to: Date.now(), minutes: mins });
        this.data.outages = this.data.outages.slice(-100);
        this.data.online = true;
        if (this.notify) this.notify('Internet is back', `It was down for ${mins} minute${mins === 1 ? '' : 's'} (since ${new Date(this.data.downSince).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}).`, 'info');
      }
    } else if (++this.fails >= 2 && this.data.online) {      // two misses in a row = down
      this.data.online = false; this.data.downSince = Date.now() - 60000;
    }
    this.save();
    if (this.onChange) this.onChange();
  }

  // ---------- Speed ----------
  maybeSpeed() {
    const h = this.cfg().speedHours;
    if (!this.cfg().on || !h || !this.data.online) return;
    const last = this.data.speeds[this.data.speeds.length - 1];
    if (!last || Date.now() - last.at > h * 3600000) this.speedTest().catch(() => { });
  }
  async speedTest() {
    if (this.testing) return this.testing;
    this.testing = (async () => {
      const r = await get('https://speed.cloudflare.com/__down?bytes=25000000', { timeout: 60000, discard: true });
      if (r.status !== 200 || r.bytes < 1e6) throw new Error('The speed test server didn\'t answer.');
      const mbps = Math.round((r.bytes * 8 / (r.ms / 1000)) / 1e5) / 10;
      const s = { at: Date.now(), down: mbps, ping: this.data.latency };
      this.data.speeds.push(s); this.data.speeds = this.data.speeds.slice(-200); this.save();
      if (this.onChange) this.onChange();
      return s;
    })().finally(() => { this.testing = null; });
    return this.testing;
  }

  view() {
    const devs = Object.values(this.data.devices).sort((a, b) => b.lastSeen - a.lastSeen);
    const recent = Date.now() - 30 * 60000;
    const speeds = this.data.speeds.slice(-30);
    const week = this.data.outages.filter(o => o.to > Date.now() - 7 * 86400000);
    return {
      on: this.cfg().on, online: this.data.online, downSince: this.data.online ? 0 : this.data.downSince, latency: this.data.latency, lastCheck: this.data.lastCheck,
      devices: devs.map(d => ({ ...d, here: d.lastSeen > recent })), onlineCount: devs.filter(d => d.lastSeen > recent).length,
      unknown: devs.filter(d => !d.trusted).length,
      outages: this.data.outages.slice(-10).reverse(), outagesWeek: week.length, downMinutesWeek: week.reduce((a, o) => a + o.minutes, 0),
      speeds, lastSpeed: speeds[speeds.length - 1] || null,
      avgSpeed: speeds.length ? Math.round(10 * speeds.reduce((a, s) => a + s.down, 0) / speeds.length) / 10 : null
    };
  }
  line() {
    const v = this.view(); if (!v.on) return '';
    const bits = [v.online ? 'Internet up' : `Internet DOWN since ${new Date(v.downSince).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`];
    if (v.lastSpeed) bits.push(`last speed test ${v.lastSpeed.down} Mbps`);
    if (v.outagesWeek) bits.push(`${v.outagesWeek} outage${v.outagesWeek === 1 ? '' : 's'} this week (${v.downMinutesWeek} min)`);
    bits.push(`${v.onlineCount} devices on the network${v.unknown ? `, ${v.unknown} not marked as yours` : ''}`);
    return bits.join(', ') + '.';
  }
}

module.exports = { NetWatch, readNeighbors, lans, normMac, isPrivateMac };
