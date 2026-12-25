// Background jobs that survive a restart. Progress is a document in the database (collection "jobs"), so any
// server instance can report it, and a job cut off part-way (a Vercel function ends after 5 minutes, a
// service restarts) carries on from its last finished step.
//
// - One instance works on a job at a time: it holds a lease, renewed while it works.
// - On Vercel an instance starts no new step after BUDGET_MS. It lets go of the lease, and the next status
//   request (the page asks every few seconds) picks the job up again. So a long job needs its page open.
// - A step that keeps getting cut off is tried twice, then skipped with an error.
//
// A worker is async (job, ctx) => {}. It changes `job` as it goes and sets job.state when it is finished;
// returning with state "running" means "out of time, carry on later". Fields starting with "_" are private:
// they are saved, but never sent to the browser.
const crypto = require('crypto');
const { waitUntil } = require('@vercel/functions');
const config = require('../config');
const db = require('../db');
const kinds = require('./agentKind');

const LEASE_MS = 45000, BEAT_MS = 4000, TRIES = 2;
const BUDGET_MS = config.onVercel ? 45000 : Infinity; // plus one AI call (up to 240 s, see lib/llm.js) stays under 300 s
const workers = {};
const local = new Map(); // job id -> AbortController of the run in this process
const now = () => new Date().toISOString();
const stopId = id => `${id}:stop`;
const view = j => j && Object.fromEntries(Object.entries(j).filter(([k]) => !k.startsWith('_')));

const register = (kind, worker) => { workers[kind] = worker; };

async function execute(job, owner, opts) {
  const ctl = new AbortController(), began = Date.now();
  let lost = false, stop = false, chain = Promise.resolve();
  local.set(job.id, { ctl, stop: () => { stop = true; ctl.abort(); } });
  // Saves run one after the other, so an older one never lands on top of a newer one.
  const save = (lease = opts.leaseMs) => {
    chain = chain.catch(() => { }).then(async () => {
      if (lost) return;
      if (!(await db.jobSave(job, owner, lease))) { lost = true; ctl.abort(); }
    });
    return chain;
  };
  const checkStop = async () => { const s = await db.get('jobs', stopId(job.id)); if (s && s.run === job._run) { stop = true; ctl.abort(); } };
  const beat = setInterval(() => { save().catch(e => console.warn('[jobs] save failed:', e.message)); checkStop().catch(() => { }); }, opts.beatMs);
  const ctx = {
    signal: ctl.signal, save,
    lost: () => lost,
    stopped: () => stop || lost,
    outOfTime: () => Date.now() - began > opts.budgetMs,
    // Counted and saved before the step starts, so a step that kills the instance is not retried forever.
    attempt: async key => { job._tries = job._tries || {}; job._tries[key] = (job._tries[key] || 0) + 1; await save(); return job._tries[key] <= TRIES; },
  };
  try {
    await checkStop();
    await workers[job._kind](job, ctx);
  } catch (e) {
    if (stop) Object.assign(job, { state: 'stopped', step: '', finishedAt: now() });
    else if (!lost) { console.error('[jobs]', job._kind, e.message); Object.assign(job, { state: 'failed', error: e.publicMessage || e.message, finishedAt: now() }); }
  } finally {
    clearInterval(beat);
    try { await save(0); } catch (e) { console.error('[jobs] final save failed:', e.message); }
    local.delete(job.id);
  }
}

// Work on the job if nobody else is. Returns once it's claimed, not once it's done.
async function resume(id, o = {}) {
  const opts = { leaseMs: LEASE_MS, beatMs: BEAT_MS, budgetMs: BUDGET_MS, ...o };
  const owner = crypto.randomUUID();
  const job = await db.jobClaim(id, owner, opts.leaseMs);
  if (!job) return null;
  const p = kinds.runAs(job._agentType, () => execute(job, owner, opts));
  waitUntil(p); // Vercel: keep the function alive after the response. Elsewhere it does nothing.
  return { done: p }; // wrapped, so awaiting resume() doesn't wait for the job itself
}

// Start a job unless one with this id is already running; either way, the job as the browser sees it.
// `created` says which of the two happened.
async function start(id, kind, fields, { user, agentType } = {}) {
  const job = { ...fields, id, state: 'running', startedAt: now(), by: user.email, _kind: kind, _user: user, _agentType: agentType || 'collections', _run: crypto.randomUUID() };
  const created = await db.jobStart(job);
  if (created) await resume(id);
  return { created, job: created ? view(job) : await status(id) };
}
async function status(id) {
  const job = await db.get('jobs', id);
  if (!job) return null;
  if (job.state === 'running' && Number(job._lease || 0) < Date.now()) await resume(id);
  return view(job);
}
async function stop(id) {
  const job = await db.get('jobs', id);
  if (!job || job.state !== 'running') return null;
  await db.put('jobs', { id: stopId(id), run: job._run });
  if (local.has(id)) local.get(id).stop(); else await status(id);
  return { ...view(job), step: 'Stopping…' };
}

module.exports = { register, start, status, stop, resume, view };
