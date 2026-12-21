// ============================================================
// Find anything: search file names on this computer (and, through
// main.js, on your other Violet computers), then send a match to your phone.
//
// How it works: a background index of your everyday folders (Desktop,
// Documents, Downloads, Pictures, Videos, Music + any extra folders you add)
// is rebuilt every 30 minutes. Searching is instant because it only looks
// at that list of names. File contents are never read for the index.
// ============================================================
const fs = require('fs');
const path = require('path');
const os = require('os');

const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', 'cache', 'Cache', '__pycache__', '.venv', 'venv', 'AppData', 'Library',
  '$RECYCLE.BIN', 'System Volume Information', '.Trash', '.npm', '.gradle', '.android', '.cargo', '.rustup', 'steamapps', 'dist', 'build', 'out', '.next', 'target']);
const MAX_FILES = 400000;

/** Turn "cyd case stl" into lowercase words; dots/underscores/dashes count as spaces */
function words(s) { return String(s || '').toLowerCase().replace(/[._\-()[\]{}]+/g, ' ').split(/\s+/).filter(Boolean); }

/** Score a file name against the query words (0 = no match) */
function score(name, rel, q) {
  const n = name.toLowerCase(), r = rel.toLowerCase();
  let s = 0;
  for (const w of q) {
    if (n === w) s += 40;
    else if (n.startsWith(w)) s += 20;
    else if (n.includes(w)) s += 12;
    else if (r.includes(w)) s += 4;          // the word is in a folder name ("Prints/cyd/case.stl")
    else return 0;                            // every word must match somewhere
  }
  return s;
}

class FileFinder {
  /** opts: getSettings(), userDir */
  constructor(opts) {
    Object.assign(this, opts);
    this.files = [];        // [{p: full path, n: name, s: size, m: mtime ms}]
    this.builtAt = 0;
    this.building = null;
  }
  roots() {
    const home = os.homedir();
    const base = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map(d => path.join(home, d));
    const extra = (this.getSettings().findFolders || []).filter(Boolean);
    return [...new Set([...base, ...extra])].filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
  }
  start() {
    setTimeout(() => this.rebuild().catch(() => { }), 20000);   // let Violet finish starting first
    this.timer = setInterval(() => this.rebuild().catch(() => { }), 30 * 60000);
  }
  stop() { clearInterval(this.timer); }

  /** Walk the folders without blocking the app (yields every 500 folders) */
  rebuild() {
    if (this.building) return this.building;
    this.building = (async () => {
      const out = [];
      const stack = this.roots().map(r => ({ dir: r, depth: 0 }));
      let n = 0;
      while (stack.length && out.length < MAX_FILES) {
        const { dir, depth } = stack.pop();
        let ents;
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of ents) {
          if (e.name.startsWith('.') && e.name !== '.minecraft') continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < 12) stack.push({ dir: full, depth: depth + 1 }); continue; }
          if (!e.isFile()) continue;
          out.push({ p: full, n: e.name, s: 0, m: 0 });
        }
        if (++n % 500 === 0) await new Promise(r => setImmediate(r));
      }
      this.files = out; this.builtAt = Date.now();
      return out.length;
    })().finally(() => { this.building = null; });
    return this.building;
  }

  /** Search: best 25 matches, newest first among equal scores */
  async search(query, limit = 25) {
    const q = words(query);
    if (!q.length) return [];
    if (!this.builtAt) await this.rebuild();
    const hits = [];
    for (const f of this.files) {
      const s = score(f.n, f.p, q);
      if (s) hits.push({ f, s });
    }
    hits.sort((a, b) => b.s - a.s);
    const top = hits.slice(0, limit * 2);
    // Fill in size/date only for the few results (cheap)
    const res = [];
    for (const { f, s } of top) {
      try { const st = await fs.promises.stat(f.p); res.push({ path: f.p, name: f.n, folder: path.dirname(f.p), size: st.size, modified: st.mtimeMs, score: s }); } catch { }
    }
    res.sort((a, b) => b.score - a.score || b.modified - a.modified);
    return res.slice(0, limit);
  }

  /** Only files inside the indexed folders can be read by other computers */
  allowed(p) {
    const full = path.resolve(String(p || ''));
    return this.roots().some(r => full === r || full.startsWith(r + path.sep)) && fs.existsSync(full) && fs.statSync(full).isFile();
  }
  status() { return { files: this.files.length, builtAt: this.builtAt, folders: this.roots() }; }
}

module.exports = { FileFinder, words, score };
