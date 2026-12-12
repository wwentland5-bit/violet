// ============================================================
// Violet — free calls to YOU through Linphone (SIP)
//
// Violet signs in to its own free Linphone account and calls YOUR
// Linphone account. Your iPhone rings like a real call (the Linphone
// app wakes up through its push notifications). Calls between two
// Linphone accounts are free.
//
// What's inside (no extra programs needed):
//  • SIP over TLS (encrypted signalling) with digest sign-in (MD5 or
//    SHA-256), INVITE / ACK / BYE / CANCEL.
//  • Audio as G.711 µ-law (PCMU, 8 kHz) over RTP. Violet's voice is
//    Piper; your speech goes to Violet's speech model on this PC.
//  • Home-router friendly: Violet sends audio first so the server's
//    media relay can send audio back to the same port.
// Note: call audio is not encrypted (most third-party SIP clients
// can't do Linphone's encryption), so in the Linphone app set call
// encryption to "None" or not mandatory.
// ============================================================
const tls = require('tls');
const dgram = require('dgram');
const dns = require('dns').promises;
const os = require('os');
const crypto = require('crypto');

const rand = (n = 8) => crypto.randomBytes(n).toString('hex');

// ---------- G.711 µ-law ----------
function linearToUlaw(sample) {
  const BIAS = 0x84, CLIP = 32635;
  let sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}
function ulawToLinear(u) {
  u = ~u & 0xff;
  const sign = u & 0x80, exponent = (u >> 4) & 0x07, mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  return sign ? -sample : sample;
}

/** Read a 16-bit PCM mono WAV (Piper output): returns { rate, samples:Int16Array }. */
function readWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let off = 12, rate = 22050, channels = 1, bits = 16;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') { channels = buf.readUInt16LE(off + 10); rate = buf.readUInt32LE(off + 12); bits = buf.readUInt16LE(off + 22); }
    if (id === 'data') {
      if (bits !== 16) throw new Error('Only 16-bit WAV is supported');
      const n = Math.floor(Math.min(size, buf.length - off - 8) / 2 / channels);
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(off + 8 + i * 2 * channels);
      return { rate, samples };
    }
    off += 8 + size + (size % 2);
  }
  throw new Error('WAV has no audio data');
}

/** Linear-interpolation resample (fine for speech at these rates). */
function resample(samples, from, to) {
  if (from === to) return samples;
  const out = new Int16Array(Math.floor(samples.length * to / from));
  const ratio = from / to;
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio, j = Math.floor(pos), f = pos - j;
    const a = samples[j] || 0, b = samples[j + 1] !== undefined ? samples[j + 1] : a;
    out[i] = Math.round(a + (b - a) * f);
  }
  return out;
}

/** 16 kHz mono 16-bit WAV bytes (for Violet's speech model). */
function wavBytes(samples, rate) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

// ---------- SIP message helpers ----------
function parseMessage(text) {
  const [head, ...rest] = text.split('\r\n\r\n');
  const body = rest.join('\r\n\r\n');
  const lines = head.split('\r\n');
  const first = lines.shift();
  const headers = {};
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim();
    (headers[k] = headers[k] || []).push(v);
  }
  const m = /^SIP\/2\.0 (\d{3}) ?(.*)$/.exec(first);
  return m ? { status: Number(m[1]), reason: m[2], headers, body } : { method: first.split(' ')[0], uri: first.split(' ')[1], headers, body };
}
const h1 = (msg, name) => (msg.headers[name] || [])[0] || '';

/** Digest response (RFC 2617 / RFC 8760: MD5 or SHA-256, qop=auth). */
function digestHeader(challenge, { user, password, method, uri }) {
  const params = {};
  challenge.replace(/(\w+)=("([^"]*)"|[^,\s]+)/g, (_, k, __, q, ) => { params[k.toLowerCase()] = q !== undefined ? q : __; return ''; });
  const algo = /sha-256/i.test(params.algorithm || '') ? 'sha256' : 'md5';
  const H = (s) => crypto.createHash(algo).update(s).digest('hex');
  const ha1 = H(`${user}:${params.realm}:${password}`);
  const ha2 = H(`${method}:${uri}`);
  const qop = params.qop ? params.qop.split(',').map(s => s.trim()).find(q => q === 'auth') : null;
  const nc = '00000001', cnonce = rand(8);
  const response = qop ? H(`${ha1}:${params.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${params.nonce}:${ha2}`);
  let out = `Digest username="${user}", realm="${params.realm}", nonce="${params.nonce}", uri="${uri}", response="${response}"`;
  if (params.algorithm) out += `, algorithm=${params.algorithm}`;
  if (params.opaque) out += `, opaque="${params.opaque}"`;
  if (qop) out += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  return out;
}

/** This PC's LAN IPv4 address (for SDP/Contact; the server's NAT helper fixes the rest). */
function localIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}

/** sip:user@domain → { user, domain }; also accepts "user" (Linphone default domain). */
function parseAddress(addr, defaultDomain) {
  const s = String(addr || '').trim().replace(/^sips?:/i, '').replace(/[<>]/g, '');
  const m = /^([A-Za-z0-9._+-]{1,64})(?:@([A-Za-z0-9.-]{3,253}))?$/.exec(s);
  return m ? { user: m[1], domain: m[2] || defaultDomain } : null;
}

// ============================================================
class SipCaller {
  /**
   * @param {object} o
   * @param {() => object} o.getSettings  sipUser, sipPassword, sipDomain, sipServer, sipCallTo
   * @param {(text: string) => Promise<string>} o.speakFile   Piper WAV path
   * @param {(wav: Uint8Array) => Promise<string>} o.transcribe
   * @param {(prompt: string) => Promise<string>} o.think     Claude, plain text
   * @param {(e: object) => void} o.onEvent
   * @param {object} [o.test]  { host, port, insecure } for local tests only
   */
  constructor(o) {
    Object.assign(this, o);
    this.call = null;
    this.history = [];
    this.lastCallAt = 0;
  }
  get s() { return this.getSettings(); }

  configured() {
    const s = this.s;
    return !!(s.sipUser && s.sipPassword && s.sipCallTo);
  }

  status() {
    const c = this.call;
    return { configured: this.configured(), active: !!c, state: c ? c.state : 'idle', reason: c ? c.reason : null, transcript: c ? c.transcript.slice(-20) : [] };
  }

  emit(type, extra = {}) { this.onEvent({ type, ...extra, status: this.status() }); }

  async resolveServer(domain) {
    if (this.test) return { host: this.test.host, port: this.test.port };
    const manual = String(this.s.sipServer || '').trim();
    if (manual) { const [host, port] = manual.split(':'); return { host, port: Number(port) || 5061 }; }
    try {
      const srv = (await dns.resolveSrv(`_sips._tcp.${domain}`)).sort((a, b) => a.priority - b.priority || b.weight - a.weight)[0];
      if (srv) return { host: srv.name, port: srv.port };
    } catch { /* no SRV record */ }
    return { host: domain, port: 5061 };
  }

  /**
   * Call you. `reason` is what Violet says first ("Your download finished");
   * `context` is private background for the conversation.
   */
  async callMe(reason, context = '') {
    if (!this.configured()) throw new Error('Free calls aren\'t set up yet: Settings → Phone & calls → "Violet calls you".');
    if (this.call) throw new Error('Violet is already on a call with you.');
    if (Date.now() - this.lastCallAt < 60 * 1000) throw new Error('Violet just called you. Try again in a minute.');
    const day = new Date().toDateString();
    this.history = this.history.filter(t => new Date(t).toDateString() === day);
    if (this.history.length >= 30) throw new Error('Daily limit reached (30 calls).');
    this.lastCallAt = Date.now();
    this.history.push(Date.now());

    const s = this.s;
    const domain = String(s.sipDomain || 'sip.linphone.org').trim();
    const to = parseAddress(s.sipCallTo, domain);
    if (!to) throw new Error('Your Linphone address looks wrong (like sip:yourname@sip.linphone.org).');
    const c = this.call = {
      id: rand(6), reason: String(reason || '').slice(0, 400), context: String(context || '').slice(0, 2000),
      state: 'connecting', transcript: [], callId: `${rand(12)}@violet`, fromTag: rand(6), cseq: 1,
      user: String(s.sipUser).trim(), password: String(s.sipPassword), domain, to,
      speaking: false, ended: false
    };
    this.emit('call');
    try {
      await this.connect(c);
      await this.openRtp(c);
      await this.invite(c);
    } catch (err) {
      this.finish(c, err.message);
      throw err;
    }
    return c.id;
  }

  // ---------- Transport ----------
  async connect(c) {
    const { host, port } = await this.resolveServer(c.domain);
    await new Promise((resolve, reject) => {
      const sock = tls.connect({ host, port, servername: this.test ? undefined : host, rejectUnauthorized: !(this.test && this.test.insecure) }, () => resolve());
      sock.setTimeout(15000, () => sock.destroy(new Error('Connection to the Linphone server timed out')));
      sock.once('error', reject);
      c.sock = sock;
    });
    c.sock.setTimeout(0);
    c.sock.on('error', (err) => this.finish(c, `Connection lost: ${err.message}`));
    c.sock.on('close', () => { if (!c.ended) this.finish(c, 'The connection closed.'); });
    c.local = { ip: localIp(), port: c.sock.localPort };
    let buf = '';
    c.sock.on('data', (d) => {
      buf += d.toString('utf8');
      // Frame messages by Content-Length; ignore keep-alive CRLFs
      for (;;) {
        buf = buf.replace(/^(\r\n)+/, '');
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) break;
        const len = Number((/\r\ncontent-length:\s*(\d+)/i.exec(buf.slice(0, end + 2)) || [])[1] || 0);
        if (buf.length < end + 4 + len) break;
        const msg = buf.slice(0, end + 4 + len);
        buf = buf.slice(end + 4 + len);
        this.onSip(c, parseMessage(msg));
      }
    });
    c.keepAlive = setInterval(() => { try { c.sock.write('\r\n\r\n'); } catch { /* closed */ } }, 25000);
  }

  send(c, text) { c.sock.write(text); }

  // ---------- Audio (RTP, PCMU) ----------
  async openRtp(c) {
    c.rtp = dgram.createSocket('udp4');
    await new Promise((resolve, reject) => { c.rtp.once('error', reject); c.rtp.bind(0, resolve); });
    c.rtpPort = c.rtp.address().port;
    c.seq = crypto.randomInt(0, 65535);
    c.ts = crypto.randomInt(0, 2 ** 31);
    c.ssrc = crypto.randomBytes(4).readUInt32BE(0);
    c.outQueue = [];      // µ-law frames of 160 bytes (20 ms)
    c.inFrames = [];      // PCM 8 kHz Int16Array chunks of what you say
    c.rtp.on('message', (pkt, rinfo) => {
      if (pkt.length < 12 || (pkt[0] >> 6) !== 2) return;
      const pt = pkt[1] & 0x7f;
      if (pt !== 0) return; // only PCMU audio
      if (!c.remoteRtp) c.remoteRtp = { address: rinfo.address, port: rinfo.port };
      const cc = pkt[0] & 0x0f;
      const payload = pkt.subarray(12 + cc * 4);
      const pcm = new Int16Array(payload.length);
      for (let i = 0; i < payload.length; i++) pcm[i] = ulawToLinear(payload[i]);
      this.onAudio(c, pcm);
    });
  }

  sdp(c) {
    const ip = c.local.ip;
    return ['v=0', `o=violet ${Date.now()} 1 IN IP4 ${ip}`, 's=Violet', `c=IN IP4 ${ip}`, 't=0 0',
      `m=audio ${c.rtpPort} RTP/AVP 0 101`, 'a=rtpmap:0 PCMU/8000', 'a=rtpmap:101 telephone-event/8000', 'a=fmtp:101 0-15', 'a=ptime:20', 'a=sendrecv', ''].join('\r\n');
  }

  startMedia(c) {
    // Send one 20 ms frame every 20 ms: Violet's voice from the queue, else silence.
    // Sending first also opens the path through home routers/media relays.
    const silence = Buffer.alloc(160, 0xff);
    let next = Date.now();
    const tick = () => {
      if (c.ended) return;
      const frame = c.outQueue.length ? c.outQueue.shift() : silence;
      const pkt = Buffer.alloc(12 + 160);
      pkt[0] = 0x80; pkt[1] = 0;
      pkt.writeUInt16BE(c.seq & 0xffff, 2); pkt.writeUInt32BE(c.ts >>> 0, 4); pkt.writeUInt32BE(c.ssrc >>> 0, 8);
      frame.copy(pkt, 12);
      c.seq++; c.ts = (c.ts + 160) >>> 0;
      const dest = c.remoteRtp || c.mediaTarget;
      if (dest) c.rtp.send(pkt, dest.port, dest.address, () => {});
      if (c.speaking && !c.outQueue.length) { c.speaking = false; c.speechDone && c.speechDone(); }
      next += 20;
      c.mediaTimer = setTimeout(tick, Math.max(0, next - Date.now()));
    };
    tick();
  }

  /** Queue Violet's words as call audio; resolves when they've been sent. */
  async say(c, text) {
    if (c.ended || !text.trim()) return;
    c.transcript.push({ who: 'violet', text });
    this.emit('call');
    const file = await this.speakFile(text);
    const { rate, samples } = readWav(require('fs').readFileSync(file));
    const pcm8 = resample(samples, rate, 8000);
    for (let i = 0; i < pcm8.length; i += 160) {
      const f = Buffer.alloc(160, 0xff);
      for (let j = 0; j < 160 && i + j < pcm8.length; j++) f[j] = linearToUlaw(pcm8[i + j]);
      c.outQueue.push(f);
    }
    c.speaking = true;
    await new Promise((resolve) => { c.speechDone = resolve; });
    c.inFrames = []; c.heard = false; c.quietMs = 0; // ignore anything picked up while Violet talked
  }

  // ---------- Listening: end-of-speech detection on your audio ----------
  onAudio(c, pcm) {
    if (c.state !== 'talking' || c.speaking || c.thinking) return;
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / pcm.length);
    const ms = (pcm.length / 8000) * 1000;
    if (rms > 700) { c.heard = true; c.quietMs = 0; }
    if (c.heard) {
      c.inFrames.push(pcm);
      if (rms <= 700) c.quietMs += ms;
      const total = c.inFrames.reduce((n, f) => n + f.length, 0) / 8;
      if (c.quietMs > 900 || total > 25000) this.turn(c);
    } else {
      c.idleMs = (c.idleMs || 0) + ms;
      if (c.idleMs > 20000) { c.idleMs = 0; this.reply(c, '(silence)'); }
    }
  }

  async turn(c) {
    const chunks = c.inFrames;
    c.inFrames = []; c.heard = false; c.quietMs = 0; c.idleMs = 0;
    const n = chunks.reduce((k, f) => k + f.length, 0);
    if (n < 8000 * 0.4) return; // under 0.4 s: a cough or click
    const all = new Int16Array(n);
    let off = 0;
    for (const f of chunks) { all.set(f, off); off += f.length; }
    c.thinking = true;
    try {
      const text = (await this.transcribe(new Uint8Array(wavBytes(resample(all, 8000, 16000), 16000)))).trim();
      if (text) { c.transcript.push({ who: 'you', text }); this.emit('call'); await this.reply(c, text); }
    } catch { /* speech model hiccup: keep listening */ } finally { c.thinking = false; }
  }

  async reply(c, heard) {
    c.thinking = true;
    const lines = c.transcript.map(t => `${t.who === 'violet' ? 'Violet' : 'Wyatt'}: ${t.text}`).join('\n');
    const prompt = 'You are Violet, the user\'s personal AI assistant, on a phone call YOU placed to the user (your owner) because they asked you to. ' +
      `Why you called: ${c.reason || 'to check in'}\n` + (c.context ? `Background (private): ${c.context}\n` : '') +
      'Reply with ONLY your next spoken words: 1-3 short, natural sentences. No markdown, lists or emojis. ' +
      'If they say bye, thanks that\'s all, or seem done, say a quick goodbye and add <end_call/>. ' +
      (heard === '(silence)' ? 'They have been quiet for a while: ask if they\'re still there, or say goodbye and add <end_call/> if you already asked.\n' : '') +
      `\nCall so far:\n${lines}\n\nViolet:`;
    let text = '';
    try { text = await this.think(prompt); } catch { text = 'Sorry, I\'m having trouble thinking right now. I\'ll text you instead. Bye! <end_call/>'; }
    c.thinking = false;
    const end = /<end_call\s*\/?>/i.test(text);
    await this.say(c, text.replace(/<[^>]+>/g, '').trim() || 'Okay, bye!');
    if (end) this.hangup();
  }

  // ---------- SIP signalling ----------
  requestHeaders(c, method, uri, extra = []) {
    const branch = `z9hG4bK${rand(8)}`;
    c.lastBranch = method === 'INVITE' ? branch : c.lastBranch;
    return [
      `${method} ${uri} SIP/2.0`,
      `Via: SIP/2.0/TLS ${c.local.ip}:${c.local.port};rport;branch=${method === 'CANCEL' ? c.inviteBranch : branch};alias`,
      'Max-Forwards: 70',
      `From: "Violet" <sip:${c.user}@${c.domain}>;tag=${c.fromTag}`,
      `To: <sip:${c.to.user}@${c.to.domain}>${c.toTag ? `;tag=${c.toTag}` : ''}`,
      `Call-ID: ${c.callId}`,
      ...extra,
      'User-Agent: Violet'
    ];
  }

  invite(c, auth) {
    const uri = `sip:${c.to.user}@${c.to.domain}`;
    const body = this.sdp(c);
    const lines = this.requestHeaders(c, 'INVITE', uri, [
      `CSeq: ${c.cseq} INVITE`,
      `Contact: <sip:${c.user}@${c.local.ip}:${c.local.port};transport=tls>`,
      'Allow: INVITE, ACK, CANCEL, BYE, OPTIONS',
      'Content-Type: application/sdp',
      ...(auth ? [auth] : [])
    ]);
    c.inviteBranch = /branch=([^;]+)/.exec(lines[1])[1];
    c.inviteUri = uri;
    this.send(c, `${lines.join('\r\n')}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    c.state = 'ringing';
    this.emit('call');
    // No answer in 45 s: cancel
    clearTimeout(c.ringTimer);
    c.ringTimer = setTimeout(() => { if (c.state === 'ringing') { this.cancel(c); this.finish(c, 'No answer.'); } }, 45000);
  }

  ackFor(c, msg, ok) {
    // ACK for a 2xx is a new transaction to the Contact; for an error it reuses the INVITE branch
    const target = ok ? ((/<([^>]+)>/.exec(h1(msg, 'contact')) || [])[1] || c.inviteUri) : c.inviteUri;
    const routes = ok ? (msg.headers['record-route'] || []).slice().reverse() : [];
    c.routes = routes;
    c.remoteTarget = target;
    const lines = [
      `ACK ${target} SIP/2.0`,
      `Via: SIP/2.0/TLS ${c.local.ip}:${c.local.port};rport;branch=${ok ? `z9hG4bK${rand(8)}` : c.inviteBranch};alias`,
      'Max-Forwards: 70',
      `From: "Violet" <sip:${c.user}@${c.domain}>;tag=${c.fromTag}`,
      `To: ${h1(msg, 'to')}`,
      `Call-ID: ${c.callId}`,
      `CSeq: ${c.cseq} ACK`,
      ...routes.map(r => `Route: ${r}`),
      'Content-Length: 0', '', ''
    ];
    this.send(c, lines.join('\r\n'));
  }

  cancel(c) {
    if (!c.inviteBranch) return;
    const lines = this.requestHeaders(c, 'CANCEL', c.inviteUri, [`CSeq: ${c.cseq} CANCEL`]);
    this.send(c, `${lines.join('\r\n')}\r\nContent-Length: 0\r\n\r\n`);
  }

  bye(c) {
    c.cseq++;
    const lines = [
      `BYE ${c.remoteTarget || c.inviteUri} SIP/2.0`,
      `Via: SIP/2.0/TLS ${c.local.ip}:${c.local.port};rport;branch=z9hG4bK${rand(8)};alias`,
      'Max-Forwards: 70',
      `From: "Violet" <sip:${c.user}@${c.domain}>;tag=${c.fromTag}`,
      `To: <sip:${c.to.user}@${c.to.domain}>;tag=${c.toTag || ''}`,
      `Call-ID: ${c.callId}`,
      `CSeq: ${c.cseq} BYE`,
      ...(c.routes || []).map(r => `Route: ${r}`),
      'Content-Length: 0', '', ''
    ];
    this.send(c, lines.join('\r\n'));
  }

  respond(c, req, status, reason) {
    const lines = [`SIP/2.0 ${status} ${reason}`, ...(req.headers.via || []).map(v => `Via: ${v}`),
      `From: ${h1(req, 'from')}`, `To: ${h1(req, 'to')}`, `Call-ID: ${h1(req, 'call-id')}`, `CSeq: ${h1(req, 'cseq')}`, 'Content-Length: 0', '', ''];
    this.send(c, lines.join('\r\n'));
  }

  onSip(c, msg) {
    if (c.ended) return;
    if (msg.method) {
      // Requests from the other side
      if (msg.method === 'BYE') { this.respond(c, msg, 200, 'OK'); this.finish(c, null); }
      else if (msg.method === 'OPTIONS') this.respond(c, msg, 200, 'OK');
      else if (msg.method !== 'ACK') this.respond(c, msg, 501, 'Not Implemented');
      return;
    }
    const cseqMethod = (h1(msg, 'cseq').split(' ')[1] || '').toUpperCase();
    if (cseqMethod !== 'INVITE') return;
    const st = msg.status;
    if (st === 401 || st === 407) {
      this.ackFor(c, msg, false);
      if (c.authTried) { this.finish(c, 'Linphone sign-in failed: check Violet\'s Linphone username and password.'); return; }
      c.authTried = true;
      const chal = h1(msg, st === 401 ? 'www-authenticate' : 'proxy-authenticate');
      const header = digestHeader(chal, { user: c.user, password: c.password, method: 'INVITE', uri: `sip:${c.to.user}@${c.to.domain}` });
      c.cseq++;
      this.invite(c, `${st === 401 ? 'Authorization' : 'Proxy-Authorization'}: ${header}`);
    } else if (st >= 100 && st < 200) {
      if (st === 180 || st === 183) { c.state = 'ringing'; this.emit('call'); }
    } else if (st >= 200 && st < 300) {
      clearTimeout(c.ringTimer);
      c.toTag = (/;tag=([^;>\s]+)/.exec(h1(msg, 'to')) || [])[1] || '';
      const sdp = msg.body || '';
      const ip = (/c=IN IP4 (\S+)/.exec(sdp) || [])[1];
      const port = Number((/m=audio (\d+)/.exec(sdp) || [])[1]);
      if (!/RTP\/AVP[^\r\n]*\b0\b/.test(sdp)) { this.ackFor(c, msg, true); this.hangup(); this.finish(c, 'Your Linphone app didn\'t accept plain audio. Set call encryption to "None" in Linphone settings.'); return; }
      this.ackFor(c, msg, true);
      c.mediaTarget = ip && port ? { address: ip, port } : null;
      c.state = 'talking';
      this.emit('call');
      this.startMedia(c);
      this.say(c, `Hey, it's Violet. ${c.reason || 'Just checking in.'}`).catch(() => {});
    } else if (st >= 300) {
      this.ackFor(c, msg, false);
      const why = st === 486 || st === 600 || st === 603 ? 'You declined or were busy.' : st === 480 || st === 408 ? 'Your Linphone app didn\'t answer (is it signed in?).'
        : st === 404 ? 'That Linphone address doesn\'t exist.' : st === 488 ? 'Your Linphone app needs call encryption set to "None".' : `The call failed (${st} ${msg.reason}).`;
      this.finish(c, why);
    }
  }

  hangup() {
    const c = this.call;
    if (!c || c.ended) return;
    if (c.state === 'talking') { try { this.bye(c); } catch { /* closed */ } }
    else if (c.state === 'ringing') { try { this.cancel(c); } catch { /* closed */ } }
    setTimeout(() => this.finish(c, null), 300);
  }

  finish(c, error) {
    if (c.ended) return;
    c.ended = true;
    clearTimeout(c.ringTimer); clearTimeout(c.mediaTimer); clearInterval(c.keepAlive);
    try { c.rtp && c.rtp.close(); } catch { /* closed */ }
    try { c.sock && c.sock.end(); } catch { /* closed */ }
    if (c.speechDone) c.speechDone(); // don't leave a reply waiting on audio that will never play
    c.state = 'ended';
    c.error = error || null;
    if (this.call === c) this.call = null;
    this.onEvent({ type: 'call-ended', error: c.error, reason: c.reason, transcript: c.transcript, status: this.status() });
  }
}

module.exports = { SipCaller, digestHeader, linearToUlaw, ulawToLinear, readWav, resample, parseAddress, parseMessage };
