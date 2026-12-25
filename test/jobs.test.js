// Runs on a JSON file by default; set TEST_DATABASE_URL to run the same tests on Postgres.
const os = require('os'), path = require('path');
process.env.LLM_ORDER = 'none';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || '';
process.env.DATA_FILE = path.join(os.tmpdir(), `pb-jobs-${process.pid}.json`);
const test = require('node:test');
const assert = require('node:assert');
const db = require('../server/db');
const jobs = require('../server/lib/jobs');
const kind = require('../server/lib/agentKind');

const user = { email: 'a@example.com' }, tag = `t${Date.now()}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (id, ok) => { for (let i = 0; i < 200; i++) { const j = await db.get('jobs', id); if (ok(j)) return j; await sleep(20); } throw new Error('timed out'); };
test.before(() => db.init());

// Counts to job.n, one step at a time.
jobs.register('count', async (job, ctx) => {
  job._type = kind.kind().t;
  while (job.done < job.n) { if (ctx.stopped()) { job.state = 'stopped'; return; } if (ctx.outOfTime()) return; await sleep(15); job.done++; await ctx.save(); }
  job.state = 'done';
});

test('a job runs to the end, keeps its agent type, and hides private fields', async () => {
  const id = `${tag}-a`;
  const { created, job } = await jobs.start(id, 'count', { n: 3, done: 0, _secret: 1 }, { user, agentType: 'sales' });
  assert.ok(created); assert.strictEqual(job.state, 'running'); assert.ok(!Object.keys(job).some(k => k.startsWith('_')));
  const j = await until(id, x => x.state === 'done');
  assert.strictEqual(j.done, 3); assert.strictEqual(j._type, 'sales');
});

test('starting twice gives one job', async () => {
  const id = `${tag}-b`;
  const r = await Promise.all([1, 2, 3].map(() => jobs.start(id, 'count', { n: 5, done: 0 }, { user })));
  assert.strictEqual(r.filter(x => x.created).length, 1);
  assert.strictEqual((await until(id, x => x.state === 'done')).done, 5);
});

test('out of time: lets go, then carries on from where it was', async () => {
  const id = `${tag}-c`, at = new Date().toISOString();
  await db.jobStart({ id, state: 'running', n: 6, done: 0, startedAt: at, _kind: 'count', _user: user, _run: 'x' });
  await (await jobs.resume(id, { budgetMs: 20 })).done;
  const mid = await db.get('jobs', id);
  assert.strictEqual(mid.state, 'running'); assert.ok(mid.done > 0 && mid.done < 6, `done ${mid.done}`);
  await jobs.status(id);
  assert.strictEqual((await until(id, x => x.state === 'done')).done, 6);
});

test('only one instance holds a job, and one that lost it stops saving', async () => {
  const id = `${tag}-d`;
  await db.jobStart({ id, state: 'running', _kind: 'count', _run: 'x' });
  const got = await Promise.all(['one', 'two', 'three'].map(o => db.jobClaim(id, o, 30)));
  assert.strictEqual(got.filter(Boolean).length, 1);
  await sleep(60);
  assert.ok(await db.jobClaim(id, 'late', 1000));
  assert.strictEqual(await db.jobSave({ id, state: 'done' }, 'one', 0), false);
  assert.strictEqual((await db.get('jobs', id)).state, 'running');
});

test('stop works from another instance, through the database', async () => {
  const id = `${tag}-e`;
  await db.jobStart({ id, state: 'running', n: 500, done: 0, _kind: 'count', _user: user, _run: 'run1' });
  const { done } = await jobs.resume(id, { beatMs: 20 });
  await db.put('jobs', { id: `${id}:stop`, run: 'run1' });
  await done;
  assert.strictEqual((await db.get('jobs', id)).state, 'stopped');
});

test('a step that keeps being cut off is given up after two tries', async () => {
  const id = `${tag}-f`, tries = [];
  jobs.register('cut', async (job, ctx) => { tries.push(await ctx.attempt('s')); if (!tries[tries.length - 1]) job.state = 'done'; });
  await db.jobStart({ id, state: 'running', _kind: 'cut', _user: user, _run: 'x' });
  for (let i = 0; i < 3; i++) await (await jobs.resume(id)).done;
  assert.deepStrictEqual(tries, [true, true, false]);
});
