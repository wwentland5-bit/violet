// ============================================================
// Violet - Tank autopilot (heat + lights from your enclosure sensors)
//
// Each tank: a sensor (Tools → Enclosure sensors), a heat plug with an
// on-below / off-above range, and an optional light plug on a schedule.
//
// SAFETY FIRST. Violet is a second line of defense, not the thermostat:
//   - keep a real thermostat on every heat mat / lamp
//   - heat goes OFF if the sensor stops answering (3 min), reads
//     something impossible, or the tank gets too hot
//   - when in doubt it turns heat off and tells you, never on
//   - it warns if heat has been on non-stop for hours
// ============================================================
const fs = require('fs');
const { isLanHost } = require('./plugs');

const STALE_MS = 3 * 60000;          // no fresh reading for 3 min -> heat off
const REASSERT_MS = 10 * 60000;      // re-send the wanted state every 10 min (plugs can reboot)
const LONG_ON_MS = 4 * 3600000;      // heat on this long without reaching range -> warn

/** "Impossible" readings for a reptile tank (sensor unplugged, broken, or in the wrong place). */
function impossible(temp, unit) {
  if (temp == null || !Number.isFinite(temp)) return true;
  const c = unit === 'F' ? (temp - 32) * 5 / 9 : temp;
  return c < 0 || c > 60;
}

/** "HH:MM" on/off -> is the light on at this time? Works across midnight. */
function lightWanted(on, off, d = new Date()) {
  const m = (s) => { const x = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return x ? Number(x[1]) * 60 + Number(x[2]) : null; };
  const a = m(on), b = m(off), now = d.getHours() * 60 + d.getMinutes();
  if (a == null || b == null || a === b) return null;
  return a < b ? now >= a && now < b : now >= a || now < b;
}

class TankAutopilot {
  /**
   * opts: file, reading(sensorId) -> {temp, at, error}, unit() -> 'F'|'C',
   *       setPlug(plug, on) -> Promise, notify(title, msg, level), onChange(view), now()
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.now = opts.now || Date.now;
    this.data = { tanks: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { /* first run */ }
    this.live = {};   // id -> { heat, light, heatSince, sent: {heat, light}, why, alerted: {} }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { /* disk */ } }
  start() { clearInterval(this.timer); this.timer = setInterval(() => this.tickAll().catch(() => {}), 60000); setTimeout(() => this.tickAll().catch(() => {}), 15000); }
  stop() { clearInterval(this.timer); }

  upsert(t) {
    const n = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
    const plug = (p) => (p && p.host ? { kind: ['shelly2', 'shelly1', 'tasmota'].includes(p.kind) ? p.kind : 'shelly2', host: String(p.host).trim().slice(0, 80), channel: Math.max(0, Math.min(7, Math.round(Number(p.channel) || 0))) } : null);
    const tank = {
      id: t.id || this.now().toString(36), name: String(t.name || 'Tank').slice(0, 40), sensorId: String(t.sensorId || ''), on: !!t.on,
      heatPlug: plug(t.heatPlug), onBelow: n(t.onBelow), offAbove: n(t.offAbove),
      lightPlug: plug(t.lightPlug), lightOn: /^\d{1,2}:\d{2}$/.test(t.lightOn || '') ? t.lightOn : '', lightOff: /^\d{1,2}:\d{2}$/.test(t.lightOff || '') ? t.lightOff : ''
    };
    for (const [what, pl] of [['heat', tank.heatPlug], ['light', tank.lightPlug]]) if (pl && !isLanHost(pl.host)) throw new Error(`The ${what} plug address "${pl.host}" isn't on your home network (use something like 192.168.1.70 or shelly-heat.local).`);
    if (tank.sensorId && this.hasSensor && !this.hasSensor(tank.sensorId)) throw new Error('That sensor doesn\'t exist any more. Pick one from the list.');
    if (tank.heatPlug && (tank.onBelow == null || tank.offAbove == null)) throw new Error('Set both temperatures for the heat: turn on below, turn off above.');
    if (tank.heatPlug && tank.onBelow >= tank.offAbove) throw new Error('"Turn heat on below" has to be lower than "turn heat off above".');
    if (tank.on && tank.heatPlug && !tank.sensorId) throw new Error('Pick the sensor in this tank first, so Violet knows the temperature.');
    const i = this.data.tanks.findIndex(x => x.id === tank.id);
    if (i >= 0) this.data.tanks[i] = tank; else this.data.tanks.push(tank);
    this.save();
    this.tick(tank).catch(() => {}).then(() => this.change());
    return tank;
  }
  remove(id) { this.data.tanks = this.data.tanks.filter(t => t.id !== id); delete this.live[id]; this.save(); this.change(); }
  change() { if (this.onChange) this.onChange(this.view()); }

  once(L, key, title, msg, level) { if (!L.alerted[key]) { L.alerted[key] = true; this.notify && this.notify(title, msg, level); } }
  clear(L, key) { L.alerted[key] = false; }

  /** Send a plug state if it changed, or every 10 minutes anyway. */
  async drive(tank, L, which, plug, want) {
    if (!plug || want == null) return;
    const last = L.sent[which];
    if (last && last.on === want && this.now() - last.at < REASSERT_MS) return;
    try {
      await this.setPlug(plug, want);
      L.sent[which] = { on: want, at: this.now() };
      L[which] = want;
      this.clear(L, `${which}-plug`);
    } catch (e) {
      L[which] = null;
      this.once(L, `${which}-plug`, `${tank.name}: can't switch the ${which === 'heat' ? 'heat' : 'light'}`, `${e.message} Violet will keep trying. Your thermostat is still in charge of the heat.`, 'alert');
    }
  }

  /** One decision for one tank. */
  async tick(tank) {
    const L = this.live[tank.id] = this.live[tank.id] || { sent: {}, alerted: {}, heat: null, light: null, why: '' };
    if (!tank.on) { L.why = 'Autopilot off'; return; }
    const u = this.unit();

    if (tank.heatPlug) {
      const r = this.reading(tank.sensorId) || {};
      const fresh = r.at && this.now() - r.at < STALE_MS;
      let want = null;
      if (!fresh) {
        want = false;
        L.why = 'Heat off: the sensor isn\'t answering';
        this.once(L, 'stale', `${tank.name}: heat turned OFF`, `The sensor hasn't answered for 3 minutes, so Violet turned the heat off to be safe. Check the sensor's power and Wi-Fi. Your thermostat still protects the tank.`, 'alert');
      } else if (impossible(r.temp, u)) {
        want = false;
        L.why = `Heat off: the sensor reads ${r.temp}°${u}, which can't be right`;
        this.once(L, 'weird', `${tank.name}: heat turned OFF`, `The sensor reads ${r.temp}°${u}, which isn't possible in a tank. Violet turned the heat off. Check the sensor is in the tank and plugged in.`, 'alert');
      } else {
        this.clear(L, 'stale'); this.clear(L, 'weird');
        if (r.temp >= tank.offAbove + 5) {
          want = false;
          L.why = `Heat off: ${r.temp}°${u} is too hot`;
          this.once(L, 'hot', `${tank.name} is too hot: ${r.temp}°${u}`, `That's ${Math.round((r.temp - tank.offAbove) * 10) / 10}° over your limit. Violet turned the heat off. If it keeps climbing, check the thermostat and the room.`, 'alert');
        } else if (r.temp < tank.onBelow) { want = true; L.why = `Heating: ${r.temp}°${u} (on below ${tank.onBelow}°)`; }
        else if (r.temp >= tank.offAbove) { want = false; L.why = `Warm enough: ${r.temp}°${u} (off above ${tank.offAbove}°)`; }
        else { want = L.sent.heat ? L.sent.heat.on : false; L.why = `In range: ${r.temp}°${u}`; } // in between: keep what it was doing
        if (r.temp < tank.offAbove) this.clear(L, 'hot');
      }
      await this.drive(tank, L, 'heat', tank.heatPlug, want);
      // Long heating warning (only while it actually asked for heat)
      if (want === true) {
        L.heatSince = L.heatSince || this.now();
        if (this.now() - L.heatSince >= LONG_ON_MS) this.once(L, 'long', `${tank.name}: heat has been on for 4 hours`, `It's still ${r.temp}°${u} (wants ${tank.onBelow}°+). The heat source may be failing, or the room is cold.`, 'alert');
      } else { L.heatSince = 0; this.clear(L, 'long'); }
    }
    if (tank.lightPlug && tank.lightOn && tank.lightOff) await this.drive(tank, L, 'light', tank.lightPlug, lightWanted(tank.lightOn, tank.lightOff, new Date(this.now())));
  }
  async tickAll() { for (const t of this.data.tanks) await this.tick(t).catch(() => {}); this.change(); }

  /** Turn every heat plug off (used when you pause the autopilot or quit with "safe off"). */
  async allHeatOff() { for (const t of this.data.tanks) if (t.heatPlug) await this.setPlug(t.heatPlug, false).catch(() => {}); }

  view() {
    return { unit: this.unit(), tanks: this.data.tanks.map(t => { const L = this.live[t.id] || {}; return { ...t, heat: L.heat ?? null, light: L.light ?? null, why: L.why || '' }; }) };
  }
  line() {
    const v = this.view();
    if (!v.tanks.length) return '';
    return 'Tank autopilot: ' + v.tanks.map(t => `${t.name} ${t.on ? `${t.why || 'starting'}${t.light != null ? `, light ${t.light ? 'on' : 'off'}` : ''}` : 'off'}`).join('; ') + '.';
  }
}

module.exports = { TankAutopilot, lightWanted, impossible, STALE_MS };
