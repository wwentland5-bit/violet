// ============================================================
// Tools for the LOCAL model: the same read-only tools Claude Code gives
// Claude in Violet, implemented by Violet itself, with the same rules.
//
//   Read       open a file (text with line numbers; pictures go to vision models)
//   Glob       find files by name pattern ("**/*.stl", "src/**/*.js")
//   Grep       search inside files (regular expressions)
//   WebSearch  search the web (DuckDuckGo by default; Brave or SearXNG optional)
//   WebFetch   open a web page and read its text
//
// Safety, same as for Claude:
//   - only folders Violet was given (your project folders / "Everything",
//     plus Violet's own workspace), and never protected places (Windows,
//     Program Files, password stores, SSH keys…)
//   - nothing that runs commands or changes files: Bash/Edit/Write don't exist here
//   - web pages can't be used to reach your home network (no localhost/LAN fetches)
// ============================================================
const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const { blockedBy } = require('./protect');

const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.cache', '$RECYCLE.BIN', 'System Volume Information']);
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const MAX_READ_BYTES = 2 * 1024 * 1024;

// Tool descriptions the model sees (OpenAI/Ollama "function" format)
const DEFS = {
  Read: { description: 'Read a file from the user\'s allowed folders. Returns the text with line numbers. Pictures are shown to you if your model can see images.',
    parameters: { type: 'object', properties: { file_path: { type: 'string', description: 'Full path of the file' }, offset: { type: 'number', description: 'Line to start at (1 = first)' }, limit: { type: 'number', description: 'How many lines (default 400)' } }, required: ['file_path'] } },
  Glob: { description: 'Find files by name pattern, newest first. Examples: "**/*.stl", "src/**/*.js", "*report*".',
    parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Folder to search in (default: the user\'s main folder)' } }, required: ['pattern'] } },
  Grep: { description: 'Search inside files for a regular expression.',
    parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Folder or file to search' }, glob: { type: 'string', description: 'Only files matching this, like "*.js"' },
      case_insensitive: { type: 'boolean' }, output_mode: { type: 'string', enum: ['files_with_matches', 'content', 'count'], description: 'Default files_with_matches' } }, required: ['pattern'] } },
  WebSearch: { description: 'Search the web. Returns titles, links and snippets. Use WebFetch to read a result.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  SearchMyFiles: { description: 'Search INSIDE Wyatt\'s own documents, manuals, notes and code (the folders he picked for "Ask my files"). Returns the best matching passages with file names. Use it for questions about his own stuff.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, in plain words' } }, required: ['query'] } },
  WebFetch: { description: 'Open a web page (http/https) and return its readable text.',
    parameters: { type: 'object', properties: { url: { type: 'string' }, prompt: { type: 'string', description: 'What you are looking for on the page (optional)' } }, required: ['url'] } }
};
const SUPPORTED = Object.keys(DEFS);

/** Tools in the API format for the allowed names */
function toolSpecs(names) { return names.filter(n => DEFS[n]).map(n => ({ type: 'function', function: { name: n, description: DEFS[n].description, parameters: DEFS[n].parameters } })); }

/** Glob pattern → RegExp over forward-slash relative paths */
function globToRegex(glob) {
  let g = String(glob).replace(/\\/g, '/').replace(/^\.\//, '');
  if (!g.includes('/')) g = '**/' + g;          // "*.js" matches in every folder, like Claude's Glob
  let re = '', i = 0;
  while (i < g.length) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += g[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += g[i + 2] === '/' ? 3 : 2; continue; }
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') { const end = g.indexOf('}', i); if (end > i) { re += '(?:' + g.slice(i + 1, end).split(',').map(s => s.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')'; i = end + 1; continue; } re += '\\{'; }
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
    i++;
  }
  return new RegExp('^' + re + '$', process.platform === 'win32' || process.platform === 'darwin' ? 'i' : '');
}

/** HTML → readable text (good enough for a model to read) */
function htmlToText(html) {
  let h = String(html);
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(h) || [])[1] || '';
  h = h.replace(/<(script|style|noscript|svg|iframe|template|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, txt) => { const t = txt.replace(/<[^>]+>/g, '').trim(); return t ? `${t} (${href})` : ''; })
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|header|footer|table|ul|ol|pre|blockquote)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', deg: '°' };
  h = h.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ent[e.toLowerCase()] ?? m));
  h = h.replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title: title.replace(/\s+/g, ' ').trim(), text: h };
}

/** No fetching of this computer or the home network through web tools */
async function isPrivateHost(host) {
  const h = String(host).replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || h.endsWith('.ts.net')) return true;
  let ips = [];
  if (net.isIP(h)) ips = [h]; else { try { ips = (await dns.lookup(h, { all: true })).map(a => a.address); } catch { return false; } }
  return ips.some(ip => /^(127\.|10\.|192\.168\.|169\.254\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === '::1' || /^f[cd]|^fe80/i.test(ip));
}

class LocalTools {
  /**
   * @param {object} o
   * @param {string[]} o.roots      folders that may be read (workspace + project folders/drives)
   * @param {Array}    o.places     protected places (protect.js)
   * @param {() => object} o.getSettings  searchProvider, braveKey, searxUrl
   * @param {(url, opts) => Promise} [o.fetch]  for tests
   */
  constructor({ roots, places, getSettings, fetchImpl, workspace }) {
    this.roots = [...new Set((roots || []).filter(Boolean).map(r => path.resolve(r)))];
    this.workspace = workspace ? path.resolve(workspace) : '';   // Violet's own workspace (photos/, screens/) stays readable
    this.places = places || [];
    this.getSettings = getSettings || (() => ({}));
    this.fetch = fetchImpl || fetch;
    this.images = [];        // pictures opened with Read this turn (for vision models)
  }
  /** Is this path inside an allowed folder and not a protected place? → absolute path or throws */
  check(p) {
    if (typeof p !== 'string' || !p.trim()) throw new Error('Missing path.');
    let abs = path.resolve(this.roots[0] || '.', p.trim().replace(/^~(?=$|[\\/])/, require('os').homedir()));
    try { abs = fs.realpathSync(abs); } catch { /* may not exist yet: checked below */ }
    const inside = this.roots.some(r => abs === r || abs.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
    if (!inside) throw new Error(`Not allowed: ${abs} is outside the folders Violet may read (${this.roots.join(', ') || 'none'}). The user can add it in Violet's Projects.`);
    const b = blockedBy(abs, this.places);
    const inWorkspace = this.workspace && (abs === this.workspace || abs.startsWith(this.workspace + path.sep));
    if (b && !(b.kind === 'violet' && inWorkspace)) throw new Error('Not allowed: that is a protected place (system files or private keys/passwords).');
    return abs;
  }

  async run(name, args) {
    args = args || {};
    try {
      switch (name) {
        case 'Read': return this.read(args);
        case 'Glob': return this.glob(args);
        case 'Grep': return this.grep(args);
        case 'WebSearch': return await this.webSearch(args);
        case 'WebFetch': return await this.webFetch(args);
        case 'SearchMyFiles': {
          const fb = LocalTools.fileBrain; if (!fb) return 'Ask my files is not set up (Settings → Tools → Ask my files).';
          const hits = await fb.search(String(args.query || ''), 6);
          return hits.length ? hits.map(h => `--- ${h.file}\n${h.text.slice(0, 1200)}`).join('\n') : `Nothing about "${args.query}" in his files.`;
        }
        default: return `Error: there is no tool called ${name}. Tools you have: ${SUPPORTED.join(', ')}.`;
      }
    } catch (e) { return 'Error: ' + e.message; }
  }

  read({ file_path, offset, limit }) {
    const abs = this.check(file_path || arguments[0].path);
    const st = fs.statSync(abs);
    if (st.isDirectory()) { const names = fs.readdirSync(abs).slice(0, 200); return `${abs} is a folder. It contains:\n${names.join('\n')}`; }
    if (IMAGE_EXT.test(abs)) {
      if (st.size > 8 * 1024 * 1024) return 'That picture is too big to open (over 8 MB).';
      if (this.images.length < 4) this.images.push(fs.readFileSync(abs).toString('base64'));
      return `Opened the picture ${path.basename(abs)}. It is attached for you to look at (if your model can see images).`;
    }
    if (st.size > MAX_READ_BYTES * 10) return `That file is ${Math.round(st.size / 1e6)} MB, too big to read. Use Grep to search inside it instead.`;
    const fd = fs.openSync(abs, 'r'); const buf = Buffer.alloc(Math.min(st.size, MAX_READ_BYTES)); fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    if (buf.subarray(0, 8000).includes(0)) return `${path.basename(abs)} is a binary file (${Math.round(st.size / 1024)} KB), not text.`;
    const lines = buf.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    const start = Math.max(1, Math.floor(Number(offset) || 1)), count = Math.min(2000, Math.max(1, Math.floor(Number(limit) || 400)));
    const part = lines.slice(start - 1, start - 1 + count).map((l, i) => `${String(start + i).padStart(5)}\t${l.length > 2000 ? l.slice(0, 2000) + '…' : l}`);
    const left = lines.length - (start - 1 + count);
    const more = left > 0 ? `\n(${left} more line${left === 1 ? '' : 's'}: Read again with offset=${start + count})` : '';
    return (part.join('\n') || '(empty file)') + more + (st.size > MAX_READ_BYTES ? '\n(Only the first 2 MB was read.)' : '');
  }

  /** Walk files under a folder (skips heavy folders and protected places) */
  *walk(dir, maxFiles = 50000) {
    const stack = [dir]; let n = 0;
    while (stack.length) {
      const d = stack.pop();
      let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && (!blockedBy(full, this.places) || (this.workspace && (full + path.sep).startsWith(this.workspace + path.sep)))) stack.push(full); }
        else if (e.isFile()) { yield full; if (++n >= maxFiles) return; }
      }
    }
  }
  glob({ pattern, path: p }) {
    if (!pattern) throw new Error('Missing pattern.');
    const base = this.check(p || this.roots[0]);
    const re = globToRegex(pattern);
    const hits = [];
    for (const f of this.walk(base)) {
      const rel = path.relative(base, f).split(path.sep).join('/');
      if (re.test(rel)) { let m = 0; try { m = fs.statSync(f).mtimeMs; } catch { } hits.push({ f, m }); }
    }
    hits.sort((a, b) => b.m - a.m);
    if (!hits.length) return `No files match "${pattern}" in ${base}.`;
    return hits.slice(0, 200).map(h => h.f).join('\n') + (hits.length > 200 ? `\n(${hits.length - 200} more)` : '');
  }
  grep({ pattern, path: p, glob, case_insensitive, output_mode }) {
    if (!pattern) throw new Error('Missing pattern.');
    let re; try { re = new RegExp(pattern, case_insensitive ? 'i' : ''); } catch (e) { throw new Error('Bad regular expression: ' + e.message); }
    const base = this.check(p || this.roots[0]);
    const only = glob ? globToRegex(glob) : null;
    const files = fs.statSync(base).isFile() ? [base] : this.walk(base, 20000);
    const mode = output_mode || 'files_with_matches';
    const out = []; let total = 0;
    for (const f of files) {
      if (only && !only.test(path.relative(fs.statSync(base).isFile() ? path.dirname(base) : base, f).split(path.sep).join('/'))) continue;
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (st.size > MAX_READ_BYTES || IMAGE_EXT.test(f)) continue;
      let txt; try { txt = fs.readFileSync(f); } catch { continue; }
      if (txt.subarray(0, 4000).includes(0)) continue;
      const lines = txt.toString('utf8').split(/\r?\n/);
      let c = 0;
      lines.forEach((l, i) => { if (re.test(l)) { c++; if (mode === 'content' && out.length < 300) out.push(`${f}:${i + 1}:${l.slice(0, 300)}`); } });
      if (c) { total += c; if (mode === 'files_with_matches' && out.length < 200) out.push(f); if (mode === 'count') out.push(`${f}: ${c}`); }
      if (out.length >= 300) break;
    }
    return out.length ? out.join('\n') : `No matches for /${pattern}/ in ${base}.`;
  }

  async get(url, opts = {}) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), opts.timeout || 20000);
    try {
      return await this.fetch(url, { ...opts, signal: ctl.signal, redirect: 'follow',
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Violet', 'Accept-Language': 'en-US,en;q=0.9', ...(opts.headers || {}) } });
    } finally { clearTimeout(t); }
  }
  async webSearch({ query }) {
    const q = String(query || '').trim(); if (!q) throw new Error('Missing query.');
    const s = this.getSettings();
    const fmt = (rs) => rs.length ? rs.slice(0, 8).map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n') : `No results for "${q}".`;
    const braveKey = s.braveKey || (LocalTools.readSecret ? LocalTools.readSecret('brave') : '');
    if (s.searchProvider === 'brave' && braveKey) {
      const r = await this.get('https://api.search.brave.com/res/v1/web/search?count=8&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json', 'X-Subscription-Token': braveKey } });
      if (!r.ok) throw new Error('Brave Search said ' + r.status);
      const j = await r.json();
      return fmt(((j.web || {}).results || []).map(x => ({ title: x.title, url: x.url, snippet: htmlToText(x.description || '').text })));
    }
    if (s.searchProvider === 'searxng' && s.searxUrl) {
      const r = await this.get(String(s.searxUrl).replace(/\/+$/, '') + '/search?format=json&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('SearXNG said ' + r.status + ' (is JSON output turned on in its settings?)');
      const j = await r.json();
      return fmt((j.results || []).map(x => ({ title: x.title, url: x.url, snippet: x.content || '' })));
    }
    // DuckDuckGo's plain HTML page: free, no key
    const r = await this.get('https://html.duckduckgo.com/html/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'q=' + encodeURIComponent(q) + '&kl=us-en' });
    if (!r.ok) throw new Error(`DuckDuckGo said ${r.status}${r.status === 202 || r.status === 429 ? ' (too many searches; wait a minute, or set up Brave Search or SearXNG in Settings → Brain)' : ''}`);
    const html = await r.text();
    const results = [];
    const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
    for (const b of blocks) {
      const a = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(b); if (!a) continue;
      let url = a[1].replace(/&amp;/g, '&');
      const ud = /[?&]uddg=([^&]+)/.exec(url); if (ud) url = decodeURIComponent(ud[1]);
      if (url.startsWith('//')) url = 'https:' + url;
      if (/duckduckgo\.com\/y\.js|ad_domain=/.test(url)) continue;     // ads
      const sn = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(b);
      results.push({ title: htmlToText(a[2]).text, url, snippet: sn ? htmlToText(sn[1]).text : '' });
    }
    if (!results.length && /anomaly|captcha|unusual/i.test(html)) throw new Error('DuckDuckGo wants to check you\'re a person. Try again later, or set up Brave Search or SearXNG in Settings → Brain.');
    return fmt(results);
  }
  async webFetch({ url, prompt }) {
    let u; try { u = new URL(String(url || '').trim()); } catch { throw new Error('That isn\'t a web address.'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https pages.');
    if (await isPrivateHost(u.hostname)) throw new Error('Web pages on this computer or your home network can\'t be opened with WebFetch.');
    const r = await this.get(u.href, { headers: { Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } });
    const type = r.headers.get('content-type') || '';
    if (!r.ok) return `The page answered ${r.status} ${r.statusText}.`;
    if (/pdf|image|video|audio|octet-stream|zip/i.test(type)) return `That address is a ${type.split(';')[0]} file, not a web page.`;
    const raw = (await r.text()).slice(0, 3e6);
    let body;
    if (/json/i.test(type)) body = { title: '', text: raw.slice(0, 20000) };
    else if (/html|xml/i.test(type) || /<html|<body/i.test(raw.slice(0, 2000))) body = htmlToText(raw);
    else body = { title: '', text: raw };
    const text = body.text.slice(0, 18000);
    return `${body.title ? 'Title: ' + body.title + '\n' : ''}URL: ${r.url || u.href}\n${prompt ? `(Looking for: ${prompt})\n` : ''}\n${text}${body.text.length > 18000 ? '\n\n(Page cut off here; it is long.)' : ''}`;
  }
}

/**
 * For models without native tool calling: the tools are described in the
 * system prompt and the model writes <tool_call>{"name":…,"arguments":{…}}</tool_call>.
 */
function promptToolsText(names) {
  return '\n\nTOOLS: you can use these tools. To use one, write ONLY this on its own (nothing else in that reply):\n' +
    '<tool_call>{"name": "ToolName", "arguments": {…}}</tool_call>\n' +
    'Then wait: the result comes back as <tool_result>. Use as many calls as you need, one per reply, then answer normally (with no tool_call).\n' +
    names.filter(n => DEFS[n]).map(n => `- ${n}: ${DEFS[n].description} Arguments: ${JSON.stringify(Object.fromEntries(Object.entries(DEFS[n].parameters.properties).map(([k, v]) => [k, v.type + (DEFS[n].parameters.required.includes(k) ? ' (required)' : '')])))}`).join('\n');
}
/** Find text-written tool calls: <tool_call>{…}</tool_call> (also tolerates ```json fences) */
function parseTextToolCalls(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/<tool_call>\s*(?:```(?:json)?\s*)?([\s\S]*?)(?:```\s*)?<\/tool_call>/gi)) {
    try { const j = JSON.parse(m[1]); if (j && j.name) out.push({ name: j.name, args: typeof j.arguments === 'string' ? JSON.parse(j.arguments || '{}') : (j.arguments || j.parameters || {}) }); } catch { /* not JSON */ }
  }
  return out;
}

module.exports = { LocalTools, toolSpecs, promptToolsText, parseTextToolCalls, globToRegex, htmlToText, isPrivateHost, SUPPORTED, DEFS };
