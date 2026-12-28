// AI tasks behind the rule library and the 3-step New prompt.
//
// Every agent type (collections, sales) has its own skeleton and its own library:
//   skeleton : the section structure every prompt of that type follows (Greeting + the parts of the
//              Instructions), derived from the live agents (or from documents when there are none)
//   library  : rules grouped by section, extracted from all live agents, near-duplicates merged
// A new prompt is assembled from library rules section by section; "Refine" tailors one rule to the
// new agent and saves it back to the library as a variant.
//
// Placeholders: [[param]] = a value filled per agent (client name, product facts...);
// {{variable}} = a Sarvam call variable, always kept exactly as written.
const llm = require('./llm');
const call = require('./callLines');

const TYPES = { collections: 'Collections', sales: 'Sales' };
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'section';
// Every AI step that writes prompt text gets this: the text goes to the agent as it is.
const AS_PROMPT = `(How to write, not something to put in the texts: each text is the finished instruction the agent reads, speaking to it directly, such as "Ask…" or "If the customer…". Where the agent speaks, always give the actual line to say in quotes, never "introduce yourself", "state the purpose" or "thank the customer". Do not write about how the agent is built or run.)`;
const clip = (s, n) => String(s || '').slice(0, n);
const err = msg => Object.assign(new Error(msg), { code: 'invalid_json', publicMessage: msg });

// ---------- skeleton ----------
function normSkeleton(d, agentType) {
  const seen = new Set();
  const sections = (Array.isArray(d.sections) ? d.sections : []).filter(x => x && x.title).map(x => {
    let id = slug(x.id || x.title); while (seen.has(id)) id += '-2'; seen.add(id);
    return { id, title: clip(x.title, 80), mandatory: x.mandatory !== false, desc: clip(x.desc, 300), aliases: (Array.isArray(x.aliases) ? x.aliases : []).map(a => clip(a, 80)).slice(0, 8), kb: !!x.kb };
  }).slice(0, 30);
  if (!sections.length) throw err('The AI found no common sections. Check that the agents have prompts loaded, then try again.');
  return { agentType, greeting: { desc: clip((d.greeting && d.greeting.desc) || d.greetingDesc || 'The first line the agent speaks.', 300) }, sections };
}

// The parts every prompt of this type has, in order. prompts: [{ agent, greeting, text }]
async function deriveSkeleton({ agentType, prompts, signal }) {
  const list = (prompts || []).filter(p => p && String(p.text || '').trim()).slice(0, 25);
  if (!list.length) throw err('No agent of this type has a prompt in the builder yet. Load the prompts from Sarvam first.');
  const per = Math.max(3000, Math.floor(140000 / list.length));
  const req = `These are the prompts of ${list.length} live ${TYPES[agentType] || agentType} voice agents (Indian lending, phone calls). Sarvam takes every prompt as a GREETING (the first line spoken) plus INSTRUCTIONS.
Work out the standard STRUCTURE of the Instructions that these agents share: the sections, in the order they usually appear (for example Introduction, Environment, Objective, Rules, Conversation flow, Objections, Knowledge base, Closing — use the agents' own section names where they agree).
- "mandatory": true when (nearly) every agent has the section, false when only some do.
- "desc": one sentence on what the section holds.
- "aliases": other headings agents use for the same section.
- "kb": true for the section that holds product facts / FAQs (at most one).
Only sections that really appear in the prompts. Do not invent sections.

Reply with only JSON: {"greeting": {"desc": "one sentence"}, "sections": [{"id": "snake_case", "title": "Title", "mandatory": true, "desc": "", "aliases": [""], "kb": false}]}

PROMPTS:
${list.map((p, i) => `=== AGENT ${i + 1}: ${clip(p.agent, 120)} ===\nGREETING: ${clip(p.greeting, 600)}\nINSTRUCTIONS:\n${clip(p.text, per)}`).join('\n\n')}`;
  const r = await llm.json(req, { maxTokens: 6000, timeoutMs: 300000, signal });
  return { ...normSkeleton(r.data || {}, agentType), derivedFrom: list.map(p => p.agent), provider: r.provider };
}

// ---------- extract one agent's rules ----------
const secLine = s => `- ${s.id}: ${s.title}${s.aliases && s.aliases.length ? ` (also called: ${s.aliases.join(', ')})` : ''}${s.desc ? ` — ${s.desc}` : ''}`;
// Long prompts are read in parts (split at headings), so each reply fits the model's output limit.
const EXTRACT_PART = 30000;
function splitAtHeadings(T, max) {
  if (T.length <= max) return [T];
  const blocks = T.split(/\n(?=#{1,4} )/), parts = [];
  let cur = '';
  for (const b of blocks) {
    if (cur && cur.length + b.length + 1 > max) { parts.push(cur); cur = ''; }
    if (b.length > max) { for (let k = 0; k < b.length; k += max) parts.push(b.slice(k, k + max)); continue; }
    cur = cur ? `${cur}\n${b}` : b;
  }
  if (cur) parts.push(cur);
  return parts;
}
// A long prompt is read in parts. A background job passes `saved` (kept with the job) and `beforePart`, so a run
// that is cut off carries on from the next part; beforePart returning false means "stop here for now" (null).
async function extractRules({ skeleton, agent, client, text, signal, saved, beforePart }) {
  const T = String(text || '').slice(0, 150000), parts = splitAtHeadings(T, EXTRACT_PART);
  const ids = new Set(skeleton.sections.map(s => s.id));
  let rules = (saved && saved.rules) || [], provider = null;
  for (let n = (saved && saved.next) || 0; n < parts.length; n++) {
    if (beforePart && !(await beforePart(n))) return null;
    const req = `Split this voice agent's prompt into RULES and place each in a section of the standard structure below.
A rule is one self-contained instruction or step (a short paragraph or a few lines). Keep the agent's wording and language exactly (Hindi stays Hindi), but replace the client's company name with [[client_name]], the agent's own name with [[agent_name]], and other client-only fixed facts (product names, helpline numbers, fees) with [[snake_case]] placeholders. Keep {{call_variables}} exactly as written. Remove references to the prompt's own numbering ("as in rule 7").
Cover the whole ${parts.length > 1 ? 'part' : 'prompt'}: every instruction ends up in exactly one rule. Skip only headings.
"title" is a 2–6 word name for what the rule governs (e.g. "Identity check before details", "Partial payment ladder").

STANDARD SECTIONS:
${skeleton.sections.map(secLine).join('\n')}

AGENT: ${clip(agent, 120)}${client ? ` (client: ${clip(client, 80)})` : ''}
${parts.length > 1 ? `PART ${n + 1} OF ${parts.length} OF THE PROMPT` : 'PROMPT'} (${parts[n].length} characters):
<<<
${parts[n]}
>>>

Reply with only JSON: {"rules": [{"section": "section id", "title": "", "text": ""}]}`;
    const r = await llm.json(req, { maxTokens: 16000, timeoutMs: 420000, signal });
    provider = r.provider;
    rules = rules.concat(((r.data && r.data.rules) || []).filter(x => x && String(x.text || '').trim()).map(x => ({
      section: ids.has(x.section) ? x.section : skeleton.sections[0].id, title: clip(x.title || 'Rule', 80), text: String(x.text).trim(),
    })));
    if (saved) Object.assign(saved, { rules, next: n + 1 });
  }
  return { rules: rules.slice(0, 200), provider, parts: parts.length };
}

// ---------- merge near-duplicates across agents (one section at a time) ----------
// rules: [{ agent, title, text }] -> groups: [{ title, purpose, members: [i], text }]
async function mergeSection({ section, rules, signal }) {
  if (rules.length === 1) return { groups: [{ title: rules[0].title, purpose: '', members: [0], text: rules[0].text }] };
  const req = `Below are rules from several voice agents for the same section: "${section.title}"${section.desc ? ` (${section.desc})` : ''}.
Group the rules that govern the SAME behaviour (they may be worded differently). For each group:
- "title": 2–6 words naming the behaviour
- "purpose": one sentence
- "members": the rule numbers in the group
- "text": the clearest, most complete wording from the group (copy one member's text; you may add a missing condition from another member, never invent one). Keep [[placeholders]] and {{variables}} exactly.
Rules that differ in a real POLICY choice (e.g. one allows partial payments, one does not) belong in different groups.
Every rule number appears in exactly one group.

RULES:
${rules.map((x, i) => `[${i + 1}] (${clip(x.agent, 60)}) ${x.title}\n${clip(x.text, 2500)}`).join('\n\n')}

Reply with only JSON: {"groups": [{"title": "", "purpose": "", "members": [1, 2], "text": ""}]}`;
  const r = await llm.json(req, { maxTokens: 16000, timeoutMs: 300000, signal });
  const used = new Set();
  const groups = ((r.data && r.data.groups) || []).map(g => ({ title: clip(g.title || 'Rule', 80), purpose: clip(g.purpose, 300), members: (g.members || []).map(n => Number(n) - 1).filter(i => i >= 0 && i < rules.length && !used.has(i) && used.add(i)), text: String(g.text || '').trim() }))
    .filter(g => g.members.length).map(g => ({ ...g, text: g.text || rules[g.members[0]].text }));
  // Anything the model left out becomes its own group, so no rule is lost.
  rules.forEach((x, i) => { if (!used.has(i)) groups.push({ title: x.title, purpose: '', members: [i], text: x.text }); });
  return { groups, provider: r.provider };
}

// ---------- the best whole section ----------
// candidates: [{ agent, text }] = one section as each best-practice agent wrote it. Returns the index of the
// best one and why. Without an answer from the AI, the most complete (longest) is kept and that is said.
async function pickBestSection({ section, candidates, signal }) {
  if (candidates.length === 1) return { index: 0, reason: `The only ticked agent with this section.`, provider: null };
  const longest = () => candidates.reduce((b, c, i) => String(c.text).length > String(candidates[b].text).length ? i : b, 0);
  const req = `Below is the same section, "${section.title}"${section.desc ? ` (${section.desc})` : ''}, as written in ${candidates.length} live voice agents.
Choose the ONE version that is best to reuse in new agents: complete (covers the cases this section must cover), clear and unambiguous, consistent, and compliant (never coercive, never threatening, no discussing the debt with third parties). Do not prefer a version just because it is longer.
Give a one-sentence reason, naming what it does better than the others.

${candidates.map((c, i) => `[${i + 1}] (${clip(c.agent, 60)})\n${clip(c.text, 6000)}`).join('\n\n')}

Reply with only JSON: {"best": 1, "reason": ""}`;
  try {
    const r = await llm.json(req, { maxTokens: 2000, timeoutMs: 180000, signal });
    const i = Number(r.data && r.data.best) - 1;
    if (i >= 0 && i < candidates.length) return { index: i, reason: clip((r.data && r.data.reason) || '', 300), provider: r.provider };
  } catch (e) { if (e.code === 'cancelled') throw e; }
  return { index: longest(), reason: 'The AI could not compare them, so the most complete version was kept. Check it before approving.', provider: null };
}

// ---------- pick the best rules for a new agent ----------
// candidates: { sectionId: [{ ref, title, purpose, text, agents, status }] }
async function bestModules({ skeleton, info, candidates }) {
  const secs = skeleton.sections.filter(s => (candidates[s.id] || []).length);
  if (!secs.length) return { picks: [], gaps: skeleton.sections.filter(s => s.mandatory).map(s => s.id) };
  const req = `Assemble the prompt of a NEW ${TYPES[skeleton.agentType] || ''} voice agent from a library of proven rules taken from live agents.
THE NEW AGENT: ${JSON.stringify(info).slice(0, 3000)}

For each section, choose the rules this agent needs: everything its objective, product and client policy call for, and nothing that contradicts them. Where several rules cover the same behaviour, choose the one that fits this agent best; prefer approved rules. Give a one-sentence reason per pick. List mandatory sections that no rule covers as gaps.

${secs.map(s => `## SECTION ${s.id}: ${s.title}${s.mandatory ? ' (mandatory)' : ''}\n${candidates[s.id].map(c => `[${c.ref}] ${c.title}${c.status === 'approved' ? ' (approved)' : ''} · used by ${(c.agents || []).slice(0, 4).join(', ') || 'built-in'}\n${clip(c.purpose, 200)}\n${clip(c.text, 900)}`).join('\n\n')}`).join('\n\n').slice(0, 160000)}

Reply with only JSON: {"picks": [{"section": "section id", "ref": "the [ref]", "reason": ""}], "gaps": ["section id"]}`;
  const r = await llm.json(req, { maxTokens: 8000, timeoutMs: 300000 });
  const refs = new Set(Object.values(candidates).flat().map(c => c.ref));
  return {
    picks: ((r.data && r.data.picks) || []).filter(p => p && refs.has(String(p.ref))).map(p => ({ section: String(p.section), ref: String(p.ref), reason: clip(p.reason, 300) })),
    gaps: ((r.data && r.data.gaps) || []).map(String).filter(id => skeleton.sections.some(s => s.id === id)), provider: r.provider,
  };
}

// ---------- refine one rule for this agent ----------
async function refineRule({ text, title, section, info, note }) {
  const req = `Tailor this rule of a voice-agent prompt to a NEW agent. Keep what the rule is for, every condition and number that still applies, and every {{call_variable}} exactly. Fill [[placeholders]] you can fill from the agent's details; leave the ones you can't. Change only what this agent's client, product, objective, policy or language need. Do not add new behaviour the details don't call for.
SECTION: ${section || ''}
RULE TITLE: ${title || ''}
RULE:
${String(text).slice(0, 6000)}

THE NEW AGENT: ${JSON.stringify(info).slice(0, 3000)}
${note ? `THE ENGINEER ASKS: ${clip(note, 1000)}\n` : ''}
Reply with only JSON: {"text": "the tailored rule", "changes": "one sentence on what changed and why"}`;
  const r = await llm.json(req, { maxTokens: 4000 });
  const out = String((r.data && r.data.text) || '').trim();
  if (!out) throw err('The AI returned no rule text. Try Refine again.');
  return { text: out, changes: clip(r.data.changes, 400), provider: r.provider };
}

// ---------- work the engineer's answers into many rules in ONE AI call ----------
// items: [{ id, section, title, text, answers: [{ ask, answer }] }]. Only rules that came back with text are changed.
async function refineWithAnswers({ items, info }) {
  const list = (items || []).filter(x => x && String(x.text || '').trim() && (x.answers || []).length).slice(0, 60);
  if (!list.length) throw err('No answers to apply.');
  const body = list.map(x => `--- RULE id=${x.id} · SECTION: ${clip(x.section, 80)} · TITLE: ${clip(x.title, 80)}
${String(x.text).slice(0, 4000)}
ANSWERS FROM THE ENGINEER:
${x.answers.map(a => `- Q: ${clip(a.ask, 300)}\n  A: ${clip(a.answer, 800)}`).join('\n')}`).join('\n\n');
  const req = `Several rules of a voice-agent prompt each raised questions for the engineer. The engineer has answered them (questions marked not applicable are already left out). Work each answer into its own rule, exactly as given. Keep everything else in the rule unchanged: its conditions, numbers and every {{call_variable}}. Do not touch rules that have no answers, do not merge or reorder rules, and do not add behaviour the answers don't call for.
THE AGENT: ${JSON.stringify(info || {}).slice(0, 3000)}

${body}

Reply with only JSON: {"rules": [{"id": "the rule id above", "text": "the updated rule", "changes": "one sentence on what changed"}]}`;
  const r = await llm.json(req, { maxTokens: 12000, timeoutMs: 300000 });
  const ids = new Set(list.map(x => String(x.id)));
  const rules = ((r.data && r.data.rules) || []).filter(x => x && ids.has(String(x.id)) && String(x.text || '').trim()).map(x => ({ id: String(x.id), text: String(x.text).trim(), changes: clip(x.changes, 300) }));
  if (!rules.length) throw err('The AI returned no updated rules. Try again.');
  return { rules, provider: r.provider };
}

// ---------- later-bucket wording for one rule from a best-practice agent ----------
// The rule works for `from`; write how it should read in each later bucket. Pressure rises with the
// bucket, using only the levers allowed. Rules that don't change with the bucket come back as same.
async function bucketWording({ title, section, text, from, buckets, levers, signal }) {
  const req = `This rule comes from a live collections voice agent that works well in ${from.t}. Write how the SAME rule should read for each later DPD bucket below.
Pressure rises with the bucket: later buckets are firmer, more direct and more urgent, with shorter turns and a payment-first ask. Choose the most natural, effective words for that firmness and for the client's objective and persona; do not soften with disclaimers the client has not asked for. Safety floor only (not a style rule): do not invent threats of police, arrest or jail, or of contacting family, friends or employer, and do not promise an outcome the client has not stated.
The ONLY consequence and benefit lines you may use, from least to most serious (each is true for this lender; add none of your own; keep [[client_name]] as written):
${levers.map((l, i) => `${i + 1}. ${l.t}${l.stick ? `: "${l.stick.replace(/\[client\]/g, '[[client_name]]')}"` : ''}${l.carrot ? ` / benefit: "${l.carrot}"` : ''} (allowed from ${l.fromBucket})`).join('\n')}
Escalation: a bucket may use only the lines allowed by that bucket. Each later bucket must use a consequence at least as serious as the bucket before it, and the latest buckets the most serious allowed (never a milder line at NPA than at Bucket 3). The payment ask gets tighter too: later buckets ask for payment today.
Keep the rule's purpose, structure, every {{variable}} and [[placeholder]] exactly, and its language and script (Hindi stays Hindi).
If this rule should read the same in every bucket (identity checks, compliance, speech or language rules), reply {"same": true}.

SECTION: ${section}
RULE TITLE: ${title}
RULE (${from.t}):
${String(text).slice(0, 5000)}

BUCKETS TO WRITE:
${buckets.map(b => `- ${b.id}: ${b.t} (${b.d}; firmness ${b.heat} of 6)`).join('\n')}

Reply with only JSON: {"same": false, "byBucket": {"bucket id": "the rule for that bucket"}}`;
  const r = await llm.json(req, { maxTokens: 6000, timeoutMs: 180000, signal });
  const d = r.data || {};
  if (d.same) return { same: true, byBucket: {}, provider: r.provider };
  const ids = new Set(buckets.map(b => b.id));
  const byBucket = Object.fromEntries(Object.entries(d.byBucket || {}).filter(([k, v]) => ids.has(k) && String(v || '').trim()).map(([k, v]) => [k, String(v).trim()]));
  return { same: false, byBucket, provider: r.provider };
}

// ---------- a library from documents (agent types with no live agents yet, e.g. sales) ----------
// mode 'draft' (New prompt): rule text stays clean; what only the engineer can answer comes back as questions per rule.
async function libraryFromDocs({ agentType, docs, skeleton, mode }) {
  const list = (docs || []).filter(d => d && String(d.text || '').trim()).slice(0, 20);
  const body = list.map(d => `=== FILE: ${clip(d.name, 160)} ===\n${clip(d.text, 40000)}`).join('\n\n').slice(0, 180000);
  const req = `Design the prompt structure and the rules for a ${TYPES[agentType] || agentType} phone voice agent (India), using ONLY the client documents below (scripts, product sheets, policies, compliance notes).
${skeleton ? `Use this existing structure:\n${skeleton.sections.map(secLine).join('\n')}` : `First propose the structure of the Instructions: the sections in order (e.g. Introduction, Environment, Objective, Compliance and disclosures, Eligibility, Pitch, Objection handling, Consent, Closing). "mandatory" true for sections every agent of this type needs. Mark the product-facts section with "kb": true.`}
Then write the rules for each section: short, self-contained instructions the agent follows on a call. ${AS_PROMPT} Every rule about something the agent says has this shape, a condition and then the line, in the customer's everyday spoken language (for Hindi: natural Hinglish in Roman script, unless the documents use another):
When the customer confirms their name:
Say: "Main <agent name> bol rahi hoon, <client name> se."
One rule per moment, each its own entry in "rules", and only the moments that matter for the objective: at most 5 per section. Rules on what the agent must or must never do stay plain instructions without a line.${agentType === 'sales' ? '' : ' The agent confirms it is speaking to the customer before it mentions any payment, and never discusses it with anyone else.'}
 Use [[snake_case]] placeholders for client-specific values and {{snake_case}} for values that come with each call (customer name, offer amount). ${mode === 'draft' ? `Never invent facts, fees, offers or compliance wording that the documents don't state. Where a detail is needed but missing, write the rule so it reads well without it (no blanks, no brackets, no placeholders for it) and put one short question for the engineer in that rule's "asks" list (e.g. "What is the minimum monthly income?").` : `Never invent facts, fees, offers or compliance wording that the documents don't state; where something is needed but missing, write [CONFIRM: what is missing].`}

Reply with only JSON: {${skeleton ? '' : '"greeting": {"desc": ""}, "sections": [{"id": "", "title": "", "mandatory": true, "desc": "", "aliases": [], "kb": false}], '}"rules": [{"section": "section id", "title": "", "text": "", "src": "file name"${mode === 'draft' ? ', "asks": ["question for the engineer"]' : ''}}], "greeting": {"text": "a suggested greeting, or empty"}}

DOCUMENTS:
${body}`;
  const r = await llm.json(req, { maxTokens: 20000, timeoutMs: 420000 });
  const d = r.data || {};
  const sk = skeleton || { ...normSkeleton(d, agentType), derivedFrom: list.map(x => x.name) };
  const ids = new Set(sk.sections.map(s => s.id));
  const rules = (d.rules || []).filter(x => x && String(x.text || '').trim()).map(x => ({ section: ids.has(slug(x.section)) ? slug(x.section) : ids.has(x.section) ? x.section : sk.sections[0].id, title: clip(x.title || 'Rule', 80), text: String(x.text).trim(), src: clip(x.src, 160), asks: (Array.isArray(x.asks) ? x.asks : []).map(q => clip(q, 300)).filter(Boolean).slice(0, 5) })).slice(0, 150);
  return { skeleton: sk, rules, greeting: clip(d.greeting && d.greeting.text, 600), provider: r.provider };
}

// ---------- split a source agent's prompt into the skeleton's sections (no AI: by headings) ----------
function splitBySkeleton(text, skeleton) {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const match = h => { const n = norm(h); return skeleton.sections.find(s => [s.title, s.id, ...(s.aliases || [])].some(a => norm(a) && (n === norm(a) || n.includes(norm(a))))); };
  const out = Object.fromEntries(skeleton.sections.map(s => [s.id, []])), extra = [];
  let cur = null, buf = [];
  const flush = () => { const t = buf.join('\n').trim(); if (t) (cur ? out[cur] : extra).push(t); buf = []; };
  for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
    const h = line.match(/^#{1,4}\s+(.+?)\s*#*$/) || line.match(/^\*\*([^*]{3,80})\*\*\s*:?\s*$/);
    if (h) { const s = match(h[1].replace(/^\d+[.)]\s*/, '')); if (s) { flush(); cur = s.id; continue; } }
    if (!line.trim() && buf.join('\n').length > 400) { flush(); continue; }
    buf.push(line);
  }
  flush();
  return { sections: out, unplaced: extra };
}

// ---------- categories: what a rule is about, so the engineer can accept or drop whole kinds of rules ----------
const CATEGORIES = [
  ['compliance', 'Compliance', /complian|rbi|fair practice|disclos|consent|dnd|privacy|third.?part|recovery agent|regulat|never threaten|abusive|harass|8\s*(am|a\.m)|7\s*(pm|p\.m)|calling hours|legal/i],
  ['questionnaire', 'Questionnaire', /question|verif|identity|right.?party|rpc|eligib|qualif|ask (the customer|for)|confirm (the )?(name|dob|pan)|kyc|income|occupation/i],
  ['objection', 'Objection handling', /objection|refus|not interested|dispute|already paid|busy|call (me )?later|special case|edge case|angry|complain/i],
  ['negotiation', 'Negotiation', /negotiat|partial|ladder|settle|waiver|discount|ptp|promise to pay|persua|carrot|stick|lever|consequence|benefit|offer|emi|amount|date/i],
  ['persona', 'Persona and tone', /persona|tone|voice|speech|speaking|language|pronunc|gender|style|turn length|tts/i],
  ['knowledge', 'Knowledge base', /knowledge|faq|product fact|fees? and charges|kb|lookup/i],
  ['closing', 'Closing', /clos|wrap|disposition|end (the )?call|goodbye|thank/i],
  ['flow', 'Conversation flow', /flow|step|opening|greeting|introduc|objective|environment|context|variable/i],
];
const CATEGORY_T = Object.fromEntries([...CATEGORIES.map(([id, t]) => [id, t]), ['other', 'Other']]);
// Title and section say what a rule governs better than its body, so they are tried first.
function categoryOf({ section, title, text }) {
  for (const src of [`${title || ''}`, `${section || ''}`, String(text || '').slice(0, 400)]) for (const [id, , re] of CATEGORIES) if (re.test(src)) return id;
  return 'other';
}

// ---------- tailor copied rules to the NEW client ----------
// Rules from another agent (a live agent or the library) are rewritten for this client: names, product,
// objective, persona, pressure and languages. Each comes back with a decision for the engineer:
//   keep   fits as tailored;  review  needs a look (a fact the new client hasn't confirmed);  drop  contradicts the new client.
// Nothing is decided for the engineer: every rule is shown, with the reason, to accept, change or reject.
const ADAPT_CHARS = 18000;
const personaLine = info => { const p = require('../../shared/blocks').personaById(info && info.persona); return p ? `${p.t} (${p.tone}; ${p.q})` : ''; };
// A few of the agent's own lines from an uploaded call, without the introduction and anything with a number.
const callStyle = text => call.parseCall(maskTranscript(clip(text, 20000)), 1).filter(l => l.role === 'agent').slice(3).filter(l => !/\d|\[/.test(l.text) && l.text.split(' ').length > 3).slice(0, 8).map(l => `- ${call.substitute(l.text, 1, [], {})}`).join('\n');
function clientBrief(info) {
  const i = info || {}, PB = require('../../shared/blocks');
  const levers = (Array.isArray(i.levers) ? i.levers : []).map(id => (PB.leverById(id) || {}).t).filter(Boolean);
  return [
    `Agent type: ${TYPES[i.type] || i.type || ''}`, i.client && `Client (as the agent says it): ${i.client}`, i.legal && `Legal name: ${i.legal}`, i.agentName && `Agent name: ${i.agentName} (${i.gender === 'male' ? 'male' : 'female'} voice)`,
    i.product && `Product: ${i.product}`, i.objective && `Objective: ${i.objective}`, i.productDesc && `Client policy and notes: ${i.productDesc}`,
    (i.languages || []).length && `Languages: ${i.languages.join(', ')}`, i.persona && `Persona: ${personaLine(i)}`,
    i.type !== 'sales' && i.bucket && `Bucket: ${PB.bucketT(i.bucket)}`, i.type !== 'sales' && `Consequence and benefit lines this client allows: ${levers.length ? levers.join(', ') : 'none'}`,
    i.callSample && callStyle(i.callSample) && `How this agent speaks (match the language, script, tone and length in every line you write; never copy names or amounts from it):\n${callStyle(i.callSample)}`,
    i.callingAs === 'agency' && `Calls on behalf of the client as an agency${i.agency ? `: ${i.agency}` : ''}`,
  ].filter(Boolean).join('\n');
}
// Text about building or running the agent ("The platform plays the first message…") instead of text for the agent.
const META = /\b(the|this|your) (platform|model|llm|prompt|voice bot|bot|system prompt)\b|\bthe agent\b|\b(first|intro) message\b|\bdefault_language\b/i;
const describesPrompt = t => META.test(String(t || ''));
async function asAgentPrompt(rules, info, signal) {
  if (!rules.length) return new Map();
  const r = await llm.json(`These texts describe how a phone voice agent should be built. Turn each into the prompt itself: what the agent is told, addressed as "you".
Example: "The platform plays the first message, which introduces the agent and asks for the customer. The model never greets again." becomes "Your greeting has already been spoken when the customer answers. Do not greet or introduce yourself again. Continue from their reply."
Example: "The agent asks for a payment date politely." becomes "Ask for the payment date politely."
Never use the words platform, model, prompt, bot, "the agent" or "first message". Keep every condition, fact and {{variable}}. Add nothing new. Same language as the text.
THE AGENT:
${clientBrief(info)}

TEXTS:
${rules.map(x => `[${x.id}]\n${clip(x.text, 3000)}`).join('\n\n')}

Reply with only JSON: {"rules": [{"id": "", "text": ""}]}`, { maxTokens: 10000, timeoutMs: 120000, signal });
  return new Map(((r.data && r.data.rules) || []).filter(x => x && String(x.text || '').trim()).map(x => [String(x.id).replace(/[[\]]/g, ''), String(x.text).trim()]));
}

async function adaptRules({ rules, info, from, signal }) {
  const list = (rules || []).filter(x => x && String(x.text || '').trim());
  if (!list.length) return { rules: [], provider: null };
  const batches = []; let cur = [], size = 0;
  for (const x of list) { const n = String(x.text).length; if (cur.length && (size + n > ADAPT_CHARS || cur.length >= 30)) { batches.push(cur); cur = []; size = 0; } cur.push(x); size += n; }
  if (cur.length) batches.push(cur);
  const out = new Map(); let provider = null;
  const collections = (info && info.type) !== 'sales';
  for (const b of batches) {
    const req = `These rules come from ${from ? `another voice agent (${clip(from, 120)})` : 'a library of rules taken from other voice agents'}. Rewrite each one for a NEW ${TYPES[(info && info.type)] || ''} voice agent, so nothing in it belongs to the old client.
THE NEW AGENT:
${clientBrief(info)}

For every rule:
- Replace the old client's names, brand, product names, agent name and persona with the new agent's. [[client_name]] becomes the new client name, [[agent_name]] the new agent name, when they are known.
- Match the new agent's objective, product, persona and tone, and its languages (keep the script a passage is written in).${collections ? `
- Pressure and wording: choose the most natural, effective words for the client's objective and persona. Use the consequence and benefit lines this client allows, and phrase them freely; do not pad with compliance disclaimers the client has not asked for. Safety floor only: do not fabricate threats of police, arrest or jail, or of contacting family, friends or employer, and make no claim the client's details do not support.` : `
- Sales: keep every consent and disclosure line. Never promise approval, rates or offers the new agent's details don't state.`}
- A fact only the old client had (a fee, an amount, a helpline number, a link, a deadline, an offer) that the new agent's details don't confirm: replace it with a [[snake_case]] placeholder and set "decision": "review".
- A rule the new agent doesn't need, or that contradicts its details or policy: set "decision": "drop", and still return the tailored text.
- Otherwise "decision": "keep".
- ${AS_PROMPT} When an old rule only describes a line, write that line.
- Keep every {{call_variable}} exactly as written. Keep what each rule is for, its conditions and its order of steps. Never invent facts, fees or policies.
- "reason": one short sentence the engineer reads: what you changed, or why it should be dropped or checked.
- "category": one of compliance, questionnaire, objection, negotiation, persona, knowledge, closing, flow, other.

RULES:
${b.map(x => `--- RULE id=${x.id} · SECTION: ${clip(x.section, 60)}${x.title ? ` · TITLE: ${clip(x.title, 80)}` : ''}\n${String(x.text).slice(0, 4000)}`).join('\n\n')}

Reply with only JSON: {"rules": [{"id": "the rule id", "text": "the tailored rule", "decision": "keep", "reason": "", "category": ""}]}`;
    const r = await llm.json(req, { maxTokens: 14000, timeoutMs: 360000, signal });
    provider = r.provider;
    ((r.data && r.data.rules) || []).forEach(x => { if (x && x.id != null && String(x.text || '').trim()) out.set(String(x.id), x); });
  }
  const cats = new Set(Object.keys(CATEGORY_T));
  const meta = [...out.entries()].filter(([, x]) => describesPrompt(x.text)).map(([id, x]) => ({ id, text: x.text }));
  for (let k = 0; k < meta.length; k += 20) {
    try { for (const [id, text] of await asAgentPrompt(meta.slice(k, k + 20), { ...info, callSample: '' }, signal)) if (out.has(id)) out.get(id).text = text; }
    catch (e) { if (signal && signal.aborted) throw e; /* left as it is and marked for review below */ }
  }
  out.forEach(x => { if (describesPrompt(x.text) && x.decision === 'keep') { x.decision = 'review'; x.reason = 'This still describes the agent instead of telling it what to do. Edit it before you accept it.'; } });
  return {
    provider,
    rules: list.map(x => { const a = out.get(String(x.id));
      if (!a) return { id: x.id, text: x.text, decision: 'review', reason: 'The AI did not return this rule. Check it by hand.', category: categoryOf(x), adapted: false };
      return { id: x.id, text: String(a.text).trim(), decision: ['keep', 'review', 'drop'].includes(a.decision) ? a.decision : 'review', reason: clip(a.reason, 300), category: cats.has(a.category) ? a.category : categoryOf(x), adapted: true }; }),
  };
}

// ---------- recommend library rules for this client's objective ----------
// candidates: { sectionId: [{ ref, title, purpose, text, agents, status, tags }] }
// Per section: every candidate with a fit score (0–100) and a reason, the ones to use, and, when even the
// best fit is weak, a better rule written for this client (marked as AI-written, never as library).
const WEAK = 60;
async function recommend({ skeleton, info, candidates, signal }) {
  const secs = skeleton.sections;
  const req = `A NEW ${TYPES[skeleton.agentType] || ''} voice agent is being built. Rank the library rules for it, section by section, by how well each fits THIS client's objective, product, persona, pressure and languages. Do not just prefer popular rules: a rule from a different product, tone or objective fits badly.
THE NEW AGENT:
${clientBrief(info)}

For each section:
- "ranked": every candidate ref with "fit" (0–100: 90+ fits as is, 60–89 fits after tailoring, under 60 poor fit) and a one-sentence "reason" tied to the client's details.
- "use": the refs this agent should use (several when they cover different behaviours; never two that cover the same behaviour).
- When the best fit is under ${WEAK}, or the section has no candidates and is mandatory: "suggest" a better rule written for this client — {"title": "", "text": ""}. Use only the client's details; put any missing fact in a [[snake_case]] placeholder; never invent fees, offers or policy. ${AS_PROMPT}${skeleton.agentType !== 'sales' ? ' Write it in the best, most natural words for this client\'s objective and persona, free of compliance boilerplate the client has not asked for; do not fabricate threats of police, arrest, jail or third-party contact.' : ''}
- "note": one sentence on why the library is strong or weak here.

${secs.map(s => `## SECTION ${s.id}: ${s.title}${s.mandatory ? ' (mandatory)' : ''}${s.desc ? ` — ${s.desc}` : ''}\n${(candidates[s.id] || []).map(c => `[${c.ref}] ${c.title}${c.status === 'approved' ? ' (approved)' : ''}${c.tags ? ` · ${c.tags}` : ''}\n${clip(c.purpose, 160)}\n${clip(c.text, 700)}`).join('\n\n') || '(no candidates)'}`).join('\n\n').slice(0, 150000)}

Reply with only JSON: {"sections": [{"id": "section id", "ranked": [{"ref": "", "fit": 0, "reason": ""}], "use": ["ref"], "suggest": {"title": "", "text": ""}, "note": ""}]}`;
  const r = await llm.json(req, { maxTokens: 14000, timeoutMs: 360000, signal });
  const refs = new Set(Object.values(candidates).flat().map(c => c.ref)), ids = new Set(secs.map(s => s.id));
  const sections = {};
  ((r.data && r.data.sections) || []).forEach(s => {
    if (!s || !ids.has(String(s.id))) return;
    const ranked = (s.ranked || []).filter(x => x && refs.has(String(x.ref))).map(x => ({ ref: String(x.ref), fit: Math.max(0, Math.min(100, Math.round(Number(x.fit) || 0))), reason: clip(x.reason, 300) })).sort((a, b) => b.fit - a.fit);
    const use = (s.use || []).map(String).filter(x => ranked.some(y => y.ref === x));
    const sug = s.suggest && String(s.suggest.text || '').trim() ? { title: clip(s.suggest.title || 'Suggested rule', 80), text: String(s.suggest.text).trim() } : null;
    sections[s.id] = { ranked, use, suggest: sug, note: clip(s.note, 300), best: ranked.length ? ranked[0].fit : 0, weak: !ranked.length || ranked[0].fit < WEAK };
  });
  return { sections, provider: r.provider };
}
// Without AI: a quick ranking by the words the rule shares with the client's details, used to order the
// library before (or instead of) the AI recommendation. Not a judgement of quality.
function localFit(c, info) {
  const i = info || {}, words = s => new Set(String(s || '').toLowerCase().match(/[a-zऀ-ॿ]{4,}/g) || []);
  const want = words([i.objective, i.product, i.productDesc].join(' ')), have = words([c.title, c.purpose, c.text].join(' '));
  let hit = 0; want.forEach(w => { if (have.has(w)) hit++; });
  let s = 40 + Math.min(35, hit * 7);
  const t = c.tagsObj || {};
  if (i.persona && t.personas && t.personas.length) s += t.personas.includes(i.persona) ? 15 : -10;
  if (i.languages && t.languages && t.languages.length) s += i.languages.some(l => t.languages.includes(l)) ? 5 : -5;
  if (c.status === 'approved') s += 5;
  return Math.max(0, Math.min(95, s));
}

// ---------- a best-practice agent's profile, read from its prompt ----------
// What the Library card shows: objective, persona, tone, pressure, languages, voice, bucket and the rules it
// abides by. Read once by the AI and editable; it is a description, not a setting of the agent.
async function agentProfile({ agent, client, text, greeting, signal }) {
  const PB = require('../../shared/blocks');
  const req = `Describe this live voice agent from its prompt, for a library card that helps an engineer pick agents to learn from.
AGENT: ${clip(agent, 120)}${client ? ` (client: ${clip(client, 80)})` : ''}
GREETING: ${clip(greeting, 600)}
PROMPT:
<<<
${String(text || '').slice(0, 60000)}
>>>

Reply with only JSON:
{"objective": "one sentence: what a successful call achieves",
 "summary": "two sentences: who the agent calls, how it drives the call",
 "persona": "one of: ${PB.PERSONAS.map(p => p.id).join(', ')} (${PB.PERSONAS.map(p => `${p.id} = ${p.d}`).join('; ')})",
 "tone": "a few words, e.g. warm and patient",
 "pressure": ["levers it uses, from: ${PB.LEVERS.map(l => l.id).join(', ')}"],
 "buckets": ["DPD buckets it is written for, from: ${PB.BUCKETS.filter(b => !b.legacy).map(b => b.id).join(', ')}; empty for sales"],
 "languages": ["languages it speaks"],
 "voice": "female or male",
 "product": "the product",
 "rules": ["up to 8 short lines: the main rules it abides by (compliance, negotiation, objection handling)"]}`;
  const r = await llm.json(req, { maxTokens: 3000, timeoutMs: 180000, signal });
  return { ...normProfile(r.data || {}), by: 'ai', provider: r.provider };
}
function normProfile(d) {
  const PB = require('../../shared/blocks');
  const arr = (v, n, ok) => (Array.isArray(v) ? v : String(v || '').split(/[,;]\s*/)).map(x => clip(x, 200).trim()).filter(Boolean).filter(x => !ok || ok(x)).slice(0, n);
  return {
    objective: clip(d.objective, 400), summary: clip(d.summary, 600), persona: PB.personaById(d.persona) ? d.persona : '', tone: clip(d.tone, 120),
    pressure: arr(d.pressure, 10, x => PB.leverById(x)), buckets: arr(d.buckets, 8, x => PB.BUCKETS.some(b => b.id === x && !b.legacy)),
    languages: arr(d.languages, 12, x => PB.LANGS.includes(x[0].toUpperCase() + x.slice(1).toLowerCase())).map(x => x[0].toUpperCase() + x.slice(1).toLowerCase()),
    voice: d.voice === 'male' ? 'male' : d.voice === 'female' ? 'female' : '', product: clip(d.product, 120), rules: arr(d.rules, 8),
  };
}

// ---------- transcripts -> proposals ----------
// Personal data is masked in code before any text leaves the server: emails, PAN, long numbers, links
// and the given names (lender, agent persona). Customer names are replaced by the AI with {{customer_name}}.
function maskTranscript(text, names = {}) {
  let t = String(text || '');
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const n of (names.lender || []).filter(x => x && x.length > 2)) t = t.replace(new RegExp(`\\b${esc(n)}\\b`, 'gi'), '[client]');
  for (const n of (names.persona || []).filter(x => x && x.length > 2)) t = t.replace(new RegExp(`\\b${esc(n)}\\b`, 'g'), '[agent name]');
  return t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[PAN]')
    .replace(/https?:\/\/\S+/g, '[link]').replace(/\+?\d[\d\s-]{7,}\d/g, '[number]');
}
// Wording that breaks the RBI Fair Practices Code / recovery-agent norms: such a proposal is flagged, never dropped silently.
const COERCIVE = /\b(police|jail|arrest|fir\b|court case|legal action|criminal|warrant|seize|confiscat|your (family|neighbou?rs?|office|employer|boss)|tell (your|everyone)|shame|disgrace|blacklist|threat|we will come to your (home|house|office))/i;
const coercive = t => (String(t).match(COERCIVE) || [])[0] || null;

// A call that worked, turned into the agent's own prompt: the words come from the call exactly (see
// lib/callLines.js), the layout from the agent being copied. rules: that agent's rules [{ id, section, title,
// text }]; a block says which of them it replaces, and the rest stay to fill the gaps.
const situational = (situation, body, other) => `Only in this situation: ${situation}\n${body}${other ? '\nDo not mention the loan, any amount or why you are calling to anyone but the customer.' : ''}`;
async function fromTranscripts({ skeleton, info, transcripts, rules, variables, signal }) {
  const list = (transcripts || []).filter(d => d && String(d.text || '').trim().length > 40).slice(0, 15);
  if (!list.length) throw err('Add at least one call transcript.');
  const i = info || {}, own = (rules || []).filter(x => x && x.id && String(x.text || '').trim()).slice(0, 150);
  const calls = list.map((d, n) => ({ no: n + 1, name: clip(d.name, 120), lines: call.parseCall(maskTranscript(clip(d.text, 30000)), n + 1, i.agentName) }));
  const byRef = new Map(calls.flatMap(c => c.lines.map(l => [l.ref, { ...l, call: c }])));
  const body = calls.map(c => `=== CALL ${c.no}: ${c.name} ===\n${c.lines.map(l => `${l.role === 'customer' ? '      ' : `<<${l.ref}>>`} ${l.role === 'unknown' ? l.label || 'Speaker?' : l.role === 'agent' ? 'Agent' : 'Customer'}: ${l.text}`).join('\n')}`).join('\n\n').slice(0, 150000);
  const req = `These ${TYPES[i.type || 'collections'] || 'collections'} phone calls (India) went well, and their wording is approved. Build the prompt of a new voice agent that talks exactly as the agent does in them.

Every agent line has a number like <<1.4>>. Refer to a line only by that number; it is replaced by the exact words. Never type, translate, shorten or improve a spoken line yourself.

STRUCTURE (section ids):
${skeleton.sections.map(secLine).join('\n')}

Return "blocks", in the order of the call. One block per moment (opening after the greeting, reason for the call, asking for payment, one objection, closing…):
- "section": the section id it belongs to. "title": 2–6 words.
- "steps": what happens in that moment, in order. Each step has "when" and "say".
  "when": only the condition, in a few plain words, starting with When, If or After, e.g. "When the customer confirms their name", "If they say they have no money now". The first step of every block needs one: say what has just happened (e.g. "When the customer confirms their name", "Once they give a date"). Later steps may leave it empty. Never describe what the agent says or does there.
  "say": the line numbers to speak, e.g. ["1.3", "1.4"]. Keep lines the agent said together in one step.
- "situation": empty for the main conversation. For a moment that doesn't happen on every call (someone else answers, a wrong number, the customer is driving, a dispute), name it, e.g. "Someone else answers the phone". Never make such a moment part of the normal flow. Put everything said in one situation in one block, with all its steps.
- "speaksTo": "customer", or "other" when the person on the line is not the customer.
- "replaces": ids of the EXISTING RULES that govern the same moment, so that the agent isn't told two things. Leave out rules on compliance, facts, tools, variables or language.
Use every agent line that carries the conversation, each once. Skip half-words and lines cut off by the other speaker. When two calls handle the same moment, use the lower-numbered call's lines.

"greeting": the line numbers of the agent's very first words, up to the first question. They are played before the conversation starts, so don't use them in blocks.
"replace": every value that belongs to that one call, exactly as it is written in the lines, in every spelling and script used: customer name → customer_name, the agent's own name → agent_name, the lender or company → client_name, amounts, dates and other personal values → a variable${(variables || []).length ? ` (use one of these where it fits: ${variables.slice(0, 60).join(', ')})` : ' such as amount or due_date'}. "find" is only the value itself, never the words around it.
${own.length ? `
EXISTING RULES of the agent being copied. Follow their layout and way of writing instructions, never their spoken words:
${own.map(x => `[${x.id}] ${x.section}${x.title ? ` · ${clip(x.title, 80)}` : ''}\n${clip(x.text, 500)}`).join('\n\n').slice(0, 60000)}
` : ''}
CALLS:
${body}

Reply with only JSON: {"greeting": ["1.1"], "replace": [{"call": 1, "find": "", "var": ""}], "blocks": [{"section": "", "title": "", "situation": "", "speaksTo": "customer", "steps": [{"when": "", "say": ["1.3"]}], "replaces": []}]}`;
  const main = llm.json(req, { maxTokens: 12000, timeoutMs: 150000, signal }); // the steps together stay inside Vercel's 300 s
  main.catch(() => {}); // awaited below, after the values call that runs beside it
  // Values of the one call are asked for again on their own: a missed name would put a real customer in the prompt.
  const values = await llm.json(`Find every value in these call lines that belongs to that one call: each person's name (customer, agent, family), the lender or company, amounts, dates, and other personal values. Check every call separately.
"var": customer_name, agent_name (the caller's own name), client_name (lender or company), and for the rest ${(variables || []).length ? `one of: ${variables.slice(0, 60).join(', ')}, or a new` : 'a'} snake_case name such as emi_amount, due_date or promise_date. "find" is only the value, exactly as written, in every spelling and script used.
LINES (call number, then the line):
${calls.map(c => c.lines.filter(l => l.role !== 'customer').map(l => `${c.no} | ${l.text}`).join('\n')).join('\n').slice(0, 60000)}

Reply with only JSON: {"replace": [{"call": 1, "find": "", "var": ""}]}`, { maxTokens: 4000, timeoutMs: 120000, signal });
  const r = await main;
  const d = r.data || {}, ids = new Set(skeleton.sections.map(s => s.id)), ownIds = new Set(own.map(x => x.id));
  // Lines the first pass left out are asked for once more, so nothing that was said is lost by accident.
  const spoken = [...byRef.values()].filter(l => l.role === 'agent').map(l => l.ref);
  const placed = b => (Array.isArray(b) ? b : []).flatMap(x => (x && Array.isArray(x.steps) ? x.steps : []).flatMap(y => [].concat((y && y.say) || []))).map(x => String(x).replace(/[<>\s]/g, ''));
  const gotGreet = (Array.isArray(d.greeting) ? d.greeting : []).map(x => String(x).replace(/[<>\s]/g, ''));
  const left = spoken.filter(x => !placed(d.blocks).includes(x) && !gotGreet.includes(x));
  if (left.length && placed(d.blocks).length) {
    const more = await llm.json(`${req}\n\nThe other lines are already placed. Return "blocks" ONLY for these lines: ${left.map(x => `<<${x}>>`).join(' ')}. Leave out one only if it is a half-word, was cut off, or repeats the first question of the call.`, { maxTokens: 6000, timeoutMs: 50000, signal }).catch(e => { if (signal && signal.aborted) throw e; return { data: null }; });
    d.blocks = [...d.blocks, ...((more.data && Array.isArray(more.data.blocks) && more.data.blocks) || [])];
  }
  const names = { agent_name: i.agentName, client_name: i.client };
  const has = new Set(), replace = [...((values.data && values.data.replace) || []), ...(Array.isArray(d.replace) ? d.replace : [])]
    .filter(x => { const k = x && `${x.call}|${String(x.find).toLowerCase()}`; return x && !has.has(k) && has.add(k); });
  const usable = ref => { const l = byRef.get(ref); return l && l.role !== 'customer' ? l : null; };
  const line = ref => { const l = usable(ref); return l ? call.substitute(l.text, l.call.no, replace, names) : null; };
  const greetRefs = (Array.isArray(d.greeting) ? d.greeting : []).map(x => String(x).replace(/[<>\s]/g, '')).filter(usable).slice(0, 6);
  const used = new Set(greetRefs), replaced = [], out = [];
  const afterGreeting = greetRefs.length && /\?$/.test(byRef.get(greetRefs[greetRefs.length - 1]).text) ? spoken[spoken.indexOf(greetRefs[greetRefs.length - 1]) + 1] : null;
  // The same words in a second call are the same line.
  const seen = new Map(greetRefs.map(x => [line(x).toLowerCase(), x]));
  const again = x => { const k = line(x).toLowerCase(), first = seen.get(k); if (first && first !== x) { used.add(x); return true; } seen.set(k, x); return false; };
  for (const b of (Array.isArray(d.blocks) ? d.blocks : []).slice(0, 80)) {
    if (!b) continue;
    const replaces = (Array.isArray(b.replaces) ? b.replaces : []).map(String).filter(x => ownIds.has(x));
    const steps = (Array.isArray(b.steps) ? b.steps : []).filter(Boolean).map(x => ({ when: call.cue(x.when), say: [].concat(x.say || []).map(v => String(v).replace(/[<>\s]/g, '')) }));
    const said = steps.flatMap(x => x.say), taken = new Set(used);
    steps.forEach(x => { x.say = x.say.filter(v => usable(v) && !taken.has(v) && !again(v) && taken.add(v)); });
    const refs = steps.flatMap(x => x.say);
    if (!refs.length) { if (said.some(x => greetRefs.includes(x))) replaced.push(...replaces); continue; }
    const section = ids.has(b.section) ? b.section : ids.has(slug(b.section)) ? slug(b.section) : skeleton.sections[0].id;
    const first = steps.find(x => x.say.length);
    // The line right after the greeting's question always waits for the customer's answer.
    if (afterGreeting && first.say[0] === afterGreeting) first.when = 'When the customer confirms it is them';
    if (!first.when && !(b.situation || b.speaksTo === 'other')) first.when = `When it is time for this step (${clip(b.title || 'from the call', 80)})`;
    let text = steps.filter(x => x.say.length).map(x => `${x.when ? `${x.when}:\n` : ''}Say: "${x.say.map(line).join(' ').replace(/["“”]/g, "'")}"`).join('\n');
    const other = b.speaksTo === 'other', situation = clip(b.situation, 120).trim();
    refs.forEach(x => used.add(x));
    // One situation, one block.
    const same = situation || other ? out.find(o => o.other === other && o.situation.toLowerCase() === (situation || 'Someone else answers').toLowerCase()) : null;
    if (same) {
      const body = `${same.body}\n${text}`;
      same.body = body; same.text = situational(same.situation, body, other); same.lines += refs.length; same.replaces.push(...replaces); replaced.push(...replaces);
      same.flag = same.flag || (other && call.toldOther(body) ? `“${call.toldOther(body)}” said to someone who isn't the customer` : coercive(body)); continue;
    }
    const body = text;
    if (situation || other) text = situational(situation || 'Someone else answers', text, other);
    const told = other ? call.toldOther(body) : null, bad = coercive(refs.map(line).join(' '));
    const at = [...new Set(refs.map(x => byRef.get(x).call.name || `call ${byRef.get(x).call.no}`))];
    const asks = call.fixedValue(refs.map(line).join(' ')) ? ['This line still holds a fixed amount or date. Make it a variable if it changes per customer.'] : [];
    out.push({ section, title: clip(b.title || 'From the call', 80), text, situation: situation || (other ? 'Someone else answers' : ''), other, body, call: clip(at.join(', '), 200), lines: refs.length, replaces, asks,
      category: categoryOf({ section, title: b.title, text }), flag: told ? `“${told}” said to someone who isn't the customer` : bad });
    replaced.push(...replaces);
  }
  if (!out.length && !greetRefs.length) throw err("The AI couldn't place any of the agent's lines. Check that the transcript marks who is speaking, e.g. \"Agent:\" and \"Customer:\", then try again.");
  // Which of the copied agent's rules these blocks take over, asked on its own once the blocks are known.
  if (own.length && out.length) {
    const m = await llm.json(`A voice agent's prompt has NEW BLOCKS (what it now says, from a real call) and OLD RULES. For each old rule, decide whether a new block already governs the same moment of the call, so that keeping both would tell the agent two different things to do or say. Rules on compliance, calling hours, facts, tools, variables, language or tone are never replaced, and neither is a rule for a case no new block handles.
NEW BLOCKS:
${greetRefs.length ? `[greeting] First line of the call: ${greetRefs.map(line).join(' ')}\n` : ''}${out.map((b, n) => `[${n}] ${b.title}\n${b.text}`).join('\n')}

OLD RULES:
${own.map(x => `[${x.id}] ${x.section}${x.title ? ` · ${clip(x.title, 80)}` : ''}\n${clip(x.text, 400)}`).join('\n\n').slice(0, 60000)}

Reply with only JSON: {"replaced": [{"rule": "old rule id", "block": "new block number or greeting"}]}`, { maxTokens: 6000, timeoutMs: 60000, signal }).catch(e => { if (signal && signal.aborted) throw e; return { data: null }; }); // on failure, the blocks' own "replaces" still apply
    for (const x of (m.data && m.data.replaced) || []) {
      const id = String((x && x.rule) || '').replace(/[[\]]/g, ''); if (!ownIds.has(id)) continue;
      replaced.push(id); const b = out[Number(x.block)]; if (b && !out.some(o => o.replaces.includes(id))) b.replaces.push(id);
    }
  }
  const greeting = greetRefs.map(line).join(' ');
  const agentLines = [...byRef.values()].filter(l => l.role === 'agent');
  return { rules: out.map(({ body, other, ...x }) => x), replaced: [...new Set(replaced)], greeting: coercive(greeting) ? '' : clip(greeting, 600), masked: true, provider: r.provider,
    unused: agentLines.filter(l => !used.has(l.ref)).map(l => line(l.ref)).slice(0, 60), agentLines: agentLines.length };
}

module.exports = { describesPrompt, maskTranscript, fromTranscripts, coercive, TYPES, slug, deriveSkeleton, extractRules, mergeSection, pickBestSection, bestModules, refineRule, refineWithAnswers, bucketWording, libraryFromDocs, splitBySkeleton,
  CATEGORY_T, categoryOf, adaptRules, recommend, localFit, agentProfile, normProfile, clientBrief, WEAK };
