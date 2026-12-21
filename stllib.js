// ============================================================
// 3D model library + "print next" queue.
// Finds every .stl / .3mf / .step / .obj in the folders Find anything
// indexes (plus Documents/Violet/3D models), with:
//   - size in mm and triangle count (read from the STL itself)
//   - thumbnails: 3MF files from slicers carry a preview picture inside;
//     STLs get drawn by the desktop app once and cached
//   - your tags ("CYD", "Meshtastic", "gifts") and notes
//   - a print queue you can reorder; one tap opens a model in your slicer
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const EXT = new Set(['.stl', '.3mf', '.step', '.stp', '.obj']);
const idOf = (p) => crypto.createHash('sha1').update(path.resolve(p)).digest('hex').slice(0, 16);

/** Read one file out of a zip (3MF is a zip) without extra libraries */
function zipEntry(file, wanted) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen); fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) return null;
    const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
    const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
    let o = 0;
    const names = [];
    for (let i = 0; i < count && o < cd.length; i++) {
      const method = cd.readUInt16LE(o + 10), csize = cd.readUInt32LE(o + 20), nlen = cd.readUInt16LE(o + 28), xlen = cd.readUInt16LE(o + 30), clen = cd.readUInt16LE(o + 32), lho = cd.readUInt32LE(o + 42);
      const name = cd.subarray(o + 46, o + 46 + nlen).toString('utf8');
      names.push({ name, method, csize, lho });
      o += 46 + nlen + xlen + clen;
    }
    const hit = wanted.map(w => names.find(n => (w instanceof RegExp ? w.test(n.name) : n.name === w))).find(Boolean);
    if (!hit || hit.csize > 20 * 1024 * 1024) return null;
    const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, hit.lho);
    const start = hit.lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    const data = Buffer.alloc(hit.csize); fs.readSync(fd, data, 0, hit.csize, start);
    return hit.method === 8 ? zlib.inflateRawSync(data) : hit.method === 0 ? data : null;
  } finally { fs.closeSync(fd); }
}

/** Size (mm) and triangle count of an STL (binary or text) */
function stlInfo(file) {
  const st = fs.statSync(file);
  if (st.size > 300 * 1024 * 1024) return null;
  const buf = fs.readFileSync(file);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const add = (x, y, z) => { if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z; if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z; };
  let tris = 0;
  const binCount = buf.length >= 84 ? buf.readUInt32LE(80) : 0;
  if (buf.length >= 84 && 84 + binCount * 50 === buf.length) {
    tris = binCount;
    const step = Math.max(1, Math.floor(binCount / 200000));      // sample huge meshes
    for (let i = 0; i < binCount; i += step) { const o = 84 + i * 50 + 12; for (let v = 0; v < 3; v++) add(buf.readFloatLE(o + v * 12), buf.readFloatLE(o + v * 12 + 4), buf.readFloatLE(o + v * 12 + 8)); }
  } else {
    const txt = buf.toString('latin1');
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g; let m, n = 0;
    while ((m = re.exec(txt))) { add(+m[1], +m[2], +m[3]); n++; }
    tris = Math.floor(n / 3);
  }
  if (!tris || !isFinite(min[0])) return null;
  return { triangles: tris, size: max.map((v, i) => Math.round((v - min[i]) * 10) / 10) };
}

class ModelLibrary {
  /** opts: file, thumbDir, libraryDir, finder (FileFinder), openFile(path) */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { tags: {}, notes: {}, queue: [], info: {}, printed: {} };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    fs.mkdirSync(this.thumbDir, { recursive: true });
    try { fs.mkdirSync(this.libraryDir, { recursive: true }); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }

  /** All models: from the Find index + the library folder */
  all() {
    const seen = new Map();
    const addFile = (p, n) => { if (EXT.has(path.extname(n).toLowerCase())) seen.set(path.resolve(p), n); };
    for (const f of this.finder.files) addFile(f.p, f.n);
    const walk = (d, depth = 0) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory() && depth < 6) walk(p, depth + 1); else if (e.isFile()) addFile(p, e.name); } } catch { } };
    walk(this.libraryDir);
    return [...seen].map(([p, n]) => ({ id: idOf(p), path: p, name: n }));
  }
  item(m) {
    const id = m.id;
    let st = null; try { st = fs.statSync(m.path); } catch { }
    const thumb = path.join(this.thumbDir, id + '.png');
    return { id, path: m.path, name: m.name, folder: path.dirname(m.path), type: path.extname(m.name).slice(1).toLowerCase(), size: st ? st.size : 0, modified: st ? st.mtimeMs : 0,
      tags: this.data.tags[id] || [], note: this.data.notes[id] || '', queued: this.data.queue.includes(id), info: this.data.info[id] || null, hasThumb: fs.existsSync(thumb), printed: this.data.printed[id] || 0 };
  }
  /** Search by words and/or tag; newest first */
  list({ q = '', tag = '', limit = 60 } = {}) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    let items = this.all().map(m => this.item(m));
    if (tag) items = items.filter(i => i.tags.includes(tag));
    if (words.length) items = items.filter(i => words.every(w => (i.name + ' ' + i.folder + ' ' + i.tags.join(' ')).toLowerCase().includes(w)));
    items.sort((a, b) => b.modified - a.modified);
    return { items: items.slice(0, limit), total: items.length, tags: this.tags() };
  }
  tags() { const c = {}; for (const t of Object.values(this.data.tags)) for (const x of t) c[x] = (c[x] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ tag: t, count: n })); }
  find(id) { const m = this.all().find(x => x.id === id); if (!m) throw new Error('That model is gone (moved or deleted?).'); return m; }

  /** Make sure size info + a 3MF thumbnail exist (cheap after the first time) */
  prepare(id) {
    const m = this.find(id);
    const ext = path.extname(m.name).toLowerCase();
    if (!this.data.info[id] && ext === '.stl') { try { const inf = stlInfo(m.path); if (inf) { this.data.info[id] = inf; this.save(); } } catch { } }
    const thumb = path.join(this.thumbDir, id + '.png');
    if (ext === '.3mf' && !fs.existsSync(thumb)) {
      try { const png = zipEntry(m.path, ['Metadata/plate_1.png', 'Metadata/thumbnail.png', /^Metadata\/.*\.png$/i, /thumbnail.*\.png$/i]); if (png) fs.writeFileSync(thumb, png); } catch { }
    }
    return this.item(m);
  }
  thumb(id) { const f = path.join(this.thumbDir, id + '.png'); return fs.existsSync(f) ? 'data:image/png;base64,' + fs.readFileSync(f).toString('base64') : ''; }
  /** The desktop app drew an STL preview: keep it */
  saveThumb(id, dataUrl) {
    const m = /^data:image\/png;base64,(.+)$/.exec(String(dataUrl)); if (!m) throw new Error('Bad picture.');
    const buf = Buffer.from(m[1], 'base64'); if (buf.length > 600000) throw new Error('Picture too big.');
    fs.writeFileSync(path.join(this.thumbDir, id + '.png'), buf);
  }
  /** STL bytes for drawing a preview (desktop only) */
  stlBytes(id) { const m = this.find(id); const st = fs.statSync(m.path); if (st.size > 40 * 1024 * 1024) throw new Error('Too big to preview.'); return fs.readFileSync(m.path).toString('base64'); }

  setTags(id, tags) { const t = [...new Set((tags || []).map(x => String(x).trim().toLowerCase().slice(0, 24)).filter(Boolean))].slice(0, 10); if (t.length) this.data.tags[id] = t; else delete this.data.tags[id]; this.save(); }
  setNote(id, note) { if (note) this.data.notes[id] = String(note).slice(0, 500); else delete this.data.notes[id]; this.save(); }
  queueAdd(id) { if (!this.data.queue.includes(id)) this.data.queue.push(id); this.save(); }
  queueRemove(id) { this.data.queue = this.data.queue.filter(x => x !== id); this.save(); }
  queueMove(id, dir) { const q = this.data.queue, i = q.indexOf(id), j = i + (dir < 0 ? -1 : 1); if (i < 0 || j < 0 || j >= q.length) return; [q[i], q[j]] = [q[j], q[i]]; this.save(); }
  queue() {
    const all = new Map(this.all().map(m => [m.id, m]));
    this.data.queue = this.data.queue.filter(id => all.has(id));
    return this.data.queue.map(id => this.item(all.get(id)));
  }
  /** Open in the slicer; marks it as printed-from-queue when you open it from there */
  open(id, fromQueue) { const m = this.find(id); this.openFile(m.path); if (fromQueue) { this.data.printed[id] = (this.data.printed[id] || 0) + 1; this.queueRemove(id); } this.save(); return { ok: true }; }
  line() { const q = this.queue(); return q.length ? `Print queue: ${q.slice(0, 5).map(i => i.name).join(', ')}${q.length > 5 ? ` (+${q.length - 5})` : ''}.` : ''; }
}

module.exports = { ModelLibrary, stlInfo, zipEntry, idOf };
