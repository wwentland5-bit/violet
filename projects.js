// ============================================================
// Violet - Projects (code files with your permission)
// You pick a project folder. Claude can READ it (Read/Glob/Grep)
// but can never write. Instead it proposes changes like:
//   <violet_file path="src/app.js" action="replace"> ...full file... </violet_file>
// Violet turns each one into a card with a diff, and nothing is
// written until you click Apply. Every apply keeps a backup so
// Undo can put the old file back.
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { driveRoots, protectedPlaces, blockedBy } = require('./protect');

const MAX_FOLDERS = 3;
const WIN = process.platform === 'win32';
const sameOrInside = (abs, root) => {
  const a = WIN ? abs.toLowerCase() : abs, r = WIN ? root.toLowerCase() : root;
  return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
};

const IGNORE = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '__pycache__',
  'venv', '.venv', 'env', 'target', '.cache', '.idea', '.vscode', 'coverage', 'bin', 'obj', '.gradle']);
const MAX_FILE = 2 * 1024 * 1024; // 2 MB: bigger files aren't opened or edited
const FILE_RE = /<violet_file\s+path="([^"]+)"(?:\s+action="(create|replace|delete)")?\s*>([\s\S]*?)<\/violet_file>/gi;

const newId = () => `c${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;

// ---------- Line diff (LCS) for the change cards ----------
function diffLines(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const A = a.slice(start, endA), B = b.slice(start, endB);
  const ops = [];
  for (let i = 0; i < start; i++) ops.push([' ', a[i]]);
  if (A.length * B.length > 4000000) {
    // Huge change: show it as "all old lines out, all new lines in"
    A.forEach(l => ops.push(['-', l]));
    B.forEach(l => ops.push(['+', l]));
  } else {
    const n = A.length, m = B.length, w = m + 1;
    const dp = new Int32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push(['-', A[i]]); i++; }
      else { ops.push(['+', B[j]]); j++; }
    }
    while (i < n) ops.push(['-', A[i++]]);
    while (j < m) ops.push(['+', B[j++]]);
  }
  for (let i = endA; i < a.length; i++) ops.push([' ', a[i]]);
  return ops;
}

/** Turn diff ops into display lines with 3 lines of context and "…" gaps. */
function toHunks(ops, context = 3, maxLines = 500) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach(([t], i) => {
    if (t !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const lines = [];
  let oldNo = 1, newNo = 1, gap = false;
  ops.forEach(([t, text], i) => {
    if (keep[i]) {
      if (gap) { lines.push({ t: 'gap' }); gap = false; }
      lines.push({ t, text, o: t === '+' ? null : oldNo, n: t === '-' ? null : newNo });
    } else gap = true;
    if (t !== '+') oldNo++;
    if (t !== '-') newNo++;
  });
  return lines.length > maxLines ? [...lines.slice(0, maxLines), { t: 'more', count: lines.length - maxLines }] : lines;
}

function stripFences(content) {
  let c = content.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const m = c.match(/^```[\w.+-]*\r?\n([\s\S]*?)\r?\n```$/);
  return m ? m[1] : c;
}

class Projects {
  constructor({ userDir, getSettings, saveSettings }) {
    this.getSettings = getSettings;
    this.saveSettings = saveSettings;
    this.places = protectedPlaces(userDir);            // never read or written (see protect.js)
    this.changesDir = path.join(userDir, 'changes');   // pending changes (survive restarts)
    this.backupDir = path.join(userDir, 'backups');    // old versions for Undo
    fs.mkdirSync(this.changesDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
    // Older versions stored one folder in projectRoot
    const st = getSettings();
    if (!Array.isArray(st.projectRoots)) { st.projectRoots = st.projectRoot ? [st.projectRoot] : []; }
  }

  /** The folders you added (1-3), that still exist. */
  get folders() {
    return (this.getSettings().projectRoots || []).filter(r => { try { return fs.statSync(r).isDirectory(); } catch { return false; } });
  }

  /** "Everything" mode: every drive, except protected system/private places. */
  get everything() { return this.getSettings().projectScope === 'everything'; }

  /** Is project mode on at all? */
  get active() { return this.everything || this.folders.length > 0; }

  /** Main folder: relative paths and the code editor use this one. */
  get root() {
    if (this.folders.length) return this.folders[0];
    return this.everything ? os.homedir() : null;
  }

  /** Folders Claude may read (each passed to Claude Code with --add-dir). */
  get readDirs() { return this.everything ? driveRoots() : this.folders; }

  /** Why a folder can't be used, or null if it's fine. */
  folderProblem(dir) {
    const abs = path.resolve(dir);
    if (abs === path.parse(abs).root || abs === os.homedir()) return 'That\'s a whole drive or your entire user folder. Use "Everything" instead.';
    const b = blockedBy(abs, this.places);
    if (b) return b.kind === 'system' ? 'That folder is part of Windows or installed programs, so Violet keeps out of it.'
      : 'That folder holds passwords or private keys, so Violet keeps out of it.';
    // A folder that merely CONTAINS a protected place is fine: that place stays blocked inside it
    return null;
  }

  /** Add a folder (max 3). Returns null or an error message. */
  addFolder(dir) {
    const real = fs.realpathSync(dir);
    const problem = this.folderProblem(real);
    if (problem) return problem;
    const s = this.getSettings();
    const list = (s.projectRoots || []).filter(r => r !== real);
    if (list.length >= MAX_FOLDERS) return `Up to ${MAX_FOLDERS} folders. Remove one first, or use "Everything".`;
    s.projectRoots = [...list, real];
    if (s.projectScope === 'everything') s.projectScope = 'folders';
    s.recentProjects = [real, ...(s.recentProjects || []).filter(p => p !== real)].slice(0, 8);
    this.saveSettings();
    return null;
  }

  /** Make an already-added (or new) folder the main one (the code editor opens it). */
  makeMain(dir) {
    const real = fs.realpathSync(dir);
    const s = this.getSettings();
    if (!(s.projectRoots || []).includes(real)) { const err = this.addFolder(real); if (err) return err; }
    s.projectRoots = [real, ...s.projectRoots.filter(r => r !== real)];
    this.saveSettings();
    return null;
  }

  removeFolder(dir) {
    const s = this.getSettings();
    s.projectRoots = (s.projectRoots || []).filter(r => r !== dir);
    this.saveSettings();
  }

  setEverything(on) {
    const s = this.getSettings();
    s.projectScope = on ? 'everything' : 'folders';
    this.saveSettings();
  }

  /** Old single-folder API: replace all folders with this one (or close). */
  setRoot(dir) {
    const s = this.getSettings();
    if (!dir) { s.projectRoots = []; s.projectScope = 'folders'; this.saveSettings(); return null; }
    s.projectRoots = [];
    const err = this.addFolder(dir);
    if (err) throw new Error(err);
    return this.root;
  }

  info() {
    const root = this.root;
    const folders = this.folders;
    return {
      root, folders, everything: this.everything, active: this.active, max: MAX_FOLDERS,
      name: this.everything ? 'Everything' : folders.length > 1 ? `${path.basename(folders[0])} +${folders.length - 1}` : root ? path.basename(root) : null,
      recent: (this.getSettings().recentProjects || []).filter(p => fs.existsSync(p) && !folders.includes(p))
    };
  }

  /**
   * Resolve a path Violet may write to. Absolute paths must be inside one of
   * your folders (or anywhere, in Everything mode); relative paths are taken
   * from the main folder. Protected places are always refused.
   */
  resolve(rel, root = this.root) {
    if (!this.active || !root) throw new Error('No project folder is open.');
    if (typeof rel !== 'string' || !rel.trim()) throw new Error('Missing file path.');
    const isAbs = path.isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel);
    const abs = isAbs ? path.resolve(rel) : path.resolve(root, rel.replace(/\\/g, '/').replace(/^\/+/, ''));
    const allowed = this.everything ? true : this.folders.some(f => sameOrInside(abs, f));
    if (!allowed) throw new Error(`"${rel}" is outside your project folders.`);
    const check = (p) => {
      const b = blockedBy(p, this.places);
      if (b) throw new Error(b.kind === 'system' ? `"${rel}" is a protected Windows/system location.`
        : b.kind === 'private' ? `"${rel}" is a private location (passwords/keys).` : `"${rel}" is Violet's own settings folder.`);
    };
    check(abs);
    // If it already exists, make sure a link doesn't point somewhere it shouldn't
    if (fs.existsSync(abs)) {
      const real = fs.realpathSync(abs);
      if (!this.everything && !this.folders.some(f => sameOrInside(real, f))) throw new Error(`"${rel}" links outside your project folders.`);
      check(real);
    }
    if (abs.split(/[\\/]/).some(part => part === '.git')) throw new Error('Violet won\'t touch .git folders.');
    return abs;
  }

  /** How a path is shown: relative to the main folder when inside it, else full. */
  display(abs) {
    const root = this.folders[0];
    return root && sameOrInside(abs, root) ? path.relative(root, abs).replace(/\\/g, '/') : abs;
  }

  // ---------- Browsing (for prompts + the editor) ----------
  tree(limit = 150, root = this.root) {
    if (!root) return [];
    const out = [];
    const walk = (dir, depth) => {
      if (out.length >= limit || depth > 6) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
      for (const e of entries) {
        if (out.length >= limit) return;
        if (IGNORE.has(e.name) || e.name.startsWith('.env')) continue;
        const full = path.join(dir, e.name);
        if (blockedBy(full, this.places)) continue;
        const rel = path.relative(root, full).replace(/\\/g, '/');
        if (e.isDirectory()) { out.push(rel + '/'); walk(full, depth + 1); }
        else out.push(rel);
      }
    };
    walk(root, 0);
    return out;
  }

  listDir(rel = '') {
    const abs = rel ? this.resolve(rel) : this.root;
    if (!abs) return [];
    return fs.readdirSync(abs, { withFileTypes: true })
      .filter(e => !IGNORE.has(e.name))
      .map(e => ({ name: e.name, path: path.relative(this.root, path.join(abs, e.name)).replace(/\\/g, '/'), dir: e.isDirectory() }))
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  }

  readFile(rel) {
    const abs = this.resolve(rel);
    const st = fs.statSync(abs);
    if (st.size > MAX_FILE) throw new Error('File is too big to open here (over 2 MB).');
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) throw new Error('That looks like a binary file, so it can\'t be opened as text.');
    return buf.toString('utf8');
  }

  /** Your own saves from the editor (you typed it, so no approval needed). */
  writeFile(rel, content) {
    const abs = this.resolve(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, String(content), 'utf8');
    return true;
  }

  promptBlock() {
    if (!this.active) return '';
    const folders = this.folders;
    const multi = this.everything || folders.length > 1;
    let where;
    if (this.everything) {
      where = 'PROJECT MODE is on with access to EVERYTHING on the user\'s PC: all drives ' +
        `(${driveRoots().join(', ')}), except protected places. Their home folder is ${os.homedir()}.\n` +
        'Protected places are blocked and must be left alone: Windows and System32, Program Files, ProgramData, boot/recovery files, ' +
        'the recycle bin, and private stores (SSH/cloud keys, browser profiles, password managers, credential vaults). ' +
        'Don\'t try to read or change those. Search narrowly (a specific folder and pattern) instead of scanning whole drives.\n';
    } else {
      where = `PROJECT MODE is on. The user's project folder${folders.length > 1 ? 's are' : ' is'}:\n` +
        folders.map((f, i) => `- ${f}${i === 0 ? ' (main)' : ''}`).join('\n') + '\n';
    }
    const trees = this.everything ? '' : folders.map((f, i) => {
      const t = this.tree(folders.length > 1 ? 60 : 120, f);
      return `Files in ${f} (partial list):\n${t.join('\n') || '(empty folder)'}`;
    }).join('\n\n');
    return where +
      'You can READ with the Read, Glob and Grep tools using absolute paths. You can NOT write files yourself.\n' +
      'To create, change, or delete a file, output a block like this' +
      (multi ? ' using the FULL absolute path' : ' (path relative to the project folder, or a full path)') + ':\n' +
      `<violet_file path="${multi ? path.join(this.root, 'example.txt') : 'src/example.js'}" action="create">\n...the COMPLETE file content...\n</violet_file>\n` +
      'Use action="create" for new files, action="replace" with the COMPLETE new content for existing files (never partial content or ' +
      '"rest unchanged" comments), and action="delete" with nothing inside to delete. Always Read a file before replacing it. ' +
      'Put a short explanation outside the blocks. The user reviews each change and clicks Apply.' +
      (trees ? `\n${trees}` : '');
  }

  // ---------- Proposed changes ----------
  changeFile(id) {
    if (!/^c[a-z0-9]+$/.test(id)) throw new Error('Bad change id');
    return path.join(this.changesDir, `${id}.json`);
  }

  loadChange(id) {
    return JSON.parse(fs.readFileSync(this.changeFile(id), 'utf8'));
  }

  saveChange(ch) {
    fs.writeFileSync(this.changeFile(ch.id), JSON.stringify(ch), 'utf8');
  }

  /** Find <violet_file> blocks in a finished reply and turn them into cards. */
  extract(text) {
    const root = this.root;
    const cards = [];
    if (!this.active || !root || !text) return cards;
    for (const m of text.matchAll(FILE_RE)) {
      const rel = m[1].trim();
      const action = (m[2] || 'replace').toLowerCase();
      let content = action === 'delete' ? '' : stripFences(m[3]);
      // Files normally end with a newline; keep that so diffs and git stay clean
      if (content && !content.endsWith('\n')) content += '\n';
      try {
        const abs = this.resolve(rel, root);
        const exists = fs.existsSync(abs);
        let old = '';
        if (exists) {
          if (fs.statSync(abs).isDirectory()) throw new Error(`"${rel}" is a folder.`);
          old = fs.readFileSync(abs, 'utf8');
        }
        if (action === 'delete' && !exists) throw new Error(`"${rel}" doesn't exist.`);
        const ops = diffLines(exists ? old.split(/\r?\n/) : [], action === 'delete' ? [] : content.split(/\r?\n/));
        const added = ops.filter(o => o[0] === '+').length;
        const removed = ops.filter(o => o[0] === '-').length;
        const ch = {
          id: newId(), root, abs, path: this.display(abs), action: exists ? (action === 'delete' ? 'delete' : 'replace') : 'create',
          newContent: content, existedBefore: exists, status: 'pending', created: Date.now()
        };
        this.saveChange(ch);
        cards.push({ id: ch.id, path: ch.path, action: ch.action, added, removed, lines: toHunks(ops), status: 'pending' });
      } catch (err) {
        cards.push({ id: null, path: rel, action, error: err.message, status: 'error' });
      }
    }
    return cards;
  }

  /** Where a change's file lives (re-checked against your current folders and the protected list). */
  target(ch) { return ch.abs ? this.resolve(ch.abs) : this.resolve(ch.path, ch.root); }

  backupPath(ch) {
    const key = ch.abs ? ch.abs.replace(/^([A-Za-z]):/, '$1').replace(/^[\\/]+/, '') : ch.path;
    return path.join(this.backupDir, ch.id, key);
  }

  apply(id) {
    const ch = this.loadChange(id);
    if (ch.status === 'applied') return { ok: true, already: true };
    const abs = this.target(ch);
    // Back up whatever is there right now (even if you edited it since)
    if (fs.existsSync(abs)) {
      const bak = this.backupPath(ch);
      fs.mkdirSync(path.dirname(bak), { recursive: true });
      fs.copyFileSync(abs, bak);
      ch.hadFile = true;
    } else ch.hadFile = false;
    if (ch.action === 'delete') fs.unlinkSync(abs);
    else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, ch.newContent, 'utf8');
    }
    ch.status = 'applied';
    ch.appliedAt = Date.now();
    this.saveChange(ch);
    return { ok: true, abs, path: ch.path, root: ch.root };
  }

  undo(id) {
    const ch = this.loadChange(id);
    if (ch.status !== 'applied') return { ok: false, error: 'That change isn\'t applied.' };
    const abs = this.target(ch);
    if (ch.hadFile) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.copyFileSync(this.backupPath(ch), abs);
    } else if (fs.existsSync(abs)) fs.unlinkSync(abs); // it was a brand-new file
    ch.status = 'undone';
    this.saveChange(ch);
    return { ok: true, abs, path: ch.path, root: ch.root };
  }

  reject(id) {
    const ch = this.loadChange(id);
    if (ch.status === 'applied') return { ok: false, error: 'Undo it instead.' };
    ch.status = 'rejected';
    this.saveChange(ch);
    return { ok: true };
  }

  /** Old + new text for the editor's side-by-side review. */
  reviewData(id) {
    const ch = this.loadChange(id);
    let current = '';
    try { current = fs.readFileSync(this.target(ch), 'utf8'); } catch { current = ''; }
    return { id: ch.id, path: ch.path, action: ch.action, status: ch.status, original: current, modified: ch.newContent };
  }
}

module.exports = { Projects, diffLines, toHunks, stripFences, FILE_RE, MAX_FOLDERS };
