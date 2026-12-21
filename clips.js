// ============================================================
// Clipboard history: the last things you copied on this computer
// (text only), searchable, and shared with your phone and your other
// Violet computers. Kept only on this computer.
// Things that look like passwords or keys are skipped (on by default).
// ============================================================
const fs = require('fs');
const os = require('os');

/** One word, 8-100 characters, mixing letters + digits/symbols, or a known key shape → probably a secret */
function looksSecret(t) {
  const s = t.trim();
  if (/^(sk|pk|rk|ghp|gho|github_pat|xox[abp]|AKIA|AIza|eyJ)[\w\-.]{10,}/.test(s)) return true;       // API keys / tokens
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s)) return true;
  if (/\s/.test(s) || s.length < 8 || s.length > 100) return false;
  if (/^https?:\/\//i.test(s) || /^[\w.+-]+@[\w-]+\.[\w.]+$/.test(s) || /^[A-Za-z]:\\|^\//.test(s)) return false;   // links, emails, paths
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^\w]/].filter(r => r.test(s)).length;
  return classes >= 3;
}

class ClipHistory {
  /** opts: file, clipboard (electron), getSettings() */
  constructor(opts) {
    Object.assign(this, opts);
    this.items = [];
    try { this.items = JSON.parse(fs.readFileSync(this.file, 'utf8')).items || []; } catch { }
    this.last = '';
    this.host = os.hostname();
  }
  cfg() { const s = this.getSettings(); return { on: s.clipHistory !== false, skipSecrets: s.clipSkipSecrets !== false, keep: Math.min(200, Math.max(10, Number(s.clipKeep) || 50)) }; }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ items: this.items })); } catch { } }
  start() { try { this.last = this.clipboard.readText(); } catch { } this.timer = setInterval(() => this.tick(), 1000); }
  stop() { clearInterval(this.timer); }
  tick() {
    const c = this.cfg(); if (!c.on) return;
    let t = ''; try { t = this.clipboard.readText(); } catch { return; }
    if (!t || t === this.last) return;
    this.last = t;
    this.add(t, this.host);
  }
  add(t, from) {
    const c = this.cfg();
    t = String(t); if (!t.trim() || t.length > 20000) return null;
    if (c.skipSecrets && looksSecret(t)) return null;
    this.items = this.items.filter(i => i.text !== t);
    const it = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: t, at: Date.now(), from: from || this.host };
    this.items.unshift(it);
    this.items = this.items.slice(0, c.keep);
    this.save();
    return it;
  }
  list(q) { const w = String(q || '').toLowerCase().trim(); return (w ? this.items.filter(i => i.text.toLowerCase().includes(w)) : this.items).slice(0, 100); }
  remove(id) { this.items = this.items.filter(i => i.id !== id); this.save(); }
  clear() { this.items = []; this.save(); }
  /** Copy an old item again (it moves to the top) */
  use(id) { const it = this.items.find(i => i.id === id); if (!it) throw new Error('Gone.'); this.last = it.text; this.clipboard.writeText(it.text); this.items = [it, ...this.items.filter(i => i !== it)]; this.save(); return it; }
}

module.exports = { ClipHistory, looksSecret };
