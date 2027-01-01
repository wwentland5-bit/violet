// ============================================================
// Violet Routines: things Violet does on its own, on a schedule.
//
//  kind "ai"   - Violet runs a prompt ("tell me the weather and my reminders",
//                "check the RX 9070 price at Micro Center"). With notify:"alert"
//                it only tells you when the answer starts with ALERT:.
//  kind "site" - a plain check that a website/server answers (no AI, no cost).
//                Tells you when it goes down and when it's back.
//
// Schedules: "daily 07:00", "weekdays 08:30", "every 15 minutes", "every 3 hours".
// If the computer was asleep at the time, a daily routine still runs once when it
// wakes (within 3 hours), so the morning summary isn't silently skipped.
// ============================================================
const fs = require('fs');
const https = require('https');
const http = require('http');
const crypto = require('crypto');

const TICK = 30000;
const DAY = 86400000;

/** "daily 07:00" / "weekdays 8:30" / "every 15 minutes" / "every 3 hours" / "hourly" → schedule object */
function parseSchedule(text) {
  const t = String(text || '').trim().toLowerCase();
  let m = /^(daily|weekdays|every ?day)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (m) {
    let h = Number(m[2]); const min = Number(m[3] || 0);
    if (m[4] === 'pm' && h < 12) h += 12; if (m[4] === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) throw new Error('That time doesn\'t exist.');
    return { type: m[1] === 'weekdays' ? 'weekdays' : 'daily', time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
  }
  m = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)$/.exec(t);
  if (m) {
    const every = Number(m[1]) * (m[2].startsWith('h') ? 60 : 1);
    if (every < 5) throw new Error('The shortest schedule is every 5 minutes.');
    if (every > 7 * 24 * 60) throw new Error('The longest repeat is once a week.');
    return { type: 'every', every };
  }
  if (t === 'hourly' || t === 'every hour') return { type: 'every', every: 60 };
  throw new Error('Schedules look like "daily 07:00", "weekdays 8:30", "every 15 minutes" or "every 3 hours".');
}
function describeSchedule(s) {
  if (!s) return '';
  if (s.type === 'every') return s.every % 60 === 0 ? `Every ${s.every / 60 === 1 ? 'hour' : s.every / 60 + ' hours'}` : `Every ${s.every} minutes`;
  const [h, m] = s.time.split(':').map(Number);
  const clock = `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  return `${s.type === 'weekdays' ? 'Weekdays' : 'Every day'} at ${clock}`;
}

/** When this routine should run next (ms), after `from` */
function nextRun(r, from = Date.now()) {
  const s = r.schedule;
  if (s.type === 'every') return Math.max(from, (r.lastRun || 0) + s.every * 60000);
  const [h, m] = s.time.split(':').map(Number);
  const d = new Date(from); d.setHours(h, m, 0, 0);
  let t = d.getTime();
  while (t <= from || (s.type === 'weekdays' && [0, 6].includes(new Date(t).getDay()))) t += DAY;
  return t;
}
/** The most recent scheduled time at or before now (daily/weekdays) */
function lastSlot(r, now = Date.now()) {
  const s = r.schedule; if (s.type === 'every') return 0;
  const [h, m] = s.time.split(':').map(Number);
  const d = new Date(now); d.setHours(h, m, 0, 0);
  let t = d.getTime();
  if (t > now) t -= DAY;
  while (s.type === 'weekdays' && [0, 6].includes(new Date(t).getDay())) t -= DAY;
  return t;
}

function checkSite(url, timeout = 10000) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); } catch { return resolve({ up: false, detail: 'Not a web address' }); }
    const lib = u.protocol === 'http:' ? http : https;
    const started = Date.now();
    const req = lib.get(u, { timeout, headers: { 'User-Agent': 'Violet uptime check' } }, (res) => {
      res.resume();
      const up = res.statusCode < 500;
      resolve({ up, detail: `${res.statusCode} in ${Date.now() - started} ms` });
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 10 s')));
    req.on('error', (e) => resolve({ up: false, detail: e.message }));
  });
}

/** Push to the phone through ntfy (works with the app closed). JSON publish so emoji/accents are fine. */
function ntfyPush(server, topic, title, message, { priority = 3, tags = [], click = '' } = {}) {
  return new Promise((resolve, reject) => {
    if (!topic) return resolve(false);
    const body = Buffer.from(JSON.stringify({ topic, title: String(title).slice(0, 120), message: String(message).slice(0, 3500), priority, tags, ...(/^https:\/\//.test(click) ? { click } : {}) }));
    const u = new URL(server || 'https://ntfy.sh');
    const req = (u.protocol === 'http:' ? http : https).request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname.replace(/\/$/, '') || '/', method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => { res.resume(); res.statusCode < 300 ? resolve(true) : reject(new Error(`ntfy said ${res.statusCode}`)); });
    req.on('timeout', () => req.destroy(new Error('ntfy didn\'t answer')));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * ntfy notification with a photo attached (PUT the JPEG, details in headers).
 * Headers must be plain ASCII, so fancy characters are simplified.
 */
function ntfyPhoto(server, topic, title, message, jpeg, { priority = 3, tags = [] } = {}) {
  return new Promise((resolve, reject) => {
    if (!topic || !jpeg) return resolve(false);
    const ascii = (t, n) => String(t || '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x20-\x7e]/g, '').slice(0, n);
    const u = new URL(server || 'https://ntfy.sh');
    const req = (u.protocol === 'http:' ? http : https).request({ hostname: u.hostname, port: u.port || undefined, path: `${u.pathname.replace(/\/$/, '')}/${encodeURIComponent(topic)}`, method: 'PUT', timeout: 20000,
      headers: { 'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length, 'X-Title': ascii(title, 120), 'X-Message': ascii(message, 1000), 'X-Filename': 'printer.jpg', 'X-Priority': String(priority), 'X-Tags': tags.join(',') } },
    (res) => { res.resume(); res.statusCode < 300 ? resolve(true) : reject(new Error(`ntfy said ${res.statusCode}`)); });
    req.on('timeout', () => req.destroy(new Error('ntfy didn\'t answer')));
    req.on('error', reject);
    req.end(jpeg);
  });
}

class Routines {
  /**
   * opts.file, opts.runAI(routine) → {text, error}, opts.notify(routine, title, message, level),
   * opts.onChange(list)
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.items = [];
    this.running = new Set();
    try { this.items = JSON.parse(fs.readFileSync(this.file, 'utf8')).items || []; } catch { this.items = []; }
  }
  save() {
    try { fs.writeFileSync(this.file, JSON.stringify({ items: this.items }, null, 1)); } catch { /* best effort */ }
    if (this.onChange) this.onChange(this.list());
  }
  list() {
    return this.items.map(r => ({ ...r, scheduleText: describeSchedule(r.schedule), next: r.enabled ? nextRun(r) : 0, running: this.running.has(r.id) }));
  }
  add(p) {
    const kind = p.kind === 'site' ? 'site' : 'ai';
    const r = {
      id: crypto.randomBytes(6).toString('hex'),
      name: String(p.name || (kind === 'site' ? 'Website check' : 'Routine')).trim().slice(0, 60),
      kind,
      prompt: kind === 'ai' ? String(p.prompt || '').trim().slice(0, 2000) : '',
      url: kind === 'site' ? String(p.url || '').trim() : '',
      schedule: typeof p.schedule === 'string' ? parseSchedule(p.schedule) : p.schedule,
      notify: p.notify === 'alert' ? 'alert' : 'always',
      enabled: p.enabled !== false,
      createdAt: Date.now(), lastRun: 0, runs: [], siteUp: null
    };
    if (kind === 'ai' && !r.prompt) throw new Error('Tell Violet what to do in this routine.');
    if (kind === 'site') { try { const u = new URL(r.url); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { throw new Error('Use a full web address like https://example.com'); } }
    if (!r.schedule) throw new Error('Pick when it runs.');
    // Daily ones created after today's time start tomorrow; "every" ones wait one interval
    r.lastRun = r.schedule.type === 'every' ? Date.now() : lastSlot(r);
    if (this.items.length >= 50) throw new Error('That\'s a lot of routines. Remove one first.');
    this.items.push(r); this.save();
    return r;
  }
  update(id, patch) {
    const r = this.items.find(x => x.id === id); if (!r) throw new Error('Routine not found.');
    if (patch.enabled !== undefined) r.enabled = !!patch.enabled;
    if (patch.name) r.name = String(patch.name).slice(0, 60);
    if (patch.prompt !== undefined && r.kind === 'ai') r.prompt = String(patch.prompt).slice(0, 2000);
    if (patch.schedule) { r.schedule = parseSchedule(patch.schedule); r.lastRun = r.schedule.type === 'every' ? Date.now() : lastSlot(r); }
    if (patch.notify) r.notify = patch.notify === 'alert' ? 'alert' : 'always';
    this.save(); return r;
  }
  remove(id) { this.items = this.items.filter(x => x.id !== id); this.save(); }

  start() { clearInterval(this.timer); this.timer = setInterval(() => this.tick(), TICK); if (this.timer.unref) this.timer.unref(); setTimeout(() => this.tick(), 15000); }
  stop() { clearInterval(this.timer); }

  tick(now = Date.now()) {
    for (const r of this.items) {
      if (!r.enabled || this.running.has(r.id)) continue;
      let due = false;
      if (r.schedule.type === 'every') due = now - (r.lastRun || 0) >= r.schedule.every * 60000;
      else { const slot = lastSlot(r, now); due = slot > (r.lastRun || 0) && now - slot < 3 * 3600000; }   // missed while asleep: catch up within 3 h
      if (due) this.run(r.id, now).catch(() => {});
    }
  }

  async run(id, now = Date.now()) {
    const r = this.items.find(x => x.id === id); if (!r) throw new Error('Routine not found.');
    if (this.running.has(id)) return { busy: true };
    this.running.add(id);
    r.lastRun = r.schedule.type === 'every' ? now : Math.max(lastSlot(r, now), now - 1000);
    if (this.onChange) this.onChange(this.list());
    let entry;
    try {
      if (r.kind === 'site') {
        const res = await checkSite(r.url);
        entry = { at: Date.now(), ok: res.up, text: res.up ? `Up (${res.detail})` : `DOWN: ${res.detail}` };
        if (r.siteUp !== null && res.up !== r.siteUp) {
          this.notify(r, res.up ? `${r.name} is back up` : `${r.name} is DOWN`, res.up ? `${r.url} answers again.` : `${r.url} isn't answering (${res.detail}).`, res.up ? 'good' : 'alert');
        } else if (r.siteUp === null && !res.up) {
          this.notify(r, `${r.name} is DOWN`, `${r.url} isn't answering (${res.detail}).`, 'alert');
        }
        r.siteUp = res.up;
      } else {
        const res = await this.runAI(r);
        const text = String(res.text || '').trim();
        if (res.error && !text) { entry = { at: Date.now(), ok: false, text: 'Couldn\'t run: ' + res.error }; this.notify(r, `${r.name} didn't run`, res.error, 'error'); }
        else if (r.notify === 'alert') {
          const alert = /^\s*ALERT:\s*/i.test(text);
          const clean = text.replace(/^\s*ALERT:\s*/i, '').replace(/^\s*NOTHING\.?\s*$/i, '');
          entry = { at: Date.now(), ok: true, alert, text: alert ? clean : (clean || 'Checked: nothing to report.') };
          if (alert) this.notify(r, r.name, clean, 'alert');
        } else {
          entry = { at: Date.now(), ok: true, text };
          this.notify(r, r.name, text, 'info');
        }
      }
    } catch (err) {
      entry = { at: Date.now(), ok: false, text: 'Couldn\'t run: ' + err.message };
    } finally {
      this.running.delete(id);
    }
    r.runs = [entry, ...(r.runs || [])].slice(0, 15);
    this.save();
    return entry;
  }
}

/** Instructions for an automatic run (the user isn't watching) */
function routinePrompt(r) {
  return `This is an automatic Violet routine called "${r.name}" that runs on a schedule (${describeSchedule(r.schedule)}). The user is NOT watching; ` +
    'your reply becomes a phone notification, so keep it short (1-4 sentences), concrete and useful. Use web search when the task needs current info. ' +
    (r.notify === 'alert'
      ? 'This routine should only bother the user when something is worth telling: if it is, start your reply with "ALERT: " followed by the news. If not, reply with exactly: NOTHING'
      : 'Always give the result.') +
    '\n\nThe routine:\n' + r.prompt;
}

module.exports = { ntfyPhoto, Routines, parseSchedule, describeSchedule, nextRun, lastSlot, checkSite, ntfyPush, routinePrompt };
