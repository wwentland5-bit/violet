// ============================================================
// Home & away: Violet notices when your phone joins or leaves your
// home Wi-Fi and runs what you picked.
//   Arrive: welcome brief, wake computers, start game servers, run routines
//   Leave:  stop empty game servers, run routines, "away mode" (alerts
//           like a failed print or a new device go to your phone as urgent)
//
// How it knows: every minute it pokes your phone's last address on the
// home network and checks whether it answered (ARP). Phones nap their
// Wi-Fi, so "away" only counts after 15 minutes without a sign of it;
// any request from the Violet phone app over home Wi-Fi also counts as home.
// ============================================================
const dgram = require('dgram');
const fs = require('fs');
const { readNeighbors, normMac } = require('./netwatch');

const AWAY_AFTER = 15 * 60000;

class Presence {
  /** opts: file, getSettings(), net (NetWatch), actions: {brief, wake(host), startGame(id), stopGame(id), games(), routine(id)}, notify, onChange */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { state: 'unknown', since: 0, lastSeen: 0, lastIp: '', log: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ ...this.data, log: this.data.log.slice(-60) })); } catch { } }
  cfg() {
    const p = this.getSettings().presence || {};
    return { on: !!p.on, phones: (p.phones || []).map(normMac), arrive: p.arrive || {}, leave: p.leave || {} };
  }
  start() { this.timer = setInterval(() => this.tick().catch(() => { }), 60000); setTimeout(() => this.tick().catch(() => { }), 20000); }
  stop() { clearInterval(this.timer); }

  /** The phone app talked to the computer from the home network: that's "home" for sure */
  seenApp(ip) {
    const c = this.cfg(); if (!c.on || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(ip || '').replace(/^::ffff:/, ''))) return;
    this.mark(true, 'phone app');
  }
  async tick() {
    const c = this.cfg(); if (!c.on || !c.phones.length) return;
    const devs = this.net.data.devices;
    // Poke the phone's last known address so it shows up in the ARP table if it's here
    const ips = c.phones.map(m => devs[m] && devs[m].ip).filter(Boolean);
    if (ips.length) {
      const s = dgram.createSocket('udp4');
      await new Promise(r => s.bind(0, r));
      for (const ip of ips) for (let i = 0; i < 3; i++) s.send(Buffer.alloc(1), 9, ip, () => { });
      await new Promise(r => setTimeout(r, 2500)); s.close();
    }
    const here = (await readNeighbors()).filter(n => c.phones.includes(n.mac));
    if (here.length) { for (const n of here) if (devs[n.mac]) { devs[n.mac].ip = n.ip; devs[n.mac].lastSeen = Date.now(); } this.mark(true, 'Wi-Fi'); }
    else if (this.data.state === 'home' && Date.now() - this.data.lastSeen > AWAY_AFTER) await this.transition('away');
    else if (this.data.state === 'unknown' && Date.now() - this.data.lastSeen > AWAY_AFTER) { this.data.state = 'away'; this.data.since = Date.now(); this.save(); }
  }
  mark(home, how) {
    this.data.lastSeen = Date.now();
    if (home && this.data.state !== 'home') this.transition('home', how).catch(() => { });
    else this.save();
  }
  async transition(state, how = '') {
    const prev = this.data.state;
    this.data.state = state; this.data.since = Date.now(); this.save();
    if (prev === 'unknown') { if (this.onChange) this.onChange(); return; }     // first reading after start: don't fire actions
    const c = this.cfg(), a = state === 'home' ? c.arrive : c.leave, done = [];
    const step = async (label, fn) => { try { await fn(); done.push(label); } catch (e) { done.push(`${label} (failed: ${e.message})`); } };
    if (state === 'home') {
      for (const h of a.wake || []) await step(`woke ${h}`, () => this.actions.wake(h));
      for (const id of a.games || []) await step('started a game server', () => this.actions.startGame(id));
      for (const id of a.routines || []) await step('ran a routine', () => this.actions.routine(id));
      if (a.brief !== false) { const b = await this.actions.brief().catch(() => null); if (b && this.notify) this.notify('Welcome home', b.sections.slice(0, 4).map(s => `${s.icon} ${s.text}`).join('\n') || 'All quiet.', 'info'); }
    } else {
      if (a.stopGames) for (const g of this.actions.games()) if (g.running && g.managed && !g.online) await step(`stopped ${g.name} (nobody on)`, () => this.actions.stopGame(g.id));
      for (const id of a.routines || []) await step('ran a routine', () => this.actions.routine(id));
    }
    this.data.log.push({ at: Date.now(), state, how, done }); this.save();
    if (this.onChange) this.onChange();
  }
  /** Away mode makes alerts urgent on the phone */
  away() { const c = this.cfg(); return c.on && c.leave.awayMode !== false && this.data.state === 'away'; }
  view() { const c = this.cfg(); return { ...c, state: this.data.state, since: this.data.since, lastSeen: this.data.lastSeen, log: this.data.log.slice(-15).reverse() }; }
}

module.exports = { Presence };
