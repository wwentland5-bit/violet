// ============================================================
// Violet - fast engine for Live control (experimental)
//
// Normal Control mode starts a new `claude -p` for every step, and
// Claude has to use its Read tool to open each screenshot (an extra
// round trip). That's where most of the wait was.
//
// This keeps ONE Claude Code process open for the whole task
// (--input-format stream-json), puts each screenshot straight into
// the message as an image, and streams the reply token by token so
// Violet can start clicking as soon as the first action is written.
// No tools at all: Claude only sees screenshots and answers in JSON.
// ============================================================
const { spawn } = require('child_process');
const { resolveClaudePath, killTree, friendlyError } = require('./claude');

// Every built-in tool is off: this session only looks and answers.
const NO_TOOLS = 'Bash,Edit,Write,NotebookEdit,Read,Glob,Grep,WebSearch,WebFetch,Task,TodoWrite,Agent';

/**
 * Pull finished action objects out of a JSON reply that's still being written.
 * Returns { status, actions } where actions only holds complete objects.
 */
function partialPlan(text) {
  const out = { status: null, actions: [] };
  const s = String(text || '');
  const st = /"status"\s*:\s*"(\w+)"/.exec(s);
  if (st) out.status = st[1];
  const m = /"actions"\s*:\s*\[/.exec(s);
  if (!m) return out;
  let i = m.index + m[0].length, depth = 0, start = -1, inStr = false, esc = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') { if (depth === 0) start = i; depth++; }
    else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        try { out.actions.push(JSON.parse(s.slice(start, i + 1))); } catch { /* half-written, skip */ }
        start = -1;
      }
    } else if (c === ']' && depth === 0) break;
  }
  return out;
}

class LiveSession {
  /**
   * @param {object} opts
   * @param {string} opts.cwd
   * @param {() => object} opts.getSettings
   * @param {string} [opts.guardFile]
   * @param {Function} [opts.spawnFn]  for tests
   */
  constructor({ cwd, getSettings, guardFile = '', spawnFn = spawn }) {
    this.cwd = cwd;
    this.getSettings = getSettings;
    this.guardFile = guardFile;
    this.spawnFn = spawnFn;
    this.child = null;
    this.model = '';
    this.pending = [];   // turns waiting for their "result"
    this.buffer = '';
    this.stderr = '';
    this.sessionId = null;
    this.idleTimer = null;
  }

  get open() { return !!(this.child && this.child.exitCode === null && !this.child._dead); }

  /** Start the process now (e.g. while you're still talking) so it's warm when needed. */
  start(model = '') {
    clearTimeout(this.idleTimer);
    if (this.open && this.model === model) return;
    this.close();
    this.model = model;
    const p = resolveClaudePath(this.getSettings().claudePath);
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--strict-mcp-config', '--setting-sources', 'project,local',
      // --tools Read + Read blocked = zero tools, so Claude's prompt is much shorter (faster replies).
      // (Older Claude Code without --tools fails on the first turn and Violet falls back.)
      '--tools', 'Read', '--disallowedTools', NO_TOOLS];
    if (this.guardFile && !/["%^&|<>]/.test(this.guardFile)) args.push('--settings', process.platform === 'win32' ? `"${this.guardFile}"` : this.guardFile);
    if (model && /^[\w.\-[\]]+$/.test(model)) args.push('--model', model);
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // stay on the Pro plan
    const child = this.spawnFn(p.includes(' ') ? `"${p}"` : p, args, {
      cwd: this.cwd, env, shell: process.platform === 'win32', windowsHide: true
    });
    this.child = child;
    this.buffer = '';
    this.stderr = '';
    child.stdout.on('data', (d) => this.onData(d));
    child.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    const dead = (why) => {
      if (child._dead) return;
      child._dead = true;
      if (this.child === child) this.child = null;
      const err = child._closing ? null : friendlyError(this.stderr || why || 'Claude Code closed.');
      for (const t of this.pending.splice(0)) t.resolve({ text: t.text, error: err || undefined, stopped: !err });
    };
    child.on('error', (e) => dead(e.message));
    child.on('close', (code) => dead(`Claude Code exited (${code}).`));
    if (child.stdin && child.stdin.on) child.stdin.on('error', () => {});
  }

  /** Close the process. */
  close() {
    clearTimeout(this.idleTimer);
    const c = this.child;
    if (!c) return;
    c._closing = true;
    try { c.stdin.end(); } catch { /* gone */ }
    killTree(c);
    this.child = null;
  }

  /** Close later if nothing uses it (a pre-warmed process you never spoke to). */
  closeSoon(ms = 60000) { clearTimeout(this.idleTimer); this.idleTimer = setTimeout(() => this.close(), ms); }

  onData(d) {
    this.buffer += d.toString();
    let nl;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.onLine(line);
    }
  }

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'system' && msg.session_id) { this.sessionId = msg.session_id; return; }
    const t = this.pending[0];
    if (!t) return;
    if (msg.type === 'stream_event' && msg.event && msg.event.type === 'content_block_delta' && msg.event.delta && msg.event.delta.type === 'text_delta') {
      t.text += msg.event.delta.text;
      t.streamed = true;
      try { t.onText(t.text); } catch { /* caller bug shouldn't kill the stream */ }
      return;
    }
    if (msg.type === 'assistant' && !t.streamed && msg.message && Array.isArray(msg.message.content)) {
      const add = msg.message.content.filter(b => b.type === 'text').map(b => b.text).join('');
      if (add) { t.text += add; try { t.onText(t.text); } catch { /* ignore */ } }
      return;
    }
    if (msg.type === 'result') {
      this.pending.shift();
      const error = msg.is_error ? friendlyError(msg.result || msg.subtype || 'error') : undefined;
      t.resolve({ text: t.text || String(msg.result || ''), error });
    }
  }

  /**
   * Send one turn: text plus an optional JPEG screenshot (base64).
   * onText(fullSoFar) fires as the reply streams in.
   */
  turn({ text, imageB64 = '', onText = () => {} }) {
    return new Promise((resolve) => {
      if (!this.open) { resolve({ text: '', error: 'Live engine is not running.' }); return; }
      const content = [{ type: 'text', text: String(text) }];
      if (imageB64) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageB64 } });
      const t = { text: '', streamed: false, onText, resolve };
      this.pending.push(t);
      try {
        this.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
      } catch (e) {
        this.pending.splice(this.pending.indexOf(t), 1);
        resolve({ text: '', error: friendlyError(e.message) });
      }
    });
  }
}

module.exports = { LiveSession, partialPlan, NO_TOOLS };
