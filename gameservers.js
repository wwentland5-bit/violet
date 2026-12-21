// ============================================================
// Game servers: start, stop and watch your Minecraft (vanilla or modded,
// like Create) and Rust servers, from the computer or your phone.
//
// Each server is either:
//   - a command Violet runs (like "run.bat" or "java -Xmx8G -jar server.jar nogui")
//     in its folder: Violet sees its console, can stop it cleanly, and
//     restarts it if it crashes (up to 3 times in 10 minutes), or
//   - a Docker container (start/stop through Docker), or
//   - watch only (a server running somewhere else).
// Who's online comes from the game's own status query:
//   Minecraft "server list ping" (TCP, game port) and Steam A2S (UDP, Rust's query port).
// ============================================================
const { spawn } = require('child_process');
const net = require('net');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');

// ---------- Minecraft server list ping ----------
function varint(n) { const b = []; n >>>= 0; do { let x = n & 127; n >>>= 7; if (n) x |= 128; b.push(x); } while (n); return Buffer.from(b); }
function readVarint(buf, off) { let n = 0, shift = 0, b; do { if (off >= buf.length) return null; b = buf[off++]; n |= (b & 127) << shift; shift += 7; } while (b & 128 && shift < 35); return { n, off }; }
function mcPacket(id, body) { const inner = Buffer.concat([varint(id), body]); return Buffer.concat([varint(inner.length), inner]); }
function mcString(s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); }

/** Ask a Minecraft server who's on. Resolves {online, max, players[], version, motd} */
function pingMinecraft(host, port = 25565, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port, timeout });
    let buf = Buffer.alloc(0), done = false;
    const finish = (err, v) => { if (done) return; done = true; sock.destroy(); err ? reject(err) : resolve(v); };
    sock.on('connect', () => {
      const p = Buffer.alloc(2); p.writeUInt16BE(port);
      sock.write(mcPacket(0, Buffer.concat([varint(767), mcString(host), p, varint(1)])));   // handshake → status
      sock.write(mcPacket(0, Buffer.alloc(0)));                                             // status request
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const len = readVarint(buf, 0); if (!len || buf.length < len.off + len.n) return;
      const id = readVarint(buf, len.off); const sl = readVarint(buf, id.off);
      try {
        const j = JSON.parse(buf.subarray(sl.off, sl.off + sl.n).toString('utf8'));
        const motd = typeof j.description === 'string' ? j.description : (j.description && (j.description.text || (j.description.extra || []).map(e => e.text || '').join(''))) || '';
        finish(null, { online: (j.players || {}).online || 0, max: (j.players || {}).max || 0, players: ((j.players || {}).sample || []).map(p => p.name).filter(Boolean),
          version: (j.version || {}).name || '', motd: motd.replace(/§./g, '').trim(), mods: j.forgeData ? (j.forgeData.mods || []).length : (j.modinfo ? (j.modinfo.modList || []).length : 0) });
      } catch (e) { finish(new Error('Unexpected answer from the server.')); }
    });
    sock.on('timeout', () => finish(new Error('No answer (is it running, and is the port right?)')));
    sock.on('error', (e) => finish(new Error(e.code === 'ECONNREFUSED' ? 'Not running (nothing on that port).' : e.message)));
  });
}

// ---------- Steam A2S_INFO (Rust and other Source-query games) ----------
function a2sString(buf, off) { const end = buf.indexOf(0, off); return { s: buf.subarray(off, end).toString('utf8'), off: end + 1 }; }
function pingA2S(host, port, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const base = Buffer.concat([Buffer.from([0xFF, 0xFF, 0xFF, 0xFF, 0x54]), Buffer.from('Source Engine Query\0', 'latin1')]);
    const t = setTimeout(() => { sock.close(); reject(new Error('No answer on the query port (is it running, and is the query port right?)')); }, timeout);
    sock.on('message', (m) => {
      if (m.readInt32LE(0) !== -1) return;
      if (m[4] === 0x41) { sock.send(Buffer.concat([base, m.subarray(5, 9)]), port, host); return; }   // challenge: ask again with it
      if (m[4] !== 0x49) return;
      clearTimeout(t); sock.close();
      let o = 6; const name = a2sString(m, o); o = name.off; const map = a2sString(m, o); o = map.off; const folder = a2sString(m, o); o = folder.off; const game = a2sString(m, o); o = game.off;
      o += 2;   // app id
      resolve({ name: name.s, map: map.s, game: game.s, online: m[o], max: m[o + 1], players: [] });
    });
    sock.on('error', (e) => { clearTimeout(t); try { sock.close(); } catch { } reject(e); });
    sock.send(base, port, host);
  });
}

class GameServers {
  /** opts: file, backupDir, docker (docker.js module), notify(title, message, level), onChange() */
  constructor(opts) {
    Object.assign(this, opts);
    this.list = [];
    this.procs = {};      // id -> {child, log[], stopping, startedAt, restarts[]}
    this.status = {};     // id -> last query result
    try { this.list = JSON.parse(fs.readFileSync(this.file, 'utf8')).servers || []; } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ servers: this.list })); } catch { } }
  changed() { if (this.onChange) this.onChange(this.view()); }
  start() {
    this.timer = setInterval(() => this.pollAll(), 30000);
    setTimeout(() => this.pollAll(), 5000);
    for (const s of this.list) if (s.autoStart && s.command) this.startServer(s.id).catch(() => { });
  }
  stopAll() { clearInterval(this.timer); for (const id of Object.keys(this.procs)) this.stopServer(id).catch(() => { }); }

  // ---------- Setup ----------
  upsert(cfg) {
    const kind = ['minecraft', 'rust', 'other'].includes(cfg.kind) ? cfg.kind : 'minecraft';
    const s = {
      id: cfg.id || Date.now().toString(36),
      name: String(cfg.name || (kind === 'rust' ? 'Rust server' : 'Minecraft server')).slice(0, 40), kind,
      mode: ['command', 'docker', 'watch'].includes(cfg.mode) ? cfg.mode : 'command',
      command: String(cfg.command || '').slice(0, 500), folder: String(cfg.folder || '').slice(0, 400),
      container: String(cfg.container || '').slice(0, 100),
      host: String(cfg.host || '127.0.0.1').slice(0, 100),
      port: Number(cfg.port) || (kind === 'rust' ? 28015 : 25565),
      queryPort: Number(cfg.queryPort) || 0,
      world: String(cfg.world || '').slice(0, 400),          // folder to back up
      autoRestart: cfg.autoRestart !== false, autoStart: !!cfg.autoStart, backupOnStart: !!cfg.backupOnStart
    };
    if (s.mode === 'command' && (!s.command || !s.folder)) throw new Error('Add the start command and the server folder.');
    if (s.mode === 'command' && !fs.existsSync(s.folder)) throw new Error(`Can't find the folder ${s.folder}.`);
    if (s.mode === 'docker' && !s.container) throw new Error('Add the Docker container name.');
    const i = this.list.findIndex(x => x.id === s.id);
    if (i >= 0) this.list[i] = s; else this.list.push(s);
    this.save(); this.poll(s).finally(() => this.changed());
    return s;
  }
  remove(id) { if (this.procs[id]) throw new Error('Stop the server first.'); this.list = this.list.filter(s => s.id !== id); delete this.status[id]; this.save(); this.changed(); }
  get(id) { const s = this.list.find(x => x.id === id); if (!s) throw new Error('No such server.'); return s; }

  // ---------- Start / stop ----------
  async startServer(id) {
    const s = this.get(id);
    if (s.mode === 'watch') throw new Error('This one is watch-only (it runs somewhere else).');
    if (s.mode === 'docker') { await this.docker.act('start', s.container); setTimeout(() => this.poll(s).then(() => this.changed()), 8000); return { ok: true }; }
    if (this.procs[id]) return { ok: true, already: true };
    if (s.backupOnStart && s.world) await this.backup(id).catch(() => { });
    const child = spawn(s.command, { cwd: s.folder, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.restarts = this.restarts || {}; this.lastLog = this.lastLog || {};
    const p = this.procs[id] = { child, stopping: false, startedAt: Date.now(), log: (this.lastLog[id] || []).slice(-100) };   // keep the log across restarts
    const addLog = (d) => { for (const line of String(d).split(/\r?\n/)) if (line.trim()) { p.log.push(line.slice(0, 400)); if (p.log.length > 300) p.log.shift(); } };
    child.stdout.on('data', addLog); child.stderr.on('data', addLog);
    child.on('error', (e) => addLog('Violet: could not start: ' + e.message));
    child.on('exit', (code) => {
      addLog(`Violet: server stopped (exit code ${code}).`);
      this.lastLog[id] = p.log;
      if (this.procs[id] === p) delete this.procs[id];
      if (!p.stopping) {
        const recent = (this.restarts[id] || []).filter(t => Date.now() - t < 10 * 60000);
        if (s.autoRestart && recent.length < 3) {
          recent.push(Date.now());
          if (this.notify) this.notify(`${s.name} crashed`, `Restarting it (try ${recent.length} of 3).`, 'alert');
          setTimeout(() => this.startServer(id).catch(() => { }), 5000);
        } else if (this.notify) this.notify(`${s.name} stopped`, s.autoRestart ? 'It crashed 3 times in 10 minutes, so Violet stopped restarting it. Check its log.' : `It stopped unexpectedly (exit code ${code}).`, 'alert');
        this.restarts[id] = recent;
      }
      this.changed();
    });
    this.changed();
    return { ok: true };
  }
  async stopServer(id) {
    const s = this.get(id);
    if (s.mode === 'docker') { await this.docker.act('stop', s.container); setTimeout(() => this.poll(s).then(() => this.changed()), 3000); return { ok: true }; }
    const p = this.procs[id];
    if (!p || !p.child) return { ok: true, already: true };
    p.stopping = true;
    try { p.child.stdin.write(s.kind === 'rust' ? 'quit\n' : 'stop\n'); } catch { }   // saves the world first
    const child = p.child;
    setTimeout(() => { if (!child.killed && child.exitCode == null) { try { process.platform === 'win32' ? spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']) : child.kill('SIGTERM'); } catch { } } }, 60000);
    return { ok: true };
  }
  async restartServer(id) {
    const s = this.get(id);
    if (s.mode === 'docker') { await this.docker.act('restart', s.container); return { ok: true }; }
    const p = this.procs[id];
    if (p && p.child) { await this.stopServer(id); await new Promise((r) => { const t = setInterval(() => { if (!this.procs[id] || !this.procs[id].child) { clearInterval(t); r(); } }, 500); setTimeout(() => { clearInterval(t); r(); }, 70000); }); }
    return this.startServer(id);
  }
  /** Type a console command (like "say Server restarting in 5 minutes") */
  command(id, text) {
    const p = this.procs[id];
    if (!p || !p.child) throw new Error('Violet only has the console of servers it started.');
    p.child.stdin.write(String(text).slice(0, 300).replace(/[\r\n]+/g, ' ') + '\n');
    return { ok: true };
  }

  // ---------- Backups ----------
  async backup(id) {
    const s = this.get(id);
    if (!s.world || !fs.existsSync(s.world)) throw new Error('Set the world folder to back up first.');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const dir = path.join(this.backupDir, s.name.replace(/[^\w\- ]/g, '_'));
    const to = path.join(dir, `${path.basename(s.world)} ${stamp}`);
    const p = this.procs[id];
    if (p && p.child && s.kind === 'minecraft') { try { p.child.stdin.write('save-off\nsave-all flush\n'); } catch { } await new Promise(r => setTimeout(r, 4000)); }
    try { await fs.promises.cp(s.world, to, { recursive: true }); }
    finally { if (p && p.child && s.kind === 'minecraft') { try { p.child.stdin.write('save-on\n'); } catch { } } }
    // Keep the newest 5
    const old = fs.readdirSync(dir).map(n => path.join(dir, n)).filter(f => fs.statSync(f).isDirectory()).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(5);
    for (const o of old) fs.rmSync(o, { recursive: true, force: true });
    return { ok: true, folder: to };
  }

  // ---------- Status ----------
  async poll(s) {
    try {
      const r = s.kind === 'rust' ? (s.queryPort ? await pingA2S(s.host, s.queryPort) : null) : await pingMinecraft(s.host, s.port);
      this.status[s.id] = r ? { up: true, ...r, at: Date.now() } : { up: null, at: Date.now(), error: 'Add the query port to see players.' };
    } catch (e) { this.status[s.id] = { up: false, error: e.message, at: Date.now() }; }
  }
  async pollAll() { await Promise.all(this.list.map(s => this.poll(s))); this.changed(); }
  view() {
    return this.list.map(s => {
      const p = this.procs[s.id], st = this.status[s.id] || {};
      const running = s.mode === 'command' ? !!(p && p.child) : st.up === true;
      return { ...s, command: undefined, running, starting: running && st.up === false, managed: s.mode !== 'watch', startedAt: p && p.child ? p.startedAt : null,
        players: st.players || [], online: st.online || 0, max: st.max || 0, version: st.version || '', motd: st.motd || st.name || '', up: st.up, error: st.error || '',
        log: (p && p.log ? p.log : (this.lastLog || {})[s.id] || []).slice(-40) };
    });
  }
  line() {
    const v = this.view(); if (!v.length) return '';
    return v.map(s => `${s.name}: ${s.up ? `up, ${s.online}/${s.max} online${s.players.length ? ' (' + s.players.join(', ') + ')' : ''}` : s.running ? 'starting' : 'down'}`).join('; ') + '.';
  }
}

module.exports = { GameServers, pingMinecraft, pingA2S };
