// ============================================================
// Tiny QR code generator (byte mode, error correction level M, versions 1–10)
// Enough for a "violet://connect?…" link (up to ~210 characters).
// Usage: VioletQR.svg(text, { size: 220 }) → SVG markup
//        VioletQR.matrix(text) → 2D array of booleans (true = dark)
// ============================================================
(function (root) {
  // Per version (index = version): [total codewords, EC codewords per block, [[blocks, data codewords], ...]]
  const VERSIONS = [null,
    [26, 10, [[1, 16]]], [44, 16, [[1, 28]]], [70, 26, [[1, 44]]], [100, 18, [[2, 32]]],
    [134, 24, [[2, 43]]], [172, 16, [[4, 27]]], [196, 18, [[4, 31]]], [242, 22, [[2, 38], [2, 39]]],
    [292, 22, [[3, 36], [2, 37]]], [346, 26, [[4, 43], [1, 44]]]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  const REMAINDER = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

  // ---- Galois field GF(256) for Reed–Solomon ----
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) { next[j] ^= poly[j]; next[j + 1] ^= mul(poly[j], EXP[i]); }
      poly = next;
    }
    return poly;
  }
  function rsRemainder(data, degree) {
    const gen = rsGenerator(degree);
    const res = new Array(degree).fill(0);
    for (const b of data) {
      const factor = b ^ res.shift();
      res.push(0);
      for (let i = 0; i < degree; i++) res[i] ^= mul(gen[i + 1], factor);
    }
    return res;
  }

  function utf8(text) {
    return Array.from(new TextEncoder().encode(text));
  }

  /** Data + error-correction codewords, interleaved, for the smallest version that fits. */
  function codewords(bytes) {
    let version = 0;
    for (let v = 1; v <= 10; v++) {
      const dataCap = VERSIONS[v][2].reduce((n, [b, d]) => n + b * d, 0);
      const bitsNeeded = 4 + (v < 10 ? 8 : 16) + bytes.length * 8;
      if (bitsNeeded <= dataCap * 8) { version = v; break; }
    }
    if (!version) throw new Error('Text too long for this QR generator');
    const [, ecLen, groups] = VERSIONS[version];
    const dataCap = groups.reduce((n, [b, d]) => n + b * d, 0);

    // Bit stream: mode 0100 (byte), length, bytes, terminator, pad
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(0b0100, 4);
    put(bytes.length, version < 10 ? 8 : 16);
    for (const b of bytes) put(b, 8);
    put(0, Math.min(4, dataCap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0xec; data.length < dataCap; pad ^= 0xec ^ 0x11) data.push(pad);

    // Split into blocks, add Reed–Solomon, interleave
    const blocks = [];
    let off = 0;
    for (const [count, len] of groups) {
      for (let i = 0; i < count; i++) {
        const d = data.slice(off, off + len); off += len;
        blocks.push({ d, ec: rsRemainder(d, ecLen) });
      }
    }
    const out = [];
    const maxD = Math.max(...blocks.map(b => b.d.length));
    for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
    for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.ec[i]);
    return { version, codewords: out };
  }

  function bch(value, poly, polyBits) {
    let v = value << (polyBits - 1);
    for (let i = 31 - Math.clz32(v); i >= polyBits - 1; i--) if ((v >>> i) & 1) v ^= poly << (i - (polyBits - 1));
    return v;
  }

  const MASKS = [
    (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
    (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0
  ];

  function build(version, cw, maskId) {
    const n = 17 + version * 4;
    const m = Array.from({ length: n }, () => new Array(n).fill(false));
    const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (r, c, dark) => { m[r][c] = dark; fixed[r][c] = true; };

    // Finder patterns + separators
    for (const [fr, fc] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const rr = fr + r, cc = fc + c;
        if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(rr, cc, ring !== 2 && ring !== 4);
      }
    }
    // Timing patterns
    for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    // Alignment patterns
    const pos = ALIGN[version];
    for (const r of pos) for (const c of pos) {
      if ((r === 6 && c === 6) || (r === 6 && c === pos[pos.length - 1]) || (r === pos[pos.length - 1] && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
    // Reserve format areas + dark module
    for (let i = 0; i < 9; i++) { if (!fixed[8][i]) set(8, i, false); if (!fixed[i][8]) set(i, 8, false); }
    for (let i = 0; i < 8; i++) { set(8, n - 1 - i, false); set(n - 1 - i, 8, false); }
    set(n - 8, 8, true);
    // Version info (v7+)
    if (version >= 7) {
      const vi = (version << 12) | bch(version, 0x1f25, 13);
      for (let i = 0; i < 18; i++) {
        const bit = ((vi >>> i) & 1) === 1;
        const a = Math.floor(i / 3), b = n - 11 + (i % 3);
        set(a, b, bit); set(b, a, bit);
      }
    }

    // Data, zig-zag from bottom-right
    const bits = [];
    for (const b of cw) for (let i = 7; i >= 0; i--) bits.push((b >>> i) & 1);
    for (let i = 0; i < REMAINDER[version]; i++) bits.push(0);
    let k = 0;
    const mask = MASKS[maskId];
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) {
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          const upward = ((right + 1) & 2) === 0;
          const r = upward ? n - 1 - vert : vert;
          if (fixed[r][c]) continue;
          let dark = k < bits.length ? bits[k] === 1 : false;
          k++;
          if (mask(r, c)) dark = !dark;
          m[r][c] = dark;
        }
      }
    }

    // Format info: level M = 00
    const fmtData = (0b00 << 3) | maskId;
    const fmt = ((fmtData << 10) | bch(fmtData, 0x537, 11)) ^ 0x5412;
    const bitAt = (i) => ((fmt >>> i) & 1) === 1;
    // Copy 1: around the top-left finder
    for (let i = 0; i <= 5; i++) m[i][8] = bitAt(i);
    m[7][8] = bitAt(6);
    m[8][8] = bitAt(7);
    m[8][7] = bitAt(8);
    for (let i = 9; i < 15; i++) m[8][14 - i] = bitAt(i);
    // Copy 2: split between the top-right and bottom-left finders
    for (let i = 0; i < 8; i++) m[8][n - 1 - i] = bitAt(i);
    for (let i = 8; i < 15; i++) m[n - 15 + i][8] = bitAt(i);
    m[n - 8][8] = true;
    return m;
  }

  /** Lower is better (standard QR penalty rules). */
  function penalty(m) {
    const n = m.length;
    let p = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        let run = 1;
        for (let j = 1; j < n; j++) {
          const a = pass ? m[j][i] : m[i][j], b = pass ? m[j - 1][i] : m[i][j - 1];
          if (a === b) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
        }
      }
    }
    for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) p += 3;
    }
    const pat = [true, false, true, true, true, false, true, false, false, false, false];
    const patR = pat.slice().reverse();
    for (let r = 0; r < n; r++) for (let c = 0; c <= n - 11; c++) {
      for (const pt of [pat, patR]) {
        if (pt.every((v, i) => m[r][c + i] === v)) p += 40;
        if (pt.every((v, i) => m[c + i][r] === v)) p += 40;
      }
    }
    let dark = 0;
    for (const row of m) for (const v of row) if (v) dark++;
    p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
    return p;
  }

  function matrix(text) {
    const { version, codewords: cw } = codewords(utf8(text));
    let best = null, bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const m = build(version, cw, mask);
      const s = penalty(m);
      if (s < bestScore) { bestScore = s; best = m; }
    }
    return best;
  }

  function svg(text, { size = 220, dark = '#0d0a1a', light = '#ffffff', margin = 4 } = {}) {
    const m = matrix(text);
    const n = m.length + margin * 2;
    let d = '';
    for (let r = 0; r < m.length; r++) for (let c = 0; c < m.length; c++) if (m[r][c]) d += `M${c + margin} ${r + margin}h1v1h-1z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${n}" height="${n}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
  }

  const api = { matrix, svg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VioletQR = api;
})(typeof window !== 'undefined' ? window : globalThis);
