// Admin screens: Sarvam connection and agent import (Settings),
// agent settings (agent page), the library structure (Library), and Optimize / knowledge-base
// tidy-up (Prompt tab). AI is used only by Optimize, tidy-up and "Suggest from agents".
import { esc, api, icon, badge, alertBox, toast } from "./ui.js";
import { S, render, run, aiOn } from "./app.js";

const enc = encodeURIComponent;
const can = act => ({ edit: ["editor", "approver", "admin"], approve: ["approver", "admin"] }[act] || []).includes((S.me || {}).role);
const X = { pull: null, pollT: null, cfg: null, cfgFor: null, cfgErr: null, sk: null, skFor: null, opt: null, fin: null };

// ---------- Settings: Sarvam connection and import ----------
function pollPull() {
  clearTimeout(X.pollT);
  X.pollT = setTimeout(async () => { X.pull = await api("GET", "/agents/pull-all/status").catch(() => X.pull); render(); if (X.pull && X.pull.state === "running") pollPull(); }, 2500);
}
export function sarvamPanel() {
  const sv = S.sarvam, on = sv && sv.hasToken && !sv.expired, err = new URLSearchParams(location.hash.split("?")[1] || "").get("sarvamError"), j = X.pull;
  if (!X.pull) { X.pull = { state: "idle" }; api("GET", "/agents/pull-all/status").then(r => { X.pull = r; if (r.state === "running") pollPull(); render(); }).catch(() => { }); }
  return `<div class="card stack" style="margin-top:24px"><div class="row between"><h2>Sarvam</h2>${on ? badge("ok", "check", "Signed in") : badge("warn", "alert", sv && sv.expired ? "Sign-in expired" : "Not signed in")}</div>
   ${err ? alertBox("err", esc(err)) : ""}
   <p class="muted" style="margin:0">${on ? `Signed in${sv.setBy ? ` by ${esc(String(sv.setBy).split("@")[0])}` : ""}. The sign-in lasts about 24 hours.` : "Sign in to read agents, calls and prompts, and to push changes. Only approvers and admins can sign in."}</p>
   ${can("approve") ? `<div class="row"><a class="btn ${on ? "outline" : ""}" href="/api/sarvam/connect">${on ? "Sign in again" : "Sign in to Sarvam"}</a>
     <details><summary class="sm">Sign-in doesn't come back here?</summary><div class="stack" style="margin-top:8px;max-width:640px">
      <p class="muted sm" style="margin:0">Sarvam only returns to allow-listed addresses. <a href="/api/sarvam/connect?manual=1" target="_blank" rel="noopener">Open the manual sign-in</a>, finish it, then paste the address you land on (it starts with http://localhost) here.</p>
      <div class="row"><input type="text" id="sv-pasted" placeholder="http://localhost…?code=…" style="flex:1"><button class="btn outline s" data-act="sv-manual">Finish sign-in</button></div>
      <p class="muted sm" style="margin:0">Or paste a sign-in made on another computer (from <code class="mono">npm run export-sarvam</code>):</p>
      <div class="row"><input type="text" id="sv-line" placeholder="Sign-in line" style="flex:1"><button class="btn outline s" data-act="sv-import">Use it</button></div></div></details></div>` : ""}
   <div class="row between" style="border-top:1px solid var(--line);padding-top:16px"><div><b>Agents and prompts</b><div class="muted sm">Refresh the agent list, then read every agent's live prompt into the builder.</div></div>
    <span class="row"><button class="btn outline s" data-act="sync" ${on ? "" : "disabled"}>Refresh agent list</button><button class="btn s" data-act="sv-pull" ${on && can("edit") && !(j && j.state === "running") ? "" : "disabled"}>Import all prompts</button></span></div>
   ${j && j.state === "running" ? alertBox("info", `${icon("loader", "spin")} Importing ${j.done} of ${j.total}…`) : j && !["running", "idle"].includes(j.state) ? alertBox(j.failed ? "warn" : "ok", `${j.stopped ? `Stopped: ${esc(j.stopped)}. ` : ""}Last import: ${j.imported} imported, ${j.unchanged} unchanged${j.failed ? `, ${j.failed} failed: ${esc((j.errors || []).slice(0, 3).join("; "))}` : ""}.`) : ""}</div>`;
}
export const sarvamAct = {
  "sv-manual": el => { const pasted = document.getElementById("sv-pasted").value.trim(); if (!pasted) return toast("Paste the address first.");
    run(el, async () => { S.sarvam = await api("POST", "/sarvam/finish-manual", { pasted }); toast("Signed in to Sarvam."); }); },
  "sv-import": el => { const line = document.getElementById("sv-line").value.trim(); if (!line) return toast("Paste the sign-in line first.");
    run(el, async () => { S.sarvam = await api("POST", "/sarvam/import-token", { line }); toast("Signed in to Sarvam."); }); },
  "sv-pull": el => run(el, async () => { X.pull = await api("POST", "/agents/pull-all/start", {}); pollPull(); }),
  "ag-pull": el => run(el, async () => { await api("POST", `/agents/${enc(el.dataset.id)}/pull`, {}); S.agents = (await api("GET", "/agents")).agents; toast("Prompt imported."); }),
};

// ---------- Agent settings tab ----------
// Redraw without losing an agent that was picked but not saved yet.
function keepLink() { const s = document.getElementById("st-link"); if (s && s.options.length > 1) X.link = s.value; render(); }
async function refreshLinks() {
  X.linkMsg = { busy: true };
  try { const r = await api("POST", "/agents/refresh-list", {}); S.allAgents = (await api("GET", "/agents")).agents; X.linkMsg = r; }
  catch (e) { X.linkMsg = { error: e.message }; }
  keepLink();
}
export function agentSettingsTab(A) {
  const p = A.p.prompt, ag = A.p.agent, agents = S.allAgents;
  if (!agents) { S.allAgents = []; api("GET", "/agents").then(r => { S.allAgents = r.agents; keepLink(); }).catch(() => { }); }
  if (X.linkFor !== A.id) { X.linkFor = A.id; X.link = null; X.linkMsg = null; if (!ag && can("edit")) refreshLinks(); } // not linked yet: look for agents just made in Sarvam
  const others = (agents || []).filter(a => !ag || a.id !== ag.id);
  const opt = (v, t, cur) => `<option value="${esc(v)}" ${String(v) === String(cur ?? "") ? "selected" : ""}>${esc(t)}</option>`;
  const link = `<div class="card stack"><h2>Sarvam agent</h2><p class="muted" style="margin:0">The Sarvam agent this prompt belongs to. Calls, pushes and tests use it.</p>
    <div class="row"><select id="st-link" style="max-width:420px">${opt("", "Not linked", "")}${(agents || []).slice().sort((a, b) => a.name.localeCompare(b.name)).map(a => opt(a.id, a.name + (a.promptId && a.promptId !== A.id ? " (has a prompt here)" : ""), X.link ?? p.agentId)).join("")}</select><button class="btn outline s" data-act="st-link" ${can("edit") ? "" : "disabled"}>Save</button>
    <button class="btn ghost s" data-act="st-refresh" ${can("edit") && !(X.linkMsg && X.linkMsg.busy) ? "" : "disabled"}>Refresh from Sarvam</button></div>
    ${!X.linkMsg ? "" : X.linkMsg.busy ? `<p class="muted sm" style="margin:0">Looking for new agents in Sarvam…</p>` : X.linkMsg.error ? alertBox("err", `${esc(X.linkMsg.error)} <a href="#/settings">Open Settings</a>`) : `<p class="muted sm" style="margin:0">${X.linkMsg.added.length ? `New: ${X.linkMsg.added.map(esc).join(", ")}. ` : ""}${X.linkMsg.count} agents in the Sarvam workspace you're signed in to. An agent made in another workspace won't show here.</p>`}</div>`;
  if (!ag) return link;
  const g = `<div class="card stack"><h2>How the builder treats ${esc(ag.name)}</h2><div class="fields">
    <label class="field"><span>UAT agent</span><small>Test copy that gets versions before they go live.</small><select id="st-uat">${opt("", "None", ag.uatAgentId)}${others.map(a => opt(a.id, a.name, ag.uatAgentId)).join("")}</select></label>
    <label class="field"><span>Kind</span><select id="st-type">${opt("collections", "Collections", ag.agentType || "collections")}${opt("sales", "Lead qualification and cross-sell", ag.agentType)}</select></label>
    ${(ag.agentType || "collections") === "collections" ? `<label class="field"><span>Bucket</span><select id="st-bucket">${BUCKETS.filter(b => !b.legacy).map(b => opt(b.id, b.t, ag.bucket || "b1")).join("")}</select></label>` : ""}</div>
    <div class="stack" style="margin-top:4px"><label class="switch"><input type="checkbox" id="st-best" ${ag.bestPractice ? "checked" : ""}><span>Best practice: the library learns from this agent</span></label>
    <label class="switch"><input type="checkbox" id="st-tpl" ${ag.template ? "checked" : ""}><span>Template: offered as a starting point in Create an agent</span></label></div>
    <button class="btn s" data-act="st-agent" style="align-self:flex-start" ${can("approve") ? "" : "disabled title='Approvers and admins only'"}>Save</button></div>`;
  return link + g + voiceBox(ag, A);
}
/* global BUCKETS */
function voiceBox(ag, A) {
  if (!ag.sarvamAppId) return "";
  if (X.cfgFor !== ag.id) { X.cfgFor = ag.id; X.cfg = null; X.cfgErr = null; api("GET", `/agents/${enc(ag.id)}/config`).then(c => { X.cfg = c; render(); }).catch(e => { X.cfgErr = e.message; render(); }); }
  if (X.cfgErr) return `<div class="card">${alertBox("err", `Couldn't read voice and languages from Sarvam: ${esc(X.cfgErr)}`)}</div>`;
  const c = X.cfg; if (!c) return `<div class="card"><div class="skel" style="width:40%"></div></div>`;
  return `<div class="card stack"><div class="row between"><h2>Voice, languages and variables</h2><span class="muted sm">Read from Sarvam v${esc(c.sarvamVersion)}</span></div>
   <p class="muted sm" style="margin:0">Saving makes a new draft version. It reaches Sarvam when that version is pushed.</p>
   <div class="fields"><label class="field"><span>Voice</span><select data-cfg="voice.id">${c.voices.map(v => `<option value="${esc(v.id)}" ${v.id === c.voice.id ? "selected" : ""}>${esc(v.name)}${v.gender ? ` · ${esc(v.gender)}` : ""}</option>`).join("") || `<option>${esc(c.voice.id)}</option>`}</select></label>
    <label class="field"><span>Pace (0.9–1.4)</span><input type="text" data-cfg="voice.pace" value="${esc(c.voice.pace)}"></label><label class="field"><span>Pitch (−0.2–0.2)</span><input type="text" data-cfg="voice.pitch" value="${esc(c.voice.pitch)}"></label>
    <label class="field"><span>Starts in</span><select data-cfg="languages.initial">${c.languages.supported.map(l => `<option ${l === c.languages.initial ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label></div>
   <div class="field"><span>Speaks</span><div class="chips">${c.allLanguages.map(l => `<button class="btn ${c.languages.supported.includes(l) ? "" : "outline"} xs" data-act="st-lang" data-v="${esc(l)}">${esc(l)}</button>`).join("")}</div></div>
   ${c.variables.length ? `<details><summary>Variables · ${c.variables.length}</summary><div class="stack" style="margin-top:8px">${c.variables.map((v, i) => `<div class="fields"><label class="field"><span class="mono sm">{{${esc(v.name)}}}</span><input type="text" data-cfg="variables.${i}.description" value="${esc(v.description)}" placeholder="Description"></label><label class="field"><span class="sm">Default value</span><input type="text" data-cfg="variables.${i}.value" value="${esc(v.value)}"></label></div>`).join("")}</div></details>` : ""}
   <div class="row"><input type="text" data-cfg="note" placeholder="What changed and why (optional)" style="flex:1"><button class="btn s" data-act="st-cfg" ${can("edit") ? "" : "disabled"}>Save as a new version</button></div></div>`;
}
export function adminInput(el) {
  if (el.dataset.cfg && X.cfg) { const parts = el.dataset.cfg.split("."); let o = X.cfg; parts.slice(0, -1).forEach(k => o = o[k]); o[parts[parts.length - 1]] = el.value; if (X.cfg.voice) X.cfg.dirty = true; return true; }
  if (el.dataset.sk != null && X.sk) { const [i, k] = el.dataset.sk.split("."); X.sk.sections[Number(i)][k] = el.type === "checkbox" ? el.checked : el.value; return true; }
  if (el.dataset.fin && X.fin) { X.fin.text = el.value; return true; }
  if (el.dataset.opt != null && X.opt) { X.opt.edits[Number(el.dataset.opt)].on = el.checked; render(); return true; }
  return false;
}
export const agentSettingsAct = (A, reload) => ({
  "st-refresh": () => { const p = refreshLinks(); keepLink(); return p; },
  "st-link": el => run(el, async () => { await api("PATCH", `/prompts/${enc(A.id)}`, { agentId: document.getElementById("st-link").value || null }); X.link = null; S.allAgents = null; await reload(); toast("Saved."); }),
  "st-agent": el => run(el, async () => { const b = id => document.getElementById(id);
    await api("PATCH", `/agents/${enc(A.p.agent.id)}`, { uatAgentId: b("st-uat").value || null, agentType: b("st-type").value, ...(b("st-bucket") ? { bucket: b("st-bucket").value } : {}), bestPractice: b("st-best").checked, template: b("st-tpl").checked });
    S.allAgents = null; await reload(); toast("Saved."); }),
  "st-lang": el => { const s = X.cfg.languages.supported, l = el.dataset.v; X.cfg.languages.supported = s.includes(l) ? s.filter(x => x !== l) : [...s, l]; if (!X.cfg.languages.supported.includes(X.cfg.languages.initial)) X.cfg.languages.initial = X.cfg.languages.supported[0] || ""; render(); },
  "st-cfg": el => run(el, async () => { const c = X.cfg, v = c.voices.find(x => x.id === c.voice.id);
    const r = await api("POST", `/prompts/${enc(A.id)}/settings`, { languages: c.languages, voice: { id: c.voice.id, name: v && v.name, pace: Number(c.voice.pace), pitch: Number(c.voice.pitch) }, variables: c.variables, note: c.note });
    X.cfgFor = null; await reload(); toast(`Saved as v${r.v}: ${r.summary.join("; ")}`); }),
});

// ---------- Prompt tab: Optimize and knowledge-base tidy-up ----------
export function wordingBox(A, fullText, latest) {
  const v = latest(), o = X.opt, f = X.fin;
  const optBody = !o ? "" : o.error ? alertBox("err", esc(o.error)) : !o.edits.length ? alertBox("ok", "Nothing to tighten.") : `<p class="muted sm" style="margin:0">${esc(o.summary || "")}</p>${o.edits.map((e, i) => `<label class="prop" style="display:block"><span class="row"><input type="checkbox" data-opt="${i}" ${e.on !== false ? "checked" : ""}> <b>${esc(e.title || (e.repeat ? "Repeated passage" : e.type))}</b> ${e.changesBehaviour ? badge("warn", "alert", "Changes behaviour") : ""}${e.saved ? badge("", "", `−${e.saved} chars`) : ""}</span>
     ${e.reason ? `<div class="prop-ev">${esc(e.reason)}</div>` : ""}<div class="grid2" style="gap:8px;margin-top:8px"><div class="prop-text" style="background:var(--err-soft)">${esc(e.old_text)}</div><div class="prop-text" style="background:var(--ok-soft)">${esc(e.new_text || "(removed)")}</div></div></label>`).join("")}
     <button class="btn s" data-act="op-apply">Apply ${o.edits.filter(e => e.on !== false).length} as a new version</button>`;
  const kb = v.kb || {};
  const finBody = !f ? "" : f.error ? alertBox("err", esc(f.error)) : `<ul class="sm">${f.changes.map(c => `<li>${esc(c)}</li>`).join("")}</ul><textarea class="mono" rows="14" data-fin="1" style="font-size:12.5px">${esc(f.text)}</textarea><button class="btn s" data-act="fin-save">Save as a new draft version</button>`;
  return `<div class="grid2" style="margin-top:24px"><div class="card stack"><h2>Tighten the wording</h2><p class="muted sm" style="margin:0">AI finds contradictions, repeats and long-winded rules. You pick which changes to keep.</p>
     <div class="row"><input type="text" id="op-focus" placeholder="Focus (optional), e.g. shorter objections" style="flex:1"><button class="btn outline s" data-act="op-run" ${aiOn() && can("edit") ? "" : "disabled"}>${icon("sparkles")}Find changes</button></div>${optBody}</div>
    <div class="card stack"><h2>Add knowledge base and tidy up</h2><p class="muted sm" style="margin:0">AI rewrites the prompt once with the ${(kb.facts || []).length} facts and ${(kb.faqs || []).length} FAQs saved with this agent, removing repeats. Every variable is kept.</p>
     <button class="btn outline s" data-act="fin-run" style="align-self:flex-start" ${aiOn() && can("edit") ? "" : "disabled"}>${icon("sparkles")}Tidy up</button>${finBody}</div></div>
    ${!aiOn() ? `<p class="muted sm">Both need an AI model. Edit by hand above instead.</p>` : ""}`;
}
export const wordingAct = (A, reload, fullText, latest) => ({
  "op-run": el => run(el, async () => { el.textContent = "Reading the prompt…"; try { X.opt = await api("POST", `/prompts/${enc(A.id)}/optimize`, { focus: document.getElementById("op-focus").value }); } catch (e) { X.opt = { error: e.message }; } }),
  "op-apply": el => run(el, async () => { const o = X.opt, edits = o.edits.filter(e => e.on !== false);
    const r = await api("POST", `/prompts/${enc(A.id)}/optimize/apply`, { versionId: o.versionId, edits, note: `Tightened: ${edits.length} change${edits.length > 1 ? "s" : ""}` }); X.opt = null; await reload(); toast(`Saved as v${r.v} (${r.charsBefore} → ${r.charsAfter} characters).`); }),
  "fin-run": el => run(el, async () => { el.textContent = "Tidying up (a minute or two)…"; const v = latest();
    try { X.fin = await api("POST", `/prompts/${enc(A.id)}/finalize`, { text: fullText(v), greeting: (A.sv && A.sv.greeting) || "", kb: v.kb || {} }); } catch (e) { X.fin = { error: e.message }; } }),
  "fin-save": el => run(el, async () => { const t = document.querySelector("[data-fin]").value; const r = await api("POST", `/prompts/${enc(A.id)}/edit`, { text: t }); X.fin = null; await reload(); toast(`Saved as v${r.v}.`); }),
});

// ---------- Library: structure (skeleton) ----------
export function structureBox(L) {
  const lib = L.lib, sk = lib.skeleton || { sections: [] }, confirmed = !!sk.confirmedAt;
  if (X.skFor !== L.type) { X.skFor = L.type; X.sk = null; }
  const e = X.sk;
  if (!e) return `<div class="card stack" style="margin-bottom:16px"><div class="row between"><h2>Structure · ${sk.sections.length} sections</h2><span class="row">${confirmed ? badge("ok", "check", "Confirmed") : badge("warn", "alert", "Not confirmed: learning needs it")}${can("approve") ? `<button class="btn ${confirmed ? "outline" : ""} s" data-act="sk-edit">${confirmed ? "Change" : "Review and confirm"}</button>` : ""}</span></div>
    <p class="muted sm" style="margin:0">${sk.sections.map(s => esc(s.title)).join(" · ")}</p></div>`;
  return `<div class="card stack" style="margin-bottom:16px"><div class="row between"><h2>Structure</h2><span class="row"><button class="btn outline s" data-act="sk-derive" ${aiOn() ? "" : "disabled"}>${icon("sparkles")}Suggest from ticked agents</button><button class="btn ghost s" data-act="sk-cancel">Cancel</button></span></div>
   <p class="muted sm" style="margin:0">The sections every ${esc(L.type)} prompt follows, in order. Rules are placed into these.</p>
   ${e.notes && e.notes.length ? alertBox("warn", esc(e.notes.join("; "))) : ""}
   ${e.sections.map((s, i) => `<div class="kv" style="grid-template-columns:2fr 3fr auto auto"><input type="text" data-sk="${i}.title" value="${esc(s.title)}" aria-label="Section title"><input type="text" data-sk="${i}.desc" value="${esc(s.desc || "")}" placeholder="What goes here" aria-label="Description">
     <label class="switch sm"><input type="checkbox" data-sk="${i}.mandatory" ${s.mandatory !== false ? "checked" : ""}><span>Required</span></label><span class="row"><button class="btn ghost xs" data-act="sk-up" data-i="${i}" aria-label="Move up" ${i ? "" : "disabled"}>↑</button><button class="btn ghost xs" data-act="sk-del" data-i="${i}" aria-label="Remove">${icon("x")}</button></span></div>`).join("")}
   <div class="row"><button class="btn ghost s" data-act="sk-add">${icon("plus")}Add a section</button><button class="btn s" data-act="sk-save">Confirm structure</button></div></div>`;
}
export const structureAct = (L, reload) => ({
  "sk-edit": () => { X.sk = { sections: JSON.parse(JSON.stringify(L.lib.skeleton.sections)), greeting: L.lib.skeleton.greeting }; render(); },
  "sk-cancel": () => { X.sk = null; render(); },
  "sk-add": () => { X.sk.sections.push({ title: "", desc: "", mandatory: false }); render(); },
  "sk-del": el => { X.sk.sections.splice(Number(el.dataset.i), 1); render(); },
  "sk-up": el => { const i = Number(el.dataset.i), s = X.sk.sections; [s[i - 1], s[i]] = [s[i], s[i - 1]]; render(); },
  "sk-derive": el => run(el, async () => { el.textContent = "Reading the ticked agents…"; const r = await api("POST", `/library/${L.type}/skeleton/derive`, {});
    X.sk = { sections: r.sections || (r.skeleton && r.skeleton.sections) || X.sk.sections, greeting: r.greeting || X.sk.greeting, derivedFrom: r.derivedFrom || (r.learnedFrom || []).map(x => x.agent), notes: r.notes }; }),
  "sk-save": el => run(el, async () => { await api("PUT", `/library/${L.type}/skeleton`, { sections: X.sk.sections, greeting: X.sk.greeting, derivedFrom: X.sk.derivedFrom }); X.sk = null; await reload(); toast("Structure confirmed."); }),
});
