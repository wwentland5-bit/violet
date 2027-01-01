// ============================================================
// Print log: every print the printer reports, kept on this computer.
// Job name, start/end, how long, how it ended, filament used (AMS slot,
// type, color), plus totals: success rate, hours printed this month.
// Also warns before a print when the active spool looks low.
// ============================================================
const fs = require('fs');

const KEEP = 500;   // most recent prints kept

class PrintLog {
  /** opts: file, notify(title, message, level) */
  constructor(opts) {
    Object.assign(this, opts);
    this.items = [];
    this.current = null;
    try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.items = j.items || []; this.current = j.current || null; } catch { }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify({ items: this.items.slice(-KEEP), current: this.current })); } catch { } }

  /** Called on every printer state change: from → to with the printer's status */
  onTransition(from, to, st) {
    const active = (st.spools || []).find(s => s.active) || null;
    if ((to === 'RUNNING' || to === 'PREPARE') && from !== 'PAUSE') {
      // A new print (PREPARE → RUNNING of the same job is still the same print)
      if (!this.current || this.current.job !== (st.job || 'Untitled') || ['FINISH', 'FAILED', 'IDLE'].includes(from)) {
        this.current = { id: Date.now().toString(36), job: st.job || 'Untitled', printer: st.name, start: Date.now(), layers: st.layers || 0,
          estimateMin: st.minutesLeft || 0, spool: active ? { type: active.type, name: active.name, color: active.color, slot: active.slot, remainStart: active.remain } : null, pauses: 0 };
        this.save();
        if (active && active.remain != null && active.remain <= 15 && this.notify)
          this.notify(`${st.name}: spool running low`, `Slot ${active.slot} (${active.name}) has about ${active.remain}% left and "${this.current.job}" just started. Keep an eye on it.`, 'alert');
      }
      return;
    }
    if (to === 'PAUSE' && this.current) { this.current.pauses++; this.save(); return; }
    if ((to === 'FINISH' || to === 'FAILED' || (to === 'IDLE' && from !== 'FINISH' && from !== 'FAILED')) && this.current) {
      const c = this.current;
      const done = { ...c, end: Date.now(), minutes: Math.round((Date.now() - c.start) / 60000), result: to === 'FINISH' ? 'done' : to === 'FAILED' ? 'failed' : 'stopped',
        percent: to === 'FINISH' ? 100 : st.percent, layer: st.layer, errorCode: st.errorCode || 0 };
      if (c.spool && active && active.slot === c.spool.slot && active.remain != null && c.spool.remainStart != null) done.spool = { ...c.spool, remainEnd: active.remain };
      if (this.causeOf) { const cause = this.causeOf(); if (cause && done.result !== 'done') done.cause = cause; } // what the print watchdog saw
      this.items.push(done);
      this.current = null;
      this.save();
    }
  }
  /** Attach the finish photo to the print that just ended. */
  setPhoto(file) { const last = this.items[this.items.length - 1]; if (last && Date.now() - last.end < 10 * 60000) { last.photo = file; this.save(); } }
    remove(id) { this.items = this.items.filter(i => i.id !== id); this.save(); }

  /** Totals for the screens */
  stats() {
    const now = new Date();
    const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const all = this.items;
    const thisMonth = all.filter(i => i.end >= month);
    const ended = all.filter(i => i.result !== 'stopped');
    const ok = ended.filter(i => i.result === 'done').length;
    return {
      total: all.length,
      successRate: ended.length ? Math.round(100 * ok / ended.length) : null,
      hoursThisMonth: Math.round(thisMonth.reduce((a, i) => a + (i.minutes || 0), 0) / 6) / 10,
      printsThisMonth: thisMonth.length,
      failedThisMonth: thisMonth.filter(i => i.result === 'failed').length,
      byType: Object.entries(all.reduce((m, i) => { const t = i.spool ? i.spool.type : 'Unknown'; m[t] = (m[t] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1])
    };
  }
  recent(n = 20) { return this.items.slice(-n).reverse(); }
  /** Prints that ended since a time (for the morning brief) */
  since(t) { return this.items.filter(i => i.end >= t); }
  /** Spreadsheet export */
  csv() {
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['Job', 'Printer', 'Started', 'Ended', 'Minutes', 'Result', 'Percent', 'Filament', 'Color', 'Slot'].map(q).join(',')];
    for (const i of this.items) rows.push([i.job, i.printer, new Date(i.start).toLocaleString(), new Date(i.end).toLocaleString(), i.minutes, i.result, i.percent,
      i.spool ? i.spool.name : '', i.spool ? i.spool.color : '', i.spool ? i.spool.slot : ''].map(q).join(','));
    return rows.join('\r\n');
  }
}

module.exports = { PrintLog };
