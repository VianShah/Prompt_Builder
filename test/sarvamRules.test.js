// Lines Sarvam refuses are caught and removable before a push; variables and tools are defined for Sarvam.
const os = require('os'), path = require('path');
process.env.LLM_ORDER = 'none';
process.env.DATABASE_URL = ''; process.env.POSTGRES_URL = '';
process.env.DATA_FILE = path.join(os.tmpdir(), `pb-rules-${process.pid}.json`);
process.env.BUILDER_USERS = 'a@example.com|A|admin|test-only';
const test = require('node:test');
const assert = require('node:assert');
const { agents, calls, refuse, configs } = require('./helpers/fakeSarvam');
const PB = require('../shared/blocks');
const rules = require('../server/lib/sarvamRules');
const db = require('../server/db');
const { app, ready } = require('../server/app');

const flagged = t => rules.languageLines(t).map(l => l.text);

test('lines that choose the reply language are caught', () => {
  for (const s of ['A commitment given before a switch is carried over, restated in the new language, and never asked again.',
    'Match the customer’s language every turn.', 'The call opens in default_language.', 'Always reply in Hindi.', 'If the caller speaks Tamil, switch to Tamil.',
    'Reply in that language.', 'If the customer asks to change language, ask which one.', 'Never announce the switch.'])
    assert.deepStrictEqual(flagged(s), [s]);
});

test('style, tone and unrelated switches are left alone', () => {
  for (const s of ['Say amounts in Hindi words, never digits.', 'Hindi in Devanagari, with EMI and link in Latin script.', 'If they cannot pay in full, switch to the partial amount.',
    'Abusive language: ask once for respect.', 'Use feminine verb forms in Hindi.', 'Say the closing line in the language of the call.', 'If the phone is switched off, call back later.', 'If the customer changes the date, confirm it once.'])
    assert.deepStrictEqual(flagged(s), [], s);
});

test('removal keeps every other word, trims passing mentions and drops an emptied heading', () => {
  const t = '## Rules\n\n1. Be polite. Match the customer’s language every turn. Never threaten.\n2. Never ask twice, not after an objection, a language switch or a quick answer.\n\n## Language\n\nThe call opens in default_language. Switch when the customer uses another language.\n\n## Closing\n\nThank them.';
  assert.strictEqual(rules.removeLines(t, rules.languageLines(t)),
    '## Rules\n\n1. Be polite. Never threaten.\n2. Never ask twice, not after an objection or a quick answer.\n\n## Closing\n\nThank them.');
  assert.strictEqual(rules.removeLines('a\r\nb  c\r\n', [{ text: 'zzz' }]), 'a\r\nb  c\r\n');
});

test('the builder\'s own blocks pass its check', () => {
  for (const transfer of [true, false]) {
    const c = PB.baseCfg(); c.policy.transfer = transfer;
    for (const b of PB.BLOCKS) assert.deepStrictEqual(flagged(String(b.text(c))), [], b.id);
  }
});

test('variables get a real description; Sarvam\'s own are recognised', () => {
  assert.strictEqual(rules.describeVar('emi_amount'), 'Current EMI amount');
  assert.strictEqual(rules.describeVar('shop_visit_date'), 'Shop visit date, as DD-MMM-YYYY');
  assert.strictEqual(rules.describeVar('x', '- {{x}}: the thing itself'), 'the thing itself');
  const v = rules.variablesText('Pay {{emi_amount}} by {{current_date}}.\n- {{done}}: already explained');
  assert.match(v, /\{\{emi_amount\}\}: Current EMI amount\./); assert.match(v, /current_date.*Filled by the platform/); assert.doesNotMatch(v, /\{\{done\}\}/);
});

test('tools named in the prompt are listed; variables and outcomes are not', () => {
  const t = rules.toolsIn('Share it with send_payment_link, then call end_interaction. Look it up with get_payment_status. Use {{emi_amount}}. If busy, log wrong_number. If asked, use `call_transfer`.');
  assert.deepStrictEqual(t.map(x => [x.name, x.builtIn]).sort(), [['call_transfer', true], ['end_interaction', true], ['get_payment_status', false], ['send_payment_link', false]]);
});

// ---------- Through the app ----------
let server, cookie;
const api = async (method, p, body) => {
  const r = await fetch(`http://localhost:${server.address().port}/api${p}`, { method, headers: { 'Content-Type': 'application/json', cookie: cookie || '' }, body: body && JSON.stringify(body) });
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  return { status: r.status, body: await r.json() };
};
const START = 'You are a helpful assistant. This is the starter prompt Sarvam puts in every new agent, before anyone writes one.';
test.before(async () => {
  await ready();
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  await api('POST', '/login', { email: 'a@example.com', password: 'test-only' });
  await db.put('settings', { id: 'sarvam-token', token: 't', refreshToken: null, expiresAt: new Date(Date.now() + 3600e3).toISOString() });
  agents.push({ app_id: 'g1', name: 'Target', versions: [], draft: START });
  await db.put('agents', { id: 'g1', name: 'Target', sarvamAppId: 'g1' });
});
test.after(() => server.close());

test('a composed prompt has no language rules, explains its variables and records the outcome after the call', async () => {
  const r = await api('POST', '/library/collections/compose', { name: 'New', info: { client: 'Example Finance' }, greeting: 'Hello {{customer_name}}', tools: { disp: true },
    sections: [{ id: 'objective', title: 'Objective', rules: [{ text: 'Collect {{emi_amount}}. Always reply in Hindi.' }] }, { id: 'language', title: 'Language', rules: [{ text: 'Switch when the customer changes language.' }] }] });
  assert.strictEqual(r.status, 200, r.body.error);
  const v = await db.get('versions', r.body.versionId), p = await db.get('prompts', r.body.promptId);
  assert.doesNotMatch(v.sarvamText, /reply in Hindi|## Language/);
  assert.match(v.sarvamText, /- \{\{customer_name\}\}: Borrower name/);
  assert.match(v.openIssues[0].t, /2 lines about choosing the language/);
  assert.strictEqual(p.varDefs[0].update_post_interaction, true);
  assert.match(p.varDefs[0].post_interaction_prompt, /ptp/);
});

test('a refused prompt is caught before Sarvam, fixed in one step, approved and pushed with defined variables', async () => {
  const text = '## Rules\n\nBe polite. Match the customer’s language every turn.\n\n## Ask\n\nAsk for {{emi_amount}} today, and tell them how to pay it from the link they already have.\n\n## Language\n\nThe call opens in default_language.';
  await db.put('prompts', { id: 'p1', name: 'Mine', agentId: 'g1', cfg: {}, createdBy: 'a@example.com', varDefs: [rules.dispositionVar('collections', false)] });
  await db.put('versions', { id: 'v1', promptId: 'p1', v: '1.0', status: 'approved', titles: { rules: 'Rules', ask: 'Ask', language: 'Language' }, order: ['rules', 'ask', 'language'], sarvamText: text, history: [],
    sections: { rules: 'Be polite. Match the customer’s language every turn.', ask: 'Ask for {{emi_amount}} today, and tell them how to pay it from the link they already have.', language: 'The call opens in default_language.' } });
  calls.length = 0;
  const dry = await api('POST', '/versions/v1/push', { dryRun: true });
  assert.strictEqual(dry.status, 409); assert.strictEqual(dry.body.code, 'language_rules'); assert.strictEqual(dry.body.lines.length, 2);
  assert.ok(!calls.some(c => c[0] === 'configure_agent'), 'nothing is sent');
  assert.strictEqual((await api('POST', '/versions/v1/push', { dryRun: true, skipLanguageCheck: true })).status, 200); // Sarvam decides

  const fix = await api('POST', '/versions/v1/remove-lines', { lines: dry.body.lines });
  assert.strictEqual(fix.status, 200, fix.body.error);
  const v = await db.get('versions', fix.body.versionId);
  assert.strictEqual(v.status, 'draft'); assert.deepStrictEqual(v.order, ['rules', 'ask']);
  assert.strictEqual(v.sarvamText, '## Rules\n\nBe polite.\n\n## Ask\n\nAsk for {{emi_amount}} today, and tell them how to pay it from the link they already have.');
  assert.strictEqual((await db.get('versions', 'v1')).sarvamText, text, 'the approved version is not changed');

  await db.put('versions', { ...v, status: 'approved' });
  const out = await api('POST', `/versions/${v.id}/push`, {});
  assert.strictEqual(out.status, 200, out.body.error);
  const vars = configs[configs.length - 1].llm_config.agent_config.agent_variables;
  assert.strictEqual(vars.emi_amount.description, 'Current EMI amount');
  assert.strictEqual(vars.call_disposition.update_post_interaction, true);
});

test('a line only Sarvam objects to is read from its answer and can be removed', async () => {
  const text = 'Be polite at all times and thank them. Keep to one tongue per sentence, whatever they use.';
  await db.put('prompts', { id: 'p2', name: 'Other', agentId: 'g2', cfg: {}, createdBy: 'a@example.com' });
  agents.push({ app_id: 'g2', name: 'Two', versions: [], draft: START }); await db.put('agents', { id: 'g2', name: 'Two', sarvamAppId: 'g2' });
  await db.put('versions', { id: 'w1', promptId: 'p2', v: '1.0', status: 'approved', sections: { intro: text }, order: ['intro'], sarvamText: text, history: [] });
  refuse.detail = 'The prompt tells the agent to choose its reply language: "Keep to one tongue per sentence, whatever they use.". On a call the platform detects the caller\'s language from speech. Nothing was changed.';
  const dry = await api('POST', '/versions/w1/push', { dryRun: true });
  refuse.detail = null;
  assert.strictEqual(dry.body.code, 'language_rules'); assert.strictEqual(dry.body.fromSarvam, true);
  const fix = await api('POST', '/versions/w1/remove-lines', { lines: dry.body.lines });
  assert.strictEqual((await db.get('versions', fix.body.versionId)).sarvamText, 'Be polite at all times and thank them.');
});

test('lines Sarvam already holds do not block a push', async () => {
  const base = 'You are the agent for the recovery team, and you stay calm. Reply in that language.';
  assert.deepStrictEqual(rules.languageLines(`${base}\nThank them.`, base), []);
});
