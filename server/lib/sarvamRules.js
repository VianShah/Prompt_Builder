// What Sarvam accepts in a prompt, checked here before anything is sent.
// Sources (Sarvam docs, read 28-Dec-2026): voice-agents/build/conversation-settings (language is a
// setting), /variables-personalization, /tools/core-tools, /tools/call-transfer, /tools/https-tool, /mcp.
//
// Language: Sarvam refuses a prompt that tells the agent which language to reply in, because the
// platform follows the caller's speech. Its own check isn't published, so this is a close match and
// Sarvam's dry run still decides. A line Sarvam refuses is read out of its answer (refusedLine).
const PB = require('../../shared/blocks');

const LANG = `(?:${PB.LANGS.join('|')}|Urdu|Hinglish)`;
const REPLY = '(?:repl(?:y|ies|ying)|respond(?:s|ing)?|speak(?:s|ing)?|answer(?:s|ing)?|continu(?:e|es|ing)|talk(?:s|ing)?|convers(?:e|es|ing)|open(?:s|ing)?|start(?:s|ing)?|begin(?:s|ning)?|stay(?:s|ing)?)';
const RULES = [
  /\bdefault_language\b/i,
  /\b(?:switch|chang|drift|mov)(?:e|es|ed|ing|s)?\b[^.;]{0,60}\blanguages?\b/i,
  /\blanguage\b[^.;]{0,25}\b(?:switch|chang)(?:e|es|ed|ing)?\b/i,
  new RegExp(`\\b(?:switch|chang)(?:e|es|ed|ing)?\\b[^.;]{0,25}\\b(?:to|into)\\s+${LANG}\\b`, 'i'),
  /\b(?:match|follow|mirror|identify|detect|adapt to)(?:s|es|ing)?\b[^.;]{0,50}\blanguage\b/i,
  /\b(?:new|other|another|different|unsupported|supported|earlier|same|preferred)\s+(?:supported\s+)?language\b/i,
  /\b(?:a|an|the)\s+switch\b/i,                    // the noun: prompts only use it for a language switch
  /\bclose languages\b|\blanguage outside\b/i,
  /\b(?:customer|caller|borrower|user|speaker)(?:'|’)?s?\s+(?:own\s+|preferred\s+|chosen\s+)?language\b/i,
  /\blanguage\s+of\s+the\s+(?:last|latest|customer|caller|borrower)\b/i,
  /\b(?:which|whichever|whatever|that)\s+language\b/i,
  new RegExp(`\\b${REPLY}\\b[^,;.]{0,30}\\b(?:in|into)\\s+(?:only\\s+)?(?:pure\\s+|simple\\s+|natural\\s+)?${LANG}\\b(?!\\s+(?:words|script|letters))`, 'i'),
  /\b(?:customer|caller|borrower)\b[^.;]{0,40}\bswitch(?:es)?\s+back\b/i,
];
// How the words sound, not which language to use: never swept up with a neighbour.
const STYLE = /\b(?:numbers?|amounts?|digits?|figures?|script|devanagari|latin|length|style|tone|short|verbs?|feminine|masculine)\b/i;
// Only a sentence about the same subject goes with its neighbours.
const RELATED = new RegExp(`\\b(?:languages?|switching|loanword|trigger|prefers?|that still fails|without naming|${LANG})\\b`, 'i');
const isRule = s => RULES.some(re => re.test(s));

// A passing mention inside another rule ("not after an objection, a language switch or a quick answer")
// is trimmed out, so the rule itself stays.
const MENTIONS = [
  [/,?\s*(?:but\s+)?(?:only\s+)?after\s+(?:first\s+)?(?:checking|a check)\s+for\s+a\s+(?:language\s+(?:change|switch)|(?:change|switch)\s+of\s+language)/gi, ''],
  [/(,)\s*(?:an?\s+|any\s+)?language\s+(?:switch|change)(?=\s*(?:,|or\b|and\b))/gi, ''],
];
MENTIONS.push([/,\s*default_language(?=\s*[,.])/gi, '']); // in a list of variables
const trimMention = s => MENTIONS.reduce((t, [re, to]) => t.replace(re, to), s);

const PREFIX = /^(\s*(?:[-*•]|\d+(?:\.\d+)*[.)])?\s*)/;
const sentences = line => {
  const lead = line.match(PREFIX)[1];
  return { lead, parts: line.slice(lead.length).split(/(?<=[.?!।]["”’)]*)\s+/).filter(Boolean) };
};

// Lines of the prompt that choose the agent's language: [{ text, to }], `to` empty when it goes entirely.
// except: text Sarvam already holds, so a line it has accepted before is not raised again.
function languageLines(text, except = '') {
  const out = [], seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*#{1,6}\s/.test(line)) continue;
    const { parts } = sentences(line);
    const hits = parts.map(s => { if (!isRule(s)) return null; const to = trimMention(s); return to !== s && !isRule(to) ? { text: s, to } : { text: s, to: '' }; });
    const gone = hits.filter(x => x && !x.to).length;
    parts.forEach((s, i) => {
      // What is left of a line that was mostly about switching makes no sense alone.
      const h = hits[i] || (gone * 2 > parts.length && RELATED.test(s) && !STYLE.test(s) ? { text: s, to: '' } : null);
      if (h && !seen.has(s) && !(except && except.includes(s))) { seen.add(s); out.push(h); }
    });
  }
  return out;
}

// Take those lines out. Whole sentences only; everything else stays exactly as written.
function removeLines(text, lines) {
  const map = new Map(lines.map(l => [l.text, l.to || '']));
  const src = String(text || '').split('\n');
  const kept = [];
  for (const raw of src) {
    const cr = raw.endsWith('\r') ? '\r' : '', line = cr ? raw.slice(0, -1) : raw;
    if (map.has(line.trim()) && !map.get(line.trim())) continue;
    let next = line;
    const { lead, parts } = sentences(line);
    if (parts.some(p => map.has(p))) {
      const left = parts.map(p => (map.has(p) ? map.get(p) : p)).filter(Boolean);
      if (!left.length) continue;
      next = lead + left.join(' ');
    }
    kept.push(next + cr);
  }
  // A line Sarvam quoted may not be a whole sentence here: take out just that wording.
  for (const [t, to] of map) kept.forEach((l, i) => { if (t.length > 11 && l.includes(t)) kept[i] = l.split(t).join(to).replace(/ {2,}/g, ' ').trimEnd(); });
  if (kept.length === src.length && kept.every((l, i) => l === src[i])) return String(text || '');
  // A heading whose text all went goes too.
  const had = new Set(src.filter((l, i) => /^#{1,6}\s/.test(l) && empty(src, i)));
  const out = kept.filter((l, i) => !(/^#{1,6}\s/.test(l) && empty(kept, i) && !had.has(l)));
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
function empty(lines, i) {
  const depth = lines[i].match(/^#+/)[0].length;
  for (let j = i + 1; j < lines.length; j++) {
    const h = lines[j].match(/^(#{1,6})\s/);
    if (h) return h[1].length <= depth;
    if (lines[j].trim()) return false;
  }
  return true;
}

// The line Sarvam quotes when it refuses a prompt for this, or null.
function refusedLine(message) {
  const m = String(message || '').match(/choose its reply language:\s*["“]([\s\S]+?)["”]\.?\s+On a call/);
  return m ? m[1].trim() : null;
}

// ---------- Variables ----------
// Filled by Sarvam on every call; read-only, so they are never added to an agent.
const SYSTEM_VARS = {
  current_date: 'Today\'s date', current_time: 'Current time of day', current_datetime: 'Date and time now', current_day: 'Day of the week',
  start_datetime: 'When this call started', language_name: 'The language set for this call',
};
const NAMED = {
  ...Object.fromEntries(PB.SCHEMA.map(s => [s.k, s.d])),
  user_name: 'Customer\'s name', overdue_amount: 'Total overdue amount, in rupees', smallest_overdue: 'Smallest overdue amount, in rupees', due_date: 'Payment due date',
  mobile: 'Customer\'s mobile number', mobile_number: 'Customer\'s mobile number', lender_name: 'Lender the call is for', agent_name: 'Name the agent uses',
};
const PATTERNS = [
  [/_link$|_url$/, w => `${w}, as a web link`], [/amount|_due$|emi$|overdue$|outstanding$|balance|fee|charges$/, w => `${w}, in rupees`],
  [/_date$|^date_/, w => `${w}, as DD-MMM-YYYY`], [/_time$/, w => `${w}, in IST`], [/phone|mobile/, w => `${w}, ten digits`], [/count$|^n_|^num_|_days$/, w => `${w}, as a number`],
];
const humanise = n => { const w = n.replace(/_/g, ' ').replace(/\bemi\b/i, 'EMI').replace(/\bdpd\b/i, 'DPD').trim(); return w[0].toUpperCase() + w.slice(1); };
const varsIn = t => [...new Set((String(t || '').match(/\{\{\s*\w+\s*\}\}/g) || []).map(x => x.replace(/[{}\s]/g, '')))].filter(n => /^[a-z_][a-z0-9_]{0,60}$/i.test(n));
const definedRe = n => new RegExp(`^[ \\t]*(?:[-*•][ \\t]*)?\`?\\{\\{\\s*${n}\\s*\\}\\}\`?[ \\t]*[:—–-][ \\t]*(\\S.*)$`, 'm');

// What a variable holds: the prompt's own definition line, else the standard one, else from its name.
function describeVar(name, text = '') {
  if (SYSTEM_VARS[name]) return SYSTEM_VARS[name];
  const own = String(text).match(definedRe(name));
  if (own) return own[1].trim().slice(0, 240);
  if (NAMED[name]) return NAMED[name];
  const p = PATTERNS.find(([re]) => re.test(name));
  return p ? p[1](humanise(name)) : humanise(name);
}

// The "Call variables" text for variables the prompt uses but never explains. Empty when there are none.
function variablesText(text, greeting = '') {
  const need = varsIn(`${text}\n${greeting}`).filter(n => !definedRe(n).test(text));
  if (!need.length) return '';
  const internal = Object.fromEntries(PB.SCHEMA.filter(s => /^never/i.test(s.spoken)).map(s => [s.k, true]));
  return ['Call variables. Filled before the call starts.', ...need.map(n => `- {{${n}}}: ${describeVar(n)}.${SYSTEM_VARS[n] ? ' Filled by the platform.' : ''}${internal[n] ? ' Internal: never say it aloud.' : ''}`),
    'Use only these values. Never guess, round or recalculate one. If a value is empty, do not mention it. Never say a variable name aloud.'].join('\n');
}

// Outcome of the call. Sarvam reads it from the conversation after the call ends, so the agent never has to say or send it.
const DISPOSITION_VAR = 'call_disposition';
const OUTCOMES = {
  collections: PB.DISPOSITIONS_BASE,
  sales: ['qualified', 'interested', 'not_interested', 'callback', 'not_eligible', 'wrong_number', 'not_reachable', 'dnc', 'abusive'],
};
function dispositionVar(type, transfer) {
  const outcomes = [...OUTCOMES[type] || OUTCOMES.collections, transfer ? 'call_transfer' : 'manager_escalation'];
  const hint = type === 'sales' ? 'Use qualified only when the customer met the criteria and agreed to the next step.' : 'Use ptp only when the customer gave a clear date and amount, and paid_claimed when they say they have already paid.';
  return { name: DISPOSITION_VAR, description: 'Outcome of the call', type: 'string', value: '', update_post_interaction: true,
    post_interaction_prompt: `Read the whole call and return exactly one of these values, with nothing else: ${outcomes.join(', ')}. ${hint} If two fit, choose the one that describes how the call ended. If none fits, return callback.` };
}

// ---------- Tools ----------
// Tools the prompt calls, and what each needs on the Sarvam agent.
const BUILT_IN = { end_interaction: 'Built in. Always available.', call_transfer: 'Built in. Turn on call forwarding in Sarvam: Settings → In Call Actions. Works on phone calls only.' };
function toolsIn(text) {
  const t = String(text || ''), names = new Set(Object.keys(BUILT_IN).filter(n => t.includes(n)));
  const re = /\b(?:[Cc]all|calls|[Cc]alling|[Uu]se|[Rr]un|invoke)\s+(?:the\s+)?(?:tool:)?`?([a-z]+(?:_[a-z0-9]+)+)`?(?!\s*\}\})/g;
  let m; while ((m = re.exec(t))) names.add(m[1]);
  // Named like an action: send_…, get_…, log_…
  for (const x of t.match(/(?<![\w{])(?:send|get|log|create|check|fetch|update|book|verify|schedule|notify)_[a-z0-9_]*[a-z0-9]/g) || []) names.add(x);
  // The same name used as a function: send_payment_link(amount, mobile)
  const fn = /(?:^|[\s`(])([a-z]+(?:_[a-z0-9]+)+)\((?=[^)]*\))/gm; while ((m = fn.exec(t))) names.add(m[1]);
  const vars = new Set([...varsIn(t), ...Object.keys(NAMED), ...Object.keys(SYSTEM_VARS), DISPOSITION_VAR, 'end_message', 'knowledge_base']);
  return [...names].filter(n => !vars.has(n) && !PB.DISPOSITIONS_BASE.includes(n) && n !== 'manager_escalation')
    .map(n => ({ name: n, builtIn: !!BUILT_IN[n], note: BUILT_IN[n] || 'Your own tool. It must exist on the Sarvam agent with exactly this name.' }));
}

module.exports = { languageLines, removeLines, refusedLine, SYSTEM_VARS, DISPOSITION_VAR, dispositionVar, describeVar, variablesText, varsIn, toolsIn };
