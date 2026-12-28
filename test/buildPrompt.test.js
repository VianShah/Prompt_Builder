process.env.LLM_ORDER = 'none';
const test = require('node:test');
const assert = require('node:assert');
const cl = require('../server/lib/callLines');
const llm = require('../server/lib/llm');
const lt = require('../server/lib/libraryTasks');
const bp = require('../server/lib/buildPrompt');
const playbook = require('../server/lib/playbook');

// Everything here is invented.
const LONG = Array.from({ length: 90 }, (_, n) => `* Step ${n + 1}: wait for the answer, then go on to the next step of this flow.`).join('\n');
const REF = `Neha | Oldbank | Collections

1. Non-negotiable rules (check every turn)
* Never offer a discount or a waiver. SMS is the only channel; never offer WhatsApp.
* Never discuss the loan with anyone but the borrower. See Section 4.

2. Persona and objective
You are Neha from Oldbank. Speak with {{customer_name}} about {{overdue_amount}}.

3. Flows
3.1 Objection triage
* Name the objection, then answer it with care.
3.2 Live payment
${LONG}

4. Closing
* Thank them and call end_interaction.`;
const CALL = `**Agent (Neha):** Hello.

**Daughter:** Haan, kaun?

**Agent:** Oldbank se bol rahi hoon, Suresh ji ka 4,321 pending hai.

**Customer:** Abhi paise nahi hain. **Agent:** Discount aaj hi milega, main line pe hoon, paanch minute mein kar dijiye.`;
const info = { type: 'collections', client: 'New Lender', agentName: 'Priya', gender: 'female', languages: ['Hindi'] };
const refBlocks = () => bp.splitReference(REF).sections.flatMap(s => s.blocks.map((b, n) => ({ id: `${s.id}#${n}`, section: s.id, sectionTitle: s.title, title: b.title, text: b.text })));
async function withAI(answer, fn) { const real = llm.json; llm.json = async p => ({ data: answer(p), provider: 'stub' }); try { return await fn(); } finally { llm.json = real; } }
const learn = (compare = () => ({ techniques: [] }), extra = {}) => withAI(p => (/Compare each technique/.test(p) ? compare(p) : /Which of these things did/.test(p) ? { found: [{ id: 'third_party', turn: 3 }, { id: 'visit', turn: 99 }] }
  : /how the AGENT sounds/.test(p) ? { manner: 'warm', under_pressure: 'nonsense', address: 'ji' } : /NOT in this list/.test(p) ? { objections: [{ title: 'Asks for the branch', turn: 2 }, { title: 'No cash', turn: 4 }] }
    : { found: [{ id: 'no_money', turn: 4 }, { id: 'stay_on_line', turn: 5 }, { id: 'discount_now', turn: 5 }, { id: 'no_time', turn: 98 }, { id: 'made_up', turn: 5 }] }),
() => bp.fromCalls({ sections: [], info, transcripts: [{ name: 'Call 1', text: CALL }], rules: refBlocks(), greeting: 'Hello.', ...extra }));

test('a transcript is split by speaker, whatever the labels look like', () => {
  const l = cl.parseCall(CALL, 1);
  assert.deepStrictEqual(l.map(x => x.role).filter((x, n, a) => x !== a[n - 1]), ['agent', 'unknown', 'agent', 'customer', 'agent']);
  assert.ok(!/\*\*/.test(JSON.stringify(l)));
  assert.strictEqual(cl.parseCall('[00:01] Bot: Hi there. Customer: Yes', 2).length, 2);
  assert.strictEqual(cl.parseCall('एजेंट: नमस्ते जी।\nग्राहक: हाँ', 1)[0].role, 'agent');
  assert.strictEqual(cl.parseCall(JSON.stringify([{ role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Yes' }]), 1)[1].role, 'customer');
});

test('the reference keeps its sections, order, numbering and every word', () => {
  const r = bp.splitReference(REF), sq = t => t.replace(/\s+/g, '');
  assert.deepStrictEqual(r.sections.slice(1).map(s => s.title), ['1. Non-negotiable rules (check every turn)', '2. Persona and objective', '3. Flows', '4. Closing']);
  assert.strictEqual(sq(r.sections.slice(1).map(s => s.title + s.blocks.map(b => b.text).join('')).join('')), sq(REF.split('\n').slice(2).join('')));
  assert.ok(r.sections[3].blocks.length > 2, 'a long flow is divided, between lines');
  assert.ok(r.sections[3].blocks.every(b => /[.e]$/.test(b.text)));
  assert.strictEqual(bp.splitReference('Just one paragraph.\nAnd a second line.'), null);
});

test('faults of the reference are named, and a sound one has none', () => {
  assert.deepStrictEqual(bp.checkReference(bp.splitReference(REF)), []);
  const bad = bp.checkReference(bp.splitReference(REF.replace('See Section 4', 'See Section 12').replace('answer it with care.', 'answer it with the greatest care, and then make sure that the')));
  assert.match(bad.join(' '), /section 12/); assert.match(bad.join(' '), /mid-sentence/);
});

test('tailoring only edits: a variable is never lost and unknown text is ignored', async () => {
  const blocks = [{ id: 'b1', title: '', text: 'You are from Oldbank. Oldbank is a lender. Ask for {{overdue_amount}}. Speak in Devanagari.' }];
  const r = await withAI(() => ({ edits: [{ id: 'b1', find: 'Oldbank', replace: 'New Lender', why: 'name' }, { id: 'b1', find: 'Ask for {{overdue_amount}}.', replace: 'Ask.' }, { id: 'b1', find: 'not there', replace: 'x' }, { id: 'b1', find: 'Speak in Devanagari.', replace: 'Speak Hindi.' }] }), () => bp.tailorReference({ blocks, info, from: 'x' }));
  assert.strictEqual(r.changed.get('b1').text, 'You are from New Lender. New Lender is a lender. Ask for {{overdue_amount}}. Speak in Devanagari.');
});

test('the call adds instructions, never its own lines, and the reference stays whole', async () => {
  const r = await learn(), blocks = refBlocks(), added = r.edits.map(e => e.text.slice(blocks.find(b => b.id === e.id).text.length)).join('\n');
  r.edits.forEach(e => assert.ok(e.text.startsWith(blocks.find(b => b.id === e.id).text)));
  assert.match(added, /No money right now/); assert.match(r.edits.flatMap(e => e.items).find(x => x.title === 'No money right now').ev, /Discount aaj hi/, 'the answer to the customer is the evidence'); assert.match(added, /Stay on the line/); assert.match(added, /Manner/);
  assert.doesNotMatch(added, /Suresh|Oldbank|4,321|Daughter|Agent:|Hello|Samajh raha/);
  assert.ok(!/Busy or about to leave/.test(added), 'a turn that is not in the call is no evidence');
  assert.strictEqual(r.greeting, '{{customer_name}} ji, this is Priya calling from New Lender.');
  assert.ok(!r.edits.some(e => /^non/.test(e.id)), 'nothing goes into the rules');
});

test('what a rule forbids or a call did wrong is left out and said', async () => {
  const r = await learn(), out = r.leftOut.map(x => x.what + x.why).join(' ');
  assert.match(out, /Reduced amount as the reason.*does not allow a discount/); assert.match(out, /someone other than the customer.*RBI/); assert.doesNotMatch(out, /visit/);
  assert.deepStrictEqual(r.alsoAsked.map(x => x.what), ['Asks for the branch'], 'one that is handled is not listed');
});

test('"already covered" counts only with words that are in the reference', async () => {
  const say = quote => () => ({ techniques: [{ id: 'no_money', status: 'covered', quote }] });
  assert.strictEqual((await learn(say('then answer it with care'))).covered.length, 1);
  assert.strictEqual((await learn(say('words that are nowhere in it'))).covered.length, 0);
  assert.strictEqual((await learn(() => say('then answer it with care')().techniques)).covered.length, 1, 'a bare list is read too');
});

test('every playbook text is safe to put into a prompt', () => {
  assert.strictEqual(new Set(playbook.COLLECTIONS.map(t => t.id)).size, playbook.COLLECTIONS.length);
  for (const t of playbook.COLLECTIONS) { const all = [...t.lines, t.hi, t.rom].filter(Boolean).join('\n');
    assert.ok(!lt.coercive(all), t.id); assert.ok(!/₹|\d|\b(she|he|her|his)\b/i.test(all), t.id); assert.strictEqual(!!t.hi, !!t.rom, t.id); }
});

test('a greeting names the agent and the lender, and says nothing about money', () => {
  assert.ok(bp.goodGreeting('{{customer_name}} ji, this is Priya calling from New Lender.', info));
  assert.strictEqual(bp.goodGreeting('Hello.', info), ''); assert.strictEqual(bp.goodGreeting('This is Priya from New Lender about your loan.', info), '');
});

test('text that describes the prompt is recognised', () => {
  assert.ok(lt.describesPrompt('The platform plays the first message before the model speaks.'));
  assert.ok(!lt.describesPrompt('Ask for the date and mode of payment.'));
});
