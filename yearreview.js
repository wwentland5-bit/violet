// ============================================================
// Violet - Year in review
// Everything is counted on this computer from Violet's own files:
// chats, prints from the printer log, game time, phone photos
// backed up, missions, and replays. Nothing is uploaded; the
// optional written recap sends only these totals to the AI.
// ============================================================
const fs = require('fs');
const path = require('path');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STOP = new Set(('the a an and or but to of in on for with at by from is are was were be been it this that these those i me my you your we our ' +
  'can could would should will do does did have has had not no yes so if then than just about into over under up down out what how why when where who ' +
  'which there here please make get set use using give tell show want need like also some any all more most very really thing things one two its im dont ' +
  'violet hey hi hello thanks thank ok okay lets let add new now').split(' '));

const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Longest run of back-to-back days in a set of YYYY-MM-DD keys. */
function longestStreak(days) {
  const sorted = [...days].sort();
  let best = 0, run = 0, prev = null;
  for (const k of sorted) {
    const t = new Date(`${k}T12:00:00`).getTime();
    run = prev !== null && Math.round((t - prev) / 86400000) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return best;
}

/** Read the chat files and count what happened in `year`. */
function chatStats(chatsDir, year) {
  const out = { chats: 0, asked: 0, answers: 0, liveTasks: 0, days: new Set(), months: Array(12).fill(0), hours: Array(24).fill(0), weekdays: Array(7).fill(0), words: {}, first: 0 };
  let files = [];
  try { files = fs.readdirSync(chatsDir).filter(f => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    let c;
    try { c = JSON.parse(fs.readFileSync(path.join(chatsDir, f), 'utf8')); } catch { continue; }
    if (!c || !Array.isArray(c.messages)) continue;
    let used = false;
    for (const m of c.messages) {
      const t = Number(m.time) || 0;
      if (!t || new Date(t).getFullYear() !== year) continue;
      used = true;
      if (m.role === 'assistant') { out.answers++; continue; }
      if (m.role !== 'user') continue;
      out.asked++;
      if (m.kind === 'control' || m.live) out.liveTasks++;
      const d = new Date(t);
      out.days.add(dayKey(t)); out.months[d.getMonth()]++; out.hours[d.getHours()]++; out.weekdays[d.getDay()]++;
      if (!out.first || t < out.first) out.first = t;
      for (const w of String(m.text || '').toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) || []) {
        const word = w.replace(/[.-]+$/, '');
        if (word.length > 2 && !STOP.has(word)) out.words[word] = (out.words[word] || 0) + 1;
      }
    }
    if (used) out.chats++;
  }
  return out;
}

/**
 * Build the recap.
 * @param {object} src  { year, chatsDir, prints:[{end, minutes, result, job, spool}], gameDays:{ 'YYYY-MM-DD': {game: minutes} },
 *                        photoTimes:[ms], missions:[{created, state}], replays:[{created, runs}] }
 */
function yearReview(src) {
  const year = Number(src.year) || new Date().getFullYear();
  const inYear = (t) => t && new Date(t).getFullYear() === year;
  const c = chatStats(src.chatsDir, year);

  const prints = (src.prints || []).filter(p => inYear(p.end));
  const done = prints.filter(p => p.result === 'done');
  const printHours = Math.round(prints.reduce((s, p) => s + (p.minutes || 0), 0) / 60);
  const longest = done.reduce((a, p) => (!a || p.minutes > a.minutes ? p : a), null);
  const colors = {};
  for (const p of prints) if (p.spool && p.spool.name) colors[p.spool.name] = (colors[p.spool.name] || 0) + 1;

  const games = {};
  for (const [d, g] of Object.entries(src.gameDays || {})) if (d.startsWith(`${year}-`)) for (const [name, m] of Object.entries(g || {})) games[name] = (games[name] || 0) + m;
  const gameList = Object.entries(games).sort((a, b) => b[1] - a[1]).map(([game, minutes]) => ({ game, hours: Math.round(minutes / 6) / 10 }));

  const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
  const maxIdx = (arr) => arr.reduce((best, v, i) => (v > arr[best] ? i : best), 0);
  const busiestMonth = c.asked ? MONTHS[maxIdx(c.months)] : '';
  const hour = maxIdx(c.hours);
  const hourLabel = c.asked ? new Date(2000, 0, 1, hour).toLocaleTimeString('en-US', { hour: 'numeric' }) : '';

  const r = {
    year,
    chats: { started: c.chats, asked: c.asked, answers: c.answers, liveTasks: c.liveTasks, activeDays: c.days.size, streak: longestStreak(c.days),
      busiestMonth, favoriteHour: hourLabel, favoriteDay: c.asked ? DAYS[maxIdx(c.weekdays)] : '', months: c.months, first: c.first,
      topWords: top(c.words, 6).map(([w, n]) => ({ word: w, count: n })) },
    prints: { total: prints.length, done: done.length, failed: prints.filter(p => p.result === 'failed').length, hours: printHours,
      longest: longest ? { job: longest.job, hours: Math.round(longest.minutes / 6) / 10 } : null, topFilament: (top(colors, 1)[0] || [])[0] || '' },
    games: { hours: Math.round(gameList.reduce((s, g) => s + g.hours, 0)), top: gameList.slice(0, 5) },
    photos: (src.photoTimes || []).filter(inYear).length,
    missions: (src.missions || []).filter(m => inYear(m.created)).length,
    replays: { saved: (src.replays || []).filter(x => inYear(x.created)).length, runs: (src.replays || []).reduce((s, x) => s + (x.runs || 0), 0) }
  };
  r.highlights = highlights(r);
  r.empty = !r.chats.asked && !r.prints.total && !r.games.hours && !r.photos && !r.missions;
  return r;
}

/** A few plain sentences for the top of the page. */
function highlights(r) {
  const h = [];
  if (r.chats.asked) h.push(`You asked Violet ${r.chats.asked.toLocaleString()} things across ${r.chats.activeDays} days.`);
  if (r.chats.streak >= 3) h.push(`Longest streak: ${r.chats.streak} days in a row.`);
  if (r.chats.busiestMonth) h.push(`${r.chats.busiestMonth} was your busiest month, and ${r.chats.favoriteHour} your favorite time to ask.`);
  if (r.prints.total) h.push(`${r.prints.done} prints finished on your printer (${r.prints.hours} hours of printing).`);
  if (r.games.top[0]) h.push(`Most played: ${r.games.top[0].game} (${r.games.top[0].hours} hours).`);
  if (r.chats.liveTasks) h.push(`Violet took the wheel ${r.chats.liveTasks} times with Control or Live control.`);
  if (r.photos) h.push(`${r.photos.toLocaleString()} phone photos backed up.`);
  return h;
}

/** Only totals go to the AI for the written recap, never chat text. */
function storyPrompt(r) {
  const facts = JSON.stringify({ year: r.year, chats: { ...r.chats, months: undefined, first: undefined }, prints: r.prints, games: r.games, photos: r.photos, missions: r.missions, replays: r.replays });
  return `Write a short, warm, fun "year in review" for the person who uses Violet, their personal AI assistant. Use only these facts, don't invent any: ${facts}\n\n` +
    'Rules: 4 to 6 sentences, plain text, no markdown, no emoji spam (one is fine), talk to them as "you", mention the most interesting 3 or 4 facts, end with one line looking ahead to next year.';
}

module.exports = { yearReview, chatStats, longestStreak, highlights, storyPrompt, MONTHS };
