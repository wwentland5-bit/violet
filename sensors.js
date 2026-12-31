// ============================================================
// Sensor hub: temperature/humidity sensors (ESP32 + DHT22/SHT31/BME280)
// in your enclosures, read by Violet over your home Wi-Fi.
//
// Violet ASKS each sensor (every minute) instead of the sensor sending to
// Violet, so nothing on this computer has to be opened to the network.
// Works with Violet's own ESP32 sketch (firmware/violet-sensor) and also
// reads ESPHome (web_server) and Tasmota sensors, or any URL that returns
// JSON with a temperature/humidity number.
//
// Alerts (computer + phone): too hot / too cold / humidity out of range for
// 10 minutes, or the sensor stops answering for 15 minutes (power out,
// heat lamp on the same plug, Wi-Fi down). You set the ranges.
// ============================================================
const fs = require('fs');

const HIST_KEEP = 7 * 24 * 12;   // 7 days at one point per 5 minutes

/** Find numbers in whatever JSON the sensor sends */
function readReading(j) {
  if (!j || typeof j !== 'object') return null;
  // Tasmota: {StatusSNS: {DHT22: {Temperature, Humidity}, TempUnit: "C"}}
  const sns = j.StatusSNS || j.StatusSns;
  if (sns) { for (const v of Object.values(sns)) if (v && typeof v === 'object' && (v.Temperature != null || v.Humidity != null)) return { temp: num(v.Temperature), hum: num(v.Humidity), unit: sns.TempUnit === 'F' ? 'F' : 'C' }; }
  // ESPHome /sensor/<id>: {id, value, state}
  if (j.id && j.value != null && /sensor-/.test(j.id)) return /hum/i.test(j.id) ? { hum: num(j.value) } : { temp: num(j.value), unit: /°F/.test(j.state || '') ? 'F' : 'C' };
  // Violet sketch / generic
  const pick = (keys) => { for (const k of keys) for (const [kk, v] of Object.entries(j)) if (kk.toLowerCase() === k && v != null && isFinite(Number(v))) return Number(v); return null; };
  const tF = pick(['temp_f', 'temperature_f', 'tempf']), tC = pick(['temp_c', 'temperature_c', 'tempc', 'temperature', 'temp', 't']);
  const hum = pick(['humidity', 'hum', 'rh', 'h']);
  if (tF == null && tC == null && hum == null) return null;
  return { temp: tF != null ? tF : tC, unit: tF != null ? 'F' : (String(j.unit || j.units || 'C').toUpperCase().startsWith('F') ? 'F' : 'C'), hum, name: j.name || j.sensor || '' };
}
const num = (v) => (v == null || !isFinite(Number(v)) ? null : Number(v));
const toUnit = (t, from, to) => (t == null ? null : from === to ? t : to === 'F' ? t * 9 / 5 + 32 : (t - 32) * 5 / 9);

class Sensors {
  /** opts: file, getSettings(), notify(title, msg, level), onChange(view), fetchImpl */
  constructor(opts) {
    Object.assign(this, opts);
    this.fetch = opts.fetchImpl || fetch;
    this.data = { sensors: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
    this.live = {};       // id → {temp, hum, at, error, outSince, alerted}
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  unit() { return this.getSettings().tempUnit === 'C' ? 'C' : 'F'; }
  start() { this.timer = setInterval(() => this.pollAll(), 60000); setTimeout(() => this.pollAll(), 8000); }
  stop() { clearInterval(this.timer); }
  change() { if (this.onChange) this.onChange(this.view()); }

  upsert(c) {
    let url = String(c.url || '').trim();
    if (!url) throw new Error('Add the sensor\'s address, like 192.168.1.60 or violet-sensor.local');
    if (!/^https?:\/\//.test(url)) url = 'http://' + url;
    if (/^http:\/\/[^/]+\/?$/.test(url)) url = url.replace(/\/?$/, '/data');      // Violet sketch default
    const n = (v) => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));
    const s = { id: c.id || Date.now().toString(36), name: String(c.name || 'Enclosure').slice(0, 40), url, minT: n(c.minT), maxT: n(c.maxT), minH: n(c.minH), maxH: n(c.maxH), offlineMin: Math.max(5, Number(c.offlineMin) || 15), hist: [] };
    const i = this.data.sensors.findIndex(x => x.id === s.id);
    if (i >= 0) { s.hist = this.data.sensors[i].hist || []; this.data.sensors[i] = s; } else this.data.sensors.push(s);
    this.save(); this.poll(s).then(() => this.change());
    return s;
  }
  remove(id) { this.data.sensors = this.data.sensors.filter(s => s.id !== id); delete this.live[id]; this.save(); this.change(); }

  async poll(s) {
    const L = this.live[s.id] = this.live[s.id] || { alerted: {} };
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
      const res = await this.fetch(s.url, { signal: ctl.signal, headers: { Accept: 'application/json' } }).finally(() => clearTimeout(t));
      if (!res.ok) throw new Error(`answered ${res.status}`);
      const r = readReading(await res.json());
      if (!r) throw new Error('no temperature or humidity in its answer');
      const u = this.unit();
      L.temp = r.temp != null ? Math.round(toUnit(r.temp, r.unit || 'C', u) * 10) / 10 : null;
      L.hum = r.hum != null ? Math.round(r.hum) : null;
      L.at = Date.now(); L.error = '';
      if (L.alerted.offline) { L.alerted.offline = false; this.alert(s, 'back', `${s.name} sensor is answering again.`, 'info'); }
      // Keep a point every 5 minutes for the graph
      const last = s.hist[s.hist.length - 1];
      if (!last || Date.now() - last.t >= 5 * 60000) { s.hist.push({ t: Date.now(), c: L.temp != null ? Math.round(toUnit(L.temp, u, 'C') * 10) / 10 : null, h: L.hum }); s.hist = s.hist.slice(-HIST_KEEP); this.save(); }
      this.checkRange(s, L);
    } catch (e) {
      L.error = e.name === 'AbortError' ? 'not answering' : e.message;
      const lastOk = L.at || 0;
      const since = lastOk || L.firstFail || (L.firstFail = Date.now());
      if (Date.now() - since >= s.offlineMin * 60000 && !L.alerted.offline) { L.alerted.offline = true; this.alert(s, 'offline', `${s.name}: the sensor hasn't answered for ${s.offlineMin} minutes. Check power and Wi-Fi (and the heat source on the same outlet).`, 'alert'); }
    }
  }
  /** Out of range for 10 minutes → one alert, and one "back to normal" */
  checkRange(s, L) {
    const u = this.unit();
    const probs = [];
    if (L.temp != null && s.minT != null && L.temp < s.minT) probs.push(`too cold: ${L.temp}°${u} (min ${s.minT}°)`);
    if (L.temp != null && s.maxT != null && L.temp > s.maxT) probs.push(`too hot: ${L.temp}°${u} (max ${s.maxT}°)`);
    if (L.hum != null && s.minH != null && L.hum < s.minH) probs.push(`humidity low: ${L.hum}% (min ${s.minH}%)`);
    if (L.hum != null && s.maxH != null && L.hum > s.maxH) probs.push(`humidity high: ${L.hum}% (max ${s.maxH}%)`);
    if (probs.length) {
      L.outSince = L.outSince || Date.now();
      if (Date.now() - L.outSince >= 10 * 60000 && !L.alerted.range) { L.alerted.range = true; this.alert(s, 'range', `${s.name} is ${probs.join(', ')} for 10+ minutes.`, 'alert'); }
    } else {
      if (L.alerted.range) this.alert(s, 'ok', `${s.name} is back in range (${L.temp != null ? L.temp + '°' + u : ''}${L.hum != null ? ', ' + L.hum + '%' : ''}).`, 'info');
      L.outSince = 0; L.alerted.range = false;
    }
    L.problems = probs;
  }
  alert(s, kind, msg, level) { if (this.notify) this.notify(kind === 'ok' || kind === 'back' ? `${s.name}: OK` : `${s.name} needs a look`, msg, level); }
  async pollAll() { await Promise.all(this.data.sensors.map(s => this.poll(s))); this.change(); }
  async test(url) {
    const s = { id: '_test', name: 'Test', url: /^https?:/.test(url) ? url : 'http://' + url, hist: [], offlineMin: 999 };
    if (/^http:\/\/[^/]+\/?$/.test(s.url)) s.url = s.url.replace(/\/?$/, '/data');
    await this.poll(s); const L = this.live._test; delete this.live._test;
    return L.error ? { ok: false, error: L.error, url: s.url } : { ok: true, temp: L.temp, hum: L.hum, unit: this.unit(), url: s.url };
  }
  view() {
    const u = this.unit();
    return { unit: u, sensors: this.data.sensors.map(s => { const L = this.live[s.id] || {}; return { ...s, hist: s.hist.slice(-288).map(p => ({ t: p.t, temp: p.c != null ? Math.round(toUnit(p.c, 'C', u) * 10) / 10 : null, hum: p.h })), temp: L.temp ?? null, hum: L.hum ?? null, at: L.at || 0, error: L.error || '', problems: L.problems || [] }; }) };
  }
  line() {
    const v = this.view(); if (!v.sensors.length) return '';
    return 'Enclosure sensors: ' + v.sensors.map(s => s.error && !s.at ? `${s.name} not answering` : `${s.name} ${s.temp != null ? s.temp + '°' + v.unit : ''}${s.hum != null ? ' ' + s.hum + '%' : ''}${s.problems.length ? ' (' + s.problems.join('; ') + ')' : ''}`).join(', ') + '.';
  }
}

module.exports = { Sensors, readReading, toUnit };
