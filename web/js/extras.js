// Five screens brought over from the classic UI: Approvals (every version waiting, across agents),
// Compare two agents (line diff, plus an AI summary when a model is set), backup and restore,
// spreading a shared fix to other agents, and lost fixes / rebuild on the newest Sarvam version.
import { esc, api, icon, badge, pageHeader, emptyState, alertBox, toast, fmtDate } from "./ui.js";
import { S, render, run, aiOn } from "./app.js";
import { diffLines } from "./versions.js";

const enc = encodeURIComponent;
const can = act => ({ edit: ["editor", "approver", "admin"], approve: ["approver", "admin"] }[act] || []).includes((S.me || {}).role);
const E = { appr: null, cmp: { a: "", b: "", data: {}, ai: null }, sp: {}, lost: null, lostFor: null };

// ---------- 1. Approvals ----------
export async function loadApprovals() { E.appr = null; E.appr = (await api("GET", "/approvals")).items; }
export function approvalsView() {
  const head = pageHeader({ title: "Approvals", desc: "Every version waiting for approval, and approved versions not yet live. Newest first." });
  if (!E.appr) return head + `<div class="card"><div class="skel" style="width:40%"></div></div>`;
  const list = E.appr.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!list.length) return head + emptyState("check", "Nothing waiting", "Versions sent for approval show up here.");
  return head + `<div class="table-wrap"><table><thead><tr><th>Agent</th><th>Version</th><th>Status</th><th>What changed</th><th>By</th><th>Date</th><th></th></tr></thead><tbody>${list.map(v => `<tr>
    <td><a class="row-link" href="#/agent?prompt=${enc(v.promptId)}&tab=history">${esc(v.promptName || "Agent")}</a></td><td class="mono">v${esc(v.v)}</td>
    <td>${v.status === "pending" ? badge("info", "", "Waiting for approval") : badge("ok", "check", "Approved, not live")}</td><td>${esc(v.note || "")}</td><td class="muted">${esc(String(v.by || "").split("@")[0])}</td><td class="muted">${fmtDate(v.createdAt)}</td>
    <td style="text-align:right;white-space:nowrap">${v.status === "pending" && can("approve") ? `<button class="btn outline xs" data-act="ap-reject" data-id="${v.id}">Reject</button> <button class="btn xs" data-act="ap-approve" data-id="${v.id}">Approve</button>` : `<a class="btn outline xs" href="#/agent?prompt=${enc(v.promptId)}">Open</a>`}</td></tr>`).join("")}</tbody></table></div>`;
}

// ---------- 2. Compare two agents ----------
async function promptText(id) {
  if (E.cmp.data[id]) return E.cmp.data[id];
  const p = await api("GET", `/prompts/${enc(id)}`), vs = p.versions, v = vs.find(x => x.status === "live") || vs[vs.length - 1];
  const sv = v ? await api("GET", `/versions/${v.id}/sarvam-text`).catch(() => null) : null;
  const text = (sv && sv.text) || (v ? v.order.map(s => `## ${(v.titles && v.titles[s]) || s}\n${v.sections[s] || ""}`).join("\n\n") : "");
  return (E.cmp.data[id] = { name: p.prompt.name, client: (p.prompt.info || {}).client || ((p.prompt.cfg || {}).client || {}).name || "", greeting: (sv && sv.greeting) || "", languages: ((p.prompt.info || {}).languages || []).join(", "), text, v: v && v.v });
}
export function compareView() {
  const prompts = S.prompts || [], c = E.cmp;
  const sel = k => `<select data-in-x="cmp.${k}" style="max-width:320px"><option value="">Choose an agent</option>${prompts.map(p => `<option value="${esc(p.id)}" ${c[k] === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>`;
  const A = c.data[c.a], B = c.data[c.b];
  let body = "";
  if (c.a && c.b && A && B) {
    const d = diffLines(A.text, B.text), n = d ? d.filter(x => x[0] !== " ").length : 0;
    const ai = c.ai ? (c.ai.error ? alertBox("err", esc(c.ai.error)) : `<div class="card stack"><b>${esc(c.ai.headline)}</b>${c.ai.same ? `<p class="muted" style="margin:0">${esc(c.ai.same)}</p>` : ""}
      <div class="table-wrap"><table><thead><tr><th>Area</th><th>${esc(A.name)}</th><th>${esc(B.name)}</th><th>Risk</th></tr></thead><tbody>${c.ai.differences.map(x => `<tr><td><b>${esc(x.area)}</b></td><td>${esc(x.a)}</td><td>${esc(x.b)}</td><td>${badge(x.risk === "high" ? "err" : x.risk === "medium" ? "warn" : "", "", x.risk)}</td></tr>`).join("")}</tbody></table></div></div>`) : "";
    body = `<div class="row" style="margin:16px 0"><button class="btn outline s" data-act="cx-ai" ${aiOn() ? "" : "disabled title='Needs an AI model'"}>${icon("sparkles")}Summarise the differences</button><span class="muted sm">${A.name} v${esc(A.v)} · ${A.text.length.toLocaleString("en-IN")} characters, ${B.name} v${esc(B.v)} · ${B.text.length.toLocaleString("en-IN")} characters</span></div>${ai}
     <div class="card" style="margin-top:16px"><p class="muted sm" style="margin:0 0 8px">${d ? `${n} lines differ. Red is only in ${esc(A.name)}, green only in ${esc(B.name)}.` : "Too long to compare line by line."}</p>
     ${d ? `<div class="prop-text mono" style="max-height:640px;font-size:12.5px">${d.map(([t, l]) => t === " " ? `<div class="muted">${esc(l) || "&nbsp;"}</div>` : `<div style="background:${t === "+" ? "var(--ok-soft);color:var(--ok-ink)" : "var(--err-soft);color:var(--err-ink)"}">${t} ${esc(l) || "&nbsp;"}</div>`).join("")}</div>` : ""}</div>`;
  } else if (c.a && c.b) body = `<div class="card" style="margin-top:16px"><div class="skel" style="width:40%"></div></div>`;
  return pageHeader({ title: "Compare agents", desc: "Two agents' prompts side by side: every line that differs, and an optional AI summary of what that means." }) +
    `<div class="row">${sel("a")}<span class="muted">with</span>${sel("b")}</div>${body}`;
}

// ---------- 3. Backup and restore ----------
export function backupPanel() {
  return `<div class="card stack" style="margin-top:24px"><h2>Backup</h2><p class="muted" style="margin:0">Download every agent's newest prompt as one file. If the server loses its data (for example after a restart wipes its file storage), restore from that file. Restored prompts come back as drafts, to be approved again.</p>
   <div class="row"><button class="btn outline s" data-act="bk-down">${icon("upload")}Download backup</button>${can("edit") ? `<label class="btn outline s" style="cursor:pointer">${icon("file")}Restore from a file<input type="file" accept=".json,application/json" data-bk="1" hidden></label>` : ""}</div>
   ${E.bk ? alertBox(E.bk.failed ? "warn" : "ok", esc(E.bk.msg)) : ""}</div>`;
}
async function download() {
  const prompts = (await api("GET", "/prompts")).prompts, out = [];
  for (const p of prompts) {
    const full = await api("GET", `/prompts/${enc(p.id)}`), v = full.versions[full.versions.length - 1]; if (!v) continue;
    const sv = await api("GET", `/versions/${v.id}/sarvam-text`).catch(() => null);
    out.push({ id: p.id, name: p.name, agentId: p.agentId, agentType: p.agentType, info: full.prompt.info || {}, v: v.v, status: v.status, greeting: (sv && sv.greeting) || v.greeting || "",
      text: (sv && sv.text) || v.order.map(s => `## ${(v.titles && v.titles[s]) || s}\n\n${v.sections[s] || ""}`).join("\n\n"), savedAt: new Date().toISOString() });
  }
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify({ kind: "prompt-builder-backup", prompts: out }, null, 1)], { type: "application/json" }));
  a.download = `prompt-builder-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(a.href);
  E.bk = { msg: `Backup of ${out.length} agent${out.length === 1 ? "" : "s"} downloaded.` };
}
async function restore(file) {
  let data; try { data = JSON.parse(await file.text()); } catch (_) { throw new Error("That file is not a Prompt Builder backup."); }
  const list = Array.isArray(data) ? data : data.prompts; if (!Array.isArray(list)) throw new Error("That file is not a Prompt Builder backup.");
  let ok = 0, skip = 0, failed = 0;
  for (const b of list) { try { await api("POST", "/prompts/restore", b); ok++; } catch (e) { if (e.status === 409) skip++; else failed++; } }
  E.bk = { failed, msg: `${ok} restored, ${skip} already on the server${failed ? `, ${failed} failed` : ""}.` };
}

// ---------- 4. Spread a shared fix ----------
export function spreadPanel(it) {
  const s = E.sp[it.id];
  if (!s) return `<button class="btn outline s" data-act="sp-open" data-id="${it.id}">Send to other agents</button>`;
  if (!s.data) return `<div class="skel" style="width:30%"></div>`;
  const j = s.job || s.data.job, running = j && j.state === "running";
  return `<div class="card stack" style="margin-top:8px"><b>Send this fix to other agents</b><p class="muted sm" style="margin:0">Saved in the library as ${esc(s.data.module.moduleId)} v${esc(s.data.module.v)}. Each chosen agent gets a draft with the fix worked into its own wording (AI), to review and approve as usual.</p>
   ${s.data.agents.map(a => `<label class="switch"><input type="checkbox" data-sp="${it.id}" value="${esc(a.id)}" ${a.done ? "disabled" : ""} ${(s.pick || []).includes(a.id) ? "checked" : ""}><span>${esc(a.name)} ${a.usesRule ? badge("info", "", "uses this rule") : ""}${a.sameWording ? badge("info", "", "same wording") : ""}${a.done ? badge(a.done.result === "draft" ? "ok" : a.done.result === "failed" ? "err" : "", "", a.done.result === "draft" ? `draft v${a.done.v}` : a.done.result) : ""}</span></label>`).join("") || `<span class="muted">No other agents of this kind.</span>`}
   ${running ? alertBox("info", `${icon("loader", "spin")} ${j.done} of ${j.total} done…`) : j && j.state === "done" ? alertBox("ok", `Done: ${j.results.map(r => `${esc(r.name || r.id)}: ${r.result === "draft" ? `draft v${r.v}` : esc(r.result)}${r.error ? ` (${esc(r.error)})` : ""}`).join("; ")}.`) : ""}
   <div class="row"><button class="btn s" data-act="sp-go" data-id="${it.id}" ${can("approve") && aiOn() && !running ? "" : "disabled"}>Send to ${(s.pick || []).length} agent${(s.pick || []).length === 1 ? "" : "s"}</button><button class="btn ghost s" data-act="sp-close" data-id="${it.id}">Close</button></div>
   ${!can("approve") ? `<p class="muted sm" style="margin:0">Only approvers choose which agents get a fix.</p>` : ""}</div>`;
}
function pollSpread(id) {
  setTimeout(async () => { const s = E.sp[id]; if (!s) return; s.job = await api("GET", `/feedback/${enc(id)}/spread/status`).catch(() => s.job);
    if (s.job && s.job.state === "running") pollSpread(id); else s.data = await api("GET", `/feedback/${enc(id)}/spread`).catch(() => s.data); render(); }, 2500);
}

// ---------- 5. Lost fixes and rebuild ----------
export function lostBox(A) {
  if (E.lostFor !== A.id) { E.lostFor = A.id; E.lost = null; if (A.p.agent) api("GET", `/prompts/${enc(A.id)}/lost-fixes`).then(r => { E.lost = r.items; render(); }).catch(() => { E.lost = []; }); }
  const open = (E.lost || []).filter(x => !x.restoredInDraft);
  if (!open.length) return "";
  return `<div class="alert warn" role="status" style="display:block"><b>${open.length} pushed fix${open.length > 1 ? "es were" : " was"} undone in Sarvam.</b> Someone committed a newer version in Sarvam that no longer has ${open.length > 1 ? "their" : "its"} lines.
   ${open.map(x => `<div class="row between" style="margin-top:8px"><span>v${esc(x.v)} (Sarvam v${x.sarvamVersion})${x.note ? `: ${esc(x.note)}` : ""} · ${x.missing} of ${x.added} lines missing</span>${can("edit") ? `<button class="btn outline xs" data-act="lf-restore" data-id="${x.versionId}">Restore in a new draft</button>` : ""}</div>
     ${x.sample.length ? `<details class="sm"><summary>Missing lines</summary><div class="prop-text">${esc(x.sample.join("\n"))}</div></details>` : ""}`).join("")}</div>`;
}
export const isStale = msg => /Rebuild it on|built on Sarvam v\d+, but Sarvam now has|committed v\d+ in Sarvam after/.test(String(msg || ""));
export const rebuildButton = () => can("edit") ? `<button class="btn s" data-act="rb-go">Rebuild on the newest Sarvam version</button>` : "";

// ---------- Inputs and actions ----------
export function extrasInput(el, e) {
  if (el.dataset.inX && el.dataset.inX.startsWith("cmp.")) { const k = el.dataset.inX.slice(4); E.cmp[k] = el.value; E.cmp.ai = null; render();
    if (E.cmp.a && E.cmp.b) Promise.all([promptText(E.cmp.a), promptText(E.cmp.b)]).then(render).catch(x => toast(x.message)); return true; }
  if (el.dataset.bk && e.type === "change") { const f = el.files[0]; if (f) run(null, async () => { await restore(f); S.prompts = null; }); return true; }
  if (el.dataset.sp && e.type === "change") { const s = E.sp[el.dataset.sp]; s.pick = [...document.querySelectorAll(`[data-sp="${el.dataset.sp}"]`)].filter(x => x.checked).map(x => x.value); render(); return true; }
  return false;
}
export const extrasAct = (A, reload) => ({
  "ap-approve": el => run(el, async () => { await api("POST", `/versions/${el.dataset.id}/approve`, {}); await loadApprovals(); toast("Approved."); }),
  "ap-reject": el => { const note = prompt("Why is it rejected? The author sees this."); if (!note || !note.trim()) return; run(el, async () => { await api("POST", `/versions/${el.dataset.id}/reject`, { note }); await loadApprovals(); }); },
  "cx-ai": el => run(el, async () => { el.textContent = "Summarising…"; try { E.cmp.ai = await api("POST", "/ai/compare", { a: E.cmp.data[E.cmp.a], b: E.cmp.data[E.cmp.b] }); } catch (e) { E.cmp.ai = { error: e.message }; } }),
  "bk-down": el => run(el, async () => { el.textContent = "Preparing…"; await download(); }),
  "sp-open": el => { const id = el.dataset.id; E.sp[id] = { pick: [] }; render(); api("GET", `/feedback/${enc(id)}/spread`).then(d => { E.sp[id].data = d; if (d.job && d.job.state === "running") pollSpread(id); render(); }).catch(e => { delete E.sp[id]; toast(e.message); render(); }); },
  "sp-close": el => { delete E.sp[el.dataset.id]; render(); },
  "sp-go": el => { const id = el.dataset.id, s = E.sp[id]; if (!s.pick.length) return toast("Tick at least one agent.");
    run(el, async () => { s.job = await api("POST", `/feedback/${enc(id)}/spread`, { agentIds: s.pick }); s.pick = []; pollSpread(id); }); },
  "lf-restore": el => run(el, async () => { const r = await api("POST", `/prompts/${enc(A.id)}/restore-fix`, { versionId: el.dataset.id }); E.lostFor = null; await reload(); toast(`Restored in v${r.v}. Send it for approval.`); }),
  "rb-go": el => run(el, async () => { const v = A.p.versions[A.p.versions.length - 1]; const r = await api("POST", `/versions/${v.id}/rebase`, {}); await reload();
    toast(`v${r.v} rebuilt on Sarvam v${r.newest} (${r.moved} change${r.moved === 1 ? "" : "s"} moved).${r.reapprove ? " It needs approval again." : ""}`); }),
});
