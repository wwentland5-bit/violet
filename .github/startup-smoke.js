// Startup smoke test: runs main.js top to bottom (and the app-ready code) with a fake Electron.
// Catches "Cannot access X before initialization" and missing-module crashes that `node --check` can't.
const M = require('module'); const orig = M._load;
const path = require('path'), os = require('os'), fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violet-smoke-'));
function fake(name) {
  const fn = function () {};
  return new Proxy(fn, {
    get(_t, k) {
      if (k === 'then') return undefined;
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'getPath') return () => tmp;
      if (k === 'getVersion') return () => '0.0.0-smoke';
      if (k === 'getName') return () => 'Violet';
      if (k === 'whenReady') return () => Promise.resolve();
      if (k === 'requestSingleInstanceLock') return () => true;
      if (k === 'isPackaged') return false;
      if (k === 'platform') return process.platform;
      if (k === 'isEncryptionAvailable') return () => false;
      if (k === 'getAllDisplays') return () => [];
      if (k === 'length') return 0;
      return fake(name + '.' + String(k));
    },
    apply() { return fake(name + '()'); },
    construct() { return fake('new ' + name); }
  });
}
const electron = fake('electron');
M._load = function (r, ...a) { if (r === 'electron' || r === 'electron-updater') return electron; return orig.call(this, r, ...a); };
const errors = [];
const bad = (e) => { const m = String(e && e.stack || e); if (/before initialization|is not defined|Cannot find module/.test(m)) errors.push(m.split('\n').slice(0, 3).join(' | ')); };
process.on('uncaughtException', bad); process.on('unhandledRejection', bad);
try { require(require('path').resolve(process.argv[2] || 'main.js')); } catch (e) { bad(e); if (!errors.length) console.log('(stub-only error at load, ignored):', String(e.message).slice(0, 120)); }
setTimeout(() => {
  if (errors.length) { console.log('STARTUP CRASH:\n' + errors.join('\n')); process.exit(1); }
  console.log('startup OK: main.js loaded and ran its ready code without init/require errors'); process.exit(0);
}, 3000);
