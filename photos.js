// ============================================================
// Phone photo backup (receiving side). The Violet iPhone app sends new
// photos and videos over home Wi-Fi; they land in
//   Pictures/Violet Phone Backup/<year>-<month>/
// with their original names and dates. Each photo is sent once (the app
// sends an id; Violet remembers which ids it already has).
// ============================================================
const fs = require('fs');
const path = require('path');

const MAX = 4 * 1024 * 1024 * 1024;   // 4 GB per file (long videos)

class PhotoBackup {
  /** opts: file, getDir() */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { ids: {}, count: 0, bytes: 0, last: 0, lastName: '' };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  has(id) { return !!this.data.ids[String(id)]; }
  /** Stream one upload to disk. q: {name, date (ms), id} */
  receive(req, q) {
    return new Promise((resolve, reject) => {
      const id = String(q.id || '').slice(0, 100);
      if (!/^[\w.\-/+=]{6,100}$/.test(id)) return reject(Object.assign(new Error('Missing photo id.'), { status: 400 }));
      if (this.has(id)) { req.resume(); return resolve({ ok: true, already: true }); }
      const date = new Date(Number(q.date) || Date.now());
      const name = String(q.name || 'photo.jpg').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'photo.jpg';
      const dir = path.join(this.getDir(), `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`);
      fs.mkdirSync(dir, { recursive: true });
      let target = path.join(dir, name);
      for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${path.parse(name).name} (${i})${path.extname(name)}`);
      const part = target + '.part';
      const out = fs.createWriteStream(part);
      let bytes = 0, failed = false;
      req.on('data', (c) => { bytes += c.length; if (bytes > MAX && !failed) { failed = true; req.destroy(); out.destroy(); fs.rm(part, () => { }); reject(Object.assign(new Error('Too big.'), { status: 413 })); } });
      req.pipe(out);
      out.on('finish', () => {
        if (failed) return;
        if (!bytes) { fs.rm(part, () => { }); return reject(Object.assign(new Error('Empty file.'), { status: 400 })); }
        fs.renameSync(part, target);
        try { fs.utimesSync(target, date, date); } catch { }     // keep the photo's own date
        this.data.ids[id] = Date.now(); this.data.count++; this.data.bytes += bytes; this.data.last = Date.now(); this.data.lastName = name;
        this.save();
        resolve({ ok: true, saved: path.basename(target) });
      });
      out.on('error', (e) => { if (!failed) { failed = true; reject(e); } });
      req.on('aborted', () => { if (!failed) { failed = true; out.destroy(); fs.rm(part, () => { }); reject(new Error('Upload stopped.')); } });
    });
  }
  view() { return { dir: this.getDir(), count: this.data.count, gb: Math.round(this.data.bytes / 1e8) / 10, last: this.data.last, lastName: this.data.lastName }; }
}

module.exports = { PhotoBackup };
