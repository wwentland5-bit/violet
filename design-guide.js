// ============================================================
// Violet design guide: how to write a design (a theme file) for Violet.
// Violet's Design studio sends this to the AI together with what you asked for.
// "Copy guide for another AI" copies the same text, so ChatGPT, Gemini, Claude
// or any other AI can make a design you then import.
// ============================================================

const GUIDE = String.raw`# How to make a design for Violet

Violet is a desktop AI assistant (an Electron app). A design is ONE JSON file
that changes how the whole app looks. Reply with ONLY that JSON (no markdown
fences, no explanation). It must be valid JSON: double quotes, no comments,
no trailing commas. Put CSS and scripts inside JSON strings (escape quotes
and use \n for new lines).

## The file

{
  "name": "Short name, 1-3 words",
  "author": "who made it",
  "description": "one line about the look",
  "colors": {
    "bg": "page color behind everything (use transparent if the background below does the work)",
    "surface": "panels, sidebar, cards (can be rgba for glass)",
    "surface2": "hover / secondary surfaces",
    "text": "main text color",
    "muted": "secondary text",
    "accent": "main brand color (buttons, highlights, the orb)",
    "accent2": "second accent (gradients, warnings, HUD extras)",
    "border": "thin lines",
    "userBubble": "your chat bubbles (color or gradient)",
    "userText": "text in your bubbles",
    "assistantBubble": "Violet's chat bubbles",
    "codeBg": "code blocks",
    "glow": "a CSS box-shadow used for glows, e.g. 0 0 24px rgba(180,140,255,.45)"
  },
  "font": "CSS font-family stack, e.g. \"Segoe UI\", system-ui, sans-serif",
  "radius": 14,
  "background": { see Backgrounds },
  "css": "optional extra CSS (see CSS)",
  "scene": "optional animation script (see Scenes)",
  "ui": { "html": "...", "css": "...", "js": "..." },
  "phone": { "colors": {...}, "css": "...", "scene": "...", "ui": { "html": "...", "css": "...", "js": "..." } },
  "hud": false
}

"ui" = a whole new interface for the computer app (see Whole new interface).
"phone" = the phone app's version of the design (see Phone).
Leave out the parts you don't need.

Only "name" and "colors" are required. Every color is any CSS color or gradient.

## Backgrounds ("background")
- {"type": "solid"}  uses colors.bg
- {"type": "gradient", "angle": 135, "colors": ["#111", "#224", "#113"]}
- {"type": "animated-gradient", "angle": 135, "colors": [...4 colors...], "speed": 14}
- {"type": "aurora", "base": "#07060f", "colors": ["#7c3aed", "#db2777", "#0ea5e9"]}  three soft moving blobs
- {"type": "image", "src": "https://..."} or {"type": "video", "src": "..."} (only if the user gives a link)
When a "scene" is set, it draws on top of this background and behind the app.

## CSS ("css")
Extra CSS added after Violet's own styles. Prefer the CSS variables first:
--bg --surface --surface-2 --text --muted --accent --accent-2 --border
--user-bubble --user-text --assistant-bubble --code-bg --glow --font --mono --radius

Main parts of the app you can style:
- .app                the whole window          .bg  the background layer
- .titlebar .brand .brand-name  top bar and name  .icon-btn  small round buttons
- .sidebar .chat-list .new-chat .side-nav .search-box   left sidebar
- .messages           chat area                 .msg.user / .msg.assistant  bubbles, .msg-text inside
- .composer .composer-inner .input-wrap #input #btn-send #btn-mic   the message box
- .btn  .btn.ghost  .btn.small   buttons        .orb  Violet's orb (header and dashboard)
- .view.settings .tab-panel h3 .field .toggle   Settings
- .view.dash-view .dash-top .dash-board .widget-card .w-head .w-title   voice dashboard and widgets
- .hud-mode .hud-panel .hud-core .hud-state      HUD mode (it takes its colors from --accent / --accent-2)
- body.full = big window, body.panel = small side panel
- .app.listening / .app.busy / .app.speaking   Violet's state (great for state-based effects)

Rules for CSS (these keep Violet usable):
1. Text must stay readable: strong contrast between text and its background.
2. Never hide or shrink controls: no display:none, visibility:hidden, opacity:0
   or pointer-events:none on buttons, inputs, the titlebar, sidebar or messages.
3. No @import and no url(http...) (designs work offline and don't call out).
   Use gradients, shadows, borders, clip-path, masks, SVG data: URLs, and
   system fonts instead of web fonts.
4. Keep animations gentle and slow-ish, and wrap them in
   @media (prefers-reduced-motion: no-preference) { ... }.
5. Every control must stay reachable and clickable at both window sizes.

## Layout (move things around with CSS)
The window is: .app > .titlebar (top) + .shell > [.sidebar] [.main]
.main holds the current view: .messages (chat) and .composer (message box), or a .view.
They are flexboxes, so with CSS you can:
- sidebar on the right:   .shell { flex-direction: row-reverse; }
- message box on top:     .main { flex-direction: column-reverse; }  (or .composer { order: -1; })
- centered narrow chat:   .messages, .composer-inner { max-width: 760px; margin-inline: auto; }
- floating message box:   .composer { position: sticky; bottom: 16px; margin: 0 16px; border-radius: 20px; }
- slim icon sidebar:      .sidebar { width: 72px; } .sidebar .side-label, .sidebar .chat-list { display: none; }
- bubbles as cards / full-width rows, titlebar at the bottom (.app { flex-direction: column-reverse }) …
Keep: the titlebar (it drags the window and has the window buttons), the message box,
the send and mic buttons, and the navigation to Settings must all stay visible.

## Whole new interface ("ui")
For a design that rebuilds the interface from scratch (a game-like HUD, a terminal,
a car dashboard, a retro OS…), write "ui": { "html", "css", "js" }.
It fills the whole window ON TOP of Violet's normal interface, in a locked box
(no internet, no access to files). Your script talks to Violet only through 'violet':

  violet.send(text)        → Promise of Violet's full reply text (also streams, see events)
  violet.stop()            → stop the reply
  violet.talk()            → start / stop voice (same as the mic button)
  violet.history()         → Promise of [{ role: 'user' | 'assistant', text }] (current chat)
  violet.stats()           → Promise of { cpuPercent, memUsedGB, memTotalGB, disk: { freeGB, totalGB }, uptimeHours, gpu }
  violet.widgets()         → Promise of the board widgets [{ type, title, ... }] (computer only)
  violet.computers()       → Promise of your other computers [{ name, os, online }]
  violet.newChat()         → start a new chat
  violet.settings()        → open Violet's settings
  violet.classic()         → show Violet's normal interface (ALWAYS give the user a button for this)
  violet.on('delta', ({ text }) => …)    reply text arriving piece by piece (text = everything so far)
  violet.on('done', ({ text, error }) => …)
  violet.on('message', ({ role, text }) => …)   any new message in the chat
  violet.on('state', ({ state, level }) => …)   'idle' | 'listening' | 'thinking' | 'speaking', voice level 0..1
  violet.platform ('desktop' | 'phone'), violet.name, violet.accent, violet.accent2, violet.state

Rules for a whole interface:
- It MUST have: a text box + send (Enter sends), a talk button, a visible reply area,
  a "Classic" button that calls violet.classic(), and a settings button.
- Violet's slim title bar (window buttons, moving the window) stays at the top;
  your interface fills all the space under it. Use the full height (100vh).
- Show violet.history() when it starts. Render replies as plain text (use textContent,
  never innerHTML with reply text).
- Use system fonts, CSS, SVG and canvas only. No external files. Keep it fast.
- Make it work from ~420px wide up to full screen.

## Scenes ("scene") - animated backgrounds with a script
"scene" is JavaScript that draws a moving background (stars, rain, code rain,
particles, waves, grids...). It runs in a locked sandbox: it can't touch Violet,
your files or the internet. It gets:

- canvas, ctx    a full-window <canvas> and its 2D context (already sized; redraw on resize)
- violet         live info: violet.state ("idle" | "listening" | "thinking" | "speaking"),
                 violet.level (0..1 voice loudness), violet.accent, violet.accent2 (colors),
                 violet.reducedMotion (true = draw a still picture, no animation)
- onFrame(fn)    call fn(time, dt) every frame (time and dt in seconds). Violet pauses it when hidden.
- onResize(fn)   called when the window size changes

Example scene (slow drifting stars that speed up while Violet talks):
  const stars = Array.from({length: 160}, () => ({x: Math.random(), y: Math.random(), z: Math.random()}));
  onFrame((t, dt) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const speed = violet.state === 'speaking' ? 0.08 : 0.015;
    for (const s of stars) {
      s.y += speed * dt * (0.3 + s.z); if (s.y > 1) s.y -= 1;
      ctx.globalAlpha = 0.3 + s.z * 0.7;
      ctx.fillStyle = violet.accent;
      ctx.fillRect(s.x * canvas.width, s.y * canvas.height, 1 + s.z * 2, 1 + s.z * 2);
    }
  });

Rules for scenes: keep it light (under ~2,000 shapes per frame), no network,
no alerts, no infinite loops outside onFrame. Leave the middle of the screen
calm enough that chat text stays readable (or keep the scene dim).

## Phone ("phone")
The phone app (iPhone, Android, phone browser) has its own screen. To design it,
add "phone": { "colors", "css", "scene", "ui" } - same meanings as above.
Phone parts you can style with "css":
- header.top .brand .icon-btn   top bar            .messages  chat   .msg.user / .msg.assistant
- form#send-form #input #btn-send #btn-mic   message box    .talk-bar  voice bar
- .sheet  bottom sheets (control center)      .mhud  phone HUD
Phone rules: big touch targets (44px+), respect env(safe-area-inset-top/bottom),
works from 320px to 430px wide, portrait first. A phone "ui" has the same 'violet'
bridge (violet.platform is 'phone'; widgets() returns []), and needs the same
must-haves (text box, send, talk, Classic button), but no drag strip.

## Making it look great
- Pick ONE strong idea from the request and carry it through colors, borders,
  bubbles, buttons and the background. Don't just recolor.
- Give buttons and the input box a clear style (they are used the most).
- Dark designs: surfaces a little lighter than the background, with rgba for glass.
  Light designs: keep text dark (#1a1a2e-ish), surfaces white or tinted.
- Test mentally at two sizes: the small side panel (~420px wide) and the big window.

Reply with only the JSON file.`;

const SCOPES = {
  restyle: 'Restyle: colors, fonts, borders, effects and optionally a scene. Keep the normal layout.',
  layout: 'New layout: restyle AND rearrange the interface with CSS (see Layout). Do not write "ui".',
  interface: 'Whole new interface: build it from scratch in "ui" (see Whole new interface), plus matching colors so Violet\'s normal screens fit when the user switches back.'
};

/**
 * The full request sent to the AI.
 * opts: { scope: 'restyle'|'layout'|'interface', target: 'computer'|'phone'|'both' }
 */
function designPrompt(description, current, opts = {}) {
  const scope = SCOPES[opts.scope] ? opts.scope : 'restyle';
  const target = ['computer', 'phone', 'both'].includes(opts.target) ? opts.target : 'computer';
  const where = target === 'phone'
    ? 'FOR THE PHONE APP ONLY: put the design in "phone" (colors, css, scene and, for a whole interface, ui). Top-level still needs "name" and "colors" (use the same colors).'
    : target === 'both'
      ? 'FOR THE COMPUTER APP AND THE PHONE APP: write the computer parts at the top level and the phone version in "phone", with the same idea on both.'
      : 'FOR THE COMPUTER APP (leave out "phone").';
  return GUIDE + '\n\n---\n\nTHE USER ASKED FOR: ' + String(description || '').slice(0, 2000) +
    '\n\nHOW BIG A CHANGE: ' + SCOPES[scope] + '\n' + where +
    (current ? '\n\nTHEIR CURRENT DESIGN (change this one; keep what they did not ask to change):\n' + JSON.stringify(current).slice(0, 16000) : '') +
    '\n\nNow reply with the complete design JSON only.';
}

/** Pull the JSON out of an AI reply and make it safe to apply. Throws with a friendly message. */
function parseDesign(text) {
  let t = String(text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('The AI didn\'t send back a design. Try again or describe it differently.');
  const raw = t.slice(a, b + 1);
  let d;
  try { d = JSON.parse(raw); }
  catch (e) {
    try { d = JSON.parse(repairJson(raw)); }
    catch { throw new Error('The design the AI wrote has a mistake in it (' + e.message.slice(0, 80) + '). Try again.'); }
  }
  return sanitizeDesign(d);
}

/** Fix the usual AI slips: real line breaks/tabs inside strings, trailing commas. */
function repairJson(s) {
  let out = '', inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function sanitizeDesign(d) {
  if (!d || typeof d !== 'object' || typeof d.name !== 'string' || !d.colors || typeof d.colors !== 'object') {
    throw new Error('A design needs at least a name and colors.');
  }
  const out = { name: d.name.slice(0, 40).trim() || 'My design', author: String(d.author || 'Violet AI').slice(0, 40),
    description: String(d.description || '').slice(0, 200), colors: {} };
  for (const [k, v] of Object.entries(d.colors)) if (typeof v === 'string' && v.length < 300) out.colors[k] = v;
  if (typeof d.font === 'string') out.font = d.font.slice(0, 200);
  if (typeof d.radius === 'number') out.radius = Math.max(0, Math.min(40, d.radius));
  if (d.background && typeof d.background === 'object') out.background = d.background;
  if (typeof d.css === 'string') out.css = cleanCss(d.css);   // no outside files, no calls to the internet
  if (typeof d.scene === 'string' && d.scene.trim()) out.scene = d.scene.slice(0, 40000);
  const ui = cleanUi(d.ui);
  if (ui) out.ui = ui;
  if (d.phone && typeof d.phone === 'object') {
    const p = {};
    if (d.phone.colors && typeof d.phone.colors === 'object') {
      p.colors = {};
      for (const [k, v] of Object.entries(d.phone.colors)) if (typeof v === 'string' && v.length < 300) p.colors[k] = v;
    }
    if (typeof d.phone.css === 'string') p.css = cleanCss(d.phone.css);
    if (typeof d.phone.scene === 'string' && d.phone.scene.trim()) p.scene = d.phone.scene.slice(0, 40000);
    const pui = cleanUi(d.phone.ui);
    if (pui) p.ui = pui;
    if (Object.keys(p).length) out.phone = p;
  }
  if (d.hud === true) out.hud = true;
  return out;
}

function cleanCss(css) {
  return String(css).slice(0, 60000)
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)\s*(https?:|\/\/)[^)]*\)/gi, 'none');
}
function cleanUi(ui) {
  if (!ui || typeof ui !== 'object') return null;
  const html = typeof ui.html === 'string' ? ui.html.slice(0, 120000) : '';
  const js = typeof ui.js === 'string' ? ui.js.slice(0, 120000) : '';
  if (!html.trim() && !js.trim()) return null;
  return { html, css: typeof ui.css === 'string' ? cleanCss(ui.css) : '', js };
}

module.exports = { GUIDE, designPrompt, parseDesign, sanitizeDesign, SCOPES };
