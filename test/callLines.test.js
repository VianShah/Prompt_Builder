process.env.LLM_ORDER = 'none';
const test = require('node:test');
const assert = require('node:assert');
const cl = require('../server/lib/callLines');
const llm = require('../server/lib/llm');
const lt = require('../server/lib/libraryTasks');

const CALL = `Agent: Hello, kya meri baat Ramesh ji se ho rahi hai?
Customer: Haan bol raha hoon.
Agent: Main Neha bol rahi hoon, Oldbank ki recovery team se. Aapka Rs. 4,500 ka EMI pending hai.
Customer: Abhi paise nahi hain.
Agent: Main samajhti hoon Ramesh ji. Aaj shaam tak kitna arrange ho sakta hai?
Customer: Beta ghar pe nahi hai.
Agent: Ramesh ji kab tak ghar aayenge? Unka loan baaki hai.`;
const skeleton = { sections: [{ id: 'introduction', title: 'Introduction' }, { id: 'objections', title: 'Objections' }] };
const info = { type: 'collections', client: 'New Lender', agentName: 'Priya' };
const replace = [{ call: 1, find: 'Ramesh', var: 'customer_name' }, { call: 1, find: 'Neha', var: 'agent_name' }, { call: 1, find: 'Oldbank', var: 'client_name' }, { call: 1, find: '4,500', var: 'emi_amount' }];
async function build(blocks, extra = {}) {
  const real = llm.json; let prompt = '';
  llm.json = async p => { prompt = p; return { data: { greeting: ['1.1'], replace, blocks }, provider: 'stub' }; };
  try { return { ...(await lt.fromTranscripts({ skeleton, info, transcripts: [{ name: 'Call 1', text: CALL }], ...extra })), prompt }; } finally { llm.json = real; }
}

test('a call is split into numbered lines with the speaker', () => {
  const l = cl.parseCall(CALL, 1);
  assert.strictEqual(l[0].ref, '1.1'); assert.strictEqual(l[0].role, 'agent'); assert.strictEqual(l[1].role, 'customer');
  assert.ok(l.some(x => x.text === 'Aapka Rs. 4,500 ka EMI pending hai.'), 'Rs. does not end a sentence');
  assert.strictEqual(cl.parseCall('[00:01] Bot: Hi there. Customer: Yes', 2).length, 2);
  assert.strictEqual(cl.parseCall('एजेंट: नमस्ते जी।\nग्राहक: हाँ', 1)[0].role, 'agent');
  assert.strictEqual(cl.parseCall(JSON.stringify([{ role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Yes' }]), 1)[1].role, 'customer');
});

test('the prompt holds the exact words of the call, with only the call\'s own values replaced', async () => {
  const r = await build([{ section: 'introduction', title: 'Who is calling', steps: [{ when: 'When the customer confirms their name', say: ['1.3', '<<1.4>>'] }], replaces: ['a', 'zzz'] }], { rules: [{ id: 'a', section: 'introduction', text: 'The platform plays the first message.' }] });
  assert.strictEqual(r.greeting, 'Hello, kya meri baat {{customer_name}} ji se ho rahi hai?');
  assert.strictEqual(r.rules[0].text, 'When the customer confirms it is them:\nSay: "Main Priya bol rahi hoon, New Lender ki recovery team se. Aapka Rs. {{emi_amount}} ka EMI pending hai."');
  assert.deepStrictEqual(r.replaced, ['a']);
  assert.ok(!/Ramesh|Neha|Oldbank/.test(JSON.stringify([r.rules, r.greeting])));
  assert.ok(r.unused.length && !r.unused.join(' ').includes('Ramesh'));
});

test('the cue is a bare condition; speech or a description the AI adds is cut', async () => {
  const r = await build([{ section: 'objections', title: 'No money', steps: [{ when: 'If they have no money, say "Good morning sir, pay your dues"', say: ['1.6'] }, { when: 'Confirm the date politely', say: ['1.7'] }] }]);
  assert.strictEqual(r.rules[0].text, 'If they have no money:\nSay: "Main samajhti hoon {{customer_name}} ji."\nSay: "Aaj shaam tak kitna arrange ho sakta hai?"');
});

test('a line for someone else is situational, and telling them about the loan is flagged', async () => {
  const last = cl.parseCall(CALL, 1).filter(l => l.role === 'agent').slice(-2).map(l => l.ref);
  const r = await build([{ section: 'introduction', title: 'Family', situation: 'Someone else answers', speaksTo: 'other', steps: [{ when: '', say: last }] }]);
  assert.match(r.rules[0].text, /^Only in this situation: Someone else answers/); assert.match(r.rules[0].text, /Do not mention the loan/);
  assert.match(r.rules[0].flag, /loan/);
});

test('a line is used once, and a customer line is never spoken by the agent', async () => {
  const r = await build([{ section: 'introduction', title: 'A', steps: [{ when: '', say: ['1.3'] }] }, { section: 'objections', title: 'B', steps: [{ when: '', say: ['1.3', '1.2'] }] }]);
  assert.strictEqual(r.rules.length, 1);
});

test('a name the AI missed is still replaced, and "ji" stays', () => {
  assert.strictEqual(cl.substitute('Achha beta, Suresh ji kab aayenge? Haan ji. Theek hai ji.', 1, [], {}), 'Achha beta, {{customer_name}} ji kab aayenge? Haan ji. Theek hai ji.');
  assert.strictEqual(cl.substitute('Ramesh ji, suniye', 1, [{ call: 1, find: 'Ramesh ji', var: 'customer_name' }], {}), '{{customer_name}} ji, suniye');
  assert.ok(cl.fixedValue('10 December ko')); assert.ok(!cl.fixedValue('Rs. {{total_due}} pending hai'));
});

test('text that describes the prompt is recognised', () => {
  assert.ok(lt.describesPrompt('The platform plays the first message before the model speaks.'));
  assert.ok(!lt.describesPrompt('Ask for the date and mode of payment.'));
});

test('one situation is one block, and repeated words are used once', async () => {
  const at = t => cl.parseCall(CALL, 1).find(l => l.text.startsWith(t)).ref;
  const step = t => ({ section: 'introduction', title: 'Other', situation: 'Wrong person', steps: [{ when: '', say: [at(t)] }] });
  const r = await build([step('Ramesh ji kab'), step('Main samajhti')], { transcripts: [{ name: 'Call 1', text: CALL }] });
  assert.strictEqual(r.rules.length, 1); assert.strictEqual(r.rules[0].text.match(/Say:/g).length, 2); assert.strictEqual(r.rules[0].body, undefined);
});
