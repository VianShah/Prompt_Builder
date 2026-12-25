// The Express app, used by server/index.js (npm start, Render) and api/index.js (Vercel).
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const llm = require('./lib/llm');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// The database is connected once per process. If that fails, the next request tries again.
let starting = null;
const ready = () => (starting = starting || db.init().catch(e => { starting = null; throw e; }));
// What this deployment still needs before anyone can use it (names only, never values).
const missing = () => (config.onVercel ? [['DATABASE_URL', config.databaseUrl], ['BUILDER_USERS', config.users.length]].filter(([, v]) => !v).map(([k]) => k) : []);
app.use(async (req, res, next) => {
  if (!req.path.startsWith('/api') && req.path !== '/healthz') return next();
  const need = missing();
  if (need.length) return res.status(503).json({ ok: false, error: `Setup isn't finished: add ${need.join(' and ')} in the Vercel project's environment variables, then redeploy.`, missing: need });
  try { await ready(); next(); }
  catch (e) { console.error('[db] failed to start:', e.message); res.status(503).json({ ok: false, error: "Can't reach the database. Check DATABASE_URL and that the database is running." }); }
});

// Render health check: no auth, no secrets.
app.get('/healthz', async (req, res) => { const d = await db.ping(); res.status(d.ok ? 200 : 503).json({ ok: d.ok, storage: d.kind, recordings: { apiKey: !!config.sarvam.apiKey, orgId: !!config.sarvam.orgId, workspaceId: !!config.sarvam.workspaceId } }); }); // storage: postgres, or file (wiped on every Render deploy)

app.post('/api/login', auth.login);
app.post('/api/logout', auth.logout);
app.use('/api', auth.requireUser);
app.use('/api', require('./lib/agentKind').middleware); // collections or sales, per request
app.get('/api/me', (req, res) => res.json({ user: req.user, selfApprove: config.selfApprove }));
app.get('/api/health', async (req, res) => res.json({
  db: await db.ping(), llm: llm.labels(), vision: llm.vision(), sarvamPush: config.sarvamPush, library: require('./lib/libraryStore').status(),
}));
app.use('/api', require('./routes/agents'));
app.use('/api', require('./routes/prompts'));
app.use('/api', require('./routes/feedback'));
app.use('/api', require('./routes/ai'));
app.use('/api', require('./routes/modules'));
app.use('/api', require('./routes/library'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// no-cache: browsers re-check the scripts on every load, so an update shows up without a hard refresh.
const fresh = { setHeaders: res => res.set('Cache-Control', 'no-cache') };
app.use('/shared', express.static(path.join(__dirname, '..', 'shared'), fresh));
// The front end (web/): plain HTML, ES modules and CSS, no build step.
app.use(express.static(path.join(__dirname, '..', 'web'), fresh));

module.exports = { app, ready };
