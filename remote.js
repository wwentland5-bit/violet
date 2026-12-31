// ============================================================
// Violet — phone app server
//
// Serves the iPhone app (mobile/) and a small API so you can talk
// to Violet from anywhere.
//
// Security model
//  • Listens on 127.0.0.1 only: nothing on your Wi-Fi or the internet
//    can reach it directly. Tailscale Serve carries it privately (HTTPS)
//    to your own devices: `tailscale serve --bg 7777`.
//  • A phone must be paired once with a 6-digit code shown on the PC
//    (valid 10 minutes, 5 tries). Pairing gives it a long random token;
//    only a hash of the token is stored. Devices can be removed anytime.
//  • The token travels in the Authorization header (not a cookie), so
//    other websites can't make the phone send requests as you.
// ============================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MOBILE_DIR = path.join(__dirname, 'mobile');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json'
};
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

class PhoneServer {
  /**
   * @param {object} o
   * @param {() => object} o.getSettings
   * @param {() => void} o.saveSettings
   * @param {(text: string, onText: (t: string) => void) => Promise<{text: string, error?: string, cards?: object[]}>} o.chat
   * @param {(wav: Uint8Array) => Promise<string>} o.transcribe
   * @param {(text: string) => Promise<string>} o.speakFile  returns a WAV file path
   * @param {() => object} o.history  recent phone conversation
   * @param {object} o.calls  CallManager (cards, confirm, cancel, hangup)
   * @param {(e: object) => void} o.onEvent  tell the PC window (paired, etc.)
   */
  constructor(o) {
    Object.assign(this, o);
    this.server = null;
    this.port = 0;
    this.pairing = null; // { code, expires, tries }
  }

  get settings() { return this.getSettings(); }

  /**
   * Pass a model request to this computer's local AI server and stream the answer back.
   * Only the model endpoints are allowed (chat, model list), nothing else on that server.
   */
  proxyLocalAI(req, res, rest) {
    const base = this.localAI.target();                       // e.g. http://127.0.0.1:11434 or http://127.0.0.1:1234/v1
    const openai = /\/v1$/i.test(base);
    let sub = rest.replace(/^\/+/, '');
    if (openai) sub = sub.replace(/^v1\//, '');               // the asking computer adds /v1 itself
    const ok = openai ? /^(chat\/completions|models)(\?|$)/.test(sub) : /^api\/(chat|tags|show|version)(\?|$)/.test(sub);
    if (!ok || !['GET', 'POST'].includes(req.method)) return this.json(res, 403, { error: 'Not allowed.' });
    const target = new URL(base + '/' + sub);
    const mod = target.protocol === 'https:' ? require('https') : require('http');
    const headers = { 'Content-Type': req.headers['content-type'] || 'application/json' };
    const key = this.settings.localKey;
    if (openai && key) headers.Authorization = `Bearer ${key}`;   // the key never leaves this computer
    const up = mod.request(target, { method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode || 502, { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      r.pipe(res);
    });
    up.on('error', (e) => { if (!res.headersSent) this.json(res, 502, { error: 'This computer\'s local AI isn\'t running (' + e.message + ').' }); else res.end(); });
    res.on('close', () => up.destroy());
    this.onEvent({ type: 'local-share', from: String(req.headers['tailscale-user-name'] || 'another computer') });
    req.pipe(up);
  }

  /** Public facts about this computer (shown in the phone's computer list). */
  info() {
    const os = require('os');
    return { app: 'Violet', name: os.hostname(), os: ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' })[process.platform] || process.platform,
      version: this.version ? this.version() : '', serverMode: !!this.settings.serverMode, autoPair: this.settings.phoneAutoPair !== false,
      localAI: this.settings.localShare && this.settings.localModel && !this.settings.localRemote
        ? { shared: true, model: this.settings.localModel, kind: /\/v1\/?$/i.test(String(this.settings.localUrl || '')) ? 'openai' : 'ollama' } : undefined };
  }

  /** Is this request from the same Tailscale account this computer is signed into? */
  async sameAccount(req) {
    if (this.settings.phoneAutoPair === false || !this.tailnetOwner) return false;
    const login = String(req.headers['tailscale-user-login'] || '').trim().toLowerCase();
    if (!login) return false;
    try { const owner = String(await this.tailnetOwner() || '').trim().toLowerCase(); return !!owner && owner === login; }
    catch { return false; }
  }

  /** New phone token (only its hash is stored). */
  issueToken(name, how) {
    const token = crypto.randomBytes(32).toString('base64url');
    const dev = { id: crypto.randomBytes(6).toString('hex'), name: String(name || 'Phone').slice(0, 40), hash: sha(token), created: Date.now(), lastSeen: Date.now(), how };
    const s = this.settings;
    s.phoneDevices = [...(s.phoneDevices || []), dev].slice(-10);
    this.saveSettings();
    this.onEvent({ type: 'paired', name: dev.name });
    return { token, name: s.assistantName || 'Violet' };
  }

  start() {
    this.stop();
    const port = Number(this.settings.phonePort) || 7777;
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => this.json(res, 500, { error: err.message }));
    });
    this.server.on('error', (err) => { this.onEvent({ type: 'error', text: `Phone server: ${err.message}` }); this.server = null; });
    this.server.listen(port, '127.0.0.1', () => { this.port = port; this.onEvent({ type: 'status' }); });
  }

  stop() {
    if (this.server) { try { this.server.close(); } catch { /* already closed */ } }
    this.server = null;
    this.port = 0;
  }

  status() {
    return {
      running: !!this.server && !!this.port,
      port: this.port || Number(this.settings.phonePort) || 7777,
      devices: (this.settings.phoneDevices || []).map(d => ({ id: d.id, name: d.name, created: d.created, lastSeen: d.lastSeen })),
      pairing: this.pairing && this.pairing.expires > Date.now() ? { code: this.pairing.code, expires: this.pairing.expires } : null
    };
  }

  /** Show a fresh 6-digit pairing code on the PC (valid 10 minutes). */
  newPairingCode() {
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    this.pairing = { code, expires: Date.now() + 10 * 60 * 1000, tries: 0 };
    return this.status();
  }

  removeDevice(id) {
    const s = this.settings;
    s.phoneDevices = (s.phoneDevices || []).filter(d => d.id !== id);
    this.saveSettings();
    return this.status();
  }

  // ---------- HTTP plumbing ----------
  json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  }

  readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new Error('Too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  async readJson(req, limit = 64 * 1024) {
    try { return JSON.parse((await this.readBody(req, limit)).toString('utf8') || '{}'); } catch { return {}; }
  }

  /** The paired device for this request, or null. */
  device(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{30,})$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const h = sha(m[1]);
    const d = (this.settings.phoneDevices || []).find(x => x.hash && crypto.timingSafeEqual(Buffer.from(x.hash), Buffer.from(h)));
    if (d && Date.now() - (d.lastSeen || 0) > 60000) { d.lastSeen = Date.now(); this.saveSettings(); }
    return d || null;
  }

  serveFile(res, name) {
    const safe = path.normalize(name).replace(/^(\.\.[\\/])+/, '');
    const file = path.join(MOBILE_DIR, safe);
    if (!file.startsWith(MOBILE_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return this.json(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      // Always check for a newer copy: when the PC updates, the phone gets the new screens right away
      'Cache-Control': /\.(png|webmanifest)$/.test(name) ? 'max-age=3600' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      // Locked boxes for designs (custom interface / animated scene): scripts only, no network
      ...(name === 'ui-host.html' || name === 'scene.html' ? {
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:"
      } : {}),
      ...(name === 'index.html' ? {
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer'
      } : {})
    });
    fs.createReadStream(file).pipe(res);
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // ----- The app itself (no login needed to load the page) -----
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      return this.serveFile(res, p === '/' ? 'index.html' : p.slice(1));
    }

    // ----- Who is this computer? (no login: the phone app lists your computers with it) -----
    if (p === '/api/info' && req.method === 'GET') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      const info = this.info();
      // Your own devices also learn how to wake this computer later
      if (this.wakeInfo && (this.device(req) || await this.sameAccount(req))) info.wake = this.wakeInfo();
      return this.json(res, 200, info);
    }

    // ----- Shared local AI: another of MY computers uses this computer's Ollama / LM Studio -----
    // Only for the same Tailscale account, only when "Share this computer's local AI" is on.
    if (p.startsWith('/api/local-ai/')) {
      if (!(await this.sameAccount(req))) return this.json(res, 401, { error: 'Only your own computers can use this.' });
      if (!this.settings.localShare || !this.localAI) return this.json(res, 403, { error: 'This computer isn\'t sharing its local AI.' });
      if (p === '/api/local-ai/info' && req.method === 'GET') return this.json(res, 200, await this.localAI.info());
      if (p.startsWith('/api/local-ai/proxy/')) return this.proxyLocalAI(req, res, p.slice('/api/local-ai/proxy/'.length) + url.search);
      return this.json(res, 404, { error: 'Not found' });
    }

    // ----- Notes and reminders made in Offline Violet (iPhone) → this computer's memory -----
    // ----- Chat follows your phone: another of MY computers copies this one's phone chat -----
    if (p === '/api/chat/export' && req.method === 'GET') {
      if (!(await this.sameAccount(req))) return this.json(res, 401, { error: 'Only your own computers can use this.' });
      if (this.settings.chatShare === false) return this.json(res, 403, { error: 'Chat sharing is off on this computer.' });
      if (!this.chatExport) return this.json(res, 404, { error: 'Update Violet on this computer.' });
      return this.json(res, 200, this.chatExport());
    }
    // The phone says which other computers it uses → copy their Violet chat here
    if (p === '/api/chat/import' && req.method === 'POST') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.chatImport) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      if (this.settings.chatShare === false) return this.json(res, 200, { ok: true, added: 0, off: true });
      const body = await this.readJson(req, 20000);
      return this.json(res, 200, await this.chatImport(Array.isArray(body.hosts) ? body.hosts.slice(0, 6) : []));
    }

    // ----- Task progress: the app, and the phone's widgets (which have no pairing token,
    // so they're let in by Tailscale identity: only my own devices) -----
    if (p === '/api/progress' && req.method === 'GET') {
      if (!this.device(req) && !(await this.sameAccount(req))) return this.json(res, 401, { error: 'Not paired.' });
      const L = this.labsApi && this.labsApi();
      return this.json(res, 200, { ...(this.progress ? this.progress.snapshot() : { active: false, last: null }), brief: L ? L.briefLine() : '' });   // newest task, phone or computer
    }
    // ----- Phone photo backup (from the iPhone app, home Wi-Fi) -----
    if (p === '/api/photos/upload' && req.method === 'POST') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      const L = this.labsApi && this.labsApi();
      if (!L) return this.json(res, 503, { error: 'Violet is still starting.' });
      if (url.searchParams.get('check')) return this.json(res, 200, { have: L.photos.has(url.searchParams.get('id')) });
      try { return this.json(res, 200, await L.photos.receive(req, Object.fromEntries(url.searchParams))); }
      catch (err) { return this.json(res, err.status || 500, { error: err.message }); }
    }
    // ----- Tools: find, clipboard, snake, game servers, network, mesh, print log, morning brief -----
    if (p.startsWith('/api/x/')) {
      if (!this.device(req) && !(await this.sameAccount(req))) return this.json(res, 401, { error: 'Not paired.' });
      const L = this.labsApi && this.labsApi();
      if (!L) return this.json(res, 503, { error: 'Violet is still starting.' });
      try {
        const body = req.method === 'POST' ? await this.readJson(req, p === '/api/x/pcchat' ? 12 * 1024 * 1024 : 100000) : null;   // photos for "Ask on PC" are bigger
        return this.json(res, 200, await L.xApi(p.slice(7), req.method, url.searchParams, body));
      } catch (err) { return this.json(res, err.status || 400, { error: err.message }); }
    }
    // ----- My other computers (same Tailscale account): search files / clipboard here -----
    if (p.startsWith('/api/xpeer/')) {
      if (!(await this.sameAccount(req))) return this.json(res, 401, { error: 'Only your own computers can use this.' });
      const L = this.labsApi && this.labsApi();
      if (!L) return this.json(res, 503, { error: 'Violet is still starting.' });
      try {
        if (p === '/api/xpeer/file') {
          const f = L.peerFile(url.searchParams.get('path'));
          if (!f) return this.json(res, 404, { error: 'Not shared.' });
          const st = fs.statSync(f);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size });
          return fs.createReadStream(f).pipe(res);
        }
        return this.json(res, 200, await L.peerApi(p.slice(11), url.searchParams));
      } catch (err) { return this.json(res, err.status || 400, { error: err.message }); }
    }
    // ----- 3D printer status (read only) -----
    if (p === '/api/printer' && req.method === 'GET') {
      if (!this.device(req) && !(await this.sameAccount(req))) return this.json(res, 401, { error: 'Not paired.' });
      return this.json(res, 200, this.printerApi ? this.printerApi() : { setup: false });
    }
    // ----- Send between devices (paired phones) -----
    if (p.startsWith('/api/send/') || p.startsWith('/api/outbox')) {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.transferApi) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      const T = this.transferApi;
      try {
        if (p === '/api/send/text' && req.method === 'POST') { const b = await this.readJson(req, 200000); return this.json(res, 200, { ok: true, item: T.text(b.text) }); }
        if (p === '/api/send/file' && req.method === 'POST') { const item = await T.file(req, url.searchParams.get('name') || 'file'); return this.json(res, 200, { ok: true, name: item.name, size: item.size }); }
        if (p === '/api/outbox' && req.method === 'GET') return this.json(res, 200, { items: T.outbox() });
        if (p === '/api/outbox/got' && req.method === 'POST') { const b = await this.readJson(req, 2000); return this.json(res, 200, { ok: T.got(String(b.id || '')) }); }
        if (p === '/api/outbox/file' && req.method === 'GET') {
          const it = T.outFile(String(url.searchParams.get('id') || ''));
          if (!it) return this.json(res, 404, { error: 'That file is gone.' });
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': it.size, 'Content-Disposition': `attachment; filename="${it.name.replace(/"/g, '')}"`, 'Cache-Control': 'no-store' });
          return fs.createReadStream(it.path).pipe(res);
        }
      } catch (err) { return this.json(res, 400, { error: err.message }); }
      return this.json(res, 404, { error: 'Not found' });
    }

    if (p === '/api/chat/stop' && req.method === 'POST') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      return this.json(res, 200, { ok: true, stopped: this.stopChat ? this.stopChat() : false });
    }

    // ----- Server panel: stats + Docker containers (paired phones) -----
    if (p === '/api/server') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.dockerApi) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      try {
        if (req.method === 'GET') return this.json(res, 200, await this.dockerApi.list());
        if (req.method === 'POST') { const b = await this.readJson(req, 4000); return this.json(res, 200, await this.dockerApi.act(String(b.action || ''), String(b.name || ''))); }
      } catch (err) { return this.json(res, 400, { error: err.message }); }
    }
    // ----- Memory: see, add and delete what Violet remembers (paired phones) -----
    if (p === '/api/memory') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.memoryApi) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      if (req.method === 'GET') return this.json(res, 200, { items: this.memoryApi.list() });
      if (req.method === 'POST') {
        const b = await this.readJson(req, 4000);
        if (b.remove) this.memoryApi.remove(b.remove);
        else if (b.add) { if (!this.memoryApi.add(b.add)) return this.json(res, 400, { error: 'That\'s empty or already remembered.' }); }
        return this.json(res, 200, { items: this.memoryApi.list() });
      }
    }
    // ----- Card collection (paired phones) -----
    if (p === '/api/cards') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.cardsApi) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      if (req.method === 'POST') { const b = await this.readJson(req, 2000); if (b.remove) this.cardsApi.remove(String(b.remove)); }
      return this.json(res, 200, this.cardsApi.summary());
    }

    // ----- Routines (paired phones) -----
    if (p === '/api/routines') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.routinesApi) return this.json(res, 404, { error: 'Update Violet on the computer to use Routines.' });
      if (req.method === 'GET') return this.json(res, 200, this.routinesApi.list());
      if (req.method === 'POST') {
        const body = await this.readJson(req, 20000);
        try { await this.routinesApi.act(body || {}); return this.json(res, 200, this.routinesApi.list()); }
        catch (err) { return this.json(res, 400, { error: err.message }); }
      }
    }

    // ----- Violet Ad Block (paired phones) -----
    if (p === '/api/adblock') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.adblockStatus) return this.json(res, 404, { error: 'Update Violet on the computer to use Ad Block.' });
      // Tailscale Serve tells us the phone's tailnet address, so it can see its own numbers
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (req.method === 'GET') return this.json(res, 200, this.adblockStatus(ip));
      if (req.method === 'POST') {
        const body = await this.readJson(req, 10000);
        try { await this.adblockChange(body || {}); return this.json(res, 200, this.adblockStatus(ip)); }
        catch (err) { return this.json(res, 400, { error: err.message }); }
      }
    }

    if (p === '/api/memory/import' && req.method === 'POST') {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.memoryImport) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      const body = await this.readJson(req, 200000);
      return this.json(res, 200, this.memoryImport(Array.isArray(body.items) ? body.items.slice(0, 300) : []));
    }

    // ----- Phone designs (Design studio on the phone; the computer's AI makes them) -----
    if (p.startsWith('/api/design/')) {
      if (!this.device(req)) return this.json(res, 401, { error: 'Not paired.' });
      if (!this.design) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      try {
        if (p === '/api/design/current' && req.method === 'GET') return this.json(res, 200, { design: this.design.current() });
        const body = req.method === 'POST' ? await this.readJson(req, 400000) : {};
        if (p === '/api/design/make' && req.method === 'POST') return this.json(res, 200, { design: await this.design.make(body.description, !!body.refine, body.scope) });
        if (p === '/api/design/save' && req.method === 'POST') return this.json(res, 200, this.design.save(body.design));
        if (p === '/api/design/reset' && req.method === 'POST') return this.json(res, 200, this.design.reset());
        if (p === '/api/design/guide' && req.method === 'POST') return this.json(res, 200, { text: this.design.guide(body.description, body.scope) });
        if (p === '/api/design/parse' && req.method === 'POST') return this.json(res, 200, { design: this.design.parse(body.text) });
        return this.json(res, 404, { error: 'Not found' });
      } catch (err) { return this.json(res, 400, { error: err.message }); }
    }

    // ----- Live stats / wake / computer-to-computer (paired phones or your own account) -----
    if (p === '/api/stats' || p === '/api/wake' || p === '/api/fleet') {
      const mine = await this.sameAccount(req);
      if (!mine && (p === '/api/fleet' || !this.device(req))) return this.json(res, 401, { error: 'Not allowed.' });
      try {
        if (p === '/api/stats' && req.method === 'GET') {
          if (!this.stats) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
          const s = await this.stats.read();
          return this.json(res, 200, { ...s, summary: this.stats.summary(s) });
        }
        if (p === '/api/wake' && req.method === 'POST') {
          const body = await this.readJson(req, 4096);
          return this.json(res, 200, await this.fleet.wakeHost(String(body.host || ''), Array.isArray(body.macs) ? body.macs : []));
        }
        if (p === '/api/fleet' && req.method === 'POST') {
          if (this.settings.fleetAllow === false) return this.json(res, 403, { error: 'This computer has "Let my other computers control this one" turned off.' });
          const body = await this.readJson(req, 8192);
          const action = String(body.action || '');
          const from = String(body.from || 'another computer').slice(0, 60);
          this.onEvent({ type: 'fleet', action, from });
          if (action === 'ask') {
            const text = String(body.text || '').trim().slice(0, 2000);
            if (!text) return this.json(res, 400, { error: 'Nothing to ask.' });
            const r = await this.chat(`[Request from my other computer "${from}" (also running Violet). Do it here on this computer and answer in 1-3 short sentences.]\n${text}`, () => {});
            return this.json(res, r.error ? 500 : 200, { text: r.text || '', error: r.error || undefined });
          }
          if (!this.control) return this.json(res, 404, { error: 'Update Violet on that computer.' });
          await this.control.system(action);
          return this.json(res, 200, { ok: true });
        }
        return this.json(res, 405, { error: 'Wrong method.' });
      } catch (err) { return this.json(res, err.status || 500, { error: err.message }); }
    }

    // ----- Automatic pairing: the request came through Tailscale from YOUR account -----
    // Tailscale Serve adds Tailscale-User-Login (and strips fake ones), and this server
    // only listens on 127.0.0.1, so the header can't be forged from outside.
    if (p === '/api/pair-auto' && req.method === 'POST') {
      const body = await this.readJson(req);
      if (!(await this.sameAccount(req))) return this.json(res, 403, { error: 'Use the 6-digit code from the computer.', needCode: true });
      return this.json(res, 200, this.issueToken(body.name, 'auto'));
    }

    // ----- Your other Violet computers (paired phones, or your own Tailscale account) -----
    if (p === '/api/peers' && req.method === 'GET') {
      if (!this.device(req) && !(await this.sameAccount(req))) return this.json(res, 401, { error: 'Not paired.' });
      return this.json(res, 200, { self: this.info(), peers: this.fleet ? await this.fleet.list() : this.findPeers ? await this.findPeers() : [] });
    }

    // ----- Pairing -----
    if (p === '/api/pair' && req.method === 'POST') {
      const body = await this.readJson(req);
      const pr = this.pairing;
      if (!pr || pr.expires < Date.now()) return this.json(res, 403, { error: 'No pairing code is active. On your PC: Settings → Phone → "Pair a phone".' });
      pr.tries++;
      if (pr.tries > 5) { this.pairing = null; return this.json(res, 429, { error: 'Too many tries. Make a new code on your PC.' }); }
      if (String(body.code || '').replace(/\D/g, '') !== pr.code) return this.json(res, 403, { error: 'That code doesn\'t match.' });
      this.pairing = null;
      return this.json(res, 200, this.issueToken(body.name, 'code'));
    }

    // ----- Everything below needs a paired phone -----
    const dev = this.device(req);
    if (!dev) return this.json(res, 401, { error: 'This phone isn\'t paired (or was removed). Pair it again.' });

    if (p === '/api/hello' && req.method === 'GET') {
      return this.json(res, 200, { ok: true, name: 'Violet', device: dev.name, history: this.history(), calls: this.calls.cards(), pcTheme: this.themeName ? this.themeName() : '',
        pcName: require('os').hostname(), pcOs: ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' })[process.platform] || process.platform,
        pcVersion: this.version ? this.version() : '' });
    }

    if (p === '/api/chat' && req.method === 'POST') {
      const body = await this.readJson(req, 8 * 1024 * 1024);   // room for camera frames
      const text = String(body.text || '').trim().slice(0, 4000);
      if (!text) return this.json(res, 400, { error: 'Empty message.' });
      // Live camera: up to 3 JPEG frames of what the phone is looking at
      const images = (Array.isArray(body.images) ? body.images : []).slice(0, 3)
        .filter(i => i && typeof i.dataUrl === 'string' && /^data:image\/jpeg;base64,/.test(i.dataUrl) && i.dataUrl.length < 3_000_000)
        .map(i => ({ dataUrl: i.dataUrl }));
      const camera = !!body.camera;
      const mode = body.mode === 'card' ? 'card' : body.mode === 'sell' ? 'sell' : '';
      // Stream newline-delimited JSON: {"t":"delta","x":"…"} … {"t":"done", …}
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const write = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch { /* phone left */ } };
      // How far along it is (bar, steps, percent) while the answer comes in
      const off = this.progress ? this.progress.subscribe((pr) => { if (pr.active && pr.source === 'phone') write({ t: 'progress', p: pr }); }) : () => {};   // only this phone task's bar
      let result;
      try { result = await this.chat(text, (t) => write({ t: 'delta', x: t }), { images, camera, mode }); } finally { off(); }
      write({ t: 'done', text: result.text || '', error: result.error || null, cards: result.cards || [], suggest: result.suggest || [], card: result.card || null });
      return res.end();
    }

    if (p === '/api/stt' && req.method === 'POST') {
      const wav = await this.readBody(req, 12 * 1024 * 1024);
      if (wav.length < 1000 || wav.toString('ascii', 0, 4) !== 'RIFF') return this.json(res, 400, { error: 'Send 16 kHz WAV audio.' });
      try { return this.json(res, 200, { text: await this.transcribe(new Uint8Array(wav)) }); }
      catch (err) { return this.json(res, 500, { error: err.message }); }
    }

    if (p === '/api/tts' && req.method === 'POST') {
      const body = await this.readJson(req);
      const text = String(body.text || '').slice(0, 3000);
      if (!text.trim()) return this.json(res, 400, { error: 'Nothing to say.' });
      try {
        const file = await this.speakFile(text);
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
        return res.end(data);
      } catch (err) { return this.json(res, 500, { error: err.message }); }
    }

    // ----- Control center: settings, volume/media, clipboard, links, power -----
    if (p.startsWith('/api/control')) {
      if (!this.control) return this.json(res, 404, { error: 'Update Violet on the computer to use this.' });
      try {
        if (p === '/api/control' && req.method === 'GET') return this.json(res, 200, this.control.state());
        if (p === '/api/control' && req.method === 'POST') return this.json(res, 200, this.control.set(await this.readJson(req, 4 * 1024)));
        if (p === '/api/control/system' && req.method === 'POST') {
          const { action } = await this.readJson(req, 1024);
          await this.control.system(String(action || ''));
          return this.json(res, 200, { ok: true });
        }
        if (p === '/api/control/clipboard' && req.method === 'GET') return this.json(res, 200, this.control.getClipboard());
        if (p === '/api/control/clipboard' && req.method === 'POST') return this.json(res, 200, this.control.setClipboard((await this.readJson(req, 64 * 1024)).text));
        if (p === '/api/control/open' && req.method === 'POST') return this.json(res, 200, await this.control.open((await this.readJson(req, 4 * 1024)).url));
        return this.json(res, 404, { error: 'Not found.' });
      } catch (err) { return this.json(res, err.status || 500, { error: err.message }); }
    }

    // ----- Update Violet on the PC from the phone -----
    if (p === '/api/pc-update' && req.method === 'GET') {
      if (!this.pcUpdate) return this.json(res, 404, { error: 'Not available.' });
      return this.json(res, 200, this.pcUpdate.state());
    }
    if (p === '/api/pc-update/check' && req.method === 'POST') {
      if (!this.pcUpdate) return this.json(res, 404, { error: 'Not available.' });
      return this.json(res, 200, await this.pcUpdate.check());
    }
    if (p === '/api/pc-update/install' && req.method === 'POST') {
      if (!this.pcUpdate) return this.json(res, 404, { error: 'Not available.' });
      const ok = this.pcUpdate.install();
      return this.json(res, ok ? 200 : 409, ok ? { ok: true } : { error: 'No update is ready to install yet.' });
    }

    // ----- "Make my prompt" (shared with the PC app) -----
    if (p === '/api/prompt' && req.method === 'GET') {
      if (!this.personal) return this.json(res, 404, { error: 'Not available.' });
      return this.json(res, 200, this.personal.get());
    }
    if (p === '/api/prompt/make' && req.method === 'POST') {
      if (!this.personal) return this.json(res, 404, { error: 'Not available.' });
      const body = await this.readJson(req, 16 * 1024);
      try { return this.json(res, 200, { prompt: await this.personal.make(body.likes) }); }
      catch (err) { return this.json(res, 400, { error: err.message }); }
    }
    if (p === '/api/prompt/save' && req.method === 'POST') {
      if (!this.personal) return this.json(res, 404, { error: 'Not available.' });
      const body = await this.readJson(req, 16 * 1024);
      try { return this.json(res, 200, this.personal.save({ likes: body.likes, prompt: body.prompt, activate: body.activate !== false })); }
      catch (err) { return this.json(res, 400, { error: err.message }); }
    }

    // ----- See and control this PC -----
    if (p === '/api/screen/info' && req.method === 'GET') {
      if (!this.screenShare) return this.json(res, 404, { error: 'Not available.' });
      return this.json(res, 200, this.screenShare.info());
    }
    if (p === '/api/screen' && req.method === 'GET') {
      if (!this.screenShare) return this.json(res, 404, { error: 'Not available.' });
      try {
        const f = await this.screenShare.frame({ display: url.searchParams.get('d'), width: url.searchParams.get('w'), quality: url.searchParams.get('q') });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': f.jpeg.length, 'Cache-Control': 'no-store', 'X-Frame-Width': f.width, 'X-Frame-Height': f.height });
        return res.end(f.jpeg);
      } catch (err) { return this.json(res, err.status || 500, { error: err.message }); }
    }
    if (p === '/api/input' && req.method === 'POST') {
      if (!this.screenShare) return this.json(res, 404, { error: 'Not available.' });
      const body = await this.readJson(req, 8 * 1024);
      try { await this.screenShare.act(body); return this.json(res, 200, { ok: true }); }
      catch (err) { return this.json(res, err.status || 500, { error: err.message }); }
    }

    // ----- Calls Violet proposed (you confirm each one) -----
    if (p === '/api/calls' && req.method === 'GET') return this.json(res, 200, { calls: this.calls.cards() });
    const m = /^\/api\/calls\/([a-f0-9]{8,32})\/(confirm|cancel|hangup)$/.exec(p);
    if (m && req.method === 'POST') {
      const [, id, action] = m;
      try {
        if (action === 'confirm') await this.calls.confirm(id);
        else if (action === 'cancel') this.calls.cancel(id);
        else await this.calls.hangup(id);
        return this.json(res, 200, { ok: true, calls: this.calls.cards() });
      } catch (err) { return this.json(res, 400, { error: err.message }); }
    }

    return this.json(res, 404, { error: 'Not found' });
  }
}

module.exports = { PhoneServer };
