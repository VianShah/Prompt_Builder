// Rule library per agent type, and the 4-step New prompt built on it.
// Loaded after app.js and uses its helpers (api, esc, run, toast, render, L, R, ACT, ROUTES...).
//
// Library page: confirm the structure (skeleton) of each agent type, fill the library from the live
// agents (or from documents), and approve entries.
// New prompt:   1 Client · 2 Source (recommended from the library, a live agent, or a clean slate; every rule
// tailored to the client) · 3 Review (accept, edit or reject each rule, by kind) · 4 Knowledge base.

const NP_TYPES = [["collections", "Collections"], ["sales", "Sales"]];
const npTypeT = t => (NP_TYPES.find(x => x[0] === t) || [t, t])[1];
R.libs = R.libs || {};
async function loadLibType(type, force) { if (!R.libs[type] || force) R.libs[type] = await api("GET", `/library/${type}`); return R.libs[type]; }
const libOf = type => R.libs[type] || null;
const npRid = () => Math.random().toString(36).slice(2, 10);

// ---------- New prompt state ----------
// A rule in Review: { id, text, title, ref, from, category, decision: pending | accepted | rejected,
//   ai: keep | review | drop (the AI's suggestion, never applied by itself), reason, change, original, fit, notes }
// Only accepted and pending rules are saved; rejected ones stay visible (greyed) so they can be brought back.
function npState() {
  if (!L.np) L.np = { step: 0, info: { type: "collections", client: "", legal: "", agentName: "", gender: "female", product: "", productDesc: "", objective: "", languages: ["Hindi", "English"], callingAs: "lender", bucket: "b1", persona: "", levers: [...DEFAULT_LEVERS] }, source: { kind: "library", agentId: "", adapt: true }, greeting: "", secs: {}, name: "", rec: null, kb: npKbBlank() };
  const np = L.np; if (!np.kb) np.kb = npKbBlank(); if (np.source.adapt === undefined) np.source.adapt = true;
  return np;
}
function npKbBlank() { return { name: "", desc: "", facts: [], faqs: [], lookup: true, inline: false }; }
// The persona is chosen on its own: any bucket can take any persona. Until one is chosen, the bucket suggests one.
const npPersona = i => i.type === "sales" ? "" : (personaById(i.persona) ? i.persona : personaForBucket(i.bucket || "b1"));
const npInfo = np => ({ ...np.info, persona: npPersona(np.info) });
// Built-in block text with this agent's details (client name, product, persona...).
function npCfg(info) {
  const c = baseCfg();
  Object.assign(c.client, { name: info.client || "", legal: info.legal || "", agentName: info.agentName || "", agentGender: info.gender === "male" ? "male" : "female", productDesc: info.productDesc || "" });
  if (PRODUCTS.includes(info.product)) c.client.product = info.product;
  if ((info.languages || []).length) c.client.languages = info.languages.filter(l => LANGS.includes(l));
  if (info.bucket) c.bucket = info.bucket;
  if (Array.isArray(info.levers)) { c.policy.levers = info.levers.filter(l => leverById(l)); c.policy.leversAnyBucket = true; }
  c.persona = npPersona(info) || personaForBucket(c.bucket);
  return c;
}
// Built-in blocks write call variables as {name}; Sarvam fills only {{name}}, so New prompt uses that form.
const sarvamVars = t => String(t).replace(/(?<!\{)\{([a-z_][a-z0-9_]*)\}(?!\})/g, "{{$1}}");
function builtinText(b, info) { const blk = blockById(b.id); try { return sarvamVars(blk ? String(blk.text(npCfg(info))).trim() : b.text); } catch (_) { return sarvamVars(b.text); } }
// The wording of a library entry for this agent: the persona sets how firm. A firmer wording written for a
// later bucket is used only when the chosen persona is at least that firm; Pushy takes the firmest (same rule as the server).
function npWording(e, info) {
  const base = e.rules.map(r => r.text).join("\n\n"), by = e.byBucket || {}, p = personaById(npPersona(info)), heat = p ? p.heat : bucketHeat(info.bucket || "b1");
  const fit = BUCKETS.filter(b => !b.legacy && by[b.id] && b.heat <= (heat >= 5 ? 6 : heat)).sort((a, b) => b.heat - a.heat)[0];
  return fit && fit.heat > bucketHeat(e.fromBucket || "b1") ? { text: by[fit.id], forBucket: fit.id } : { text: base, forBucket: null };
}
// A quick fit score from shared words and the source agents' persona and languages (no AI). The AI
// recommendation replaces it when it has run.
function npFit(e, info) {
  const words = s => new Set(String(s || "").toLowerCase().match(/[a-zऀ-ॿ]{4,}/g) || []);
  const want = words([info.objective, info.product, info.productDesc].join(" ")), have = words([e.title, e.purpose, e.text].join(" "));
  let hit = 0; want.forEach(w => { if (have.has(w)) hit++; });
  let s = 40 + Math.min(35, hit * 7); const t = e.tags || {};
  if ((t.personas || []).length) s += t.personas.includes(npPersona(info)) ? 15 : -10;
  if ((t.languages || []).length) s += (info.languages || []).some(l => t.languages.includes(l)) ? 5 : -5;
  if (e.status === "approved") s += 5;
  return Math.max(0, Math.min(95, s));
}
// Library entries for one section, ranked for this client: by the AI recommendation when there is one.
function sectionEntries(type, secId, info, rec) {
  const lib = libOf(type); if (!lib) return [];
  const R0 = rec && rec[secId], rank = new Map(((R0 && R0.ranked) || []).map(x => [x.ref, x])), use = new Set((R0 && R0.use) || []);
  const mods = lib.entries.filter(e => e.section === secId && e.rules.length).map(e => { const w = npWording(e, info); return { ...e, text: w.text, forBucket: w.forBucket }; });
  const bis = lib.builtins.filter(b => b.section === secId).map(b => ({ ...b, status: "approved", agents: [], tags: { category: b.category || "" }, text: builtinText(b, info) }));
  return [...mods, ...bis].map(e => { const r = rank.get(e.ref); return { ...e, fit: r ? r.fit : npFit(e, info), why: r ? r.reason : "", rec: use.has(e.ref), aiRanked: !!r }; })
    .sort((a, b) => (b.rec - a.rec) || (b.fit - a.fit));
}
const npRules = (np, id) => np.secs[id] || (np.secs[id] = []);
const npBulkOk = x => x.decision === "pending" && x.category !== "compliance";
const npLive = (np, id) => npRules(np, id).filter(x => x.decision !== "rejected");
function npAdd(np, secId, rule) {
  const list = npRules(np, secId);
  if (rule.ref && list.some(x => x.ref === rule.ref)) return false;
  if (list.some(x => x.text.trim() === String(rule.text).trim())) return false;
  list.push({ id: npRid(), decision: "pending", ...rule, category: rule.category || npCatOf(secId, rule) }); return true;
}
const NP_CATS = { compliance: "Compliance", questionnaire: "Questionnaire", objection: "Objection handling", negotiation: "Negotiation", persona: "Persona and tone", knowledge: "Knowledge base", closing: "Closing", flow: "Conversation flow", other: "Other" };
const NP_CAT_RE = [["compliance", /complian|rbi|fair practice|disclos|consent|dnd|privacy|third.?part|regulat|threat|harass|calling hours|legal/i], ["questionnaire", /question|verif|identity|right.?party|rpc|eligib|qualif|kyc|income/i], ["objection", /objection|refus|not interested|dispute|already paid|busy|later|special case|edge case/i], ["negotiation", /negotiat|partial|ladder|settle|waiver|ptp|promise|persua|lever|consequence|benefit|offer|emi|amount/i], ["persona", /persona|tone|voice|speech|language|pronunc|style|tts/i], ["knowledge", /knowledge|faq|product fact|fee|lookup/i], ["closing", /clos|wrap|disposition|end the call|goodbye/i], ["flow", /flow|step|opening|greeting|introduc|objective|environment|variable/i]];
function npCatOf(secId, x) { for (const src of [x.title || "", secId || "", String(x.text || "").slice(0, 400)]) for (const [id, re] of NP_CAT_RE) if (re.test(src)) return id; return "other"; }
const npAll = np => Object.values(np.secs).flat();
const npAllText = np => [np.greeting, ...npAll(np).filter(x => x.decision !== "rejected").map(x => x.text)].join("\n");
// Checks flag what still needs attention. They never block saving a draft; each has its own fix.
const npOtherClients = (np, all) => {
  const mine = String(np.info.client || "").trim().toLowerCase();
  const others = [...new Set([...(R.agents || []).map(a => a.client), ...Object.values(R.libs || {}).flatMap(l => (l && l.agents || []).map(a => a.client))].map(c => String(c || "").trim()).filter(c => c.length > 2 && c.toLowerCase() !== mine))];
  return others.filter(c => new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(all));
};
const npOpenNotes = np => Object.entries(np.secs).flatMap(([sec, list]) => list.filter(x => x.decision !== "rejected").flatMap(x => (x.notes || []).filter(n => !n.done).map(n => ({ sec, rule: x, note: n }))));
// Call variables Sarvam fills on every call. Anything else in {{…}} is probably a typo.
const NP_KNOWN_VARS = new Set((Array.isArray(typeof SCHEMA !== "undefined" && SCHEMA) ? SCHEMA.map(x => x.k) : []).concat(["customer_name", "agent_name", "client_name", "due_date", "emi_amount", "overdue_amount", "total_outstanding", "loan_id", "payment_link", "link_live", "prior_context", "today", "current_time", "language", "product", "offer_amount"]));
function npChecks(np, sk) {
  const out = [];
  if (!np.greeting.trim()) out.push({ lvl: "warn", t: "Greeting is empty", d: "Sarvam needs a greeting before this agent can go live.", fix: "greet" });
  sk.sections.filter(s => s.mandatory && !npLive(np, s.id).length).forEach(s => out.push({ lvl: "warn", t: `${s.title} is empty`, d: "Part of the standard structure.", sec: s.id, fix: "sec" }));
  const pend = npAll(np).filter(x => x.decision === "pending").length;
  if (pend) out.push({ lvl: "warn", t: `${pend} rule${pend === 1 ? "" : "s"} not reviewed yet`, d: "Accept, change or reject each one. Unreviewed rules are saved, and listed as open on the draft.", fix: "pending" });
  const all = npAllText(np);
  const params = [...new Set((all.match(/\[\[(\w+)\]\]/g) || []).map(x => x.slice(2, -2)))];
  if (params.length) out.push({ lvl: "warn", t: `${params.length} placeholder${params.length === 1 ? "" : "s"} to fill`, d: "Values only this client has.", params, fix: "params" });
  if (/\[CONFIRM[:\]]/i.test(all)) out.push({ lvl: "warn", t: "Some rules still contain [CONFIRM: …]", d: "Turn them into questions beside their rules, and the rule text reads cleanly.", fix: "confirm" });
  const hits = npOtherClients(np, all);
  if (hits.length) out.push({ lvl: "err", t: `Mentions another client: ${hits.join(", ")}`, d: "Rules copied from other agents carry their client's name.", hits, fix: "client" });
  const odd = npVars(np).filter(v => !NP_KNOWN_VARS.has(v) && !(np.knownVars || []).includes(v));
  if (odd.length) out.push({ lvl: "warn", t: `Unknown call variable${odd.length === 1 ? "" : "s"}: ${odd.map(v => `{{${v}}}`).join(", ")}`, d: "Sarvam fills only the variables the call sends. Check the spelling, or make sure the dialer sends it." });
  const open = npOpenNotes(np);
  if (open.length) out.push({ lvl: "info", t: `${open.length} question${open.length === 1 ? "" : "s"} to answer`, d: "Shown beside their rules. Answer them, or save and answer later.", fix: "notes" });
  return out;
}
// Suggested values for common placeholders, from the client details.
function npParamGuess(np, k) {
  const i = np.info, n = k.toLowerCase();
  if (/agent_?name/.test(n)) return i.agentName || "";
  if (/legal/.test(n)) return i.legal || "";
  if (/client|company|lender|brand|bank/.test(n)) return i.client || "";
  if (/product/.test(n)) return i.product || "";
  return "";
}
// "[CONFIRM: minimum income]" in a rule -> clean text + a question beside the rule.
function npTakeAsks(text, asks) {
  const qs = [...(asks || [])];
  const clean = String(text || "").replace(/\s*\[CONFIRM:?\s*([^\]]*)\]/gi, (m, what) => { if (what.trim()) qs.push(`Confirm: ${what.trim()}`); return what.trim() ? ` ${what.trim()}` : ""; }).replace(/\s{2,}/g, " ").trim();
  return { text: clean, notes: qs.map(ask => ({ id: npRid(), ask })) };
}
const npGreetExample = np => `Namaste {{customer_name}}, main ${np.info.agentName || "Meera"} ${np.info.gender === "male" ? "bol raha" : "bol rahi"} hoon ${np.info.client || "KreditBee"} se.`;
const npVars = np => [...new Set((npAllText(np).match(/\{\{\s*(\w+)\s*\}\}/g) || []).map(s => s.replace(/[{}\s]/g, "")))];

// ---------- New prompt view ----------
const NP_STEPS = ["Client", "Source", "Review", "Knowledge base"];
// Review and Knowledge base open only once a source has been applied, so Review never starts empty by accident.
// Prompts started before this flag existed count as sourced when they already have rules or a greeting.
const npSourced = np => !!(np.sourced || npAll(np).length || String(np.greeting || "").trim());
function viewNewPrompt() {
  const np = npState(), lib = libOf(np.info.type);
  const ready = !!(np.info.client.trim() && np.info.objective.trim());
  const steps = `<div class="np-steps">${NP_STEPS.map((s, i) => `<button type="button" data-act="np-step" data-i="${i}" aria-current="${i === np.step ? "step" : "false"}" ${i > 0 && (!lib || !ready) || i > 1 && !npSourced(np) ? "disabled" : ""} ${i > 1 && !npSourced(np) ? `title="Choose a source in step 2 first"` : ""}><span class="n">${i + 1}</span>${s}</button>`).join('<span class="sep">—</span>')}</div>`;
  const body = [npClient, npSource, npReview, npKbStep][np.step](np, lib);
  return `<div class="view-head"><div><h1>New agent prompt</h1><p>${npTypeT(np.info.type)} agent${np.info.client ? ` for ${esc(np.info.client)}` : ""} · saved in this browser as you go</p></div>
   <div class="row" style="gap:8px"><button class="btn ghost" data-act="np-reset">Start over</button></div></div>
   ${np.step > 0 ? `<div class="small muted" style="margin:-18px 0 16px">Continuing the prompt you started. <a href="#" data-act="np-reset">Start over</a> to begin a new one.</div>` : ""}
   ${steps}<div class="np-body">${body}</div>`;
}
const npDefaultName = np => `${np.info.client || "New"} · ${np.info.agentName || "agent"}`; // the server's default
const npField = (label, k, val, hint = "", ph = "") => `<label class="f">${label}${hint ? ` <span class="hint">${hint}</span>` : ""}<input type="text" data-np="info.${k}" id="np-${k}" value="${esc(val || "")}" placeholder="${esc(ph)}"></label>`;
const npSeg = (k, opts, val) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button type="button" data-act="np-set" data-k="${k}" data-v="${esc(v)}" aria-pressed="${val === v}">${esc(l)}</button>`).join("")}</div>`;
// Collections: the bucket says who is called; the persona says how firm the agent is; the levers are the
// consequence lines this lender allows. The three are chosen separately.
function npBucketLevers(i) {
  const b = i.bucket || "b1", lv = Array.isArray(i.levers) ? i.levers : DEFAULT_LEVERS, sug = personaForBucket(b), cur = npPersona(i);
  return `<div class="fgrid"><label class="f">Bucket <span class="hint">(who is called)</span><select data-np="info.bucket" id="np-bucket">${BUCKETS.filter(x => !x.legacy).map(x => `<option value="${x.id}" ${x.id === b ? "selected" : ""}>${esc(x.t)}</option>`).join("")}</select></label><span></span></div>
   <div><div class="lbl">Persona and pressure style <span class="hint">(any bucket can use any style: a Bucket 3 agent can be friendly, a Bucket 2 agent pushy)</span></div>
    <div class="np-personas" role="group">${PERSONAS.map(p => `<button type="button" class="opt" data-act="np-set" data-k="persona" data-v="${p.id}" aria-pressed="${cur === p.id}"><b>${esc(p.t)}${p.id === sug ? ` <span class="chip">usual for this bucket</span>` : ""}</b><span>${esc(p.d)}</span></button>`).join("")}</div>
    ${i.persona ? "" : `<div class="small muted">Not chosen yet, so the usual style for this bucket is used: <b>${esc(personaById(sug).t)}</b>.</div>`}</div>
   <div><div class="lbl">Consequence and benefit lines the agent may use <span class="hint">(tick only what is true for this lender; used in any bucket you tick them for)</span></div><div class="row" style="gap:6px;flex-wrap:wrap">${LEVERS.map(l => { const at = BUCKETS.find(x => !x.legacy && x.heat >= l.from); return `<button type="button" class="btn sm" data-act="np-lever" data-l="${l.id}" aria-pressed="${lv.includes(l.id)}" title="${esc(l.stick)}">${esc(l.t)}${l.from > 1 ? ` <span class="muted">· usually from ${esc(at.short)}</span>` : ""}</button>`; }).join("")}</div></div>`;
}
function npClient(np, lib) {
  const i = np.info, ready = i.client.trim() && i.objective.trim();
  return `<div class="stack">
   <div><h2>Client</h2><p class="muted">Who the agent works for and what it must achieve. Every rule, from the library, another agent or the AI, is tailored to these details.</p></div>
   <div class="row" style="gap:10px"><span class="small muted">Agent type</span>${npSeg("type", NP_TYPES, i.type)}</div>
   <div class="fgrid">${npField("Client name *", "client", i.client, "(as the agent says it)", "e.g. KreditBee")}${npField("Agent name", "agentName", i.agentName, "", "e.g. Meera")}</div>
   <label class="f">Prompt name <span class="hint">(optional: how it's listed in the builder)</span><input type="text" data-np="name" id="np-name" value="${esc(np.name)}" placeholder="${esc(npDefaultName(np))}"></label>
   <label class="f">Objective * <span class="hint">(what a successful call achieves; the library is ranked against it)</span><textarea rows="3" data-np="info.objective" id="np-objective" placeholder="${i.type === "sales" ? "e.g. Explain the card's benefits to pre-approved customers and get consent to start the application." : "e.g. Get a promise to pay with a date from customers 1–30 days overdue."}">${esc(i.objective)}</textarea></label>
   <div class="fgrid">${npField("Product", "product", i.product, "", i.type === "sales" ? "e.g. Platinum credit card" : "e.g. Personal loan")}${npField("Legal name", "legal", i.legal, "(optional)")}</div>
   <label class="f">Client policy and compliance notes <span class="hint">(optional: what's allowed and not, tone, fees the agent may mention)</span><textarea rows="2" data-np="info.productDesc" id="np-desc">${esc(i.productDesc)}</textarea></label>
   ${i.type === "collections" ? npBucketLevers(i) : ""}
   ${trow("Agent voice", "Sets gendered verb forms (bol rahi / bol raha).", npSeg("gender", [["female", "Female"], ["male", "Male"]], i.gender))}
   <div><div class="lbl">Languages</div><div class="row" style="gap:6px;flex-wrap:wrap">${LANGS.map(l => `<button type="button" class="btn sm" data-act="np-lang" data-l="${l}" aria-pressed="${(i.languages || []).includes(l)}">${l}</button>`).join("")}</div></div>
   <div class="step-foot"><span class="small muted">${ready ? "" : "Add the client name and the objective to continue."}</span><button class="btn primary" data-act="np-step" data-i="1" ${lib && ready ? "" : "disabled"}>Next: Source →</button></div></div>`;
}
// How well a live agent matches this client, from its Library profile (no AI). null when it has no profile.
function npAgentFit(a, info) {
  const p = a.profile; if (!p) return null;
  let s = 45; const per = npPersona(info);
  if (p.persona && per) s += p.persona === per ? 20 : -10;
  if ((p.languages || []).length) s += (info.languages || []).some(l => p.languages.includes(l)) ? 10 : -5;
  if (info.bucket && (p.buckets || []).length) s += p.buckets.includes(info.bucket) ? 10 : 0;
  const w = s0 => new Set(String(s0 || "").toLowerCase().match(/[a-z]{4,}/g) || []), want = w(`${info.product} ${info.objective}`), have = w(`${p.product} ${p.objective}`);
  let hit = 0; want.forEach(x => { if (have.has(x)) hit++; }); s += Math.min(15, hit * 5);
  return Math.max(0, Math.min(98, s));
}
function npSource(np, lib) {
  const tpl = (R.agents || []).filter(a => a.template && a.promptId);
  const agents = [...tpl.map(a => ({ id: a.id, name: a.name, client: a.client || "", template: true, profile: ((lib.agents || []).find(x => x.id === a.id) || {}).profile || null })), ...(lib.agents || []).filter(a => a.hasPrompt && !tpl.some(t => t.id === a.id))]
    .map(a => ({ ...a, fit: npAgentFit(a, np.info) })).sort((a, b) => (b.template - a.template) || ((b.fit ?? -1) - (a.fit ?? -1)));
  const s = np.source, nLib = lib.entries.length + lib.builtins.length, busy = R.npCtl;
  const card = a => { const p = a.profile; return `<button type="button" class="opt np-agent" data-act="np-src-agent" data-id="${esc(a.id)}" aria-pressed="${s.agentId === a.id}">
     <b>${esc(a.name)}${a.template ? ` <span class="chip acc">template</span>` : ""}${a.fit != null ? ` <span class="chip ${a.fit >= 70 ? "ok" : a.fit < 50 ? "warn" : ""}">${a.fit}% match</span>` : ""}</b>
     <span>${esc(a.client || "")}${p ? ` · ${esc((personaById(p.persona) || {}).t || "")}${(p.languages || []).length ? ` · ${esc(p.languages.join(", "))}` : ""}` : ""}</span>
     ${p && p.objective ? `<span>${esc(p.objective)}</span>` : `<span class="muted">No profile yet: read it on the Library page to see how well it matches.</span>`}</button>`; };
  return `<div class="stack">
   <div><h2>Source</h2><p class="muted">Where the first rules come from. Whatever you pick, every rule is tailored to ${esc(np.info.client || "this client")} and comes to Review as a proposal you accept, change or reject.</p></div>
   <div class="choice">
    <button type="button" class="opt" data-act="np-src" data-k="library" aria-pressed="${s.kind === "library"}" ${nLib ? "" : "disabled"}><b>Recommended from the library</b><span>${nLib ? `The AI ranks ${nLib} library rules against your objective, picks the best per section, tailors them, and writes a better rule where the library is weak.` : "The library is empty for this agent type."}</span></button>
    <button type="button" class="opt" data-act="np-src" data-k="agent" aria-pressed="${s.kind === "agent"}"><b>A template or live agent</b><span>Its rules, rewritten for ${esc(np.info.client || "this client")}: names, product, persona, pressure and languages. Rules that don't fit are flagged.</span></button>
    <button type="button" class="opt" data-act="np-src" data-k="blank" aria-pressed="${s.kind === "blank"}"><b>Clean slate</b><span>Empty sections. Each one shows the best library rules for your objective, one click to add.</span></button>
   </div>
   ${s.kind === "agent" ? (agents.length ? `<div class="np-agents">${agents.map(card).join("")}</div>
     <label class="check small"><input type="checkbox" data-act-check="np-adapt" ${s.adapt ? "checked" : ""}> Tailor every rule to ${esc(np.info.client || "this client")} (recommended). Unticked, only other clients' names are replaced.</label>` : `<div class="small muted">No ${npTypeT(np.info.type).toLowerCase()} agent has a prompt in the builder yet.</div>`) : ""}
   ${npBestChecklist(np, lib)}
   <div class="small muted">The structure: <b>Greeting</b> · ${lib.skeleton.sections.map(x => `${esc(x.title)}${x.mandatory ? "" : " <span class='muted'>(optional)</span>"}`).join(" · ")}</div>
   ${npAll(np).length ? `<div class="small" style="color:var(--warn)">Continuing replaces the ${npAll(np).length} rules already in Review.</div>` : ""}
   <div class="step-foot"><button class="btn ghost" data-act="np-step" data-i="0">← Back</button><span class="row" style="gap:8px">${busy ? `<button class="btn" data-act="np-stop">Stop</button>` : ""}<button class="btn primary ${s.kind === "blank" ? "" : "ai"}" data-act="np-go-review" ${(s.kind === "agent" && !s.agentId) || busy ? "disabled" : ""}>${busy ? esc(busy.label) : s.kind === "library" ? "Recommend and tailor →" : s.kind === "agent" ? "Copy and tailor →" : "Next: Review →"}</button></span></div></div>`;
}
// Approved best sections, offered at Source. Ticked ones (all, until unticked) replace what the source gives for that
// section and arrive in Review as one proposal each, tailored to the client.
const npBestOffered = lib => (lib.bestSections || []).filter(b => b.approved && lib.skeleton.sections.some(s => s.id === b.section));
const npBestOn = (np, secId) => !(np.source.best && np.source.best[secId] === false);
function npBestChecklist(np, lib) {
  const list = npBestOffered(lib); if (!list.length) return "";
  const title = id => (lib.skeleton.sections.find(s => s.id === id) || {}).title || id;
  const on = list.filter(b => npBestOn(np, b.section)).length;
  return `<section class="np-sec"><div><h3>Proven sections from the library</h3><p class="small muted">Approved best versions of these sections are in the library. Tick the ones to use: each replaces what the source above gives for that section, is tailored to ${esc(np.info.client || "this client")}, and arrives in Review for you to accept. ${on} of ${list.length} ticked.</p></div>
   ${list.map(b => `<div class="np-best"><label class="check"><input type="checkbox" data-act-check="np-best" data-sec="${esc(b.section)}" ${npBestOn(np, b.section) ? "checked" : ""}><span><b>${esc(title(b.section))}</b> <span class="small muted">· from ${esc(b.approved.agent)} · v${esc(b.approved.v)} approved</span>${b.approved.reason ? `<div class="small muted">${esc(b.approved.reason)}</div>` : ""}</span></label>
     <details><summary class="small">Read it</summary><div class="np-text small" style="margin-top:6px">${mdInline(b.approved.text).replace(/\n/g, "<br>")}</div></details></div>`).join("")}</section>`;
}
// Puts the ticked best sections into Review. Returns false when the tailoring was stopped.
async function npApplyBest(np, lib) {
  const picks = npBestOffered(lib).filter(b => npBestOn(np, b.section)); if (!picks.length) return true;
  let tl = null;
  if (aiOn()) { tl = await npLong("Tailoring the best sections…", sig => api("POST", `/library/${np.info.type}/adapt`, { info: npInfo(np), rules: picks.map(b => ({ id: b.section, section: b.section, title: b.title, text: b.approved.text })) }, { signal: sig })); if (!tl) return false; }
  picks.forEach(b => {
    const a = tl && (tl.rules || []).find(x => String(x.id) === b.section), sec = b.section;
    np.secs[sec] = [];
    npAdd(np, sec, { text: a ? a.text : b.approved.text, title: b.title, ref: b.approved.ref, agents: [b.approved.agent], best: { agent: b.approved.agent, v: b.approved.v }, reason: b.approved.reason,
      ai: a && tl.via === "ai" ? a.decision : null, change: a && a.adapted ? a.reason : "", original: a && a.adapted ? b.approved.text : null, category: a && a.category });
  });
  return true;
}
// One bar for every open question: answer them beside their rules, then apply all in a single AI call.
const NP_NA = /^\s*(n\/?a|not applicable|na|skip|dismiss|don'?t (want to )?answer.*|no answer)\s*\.?\s*$/i;
function npNotesBar(np) {
  const open = npOpenNotes(np); if (!open.length) return "";
  const ready = open.filter(o => (o.note.draft || "").trim()).length;
  return `<div class="np-notesbar"><div><b>${open.length} question${open.length === 1 ? "" : "s"} to answer</b><div class="small muted">Answer them beside their rules. Write N/A (or click Not applicable) on any you don't want to answer. Nothing is rewritten until you apply them all at once.</div></div>
   <div class="row" style="gap:8px"><button class="btn primary ai" data-act="np-notes-apply-all" ${aiOn() ? "" : "disabled title='No AI model configured'"}>Apply all answers${ready ? ` (${ready})` : ""}</button></div></div>`;
}
function npRuleRow(np, secId, x, sk) {
  if (R.npCat && x.category !== R.npCat) return "";
  const open = x.decision === "rejected" ? [] : (x.notes || []).filter(n => !n.done);
  if (!open.length) return npRuleBox(np, secId, x, sk);
  return `<div class="np-row">${npRuleBox(np, secId, x, sk)}<div class="np-notes">${open.map(n => `<div class="np-note" id="np-note-${n.id}"><div class="small"><b>Question</b> ${esc(n.ask)}</div>
    <input type="text" id="np-ans-${n.id}" data-np-ans="${n.id}" data-id="${x.id}" value="${esc(n.draft || "")}" placeholder="Your answer, or N/A">
    <div class="row" style="gap:10px"><a href="#" class="small" data-act="np-note-na" data-id="${x.id}" data-n="${n.id}">Not applicable</a><a href="#" class="small" data-act="np-note-x" data-id="${x.id}" data-n="${n.id}">Dismiss</a></div></div>`).join("")}</div></div>`;
}
const NP_AI_T = { keep: ["ok", "AI: fits"], review: ["warn", "AI: check this"], drop: ["err", "AI: suggests dropping"] };
function npRuleBox(np, secId, x, sk) {
  const ed = R.npEdit === x.id, rf = R.npRefine === x.id, dec = x.decision || "accepted";
  if (dec === "rejected") return `<div class="np-rule rejected"><div class="row" style="gap:8px"><span class="chip">${esc(NP_CATS[x.category] || "Other")}</span><span class="small muted" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Rejected · ${esc(x.title || x.text.slice(0, 90))}</span><a href="#" class="small" data-act="np-dec" data-id="${x.id}" data-d="pending">Undo</a></div></div>`;
  // savedToLib is unset on rules rewritten before saving to the library became opt-in: those were always saved.
  const origin = x.best && !x.refined ? `<span class="chip acc">best section · from ${esc(x.best.agent)}</span>` : x.refined ? `<span class="chip acc">${x.savedToLib !== false ? "rewritten · saved to library" : "rewritten for this agent"}</span>` : x.ref && x.ref.startsWith("B:") ? `<span class="chip">built-in</span>` : x.ref ? `<span class="chip">library${x.agents && x.agents.length ? ` · ${x.agents.length} agent${x.agents.length === 1 ? "" : "s"}` : ""}${x.fit != null ? ` · ${x.fit}% fit` : ""}</span>` : x.from && x.from.agent ? `<span class="chip">from ${esc(x.from.agent)}</span>` : `<span class="chip">written here</span>`;
  const ai = x.ai && NP_AI_T[x.ai];
  return `<div class="np-rule ${ed || rf ? "on" : ""} ${dec === "pending" ? "pending" : ""}">
   <div class="row" style="gap:6px;flex-wrap:wrap"><span class="chip">${esc(NP_CATS[x.category] || "Other")}</span>${ai ? `<span class="chip ${ai[0]}">${ai[1]}</span>` : ""}${dec === "accepted" ? `<span class="chip ok">✓ accepted</span>` : `<span class="chip">to review</span>`}${x.title ? `<span class="small muted">${esc(x.title)}</span>` : ""}</div>
   ${ed ? `<textarea rows="${Math.min(12, Math.max(3, Math.ceil(x.text.length / 90)))}" id="np-ed-${x.id}">${esc(x.text)}</textarea>
     <div class="row" style="gap:6px"><button class="btn sm primary" data-act="np-ed-save" data-sec="${secId}" data-id="${x.id}">Save and accept</button><button class="btn sm ghost" data-act="np-ed-cancel">Cancel</button></div>`
   : `<div class="np-text">${mdInline(x.text).replace(/\n/g, "<br>")}</div>`}
   ${x.reason ? `<div class="small muted">${x.ref && x.fit != null ? "Why it fits" : x.ai ? "Note" : x.refined ? "Rewritten" : "Note"}: ${esc(x.reason)}</div>` : ""}
   ${x.change ? `<div class="small muted">Tailored: ${esc(x.change)}</div>` : ""}
   ${x.original && R.npOrig === x.id ? `<div class="np-orig small"><b>Before tailoring</b><br>${mdInline(x.original).replace(/\n/g, "<br>")}</div>` : ""}
   ${rf ? `<div class="stack" style="gap:6px"><input type="text" id="np-rf-note" placeholder="Optional: what to change, e.g. firmer tone, mention the app"><div class="row" style="gap:6px"><button class="btn sm primary ai" data-act="np-refine-go" data-sec="${secId}" data-id="${x.id}">Rewrite for ${esc(np.info.client || "this agent")}</button><button class="btn sm ghost" data-act="np-refine-x">Cancel</button><span class="small muted">The rewrite replaces this rule.</span></div>
     <label class="check small"><input type="checkbox" id="np-rf-save"> Also save it to the library as a variant other agents can use</label></div>` : ""}
   ${!ed && !rf ? `<div class="np-acts">${dec === "pending" ? `<button class="btn sm primary" data-act="np-dec" data-id="${x.id}" data-d="accepted">Accept</button><button class="btn sm" data-act="np-dec" data-id="${x.id}" data-d="rejected">Reject</button>` : ""}<button class="btn sm ghost" data-act="np-ed" data-id="${x.id}">Edit</button>${origin}<span class="np-gap"></span>
     <details class="more"><summary class="btn sm ghost" aria-label="More for this rule">⋯</summary><div class="more-pop">
      <a href="#" data-act="np-refine" data-id="${x.id}">Rewrite with AI…</a>
      ${x.original ? `<a href="#" data-act="np-orig" data-id="${x.id}">${R.npOrig === x.id ? "Hide the original" : "Show the original"}</a>` : ""}
      <a href="#" data-act="np-mv" data-sec="${secId}" data-id="${x.id}" data-d="-1">Move up</a>
      ${dec === "accepted" ? `<a href="#" data-act="np-dec" data-id="${x.id}" data-d="rejected" class="danger">Reject</a>` : ""}</div></details></div>` : ""}
  </div>`;
}
const fitChip = e => `<span class="chip ${e.fit >= 70 ? "ok" : e.fit < 60 ? "warn" : ""}" title="${esc(e.why || (e.aiRanked ? "" : "Quick ranking by shared words; Recommend gives the AI's ranking"))}">${e.fit}% fit${e.aiRanked ? "" : "*"}</span>`;
function npBrowser(np, sec) {
  const q = (R.npQ || "").toLowerCase();
  const list = sectionEntries(np.info.type, sec.id, np.info, np.rec).filter(e => !q || (e.title + " " + e.text).toLowerCase().includes(q));
  const have = new Set(npRules(np, sec.id).map(x => x.ref).filter(Boolean));
  return `<div class="np-lib"><div class="row" style="gap:8px;justify-content:space-between"><b class="small">Library · ${esc(sec.title)} · best for ${esc(np.info.client || "this client")} first</b><input type="text" id="np-q" data-np-q placeholder="Search" value="${esc(R.npQ || "")}" style="max-width:220px"><a href="#" class="small" data-act="np-lib-x">Close</a></div>
   ${list.length ? list.map(e => { const open = R.npOpen === e.ref; return `<div class="np-entry ${open ? "open" : ""}">
     <div class="row" style="gap:8px;align-items:flex-start">${fitChip(e)}${e.rec ? `<span class="chip acc">recommended</span>` : ""}<a href="#" class="np-et" data-act="np-open" data-ref="${esc(e.ref)}">${esc(e.title)}</a>
      <span class="small muted" style="flex:1">${e.forBucket ? `<span class="chip">${esc((BUCKETS.find(x => x.id === e.forBucket) || {}).short || e.forBucket)} wording</span> ` : ""}${(e.tags && e.tags.personas || []).map(p => `<span class="chip">${esc((personaById(p) || {}).t || p)}</span>`).join(" ")} ${e.builtin ? "built-in" : e.agents.length ? `used by ${e.agents.slice(0, 3).map(esc).join(", ")}${e.agents.length > 3 ? ` +${e.agents.length - 3}` : ""}` : e.variantOf ? "refined variant" : ""}${!e.builtin && e.status !== "approved" ? ` · <span style="color:var(--warn)">draft</span>` : ""}</span>
      ${have.has(e.ref) ? `<span class="small muted">added</span>` : `<button class="btn sm" data-act="np-add" data-sec="${sec.id}" data-ref="${esc(e.ref)}">Add${aiOn() ? " and tailor" : ""}</button>`}</div>
     ${e.why ? `<div class="small muted">${esc(e.why)}</div>` : ""}
     ${open ? `<div class="np-text small" style="margin-top:6px">${mdInline(e.text).replace(/\n/g, "<br>")}</div>${e.alternatives ? `<div class="small muted">${e.alternatives} other wording${e.alternatives === 1 ? "" : "s"} from other agents on the Library page.</div>` : ""}` : ""}</div>`; }).join("")
   : `<div class="small muted">Nothing in the library for this section${q ? " matches" : " yet"}.</div>`}
   <div class="small muted">* quick ranking by shared words. Use “Recommend from library” for the AI's ranking against your objective.</div></div>`;
}
// Under each section: how good the library is here for this client, the top picks when it's empty, and an
// AI-written rule when even the best library rule fits badly.
function npSecAdvice(np, s) {
  const R0 = np.rec && np.rec[s.id], live = npLive(np, s.id);
  const parts = [];
  if (R0 && R0.note) parts.push(`<div class="small ${R0.weak ? "" : "muted"}" ${R0.weak ? `style="color:var(--warn)"` : ""}>${R0.weak ? "Library is weak here" : "Library"}${R0.best ? ` (best fit ${R0.best}%)` : ""}: ${esc(R0.note)}</div>`);
  if (R0 && R0.suggest && !npRules(np, s.id).some(x => x.sugg)) parts.push(`<div class="np-sugg"><div class="row" style="gap:6px"><span class="chip acc">AI-written for ${esc(np.info.client || "this client")}</span><b class="small">${esc(R0.suggest.title)}</b></div><div class="np-text small">${mdInline(R0.suggest.text).replace(/\n/g, "<br>")}</div><div class="row" style="gap:8px"><button class="btn sm" data-act="np-sugg-add" data-sec="${s.id}">Add as a proposal</button><span class="small muted">Not from the library: check every fact in it.</span></div></div>`);
  if (!live.length && R.npLib !== s.id) {
    const top = sectionEntries(np.info.type, s.id, np.info, np.rec).slice(0, 1);
    if (top.length) parts.push(`<div class="np-lib"><b class="small">Best library match for this section</b>${top.map(e => `<div class="np-entry"><div class="row" style="gap:8px;align-items:flex-start">${fitChip(e)}<a href="#" class="np-et" data-act="np-lib" data-sec="${s.id}">${esc(e.title)}</a><span class="small muted" style="flex:1">${esc((e.why || e.purpose || "").slice(0, 140))}</span><button class="btn sm" data-act="np-add" data-sec="${s.id}" data-ref="${esc(e.ref)}">Add${aiOn() ? " and tailor" : ""}</button></div></div>`).join("")}</div>`);
  }
  return parts.join("");
}
function npReview(np, lib) {
  const sk = lib.skeleton, checks = npChecks(np, sk), vars = npVars(np), all = npAll(np);
  const filled = sk.sections.filter(s => npLive(np, s.id).length).length;
  // Bulk accept never takes compliance rules: each of those is read and accepted on its own.
  const n = d => all.filter(x => (x.decision || "accepted") === d).length, pend = n("pending"), aiKeep = all.filter(x => npBulkOk(x) && x.ai === "keep").length;
  const aiDrop = all.filter(x => x.decision === "pending" && x.ai === "drop").length, pendComp = all.filter(x => x.decision === "pending" && x.category === "compliance").length;
  // One summary of everything still open, at the top. The checks list below keeps only the checks with their own fix.
  const emptyReq = sk.sections.filter(s => s.mandatory && !npLive(np, s.id).length), shownChecks = checks.filter(c => c.fix !== "sec" && c.fix !== "pending");
  const openParts = [pend ? `${pend} rule${pend === 1 ? "" : "s"} to review` : "", emptyReq.length ? `${emptyReq.length} required section${emptyReq.length === 1 ? "" : "s"} empty` : "", shownChecks.length ? `${shownChecks.length} check${shownChecks.length === 1 ? "" : "s"} at the bottom` : ""].filter(Boolean);
  const cats = Object.keys(NP_CATS).map(c => [c, all.filter(x => x.category === c && x.decision !== "rejected").length]).filter(([, k]) => k);
  const empty = !lib.entries.length && !lib.builtins.length;
  return `<div class="stack">
   <div class="row" style="justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:10px"><div><h2>Review</h2><p class="muted">${filled} of ${sk.sections.length} sections filled · ${n("accepted")} accepted · ${pend} to review · ${n("rejected")} rejected. Accept, edit or reject every rule: compliance, questions, objection handling, negotiation.</p></div>
    <div class="row" style="gap:8px">${empty ? `<button class="btn primary ai" data-act="np-draft" ${aiOn() ? "" : "disabled title='No AI model configured'"} title="Writes a first draft of every section from the client details">Draft the sections with AI</button>`
      : `<button class="btn ai" data-act="np-recommend" ${aiOn() && !R.npCtl ? "" : "disabled"}>${R.npCtl ? esc(R.npCtl.label) : "Recommend from library"}</button>${R.npCtl ? `<button class="btn" data-act="np-stop">Stop</button>` : ""}`}</div></div>
   ${openParts.length ? `<div class="np-bulk"><span class="small"><b>Open: ${openParts.join(" · ")}.</b> ${aiKeep ? `The AI says ${aiKeep} fit${aiKeep === 1 ? "s" : ""} as tailored.` : ""}${pendComp ? ` Compliance rules (${pendComp}) are accepted one by one.` : ""}</span><span class="row" style="gap:8px">${aiKeep ? `<button class="btn sm" data-act="np-dec-all" data-w="keep">Accept the ${aiKeep} that fit</button>` : ""}${aiDrop ? `<button class="btn sm" data-act="np-dec-all" data-w="drop">Reject the ${aiDrop} the AI would drop</button>` : ""}<button class="btn sm primary" data-act="np-open-go">Go to the first</button></span></div>` : ""}
   ${cats.length > 1 ? `<div class="row" style="gap:6px;flex-wrap:wrap"><span class="small muted">Show</span><button class="btn sm" data-act="np-cat" data-c="" aria-pressed="${!R.npCat}">All</button>${cats.map(([c, k]) => `<button class="btn sm" data-act="np-cat" data-c="${c}" aria-pressed="${R.npCat === c}">${esc(NP_CATS[c])} · ${k}</button>`).join("")}</div>` : ""}
   ${npNotesBar(np)}
   ${sk.starter ? `<div class="small muted">Standard ${npTypeT(np.info.type).toLowerCase()} structure (the library has none confirmed yet).</div>` : ""}
   ${R.npBestNote ? `<div class="small muted">${esc(R.npBestNote)}</div>` : ""}
   <section class="np-sec"><div class="np-sh"><h3>Greeting</h3><span class="chip">required</span><span class="small muted">${esc(sk.greeting.desc || "")}</span></div>
    <textarea rows="2" data-np="greeting" id="np-greeting" placeholder="e.g. Namaste {{customer_name}}, main ${esc(np.info.agentName || "Meera")} bol rahi hoon ${esc(np.info.client || "KreditBee")} se.">${esc(np.greeting)}</textarea></section>
   ${sk.sections.map(s => { const rules = npRules(np, s.id); return `<section class="np-sec" id="np-sec-${s.id}"><div class="np-sh"><h3>${esc(s.title)}</h3>${s.mandatory ? `<span class="chip ${npLive(np, s.id).length ? "" : "err"}">required</span>` : ""}<span class="small muted">${esc(s.desc || "")}</span>${(k => k > 1 ? `<a href="#" class="small" data-act="np-dec-sec" data-sec="${s.id}">Accept ${k} in this section${rules.some(x => x.decision === "pending" && !npBulkOk(x)) ? " (not compliance)" : ""}</a>` : "")(rules.filter(npBulkOk).length)}</div>
     ${rules.map(x => npRuleRow(np, s.id, x, sk)).join("")}
     ${npSecAdvice(np, s)}
     ${R.npLib === s.id ? npBrowser(np, s) : ""}
     ${R.npNew === s.id ? `<div class="np-rule on"><textarea rows="3" id="np-new-text" placeholder="Write the rule"></textarea><div class="row" style="gap:6px"><button class="btn sm primary" data-act="np-new-save" data-sec="${s.id}">Add rule</button><button class="btn sm ghost" data-act="np-new-x">Cancel</button></div></div>` : ""}
     <div class="row" style="gap:12px"><a href="#" class="small" data-act="np-lib" data-sec="${s.id}">+ From library (${sectionEntries(np.info.type, s.id, np.info).length})</a><a href="#" class="small" data-act="np-new" data-sec="${s.id}">+ Write a rule</a>${s.kb ? `<a href="#" class="small" data-act="np-step" data-i="3">+ Knowledge base and documents</a>` : ""}</div></section>`; }).join("")}
   <section class="np-sec"><div class="np-sh"><h3>Checks</h3></div>
    ${shownChecks.length ? shownChecks.map(c => npCheckRow(np, c)).join("") : `<div class="vitem ok"><span class="ic">✓</span><div class="vt"><b>No other issues</b></div></div>`}
    ${vars.length ? `<div class="small muted">Call variables used: ${vars.map(v => `<code>{{${esc(v)}}}</code>`).join(" ")}</div>` : ""}
    <div class="row" style="gap:8px"><button class="btn sm ai" data-act="np-review" ${aiOn() ? "" : "disabled"}>AI review</button><span class="small muted">Reads the whole prompt for contradictions and gaps, and proposes fixes.</span></div>
    ${R.npReview ? npReviewList(np, sk) : ""}</section>
   <div class="step-foot"><button class="btn ghost" data-act="np-step" data-i="1">← Back</button><button class="btn primary" data-act="np-step" data-i="3">Next: Knowledge base →</button></div>
  </div>`;
}
function npCheckRow(np, c) {
  const btn = (act, label, extra = "") => `<button class="btn sm" data-act="${act}" ${extra}>${label}</button>`;
  const fixes = c.fix === "greet" ? btn("np-fix-greet", "Use the example")
    : c.fix === "sec" ? btn("np-draft-sec", "Draft with AI", `data-sec="${c.sec}" ${aiOn() ? "" : "disabled"}`) + btn("np-lib", "From library", `data-sec="${c.sec}"`)
    : c.fix === "confirm" ? btn("np-fix-confirm", "Make them questions")
    : c.fix === "client" ? btn("np-fix-client", `Replace with ${esc(np.info.client || "this client")}`, np.info.client ? "" : "disabled title='Enter the client name in step 1'")
    : c.fix === "notes" ? btn("np-notes-go", "Show the first")
    : c.fix === "pending" ? btn("np-pending-go", "Show the first")
    : "";
  const params = c.fix === "params" ? `<div class="np-params">${c.params.map(k => `<label class="f"><code>[[${esc(k)}]]</code><input type="text" id="np-p-${esc(k)}" value="${esc(npParamGuess(np, k))}" placeholder="Value for ${esc(k.replace(/_/g, " "))}"></label>`).join("")}<div>${btn("np-fill", "Fill")}</div></div>` : "";
  return `<div class="vitem ${c.lvl}"><span class="ic">${c.lvl === "err" ? "✕" : c.lvl === "info" ? "?" : "!"}</span><div class="vt" style="flex:1"><b>${esc(c.t)}</b><span>${esc(c.d)}</span>${params}</div><div class="row" style="gap:6px;align-self:center">${fixes}</div></div>`;
}
function npReviewList(np, sk) {
  const list = R.npReview || [];
  if (!list.length) return `<div class="vitem ok"><span class="ic">✓</span><div class="vt"><b>No issues found by the AI review</b></div></div>`;
  return list.map((r, i) => { const f = r.fix; return `<div class="fb" style="gap:8px"><b>${esc(r.issue)}</b><div class="small muted">${esc(r.suggestion)}</div>
   ${!f ? "" : f.type === "setting" ? `<div class="small">${esc(f.change)}</div>` : `${diffHtml(f.type === "edit" ? f.before : "", f.text, { bare: true })}<div>${r.applied ? `<span class="small" style="color:var(--ok)">✓ Applied</span>` : `<button class="btn sm primary" data-act="np-fix" data-i="${i}">Apply fix</button>`}</div>`}</div>`; }).join("");
}

// ---------- Step 4: knowledge base ----------
// Sarvam's agent reads a knowledge base through its query tool (parameters "knowledge_base" and "query").
// Here: build the facts and FAQs from the client's documents, name and describe the knowledge base, write the
// lookup section into the prompt, and download the file to attach in Sarvam (the agent's Settings).
const npKbName = np => np.kb.name || `${np.info.client || "Client"}${np.info.product ? ` ${np.info.product}` : ""} knowledge base`;
const npKbDesc = np => np.kb.desc || `Product facts, fees and charges, eligibility, process and FAQs for ${np.info.client || "the client"}${np.info.product ? `'s ${np.info.product}` : ""}. Search it for any question about the product or policy.`;
function npLookupText(np) {
  return [`You have a knowledge base query tool. Call it with two parameters: "knowledge_base": "${npKbName(np)}" (${npKbDesc(np)}), and "query": a short, self-contained search written from what the customer asked, with the product and names spelled out.`,
    `Use it for questions about product features, fees and charges, eligibility, offers, documents, policy or process.`,
    `Do not use it for greetings or small talk, the customer's own account or personal details, or anything the call variables already answer.`,
    `Answer only from what the lookup returns, in one or two short spoken sentences. Never guess a figure.`,
    `If nothing relevant comes back, say so plainly and offer a callback. Never invent an answer.`].join("\n");
}
const npKbSec = sk => (sk.sections.find(s => s.kb) || sk.sections.find(s => /knowledge|faq|product/i.test(s.title)) || sk.sections[sk.sections.length - 1]).id;
function npKbMd(np) {
  const k = np.kb;
  return [`# ${npKbName(np)}`, "", npKbDesc(np), "", k.facts.length ? "## Facts" : "", ...k.facts.map(f => `- **${f.k}**: ${f.v}`), "", k.faqs.length ? "## Frequently asked questions" : "", ...k.faqs.flatMap(f => [`### ${f.q}`, f.a, ""])].join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
function npKbStep(np, lib) {
  const k = np.kb, n = k.facts.length + k.faqs.length, sk = lib.skeleton, sec = sk.sections.find(s => s.id === npKbSec(sk));
  const ready = kbImp().files.filter(f => f.status === "ready").length;
  return `<div class="stack">
   <div><h2>Knowledge base</h2><p class="muted">Product information and compliance documents for ${esc(np.info.client || "this client")}. Product facts and FAQs go into a knowledge base the agent searches during the call; compliance and policy documents become rules in Review.</p></div>
   <section class="np-sec"><h3>1 · Add documents</h3>
    ${kbImportPanel()}
    ${ready ? `<div class="row" style="gap:8px"><button class="btn ai" data-act="np-doc-rules" ${aiOn() ? "" : "disabled"}>Turn these documents into rules</button><span class="small muted">For compliance rules, policy and scripts: the AI writes rules from what the documents say only, and they go to Review as proposals.</span></div>` : ""}</section>
   <section class="np-sec"><h3>2 · The knowledge base for Sarvam</h3>
    <div class="fgrid"><label class="f">Name <span class="hint">(the agent picks a knowledge base by its name and description)</span><input type="text" data-np="kb.name" id="np-kb-name" value="${esc(k.name)}" placeholder="${esc(npKbName(np))}"></label><span></span></div>
    <label class="f">Description<textarea rows="2" data-np="kb.desc" id="np-kb-desc" placeholder="${esc(npKbDesc(np))}">${esc(k.desc)}</textarea></label>
    ${n ? `<div class="np-kblist">${k.facts.map((f, i) => `<div class="row small" style="gap:8px;align-items:flex-start"><span style="flex:1"><b>${esc(f.k)}:</b> ${esc(f.v)} <span class="muted">· ${esc(f.src || "")}</span></span><a href="#" class="danger" data-act="np-kb-rm" data-kind="facts" data-i="${i}">Remove</a></div>`).join("")}${k.faqs.map((f, i) => `<div class="row small" style="gap:8px;align-items:flex-start"><span style="flex:1"><b>${esc(f.q)}</b><br>${esc(f.a)} <span class="muted">· ${esc(f.src || "")}</span></span><a href="#" class="danger" data-act="np-kb-rm" data-kind="faqs" data-i="${i}">Remove</a></div>`).join("")}</div>
     <div class="row" style="gap:8px"><button class="btn sm" data-act="np-kb-dl">Download for Sarvam (.md)</button><span class="small muted">${k.facts.length} facts · ${k.faqs.length} FAQs. In Sarvam, open the agent's Settings and attach this file as its knowledge base, with the same name and description.</span></div>`
    : `<div class="small muted">Nothing in it yet. Add documents above and build it, or skip this step.</div>`}</section>
   <section class="np-sec"><h3>3 · Lookup in the prompt</h3>
    <label class="check"><input type="checkbox" data-act-check="np-kb-lookup" ${k.lookup ? "checked" : ""}> Write the knowledge base lookup into ${esc(sec ? sec.title : "the prompt")}: when to call the query tool, what to search, how to answer, and what to say when nothing comes back.</label>
    ${k.lookup ? `<div class="np-rule"><div class="np-text small">${mdInline(npLookupText(np)).replace(/\n/g, "<br>")}</div></div>` : ""}
    <label class="check"><input type="checkbox" data-act-check="np-kb-inline" ${k.inline ? "checked" : ""} ${k.facts.length ? "" : "disabled"}> Also keep the short key facts in the prompt (at most 12), for answers needed on almost every call.</label></section>
   <div class="step-foot"><button class="btn ghost" data-act="np-step" data-i="2">← Back</button>
    <div class="row" style="gap:10px"><span class="small muted">Saves as <b>${esc(np.name || npDefaultName(np))}</b> · <a href="#" data-act="np-step" data-i="0">rename</a></span><button class="btn primary" data-act="np-save">Save as draft</button></div></div>
   <div class="small muted" style="text-align:right">Open issues and unreviewed rules don't stop you saving: they're kept with the draft and shown on its page.</div>
  </div>`;
}

// ---------- Library page ----------
const keepOpen = k => (R.keepOpen && R.keepOpen[k] ? "open" : "");
// The Sarvam versions of each ticked agent, so the one to learn from can be chosen. Latest is the default.
R.agentVersions = R.agentVersions || {};
async function libLoadVersions(type) {
  const lib = libOf(type); if (!lib || !(R.sarvam && R.sarvam.hasToken && !R.sarvam.expired)) return;
  const need = lib.agents.filter(a => a.bestPractice && !R.agentVersions[a.id]);
  if (!need.length) return;
  need.forEach(a => { R.agentVersions[a.id] = { loading: true, versions: [] }; });
  await Promise.all(need.map(async a => { try { R.agentVersions[a.id] = await api("GET", `/agents/${a.id}/versions`); } catch (e) { R.agentVersions[a.id] = { error: e.message, versions: [] }; } }));
  if (route() === "modules") render();
}
const usedLine = job => (job.used || []).length ? `<div class="small muted">Learned from: ${job.used.map(u => `${esc(u.agent)} · ${u.version ? `Sarvam v${u.version}` : "version unknown"} ${u.chosen ? "(chosen)" : u.latest ? "(latest)" : u.newest ? `<span style="color:var(--warn)">(not the latest: Sarvam has v${u.newest})</span>` : ""}`).join(" · ")}</div>` : "";
function libJobLine(job) {
  if (!job) return "";
  if (job.state === "running") return `<div class="small">${esc(job.step || "Working")}… ${job.done} of ${job.total}</div><div class="bar" style="max-width:none;height:6px"><i style="width:${Math.round(100 * job.done / Math.max(1, job.total))}%"></i></div>${usedLine(job)}`;
  const probs = (job.errors || []).length ? ` · <span style="color:var(--warn)">${job.errors.length} problem${job.errors.length === 1 ? "" : "s"}: ${esc(job.errors.slice(0, 2).join("; "))}</span>` : "";
  if (job.state === "done") return `<div class="small muted">Last build: ${job.read} agent${job.read === 1 ? "" : "s"} read, ${job.created} new entries, ${job.updated} updated${job.bestSaved ? `, ${job.bestSaved} best section${job.bestSaved === 1 ? "" : "s"} to approve` : ""}${job.wordingTotal != null ? `. Firmer wordings: ${job.worded} written, ${job.wordingSame} the same in every bucket` : ""}${probs}.</div>${usedLine(job)}`;
  if (job.state === "stopped") return `<div class="small"><b>Stopped.</b> ${job.created + job.updated ? `${job.created + job.updated} entr${job.created + job.updated === 1 ? "y" : "ies"} already saved ${job.created + job.updated === 1 ? "was" : "were"} kept.` : "Nothing was saved."}${probs}</div>${usedLine(job)}`;
  if (job.state === "failed") return `<div class="small" style="color:var(--err)">The build failed: ${esc(job.error || "")}</div>`;
  return "";
}
function viewLibraryPage() {
  if (R.modId && R.modDoc) return viewModule();
  const type = R.libType || "collections", lib = libOf(type);
  const tabs = `<div class="subtabs">${NP_TYPES.map(([k, l]) => `<button data-act="lib-type" data-type="${k}" aria-pressed="${k === type}">${l}</button>`).join("")}</div>`;
  if (!lib) return `<div class="view-head"><div><h1>Library</h1></div></div>${tabs}<div class="loading">Loading…</div>`;
  const F = R.libF || (R.libF = {});
  const sk = lib.skeleton && !lib.skeleton.starter ? lib.skeleton : null, prop = R.skDraft && R.skDraft.type === type ? R.skDraft : null, job = lib.job;
  const withPrompt = lib.agents.filter(a => a.hasPrompt).length, nBest = lib.agents.filter(a => a.bestPractice && a.hasPrompt).length;
  const head = `<div class="view-head"><div><h1>Library</h1><p>The standard structure and the proven rules for ${npTypeT(type).toLowerCase()} agents. New prompts are built from them.</p></div>${sk ? `<a class="btn primary" href="#create" data-act="np-start" data-type="${type}">+ New ${npTypeT(type).toLowerCase()} prompt</a>` : ""}</div>${libLine()}`;
  // 1. structure
  const skPanel = prop ? skEditor(prop) : sk ? `<details class="np-sec" data-keep="libStructure" ${keepOpen("libStructure")}><summary><b>Structure</b> <span class="small muted">· Greeting + ${sk.sections.length} sections, confirmed by ${esc((sk.confirmedBy || "").split("@")[0])}</span></summary>
     <div class="small" style="margin-top:8px">Greeting · ${sk.sections.map(s => `${esc(s.title)}${s.mandatory ? "" : " (optional)"}`).join(" · ")}</div><div class="row" style="margin-top:8px"><button class="btn sm" data-act="sk-edit">Edit structure</button></div></details>`
    : `<section class="np-sec"><h3>1 · Confirm the structure</h3><p class="small muted">Every ${npTypeT(type).toLowerCase()} prompt follows one structure: a Greeting, then the sections of the Instructions. ${withPrompt ? (nBest ? `The AI reads only the ${nBest} agent${nBest === 1 ? "" : "s"} you ticked above, at ${nBest === 1 ? "its" : "their"} newest committed version, and proposes it.` : "Tick the agents to learn from above first: only ticked agents are read.") : "No agent of this type has a prompt yet: draft it from the client's documents."}</p>
     <div class="row" style="gap:8px">${withPrompt ? (R.deriving === type ? `<button class="btn primary ai" disabled>Reading ${nBest} agent${nBest === 1 ? "" : "s"}…</button><button class="btn" data-act="sk-stop">Stop</button>` : `<button class="btn primary ai" data-act="sk-derive" ${nBest ? "" : "disabled"}>Derive from ${nBest} ticked agent${nBest === 1 ? "" : "s"}</button>`) : ""}<button class="btn ${withPrompt ? "" : "primary"} ai" data-act="lib-docs-toggle">Draft from documents</button><button class="btn ghost" data-act="sk-blank">Write it myself</button></div></section>`;
  // 2. fill
  const fill = sk ? `<section class="np-sec"><div class="row" style="justify-content:space-between"><div><h3>Rules</h3><p class="small muted">${lib.entries.length} entries${lib.builtins.length ? ` + ${lib.builtins.length} built-in blocks` : ""}. Extracted rules start as drafts; approve the ones that are right.</p></div>
     <div class="row" style="gap:8px"><button class="btn ai" data-act="lib-docs-toggle">Add from documents</button></div></div>
     ${(() => { const cats = [...new Set(lib.entries.map(e => e.tags && e.tags.category).filter(Boolean))], pers = [...new Set(lib.entries.flatMap(e => (e.tags && e.tags.personas) || []))];
       return cats.length > 1 || pers.length ? `<div class="row" style="gap:6px;flex-wrap:wrap"><span class="small muted">Show</span><button class="btn sm" data-act="lib-rf" data-k="cat" data-v="" aria-pressed="${!F.cat}">All kinds</button>${cats.map(c => `<button class="btn sm" data-act="lib-rf" data-k="cat" data-v="${c}" aria-pressed="${F.cat === c}">${esc((lib.categories || NP_CATS)[c] || c)}</button>`).join("")}${pers.length ? `<span class="small muted" style="margin-left:8px">from</span>${pers.map(p => `<button class="btn sm" data-act="lib-rf" data-k="rper" data-v="${p}" aria-pressed="${F.rper === p}">${esc((personaById(p) || {}).t || p)} agents</button>`).join("")}` : ""}</div>` : ""; })()}
     ${sk.sections.map(s => { const es = lib.entries.filter(e => e.section === s.id && (!F.cat || (e.tags || {}).category === F.cat) && (!F.rper || ((e.tags || {}).personas || []).includes(F.rper))), bs = lib.builtins.filter(b => b.section === s.id); if ((F.cat || F.rper) && !es.length) return ""; return `<div class="lib-sec"><div class="np-sh"><h3>${esc(s.title)}</h3><span class="small muted">${es.length} entr${es.length === 1 ? "y" : "ies"}${bs.length ? ` · ${bs.length} built-in` : ""}</span></div>
       ${es.map(e => `<a class="lib-row" href="#" data-act="lib-entry" data-id="${e.id}"><span class="t">${esc(e.title)} <span class="chip">${esc(((lib.categories || NP_CATS)[(e.tags || {}).category]) || "")}</span>${((e.tags || {}).personas || []).map(p => ` <span class="chip acc">${esc((personaById(p) || {}).t || p)}</span>`).join("")}${((e.tags || {}).languages || []).slice(0, 3).map(l => ` <span class="chip">${esc(l)}</span>`).join("")}</span><span class="small muted">${Object.keys(e.byBucket || {}).length ? `${Object.keys(e.byBucket).length} firmer wording${Object.keys(e.byBucket).length === 1 ? "" : "s"} · ` : e.bucketSame ? "same at every firmness · " : ""}${e.variantOf ? "variant · " : ""}${e.agents.length ? `${e.agents.length} agent${e.agents.length === 1 ? "" : "s"}` : e.origin === "refined" ? "refined" : ""}${e.alternatives ? ` · ${e.alternatives} other wording${e.alternatives === 1 ? "" : "s"}` : ""}</span>${statusPill(e.status)}</a>`).join("") || `<div class="small muted">No entries yet.</div>`}</div>`; }).join("")}</section>` : "";
  const docs = R.libDocs ? libDocsPanel(type, lib) : "";
  const best = lib.agents.filter(a => a.bestPractice), withP = lib.agents.filter(a => a.hasPrompt);
  const running = job && job.state === "running";
  const vSel = a => { if (!a.bestPractice) return ""; const V = R.agentVersions[a.id] || {}, newest = V.newest || a.newest, vs = V.versions || [];
    return `<select data-act-change="best-version" data-id="${esc(a.id)}" style="width:auto" ${canDo("approve") && !running ? "" : "disabled"} title="Which Sarvam version to learn from. Latest always means the newest committed version.">
      <option value="">Latest${newest ? ` (v${newest})` : ""}</option>${vs.filter(v => v !== newest).map(v => `<option value="${v}" ${a.bestVersion === v ? "selected" : ""}>v${v} (older)</option>`).join("")}${a.bestVersion && a.bestVersion !== newest && !vs.includes(a.bestVersion) ? `<option value="${a.bestVersion}" selected>v${a.bestVersion} (older)</option>` : ""}</select>`; };
  const profOf = a => a.profile || {};
  const match = a => { const p = profOf(a); return (!F.q || `${a.name} ${a.client} ${p.objective || ""} ${p.summary || ""}`.toLowerCase().includes(F.q.toLowerCase())) && (!F.persona || p.persona === F.persona) && (!F.lang || (p.languages || []).includes(F.lang))
    && (!F.bucket || (p.buckets || []).includes(F.bucket) || (a.bestPractice && a.bucket === F.bucket)) && (!F.lever || (p.pressure || []).includes(F.lever)) && (!F.voice || p.voice === F.voice) && (!F.ticked || a.bestPractice); };
  const shown = withP.filter(match), noProf = withP.filter(a => a.bestPractice && !a.profile).length;
  const sel = (k, label, opts) => `<select data-lib-f="${k}" style="width:auto"><option value="">${label}</option>${opts.map(([v, t]) => `<option value="${esc(v)}" ${F[k] === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  const filters = `<div class="row lib-filters" style="gap:8px;flex-wrap:wrap"><input type="text" data-lib-f="q" id="lib-fq" placeholder="Search name, client, objective" value="${esc(F.q || "")}" style="max-width:240px">
    ${sel("persona", "Any persona", PERSONAS.map(p => [p.id, p.t]))}${sel("lang", "Any language", LANGS.map(l => [l, l]))}${type === "collections" ? sel("bucket", "Any bucket", BUCKETS.filter(x => !x.legacy).map(x => [x.id, x.short])) + sel("lever", "Any pressure line", LEVERS.map(l => [l.id, l.t])) : ""}${sel("voice", "Any voice", [["female", "Female"], ["male", "Male"]])}
    <label class="check small"><input type="checkbox" data-lib-f="ticked" ${F.ticked ? "checked" : ""}> Ticked only</label>${Object.values(F).some(Boolean) ? `<a href="#" class="small" data-act="lib-f-clear">Clear</a>` : ""}</div>`;
  const card = a => { const p = profOf(a), per = personaById(p.persona);
    return `<div class="lib-card ${a.bestPractice ? "on" : ""}">
     <div class="row" style="gap:8px;align-items:flex-start"><input type="checkbox" data-act-check="best" data-id="${esc(a.id)}" ${a.bestPractice ? "checked" : ""} ${canDo("approve") && !running ? "" : "disabled"} title="Learn from this agent" aria-label="Learn from ${esc(a.name)}">
      <a href="#" class="lib-card-t" data-act="lib-card" data-id="${esc(a.id)}"><b>${esc(a.name)}</b><span class="small muted">${esc(a.client || "")}</span></a></div>
     <div class="row" style="gap:4px;flex-wrap:wrap">${per ? `<span class="chip acc">${esc(per.t)}</span>` : ""}${(p.buckets || []).map(b => `<span class="chip">${esc((BUCKETS.find(x => x.id === b) || {}).short || b)}</span>`).join("")}${(p.languages || []).map(l => `<span class="chip">${esc(l)}</span>`).join("")}${p.voice ? `<span class="chip">${p.voice === "male" ? "Male" : "Female"} voice</span>` : ""}</div>
     ${p.objective ? `<div class="small lib-card-o">${esc(p.objective)}</div>` : `<div class="small muted">No profile yet. ${canDo("edit") ? `<a href="#" data-act="lib-prof-ai" data-id="${esc(a.id)}">Read it with AI</a>` : ""}</div>`}
     ${a.bestPractice ? `<div class="row" style="gap:6px;flex-wrap:wrap"><span class="small muted">Learn from</span>${vSel(a)}${type === "collections" ? `<select data-act-change="best-bucket" data-id="${esc(a.id)}" style="width:auto" title="The bucket this agent's wording was written for" ${canDo("approve") && !running ? "" : "disabled"}>${BUCKETS.filter(x => !x.legacy).map(x => `<option value="${x.id}" ${x.id === (a.bucket || "b1") ? "selected" : ""}>${esc(x.short)}</option>`).join("")}</select>` : ""}</div>` : ""}</div>`; };
  const bestPanel = `<section class="np-sec" id="bestPanel"><div class="row" style="justify-content:space-between;align-items:flex-end;gap:10px;flex-wrap:wrap"><div><h3>Best-practice agents</h3><p class="small muted">Each card shows what the agent is for: persona, objective, languages, voice, buckets and pressure. Click a card for the full profile. Tick the ones to learn from; only ticked agents are read, at their newest committed Sarvam version unless you pick an older one. ${nBest ? `${nBest} ticked.` : "None ticked yet."}</p></div>
     ${canDo("edit") && withP.some(a => !a.profile) ? `<button class="btn sm ai" data-act="lib-prof-all" ${aiOn() ? "" : "disabled"}>${(k => noProf ? `Read ${k} ticked profile${k === 1 ? "" : "s"} with AI` : k === 1 ? "Read the missing profile with AI" : `Read all ${k} missing profiles with AI`)(noProf || withP.filter(a => !a.profile).length)}</button>` : ""}</div>
    ${withP.length ? `${withP.length > 6 || Object.values(F).some(Boolean) ? filters : ""}<div class="lib-cards">${shown.map(card).join("") || `<div class="small muted">No agent matches these filters.</div>`}</div>
     ${sk ? `<div class="row" style="gap:8px"><button class="btn primary ai" data-act="lib-extract" ${running || !nBest ? "disabled" : ""}>${nBest ? `Extract best practices from ${nBest} agent${nBest === 1 ? "" : "s"}` : "Tick at least one agent"}</button>${type === "collections" && lib.entries.length && nBest ? `<button class="btn ai" data-act="lib-wording" ${running ? "disabled" : ""} title="Firmer wordings of each rule, for agents that use a firmer persona">Write firmer wordings</button>` : ""}${running ? `<button class="btn" data-act="lib-stop" ${job.cancel ? "disabled" : ""}>${job.cancel ? "Stopping…" : "Stop"}</button>` : ""}</div>` : `<div class="small muted">Confirm the structure below first.</div>`}
     ${libJobLine(job)}`
    : `<div class="small muted">No ${npTypeT(type).toLowerCase()} agent has a prompt loaded yet. Connect Sarvam on the Agents page: prompts load by themselves.</div>`}</section>`;
  // agents and their type
  const others = (R.agents || []).filter(a => a.sarvamAppId);
  const agentsPanel = `<details class="np-sec" data-keep="libAgents" ${keepOpen("libAgents")}><summary><b>Agents and their type</b> <span class="small muted">· ${lib.agents.length} ${npTypeT(type).toLowerCase()}</span></summary><div class="stack" style="gap:6px;margin-top:10px">
    ${others.map(a => `<div class="row" style="justify-content:space-between"><span>${esc(a.name)} <span class="small muted">${esc(a.client || "")}</span></span>${canDo("approve") ? npSegAgent(a) : `<span class="small muted">${npTypeT(a.agentType || "collections")}</span>`}</div>`).join("") || `<div class="small muted">No agents loaded. Refresh on the Agents page.</div>`}</div></details>`;
  return head + tabs + `<div class="stack">${bestPanel}${skPanel}${libBestSectionsPanel(lib, sk)}${docs}${fill}${agentsPanel}</div>`;
}
// Best whole sections: picked by the extract job from the ticked agents, one per section. A new pick is a draft
// until an approver approves it on its page; New agent offers only approved ones.
function libBestSectionsPanel(lib, sk) {
  if (!sk) return "";
  const by = Object.fromEntries((lib.bestSections || []).map(b => [b.section, b]));
  const rows = sk.sections.map(s => { const b = by[s.id];
    if (!b) return `<div class="row lib-best" style="gap:8px"><b class="small" style="min-width:180px">${esc(s.title)}</b><span class="small muted">No best version yet.</span></div>`;
    const ap = b.approved, waiting = b.status !== "approved";
    return `<div class="row lib-best" style="gap:8px;align-items:flex-start"><b class="small" style="min-width:180px">${esc(s.title)}</b>
     <span style="flex:1;min-width:220px" class="small">${ap ? `<span class="chip ok">v${esc(ap.v)} approved · offered in New agent</span> ` : ""}${waiting ? `<span class="chip warn">v${esc(b.v)} waiting for approval</span> ` : ""}from <b>${esc(b.agent)}</b>${b.alternatives.length ? ` <span class="muted">· chosen over ${b.alternatives.map(esc).join(", ")}</span>` : ""}${b.reason ? `<div class="muted">${esc(b.reason)}</div>` : ""}</span>
     <a href="#" class="small" data-act="lib-entry" data-id="${esc(b.id)}">${waiting && canDo("approve") ? "Read and approve" : "Read"}</a></div>`; }).join("");
  const n = (lib.bestSections || []).length, nOk = (lib.bestSections || []).filter(b => b.approved).length, nWait = (lib.bestSections || []).filter(b => b.status !== "approved").length;
  return `<details class="np-sec" data-keep="libBestSecs" ${R.keepOpen && "libBestSecs" in R.keepOpen ? keepOpen("libBestSecs") : nWait ? "open" : ""}><summary><b>Best sections</b> <span class="small muted">· ${n ? `${nOk} of ${sk.sections.length} approved${nWait ? `, ${nWait} waiting for approval` : ""}` : "none yet"}</span></summary>
   <div class="stack" style="gap:8px;margin-top:8px"><p class="small muted" style="margin:0">When you extract best practices, the best whole version of each section is picked from the ticked agents and kept here as a draft. Once approved, New agent offers it as a ready-made section. Other lenders' names, links and numbers are replaced with placeholders.</p>${rows}</div></details>`;
}
const npSegAgent = a => `<div class="seg">${NP_TYPES.map(([k, l]) => `<button type="button" data-act="agent-type" data-id="${esc(a.id)}" data-v="${k}" aria-pressed="${(a.agentType || "collections") === k}">${l}</button>`).join("")}</div>`;
function skEditor(p) {
  return `<section class="np-sec"><h3>Structure${p.derivedFrom && p.derivedFrom.length ? ` <span class="small muted">· proposed from ${p.derivedFrom.length} source${p.derivedFrom.length === 1 ? "" : "s"}</span>` : ""}</h3>
   <p class="small muted">Order, names and which sections every prompt must have. Prompts are checked against this.</p>
   <label class="f">Greeting <span class="hint">(always required)</span><input type="text" data-sk="greeting" id="sk-greet" value="${esc(p.greeting.desc)}"></label>
   ${p.sections.map((s, i) => `<div class="sk-row"><input type="text" data-sk="title" data-i="${i}" id="sk-t-${i}" value="${esc(s.title)}"><input type="text" data-sk="desc" data-i="${i}" id="sk-d-${i}" value="${esc(s.desc)}" placeholder="What it holds">
     <label class="check small"><input type="checkbox" data-sk-check="mandatory" data-i="${i}" ${s.mandatory ? "checked" : ""}> required</label><label class="check small" title="The section for product facts and FAQs"><input type="checkbox" data-sk-check="kb" data-i="${i}" ${s.kb ? "checked" : ""}> facts</label>
     <a href="#" data-act="sk-mv" data-i="${i}" data-d="-1">↑</a><a href="#" data-act="sk-mv" data-i="${i}" data-d="1">↓</a><a href="#" class="danger" data-act="sk-rm" data-i="${i}">✕</a></div>`).join("")}
   <div><a href="#" class="small" data-act="sk-add">+ Add a section</a></div>
   ${p.rules && p.rules.length ? `<div class="small muted">${p.rules.length} rules drafted from the documents are saved to the library when you confirm.</div>` : ""}
   <div class="row" style="gap:8px">${canDo("approve") ? `<button class="btn primary" data-act="sk-save">Confirm structure</button>` : `<span class="small muted">An approver confirms the structure.</span>`}<a href="#" class="small" data-act="sk-cancel">Cancel</a></div></section>`;
}
function libDocsPanel(type, lib) {
  const I = kbImp(), ready = I.files.filter(f => f.status === "ready");
  return `<section class="np-sec"><h3>From documents</h3><p class="small muted">Scripts, product sheets, policies, compliance notes. The AI drafts ${lib.skeleton ? "rules for each section" : "the structure and its rules"}, using only what the documents say; missing details are marked [CONFIRM: …].</p>
   <div class="dropzone" id="kbDrop">Drop files or folders, or <label style="color:var(--accent);cursor:pointer;text-decoration:underline">choose files<input type="file" id="kbFiles" multiple accept=".xlsx,.xls,.csv,.docx,.pptx,.pdf,.txt,.md,.json,.html,.htm,.jpg,.jpeg,.png,.gif,.webp" hidden></label></div>
   ${I.files.length ? `<div class="small">${I.files.map(f => `${esc(f.name)} <span class="muted">(${f.status === "ready" ? `${fmtN((f.text || "").length)} characters` : esc(f.note || f.status)})</span>`).join(" · ")}</div>` : ""}
   <div class="row" style="gap:8px"><button class="btn primary ai" data-act="lib-docs-go" ${ready.length ? "" : "disabled"}>Draft from ${ready.length} file${ready.length === 1 ? "" : "s"}</button><a href="#" class="small" data-act="lib-docs-toggle">Close</a></div></section>`;
}


// The full profile of a best-practice agent: what New prompt asks for a new agent, read from this one.
function libCardModal(id) {
  const type = R.libType || "collections", a = (libOf(type).agents || []).find(x => x.id === id); if (!a) return;
  const p = a.profile || {}, per = personaById(p.persona), ed = R.profEdit === id;
  const row = (t, v) => v ? `<div class="pf-kv"><span class="small muted">${t}</span><div>${v}</div></div>` : "";
  const field = (k, label, val, hint = "") => `<label class="f">${label}${hint ? ` <span class="hint">${hint}</span>` : ""}<input type="text" id="pf-${k}" value="${esc(val || "")}"></label>`;
  $("#modal").innerHTML = `<div class="panel stack" role="dialog" aria-modal="true" style="max-width:720px"><div class="row" style="justify-content:space-between"><h2>${esc(a.name)}</h2><button class="btn sm ghost" data-act="close-modal">Close</button></div>
   <div class="small muted">${esc(a.client || "")} · ${npTypeT(type)}${p.by === "ai" ? ` · profile read by the AI${p.version ? ` from Sarvam v${p.version}` : ""}` : p.by === "edited" ? " · profile edited" : p.by === "new-prompt" ? " · from New prompt" : ""}</div>
   ${ed ? `<div class="stack">${field("objective", "Objective", p.objective)}<label class="f">Summary<textarea id="pf-summary" rows="2">${esc(p.summary || "")}</textarea></label>
      <label class="f">Persona<select id="pf-persona"><option value="">Not set</option>${PERSONAS.map(x => `<option value="${x.id}" ${p.persona === x.id ? "selected" : ""}>${esc(x.t)}</option>`).join("")}</select></label>
      ${field("tone", "Tone", p.tone)}${field("languages", "Languages", (p.languages || []).join(", "), "(comma separated)")}${field("product", "Product", p.product)}
      <label class="f">Voice<select id="pf-voice"><option value="">Not set</option><option value="female" ${p.voice === "female" ? "selected" : ""}>Female</option><option value="male" ${p.voice === "male" ? "selected" : ""}>Male</option></select></label>
      ${type === "collections" ? `<div><div class="lbl">Buckets</div><div class="row" style="gap:6px;flex-wrap:wrap">${BUCKETS.filter(x => !x.legacy).map(x => `<label class="check small"><input type="checkbox" class="pf-b" value="${x.id}" ${(p.buckets || []).includes(x.id) ? "checked" : ""}> ${esc(x.short)}</label>`).join("")}</div></div>
      <div><div class="lbl">Pressure lines it uses</div><div class="row" style="gap:6px;flex-wrap:wrap">${LEVERS.map(l => `<label class="check small"><input type="checkbox" class="pf-l" value="${l.id}" ${(p.pressure || []).includes(l.id) ? "checked" : ""}> ${esc(l.t)}</label>`).join("")}</div></div>` : ""}
      <label class="f">Rules it abides by <span class="hint">(one per line)</span><textarea id="pf-rules" rows="5">${esc((p.rules || []).join("\n"))}</textarea></label>
      <div class="row" style="gap:8px"><button class="btn primary" data-act="lib-prof-save" data-id="${esc(id)}">Save profile</button><a href="#" class="small" data-act="lib-prof-cancel" data-id="${esc(id)}">Cancel</a></div></div>`
   : a.profile ? `<div class="stack" style="gap:10px">
      ${row("Objective", esc(p.objective))}${row("How it drives the call", esc(p.summary))}
      ${row("Persona", per ? `<b>${esc(per.t)}</b> · ${esc(per.d)}<div class="small muted">Tone: ${esc(p.tone || per.tone)} · turns: ${esc(per.turns)} · questions: ${esc(per.q)}</div>` : esc(p.tone))}
      ${row("Product", esc(p.product))}${row("Languages", esc((p.languages || []).join(", ")))}${row("Voice", p.voice ? (p.voice === "male" ? "Male" : "Female") : "")}
      ${type === "collections" ? row("Buckets", esc((p.buckets || []).map(b => (BUCKETS.find(x => x.id === b) || {}).t || b).join(", "))) + row("Pressure lines it uses", esc((p.pressure || []).map(l => (leverById(l) || {}).t || l).join(", ") || "None")) : ""}
      ${(p.rules || []).length ? row("Rules it abides by", `<ul class="small" style="margin:0;padding-left:18px">${p.rules.map(r => `<li>${esc(r)}</li>`).join("")}</ul>`) : ""}
      <div class="small muted">A description to help choose agents to learn from. It doesn't change the agent.</div></div>`
   : `<div class="small muted">No profile yet.</div>`}
   ${!ed && canDo("edit") ? `<div class="row" style="gap:8px"><button class="btn sm ai" data-act="lib-prof-ai" data-id="${esc(id)}" ${aiOn() ? "" : "disabled"}>${a.profile ? "Read again with AI" : "Read the profile with AI"}</button><button class="btn sm" data-act="lib-prof-edit" data-id="${esc(id)}">Edit</button>${canDo("approve") ? `<button class="btn sm" data-act="np-from-card" data-id="${esc(id)}">New prompt from this agent</button>` : ""}</div>` : ""}</div>`;
  $("#modal").hidden = false;
}

// ---------- actions ----------
const npFind = (np, id) => { for (const [sec, list] of Object.entries(np.secs)) { const i = list.findIndex(x => x.id === id); if (i >= 0) return { sec, list, i, x: list[i] }; } return null; };
// Long AI steps can be stopped: the request is cut off and nothing changes.
async function npLong(label, fn) {
  R.npCtl = { label, ctl: new AbortController() }; render();
  try { return await fn(R.npCtl.ctl.signal); }
  catch (e) { if (e.name === "AbortError") { toast("Stopped. Nothing was changed."); return null; } throw e; }
  finally { R.npCtl = null; render(); }
}
// Recommended rules from the library, tailored, merged into Review as proposals.
async function npRecommend(np, replace) {
  const type = np.info.type, sk = libOf(type).skeleton;
  const r = await npLong("Ranking and tailoring (a minute or two)…", sig => api("POST", `/library/${type}/recommend`, { info: npInfo(np) }, { signal: sig }));
  if (!r) return false;
  if (replace) np.secs = Object.fromEntries(sk.sections.map(s => [s.id, []]));
  np.rec = r.sections; let n = 0;
  Object.entries(r.rules || {}).forEach(([sec, list]) => list.forEach(x => { if (npAdd(np, sec, { text: x.text, title: x.title, ref: x.ref, agents: x.agents, reason: x.reason, change: x.change, original: x.original, ai: x.decision, category: x.category, fit: x.fit })) n++; }));
  const weak = Object.values(r.sections).filter(s => s.weak).length;
  R.npBestNote = r.via === "local" ? "No AI model is configured: the library is ranked by shared words only. Add rules from each section." : `${n} rule${n === 1 ? "" : "s"} recommended and tailored to ${np.info.client || "this client"}${weak ? `. The library is weak in ${weak} section${weak === 1 ? "" : "s"}: see the AI-written suggestions there` : ""}. Accept, edit or reject each one.`;
  return true;
}
Object.assign(ACT, {
  "np-step": el => { const np = npState(), i = +el.dataset.i; if (i > 0 && !(np.info.client.trim() && np.info.objective.trim())) return toast("Add the client name and the objective first."); if (i > 1 && !npSourced(np)) return toast("Choose a source in step 2 first."); np.step = i; R.npLib = null; R.kbTarget = i === 3 ? { np: true } : null; commit(); window.scrollTo(0, 0); },
  "np-reset": () => { if (!confirm("Start a new prompt from scratch? This clears the one in progress.")) return; L.np = null; R.npReview = null; R.npBestNote = null; R.npCat = null; R.kbImp = null; commit(); },
  "np-set": el => { const np = npState(), k = el.dataset.k, v = el.dataset.v;
    if (k === "type") { // load that type's structure first, and drop details that only belong to the other type
      if (v === np.info.type) return;
      const had = npAll(np).length;
      if (had && !confirm(`Switching to ${npTypeT(v)} clears the ${had} rule${had === 1 ? "" : "s"} in Review. Continue?`)) return;
      loadLibType(v).then(() => { np.info.type = v; np.source = { kind: "library", agentId: "", adapt: true }; np.secs = {}; np.rec = null; np.sourceAgent = null;
        if (v === "sales") { np.info.bucket = ""; np.info.callingAs = ""; np.info.persona = ""; } else { np.info.bucket = np.info.bucket || "b1"; np.info.callingAs = np.info.callingAs || "lender"; } commit(); }).catch(e => toast(e.message)); return; }
    np.info[k] = v; commit(); },
  "np-lever": el => { const i = npState().info, l = el.dataset.l, cur = Array.isArray(i.levers) ? i.levers : [...DEFAULT_LEVERS]; i.levers = cur.includes(l) ? cur.filter(x => x !== l) : [...cur, l]; commit(); },
  "lib-wording": el => run(el, async () => { const type = R.libType || "collections"; libOf(type).job = await api("POST", `/library/${type}/bucket-wording/start`); render(); pollLib(type); }),
  "np-lang": el => { const i = npState().info, l = el.dataset.l; i.languages = i.languages.includes(l) ? i.languages.filter(x => x !== l) : [...i.languages, l]; commit(); },
  "np-src": el => { npState().source.kind = el.dataset.k; commit(); },
  "np-src-agent": el => { npState().source.agentId = el.dataset.id; commit(); },
  "np-stop": () => { if (R.npCtl) R.npCtl.ctl.abort(); },
  "np-go-review": el => run(el, async () => {
    const np = npState(), type = np.info.type, sk = libOf(type).skeleton;
    if (np.source.kind === "agent") {
      const r = await npLong(np.source.adapt ? "Copying and tailoring (a minute or two)…" : "Copying…", sig => api("POST", `/library/${type}/source`, { agentId: np.source.agentId, info: npInfo(np), adapt: np.source.adapt }, { signal: sig }));
      if (!r) return;
      np.secs = Object.fromEntries(sk.sections.map(s => [s.id, []])); np.rec = null;
      Object.entries(r.sections).forEach(([sec, list]) => list.forEach(x => npAdd(np, sec, { text: x.text, title: x.title || "", from: x.from, ai: r.tailored === "ai" ? x.decision : null, reason: x.reason, original: x.original, category: x.category })));
      np.greeting = r.greeting || np.greeting; np.sourceAgent = r.agent; np.knownVars = r.variables || [];
      const drop = npAll(np).filter(x => x.ai === "drop").length;
      R.npBestNote = `${r.agent.name}'s ${npAll(np).length} rules are in place${r.sarvamVersion ? ` (Sarvam v${r.sarvamVersion})` : ""}${r.tailored === "ai" ? `, rewritten for ${np.info.client}` : r.tailored === "off" ? ", copied as they are" : r.sameClient ? "" : `, with other clients' names replaced${r.tailorError ? ` (tailoring failed: ${r.tailorError})` : ""}`}.${drop ? ` The AI suggests dropping ${drop} that don't fit.` : ""} Accept, edit or reject each one.`;
    } else if (np.source.kind === "library") {
      if (!(await npRecommend(np, true))) return;
      np.sourceAgent = null;
    } else { np.secs = Object.fromEntries(sk.sections.map(s => [s.id, []])); np.rec = null; np.sourceAgent = null; R.npBestNote = "Clean slate: each section shows the best library rules for your objective. Add them, write your own, or click Recommend from library."; }
    if (!(await npApplyBest(np, libOf(type)))) toast("The source is in Review. The best sections were not added: tailoring was stopped.");
    np.sourced = true; np.step = 2; R.npReview = null; R.npCat = null; commit(); window.scrollTo(0, 0);
  }),
  "np-recommend": el => run(el, async () => { const np = npState(); if (await npRecommend(np, false)) commit(); }),
  "np-dec": el => { const f = npFind(npState(), el.dataset.id); if (f) f.x.decision = el.dataset.d; commit(); },
  "np-dec-all": el => { const w = el.dataset.w; let n = 0; npAll(npState()).forEach(x => { if (x.decision !== "pending") return; if (w === "keep" && x.ai === "keep" && npBulkOk(x)) { x.decision = "accepted"; n++; } else if (w === "drop" && x.ai === "drop") { x.decision = "rejected"; n++; } }); commit(); toast(`${n} rule${n === 1 ? "" : "s"} ${w === "drop" ? "rejected" : "accepted"}.`); },
  "np-dec-sec": el => { npRules(npState(), el.dataset.sec).forEach(x => { if (npBulkOk(x)) x.decision = "accepted"; }); commit(); },
  // The first open item in page order: a rule to review, or an empty required section.
  "np-open-go": () => {
    const np = npState(), sk = libOf(np.info.type).skeleton; R.npCat = null; render();
    for (const s of sk.sections) {
      const x = npRules(np, s.id).find(y => y.decision === "pending");
      const el = x ? document.querySelector(`[data-act="np-dec"][data-id="${x.id}"]`) : s.mandatory && !npLive(np, s.id).length ? document.getElementById(`np-sec-${s.id}`) : null;
      if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); (el.closest(".np-rule") || el).classList.add("cv-flash"); setTimeout(() => (el.closest(".np-rule") || el).classList.remove("cv-flash"), 1600); return; }
    }
    const c = document.querySelector(".np-sec .vitem"); if (c) c.scrollIntoView({ behavior: "smooth", block: "center" });
  },
  "np-cat": el => { R.npCat = el.dataset.c || null; render(); },
  "np-orig": el => { R.npOrig = R.npOrig === el.dataset.id ? null : el.dataset.id; render(); },
  "np-pending-go": () => { const x = npAll(npState()).find(y => y.decision === "pending"); if (!x) return; R.npCat = null; render(); const b = document.querySelector(`[data-act="np-dec"][data-id="${x.id}"]`); if (b) b.scrollIntoView({ behavior: "smooth", block: "center" }); },
  "np-sugg-add": el => { const np = npState(), s = np.rec && np.rec[el.dataset.sec]; if (!s || !s.suggest) return; npAdd(np, el.dataset.sec, { text: s.suggest.text, title: s.suggest.title, from: { agent: "AI suggestion" }, sugg: true, reason: "Written by the AI for this client because the library is weak here. Check every fact." }); commit(); },
  "np-draft": el => run(el, async () => {
    const np = npState(), type = np.info.type;
    const docs = kbImp().files.filter(f => f.status === "ready").map(f => ({ name: f.name, text: f.text || [...f.facts.map(x => `${x.k}: ${x.v}`), ...f.faqs.map(x => `Q: ${x.q}\nA: ${x.a}`)].join("\n") }));
    const r = await api("POST", `/library/${type}/draft`, { info: npInfo(np), docs });
    const ids = new Set(libOf(type).skeleton.sections.map(s => s.id));
    const only = el.dataset.sec || null;
    let n = 0, q = 0; r.rules.forEach(x => { const sec = ids.has(x.section) ? x.section : libOf(type).skeleton.sections[0].id; if (only && sec !== only) return;
      const c = npTakeAsks(x.text, x.asks); if (npAdd(np, sec, { text: c.text, title: x.title, from: { agent: "AI draft" }, notes: c.notes })) { n++; q += c.notes.length; } });
    if (!only && !np.greeting.trim() && r.greeting) np.greeting = npTakeAsks(r.greeting).text;
    R.npBestNote = `The AI drafted ${n} rule${n === 1 ? "" : "s"}${q ? `, with ${q} question${q === 1 ? "" : "s"} for you beside them` : ""}. Accept, edit or reject each one.`;
    commit();
  }, "Drafting (about a minute)…"),
  "np-draft-sec": el => ACT["np-draft"](el),
  // Compliance and policy documents become rules (proposals) in Review.
  "np-doc-rules": el => run(el, async () => {
    const np = npState(), type = np.info.type, ids = new Set(libOf(type).skeleton.sections.map(s => s.id));
    const docs = kbImp().files.filter(f => f.status === "ready").map(f => ({ name: f.name, text: f.text || [...f.facts.map(x => `${x.k}: ${x.v}`), ...f.faqs.map(x => `Q: ${x.q}\nA: ${x.a}`)].join("\n") }));
    if (!docs.length) throw new Error("Add the documents first.");
    const r = await api("POST", `/library/${type}/draft`, { info: npInfo(np), docs, docsOnly: true });
    let n = 0; r.rules.forEach(x => { const sec = ids.has(x.section) ? x.section : libOf(type).skeleton.sections[0].id; const c = npTakeAsks(x.text, x.asks); if (npAdd(np, sec, { text: c.text, title: x.title, from: { agent: x.src || "documents" }, notes: c.notes })) n++; });
    commit(); toast(`${n} rule${n === 1 ? "" : "s"} from the documents added to Review as proposals.`);
  }, "Reading the documents…"),
  "np-kb-rm": el => { const k = npState().kb; k[el.dataset.kind].splice(+el.dataset.i, 1); commit(); },
  "np-kb-dl": () => { const np = npState(); downloadText(`${npKbName(np).replace(/[^\w .-]+/g, "")}.md`, npKbMd(np)); },
  "np-fix-greet": () => { const np = npState(); np.greeting = npGreetExample(np); commit(); },
  "np-fill": () => { const np = npState(), vals = {};
    $$('[id^="np-p-"]').forEach(i => { if (i.value.trim()) vals[i.id.slice(5)] = i.value.trim(); });
    if (!Object.keys(vals).length) return toast("Type a value first.");
    const fill = t => String(t).replace(/\[\[(\w+)\]\]/g, (m, k) => vals[k] != null ? vals[k] : m);
    np.greeting = fill(np.greeting); npAll(np).forEach(x => { x.text = fill(x.text); }); commit(); toast("Filled."); },
  "np-fix-confirm": () => { const np = npState(); let q = 0;
    npAll(np).forEach(x => { if (/\[CONFIRM/i.test(x.text)) { const c = npTakeAsks(x.text); x.text = c.text; x.notes = [...(x.notes || []), ...c.notes]; q += c.notes.length; } });
    commit(); toast(`${q} question${q === 1 ? "" : "s"} now beside ${q === 1 ? "its rule" : "their rules"}.`); },
  "np-fix-client": () => { const np = npState(), to = np.info.client; if (!to) return; const hits = npOtherClients(np, npAllText(np));
    const re = new RegExp(`\\b(${hits.map(h => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "gi");
    np.greeting = np.greeting.replace(re, to); npAll(np).forEach(x => { x.text = x.text.replace(re, to); }); commit(); toast(`Replaced with ${to}. Check the agent's name too.`); },
  "np-notes-go": () => { const o = npOpenNotes(npState())[0]; if (!o) return; const el = document.getElementById(`np-note-${o.note.id}`); if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); const i = $(`#np-ans-${o.note.id}`); if (i) i.focus({ preventScroll: true }); } },
  "np-note-x": el => { const f = npFind(npState(), el.dataset.id); const n = f && (f.x.notes || []).find(y => y.id === el.dataset.n); if (n) n.done = true; commit(); },
  "np-note-na": el => { const f = npFind(npState(), el.dataset.id); const n = f && (f.x.notes || []).find(y => y.id === el.dataset.n); if (n) { n.done = true; n.answer = "N/A"; } commit(); },

  // Every answered question goes to the AI together, one call; N/A ones are closed without it. Blank ones stay open.
  "np-notes-apply-all": el => run(el, async () => {
    const np = npState(), sk = libOf(np.info.type).skeleton, items = [], closed = [];
    npOpenNotes(np).forEach(o => {
      const box = document.getElementById(`np-ans-${o.note.id}`), ans = (box ? box.value : o.note.draft || "").trim();
      if (!ans) return;
      if (NP_NA.test(ans)) { closed.push({ note: o.note, ans: "N/A" }); return; }
      let it = items.find(i => i.id === o.rule.id);
      if (!it) { const s = sk.sections.find(z => z.id === o.sec) || {}; items.push(it = { id: o.rule.id, section: s.title || o.sec, title: o.rule.title || s.title || "", text: o.rule.text, answers: [], notes: [] }); }
      it.answers.push({ ask: o.note.ask, answer: ans }); it.notes.push({ note: o.note, ans });
    });
    if (!items.length && !closed.length) throw new Error("Answer at least one question first, or write N/A on the ones to skip.");
    let changed = 0;
    if (items.length) {
      const r = await api("POST", `/library/${np.info.type}/refine-batch`, { info: npInfo(np), items: items.map(({ id, section, title, text, answers }) => ({ id, section, title, text, answers })) });
      (r.rules || []).forEach(u => {
        const f = npFind(np, u.id), it = items.find(i => i.id === u.id); if (!f || !it) return;
        f.x.text = u.text; f.x.ref = null; f.x.edited = true; changed++;
        it.notes.forEach(({ note, ans }) => { note.done = true; note.answer = ans; });
      });
    }
    closed.forEach(c => { c.note.done = true; c.note.answer = c.ans; });
    commit(); toast(`${changed} rule${changed === 1 ? "" : "s"} updated${closed.length ? `, ${closed.length} skipped as not applicable` : ""}.`);
  }, "Applying…"),
  "np-lib": el => { R.npLib = R.npLib === el.dataset.sec ? null : el.dataset.sec; R.npOpen = null; render(); const s = document.getElementById(`np-sec-${el.dataset.sec}`); if (s) s.scrollIntoView({ block: "start", behavior: "smooth" }); },
  "np-lib-x": () => { R.npLib = null; render(); },
  "np-open": el => { R.npOpen = R.npOpen === el.dataset.ref ? null : el.dataset.ref; render(); },
  // A library rule added by hand is tailored to this client too (when an AI model is configured).
  "np-add": el => run(el, async () => {
    const np = npState(), sec = el.dataset.sec, e = sectionEntries(np.info.type, sec, np.info, np.rec).find(x => x.ref === el.dataset.ref); if (!e) return;
    let rule = { text: e.text, title: e.title, ref: e.ref, agents: e.agents, fit: e.fit, reason: e.why || "" };
    if (aiOn()) { const r = await api("POST", `/library/${np.info.type}/adapt`, { info: npInfo(np), rules: [{ id: "x", section: sec, title: e.title, text: e.text }] });
      const a = (r.rules || [])[0]; if (a) rule = { ...rule, text: a.text, ai: r.via === "ai" ? a.decision : null, change: a.adapted ? a.reason : "", original: a.adapted ? e.text : null, category: a.category }; }
    if (npAdd(np, sec, rule)) commit();
  }, "Tailoring…"),
  "np-new": el => { R.npNew = el.dataset.sec; render(); const t = $("#np-new-text"); if (t) t.focus(); },
  "np-new-x": () => { R.npNew = null; render(); },
  "np-new-save": el => { const t = ($("#np-new-text") || {}).value || ""; if (!t.trim()) return; npAdd(npState(), el.dataset.sec, { text: t.trim(), decision: "accepted" }); R.npNew = null; commit(); },
  "np-ed": el => { R.npEdit = el.dataset.id; R.npRefine = null; render(); },
  "np-ed-cancel": () => { R.npEdit = null; render(); },
  "np-ed-save": el => { const f = npFind(npState(), el.dataset.id), t = ($(`#np-ed-${el.dataset.id}`) || {}).value; if (f && t != null && t.trim()) { f.x.text = t.trim(); f.x.edited = true; f.x.decision = "accepted"; } R.npEdit = null; commit(); },
  "np-rm": el => { const f = npFind(npState(), el.dataset.id); if (f) f.list.splice(f.i, 1); commit(); },
  "np-mv": el => { const f = npFind(npState(), el.dataset.id); if (f && f.i > 0) [f.list[f.i - 1], f.list[f.i]] = [f.list[f.i], f.list[f.i - 1]]; commit(); },
  "np-refine": el => { R.npRefine = el.dataset.id; R.npEdit = null; render(); },
  "np-refine-x": () => { R.npRefine = null; render(); },
  "np-refine-go": el => run(el, async () => {
    const np = npState(), f = npFind(np, el.dataset.id); if (!f) return;
    const sec = libOf(np.info.type).skeleton.sections.find(s => s.id === f.sec) || {};
    const save = !!($("#np-rf-save") || {}).checked;
    const r = await api("POST", `/library/${np.info.type}/refine`, { ref: f.x.ref || null, text: f.x.text, title: f.x.title || sec.title, section: f.sec, info: npInfo(np), note: ($("#np-rf-note") || {}).value || "", save });
    Object.assign(f.x, { text: r.text, ref: r.ref, refined: true, savedToLib: !!r.saved, reason: r.changes, decision: "accepted" }, r.saved ? { agents: [] } : {});
    R.npRefine = null; commit();
    if (r.saved) { loadLibType(np.info.type, true).catch(() => { }); toast(`Rewritten, and saved to the library as ${r.moduleId}.`); } else toast("Rewritten for this agent. The library is unchanged.");
  }, "Rewriting…"),
  "np-review": el => run(el, async () => {
    const np = npState(), sk = libOf(np.info.type).skeleton;
    const blocks = [{ id: "GREETING", sec: "greeting", locked: false, text: np.greeting }, ...sk.sections.flatMap(s => npLive(np, s.id).map(x => ({ id: x.id, sec: s.id, locked: false, text: x.text })))];
    const r = await api("POST", "/ai/review", { blocks, steps: ["Client", "Source"], agentType: np.info.type });
    R.npReview = r.issues; render();
  }, "Reviewing (about a minute)…"),
  "np-fix": el => { const np = npState(), r = (R.npReview || [])[+el.dataset.i]; if (!r || !r.fix || r.applied) return; const f = r.fix;
    if (f.type === "edit") { if (f.block === "GREETING") np.greeting = f.text; else { const x = npFind(np, f.block); if (!x) return toast("That rule changed since the review."); x.x.text = f.text; } }
    else if (f.type === "add") npAdd(np, libOf(np.info.type).skeleton.sections.some(s => s.id === f.sec) ? f.sec : libOf(np.info.type).skeleton.sections[0].id, { text: f.text, reason: "Added by the AI review", decision: "accepted" });
    r.applied = true; commit(); },
  "np-save": el => run(el, async () => {
    const np = npState(), sk = libOf(np.info.type).skeleton;
    const issues = npChecks(np, sk).filter(c => c.fix !== "notes").map(c => ({ t: c.t, d: c.d }));
    const questions = npOpenNotes(np).map(o => ({ section: (sk.sections.find(s => s.id === o.sec) || {}).title || o.sec, rule: o.rule.text.slice(0, 200), ask: o.note.ask }));
    // The knowledge base lookup (and the key facts, if chosen) go into the knowledge base section.
    const k = np.kb, kbSec = npKbSec(sk), extra = [];
    if (k.lookup && (k.facts.length || k.faqs.length || k.name)) extra.push({ text: npLookupText(np), ref: null });
    if (k.inline && k.facts.length) extra.push({ text: `Key facts (the knowledge base has the rest):\n${k.facts.slice(0, 12).map(f => `- ${f.k}: ${f.v}`).join("\n")}`, ref: null });
    const r = await api("POST", `/library/${np.info.type}/compose`, { name: np.name, info: npInfo(np), greeting: np.greeting, sourceAgentId: np.sourceAgent ? np.sourceAgent.id : null, issues, questions,
      kb: { name: npKbName(np), desc: npKbDesc(np), facts: k.facts, faqs: k.faqs },
      sections: sk.sections.map(s => ({ id: s.id, title: s.title, rules: [...npLive(np, s.id).map(x => ({ text: x.text, ref: x.ref || null })), ...(s.id === kbSec ? extra : [])] })) });
    L.np = null; R.npReview = null; R.npBestNote = null; R.npCat = null; R.kbImp = null; R.kbTarget = null; saveLocal(); await loadPrompts(true);
    bkAfterSave(r.promptId); // browser copy + the .md download
    R.curId = r.promptId; R.agentId = null; R.tab = "prompt"; location.hash = "#improve";
    const open = r.openIssues + r.openQuestions;
    toast(open ? `Saved as a draft with ${open} open item${open === 1 ? "" : "s"}, listed on its page.` : "Saved as a draft. Send it for approval, then push it to a Sarvam agent.");
  }, "Saving…"),

  "np-start": el => { const np = npState(); if (np.info.type !== el.dataset.type) { L.np = null; npState().info.type = el.dataset.type; } saveLocal(); },
  // library page
  "lib-card": el => { R.profEdit = null; libCardModal(el.dataset.id); },
  "lib-prof-edit": el => { R.profEdit = el.dataset.id; libCardModal(el.dataset.id); },
  "lib-prof-cancel": el => { R.profEdit = null; libCardModal(el.dataset.id); },
  "lib-prof-ai": el => run(el, async () => { const type = R.libType || "collections"; await api("POST", `/library/${type}/agents/${el.dataset.id}/profile`); await loadLibType(type, true); render(); if (!$("#modal").hidden) libCardModal(el.dataset.id); }, "Reading…"),
  "lib-prof-all": el => run(el, async () => { const type = R.libType || "collections", lib = libOf(type);
    const todo = lib.agents.filter(a => a.hasPrompt && !a.profile && (a.bestPractice || !lib.agents.some(x => x.bestPractice && !x.profile)));
    let n = 0, bad = 0; for (const a of todo) { el.textContent = `Reading ${n + bad + 1} of ${todo.length}…`; try { await api("POST", `/library/${type}/agents/${a.id}/profile`); n++; } catch (_) { bad++; } }
    await loadLibType(type, true); render(); toast(`${n} profile${n === 1 ? "" : "s"} read${bad ? `, ${bad} couldn't be read` : ""}.`); }, "Reading…"),
  "lib-prof-save": el => run(el, async () => { const type = R.libType || "collections", v = id => (($(`#pf-${id}`) || {}).value || "").trim();
    await api("PUT", `/library/${type}/agents/${el.dataset.id}/profile`, { objective: v("objective"), summary: v("summary"), persona: v("persona"), tone: v("tone"), product: v("product"), voice: v("voice"),
      languages: v("languages").split(/[,;]\s*/).filter(Boolean), buckets: $$(".pf-b").filter(x => x.checked).map(x => x.value), pressure: $$(".pf-l").filter(x => x.checked).map(x => x.value), rules: v("rules").split("\n").map(x => x.trim()).filter(Boolean) });
    R.profEdit = null; await loadLibType(type, true); render(); libCardModal(el.dataset.id); toast("Profile saved."); }, "Saving…"),
  // A new prompt that starts from this agent, with its profile as the starting client details.
  "np-from-card": el => { const type = R.libType || "collections", a = libOf(type).agents.find(x => x.id === el.dataset.id); if (!a) return;
    if (L.np && npAll(L.np).length && !confirm("Start a new prompt from this agent? This clears the one in progress.")) return;
    L.np = null; const np = npState(), p = a.profile || {};
    Object.assign(np.info, { type, objective: p.objective || "", product: p.product || "", persona: p.persona || "", languages: (p.languages || []).length ? p.languages : np.info.languages, gender: p.voice || np.info.gender });
    if (type === "collections" && (p.buckets || [])[0]) np.info.bucket = p.buckets[0]; if (type === "collections" && (p.pressure || []).length) np.info.levers = p.pressure;
    if (type === "sales") { np.info.bucket = ""; np.info.callingAs = ""; }
    np.source = { kind: "agent", agentId: a.id, adapt: true }; closeModal(); saveLocal(); location.hash = "#create"; toast("Details copied from the agent's profile. Enter the new client's name, and check the objective."); },
  "lib-f-clear": () => { R.libF = {}; render(); },
  "lib-rf": el => { const F = R.libF || (R.libF = {}); F[el.dataset.k] = el.dataset.v || ""; render(); },
  "lib-type": el => { R.libType = el.dataset.type; R.skDraft = null; R.libDocs = false; render(); loadLibType(el.dataset.type).then(() => { render(); libLoadVersions(el.dataset.type); }).catch(e => toast(e.message)); },
  "lib-open": el => { R.libType = el.dataset.type; },
  "lib-entry": el => run(el, async () => { await loadMod(el.dataset.id); render(); window.scrollTo(0, 0); }),
  "sk-derive": el => run(el, async () => {
    const type = R.libType || "collections"; R.deriving = type; R.deriveCtl = new AbortController(); render();
    try { const r = await api("POST", `/library/${type}/skeleton/derive`, undefined, { signal: R.deriveCtl.signal }); R.skDraft = { type, ...r };
      toast(`Structure proposed from ${(r.learnedFrom || []).map(u => `${u.agent}${u.version ? ` v${u.version}` : ""}`).join(", ")}.${(r.notes || []).length ? ` ${r.notes[0]}` : ""}`); }
    catch (e) { if (e.name === "AbortError") toast("Stopped. Nothing was changed."); else throw e; }
    finally { R.deriving = null; R.deriveCtl = null; render(); }
  }, "Reading the agents…"),
  "sk-stop": () => { if (R.deriveCtl) R.deriveCtl.abort(); },
  "lib-stop": el => run(el, async () => { const type = R.libType || "collections"; libOf(type).job = await api("POST", `/library/${type}/extract/stop`); render(); }, "Stopping…"),
  "sk-blank": () => { const type = R.libType || "collections"; const st = JSON.parse(JSON.stringify(libOf(type).skeleton)); delete st.starter; R.skDraft = { type, ...st }; render(); },
  "sk-edit": () => { const type = R.libType || "collections"; R.skDraft = { type, ...JSON.parse(JSON.stringify(libOf(type).skeleton)) }; delete R.skDraft.starter; render(); },
  "sk-cancel": () => { R.skDraft = null; render(); },
  "sk-add": () => { R.skDraft.sections.push({ id: "", title: "New section", mandatory: false, desc: "", aliases: [] }); render(); },
  "sk-rm": el => { R.skDraft.sections.splice(+el.dataset.i, 1); render(); },
  "sk-mv": el => { const a = R.skDraft.sections, i = +el.dataset.i, j = i + (+el.dataset.d); if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; render(); },
  "sk-save": el => run(el, async () => { const type = R.libType || "collections", d = R.skDraft;
    await api("PUT", `/library/${type}/skeleton`, { greeting: d.greeting, sections: d.sections, derivedFrom: d.derivedFrom });
    if (d.rules && d.rules.length) { const r = await api("POST", `/library/${type}/from-docs/save`, { rules: d.rules }); toast(`Structure confirmed; ${r.created} rules saved to the library as drafts.`); } else toast("Structure confirmed.");
    R.skDraft = null; await loadLibType(type, true); render(); }, "Saving…"),
  "lib-extract": el => run(el, async () => { const type = R.libType || "collections"; libOf(type).job = await api("POST", `/library/${type}/extract/start`); render(); pollLib(type); }),
  "lib-docs-toggle": () => { R.libDocs = !R.libDocs; R.kbTarget = null; render(); },
  "lib-docs-go": el => run(el, async () => { const type = R.libType || "collections", I = kbImp();
    const r = await api("POST", `/library/${type}/from-docs`, { docs: I.files.filter(f => f.status === "ready").map(f => ({ name: f.name, text: f.text || [...f.facts.map(x => `${x.k}: ${x.v}`), ...f.faqs.map(x => `Q: ${x.q}\nA: ${x.a}`)].join("\n") })) });
    R.libDocs = false; R.kbImp = null;
    if (r.skeleton) { R.skDraft = { type, ...r.skeleton, rules: r.rules }; toast("Check the proposed structure, then confirm it."); }
    else { await loadLibType(type, true); toast(`${r.created} new rule${r.created === 1 ? "" : "s"} added to the library as drafts.`); }
    render(); }, "Reading the documents…"),
  // After switching an agent's type the lists above change height. Keep the row you clicked where it was on
  // screen, so the next agent is right where you expect it.
  "agent-type": el => run(el, async () => {
    const id = el.dataset.id, top = el.getBoundingClientRect().top;
    await api("PATCH", `/agents/${id}`, { agentType: el.dataset.v }); await loadAgents(true); await Promise.all(NP_TYPES.map(([t]) => loadLibType(t, true))); render();
    const again = document.querySelector(`details[data-keep="libAgents"] button[data-act="agent-type"][data-id="${CSS.escape(id)}"]`);
    if (again) window.scrollBy(0, again.getBoundingClientRect().top - top);
  }),
});
async function pollLib(type) {
  for (;;) { await new Promise(r => setTimeout(r, 2000)); let j; try { j = await api("GET", `/library/${type}/extract/status`); } catch (_) { return; }
    if (libOf(type)) libOf(type).job = j; if (route() === "modules") render();
    if (j.state !== "running") { await loadLibType(type, true); if (route() === "modules") render(); return; } }
}

// Inputs: new prompt fields, the structure editor, the library search box.
document.addEventListener("input", e => {
  const el = e.target;
  if (el.dataset.np) { const np = npState(), [a, b] = el.dataset.np.split("."); if (b) np[a][b] = el.value; else np[a] = el.value; saveLocal(); if (el.tagName === "SELECT") render();
    // Next unlocks as soon as the client name and objective are typed, without redrawing the form.
    if (el.dataset.np === "info.client" || el.dataset.np === "info.objective") { const ok = !!(np.info.client.trim() && np.info.objective.trim()) && !!libOf(np.info.type);
      $$('button[data-act="np-step"]').forEach(x => { if (+x.dataset.i > 0) x.disabled = !ok || (+x.dataset.i > 1 && !npSourced(np)); }); const h = $(".step-foot .small.muted"); if (h) h.textContent = ok ? "" : "Add the client name and the objective to continue."; }
    return; }
  if (el.dataset.libF === "q") { (R.libF || (R.libF = {})).q = el.value; render(); const q = $("#lib-fq"); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
  if (el.dataset.npQ != null) { R.npQ = el.value; render(); const q = $("#np-q"); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
  if (el.dataset.sk && R.skDraft) { if (el.dataset.sk === "greeting") R.skDraft.greeting.desc = el.value; else R.skDraft.sections[+el.dataset.i][el.dataset.sk] = el.value; }
});
document.addEventListener("change", e => {
  const el = e.target;
  if (el.dataset.libF) { const F = R.libF || (R.libF = {}); F[el.dataset.libF] = el.type === "checkbox" ? el.checked : el.value; if (el.dataset.libF !== "q") render(); return; }
  if (el.dataset.actCheck === "np-adapt") { npState().source.adapt = el.checked; commit(); return; }
  if (el.dataset.actCheck === "np-best") { const s = npState().source; s.best = { ...(s.best || {}), [el.dataset.sec]: el.checked }; commit(); return; }
  if (el.dataset.actCheck === "np-kb-lookup") { npState().kb.lookup = el.checked; commit(); return; }
  if (el.dataset.actCheck === "np-kb-inline") { npState().kb.inline = el.checked; commit(); return; }
  if (el.dataset.np && el.tagName === "SELECT") { const np = npState(), [a, b] = el.dataset.np.split("."); np[a][b] = el.value; saveLocal(); render(); }
  if (el.dataset.skCheck && R.skDraft) R.skDraft.sections[+el.dataset.i][el.dataset.skCheck] = el.checked;
});

// Routes: New prompt and the Library page replace the 10-step wizard and the module list.
ROUTES.create = { view: viewNewPrompt, load: async () => { await loadAgents(); await loadLibType(npState().info.type); } };
ROUTES.modules = { view: viewLibraryPage, load: async () => { await Promise.all([loadAgents(true), loadPrompts(true), api("GET", "/sarvam/status").then(r => R.sarvam = r).catch(() => R.sarvam = null)]); const mr = await api("GET", "/modules"); R.lib = mr.library; await loadLibType(R.libType || "collections", true); libLoadVersions(R.libType || "collections"); if (R.modId) await loadMod(R.modId); const j = libOf(R.libType || "collections").job; if (j && j.state === "running") pollLib(R.libType || "collections"); } };

// Tab in an empty box whose grey example starts with "e.g." puts the example in as real text.
const exampleOf = el => { const ph = el && el.getAttribute && el.getAttribute("placeholder"); const m = ph && ph.match(/e\.g\.?,?\s*([\s\S]+)$/i); return m ? m[1].replace(/[…]+\s*$/, "").trim() : null; };
const tabHint = (() => { const d = document.createElement("div"); d.className = "tab-hint"; d.textContent = "Tab ⇥ to use the example"; d.hidden = true; document.body.appendChild(d); return d; })();
const fillable = el => el && el.matches && el.matches("input[type=text], input:not([type]), textarea") && !el.value && exampleOf(el);
function placeHint(el) { if (!fillable(el)) { tabHint.hidden = true; return; } const r = el.getBoundingClientRect(); tabHint.style.top = `${r.bottom + 4}px`; tabHint.style.left = `${Math.max(8, r.right - 190)}px`; tabHint.hidden = false; }
document.addEventListener("focusin", e => placeHint(e.target));
document.addEventListener("focusout", () => { tabHint.hidden = true; });
document.addEventListener("input", e => placeHint(e.target));
window.addEventListener("scroll", () => { if (!tabHint.hidden) placeHint(document.activeElement); }, true);
document.addEventListener("keydown", e => {
  if (e.key !== "Tab" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
  const el = e.target; if (!fillable(el)) return;
  e.preventDefault();
  const id = el.id; el.value = exampleOf(el);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  const now = (id && document.getElementById(id)) || el; // a redraw may have replaced the box
  now.focus(); try { now.setSelectionRange(now.value.length, now.value.length); } catch (_) { }
  tabHint.hidden = true;
});
