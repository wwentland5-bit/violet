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

const PREFIX = 'Violet backup ';
const KEEP = 5;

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
        .filter(e => e.isDirectory() && e.name.startsWith(PREFIX)).map(e => e.name).sort().reverse();
    } catch { return []; }
  }

  async run({ installers = this.getSettings().backupInstallers, quiet = false } = {}) {
    if (this.running) throw new Error('A backup is already running.');
    const repo = this.getRepo();
    if (!repo) throw new Error('No GitHub repo set. Settings → General → Updates.');
    this.running = true;
    const say = (text, pct) => this.onProgress({ running: true, text, pct, quiet });
    const base = this.dir();
    const folder = path.join(base, PREFIX + stamp());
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

      // 4. Keep the newest few
      const old = this.list().slice(KEEP);
      for (const name of old) {
        if (!name.startsWith(PREFIX)) continue;
        try { fs.rmSync(path.join(base, name), { recursive: true, force: true }); } catch { }
      }

      const size = folderSize(folder);
      const s = this.getSettings();
      s.lastBackup = { at: Date.now(), ok: true, path: folder, size, files: saved.length, message: `${saved.length} files, ${mb(size)}${notes.length ? ' (some apps skipped)' : ''}`, notes };
      this.saveSettings();
      this.onProgress({ running: false, done: true, text: `Backed up ${saved.length} files (${mb(size)}).`, pct: 100, quiet, path: folder });
      return s.lastBackup;
    } catch (err) {
      try { fs.rmSync(folder, { recursive: true, force: true }); } catch { }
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

module.exports = { Backup };
