// ============================================================
// Violet — local model engine (runs on your own PC, no Claude needed)
//
// LocalBridge talks to a model server on your PC:
//   • Ollama     → http://127.0.0.1:11434   (native /api/chat, recommended)
//   • LM Studio  → http://127.0.0.1:1234/v1 (OpenAI-compatible)
//   • anything else OpenAI-compatible (llama.cpp server, Jan, vLLM…)
// It has the same run()/stop()/sessionId shape as ClaudeBridge, so the rest
// of Violet (chat, phone app, calls, screen + browser agents) doesn't care
// which brain is answering.
//
// EngineBridge picks Claude or the local model on every turn from settings,
// and can fall back to Claude if the local server isn't running.
//
// Tools: the local model gets the same read-only tools Claude gets for each
// request (Read, Glob, Grep, WebSearch, WebFetch), run by Violet itself
// (local-tools.js) with the same folder rules and protected places. Models
// with tool calling (qwen3, llama3.1, gpt-oss, mistral…) use it natively;
// others get the tools described in the prompt. Photos and screenshots work
// with a vision model (gemma3, qwen2.5vl): Violet attaches them directly.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { LocalTools, toolSpecs, promptToolsText, parseTextToolCalls, SUPPORTED } = require('./local-tools');
const { protectedPlaces } = require('./protect');
const { route, userTextOf } = require('./route');

const CLAUDE_ALIASES = /^(|default|opus|sonnet|haiku|claude[\w.\-[\]]*)$/i;
const MAX_HISTORY_CHARS = 24000;     // older turns are dropped past this
const IMAGE_REF = /\b((?:photos|screens)\/[\w.-]+\.(?:png|jpe?g|webp))\b/gi;

/** Base URL without trailing slash; adds http:// if missing. */
function cleanUrl(u) {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (!s) s = 'http://127.0.0.1:11434';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s;
}

/** Ollama native API unless the URL ends in /v1 (OpenAI-compatible). */
function apiKind(url) { return /\/v1$/i.test(cleanUrl(url)) ? 'openai' : 'ollama'; }

/** Readable error for the chat panel. */
function friendly(err, url) {
  const m = String((err && err.message) || err || '');
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|EHOSTUNREACH|connect/i.test(m)) {
    return `Couldn't reach the local model at ${url}. Is Ollama (or LM Studio's server) running?`;
  }
  if (/not found|pull/i.test(m) && /model/i.test(m)) return `${m}. Download it first, e.g. in a terminal: ollama pull <model name>`;
  return `Local model error: ${m}`;
}

/** Remove <think>…</think> blocks some models put in the answer text. */
class ThinkStripper {
  /** Also hides other tag pairs, like <tool_call>…</tool_call> for text-mode tools */
  constructor(open = '<think>', close = '</think>') { this.inThink = false; this.buf = ''; this.open = open; this.close = close; }
  push(text) {
    this.buf += text;
    let out = '';
    for (;;) {
      if (this.inThink) {
        const end = this.buf.indexOf(this.close);
        if (end < 0) { this.buf = this.buf.slice(-this.close.length); return { out, thinking: true }; }
        this.buf = this.buf.slice(end + this.close.length).replace(/^\s+/, '');
        this.inThink = false;
      } else {
        const start = this.buf.indexOf(this.open);
        if (start < 0) {
          // keep a possible partial "<thin" at the end for the next chunk
          let cut = this.buf.length;
          for (let k = Math.min(this.open.length - 1, this.buf.length); k > 0; k--) if (this.open.startsWith(this.buf.slice(-k))) { cut = this.buf.length - k; break; }
          out += this.buf.slice(0, cut);
          this.buf = this.buf.slice(cut);
          return { out, thinking: false };
        }
        out += this.buf.slice(0, start);
        this.buf = this.buf.slice(start + this.open.length);
        this.inThink = true;
      }
    }
  }
  flush() { const r = this.inThink ? '' : this.buf; this.buf = ''; return r; }
}

class LocalBridge {
  /**
   * @param {object} o
   * @param {string} o.cwd               Violet's workspace (photos/ and screens/ live here)
   * @param {() => object} o.getSettings  localUrl, localModel, localDeepModel, localKey, localContext, deepModel
   * @param {string} [o.historyFile]     where chat histories are kept between restarts
   */
  constructor({ cwd, getSettings, historyFile, userDir }) {
    this.cwd = cwd;
    this.userDir = userDir || null;
    this.getSettings = getSettings;
    this.historyFile = historyFile || null;
    this.sessionId = null;
    this.controller = null;
    this.sessions = this.load();
  }

  get busy() { return !!this.controller; }
  stop() { if (this.controller) { this.controller._stopped = true; this.controller.abort(); } }
  reset() { this.stop(); this.sessionId = null; }

  load() {
    try { return this.historyFile ? JSON.parse(fs.readFileSync(this.historyFile, 'utf8')) : {}; } catch { return {}; }
  }
  save() {
    if (!this.historyFile) return;
    // keep the 60 most recent conversations
    const ids = Object.keys(this.sessions).sort((a, b) => (this.sessions[b].t || 0) - (this.sessions[a].t || 0));
    for (const id of ids.slice(60)) delete this.sessions[id];
    try { fs.writeFileSync(this.historyFile, JSON.stringify(this.sessions)); } catch { /* disk full / locked: history stays in memory */ }
  }

  /** Which local model to use for a Claude-style model request. */
  pickModel(model) {
    const s = this.getSettings();
    const wantsDeep = model && s.deepModel && model === s.deepModel;
    if (wantsDeep && s.localDeepModel) return { name: s.localDeepModel, deep: true };
    if (model && !CLAUDE_ALIASES.test(model) && model !== s.normalModel) return { name: model, deep: !!wantsDeep };
    return { name: s.localModel || '', deep: !!wantsDeep };
  }

  /** Split Violet's input into system instructions + the user's part, and find images. */
  parseInput(input) {
    let system = '';
    let user = String(input || '');
    const m = /<violet_instructions>\n?([\s\S]*?)\n?<\/violet_instructions>\s*/.exec(user);
    if (m) { system = m[1]; user = user.replace(m[0], ''); }
    const images = [];
    for (const [, rel] of user.matchAll(IMAGE_REF)) {
      const file = path.join(this.cwd, rel);
      // only files inside the workspace's photos/screens folders
      if (!path.resolve(file).startsWith(path.resolve(this.cwd))) continue;
      try { images.push(fs.readFileSync(file).toString('base64')); } catch { /* missing file */ }
      if (images.length >= 4) break;
    }
    if (images.length) {
      // Claude is told to "open it with the Read tool"; a local model gets the picture directly.
      user = user.replace(/Open (?:each one|it) with (?:the )?Read(?: tool)?,?\s*(?:and|then)?\s*/gi, 'The image is attached to this message. Look at it, then ');
    }
    return { system, user, images };
  }

  run({ input, model = '', allowedTools = [], addDirs = [], onText = () => {}, onStatus = () => {} }) {
    const s = this.getSettings();
    const url = cleanUrl(s.localUrl);
    const kind = apiKind(url);
    const pick = this.pickModel(model);
    if (!pick.name) return Promise.resolve({ text: '', error: 'Pick a local model first: Settings → Brain → Local model.' });

    if (!this.sessionId || !this.sessions[this.sessionId]) {
      this.sessionId = this.sessionId && /^[\w-]{6,80}$/.test(this.sessionId) ? this.sessionId : `local-${crypto.randomBytes(8).toString('hex')}`;
      this.sessions[this.sessionId] = { t: Date.now(), messages: [] };
    }
    const session = this.sessions[this.sessionId];
    const { system, user, images } = this.parseInput(input);
    if (system) session.system = system; // newest instructions win (memories/reminders change)

    // Same tools Claude gets for this request (read-only; Violet runs them itself)
    const toolNames = s.localTools === false ? [] : [...new Set((allowedTools || []).filter(n => SUPPORTED.includes(n)))];
    // His own indexed files are always searchable (Ask my files), even in plain chat
    if (s.localTools !== false && LocalTools.fileBrain && LocalTools.fileBrain.chunks.length && !toolNames.includes('SearchMyFiles')) toolNames.push('SearchMyFiles');
    const tools = toolNames.length ? new LocalTools({ roots: [...(addDirs || []), this.cwd], places: this.places(), getSettings: this.getSettings, workspace: this.cwd }) : null;
    const toolLine = toolNames.length
      ? `\n\nYou are running as a LOCAL model on the user's PC, with these tools: ${toolNames.join(', ')}. Use them whenever the answer depends on files, the web or anything current: don't guess. ` +
        (addDirs && addDirs.length ? `Folders you may read: ${addDirs.join(', ')}. ` : '') + 'You cannot run commands or change files.'
      : '\n\nYou are running as a LOCAL model on the user\'s PC. You have no tools for this request (no web search or file reading). If it needs those, say so briefly.';
    let systemText = (session.system || 'You are Violet, a helpful personal assistant.') + toolLine +
      '\nThe special <violet_…> tags described above still work: write them exactly as described.';

    // History, trimmed from the oldest end to fit
    const history = session.messages.slice();
    let total = history.reduce((n, msg) => n + msg.content.length, 0);
    while (history.length > 2 && total > MAX_HISTORY_CHARS) total -= history.shift().content.length;

    const ctx = Math.max(2048, Number(s.localContext) || 16384);
    const maxResult = Math.min(24000, Math.max(4000, Math.round(ctx * 1.2)));    // keep one tool result from filling the model's memory
    const controller = this.controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('The local model took over 10 minutes.')), (tools ? 10 : 5) * 60 * 1000);
    let fullText = '';
    let roundText = '';
    const emit = (t) => { if (t) { if (!roundText && fullText && !/\n\s*$/.test(fullText)) { fullText += '\n\n'; onText('\n\n'); } roundText += t; fullText += t; onText(t); } };
    let sawThinking = false;
    const thinking = () => { if (!sawThinking) { sawThinking = true; onStatus(pick.deep ? 'Thinking deeply…' : 'Thinking…'); } };

    /** One model call. Streams text out; returns {content, calls:[{id,name,args}]} */
    const call = async (messages, { withTools, withThink, hideToolText }) => {
      roundText = '';
      const stripper = new ThinkStripper();
      const toolHider = hideToolText ? new ThinkStripper('<tool_call>', '</tool_call>') : null;
      let raw = '';
      const out = (t) => { raw += t; emit(toolHider ? toolHider.push(t).out : t); };
      let res;
      if (kind === 'ollama') {
        const body = { model: pick.name, messages, stream: true, keep_alive: '30m', options: { num_ctx: ctx } };
        if (withTools) body.tools = toolSpecs(toolNames);
        if (withThink) body.think = true;
        res = await fetch(`${url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
      } else {
        const headers = { 'Content-Type': 'application/json' };
        if (s.localKey) headers.Authorization = `Bearer ${s.localKey}`;
        const body = { model: pick.name, stream: true, messages };
        if (withTools) body.tools = toolSpecs(toolNames);
        res = await fetch(`${url}/chat/completions`, { method: 'POST', headers, signal: controller.signal, body: JSON.stringify(body) });
      }
      if (!res.ok) {
        let msg = `${res.status} ${res.statusText}`;
        try { const j = await res.json(); msg = (j.error && (j.error.message || j.error)) || msg; } catch { /* not JSON */ }
        const e = new Error(String(msg)); e.status = res.status; throw e;
      }
      // Stream: Ollama sends one JSON per line; OpenAI-style sends "data: {…}" lines.
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const calls = [];
      const oaCalls = {};     // OpenAI streams tool calls in pieces, by index
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          let line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          if (line.startsWith('data:')) line = line.slice(5).trim();
          if (line === '[DONE]') continue;
          let j;
          try { j = JSON.parse(line); } catch { continue; }
          if (j.error) throw new Error(j.error.message || j.error);
          let piece = '', think = '';
          if (kind === 'ollama') {
            const m = j.message || {};
            piece = m.content || ''; think = m.thinking || '';
            for (const tc of m.tool_calls || []) if (tc.function && tc.function.name) {
              let a = tc.function.arguments; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
              calls.push({ id: tc.id || '', name: tc.function.name, args: a || {} });
            }
          } else {
            const d = (j.choices && j.choices[0] && j.choices[0].delta) || {};
            piece = d.content || ''; think = d.reasoning_content || d.reasoning || '';
            for (const tc of d.tool_calls || []) {
              const k = tc.index ?? 0; const cur = oaCalls[k] = oaCalls[k] || { id: '', name: '', args: '' };
              if (tc.id) cur.id = tc.id; if (tc.function) { if (tc.function.name) cur.name += tc.function.name; if (tc.function.arguments) cur.args += tc.function.arguments; }
            }
          }
          if (think) thinking();
          if (piece) { const r = stripper.push(piece); if (r.thinking) thinking(); out(r.out); }
        }
      }
      out(stripper.flush());
      if (toolHider) emit(toolHider.flush());
      for (const c of Object.values(oaCalls)) if (c.name) { let a = {}; try { a = JSON.parse(c.args || '{}'); } catch { } calls.push({ id: c.id, name: c.name, args: a }); }
      // Some models write the call as text even with native tools
      if (!calls.length && /<tool_call>/i.test(raw)) for (const c of parseTextToolCalls(raw)) calls.push({ id: '', name: c.name, args: c.args });
      return { content: raw, calls };
    };

    const statusFor = (c) => {
      const a = c.args || {};
      if (c.name === 'Read') return `Reading ${path.basename(String(a.file_path || a.path || 'a file'))}…`;
      if (c.name === 'Glob') return `Looking for ${a.pattern || 'files'}…`;
      if (c.name === 'Grep') return `Searching files for "${String(a.pattern || '').slice(0, 40)}"…`;
      if (c.name === 'WebSearch') return `Searching the web: ${String(a.query || '').slice(0, 60)}`;
      if (c.name === 'WebFetch') { try { return `Opening ${new URL(a.url).hostname}…`; } catch { return 'Opening a page…'; } }
      return `Using ${c.name}…`;
    };

    const finish = (result) => {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
      return result;
    };

    onStatus('Thinking…');
    return (async () => {
      try {
        // mode: 'native' (model has tool calling), 'text' (tools described in the prompt), or 'none'
        let mode = tools ? 'native' : 'none';
        let withImages = true, withThink = pick.deep;
        const userMsg = () => {
          if (!(withImages && images.length)) return { role: 'user', content: user };
          return kind === 'ollama' ? { role: 'user', content: user, images }
            : { role: 'user', content: [{ type: 'text', text: user }, ...images.map(b => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b}` } }))] };
        };
        const base = () => [{ role: 'system', content: systemText + (mode === 'text' ? promptToolsText(toolNames) : '') }, ...history, userMsg()];
        let messages = base();
        const maxRounds = Math.min(30, Math.max(2, Number(s.localToolRounds) || 12));
        for (let round = 0; ; round++) {
          let r;
          try { r = await call(messages, { withTools: mode === 'native', withThink, hideToolText: mode !== 'none' }); }
          catch (err) {
            if (controller.signal.aborted || fullText) throw err;
            const m = String(err.message || '');
            // Model can't think / can't see images / has no tool calling: try again without that
            if (/think/i.test(m) && withThink) { withThink = false; messages = round ? messages : base(); round--; continue; }
            if (mode === 'native' && /tool/i.test(m)) { mode = 'text'; messages = base(); onStatus('This model has no built-in tool calling: using text tools…'); round--; continue; }
            if (withImages && images.length && /image|vision|multimodal|projector/i.test(m)) {
              withImages = false; messages = base(); onStatus('This model can\'t see images. Answering without them…');
              round--; this._noVision = true; continue;
            }
            throw err;
          }
          if (!r.calls.length || mode === 'none') break;
          if (round >= maxRounds) { emit('\n\n(Stopped after ' + maxRounds + ' tool steps. Ask again to continue.)'); break; }
          // Run the tools, give the results back, go again
          const results = [];
          for (const c of r.calls.slice(0, 6)) {
            onStatus(statusFor(c));
            let out = await tools.run(c.name, c.args);
            if (out.length > maxResult) out = out.slice(0, maxResult) + `\n…(cut off: ${out.length - maxResult} more characters. Read with offset/limit or search for something narrower.)`;
            results.push({ c, out });
          }
          if (mode === 'native') {
            if (kind === 'ollama') {
              messages.push({ role: 'assistant', content: r.content, tool_calls: r.calls.slice(0, 6).map(c => ({ function: { name: c.name, arguments: c.args } })) });
              for (const x of results) messages.push({ role: 'tool', tool_name: x.c.name, content: x.out });
            } else {
              const ids = results.map((x, i) => x.c.id || `call_${round}_${i}`);
              messages.push({ role: 'assistant', content: r.content || null, tool_calls: results.map((x, i) => ({ id: ids[i], type: 'function', function: { name: x.c.name, arguments: JSON.stringify(x.c.args || {}) } })) });
              results.forEach((x, i) => messages.push({ role: 'tool', tool_call_id: ids[i], content: x.out }));
            }
          } else {
            messages.push({ role: 'assistant', content: r.content });
            messages.push({ role: 'user', content: results.map(x => `<tool_result name="${x.c.name}">\n${x.out}\n</tool_result>`).join('\n') + '\nContinue: use another tool if needed, otherwise answer.' });
          }
          // Pictures opened with Read go to the model as images (vision models)
          if (tools.images.length && withImages) {
            const imgs = tools.images.splice(0);
            messages.push(kind === 'ollama' ? { role: 'user', content: 'Here are the pictures you opened.', images: imgs }
              : { role: 'user', content: [{ type: 'text', text: 'Here are the pictures you opened.' }, ...imgs.map(b => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b}` } }))] });
          }
          onStatus('Thinking…');
        }
        if (this._noVision && images.length) { emit('\n\n(Note: your local model can\'t see images. Try a vision model like gemma3 or qwen2.5vl.)'); this._noVision = false; }
        session.messages.push({ role: 'user', content: user }, { role: 'assistant', content: fullText });
        session.t = Date.now();
        this.save();
        return finish({ text: fullText });
      } catch (err) {
        if (controller._stopped) return finish({ text: fullText, stopped: true });
        return finish({ text: fullText, error: friendly(controller.signal.reason || err, url) });
      }
    })();
  }

  /** Protected places (same list Claude gets as deny rules) */
  places() { return this._places || (this._places = protectedPlaces(this.userDir || path.dirname(this.cwd))); }
}

/** Installed models on the local server (for the Settings dropdown). */
async function listLocalModels(settings) {
  const url = cleanUrl(settings.localUrl);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 4000);
  try {
    if (apiKind(url) === 'ollama') {
      const res = await fetch(`${url}/api/tags`, { signal: ctl.signal });
      if (!res.ok) throw new Error(`${res.status}`);
      const j = await res.json();
      return { ok: true, kind: 'ollama', models: (j.models || []).map(m => ({ name: m.name, size: m.size })) };
    }
    const headers = settings.localKey ? { Authorization: `Bearer ${settings.localKey}` } : {};
    const res = await fetch(`${url}/models`, { headers, signal: ctl.signal });
    if (!res.ok) throw new Error(`${res.status}`);
    const j = await res.json();
    return { ok: true, kind: 'openai', models: (j.data || []).map(m => ({ name: m.id })) };
  } catch (err) {
    return { ok: false, error: friendly(err, url) };
  } finally { clearTimeout(t); }
}

/** What an Ollama model can do (newer Ollama reports "tools", "vision", "thinking"); null if unknown */
async function modelCapabilities(settings, name) {
  const url = cleanUrl(settings.localUrl);
  if (apiKind(url) !== 'ollama' || !name) return null;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(`${url}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: name }), signal: ctl.signal });
    if (!res.ok) return null;
    const j = await res.json();
    return Array.isArray(j.capabilities) ? j.capabilities : null;
  } catch { return null; } finally { clearTimeout(t); }
}

/**
 * Same shape as ClaudeBridge; each turn goes to Claude or the local model
 * depending on settings.brain ('claude' | 'local').
 */
class EngineBridge {
  constructor({ cwd, getSettings, ClaudeBridge, historyFile, role, onRoute }) {
    this.getSettings = getSettings;
    this.claude = new ClaudeBridge({ cwd, getSettings });
    this.local = new LocalBridge({ cwd, getSettings, historyFile });
    this.last = this.claude;
    this.role = role || 'chat';            // 'background' = missions, routines, deal searches
    this.onRoute = onRoute || null;        // (brain, why) → stats
    this.turns = [];                       // recent turns {brain, user, reply} for Auto hand-offs
    this.lastBrain = null;
  }
  get mode() { const b = this.getSettings().brain; return b === 'local' || b === 'auto' ? b : 'claude'; }
  get useLocal() { return this.mode === 'local' || (this.mode === 'auto' && this.lastBrain === 'local'); }
  get busy() { return this.claude.busy || this.local.busy; }
  get guardFile() { return this.claude.guardFile; }
  set guardFile(v) { this.claude.guardFile = v; }
  get sessionId() { return (this.useLocal ? this.local : this.claude).sessionId; }
  // One chat keeps one id; each engine uses it its own way (a Claude id that
  // the local engine hasn't seen just starts a fresh local history, and back).
  set sessionId(v) { if (v !== this.claude.sessionId && v !== this.local.sessionId) { this.turns = []; this.lastBrain = null; } this.claude.sessionId = v; this.local.sessionId = v; }
  stop() { this.claude.stop(); this.local.stop(); }
  reset() { this.claude.reset(); this.local.reset(); this.turns = []; this.lastBrain = null; }

  /** In Auto, the other brain hasn't seen the turns it missed: hand them over */
  withHandoff(opts, brain) {
    const missed = [];
    for (let i = this.turns.length - 1; i >= 0 && this.turns[i].brain !== brain; i--) missed.unshift(this.turns[i]);
    if (!missed.length) return opts;
    let block = missed.slice(-6).map(x => `Wyatt: ${x.user}\nViolet: ${x.reply}`).join('\n\n');
    if (block.length > 6000) block = '…' + block.slice(-6000);
    const note = `<recent_conversation>\n(Earlier in this chat, answered by the other brain. Use it as context.)\n${block}\n</recent_conversation>\n\n`;
    const input = String(opts.input);
    const m = /<\/violet_instructions>\s*/.exec(input);
    return { ...opts, input: m ? input.slice(0, m.index + m[0].length) + note + input.slice(m.index + m[0].length) : note + input };
  }

  async run(opts) {
    const s = this.getSettings();
    let brain = this.mode === 'local' ? 'local' : 'claude', why = '';
    if (this.mode === 'auto') {
      const text = userTextOf(opts.input);
      const r = route({ text, deep: !!(opts.deep || (s.deepModel && opts.model === s.deepModel)), images: /\b(photos|screens)[\\/][\w.-]+\.(png|jpe?g|webp)/i.test(String(opts.input)), background: this.role === 'background', settings: s });
      brain = r.brain; why = r.why;
      if (opts.forceBrain === 'claude' || opts.forceBrain === 'local') { brain = opts.forceBrain; why = 'asked for'; }
      (opts.onStatus || (() => {}))(brain === 'local' ? `Local model (${why})…` : `Claude (${why})…`);
      opts = this.withHandoff(opts, brain);
    }
    const userText = userTextOf(opts.input).slice(0, 1500);
    const record = (b, res) => {
      if (this.mode === 'auto' && res && res.text) { this.turns.push({ brain: b, user: userText, reply: String(res.text).slice(0, 1500) }); this.turns = this.turns.slice(-12); }
      this.lastBrain = b;
      if (this.onRoute && res && res.text) this.onRoute(b, why || this.mode);
      return res;
    };
    if (brain === 'claude') {
      this.last = this.claude;
      if (this.claude.sessionId && /^local-/.test(this.claude.sessionId)) this.claude.sessionId = null;
      return record('claude', await this.claude.run(opts));
    }
    this.last = this.local;
    // Local session ids look like "local-…"; don't hand those to Claude later
    if (this.claude.sessionId && /^local-/.test(this.claude.sessionId)) this.claude.sessionId = null;
    const res = await this.local.run(opts);
    if (res.error && !res.text && !res.stopped && (s.localFallback || this.mode === 'auto') && /Couldn't reach the local model|Pick a local model/.test(res.error)) {
      (opts.onStatus || (() => {}))('Local model is off: asking Claude instead…');
      this.last = this.claude;
      const sid = this.claude.sessionId;
      if (sid && /^local-/.test(sid)) this.claude.sessionId = null;
      return record('claude', await this.claude.run(this.mode === 'auto' ? this.withHandoff(opts, 'claude') : opts));
    }
    return record('local', res);
  }
}

module.exports = { LocalBridge, EngineBridge, listLocalModels, modelCapabilities, ThinkStripper, cleanUrl, apiKind };
