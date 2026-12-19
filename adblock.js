// ============================================================
// Violet Ad Block — a small Pi-hole built into Violet.
//
// Violet answers DNS questions ("where is ads.example.com?") for your devices.
// Ad and tracker names get the answer "nowhere" (0.0.0.0), everything else is
// asked of a normal DNS service (Cloudflare / Quad9) and passed back.
//
// It listens ONLY on this computer's Tailscale address (100.x…), so nothing on
// the internet or your Wi-Fi can use it. Your phone uses it when, in the
// Tailscale admin page → DNS, this computer is the nameserver with
// "Override DNS servers" on. Then it works anywhere: home, cellular, school Wi-Fi.
// ============================================================
const dgram = require('dgram');
const net = require('net');
const https = require('https');
const fs = require('fs');

const LISTS = {
  standard: { name: 'Ads + trackers (StevenBlack)', url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts' }
};
const UPSTREAMS = ['1.1.1.1', '9.9.9.9', '8.8.8.8'];
const BLOCK_TTL = 60;
const CACHE_MS = 60000;
const DAY = 86400000;

// ---------- DNS message helpers ----------
/** Reads the question: name, type, and where the question ends */
function parseQuestion(msg) {
  if (msg.length < 17 || msg.readUInt16BE(4) < 1) return null;
  let i = 12; const labels = [];
  while (i < msg.length) {
    const len = msg[i];
    if (len === 0) { i++; break; }
    if (len > 63 || i + 1 + len > msg.length) return null;   // no compression in questions
    labels.push(msg.toString('latin1', i + 1, i + 1 + len));
    i += 1 + len;
  }
  if (i + 4 > msg.length) return null;
  return { name: labels.join('.').toLowerCase(), type: msg.readUInt16BE(i), cls: msg.readUInt16BE(i + 2), end: i + 4 };
}

/** Our own answer: 0.0.0.0 / :: for blocked names, or "no such name" style replies */
function buildReply(query, q, { rcode = 0, address = null } = {}) {
  const question = query.subarray(12, q.end);
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);                                   // same ID
  const rd = query[2] & 0x01;
  header[2] = 0x80 | (query[2] & 0x78) | rd;                     // QR, same opcode, RD copied
  header[3] = 0x80 | (rcode & 0x0f);                             // RA + rcode
  header.writeUInt16BE(1, 4);                                    // 1 question
  const answers = [];
  if (address) {
    const a = Buffer.alloc(12);
    a.writeUInt16BE(0xc00c, 0);                                  // name = the question's name
    a.writeUInt16BE(q.type, 2); a.writeUInt16BE(1, 4); a.writeUInt32BE(BLOCK_TTL, 6); a.writeUInt16BE(address.length, 10);
    answers.push(a, address);
  }
  header.writeUInt16BE(address ? 1 : 0, 6);
  return Buffer.concat([header, question, ...answers]);
}
const ZERO4 = Buffer.alloc(4), ZERO6 = Buffer.alloc(16);

/** Blocked answer: A → 0.0.0.0, AAAA → ::, anything else → empty answer (works like Pi-hole) */
function blockedReply(query, q) {
  if (q.type === 1) return buildReply(query, q, { address: ZERO4 });
  if (q.type === 28) return buildReply(query, q, { address: ZERO6 });
  return buildReply(query, q, {});
}

/** Ask a normal DNS service over UDP */
function askUpstream(msg, server, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket(server.includes(':') ? 'udp6' : 'udp4');
    const t = setTimeout(() => { s.close(); reject(new Error('timeout')); }, timeout);
    s.on('message', (m) => { clearTimeout(t); s.close(); resolve(m); });
    s.on('error', (e) => { clearTimeout(t); try { s.close(); } catch { } reject(e); });
    s.send(msg, 53, server);
  });
}

// ---------- Blocklist ----------
function parseHosts(text) {
  const set = new Set();
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const host = (parts.length >= 2 && /^(0\.0\.0\.0|127\.0\.0\.1|::1?|::)$/.test(parts[0]) ? parts[1] : parts.length === 1 ? parts[0] : '').toLowerCase();
    if (host && host.includes('.') && !/^(localhost|local|broadcasthost|0\.0\.0\.0)$/.test(host) && /^[a-z0-9._-]+$/.test(host)) set.add(host);
  }
  return set;
}
function download(url, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout, headers: { 'User-Agent': 'Violet' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return download(res.headers.location, timeout).then(resolve, reject); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`blocklist download failed (${res.statusCode})`)); }
      let t = ''; res.setEncoding('utf8'); res.on('data', (c) => { t += c; if (t.length > 40e6) req.destroy(new Error('too big')); }); res.on('end', () => resolve(t));
    });
    req.on('timeout', () => req.destroy(new Error('blocklist download timed out')));
    req.on('error', reject);
  });
}
const cleanDomain = (d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '').replace(/^\*\./, '').replace(/\.$/, '');
const validDomain = (d) => /^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(d) && d.length <= 253;

class AdBlock {
  /**
   * opts.getSettings(), opts.saveSettings(patch), opts.listFile (cache path),
   * opts.tailscaleIPs() → ['100.x', 'fd7a…'], opts.peerName(ip) → name
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.block = new Set();
    this.listInfo = { count: 0, updated: 0, error: '' };
    this.cache = new Map();
    this.servers = [];
    this.listening = [];
    this.error = '';
    this.stats = this.freshStats();
    this.recent = [];
  }
  get settings() { return this.getSettings(); }
  freshStats() { return { day: new Date().toDateString(), queries: 0, blocked: 0, topBlocked: {}, clients: {} }; }

  // ----- lists -----
  loadCachedList() {
    try {
      const j = JSON.parse(fs.readFileSync(this.listFile, 'utf8'));
      this.block = new Set(j.domains || []);
      this.listInfo = { count: this.block.size, updated: j.updated || 0, error: '' };
    } catch { /* no copy yet */ }
  }
  async updateList() {
    try {
      const text = await download(LISTS.standard.url);
      const set = parseHosts(text);
      if (set.size < 1000) throw new Error('The blocklist looked empty. Try again later.');
      this.block = set;
      this.listInfo = { count: set.size, updated: Date.now(), error: '' };
      try { fs.writeFileSync(this.listFile, JSON.stringify({ updated: this.listInfo.updated, domains: [...set] })); } catch { /* best effort */ }
      this.cache.clear();
    } catch (err) { this.listInfo.error = err.message; throw err; }
  }

  /** Should this name be blocked? Allowed names win; your own blocks also cover subdomains. */
  decide(name) {
    const s = this.settings;
    if (!name || name.endsWith('.ts.net') || name.endsWith('.arpa') || name.endsWith('.local')) return false;
    const allow = s.adAllow || [], mine = s.adBlockList || [];
    const parents = []; let n = name;
    while (n.includes('.')) { parents.push(n); n = n.slice(n.indexOf('.') + 1); }
    if (parents.some(p => allow.includes(p))) return false;
    if (parents.some(p => mine.includes(p))) return true;
    return this.block.has(name);
  }
  paused() { return (this.settings.adPausedUntil || 0) > Date.now(); }

  // ----- answering -----
  async answer(msg, clientIp) {
    const q = parseQuestion(msg);
    if (!q) return null;
    if (this.stats.day !== new Date().toDateString()) this.stats = this.freshStats();
    this.stats.queries++;
    const who = this.peerName ? this.peerName(clientIp) : clientIp;
    const c = this.stats.clients[who] || (this.stats.clients[who] = { queries: 0, blocked: 0 });
    c.queries++;
    const blocked = !!this.settings.adBlock && !this.paused() && this.decide(q.name);   // off = still answers, just doesn't block
    this.recent.unshift({ name: q.name, blocked, who, at: Date.now() });
    if (this.recent.length > 100) this.recent.length = 100;
    if (blocked) {
      this.stats.blocked++; c.blocked++;
      this.stats.topBlocked[q.name] = (this.stats.topBlocked[q.name] || 0) + 1;
      return blockedReply(msg, q);
    }
    const key = `${q.name}|${q.type}|${q.cls}`;
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) { const r = Buffer.from(hit.data); msg.copy(r, 0, 0, 2); return r; }
    for (const server of (this.upstreams || UPSTREAMS)) {
      try {
        const r = await askUpstream(msg, server);
        if (r.length >= 12 && (r[3] & 0x0f) !== 2) {   // not SERVFAIL
          if (this.cache.size > 5000) this.cache.clear();
          this.cache.set(key, { data: Buffer.from(r), until: Date.now() + CACHE_MS });
          return r;
        }
      } catch { /* try the next one */ }
    }
    return buildReply(msg, q, { rcode: 2 });   // SERVFAIL: couldn't ask anyone
  }

  // ----- server -----
  async start() {
    this.stop();
    if (!this.block.size) this.loadCachedList();
    if (!this.block.size || Date.now() - this.listInfo.updated > 7 * DAY) this.updateList().catch(() => { });
    const ips = (await this.tailscaleIPs().catch(() => [])).filter(Boolean);
    if (!ips.length) { this.error = 'Tailscale isn\'t connected on this computer, so there\'s nothing to listen on.'; return this.status(); }
    const problems = [];
    for (const ip of ips) {
      try { await this.listenOn(ip); this.listening.push(ip); }
      catch (err) { problems.push(`${ip}: ${err.code === 'EACCES' ? 'not allowed to use port 53' : err.code === 'EADDRINUSE' ? 'port 53 is already in use by another program' : err.message}`); }
    }
    this.error = this.listening.length ? '' : problems.join('; ') +
      (problems.some(p => p.includes('port 53')) && process.platform === 'linux'
        ? '. On Linux, allow it once: sudo sysctl -w net.ipv4.ip_unprivileged_port_start=53 (and add that line to /etc/sysctl.d/99-violet.conf to keep it).' : '');
    this.weekly = setInterval(() => this.updateList().catch(() => { }), DAY);
    return this.status();
  }
  listenOn(ip) {
    const v6 = ip.includes(':');
    return new Promise((resolve, reject) => {
      const udp = dgram.createSocket({ type: v6 ? 'udp6' : 'udp4', reuseAddr: false });
      udp.on('message', async (m, rinfo) => {
        try { const r = await this.answer(m, rinfo.address); if (r) udp.send(r, rinfo.port, rinfo.address); } catch { /* ignore bad packets */ }
      });
      udp.once('error', reject);
      udp.bind(53, ip, () => {
        udp.removeListener('error', reject);
        udp.on('error', () => { });
        // TCP too (big answers, and some resolvers prefer it)
        const tcp = net.createServer((sock) => {
          let buf = Buffer.alloc(0);
          sock.setTimeout(10000, () => sock.destroy());
          sock.on('data', async (d) => {
            buf = Buffer.concat([buf, d]);
            while (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) {
              const len = buf.readUInt16BE(0), m = buf.subarray(2, 2 + len); buf = buf.subarray(2 + len);
              try {
                let r = await this.answer(m, sock.remoteAddress);
                if (r && r.length && (r[2] & 0x02) && !m.equals(r)) { /* truncated UDP answer: fine for now */ }
                if (r) { const h = Buffer.alloc(2); h.writeUInt16BE(r.length); sock.write(Buffer.concat([h, r])); }
              } catch { sock.destroy(); }
            }
          });
          sock.on('error', () => { });
        });
        tcp.once('error', () => resolve());   // UDP is the important one
        tcp.listen(53, ip, () => resolve());
        this.servers.push(udp, tcp);
      });
    });
  }
  stop() {
    for (const s of this.servers) { try { s.close(); } catch { } }
    this.servers = []; this.listening = [];
    clearInterval(this.weekly);
  }

  // ----- for the settings page and phone -----
  status() {
    const s = this.settings;
    const top = Object.entries(this.stats.topBlocked).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
    return {
      on: !!s.adBlock, dns: !!s.adDns, running: this.listening.length > 0, listening: this.listening, error: this.error,
      paused: this.paused(), pausedUntil: s.adPausedUntil || 0,
      list: { name: LISTS.standard.name, count: this.listInfo.count + (s.adBlockList || []).length, updated: this.listInfo.updated, error: this.listInfo.error },
      today: { queries: this.stats.queries, blocked: this.stats.blocked, percent: this.stats.queries ? Math.round(1000 * this.stats.blocked / this.stats.queries) / 10 : 0 },
      top, clients: this.stats.clients,
      recentBlocked: this.recent.filter(r => r.blocked).slice(0, 20),
      recent: this.recent.slice(0, 30),
      allow: s.adAllow || [], mine: s.adBlockList || []
    };
  }
  /** Changes from the settings page or the phone */
  async change(p) {
    const s = this.settings, patch = {};
    if (p.pauseMinutes != null) patch.adPausedUntil = p.pauseMinutes > 0 ? Date.now() + Math.min(1440, Number(p.pauseMinutes)) * 60000 : 0;
    if (p.allow) { const d = cleanDomain(p.allow); if (!validDomain(d)) throw new Error('That isn\'t a website name.'); patch.adAllow = [...new Set([...(s.adAllow || []), d])].slice(-500); }
    if (p.unallow) patch.adAllow = (s.adAllow || []).filter(x => x !== cleanDomain(p.unallow));
    if (p.block) { const d = cleanDomain(p.block); if (!validDomain(d)) throw new Error('That isn\'t a website name.'); patch.adBlockList = [...new Set([...(s.adBlockList || []), d])].slice(-2000); }
    if (p.unblock) patch.adBlockList = (s.adBlockList || []).filter(x => x !== cleanDomain(p.unblock));
    if (Object.keys(patch).length) { this.saveSettings(patch); this.cache.clear(); }
    if (p.updateList) await this.updateList();
    return this.status();
  }
}

module.exports = { AdBlock, parseQuestion, parseHosts, buildReply, blockedReply };
