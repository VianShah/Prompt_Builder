// Calls tab of the agent page: the agent's Sarvam calls, then one call with its recording, its
// transcript, lines you flag, and the AI review of the whole call. Flagged lines are passed to the
// whole-call review as hints. With AI off, flagged lines are added as plain feedback notes.
import { esc, api, icon, badge, emptyState, alertBox, toast } from "./ui.js";
import { render, run, aiOn } from "./app.js";
import { A, loadAgentPage } from "./improve.js";

const day = d => d.toISOString().slice(0, 10);
const C = { agentId: null, from: day(new Date(Date.now() - 6 * 864e5)), to: day(new Date()), list: null, err: null, reviews: {}, call: null, loading: false, hideTest: false };
const ag = () => A.p && A.p.agent;
const enc = encodeURIComponent;
const when = s => s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).replace(/ (\w{3}) /, "-$1-").replace(",", "") : "";
const dur = s => `${Math.floor((s || 0) / 60)}:${String((s || 0) % 60).padStart(2, "0")}`;
const ts = s => s == null ? "" : dur(Math.floor(s));

async function loadList(more) {
  const a = ag(); if (!a) return;
  if (C.agentId !== a.id) Object.assign(C, { agentId: a.id, list: null, call: null, reviews: {} });
  C.loading = true; C.err = null; render();
  try {
    const off = more && C.list ? C.list.items.length : 0;
    const r = await api("GET", `/agents/${enc(a.id)}/interactions?from=${C.from}&to=${C.to}&offset=${off}`);
    C.list = more && C.list ? { ...r, items: [...C.list.items, ...r.items] } : r;
    const rv = await api("GET", `/agents/${enc(a.id)}/reviews`).catch(() => ({ items: [] }));
    C.reviews = Object.fromEntries(rv.items.map(x => [x.iid, x]));
  } catch (e) { C.err = e.message; }
  C.loading = false; render();
}

function listView() {
  const a = ag();
  if (!a) return emptyState("bot", "Not linked to a Sarvam agent", "Calls show once this prompt is linked to its Sarvam agent (classic view, agent settings).");
  if (C.agentId !== a.id || (!C.list && !C.loading && !C.err)) { setTimeout(() => loadList(false)); }
  const items = ((C.list && C.list.items) || []).filter(x => !(C.hideTest && x.test));
  const filters = `<div class="row" style="margin-bottom:16px"><label class="field"><span class="sm muted">From</span><input type="date" data-in-c="from" value="${C.from}" style="height:36px;border:1px solid var(--line2);border-radius:8px;padding:0 8px"></label>
    <label class="field"><span class="sm muted">To</span><input type="date" data-in-c="to" value="${C.to}" style="height:36px;border:1px solid var(--line2);border-radius:8px;padding:0 8px"></label>
    <button class="btn outline" data-act="cl-load" style="align-self:flex-end">Show calls</button>
    <label class="switch" style="align-self:flex-end;height:36px"><input type="checkbox" data-in-c="hideTest" ${C.hideTest ? "checked" : ""}><span>Hide test calls</span></label></div>`;
  if (C.err) return filters + alertBox("err", `${esc(C.err)} <button class="btn outline xs" data-act="cl-load">Retry</button>`);
  if (!C.list) return filters + `<div class="table-wrap"><table><tbody>${Array.from({ length: 4 }, () => `<tr>${"<td><div class='skel'></div></td>".repeat(5)}</tr>`).join("")}</tbody></table></div>`;
  if (!items.length) return filters + emptyState("phoneoff", "No calls in these dates", "Pick a wider date range.");
  return filters + `<div class="table-wrap"><table><thead><tr><th>Call (IST)</th><th>Length</th><th>Language</th><th>Version</th><th>Ended by</th><th>Review</th></tr></thead><tbody>
   ${items.map(x => { const rv = C.reviews[x.id];
     return `<tr class="link-row" data-act="cl-open" data-id="${esc(x.id)}"><td><a class="row-link" href="#" data-act="cl-open" data-id="${esc(x.id)}">${esc(when(x.at))}</a> ${x.test ? badge("", "", "Test") : ""}${x.failure ? badge("err", "alert", x.failure) : ""}</td>
      <td class="mono">${dur(x.durationSeconds)}</td><td>${esc(x.language)}</td><td class="mono">${x.version ? `v${x.version}` : ""}</td><td class="muted">${esc(x.endedBy)}</td>
      <td>${rv ? `${badge("ok", "", `${rv.plus} good`)} ${rv.minus ? badge("err", "", `${rv.minus} mistakes`) : ""}` : `<span class="muted">Not reviewed</span>`}</td></tr>`; }).join("")}</tbody></table></div>
   <div class="tfoot"><span>Showing ${items.length} of ${C.list.total} calls</span>${C.list.more ? `<button class="btn outline s" data-act="cl-more">Load more</button>` : ""}</div>`;
}

// ---------- One call ----------
async function openCall(id) {
  const a = ag(), x = C.list.items.find(i => i.id === id);
  C.call = { id, x, t: null, review: null, flags: {}, err: null }; render(); window.scrollTo(0, 0);
  const [t, rv] = await Promise.all([api("GET", `/agents/${enc(a.id)}/interactions/transcript?iid=${enc(id)}`).catch(e => ({ error: e.message })), api("GET", `/agents/${enc(a.id)}/interactions/review?iid=${enc(id)}`).catch(() => null)]);
  if (!C.call || C.call.id !== id) return;
  if (t.error) C.call.err = t.error; else C.call.t = t;
  C.call.review = rv; render();
}
function reviewBox(c) {
  const rv = c.review, flags = Object.entries(c.flags).filter(([, f]) => f.on);
  const head = `<div class="row between"><h2>Review</h2><button class="btn ${rv ? "outline" : ""} s" data-act="cl-review" ${aiOn() ? "" : "disabled"}>${icon("sparkles")}${rv ? "Review again" : "Review the whole call"}${flags.length ? ` with ${flags.length} flagged line${flags.length > 1 ? "s" : ""}` : ""}</button></div>`;
  if (!rv) return `<div class="card stack">${head}<p class="muted" style="margin:0">${aiOn() ? "AI reads the call against the prompt the agent had, and lists what went well and each mistake with its cause." : "Reviewing a call needs an AI model. Flag the lines that went wrong and add them as notes instead."}</p></div>`;
  const mis = rv.items.map((it, i) => ({ ...it, i })).filter(it => it.sign === "-"), good = rv.items.filter(it => it.sign === "+");
  const pick = mis.filter(m => !m.addedAs && m.pick !== false);
  return `<div class="card stack">${head}<p style="margin:0">${esc(rv.summary || "")}</p><p class="muted sm" style="margin:0">${esc(rv.callType || "")} · checked against ${esc(rv.diagnosedOn || "")}</p>
   ${mis.length ? `<div class="sec-title" style="margin-top:8px">Mistakes · ${mis.length}</div>${mis.map(m => `<label class="prop" style="display:block"><span class="row">${m.addedAs ? badge("ok", "check", "Added to fixes") : `<input type="checkbox" data-mis="${m.i}" ${rv.items[m.i].pick === false ? "" : "checked"}>`} <b>${esc(m.text)}</b> ${m.category ? badge("err", "", m.category) : ""}</span>
     ${m.turn != null ? `<div class="prop-ev"><a href="#t-${m.turn}" data-act="cl-jump" data-turn="${m.turn}">Line ${m.turn + 1}</a>${m.quote ? ` · “${esc(m.quote)}”` : ""}</div>` : ""}${m.why ? `<div class="prop-ev"><b>Why:</b> ${esc(m.why)}</div>` : ""}${m.fix ? `<div class="prop-ev"><b>Fix:</b> ${esc(m.fix)}</div>` : ""}</label>`).join("")}
     ${pick.length ? `<button class="btn" data-act="cl-add-mistakes">Add ${pick.length} to fixes</button>` : ""}` : alertBox("ok", "No mistakes found.")}
   ${good.length ? `<details><summary>${good.length} thing${good.length > 1 ? "s" : ""} went well</summary><ul>${good.map(g => `<li>${esc(g.text)}</li>`).join("")}</ul></details>` : ""}</div>`;
}
function callView() {
  const c = C.call, a = ag(), x = c.x || {};
  const flags = Object.entries(c.flags).filter(([, f]) => f.on);
  const top = `<div><a class="back" href="#" data-act="cl-back">${icon("left")}All calls</a></div><div class="row between" style="margin-bottom:16px"><h2 style="font-size:20px">${esc(when(x.at))}</h2><span class="row">${x.version ? badge("", "", `Sarvam v${x.version}`) : ""}${badge("", "", dur(x.durationSeconds))}${x.language ? badge("", "", x.language) : ""}${x.test ? badge("", "", "Test") : ""}</span></div>`;
  const audio = x.hasAudio === false ? "" : `<audio controls preload="none" style="width:100%;margin-bottom:16px" src="/api/agents/${enc(a.id)}/interactions/audio?iid=${enc(c.id)}"></audio>`;
  if (c.err) return top + alertBox("err", esc(c.err));
  if (!c.t) return top + audio + `<div class="card"><div class="skel" style="width:60%"></div></div>`;
  const line = (m, i) => { const f = c.flags[i] || {}, agent = m.role === "agent";
    return `<div id="t-${i}" class="prop" style="${agent ? "" : "background:var(--sunk);"}${f.on ? "border-color:var(--err);" : ""}padding:10px 14px"><div class="row between"><span class="muted sm">${agent ? "Agent" : m.role === "user" ? "Customer" : esc(m.role)} · line ${i + 1}${m.start != null ? ` · ${ts(m.start)}` : ""}</span>
      ${agent ? `<button class="btn ${f.on ? "destructive-soft" : "ghost"} xs" data-act="cl-flag" data-turn="${i}">${icon("alert")}${f.on ? "Flagged" : "Flag"}</button>` : ""}</div><div>${esc(m.text)}</div>
      ${f.on ? `<div class="fields" style="margin-top:8px"><label class="field"><span class="sm">What happened</span><input type="text" data-flag="${i}" data-k="happened" value="${esc(f.happened || "")}"></label><label class="field"><span class="sm">What should have happened</span><input type="text" data-flag="${i}" data-k="should" value="${esc(f.should || "")}"></label></div>` : ""}</div>`; };
  const bar = flags.length ? `<div class="sticky-bar"><span><b>${flags.length}</b> line${flags.length > 1 ? "s" : ""} flagged</span><span class="row">
    <button class="btn outline" data-act="cl-flags-note">Add as notes</button><button class="btn" data-act="cl-flags-ai" ${aiOn() ? "" : "disabled"}>${icon("sparkles")}Diagnose and add to fixes</button></span></div>` : "";
  return top + audio + `<div class="grid2" style="grid-template-columns:minmax(0,3fr) minmax(280px,2fr);align-items:start"><div class="stack">${c.t.turns.map(line).join("")}${bar}</div><div style="position:sticky;top:72px">${reviewBox(c)}</div></div>`;
}
export const callsTab = () => C.call ? callView() : listView();

export function callsInput(el, e) {
  if (el.dataset.inC) { C[el.dataset.inC] = el.type === "checkbox" ? el.checked : el.value; if (el.type === "checkbox") render(); return true; }
  if (el.dataset.flag != null) { C.call.flags[el.dataset.flag][el.dataset.k] = el.value; return true; }
  if (el.dataset.mis != null && e.type === "change") { C.call.review.items[Number(el.dataset.mis)].pick = el.checked; render(); return true; }
  return false;
}
const flagList = () => Object.entries(C.call.flags).filter(([, f]) => f.on).map(([turn, f]) => ({ turn: Number(turn), happened: f.happened || "", should: f.should || "" }));
const body = () => ({ callVersion: C.call.x && C.call.x.version, at: C.call.x && C.call.x.at });
export const callsAct = {
  "cl-load": el => run(el, () => loadList(false)),
  "cl-more": el => run(el, () => loadList(true)),
  "cl-open": (el, e) => { e && e.preventDefault(); openCall(el.dataset.id); },
  "cl-back": (el, e) => { e.preventDefault(); C.call = null; render(); },
  "cl-jump": (el, e) => { e.preventDefault(); const n = document.getElementById(`t-${el.dataset.turn}`); if (n) n.scrollIntoView({ block: "center", behavior: "smooth" }); },
  "cl-flag": el => { const f = C.call.flags[el.dataset.turn] = C.call.flags[el.dataset.turn] || {}; f.on = !f.on; render(); },
  "cl-review": el => run(el, async () => { el.textContent = "Reviewing the call (a minute or two)…";
    // Flagged lines go to the review as hints: the reviewer explains each one.
    const observations = flagList().map(f => `Line ${f.turn + 1}: ${f.happened || "flagged as a mistake"}${f.should ? `. Should have: ${f.should}` : ""}`).join("\n");
    C.call.review = await api("POST", `/agents/${enc(ag().id)}/interactions/review?iid=${enc(C.call.id)}`, { observations, ...body() });
    C.reviews[C.call.id] = { plus: C.call.review.items.filter(i => i.sign === "+").length, minus: C.call.review.items.filter(i => i.sign === "-").length }; }),
  "cl-add-mistakes": el => run(el, async () => { const idx = C.call.review.items.map((it, i) => ({ it, i })).filter(({ it }) => it.sign === "-" && !it.addedAs && it.pick !== false).map(({ i }) => i);
    const r = await api("POST", `/agents/${enc(ag().id)}/interactions/review/fixes?iid=${enc(C.call.id)}`, { indexes: idx }); C.call.review = r.review; await loadAgentPage(); toast(`${r.added} added to Fixes on ${r.to}.`); }),
  "cl-flags-ai": el => run(el, async () => { el.textContent = "Diagnosing…";
    await api("POST", `/agents/${enc(ag().id)}/interactions/flag-group?iid=${enc(C.call.id)}`, { issues: flagList(), ...body() }); C.call.flags = {}; await loadAgentPage(); toast("Added to Fixes with the cause of each mistake."); }),
  "cl-flags-note": el => run(el, async () => { const t = C.call.t.turns;
    const items = flagList().map(f => `Call ${when(C.call.x && C.call.x.at)}, line ${f.turn + 1} (agent said: "${t[f.turn].text.slice(0, 200)}"): ${f.happened || "mistake"}${f.should ? `. Should have: ${f.should}` : ""}`);
    await api("POST", `/prompts/${enc(A.id)}/feedback`, { items, source: "Call review" }); await api("POST", `/prompts/${enc(A.id)}/feedback/map`); C.call.flags = {}; await loadAgentPage(); toast(`${items.length} added to Fixes.`); }),
};
