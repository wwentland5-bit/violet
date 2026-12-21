// ============================================================
// Buy & sell helper
//  Deals: watch a part (like "32GB DDR5 6000") with a target price.
//  Every few hours Violet searches the web (eBay, Craigslist, OfferUp,
//  Best Buy open-box, Amazon Renewed, and more) and alerts you when a
//  listing at or under your price shows up. It only alerts; it never buys.
//  Sell: point the phone camera at something → "Sell it" → Violet looks
//  up what it actually sells for and writes the listing (see SELL_PROMPT).
// ============================================================
const fs = require('fs');

const SELL_PROMPT =
  'SELL MODE: the user wants to sell the item in the photo. 1) Identify it as exactly as you can (brand, model, size/specs, visible condition, accessories). ' +
  '2) Use web search to find what it has RECENTLY SOLD for used (eBay sold listings, Facebook/OfferUp/Swappa when visible), not asking prices; give a realistic price range and a suggested list price, and say what the price is based on. ' +
  '3) Write a ready-to-paste listing: a title (under 80 characters, with the key specs) and a description (condition honestly, what\'s included, pickup/shipping line). ' +
  '4) One line of tips: best place to sell this kind of item, and a scam warning for local sales (no Zelle-only or "I\'ll send a mover", meet in a public place). ' +
  'If the photo isn\'t clear enough to identify it, say what to photograph (model sticker, ports, serial label).';

class Deals {
  /** opts: file, getSettings(), search(prompt) → Promise<string> (AI with web search), notify(title, msg, level, url), onChange */
  constructor(opts) {
    Object.assign(this, opts);
    this.data = { watches: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch { } }
  start() { this.timer = setInterval(() => this.tick(), 15 * 60000); setTimeout(() => this.tick(), 120000); }
  stop() { clearInterval(this.timer); }
  change() { if (this.onChange) this.onChange(this.view()); }

  add({ query, target, condition, everyHours, local }) {
    query = String(query || '').trim().slice(0, 120);
    const t = Number(String(target).replace(/[^\d.]/g, ''));
    if (!query) throw new Error('What should Violet look for?');
    if (!(t > 0)) throw new Error('Set the most you\'d pay, like 90.');
    const w = { id: Date.now().toString(36), query, target: Math.round(t * 100) / 100, condition: ['used', 'new', 'any'].includes(condition) ? condition : 'any',
      everyHours: Math.min(48, Math.max(2, Number(everyHours) || 6)), local: local !== false, lastRun: 0, lastError: '', found: [], best: null, on: true };
    this.data.watches.push(w); this.save(); this.change();
    setTimeout(() => this.run(w.id).catch(() => { }), 1000);
    return w;
  }
  update(id, patch) { const w = this.get(id); for (const k of ['on', 'target', 'everyHours']) if (k in patch) w[k] = k === 'on' ? !!patch[k] : Number(patch[k]) || w[k]; this.save(); this.change(); return w; }
  remove(id) { this.data.watches = this.data.watches.filter(w => w.id !== id); this.save(); this.change(); }
  get(id) { const w = this.data.watches.find(x => x.id === id); if (!w) throw new Error('No such watch.'); return w; }
  tick() { for (const w of this.data.watches) if (w.on && !w.running && Date.now() - w.lastRun > w.everyHours * 3600000) { this.run(w.id).catch(() => { }); break; } }   // one at a time

  prompt(w) {
    const where = this.getSettings().dealLocation || this.getSettings().weatherCity || '';
    return `Find listings for sale RIGHT NOW for: "${w.query}". Condition: ${w.condition === 'any' ? 'new, open-box, refurbished or used' : w.condition}. ` +
      `The user's max price is $${w.target}. Search several places: eBay (Buy It Now and auctions ending soon), Amazon Renewed / Warehouse, Best Buy open-box, Newegg, ` +
      (w.local && where ? `and local listings near ${where} (Craigslist, OfferUp, Facebook Marketplace if visible). ` : 'and other big shops. ') +
      'Open the pages to check real prices. Only include listings you actually saw, matching the item (right model/specs, not parts-only or "for repair" unless asked). ' +
      'Reply with ONLY a JSON array, no other text: [{"title":"…","price":123.45,"shipping":0,"url":"https://…","source":"eBay","condition":"used","location":"…"}] with up to 8 of the cheapest matches (price = item price in USD, shipping = shipping cost or 0/null). If nothing matches, reply [].';
  }
  async run(id) {
    const w = this.get(id);
    if (w.running) return w;
    w.running = true; this.change();
    try {
      const text = await this.search(this.prompt(w));
      const m = /\[[\s\S]*\]/.exec(text || '');
      if (!m) throw new Error('The search came back without listings.');
      let list = JSON.parse(m[0]);
      list = list.filter(l => l && l.title && Number(l.price) > 0 && /^https?:\/\//.test(l.url || '')).map(l => ({ title: String(l.title).slice(0, 140), price: Number(l.price), shipping: Number(l.shipping) || 0, url: String(l.url), source: String(l.source || '').slice(0, 30), condition: String(l.condition || '').slice(0, 20), location: String(l.location || '').slice(0, 40) }));
      list.sort((a, b) => (a.price + a.shipping) - (b.price + b.shipping));
      const known = new Set(w.found.map(f => f.url));
      const fresh = list.filter(l => !known.has(l.url));
      const now = Date.now();
      w.found = [...fresh.map(l => ({ ...l, seen: now })), ...w.found].slice(0, 40);
      w.best = list[0] || w.best;
      w.lastRun = now; w.lastError = '';
      const hits = fresh.filter(l => l.price + l.shipping <= w.target);
      if (hits.length && this.notify) this.notify(`Deal: ${w.query}`, `${hits.length} under $${w.target}. Best: $${(hits[0].price + hits[0].shipping).toFixed(2)} at ${hits[0].source || 'a shop'}: ${hits[0].title}`, 'alert', hits[0].url);
      return w;
    } catch (e) { w.lastError = e.message; w.lastRun = Date.now(); throw e; }
    finally { w.running = false; this.save(); this.change(); }
  }
  view() { return { watches: this.data.watches.map(w => ({ ...w, under: w.found.filter(f => f.price + f.shipping <= w.target).length })) }; }
  line() { const v = this.view().watches.filter(w => w.on); return v.length ? 'Deal watches: ' + v.map(w => `${w.query} (max $${w.target}${w.best ? `, best seen $${(w.best.price + w.best.shipping).toFixed(0)}` : ''})`).join('; ') + '.' : ''; }
}

module.exports = { Deals, SELL_PROMPT };
