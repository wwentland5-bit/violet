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
const { Security } = require('./security');
const { Presence } = require('./presence');
const { PcHealth } = require('./pchealth');
const { ModelLibrary } = require('./stllib');
const { GameTime } = require('./gametime');
const { Deals } = require('./deals');
const { PhotoBackup } = require('./photos');
const { buildRecap, RECAP_RE } = require('./recap');
const { Missions } = require('./missions');
const { FileBrain } = require('./rag');
const { Sensors } = require('./sensors');
const { Tidy } = require('./tidy');
const { yearReview, storyPrompt } = require('./yearreview');
const { TankAutopilot } = require('./tanks');
const { setPlug } = require('./plugs');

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
  'To send a Meshtastic mesh message, use <violet_mesh to="node name or everyone">text under 200 characters</violet_mesh>. ' +
  'To watch for a deal, use <violet_deal query="item and specs" max="price in USD"/> (it only alerts, never buys). ' +
  'To add a 3D model to their print queue, use <violet_queue>a few words of the file name</violet_queue>. ' +
  'To check a file for viruses, use <violet_scan path="full path"/>; for a quick scan of the whole computer, <violet_scan quick="1"/>. ' +
  'MISSIONS: when the user asks you to keep checking on something over time ("check my project every 30 min and give me a report at 6", "watch my print until it\'s done", "keep an eye on the server tonight"), start a background mission with ' +
  '<violet_mission title="short name" every="minutes between checks (10-1440, default 30)" report="report time like 18:00, or empty" daily="yes if the report should repeat every day" until="end time like 22:00 or +120 for minutes from now, or empty" folder="full folder path, or empty for their open project">the goal in their words, with what to look for</violet_mission>, ' +
  'then tell them in one sentence what you\'ll check, how often, and when the report comes. To stop one: <violet_mission_stop>words from its name</violet_mission_stop>. For a report right now: <violet_mission_report>words from its name</violet_mission_report>.';

class Labs {
  /** ctx: {reveal(path), pickFolder(), userDir, documentsDir, getSettings, saveSettings, send, notify(title, msg, level), clipboard, docker, transfer(), fleet, reminders(), widgets(), printerStatus(), stats, runAI(text, from)} */
  constructor(ctx) {
    this.ctx = ctx;
    const f = (n) => path.join(ctx.userDir, n);
    // Away from home → important alerts become urgent on the phone
    const notify = (t, m, l, url) => ctx.notify(t, m, l === 'alert' && this.home && this.home.away() ? 'urgent' : l, url);
    this.finder = new FileFinder({ getSettings: ctx.getSettings });
    this.prints = new PrintLog({ file: f('printlog.json'), notify });
    this.snake = new SnakeLog({ file: f('snake.json'), notify });
    this.games = new GameServers({ file: f('gameservers.json'), backupDir: path.join(ctx.documentsDir, 'Violet', 'Server backups'), docker: ctx.docker, notify, onChange: (v) => ctx.send('games:changed', v) });
    this.net = new NetWatch({ file: f('netwatch.json'), getSettings: ctx.getSettings, notify: (t, m, l) => { if (ctx.getSettings().netAlerts !== false) notify(t, m, l); }, onChange: () => ctx.send('net:changed', this.net.view()) });
    this.mesh = new MeshBridge({ file: f('mesh.json'), getSettings: ctx.getSettings, notify, ask: (q, who) => ctx.runAI(q, who), onChange: (v) => ctx.send('mesh:changed', v) });
    this.clips = new ClipHistory({ file: f('clips.json'), clipboard: ctx.clipboard, getSettings: ctx.getSettings });
    this.security = new Security({ file: f('security.json'), getSettings: ctx.getSettings, getSecret: ctx.getSecret, notify, downloadsDir: ctx.downloadsDir, onChange: () => ctx.send('security:changed', this.security.view()) });
    this.health = new PcHealth({ file: f('pchealth.json'), notify, onChange: (v) => ctx.send('health:changed', v) });
    this.models = new ModelLibrary({ file: f('models.json'), thumbDir: f('model-thumbs'), libraryDir: path.join(ctx.documentsDir, 'Violet', '3D models'), finder: this.finder, openFile: ctx.openFile });
    this.gametime = new GameTime({ file: f('gametime.json'), getSettings: ctx.getSettings, notify, onChange: (v) => ctx.send('gametime:changed', v) });
    this.deals = new Deals({ file: f('deals.json'), getSettings: ctx.getSettings, search: (p) => ctx.webAI(p, 'Deal search'), notify, onChange: (v) => ctx.send('deals:changed', v) });
    this.photos = new PhotoBackup({ file: f('photos.json'), getDir: () => ctx.getSettings().photoBackupDir || path.join(ctx.picturesDir, 'Violet Phone Backup') });
    this.home = new Presence({ file: f('presence.json'), getSettings: ctx.getSettings, net: this.net, notify, onChange: () => ctx.send('home:changed', this.home.view()),
      actions: { brief: () => this.brief(), wake: (host) => ctx.fleet.wakeHost(host), startGame: (id) => this.games.startServer(id), stopGame: (id) => this.games.stopServer(id), games: () => this.games.view(), routine: (id) => ctx.runRoutine(id) } });
    this.missions = new Missions({ file: f('missions.json'), run: (o) => ctx.missionAI(o), folderOk: ctx.folderOk, defaultFolder: ctx.defaultFolder,
      notify: (t, m, l) => notify('🎯 ' + t, m, l),
      onReport: (m, rep) => { notify(`📋 Report: ${m.title}`, rep.text.split('\n').find(l => l.trim()) || 'Your report is ready.', 'info'); ctx.postReport(m, rep); },
      onChange: (v) => { ctx.send('missions:changed', v); ctx.keepAwake(this.missions.active().length > 0); } });
    this.files = new FileBrain({ dir: f('file-brain'), getSettings: ctx.getSettings, embed: ctx.embed });
    this.sensors = new Sensors({ file: f('sensors.json'), getSettings: ctx.getSettings, notify, onChange: (v) => ctx.send('sensors:changed', v) });
    // Tank autopilot: heat + light plugs driven by the sensors above (safety rules in tanks.js)
    this.tanks = new TankAutopilot({ file: f('tanks.json'), reading: (id) => this.sensors.live[id] || null, unit: () => this.sensors.unit(),
      setPlug: (plug, on) => setPlug(plug, on), notify: (t, m, l) => notify(t, m, l), hasSensor: (id) => !!(this.sensors.data.sensors || []).find(x => x.id === id), onChange: (v) => ctx.send('tanks:changed', v) });
    this.tidy = new Tidy({ file: f('tidy.json'), dir: ctx.downloadsDir, getSettings: ctx.getSettings, notify, trash: ctx.trash });
    this.stateFile = f('labs-state.json');
    this.state = { storage: {}, lastRecap: '' };
    try { Object.assign(this.state, JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))); } catch { }
  }
  saveState() { try { fs.writeFileSync(this.stateFile, JSON.stringify(this.state)); } catch { } }
  start() {
    this.finder.start(); this.snake.start(); this.games.start(); this.net.start(); this.mesh.start(); this.clips.start();
    this.security.start(); this.health.start(); this.gametime.start(); this.deals.start(); this.home.start(); this.missions.start(); this.files.start(); this.sensors.start(); this.tanks.start(); this.tidy.start();
    this.ctx.keepAwake(this.missions.active().length > 0);
    this.briefTimer = setInterval(() => this.briefSchedule(), 60000);
    this.lineTimer = setInterval(() => this.refreshLine(), 10 * 60000);
    setTimeout(() => this.refreshLine(), 45000);
  }
  stop() { this.finder.stop(); this.snake.stop(); this.games.stopAll(); this.net.stop(); this.mesh.stop(); this.clips.stop(); this.security.stop(); this.health.stop(); this.gametime.stop(); this.deals.stop(); this.home.stop(); this.missions.stop(); this.files.stop(); this.sensors.stop(); this.tidy.stop(); clearInterval(this.briefTimer); clearInterval(this.lineTimer); }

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
      inbox: () => { const o = c.transfer() ? c.transfer().outbox().filter(i => !i.got) : []; return { count: o.length, names: o.map(i => i.kind === 'file' ? i.name : i.text.slice(0, 30)) }; },
      extra: () => {
        const out = [];
        const sc = this.security.score();
        if (this.security.data.lastStatus && sc.level !== 'good') out.push({ key: 'security', icon: '🛡️', title: 'Security', text: sc.issues.slice(0, 2).join(' ') + (sc.threatsThisWeek ? ` ${sc.threatsThisWeek} threat alert(s) this week.` : ''), level: sc.level === 'bad' ? 'alert' : 'info' });
        const hl = this.health.view();
        if (hl.problems && hl.problems.length) out.push({ key: 'health', icon: '🩺', title: 'PC health', text: hl.problems.join('; '), level: 'alert' });
        const fz = this.gametime.view().frozen; if (fz.length) out.push({ key: 'frozen', icon: '🧊', title: 'Frozen game', text: fz.map(x => x.game).join(', ') + ' stopped responding.', level: 'alert' });
        const sv = this.sensors.view(); if (sv.sensors.length) out.push({ key: 'sensors', icon: '🌡️', title: 'Enclosures', text: sv.sensors.map(x => x.error && !x.at ? `${x.name}: not answering` : `${x.name} ${x.temp != null ? x.temp + '°' + sv.unit : ''}${x.hum != null ? ' · ' + x.hum + '%' : ''}${x.problems.length ? ' ⚠️ ' + x.problems.join(', ') : ''}`).join(' · '), level: sv.sensors.some(x => x.problems.length || (x.error && !x.at)) ? 'alert' : 'info' });
        const ms = this.missions.active(); if (ms.length) out.push({ key: 'missions', icon: '🎯', title: 'Missions', text: ms.map(m => `${m.title}${m.notes.length ? ': ' + m.notes[m.notes.length - 1].text : ''}`).join(' · '), level: ms.some(m => m.lastStatus === 'bad') ? 'alert' : 'info' });
        const q = this.models.queue(); if (q.length) out.push({ key: 'queue', icon: '📐', title: 'Print next', text: q.slice(0, 3).map(i => i.name).join(', ') + (q.length > 3 ? ` (+${q.length - 3})` : '') });
        const deals = this.deals.view().watches.filter(w => w.found.some(f => f.seen > Date.now() - 86400000 && f.price + f.shipping <= w.target));
        if (deals.length) out.push({ key: 'deals', icon: '🏷️', title: 'Deals', text: deals.map(w => `${w.query} under $${w.target}`).join(', '), level: 'alert' });
        return out;
      }
    });
  }
  recap() {
    return buildRecap({ prints: this.prints, games: this.gametime, snake: this.snake, net: this.net, health: this.health, security: this.security, deals: this.deals, photos: this.photos,
      home: () => { const l = this.home.data.log.filter(x => x.at > Date.now() - 7 * 86400000 && x.state === 'home'); return l.length ? `came home ${l.length} time${l.length === 1 ? '' : 's'}.` : ''; },
      storage: () => {
        const days = Object.keys(this.state.storage).sort(); if (days.length < 2) return '';
        const now = this.state.storage[days[days.length - 1]], then = this.state.storage[days.find(d => d >= new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)) || days[0]];
        const diff = Math.round(then - now);
        return `${Math.round(now)} GB free (${diff > 0 ? `${diff} GB used up this week` : diff < 0 ? `${-diff} GB freed this week` : 'no change'})${diff > 0 && now / diff < 8 ? `: at this rate it fills in about ${Math.round(now / diff)} weeks` : ''}.`;
      } });
  }
  isRecap(text) { return RECAP_RE.test(String(text || '')); }
  /** Short brief line for the iPhone widget (refreshed every 10 minutes, never blocks) */
  async refreshLine() {
    try { this.line = (await this.brief()).line; } catch { }
    // Free disk space once a day (for the weekly recap's storage trend)
    try { const st = await this.ctx.stats.read(); if (st.disk && st.disk.freeGB != null) { this.state.storage[new Date().toISOString().slice(0, 10)] = st.disk.freeGB; const k = Object.keys(this.state.storage).sort().slice(-60); this.state.storage = Object.fromEntries(k.map(d => [d, this.state.storage[d]])); this.saveState(); } } catch { }
    // Weekly recap: Sunday at 6 PM (setting recapOn)
    const now = new Date();
    if (this.ctx.getSettings().recapOn !== false && now.getDay() === 0 && now.getHours() >= 18 && this.state.lastRecap !== now.toDateString()) {
      this.state.lastRecap = now.toDateString(); this.saveState();
      const r = this.recap();
      this.ctx.notify('Your week', r.sections.map(x => `${x.icon} ${x.text}`).join('\n') || 'Quiet week.', 'info');
    }
  }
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
    for (const l of [this.sensors.line(), this.tanks.line(), this.missions.line(), this.security.line(), this.health.line(), this.gametime.line(), this.deals.line(), this.models.line()]) if (l) lines.push(l);
    if (this.home.cfg().on) lines.push(`Home/away: Wyatt is ${this.home.data.state === 'home' ? 'home' : this.home.data.state === 'away' ? 'away from home' : 'unknown'} right now.`);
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
    for (const m of t.matchAll(/<violet_mission\b([^>]*)>([\s\S]*?)<\/violet_mission>/gi)) {
      try {
        const ms = this.missions.create({ goal: m[2].trim(), title: attr(m[1], 'title'), every: attr(m[1], 'every'), report: attr(m[1], 'report'), daily: /^(yes|true|1)$/i.test(attr(m[1], 'daily')), until: attr(m[1], 'until'), folder: attr(m[1], 'folder') });
        const t2 = (x) => new Date(x).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        lines.push(`🎯 Mission started: **${ms.title}**. Checking every ${ms.every} min${ms.folder ? ` in ${ms.folder}` : ''}${ms.reportAt ? `, report at ${t2(ms.reportAt)}${ms.daily ? ' every day' : ''}` : ''}${ms.endAt && !ms.endsWithReport ? `, until ${t2(ms.endAt)}` : ''}. Violet keeps the computer awake while it runs.`);
      } catch (e) { lines.push(`🎯 Couldn't start the mission: ${e.message}`); }
    }
    for (const m of t.matchAll(/<violet_mission_stop>([\s\S]*?)<\/violet_mission_stop>/gi)) {
      const ms = this.missions.findByWords(m[1].trim());
      if (ms) { this.missions.stopMission(ms.id); lines.push(`🎯 Stopped: ${ms.title}.`); } else lines.push('🎯 No running mission matches that.');
    }
    for (const m of t.matchAll(/<violet_mission_report>([\s\S]*?)<\/violet_mission_report>/gi)) {
      const ms = this.missions.findByWords(m[1].trim());
      if (ms) { this.missions.report(ms.id).catch(() => { }); lines.push(`📋 Writing the report for ${ms.title} now. It'll pop up in a minute or two.`); } else lines.push('🎯 No running mission matches that.');
    }
    for (const m of t.matchAll(/<violet_deal\b([^>]*?)\/?>/gi)) {
      try { const w = this.deals.add({ query: attr(m[1], 'query'), target: attr(m[1], 'max') }); lines.push(`🏷️ Watching for "${w.query}" under $${w.target}. I'll alert you when one shows up (I only alert, never buy).`); }
      catch (e) { lines.push(`🏷️ ${e.message}`); }
    }
    for (const m of t.matchAll(/<violet_queue>([\s\S]*?)<\/violet_queue>/gi)) {
      const r = this.models.list({ q: m[1].trim(), limit: 3 });
      if (!r.items.length) { lines.push(`📐 No 3D model matching "${m[1].trim()}".`); continue; }
      this.models.queueAdd(r.items[0].id); lines.push(`📐 Added ${r.items[0].name} to your print queue.`);
    }
    for (const m of t.matchAll(/<violet_scan\b([^>]*?)\/?>/gi)) {
      try {
        if (attr(m[1], 'quick')) { this.security.scan('quick').catch(() => { }); lines.push('🛡️ Started a quick scan. I\'ll tell you what it finds.'); continue; }
        const r = await this.security.checkFile(attr(m[1], 'path'));
        lines.push(r ? `🛡️ ${r.name}: ${r.verdict === 'threat' ? 'DANGEROUS' : r.verdict === 'warn' ? 'be careful' : 'looks clean'}. ${r.issues.join(' ')}` : '🛡️ Couldn\'t find that file.');
      } catch (e) { lines.push(`🛡️ ${e.message}`); }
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
      case 'watch': {
        // Print watchdog from the phone: last photo, and Resume / Pause / Cancel / Check now
        const w = this.ctx.watch;
        if (!w) throw new Error('The printer isn\'t set up on this computer.');
        if (method === 'GET') return w.view();
        if (b.check) { await w.check(); return w.view(); }
        if (['pause', 'resume', 'stop'].includes(b.command)) { w.command(b.command); return { ok: true }; }
        throw new Error('Unknown printer action.');
      }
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
      case 'recap':
        return this.recap();
      case 'sensors':
        if (method === 'POST') { if (b.remove) this.sensors.remove(b.remove); else if (b.test) return await this.sensors.test(b.test); else this.sensors.upsert(b); await new Promise(r => setTimeout(r, 300)); }
        return this.sensors.view();
      case 'askfiles':
        return { results: await this.files.search(q.get('q') || (b.q || ''), 6), status: this.files.status() };
      case 'mode':
        if (method === 'POST' && ['normal', 'coding', 'quick', 'teach'].includes(b.mode)) { const s = this.ctx.getSettings(); s.chatMode = b.mode; this.ctx.saveSettings(); this.ctx.send('settings:changed', s); }
        return { mode: this.ctx.getSettings().chatMode || 'normal' };
      case 'pcchat':
        if (method !== 'POST') return { ok: false };
        await this.ctx.toDesktopChat(String(b.text || '').slice(0, 4000), String(b.image || ''), !!b.send);
        return { ok: true };
      case 'missions':
        if (method === 'POST') {
          if (b.create) this.missions.create(b.create);
          else if (b.stop) this.missions.stopMission(b.stop);
          else if (b.remove) this.missions.remove(b.remove);
          else if (b.check) this.missions.check(b.check).catch(() => { });
          else if (b.report) this.missions.report(b.report).catch(() => { });
          await new Promise(r => setTimeout(r, 200));
        }
        return this.missions.view();
      case 'home':
        return this.home.view();
      case 'deals':
        if (method === 'GET') return this.deals.view();
        if (b.remove) this.deals.remove(b.remove); else if (b.run) await this.deals.run(b.run); else this.deals.add(b);
        return this.deals.view();
      case 'health':
        if (method === 'POST') await this.health.check();
        return this.health.view();
      case 'models':
        if (method === 'GET') {
          const r = this.models.list({ q: q.get('q') || '', tag: q.get('tag') || '', limit: 24 });
          const withThumb = (i) => ({ ...this.models.prepare(i.id), thumb: this.models.thumb(i.id) });
          return { queue: this.models.queue().map(withThumb), items: r.items.map(withThumb), tags: r.tags, total: r.total };
        }
        if (b.queueAdd) this.models.queueAdd(b.queueAdd); if (b.queueRemove) this.models.queueRemove(b.queueRemove); if (b.open) this.models.open(b.open, !!b.fromQueue);
        return { queue: this.models.queue() };
      case 'gametime':
        if (method === 'POST' && b.kill) await this.gametime.forceClose(b.kill);
        return this.gametime.view();
      case 'photos':
        return this.photos.view();
      case 'security':
        if (method === 'POST' && b.scan) { this.security.scan(b.scan === 'full' ? 'full' : 'quick').catch(() => { }); await new Promise(r => setTimeout(r, 300)); }
        return this.security.view();
      default: throw Object.assign(new Error('Update Violet on the computer to use this.'), { status: 404 });
    }
  }
  /** Desktop app (Settings → Tools): everything the phone can do, plus setup */
  /** Year in review: everything counted from Violet's own files on this computer. */
  yearView(year) {
    const y = Number(year) || new Date().getFullYear();
    const ms = (this.missions && this.missions.data && this.missions.data.missions) || [];
    return yearReview({
      year: y,
      chatsDir: path.join(this.ctx.userDir, 'chats'),
      prints: (this.prints && this.prints.items) || [],
      gameDays: (this.gametime && this.gametime.data && this.gametime.data.days) || {},
      photoTimes: Object.values((this.photos && this.photos.data && this.photos.data.ids) || {}),
      missions: ms.map(m => ({ created: m.created || m.startedAt || m.createdAt || 0, state: m.state })),
      replays: this.ctx.replaysList ? this.ctx.replaysList() : []
    });
  }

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
      case 'recap:get': return this.recap();
      case 'brain:brave-key': c.setSecret('brave', String(b.key || '')); { const s = c.getSettings(); s.hasBraveKey = !!String(b.key || '').trim(); c.saveSettings(); } return {};
      case 'files:status': return this.files.status();
      case 'files:build': this.files.build().catch(() => { }); await new Promise(r => setTimeout(r, 300)); return this.files.status();
      case 'files:search': return { results: await this.files.search(b.q || '', 8), status: this.files.status() };
      case 'files:add-folder': { const d = await c.pickFolder(); if (d) { const s = c.getSettings(); s.ragFolders = [...new Set([...(s.ragFolders || []), d])]; c.saveSettings(); this.files.build().catch(() => { }); } return this.files.status(); }
      case 'files:remove-folder': { const s = c.getSettings(); s.ragFolders = (s.ragFolders || []).filter(x => x !== b.folder); c.saveSettings(); this.files.build().catch(() => { }); return this.files.status(); }
      case 'files:open': c.reveal(b.file); return {};
      case 'sensors:list': return this.sensors.view();
      case 'sensors:save': this.sensors.upsert(b); return this.sensors.view();
      case 'sensors:remove': this.sensors.remove(b.id); return this.sensors.view();
      case 'sensors:test': return await this.sensors.test(b.url);
      case 'sensors:firmware': c.reveal(c.firmwarePath()); return { path: c.firmwarePath() };
      case 'tanks:view': return { ...this.tanks.view(), sensors: this.sensors.view().sensors.map(x => ({ id: x.id, name: x.name, temp: x.temp })) };
      case 'tanks:save': this.tanks.upsert(b); return this.tanks.view();
      case 'tanks:remove': this.tanks.remove(String(b.id)); return this.tanks.view();
      case 'tanks:test': await setPlug(b.plug || {}, !!b.on); return { ok: true };
      case 'year:view': return this.yearView(b.year);
      case 'year:story': {
        const r = this.yearView(b.year);
        if (r.empty) throw new Error('Not enough to write about yet.');
        if (!c.storyAI) throw new Error('Writing the recap isn\'t available.');
        return { story: await c.storyAI(storyPrompt(r)) };
      }
      case 'tidy:view': return this.tidy.view();
      case 'tidy:plan': await this.tidy.plan(); return this.tidy.view();
      case 'tidy:apply': { const r = await this.tidy.apply(); return { ...this.tidy.view(), result: r }; }
      case 'tidy:undo': { const r = this.tidy.undo(); return { ...this.tidy.view(), undone: r.back }; }
      case 'tidy:trash': await this.tidy.trashFile(b.path); return this.tidy.view();
      case 'tidy:open': c.openFile(this.tidy.dir); return {};
      case 'missions:list': return this.missions.view();
      case 'missions:create': this.missions.create(b); return this.missions.view();
      case 'missions:stop': this.missions.stopMission(b.id); return this.missions.view();
      case 'missions:remove': this.missions.remove(b.id); return this.missions.view();
      case 'missions:check': this.missions.check(b.id).catch(() => { }); await new Promise(r => setTimeout(r, 200)); return this.missions.view();
      case 'missions:report': this.missions.report(b.id).catch(() => { }); await new Promise(r => setTimeout(r, 200)); return this.missions.view();
      case 'missions:pick-folder': return { folder: await c.pickFolder(), project: c.defaultFolder ? c.defaultFolder() : '' };
      case 'home:view': return { ...this.home.view(), computers: (await this.ctx.fleet.list().catch(() => [])).filter(x => x.canWake).map(x => ({ host: new URL(x.url).host, name: x.name })),
        routines: [], phonesKnown: Object.values(this.net.data.devices).filter(d => (this.home.cfg().phones || []).includes(d.mac)).map(d => d.name || d.hostname || d.mac) };
      case 'home:save': { const s = c.getSettings(); s.presence = { ...(s.presence || {}), ...b }; c.saveSettings(); this.home.tick().catch(() => { }); return this.home.view(); }
      case 'home:test': await this.home.transition(b.state === 'away' ? 'away' : 'home', 'test'); return this.home.view();
      case 'deals:list': return this.deals.view();
      case 'deals:add': this.deals.add(b); return this.deals.view();
      case 'deals:remove': this.deals.remove(b.id); return this.deals.view();
      case 'deals:update': this.deals.update(b.id, b); return this.deals.view();
      case 'deals:run': await this.deals.run(b.id); return this.deals.view();
      case 'health:view': return this.health.view();
      case 'health:check': return await this.health.check();
      case 'models:list': return this.models.list(b);
      case 'models:prepare': return { item: this.models.prepare(b.id), thumb: this.models.thumb(b.id) };
      case 'models:stl': return { data: this.models.stlBytes(b.id) };
      case 'models:save-thumb': this.models.saveThumb(b.id, b.dataUrl); return {};
      case 'models:tags': this.models.setTags(b.id, b.tags); return { item: this.models.item(this.models.find(b.id)) };
      case 'models:note': this.models.setNote(b.id, b.note); return {};
      case 'models:queue': return { queue: this.models.queue() };
      case 'models:queue-add': this.models.queueAdd(b.id); return { queue: this.models.queue() };
      case 'models:queue-remove': this.models.queueRemove(b.id); return { queue: this.models.queue() };
      case 'models:queue-move': this.models.queueMove(b.id, b.dir); return { queue: this.models.queue() };
      case 'models:open': return this.models.open(b.id, !!b.fromQueue);
      case 'models:reveal': c.reveal(this.models.find(b.id).path); return {};
      case 'models:library': fs.mkdirSync(this.models.libraryDir, { recursive: true }); c.openFile(this.models.libraryDir); return {};
      case 'gametime:view': return this.gametime.view();
      case 'gametime:kill': return await this.gametime.forceClose(b.pid);
      case 'photos:view': return this.photos.view();
      case 'photos:open': { const d = this.photos.getDir(); fs.mkdirSync(d, { recursive: true }); c.openFile(d); return {}; }
      case 'security:view': return this.security.view();
      case 'security:status': await this.security.status(); return this.security.view();
      case 'security:scan': return await this.security.scan(b.kind === 'full' ? 'full' : 'quick');
      case 'security:update': await this.security.updateDefinitions(); return this.security.view();
      case 'security:check-file': { const p = b.path || await c.pickFile(); if (!p) return {}; return { result: await this.security.checkFile(p) }; }
      case 'security:threats': return { threats: await this.security.threats() };
      case 'security:startup': return { items: await this.security.startupItems() };
      case 'security:remove-startup': await this.security.removeStartup(b.id); return { items: await this.security.startupItems() };
      case 'security:vt-key': c.setSecret('virustotal', String(b.key || '').trim()); { const s = c.getSettings(); s.secVirusTotal = !!String(b.key || '').trim(); c.saveSettings(); } return this.security.view();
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
    const fs2 = this.files.status();
    if (fs2.folders.length) rows.push(['Ask my files', fs2.error ? 'warn' : 'ok', fs2.error || `${fs2.files} files, ${fs2.chunks} passages${fs2.meaning ? `, meaning search on (${fs2.model})` : ', keyword search'}.`]);
    for (const x of this.sensors.view().sensors) rows.push([`Sensor: ${x.name}`, x.error ? 'fail' : x.problems.length ? 'warn' : 'ok', x.error ? `Not answering (${x.error}).` : `${x.temp != null ? x.temp + '°' : ''}${x.hum != null ? ' ' + x.hum + '%' : ''}${x.problems.length ? ': ' + x.problems.join(', ') : ''}`]);
    const sc = this.security.score(), sst = this.security.data.lastStatus;
    if (sst) rows.push(['Security', sc.level === 'good' ? 'ok' : sc.level === 'bad' ? 'fail' : 'warn', sc.level === 'good' ? `${this.security.engineName()} is on and up to date.` : sc.issues.join(' ')]);
    const hl = this.health.view();
    if (hl.at) rows.push(['Drive health', hl.problems.length ? 'fail' : 'ok', hl.problems.length ? hl.problems.join('; ') : `${hl.drives.length} drive${hl.drives.length === 1 ? '' : 's'} healthy.`]);
    rows.push(['Find anything', f.files ? 'ok' : 'warn', f.files ? `${f.files.toLocaleString()} files indexed in ${f.folders.length} folders.` : 'Indexing your folders…']);
    return rows;
  }
}

module.exports = { Labs, TOOLS_PROMPT };
