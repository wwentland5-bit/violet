// Packs the phone app (mobile/) into ONE html file for the iPhone and Android apps.
// They download it from the latest release and show it on top of whichever
// computer is open, so new phone screens don't wait for every computer to update.
// Usage: node .github/bundle-phone.js <version> <out.html>
const fs = require('fs');
const path = require('path');
const [version, out] = process.argv.slice(2);
if (!version || !out) { console.error('usage: bundle-phone.js <version> <out.html>'); process.exit(1); }
const dir = path.join(__dirname, '..', 'mobile');
let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
let styles = 0, scripts = 0;
html = html.replace(/<link rel="stylesheet" href="([\w.-]+\.css)">/g, (_, f) => { styles++; return `<style>\n${read(f).replace(/<\/style/gi, '<\\/style')}\n</style>`; });
html = html.replace(/<script src="([\w.-]+\.js)"><\/script>/g, (_, f) => { scripts++; return `<script>\n${read(f).replace(/<\/script/gi, '<\\/script')}\n</script>`; });
if (!styles || scripts < 4) { console.error(`Expected the stylesheet and scripts, found ${styles} / ${scripts}`); process.exit(1); }
html = html.replace(/<head>/i, `<head>\n  <meta name="violet-ui" content="${version}">`);
if (!html.includes('name="violet-ui"')) { console.error('No <head> found'); process.exit(1); }
fs.writeFileSync(out, html);
console.log(`${out}: ${styles} stylesheet, ${scripts} scripts, ${(html.length / 1024).toFixed(0)} KB, version ${version}`);
