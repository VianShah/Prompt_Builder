process.env.LLM_ORDER = 'none';
const test = require('node:test');
const assert = require('node:assert');
const lt = require('../server/lib/libraryTasks');
const st = require('../server/lib/sarvamTools');

test('transcripts are masked before they leave the server', () => {
  const t = lt.maskTranscript('Hi, Priya from Acme. Call 98765 43210 or mail a.b@x.com, PAN ABCDE1234F, pay at https://p.ay/x', { lender: ['Acme'], persona: ['Priya'] });
  for (const leak of ['Priya', 'Acme', '98765', 'a.b@x.com', 'ABCDE1234F', 'https://']) assert.ok(!t.includes(leak), leak);
  assert.match(t, /\[agent name\].*\[client\].*\[number\].*\[email\].*\[PAN\].*\[link\]/);
});

test('coercive wording is flagged for the RBI Fair Practices Code', () => {
  assert.ok(lt.coercive('We will tell your employer about this loan.'));
  assert.ok(lt.coercive('Police will come if you do not pay.'));
  assert.strictEqual(lt.coercive('Can you pay the EMI by Friday?'), null);
});

test('only tool-related configure_agent fields are writable', () => {
  const f = st.toolFields({ properties: { agent_id: { type: 'string' }, prompt_edits: { type: 'array' }, tools: { type: 'array' },
    config: { properties: { end_call_config: {}, intro_message_config: {}, voicemail_detection: {} } } } });
  assert.deepStrictEqual(Object.keys(f).sort(), ['config.end_call_config', 'config.voicemail_detection', 'tools']);
  assert.deepStrictEqual(Object.keys(st.pickToolish({ name: 'x', config: { knowledge_base_ids: [1], llm: { temp: 1 } }, tools: [] })).sort(), ['config.knowledge_base_ids', 'tools']);
});

test('reading transcripts refuses empty input', async () => {
  await assert.rejects(require('../server/lib/buildPrompt').fromCalls({ sections: [{ id: 'opening', title: 'Opening' }], info: {}, transcripts: [] }), /transcript/);
});
