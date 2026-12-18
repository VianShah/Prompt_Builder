// Improve an agent: one page per agent with Fixes, Prompt and History, and the version stepper
// Draft -> Waiting for approval -> Approved -> Live. AI is used only to place feedback, read a
// call transcript into mistakes, and draft the fixes; with AI off, feedback is placed by keyword
// rules and the prompt is edited by hand.
import { esc, api, icon, badge, pageHeader, emptyState, alertBox, toast, fmtDate } from "./ui.js";
import { S, render, run, aiOn } from "./app.js";
import { callsTab, callsAct, callsInput } from "./calls.js";

export const A = { id: null, p: null, fb: null, tab: "fixes", sel: new Set(), input: "note", mistakes: null, edit: null, sv: null };
const q = () => new URLSearchParams(location.hash.split("?")[1] || "");
const latest = () => A.p && A.p.versions[A.p.versions.length - 1];
const secTitle = (v, id) => (v.titles && v.titles[id]) || id;
const can = act => ({ edit: ["editor", "approver", "admin"], approve: ["approver", "admin"] }[act] || []).includes((S.me || {}).role);

export async function loadAgentPage() {
  const id = q().get("prompt"); A.tab = q().get("tab") || A.tab;
  if (id !== A.id) Object.assign(A, { id, p: null, fb: null, sel: new Set(), mistakes: null, edit: null, sv: null });
  const [p, f] = await Promise.all([api("GET", `/prompts/${encodeURIComponent(id)}`), api("GET", `/prompts/${encodeURIComponent(id)}/feedback`)]);
  A.p = p; A.fb = f.items;
  const v = latest(); A.sv = v ? await api("GET", `/versions/${v.id}/sarvam-text`).catch(() => null) : null;
}
const reload = async () => { await loadAgentPage(); render(); };

// ---------- Version stepper ----------
const STAGES = [["draft", "Draft"], ["pending", "Waiting for approval"], ["approved", "Approved"], ["live", "Live"]];
function stepper(v) {
  const st = v.status === "rejected" ? "draft" : v.status, at = STAGES.findIndex(s => s[0] === st);
  const action = {
    draft: can("edit") ? `<button class="btn" data-act="a-submit">Send for approval</button>` : "",
    pending: can("approve") ? `<button class="btn outline" data-act="a-reject">Reject</button><button class="btn" data-act="a-approve">Approve</button>` : `<span class="muted">An approver reviews it next.</span>`,
    approved: `<a class="btn" href="/#improve?prompt=${encodeURIComponent(A.id)}">${icon("external")}Push to Sarvam and go live</a>`,
    live: "",
  }[st] || "";
  return `<div class="card" style="margin-bottom:24px"><div class="row between"><ol class="steps" style="margin:0">${STAGES.map((s, i) => `<li class="${i < at ? "done" : i === at ? "on" : ""}">${s[1]}</li>`).join("")}</ol><div class="actions">${action}</div></div>
   <p class="muted sm" style="margin:12px 0 0">v${esc(v.v)}${v.status === "rejected" ? ` was rejected: ${esc(((v.history || []).slice(-1)[0] || {}).note || "")}` : ""}${v.note ? ` · ${esc(v.note)}` : ""}</p></div>`;
}

// ---------- Fixes ----------
function fixCard(it) {
  const m = it.map || {}, v = latest(), on = A.sel.has(it.id), ready = it.status === "mapped";
  return `<article class="prop ${on ? "yes" : ""}"><div class="prop-head"><span class="row">${ready ? `<input type="checkbox" data-act="a-sel" data-id="${it.id}" ${on ? "checked" : ""} aria-label="Fix this">` : ""}
     ${m.section ? badge("", "tag", secTitle(v, m.section)) : ""}${m.severity === "high" ? badge("err", "alert", "High") : ""}${m.scope === "shared" ? badge("info", "", "Every agent") : ""}${badge("", "file", it.source || "Note")}</span>
     <span class="row">${it.status === "applied" ? badge("ok", "check", `Fixed in v${it.appliedIn}`) : it.status === "dismissed" ? badge("", "x", "Dismissed") : it.status === "new" ? badge("warn", "", "Not placed yet") : ""}</span></div>
    <div>${esc(it.text)}</div>
    ${m.diagnosis ? `<div class="prop-ev"><b>Why:</b> ${esc(m.diagnosis)}</div>` : ""}${m.fix ? `<div class="prop-ev"><b>Suggested fix:</b> ${esc(m.fix)}</div>` : ""}
    ${(m.quotes || []).length ? `<div class="prop-ev">“${esc(m.quotes[0].text)}”</div>` : ""}
    ${it.status !== "applied" ? `<div class="prop-acts">${ready && v.order.length ? `<label class="field" style="flex-direction:row;align-items:center;gap:6px"><span class="muted sm">Section</span><select data-act-sel="a-sec" data-id="${it.id}" style="height:32px;width:auto">${v.order.map(s => `<option value="${esc(s)}" ${s === m.section ? "selected" : ""}>${esc(secTitle(v, s))}</option>`).join("")}</select></label>` : ""}
     ${it.status === "dismissed" ? `<button class="btn ghost s" data-act="a-status" data-id="${it.id}" data-s="mapped">Restore</button>` : `<button class="btn ghost s" data-act="a-status" data-id="${it.id}" data-s="dismissed">Dismiss</button>`}<button class="btn ghost s" data-act="a-del" data-id="${it.id}">${icon("x")}Delete</button></div>` : ""}</article>`;
}
function addInput() {
  const seg = `<div class="seg" role="group"><button data-act="a-input" data-v="note" aria-pressed="${A.input === "note"}">Feedback notes</button><button data-act="a-input" data-v="transcript" aria-pressed="${A.input === "transcript"}">Call transcript</button></div>`;
  if (A.input === "note") return `<div class="card stack">${seg}<label class="field"><span>What went wrong?</span><small>One problem per line. Each becomes a fix to review.</small><textarea id="a-note" rows="4" placeholder="e.g. Agent repeated the EMI amount three times."></textarea></label>
    <div class="row"><button class="btn" data-act="a-add-note">${icon("plus")}Add</button><span class="muted sm">${aiOn() ? "AI finds the section each one belongs to." : "Placed in a section by keyword rules (no AI). Change the section if it is wrong."}</span></div></div>`;
  const ms = A.mistakes;
  return `<div class="card stack">${seg}${!aiOn() ? alertBox("warn", "Reading a call transcript needs an AI model. Type what went wrong as feedback notes instead.") : `
    <label class="field"><span>Call transcript</span><small>Paste the whole call, or choose a text file.</small><textarea id="a-tr" rows="6" placeholder="Agent: … / Customer: …"></textarea></label>
    <div class="row"><label class="btn outline s" style="cursor:pointer">${icon("upload")}Choose file<input type="file" accept=".txt,.md,.json,text/*" data-act-file="a-tr-file" hidden></label><button class="btn" data-act="a-analyze">Find the mistakes</button></div>
    ${ms ? `${ms.summary ? `<p class="muted" style="margin:0">${esc(ms.summary)}</p>` : ""}${ms.mistakes.length ? ms.mistakes.map((m, i) => `<label class="prop" style="display:block"><span class="row"><input type="checkbox" data-mi="${i}" checked> <b>${esc(m.what)}</b> ${badge(m.severity === "high" ? "err" : "", "", m.severity)}</span>
      ${m.moment ? `<div class="prop-ev">Agent said: “${esc(m.moment)}”</div>` : ""}${m.fix ? `<div class="prop-ev"><b>Suggested fix:</b> ${esc(m.fix)}</div>` : ""}</label>`).join("") + `<button class="btn" data-act="a-add-mistakes">Add the ticked mistakes</button>` : alertBox("ok", "No mistakes found in this call.")}` : ""}`}</div>`;
}
function fixesTab() {
  const fb = A.fb || [], open = fb.filter(f => f.status === "mapped"), fresh = fb.filter(f => f.status === "new"), done = fb.filter(f => f.status === "applied"), off = fb.filter(f => f.status === "dismissed");
  const n = A.sel.size, group = (t, l) => l.length ? `<div class="sec-title">${t} · ${l.length}</div><div class="stack">${l.slice().reverse().map(fixCard).join("")}</div>` : "";
  return `${addInput()}
   ${fresh.length ? alertBox("info", `${fresh.length} note${fresh.length > 1 ? "s are" : " is"} not placed in a section yet. <button class="btn outline xs" data-act="a-map">Place them</button>`) : ""}
   ${!fb.length ? `<div style="margin-top:24px">${emptyState("wrench", "Nothing to fix yet", "Add feedback notes or a call transcript above.")}</div>` : ""}
   ${group("To fix", open)}${group("Not placed", fresh)}${group("Fixed", done)}${group("Dismissed", off)}
   ${open.length ? `<div class="sticky-bar"><span><b>${n}</b> of ${open.length} ticked${n > 12 ? " · at most 12 per version" : ""}</span><span class="row"><button class="btn outline" data-act="a-sel-all">${n === open.length ? "Untick all" : "Tick all"}</button>
     <button class="btn" data-act="a-fix" ${n && n <= 12 && aiOn() && can("edit") ? "" : "disabled"}>${icon("sparkles")}Fix ${n || ""} in one new version</button></span></div>
     ${!aiOn() ? `<p class="muted sm">Drafting fixes needs an AI model. Make the change by hand on the Prompt tab.</p>` : ""}` : ""}`;
}

// ---------- Prompt ----------
const fullText = v => (A.sv && A.sv.text) || v.order.map(s => `## ${secTitle(v, s)}\n\n${v.sections[s] || ""}`).join("\n\n");
function promptTab() {
  const v = latest();
  if (A.edit != null) return `<div class="card stack"><div class="row between"><h2>Edit v${esc(v.v)}</h2><span class="muted sm mono">${A.edit.length.toLocaleString("en-IN")} characters</span></div>
    ${A.sv && A.sv.greeting != null ? `<label class="field"><span>Greeting (first line spoken)</span><textarea data-in-a="greet" rows="2">${esc(A.greet ?? A.sv.greeting)}</textarea></label>` : ""}
    <textarea class="mono" data-in-a="edit" rows="28" style="font-size:13px">${esc(A.edit)}</textarea>
    <div class="row"><button class="btn" data-act="a-save-edit">Save as a new draft version</button><button class="btn ghost" data-act="a-cancel-edit">Cancel</button></div></div>`;
  return `<div class="row between" style="margin-bottom:12px"><span class="muted">v${esc(v.v)} · ${(v.chars || 0).toLocaleString("en-IN")} characters</span>${can("edit") ? `<button class="btn outline s" data-act="a-edit">${icon("pencil")}Edit</button>` : ""}</div>
   ${A.sv && A.sv.greeting ? `<div class="sec-title">Greeting</div><div class="prop-text">${esc(A.sv.greeting)}</div>` : ""}
   ${v.order.map(s => `<div class="sec-title">${esc(secTitle(v, s))}</div><div class="prop-text" style="max-height:none">${esc(v.sections[s] || "")}</div>`).join("")}`;
}

// ---------- History ----------
function historyTab() {
  const vs = A.p.versions.slice().reverse(), tone = { live: "ok", pending: "info", approved: "info", rejected: "err" };
  return `<div class="table-wrap"><table><thead><tr><th>Version</th><th>Status</th><th>What changed</th><th>By</th><th>Date</th></tr></thead><tbody>${vs.map(v => `<tr><td class="mono">v${esc(v.v)}</td><td>${badge(tone[v.status] || "", "", v.status)}</td><td>${esc(v.note || "")}</td><td class="muted">${esc(String(v.by || "").split("@")[0])}</td><td class="muted">${fmtDate(v.createdAt)}</td></tr>`).join("")}</tbody></table></div>
   <p class="muted sm" style="margin-top:12px">Roll back, compare versions or test a version in the <a href="/#improve?prompt=${encodeURIComponent(A.id)}">classic view</a>.</p>`;
}

export function agentView() {
  if (!A.p) return pageHeader({ title: "Loading…", back: ["#/improve", "All agents to improve"] }) + `<div class="card"><div class="skel" style="width:40%"></div></div>`;
  const v = latest(), p = A.p.prompt, tabs = [["calls", "Calls"], ["fixes", "Fixes"], ["prompt", "Prompt"], ["history", "History"]];
  const openN = (A.fb || []).filter(f => f.status === "mapped" || f.status === "new").length;
  return pageHeader({ title: p.name, back: ["#/improve", "All agents to improve"], desc: A.p.agent ? `Sarvam agent: ${esc(A.p.agent.name)}` : "Not linked to a Sarvam agent yet.",
  }) +
   (v ? stepper(v) : alertBox("warn", "This agent has no versions yet.")) +
   `<div class="seg" role="tablist" style="margin-bottom:20px">${tabs.map(([id, t]) => `<button role="tab" data-act="a-tab" data-v="${id}" aria-pressed="${A.tab === id}" aria-selected="${A.tab === id}">${t}${id === "fixes" && openN ? ` · ${openN}` : ""}</button>`).join("")}</div>` +
   (v ? { calls: callsTab, fixes: fixesTab, prompt: promptTab, history: historyTab }[A.tab]() : "");
}

// ---------- Actions ----------
const vid = () => latest().id;
export function agentInput(el, e) {
  if (callsInput(el, e)) return true;
  if (el.dataset.inA === "edit") { A.edit = el.value; return true; }
  if (el.dataset.inA === "greet") { A.greet = el.value; return true; }
  if (el.dataset.actSel === "a-sec" && e.type === "change") { run(el, async () => { await api("PATCH", `/feedback/${el.dataset.id}`, { section: el.value }); await loadAgentPage(); }); return true; }
  if (el.dataset.actFile === "a-tr-file" && e.type === "change") { const f = el.files[0]; if (f) f.text().then(t => { document.getElementById("a-tr").value = t.slice(0, 200000); }); return true; }
  return false;
}
export const agentAct = {
  ...callsAct,
  "a-tab": el => { A.tab = el.dataset.v; A.edit = null; render(); },
  "a-input": el => { A.input = el.dataset.v; render(); },
  "a-sel": el => { el.checked ? A.sel.add(el.dataset.id) : A.sel.delete(el.dataset.id); render(); },
  "a-sel-all": () => { const open = A.fb.filter(f => f.status === "mapped"); A.sel = A.sel.size === open.length ? new Set() : new Set(open.slice(0, 12).map(f => f.id)); render(); },
  "a-add-note": el => { const raw = document.getElementById("a-note").value.trim(); if (raw.length < 5) return toast("Write what went wrong first.");
    run(el, async () => { const r = await api("POST", `/prompts/${A.id}/feedback`, { items: raw.split(/\n+/).map(x => x.replace(/^\s*([-*•]|\d+[.)])\s*/, "").trim()).filter(x => x.length > 3), source: "Manual" }); await api("POST", `/prompts/${A.id}/feedback/map`); await loadAgentPage(); toast(`${r.added} added and placed. Check the sections.`); }); },
  "a-map": el => run(el, async () => { await api("POST", `/prompts/${A.id}/feedback/map`); await loadAgentPage(); }),
  "a-analyze": el => { const transcript = document.getElementById("a-tr").value.trim(); if (transcript.length < 80) return toast("Paste the whole call first.");
    run(el, async () => { el.textContent = "Reading the call…"; A.mistakes = await api("POST", `/prompts/${A.id}/transcript/analyze`, { transcript }); }); },
  "a-add-mistakes": el => { const ms = A.mistakes, ticked = [...document.querySelectorAll("[data-mi]")].filter(x => x.checked).map(x => ms.mistakes[Number(x.dataset.mi)]);
    if (!ticked.length) return toast("Tick at least one mistake.");
    run(el, async () => { await api("POST", `/prompts/${A.id}/transcript/add`, { mistakes: ticked, label: "Uploaded call", versionV: ms.versionV, provider: ms.provider }); A.mistakes = null; await loadAgentPage(); toast(`${ticked.length} added to To fix.`); }); },
  "a-status": el => run(el, async () => { await api("PATCH", `/feedback/${el.dataset.id}`, { status: el.dataset.s }); A.sel.delete(el.dataset.id); await loadAgentPage(); }),
  "a-del": el => { if (!confirm("Delete this feedback for good?")) return; run(el, async () => { await api("DELETE", `/feedback/${el.dataset.id}`); A.sel.delete(el.dataset.id); await loadAgentPage(); }); },
  "a-fix": el => run(el, async () => { el.textContent = "Drafting the fixes (a minute or two)…";
    const r = await api("POST", `/prompts/${A.id}/feedback/apply-batch`, { ids: [...A.sel] }); A.sel = new Set(); await loadAgentPage();
    toast(`v${r.v} drafted with ${r.applied} fix${r.applied > 1 ? "es" : ""}${r.failed.length ? `; ${r.failed.length} could not be drafted` : ""}. Review it on the Prompt tab.`); }),
  "a-edit": () => { A.edit = fullText(latest()); A.greet = null; render(); },
  "a-cancel-edit": () => { A.edit = null; render(); },
  "a-save-edit": el => run(el, async () => { const body = { text: A.edit }; if (A.greet != null) body.greeting = A.greet;
    const r = await api("POST", `/prompts/${A.id}/edit`, body); A.edit = null; await loadAgentPage(); toast(`Saved as v${r.v}.`); }),
  "a-submit": el => run(el, async () => { await api("POST", `/versions/${vid()}/submit`, {}); await loadAgentPage(); toast("Sent for approval."); }),
  "a-approve": el => run(el, async () => { await api("POST", `/versions/${vid()}/approve`, {}); await loadAgentPage(); toast("Approved. Push it to Sarvam to go live."); }),
  "a-reject": el => { const note = prompt("Why is it rejected? The author sees this."); if (!note || !note.trim()) return; run(el, async () => { await api("POST", `/versions/${vid()}/reject`, { note }); await loadAgentPage(); }); },
};
export { reload as reloadAgent };
