// Reference screens: Library (best sections, rules learnt from agents, which agents to learn from),
// Built-in blocks (the builder's standard text) and How it works. Nobody has to visit these to build
// an agent: the create wizard pulls from the library by itself.
/* global BLOCKS, LAYERS, SECTIONS, baseCfg */
import { esc, api, icon, badge, pageHeader, emptyState, alertBox, toast } from "./ui.js";
import { S, render, run, aiOn } from "./app.js";
import { structureBox, structureAct } from "./admin.js";

const L = { type: "collections", lib: null, q: "", poll: null };
const can = act => ({ edit: ["editor", "approver", "admin"], approve: ["approver", "admin"] }[act] || []).includes((S.me || {}).role);

export async function loadLibrary() { L.lib = null; render(); L.lib = await api("GET", `/library/${L.type}`); }
function pollJob() {
  clearTimeout(L.poll);
  L.poll = setTimeout(async () => { const j = await api("GET", `/library/${L.type}/extract/status`).catch(() => null);
    if (L.lib && j) { L.lib.job = j; if (j.state === "running") pollJob(); else await loadLibrary(); render(); } }, 3000);
}

export function libraryView() {
  const head = pageHeader({ title: "Library", desc: "Proven sections and rules learnt from your best agents. Create an agent offers them by itself; this page is for checking and approving them." });
  const seg = `<div class="seg" role="group" style="margin-bottom:20px"><button data-act="l-type" data-v="collections" aria-pressed="${L.type === "collections"}">Collections</button><button data-act="l-type" data-v="sales" aria-pressed="${L.type === "sales"}">Lead qualification and cross-sell</button></div>`;
  const lib = L.lib; if (!lib) return head + seg + `<div class="card"><div class="skel" style="width:50%"></div></div>`;
  const title = id => ((lib.skeleton && lib.skeleton.sections.find(s => s.id === id)) || { title: id }).title;
  const j = lib.job, running = j && j.state === "running";
  const picked = lib.agents.filter(a => a.bestPractice), withPrompt = lib.agents.filter(a => a.hasPrompt);
  const learn = `<div class="card stack"><div class="row between"><h2>Agents to learn from · ${picked.length} of ${withPrompt.length}</h2>
     ${running ? `<span class="row">${badge("info", "loader", `${esc(j.step || "Working")} · ${j.done}/${j.total}`)}<button class="btn outline s" data-act="l-stop">Stop</button></span>` : `<button class="btn s" data-act="l-learn" ${picked.length && aiOn() && can("edit") ? "" : "disabled"}>${icon("sparkles")}Learn from them</button>`}</div>
    <p class="muted sm" style="margin:0">Tick the agents that perform best. Learning reads only these, picks the best version of each section, and saves the rules. ${aiOn() ? "" : "Needs an AI model."}</p>
    ${j && j.state === "failed" ? alertBox("err", esc(j.error || "Failed.")) : ""}
    <div class="chips">${withPrompt.map(a => `<label class="switch" style="margin-right:12px"><input type="checkbox" data-act="l-best" data-id="${esc(a.id)}" ${a.bestPractice ? "checked" : ""} ${can("approve") ? "" : "disabled"}><span>${esc(a.name)}</span></label>`).join("") || `<span class="muted">No ${esc(L.type)} agents with a prompt yet.</span>`}</div></div>`;
  const best = lib.bestSections || [];
  const bestBox = `<div class="sec-title">Best sections · ${best.length}</div>${best.length ? `<div class="stack">${best.map(b => `<article class="prop"><div class="prop-head"><span class="row"><b>${esc(title(b.section))}</b> <span class="muted sm">from ${esc(b.agent)} v${esc(b.v)}</span></span>
     <span class="row">${b.status === "approved" ? badge("ok", "check", "Approved") : badge("warn", "", "Waiting for approval")}${b.status !== "approved" && can("approve") ? `<button class="btn s" data-act="l-approve" data-id="${esc(b.id)}">Approve</button>` : ""}</span></div>
     ${b.reason ? `<div class="prop-ev"><b>Why it won:</b> ${esc(b.reason)}${(b.alternatives || []).length ? ` <b>Compared with:</b> ${esc(b.alternatives.join(", "))}.` : ""}</div>` : ""}
     <details><summary class="sm">Read it</summary><div class="prop-text" style="margin-top:8px">${esc(b.text)}</div></details></article>`).join("")}</div>` : emptyState("book", "No best sections yet", "Tick your best agents above and click Learn from them.")}`;
  const q = L.q.toLowerCase(), entries = lib.entries.filter(m => !q || `${m.title} ${m.purpose} ${m.rules.map(r => r.text).join(" ")}`.toLowerCase().includes(q));
  const bySec = {}; entries.forEach(m => (bySec[m.section || "other"] = bySec[m.section || "other"] || []).push(m));
  const rules = `<div class="row between" style="margin-top:24px"><div class="sec-title" style="margin:0">Rules · ${lib.entries.length}</div><input type="text" data-in-l="q" value="${esc(L.q)}" placeholder="Search rules" style="max-width:260px"></div>
   ${entries.length ? Object.entries(bySec).map(([sec, list]) => `<div class="sec-title">${esc(title(sec))} · ${list.length}</div><div class="table-wrap"><table><tbody>${list.map(m => `<tr><td style="width:40%"><b>${esc(m.title)}</b><div class="muted sm">${esc(m.agents.join(", "))}</div></td><td><details><summary class="sm">${esc((m.rules[0] || {}).text || "").slice(0, 110)}…</summary><div class="prop-text" style="margin-top:6px">${esc(m.rules.map(r => r.text).join("\n\n"))}</div></details></td>
     <td style="width:140px;text-align:right">${m.status === "approved" ? badge("ok", "", "Approved") : `${badge("warn", "", m.status)} ${can("approve") && m.status === "draft" ? `<button class="btn outline xs" data-act="l-approve" data-id="${esc(m.id)}">Approve</button>` : ""}`}</td></tr>`).join("")}</tbody></table></div>`).join("")
   : `<div style="margin-top:12px">${emptyState("book", q ? "No rules match" : "No rules yet", q ? "Try other words." : "Rules appear after learning from your agents.")}</div>`}`;
  return head + seg + structureBox(L) + learn + bestBox + rules;
}

export function blocksView() {
  const c = baseCfg();
  const q = (L.bq || "").toLowerCase(), list = BLOCKS.filter(b => !q || `${b.t} ${b.id} ${b.sec}`.toLowerCase().includes(q));
  const secT = id => ((typeof SECTIONS !== "undefined" && SECTIONS.find(s => s.id === id)) || { t: id }).t;
  const txt = b => { try { return String(b.text(c)); } catch (_) { return ""; } };
  return pageHeader({ title: "Built-in blocks", desc: "The builder's standard text for collections agents, in layers. Locked layers carry the platform and compliance rules every agent keeps." }) +
   `<div class="table-wrap" style="margin-bottom:24px"><table><thead><tr><th>Layer</th><th>Name</th><th>Who can change it</th><th>What it holds</th></tr></thead><tbody>${LAYERS.map(l => `<tr><td class="mono">${esc(l.id)}</td><td><b>${esc(l.name)}</b></td><td>${esc(l.edit)}</td><td class="muted">${esc(l.d)}</td></tr>`).join("")}</tbody></table></div>
   <div class="row between" style="margin-bottom:12px"><h2>Blocks · ${BLOCKS.length}</h2><input type="text" data-in-l="bq" value="${esc(L.bq || "")}" placeholder="Search blocks" style="max-width:260px"></div>
   <div class="table-wrap"><table><thead><tr><th>Block</th><th>Section</th><th>Layer</th><th>Text (sample client)</th></tr></thead><tbody>${list.map(b => `<tr><td><b>${esc(b.t)}</b><div class="muted sm mono">${esc(b.id)}</div></td><td>${esc(secT(b.sec))}</td><td class="mono">${esc(b.layer)} ${b.edit === "locked" ? badge("", "shield", "Locked") : ""}</td>
     <td><details><summary class="sm">${esc(txt(b).slice(0, 90))}…</summary><div class="prop-text" style="margin-top:6px">${esc(txt(b))}</div></details></td></tr>`).join("")}</tbody></table></div>`;
}

export function howView() {
  const step = (n, t, d) => `<li class="card" style="list-style:none"><div class="row"><span class="logo-tile" style="width:24px;height:24px;font:12px var(--f-mono)">${n}</span><b>${t}</b></div><p class="muted" style="margin:8px 0 0">${d}</p></li>`;
  return pageHeader({ title: "How it works", desc: "Two jobs: create an agent for a client, or improve one that is running. Each is one path with one main button per step." }) +
   `<div class="grid2"><div><h2 style="margin-bottom:12px">Create an agent</h2><ol class="stack" style="padding:0;margin:0">
     ${step(1, "Client", "Who the agent calls for and what it must achieve: collections, or lead qualification and cross-sell; bucket, tone, languages.")}
     ${step(2, "Source", "Copy an agent that already works, or start from scratch with a few standard questions. Proven sections from the library are offered by themselves.")}
     ${step(3, "Resources", "Documents and call transcripts. Personal details in transcripts are masked before AI reads them.")}
     ${step(4, "Knowledge base and tools", "Facts the agent may state, and the tools it uses on a call: knowledge base query, end call, voicemail, transfer, disposition.")}
     ${step(5, "Review", "Yes or no on each part, with where it came from. Compliance parts are answered one by one. Save makes a draft.")}</ol></div>
    <div><h2 style="margin-bottom:12px">Improve an agent</h2><ol class="stack" style="padding:0;margin:0">
     ${step(1, "Calls", "Open a call, flag the lines that went wrong, or have AI review the whole call.")}
     ${step(2, "Fixes", "Feedback notes, call findings and transcript mistakes land here, placed in a section. Fix up to 12 in one new version.")}
     ${step(3, "Approve", "Send for approval. An approver approves or rejects with a reason.")}
     ${step(4, "Live", "Preview the push, then push to Sarvam. Only the changed passages are sent. Roll back from History if needed.")}</ol></div></div>
   <div class="card" style="margin-top:24px"><h2>Where AI is used</h2><p class="muted" style="margin:6px 0 0">Only to tailor sections to a client, write a first draft from scratch, read transcripts and documents, place and diagnose feedback, review calls, and draft fixes. Everything else is plain rules, and every step works with AI off.</p></div>
   <div class="card"><h2>Compliance</h2><p class="muted" style="margin:6px 0 0">Collections agents follow the RBI Fair Practices Code: no threats or coercion, calls only between 8am and 7pm, no talk of the debt with anyone but the customer, and the agent always says who it is and which lender it calls for. Proposals with coercive wording are flagged for a check.</p></div>`;
}

export function referenceInput(el) {
  const k = el.dataset.inL; if (!k) return false;
  L[k] = el.value; render(); return true;
}
export const referenceAct = {
  ...structureAct(L, async () => { await loadLibrary(); }),
  "l-type": el => { L.type = el.dataset.v; run(null, loadLibrary); },
  "l-best": el => run(null, async () => { await api("PATCH", `/agents/${encodeURIComponent(el.dataset.id)}`, { bestPractice: el.checked }); await loadLibrary(); }),
  "l-approve": el => run(el, async () => { await api("POST", `/modules/${encodeURIComponent(el.dataset.id)}/approve`, {}); await loadLibrary(); toast("Approved."); }),
  "l-learn": el => run(el, async () => { L.lib.job = await api("POST", `/library/${L.type}/extract/start`, {}); pollJob(); }),
  "l-stop": el => run(el, async () => { L.lib.job = await api("POST", `/library/${L.type}/extract/stop`, {}); pollJob(); }),
};
