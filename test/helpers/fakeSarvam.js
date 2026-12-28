// A stand-in for Sarvam's MCP server, for tests: a workspace of agents held in memory.
const real = global.fetch;
const agents = []; // { app_id, name, versions: [text], draft }
const PAGE = 50;   // fewer than the builder asks for
const calls = [];
const refuse = { detail: null }; // set to make the next dry run fail the way Sarvam does
const configs = []; // config patches written

function tool(name, a) {
  calls.push([name, a.operation || (a.dry_run ? 'dry_run' : 'write')]);
  if (name === 'agents' && a.operation === 'list') {
    const o = a.params.offset || 0;
    return { items: agents.slice(o, o + PAGE).map(({ app_id, name }) => ({ app_id, name })) };
  }
  const g = agents.find(x => x.app_id === (a.id || a.agent_id));
  if (name === 'configure_agent') {
    if (a.dry_run) return refuse.detail ? { ok: false, error: { detail: refuse.detail } } : { ok: true };
    if (a.config) configs.push(a.config);
    if (a.prompt_append) g.draft += a.prompt_append;
    for (const e of a.prompt_edits || []) g.draft = g.draft.replace(e.old_text, () => e.new_text);
    return { ok: true };
  }
  if (a.operation === 'commit') { g.versions.push(g.draft); return { ok: true, app_version: g.versions.length }; }
  const p = a.params || {};
  if ((p.include || []).includes('versions')) return { versions: g.versions.map((_, i) => ({ status: 'committed', app_version: i + 1 })) };
  if ((p.include || []).includes('variables') && !(p.include || []).includes('prompt_text')) return { variables: {} };
  return { prompt_text: { instructions: p.app_version ? g.versions[p.app_version - 1] : g.draft } };
}
global.fetch = async (url, opts = {}) => {
  if (!String(url).startsWith('https://mcp.sarvam.ai')) return real(url, opts);
  const m = JSON.parse(opts.body);
  const result = m.method === 'tools/call' ? { structuredContent: tool(m.params.name, m.params.arguments) }
    : m.method === 'tools/list' ? { tools: [{ name: 'agents', inputSchema: { properties: { operation: { enum: ['list', 'get', 'commit'] } } } }] } : {};
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
module.exports = { agents, calls, refuse, configs };
