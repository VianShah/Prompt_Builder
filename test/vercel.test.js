const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
// Each check gets its own process: the settings are read once, at start.
const run = (code, env) => { const r = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8', env: { ...process.env, LLM_ORDER: 'none', DOTENV_CONFIG_PATH: 'none', DATABASE_URL: '', POSTGRES_URL: '', SESSION_SECRET: '', BUILDER_USERS: '', ...env } }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout.trim().split('\n').pop(); };

test('without its settings, the Vercel deployment says what is missing', () => {
  const out = JSON.parse(run(`const s = require('./api/index.js').listen(0, async () => { const r = await fetch('http://localhost:' + s.address().port + '/api/me'); console.log(JSON.stringify([r.status, await r.json()])); process.exit(0); });`, { VERCEL: '1' }));
  assert.strictEqual(out[0], 503);
  assert.deepStrictEqual(out[1].missing, ['DATABASE_URL', 'BUILDER_USERS']);
});

test('the public dev secret never signs sessions on Vercel', () => {
  const code = `const c = require('./server/config'); console.log(c.devSecret + ' ' + c.sessionSecret.length)`;
  assert.strictEqual(run(code, { VERCEL: '1', DATABASE_URL: 'postgres://u:p@h/db' }), 'false 64');
  assert.ok(run(code, { VERCEL: '' }).startsWith('true'));
});

test('only browser files are published', () => {
  execFileSync(process.execPath, ['scripts/build-static.js'], { cwd: root });
  const names = fs.readdirSync(path.join(root, 'dist'));
  assert.ok(names.includes('index.html') && names.includes('shared'));
  for (const n of ['server', 'library', 'package.json', '.env']) assert.ok(!names.includes(n), n);
});
