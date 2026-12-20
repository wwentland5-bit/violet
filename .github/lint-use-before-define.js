// Finds `let`/`const` names used earlier in the same block than they're declared
// (outside nested functions) — "Cannot access 'x' before initialization" at runtime.
const acorn = require('acorn');
const walk = require('acorn-walk');
const fs = require('fs');
let total = 0;
for (const f of process.argv.slice(2)) {
  let ast; try { ast = acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true }); } catch (e) { console.log(`${f}: parse error ${e.message}`); total++; continue; }
  const blocks = [];
  walk.full(ast, (n) => { if (n.type === 'Program' || n.type === 'BlockStatement' || n.type === 'StaticBlock') blocks.push(n); });
  for (const b of blocks) {
    const decls = new Map();   // name → declaration start
    for (const st of b.body) if (st.type === 'VariableDeclaration' && st.kind !== 'var') for (const d of st.declarations) {
      const names = []; const add = (p) => { if (!p) return; if (p.type === 'Identifier') names.push(p.name); else if (p.type === 'ObjectPattern') p.properties.forEach(q => add(q.type === 'RestElement' ? q.argument : q.value)); else if (p.type === 'ArrayPattern') p.elements.forEach(add); else if (p.type === 'AssignmentPattern') add(p.left); else if (p.type === 'RestElement') add(p.argument); };
      add(d.id); names.forEach(nm => { if (!decls.has(nm)) decls.set(nm, st.start); });
    }
    if (!decls.size) continue;
    // references in this block's direct code (stop at nested functions and nested blocks that re-declare)
    for (const st of b.body) {
      walk.ancestor(st, {
        Identifier(n, _s, anc) {
          const at = decls.get(n.name); if (at === undefined || n.start >= at) return;
          if (anc.some(a => /Function/.test(a.type))) return;            // inside a function: runs later, fine
          const p = anc[anc.length - 2];
          if (p && p.type === 'MemberExpression' && p.property === n && !p.computed) return;
          if (p && p.type === 'Property' && p.key === n && !p.computed && !p.shorthand) return;
          // a loop's own `let` (for (let i …)) shadows it
          if (anc.some(a => /^For(Of|In)?Statement$/.test(a.type) && ((a.init && a.init.type === 'VariableDeclaration' && a.init.declarations.some(d => d.id.name === n.name)) || (a.left && a.left.type === 'VariableDeclaration' && a.left.declarations.some(d => d.id.name === n.name))))) return;
          // shadowed by an inner declaration?
          if (anc.some(a => a !== b && (a.type === 'BlockStatement') && a.body.some(s2 => s2.type === 'VariableDeclaration' && s2.declarations.some(d => d.id.type === 'Identifier' && d.id.name === n.name)))) return;
          console.log(`${f}:${n.loc.start.line}: "${n.name}" is used before its let/const on line ${fs.readFileSync(f, 'utf8').slice(0, at).split('\n').length}`); total++;
        }
      });
    }
  }
}
console.log(total ? `${total} problem(s)` : 'no use-before-define');
process.exitCode = total ? 1 : 0;
