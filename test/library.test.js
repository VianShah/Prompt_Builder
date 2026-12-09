// Unit tests for the New prompt and Library rework. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const PB = require('../shared/blocks');
const lt = require('../server/lib/libraryTasks');

const persuade = c => PB.BLOCKS.find(b => b.id === 'FLOW-PERSUADE').text(c);
const cfg = (bucket, persona, levers, anyBucket) => { const c = PB.baseCfg(); c.bucket = bucket; c.persona = persona || PB.personaForBucket(bucket); c.policy.levers = levers || [...PB.DEFAULT_LEVERS]; if (anyBucket) c.policy.leversAnyBucket = true; return c; };

test('New prompt agents: the persona sets how firm the persuasion is, not the bucket', () => {
  assert.match(persuade(cfg('b61', 'friendly', ['latefee', 'bureau'], true)), /Alternate a benefit/);
  assert.match(persuade(cfg('b31', 'pushy', ['latefee', 'bureau'], true)), /most serious consequence/);
});

test('New prompt agents: every ticked pressure line is used in any bucket', () => {
  assert.match(persuade(cfg('b1', 'pushy', ['latefee', 'legal'], true)), /legal recovery/);
});

test('Older agents keep the bucket limits and the bucket firmness', () => {
  const t = persuade(cfg('b1', 'pushy', ['latefee', 'legal']));
  assert.doesNotMatch(t, /legal recovery/);
  assert.match(t, /Alternate a benefit/);
});

test('Pre-due never uses consequence lines, whatever the persona', () => {
  assert.match(persuade(cfg('predue', 'pushy', ['latefee', 'bureau'], true)), /Never use consequence lines before the due date/);
});

test('rule categories come from the title and section first', () => {
  assert.strictEqual(lt.categoryOf({ section: 'rules', title: 'RBI fair practice', text: '' }), 'compliance');
  assert.strictEqual(lt.categoryOf({ section: 'conversation-flow', title: 'Partial payment ladder', text: '' }), 'negotiation');
  assert.strictEqual(lt.categoryOf({ section: 'objection-handling', title: 'Already paid', text: '' }), 'objection');
  assert.strictEqual(lt.categoryOf({ section: 'x', title: 'y', text: 'z' }), 'other');
});

test('agent profiles keep only known personas, languages, buckets and pressure lines', () => {
  const p = lt.normProfile({ persona: 'angry', languages: ['hindi', 'Klingon', 'English'], buckets: ['b1', 'b999'], pressure: ['latefee', 'police'], voice: 'robot' });
  assert.strictEqual(p.persona, '');
  assert.deepStrictEqual(p.languages, ['Hindi', 'English']);
  assert.deepStrictEqual(p.buckets, ['b1']);
  assert.deepStrictEqual(p.pressure, ['latefee']);
  assert.strictEqual(p.voice, '');
});

test('quick fit ranks a rule that shares the objective higher', () => {
  const info = { objective: 'promise to pay with a date', persona: 'friendly', languages: ['Hindi'] };
  const near = lt.localFit({ title: 'Promise to pay date', text: 'Ask for a promise to pay with a date.', tagsObj: { personas: ['friendly'], languages: ['Hindi'] } }, info);
  const far = lt.localFit({ title: 'Card upgrade pitch', text: 'Explain the card benefits.', tagsObj: { personas: ['pushy'], languages: ['Tamil'] } }, info);
  assert.ok(near > far, `${near} > ${far}`);
});

test('the client brief carries the chosen persona, bucket and allowed lines', () => {
  const b = lt.clientBrief({ type: 'collections', client: 'Acme', objective: 'PTP', persona: 'friendly', bucket: 'b61', levers: ['latefee'] });
  assert.match(b, /Client \(as the agent says it\): Acme/);
  assert.match(b, /Persona: Friendly/);
  assert.match(b, /Bucket 3/);
  assert.match(b, /allows: Late fees/);
});
