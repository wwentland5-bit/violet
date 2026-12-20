// ============================================================
// Send between devices
//   Phone → computer: text/links (copied to the clipboard) and files/photos
//                     (saved in Downloads/Violet).
//   Computer → phone: an "outbox" the phone picks up (text to copy, files to save).
// Only paired phones can use it (checked in remote.js).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILE = 500 * 1024 * 1024;   // 500 MB
const KEEP_MS = 3 * 24 * 3600000;     // outbox items live 3 days

/** "../../evil.exe" → "evil.exe"; keeps letters, numbers, spaces, dots, dashes */
function safeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[^\w .()+\-\u00C0-\u024F]/g, '_').replace(/^\.+/, '').slice(0, 120).trim();
  return base || 'file';
}
/** a name that doesn't exist yet in dir: "photo.jpg" → "photo (2).jpg" */
function freeName(dir, name) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  let n = name, i = 2;
  while (fs.existsSync(path.join(dir, n))) n = `${stem} (${i++})${ext}`;
  return n;
}

class Transfer {
  /** opts.inboxDir, opts.stateFile, opts.onReceived(item), opts.onOutbox(list) */
  constructor(opts) {
    Object.assign(this, opts);
    try { this.state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { this.state = { outbox: [], received: [] }; }
    this.prune();
  }
  save() { try { fs.writeFileSync(this.stateFile, JSON.stringify(this.state)); } catch { /* best effort */ } }
  prune() {
    const cut = Date.now() - KEEP_MS;
    this.state.outbox = (this.state.outbox || []).filter(i => i.at > cut && (i.kind !== 'file' || fs.existsSync(i.path)));
    this.state.received = (this.state.received || []).slice(-50);
  }

  // ----- phone → computer -----
  receiveText(text, from = 'phone') {
    const t = String(text || '').trim().slice(0, 100000);
    if (!t) throw new Error('Nothing to send.');
    const isLink = /^https?:\/\/\S+$/i.test(t);
    const item = { id: crypto.randomBytes(5).toString('hex'), kind: isLink ? 'link' : 'text', text: t, from, at: Date.now() };
    this.state.received.push(item); this.prune(); this.save();
    if (this.onReceived) this.onReceived(item);
    return item;
  }
  /** Stream a file from the request straight to disk (no big buffers) */
  receiveFile(req, name, from = 'phone') {
    return new Promise((resolve, reject) => {
      fs.mkdirSync(this.inboxDir, { recursive: true });
      const fileName = freeName(this.inboxDir, safeName(name));
      const full = path.join(this.inboxDir, fileName);
      const tmp = full + '.part';
      const out = fs.createWriteStream(tmp);
      let size = 0, failed = false;
      const fail = (err) => { if (failed) return; failed = true; out.destroy(); fs.rm(tmp, { force: true }, () => {}); reject(err); };
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_FILE) { req.destroy(); fail(new Error('That file is over 500 MB.')); }
      });
      req.on('error', fail);
      out.on('error', fail);
      out.on('finish', () => {
        if (failed) return;
        if (!size) { fs.rm(tmp, { force: true }, () => {}); return reject(new Error('The file was empty.')); }
        fs.renameSync(tmp, full);
        const item = { id: crypto.randomBytes(5).toString('hex'), kind: 'file', name: fileName, path: full, size, from, at: Date.now() };
        this.state.received.push(item); this.prune(); this.save();
        if (this.onReceived) this.onReceived(item);
        resolve(item);
      });
      req.pipe(out);
    });
  }

  // ----- computer → phone -----
  sendText(text) {
    const t = String(text || '').trim().slice(0, 100000);
    if (!t) throw new Error('Nothing to send.');
    const item = { id: crypto.randomBytes(6).toString('hex'), kind: /^https?:\/\/\S+$/i.test(t) ? 'link' : 'text', text: t, at: Date.now(), got: false };
    this.state.outbox.push(item); this.prune(); this.save();
    if (this.onOutbox) this.onOutbox(item);
    return item;
  }
  sendFile(filePath) {
    const st = fs.statSync(filePath);
    if (!st.isFile()) throw new Error('That isn\'t a file.');
    if (st.size > MAX_FILE) throw new Error('That file is over 500 MB.');
    const item = { id: crypto.randomBytes(6).toString('hex'), kind: 'file', name: safeName(path.basename(filePath)), path: filePath, size: st.size, at: Date.now(), got: false };
    this.state.outbox.push(item); this.prune(); this.save();
    if (this.onOutbox) this.onOutbox(item);
    return item;
  }
  /** What the phone sees (no file paths) */
  outbox() {
    this.prune();
    return this.state.outbox.slice(-30).reverse().map(({ path: _p, ...rest }) => rest);
  }
  outboxFile(id) { const i = this.state.outbox.find(x => x.id === id && x.kind === 'file'); return i && fs.existsSync(i.path) ? i : null; }
  markGot(id) { const i = this.state.outbox.find(x => x.id === id); if (i) { i.got = true; this.save(); } return !!i; }
  removeOut(id) { this.state.outbox = this.state.outbox.filter(x => x.id !== id); this.save(); }
  received() { return this.state.received.slice(-20).reverse().map(({ path: _p, ...rest }) => rest); }
}

module.exports = { Transfer, safeName, MAX_FILE };
