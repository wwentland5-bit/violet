// ============================================================
// Missions: long-running jobs Violet keeps doing in the background.
//   "Check on my project every 30 minutes and give me a report at 6"
//   "Watch my print and tell me if anything looks wrong, until it's done"
//   "Every hour until 10pm, check the Rust server and the internet"
//
// Each mission: a goal (your words), how often to check, an optional
// report time (once or every day) and an optional end time.
// Every check, Violet looks (files in the folder, its own live status of
// printer/servers/network, the web) and writes a one-line note; it pings
// you right away only when something important changes. At report time
// it writes a report from all the notes and sends it to your computer,
// phone notification and phone chat.
//
// Safety: missions can READ files and search the web, but can't run
// commands or change files (Violet blocks that for every background job).
// For a project folder, Violet itself collects git status, recently
// changed files and GitHub build results so the AI can judge them.
// ============================================================
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const MIN = 60000;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', '__pycache__', '.venv', 'venv', '.cache']);
const git = (dir, args) => new Promise((res) => execFile('git', ['-C', dir, ...args], { timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (e, out) => res(e ? '' : String(out || '').trim())));

/** "18:00" / "6pm" / "+90" (minutes from now) → next time as ms, or 0 */
function parseWhen(s, now = Date.now()) {
  s = String(s || '').trim().toLowerCase();
  if (!s) return 0;
  let m = /^\+(\d{1,4})$/.exec(s); if (m) return now + Number(m[1]) * MIN;
  m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m) { const t = Date.parse(s); return isFinite(t) && t > now ? t : 0; }
  let h = Number(m[1]); const mm = Number(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12; if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || mm > 59) return 0;
  const d = new Date(now); d.setHours(h, mm, 0, 0);
  if (d.getTime() <= now + 60000) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function getJson(url) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Violet', Accept: 'application/vnd.github+json' }, timeout: 10000 }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(t) : null); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => resolve(null));
  });
}

/** What Violet gathers itself for a project folder (the AI can't run commands) */
async function gatherProject(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return '';
  // Recently changed files
  const files = [];
  const walk = (d, depth) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name) && depth < 6) walk(p, depth + 1); }
      else if (e.isFile()) { try { files.push({ p, m: fs.statSync(p).mtimeMs }); } catch { } }
      if (files.length > 20000) return;
    }
  };
  walk(dir, 0);
  files.sort((a, b) => b.m - a.m);
  out.push('Recently changed files:\n' + files.slice(0, 12).map(f => `- ${path.relative(dir, f.p)} (${new Date(f.m).toLocaleString()})`).join('\n'));
  // Git
  const branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch) {
    const status = await git(dir, ['status', '--short']);
    const log = await git(dir, ['log', '-8', '--date=relative', '--pretty=format:%h %ad %s']);
    const diff = await git(dir, ['diff', '--stat']);
    out.push(`Git branch: ${branch}\nUncommitted changes:\n${status.split('\n').slice(0, 25).join('\n') || '(none)'}\n${diff ? 'Diff summary:\n' + diff.split('\n').slice(-12).join('\n') + '\n' : ''}Latest commits:\n${log}`);
    // GitHub Actions (public repos; no key needed)
    const remote = await git(dir, ['config', '--get', 'remote.origin.url']);
    const gh = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);
    if (gh) {
      const runs = await getJson(`https://api.github.com/repos/${gh[1]}/${gh[2]}/actions/runs?per_page=5`);
      if (runs && runs.workflow_runs) out.push('GitHub Actions (latest runs):\n' + runs.workflow_runs.map(r => `- ${r.name}: ${r.status}${r.conclusion ? ' / ' + r.conclusion : ''} (${r.head_branch}, ${new Date(r.created_at).toLocaleString()}) ${r.html_url}`).join('\n'));
    }
  }
  return out.join('\n\n').slice(0, 8000);
}

class Missions {
  /** opts: file, run({prompt, folder}) → Promise<text>, notify(title, msg, level), onReport(mission, report), onChange(view), folderOk(dir) → error|null, defaultFolder() */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { missions: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    for (const m of this.data.missions) m.busy = false;
  }
  save() {
    const keep = this.data.missions.filter(m => m.state === 'active' || m.endedAt > Date.now() - 14 * 86400000).slice(-40);
    this.data.missions = keep;
    try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { }
  }
  change() { if (this.onChange) this.onChange(this.view()); }
  start() { this.timer = setInterval(() => this.tick(), 30000); setTimeout(() => this.tick(), 10000); }
  stop() { clearInterval(this.timer); }
  active() { return this.data.missions.filter(m => m.state === 'active'); }
  get(id) { const m = this.data.missions.find(x => x.id === id); if (!m) throw new Error('No such mission.'); return m; }

  /** {goal, title, every (min), report ("18:00" | ms), daily, until ("22:00" | "+120" | ms), folder, alerts} */
  create(p) {
    const goal = String(p.goal || '').trim().slice(0, 600);
    if (!goal) throw new Error('What should Violet keep an eye on?');
    const now = Date.now();
    const every = Math.min(24 * 60, Math.max(10, Math.round(Number(p.every) || 30)));
    const reportAt = typeof p.report === 'number' ? p.report : parseWhen(p.report, now);
    let endAt = typeof p.until === 'number' ? p.until : parseWhen(p.until, now);
    if (!endAt && !p.daily) endAt = reportAt || now + 12 * 3600000;   // never runs forever by accident: ends at the report, or in 12 h
    let folder = String(p.folder || '').trim();
    if (!folder && /\b(project|code|repo|app|build)\b/i.test(goal) && this.defaultFolder) folder = this.defaultFolder() || '';
    if (folder) {
      if (!fs.existsSync(folder)) throw new Error(`Can't find the folder ${folder}.`);
      const bad = this.folderOk ? this.folderOk(folder) : null;
      if (bad) throw new Error(bad);
    }
    const m = {
      id: now.toString(36) + Math.random().toString(36).slice(2, 5),
      title: String(p.title || goal.split(/[.!?\n]/)[0]).slice(0, 70),
      goal, every, reportAt, daily: !!p.daily, endAt, folder, alerts: p.alerts !== false,
      endsWithReport: !p.daily && !!reportAt && endAt === reportAt,
      state: 'active', createdAt: now, nextCheck: now + 15000, checks: 0, notes: [], reports: [], lastStatus: 'ok', busy: false
    };
    this.data.missions.push(m); this.save(); this.change();
    return m;
  }
  stopMission(id, why = 'Stopped') { const m = this.get(id); m.state = 'done'; m.endedAt = Date.now(); m.endNote = why; this.save(); this.change(); return m; }
  remove(id) { this.data.missions = this.data.missions.filter(m => m.id !== id); this.save(); this.change(); }
  findByWords(words) { const w = String(words || '').toLowerCase(); return this.active().find(m => m.title.toLowerCase().includes(w) || m.goal.toLowerCase().includes(w)) || (this.active().length === 1 ? this.active()[0] : null); }

  async tick() {
    const now = Date.now();
    for (const m of this.active()) {
      if (m.busy) continue;
      try {
        if (m.reportAt && now >= m.reportAt) { await this.report(m.id); continue; }
        if (m.endAt && now >= m.endAt) { if (!m.reports.length || m.reports[m.reports.length - 1].at < m.endAt - m.every * MIN) await this.report(m.id, true); this.stopMission(m.id, 'Finished'); continue; }
        if (now >= m.nextCheck) await this.check(m.id);
      } catch { /* logged on the mission */ }
    }
  }

  notesText(m, n = 12) { return m.notes.slice(-n).map(x => `- ${new Date(x.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} [${x.status}] ${x.text}`).join('\n') || '(no checks yet)'; }

  async check(id) {
    const m = this.get(id);
    if (m.busy) return m;
    m.busy = true; this.change();
    try {
      const snap = m.folder ? await gatherProject(m.folder) : '';
      const prompt = `You are on a background MISSION for Wyatt. Goal (his words): "${m.goal}".\n` +
        `This is check #${m.checks + 1} at ${new Date().toLocaleString()}. You check every ${m.every} minutes${m.reportAt ? `; the report is due ${new Date(m.reportAt).toLocaleString()}` : ''}.\n` +
        (m.folder ? `Project folder: ${m.folder} (you can open files there with Read/Glob/Grep).\nWhat Violet gathered just now:\n${snap}\n` : '') +
        `Your notes from earlier checks:\n${this.notesText(m)}\n\n` +
        'Do the check now with your tools (read files, use the live status in your instructions, search the web if the goal needs it). Compare with the earlier notes and focus on what CHANGED. ' +
        'You cannot run commands or change files. Keep it short. End with exactly one tag: ' +
        '<mission_note status="ok|warn|bad" important="yes|no">one sentence: what you found</mission_note> ' +
        '(important="yes" only if Wyatt would want to hear about it right now, like a failed build, an error, something finished, or a big change).';
      const text = await this.run({ prompt, folder: m.folder, label: `Mission: ${m.title}` });
      const tag = /<mission_note\b([^>]*)>([\s\S]*?)<\/mission_note>/i.exec(text || '');
      const attr = (k) => ((new RegExp(k + '="([^"]*)"', 'i').exec(tag ? tag[1] : '') || [])[1] || '').toLowerCase();
      const note = { at: Date.now(), text: (tag ? tag[2] : String(text || '').split('\n').find(l => l.trim()) || 'Checked.').trim().slice(0, 300),
        status: ['ok', 'warn', 'bad'].includes(attr('status')) ? attr('status') : 'ok', important: attr('important') === 'yes',
        details: String(text || '').replace(/<mission_note[\s\S]*?<\/mission_note>/i, '').trim().slice(0, 1500) };
      m.notes.push(note); m.notes = m.notes.slice(-60);
      m.checks++; m.lastStatus = note.status; m.lastError = '';
      if (note.important && m.alerts && this.notify) this.notify(`${m.title}`, note.text, note.status === 'bad' ? 'alert' : 'info');
      return m;
    } catch (e) { m.lastError = e.message; return m; }
    finally { m.busy = false; m.nextCheck = Date.now() + m.every * MIN; this.save(); this.change(); }
  }

  async report(id, final = false) {
    const m = this.get(id);
    if (m.busy) return m;
    if (!m.notes.length) await this.check(id);      // at least one real look before reporting
    m.busy = true; this.change();
    try {
      const snap = m.folder ? await gatherProject(m.folder) : '';
      const since = m.reports.length ? m.reports[m.reports.length - 1].at : m.createdAt;
      const prompt = `Write Wyatt's ${final ? 'final ' : ''}REPORT for this mission. Goal (his words): "${m.goal}".\n` +
        `Covering ${new Date(since).toLocaleString()} to now (${new Date().toLocaleString()}), ${m.notes.filter(n => n.at >= since).length} checks.\n` +
        `Notes from the checks:\n${this.notesText({ notes: m.notes.filter(n => n.at >= since) }, 40)}\n` +
        (m.folder ? `\nProject folder: ${m.folder}. Current state Violet gathered:\n${snap}\n` : '') +
        '\nTake one last look with your tools if useful, then write the report in plain language, short and scannable:\n' +
        'First line: a one-line summary (no heading). Then these short sections with bullets: **What happened**, **What changed**, **Problems** (or "None"), **Next steps** (1-3 concrete suggestions). ' +
        'No hidden tags. Don\'t invent anything the notes and files don\'t show.';
      const text = String(await this.run({ prompt, folder: m.folder, label: `Report: ${m.title}` }) || '').trim();
      if (!text) throw new Error('The report came back empty.');
      const rep = { at: Date.now(), text: text.slice(0, 6000), final };
      m.reports.push(rep); m.reports = m.reports.slice(-10);
      if (m.daily && m.reportAt) { const d = new Date(m.reportAt); d.setDate(d.getDate() + 1); m.reportAt = d.getTime(); }
      else m.reportAt = 0;
      if (this.onReport) this.onReport(m, rep);
      if (m.endsWithReport || (!m.reportAt && !m.daily && (!m.endAt || m.endAt <= Date.now() + 60000))) { m.state = 'done'; m.endedAt = Date.now(); m.endNote = 'Report sent'; }
      return rep;
    } catch (e) { m.lastError = e.message; m.reportAt = m.reportAt && Date.now() + 10 * MIN; throw e; }   // try again in 10 min
    finally { m.busy = false; this.save(); this.change(); }
  }

  view() {
    return { missions: this.data.missions.slice().reverse().map(m => ({ ...m, notes: m.notes.slice(-20), reports: m.reports.slice(-5) })) };
  }
  line() {
    const a = this.active(); if (!a.length) return '';
    return 'Active missions: ' + a.map(m => `"${m.title}" (every ${m.every} min${m.reportAt ? `, report ${new Date(m.reportAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}${m.notes.length ? `; last: ${m.notes[m.notes.length - 1].text}` : ''})`).join('; ') + '.';
  }
}

module.exports = { Missions, parseWhen, gatherProject };
