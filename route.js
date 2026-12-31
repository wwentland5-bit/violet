// ============================================================
// Smart brain switching ("Auto"): pick Claude or the local model per message.
//   Quick everyday things → local (free, fast, saves your Pro plan)
//   Hard things (code, projects, research, long or deep questions) → Claude
// No extra AI call: a quick rule check on the message itself.
// ============================================================

const HARD = [
  /```|<\/?[a-z]+[^>]*>[\s\S]*<\/[a-z]+>/i,                                                     // code blocks / markup
  /\b(code|coding|function|class|method|variable|bug|stack ?trace|exception|traceback|refactor|compile|compiler|build (fails?|error)|repo|commit|pull request|merge|git\b|npm|pip|electron|javascript|typescript|python|swift|kotlin|c\+\+|rust lang|regex|sql|api\b|endpoint|json|yaml|debug|implement|algorithm)\b/i,
  /\b(fix|write|make|build|create|update|change|add)\b.{0,40}\b(app|program|script|feature|website|page|plugin|mod|bot|code|function|update)\b/i,
  /\b(research|compare|comparison|in[- ]depth|detailed|thorough|analy[sz]e|analysis|plan out|business plan|essay|report on|pros and cons|step[- ]by[- ]step guide|explain .{0,30}\bin detail)\b/i,
  /\b(my project|the project|this project|violet code|codebase|whole folder|all (the )?files)\b/i,
];
const EASY = [
  /^\s*(hi|hey|hello|yo|thanks|thank you|ok(ay)?|cool|nice|good (morning|night|evening)|gm|gn)\b/i,
  /\b(remind me|reminder|timer|alarm|set a|what time|what'?s the time|date today|weather|forecast|temperature outside)\b/i,
  /\b(brief me|weekly recap|how was my week|good morning)\b/i,
  /\b(i fed|fed (him|her|it|kiwi)|shed|weighs?|log (that|it)|add (it|that) to)\b/i,
  /\b(convert|how many (cups|grams|ounces|feet|meters|inches)|what is \d|calculate|\d+\s*[-+*/x]\s*\d+)\b/i,
  /\b(send (this|that|it) to my phone|turn (on|off)|start|stop|pause|play|open)\b.{0,30}$/i,
  /\b(define|synonym|spell|translate)\b/i,
];

/**
 * Decide which brain answers.
 * @param {object} o  {text, deep, images, background, settings}
 * @returns {{brain: 'claude'|'local', why: string}}
 */
function route({ text, deep, images, background, settings: s = {} }) {
  const t = String(text || '').trim();
  if (background) {
    const b = s.autoBackground || 'local';
    if (b !== 'auto') return { brain: b === 'claude' ? 'claude' : 'local', why: 'background job' };
  }
  if (deep) return { brain: 'claude', why: 'Deepthink' };
  if (images && s.autoImages !== 'local') return { brain: 'claude', why: 'has a picture' };
  if (EASY.some(r => r.test(t)) && t.length < 400 && !HARD.slice(0, 2).some(r => r.test(t))) return { brain: 'local', why: 'quick question' };
  if (HARD.some(r => r.test(t))) return { brain: 'claude', why: /research|compare|analy|detail|essay|report|guide/i.test(t) ? 'research' : 'code or project work' };
  if (t.length > 600) return { brain: 'claude', why: 'long message' };
  if (t.length <= 220) return { brain: 'local', why: 'quick question' };
  return { brain: s.autoLean === 'local' ? 'local' : 'claude', why: 'medium question' };
}

/** Pull the user's actual words out of Violet's input (instructions + extras stripped) */
function userTextOf(input) {
  let t = String(input || '');
  t = t.replace(/<violet_instructions>[\s\S]*?<\/violet_instructions>/gi, '').replace(/<recent_conversation>[\s\S]*?<\/recent_conversation>/gi, '');
  t = t.replace(/\[(?:Attached|Screenshot|Photo|Page)[^\]]*\][\s\S]*$/i, '');
  return t.trim();
}

module.exports = { route, userTextOf };
