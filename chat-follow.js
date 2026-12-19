// Chat follows your phone between computers.
//
// When your phone opens Violet on computer B, the app tells B which other computers it uses.
// B asks each of them (over your own Tailscale account only — see remote.js /api/chat/export)
// for the phone's Violet chat and merges it in: no duplicates, newest last, and nothing from
// before you pressed "New chat" on B. The AI on B gets the recent part once as context.

const MAX = 60;

function clean(m, from) {
  return { role: m.role === 'user' ? 'user' : 'assistant', text: String(m.text).slice(0, 8000), at: Number(m.at) || 0, ...(from ? { from } : {}) };
}
const key = (m) => `${m.role}|${m.at}|${String(m.text).slice(0, 200)}`;

/** What this computer hands to my other computers. */
function exportChat(chat, name) {
  return { name, clearedAt: chat.clearedAt || 0, messages: (chat.messages || []).filter(m => m && m.text).map(m => clean(m)) };
}

/**
 * Copy the phone chat from other computers into `chat` (changed in place).
 * opts.self: this computer's Tailscale name (skipped); opts.call(host, path) → JSON.
 */
async function importChats(chat, hosts, opts) {
  const self = String(opts.self || '').toLowerCase();
  const list = [...new Set((hosts || []).map(h => String(h || '').toLowerCase().trim()))]
    .filter(h => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(h) && h !== self).slice(0, 6);
  const have = new Set((chat.messages || []).map(key));
  const from = [], failed = [];
  let incoming = [];
  await Promise.all(list.map(async (host) => {
    try {
      const r = await opts.call(host, '/api/chat/export');
      const name = String((r && r.name) || host.split('.')[0]).slice(0, 60);
      const fresh = (Array.isArray(r && r.messages) ? r.messages : [])
        .filter(m => m && m.text && (Number(m.at) || 0) > (chat.clearedAt || 0))   // "New chat" here: don't bring the old one back
        .map(m => clean(m, name))
        .filter(m => !have.has(key(m)));
      fresh.forEach(m => have.add(key(m)));
      if (fresh.length) from.push({ name, count: fresh.length });
      incoming = incoming.concat(fresh);
    } catch (e) { failed.push({ host, error: e.message }); }
  }));
  if (incoming.length) {
    chat.messages = [...(chat.messages || []), ...incoming].sort((a, b) => (a.at || 0) - (b.at || 0)).slice(-MAX);
    chat.contextPending = Math.max(chat.contextPending || 0, ...incoming.map(m => m.at || 0));
  }
  return { ok: true, added: incoming.length, from, failed, history: (chat.messages || []).slice(-30) };
}

/** Text for the AI: the recent part of the chat it hasn't seen yet (or ''). */
function earlierContext(chat) {
  if (!chat.contextPending) return '';
  const recent = (chat.messages || []).filter(m => m.at <= chat.contextPending).slice(-16);
  if (!recent.length) return '';
  return '\n\n<earlier_chat note="The user talked with you (Violet) on another of their computers. Continue naturally from it.">\n' +
    recent.map(m => `${m.role === 'user' ? 'User' : 'Violet'}: ${String(m.text).slice(0, 600)}`).join('\n') + '\n</earlier_chat>';
}

module.exports = { exportChat, importChats, earlierContext };
