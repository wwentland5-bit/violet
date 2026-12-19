// ============================================================
// Violet — Control center (used by the phone app)
// Everything the phone can do to this computer besides chat and the
// screen: a few settings, volume and media, clipboard, open a link,
// lock / sleep / restart / shut down. Works on Windows, Mac and Linux.
//
// Safety:
//  • Only paired phones reach this (remote.js checks the pairing key).
//  • The phone can lower screen access (control → see only → off) but
//    never raise it, and can turn server mode off but not on: those are
//    decided at the computer.
//  • "Open" only takes web links (http/https), never programs or files.
//  • Commands run without a shell, with fixed arguments.
// ============================================================
const { execFile } = require('child_process');
const os = require('os');

const OS_NAME = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
const SCREEN_LEVEL = { off: 0, view: 1, control: 2 };

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout || '').trim());
      if (err.code === 'ENOENT') return reject(new Error(`This computer doesn't have "${cmd}".`));
      reject(new Error(String(stderr || err.message).trim().split('\n')[0]));
    });
  });
}
const osa = (script) => run('/usr/bin/osascript', ['-e', script]);

class ControlCenter {
  /**
   * @param {object} o
   * @param {() => object} o.getSettings
   * @param {(patch: object) => void} o.applySettings  saves + applies like the PC settings screen
   * @param {() => object[]} o.listThemes
   * @param {object} o.input         InputDriver (volume/media keys on Windows)
   * @param {Electron.Clipboard} o.clipboard
   * @param {Electron.Shell} o.shell
   * @param {() => string} o.version
   */
  constructor(o) { Object.assign(this, o); }

  state() {
    const s = this.getSettings();
    return {
      pc: { name: os.hostname(), os: OS_NAME, version: this.version() },
      brain: s.brain === 'local' ? 'local' : 'claude',
      localModel: s.localModel || '',
      localRemote: s.localRemote || null,                                  // using another computer's local AI
      localOffers: this.localOffers ? this.localOffers() : [],             // computers sharing theirs
      speakMode: s.speakMode || 'voice',
      theme: s.theme || '',
      themes: this.listThemes().map(t => ({ id: t.id, name: t.name || t.id })),
      serverMode: !!s.serverMode,
      phoneScreen: s.phoneScreen || 'off',
      alwaysOnTop: !!s.alwaysOnTop,
      can: {
        media: true,                              // Windows keys, Mac helper, Linux playerctl
        cancelShutdown: process.platform === 'win32'
      }
    };
  }

  /** The few settings the phone may change. */
  set(patch = {}) {
    const s = this.getSettings();
    const out = {};
    if (patch.brain === 'claude' || patch.brain === 'local') out.brain = patch.brain;
    // Switch this computer to another of your computers' shared local AI (or back)
    if (typeof patch.useRemoteLocal === 'string' && this.useRemoteLocal) this.useRemoteLocal(patch.useRemoteLocal);
    if (patch.stopRemoteLocal === true && this.stopRemoteLocal) this.stopRemoteLocal();
    if (['off', 'voice', 'always'].includes(patch.speakMode)) out.speakMode = patch.speakMode;
    if (typeof patch.theme === 'string' && this.listThemes().some(t => t.id === patch.theme)) out.theme = patch.theme;
    if (typeof patch.alwaysOnTop === 'boolean') out.alwaysOnTop = patch.alwaysOnTop;
    if (patch.phoneScreen in SCREEN_LEVEL) {
      if (SCREEN_LEVEL[patch.phoneScreen] > SCREEN_LEVEL[s.phoneScreen || 'off']) {
        throw Object.assign(new Error('More screen access can only be turned on at the computer.'), { status: 403 });
      }
      out.phoneScreen = patch.phoneScreen;
    }
    if (patch.serverMode === true && !s.serverMode) throw Object.assign(new Error('Turn server mode on at the computer (Settings → Phone & calls).'), { status: 403 });
    if (patch.serverMode === false) out.serverMode = false;
    if (Object.keys(out).length) this.applySettings(out);
    return this.state();
  }

  async system(action) {
    const p = process.platform;
    const key = (vk) => this.input.keys([vk]);
    switch (action) {
      case 'volumeUp':
        if (p === 'win32') return key(0xAF);
        if (p === 'darwin') return osa('set volume output volume ((output volume of (get volume settings)) + 6)');
        return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '+5%']);
      case 'volumeDown':
        if (p === 'win32') return key(0xAE);
        if (p === 'darwin') return osa('set volume output volume ((output volume of (get volume settings)) - 6)');
        return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '-5%']);
      case 'mute':
        if (p === 'win32') return key(0xAD);
        if (p === 'darwin') return osa('set volume output muted (not (output muted of (get volume settings)))');
        return run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']);
      case 'playPause': case 'next': case 'previous': {
        if (p === 'win32') return key({ playPause: 0xB3, next: 0xB0, previous: 0xB1 }[action]);
        if (p === 'linux') return run('playerctl', [{ playPause: 'play-pause', next: 'next', previous: 'previous' }[action]]);
        return this.input.media(action);   // Mac: the input helper presses the real media key
      }
      case 'lock':
        if (p === 'win32') return run('rundll32.exe', ['user32.dll,LockWorkStation']);
        if (p === 'darwin') return run('/usr/bin/pmset', ['displaysleepnow']);
        return run('loginctl', ['lock-session']);
      case 'sleep':
        if (p === 'win32') return run('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']);
        if (p === 'darwin') return run('/usr/bin/pmset', ['sleepnow']);
        return run('systemctl', ['suspend']);
      case 'restart':
        if (p === 'win32') return run('shutdown.exe', ['/r', '/t', '15', '/c', 'Violet: restarting from your phone']);
        if (p === 'darwin') return osa('tell application "System Events" to restart');
        return run('systemctl', ['reboot']);
      case 'shutdown':
        if (p === 'win32') return run('shutdown.exe', ['/s', '/t', '15', '/c', 'Violet: shutting down from your phone']);
        if (p === 'darwin') return osa('tell application "System Events" to shut down');
        return run('systemctl', ['poweroff']);
      case 'cancelShutdown':
        if (p === 'win32') return run('shutdown.exe', ['/a']);
        throw Object.assign(new Error('Only Windows can cancel a restart.'), { status: 400 });
      default:
        throw Object.assign(new Error('Unknown action.'), { status: 400 });
    }
  }

  getClipboard() { return { text: this.clipboard.readText().slice(0, 20000) }; }
  setClipboard(text) { this.clipboard.writeText(String(text || '').slice(0, 20000)); return { ok: true }; }

  async open(link) {
    let u;
    try { u = new URL(String(link || '').trim()); } catch { throw Object.assign(new Error('That isn\'t a web link.'), { status: 400 }); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw Object.assign(new Error('Only web links (http/https) can be opened.'), { status: 400 });
    await this.shell.openExternal(u.href);
    return { ok: true };
  }
}

module.exports = { ControlCenter, OS_NAME };
