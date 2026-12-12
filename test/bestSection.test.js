// Best whole sections for the library. Run: npm test
// No AI model in tests: LLM_ORDER is set before the config loads, so a real provider is never called.
process.env.LLM_ORDER = 'none';
process.env.LLM_BEDROCK_FALLBACK = 'off';
const test = require('node:test');
const assert = require('node:assert');
const lt = require('../server/lib/libraryTasks');

const section = { id: 'objections', title: 'Objection handling' };

test('one ticked agent: its section is the best, with no AI call', async () => {
  const r = await lt.pickBestSection({ section, candidates: [{ agent: 'A', text: 'Only version' }] });
  assert.strictEqual(r.index, 0);
  assert.strictEqual(r.provider, null);
});

test('no AI answer: the most complete version is kept, and the reason says to check it', async () => {
  const r = await lt.pickBestSection({ section, candidates: [{ agent: 'A', text: 'Short.' }, { agent: 'B', text: 'A longer, more complete section with more cases.' }, { agent: 'C', text: 'Medium length one.' }] });
  assert.strictEqual(r.index, 1);
  assert.match(r.reason, /Check it before approving/);
});
