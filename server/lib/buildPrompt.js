// A new agent's prompt from an agent that works plus calls that went well.
//   The reference agent gives the layout, the rules and the flows. Its text is kept whole, in its own order and
//   numbering: the AI only returns small find/replace edits, so nothing is retyped, shortened or lost.
//   The calls give the opening, persona, objection handling, rebuttals and negotiation. The AI says which techniques
//   a call shows and points to the line; the instructions come from lib/playbook.js, never from the call's own lines.
const llm = require('./llm');
const call = require('./callLines');
const lt = require('./libraryTasks');
const playbook = require('./playbook');

const clip = (s, n) => String(s || '').slice(0, n);
// Over 8000 the model answers without reasoning first (lib/llm.js). On prompts this long, reasoning uses up the whole reply.
const FAST = 8100;
const stopped = (e, signal) => e.code === 'cancelled' || (signal && signal.aborted);
// The model sometimes answers with the bare list instead of the object asked for.
const listOf = (r, key) => { const d = r && r.data, l = Array.isArray(d) ? d : d && d[key]; return (Array.isArray(l) ? l : []).filter(Boolean); };
const chars = list => list.reduce((n, x) => n + x.text.length, 0);

// ---------- the reference, in its own sections ----------
const BLOCK = 3500;
const mdHead = l => { const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(l); return m ? { level: m[1].length, title: m[2].replace(/\*\*/g, '').trim() } : null; };
// "7. After identity is confirmed: the opener", "6.1 Routing": short, numbered, and not a sentence.
const numHead = l => { const m = /^(\d{1,2}(?:\.\d{1,2})*)[.)]?\s+(\S.{1,90})$/.exec(l.trim()); return m && !/[.!?।:;,]$|[.!?।]\s/.test(m[2]) ? { level: m[1].split('.').length, title: l.trim() } : null; };
const boldHead = l => { const m = /^\*\*([^*]{3,90}?):?\*\*:?\s*$/.exec(l.trim()); return m ? { level: 1, title: m[1].trim() } : null; };

// -> { sections: [{ id, title, blocks: [{ title, text }] }] } or null when the text has no headings of its own.
function splitReference(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const heads = [mdHead, numHead, boldHead].map(f => lines.map(f)).find(h => h.filter(Boolean).length >= 3);
  if (!heads) return null;
  const count = {}; heads.filter(Boolean).forEach(h => { count[h.level] = (count[h.level] || 0) + 1; });
  const levels = Object.keys(count).map(Number).sort((a, b) => a - b), top = levels.find(l => count[l] >= 3) || levels[levels.length - 1];
  const sections = [], ids = new Set();
  const open = title => { let id = lt.slug(title.replace(/^[\d.)\s]+/, '')); for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`; ids.add(id); sections.push({ id, title, blocks: [{ title: '', lines: [] }] }); };
  lines.forEach((l, i) => {
    const h = heads[i];
    if (h && h.level === top) return open(h.title);
    if (!sections.length) { if (!l.trim()) return; open('About this agent'); }
    const s = sections[sections.length - 1];
    if (h && h.level > top) s.blocks.push({ title: h.title, lines: [l] });
    else s.blocks[s.blocks.length - 1].lines.push(l);
  });
  for (const s of sections) s.blocks = s.blocks.map(b => ({ title: b.title, text: b.lines.join('\n').trim() })).filter(b => b.text).flatMap(splitLong);
  return { sections: sections.filter(s => s.blocks.length) };
}
// A long block is divided between lines, never inside one.
function splitLong(b) {
  if (b.text.length <= BLOCK) return [b];
  const out = []; let cur = '';
  for (const l of b.text.split('\n')) { if (cur && cur.length + l.length > BLOCK) { out.push(cur.trim()); cur = ''; } cur += (cur ? '\n' : '') + l; }
  if (cur.trim()) out.push(cur.trim());
  return out.map((text, i) => ({ title: i ? `${b.title || 'Part'} (${i + 1})`.replace(/^Part \(/, '(') : b.title, text }));
}

// ---------- tailoring the reference to the new client: edits only ----------
// blocks: [{ id, title, text }] -> Map(id -> { text, edits, reason, decision }) for the blocks that change.
async function tailorReference({ blocks, info, from, signal }) {
  const batches = []; let cur = [];
  for (const b of blocks) { if (cur.length && chars(cur) + b.text.length > 12000) { batches.push(cur); cur = []; } cur.push(b); }
  if (cur.length) batches.push(cur);
  const out = new Map(); let provider = null, failed = 0;
  const one = async list => {
    const r = await llm.json(`This is part of the prompt of a voice agent that works (${clip(from, 120)}). It is being reused for a NEW agent. Find only what is wrong for the new agent, and give the smallest edits that fix it.
THE NEW AGENT:
${lt.clientBrief(info)}

Edit only: a name, brand, product, gender form or language that belongs to the old agent, and a policy that plainly contradicts the new agent's details above. Leave everything else exactly as it is, including style, order, numbers, variables, tools and rules you would have written differently. Most blocks need no edit.
"find" is copied character for character from the block, as short as possible but unique in it (never over 200 characters). "replace" is what goes there.

${list.map(b => `[${b.id}]${b.title ? ` ${b.title}` : ''}\n${b.text}`).join('\n\n')}

Reply with only JSON: {"edits": [{"id": "", "find": "", "replace": "", "why": "a few words"}]}`, { maxTokens: FAST, timeoutMs: 80000, signal });
    provider = r.provider;
    for (const e of listOf(r, 'edits')) {
      const b = e && list.find(x => x.id === String(e.id).replace(/[[\]]/g, '')), find = String((e && e.find) || ''), rep = String((e && e.replace) || '');
      if (!b || find.trim().length < 2 || find.length > 400 || find === rep || rep.length > find.length + 400) continue;
      const have = out.get(b.id) || { text: b.text, reasons: [] };
      // A short name is changed everywhere in the block; anything longer has to be found exactly once.
      const n = have.text.split(find).length - 1;
      if (!n || (n > 1 && find.length > 40) || protect(find, rep)) continue;
      have.text = have.text.split(find).join(rep); if (e.why) have.reasons.push(clip(e.why, 120)); out.set(b.id, have);
    }
  };
  await Promise.all(Array.from({ length: 4 }, async () => { while (batches.length) { const b = batches.shift(); try { await one(b); } catch (e) { if (stopped(e, signal)) throw e; failed++; } } }));
  return { changed: out, provider, failed };
}
// An edit may not drop a variable, a tool name, a disposition or the script a language is written in.
const TOKENS = /\{\{\s*\w+\s*\}\}|\[\[\s*\w+\s*\]\]|\b[a-z]+(?:_[a-z0-9]+)+\b|\b(?:Devanagari|Roman|Latin) *(?:script)?\b/g;
const protect = (before, after) => (before.match(TOKENS) || []).some(t => !after.includes(t));

const words = s => String(s || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
// Things a call may have used that the reference's own rules forbid ("Never offer WhatsApp", "No waiver").
const DELICATE = ['WhatsApp', 'Paytm', 'Google Pay', 'PhonePe', 'net banking', 'cash', 'discount', 'waiver', 'waive', 'settlement', 'screenshot'];
const NO = /\b(never|not|no|don't|cannot|can't|without)\b/i;
const forbidden = text => { const no = String(text).split(/(?<=[.!?।])\s+|\n/).filter(l => NO.test(l)).join('\n'); return DELICATE.filter(w => new RegExp(`\\b${w}\\b`, 'i').test(no)); };

// ---------- the calls, as instructions ----------
const PLACE = { persona: /persona|role|voice|style|tone/i, opening: /open|introduc|identity|greet/i, objection: /objection|triage|quick answer|special|other situation/i, rebuttal: /persua|rebut|objection|carrot/i, negotiation: /persua|negotiat|ladder|defer|payment/i, payment: /live|agrees to pay|payment|link/i, closing: /closing|ending|end of call|wrap/i };
const isRuleBlock = b => /non.?negotiable|complian|never|must not|disposition|tools?\b|variables?|inputs/i.test(`${b.sectionTitle} ${b.title}`);
// Not a place for what a call teaches: rules, inputs, and flows for other people or settled cases.
const open = b => !isRuleBlock(b) && !/not the (borrower|customer|account)|wrong.?party|third|variant|already paid|dispute|dates? and time/i.test(`${b.sectionTitle} ${b.title}`);
const bad = (code, publicMessage) => Object.assign(new Error(code), { code: 'invalid_json', publicMessage });

// rules: [{ id, section, sectionTitle, title, text }] = the prompt so far, in order (the reference's blocks).
// -> { edits: [{ id, text, items }], added, greeting, covered, alsoAsked, leftOut, provider }
async function fromCalls({ sections, info, transcripts, rules, greeting, signal }) {
  const list = (transcripts || []).filter(d => d && String(d.text || '').trim().length > 40).slice(0, 8);
  if (!list.length) throw bad('no transcript', 'Add at least one call transcript.');
  const i = info || {}, blocks = (rules || []).filter(x => x && x.id && String(x.text || '').trim()).map((x, n) => ({ id: `b${n + 1}`, ref: String(x.id), section: String(x.section || ''), text: String(x.text), sectionTitle: String(x.sectionTitle || x.section || ''), title: String(x.title || '') }));
  // Turns, numbered, so that the AI can point at one and this code can check that it is there.
  const turns = [];
  list.forEach((d, n) => { for (const l of call.parseCall(lt.maskTranscript(clip(d.text, 40000)), n + 1, i.agentName)) { const last = turns[turns.length - 1]; if (last && last.call === n + 1 && last.role === l.role && last.label === l.label) last.text += ` ${l.text}`; else turns.push({ call: n + 1, name: clip(d.name, 80), role: l.role, label: l.label, text: l.text }); } });
  turns.forEach((t, n) => { t.no = n + 1; });
  const mine = turns.filter(t => t.role === 'agent');
  if (!mine.length) throw bad('no agent lines', 'No line in the transcript is marked as the agent\'s. Mark who is speaking, e.g. "Agent:" and "Customer:", then build again.');
  const said = clip(turns.map(t => `${t.no}| ${t.role === 'agent' ? 'AGENT' : t.role === 'customer' ? 'Customer' : `Other person${t.label ? ` (${t.label})` : ''}`}: ${t.text}`).join('\n'), 90000);
  const book = playbook.COLLECTIONS.filter(t => i.type !== 'sales' || ['who_is_this', 'no_time', 'answer_then_ask', 'new_reason', 'bring_back'].includes(t.id));
  const failed = [], soft = ask => ask().catch(e => { if (stopped(e, signal)) throw e; return ask(); }).catch(e => { if (stopped(e, signal)) throw e; failed.push(e); return { data: null }; });
  const ask = (text, reply) => soft(() => llm.json(`${text}\n\nCALLS (turn number, speaker, words):\n${said}\n\nReply with only JSON: ${reply}`, { maxTokens: FAST, timeoutMs: 40000, signal }));
  const pick = (what, items) => ask(`Read these ${i.type === 'sales' ? 'sales' : 'loan collections'} phone calls. ${what} For each item below that you clearly find, give its id and the number of the AGENT turn that shows it best. Leave out everything you do not find. Never guess.\n\nITEMS:\n${items.map(t => `${t.id}: ${t.see}`).join('\n')}`, '{"found": [{"id": "", "turn": 1}]}');
  const half = Math.ceil(book.length / 2);
  const [a, b2, never, who, extra] = await Promise.all([
    pick('What does the agent do to get the result?', book.slice(0, half)), pick('What does the agent do to get the result?', book.slice(half)),
    pick('Which of these things did the agent do?', playbook.NEVER),
    ask(`Describe how the AGENT sounds in these calls. Choose one word for each.\nmanner: ${Object.keys(playbook.PERSONA.manner).join(', ')}\nunder_pressure (how it reacts to doubt and interruptions): ${Object.keys(playbook.PERSONA.under_pressure).join(', ')}\naddress (how it addresses people): ${Object.keys(playbook.PERSONA.address).join(', ')}`, '{"manner": "", "under_pressure": "", "address": ""}'),
    ask(`Which doubts, questions or excuses did the other person raise that are NOT in this list?\n${book.filter(t => t.kind === 'objection').map(t => `- ${t.title}`).join('\n')}\nGive at most 3, only ones that other customers would raise too.`, '{"objections": [{"title": "2 to 6 words", "turn": 1}]}'),
  ]);
  if (!a.data && !b2.data) throw failed[0];
  const at = n => turns.find(t => t.no === Number(n)), agentAt = n => { const t = at(n); return t && t.role === 'agent' ? t : null; };
  const heard = t => `“${clip(t.text, 160)}${t.text.length > 160 ? '…' : ''}”`;
  // Pointed at the customer's words: what counts is how the agent answered them.
  const answer = n => { const t = at(n), next = t && t.role !== 'agent' && turns[t.no]; return next && next.role === 'agent' && next.call === t.call ? next.no : n; };
  const found = (r, strict) => listOf(r, 'found').map(x => (strict ? x : { ...x, turn: answer(x.turn) })).filter(x => agentAt(x.turn));
  // A threat or a visit is never the example of how to do something well.
  const wrong = new Set(found(never, true).filter(x => ['visit', 'threat'].includes(x.id)).map(x => Number(x.turn)));
  const all = blocks.map(b => b.text).join('\n'), banned = forbidden(all), nagari = (all.match(/[\u0900-\u097f]/g) || []).length > 20, hindi = !(i.languages || []).length || i.languages.includes('Hindi');
  const form = t => t.replace(/\{([^|{}]+)\|([^|{}]+)\}/g, (_, f, m) => (i.gender === 'male' ? m : f));
  const leftOut = [], parts = [], seen = new Set();
  const w = (Array.isArray(who.data) ? who.data[0] : who.data) || {}, traits = Object.entries(playbook.PERSONA).map(([k, v]) => v[w[k]]).filter(Boolean);
  if (traits.length) parts.push({ id: 'persona', kind: 'persona', title: 'Manner', lines: traits, ev: 'How the agent sounds in your call.' });
  for (const x of [...found(a), ...found(b2)]) {
    const t = book.find(y => y.id === x.id); if (!t || seen.has(t.id) || (wrong.has(Number(x.turn)) && t.kind === 'rebuttal')) continue; seen.add(t.id);
    const no = (t.needs || []).find(n => banned.includes(n)); if (no) { leftOut.push({ what: `${t.title}. Heard: ${heard(at(x.turn))}`, why: `The agent you copied does not allow a ${no}.` }); continue; }
    const tone = hindi && (nagari ? t.hi : t.rom);
    parts.push({ id: t.id, kind: t.kind, title: t.title, lines: [...t.lines, ...(tone ? [`Tone (match the register, not the words): “${form(tone)}”`] : [])], ev: `Heard: ${heard(at(x.turn))}` });
  }
  for (const x of found(never, true)) { const t = playbook.NEVER.find(y => y.id === x.id); if (t && !seen.has(t.id)) { seen.add(t.id); leftOut.push({ what: `${t.what} Heard: ${heard(at(x.turn))}`, why: t.why }); } }
  // Raised in the call, with no instruction in the playbook: named for the engineer, not written by the AI.
  const handled = new Set([...found(a), ...found(b2)].filter(x => (book.find(t => t.id === x.id) || {}).kind === 'objection').map(x => Number(x.turn)));
  const alsoAsked = listOf(extra, 'objections').filter(x => x.title && !handled.has(Number(answer(x.turn))) && at(x.turn) && at(x.turn).role !== 'agent').slice(0, 3).map(x => ({ what: clip(x.title, 60), ev: `Heard: ${heard(at(x.turn))}` }));
  if (!parts.length) throw bad('nothing found', 'The AI found nothing to learn in this call. Check that the transcript is complete and marks who is speaking, then try again.');
  const provider = a.provider || b2.provider, greet = goodGreeting(greeting, i) || (i.agentName && i.client ? `{{customer_name}} ji, this is ${i.agentName} calling from ${i.client}.` : String(greeting || ''));
  const bullet = (all.match(/^\s*([*•-])\s/m) || [, '*'])[1], sub = /^(#{2,6})\s/m.exec(all);
  const text = p => `${sub ? `${sub[1]} ` : ''}${p.title}\n${p.lines.map(l => `${bullet} ${l}`).join('\n')}`;
  const fits = p => blocks.filter(b => open(b) || p.kind === 'closing').find(b => PLACE[p.kind].test(b.title)) || blocks.filter(b => open(b) || p.kind === 'closing').find(b => PLACE[p.kind].test(b.sectionTitle)) || blocks.filter(open).pop() || blocks[blocks.length - 1];
  if (!blocks.length) return { edits: [], added: parts.map(p => ({ section: ((sections || []).find(s => PLACE[p.kind].test(s.title)) || (sections || [])[0] || {}).id, title: p.title, text: text(p).split('\n').slice(1).join('\n'), ev: p.ev })), greeting: greet, covered: [], alsoAsked, leftOut, provider };

  // The reference already says much of this. What it says stays; only what is new goes in, at the end of its place.
  // Read three times at once: one reading alone now and then misses what the prompt already has.
  const compare = () => soft(() => llm.json(`A voice agent has this PROMPT. Below it are TECHNIQUES learnt from a good call. Compare each technique with the prompt.
- "covered": the prompt already tells the agent to do this, even in other words. Give in "quote" 4 to 10 words copied exactly from the prompt that say it.
- "conflict": following it would break a line of the prompt. Give that line's words in "quote".
- "new": the prompt does not say it. Give in "block" the id of the place where it belongs.

PROMPT:
${clip(blocks.map(b => `[${b.id}] ${b.sectionTitle}${b.title ? ` › ${b.title}` : ''}\n${b.text}`).join('\n\n'), 110000)}

TECHNIQUES:
${parts.map(p => `(${p.id}) ${p.title}: ${p.lines.filter(l => !/^Tone/.test(l)).join(' ')}`).join('\n')}

Reply with only JSON, one entry per technique: {"techniques": [{"id": "", "status": "new", "quote": "", "block": ""}]}`, { maxTokens: FAST, timeoutMs: 50000, signal }));
  const reads = (await Promise.all([compare(), compare(), compare()])).map(m => listOf(m, 'techniques'));
  const flat = t => words(t).join(' '), whole = flat(all), covered = [], ops = new Map();
  for (const p of parts) {
    const said2 = reads.map(l => l.find(x => String(x.id).replace(/[()]/g, '') === p.id)).filter(Boolean);
    // Believed only when the quoted words really are in the prompt.
    const real = x => { const q = words(x.quote); return (q.length === 4 && whole.includes(q.join(' '))) || q.some((_, k) => k + 5 <= q.length && whole.includes(q.slice(k, k + 5).join(' '))); };
    const v = said2.find(x => x.status === 'conflict' && real(x) && NO.test(x.quote)) || said2.find(x => x.status !== 'new' && real(x)) || said2.find(x => x.status === 'new') || {};
    if (v.status === 'covered' || (v.status === 'conflict' && !NO.test(v.quote))) { covered.push({ what: p.title, where: clip(v.quote, 160), ev: p.ev }); continue; }
    if (v.status === 'conflict') { leftOut.push({ what: `${p.title}. ${p.ev}`, why: `The agent you copied says otherwise: “${clip(v.quote, 160)}”.` }); continue; }
    const to = blocks.find(b => b.id === String(v.block).replace(/[[\]]/g, '')), ok = to && (open(to) || (p.kind === 'closing' && !/disposition/i.test(to.title))) && PLACE[p.kind].test(`${to.sectionTitle} ${to.title}`);
    const b = ok ? to : fits(p); ops.set(b, [...(ops.get(b) || []), p]);
  }
  return { edits: [...ops].map(([b, ps]) => ({ id: b.ref, text: `${b.text}\n\n${ps.map(text).join('\n\n')}`, items: ps.map(p => ({ title: p.title, kind: p.kind, ev: p.ev, text: text(p) })) })), added: [], greeting: greet, covered, alsoAsked, leftOut, provider };
}
// A greeting that says who is calling and for whom, and nothing about money before the person is known.
function goodGreeting(t, i) {
  const s = String(t || '').replace(/\s+/g, ' ').trim(), sq = x => String(x || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  if (!s || s.length > 300 || !i.agentName || !i.client || !sq(s).includes(sq(i.agentName)) || !sq(s).includes(sq(i.client))) return '';
  return call.toldOther(`"${s}"`) ? '' : s;
}

// What is wrong in the reference itself, for the engineer: a pointer to a section that isn't there, text that
// stops mid-sentence. Shown, never changed.
function checkReference(ref) {
  const out = [], blocks = ref.sections.flatMap(s => s.blocks.map(b => ({ ...b, section: s.title }))), all = blocks.map(b => b.text).join('\n');
  const nums = new Set([...ref.sections.map(s => s.title), ...blocks.map(b => b.title)].map(t => (/^(\d{1,2}(?:\.\d{1,2})*)/.exec(t || '') || [])[1]).filter(Boolean));
  const gone = [...new Set([...all.matchAll(/\b[Ss]ections? (\d{1,2}(?:\.\d{1,2})?)/g)].map(m => m[1]))].filter(n => !nums.has(n));
  if (gone.length) out.push(`It points to section ${gone.join(', ')}, which ${gone.length > 1 ? 'are' : 'is'} not in the prompt.`);
  const ends = all.split('\n').filter(l => l.trim().length > 60), full = l => /[.!?।:;)”"'\]}*|]\s*$/.test(l);
  if (ends.length && ends.filter(full).length / ends.length > 0.7) blocks.forEach(b => { const l = b.text.split('\n').pop(); if (l.length > 60 && !full(l)) out.push(`“${b.title || b.section}” seems to stop mid-sentence: “…${l.slice(-50)}”.`); });
  const seen = new Set(); blocks.forEach(b => { const k = b.text.replace(/\s+/g, ' '); if (k.length > 200 && seen.has(k)) out.push(`“${b.title || b.section}” is in the prompt twice.`); seen.add(k); });
  return out.slice(0, 12);
}

module.exports = { checkReference, splitReference, tailorReference, fromCalls, goodGreeting };
