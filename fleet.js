// ============================================================
// Violet - your computers working together
//
//  - Wake-on-LAN: sends the "magic packet" that wakes a sleeping
//    computer on the same home network (needs Wake-on-LAN turned on
//    in that computer's BIOS / network card settings).
//  - Remembers your other Violet computers (name, OS, network card
//    address) so a sleeping one can still be found and woken.
//  - Lets Violet act on another computer: "restart the server",
//    "how busy is my gaming PC", "ask the laptop to ...".
//    Computers only accept this from the SAME Tailscale account
//    (checked by Tailscale itself, see remote.js sameAccount()).
// ============================================================
const os = require('os');
const dgram = require('dgram');
const https = require('https');

/** This computer's real network cards (no Tailscale / VPN / loopback). */
function lanCards() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/tailscale|utun|wg|zt|docker|veth|vbox|vmnet|hyper-v|loopback/i.test(name)) continue;
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4' || !a.mac || /^(00:){5}00$/.test(a.mac)) continue;
      if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address)) continue;   // Tailscale range
      out.push({ name, mac: a.mac.toLowerCase(), ip: a.address, netmask: a.netmask });
    }
  }
  return out;
}

function broadcastOf(ip, mask) {
  const a = ip.split('.').map(Number), m = mask.split('.').map(Number);
  return a.map((x, i) => (x & m[i]) | (~m[i] & 255)).join('.');
}

/** What another device needs to wake this computer later. */
function wakeInfo() {
  const cards = lanCards();
  return { macs: [...new Set(cards.map(c => c.mac))], lan: cards.map(c => broadcastOf(c.ip, c.netmask)) };
}

function validMac(m) { return /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(m || '')); }

/** Send magic packets for these MAC addresses on every local network. */
function wake(macs) {
  const list = [...new Set((macs || []).filter(validMac).map(m => m.toLowerCase()))].slice(0, 8);
  if (!list.length) return Promise.reject(new Error('No network card address known for that computer yet. Open it once while it is awake.'));
  const targets = new Set(['255.255.255.255', ...lanCards().map(c => broadcastOf(c.ip, c.netmask))]);
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let sent = 0, pending = 0;
    const finish = () => { try { sock.close(); } catch { } resolve({ ok: sent > 0, sent, networks: [...targets] }); };
    sock.on('error', finish);
    sock.bind(() => {
      sock.setBroadcast(true);
      for (const mac of list) {
        const hex = Buffer.from(mac.replace(/[:-]/g, ''), 'hex');
        const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(hex)]);
        for (const host of targets) for (const port of [9, 7]) {
          pending++;
          sock.send(packet, port, host, (err) => { if (!err) sent++; if (--pending === 0) finish(); });
        }
      }
      if (!pending) finish();
    });
  });
}

/** HTTPS JSON request to another computer over Tailscale. */
function call(host, path, body, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({ host, path, method: data ? 'POST' : 'GET', timeout,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      let txt = '';
      res.on('data', (c) => { txt += c; if (txt.length > 200000) req.destroy(); });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(txt); } catch { }
        if (res.statusCode >= 400) reject(new Error((j && j.error) || `That computer said ${res.statusCode}.`));
        else resolve(j || {});
      });
    });
    req.on('timeout', () => req.destroy(new Error('That computer took too long to answer.')));
    req.on('error', (e) => reject(e));
    if (data) req.write(data);
    req.end();
  });
}

const SYSTEM = ['volumeUp', 'volumeDown', 'mute', 'playPause', 'next', 'previous', 'lock', 'sleep', 'restart', 'shutdown', 'cancelShutdown'];

/**
 * Fleet: known computers + actions on them.
 * opts: getSettings, saveSettings, findPeers (main.js), log
 */
class Fleet {
  constructor(opts) { Object.assign(this, opts); }

  get known() { const s = this.getSettings(); return s.knownComputers || (s.knownComputers = {}); }

  /** Merge freshly found peers into the remembered list. */
  remember(peers) {
    const k = this.known; let changed = false;
    for (const p of peers) {
      const host = new URL(p.url).host;
      const prev = k[host] || {};
      const next = { name: p.name || prev.name || host.split('.')[0], os: p.os || prev.os || '', version: p.version || prev.version || '',
        macs: (p.wake && p.wake.macs && p.wake.macs.length ? p.wake.macs : prev.macs) || [], lastSeen: Date.now() };
      if (JSON.stringify(next.macs) !== JSON.stringify(prev.macs) || next.name !== prev.name || next.version !== prev.version || !prev.lastSeen || Date.now() - prev.lastSeen > 3600000) changed = true;
      k[host] = next;
    }
    if (changed) this.saveSettings();
  }

  /** Online peers + remembered offline ones. */
  async list() {
    const online = await this.findPeers();
    this.remember(online);
    const onlineHosts = new Set(online.map(p => new URL(p.url).host));
    const offline = Object.entries(this.known).filter(([h]) => !onlineHosts.has(h))
      .map(([host, c]) => ({ url: `https://${host}/`, name: c.name, os: c.os, version: c.version, online: false, canWake: (c.macs || []).length > 0 }));
    return [...online.map(p => ({ ...p, online: true, wake: undefined, canWake: !!(p.wake && p.wake.macs && p.wake.macs.length) })), ...offline];
  }

  /** Find a computer by (part of) its name. */
  async find(name) {
    const want = String(name || '').trim().toLowerCase();
    if (!want) throw new Error('Which computer?');
    const all = await this.list();
    const host = (c) => new URL(c.url).host.toLowerCase();
    return all.find(c => c.name.toLowerCase() === want || host(c).split('.')[0] === want)
      || all.find(c => c.name.toLowerCase().includes(want) || host(c).includes(want))
      || null;
  }

  /** Wake a remembered computer (by host or MAC list). */
  wakeHost(host, macs) {
    const k = this.known[String(host || '').toLowerCase()] || this.known[host];
    return wake((macs && macs.length ? macs : (k && k.macs)) || []);
  }

  /**
   * Do something on another computer. Returns a short sentence for the user.
   * action: one of SYSTEM, 'wake', 'status', 'ask' (text = question/task)
   */
  async act(name, action, text) {
    const c = await this.find(name);
    if (!c) throw new Error(`I don't see a Violet computer called "${name}". Is it on with Violet running?`);
    const host = new URL(c.url).host;
    if (action === 'wake') {
      if (c.online) return `${c.name} is already awake.`;
      const r = await this.wakeHost(host);
      return r.ok ? `Sent the wake-up signal to ${c.name}. It can take up to a minute to come online.` : `Couldn't send the wake-up signal to ${c.name}.`;
    }
    if (!c.online) throw new Error(`${c.name} is offline.${this.known[host] && (this.known[host].macs || []).length ? ' Ask me to wake it first.' : ''}`);
    if (action === 'status') {
      const s = await call(host, '/api/stats');
      return `${c.name}: ${s.summary || 'no stats'}`;
    }
    if (action === 'ask') {
      const r = await call(host, '/api/fleet', { action: 'ask', text: String(text || '').slice(0, 2000), from: os.hostname() }, 180000);
      return `${c.name} says: ${r.text || '(no answer)'}`;
    }
    if (!SYSTEM.includes(action)) throw new Error(`I can't do "${action}" on another computer.`);
    await call(host, '/api/fleet', { action, from: os.hostname() });
    const said = { restart: 'is restarting in 15 seconds', shutdown: 'is shutting down in 15 seconds', sleep: 'is going to sleep', lock: 'is locked',
      cancelShutdown: 'cancelled its restart / shutdown' }[action] || `did "${action}"`;
    return `${c.name} ${said}.`;
  }
}

module.exports = { Fleet, wake, wakeInfo, lanCards, SYSTEM, call };
