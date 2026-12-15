// Pulls the C# mouse/keyboard helper out of input.js so CI can compile-check it.
const fs = require('fs');
const m = fs.readFileSync('input.js', 'utf8').match(/Add-Type -TypeDefinition @"\r?\n([\s\S]*?)\r?\n"@/);
if (!m) { console.error('C# helper not found in input.js'); process.exit(1); }
fs.writeFileSync('vinput.cs', m[1]);
console.log(`Extracted ${m[1].length} characters of C#.`);
