// A call transcript as turns with the speaker known, whatever the labels look like.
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
  // Markdown transcripts: "**Agent (Neha):** Hello" is a turn, and "*(Pause)*" is a note, not speech.
  const raw = String(text || '').replace(/[ \t]*\*\*\s*([^*\n:]{1,40}?)\s*(?::\s*\*\*|\*\*\s*:)/g, '\n$1: ').replace(/\*\([^)\n]*\)\*/g, ' ').replace(/\*\*/g, '');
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

// Telling anyone but the customer about the loan breaks the RBI recovery-agent norms.
const LOAN = /(?<![\p{L}\p{M}])(loans?|emis?|dues?|overdue|outstanding|payments?|repay\w*|instal?lments?|recovery|collections?|लोन|ऋण|कर्ज|ईएमआई|किस्त|बकाया|भुगतान|पेमेंट|रिकवरी|वसूली)(?![\p{L}\p{M}])/iu;
const toldOther = text => { const said = [...String(text || '').matchAll(/"([^"\n]+)"/g)].map(m => m[1]).join(' '); return (LOAN.exec(said) || [])[1] || null; };

module.exports = { parseCall, toldOther };
