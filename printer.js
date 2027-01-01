// ============================================================
// Bambu Lab printer monitor (P1S, P1P, A1, X1 - local network)
//
// The printer reports its status over MQTT (port 8883, TLS, user "bblp",
// password = the printer's Access Code). Newer firmware only allows this in
// LAN Only Mode with Developer Mode on (printer screen → Settings → WLAN).
//
// Violet only LISTENS (status), and asks for one full status report ("pushall")
// when it connects. It never sends print commands.
//
// A tiny MQTT 3.1.1 client is built in (connect / subscribe / publish / ping),
// so there's nothing extra to install.
// ============================================================
const tls = require('tls');
const { EventEmitter } = require('events');

// ---------- minimal MQTT 3.1.1 ----------
function varint(n) { const out = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; out.push(b); } while (n > 0); return Buffer.from(out); }
function str(s) { const b = Buffer.from(String(s), 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); }
function packet(type, body) { return Buffer.concat([Buffer.from([type]), varint(body.length), body]); }
function connectPacket(clientId, user, pass, keepalive = 60) {
  const vh = Buffer.concat([str('MQTT'), Buffer.from([4, 0xC2]), Buffer.from([keepalive >> 8, keepalive & 255])]);
  return packet(0x10, Buffer.concat([vh, str(clientId), str(user), str(pass)]));
}
function subscribePacket(id, topic) { return packet(0x82, Buffer.concat([Buffer.from([id >> 8, id & 255]), str(topic), Buffer.from([0])])); }
function publishPacket(topic, payload) { return packet(0x30, Buffer.concat([str(topic), Buffer.from(payload)])); }
/** Pull complete packets out of the stream buffer */
function readPackets(buf) {
  const out = []; let i = 0;
  while (buf.length - i >= 2) {
    let mult = 1, len = 0, j = i + 1, b;
    do { if (j >= buf.length) return { packets: out, rest: buf.subarray(i) }; b = buf[j++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
    if (buf.length < j + len) break;
    out.push({ type: buf[i] >> 4, flags: buf[i] & 15, body: buf.subarray(j, j + len) });
    i = j + len;
  }
  return { packets: out, rest: buf.subarray(i) };
}

/** Merge a partial AMS report into what we have (units and trays matched by id) */
function mergeAms(old, upd) {
  const out = { ...(old || {}), ...upd };
  if (Array.isArray(upd.ams)) {
    const units = new Map(((old && old.ams) || []).map(u => [String(u.id), u]));
    for (const u of upd.ams) {
      const prev = units.get(String(u.id)) || {};
      const trays = new Map((prev.tray || []).map(t => [String(t.id), t]));
      for (const t of (u.tray || [])) trays.set(String(t.id), { ...(trays.get(String(t.id)) || {}), ...t });
      units.set(String(u.id), { ...prev, ...u, tray: [...trays.values()] });
    }
    out.ams = [...units.values()];
  }
  return out;
}
const color = (c) => (c && /^[0-9a-f]{6}/i.test(c)) ? '#' + c.slice(0, 6) : '';
/** Spools: AMS slots (with % left when the printer knows it) + the external spool */
function spools(state) {
  const out = [];
  const a = state.ams || {};
  const now = a.tray_now != null ? String(a.tray_now) : '';
  for (const u of (a.ams || [])) for (const t of (u.tray || [])) {
    if (!t.tray_type) continue;
    const slot = Number(u.id) * 4 + Number(t.id);
    out.push({ slot: slot + 1, unit: Number(u.id) + 1, type: t.tray_type, name: t.tray_sub_brands || t.tray_type, color: color(t.tray_color),
      remain: Number(t.remain) > 0 ? Number(t.remain) : null, active: now === String(slot) });
  }
  const v = state.vt_tray;
  if (v && v.tray_type) out.push({ slot: 'ext', unit: 0, type: v.tray_type, name: v.tray_sub_brands || v.tray_type, color: color(v.tray_color), remain: Number(v.remain) > 0 ? Number(v.remain) : null, active: now === '254' || !(a.ams || []).length });
  return out;
}

const STATE_WORDS = { IDLE: 'Idle', PREPARE: 'Getting ready', RUNNING: 'Printing', PAUSE: 'Paused', FINISH: 'Finished', FAILED: 'Failed', SLICING: 'Slicing' };

class BambuPrinter extends EventEmitter {
  /** opts: {host, serial, code, name} */
  constructor(opts) {
    super();
    Object.assign(this, opts);
    this.state = {};          // merged "print" report
    this.connected = false;
    this.error = '';
    this.buf = Buffer.alloc(0);
    this.lastSeen = 0;
  }
  start() {
    this.stopped = false;
    this.connect();
  }
  stop() {
    this.stopped = true;
    clearInterval(this.ping); clearInterval(this.refresh); clearTimeout(this.retry);
    if (this.sock) { try { this.sock.destroy(); } catch { } }
    this.connected = false;
  }
  connect() {
    if (this.stopped) return;
    this.buf = Buffer.alloc(0);
    // The printer uses its own self-signed certificate, so it can't be verified the usual way.
    // That's OK on your home network; the Access Code still protects the connection.
    const sock = tls.connect({ host: this.host, port: 8883, rejectUnauthorized: false, timeout: 10000 });
    this.sock = sock;
    sock.on('secureConnect', () => sock.write(connectPacket('violet_' + Math.random().toString(16).slice(2, 10), 'bblp', this.code)));
    sock.on('data', (d) => this.onData(d));
    sock.on('timeout', () => sock.destroy(new Error('The printer didn\'t answer (is the IP right and the printer on?)')));
    sock.on('error', (e) => { this.error = this.explain(e); });
    sock.on('close', () => {
      const was = this.connected;
      this.connected = false; clearInterval(this.ping); clearInterval(this.refresh);
      if (was) this.emit('change', this.status());
      if (!this.stopped) this.retry = setTimeout(() => this.connect(), was ? 5000 : 30000);
    });
  }
  explain(e) {
    const m = String(e && e.message || e);
    if (/ECONNREFUSED/.test(m)) return 'The printer refused the connection. Turn on LAN Only Mode and Developer Mode on the printer (Settings → WLAN).';
    if (/EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|didn't answer/.test(m)) return 'Can\'t reach the printer. Check its IP address (printer screen → Settings → WLAN) and that this computer is on the same network.';
    return m;
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    const { packets, rest } = readPackets(this.buf);
    this.buf = Buffer.from(rest);
    for (const p of packets) {
      if (p.type === 2) {   // CONNACK
        const rc = p.body[1];
        if (rc !== 0) { this.error = rc === 4 || rc === 5 ? 'The printer rejected the Access Code. Check it on the printer screen (Settings → WLAN).' : `The printer said no (code ${rc}).`; this.sock.destroy(); return; }
        this.connected = true; this.error = '';
        this.sock.write(subscribePacket(1, `device/${this.serial}/report`));
        this.pushall();
        this.ping = setInterval(() => { try { this.sock.write(Buffer.from([0xC0, 0])); } catch { } }, 30000);
        this.refresh = setInterval(() => this.pushall(), 5 * 60000);   // full report now and then (P1 series sends only changes)
        this.emit('change', this.status());
      } else if (p.type === 3) {   // PUBLISH (QoS 0)
        const tl = p.body.readUInt16BE(0);
        const qos = (p.flags >> 1) & 3;
        const payload = p.body.subarray(2 + tl + (qos ? 2 : 0)).toString('utf8');
        try { this.onReport(JSON.parse(payload)); } catch { /* not JSON */ }
      }
    }
  }
  /** pause | resume | stop. Only the print watchdog and your own buttons use this. */
  command(cmd) {
    if (!['pause', 'resume', 'stop'].includes(cmd)) throw new Error('Unknown printer command.');
    if (!this.connected) throw new Error('The printer isn\'t connected.');
    this.sock.write(publishPacket(`device/${this.serial}/request`, JSON.stringify({ print: { sequence_id: String(Date.now() % 100000), command: cmd, param: '' } })));
    return true;
  }
  pushall() {
    if (!this.connected) return;
    this.sock.write(publishPacket(`device/${this.serial}/request`, JSON.stringify({ pushing: { sequence_id: String(Date.now() % 100000), command: 'pushall' } })));
  }
  onReport(msg) {
    if (!msg || !msg.print) return;
    const before = this.state.gcode_state;
    const { ams, vt_tray, ...rest } = msg.print;
    Object.assign(this.state, rest);
    if (ams) this.state.ams = mergeAms(this.state.ams, ams);         // P1 series sends only what changed
    if (vt_tray) this.state.vt_tray = { ...(this.state.vt_tray || {}), ...vt_tray };
    this.lastSeen = Date.now();
    const now = this.state.gcode_state;
    if (before && now && before !== now) this.emit('transition', { from: before, to: now, status: this.status() });
    if (msg.print.print_error && msg.print.print_error !== this.lastError) { this.lastError = msg.print.print_error; if (msg.print.print_error) this.emit('problem', this.status()); }
    this.emit('change', this.status());
  }
  status() {
    const s = this.state;
    const percent = Number(s.mc_percent ?? 0), left = Number(s.mc_remaining_time ?? 0);
    return {
      name: this.name || 'Printer', connected: this.connected, error: this.error,
      state: s.gcode_state || '', stateText: STATE_WORDS[s.gcode_state] || (s.gcode_state ? s.gcode_state : this.connected ? 'Connected' : 'Offline'),
      printing: ['RUNNING', 'PREPARE', 'PAUSE'].includes(s.gcode_state),
      job: String(s.subtask_name || s.gcode_file || '').replace(/\.(gcode|3mf)$/i, ''),
      percent, minutesLeft: left,
      finishAt: left > 0 ? Date.now() + left * 60000 : 0,
      layer: Number(s.layer_num ?? 0), layers: Number(s.total_layer_num ?? 0),
      nozzle: s.nozzle_temper != null ? Math.round(s.nozzle_temper) : null, nozzleTarget: s.nozzle_target_temper != null ? Math.round(s.nozzle_target_temper) : null,
      bed: s.bed_temper != null ? Math.round(s.bed_temper) : null, bedTarget: s.bed_target_temper != null ? Math.round(s.bed_target_temper) : null,
      errorCode: s.print_error || 0, lastSeen: this.lastSeen,
      spools: spools(s)
    };
  }
}

/** One line for Violet's instructions ("how's my print?") */
function summary(st) {
  if (!st) return '';
  if (!st.connected) return `3D printer (${st.name}): not connected${st.error ? ' (' + st.error + ')' : ''}.`;
  if (st.printing) return `3D printer (${st.name}): ${st.stateText} "${st.job}" ${st.percent}%, layer ${st.layer}/${st.layers}, about ${st.minutesLeft} min left (done around ${new Date(st.finishAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}). Nozzle ${st.nozzle}°C, bed ${st.bed}°C.`;
  return `3D printer (${st.name}): ${st.stateText}${st.job ? ` (last job "${st.job}")` : ''}.`;
}

module.exports = { BambuPrinter, summary, mergeAms, spools, readPackets, connectPacket, subscribePacket, publishPacket };
