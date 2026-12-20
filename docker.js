// ============================================================
// Docker containers on this computer (for the phone's Server panel)
// List them and restart one. Uses the `docker` command if it's installed.
// ============================================================
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

/** Mac apps don't see Homebrew/Docker Desktop's folders on PATH, so look there too */
function dockerPath() {
  const spots = [...String(process.env.PATH || '').split(path.delimiter), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin',
    'C:\\Program Files\\Docker\\Docker\\resources\\bin'];
  for (const d of spots) {
    for (const name of process.platform === 'win32' ? ['docker.exe'] : ['docker']) {
      const f = path.join(d, name);
      try { if (fs.statSync(f).isFile()) return f; } catch { /* keep looking */ }
    }
  }
  return null;
}

function run(args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const exe = dockerPath();
    if (!exe) return reject(Object.assign(new Error('Docker isn\'t installed on this computer.'), { code: 'NODOCKER' }));
    execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
      if (err) {
        const msg = String(errOut || err.message);
        if (/permission denied.*docker\.sock/i.test(msg)) return reject(new Error('Violet isn\'t allowed to use Docker. On Linux run:  sudo usermod -aG docker $USER  then log out and back in.'));
        if (/Cannot connect to the Docker daemon|error during connect|is the docker daemon running/i.test(msg)) return reject(new Error('Docker isn\'t running. Start Docker on the computer.'));
        return reject(new Error(msg.trim().split('\n')[0].slice(0, 200)));
      }
      resolve(String(out));
    });
  });
}

/** [{id, name, image, state, status, ports}] */
async function list() {
  const out = await run(['ps', '-a', '--format', '{{json .}}']);
  return out.split('\n').filter(Boolean).map((line) => {
    try {
      const c = JSON.parse(line);
      return { id: String(c.ID || '').slice(0, 12), name: c.Names || '', image: c.Image || '', state: (c.State || '').toLowerCase(), status: c.Status || '', ports: c.Ports || '' };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || a.name.localeCompare(b.name));
}

/** restart / start / stop one container (by name or id, checked against the real list) */
async function act(action, name) {
  if (!['restart', 'start', 'stop'].includes(action)) throw new Error('Unknown action.');
  const all = await list();
  const c = all.find(x => x.name === name || x.id === name);
  if (!c) throw new Error('That container isn\'t on this computer.');
  await run([action, c.id], 60000);
  return { ok: true, name: c.name, action };
}

module.exports = { list, act, dockerPath };
