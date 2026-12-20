// ============================================================
// Card scanner: point the phone's Live camera at a baseball card, Violet
// identifies it, estimates an ungraded value, and adds it to your collection.
// The collection is kept here and as a spreadsheet file you can open:
//   Documents/Violet/Card collection.csv
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CARD_PROMPT = 'CARD SCAN: the user is scanning a trading card (usually a baseball card) with their camera. Open the photo, identify the card ' +
  '(player, year, brand/set, card number, team, any parallel/variation), judge its visible condition honestly (corners, edges, centering, surface), ' +
  'and estimate a realistic UNGRADED value range in USD using web search for recent sold prices when you can. Say whether grading looks worth it. ' +
  'If you can\'t read it clearly, say what to fix (glare, angle, closer) instead of guessing. ' +
  'At the END of your reply add exactly one hidden tag with JSON: <violet_card>{"player":"","year":"","set":"","number":"","team":"","variation":"","condition":"","value_low":0,"value_high":0,"grade":"yes|no|maybe","notes":""}</violet_card> ' +
  '(only when you identified the card). Before it, tell the user in 2-3 spoken sentences: what the card is, the value range, and the grading tip.';

const COLS = ['player', 'year', 'set', 'number', 'team', 'variation', 'condition', 'value_low', 'value_high', 'grade', 'notes', 'scanned'];
const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

class Cards {
  constructor({ file, csvFile }) {
    this.file = file; this.csvFile = csvFile;
    try { this.items = JSON.parse(fs.readFileSync(file, 'utf8')).items || []; } catch { this.items = []; }
  }
  save() {
    try { fs.writeFileSync(this.file, JSON.stringify({ items: this.items })); } catch { /* best effort */ }
    try {
      fs.mkdirSync(path.dirname(this.csvFile), { recursive: true });
      const rows = [COLS.join(','), ...this.items.map(c => COLS.map(k => csvCell(k === 'scanned' ? new Date(c.scanned).toLocaleString() : c[k])).join(','))];
      fs.writeFileSync(this.csvFile, rows.join('\r\n'));
    } catch { /* the spreadsheet is a convenience */ }
  }
  /** Card JSON from Violet's reply (the <violet_card> tag) → saved entry, or null */
  fromReply(text) {
    const m = /<violet_card>([\s\S]*?)<\/violet_card>/i.exec(String(text || ''));
    if (!m) return null;
    let c; try { c = JSON.parse(m[1].trim()); } catch { return null; }
    if (!c || !String(c.player || '').trim()) return null;
    const num = (v) => { const n = Number(String(v ?? '').replace(/[$,]/g, '')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0; };
    const entry = { id: crypto.randomBytes(5).toString('hex'), scanned: Date.now() };
    for (const k of ['player', 'year', 'set', 'number', 'team', 'variation', 'condition', 'grade', 'notes']) entry[k] = String(c[k] ?? '').slice(0, 200);
    entry.value_low = num(c.value_low); entry.value_high = Math.max(entry.value_low, num(c.value_high));
    // Same card scanned twice in a row: update instead of adding a duplicate
    const last = this.items[this.items.length - 1];
    if (last && last.player === entry.player && last.year === entry.year && last.set === entry.set && last.number === entry.number && Date.now() - last.scanned < 120000) {
      Object.assign(last, entry, { id: last.id }); this.save(); return { ...last, updated: true, count: this.items.length };
    }
    this.items.push(entry); this.save();
    return { ...entry, count: this.items.length };
  }
  remove(id) { this.items = this.items.filter(c => c.id !== id); this.save(); return true; }
  summary() {
    const low = this.items.reduce((s, c) => s + (c.value_low || 0), 0), high = this.items.reduce((s, c) => s + (c.value_high || 0), 0);
    const worth = this.items.filter(c => c.grade === 'yes').length;
    return { count: this.items.length, low: Math.round(low), high: Math.round(high), gradeCandidates: worth, file: this.csvFile,
      recent: this.items.slice(-12).reverse().map(c => ({ id: c.id, title: [c.year, c.set, c.player, c.number ? '#' + c.number : ''].filter(Boolean).join(' '), value: c.value_high ? `$${c.value_low}–$${c.value_high}` : '', grade: c.grade })) };
  }
}

module.exports = { Cards, CARD_PROMPT };
