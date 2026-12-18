// Sarvam agent tools (knowledge base, end call, transfer, voicemail/screener...) read and written
// through configure_agent. Sarvam's tool format is not documented to the builder, so it is never
// guessed: the fields come from configure_agent's own input schema, a write may only touch those
// fields, every write is dry-run first, and only a UAT agent can be written. Nothing is committed:
// the change stays in the UAT agent's draft until someone commits it in the normal flow.
const sarvam = require('./sarvam');

const TOOLISH = /tool|knowledge|kb|end_?call|end_interaction|transfer|handoff|voicemail|screen|machine|disposition|function/i;
const err = (msg, status = 400) => Object.assign(new Error(msg), { status, publicMessage: msg });

// Tool-related fields of configure_agent's input schema, top-level and one level inside `config`.
function toolFields(schema) {
  const props = (schema && schema.properties) || {}, out = {};
  for (const [k, v] of Object.entries(props)) {
    if (TOOLISH.test(k) || TOOLISH.test(String(v && v.description || ''))) out[k] = v;
    if (k === 'config' && v && v.properties) for (const [k2, v2] of Object.entries(v.properties)) if (TOOLISH.test(k2) || TOOLISH.test(String(v2 && v2.description || ''))) out[`config.${k2}`] = v2;
  }
  return out;
}
async function discover() {
  const tools = await sarvam.listTools();
  const ca = tools.find(t => t.name === 'configure_agent');
  if (!ca) throw err('This Sarvam connection has no configure_agent tool.', 502);
  const fields = toolFields(ca.inputSchema);
  return { fields, supported: Object.keys(fields).length > 0, otherTools: tools.map(t => t.name) };
}
// The tool-related parts of the agent as Sarvam returns it (deep search, values kept as Sarvam sends them).
function pickToolish(o, path = '', out = {}, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return out;
  for (const [k, v] of Object.entries(o)) {
    const p = path ? `${path}.${k}` : k;
    if (TOOLISH.test(k)) out[p] = v; else if (v && typeof v === 'object' && !Array.isArray(v)) pickToolish(v, p, out, depth + 1);
  }
  return out;
}
async function current(appId) {
  const a = await sarvam.callTool('agents', { operation: 'get', id: appId, params: { include: ['tools', 'config'] } }).catch(() =>
    sarvam.callTool('agents', { operation: 'get', id: appId, params: {} }));
  return pickToolish(a);
}
// patch: { field: value } using only discovered field names ("config.x" goes inside config).
async function write(appId, patch, dryRun) {
  const { fields } = await discover();
  const keys = Object.keys(patch || {});
  if (!keys.length) throw err('Nothing to change.');
  const bad = keys.filter(k => !fields[k]);
  if (bad.length) throw err(`Sarvam's configure_agent has no tool field named ${bad.join(', ')}. Use one of: ${Object.keys(fields).join(', ') || 'none'}.`);
  const args = { agent_id: appId, dry_run: !!dryRun };
  for (const k of keys) { if (k.startsWith('config.')) { args.config = args.config || {}; args.config[k.slice(7)] = patch[k]; } else args[k] = patch[k]; }
  const r = await sarvam.callTool('configure_agent', args);
  if (r && r.ok === false) throw err(`Sarvam refused it: ${(r.error && (r.error.detail || r.error.message)) || JSON.stringify(r.error).slice(0, 300)}`, 409);
  return r;
}
module.exports = { discover, current, write, toolFields, pickToolish };
