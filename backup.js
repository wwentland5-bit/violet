// ============================================================
// Violet - backup of everything on GitHub, saved on this computer
//
// Each backup is a folder in Documents/Violet Backups:
//   violet-source.zip   all of Violet's code (the whole GitHub repo, main branch)
//   apps/               newest Android .apk, iPhone .ipa, phone screens
//   installers/         (optional) newest Windows / Mac / Linux installers
//   README.txt          what's inside and how to put it back on GitHub
//
// Runs when you press "Back up now", and by itself once a week.
// Keeps the newest 5 backups and deletes older ones (only folders it made).
// ============================================================
const fs = require('fs');
const path = require('path');
const https = require('https');

const crypto = require('crypto');
const os = require('os');

const PREFIX = 'Violet backup ';
const KEEP = 5;
const EXT = '.violetbackup';

// ---------- Passcode lock ----------
// A locked backup is ONE file: "VIOLETBK1\n" + salt(16) + iv(12) + check(16) + AES-256-GCM data + tag(16).
// The key comes from your passcode through scrypt (slow on purpose, so guessing is slow).
// GCM also proves nothing was changed: a tampered backup refuses to unlock.
const MAGIC = Buffer.from('VIOLETBK1\n');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O or 1/I mix-ups

/** New passcode like K7QM-3XPD-9RWA-HT2C-5NBE (100 bits). */
function newPasscode() {
  const groups = [];
  for (let g = 0; g < 5; g++) { let t = ''; for (let i = 0; i < 4; i++) t += ALPHABET[crypto.randomInt(ALPHABET.length)]; groups.push(t); }
  return groups.join('-');
}
/** People type it with or without dashes, any case. */
function cleanPasscode(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function keyFrom(code, salt) { return crypto.scryptSync(cleanPasscode(code), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }); }
function keyCheck(key) { return crypto.createHash('sha256').update(key).update('violet-backup-check').digest().subarray(0, 16); }

function walkFiles(dir, pre = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkFiles(path.join(dir, e.name), pre + e.name + '/') : [pre + e.name]);
}

function writeAll(out, buf) { return new Promise((res) => { if (out.write(buf)) res(); else out.once('drain', res); }); }

/** Pack every file in `dir` into one locked file. */
async function lockFolder(dir, file, code) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = keyFrom(code, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const tmp = file + '.part';
  const out = fs.createWriteStream(tmp);
  await writeAll(out, Buffer.concat([MAGIC, salt, iv, keyCheck(key)]));
  for (const rel of walkFiles(dir)) {
    const name = Buffer.from(rel, 'utf8');
    const head = Buffer.alloc(2 + name.length + 8);
    head.writeUInt16BE(name.length, 0); name.copy(head, 2);
    head.writeBigUInt64BE(BigInt(fs.statSync(path.join(dir, rel)).size), 2 + name.length);
    await writeAll(out, cipher.update(head));
    for await (const chunk of fs.createReadStream(path.join(dir, rel))) await writeAll(out, cipher.update(chunk));
  }
  await writeAll(out, cipher.update(Buffer.alloc(2)));          // end marker
  await writeAll(out, cipher.final());
  await writeAll(out, cipher.getAuthTag());
  await new Promise((res, rej) => { out.end(res); out.on('error', rej); });
  fs.renameSync(tmp, file);
}

/** Unlock a .violetbackup into a new folder. Wrong passcode or changed file → error, nothing left behind. */
async function unlockFile(file, code, outDir) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(MAGIC.length + 44), tag = Buffer.alloc(16);
  fs.readSync(fd, head, 0, head.length, 0);
  fs.readSync(fd, tag, 0, 16, size - 16);
  fs.closeSync(fd);
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('That isn\'t a Violet backup file.');
  const salt = head.subarray(MAGIC.length, MAGIC.length + 16), iv = head.subarray(MAGIC.length + 16, MAGIC.length + 28);
  const key = keyFrom(code, salt);
  if (!crypto.timingSafeEqual(keyCheck(key), head.subarray(MAGIC.length + 28, MAGIC.length + 44))) throw new Error('Wrong passcode.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const tmpDir = outDir + '.part';
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  // Tiny state machine over the decrypted stream: [nameLen][name][size][bytes]... [0]
  let buf = Buffer.alloc(0), cur = null, left = 0n, finished = false;
  const feed = (data) => {
    buf = Buffer.concat([buf, data]);
    for (;;) {
      if (cur) {
        if (!buf.length) return;
        const take = Number(left < BigInt(buf.length) ? left : BigInt(buf.length));
        fs.writeSync(cur, buf.subarray(0, take)); buf = buf.subarray(take); left -= BigInt(take);
        if (left === 0n) { fs.closeSync(cur); cur = null; } else return;
      }
      if (finished || buf.length < 2) return;
      const n = buf.readUInt16BE(0);
      if (n === 0) { finished = true; return; }
      if (buf.length < 2 + n + 8) return;
      const rel = buf.subarray(2, 2 + n).toString('utf8');
      if (rel.includes('..') || path.isAbsolute(rel) || /[:\\]/.test(rel)) throw new Error('Damaged backup (bad file name).');
      left = buf.readBigUInt64BE(2 + n);
      buf = buf.subarray(2 + n + 8);
      const dest = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      cur = fs.openSync(dest, 'w');
      if (left === 0n) { fs.closeSync(cur); cur = null; }
    }
  };
  try {
    const stream = fs.createReadStream(file, { start: MAGIC.length + 44, end: size - 17 });
    for await (const chunk of stream) feed(decipher.update(chunk));
    feed(decipher.final());                       // throws if anything was changed
    if (!finished) throw new Error('The backup file is incomplete.');
  } catch (err) {
    if (cur) try { fs.closeSync(cur); } catch { }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw /auth|unsupported state/i.test(err.message) ? new Error('This backup was changed or damaged, so it won\'t unlock.') : err;
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.renameSync(tmpDir, outDir);
  return outDir;
}

/** GET with redirects, streamed to a file. onBytes(done, total). */
function download(url, file, onBytes, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Violet-backup', Accept: '*/*' }, timeout: 30000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 6) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), file, onBytes, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`GitHub said ${res.statusCode} for ${path.basename(file)}`)); }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const tmp = file + '.part';
      const out = fs.createWriteStream(tmp);
      res.on('data', (c) => { got += c.length; if (onBytes) onBytes(got, total); });
      res.pipe(out);
      out.on('finish', () => out.close(() => { fs.renameSync(tmp, file); resolve(got); }));
      out.on('error', (e) => { try { fs.unlinkSync(tmp); } catch { } reject(e); });
      res.on('error', (e) => { out.destroy(); try { fs.unlinkSync(tmp); } catch { } reject(e); });
    });
    req.on('timeout', () => req.destroy(new Error('GitHub took too long to answer.')));
    req.on('error', reject);
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Violet-backup', Accept: 'application/vnd.github+json' }, timeout: 20000 }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(res.statusCode === 403 ? 'GitHub is limiting requests right now. Try again in an hour.' : `GitHub said ${res.statusCode}.`));
        try { resolve(JSON.parse(t)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function folderSize(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? folderSize(p) : fs.statSync(p).size;
  }
  return n;
}

const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';

class Backup {
  /** opts: getSettings, saveSettings, getRepo() -> {owner, repo} | null, defaultDir, onProgress(state) */
  constructor(opts) { Object.assign(this, opts); this.running = false; }

  dir() { return this.getSettings().backupDir || this.defaultDir; }

  list() {
    try {
      return fs.readdirSync(this.dir(), { withFileTypes: true })
        .filter(e => e.name.startsWith(PREFIX) && !e.name.includes('(unlocked)') && (e.isDirectory() || e.name.endsWith(EXT))).map(e => e.name).sort().reverse();
    } catch { return []; }
  }

  async run({ installers = this.getSettings().backupInstallers, quiet = false } = {}) {
    if (this.running) throw new Error('A backup is already running.');
    const repo = this.getRepo();
    if (!repo) throw new Error('No GitHub repo set. Settings → General → Updates.');
    this.running = true;
    const say = (text, pct) => this.onProgress({ running: true, text, pct, quiet });
    const base = this.dir();
    const passcode = this.getPasscode ? this.getPasscode() : null;
    const name = PREFIX + stamp();
    // Locked backups are built in a temp folder first, so nothing unlocked stays on disk
    const folder = passcode ? path.join(os.tmpdir(), 'violet-' + crypto.randomBytes(6).toString('hex'), name) : path.join(base, name);
    fs.mkdirSync(base, { recursive: true });
    const api = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
    const saved = [];
    try {
      fs.mkdirSync(path.join(folder, 'apps'), { recursive: true });

      // 1. All the code
      say('Downloading all of Violet\'s code from GitHub…', 5);
      const zip = path.join(folder, 'violet-source.zip');
      await download(`${api}/zipball/main`, zip, (got) => say(`Downloading the code… ${mb(got)}`, 10));
      const head = Buffer.alloc(2); const fd = fs.openSync(zip, 'r'); fs.readSync(fd, head, 0, 2, 0); fs.closeSync(fd);
      if (head.toString() !== 'PK') throw new Error('The code download isn\'t a valid zip file.');
      saved.push('violet-source.zip');

      // 2. Newest release files (phone apps always; installers if asked)
      say('Finding the newest apps…', 25);
      const files = [];
      const notes = [];
      let pc = null, ios = null, android = null;
      try {
        const releases = await getJson(`${api}/releases?per_page=50`);
        const newest = (test) => releases.find(r => !r.draft && test(r.tag_name));
        pc = newest(t => /^v\d/.test(t)); ios = newest(t => t.startsWith('ios-v')); android = newest(t => t.startsWith('android-v'));
        if (android) files.push(...android.assets.filter(a => a.name.endsWith('.apk')).map(a => ({ a, to: 'apps' })));
        if (ios) files.push(...ios.assets.filter(a => a.name.endsWith('.ipa')).map(a => ({ a, to: 'apps' })));
        if (pc) files.push(...pc.assets.filter(a => a.name === 'violet-phone.html').map(a => ({ a, to: 'apps' })));
        if (installers && pc) {
          fs.mkdirSync(path.join(folder, 'installers'), { recursive: true });
          files.push(...pc.assets.filter(a => /\.(exe|dmg|AppImage)$/.test(a.name)).map(a => ({ a, to: 'installers' })));
        }
      } catch (err) {
        // GitHub's list is busy (rate limit): the code is already saved, so get the apps another way
        notes.push(`Couldn't read the release list (${err.message}). Saved the code, phone screens and iPhone app; the Android app and installers were skipped this time.`);
        files.push({ a: { name: 'violet-phone.html', size: 0, browser_download_url: `https://github.com/${repo.owner}/${repo.repo}/releases/latest/download/violet-phone.html` }, to: 'apps', optional: true });
        try {
          const feed = await getJson(`https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/main/altstore.json`);
          const app = feed.apps && feed.apps[0];
          const v = app && ((app.versions && app.versions[0]) || app);
          if (v && v.downloadURL) files.push({ a: { name: decodeURIComponent(v.downloadURL.split('/').pop()), size: v.size || 0, browser_download_url: v.downloadURL }, to: 'apps', optional: true });
        } catch { }
      }
      const totalBytes = files.reduce((n, f) => n + f.a.size, 0) || 1;
      let doneBytes = 0;
      for (const { a, to, optional } of files) {
        const before = doneBytes;
        try {
          await download(a.browser_download_url, path.join(folder, to, a.name), (got) => {
            doneBytes = before + got;
            say(`Downloading ${a.name}… ${mb(got)}${a.size ? ' of ' + mb(a.size) : ''}`, 30 + Math.round(65 * Math.min(1, doneBytes / totalBytes)));
          });
          saved.push(`${to}/${a.name}`);
        } catch (err) {
          if (!optional) throw err;
          notes.push(`Skipped ${a.name}: ${err.message}`);
        }
        doneBytes = before + a.size;
      }

      // 3. How to restore
      fs.writeFileSync(path.join(folder, 'README.txt'), [
        `Violet backup - ${new Date().toLocaleString()}`,
        `From github.com/${repo.owner}/${repo.repo}`,
        '',
        'What\'s inside:',
        ...saved.map(f => '  ' + f),
        '',
        'Versions: ' + ([pc && `computer app ${pc.tag_name}`, ios && `iPhone ${ios.tag_name}`, android && `Android ${android.tag_name}`].filter(Boolean).join(', ') || 'see file names'),
        ...(notes.length ? ['', 'Notes:', ...notes.map(n => '  ' + n)] : []),
        '',
        'To put Violet back on GitHub if the repo is ever lost:',
        '  1. Make a new repository on github.com (it can have the same name).',
        '  2. Unzip violet-source.zip. It contains one folder with all the files.',
        '  3. Upload everything in that folder (or use git: git init, git add ., git commit, git push).',
        '  4. Run the "Release Violet" workflow in the Actions tab to build fresh installers.',
        '',
        'Not in this backup (it was never on GitHub): your personal prompt, settings, chats,',
        'memories and keys. Those live in Violet\'s own folder on each computer.',
        'The Android signing key lives in GitHub\'s build cache, so it can\'t be downloaded.',
        ''
      ].join('\r\n'));

      // 4. Lock it with the passcode
      let finalPath = folder;
      if (passcode) {
        say('Locking the backup with your passcode…', 97);
        finalPath = path.join(base, name + EXT);
        await lockFolder(folder, finalPath, passcode);
        fs.rmSync(path.dirname(folder), { recursive: true, force: true });
      }

      // 5. Keep the newest few
      const old = this.list().slice(KEEP);
      for (const name of old) {
        if (!name.startsWith(PREFIX)) continue;
        try { fs.rmSync(path.join(base, name), { recursive: true, force: true }); } catch { }
      }

      const size = passcode ? fs.statSync(finalPath).size : folderSize(folder);
      const s = this.getSettings();
      s.lastBackup = { at: Date.now(), ok: true, path: finalPath, locked: !!passcode, size, files: saved.length, message: `${saved.length} files, ${mb(size)}${passcode ? ', locked' : ''}${notes.length ? ' (some apps skipped)' : ''}`, notes };
      this.saveSettings();
      this.onProgress({ running: false, done: true, text: `Backed up ${saved.length} files (${mb(size)})${passcode ? ', locked with your passcode' : ''}.`, pct: 100, quiet, path: finalPath });
      return s.lastBackup;
    } catch (err) {
      try { fs.rmSync(passcode ? path.dirname(folder) : folder, { recursive: true, force: true }); } catch { }
      const s = this.getSettings();
      s.lastBackup = { ...(s.lastBackup || {}), failedAt: Date.now(), error: err.message };
      this.saveSettings();
      this.onProgress({ running: false, error: err.message, text: 'Backup failed: ' + err.message, quiet });
      throw err;
    } finally {
      this.running = false;
    }
  }

  /** Weekly automatic backup (checked at start and every few hours). */
  maybeAuto() {
    const s = this.getSettings();
    if (s.backupAuto === false || this.running) return;
    const last = (s.lastBackup && s.lastBackup.at) || 0;
    const failed = (s.lastBackup && s.lastBackup.failedAt) || 0;
    if (Date.now() - last < 7 * 86400000) return;
    if (Date.now() - failed < 6 * 3600000) return;   // don't hammer GitHub after a failure
    this.run({ quiet: true }).catch(() => {});
  }
}

module.exports = { Backup, newPasscode, cleanPasscode, lockFolder, unlockFile, EXT };

// Unlock without the app (any computer with Node.js and a copy of Violet's code):
//   node backup.js unlock "Violet backup 2026-12-16 2045.violetbackup" K7QM-3XPD-9RWA-HT2C-5NBE
if (require.main === module) {
  const [cmd, file, code] = process.argv.slice(2);
  if (cmd !== 'unlock' || !file || !code) { console.log('Usage: node backup.js unlock <file.violetbackup> <passcode>'); process.exit(1); }
  const out = file.replace(/\.violetbackup$/i, '') + ' (unlocked)';
  unlockFile(file, code, out).then((d) => console.log('Unlocked into: ' + d), (e) => { console.error(e.message); process.exit(1); });
}
