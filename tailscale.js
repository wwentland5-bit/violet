// Talking to Tailscale on Windows, Mac and Linux.
//
// Mac is the tricky one: in the Tailscale Mac app, the command-line tool is the same program as
// the app, and it only acts as a command-line tool when it runs in a terminal. Violet runs it in
// the background, so on some Macs it just prints "The Tailscale CLI failed to start…" instead of
// answering. So on a Mac Violet tries, in order:
//   1. the normal command (works when Tailscale's CLI is installed, e.g. /usr/local/bin/tailscale)
//   2. the same command inside a pretend terminal (macOS's built-in `script` tool)
//   3. Tailscale's local API directly (the same thing the command talks to)
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const MAC = process.platform === 'darwin';
const PATHS = MAC
  ? ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', 'tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
  : ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe', '/usr/bin/tailscale', '/usr/sbin/tailscale'];

const FIX_MAC = 'Open the Tailscale app and make sure it says Connected. If it still fails, in Tailscale\'s Settings turn on "Install CLI" (command line), then try again.';

/** Tailscale printed a complaint instead of doing the job (Mac app outside a terminal) */
function looksBroken(text) { return /^\s*The Tailscale|failed to start|CLI integration|isn't running in a terminal/i.test(String(text || '')); }
function firstLine(t) { return String(t || '').trim().split('\n')[0].slice(0, 160); }

function exec(file, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, env: { ...process.env, PATH: `${process.env.PATH || ''}:/usr/local/bin:/opt/homebrew/bin` } },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}
/** Pretend terminal: `script -q /dev/null <cmd…>` (macOS); strips the terminal's \r and ^D */
async function execInTerminal(file, args, timeout = 15000) {
  const r = await exec('/usr/bin/script', ['-q', '/dev/null', file, ...args], timeout);
  r.stdout = r.stdout.replace(/\r/g, '').replace(/^\^D[\b]*/g, '').replace(/[\x04\x08]/g, '');
  return r;
}

/** Run the tailscale command. `check(stdout)` says whether the answer is usable. */
async function run(args, check = (s) => !looksBroken(s)) {
  let lastProblem = '', broken = false;
  for (const file of PATHS) {
    const r = await exec(file, args);
    if (r.err && (r.err.code === 'ENOENT' || r.err.code === 'EACCES')) continue;
    if (!r.err && check(r.stdout)) return r.stdout;
    const said = r.stderr || r.stdout || (r.err && r.err.message) || '';
    if (MAC && (looksBroken(said) || (!r.err && !check(r.stdout)))) {
      // The Mac app complained instead of answering: try it in a pretend terminal
      broken = true; lastProblem = firstLine(said);
      const t = await execInTerminal(file, args);
      if (!t.err && check(t.stdout)) return t.stdout;
      continue;   // next place, then the caller's local-API route
    }
    // A real answer from Tailscale (e.g. "Serve is not enabled… visit <link>"): pass it on as is
    throw new Error(String(said).trim().split('\n').slice(0, 4).join(' '));
  }
  if (!broken) throw new Error('Tailscale isn\'t installed on this computer (or not in the usual place).');
  throw Object.assign(new Error(`Tailscale didn't answer Violet ("${lastProblem}"). ${MAC ? FIX_MAC : 'Make sure Tailscale is running and signed in.'}`), { cliBroken: true });
}

// ---------- Mac: Tailscale's local API (what the command itself talks to) ----------
/** Finds the port + password the Mac app writes for programs on this Mac */
function macLocalApi() {
  // Standalone app (from tailscale.com): /Library/Tailscale/ipnport → port, sameuserproof-<port> → token
  try {
    const port = fs.readlinkSync('/Library/Tailscale/ipnport').trim();
    const token = fs.readFileSync(`/Library/Tailscale/sameuserproof-${port}`, 'utf8').trim();
    if (/^\d+$/.test(port) && token) return { port: Number(port), token };
  } catch { /* not the standalone app */ }
  // App Store app: a file named sameuserproof-<port>-<token> in its shared folder
  const dirs = [];
  for (const base of [path.join(os.homedir(), 'Library', 'Group Containers'), path.join(os.homedir(), 'Library', 'Containers')]) {
    try { for (const d of fs.readdirSync(base)) if (/tailscale/i.test(d)) dirs.push(path.join(base, d), path.join(base, d, 'Data')); } catch { /* none */ }
  }
  let best = null;
  for (const d of dirs) {
    try {
      for (const f of fs.readdirSync(d)) {
        const m = /^sameuserproof-(\d+)-([A-Za-z0-9_-]+)$/.exec(f);
        if (!m) continue;
        const t = fs.statSync(path.join(d, f)).mtimeMs;
        if (!best || t > best.t) best = { port: Number(m[1]), token: m[2], t };
      }
    } catch { /* unreadable */ }
  }
  return best ? { port: best.port, token: best.token } : null;
}
function localApi(method, p, body, extraHeaders = {}) {
  const a = macLocalApi();
  if (!a) return Promise.reject(new Error('no local API'));
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: a.port, path: p, method, timeout: 8000,
      headers: { Host: 'local-tailscaled.sock', 'Sec-Tailscale': 'localapi', Authorization: 'Basic ' + Buffer.from(':' + a.token).toString('base64'),
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...extraHeaders } }, (res) => {
      let t = ''; res.on('data', c => t += c);
      res.on('end', () => res.statusCode >= 400 ? reject(new Error(firstLine(t) || `local API ${res.statusCode}`)) : resolve({ text: t, headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('local API timed out')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function isJson(s) { try { JSON.parse(s); return true; } catch { return false; } }

/** `tailscale status --json`, as an object */
async function status() {
  try { return JSON.parse(await run(['status', '--json'], isJson)); }
  catch (err) {
    if (MAC) { try { return JSON.parse((await localApi('GET', '/localapi/v0/status')).text); } catch { /* fall through */ } }
    throw err;
  }
}

/** Is https://<this computer> already pointing at 127.0.0.1:<port>? */
async function serving(port) {
  const has = (t) => t.includes(`127.0.0.1:${port}`) || t.includes(`localhost:${port}`);
  try { return has(await run(['serve', 'status'])); }
  catch (err) {
    if (MAC) { try { return has((await localApi('GET', '/localapi/v0/serve-config')).text); } catch { /* fall through */ } }
    return false;
  }
}

/** `tailscale serve --bg <port>`: https://<this computer>/ → http://127.0.0.1:<port> */
async function serve(port, dnsName) {
  try { await run(['serve', '--bg', String(port)], (s) => !looksBroken(s)); return; }
  catch (err) {
    if (!MAC || !err.cliBroken || !dnsName) throw err;
    // Same thing through the local API: add our site to Tailscale's serve settings
    const cur = await localApi('GET', '/localapi/v0/serve-config');
    const cfg = cur.text.trim() && cur.text.trim() !== 'null' ? JSON.parse(cur.text) : {};
    cfg.TCP = { ...(cfg.TCP || {}), 443: { HTTPS: true } };
    cfg.Web = { ...(cfg.Web || {}), [`${dnsName}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } };
    await localApi('POST', '/localapi/v0/serve-config', cfg, cur.headers.etag ? { 'If-Match': cur.headers.etag } : {});
  }
}

module.exports = { run, status, serving, serve, looksBroken, macLocalApi };
