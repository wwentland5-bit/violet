// ============================================================
// Meshtastic bridge: read and send mesh text messages through a
// Meshtastic node on your Wi-Fi (like a Heltec V4), using the node's
// HTTP API (/api/v1/fromradio and /api/v1/toradio, protobuf).
//
// "Ask Violet over the mesh": a node you mark as yours can send a direct
// message (or a channel message starting with "violet") and Violet answers
// it as a short direct message. Works with no cell service, as long as the
// mesh reaches the node at home.
//
// The few protobuf messages needed are encoded by hand below (no libraries).
// ============================================================
const http = require('http');
const https = require('https');
const fs = require('fs');

const BROADCAST = 0xFFFFFFFF;
const TEXT_APP = 1;          // PortNum.TEXT_MESSAGE_APP

// ---------- tiny protobuf ----------
function varint(n) { const b = []; n = BigInt(n); do { let x = Number(n & 127n); n >>= 7n; if (n) x |= 128; b.push(x); } while (n); return Buffer.from(b); }
const key = (f, wt) => varint((f << 3) | wt);
const pVarint = (f, v) => Buffer.concat([key(f, 0), varint(v)]);
const pFixed32 = (f, v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return Buffer.concat([key(f, 5), b]); };
const pBytes = (f, buf) => Buffer.concat([key(f, 2), varint(buf.length), buf]);
/** Decode one message into {field: [values]} (length-delimited values stay Buffers) */
function decode(buf) {
  const out = {}; let o = 0;
  const rv = () => { let n = 0n, s = 0n, b; do { if (o >= buf.length) throw new Error('truncated'); b = buf[o++]; n |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return n; };
  while (o < buf.length) {
    const k = Number(rv()), f = k >> 3, wt = k & 7;
    let v;
    if (wt === 0) v = Number(rv());
    else if (wt === 5) { v = buf.readUInt32LE(o); o += 4; }
    else if (wt === 1) { v = buf.subarray(o, o + 8); o += 8; }
    else if (wt === 2) { const len = Number(rv()); v = buf.subarray(o, o + len); o += len; }
    else throw new Error('wire type ' + wt);
    (out[f] = out[f] || []).push(v);
  }
  return out;
}
const one = (m, f) => (m[f] || [])[0];
const str = (b) => b ? Buffer.from(b).toString('utf8') : '';

/** ToRadio{want_config_id = 3} */
const wantConfig = (id) => pVarint(3, id);
/** ToRadio{packet = 1: MeshPacket{to=2, channel=3, decoded=4: Data{portnum=1, payload=2}, id=6, want_ack=10}} */
function textPacket(text, to = BROADCAST, channel = 0) {
  const data = Buffer.concat([pVarint(1, TEXT_APP), pBytes(2, Buffer.from(text, 'utf8'))]);
  const pkt = Buffer.concat([pFixed32(2, to), channel ? pVarint(3, channel) : Buffer.alloc(0), pBytes(4, data), pFixed32(6, (Math.random() * 0xFFFFFFFF) >>> 0), to !== BROADCAST ? pVarint(10, 1) : Buffer.alloc(0)]);
  return pBytes(1, pkt);
}
/** FromRadio → {kind, ...} */
function parseFromRadio(buf) {
  const m = decode(buf);
  if (m[2]) {   // MeshPacket
    const p = decode(m[2][0]);
    const res = { kind: 'packet', from: one(p, 1) >>> 0, to: one(p, 2) >>> 0, channel: one(p, 3) || 0, id: one(p, 6), rxTime: one(p, 7) };
    if (p[4]) { const d = decode(p[4][0]); res.portnum = one(d, 1) || 0; res.payload = one(d, 2) || Buffer.alloc(0); }
    return res;
  }
  if (m[3]) return { kind: 'myInfo', myNodeNum: one(decode(m[3][0]), 1) >>> 0 };
  if (m[4]) {
    const n = decode(m[4][0]); const u = n[2] ? decode(n[2][0]) : {};
    return { kind: 'node', num: one(n, 1) >>> 0, id: str(one(u, 1)), longName: str(one(u, 2)), shortName: str(one(u, 3)) };
  }
  if (m[7]) return { kind: 'configDone', id: one(m, 7) };
  return { kind: 'other' };
}
const nodeId = (num) => '!' + (num >>> 0).toString(16).padStart(8, '0');

class MeshBridge {
  /** opts: file, getSettings(), notify(title, message, level), ask(text, fromName) → Promise<string>, onChange() */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { messages: [], nodes: {}, mine: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    this.connected = false; this.error = ''; this.myNodeNum = 0; this.lastAsk = 0;
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ messages: this.data.messages.slice(-300), nodes: this.data.nodes, mine: this.data.mine })); } catch { } }
  cfg() { const s = this.getSettings(); return { on: !!s.meshOn, host: String(s.meshHost || '').trim(), https: !!s.meshHttps, ask: s.meshAsk !== false, alerts: s.meshAlerts !== false }; }

  request(method, path, body) {
    const c = this.cfg();
    const lib = c.https ? https : http;
    return new Promise((resolve, reject) => {
      const req = lib.request({ host: c.host, port: c.https ? 443 : 80, path, method, timeout: 8000, rejectUnauthorized: false,
        headers: { 'Content-Type': 'application/x-protobuf', ...(body ? { 'Content-Length': body.length } : {}) } }, (res) => {
        const parts = []; res.on('data', (d) => parts.push(d));
        res.on('end', () => res.statusCode >= 400 ? reject(new Error(`The node said ${res.statusCode}.`)) : resolve(Buffer.concat(parts)));
      });
      req.on('timeout', () => req.destroy(new Error('The node didn\'t answer. Check its IP and that Wi-Fi is on in its settings.')));
      req.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' ? 'The node refused the connection (is its Wi-Fi/web server on?)' : e.code === 'EHOSTUNREACH' || e.code === 'ETIMEDOUT' ? 'Can\'t reach the node. Check its IP address.' : e.message)));
      if (body) req.write(body);
      req.end();
    });
  }

  async start() {
    this.stop();
    const c = this.cfg();
    if (!c.on || !c.host) { this.connected = false; this.change(); return; }
    this.running = true;
    try {
      await this.request('PUT', '/api/v1/toradio', wantConfig(Math.floor(Math.random() * 1e9)));
      this.connected = true; this.error = '';
    } catch (e) { this.connected = false; this.error = e.message; this.change(); this.retry = setTimeout(() => this.start(), 60000); return; }
    this.change();
    this.loop();
  }
  stop() { this.running = false; clearTimeout(this.retry); clearTimeout(this.next); }
  async loop() {
    if (!this.running) return;
    let got = 0;
    try {
      for (let i = 0; i < 50 && this.running; i++) {
        const buf = await this.request('GET', '/api/v1/fromradio?all=false');
        if (!buf.length) break;
        got++;
        try { this.handle(parseFromRadio(buf)); } catch { /* a message type we don't read */ }
      }
      if (!this.connected) { this.connected = true; this.error = ''; this.change(); }
    } catch (e) {
      if (this.connected || this.error !== e.message) { this.connected = false; this.error = e.message; this.change(); }
    }
    this.next = setTimeout(() => this.loop(), got ? 300 : this.connected ? 2000 : 30000);
  }
  change() { if (this.onChange) this.onChange(this.view()); }

  name(num) { const n = this.data.nodes[num >>> 0]; return n ? (n.longName || n.shortName || nodeId(num)) : nodeId(num); }
  handle(ev) {
    if (ev.kind === 'myInfo') { this.myNodeNum = ev.myNodeNum; return; }
    if (ev.kind === 'node') { this.data.nodes[ev.num] = { num: ev.num, id: ev.id || nodeId(ev.num), longName: ev.longName, shortName: ev.shortName, seen: Date.now() }; this.save(); return; }
    if (ev.kind !== 'packet' || ev.portnum !== TEXT_APP) return;
    if (ev.from === this.myNodeNum) return;
    const text = str(ev.payload);
    const dm = ev.to === this.myNodeNum && this.myNodeNum !== 0;
    const msg = { id: ev.id || Date.now(), at: Date.now(), from: ev.from, fromName: this.name(ev.from), to: ev.to, dm, channel: ev.channel, text, incoming: true };
    if (this.data.messages.some(m => m.id === msg.id && m.from === msg.from)) return;     // duplicate
    this.data.messages.push(msg); this.save(); this.change();
    const c = this.cfg();
    const mine = this.data.mine.includes(ev.from >>> 0);
    const asking = mine && c.ask && (dm || /^\s*@?violet\b[\s,:]*/i.test(text));
    if (asking) this.answer(ev.from, text.replace(/^\s*@?violet\b[\s,:]*/i, ''));
    else if (c.alerts && (dm || mine) && this.notify) this.notify(`Mesh: ${msg.fromName}`, text, 'info');
  }

  async answer(from, question) {
    if (!question.trim()) return;
    if (Date.now() - this.lastAsk < 15000) { await this.send('Violet: one question at a time, try again in a few seconds.', from).catch(() => { }); return; }
    this.lastAsk = Date.now();
    let reply;
    try { reply = await this.ask(question, this.name(from)); } catch (e) { reply = 'Violet couldn\'t answer: ' + e.message; }
    reply = String(reply || 'No answer.').replace(/\s+/g, ' ').trim();
    // Mesh messages are small (about 200 bytes): send up to 3 parts, split between words
    const parts = [''];
    for (const w of reply.split(' ')) {
      const cur = parts[parts.length - 1];
      if (Buffer.byteLength(cur + ' ' + w) <= 190) parts[parts.length - 1] = cur ? cur + ' ' + w : w.slice(0, 190);
      else if (parts.length < 3) parts.push(w.slice(0, 190));
      else { parts[2] = parts[2].replace(/.?$/, '…'); break; }
    }
    for (const p of parts) { await this.send(p, from).catch(() => { }); await new Promise(r => setTimeout(r, 4000)); }
  }

  /** Send text: to a node number (direct) or the primary channel (broadcast) */
  async send(text, to = BROADCAST, channel = 0) {
    text = String(text || '').trim();
    if (!text) throw new Error('Type a message first.');
    if (Buffer.byteLength(text) > 200) throw new Error('Mesh messages max out around 200 characters.');
    if (!this.cfg().on || !this.cfg().host) throw new Error('Set up the Meshtastic node first (Settings → Tools).');
    await this.request('PUT', '/api/v1/toradio', textPacket(text, to >>> 0, channel));
    const msg = { id: Date.now(), at: Date.now(), from: this.myNodeNum, fromName: 'You', to: to >>> 0, toName: to === BROADCAST ? 'Everyone' : this.name(to), dm: to !== BROADCAST, channel, text, incoming: false };
    this.data.messages.push(msg); this.save(); this.change();
    return msg;
  }
  setMine(num, mine) {
    num = num >>> 0;
    this.data.mine = this.data.mine.filter(n => n !== num);
    if (mine) this.data.mine.push(num);
    this.save(); this.change();
  }
  view() {
    const c = this.cfg();
    return { on: c.on, host: c.host, connected: this.connected, error: this.error, myNode: this.myNodeNum ? nodeId(this.myNodeNum) : '',
      nodes: Object.values(this.data.nodes).sort((a, b) => b.seen - a.seen).slice(0, 60).map(n => ({ ...n, mine: this.data.mine.includes(n.num) })),
      messages: this.data.messages.slice(-60) };
  }
}

module.exports = { MeshBridge, textPacket, parseFromRadio, decode, wantConfig, nodeId, BROADCAST };
