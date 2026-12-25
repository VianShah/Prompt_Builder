const config = require('./config');
const llm = require('./lib/llm');
const { app, ready } = require('./app');

ready().then(() => {
  if (!config.users.length) console.warn('[auth] BUILDER_USERS is empty: nobody can sign in. See .env.example.');
  if (config.devSecret) console.warn('[auth] SESSION_SECRET is not set.');
  console.log(`[llm] providers: ${llm.labels().join(' → ') || 'none (rule-based fallback only)'}`);
  app.listen(config.port, () => console.log(`Prompt Builder on http://localhost:${config.port}`));
}).catch(e => { console.error('[db] failed to start:', e); process.exit(1); });
