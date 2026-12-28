// Release and history for the agent page: push to UAT, push to Sarvam and go live (preview first),
// mark live by hand when the prompt isn't linked, roll back, compare two versions (plain-code line
// diff, no AI), and the optional Test tab (regression tests and the Sarvam text test).
import { esc, api, icon, badge, alertBox, toast, fmtDate } from "./ui.js";
import { S, render, run } from "./app.js";
import { A, loadAgentPage } from "./improve.js";
import { lostBox, isStale, rebuildButton } from "./extras.js";

const R = { check: null, checkFor: null, preview: null, allowDraft: false, cmp: null, tests: null, testRun: null, svRun: null };
const can = act => ({ edit: ["editor", "approver", "admin"], approve: ["approver", "admin"] }[act] || []).includes((S.me || {}).role);
const latest = () => A.p.versions[A.p.versions.length - 1];
const enc = encodeURIComponent;
export function resetRelease() { R.check = null; R.checkFor = null; R.preview = null; R.allowDraft = false; R.cmp = null; R.tests = null; R.testRun = null; R.svRun = null; }

// ---------- Sarvam check: lines Sarvam refuses, and the variables and tools the prompt needs ----------
const OPEN = ["draft", "pending", "approved", "rejected"];
function loadCheck(v) {
  const key = `${v.id}:${v.rev || 0}:${v.status}`;
  if (R.checkFor === key) return;
  R.checkFor = key; R.check = null;
  api("GET", `/versions/${v.id}/sarvam-check`).then(c => { if (R.checkFor === key) { R.check = c; render(); } }).catch(() => { });
}
const lineList = lines => `<div class="stack" style="gap:6px;max-height:280px;overflow:auto">${lines.map(l => `<div class="prop-text">${l.to ? `<s class="muted">${esc(l.text)}</s><div>${esc(l.to)}</div>` : esc(l.text)}</div>`).join("")}</div>`;
const removeButton = n => can("edit") ? `<button class="btn s" data-act="r-strip">Remove ${n === 1 ? "this line" : `these ${n} lines`}</button>` : "";
function checkBox(v) {
  if (!OPEN.includes(v.status)) return "";
  loadCheck(v);
  const c = R.check; if (!c) return "";
  const n = c.language.length, row = (name, note) => `<div class="row" style="align-items:baseline;gap:8px"><code class="mono sm">${esc(name)}</code><span class="muted sm">${esc(note)}</span></div>`;
  if (!n && !c.variables.length && !c.tools.length) return "";
  return `${n ? `${alertBox("err", `<b>Sarvam is likely to refuse this version.</b> ${n} line${n === 1 ? " tells" : "s tell"} the agent which language to use. Sarvam follows the caller's speech itself. Set the languages on the Settings tab instead.`)}${lineList(c.language)}
     <div class="row">${removeButton(n)}<span class="muted sm">${isDraft(v) ? "Saved in this draft." : "Saved as a new draft, which needs approval again."}</span></div>` : ""}
    ${c.variables.length || c.tools.length ? `<details><summary>What this prompt needs in Sarvam · ${c.variables.length} variable${c.variables.length === 1 ? "" : "s"}, ${c.tools.length} tool${c.tools.length === 1 ? "" : "s"}</summary><div class="stack" style="margin-top:8px;gap:6px">
      ${c.variables.length ? `<b class="sm">Variables</b>${c.variables.map(x => row(`{{${x.name}}}`, `${x.description} · ${x.system ? "filled by Sarvam" : x.afterCall ? "filled after the call" : "filled before the call, from your campaign file"}`)).join("")}<p class="muted sm" style="margin:0">Any that are missing are added to the agent when you push. Their default values stay empty.</p>` : ""}
      ${c.tools.length ? `<b class="sm">Tools</b>${c.tools.map(x => row(x.name, x.note)).join("")}` : ""}</div></details>` : ""}`;
}
const isDraft = v => ["draft", "rejected"].includes(v.status);
const refused = target => R.preview.code === "language_rules" ? `${(R.preview.lines || []).length ? lineList(R.preview.lines) : ""}<div class="row">${(R.preview.lines || []).length ? removeButton(R.preview.lines.length) : ""}${R.preview.fromSarvam ? "" : `<button class="btn ghost s" data-act="${target === "uat" ? "r-uat" : "r-push"}" data-dry="1" data-skip="1">Ask Sarvam anyway</button>`}</div>` : "";
const settingsList = p => (p.settings || []).length ? `<div class="stack" style="gap:4px;margin-top:8px"><b class="sm">Settings and variables sent with it</b>${p.settings.map(s => `<div class="muted sm">${esc(s)}</div>`).join("")}</div>` : "";

// ---------- Release box under the stepper ----------
const previewList = p => `<div class="stack" style="margin-top:8px">${(p.preview || []).slice(0, 20).map(e => `<div class="grid2" style="gap:8px"><div class="prop-text" style="background:var(--err-soft)">${esc(e.before || "(new)")}</div><div class="prop-text" style="background:var(--ok-soft)">${esc(e.after || "(removed)")}</div></div>`).join("")}${(p.preview || []).length > 20 ? `<p class="muted sm">and ${p.preview.length - 20} more</p>` : ""}</div>`;
export function releaseBox(v) {
  const ag = A.p.agent, out = [];
  // While a push error lists the lines, they are not listed twice.
  const chk = R.preview && R.preview.code === "language_rules" ? "" : checkBox(v); if (chk) out.push(chk);
  if (["draft", "pending", "approved", "rejected"].includes(v.status) && ag && ag.uatAgentId && can("edit"))
    out.push(`<div class="row between"><span>${v.uat ? `On UAT: ${esc(v.uat.name)} · Sarvam v${esc(v.uat.sarvamVersion)}` : "Try it on the UAT agent before it goes live."}</span><span class="row"><button class="btn outline s" data-act="r-uat" data-dry="1">Preview UAT push</button></span></div>
      ${R.preview && R.preview.target === "uat" ? `${R.preview.error ? alertBox("err", esc(R.preview.error)) + refused("uat") + (isStale(R.preview.error) ? rebuildButton() : "") : `${previewList(R.preview)}${settingsList(R.preview)}<div class="row" style="margin-top:8px"><button class="btn s" data-act="r-uat">Push to ${esc(R.preview.uatName || "UAT")}</button></div>`}` : ""}`);
  if (v.status === "approved" && can("approve")) {
    if (ag && ag.sarvamAppId) out.push(`<div class="row between"><span>Push this version to ${esc(ag.name)} in Sarvam. Only the changed passages are sent, then committed.</span><button class="btn outline s" data-act="r-push" data-dry="1">Preview the push</button></div>
      ${R.preview && R.preview.target === "live" ? (R.preview.error ? alertBox("err", esc(R.preview.error)) + refused("live") + (isStale(R.preview.error) ? `<div class="row">${rebuildButton()}<span class="muted sm">Moves only this version's own changes onto what Sarvam has now. Fixes pushed since are kept.</span></div>` : "") + (R.preview.code === "draft_dirty" ? `<label class="switch"><input type="checkbox" data-in-r="allowDraft" ${R.allowDraft ? "checked" : ""}><span>Also commit Sarvam's uncommitted draft edits</span></label>` : "")
        : `<p class="muted sm" style="margin:8px 0 0">${R.preview.edits ?? (R.preview.preview || []).length} change${(R.preview.preview || []).length === 1 ? "" : "s"}${R.preview.builtOn ? ` · built on Sarvam v${R.preview.builtOn}` : ""}</p>${previewList(R.preview)}${settingsList(R.preview)}<div class="row" style="margin-top:8px"><button class="btn" data-act="r-push">Push to Sarvam and go live</button></div>`) : ""}`);
    else out.push(`<div class="row between"><span>Not linked to a Sarvam agent. Paste the prompt into Sarvam, commit it, then enter the version number.</span><span class="row"><input type="text" id="r-sv" placeholder="Sarvam version" style="width:140px"><button class="btn s" data-act="r-golive">Mark live</button></span></div>`);
  }
  return lostBox(A) + (out.length ? `<div class="card stack" style="margin:-8px 0 24px">${out.join("")}</div>` : "");
}

// ---------- History, rollback, compare ----------
function textOf(v) { return (v.order || []).map(s => `## ${(v.titles && v.titles[s]) || s}\n${v.sections[s] || ""}`).join("\n\n"); }
export function diffLines(a, b) {
  const x = a.split("\n"), y = b.split("\n"), n = x.length, m = y.length;
  if (n * m > 4e6) return null;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n || j < m) { if (i < n && j < m && x[i] === y[j]) { out.push([" ", x[i]]); i++; j++; } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) out.push(["+", y[j++]]); else out.push(["-", x[i++]]); }
  return out;
}
function compareView() {
  const vs = A.p.versions, a = vs.find(v => v.id === R.cmp.a), b = vs.find(v => v.id === R.cmp.b);
  const sel = (k, cur) => `<select data-in-r="cmp.${k}" style="width:auto">${vs.map(v => `<option value="${v.id}" ${v.id === cur ? "selected" : ""}>v${esc(v.v)} · ${esc(v.status)}</option>`).join("")}</select>`;
  const d = a && b ? diffLines(textOf(a), textOf(b)) : null;
  const changed = d ? d.filter(x => x[0] !== " ").length : 0;
  return `<div class="card stack" style="margin-bottom:16px"><div class="row between"><span class="row">Compare ${sel("a", R.cmp.a)} with ${sel("b", R.cmp.b)}</span><button class="btn ghost s" data-act="r-cmp-close">${icon("x")}Close</button></div>
   ${!d ? alertBox("warn", "These versions are too long to compare here.") : !changed ? alertBox("ok", "No differences.") : `<p class="muted sm" style="margin:0">${changed} line${changed > 1 ? "s" : ""} differ. Red was removed, green was added.</p>
   <div class="prop-text mono" style="max-height:520px;font-size:12.5px">${d.map(([t, l], k) => t === " " ? ((d[k - 1] && d[k - 1][0] !== " ") || (d[k + 1] && d[k + 1][0] !== " ") ? `<div class="muted">${esc(l) || "&nbsp;"}</div>` : "") : `<div style="background:${t === "+" ? "var(--ok-soft);color:var(--ok-ink)" : "var(--err-soft);color:var(--err-ink)"}">${t} ${esc(l) || "&nbsp;"}</div>`).join("")}</div>`}</div>`;
}
export function historyTab() {
  const vs = A.p.versions.slice().reverse(), tone = { live: "ok", pending: "info", approved: "info", rejected: "err" };
  const canRoll = v => can("approve") && v.sarvamVersion && ["superseded", "rolled_back"].includes(v.status) && A.p.agent && A.p.agent.sarvamAppId;
  return (R.cmp ? compareView() : vs.length > 1 ? `<div style="margin-bottom:12px"><button class="btn outline s" data-act="r-cmp">Compare two versions</button></div>` : "") +
   `<div class="table-wrap"><table><thead><tr><th>Version</th><th>Status</th><th>What changed</th><th>Sarvam</th><th>Date</th><th></th></tr></thead><tbody>${vs.map(v => `<tr><td class="mono">v${esc(v.v)}</td><td>${badge(tone[v.status] || "", "", v.status)}</td><td>${esc(v.note || "")}</td><td class="mono">${v.sarvamVersion ? `v${esc(v.sarvamVersion)}` : ""}</td><td class="muted">${fmtDate(v.createdAt)}</td>
    <td style="text-align:right">${canRoll(v) ? `<button class="btn outline xs" data-act="r-roll" data-id="${v.id}">Roll back to this</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
}

// ---------- Test (optional) ----------
export function testTab() {
  if (!R.tests) { R.tests = []; api("GET", `/prompts/${enc(A.id)}/tests`).then(r => { R.tests = r.items; render(); }).catch(() => { }); }
  const v = latest(), ag = A.p.agent, tr = R.testRun, sv = R.svRun;
  return alertBox("info", "Optional. Tests are not part of the main path and never run by themselves.") +
   `<div class="card stack"><div class="row between"><h2>Regression tests · ${R.tests.length}</h2><span class="row"><button class="btn outline s" data-act="r-tests-build">Build from fixed items</button><button class="btn s" data-act="r-tests-run" ${R.tests.length ? "" : "disabled"}>Run on v${esc(v.v)}</button></span></div>
    <p class="muted sm" style="margin:0">Each fixed problem becomes a test. A run checks v${esc(v.v)} still handles them (AI judges each one).</p>
    ${tr ? alertBox(tr.failed ? "err" : "ok", `v${esc(tr.v)}: ${tr.passed} passed, ${tr.failed} failed${tr.errors ? `, ${tr.errors} not run` : ""}.`) : ""}
    ${R.tests.length ? `<details><summary>See the tests</summary><ul>${R.tests.map(t => { const r = (t.runs || {})[v.id]; return `<li>${esc(t.title || "")}${r ? ` ${badge(r.pass ? "ok" : "err", "", r.pass ? "passed" : "failed")}` : ""}</li>`; }).join("")}</ul></details>` : ""}</div>
   <div class="card stack"><div class="row between"><h2>Sarvam text test</h2><button class="btn s" data-act="r-sv-test" ${ag && ag.sarvamAppId ? "" : "disabled"}>Run on ${esc(ag ? ag.name : "the agent")}</button></div>
    <p class="muted sm" style="margin:0">Plays short text conversations against v${esc(v.v)} on the Sarvam agent's draft, then restores it.</p>
    ${sv ? `${alertBox(sv.failed ? "err" : "ok", `${sv.passed} passed, ${sv.failed} failed.`)}${(sv.conversations || []).map(c => `<details class="prop"><summary>${c.pass === true ? badge("ok", "check", "Pass") : c.pass === false ? badge("err", "x", "Fail") : badge("", "", "Not judged")} ${esc(c.title || c.name || "Conversation")}</summary>
      ${c.why ? `<div class="prop-ev">${esc(c.why)}</div>` : ""}${(c.turns || []).map(t => `<div class="sm"><b>${esc(t.role)}:</b> ${esc(t.text)}</div>`).join("")}</details>`).join("")}` : ""}</div>`;
}

// ---------- Actions ----------
export function releaseInput(el) {
  const k = el.dataset.inR; if (!k) return false;
  if (k === "allowDraft") { R.allowDraft = el.checked; return true; }
  if (k.startsWith("cmp.")) { R.cmp[k.slice(4)] = el.value; render(); return true; }
  return false;
}
const refusal = e => e.data && e.data.code === "language_rules" ? { code: "language_rules", lines: e.data.lines || [], fromSarvam: !!e.data.fromSarvam } : {};
export const releaseAct = {
  "r-strip": el => run(el, async () => {
    const lines = R.preview && R.preview.code === "language_rules" ? R.preview.lines : R.check.language;
    const r = await api("POST", `/versions/${latest().id}/remove-lines`, { lines });
    R.preview = null; await loadAgentPage(); toast(`${r.removed} line${r.removed === 1 ? "" : "s"} removed. Saved as v${r.v}, a draft: approve it, then push.`); }),
  "r-uat": el => run(el, async () => { const dry = !!el.dataset.dry; if (dry) R.skip = !!el.dataset.skip;
    try { const r = await api("POST", `/versions/${latest().id}/push`, { target: "uat", dryRun: dry, allowDraftChanges: R.allowDraft, skipLanguageCheck: R.skip });
      if (dry) R.preview = { ...r, target: "uat" }; else { R.preview = null; await loadAgentPage(); toast(`On ${r.uatName} as Sarvam v${r.sarvamVersion}. Test it with real calls.`); } }
    catch (e) { R.preview = { target: "uat", error: e.message, ...refusal(e) }; } }),
  "r-push": el => { const dry = !!el.dataset.dry; if (dry) R.skip = !!el.dataset.skip; if (!dry && !confirm("Push this version to the live Sarvam agent and commit it? Calls use it from the next call.")) return;
    run(el, async () => { try { const r = await api("POST", `/versions/${latest().id}/push`, { dryRun: dry, allowDraftChanges: R.allowDraft, skipLanguageCheck: R.skip });
      if (dry) R.preview = { ...r, target: "live" }; else { R.preview = null; await loadAgentPage(); toast(`Live as Sarvam v${r.sarvamVersion}.`); } }
      catch (e) { R.preview = { target: "live", error: e.message, code: /uncommitted|nobody committed/.test(e.message) ? "draft_dirty" : "", ...refusal(e) }; } }); },
  "r-golive": el => { const sv = document.getElementById("r-sv").value.trim(); if (!/^\d+$/.test(sv)) return toast("Enter the Sarvam version number.");
    run(el, async () => { await api("POST", `/versions/${latest().id}/go-live`, { sarvamVersion: Number(sv) }); await loadAgentPage(); toast(`Marked live as Sarvam v${sv}.`); }); },
  "r-roll": el => { const v = A.p.versions.find(x => x.id === el.dataset.id); if (!confirm(`Roll back to v${v.v}? Its prompt text is committed in Sarvam as a new version. Greeting and settings stay as they are now.`)) return;
    run(el, async () => { const r = await api("POST", `/versions/${v.id}/rollback`, {}); await loadAgentPage(); toast(`Rolled back. Live as Sarvam v${r.sarvamVersion}.`); }); },
  "r-cmp": () => { const vs = A.p.versions; R.cmp = { a: vs[Math.max(0, vs.length - 2)].id, b: vs[vs.length - 1].id }; render(); },
  "r-cmp-close": () => { R.cmp = null; render(); },
  "r-tests-build": el => run(el, async () => { const r = await api("POST", `/prompts/${enc(A.id)}/tests/build`, {}); R.tests = null; toast(`${r.added} test${r.added === 1 ? "" : "s"} added.`); }),
  "r-tests-run": el => run(el, async () => { el.textContent = "Running…"; R.testRun = await api("POST", `/prompts/${enc(A.id)}/tests/run`, { versionId: latest().id }); R.tests = null; }),
  "r-sv-test": el => run(el, async () => { el.textContent = "Running on Sarvam (a few minutes)…"; const r = await api("POST", `/prompts/${enc(A.id)}/tests/sarvam`, { versionId: latest().id });
    R.svRun = { ...r, passed: (r.conversations || []).filter(c => c.pass === true).length, failed: (r.conversations || []).filter(c => c.pass === false).length }; }),
};
