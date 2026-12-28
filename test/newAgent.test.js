// An agent just made in Sarvam: it shows in the list, can be linked, and the prompt can be pushed to it.
const os = require('os'), path = require('path');
process.env.LLM_ORDER = 'none';
process.env.DATABASE_URL = ''; process.env.POSTGRES_URL = '';
process.env.DATA_FILE = path.join(os.tmpdir(), `pb-newagent-${process.pid}.json`);
process.env.BUILDER_USERS = 'a@example.com|A|admin|test-only';
const test = require('node:test');
const assert = require('node:assert');
const { agents, calls } = require('./helpers/fakeSarvam');
const db = require('../server/db');
const { app, ready } = require('../server/app');

const STARTER = 'You are a helpful assistant. This is the starter prompt Sarvam puts in every new agent, before anyone writes one.';
const PROMPT = 'You are Priya from the recovery team. Confirm who you are speaking to before you mention the loan. Be polite at all times.';
let server, cookie;
const api = async (method, p, body) => {
  const r = await fetch(`http://localhost:${server.address().port}/api${p}`, { method, headers: { 'Content-Type': 'application/json', cookie: cookie || '' }, body: body && JSON.stringify(body) });
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  return { status: r.status, body: await r.json() };
};
const signIn = expiresAt => db.put('settings', { id: 'sarvam-token', token: 't', refreshToken: null, expiresAt });
const soon = () => new Date(Date.now() + 3600e3).toISOString();

test.before(async () => {
  await ready();
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  await api('POST', '/login', { email: 'a@example.com', password: 'test-only' });
  for (let i = 0; i < 120; i++) agents.push({ app_id: `old-${i}`, name: `Old ${i}`, versions: [STARTER], draft: STARTER });
  await signIn(soon());
});
test.after(() => server.close());

test('every agent is listed, even when Sarvam sends short pages; no agent is read one by one', async () => {
  calls.length = 0;
  const r = await api('POST', '/agents/refresh-list', {});
  assert.strictEqual(r.body.count, 120);
  assert.ok(calls.every(c => c[1] === 'list'), JSON.stringify(calls.slice(0, 5)));
});

test('an agent made afterwards is reported as new, and a rename in Sarvam is followed', async () => {
  agents.push({ app_id: 'new-1', name: 'Untitled', versions: [], draft: STARTER });
  assert.deepStrictEqual((await api('POST', '/agents/refresh-list', {})).body.added, ['Untitled']);
  agents.find(a => a.app_id === 'new-1').name = 'Fresh agent';
  assert.deepStrictEqual((await api('POST', '/agents/refresh-list', {})).body.added, []);
  assert.strictEqual((await db.get('agents', 'new-1')).name, 'Fresh agent');
});

test('an expired sign-in says so', async () => {
  await signIn(new Date(Date.now() - 1000).toISOString());
  const r = await api('POST', '/agents/refresh-list', {});
  assert.ok(r.status >= 500); assert.match(r.body.error, /sign-in expired/);
  await signIn(soon());
});

test('linking, refreshing and pushing to an agent with nothing committed', async () => {
  await db.put('prompts', { id: 'p1', name: 'Mine', agentId: null, cfg: {}, createdBy: 'a@example.com' });
  await db.put('versions', { id: 'v1', promptId: 'p1', v: '1.0', status: 'approved', sections: { intro: PROMPT }, order: ['intro'], sarvamText: PROMPT, history: [] });
  assert.strictEqual((await api('PATCH', '/prompts/p1', { agentId: 'new-1' })).status, 200);
  // A full refresh leaves the waiting prompt alone instead of importing Sarvam's starter over it.
  const g = agents.find(a => a.app_id === 'new-1'); g.versions.push(STARTER);
  assert.strictEqual((await api('POST', '/agents/sync', {})).status, 200);
  assert.deepStrictEqual((await db.list('versions', v => v.promptId === 'p1')).map(v => v.id), ['v1']);
  g.versions.length = 0;

  const dry = await api('POST', '/versions/v1/push', { dryRun: true });
  assert.strictEqual(dry.status, 200, dry.body.error);
  assert.match(dry.body.preview[0].before, /starter prompt/); // what is replaced is shown first
  assert.strictEqual(g.draft, STARTER);
  const out = await api('POST', '/versions/v1/push', {});
  assert.strictEqual(out.status, 200, out.body.error);
  assert.strictEqual(g.versions[0], PROMPT);
  assert.strictEqual((await db.get('versions', 'v1')).status, 'live');
});
