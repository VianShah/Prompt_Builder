const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const llm = require('./lib/llm');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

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
// New front end (VOIZ design), served beside the old one until it replaces it.
app.use('/v2', express.static(path.join(__dirname, '..', 'web'), fresh));
// The new front end is the home page; the classic one stays at /classic while it is still needed.
app.get('/', (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'web', 'index.html')); });
app.get('/classic', (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'index.html')); });
app.use(express.static(path.join(__dirname, '..', 'public'), { ...fresh, index: false }));

db.init().then(() => {
  if (!config.users.length) console.warn('[auth] BUILDER_USERS is empty: nobody can sign in. See .env.example.');
  if (config.sessionSecret === 'dev-only-secret-change-me') console.warn('[auth] SESSION_SECRET is not set.');
  console.log(`[llm] providers: ${llm.labels().join(' → ') || 'none (rule-based fallback only)'}`);
  app.listen(config.port, () => console.log(`Prompt Builder on http://localhost:${config.port}`));
}).catch(e => { console.error('[db] failed to start:', e); process.exit(1); });
