// ============================================================
// Violet — places on your PC that project mode never touches
//
// Two kinds:
//  • SYSTEM: Windows itself, installed programs, boot/recovery
//    files. Changing these can stop Windows from starting.
//  • PRIVATE: passwords, keys, browser profiles, credential
//    stores. Not dangerous to Windows, but nothing an assistant
//    should read (a web page could try to trick it into sending
//    them somewhere).
//
// The same list is used twice:
//  1. Violet's own checks before it applies any file change.
//  2. Claude Code "deny" rules (passed with --settings), so
//     Claude can't even read, list or search these places.
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const env = (k, d) => process.env[k] || d;

/** All fixed drive roots that exist, e.g. ["C:\\", "D:\\"] (Windows), or ["/"]. */
function driveRoots() {
  if (!WIN) return ['/'];
  const out = [];
  for (let c = 67; c <= 90; c++) { // C..Z (A/B are floppy letters)
    const root = `${String.fromCharCode(c)}:\\`;
    try { if (fs.statSync(root).isDirectory()) out.push(root); } catch { /* not there */ }
  }
  return out.length ? out : ['C:\\'];
}

/** Folders/files that are blocked, as absolute paths, with the reason. */
function protectedPlaces(userDir) {
  const home = os.homedir();
  const list = [];
  const add = (p, kind) => { if (p) list.push({ path: path.resolve(p), kind }); };
  if (WIN) {
    const sysDrive = env('SystemDrive', 'C:') + '\\';
    add(env('SystemRoot', path.join(sysDrive, 'Windows')), 'system');          // includes System32
    add(path.join(sysDrive, 'Windows.old'), 'system');
    add(env('ProgramFiles', path.join(sysDrive, 'Program Files')), 'system');
    add(env('ProgramFiles(x86)', path.join(sysDrive, 'Program Files (x86)')), 'system');
    add(env('ProgramW6432'), 'system');
    add(env('ProgramData', path.join(sysDrive, 'ProgramData')), 'system');
    for (const d of driveRoots()) {
      for (const name of ['$Recycle.Bin', 'System Volume Information', 'Recovery', 'Boot', 'EFI', 'Config.Msi',
        '$WinREAgent', '$Windows.~BT', '$Windows.~WS', '$SysReset', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys',
        'bootmgr', 'BOOTNXT', 'DumpStack.log', 'DumpStack.log.tmp']) add(path.join(d, name), 'system');
    }
    const local = env('LOCALAPPDATA', path.join(home, 'AppData', 'Local'));
    const roaming = env('APPDATA', path.join(home, 'AppData', 'Roaming'));
    for (const p of [
      path.join(home, 'NTUSER.DAT'), path.join(local, 'Microsoft', 'Windows', 'UsrClass.dat'), // your registry
      path.join(roaming, 'Microsoft', 'Credentials'), path.join(roaming, 'Microsoft', 'Protect'),
      path.join(roaming, 'Microsoft', 'SystemCertificates'), path.join(roaming, 'Microsoft', 'Crypto'),
      path.join(local, 'Microsoft', 'Credentials'), path.join(local, 'Microsoft', 'Vault'),
      path.join(local, 'Google', 'Chrome', 'User Data'), path.join(local, 'Microsoft', 'Edge', 'User Data'),
      path.join(local, 'BraveSoftware'), path.join(local, 'Vivaldi', 'User Data'), path.join(roaming, 'Opera Software'),
      path.join(roaming, 'Mozilla', 'Firefox', 'Profiles'), path.join(roaming, 'Bitwarden'), path.join(local, '1Password')
    ]) add(p, 'private');
  } else {
    for (const p of ['/System', '/bin', '/sbin', '/usr', '/etc', '/boot', '/dev', '/proc', '/sys', '/Library', '/private', '/var']) add(p, 'system');
  }
  for (const n of ['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.claude', '.claude.json', '.git-credentials', '.npmrc', '.netrc', '.config/gh'])
    add(path.join(home, n), 'private');
  if (userDir) add(userDir, 'violet'); // Violet's own settings: readable by Violet, never rewritten by a proposal
  return list;
}

const norm = (p) => (WIN ? path.resolve(p).toLowerCase() : path.resolve(p));

/**
 * Is this path blocked? Returns { kind, path } of the blocking place, or null.
 * Windows paths are compared case-insensitively.
 */
function blockedBy(abs, places) {
  const a = norm(abs);
  for (const pl of places) {
    const b = norm(pl.path);
    if (a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep)) return pl;
  }
  return null;
}

/**
 * Claude Code deny rules for these places. Windows paths are matched in POSIX
 * form (C:\Windows -> //c/Windows); letters become [Ww] classes so the rule
 * matches however the path is capitalised.
 */
function denyRules(places) {
  const ci = (s) => s.replace(/[A-Za-z]/g, (ch) => `[${ch.toUpperCase()}${ch.toLowerCase()}]`);
  const esc = (s) => s.replace(/[*?[\]!]/g, (ch) => `\\${ch}`); // literal $, [, ! etc. in folder names
  const rules = new Set();
  for (const pl of places) {
    if (pl.kind === 'violet') continue; // Claude may read Violet's workspace (photos, screenshots)
    let p = path.resolve(pl.path);
    let posix;
    if (WIN) {
      const m = /^([A-Za-z]):\\?(.*)$/.exec(p);
      if (!m) continue;
      const segs = m[2].split('\\').filter(Boolean);
      posix = `//${m[1].toLowerCase()}/${segs.map(seg => ci(esc(seg))).join('/')}`;
      // Plain spelling too, in case a matcher ignores [Aa] letter classes
      const plain = `//${m[1].toLowerCase()}/${segs.map(esc).join('/')}`;
      rules.add(`Read(${plain})`);
      rules.add(`Read(${plain}/**)`);
    } else posix = `/${p.split('/').filter(Boolean).map(esc).join('/')}`.replace(/^\//, '//');
    rules.add(`Read(${posix})`);
    rules.add(`Read(${posix}/**)`);
  }
  // Password databases and private keys anywhere
  for (const pat of ['//**/*.kdbx', '//**/*.pem', '//**/id_rsa', '//**/id_ed25519']) rules.add(`Read(${pat})`);
  return [...rules];
}

/** Write the Claude Code settings file with the deny rules. Returns its path. */
function writeGuardFile(file, places) {
  const json = JSON.stringify({ permissions: { deny: denyRules(places) } }, null, 2);
  try { if (fs.readFileSync(file, 'utf8') === json) return file; } catch { /* new */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, json);
  return file;
}

module.exports = { driveRoots, protectedPlaces, blockedBy, denyRules, writeGuardFile };
