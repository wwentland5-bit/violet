// ============================================================
// Violet — mouse & keyboard on Linux (X11) using xdotool.
// Takes the same commands as the Windows and Mac helpers
// (see input.js). Each command runs one xdotool call with no shell,
// so text from the phone can never be run as a command.
// Needs: xdotool  (Ubuntu/Debian: sudo apt install xdotool)
// Wayland: works only in an X11 session ("Ubuntu on Xorg" at login).
// ============================================================
const { execFile } = require('child_process');

// Windows virtual-key code → X keysym name
const KEYSYM = {
  0x11: 'ctrl', 0x12: 'alt', 0x10: 'shift', 0x5B: 'super',
  0x0D: 'Return', 0x09: 'Tab', 0x1B: 'Escape', 0x20: 'space', 0x08: 'BackSpace', 0x2E: 'Delete', 0x2D: 'Insert',
  0x26: 'Up', 0x28: 'Down', 0x25: 'Left', 0x27: 'Right', 0x24: 'Home', 0x23: 'End', 0x21: 'Prior', 0x22: 'Next',
  0x14: 'Caps_Lock', 0x2C: 'Print',
  0xAF: 'XF86AudioRaiseVolume', 0xAE: 'XF86AudioLowerVolume', 0xAD: 'XF86AudioMute',
  0xB3: 'XF86AudioPlay', 0xB0: 'XF86AudioNext', 0xB1: 'XF86AudioPrev'
};
for (let i = 0; i < 26; i++) KEYSYM[0x41 + i] = String.fromCharCode(0x61 + i);   // a–z
for (let i = 0; i < 10; i++) KEYSYM[0x30 + i] = String(i);                       // 0–9
for (let i = 1; i <= 12; i++) KEYSYM[0x6F + i] = `F${i}`;                        // F1–F12

const BUTTON = { left: '1', middle: '2', right: '3' };
const int = (v) => String(Math.round(Number(v) || 0));

function xdo(args) {
  return new Promise((resolve, reject) => {
    execFile('xdotool', args, { timeout: 15000 }, (err, _out, stderr) => {
      if (!err) return resolve();
      if (err.code === 'ENOENT') return reject(new Error('Install xdotool so Violet can control this computer: sudo apt install xdotool'));
      reject(new Error((stderr || err.message).trim().split('\n')[0]));
    });
  });
}

/** Can we control the screen here? (Returns a reason if not.) */
function linuxProblem() {
  if (!process.env.DISPLAY) {
    return process.env.XDG_SESSION_TYPE === 'wayland'
      ? 'This Linux desktop uses Wayland, which blocks apps from moving the mouse. Log out and pick an X11 session ("Ubuntu on Xorg") to control it.'
      : 'No desktop found (DISPLAY is not set).';
  }
  return null;
}

/** Run one Violet input command with xdotool. */
async function runLinux(cmd) {
  const problem = linuxProblem();
  if (problem && cmd.op !== 'open' && cmd.op !== 'waitmods') throw new Error(problem);
  const dec = (s) => Buffer.from(String(s || ''), 'base64').toString('utf8');
  switch (cmd.op) {
    case 'move': return xdo(['mousemove', int(cmd.x), int(cmd.y)]);
    case 'click': {
      const n = String(Math.max(1, Math.min(3, Number(cmd.count) || 1)));
      return xdo(['mousemove', int(cmd.x), int(cmd.y), 'click', '--repeat', n, '--delay', '80', BUTTON[cmd.button] || '1']);
    }
    case 'drag':
      return xdo(['mousemove', int(cmd.x), int(cmd.y), 'mousedown', '1', 'sleep', '0.08',
        'mousemove', int(cmd.toX), int(cmd.toY), 'sleep', '0.08', 'mouseup', '1']);
    case 'scroll': {
      const n = Math.round(Number(cmd.amount) || 0);
      if (!n) return undefined;
      return xdo(['mousemove', int(cmd.x), int(cmd.y), 'click', '--repeat', String(Math.min(15, Math.abs(n))), '--delay', '30', n > 0 ? '4' : '5']);
    }
    case 'type': {
      const text = dec(cmd.b64);
      return text ? xdo(['type', '--delay', '8', '--', text]) : undefined;
    }
    case 'keys': {
      const names = (cmd.vks || []).map(vk => KEYSYM[vk]).filter(Boolean);
      if (!names.length) throw new Error('That key isn\'t supported on Linux yet.');
      return xdo(['key', '--clearmodifiers', names.join('+')]);
    }
    case 'waitmods': return new Promise(r => setTimeout(r, 120));
    case 'open': {
      // Links and files: xdg-open. A plain program name ("firefox"): start that program.
      const target = dec(cmd.b64);
      if (/^[a-z0-9][a-z0-9_+-]*$/i.test(target)) {   // a program name, not a link or file
        return new Promise((resolve, reject) => {
          const { spawn } = require('child_process');
          const name = target.toLowerCase();
          let child;
          try { child = spawn(name, [], { detached: true, stdio: 'ignore' }); } catch (e) { return reject(e); }
          child.once('error', () => reject(new Error(`Couldn't find a program called "${target}". Try its exact command name, or open it with the app menu.`)));
          child.once('spawn', () => { child.unref(); resolve(); });
        });
      }
      return new Promise((resolve, reject) => execFile('xdg-open', [target], { timeout: 10000 }, (e) => (e ? reject(e) : resolve())));
    }
    default: throw new Error(`Unknown action ${cmd.op}`);
  }
}

module.exports = { runLinux, linuxProblem, KEYSYM };
