// Finds names that are used but declared nowhere in the file (typos, missing requires,
// leftovers after refactors). Loose on purpose: any declaration anywhere in the file counts.
const acorn = require('acorn');
const walk = require('acorn-walk');
const fs = require('fs');
const GLOBALS = new Set(Object.getOwnPropertyNames(globalThis).concat(['require', 'module', 'exports', '__dirname', '__filename', 'process', 'Buffer',
  'window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'fetch', 'Headers', 'Request', 'Response', 'FormData', 'Blob', 'File', 'FileReader',
  'URL', 'URLSearchParams', 'AbortController', 'TextDecoder', 'TextEncoder', 'Image', 'Audio', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'matchMedia', 'alert', 'confirm', 'prompt', 'speechSynthesis', 'SpeechSynthesisUtterance',
  'MediaRecorder', 'AudioContext', 'webkitAudioContext', 'OfflineAudioContext', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'DOMParser', 'XMLSerializer',
  'performance', 'crypto', 'atob', 'btoa', 'devicePixelRatio', 'innerWidth', 'innerHeight', 'screen', 'history', 'customElements', 'structuredClone', 'queueMicrotask',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'console', 'WebSocket', 'Worker', 'Notification', 'caches', 'indexedDB', 'Path2D',
  'OffscreenCanvas', 'ImageData', 'DOMRect', 'PointerEvent', 'TouchEvent', 'ClipboardItem', 'scrollTo', 'open', 'close', 'print', 'top', 'self', 'parent', 'frames', 'name',
  'toast', 'arguments', 'undefined', 'NaN', 'Infinity', 'globalThis', 'XMLHttpRequest', 'EventSource', 'BroadcastChannel', 'MessageChannel', 'FontFace', 'CSS', 'visualViewport',
  'ctx', 'canvas', 'onFrame', 'onResize', 'violet']));
let total = 0;
// --group: the files are scripts on one page and share their names (like the Violet window's scripts)
const group = process.argv.includes('--group');
const files = process.argv.slice(2).filter(a => a !== '--group');
const shared = new Set();
if (group) for (const f of files) collect(f, shared);
function collect(f, into) {
  let ast; try { ast = acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true }); } catch { return; }
  const add = (p) => { if (!p) return; if (p.type === 'Identifier') into.add(p.name); else if (p.type === 'ObjectPattern') p.properties.forEach(q => add(q.type === 'RestElement' ? q.argument : q.value)); else if (p.type === 'ArrayPattern') p.elements.forEach(add); else if (p.type === 'AssignmentPattern') add(p.left); else if (p.type === 'RestElement') add(p.argument); };
  for (const n of ast.body) {   // only top-level names are shared between scripts
    if (n.type === 'VariableDeclaration') n.declarations.forEach(d => add(d.id));
    if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) into.add(n.id.name);
  }
  walk.simple(ast, { AssignmentExpression(n) { const l = n.left; if (l.type === 'MemberExpression' && l.object.type === 'Identifier' && l.object.name === 'window' && !l.computed) into.add(l.property.name); } });
}
for (const f of files) {
  let ast; const src = fs.readFileSync(f, 'utf8');
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true }); }
  catch (e) { console.log(`${f}: PARSE ERROR ${e.message}`); total++; continue; }
  const declared = new Set(shared);
  const addPattern = (p) => { if (!p) return; if (p.type === 'Identifier') declared.add(p.name); else if (p.type === 'ObjectPattern') p.properties.forEach(q => addPattern(q.type === 'RestElement' ? q.argument : q.value));
    else if (p.type === 'ArrayPattern') p.elements.forEach(addPattern); else if (p.type === 'AssignmentPattern') addPattern(p.left); else if (p.type === 'RestElement') addPattern(p.argument); };
  walk.full(ast, (n) => {
    if (n.type === 'VariableDeclarator') addPattern(n.id);
    if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression')) { if (n.id) declared.add(n.id.name); n.params.forEach(addPattern); }
    if ((n.type === 'ClassDeclaration' || n.type === 'ClassExpression') && n.id) declared.add(n.id.name);
    if (n.type === 'CatchClause' && n.param) addPattern(n.param);
  });
  const seen = new Map();
  walk.ancestor(ast, {
    Identifier(n, _s, anc) {
      const p = anc[anc.length - 2];
      if (!p) return;
      if (p.type === 'MemberExpression' && p.property === n && !p.computed) return;
      if ((p.type === 'Property' || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition') && p.key === n && !p.computed && !(p.type === 'Property' && p.shorthand)) return;
      if (p.type === 'LabeledStatement' || p.type === 'BreakStatement' || p.type === 'ContinueStatement') return;
      if (declared.has(n.name) || GLOBALS.has(n.name)) return;
      if (!seen.has(n.name)) seen.set(n.name, n.loc.start.line);
    }
  });
  for (const [name, line] of seen) { console.log(`${f}:${line}: "${name}" is used but never defined`); total++; }
}
console.log(total ? `${total} problem(s)` : 'no undefined names');
process.exitCode = total ? 1 : 0;
