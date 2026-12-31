// ============================================================
// Downloads cleaner. Once a week (or when you click), Violet:
//   - sorts files older than N days into folders inside Downloads:
//     Installers, Archives, Images, Videos, Music, Documents, 3D models, Code, Other
//   - flags duplicates (same size and same content) and huge old files
// It only MOVES files. Nothing is deleted unless you click "Move to Recycle
// Bin" on a flagged file yourself, and every tidy can be undone.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = [
  ['Installers', /\.(exe|msi|msix|appx|dmg|pkg|deb|rpm|appimage|apk)$/i],
  ['Archives', /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|iso|img)$/i],
  ['Images', /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|svg|psd|raw|cr2|nef)$/i],
  ['Videos', /\.(mp4|mov|mkv|avi|webm|m4v|wmv|flv)$/i],
  ['Music', /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i],
  ['Documents', /\.(pdf|docx?|xlsx?|pptx?|odt|ods|txt|rtf|md|csv|epub)$/i],
  ['3D models', /\.(stl|3mf|step|stp|obj|gcode|f3d|blend)$/i],
  ['Code', /\.(js|ts|py|json|html|css|c|cpp|h|ino|sh|ps1|bat|java|cs|go|rs|lua|yml|yaml)$/i]
];
const FOLDERS = new Set([...KINDS.map(k => k[0]), 'Other', 'Violet']);     // Violet = files sent from your phone
const kindOf = (name) => (KINDS.find(([, re]) => re.test(name)) || ['Other'])[0];
const hash = (f) => new Promise((res, rej) => { const h = crypto.createHash('sha1'); fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

class Tidy {
  /** opts: file (state), dir (Downloads), getSettings(), notify(title, msg, level), trash(path) → Promise */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { last: null, undo: [], lastRun: 0, plan: null };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  cfg() { const s = this.getSettings(); return { on: !!s.tidyOn, auto: !!s.tidyAuto, days: Math.max(1, Number(s.tidyDays) || 14), hugeGB: Math.max(0.2, Number(s.tidyHugeGB) || 1) }; }
  start() { this.timer = setInterval(() => this.weekly().catch(() => { }), 3600000); setTimeout(() => this.weekly().catch(() => { }), 5 * 60000); }
  stop() { clearInterval(this.timer); }

  /** What would happen (nothing is changed) */
  async plan() {
    const c = this.cfg(), now = Date.now();
    let ents = []; try { ents = fs.readdirSync(this.dir, { withFileTypes: true }); } catch { throw new Error(`Can't open ${this.dir}.`); }
    const moves = [], files = [];
    for (const e of ents) {
      if (!e.isFile() || e.name.startsWith('.') || /\.(crdownload|part|tmp|partial|download)$/i.test(e.name) || /^desktop\.ini$/i.test(e.name)) continue;
      const p = path.join(this.dir, e.name);
      let st; try { st = fs.statSync(p); } catch { continue; }
      files.push({ p, name: e.name, size: st.size, mtime: st.mtimeMs });
      if (now - st.mtimeMs >= c.days * 86400000) moves.push({ from: p, name: e.name, folder: kindOf(e.name), size: st.size });
    }
    // Also look one level into the sorted folders for duplicates/huge files
    for (const f of FOLDERS) {
      const d = path.join(this.dir, f);
      try { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isFile()) { const p = path.join(d, e.name); const st = fs.statSync(p); files.push({ p, name: e.name, size: st.size, mtime: st.mtimeMs }); } } catch { }
    }
    // Duplicates: same size first (cheap), then same content
    const bySize = new Map();
    for (const f of files) if (f.size > 1024) { if (!bySize.has(f.size)) bySize.set(f.size, []); bySize.get(f.size).push(f); }
    const dupes = [];
    for (const group of bySize.values()) {
      if (group.length < 2) continue;
      const byHash = new Map();
      for (const f of group) { try { const h = await hash(f.p); if (!byHash.has(h)) byHash.set(h, []); byHash.get(h).push(f); } catch { } }
      for (const g of byHash.values()) if (g.length > 1) { g.sort((a, b) => a.mtime - b.mtime); dupes.push({ keep: g[0].p, extra: g.slice(1).map(x => ({ path: x.p, name: x.name, size: x.size })) }); }
    }
    const huge = files.filter(f => f.size >= c.hugeGB * 1e9 && now - f.mtime > 30 * 86400000).map(f => ({ path: f.p, name: f.name, size: f.size, mtime: f.mtime }));
    const byFolder = {}; for (const m of moves) byFolder[m.folder] = (byFolder[m.folder] || 0) + 1;
    const extraBytes = dupes.reduce((a, d) => a + d.extra.reduce((x, y) => x + y.size, 0), 0) + huge.reduce((a, h) => a + h.size, 0);
    const p = { at: now, moves, byFolder, dupes, huge, freeableGB: Math.round(extraBytes / 1e8) / 10, freeBytes: extraBytes, olderThanDays: c.days };
    this.data.plan = p; this.save();
    return p;
  }
  /** Do the moves (from a fresh plan). Returns {moved, skipped} */
  async apply() {
    const p = await this.plan();
    const done = [], skipped = [];
    for (const m of p.moves) {
      const dir = path.join(this.dir, m.folder);
      try {
        fs.mkdirSync(dir, { recursive: true });
        let to = path.join(dir, m.name);
        for (let i = 2; fs.existsSync(to); i++) to = path.join(dir, `${path.parse(m.name).name} (${i})${path.extname(m.name)}`);
        fs.renameSync(m.from, to);
        done.push({ from: m.from, to });
      } catch (e) { skipped.push({ name: m.name, error: e.code === 'EBUSY' || e.code === 'EPERM' ? 'in use' : e.message }); }
    }
    this.data.undo = done; this.data.last = { at: Date.now(), moved: done.length, skipped: skipped.length, byFolder: p.byFolder }; this.data.lastRun = Date.now();
    this.save();
    return { moved: done.length, skipped, plan: p };
  }
  undo() {
    let back = 0;
    for (const m of (this.data.undo || []).slice().reverse()) { try { if (fs.existsSync(m.to) && !fs.existsSync(m.from)) { fs.renameSync(m.to, m.from); back++; } } catch { } }
    this.data.undo = []; this.data.last = { ...(this.data.last || {}), undone: true }; this.save();
    return { back };
  }
  /** Only on your click: the file goes to the Recycle Bin / Trash (you can restore it there) */
  async trashFile(p) {
    const abs = path.resolve(p);
    if (!abs.startsWith(path.resolve(this.dir) + path.sep)) throw new Error('Violet only cleans up inside Downloads.');
    await this.trash(abs);
    if (this.data.plan) { this.data.plan.dupes.forEach(d => { d.extra = d.extra.filter(x => x.path !== abs); }); this.data.plan.dupes = this.data.plan.dupes.filter(d => d.extra.length); this.data.plan.huge = this.data.plan.huge.filter(h => h.path !== abs); this.save(); }
    return { ok: true };
  }
  /** Sunday: tidy automatically (if allowed) or tell you it's ready */
  async weekly() {
    const c = this.cfg(); const now = new Date();
    if (!c.on || now.getDay() !== 0 || now.getHours() < 11 || Date.now() - this.data.lastRun < 5 * 86400000) return;
    this.data.lastRun = Date.now(); this.save();
    if (c.auto) {
      const r = await this.apply();
      if (r.moved && this.notify) this.notify('Downloads tidied', `Sorted ${r.moved} file${r.moved === 1 ? '' : 's'} into folders. ${r.plan.dupes.length ? `${r.plan.dupes.length} duplicate${r.plan.dupes.length === 1 ? '' : 's'} to review. ` : ''}Undo it in Tools → Downloads.`, 'info');
    } else {
      const p = await this.plan();
      if ((p.moves.length || p.dupes.length || p.huge.length) && this.notify) this.notify('Downloads could use a tidy', `${p.moves.length} file${p.moves.length === 1 ? '' : 's'} to sort${p.freeableGB ? `, about ${p.freeableGB} GB of duplicates/old big files to review` : ''}. Open Tools → Downloads to do it.`, 'info');
    }
  }
  view() { return { ...this.cfg(), dir: this.dir, last: this.data.last, canUndo: (this.data.undo || []).length > 0, plan: this.data.plan }; }
}

module.exports = { Tidy, kindOf };
