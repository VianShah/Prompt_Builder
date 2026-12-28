// The rule library per agent type, and the 4-step New prompt built on it.
//   GET  /library/:type                     skeleton, library entries, built-in blocks, agents of the type
//   POST /library/:type/skeleton/derive     AI proposes the skeleton from the live agents (nothing saved)
//   PUT  /library/:type/skeleton            save the confirmed skeleton
//   POST /library/:type/extract/start       background job: every agent's prompt -> rules -> merged -> drafts
//   GET  /library/:type/extract/status
//   POST /library/:type/from-docs           AI drafts skeleton + rules from documents (types with no agents)
//   POST /library/:type/source              a live agent's prompt split into the skeleton's sections, tailored to the new client
//   POST /library/:type/recommend           library rules ranked for the client's objective, the best tailored, AI rules where weak
//   POST /library/:type/adapt               tailor hand-picked rules to the new client
//   POST|PUT /library/:type/agents/:id/profile   a best-practice agent's card profile (read by AI / edited)
//   POST /library/:type/best                the best-fitting rules for a new agent, per section
//   POST /library/:type/refine              tailor one rule to the new agent; saved to the library as a variant
//   POST /library/:type/refine-batch        apply every answered drafting question in one AI call
//   POST /library/:type/compose             save the assembled prompt as a draft (then approve and push as usual)
const express = require('express');
const db = require('../db');
const PB = require('../../shared/blocks');
const rules = require('../lib/sarvamRules');
const lt = require('../lib/libraryTasks');
const build = require('../lib/buildPrompt');
const examples = require('../lib/examples');
const ai = require('../lib/aiTasks');
const { agentText, agentSource } = require('../lib/agentText');
const jobs = require('../lib/jobs');
const { can } = require('../auth');
const { uid, now, h, fail, audit } = require('../lib/util');

const r = express.Router();
const typeOf = req => { const t = req.params.type; if (!lt.TYPES[t]) throw fail(404, 'Agent type is collections or sales.'); require('../lib/agentKind').set(t); return t; };
const agentTypeOf = a => a.agentType || 'collections';
const vnum = v => String(v).split('.').map(Number);
const cmpV = (a, b) => { const x = vnum(a), y = vnum(b); return (x[0] - y[0]) || ((x[1] || 0) - (y[1] || 0)); };
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, ' ').trim();

async function skeletonOf(type) { return (await db.list('skeletons', s => s.agentType === type))[0] || null; }
// Until a type's structure is confirmed (it comes from live agents, and a new type has none), New prompt
// uses a standard starter structure, so the first agents of a type can be built. It's never saved.
const STARTER = {
  collections: [['introduction', 'Introduction', 'Who the agent is and who it calls for.'], ['environment', 'Environment', 'Call context and the call variables.'], ['objective', 'Objective', 'What a successful call achieves.'],
    ['rules', 'Rules', 'Compliance and conduct.'], ['conversation-flow', 'Conversation flow', 'The steps of the call.'], ['objection-handling', 'Objection handling', 'Common objections and special cases.', false],
    ['knowledge-base', 'Knowledge base', 'Product facts and FAQs.', false, true], ['closing', 'Closing', 'How the call ends and what is recorded.']],
  sales: [['introduction', 'Introduction', 'Who the agent is and who it calls for.'], ['environment', 'Environment', 'Call context and the call variables.'], ['objective', 'Objective', 'What a successful call achieves.'],
    ['eligibility', 'Eligibility', 'Who qualifies and how to check.'], ['pitch', 'Pitch', 'The offer and its benefits.'], ['objection-handling', 'Objection handling', 'Common objections.', false],
    ['consent-and-disclosures', 'Consent and disclosures', 'Required disclosures and explicit consent.'], ['knowledge-base', 'Knowledge base', 'Product facts and FAQs.', false, true], ['closing', 'Closing', 'Next steps and how the call ends.']],
};
const starterOf = type => ({ agentType: type, starter: true, greeting: { desc: 'The first line the agent speaks.' },
  sections: STARTER[type].map(([id, title, desc, mandatory = true, kb = false]) => ({ id, title, desc, mandatory, kb, aliases: [] })) });
// For building prompts: the confirmed structure, or the starter one.
async function skeletonFor(type) { return (await skeletonOf(type)) || starterOf(type); }
// Latest version of every library entry of this type.
// Rule entries only. Best whole sections (origin "section") are kept apart: see bestSectionsOf.
async function entriesOf(type) {
  const all = await db.list('modules', m => (m.agentType || 'collections') === type && m.origin !== 'section');
  const by = new Map();
  all.forEach(m => { const cur = by.get(m.moduleId); if (!cur || cmpV(m.v, cur.v) > 0) by.set(m.moduleId, m); });
  return [...by.values()];
}
// Agents of this type that have a prompt in the builder.
// The best whole section per section of the structure, picked from the ticked agents by the extract job.
// Each section has one module id; a new pick is a new version, a draft until an approver approves it.
// latest: the newest version (what the Library page shows); approved: the newest approved one (what New agent offers).
const bestSectionId = (type, secId) => `${type === 'sales' ? 'S' : 'C'}-BEST-${lt.slug(secId).toUpperCase()}`.slice(0, 60);
async function bestSectionsOf(type) {
  const all = await db.list('modules', m => (m.agentType || 'collections') === type && m.origin === 'section');
  const by = {};
  all.forEach(m => { const b = by[m.section] || (by[m.section] = { latest: null, approved: null });
    if (!b.latest || cmpV(m.v, b.latest.v) > 0) b.latest = m;
    if (m.status === 'approved' && (!b.approved || cmpV(m.v, b.approved.v) > 0)) b.approved = m; });
  return by;
}
const bestSectionView = m => m && { ref: `M:${m.id}`, id: m.id, moduleId: m.moduleId, v: m.v, section: m.section, title: m.title, status: m.status, reason: m.purpose || '',
  agent: ((m.sourceAgents || [])[0] || {}).name || '', version: m.fromVersion || null, text: (m.rules && m.rules[0] && m.rules[0].text) || '', alternatives: (m.alternatives || []).map(a => a.agent) };
async function saveBestSection(type, sec, cands, pick, user) {
  const best = cands[pick.index], text = String(best.text).trim();
  const cur = (await bestSectionsOf(type))[sec.id], latest = cur && cur.latest;
  if (latest && norm((latest.rules[0] || {}).text) === norm(text)) return false; // the same pick as last time
  const mid = latest ? latest.moduleId : bestSectionId(type, sec.id);
  const v = latest ? `${Number(String(latest.v).split('.')[0]) + 1}.0` : '1.0';
  await db.put('modules', { id: uid(), moduleId: mid, v, status: 'draft', agentType: type, section: sec.id, title: `Best ${sec.title}`, purpose: pick.reason, topic: sec.title, origin: 'section',
    rules: [{ id: 'R1', title: sec.title, slot: sec.id, text }], requires: [...new Set((text.match(/\{\{\s*(\w+)\s*\}\}/g) || []).map(x => x.replace(/[{}\s]/g, '')))],
    params: [...new Set((text.match(/\[\[(\w+)\]\]/g) || []).map(x => x.slice(2, -2)))].map(n => ({ name: n, label: n.replace(/_/g, ' '), example: '' })),
    options: [], exits: [], policyDeps: [], tests: [], sourceAgents: [{ id: best.agentId, name: best.agent }], fromVersion: best.version || null,
    alternatives: cands.filter((_, i) => i !== pick.index).map(c => ({ agent: c.agent, text: c.text })).slice(0, 6),
    owner: user.email, history: [{ at: now(), by: user.email, action: 'picked as best section', note: `From ${best.agent}${best.version ? ` (Sarvam v${best.version})` : ''}, out of ${cands.length}: ${pick.reason}` }] });
  return true;
}

async function agentsOf(type) {
  const [agents, prompts] = await Promise.all([db.list('agents'), db.list('prompts')]);
  return agents.filter(a => agentTypeOf(a) === type).map(a => { const p = prompts.find(x => x.agentId === a.id);
    return { id: a.id, name: a.name, client: a.client || '', hasPrompt: !!p, bestPractice: !!a.bestPractice, bucket: a.bucket || 'b1', bestVersion: a.bestVersion || null, newest: a.sarvamNewest || null, profile: profileOf(a, p) }; });
}
// The card profile of an agent: the one read by the AI or edited, else what New prompt recorded when it was built.
function profileOf(a, p) {
  if (a.profile) return a.profile;
  const i = (p && p.info) || null;
  if (!i || !(i.objective || i.persona)) return null;
  return { objective: i.objective || '', summary: '', persona: i.persona || '', tone: '', pressure: Array.isArray(i.levers) ? i.levers : [], buckets: i.bucket ? [i.bucket] : [], languages: i.languages || [], voice: i.gender || '', product: i.product || '', rules: [], by: 'new-prompt' };
}

// Built-in blocks (collections only), placed into the skeleton's sections by name.
const BUILTIN_HINTS = {
  rules: ['rule', 'compliance', 'guardrail', 'non negotiable', 'restriction', 'do not'], persona: ['persona', 'role', 'identity of', 'introduction', 'about you', 'character'],
  speech: ['speech', 'voice', 'tts', 'speaking style'], inputs: ['input', 'variable', 'environment', 'context', 'data'], identity: ['identity', 'verification', 'rpc', 'right party'],
  opening: ['opening', 'greeting', 'introduction', 'start'], flows: ['flow', 'conversation', 'objective', 'payment', 'collection', 'steps'], objections: ['objection', 'special case', 'edge case', 'handling'],
  kb: ['knowledge', 'product', 'faq', 'facts'], dates: ['date', 'time', 'calendar'], language: ['language'], hygiene: ['hygiene', 'silence', 'interruption', 'conversation rules'], closing: ['closing', 'disposition', 'end', 'wrap'],
};
// Hints are tried in order, so "flow" finds Conversation flow before "objective" finds Objective.
// Platform blocks (speech, language, hygiene, dates) with no section of their own go to the rules section.
const BUILTIN_FALLBACK = { speech: 'rules', language: 'rules', hygiene: 'rules', dates: 'rules', inputs: 'environment' };
function builtinSection(sk, builderSec) {
  const hints = BUILTIN_HINTS[builderSec] || [builderSec];
  const text = s => norm([s.title, s.id, ...(s.aliases || [])].join(' '));
  for (const k of hints) { const hit = sk.sections.find(s => text(s).includes(k)); if (hit) return hit.id; }
  const fb = BUILTIN_FALLBACK[builderSec] && (BUILTIN_HINTS[BUILTIN_FALLBACK[builderSec]] || [BUILTIN_FALLBACK[builderSec]]);
  const fbHit = fb && sk.sections.find(s => fb.some(k => text(s).includes(k)));
  return (fbHit || (builderSec === 'kb' && sk.sections.find(s => s.kb)) || sk.sections[0]).id;
}
// A wizard-style config from the new agent's details, so built-in blocks read with this client's values.
function cfgFrom(info) {
  const c = PB.baseCfg(); const i = info || {};
  Object.assign(c.client, { name: i.client || '', legal: i.legal || '', agentName: i.agentName || '', product: PB.PRODUCTS.includes(i.product) ? i.product : c.client.product, productDesc: i.productDesc || '', agentGender: i.gender === 'male' ? 'male' : 'female' });
  if (Array.isArray(i.languages) && i.languages.length) c.client.languages = i.languages.filter(l => PB.LANGS.includes(l));
  if (i.callingAs === 'agency') { c.client.callingAs = 'agency'; c.client.agency = i.agency || ''; }
  if (i.bucket && PB.BUCKETS.some(b => b.id === i.bucket)) c.bucket = i.bucket;
  // Levers this agent may use, and a persona that gets firmer with the bucket.
  if (Array.isArray(i.levers)) { c.policy.levers = i.levers.filter(l => PB.leverById(l)); c.policy.leversAnyBucket = true; }
  c.persona = PB.personaById(i.persona) ? i.persona : PB.personaForBucket(c.bucket);
  return c;
}
// Built-in blocks write call variables as {name}; Sarvam fills only {{name}}, so New prompt uses that form.
// The date is Sarvam's own variable, so no campaign column is needed for it.
const sarvamVars = t => String(t).replace(/(?<!\{)\{today_date\}(?!\})/g, '{{current_date}}').replace(/(?<!\{)\{([a-z_][a-z0-9_]*)\}(?!\})/g, '{{$1}}');
function builtinsFor(type, sk, info) {
  if (type !== 'collections' || !sk) return [];
  const c = cfgFrom(info);
  return PB.BLOCKS.filter(b => b.when(c) && b.id !== 'VAR-SCHEMA' && b.id !== 'KB-CLIENT').map(b => ({
    ref: `B:${b.id}`, builtin: true, id: b.id, title: b.t, section: builtinSection(sk, b.sec), layer: b.layer, locked: b.edit === 'locked', src: b.src, text: sarvamVars(String(b.text(c)).trim()),
  }));
}
// What a library entry is about (category) and what its source agents are like (persona, languages,
// buckets), so the library can be filtered and ranked by more than the bucket.
function entryTags(m, agentDocs) {
  const prof = (m.sourceAgents || []).map(a => (agentDocs.find(x => x.id === a.id) || {}).profile).filter(Boolean);
  const u = k => [...new Set(prof.flatMap(p => p[k] || []))];
  return { category: m.category || lt.categoryOf({ section: m.section, title: m.title, text: m.rules && m.rules[0] && m.rules[0].text }), personas: [...new Set(prof.map(p => p.persona).filter(Boolean))], languages: u('languages'), buckets: [...new Set([...u('buckets'), ...(m.fromBucket ? [m.fromBucket] : [])])], tones: [...new Set(prof.map(p => p.tone).filter(Boolean))] };
}
const entryView = (m, agentDocs = []) => ({ tags: entryTags(m, agentDocs), byBucket: m.byBucket || {}, fromBucket: m.fromBucket || null, bucketSame: !!m.bucketSame, ref: `M:${m.id}`, id: m.id, moduleId: m.moduleId, v: m.v, title: m.title, purpose: m.purpose || '', section: m.section || null, status: m.status, origin: m.origin || 'extracted',
  agents: (m.sourceAgents || []).map(a => a.name), variantOf: m.variantOf || null, alternatives: (m.alternatives || []).length, rules: (m.rules || []).map(x => ({ id: x.id, title: x.title, text: x.text })) });

r.get('/library/:type', h(async (req, res) => {
  const type = typeOf(req);
  const [sk, entries, agents] = await Promise.all([skeletonFor(type), entriesOf(type), agentsOf(type)]);
  const best = await bestSectionsOf(type);
  const bestSections = Object.values(best).map(b => ({ ...bestSectionView(b.latest), approved: bestSectionView(b.approved) }));
  res.json({ type, skeleton: sk, entries: entries.map(m => entryView(m, agents)), bestSections, builtins: builtinsFor(type, sk, {}), agents, job: await jobs.status(libJob(type)), categories: lt.CATEGORY_T });
}));

// What a job may learn from: only the agents ticked as best practice, never "everything".
async function pickedAgents(type) {
  const picked = (await agentsOf(type)).filter(a => a.bestPractice && a.hasPrompt);
  if (!picked.length) throw fail(409, `Tick the ${type} agents to learn from first (Best-practice agents, above). Only ticked agents are read.`);
  return picked;
}
r.post('/library/:type/skeleton/derive', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req);
  const picked = await pickedAgents(type);
  // If the browser goes away (the Stop button), the AI request is cut off too.
  const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const prompts = [], used = [], skipped = [];
  for (const a of picked) {
    try { const t = await agentSource(a.id, { signal: ac.signal }); let greeting = ''; try { greeting = (await agentText(a.id)).greeting || ''; } catch (_) { /* no stored greeting */ } prompts.push({ agent: a.name, greeting, text: t.text }); used.push({ agent: a.name, version: t.version, latest: t.latest, via: t.via }); if (t.note) skipped.push(`${a.name}: ${t.note}`); }
    catch (e) { if (e.code === 'cancelled') return; skipped.push(`${a.name}: ${e.publicMessage || e.message}`); }
  }
  if (!prompts.length) throw fail(409, `None of the ticked agents could be read. ${skipped[0] || ''}`);
  const out = await lt.deriveSkeleton({ agentType: type, prompts, signal: ac.signal });
  if (ac.signal.aborted) return;
  res.json({ ...out, learnedFrom: used, notes: skipped });
}));

r.put('/library/:type/skeleton', h(async (req, res) => {
  if (!can(req.user, 'approve')) throw fail(403, 'Only approvers can confirm the structure.');
  const type = typeOf(req);
  const b = req.body || {};
  if (!Array.isArray(b.sections) || !b.sections.length) throw fail(400, 'The structure needs at least one section.');
  const seen = new Set();
  const sections = b.sections.filter(s => s && String(s.title || '').trim()).map(s => { let id = lt.slug(s.id || s.title); while (seen.has(id)) id += '-2'; seen.add(id); return { id, title: String(s.title).trim().slice(0, 80), mandatory: s.mandatory !== false, desc: String(s.desc || '').slice(0, 300), aliases: (s.aliases || []).map(String).slice(0, 8), kb: !!s.kb }; });
  const old = await skeletonOf(type);
  const doc = await db.put('skeletons', { id: old ? old.id : `skeleton-${type}`, agentType: type, greeting: { desc: String((b.greeting && b.greeting.desc) || 'The first line the agent speaks.').slice(0, 300) }, sections,
    derivedFrom: b.derivedFrom || (old && old.derivedFrom) || [], confirmedBy: req.user.email, confirmedAt: now(), history: [...((old && old.history) || []), { at: now(), by: req.user.email, action: old ? 'updated' : 'confirmed' }] });
  await audit(req.user, 'skeleton.save', { type, sections: sections.length });
  res.json(doc);
}));

// ---------- bulk extract: every agent of the type -> rules -> merged per section -> draft entries ----------
// One job per type: learning from agents, or later-bucket wording on its own (see lib/jobs.js).
const libJob = type => `library:${type}`;
async function saveGroup(type, sk, sec, g, members, user) {
  const agents = [...new Map(members.map(m => [m.agentId, { id: m.agentId, name: m.agent }])).values()];
  const existing = (await entriesOf(type)).find(m => m.section === sec.id && norm(m.title) === norm(g.title));
  if (existing) { // seen before: record the extra agents and wordings, never overwrite an entry
    const known = new Set((existing.sourceAgents || []).map(a => a.id));
    existing.sourceAgents = [...(existing.sourceAgents || []), ...agents.filter(a => !known.has(a.id))];
    existing.alternatives = [...(existing.alternatives || []), ...members.filter(m => norm(m.text) !== norm(existing.rules[0] && existing.rules[0].text)).map(m => ({ agent: m.agent, text: m.text }))].slice(0, 12);
    await db.put('modules', existing);
    return false;
  }
  let mid = `${type === 'sales' ? 'S' : 'C'}-${lt.slug(sec.id).toUpperCase()}-${lt.slug(g.title).toUpperCase()}`.slice(0, 60);
  for (let n = 2; (await db.list('modules', m => m.moduleId === mid)).length; n++) mid = `${mid.replace(/-\d+$/, '')}-${n}`;
  const fromBucket = (members.find(m => m.bucket) || {}).bucket || null;
  await db.put('modules', { id: uid(), moduleId: mid, v: '1.0', status: 'draft', agentType: type, section: sec.id, title: g.title, purpose: g.purpose, topic: g.title, origin: 'extracted', fromBucket, bestPractice: members.some(m => m.best),
    rules: [{ id: 'R1', title: g.title, slot: sec.id, text: g.text }], requires: [...new Set((g.text.match(/\{\{\s*(\w+)\s*\}\}/g) || []).map(s => s.replace(/[{}\s]/g, '')))],
    params: [...new Set((g.text.match(/\[\[(\w+)\]\]/g) || []).map(s => s.slice(2, -2)))].map(p => ({ name: p, label: p.replace(/_/g, ' '), example: '' })),
    options: [], exits: [], policyDeps: [], tests: [], sourceAgents: agents, alternatives: members.filter(m => norm(m.text) !== norm(g.text)).map(m => ({ agent: m.agent, text: m.text })).slice(0, 12),
    owner: user.email, history: [{ at: now(), by: user.email, action: 'extracted', note: `From ${[...new Map(members.map(m => [m.agentId, `${m.agent}${m.version ? ` (Sarvam v${m.version})` : ''}`])).values()].join(', ')}` }] });
  return true;
}
// It can be cut off and carried on: the agents, the structure, the rules read so far and the position in
// both lists are kept in the job.
async function runExtract(J, ctx) {
  const type = J.type, user = J._user, signal = ctx.signal;
  if (!J._agents) {
    J._sk = await skeletonOf(type);
    J._agents = (await pickedAgents(type)).map(a => ({ id: a.id, name: a.name, client: a.client, bucket: a.bucket })); // only the ticked agents
    J._pool = []; J._agentAt = 0; J._sectionAt = 0;
    J.agents = J._agents.map(a => a.name); J.used = [];
    J.total = J._agents.length + J._sk.sections.length + (type === 'collections' ? 1 : 0); J.done = 0;
  }
  const sk = J._sk, agents = J._agents, pool = J._pool;
  for (; J._agentAt < agents.length; J._agentAt++, J.done++, await ctx.save()) {
    const a = agents[J._agentAt];
    if (ctx.stopped()) return finishStopped(J, ctx);
    if (ctx.outOfTime()) return;
    J.step = `Reading ${a.name}`;
    try {
      // The text is read once and kept, so every part comes from the same version.
      const cur = J._cur = J._cur && J._cur.id === a.id ? J._cur : { id: a.id, src: null, parts: { rules: [], next: 0 } };
      const first = !cur.src;
      if (first) { const { agent: _, ...src } = await agentSource(a.id, { signal }); cur.src = src; }
      const t = cur.src;
      if (first) J.used.push({ agent: a.name, version: t.version, newest: t.newest, latest: t.latest, chosen: t.chosen, via: t.via });
      if (first && t.note) J.errors.push(`${a.name}: ${t.note}`);
      const out = await lt.extractRules({ skeleton: sk, agent: a.name, client: a.client, text: t.text, signal, saved: cur.parts, beforePart: async n => {
        if (ctx.outOfTime()) return false;
        if (!(await ctx.attempt(`agent:${a.id}:${n}`))) throw new Error('Took too long, skipped.');
        return true;
      } });
      if (!out) return; // out of time
      // Safety net: whatever the AI left of this lender's names, links or numbers becomes a placeholder.
      const names = examples.namesOf({ name: a.name, cfg: { client: { name: a.client || '' } } }, { name: a.name, client: a.client }, t.text);
      const clean = txt => examples.anonymise(txt, names).replace(/\[client\]/g, '[[client_name]]').replace(/\[agent name\]/g, '[[agent_name]]');
      out.rules.forEach(x => pool.push({ ...x, text: clean(x.text), agent: a.name, agentId: a.id, version: t.version, bucket: a.bucket || 'b1', best: true })); J.read++;
    }
    catch (e) { if (e.code === 'cancelled') return finishStopped(J, ctx); J.errors.push(`${a.name}: ${e.publicMessage || e.message}`); }
  }
  for (; J._sectionAt < sk.sections.length; J._sectionAt++, J.done++, await ctx.save()) {
    const sec = sk.sections[J._sectionAt];
    if (ctx.stopped()) return finishStopped(J, ctx);
    if (ctx.outOfTime()) return;
    J.step = `Merging ${sec.title}`;
    const rules = pool.filter(x => x.section === sec.id);
    if (rules.length && !(await ctx.attempt(`section:${sec.id}`))) J.errors.push(`${sec.title}: Took too long, skipped.`);
    else if (rules.length) {
      try { const { groups } = await lt.mergeSection({ section: sec, rules, signal }); for (const g of groups) { if (await saveGroup(type, sk, sec, g, g.members.map(i => rules[i]), user)) J.created++; else J.updated++; } }
      catch (e) { if (e.code === 'cancelled') return finishStopped(J, ctx); J.errors.push(`${sec.title}: ${e.publicMessage || e.message}`); }
      // The whole section as each agent wrote it, in its own order; the best one is kept as a draft to approve.
      const cands = [...new Set(rules.map(x => x.agentId))].map(id => { const own = rules.filter(x => x.agentId === id); return { agentId: id, agent: own[0].agent, version: own[0].version, text: own.map(x => x.text).join('\n\n') }; });
      try { J.step = `Picking the best ${sec.title}`; const pick = await lt.pickBestSection({ section: sec, candidates: cands, signal }); if (await saveBestSection(type, sec, cands, pick, user)) J.bestSaved = (J.bestSaved || 0) + 1; }
      catch (e) { if (e.code === 'cancelled') return finishStopped(J, ctx); J.errors.push(`Best ${sec.title}: ${e.publicMessage || e.message}`); }
    }
  }
  if (type === 'collections') { J.step = 'Writing later-bucket wording'; if (!(await runBucketWording(J, ctx, new Set(agents.map(a => a.id))))) return ctx.stopped() ? finishStopped(J, ctx) : undefined; J.done++; }
  J.state = 'done'; J.step = ''; J.finishedAt = now();
  await audit(user, 'library.extract', { type, agents: J.read, created: J.created, updated: J.updated, errors: J.errors.length });
}
async function finishStopped(J, ctx) {
  if (ctx.lost()) return; // another instance carries on with it
  J.state = 'stopped'; J.step = ''; J.finishedAt = now();
  await audit(J._user, 'library.extract.stopped', { type: J.type, agents: J.read, created: J.created, updated: J.updated });
}
// Later-bucket wording: every extracted entry that changes with the bucket gets a version for each bucket
// after the one it came from. Entries that read the same in every bucket are marked and skipped next time.
const SAME_IN_EVERY_BUCKET = /identity|rpc|compliance|non.?negotiable|speech|tts|language|pronunciation|environment|input|variable|knowledge|faq|hygiene|silence/i;
// True when every entry is done; false when stopped or out of time.
async function runBucketWording(J, ctx, onlyAgents) {
  const type = J.type, tried = J._worded = J._worded || [];
  const live = PB.BUCKETS.filter(b => !b.legacy), signal = ctx.signal;
  const levers = PB.LEVERS.map(l => ({ ...l, fromBucket: (live.find(b => b.heat >= l.from) || live[0]).short }));
  const picked = onlyAgents || new Set((await agentsOf(type)).filter(a => a.bestPractice).map(a => a.id));
  // Only entries learned from the ticked agents.
  const todo = (await entriesOf(type)).filter(m => m.origin === 'extracted' && !m.bucketSame && !Object.keys(m.byBucket || {}).length && (m.sourceAgents || []).some(a => picked.has(a.id)) && !tried.includes(m.id));
  if (J.wordingTotal == null) { J.wordingTotal = todo.length; J.worded = 0; J.wordingSame = 0; }
  for (const m of todo) {
    if (ctx.stopped() || ctx.outOfTime()) return false;
    const from = live.find(b => b.id === (m.fromBucket || 'b1')) || live[1];
    const rule = (m.rules && m.rules[0] && m.rules[0].text) || '';
    if (!rule.trim()) continue;
    if (SAME_IN_EVERY_BUCKET.test(`${m.section} ${m.title}`)) { await db.put('modules', { ...m, bucketSame: true }); J.wordingSame++; continue; }
    J.step = `Writing later-bucket wording: ${m.title}`;
    try {
      if (!(await ctx.attempt(`wording:${m.id}`))) throw new Error('Took too long, skipped.');
      const out = await lt.bucketWording({ title: m.title, section: m.section, text: rule, from, buckets: live.filter(b => b.heat > from.heat), levers, signal });
      await db.put('modules', { ...m, fromBucket: from.id, bucketSame: out.same, byBucket: out.byBucket, history: [...(m.history || []), { at: now(), by: 'library', action: out.same ? 'same in every bucket' : `wording for ${Object.keys(out.byBucket).length} later buckets` }] });
      if (out.same) J.wordingSame++; else J.worded++;
    } catch (e) { if (e.code === 'cancelled') return false; J.errors.push(`${m.title}: ${e.publicMessage || e.message}`); }
    tried.push(m.id);
  }
  return true;
}
jobs.register('library.extract', runExtract);
jobs.register('library.wording', async (J, ctx) => {
  if (await runBucketWording(J, ctx)) Object.assign(J, { state: 'done', step: '', done: 1, finishedAt: now() });
  else if (ctx.stopped() && !ctx.lost()) Object.assign(J, { state: 'stopped', step: '', finishedAt: now() });
});
const freshJob = (type, step) => ({ type, done: 0, total: 1, read: 0, created: 0, updated: 0, errors: [], step });
const runningJob = async type => { const j = await jobs.status(libJob(type)); return j && j.state === 'running' ? j : null; };
r.post('/library/:type/bucket-wording/start', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req);
  if (type !== 'collections') throw fail(400, 'Bucket wording is for collections agents.');
  const cur = await runningJob(type);
  if (cur) return res.json(cur);
  await pickedAgents(type);
  res.json((await jobs.start(libJob(type), 'library.wording', freshJob(type, 'Writing later-bucket wording'), { user: req.user, agentType: type })).job);
}));

r.post('/library/:type/extract/start', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req);
  const cur = await runningJob(type);
  if (cur) return res.json(cur);
  if (!(await skeletonOf(type))) throw fail(409, 'Confirm the structure (skeleton) first, so rules can be placed in its sections.');
  if (!(await agentsOf(type)).some(a => a.hasPrompt)) throw fail(409, 'No agent of this type has a prompt in the builder. Load the prompts from Sarvam first.');
  await pickedAgents(type);
  res.json((await jobs.start(libJob(type), 'library.extract', freshJob(type, 'Starting'), { user: req.user, agentType: type })).job);
}));
// Stop the running build: the AI request in flight is cut off, and the job ends as "stopped". Entries
// already saved are kept; rules read but not yet merged are dropped.
r.post('/library/:type/extract/stop', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const J = await jobs.stop(libJob(typeOf(req)));
  if (!J) throw fail(409, 'Nothing is running.');
  res.json(J);
}));
r.get('/library/:type/extract/status', h(async (req, res) => res.json((await jobs.status(libJob(typeOf(req)))) || { state: 'idle' })));

// ---------- library from documents (e.g. sales, where no agent exists yet) ----------
r.post('/library/:type/from-docs', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req);
  const docs = (req.body || {}).docs;
  if (!Array.isArray(docs) || !docs.some(d => d && String(d.text || '').trim().length > 50)) throw fail(400, 'Add the client documents first.');
  const sk = await skeletonOf(type);
  const out = await lt.libraryFromDocs({ agentType: type, docs, skeleton: sk });
  let created = 0;
  if (sk) for (const sec of sk.sections) for (const x of out.rules.filter(y => y.section === sec.id)) { if (await saveGroup(type, sk, sec, { title: x.title, purpose: x.src ? `From ${x.src}` : '', text: x.text }, [{ agentId: `doc:${x.src}`, agent: x.src || 'documents', text: x.text }], req.user)) created++; }
  // Without a confirmed skeleton, the proposed structure and rules go back for review: rules are saved once it's confirmed.
  res.json({ skeleton: sk ? null : out.skeleton, rules: sk ? [] : out.rules, created, greeting: out.greeting, provider: out.provider });
}));
r.post('/library/:type/from-docs/save', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req), sk = await skeletonOf(type);
  if (!sk) throw fail(409, 'Confirm the structure first.');
  let created = 0;
  for (const x of ((req.body || {}).rules || []).filter(y => y && y.text)) { const sec = sk.sections.find(s => s.id === x.section) || sk.sections[0]; if (await saveGroup(type, sk, sec, { title: x.title, purpose: x.src ? `From ${x.src}` : '', text: x.text }, [{ agentId: `doc:${x.src}`, agent: x.src || 'documents', text: x.text }], req.user)) created++; }
  res.json({ created });
}));

// ---------- New prompt ----------
// The other client's names come out of copied text first (never left to the AI alone), then the new
// client's names go in. Unknown values stay as [[placeholders]] for the engineer.
function rebrand(text, names, info) {
  const i = info || {};
  return examples.anonymise(text, names)
    .replace(/\[client\]/g, i.client ? i.client : '[[client_name]]').replace(/\[agent name\]/g, i.agentName ? i.agentName : '[[agent_name]]')
    .replace(/\[\[client_name\]\]/g, m => i.client || m).replace(/\[\[agent_name\]\]/g, m => i.agentName || m)
    .replace(/\[link\]/g, '[[payment_link]]').replace(/\[number\]/g, '[[number]]');
}
const aiOn = () => { try { return require('../lib/llm').available().length > 0; } catch (_) { return false; } };
// Tailor rules to the new client. Without AI (or if it fails) the rules come back rebranded only, marked for review.
const fillKnown = (t, i) => String(t).replace(/\[\[client_name\]\]/g, m => (i && i.client) || m).replace(/\[\[agent_name\]\]/g, m => (i && i.agentName) || m);
async function tailor(rules0, info, from, signal) {
  if (!rules0.length) return { rules: [], via: 'none' };
  // The new client's own name and agent name always go in, with or without AI.
  const rules = rules0.map(x => ({ ...x, text: fillKnown(x.text, info) }));
  if (aiOn()) {
    try { const out = await lt.adaptRules({ rules, info, from, signal }); return { rules: out.rules, via: 'ai', provider: out.provider }; }
    catch (e) { if (e.code === 'cancelled') throw e; return { rules: rules.map(x => ({ id: x.id, text: x.text, decision: 'review', reason: `Not tailored: ${e.publicMessage || e.message}`, category: lt.categoryOf(x), adapted: false })), via: 'failed', error: e.publicMessage || e.message }; }
  }
  return { rules: rules.map(x => ({ id: x.id, text: x.text, decision: 'review', reason: 'No AI model is configured, so only the names were changed. Check it for this client.', category: lt.categoryOf(x), adapted: false })), via: 'names' };
}
// Start from a live agent: its prompt placed into the skeleton's sections (by headings; AI when headings
// don't match), the old client's names replaced, and every rule tailored to the new client (adapt: false skips that).
r.post('/library/:type/source', h(async (req, res) => {
  const type = typeOf(req), sk = await skeletonFor(type);
  const body = req.body || {}, info = body.info || {};
  const t = await agentText(String(body.agentId || ''));
  // A live agent is read at its newest committed Sarvam version. A template keeps its approved wording.
  let sarvamVersion = null, fresher = false;
  if (!t.agent.template) {
    try { const src = await agentSource(t.agent.id); if (src.via === 'sarvam' && src.text) { fresher = src.text.trim() !== String(t.text).trim(); t.text = src.text; sarvamVersion = src.version; } } catch (_) { /* keep the builder's copy */ }
  }
  const sameClient = info.client && t.agent.client && String(info.client).trim().toLowerCase() === String(t.agent.client).trim().toLowerCase();
  const names = examples.namesOf(t.prompt, t.agent, t.text);
  const variables = [...new Set((t.text.match(/\{\{\s*(\w+)\s*\}\}/g) || []).map(x => x.replace(/[{}\s]/g, '')))].slice(0, 60);
  // The same client's own agent keeps the lender; the agent's name is the new one either way.
  const own = s => (sameClient ? (info.agentName ? names.persona.reduce((x, n) => x.replace(new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), info.agentName), String(s)) : String(s)) : rebrand(s, names, info));
  // A prompt with headings of its own keeps its own layout, order and numbering, whole: only small edits are made.
  const ref = build.splitReference(t.text);
  if (ref) {
    const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const blocks = ref.sections.flatMap(s => s.blocks.map((b, n) => ({ key: `${s.id}#${n}`, section: s.id, sectionTitle: s.title, title: b.title, was: b.text, text: own(b.text) }))).map((b, n) => ({ ...b, id: `b${n + 1}` }));
    const tl = body.adapt === false || !aiOn() ? { changed: new Map(), via: 'off', failed: 0 } : { ...(await build.tailorReference({ blocks, info, from: t.agent.name, signal: ac.signal })), via: 'ai' };
    if (ac.signal.aborted) return;
    const outS = {};
    for (const b of blocks) { const e = tl.changed.get(b.id), text = e ? e.text : b.text;
      (outS[b.section] = outS[b.section] || []).push({ text, title: b.title, from: { agent: t.agent.name }, decision: 'keep', reason: e && e.reasons.length ? `Changed: ${e.reasons.join('; ')}.` : text !== b.was ? 'Only the names changed.' : 'Copied unchanged.', category: lt.categoryOf({ section: b.sectionTitle, title: b.title, text }), original: text !== b.was ? b.was : null }); }
    return res.json({ agent: { id: t.agent.id, name: t.agent.name, client: t.agent.client || '', template: !!t.agent.template }, greeting: own(t.greeting || ''), greetingNote: '', sections: outS, structure: ref.sections.map(s => ({ id: s.id, title: own(s.title) })),
      checks: [...build.checkReference(ref), ...(tl.failed ? [`The AI could not check ${tl.failed} part${tl.failed > 1 ? 's' : ''} of it for the new client. Read those for the old agent's details.`] : [])], via: 'own', tailored: tl.via, tailorError: null, variables, sarvamVersion, fresher, sameClient: !!sameClient });
  }
  const split = lt.splitBySkeleton(t.text, sk);
  const placed = Object.values(split.sections).flat().join('').length, total = t.text.length || 1;
  // One rule per paragraph, so each can be kept, refined or removed on its own.
  const paras = v => v.flatMap(x => x.split(/\n\s*\n/)).map(x => x.trim()).filter(Boolean);
  let sections = Object.fromEntries(Object.entries(split.sections).map(([k, v]) => [k, paras(v).map(text => ({ text }))])), via = 'headings';
  if (placed / total < 0.7) {
    try { const out = await lt.extractRules({ skeleton: sk, agent: t.agent.name, client: t.agent.client, text: t.text }); sections = Object.fromEntries(sk.sections.map(s => [s.id, out.rules.filter(x => x.section === s.id).map(x => ({ text: x.text, title: x.title }))])); via = 'ai'; }
    catch (e) { if (split.unplaced.length) sections[sk.sections[0].id] = [...(sections[sk.sections[0].id] || []), ...split.unplaced.map(text => ({ text }))]; }
  }
  const flat = []; Object.entries(sections).forEach(([sec, list]) => list.forEach((x, n) => flat.push({ id: `${sec}#${n}`, section: sec, title: x.title || '', text: own(x.text) })));
  const greeting = own(t.greeting || '');
  const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  // The greeting is tailored with the rules: it names the lender and the agent first thing on the call.
  const withGreet = greeting.trim() ? [{ id: 'greeting', section: 'greeting', title: 'Greeting (first line spoken)', text: greeting }, ...flat] : flat;
  const tl = body.adapt === false ? { rules: flat.map(x => ({ id: x.id, text: x.text, decision: 'review', reason: 'Copied as it is.', category: lt.categoryOf(x), adapted: false })), via: 'off' } : await tailor(withGreet, info, `${t.agent.name}${t.agent.client ? `, client ${t.agent.client}` : ''}`, ac.signal);
  if (ac.signal.aborted) return;
  const byId = new Map(tl.rules.map(x => [String(x.id), x]));
  const g = byId.get('greeting');
  const out = Object.fromEntries(sk.sections.map(s => [s.id, flat.filter(x => x.section === s.id).map(x => { const a = byId.get(x.id) || {}; return { text: a.text || x.text, title: x.title, from: { agent: t.agent.name }, decision: a.decision || 'review', reason: a.reason || '', category: a.category || lt.categoryOf(x), original: a.adapted ? x.text : null }; })]));
  res.json({ agent: { id: t.agent.id, name: t.agent.name, client: t.agent.client || '', template: !!t.agent.template }, greeting: g && g.adapted ? g.text : greeting, greetingNote: g && g.adapted ? g.reason : '', sections: out, via, tailored: tl.via, tailorError: tl.error || null,
    variables, sarvamVersion, fresher, sameClient: !!sameClient });
}));

// Candidates for a new agent, per section: library entries (with the tags of the agents they came from) and built-ins.
async function candidatesFor(type, sk, info) {
  const agents = await agentsOf(type), candidates = {};
  const add = (sec, c) => (candidates[sec] = candidates[sec] || []).push(c);
  (await entriesOf(type)).filter(m => m.section && (m.rules || []).length).forEach(m => { const tg = entryTags(m, agents);
    add(m.section, { ref: `M:${m.id}`, title: m.title, purpose: m.purpose, text: pickWording(m, info), agents: (m.sourceAgents || []).map(a => a.name), status: m.status, tagsObj: tg,
      tags: [tg.category, tg.personas.length && `persona ${tg.personas.join('/')}`, tg.languages.length && tg.languages.join('/'), tg.buckets.length && `buckets ${tg.buckets.join('/')}`].filter(Boolean).join(' · ') }); });
  builtinsFor(type, sk, info).forEach(b => add(b.section, { ref: b.ref, title: b.title, purpose: `Built-in (${b.src})`, text: b.text, agents: [], status: 'approved', tags: lt.categoryOf(b), tagsObj: { category: lt.categoryOf(b) } }));
  return candidates;
}
// The wording of an entry for this agent's pressure: the persona sets how firm, not the bucket. A firmer
// wording written for a later bucket is used only when the chosen persona is at least that firm.
function pickWording(m, info) {
  const base = (m.rules || []).map(x => x.text).join('\n\n'), by = m.byBucket || {}, i = info || {};
  const p = PB.personaById(i.persona), heat = p ? p.heat : PB.bucketHeat(i.bucket || 'b1');
  const fit = PB.BUCKETS.filter(b => !b.legacy && by[b.id] && b.heat <= (heat >= 5 ? 6 : heat)).sort((a, b) => b.heat - a.heat)[0];
  const from = PB.bucketHeat(m.fromBucket || 'b1');
  return fit && fit.heat > from ? by[fit.id] : base;
}

// Recommended from the library, for THIS client's objective: every candidate scored per section, the ones
// to use tailored to the client, and an AI-written rule where the library is weak. Nothing is added by itself:
// the browser shows each as a proposal to accept, change or reject.
r.post('/library/:type/recommend', h(async (req, res) => {
  const type = typeOf(req), sk = await skeletonFor(type);
  const info = { ...((req.body || {}).info || {}), type };
  const candidates = await candidatesFor(type, sk, info);
  const local = Object.fromEntries(Object.entries(candidates).map(([sec, list]) => [sec, list.map(c => ({ ref: c.ref, fit: lt.localFit(c, info), reason: 'Ranked by the words it shares with the client details (no AI).' })).sort((a, b) => b.fit - a.fit)]));
  if (!aiOn()) return res.json({ via: 'local', sections: Object.fromEntries(sk.sections.map(s => [s.id, { ranked: local[s.id] || [], use: (local[s.id] || []).slice(0, 1).map(x => x.ref), suggest: null, note: 'No AI model is configured: ranked by shared words only.', weak: false, best: (local[s.id] || [{}])[0].fit || 0 }])), rules: {} });
  const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const rec = await lt.recommend({ skeleton: sk, info, candidates, signal: ac.signal });
  if (ac.signal.aborted) return;
  // Sections the AI left out keep the quick ranking.
  sk.sections.forEach(s => { if (!rec.sections[s.id]) rec.sections[s.id] = { ranked: local[s.id] || [], use: [], suggest: null, note: '', weak: !(local[s.id] || []).length, best: 0 }; });
  const all = new Map(Object.values(candidates).flat().map(c => [c.ref, c]));
  const picks = []; Object.entries(rec.sections).forEach(([sec, x]) => x.use.forEach(ref => { const c = all.get(ref); if (c) picks.push({ id: `${sec}|${ref}`, section: sec, title: c.title, text: c.text, ref }); }));
  const tl = (req.body || {}).tailor === false ? { rules: [] } : await tailor(picks, info, null, ac.signal);
  if (ac.signal.aborted) return;
  const byId = new Map(tl.rules.map(x => [String(x.id), x])), rules = {};
  picks.forEach(p => { const a = byId.get(p.id) || {}, rk = rec.sections[p.section].ranked.find(y => y.ref === p.ref) || {};
    (rules[p.section] = rules[p.section] || []).push({ ref: p.ref, title: p.title, text: a.text || p.text, original: a.adapted ? p.text : null, decision: a.decision || 'review', reason: rk.reason || '', change: a.reason || '', category: a.category || lt.categoryOf(p), fit: rk.fit || null, agents: all.get(p.ref).agents }); });
  res.json({ via: 'ai', sections: rec.sections, rules, tailored: tl.via || 'off', provider: rec.provider });
}));

// Tailor rules picked by hand (from the library, a document or a suggestion) to the new client.
r.post('/library/:type/adapt', h(async (req, res) => {
  const type = typeOf(req);
  const { rules, info } = req.body || {};
  const list = (Array.isArray(rules) ? rules : []).filter(x => x && String(x.text || '').trim()).slice(0, 60).map((x, n) => ({ id: String(x.id || n), section: String(x.section || ''), title: String(x.title || ''), text: String(x.text) }));
  if (!list.length) throw fail(400, 'No rules to tailor.');
  const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const tl = await tailor(list, { ...(info || {}), type }, null, ac.signal);
  if (ac.signal.aborted) return;
  res.json({ rules: tl.rules, via: tl.via, error: tl.error || null });
}));

// ---------- best-practice agent profiles (the Library cards) ----------
const PROFILE_KEYS = ['objective', 'summary', 'persona', 'tone', 'pressure', 'buckets', 'languages', 'voice', 'product', 'rules'];
r.post('/library/:type/agents/:id/profile', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  typeOf(req);
  const a = await db.get('agents', req.params.id); if (!a) throw fail(404, 'Unknown agent.');
  const src = await agentSource(a.id).catch(() => null) || await agentText(a.id);
  let greeting = ''; try { greeting = (await agentText(a.id)).greeting || ''; } catch (_) { /* none */ }
  const prof = await lt.agentProfile({ agent: a.name, client: a.client, text: src.text, greeting });
  const doc = await db.put('agents', { ...(await db.get('agents', a.id)), profile: { ...prof, at: now(), version: src.version || null } });
  await audit(req.user, 'agent.profile', { agent: a.id, by: 'ai' });
  res.json(doc.profile);
}));
r.put('/library/:type/agents/:id/profile', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  typeOf(req);
  const a = await db.get('agents', req.params.id); if (!a) throw fail(404, 'Unknown agent.');
  const b = req.body || {}, cur = a.profile || {};
  const merged = lt.normProfile({ ...cur, ...Object.fromEntries(PROFILE_KEYS.filter(k => b[k] !== undefined).map(k => [k, b[k]])) });
  const doc = await db.put('agents', { ...a, profile: { ...merged, by: 'edited', at: now(), editedBy: req.user.email } });
  await audit(req.user, 'agent.profile', { agent: a.id, by: 'edited' });
  res.json(doc.profile);
}));

r.post('/library/:type/best', h(async (req, res) => {
  const type = typeOf(req), sk = await skeletonFor(type);
  const info = (req.body || {}).info || {};
  const candidates = {};
  const add = (sec, c) => (candidates[sec] = candidates[sec] || []).push(c);
  (await entriesOf(type)).filter(m => m.section && (m.rules || []).length).forEach(m => add(m.section, { ref: `M:${m.id}`, title: m.title, purpose: m.purpose, text: m.rules.map(x => x.text).join('\n'), agents: (m.sourceAgents || []).map(a => a.name), status: m.status }));
  builtinsFor(type, sk, info).forEach(b => add(b.section, { ref: b.ref, title: b.title, purpose: `Built-in (${b.src})`, text: b.text, agents: [], status: 'approved' }));
  const out = await lt.bestModules({ skeleton: sk, info, candidates });
  res.json(out);
}));

// First draft of every section from the client details (and any documents), for when the library has
// nothing yet. Nothing is saved: the rules become library entries once the agent is live and extracted.
r.post('/library/:type/draft', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req), sk = await skeletonFor(type);
  const { info, docs, docsOnly } = req.body || {};
  // The client details as the engineer set them, in words (not raw form fields), so the AI drafts for this client.
  const brief = { name: 'Client details (from New prompt)', text: lt.clientBrief({ ...(info || {}), type }) };
  const list = Array.isArray(docs) ? docs : [];
  if (docsOnly && !list.some(d => d && String(d.text || '').trim().length > 50)) throw fail(400, 'Add the documents first.');
  const out = await lt.libraryFromDocs({ agentType: type, docs: docsOnly ? list : [brief, ...list], skeleton: sk, mode: 'draft' });
  res.json({ rules: out.rules, greeting: out.greeting, provider: out.provider });
}));

// Refine: tailor one rule to this agent, and save the result to the library as a variant of its source.
r.post('/library/:type/refine', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req);
  const { ref, text, title, section, info, note } = req.body || {};
  if (!String(text || '').trim()) throw fail(400, 'Nothing to refine.');
  const out = await lt.refineRule({ text, title, section, info, note });
  // save: false rewrites the rule for this agent only. The library is untouched and the rule keeps its library ref.
  if ((req.body || {}).save === false) return res.json({ text: out.text, changes: out.changes, ref: ref || null, saved: false, provider: out.provider });
  const parent = ref && String(ref).startsWith('M:') ? await db.get('modules', String(ref).slice(2)) : null;
  const base = parent ? parent.moduleId : `${type === 'sales' ? 'S' : 'C'}-${lt.slug(section || 'rule').toUpperCase()}-${lt.slug(title || 'rule').toUpperCase()}`.slice(0, 48);
  let mid = `${base}~${lt.slug((info && info.client) || 'variant').toUpperCase()}`.slice(0, 70);
  for (let n = 2; (await db.list('modules', m => m.moduleId === mid)).length; n++) mid = `${mid.replace(/-\d+$/, '')}-${n}`;
  const doc = await db.put('modules', { id: uid(), moduleId: mid, v: '1.0', status: 'draft', agentType: type, section: section || (parent && parent.section) || null,
    title: `${title || (parent && parent.title) || 'Rule'} · ${(info && info.client) || 'variant'}`.slice(0, 90), purpose: out.changes, topic: title || '', origin: 'refined',
    variantOf: parent ? { id: parent.id, moduleId: parent.moduleId, v: parent.v } : (ref && String(ref).startsWith('B:') ? { builtin: String(ref).slice(2) } : null),
    rules: [{ id: 'R1', title: title || 'Rule', slot: section || '', text: out.text }], options: [], params: [], requires: [], exits: [], policyDeps: [], tests: [], sourceAgents: [],
    refinedFor: { client: (info && info.client) || '', objective: (info && info.objective) || '' }, owner: req.user.email,
    history: [{ at: now(), by: req.user.email, action: 'refined', note: note ? String(note).slice(0, 300) : out.changes }] });
  await audit(req.user, 'library.refine', { type, from: ref || null, module: mid });
  res.json({ text: out.text, changes: out.changes, ref: `M:${doc.id}`, moduleId: mid, saved: true, provider: out.provider });
}));

// All the engineer's answers to drafting questions, applied in one AI call. Nothing is saved to the library.
r.post('/library/:type/refine-batch', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  typeOf(req);
  const { items, info } = req.body || {};
  if (!Array.isArray(items) || !items.length) throw fail(400, 'No answers to apply.');
  const out = await lt.refineWithAnswers({ items, info });
  res.json(out);
}));

// Save: the Greeting plus the Instructions in the skeleton's order, as a draft version.
r.post('/library/:type/compose', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot create prompts.');
  const type = typeOf(req);
  const { name, info, greeting, sections, sourceAgentId, issues, questions, kb, tools } = req.body || {};
  // The knowledge base built in New prompt: kept with the draft (Finalize starts from it) and exported for Sarvam.
  const K = kb && typeof kb === 'object' ? kb : {};
  const kbDoc = { name: String(K.name || '').slice(0, 80), desc: String(K.desc || '').slice(0, 400),
    facts: (Array.isArray(K.facts) ? K.facts : []).slice(0, 300).map(f => ({ k: String(f.k || '').slice(0, 200), v: String(f.v || '').slice(0, 800), src: String(f.src || '').slice(0, 160), kind: String(f.kind || 'other').slice(0, 20) })),
    faqs: (Array.isArray(K.faqs) ? K.faqs : []).slice(0, 300).map(f => ({ q: String(f.q || '').slice(0, 300), a: String(f.a || '').slice(0, 800), src: String(f.src || '').slice(0, 160) })) };
  // A draft is always saved, whatever the checks say: open issues and questions are kept with it and shown on its page.
  const secs = (Array.isArray(sections) ? sections : []).map(s => ({ id: String(s.id), title: String(s.title || s.id), rules: (s.rules || []).map(x => String(x.text || '').trim()).filter(Boolean), refs: (s.rules || []).map(x => x.ref).filter(Boolean) }));
  // Sarvam follows the caller's language itself and refuses prompt lines that do it, so they are left out.
  const lang = secs.flatMap(s => s.rules.flatMap(t => rules.languageLines(t)));
  if (lang.length) for (const s of secs) s.rules = s.rules.map(t => rules.removeLines(t, lang)).filter(Boolean);
  // Every {{variable}} the prompt uses is explained once.
  const defs = rules.variablesText(secs.flatMap(s => s.rules).join('\n\n'), greeting);
  if (defs) { const env = secs.find(s => s.id === 'environment' && s.rules.length) || secs.find(s => /\b(inputs|variables|environment)\b/i.test(s.title) && s.rules.length); if (env) env.rules.push(defs); else secs.unshift({ id: 'environment', title: 'Environment', rules: [defs], refs: [] }); }
  for (let i = secs.length - 1; i >= 0; i--) if (!secs[i].rules.length) secs.splice(i, 1);
  const text = secs.map(s => `## ${s.title}\n\n${s.rules.join('\n\n')}`).join('\n\n');
  // The prompt keeps its own sections (Introduction, Pitch, Consent…) for feedback and fixes.
  const imp = { sections: Object.fromEntries(secs.map(s => [s.id, s.rules.join('\n\n')])), order: secs.map(s => s.id), titles: Object.fromEntries(secs.map(s => [s.id, s.title])) };
  const uses = [];
  for (const ref of secs.flatMap(s => s.refs)) { if (String(ref).startsWith('M:')) { const m = await db.get('modules', String(ref).slice(2)); if (m) uses.push({ moduleId: m.moduleId, moduleVersion: m.v, docId: m.id }); } else uses.push({ builtin: String(ref).slice(2) }); }
  const prompt = await db.put('prompts', { id: uid(), name: String(name || `${(info && info.client) || 'New'} · ${(info && info.agentName) || 'agent'}`).slice(0, 120), agentId: null, agentType: type, cfg: cfgFrom(info), info: info || {}, createdBy: req.user.email, sourceAgentId: sourceAgentId || null,
    varDefs: tools && tools.disp ? [rules.dispositionVar(type, !!tools.transfer)] : [] });
  const ver = await db.put('versions', { id: uid(), promptId: prompt.id, v: '1.0', status: 'draft', by: req.user.email, rev: 0, sections: imp.sections, order: imp.order, titles: imp.titles, sarvamText: text, greeting: String(greeting || '').trim(),
    note: 'Built with New prompt', src: 'New prompt', usesModules: uses, kb: kbDoc.facts.length || kbDoc.faqs.length || kbDoc.name ? kbDoc : null,
    openIssues: [...(lang.length ? [{ t: `${lang.length} line${lang.length === 1 ? '' : 's'} about choosing the language left out`, d: `Sarvam follows the caller's language itself. Set the languages on the Settings tab. First line: ${lang[0].text}` }] : []), ...(Array.isArray(issues) ? issues : [])].map(x => ({ t: String(x.t || '').slice(0, 200), d: String(x.d || '').slice(0, 400) })).slice(0, 30),
    openQuestions: (Array.isArray(questions) ? questions : []).map(x => ({ section: String(x.section || '').slice(0, 80), rule: String(x.rule || '').slice(0, 300), ask: String(x.ask || '').slice(0, 300) })).slice(0, 60), skeletonSections: secs.map(s => s.id), history: [{ at: now(), by: req.user.email, action: 'created', note: `New prompt (${type})` }] });
  await db.put('prompts', { ...prompt, latestVersionId: ver.id });
  await audit(req.user, 'prompt.compose', { type, prompt: prompt.id, sections: secs.length, modules: uses.length });
  res.json({ promptId: prompt.id, versionId: ver.id, chars: text.length, openIssues: ver.openIssues.length, openQuestions: ver.openQuestions.length });
}));

// What went well in the calls, written as instructions into the prompt being built. Text is masked before it is sent; nothing is saved.
r.post('/library/:type/from-transcripts', h(async (req, res) => {
  if (!can(req.user, 'edit')) throw fail(403, 'Your role cannot do this.');
  const type = typeOf(req), sk = await skeletonFor(type);
  if (!aiOn()) throw fail(409, 'Reading transcripts needs an AI model. None is configured.');
  const { transcripts, info, rules, variables, sections, greeting } = req.body || {};
  const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const out = await build.fromCalls({ sections: Array.isArray(sections) && sections.length ? sections : sk.sections, greeting, info: { ...(info || {}), type }, transcripts, rules: Array.isArray(rules) ? rules : [],
    variables: (Array.isArray(variables) ? variables : []).filter(v => /^\w{2,40}$/.test(v)), signal: ac.signal });
  if (ac.signal.aborted) return;
  await audit(req.user, 'library.from-transcripts', { type, calls: (transcripts || []).length, changed: out.edits.length, added: out.added.length });
  res.json(out);
}));

module.exports = r;
