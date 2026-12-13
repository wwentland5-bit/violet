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
// What a local model can't do: Claude Code's tools (web search, reading your
// project files). Photos and screenshots still work with a vision model
// (e.g. gemma3): Violet attaches them to the message directly.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
  constructor() { this.inThink = false; this.buf = ''; }
  push(text) {
    this.buf += text;
    let out = '';
    for (;;) {
      if (this.inThink) {
        const end = this.buf.indexOf('</think>');
        if (end < 0) { this.buf = this.buf.slice(-8); return { out, thinking: true }; }
        this.buf = this.buf.slice(end + 8).replace(/^\s+/, '');
        this.inThink = false;
      } else {
        const start = this.buf.indexOf('<think>');
        if (start < 0) {
          // keep a possible partial "<thin" at the end for the next chunk
          const keep = /<t?h?i?n?k?$/.exec(this.buf);
          const cut = keep ? keep.index : this.buf.length;
          out += this.buf.slice(0, cut);
          this.buf = this.buf.slice(cut);
          return { out, thinking: false };
        }
        out += this.buf.slice(0, start);
        this.buf = this.buf.slice(start + 7);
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
  constructor({ cwd, getSettings, historyFile }) {
    this.cwd = cwd;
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

  run({ input, model = '', onText = () => {}, onStatus = () => {} }) {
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

    const systemText = (session.system || 'You are Violet, a helpful personal assistant.') +
      '\n\nYou are running as a LOCAL model on the user\'s PC. You do NOT have Claude Code tools: no web search, ' +
      'no reading files or folders. If a request needs those, say so briefly and suggest switching Violet\'s brain to Claude. ' +
      'The special <violet_…> tags described above still work: write them exactly as described.';

    // History, trimmed from the oldest end to fit
    const history = session.messages.slice();
    let total = history.reduce((n, msg) => n + msg.content.length, 0);
    while (history.length > 2 && total > MAX_HISTORY_CHARS) total -= history.shift().content.length;

    const controller = this.controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('The local model took over 5 minutes with no reply.')), 5 * 60 * 1000);
    const stripper = new ThinkStripper();
    let fullText = '';
    const emit = (t) => { if (t) { fullText += t; onText(t); } };
    let sawThinking = false;
    const thinking = () => { if (!sawThinking) { sawThinking = true; onStatus(pick.deep ? 'Thinking deeply…' : 'Thinking…'); } };

    onStatus('Thinking…');
    const attempt = async (withImages, withThink) => {
      let res;
      if (kind === 'ollama') {
        const userMsg = { role: 'user', content: user };
        if (withImages && images.length) userMsg.images = images;
        const body = {
          model: pick.name,
          messages: [{ role: 'system', content: systemText }, ...history, userMsg],
          stream: true,
          keep_alive: '30m',
          options: { num_ctx: Math.max(2048, Number(s.localContext) || 16384) }
        };
        if (withThink) body.think = true;
        res = await fetch(`${url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
      } else {
        const content = withImages && images.length
          ? [{ type: 'text', text: user }, ...images.map(b => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b}` } }))]
          : user;
        const headers = { 'Content-Type': 'application/json' };
        if (s.localKey) headers.Authorization = `Bearer ${s.localKey}`;
        res = await fetch(`${url}/chat/completions`, {
          method: 'POST', headers, signal: controller.signal,
          body: JSON.stringify({ model: pick.name, stream: true, messages: [{ role: 'system', content: systemText }, ...history, { role: 'user', content }] })
        });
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
          if (kind === 'ollama') { piece = (j.message && j.message.content) || ''; think = (j.message && j.message.thinking) || ''; }
          else {
            const d = (j.choices && j.choices[0] && j.choices[0].delta) || {};
            piece = d.content || ''; think = d.reasoning_content || d.reasoning || '';
          }
          if (think) thinking();
          if (piece) { const r = stripper.push(piece); if (r.thinking) thinking(); emit(r.out); }
        }
      }
      emit(stripper.flush());
    };

    const finish = (result) => {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
      return result;
    };

    return (async () => {
      try {
        try { await attempt(true, pick.deep); }
        catch (err) {
          if (controller.signal.aborted || fullText) throw err;
          const m = String(err.message || '');
          // Model can't think, or can't see images: try once more without that.
          if (/think/i.test(m) && pick.deep) await attempt(true, false);
          else if (images.length && /image|vision|multimodal|projector/i.test(m)) {
            onStatus('This model can\'t see images. Answering without them…');
            await attempt(false, false);
            emit('\n\n(Note: your local model can\'t see images. Try a vision model like gemma3.)');
          } else throw err;
        }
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

/**
 * Same shape as ClaudeBridge; each turn goes to Claude or the local model
 * depending on settings.brain ('claude' | 'local').
 */
class EngineBridge {
  constructor({ cwd, getSettings, ClaudeBridge, historyFile }) {
    this.getSettings = getSettings;
    this.claude = new ClaudeBridge({ cwd, getSettings });
    this.local = new LocalBridge({ cwd, getSettings, historyFile });
    this.last = this.claude;
  }
  get useLocal() { return this.getSettings().brain === 'local'; }
  get busy() { return this.claude.busy || this.local.busy; }
  get guardFile() { return this.claude.guardFile; }
  set guardFile(v) { this.claude.guardFile = v; }
  get sessionId() { return (this.useLocal ? this.local : this.claude).sessionId; }
  // One chat keeps one id; each engine uses it its own way (a Claude id that
  // the local engine hasn't seen just starts a fresh local history, and back).
  set sessionId(v) { this.claude.sessionId = v; this.local.sessionId = v; }
  stop() { this.claude.stop(); this.local.stop(); }
  reset() { this.claude.reset(); this.local.reset(); }

  async run(opts) {
    if (!this.useLocal) { this.last = this.claude; return this.claude.run(opts); }
    this.last = this.local;
    // Local session ids look like "local-…"; don't hand those to Claude later
    if (this.claude.sessionId && /^local-/.test(this.claude.sessionId)) this.claude.sessionId = null;
    const res = await this.local.run(opts);
    const s = this.getSettings();
    if (res.error && !res.text && !res.stopped && s.localFallback && /Couldn't reach the local model/.test(res.error)) {
      (opts.onStatus || (() => {}))('Local model is off: asking Claude instead…');
      this.last = this.claude;
      const sid = this.claude.sessionId;
      if (sid && /^local-/.test(sid)) this.claude.sessionId = null;
      const r = await this.claude.run(opts);
      // keep the local session id so the chat continues locally next time
      return r;
    }
    return res;
  }
}

module.exports = { LocalBridge, EngineBridge, listLocalModels, ThinkStripper, cleanUrl, apiKind };
