// ============================================================
// Ask my files: search what's INSIDE your documents, manuals, notes and code.
//
// Violet reads the text of files in the folders you pick (txt, md, code,
// csv, html, json, and PDFs with real text), cuts it into chunks and keeps
// two kinds of search index on this computer:
//   - keywords (BM25, the same idea search engines use): always works
//   - meaning ("embeddings" from your local Ollama, e.g. embeddinggemma or
//     nomic-embed-text): finds "nozzle swap torque" even if the manual says
//     "tighten the hotend screw to 0.4 N·m"
// Nothing leaves your computer. Every chat message (computer, phone,
// missions) quietly gets the best matching snippets with their file names,
// and the local model also gets a SearchMyFiles tool.
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.rst', '.log', '.csv', '.tsv', '.json', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.xml', '.html', '.htm',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.c', '.h', '.cpp', '.hpp', '.ino', '.cs', '.java', '.kt', '.swift', '.go', '.rs', '.rb', '.php', '.lua', '.sh', '.ps1', '.bat', '.sql', '.css', '.scss', '.gcode']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', '__pycache__', '.venv', 'venv', '.cache', '$RECYCLE.BIN']);
const MAX_FILE = 8 * 1024 * 1024, CHUNK = 1100, OVERLAP = 150, MAX_CHUNKS = 60000;
const STOP = new Set('a an and are as at be but by for from has have how i if in into is it its of on or so that the their then there these this to was we what when where which who why will with you your do does did can could should would my me'.split(' '));
const words = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w.length > 1 && !STOP.has(w));

/** Text from a PDF without libraries: works for most PDFs that have real text (not scans) */
function pdfText(buf) {
  const out = [];
  const s = buf.toString('latin1');
  const re = /<<([^]*?)>>\s*stream\r?\n/g; let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length, end = s.indexOf('endstream', start); if (end < 0) break;
    let data = buf.subarray(start, end);
    if (/\/FlateDecode/.test(m[1])) { try { data = zlib.inflateSync(data); } catch { try { data = zlib.inflateRawSync(data.subarray(2)); } catch { continue; } } }
    else if (/\/Filter/.test(m[1])) continue;            // images and other encodings
    const t = data.toString('latin1');
    if (!/T[Jj]/.test(t)) continue;
    const parts = [];
    const unesc = (x) => x.replace(/\\([nrtbf()\\]|\d{1,3})/g, (_, c) => ({ n: '\n', r: '', t: ' ', b: '', f: '', '(': '(', ')': ')', '\\': '\\' }[c] ?? String.fromCharCode(parseInt(c, 8))));
    for (const op of t.matchAll(/\[((?:[^\]\\]|\\.)*)\]\s*TJ|\(((?:[^)\\]|\\.)*)\)\s*(?:Tj|'|")|(T\*|ET|Td|TD)/g)) {
      if (op[1] != null) parts.push(op[1].replace(/\(((?:[^)\\]|\\.)*)\)|(-?\d+(?:\.\d+)?)/g, (_, str, num) => str != null ? unesc(str) : (Number(num) < -200 ? ' ' : '')));
      else if (op[2] != null) parts.push(unesc(op[2]));
      else parts.push('\n');
    }
    out.push(parts.join(''));
  }
  return out.join('\n').replace(/[^\S\n]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
const htmlText = (h) => String(h).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');

function fileText(file) {
  const ext = path.extname(file).toLowerCase();
  const buf = fs.readFileSync(file);
  if (ext === '.pdf') return pdfText(buf);
  if (buf.subarray(0, 4000).includes(0)) return '';
  const t = buf.toString('utf8');
  if (ext === '.html' || ext === '.htm') return htmlText(t);
  if (ext === '.gcode') return t.split('\n').filter(l => l.startsWith(';')).slice(0, 400).join('\n');   // only slicer comments (settings), not moves
  return t;
}
/** Chunks near paragraph/line breaks, with a little overlap */
function chunk(text) {
  const out = []; let i = 0;
  while (i < text.length && out.length < 4000) {
    let end = Math.min(text.length, i + CHUNK);
    if (end < text.length) { const br = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('\n', end), text.lastIndexOf('. ', end)); if (br > i + CHUNK * 0.5) end = br + 1; }
    const piece = text.slice(i, end).trim();
    if (piece.length > 12) out.push({ start: i, text: piece });   // short notes count too
    if (end >= text.length) break;
    i = Math.max(end - OVERLAP, i + 1);
  }
  return out;
}

class FileBrain {
  /** opts: dir (index folder), getSettings(), embed(texts[]) → Promise<number[][]> | null */
  constructor(opts) {
    Object.assign(this, opts);
    fs.mkdirSync(this.dir, { recursive: true });
    this.files = {};      // path → {mtime, size, chunks: [ids]}
    this.chunks = [];     // {id, file, start, text, terms: {word: n}, len, vec?: Float32Array}
    this.df = new Map(); this.avgLen = 1;
    this.state = { building: false, done: 0, total: 0, at: 0, error: '', embedModel: '' };
    this.load();
  }
  cfg() { const s = this.getSettings(); return { on: s.ragOn !== false, folders: (s.ragFolders || []).filter(Boolean), embed: s.ragEmbed !== false, model: s.ragModel || 'embeddinggemma' }; }
  load() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8'));
      this.files = j.files || {}; this.state.at = j.at || 0; this.state.embedModel = j.embedModel || '';
      const vecBuf = fs.existsSync(path.join(this.dir, 'vectors.bin')) ? fs.readFileSync(path.join(this.dir, 'vectors.bin')) : null;
      const dim = j.dim || 0;
      this.chunks = (j.chunks || []).map((c, i) => { const terms = {}; for (const w of words(c.text)) terms[w] = (terms[w] || 0) + 1; const o = { ...c, terms, len: Object.values(terms).reduce((a, b) => a + b, 0) || 1 }; if (vecBuf && dim && c.v != null) o.vec = new Float32Array(vecBuf.buffer.slice(vecBuf.byteOffset + c.v * dim * 4, vecBuf.byteOffset + (c.v + 1) * dim * 4)); return o; });
      this.reindexTerms();
    } catch { /* first run */ }
  }
  save() {
    let dim = 0; const vecs = [];
    const chunks = this.chunks.map(c => { const o = { id: c.id, file: c.file, start: c.start, text: c.text }; if (c.vec) { dim = c.vec.length; o.v = vecs.length; vecs.push(c.vec); } return o; });
    fs.writeFileSync(path.join(this.dir, 'index.json'), JSON.stringify({ files: this.files, chunks, at: this.state.at, dim, embedModel: this.state.embedModel }));
    if (dim) { const buf = Buffer.alloc(vecs.length * dim * 4); vecs.forEach((v, i) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).copy(buf, i * dim * 4)); fs.writeFileSync(path.join(this.dir, 'vectors.bin'), buf); }
    else { try { fs.unlinkSync(path.join(this.dir, 'vectors.bin')); } catch { } }
  }
  reindexTerms() {
    this.df = new Map(); let tot = 0;
    for (const c of this.chunks) { tot += c.len; for (const w of Object.keys(c.terms)) this.df.set(w, (this.df.get(w) || 0) + 1); }
    this.avgLen = this.chunks.length ? tot / this.chunks.length : 1;
  }
  start() { setTimeout(() => this.build().catch(() => { }), 60000); this.timer = setInterval(() => this.build().catch(() => { }), 2 * 3600000); }
  stop() { clearInterval(this.timer); }

  listFiles() {
    const out = [];
    const walk = (d, depth) => {
      let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < 10) walk(p, depth + 1); }
        else if (e.isFile()) { const ext = path.extname(e.name).toLowerCase(); if (TEXT_EXT.has(ext) || ext === '.pdf') out.push(p); }
        if (out.length > 20000) return;
      }
    };
    for (const f of this.cfg().folders) walk(f, 0);
    return out;
  }

  /** Update the index: only new or changed files are read again */
  async build() {
    const c = this.cfg();
    if (!c.on || !c.folders.length || this.state.building) return this.status();
    this.state.building = true; this.state.error = '';
    try {
      const files = this.listFiles();
      const keep = new Set(files);
      for (const f of Object.keys(this.files)) if (!keep.has(f)) this.dropFile(f);
      const todo = files.filter(f => { try { const st = fs.statSync(f); return st.size <= MAX_FILE && (!this.files[f] || this.files[f].mtime !== st.mtimeMs); } catch { return false; } });
      this.state.total = todo.length; this.state.done = 0;
      let nextId = this.chunks.reduce((m, x) => Math.max(m, x.id), 0) + 1;
      for (const f of todo) {
        if (this.chunks.length > MAX_CHUNKS) { this.state.error = 'Index is full (60,000 chunks). Remove a big folder.'; break; }
        this.dropFile(f);
        let text = ''; try { text = fileText(f); } catch { }
        const st = fs.statSync(f);
        const ids = [];
        for (const ch of chunk(text)) {
          const terms = {}; for (const w of words(ch.text)) terms[w] = (terms[w] || 0) + 1;
          const o = { id: nextId++, file: f, start: ch.start, text: ch.text, terms, len: Object.values(terms).reduce((a, b) => a + b, 0) || 1 };
          this.chunks.push(o); ids.push(o.id);
        }
        this.files[f] = { mtime: st.mtimeMs, size: st.size, chunks: ids.length };
        if (++this.state.done % 50 === 0) await new Promise(r => setImmediate(r));
      }
      this.reindexTerms();
      // Meaning search: embed chunks that don't have a vector yet (in batches)
      if (c.embed && this.embed) {
        if (this.state.embedModel && this.state.embedModel !== c.model) for (const x of this.chunks) delete x.vec;   // model changed: start over
        const need = this.chunks.filter(x => !x.vec);
        for (let i = 0; i < need.length; i += 32) {
          const batch = need.slice(i, i + 32);
          let vecs;
          try { vecs = await this.embed(batch.map(x => `${path.basename(x.file)}\n${x.text}`)); }
          catch (e) { this.state.error = `Meaning search is off: ${e.message} (keyword search still works).`; break; }
          batch.forEach((x, k) => { if (vecs[k]) x.vec = Float32Array.from(vecs[k]); });
          this.state.embedModel = c.model;
          this.state.done = i; this.state.total = need.length;
        }
      }
      this.state.at = Date.now();
      this.save();
    } finally { this.state.building = false; }
    return this.status();
  }
  dropFile(f) { if (!this.files[f]) return; this.chunks = this.chunks.filter(x => x.file !== f); delete this.files[f]; }

  /** Best chunks for a question: keyword score + meaning score blended */
  async search(q, k = 6) {
    if (!this.chunks.length) return [];
    const qw = [...new Set(words(q))];
    const N = this.chunks.length, k1 = 1.4, b = 0.75;
    const scores = new Map();
    for (const c of this.chunks) {
      let s = 0;
      for (const w of qw) { const tf = c.terms[w]; if (!tf) continue; const idf = Math.log(1 + (N - this.df.get(w) + 0.5) / (this.df.get(w) + 0.5)); s += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * c.len / this.avgLen)); }
      if (s > 0) scores.set(c, { kw: s, sem: 0, matched: qw.filter(w => c.terms[w]).length });
    }
    let qv = null;
    if (this.cfg().embed && this.embed && this.chunks.some(c => c.vec)) { try { qv = Float32Array.from((await this.embed([q]))[0]); } catch { } }
    if (qv) for (const c of this.chunks) if (c.vec && c.vec.length === qv.length) {
      let dot = 0; for (let i = 0; i < qv.length; i++) dot += qv[i] * c.vec[i];       // vectors are unit length: dot = cosine
      if (dot > 0.35) { const e = scores.get(c) || { kw: 0, sem: 0, matched: 0 }; e.sem = dot; scores.set(c, e); }
    }
    const maxKw = Math.max(1e-9, ...[...scores.values()].map(x => x.kw));
    const ranked = [...scores].map(([c, x]) => ({ c, score: qv ? 0.55 * x.sem + 0.45 * (x.kw / maxKw) : x.kw / maxKw, kw: x.kw, sem: x.sem, matched: x.matched || 0 }))
      .sort((a, b) => b.score - a.score);
    // Max 2 chunks per file, so one long file doesn't crowd out the rest
    const per = {}, out = [];
    for (const r of ranked) { if ((per[r.c.file] = (per[r.c.file] || 0) + 1) > 2) continue; out.push({ file: r.c.file, name: path.basename(r.c.file), text: r.c.text, score: Math.round(r.score * 100) / 100, sem: Math.round(r.sem * 100) / 100, kw: Math.round(r.kw * 10) / 10, matched: r.matched, of: qw.length }); if (out.length >= k) break; }
    return out;
  }
  /** Snippets to quietly add to a chat message (only good matches) */
  async contextFor(q) {
    const c = this.cfg();
    if (!c.on || !this.chunks.length || String(q).trim().length < 8) return '';
    // Only clear matches: close in meaning, or most of the question's words are in the passage
    const hits = (await this.search(q, 4)).filter(h => h.sem >= 0.55 || (h.matched >= 2 && h.matched / Math.max(1, h.of) >= 0.4) || (h.of === 1 && h.matched === 1 && h.score >= 0.8));
    if (!hits.length) return '';
    return 'FROM WYATT\'S OWN FILES (may be relevant; cite the file name if you use it, ignore if not related):\n' +
      hits.map(h => `--- ${h.file}\n${h.text.slice(0, 900)}`).join('\n');
  }
  status() { const c = this.cfg(); return { on: c.on, folders: c.folders, files: Object.keys(this.files).length, chunks: this.chunks.length, meaning: this.chunks.filter(x => x.vec).length, model: c.model, ...this.state }; }
}

module.exports = { FileBrain, pdfText, chunk, words };
