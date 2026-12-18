// Prompt Builder v2: shell, router and the simple screens. The create wizard lives in create.js.
import { $, esc, api, icon, badge, pageHeader, emptyState, alertBox, dataTable, skeletonRows, toast, fmtDate, inr } from "./ui.js";
import { createView, createAct, createInput, resetCreate } from "./create.js";

export const S = { me: null, health: null, prompts: null, agents: null, page: 1, busy: false };

// Nav: Overview · Build · Agents · Reference · Settings. Reference opens the classic screens for now.
const NAV = [
  ["Overview", [["start", "Start", "home"]]],
  ["Build", [["create", "Create an agent", "wand"], ["improve", "Improve an agent", "wrench"]]],
  ["Agents", [["agents", "All agents", "bot"]]],
  ["Reference", [["library", "Library", "book"], ["blocks", "Built-in blocks", "blocks"], ["how", "How it works", "help"]]],
  ["Settings", [["settings", "Settings", "settings"]]],
];
const CLASSIC = { library: "/#modules", blocks: "/#library", how: "/#overview" };
const TITLES = { start: "Start", create: "Create an agent", improve: "Improve an agent", agents: "All agents", settings: "Settings" };
export const route = () => { const r = location.hash.replace(/^#\/?/, "").split("?")[0]; return TITLES[r] ? r : "start"; };
export const aiOn = () => !!(S.health && S.health.llm && S.health.llm.length);

function shell(inner) {
  const r = route(), u = S.me || {};
  const nav = NAV.map(([g, items]) => `<div class="nav-group"><div class="nav-label">${g}</div>${items.map(([id, t, ic]) => CLASSIC[id]
    ? `<a href="${CLASSIC[id]}" title="${t} (classic view)">${icon(ic)}<span>${t}</span></a>`
    : `<a href="#/${id}" title="${t}" ${r === id ? 'aria-current="page"' : ""}>${icon(ic)}<span>${t}</span></a>`).join("")}</div>`).join("");
  return `<div class="shell ${localStorage.pbRail ? "rail" : ""}" id="shell">
  <aside class="side"><a class="logo" href="#/start"><span class="logo-tile">${icon("wand")}</span><span>Prompt Builder</span></a>
   <nav class="nav" aria-label="Main">${nav}</nav>
   <div class="side-foot"><span class="avatar">${esc((u.name || u.email || "?").slice(0, 1).toUpperCase())}</span><div class="who" style="flex:1;min-width:0"><div style="font-weight:500">${esc(u.name || "")}</div><div class="muted sm" style="overflow:hidden;text-overflow:ellipsis">${esc(u.role || "")}</div></div><button class="btn ghost icon-only who" data-act="logout" title="Sign out" aria-label="Sign out">${icon("logout")}</button></div></aside>
  <div class="main"><header class="top"><button class="btn ghost icon-only menu-btn" data-act="menu" aria-label="Open menu">${icon("menu")}</button><button class="btn ghost icon-only rail-btn" data-act="rail" aria-label="Collapse sidebar">${icon("panel")}</button>
   <div class="crumbs"><span>Prompt Builder</span><span>/</span><b>${TITLES[r]}</b></div><a class="btn ghost s" href="/" title="Open the classic view">Classic view</a></header>
   <main class="content" id="content" tabindex="-1">${aiOffBanner()}${inner}</main></div></div>`;
}
const aiOffBanner = () => S.health && !aiOn() ? alertBox("warn", "No AI model is connected. Everything still works: sections are copied with names replaced, and drafts, documents and fixes are done by hand.") : "";

// ---------- Screens ----------
function viewStart() {
  const recent = (S.prompts || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 5);
  return pageHeader({ title: "What do you want to do?", desc: "Build a new Sarvam voice agent for a client, or fix one that is already running." }) +
  `<div class="grid2"><a class="card choice" href="#/improve"><div class="tile">${icon("wrench")}</div><h3>Improve an agent</h3><p>Fix an agent from feedback, a call transcript or a document.</p></a>
   <a class="card choice" href="#/create" data-act="new-create"><div class="tile">${icon("wand")}</div><h3>Create an agent</h3><p>Start from a proven agent or from scratch, and answer yes or no to each proposal.</p></a></div>
   <div style="margin-top:32px"><div class="row between" style="margin-bottom:12px"><h2>Recent agents</h2><a class="btn ghost s" href="#/improve">See all</a></div>${promptTable(recent, false)}</div>`;
}

const statusOf = p => p.live ? badge("ok", "check", `Live v${p.live.v}`) : p.pending ? badge("info", "loader", "Waiting for approval") : p.latest ? badge("", "pencil", `Draft v${p.latest.v}`) : badge("", "", "Empty");
function promptTable(list, paged = true) {
  if (!S.prompts) return `<div class="table-wrap"><table><tbody>${skeletonRows(4)}</tbody></table></div>`;
  return dataTable({ cols: ["Agent", "Type", "Status", "Created", ""], page: paged ? S.page : 1, per: paged ? 50 : 5,
    rows: list.map(p => { const href = `/#improve?prompt=${encodeURIComponent(p.id)}`;
      return `<tr class="link-row" data-href="${href}"><td><a class="row-link" href="${href}">${esc(p.name)}</a>${p.agent ? `<div class="muted sm">${esc(p.agent.name)}</div>` : ""}</td><td>${esc(p.agentType === "sales" ? "Sales" : "Collections")}</td><td>${statusOf(p)}</td><td class="muted">${fmtDate(p.createdAt)}</td>
       <td style="text-align:right"><a class="btn outline xs" href="/#improve?prompt=${encodeURIComponent(p.id)}&tab=changes">Add a fix</a></td></tr>`; }),
    empty: emptyState("bot", "No agents yet", "Create your first agent, or import live agents from Sarvam in All agents.", `<a class="btn" href="#/create" data-act="new-create">${icon("plus")}Create an agent</a>`) });
}

function viewImprove() {
  const q = (S.q || "").toLowerCase(), list = (S.prompts || []).filter(p => !q || `${p.name} ${(p.agent || {}).name || ""}`.toLowerCase().includes(q));
  return pageHeader({ title: "Improve an agent", desc: "Pick the agent to fix. Its page lets you add feedback, a transcript or a document, then fix everything in one new version." }) +
  `<div class="row" style="margin-bottom:16px"><input type="text" placeholder="Search agents" aria-label="Search agents" data-in="q" value="${esc(S.q || "")}" style="max-width:320px"></div>${promptTable(list)}
   <p class="muted sm" style="margin-top:12px">The agent page opens in the classic view while its new screens are built.</p>`;
}

function viewAgents() {
  if (!S.agents) return pageHeader({ title: "All agents" }) + `<div class="table-wrap"><table><tbody>${skeletonRows(3)}</tbody></table></div>`;
  return pageHeader({ title: "All agents", desc: "Every agent in your Sarvam workspace, newest first.", actions: `<button class="btn outline" data-act="sync">Refresh from Sarvam</button>` }) +
   dataTable({ cols: ["Agent", "Client", "Prompt in builder", ""], page: S.page,
     rows: S.agents.slice().reverse().map(a => { const href = a.promptId ? `/#improve?prompt=${encodeURIComponent(a.promptId)}` : `/#improve?agent=${encodeURIComponent(a.id)}`;
       return `<tr class="link-row" data-href="${href}"><td><a class="row-link" href="${href}">${esc(a.name)}</a></td><td>${esc(a.client || "")}</td><td>${a.promptId ? badge("ok", "check", "Imported") : badge("", "", "Not imported")}</td><td style="text-align:right">${icon("right")}</td></tr>`; }),
     empty: emptyState("bot", "No agents", "Connect Sarvam in Settings, then refresh.", `<a class="btn outline" href="/#agents">Connect Sarvam</a>`) });
}

function viewSettings() {
  const h = S.health || {}, sv = S.sarvam;
  const line = (label, ok, text) => `<tr><td>${esc(label)}</td><td>${ok ? badge("ok", "check", "Connected") : badge("warn", "alert", "Not connected")}</td><td class="muted">${text}</td></tr>`;
  return pageHeader({ title: "Settings", desc: "Connections this builder uses. Change them in the classic view or in the server's environment." }) +
   `<div class="table-wrap"><table><thead><tr><th>Connection</th><th>Status</th><th>Details</th></tr></thead><tbody>
    ${line("AI models", aiOn(), esc((h.llm || []).join(" → ") || "None: rule-based fallbacks only"))}
    ${line("Sarvam", sv && sv.hasToken && !sv.expired, sv ? esc(sv.hasToken && !sv.expired ? "Signed in. The sign-in lasts about 24 hours." : "Sign in from the classic Agents page.") : "Checking…")}
    ${line("Storage", h.db && h.db.ok, esc(h.db ? (h.db.kind === "file" ? "Local file (data/store.json)" : h.db.kind) : ""))}
   </tbody></table></div><div style="margin-top:16px"><a class="btn outline" href="/#agents">${icon("external")}Manage Sarvam connection</a></div>`;
}

// ---------- Router and events ----------
const VIEWS = { start: viewStart, improve: viewImprove, agents: viewAgents, settings: viewSettings, create: createView };
export function render() {
  const r = route(), act = document.activeElement, fid = act && act.dataset && (act.dataset.in || act.dataset.inc), pos = act && act.selectionStart;
  $("#root").innerHTML = shell(VIEWS[r]());
  document.title = `${TITLES[r]} · Prompt Builder`;
  if (fid) { const el = document.querySelector(`[data-in="${fid}"],[data-inc="${fid}"]`); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (_) { } } }
}
async function load() {
  const r = route(); S.page = 1; render();
  try {
    if (r === "start" || r === "improve") S.prompts = (await api("GET", "/prompts")).prompts;
    if (r === "agents") S.agents = (await api("GET", "/agents")).agents;
    if (r === "settings") S.sarvam = await api("GET", "/sarvam/status").catch(() => null);
  } catch (e) { toast(e.message); }
  render(); window.scrollTo(0, 0);
}

// Runs an async action with the button disabled and errors shown as a toast.
export async function run(el, fn) {
  if (el) el.disabled = true;
  try { await fn(); } catch (e) { if (e.name !== "AbortError") toast(e.message); } finally { if (el && el.isConnected) el.disabled = false; render(); }
}

const ACT = {
  logout: () => api("POST", "/logout").finally(() => location.reload()),
  menu: () => $("#shell").classList.toggle("open"),
  rail: () => { localStorage.pbRail ? localStorage.removeItem("pbRail") : localStorage.setItem("pbRail", "1"); render(); },
  page: el => { S.page = Number(el.dataset.p); render(); window.scrollTo(0, 0); },
  sync: el => run(el, async () => { await api("POST", "/agents/sync"); S.agents = (await api("GET", "/agents")).agents; toast("Agent list refreshed."); }),
  "new-create": () => resetCreate(),
};
document.addEventListener("click", e => {
  const a = e.target.closest("[data-act]");
  if (a) { const f = ACT[a.dataset.act] || createAct[a.dataset.act]; if (f) { if (a.tagName === "BUTTON") e.preventDefault(); f(a, e); } return; }
  const row = e.target.closest("tr[data-href]"); if (row && !e.target.closest("a,button")) location.href = row.dataset.href;
  if (!e.target.closest(".side,.menu-btn")) { const s = $("#shell"); if (s) s.classList.remove("open"); }
});
document.addEventListener("input", e => { const el = e.target;
  if (el.dataset.in === "q") { S.q = el.value; S.page = 1; render(); return; }
  createInput(el, e);
});
document.addEventListener("change", e => createInput(e.target, e));
window.addEventListener("hashchange", load);

// ---------- Sign in ----------
function loginView(err) {
  $("#root").innerHTML = `<div class="auth"><form class="card stack" id="login"><div class="row"><span class="logo-tile">${icon("wand")}</span><b style="font-size:16px">Prompt Builder</b></div>
   <div><h1 style="font-size:22px;margin:0;font-weight:600;letter-spacing:-0.02em">Sign in</h1><p class="muted" style="margin:4px 0 0">Build and improve Sarvam voice agents.</p></div>
   ${err ? alertBox("err", esc(err)) : ""}
   <label class="field"><span>Email</span><input type="email" name="email" autocomplete="username" required></label>
   <label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
   <button class="btn l" style="width:100%">Sign in</button></form></div>`;
  $("#login").addEventListener("submit", async e => { e.preventDefault(); const f = new FormData(e.target);
    try { await api("POST", "/login", { email: f.get("email"), password: f.get("password") }); boot(); } catch (x) { loginView(x.message); } });
}
async function boot() {
  try { S.me = (await api("GET", "/me")).user; } catch (e) { return loginView(); }
  S.health = await api("GET", "/health").catch(() => null);
  load();
}
boot();
