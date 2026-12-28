// Create an agent: Client -> Source -> Resources -> Knowledge base and tools -> Review (yes/no cards).
// AI is used only where the user chose: tailoring sections to the client, a first draft from scratch,
// and reading documents into the knowledge base. Everything else is plain code, and works with AI off.
import { esc, api, icon, badge, pageHeader, emptyState, alertBox, toast } from "./ui.js";
import { S, render, run, aiOn } from "./app.js";

const STEPS = ["Client", "Source", "Resources", "Knowledge base and tools", "Review"];
const KEY = "pbCreate";
const fresh = () => ({ step: 0, info: { type: "collections", client: "", agentName: "", gender: "female", objective: "", product: "", bucket: "b1", persona: "", languages: ["Hindi", "English"], rules: "" },
  source: { kind: "agent", agentId: "", adapt: true }, best: {}, docs: [], kb: { name: "", facts: [], faqs: [] },
  tools: { kb: true, end: true, disp: true, transfer: false, vm: true }, props: null, greeting: "", builtFor: "" });
let C = (() => { try { return { ...fresh(), ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch (_) { return fresh(); } })();
let LIB = null, busy = null;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(C)); } catch (_) { toast("Too large to keep in the browser. Finish this agent before leaving the page."); } };
export function resetCreate() { if (C.props && !confirm("Start a new agent? The one in progress is cleared.")) return; C = fresh(); save(); }

// BUCKETS, PERSONAS, LANGS, PRODUCTS and personaForBucket are globals from /shared/blocks.js (a plain script, not a module).
/* global BUCKETS, PERSONAS, LANGS, PRODUCTS, personaForBucket */
const persona = i => i.type === "sales" ? "" : (i.persona || personaForBucket(i.bucket || "b1"));
// The name as the agent says it: a campaign label typed after it ("Lender-180+", "Lender B2") is left out.
const spokenClient = n => String(n || "").replace(/[\s\-–_(]+(?:(?:dpd|bucket)\s*)?(?:\d{1,3}\s*\+|\d{1,3}\s*[-–]\s*\d{1,3}\+?|b\d)\s*(?:dpd|days)?\s*\)?$/i, "").trim() || String(n || "").trim();
const info = () => ({ ...C.info, client: spokenClient(C.info.client), persona: persona(C.info) });
const structure = () => (C.structure && C.structure.length ? C.structure : (LIB ? LIB.skeleton.sections : []));
const secTitle = id => id === "greeting" ? "Greeting" : id === "tools" ? "Tools" : (structure().find(s => s.id === id) || (LIB && LIB.skeleton.sections.find(s => s.id === id)) || { title: id }).title;
const isCompliance = p => !!p.flag || (p.category ? p.category === "compliance" : p.section === "rules");
const words = s => new Set(String(s || "").toLowerCase().split(/[^a-z0-9\u0900-\u097f]+/).filter(w => w.length > 2));

async function loadLib() {
  if (LIB && LIB.type === C.info.type) return LIB;
  LIB = await api("GET", `/library/${C.info.type}`);
  return LIB;
}
// Plain-code ranking of agents to copy from: ticked best-practice first, then same bucket, then shared words.
function rankAgents() {
  const want = words(`${C.info.client} ${C.info.product} ${C.info.objective}`);
  return (LIB ? LIB.agents : []).filter(a => a.hasPrompt).map(a => {
    const have = words(`${a.name} ${a.client} ${JSON.stringify(a.profile || {})}`);
    const shared = [...want].filter(w => have.has(w)).length;
    return { a, score: (a.bestPractice ? 10 : 0) + (C.info.type === "collections" && a.bucket === C.info.bucket ? 5 : 0) + shared, why: [a.bestPractice && "marked best practice", C.info.type === "collections" && a.bucket === C.info.bucket && "same bucket", shared && `${shared} matching word${shared > 1 ? "s" : ""}`].filter(Boolean).join(" · ") };
  }).sort((x, y) => y.score - x.score);
}
const bestOffered = () => (LIB ? LIB.bestSections : []).filter(b => b.approved && b.approved.text);
// What the agents of this kind mostly use, as defaults for the scratch questions.
function common(key) { const n = {}; (LIB ? LIB.agents : []).forEach(a => { const v = a.profile && a.profile[key]; [].concat(v || []).forEach(x => n[x] = (n[x] || 0) + 1); }); return Object.entries(n).sort((a, b) => b[1] - a[1]).map(x => x[0]); }

// ---------- Long calls (with Stop) ----------
async function long(label, fn) {
  const ac = new AbortController(); busy = { label, ac }; render();
  try { return await fn(ac.signal); } catch (e) { if (e.name === "AbortError") return null; throw e; } finally { busy = null; }
}

// ---------- Building the proposals ----------
const P = (section, text, extra = {}) => ({ id: Math.random().toString(36).slice(2, 9), section, title: "", text: String(text || "").trim(), decision: "pending", ...extra });

// The copied agent's section that matches one of the library's, by name.
const ownSection = id => { if (!C.structure) return id; const n = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), k = LIB.skeleton.sections.find(s => s.id === id) || { title: id };
  const m = C.structure.find(s => [k.title, ...(k.aliases || [])].some(a => n(a) && n(s.title).includes(n(a)))); return m ? m.id : id; };

async function buildProposals() {
  const lib = await loadLib(), type = C.info.type, props = [];
  let greeting = "", variables = [];
  C.structure = null; C.checks = [];
  if (C.source.kind === "agent") {
    const ag = lib.agents.find(a => a.id === C.source.agentId);
    const r = await long(aiOn() && C.source.adapt ? `Copying ${ag ? ag.name : "the agent"} and tailoring it to ${C.info.client} (a minute or two)…` : "Copying…",
      sig => api("POST", `/library/${type}/source`, { agentId: C.source.agentId, info: info(), adapt: aiOn() && C.source.adapt }, { signal: sig }));
    if (!r) return false;
    greeting = r.greeting || ""; variables = r.variables || []; C.structure = r.structure || null; C.checks = r.checks || [];
    // A paragraph that is only a markdown heading is structure, not a rule.
    Object.entries(r.sections).forEach(([sec, list]) => list.filter(x => !/^#{1,6}\s[^\n]*$/.test(String(x.text).trim())).forEach(x => props.push(P(sec, x.text, { title: x.title || "", category: x.category, original: x.original,
      ev: `From ${r.agent.name}${r.sarvamVersion ? ` (Sarvam v${r.sarvamVersion})` : ""}.${x.reason ? ` ${x.reason}` : ""}`, aiSays: r.tailored === "ai" ? x.decision : null }))));
  } else if (aiOn()) {
    const docs = C.docs.filter(d => d.kind === "doc").map(d => ({ name: d.name, text: d.text }));
    if (C.info.rules.trim()) docs.push({ name: "Client rules and regulations", text: C.info.rules });
    const r = await long("Writing a first draft from the client details (a minute or two)…", sig => api("POST", `/library/${type}/draft`, { info: info(), docs }, { signal: sig }));
    if (!r) return false;
    greeting = r.greeting || "";
    r.rules.forEach(x => props.push(P(x.section, x.text, { title: x.title, category: x.category, ev: `First draft written by AI${x.src ? ` from ${x.src}` : " from the client details"}. Check every fact.`, asks: x.asks })));
  } else {
    // No AI: the best library or built-in text per section, ranked by shared words.
    const r = await api("POST", `/library/${type}/recommend`, { info: info(), tailor: false });
    const all = new Map([...lib.entries.map(m => [m.ref, { title: m.title, text: m.rules.map(x => x.text).join("\n\n"), from: m.agents.join(", ") }]), ...lib.builtins.map(b => [b.ref, { title: b.title, text: b.text, from: "built-in block" }])]);
    Object.entries(r.sections).forEach(([sec, x]) => (x.use || []).forEach(ref => { const c = all.get(ref); if (c) props.push(P(sec, c.text, { title: c.title, ref, ev: `Best match in the library for your details (${c.from || "library"}). Ranked by shared words, no AI.` })); }));
  }
  // Ticked best sections replace what the source gave for that section.
  // A copied agent keeps its own sections unless one is ticked to be replaced.
  const picks = bestOffered().filter(b => C.structure ? C.best[b.section] === true : C.best[b.section] !== false).map(b => ({ ...b, section: ownSection(b.section) }));
  if (picks.length) {
    let tl = null;
    if (aiOn()) tl = await long("Tailoring the best sections to the client…", sig => api("POST", `/library/${type}/adapt`, { info: info(), rules: picks.map(b => ({ id: b.section, section: secTitle(b.section), title: b.title, text: b.approved.text })) }, { signal: sig }));
    picks.forEach(b => {
      const a = tl && (tl.rules || []).find(x => String(x.id) === b.section);
      for (let i = props.length - 1; i >= 0; i--) if (props[i].section === b.section) props.splice(i, 1);
      const alt = (b.approved.alternatives || []).filter(Boolean);
      props.push(P(b.section, a ? a.text : b.approved.text, { title: b.title, ref: b.approved.ref, category: a && a.category, best: true, original: a && a.adapted ? b.approved.text : null,
        ev: `<b>What worked:</b> best version of this section, from ${esc(b.approved.agent)} v${esc(b.approved.v)}, approved.${b.approved.reason ? ` ${esc(b.approved.reason)}` : ""}${alt.length ? ` <b>Compared with:</b> ${esc(alt.join(", "))}.` : ""}`, evHtml: true }));
    });
  }
  // The source gives the layout, rules and flows. The calls give the opening, persona, objection handling,
  // rebuttals and negotiation, written as instructions inside the source's own sections.
  const calls = C.docs.filter(d => d.kind === "transcript");
  C.leftOut = []; C.covered = []; C.alsoAsked = []; C.greetingFromCall = false;
  if (calls.length && aiOn()) {
    const t = await long(`Learning from ${calls.length} call${calls.length > 1 ? "s" : ""} (up to a minute)…`, sig => api("POST", `/library/${type}/from-transcripts`, { info: info(), variables,
      transcripts: calls.map(d => ({ name: d.name, text: d.text })), rules: props.map(p => ({ id: p.id, section: p.section, sectionTitle: secTitle(p.section), title: p.title, text: p.text })), sections: structure().map(s => ({ id: s.id, title: s.title })), greeting }, { signal: sig }));
    if (!t) return false;
    if (t.greeting) { greeting = t.greeting; C.greetingFromCall = true; }
    C.leftOut = t.leftOut || []; C.covered = t.covered || []; C.alsoAsked = t.alsoAsked || [];
    t.edits.forEach(e => { const p = props.find(x => x.id === e.id); if (!p) return; p.original = p.text; p.text = e.text; p.fromCalls = !!e.items.length;
      p.ev = `${p.evHtml ? "" : `${p.ev || ""} `}Added from your call:\n${e.items.map(x => `${x.title}. ${x.ev}`).join("\n")}`; p.evHtml = false; });
    props.push(...t.added.map(x => P(x.section, x.text, { title: x.title, fromCalls: true, ev: `Learnt from your call. ${x.ev || ""}` })));
  }
  const order = structure().map(s => s.id);
  props.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
  C.props = props; C.greeting = greeting; C.builtFor = sig(); save();
  return true;
}
const sig = () => JSON.stringify([C.info, C.source, C.best, C.docs.length]);

// Tool lines written into the prompt: when to use each tool, how to call it, and what to do if it fails (Sarvam's
// prompt guidance). Tool names follow the Sarvam platform core block; VERIFY against the agent's tool settings.
function toolText() {
  const t = C.tools, kb = C.kb.name || `${spokenClient(C.info.client) || "client"} knowledge base`, out = [];
  if (t.kb) out.push(`Knowledge base query\n- When: the customer asks about the product, fees, policy or any other fact.\n- Not for: this customer's own account, greetings or payment talk. Use the call variables for those.\n- How: set knowledge_base to "${kb}" and query to one complete question that makes sense on its own.\n- Then: answer in one or two short sentences, only from what it returns.\n- If it returns nothing or fails: say the team will confirm and call back. Never guess.`);
  if (t.vm) out.push(`Voicemail and call screeners: if a voicemail greeting, an answering machine or a call screener picks up, do not mention any account, amount or due date. Say only your name and that you are calling from ${spokenClient(C.info.client) || "the lender"}, then call end_interaction.`);
  if (t.transfer) out.push(`call_transfer\n- When: the customer asks for a person, or disputes the loan and wants someone to handle it.\n- How: ask once if they want to be connected. When they say yes, call call_transfer in that same turn. Never say you are connecting them without calling it.\n- If it fails or nobody answers: say a team member will call back, and close.`);
  if (t.disp) out.push(`Call outcome\n- The outcome is recorded from the conversation after the call. Make it clear before closing: the agreed date and amount, or the reason there is none.\n- Never say an outcome name aloud.`);
  if (t.end) out.push(`end_interaction\n- When: the conversation is finished, the customer asks to end it, or a rule says to close.\n- How: call it once, with end_message set to the full closing line. Leave your reply text empty, so the line is not said twice.\n- Never call it while the customer's question is unanswered, and say nothing after it.`);
  // A copied agent that already says how to use a tool isn't told twice.
  const have = C.structure ? (C.props || []).map(p => p.text).join("\n") : "", said = [[/^Knowledge base/, /knowledge.?base/i], [/^Voicemail/, /voicemail|answering machine/i], [/^call_transfer/, /call_transfer|human handoff/i], [/^Call outcome/, /disposition/i], [/^end_interaction/, /end_interaction/]];
  return out.filter(t => !said.some(([mine, theirs]) => mine.test(t) && theirs.test(have)));
}

// ---------- Views ----------
export function createView() {
  if (!LIB || LIB.type !== C.info.type) { loadLib().then(render).catch(e => toast(e.message)); }
  const steps = `<ol class="steps" aria-label="Steps">${STEPS.map((s, i) => `<li class="${i < C.step ? "done" : i === C.step ? "on" : ""}" ${i === C.step ? 'aria-current="step"' : ""}>${s}</li>`).join("")}</ol>`;
  const body = [stepClient, stepSource, stepResources, stepKb, stepReview][C.step]();
  return pageHeader({ title: "Create an agent", desc: ["Who is this agent for, and what should it do?", "Start from an agent that already works, or from scratch.", "Add what you have about this client. Everything is optional.", "Product facts the agent may state, and the tools it can use on a call.", "Say yes or no to each part of the new prompt."][C.step],
    actions: C.step || C.info.client ? `<button class="btn ghost s" data-act="c-reset">Start over</button>` : "" }) + steps + (busy ? alertBox("info", `${icon("loader", "spin")} ${esc(busy.label)} <button class="btn outline xs" data-act="c-stop">Stop</button>`) : "") + body;
}
const foot = (nextLabel, ok = true, nextAct = "c-next") => `<div class="foot"><span>${C.step ? `<button class="btn outline" data-act="c-back">${icon("left")}Back</button>` : ""}</span><button class="btn" data-act="${nextAct}" ${ok && !busy ? "" : "disabled"}>${esc(nextLabel)}${icon("right")}</button></div>`;
const opt = (v, t, cur) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`;

function stepClient() {
  const i = C.info, coll = i.type === "collections";
  return `<div class="card stack">
   <div class="field"><span>What kind of agent?</span><div class="seg" role="group"><button data-act="c-type" data-v="collections" aria-pressed="${coll}">Collections</button><button data-act="c-type" data-v="sales" aria-pressed="${!coll}">Lead qualification and cross-sell</button></div></div>
   <div class="fields"><label class="field"><span>Client (lender)</span><input type="text" data-inc="info.client" value="${esc(i.client)}" placeholder="Lender name"><small>As the agent should say it. A label such as “-180+” at the end is not spoken.</small></label>
    <label class="field"><span>Agent's name</span><input type="text" data-inc="info.agentName" value="${esc(i.agentName)}" placeholder="e.g. Priya"></label>
    <label class="field"><span>Agent's voice</span><select data-inc="info.gender">${opt("female", "Female", i.gender)}${opt("male", "Male", i.gender)}</select></label>
    <label class="field"><span>Product</span><select data-inc="info.product">${opt("", "Choose", i.product)}${PRODUCTS.map(p => opt(p, p, i.product)).join("")}</select></label></div>
   <label class="field"><span>Objective</span><textarea data-inc="info.objective" rows="3" placeholder="${coll ? "e.g. Get a promise to pay for the overdue EMI, or the reason it can't be paid." : "e.g. Qualify interest in a pre-approved personal loan and book a callback."}">${esc(i.objective)}</textarea></label>
   <div class="fields">${coll ? `<label class="field"><span>Bucket</span><select data-inc="info.bucket">${BUCKETS.filter(b => !b.legacy).map(b => opt(b.id, b.t, i.bucket)).join("")}</select></label>` : ""}
    ${coll ? `<label class="field"><span>Tone</span><select data-inc="info.persona">${opt("", `Recommended for this bucket (${(PERSONAS.find(p => p.id === personaForBucket(i.bucket)) || {}).t || ""})`, i.persona)}${PERSONAS.map(p => opt(p.id, `${p.t}: ${p.d}`, i.persona)).join("")}</select></label>` : ""}
   </div>
   <div class="field"><span>Languages</span><div class="chips">${LANGS.map(l => `<button class="btn ${i.languages.includes(l) ? "" : "outline"} xs" data-act="c-lang" data-v="${esc(l)}" aria-pressed="${i.languages.includes(l)}">${esc(l)}</button>`).join("")}</div></div>
  </div>${foot("Next: Source", i.client.trim() && i.objective.trim() && i.languages.length)}`;
}

function stepSource() {
  if (!LIB) return `<div class="card"><div class="skel" style="width:40%"></div></div>`;
  const ranked = rankAgents(), best = bestOffered(), agentOk = C.source.kind !== "agent" || C.source.agentId, copying = C.source.kind === "agent";
  const card = (k, ic, t, d) => `<button class="card choice" data-act="c-kind" data-v="${k}" aria-pressed="${C.source.kind === k}"><div class="tile">${icon(ic)}</div><h3>${t}</h3><p>${d}</p></button>`;
  const agents = C.source.kind !== "agent" ? "" : ranked.length ? `<div class="sec-title">Agents to copy from, best match first</div><div class="table-wrap"><table><thead><tr><th></th><th>Agent</th><th>Client</th><th>Why it's suggested</th></tr></thead><tbody>
    ${ranked.slice(0, 12).map(({ a, why }, n) => `<tr class="link-row" data-act="c-agent" data-v="${esc(a.id)}"><td style="width:36px"><input type="radio" name="src" ${C.source.agentId === a.id ? "checked" : ""} aria-label="${esc(a.name)}"></td><td><b>${esc(a.name)}</b> ${n === 0 ? badge("info", "", "Best match") : ""}</td><td>${esc(a.client)}</td><td class="muted">${esc(why || "—")}</td></tr>`).join("")}</tbody></table></div>
    <label class="switch" style="margin-top:12px"><input type="checkbox" data-inc="source.adapt" ${C.source.adapt ? "checked" : ""} ${aiOn() ? "" : "disabled"}><span>Tailor it to ${esc(C.info.client || "the client")} with AI ${aiOn() ? "" : "(no AI connected: only names are replaced)"}</span></label>`
    : emptyState("bot", "No agents to copy yet", "Import live agents in All agents, or start from scratch.");
  const scratch = C.source.kind !== "scratch" ? "" : `<div class="sec-title">Standard questions</div><div class="card stack">
    <p class="muted" style="margin:0">Your other ${esc(C.info.type)} agents mostly use: ${esc([common("tone")[0], common("languages").slice(0, 3).join(", ")].filter(Boolean).join(" · ") || "no profile yet")}. Change the tone and languages on the Client step.</p>
    <label class="field"><span>Client rules and regulations</span><small>Anything this lender requires: words to avoid, call hours, disclosures, escalation.</small><textarea data-inc="info.rules" rows="4" placeholder="e.g. Always say the call is recorded. Never offer a settlement.">${esc(C.info.rules)}</textarea></label>
    <p class="muted sm" style="margin:0">${aiOn() ? "AI writes a first draft from these answers and your documents. You review every part." : "No AI connected: each section starts from the best match in the library and the built-in blocks."}</p></div>`;
  const bestBox = !best.length ? "" : `<div class="sec-title">Proven sections</div><div class="card stack"><p class="muted" style="margin:0">Approved best versions of these sections. ${copying ? "Tick one to replace the copied agent's own section with it." : "Each one replaces what the source gives for that section."} You still say yes or no to each in Review.</p>
    ${best.map(b => `<label class="switch"><input type="checkbox" data-act="c-best" data-v="${esc(b.section)}" ${(copying ? C.best[b.section] === true : C.best[b.section] !== false) ? "checked" : ""}><span><b>${esc(secTitle(b.section))}</b> <span class="muted">· from ${esc(b.approved.agent)} v${esc(b.approved.v)}</span></span></label>`).join("")}</div>`;
  return `<div class="grid2">${card("agent", "bot", "Copy a working agent", "Its sections arrive as proposals, tailored to this client.")}${card("scratch", "sparkles", "Start from scratch", "Answer a few standard questions. Your agents are the reference.")}</div>${agents}${scratch}${bestBox}${foot("Next: Resources", agentOk)}`;
}

function stepResources() {
  const list = C.docs.length ? `<div class="table-wrap" style="margin-top:16px"><table><thead><tr><th>Name</th><th>Kind</th><th>Size</th><th></th></tr></thead><tbody>${C.docs.map((d, n) => `<tr><td>${icon("file")} ${esc(d.name)}</td><td>${d.kind === "doc" ? "Document" : "Call transcript"}</td><td class="muted mono">${(d.text.length / 1000).toFixed(1)}k chars</td><td style="text-align:right"><button class="btn ghost xs" data-act="c-doc-del" data-i="${n}" aria-label="Remove ${esc(d.name)}">${icon("x")}</button></td></tr>`).join("")}</tbody></table></div>` : "";
  return `<div class="grid2"><div class="card stack"><h2>Upload files</h2><p class="muted" style="margin:0">Text files: .txt, .md, .csv, .json. For a PDF or Word file, copy its text and paste it on the right.</p>
    <label class="field"><span>Kind</span><select id="c-up-kind">${opt("doc", "Document (product, policy, script)", "doc")}${opt("transcript", "Call transcript", "")}</select></label>
    <label class="btn outline" style="cursor:pointer">${icon("upload")}Choose files<input type="file" multiple accept=".txt,.md,.csv,.json,text/*" data-inc="upload" hidden></label></div>
   <div class="card stack"><h2>Paste text</h2><input type="text" id="c-paste-name" placeholder="Name, e.g. Product sheet"><textarea id="c-paste" rows="5" placeholder="Paste the document or transcript"></textarea>
    <div class="row"><button class="btn outline s" data-act="c-paste" data-k="doc">Add as document</button><button class="btn outline s" data-act="c-paste" data-k="transcript">Add as transcript</button></div></div></div>
   ${list}${C.docs.some(d => d.kind === "transcript") ? alertBox("info", aiOn() ? "When you build the proposals, the source agent gives the sections, rules and compliance. The call gives the opening, persona, objection handling, rebuttals and negotiation, written as instructions. Its lines are never pasted in. Mark who is speaking (Agent: / Customer:). Phone numbers, emails, PAN and links are masked before they are sent." : "No AI connected: transcripts are kept but cannot be read into proposals.") : ""}${foot("Next: Knowledge base and tools")}`;
}

function stepKb() {
  const k = C.kb, docs = C.docs.filter(d => d.kind === "doc");
  const sw = (key, ic, t, d) => `<label class="switch" style="align-items:flex-start"><input type="checkbox" data-inc="tools.${key}" ${C.tools[key] ? "checked" : ""}><span><b>${icon(ic)} ${t}</b><div class="muted sm">${d}</div></span></label>`;
  return `<div class="card stack"><div class="row between"><h2>Knowledge base</h2>${badge(k.facts.length || k.faqs.length ? "ok" : "", "db", `${k.facts.length} facts · ${k.faqs.length} FAQs`)}</div>
    <label class="field"><span>Knowledge base name</span><small>The name the agent passes to the knowledge base tool.</small><input type="text" data-inc="kb.name" value="${esc(k.name)}" placeholder="${esc(`${C.info.client || "Client"} product KB`)}"></label>
    <div class="row"><button class="btn outline s" data-act="c-kb-read" ${docs.length && aiOn() && !busy ? "" : "disabled"}>${icon("sparkles")}Read ${docs.length} document${docs.length === 1 ? "" : "s"} into facts</button><button class="btn ghost s" data-act="c-fact-add">${icon("plus")}Add a fact</button>
     ${!docs.length ? `<span class="muted sm">Add documents on the Resources step to read them.</span>` : !aiOn() ? `<span class="muted sm">No AI connected: add facts by hand.</span>` : ""}</div>
    ${k.facts.length ? `<div class="stack">${k.facts.map((f, n) => `<div class="kv"><input type="text" data-inc="kb.facts.${n}.k" value="${esc(f.k)}" aria-label="Fact"><input type="text" data-inc="kb.facts.${n}.v" value="${esc(f.v)}" aria-label="Value"><button class="btn ghost icon-only" data-act="c-fact-del" data-i="${n}" aria-label="Remove fact">${icon("x")}</button></div>`).join("")}</div>` : ""}
    ${k.faqs.length ? `<details><summary>${k.faqs.length} questions and answers</summary><div class="stack" style="margin-top:8px">${k.faqs.map(f => `<div><b>${esc(f.q)}</b><div class="muted">${esc(f.a)}</div></div>`).join("")}</div></details>` : ""}</div>
   <div class="card stack"><h2>Tools on the call</h2><p class="muted" style="margin:0">Each one adds its instruction to the prompt. To set the tools on the Sarvam agent itself, use Sarvam tools under Agents once the agent has a UAT agent.</p>
    ${sw("kb", "db", "Knowledge base query", "Looks up product and policy facts instead of guessing.")}
    ${sw("end", "phoneoff", "End call", "Closes the call with end_interaction after the closing line.")}
    ${sw("vm", "voicemail", "Voicemail and call screener", "Leaves no account details with a machine or a third party. The voicemail message itself is a setting in Sarvam.")}
    ${sw("transfer", "forward", "Transfer to a person", "Uses call_transfer when the customer asks for a human. Also turn on call forwarding in Sarvam: Settings → In Call Actions.")}
    ${sw("disp", "tag", "Log disposition", "Adds {{call_disposition}}, which Sarvam fills after each call with one outcome.")}</div>${foot(C.props && C.builtFor === sig() ? "Next: Review" : "Build the proposals", !busy, "c-build")}`;
}

function stepReview() {
  const props = C.props || [], open = props.filter(p => p.decision === "pending"), yes = props.filter(p => p.decision === "yes");
  const bulk = open.filter(p => !isCompliance(p)).length;
  const groups = [...new Set(props.map(p => p.section))];
  const card = p => `<article class="prop ${p.decision}" id="p-${p.id}"><div class="prop-head"><span class="row">${p.title ? `<b>${esc(p.title)}</b>` : ""}${isCompliance(p) ? badge("warn", "shield", "Compliance") : ""}${p.best ? badge("ok", "check", "Proven") : ""}${p.fromCalls ? badge("info", "file", "From your call") : ""}${p.flag ? badge("err", "alert", `RBI check: “${p.flag}”`) : ""}${p.aiSays === "drop" ? badge("err", "alert", "AI suggests no") : ""}</span>
     ${p.decision === "yes" ? badge("ok", "check", "Yes") : p.decision === "no" ? badge("", "x", "No") : ""}</div>
    ${p.editing ? `<textarea data-inc="prop.${p.id}">${esc(p.text)}</textarea>` : `<div class="prop-text">${esc(p.text)}</div>`}
    <div class="prop-ev">${p.evHtml ? p.ev : esc(p.ev || "")}</div>
    ${p.original ? `<details class="prop-ev"><summary>${p.fromCalls ? "Show it without the call" : "Show the original wording"}</summary><div class="prop-text">${esc(p.original)}</div></details>` : ""}
    ${(p.asks || []).length ? `<div class="prop-ev"><b>Check:</b> ${esc(p.asks.join(" "))}</div>` : ""}
    <div class="prop-acts"><button class="btn s" data-act="c-dec" data-id="${p.id}" data-d="yes">${icon("check")}Yes</button><button class="btn outline s" data-act="c-dec" data-id="${p.id}" data-d="no">${icon("x")}No</button><button class="btn ghost s" data-act="c-edit" data-id="${p.id}">${icon("pencil")}${p.editing ? "Done" : "Edit"}</button></div></article>`;
  if (!props.length) return emptyState("file", "No proposals", "Nothing came from the source. Go back and pick another agent, or start from scratch.") + foot("Save draft", false);
  const tools = toolText(), lender = spokenClient(C.info.client).toLowerCase();
  // The lender must always be disclosed (RBI recovery-agent norms), whatever the call did.
  const named = !lender || [C.greeting, ...props.filter(p => p.decision !== "no").map(p => (p.text.match(/"[^"]*"/g) || []).join(" "))].some(t => String(t || "").toLowerCase().includes(lender));
  return `${(C.checks || []).length ? alertBox("warn", `Check the agent you copied: ${esc(C.checks.join(" "))}`) : ""}${named ? "" : alertBox("warn", `No line says ${esc(spokenClient(C.info.client))}'s name yet. The agent must say who it is and which lender it calls for. Add it to the introduction.`)}${C.greeting ? `<div class="sec-title">Greeting (first line spoken)</div><div class="prop"><textarea data-inc="greeting" rows="3">${esc(C.greeting)}</textarea><div class="prop-ev">${C.greetingFromCall ? "Written for this agent. Change it if you open calls another way." : `The greeting must say the agent's name and ${esc(spokenClient(C.info.client) || "the lender")}'s name.`}</div></div>` : ""}
   ${groups.map(g => `<div class="sec-title">${esc(secTitle(g))}</div><div class="stack">${props.filter(p => p.section === g).map(card).join("")}</div>`).join("")}
   ${tools.length ? `<div class="sec-title">Tools</div><div class="prop"><div class="prop-text">${esc(tools.join("\n\n"))}</div><div class="prop-ev">From the Knowledge base and tools step. Change them there.</div></div>` : ""}
   ${[["Left out of the call on purpose", C.leftOut, x => `${x.what}\n${x.why}`], ["In your call and already in the agent you copied", C.covered, x => `${x.what}: “${x.where}”`], ["Asked in your call, with no instruction written for it", C.alsoAsked, x => `${x.what}. ${x.ev}`]].filter(x => (x[1] || []).length)
     .map(([t, list, f]) => `<details class="card" style="margin-top:16px"><summary>${t} (${list.length})</summary><div class="prop-text" style="margin-top:8px">${esc(list.map(f).join("\n\n"))}</div></details>`).join("")}
   <div class="sticky-bar"><span><b>${yes.length}</b> yes · <b>${props.length - yes.length - open.length}</b> no · <b>${open.length}</b> to answer</span>
    <span class="row"><button class="btn outline" data-act="c-back">${icon("left")}Back</button>${bulk ? `<button class="btn outline" data-act="c-yes-all">Yes to the other ${bulk}</button>` : ""}<button class="btn" data-act="c-save" ${yes.length && !busy ? "" : "disabled"}>Save draft${open.length ? ` (${open.length} unanswered)` : ""}</button></span></div>
   ${bulk < open.length ? `<p class="muted sm">Compliance parts are never accepted in bulk: answer each one.</p>` : ""}`;
}

// ---------- Inputs and actions ----------
function setPath(path, v) {
  const parts = path.split("."); let o = C;
  if (parts[0] === "prop") { const p = (C.props || []).find(x => x.id === parts[1]); if (p) p.text = v; return; }
  parts.slice(0, -1).forEach(k => o = o[k]); o[parts[parts.length - 1]] = v;
}
async function readFiles(files, kind) {
  for (const f of files) {
    if (!/\.(txt|md|csv|json)$/i.test(f.name) && !/^text\//.test(f.type)) { toast(`${f.name}: not a text file. Paste its text instead.`); continue; }
    C.docs.push({ name: f.name, kind, text: (await f.text()).slice(0, 200000) });
  }
  save(); render();
}
export function createInput(el, e) {
  const path = el.dataset && el.dataset.inc; if (!path) return;
  if (path === "upload") { if (e.type === "change") readFiles([...el.files], document.getElementById("c-up-kind").value); return; }
  const v = el.type === "checkbox" ? el.checked : el.value;
  setPath(path, v); save();
  if (e.type === "change" && (el.tagName === "SELECT" || el.type === "checkbox")) render();
  else if (e.type === "input" && C.step === 0 && /client|objective/.test(path)) { const b = document.querySelector('[data-act="c-next"]'); if (b) b.disabled = !(C.info.client.trim() && C.info.objective.trim() && C.info.languages.length); }
}
const find = id => (C.props || []).find(p => p.id === id);
const go = n => { C.step = n; save(); render(); window.scrollTo(0, 0); };
export const createAct = {
  "c-reset": () => { resetCreate(); render(); },
  "c-stop": () => busy && busy.ac.abort(),
  "c-next": () => go(C.step + 1),
  "c-back": () => go(C.step - 1),
  "c-type": el => { C.info.type = el.dataset.v; C.source.agentId = ""; C.best = {}; LIB = null; save(); render(); },
  "c-lang": el => { const l = el.dataset.v, a = C.info.languages; C.info.languages = a.includes(l) ? a.filter(x => x !== l) : [...a, l]; save(); render(); },
  "c-kind": el => { C.source.kind = el.dataset.v; save(); render(); },
  "c-agent": el => { C.source.agentId = el.dataset.v; save(); render(); },
  "c-best": el => { C.best[el.dataset.v] = el.checked; save(); },
  "c-paste": el => { const t = document.getElementById("c-paste").value.trim(); if (t.length < 20) return toast("Paste some text first.");
    C.docs.push({ name: document.getElementById("c-paste-name").value.trim() || (el.dataset.k === "doc" ? "Pasted document" : "Pasted transcript"), kind: el.dataset.k, text: t.slice(0, 200000) }); save(); render(); },
  "c-doc-del": el => { C.docs.splice(Number(el.dataset.i), 1); save(); render(); },
  "c-fact-add": () => { C.kb.facts.push({ k: "", v: "", src: "typed", kind: "other" }); save(); render(); },
  "c-fact-del": el => { C.kb.facts.splice(Number(el.dataset.i), 1); save(); render(); },
  "c-kb-read": el => run(el, async () => {
    const docs = C.docs.filter(d => d.kind === "doc").map(d => ({ name: d.name, text: d.text }));
    const r = await long("Reading the documents into facts…", sig => api("POST", "/ai/kb-docs", { docs, client: C.info.client, product: C.info.product, agentType: C.info.type }, { signal: sig }));
    if (!r) return;
    const seen = new Set(C.kb.facts.map(f => f.k.toLowerCase()));
    C.kb.facts.push(...r.facts.filter(f => !seen.has(f.k.toLowerCase()))); C.kb.faqs.push(...r.faqs); save(); toast(`${r.facts.length} facts and ${r.faqs.length} FAQs read. Check each one.`);
  }),
  "c-build": el => { if (C.props && C.builtFor === sig()) return go(4); run(el, async () => { if (await buildProposals()) { C.step = 4; save(); window.scrollTo(0, 0); } }); },
  "c-dec": el => { const p = find(el.dataset.id); if (!p) return; p.decision = p.decision === el.dataset.d ? "pending" : el.dataset.d; p.editing = false; save(); render();
    const next = (C.props || []).find(x => x.decision === "pending"); if (next && el.dataset.d) { const n = document.getElementById(`p-${next.id}`); if (n) n.scrollIntoView({ block: "center", behavior: "smooth" }); } },
  "c-edit": el => { const p = find(el.dataset.id); if (p) { p.editing = !p.editing; save(); render(); } },
  "c-yes-all": () => { let n = 0; (C.props || []).forEach(p => { if (p.decision === "pending" && !isCompliance(p)) { p.decision = "yes"; n++; } }); save(); render(); toast(`${n} parts accepted. Answer the compliance parts one by one.`); },
  "c-save": el => run(el, async () => {
    const lib = await loadLib(), yes = C.props.filter(p => p.decision === "yes"), open = C.props.filter(p => p.decision === "pending");
    const layout = structure(), sections = layout.map(s => ({ id: s.id, title: s.title, rules: yes.filter(p => p.section === s.id).map(p => ({ text: p.text, ref: p.ref })) }));
    yes.filter(p => !layout.some(s => s.id === p.section)).forEach(p => sections.push({ id: p.section, title: secTitle(p.section), rules: [{ text: p.text, ref: p.ref }] }));
    const tools = toolText(); if (tools.length) sections.push({ id: "tools", title: "Tools", rules: tools.map(text => ({ text })) });
    const r = await api("POST", `/library/${C.info.type}/compose`, { name: `${C.info.client} · ${C.info.agentName || "agent"}`, info: info(), greeting: C.greeting, sections,
      sourceAgentId: C.source.kind === "agent" ? C.source.agentId : null, kb: { name: C.kb.name, facts: C.kb.facts.filter(f => f.k && f.v), faqs: C.kb.faqs }, tools: C.tools,
      issues: open.length ? [{ t: `${open.length} proposals left unanswered`, d: "They were not added. Add them from the library if needed." }] : [] });
    localStorage.removeItem(KEY); C = fresh();
    location.hash = `#/agent?prompt=${encodeURIComponent(r.promptId)}`;
  }),
};
