// ============================================================
// Violet HUD reactor: the animated core of HUD mode.
// (Same file in mobile/hud-reactor.js for the phone; keep them in sync.)
//
// Layers, outside in:
//   tick ring (slow spin) · segmented arc ring (counter-spin, fast while thinking)
//   chevron ring · CPU + memory data arcs · sound bars (your voice / Violet's voice)
//   inner segment ring · glowing core · scanner sweep while thinking
// On open, the layers "boot" one after another (skipped with reduced motion).
//
// Usage: const r = HudReactor(canvas, () => ({ state, level, cpu, mem })); r.start(); r.boot();
// state: idle | listening | transcribing | thinking | speaking
// ============================================================
(function () {
  function cssColor(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      || getComputedStyle(document.body).getPropertyValue(name).trim();
    return v || fallback;
  }
  // "#b388ff" / "rgb(..)" → [r,g,b]
  function rgb(c) {
    const d = document.createElement('canvas').getContext('2d');
    d.fillStyle = c; const s = d.fillStyle;
    if (s[0] === '#') return [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
    const m = s.match(/\d+(\.\d+)?/g) || [180, 140, 255];
    return m.slice(0, 3).map(Number);
  }
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const col = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  window.HudReactor = function (canvas, getState) {
    const ctx = canvas.getContext('2d');
    const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0, running = false, bootAt = -1, last = performance.now();
    let spinA = 0, spinB = 0, spinC = 0, sweep = 0, pulse = 0, level = 0;
    let colors = null, colorsAt = 0;
    const bars = new Float32Array(72);

    function palette() {
      if (colors && performance.now() - colorsAt < 2000) return colors;
      const a = rgb(cssColor('--accent', '#b388ff')), b = rgb(cssColor('--accent-2', '#ffc46b'));
      colors = { a, b, hi: mix(a, [255, 255, 255], 0.55), cyan: mix(a, [120, 230, 255], 0.55) };
      colorsAt = performance.now();
      return colors;
    }

    function size() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }

    // 0..1 progress of a boot stage that starts at `from` seconds and lasts `len`
    function stage(t, from, len = 0.45) {
      if (bootAt < 0 || still) return 1;
      const x = (t - bootAt - from) / len;
      return x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3);
    }

    function arc(cx, cy, r, a0, a1, width, style) {
      ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.lineWidth = width; ctx.strokeStyle = style; ctx.stroke();
    }

    function frame(now) {
      if (!running) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const t = now / 1000;
      const s = getState() || {};
      const st = s.state || 'idle';
      const thinking = st === 'thinking' || st === 'transcribing';
      const target = st === 'listening' ? Math.min(1, (s.level || 0) * 1.6) : st === 'speaking' ? 0.55 + 0.45 * Math.abs(Math.sin(t * 6.3) * Math.cos(t * 2.1)) : 0;
      level += (target - level) * Math.min(1, dt * 10);
      if (!still) {
        spinA += dt * 0.06;
        spinB -= dt * (thinking ? 1.4 : st === 'speaking' ? 0.45 : 0.22);
        spinC += dt * (thinking ? 0.9 : 0.35);
        sweep += dt * (thinking ? 3.2 : 0);
      }
      pulse += dt;
      const P = palette();
      const main = st === 'listening' ? P.cyan : thinking ? P.b : P.a;

      const { w, h } = size();
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 * 0.94;

      // Soft halo
      const halo = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.05);
      halo.addColorStop(0, col(main, 0.16 + level * 0.12)); halo.addColorStop(0.6, col(main, 0.04)); halo.addColorStop(1, col(main, 0));
      ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(cx, cy, R * 1.05, 0, Math.PI * 2); ctx.fill();

      // 1. Tick ring
      const k1 = stage(t, 0.0);
      if (k1 > 0) {
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(spinA);
        const n = 180;
        for (let i = 0; i < n * k1; i++) {
          const a = (i / n) * Math.PI * 2, long = i % 15 === 0, mid = i % 5 === 0;
          const r0 = R * (long ? 0.925 : mid ? 0.945 : 0.955), r1 = R * 0.985;
          ctx.beginPath(); ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
          ctx.strokeStyle = col(main, long ? 0.75 : mid ? 0.45 : 0.22); ctx.lineWidth = long ? 1.6 : 1; ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Segmented arcs (counter-rotating)
      const k2 = stage(t, 0.2);
      if (k2 > 0) {
        for (let i = 0; i < 3; i++) {
          const a0 = spinB + i * (Math.PI * 2 / 3);
          arc(cx, cy, R * 0.86, a0, a0 + (Math.PI * 2 / 3 - 0.32) * k2, R * 0.022, col(main, 0.55));
          arc(cx, cy, R * 0.86, a0 + 0.05, a0 + 0.2 * k2, R * 0.04, col(P.hi, 0.85));
        }
        arc(cx, cy, R * 0.83, 0, Math.PI * 2 * k2, 1, col(main, 0.25));
      }

      // 3. Chevrons at the four corners of the compass
      const k3 = stage(t, 0.4);
      if (k3 > 0) {
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(-spinA * 2);
        ctx.fillStyle = col(P.hi, 0.7 * k3);
        for (let i = 0; i < 4; i++) {
          ctx.rotate(Math.PI / 2);
          ctx.beginPath(); ctx.moveTo(0, -R * 0.79); ctx.lineTo(R * 0.025, -R * 0.755); ctx.lineTo(-R * 0.025, -R * 0.755); ctx.closePath(); ctx.fill();
        }
        ctx.restore();
      }

      // 4. Data arcs: CPU (outer) and memory (inner), starting at the top
      const k4 = stage(t, 0.55, 0.8);
      if (k4 > 0) {
        const top = -Math.PI / 2, span = Math.PI * 1.5;
        const cpu = Math.max(0, Math.min(1, (s.cpu ?? 0) / 100)), mem = Math.max(0, Math.min(1, (s.mem ?? 0) / 100));
        arc(cx, cy, R * 0.72, top, top + span, R * 0.012, col(main, 0.14));
        arc(cx, cy, R * 0.72, top, top + span * cpu * k4, R * 0.012, col(P.b, 0.9));
        arc(cx, cy, R * 0.685, top, top + span, R * 0.012, col(main, 0.14));
        arc(cx, cy, R * 0.685, top, top + span * mem * k4, R * 0.012, col(P.hi, 0.85));
        if (R > 120) {
          ctx.font = `600 ${Math.round(R * 0.04)}px Bahnschrift, "DIN Alternate", "Segoe UI", system-ui, sans-serif`;
          ctx.fillStyle = col(P.hi, 0.75 * k4); ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
          ctx.fillText(`CPU ${s.cpu == null ? '--' : Math.round(s.cpu)}%`, cx - R * 0.03, cy - R * 0.72);
          ctx.fillText(`MEM ${s.mem == null ? '--' : Math.round(s.mem)}%`, cx - R * 0.03, cy - R * 0.685 + R * 0.006);
        }
      }

      // 5. Sound bars
      const k5 = stage(t, 0.75);
      if (k5 > 0) {
        const n = bars.length, r0 = R * 0.5;
        for (let i = 0; i < n; i++) {
          let v = 0.04 + 0.02 * Math.sin(i * 0.7 + pulse * 1.5);
          if (st === 'listening') v = 0.05 + level * (0.5 + 0.5 * Math.sin(i * 1.9 + t * 11));
          else if (st === 'speaking') v = 0.06 + level * 0.6 * Math.abs(Math.sin(i * 0.8 + t * 7) * Math.cos(i * 0.27 + t * 3));
          else if (thinking) v = 0.05 + 0.08 * (Math.sin(i * 0.35 - t * 7) + 1) / 2;
          bars[i] += (v - bars[i]) * Math.min(1, dt * 14);
          const a = (i / n) * Math.PI * 2 - Math.PI / 2, len = R * 0.13 * bars[i] * 2 * k5;
          ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
          ctx.strokeStyle = col(main, 0.35 + bars[i] * 1.2); ctx.lineWidth = Math.max(1.5, R * 0.012); ctx.lineCap = 'round'; ctx.stroke();
        }
        ctx.lineCap = 'butt';
      }

      // 6. Inner segment ring
      const k6 = stage(t, 0.9);
      if (k6 > 0) {
        for (let i = 0; i < 12; i++) {
          const a0 = spinC + i * (Math.PI / 6);
          arc(cx, cy, R * 0.42, a0, a0 + (Math.PI / 6 - 0.09) * k6, R * 0.035, col(main, i % 3 === 0 ? 0.65 : 0.28));
        }
      }

      // 7. Scanner sweep while thinking
      if (thinking && !still) {
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(sweep);
        const g = ctx.createLinearGradient(0, 0, R * 0.8, 0);
        g.addColorStop(0, col(P.b, 0.0)); g.addColorStop(1, col(P.b, 0.35));
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R * 0.8, -0.35, 0); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
        ctx.restore();
      }

      // 8. Core
      const k7 = stage(t, 1.05, 0.6);
      if (k7 > 0) {
        const breathe = still ? 0 : 0.03 * Math.sin(pulse * 2);
        const rc = R * (0.27 + breathe + level * 0.06) * k7;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rc);
        g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.25, col(P.hi, 0.9)); g.addColorStop(0.6, col(main, 0.55)); g.addColorStop(1, col(main, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, rc, 0, Math.PI * 2); ctx.fill();
        arc(cx, cy, R * 0.3 * k7, 0, Math.PI * 2, 1.2, col(P.hi, 0.6));
      }
    }

    return {
      start() { if (running) return; running = true; last = performance.now(); raf = requestAnimationFrame(frame); },
      stop() { running = false; cancelAnimationFrame(raf); },
      boot() { bootAt = performance.now() / 1000; },
      refreshColors() { colors = null; }
    };
  };
})();
