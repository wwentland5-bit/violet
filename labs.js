// ============================================================
// Glue for the "Tools" features, so main.js stays readable:
//   Find anything · Print log · Snake care · Game servers · Network watcher
//   Meshtastic bridge · Clipboard history · Morning brief
// main.js creates one Labs with the pieces it already has (settings,
// notifications, transfer, fleet, printer...) and hands its APIs to the
// desktop (IPC), the phone (remote.js /api/x/...), other computers
// (/api/xpeer/...) and chat (hidden tags + a status block).
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { FileFinder } = require('./find');
const { PrintLog } = require('./printlog');
const { SnakeLog } = require('./snake');
const { GameServers } = require('./gameservers');
const { NetWatch } = require('./netwatch');
const { MeshBridge, BROADCAST } = require('./mesh');
const { ClipHistory } = require('./clips');
const { buildBrief, BRIEF_RE } = require('./brief');

/** GET JSON from another of my computers (Tailscale identity proves it's mine) */
function peerGet(host, p, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host, path: p, timeout }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; if (t.length > 2e6) req.destroy(); });
      res.on('end', () => { try { const j = JSON.parse(t); res.statusCode >= 400 ? reject(new Error(j.error || res.statusCode)) : resolve(j); } catch { reject(new Error('Bad answer')); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
/** Download a file from another computer into a folder */
function peerDownload(host, p, to) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host, path: p, timeout: 30000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`That computer said ${res.statusCode}.`)); }
      const out = fs.createWriteStream(to);
      res.pipe(out); out.on('finish', () => resolve(to)); out.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}

const TOOLS_PROMPT =
  'Tools tags (hidden, put at the end of your reply, never mention them): ' +
  'To find a file on ALL of the user\'s Violet computers by name, use <violet_find>a few words of the file name</violet_find> (results get added under your reply). ' +
  'To send a file from THIS computer to their phone, use <violet_send path="full path"/>; to send text or a link to their phone, use <violet_send>the text</violet_send>. ' +
  'To log snake care when they tell you about it (fed, refused, shed, weighed, cleaned), use <violet_snake kind="feed|refused|shed|weight|clean|note" value="food item or grams"/>. ' +
  'To start/stop/restart one of their game servers, use <violet_game name="server name" action="start|stop|restart|backup"/>. ' +
  'To send a Meshtastic mesh message, use <violet_mesh to="node name or everyone">text under 200 characters</violet_mesh>.';

class Labs {
  /** ctx: {reveal(path), pickFolder(), userDir, documentsDir, getSettings, saveSettings, send, notify(title, msg, level), clipboard, docker, transfer(), fleet, reminders(), widgets(), printerStatus(), stats, runAI(text, from)} */
  constructor(ctx) {
    this.ctx = ctx;
    const f = (n) => path.join(ctx.userDir, n);
    const notify = (t, m, l) => ctx.notify(t, m, l);
    this.finder = new FileFinder({ getSettings: ctx.getSettings });
    this.prints = new PrintLog({ file: f('printlog.json'), notify });
    this.snake = new SnakeLog({ file: f('snake.json'), notify });
    this.games = new GameServers({ file: f('gameservers.json'), backupDir: path.join(ctx.documentsDir, 'Violet', 'Server backups'), docker: ctx.docker, notify, onChange: (v) => ctx.send('games:changed', v) });
    this.net = new NetWatch({ file: f('netwatch.json'), getSettings: ctx.getSettings, notify: (t, m, l) => { if (ctx.getSettings().netAlerts !== false) notify(t, m, l); }, onChange: () => ctx.send('net:changed', this.net.view()) });
    this.mesh = new MeshBridge({ file: f('mesh.json'), getSettings: ctx.getSettings, notify, ask: (q, who) => ctx.runAI(q, who), onChange: (v) => ctx.send('mesh:changed', v) });
    this.clips = new ClipHistory({ file: f('clips.json'), clipboard: ctx.clipboard, getSettings: ctx.getSettings });
  }
  start() {
    this.finder.start(); this.snake.start(); this.games.start(); this.net.start(); this.mesh.start(); this.clips.start();
    this.briefTimer = setInterval(() => this.briefSchedule(), 60000);
    this.lineTimer = setInterval(() => this.refreshLine(), 10 * 60000);
    setTimeout(() => this.refreshLine(), 45000);
  }
  stop() { this.finder.stop(); this.snake.stop(); this.games.stopAll(); this.net.stop(); this.mesh.stop(); this.clips.stop(); clearInterval(this.briefTimer); clearInterval(this.lineTimer); }

  onPrinterTransition(from, to, st) { this.prints.onTransition(from, to, st); this.ctx.send('prints:changed', this.printsView()); }
  printsView() { return { stats: this.prints.stats(), recent: this.prints.recent(30), current: this.prints.current }; }

  // ---------- Find across computers ----------
  async peers() { try { return (await this.ctx.fleet.list()).filter(c => c.online).map(c => ({ host: new URL(c.url).host, name: c.name })); } catch { return []; } }
  async findEverywhere(q) {
    const here = { computer: os.hostname(), host: '', local: true, results: await this.finder.search(q) };
    const others = await Promise.all((await this.peers()).map(async (p) => {
      try { const r = await peerGet(p.host, '/api/xpeer/find?q=' + encodeURIComponent(q)); return { computer: p.name, host: p.host, results: r.results || [] }; }
      catch (e) { return { computer: p.name, host: p.host, results: [], error: 'Didn\'t answer' }; }
    }));
    return [here, ...others];
  }
  /** Put a found file into the phone's "From your computer" list */
  async sendFoundToPhone(host, filePath) {
    const T = this.ctx.transfer();
    if (!host) { if (!this.finder.allowed(filePath)) throw new Error('Violet only sends files from your everyday folders.'); return T.sendFile(filePath); }
    const dir = path.join(os.tmpdir(), 'violet-fetch'); fs.mkdirSync(dir, { recursive: true });
    const to = path.join(dir, path.basename(filePath).replace(/[^\w.\- ()]/g, '_'));
    await peerDownload(host, '/api/xpeer/file?path=' + encodeURIComponent(filePath), to);
    return T.sendFile(to);
  }

  // ---------- Clipboard everywhere ----------
  async clipsEverywhere(q) {
    const mine = this.clips.list(q).map(c => ({ ...c, computer: os.hostname(), host: '' }));
    const others = await Promise.all((await this.peers()).map(async (p) => {
      try { const r = await peerGet(p.host, '/api/xpeer/clips?q=' + encodeURIComponent(q || ''), 5000); return (r.items || []).map(c => ({ ...c, computer: p.name, host: p.host })); } catch { return []; }
    }));
    return [mine, ...others].flat().sort((a, b) => b.at - a.at).slice(0, 80);
  }

  // ---------- Morning brief ----------
  async brief() {
    const c = this.ctx;
    return buildBrief({
      weather: () => c.widgets() ? c.widgets().readWeather() : null,
      reminders: () => c.reminders() ? c.reminders().upcoming() : [],
      prints: (t) => this.prints.since(t),
      printer: () => c.printerStatus(),
      servers: async () => {
        const st = await c.stats.read();
        const bits = []; let level = 'info';
        if (st.disk) { bits.push(`${Math.round(st.disk.freeGB)} GB free`); if (st.disk.freeGB < 20) level = 'alert'; }
        if (st.memUsedGB && st.memTotalGB) bits.push(`RAM ${Math.round(100 * st.memUsedGB / st.memTotalGB)}%`);
        try {
          const ds = await c.docker.list();
          const down = ds.filter(d => d.state !== 'running');
          if (ds.length) bits.push(down.length ? `${down.length} of ${ds.length} containers stopped (${down.slice(0, 3).map(d => d.name).join(', ')})` : `all ${ds.length} containers running`);
          if (down.length) level = 'alert';
        } catch { }
        return bits.length ? { text: bits.join(' · '), level } : null;
      },
      games: () => this.games.line(),
      net: () => this.net.view(),
      snake: () => this.snake.summary(),
      inbox: () => { const o = c.transfer() ? c.transfer().outbox().filter(i => !i.got) : []; return { count: o.length, names: o.map(i => i.kind === 'file' ? i.name : i.text.slice(0, 30)) }; }
    });
  }
  /** Short brief line for the iPhone widget (refreshed every 10 minutes, never blocks) */
  async refreshLine() { try { this.line = (await this.brief()).line; } catch { } }
  briefLine() { return this.line || ''; }
  async briefSchedule() {
    const s = this.ctx.getSettings();
    if (!s.briefOn) return;
    const [h, m] = String(s.briefTime || '07:30').split(':').map(Number);
    const now = new Date();
    if (now.getHours() !== h || now.getMinutes() !== m) return;
    const today = now.toDateString();
    if (this.lastBrief === today) return;
    this.lastBrief = today;
    const b = await this.brief();
    this.ctx.notify(b.hello, b.sections.map(x => `${x.icon} ${x.text}`).join('\n') || 'Nothing needs you right now.', 'info');
  }

  // ---------- Chat ----------
  promptBlock() {
    const lines = [TOOLS_PROMPT];
    const sn = this.snake.line(); if (sn) lines.push(`Snake (${this.snake.data.species}): ${sn}`);
    const g = this.games.line(); if (g) lines.push('Game servers: ' + g);
    const n = this.net.line(); if (n) lines.push('Home network: ' + n);
    const st = this.prints.stats(); if (st.total) lines.push(`Print log: ${st.total} prints, ${st.successRate}% succeed, ${st.hoursThisMonth} h printed this month.`);
    if (this.mesh.cfg().on) lines.push(`Meshtastic: ${this.mesh.connected ? 'connected' : 'not connected'}; nodes: ${this.mesh.view().nodes.slice(0, 12).map(x => x.longName || x.shortName).join(', ')}.`);
    return lines.join('\n');
  }
  isBrief(text) { return BRIEF_RE.test(String(text || '')); }

  /** Run the hidden tags in a reply → lines to show under it */
  async applyTags(text) {
    const lines = [];
    const t = String(text || '');
    const attr = (a, k) => ((new RegExp(k + '="([^"]*)"', 'i').exec(a) || [])[1] || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    for (const m of t.matchAll(/<violet_find>([\s\S]*?)<\/violet_find>/gi)) {
      const q = m[1].trim(); if (!q) continue;
      const all = await this.findEverywhere(q);
      const hits = all.flatMap(c => c.results.slice(0, 5).map(r => `- **${r.name}** on ${c.computer}: \`${r.folder}\``));
      lines.push(hits.length ? `Found for "${q}":\n${hits.slice(0, 10).join('\n')}\n(Phone: Control center → Find anything to send one to your phone.)` : `I couldn't find a file matching "${q}" on your computers.`);
    }
    for (const m of t.matchAll(/<violet_send\b([^>]*?)\/>|<violet_send\b([^>]*)>([\s\S]*?)<\/violet_send>/gi)) {
      try {
        const p = attr(m[1] || m[2] || '', 'path');
        if (p) { const it = await this.sendFoundToPhone('', p); lines.push(`📲 Sent ${it.name} to your phone.`); }
        else if ((m[3] || '').trim()) { this.ctx.transfer().sendText(m[3].trim()); lines.push('📲 Sent to your phone.'); }
      } catch (e) { lines.push(`Couldn't send to your phone: ${e.message}`); }
    }
    for (const m of t.matchAll(/<violet_snake\b([^>]*?)\/?>/gi)) {
      try { const e = this.snake.add({ kind: attr(m[1], 'kind'), value: attr(m[1], 'value'), note: attr(m[1], 'note') }); lines.push(`🐍 Logged: ${({ feed: 'fed', refused: 'refused a meal', shed: 'shed', weight: `${e.grams} g`, clean: 'cleaned', note: 'note', water: 'fresh water' })[e.kind]}.`); this.ctx.send('snake:changed', this.snake.summary()); }
      catch (e) { lines.push(`Couldn't log that: ${e.message}`); }
    }
    for (const m of t.matchAll(/<violet_game\b([^>]*?)\/?>/gi)) {
      const name = attr(m[1], 'name').toLowerCase(), action = attr(m[1], 'action');
      const s = this.games.list.find(x => x.name.toLowerCase() === name) || this.games.list.find(x => x.name.toLowerCase().includes(name));
      if (!s) { lines.push(`I don't see a game server called "${name}" (add it in Settings → Tools).`); continue; }
      try {
        if (action === 'start') await this.games.startServer(s.id); else if (action === 'stop') await this.games.stopServer(s.id);
        else if (action === 'restart') await this.games.restartServer(s.id); else if (action === 'backup') await this.games.backup(s.id); else throw new Error('unknown action');
        lines.push(`🎮 ${s.name}: ${({ start: 'starting', stop: 'stopping (saving the world first)', restart: 'restarting', backup: 'backed up' })[action]}.`);
      } catch (e) { lines.push(`🎮 ${s.name}: ${e.message}`); }
    }
    for (const m of t.matchAll(/<violet_mesh\b([^>]*)>([\s\S]*?)<\/violet_mesh>/gi)) {
      try {
        const to = attr(m[1], 'to').toLowerCase();
        let num = BROADCAST;
        if (to && !/^(everyone|all|channel|broadcast)$/.test(to)) {
          const n = this.mesh.view().nodes.find(x => [x.longName, x.shortName, x.id].some(v => String(v || '').toLowerCase() === to)) || this.mesh.view().nodes.find(x => String(x.longName || '').toLowerCase().includes(to));
          if (!n) throw new Error(`no mesh node called "${to}"`);
          num = n.num;
        }
        await this.mesh.send(m[2].trim().slice(0, 200), num);
        lines.push('📡 Sent on the mesh.');
      } catch (e) { lines.push(`📡 Couldn't send on the mesh: ${e.message}`); }
    }
    return lines;
  }

  // ---------- Phone API: /api/x/<name> ----------
  async xApi(name, method, q, body) {
    const b = body || {};
    switch (name) {
      case 'find':
        if (method === 'GET') return { groups: await this.findEverywhere(q.get('q') || '') };
        { const it = await this.sendFoundToPhone(b.host || '', b.path); return { ok: true, name: it.name }; }
      case 'clips':
        if (method === 'GET') return { items: await this.clipsEverywhere(q.get('q') || '') };
        if (b.remove) { this.clips.remove(b.remove); return { ok: true }; }
        if (b.copyToComputer) { this.clips.use(b.copyToComputer); return { ok: true }; }
        return { ok: true };
      case 'snake':
        if (method === 'GET') return this.snake.summary();
        if (b.remove) this.snake.remove(b.remove); else if (b.settings) this.snake.settings(b.settings); else this.snake.add(b);
        this.ctx.send('snake:changed', this.snake.summary());
        return this.snake.summary();
      case 'games':
        if (method === 'GET') return { servers: this.games.view() };
        if (!this.ctx.getSettings().phoneGames && b.action !== 'refresh') throw Object.assign(new Error('Turn on "Let my phone start and stop game servers" in Violet on this computer (Settings → Tools).'), { status: 403 });
        if (b.action === 'start') await this.games.startServer(b.id); else if (b.action === 'stop') await this.games.stopServer(b.id);
        else if (b.action === 'restart') await this.games.restartServer(b.id); else if (b.action === 'backup') await this.games.backup(b.id);
        else if (b.action === 'say') this.games.command(b.id, 'say ' + String(b.text || '').slice(0, 200));
        else await this.games.pollAll();
        return { servers: this.games.view() };
      case 'net':
        if (method === 'GET') return this.net.view();
        if (b.speed) await this.net.speedTest(); else if (b.scan) await this.net.scan(); else if (b.mac) this.net.setDevice(b.mac, b);
        return this.net.view();
      case 'mesh':
        if (method === 'GET') return this.mesh.view();
        if (b.text) await this.mesh.send(String(b.text), b.to == null || b.to === 'all' ? BROADCAST : Number(b.to));
        return this.mesh.view();
      case 'prints':
        return this.printsView();
      case 'brief':
        return await this.brief();
      default: throw Object.assign(new Error('Update Violet on the computer to use this.'), { status: 404 });
    }
  }
  /** Desktop app (Settings → Tools): everything the phone can do, plus setup */
  async desktopApi(name, action, b = {}) {
    const c = this.ctx;
    const q = new URLSearchParams(b.q != null ? { q: b.q } : {});
    switch (name + ':' + action) {
      case 'find:search': return { groups: await this.findEverywhere(b.q || '') };
      case 'find:send': { const it = await this.sendFoundToPhone(b.host || '', b.path); return { name: it.name }; }
      case 'find:reveal': if (!b.host) c.reveal(b.path); return {};
      case 'find:status': return this.finder.status();
      case 'find:reindex': return { files: await this.finder.rebuild() };
      case 'find:add-folder': { const d = await c.pickFolder(); if (d) { const s = c.getSettings(); s.findFolders = [...new Set([...(s.findFolders || []), d])]; c.saveSettings(); this.finder.rebuild().catch(() => { }); } return this.finder.status(); }
      case 'find:remove-folder': { const s = c.getSettings(); s.findFolders = (s.findFolders || []).filter(x => x !== b.folder); c.saveSettings(); this.finder.rebuild().catch(() => { }); return this.finder.status(); }
      case 'clips:list': return { items: this.clips.list(b.q) };
      case 'clips:use': this.clips.use(b.id); return {};
      case 'clips:remove': this.clips.remove(b.id); return {};
      case 'clips:clear': this.clips.clear(); return {};
      case 'snake:get': return this.snake.summary();
      case 'snake:add': this.snake.add(b); return this.snake.summary();
      case 'snake:remove': this.snake.remove(b.id); return this.snake.summary();
      case 'snake:settings': return this.snake.settings(b);
      case 'games:list': return { servers: this.games.view() };
      case 'games:save': this.games.upsert(b); return { servers: this.games.view() };
      case 'games:remove': this.games.remove(b.id); return { servers: this.games.view() };
      case 'games:start': await this.games.startServer(b.id); return { servers: this.games.view() };
      case 'games:stop': await this.games.stopServer(b.id); return { servers: this.games.view() };
      case 'games:restart': await this.games.restartServer(b.id); return { servers: this.games.view() };
      case 'games:backup': return await this.games.backup(b.id);
      case 'games:command': this.games.command(b.id, b.text); return {};
      case 'games:pick-folder': return { folder: await c.pickFolder() };
      case 'net:view': return this.net.view();
      case 'net:scan': await this.net.scan(); return this.net.view();
      case 'net:speed': await this.net.speedTest(); return this.net.view();
      case 'net:device': this.net.setDevice(b.mac, b); return this.net.view();
      case 'net:forget': this.net.forget(b.mac); return this.net.view();
      case 'mesh:view': return this.mesh.view();
      case 'mesh:send': await this.mesh.send(b.text, b.to == null || b.to === 'all' ? BROADCAST : Number(b.to)); return this.mesh.view();
      case 'mesh:mine': this.mesh.setMine(b.num, !!b.mine); return this.mesh.view();
      case 'mesh:reconnect': await this.mesh.start(); return this.mesh.view();
      case 'prints:view': return this.printsView();
      case 'prints:remove': this.prints.remove(b.id); return this.printsView();
      case 'prints:export': { const f = path.join(c.documentsDir, 'Violet', 'Print log.csv'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, this.prints.csv()); c.reveal(f); return { file: f }; }
      case 'brief:get': return await this.brief();
      default: throw new Error('Unknown tool action ' + name + ':' + action);
    }
  }
  /** Other computers (same Tailscale account): /api/xpeer/<name> */
  async peerApi(name, q) {
    if (name === 'find') return { results: await this.finder.search(q.get('q') || '') };
    if (name === 'clips') return { items: this.clips.list(q.get('q') || '').slice(0, 40) };
    throw Object.assign(new Error('Not found.'), { status: 404 });
  }
  peerFile(p) { return this.finder.allowed(p) ? path.resolve(p) : null; }

  health() {
    const rows = [];
    const n = this.net.view();
    if (n.on) rows.push(['Internet', n.online ? 'ok' : 'fail', n.online ? `Up${n.latency ? ` (${n.latency} ms)` : ''}${n.lastSpeed ? `, last speed test ${n.lastSpeed.down} Mbps` : ''}.` : 'Down right now.']);
    const m = this.mesh.view();
    if (m.on) rows.push(['Meshtastic', m.connected ? 'ok' : 'fail', m.connected ? `Connected to ${m.host}${m.myNode ? ' (' + m.myNode + ')' : ''}, ${m.nodes.length} nodes heard.` : `Not connected: ${m.error || 'trying…'}`]);
    for (const g of this.games.view()) rows.push([`Game server: ${g.name}`, g.up ? 'ok' : g.running ? 'warn' : 'warn', g.up ? `Up, ${g.online}/${g.max} online.` : g.running ? 'Starting…' : 'Not running.']);
    const f = this.finder.status();
    rows.push(['Find anything', f.files ? 'ok' : 'warn', f.files ? `${f.files.toLocaleString()} files indexed in ${f.folders.length} folders.` : 'Indexing your folders…']);
    return rows;
  }
}

module.exports = { Labs, TOOLS_PROMPT };
