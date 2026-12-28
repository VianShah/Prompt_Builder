// A call transcript as numbered lines, so the AI can only POINT at what the agent said (<<1.4>>) and this
// code puts the exact words in. The AI decides where a line goes and when it is said; it never retypes it.
const AGENT = /^(agent|bot|assistant|ai|voice ?bot|caller|executive|tele ?caller|representative|rep|एजेंट|एजेन्ट)(?![\p{L}\p{M}])/iu;
const CUSTOMER = /^(customer|user|human|client|borrower|callee|contact|person|ग्राहक|कस्टमर)(?![\p{L}\p{M}])/iu;
const TURN = /^\s*(?:[[(]?\d[\d:.,\s\-–>]*[\])]?\s*)?([\p{L}][\p{L}\p{M}\p{N} ._-]{0,30}?)\s*(?:[([][^)\]]*[)\]])?\s*[:：]\s*(\S.*)$/u;

const roleOf = (label, agentName) => (AGENT.test(label) || (agentName && label.trim().toLowerCase() === agentName.trim().toLowerCase()) ? 'agent' : CUSTOMER.test(label) ? 'customer' : 'unknown');

// JSON exports: a list of turns, on its own or under messages / transcript / turns.
function fromJson(text) {
  if (!/^\s*[[{]/.test(text)) return null;
  try {
    const d = JSON.parse(text), list = Array.isArray(d) ? d : d.messages || d.transcript || d.turns;
    if (!Array.isArray(list)) return null;
    const out = list.map(x => ({ label: String(x.role || x.speaker || x.from || ''), text: String(x.content || x.text || x.message || '') })).filter(x => x.text.trim());
    return out.length ? out : null;
  } catch (_) { return null; }
}
const sentences = t => t.replace(/\s+/g, ' ').trim().split(/(?<=[.?!।])(?<!\b(?:Rs|Mr|Mrs|Ms|Dr|No)\.)\s+/u).map(s => s.trim()).filter(Boolean);

// -> [{ ref: '1.4', role, label, text }]; an agent's turn is split into sentences.
function parseCall(text, callNo, agentName) {
  const raw = String(text || '');
  let turns = fromJson(raw);
  if (!turns) {
    turns = [];
    // Pasted as one paragraph: put each labelled turn on its own line.
    const T = raw.replace(/([^\s\]])[ \t]+(?=(?:\[[\d:.]+\][ \t]*)?(?:Agent|Bot|Assistant|Customer|User|Borrower)\s*:)/g, '$1\n');
    for (const line of T.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const m = TURN.exec(line);
      if (m) turns.push({ label: m[1], text: m[2] });
      else if (turns.length) turns[turns.length - 1].text += ' ' + line.trim();
      else turns.push({ label: '', text: line.trim() });
    }
  }
  const out = [];
  for (const t of turns) {
    const role = roleOf(t.label, agentName);
    for (const s of role === 'customer' ? [t.text.replace(/\s+/g, ' ').trim()] : sentences(t.text)) out.push({ ref: `${callNo}.${out.length + 1}`, role, label: t.label, text: s });
  }
  return out;
}

// Values that belong to that one call become variables, everywhere in the call.
// replace: [{ call, find, var }]; names: { agent_name, client_name } of the new agent.
// "ji" and the like are part of how the agent speaks, not of the name, so they stay.
const HONOR = /[\s,]+(ji|jee|sir|madam|ma'?am|saab|sahab|bhai|जी|सर|मैडम|साहब)\.?$/iu;
// A name before "ji" that the AI missed ("Suresh ji") is still a customer's name.
const NAMED = /(?<![\p{L}\p{M}\p{N}])(?!(?:Haa?n|Han|Nahi|Na|Theek|Thik|Achha|Accha|Acha|Bilkul|Sahi|Sir|Madam|Ma'?am|Namaste|Namaskar|Hello|Hi|Ok|Okay|Are|Arre|Aap|Bhai|Beta|Shukriya|Dhanyavaad|Dhanyawad|Yes|No|Ji)\s)\p{Lu}[\p{Ll}]{2,}(?:\s\p{Lu}[\p{Ll}]+)?(?=\s+(?:ji|jee)(?![\p{L}\p{M}]))/gu;
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function substitute(text, callNo, replace, names = {}) {
  const value = v => (v === 'agent_name' || v === 'client_name' ? names[v] || `[[${v}]]` : `{{${v}}}`);
  let t = text;
  const list = (replace || []).filter(r => r && Number(r.call) === callNo && /^\w{2,40}$/.test(r.var || '') && String(r.find || '').trim().length > 1 && String(r.find).trim().split(/\s+/).length <= 8)
    .map(r => ({ find: String(r.find).trim().replace(HONOR, '').replace(/^(?:₹|Rs\.?|INR)\s*/i, ''), var: r.var })).filter(r => r.find.length > 1).sort((a, b) => b.find.length - a.find.length);
  for (const r of list) t = t.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}{\\[])${reEsc(r.find)}(?![\\p{L}\\p{M}\\p{N}}\\]])`, 'giu'), () => value(r.var));
  t = t.replace(NAMED, m => (names.agent_name && m === names.agent_name ? m : value('customer_name')));
  return t.replace(/\[agent name\]/g, () => value('agent_name')).replace(/\[client\]/g, () => value('client_name'))
    .replace(/\[(number|email|PAN|link)\]/g, (_, k) => `[[${k.toLowerCase()}]]`);
}

// The cue before a line: a bare condition. Anything after it (a colon, a described line) is cut.
const cue = t => { const s = String(t || '').split(/[:\n]/)[0].replace(/["“”]/g, '').replace(/,?\s*(?:then\s+)?(?:say|ask|tell|reply|respond)\b.*$/i, x => (/^,/.test(x) ? '' : x)).replace(/[\s,.]+$/, '').trim(); return /^(when|if|after|once|before|as soon)\b/i.test(s) ? s.slice(0, 160) : ''; };

// Telling anyone but the customer about the loan breaks the RBI recovery-agent norms.
const LOAN = /(?<![\p{L}\p{M}])(loans?|emis?|dues?|overdue|outstanding|payments?|repay\w*|instal?lments?|recovery|collections?|लोन|ऋण|कर्ज|ईएमआई|किस्त|बकाया|भुगतान|पेमेंट|रिकवरी|वसूली)(?![\p{L}\p{M}])/iu;
const toldOther = text => { const said = [...String(text || '').matchAll(/"([^"\n]+)"/g)].map(m => m[1]).join(' '); return (LOAN.exec(said) || [])[1] || null; };

// What still belongs to one call after the replacing: an amount, or a day and month.
const fixedValue = t => /₹|\bRs\b\.?\s*\d|\d[\d,]{2,}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|tarikh|तारीख)/i.test(String(t || '').replace(/(?:₹|\bRs\b\.?)\s*\{\{/g, '{{'));

module.exports = { fixedValue, parseCall, substitute, cue, toldOther };
