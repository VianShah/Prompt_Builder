# Prompt Builder for Sarvam voice agents

A web app, run as its own Render service, for improving the collections voice agents that run on Sarvam. It talks to Sarvam directly. Nothing else has to be running. With it you can:

- **Refresh** the agent list from your Sarvam workspace and **load** each agent's committed prompt (regrouped into 13 standard sections, never reworded).
- **Review calls**: every call per agent by date, with transcript and synced audio. Flag what went wrong and what should have happened.
- **Improve** a prompt from those flags or from UAT, founder or client feedback (text, Excel, CSV or Word). Each item is mapped to the section and block that causes it, then fixed with an AI draft or by hand.
- **Review and approve** versions. The review lists every change by section and line, marked Added, Removed, Modified or Replaced. The engineer who built the agent approves it (`SELF_APPROVE=true`, the default); set it to `false` to require a second person.
- **Take it live.** **Push and go live** writes only the changed passages into the agent through Sarvam's MCP server (dry run first) and commits a new Sarvam version. Push to the UAT agent first if one is linked. **Roll back** commits an older version's prompt again as a new Sarvam version.
- **Create** agents by cloning, or from the block and module library.

## Front end

The front end is in `web/` and served at `/`. It follows the VOIZ design system: black buttons, one blue accent (#0e5fa6), Instrument Sans and JetBrains Mono (bundled in `web/fonts/`, SIL Open Font License), light theme only. It is plain HTML, ES modules and CSS with no build step, and uses the same API and sign-in.

- **Start**: two choices, Improve an agent or Create an agent, plus recent agents.
- **Create an agent**: Client, Source, Resources, Knowledge base and tools, Review. Source is a working agent (ranked in plain code: best practice, same bucket, shared words) or from scratch with standard questions. Approved best sections replace the source's version of that section. Review is a stack of yes/no cards with the evidence for each; compliance cards are never accepted in bulk. Saving creates a draft and opens its agent page.
- **Tools**: knowledge base query, end call, voicemail and call screener, transfer to a person and log disposition are written into the prompt as instructions.
- **Call transcripts** (Resources step) are read by AI when the proposals are built: greeting, introduction, phrases, negotiation and objection handling, each marked as what worked or what didn't, with a short quote. Phone numbers, emails, PAN and links are masked in code before anything is sent (`maskTranscript` in `server/lib/libraryTasks.js`), and customer names become `{{customer_name}}`. Any proposal with coercive wording (police, legal action, telling the employer or family...) is flagged for an RBI Fair Practices Code check and is never accepted in bulk.
- **Sarvam tools** (Agents menu): sets tools on an agent's linked UAT agent only. The editable fields are read from Sarvam's own `configure_agent` schema (nothing is guessed), every change is a dry run first, and nothing is committed from here. Only approvers and admins can write.
- **AI is used only** to tailor sections to the client, to write a first draft from scratch, to read call transcripts into proposals, and to read documents into knowledge base facts. With no AI model everything still works by hand.
- **Improve an agent**: one page per agent (`#/agent?prompt=ID`) with the version stepper Draft, Waiting for approval, Approved, Live (send, approve and reject from here) and three tabs. Fixes: add feedback notes (one per line, placed by AI or by keyword rules) or a call transcript (AI finds the mistakes; tick the ones to add), fix the section if needed, then fix up to 12 in one new version (AI). Prompt: read it, or edit the whole text by hand into a new draft. History: every version. Calls: the agent's Sarvam calls by date (IST), then one call with its recording and transcript. Flag agent lines with what happened and what should have happened, then add them as notes (no AI) or diagnose them into fixes (AI). "Review the whole call" (AI) gets the flagged lines as hints, and its mistakes can be added to Fixes. Release: push to the UAT agent, and for approved versions preview the push (only changed passages, before and after) then push to Sarvam and go live; when the prompt is not linked, mark it live with the Sarvam version number. History: compare any two versions (line diff, no AI) and roll back to an earlier live version. Test (optional): regression tests and the Sarvam text test.
- **Reference**: Library (tick the agents to learn from, learn, approve best sections and rules, search), Built-in blocks (layers and every block with sample text) and How it works.
- **Approvals** (Build menu): every version waiting for approval across agents, and approved versions not yet live; approve or reject from the list.
- **Compare agents** (Agents menu): two agents' live prompts line by line (no AI), with an optional AI summary of the differences and their risk.
- **Backup** (Settings): download every agent's newest prompt as one JSON file; restore from it after the server loses its data. Restored prompts come back as drafts.
- **Send a shared fix to other agents** (Fixes tab, on an applied fix marked for every agent): pick the agents; each gets a draft with the fix worked into its own wording (AI). Approvers only.
- **Lost fixes and rebuild** (agent page): a warning when a pushed fix was undone by a later commit in Sarvam, with Restore in a new draft; when a push is refused because Sarvam has moved on, Rebuild on the newest Sarvam version moves only this version's own changes.
- **Settings**: Sarvam sign-in (including the manual and copied sign-in for addresses Sarvam hasn't allow-listed), refreshing the agent list and importing every prompt. All agents can import one agent's prompt.
- **Agent page, Settings tab**: link the prompt to its Sarvam agent; UAT agent, kind, bucket, best practice and template; voice, pace, pitch, languages and variables (saved as a new draft version).
- **Prompt tab**: Tighten the wording (AI suggests changes, you pick) and Add knowledge base and tidy up (AI rewrites once with the saved facts and FAQs; review before saving).
- **Library**: review, change and confirm the structure (sections in order), or have AI suggest it from the ticked agents.

## How it connects

```
Prompt Builder (this service)
   ├── Sarvam Voice Agents MCP   read/write prompts, clone, commit (sign-in lasts ~24 hours)
   ├── Sarvam analytics REST     calls, transcripts, recordings (SARVAM_API_KEY, doesn't expire daily)
   ├── Render Postgres           prompts, versions, feedback, tests, modules, audit
   └── Claude (Bedrock) → GLM → Gemini   mapping, fix drafts, reviews
```

There is no Kollect connection. Going live commits a new Sarvam version, and the agent runs its newest committed version. Roll back commits an older version's prompt again as a new version.

## Deploy on Render

1. Push this folder to GitHub. In Render choose **New → Blueprint**; `render.yaml` creates the web service and a Postgres database.
2. Add the environment variables listed in `.env.example`: `BUILDER_USERS`, `SARVAM_ORG_ID`, `SARVAM_WORKSPACE_ID`, `SARVAM_API_KEY`, `AWS_BEARER_TOKEN_BEDROCK` (and optionally `GEMINI_API_KEY`, `GLM_BEDROCK_API_KEY`). `DATABASE_URL` and `SESSION_SECRET` are wired automatically.
3. Open the service URL, sign in, then sign in to Sarvam (below) and click **Refresh** on the Agents page.

The database starts empty and its table is created on first start. To bring over local work, see "Copy your local data to Render".

## Deploy on Vercel

`vercel.json` publishes `web/` and `shared/` as static files and runs the server as one function (`api/index.js`). Keep the project's Root Directory at the repo root.

1. Import the repo. In the project's **Storage** tab, create a Postgres database (Neon, for example) and connect it. It must set `DATABASE_URL` or `POSTGRES_URL`.
2. Under **Settings > Environment Variables**, add `BUILDER_USERS`, `SARVAM_LLM_API_KEY`, `SARVAM_API_KEY`, `SARVAM_ORG_ID` and `SARVAM_WORKSPACE_ID`. `SESSION_SECRET` is recommended; without it, the sign-in key is derived from the database address.
3. Redeploy. `/healthz` names any required setting that is still missing.

What differs from Render:

- **Background jobs** (Import all prompts, Learn from agents, spreading a fix) work in turns of up to 5 minutes. Progress is in the database, and the open page keeps the job going. If you close the page, the job carries on when you open it again.
- **Module library** lives in the database. It starts as a copy of the `module-library` branch if `GITHUB_TOKEN` is set, else of `library/`. Later saves are not committed to GitHub.
- **Sarvam sign-in** uses the same three steps as on Render, below.

## Connecting Sarvam on Render

Sarvam's sign-in only returns to `localhost` unless Sarvam has allow-listed the address, so the normal **Connect Sarvam** button fails on a Render URL. On any address that isn't localhost, the Agents page shows a three-step sign-in that needs no allow-listing:

1. Click **Open Sarvam sign-in** (new tab) and approve.
2. The tab then lands on a page that can't be reached (`localhost:8976`). That's expected. Copy the whole address from its address bar.
3. Paste it into the box on the Agents page and click **Connect**. The address holds a one-time code that stops working once used.

Alternatives: ask Sarvam to allow-list `https://<your-service>.onrender.com/api/sarvam/callback` (then the normal button works), or sign in on your own computer, run `npm run export-sarvam`, and paste the line it prints under "Or use a login made on your own computer". Don't use the same login in both places at once.

The Sarvam login lasts about 24 hours and can't be renewed, so repeat the sign-in daily. Only two things need it: reading and pushing agent prompts, and the audio-synced transcript.

### Calls without the daily login

Set `SARVAM_API_KEY` (Sarvam > Voice Agents > Settings > API key) on Render. The Calls tab then lists calls, shows transcripts and plays recordings through that key, with no daily sign-in and without Kollect. It can't read prompts.

### Load all prompts

After signing in, **Load all prompts** on the Agents page copies every agent's committed prompt in the background, with a progress bar. It stops cleanly if the login lapses.

### Screens

- **Agents:** one list with search; unlinked new prompts are listed too. **+ New agent** opens New prompt; Refresh, Load all prompts and Compare are under ⋯.
- **Agent page:** tabs **Calls**, **Prompt**, **Fixes**. A bar above the tabs shows where the newest version is (Draft → Test → Approve → UAT → Live) with one main button for the next step. Settings, History and rollback, Test a version, the prompt actions (knowledge base and tidy up, Optimize, copy, download) and the agent actions are under ⋯.
- **Fixes:** **+ Add input** takes notes or a file, a transcript, or sends you to a call recording on the Calls tab. Every mistake lands in one list; **Fix all N in one version** drafts them together. Regression tests and the Sarvam text test are on the Test step; past items are on History.
- **Library:** structure and rules per agent type (below). **Approvals:** review and push. Under Reference: **Built-in blocks** (the blocks that ship with the builder) and **How it works**.
- **AI off:** with no AI model key, one banner says so and the AI buttons are hidden; keyword placement and hand edits still work.

### Knowledge base from documents

Drop files or whole folders when adding a Knowledge base section in New prompt (or *Add from documents* on the Library page). Supported:

| Type | How it's read |
|---|---|
| Excel / CSV (every sheet) | FAQ sheets (question and answer columns) and two-column fact sheets go straight in; other sheets are read by the AI |
| Word, text, Markdown, JSON, HTML | Read by the AI |
| PDF with text | Read by the AI |
| **Scanned PDF**, **pictures** (JPG, PNG, GIF, WebP) | Each page or picture is read by **Claude** (vision), which returns the text, tables, fees and conditions it sees |
| **PowerPoint** (.pptx) | Slide text and speaker notes are read directly; pictures inside slides are read by Claude |

Pictures and scans need **Claude on Bedrock** (`AWS_BEARER_TOKEN_BEDROCK`); the GLM and Gemini fallbacks are text only. Without it those files are listed with a clear message and everything else still imports. Pictures are shrunk before upload; at most 40 pictures or scanned pages are read per import (and 8 per call). **Videos and audio aren't read yet.** Everything found is shown for review; nothing is added until ticked.

### Library and New prompt

Each agent type (**Collections**, **Sales**) has its own library, on the **Library** page:

1. **Structure:** the Greeting plus the sections every prompt of that type has, marked required or optional. *Derive from agents* reads the live agents' prompts and proposes it; *Draft from documents* does the same from client documents (for a type with no live agents yet). An approver confirms it. It's saved as `library/skeletons/<type>.json`.
2. **Rules:** *Build from agents* reads every live agent of the type, splits each prompt into rules by section, merges near-duplicates across agents (keeping the other wordings), and saves them as draft entries that record which agents use them. *Add from documents* drafts rules from client documents. Engineers approve entries on their module page. Collections also lists the builder's built-in blocks in each section.

Set each agent's type under **Agents and their type** on the Library page. Linking a New prompt to a Sarvam agent gives that agent the prompt's type.

**A type with no library yet** (e.g. the first sales agents) isn't blocked: New prompt uses the standard structure for that type, and Review offers **Draft the sections with AI** (from the client details and any documents added), marking missing details `[CONFIRM: …]`. Once those agents are live, *Derive from agents* and *Build from agents* turn them into the library.

**New prompt** has four steps. Every rule, wherever it comes from, is tailored to the client and arrives in Review as a proposal to accept, edit or reject. Review and Knowledge base open once a source has been chosen.
1. **Client:** type, client name and objective (required), agent name, prompt name (optional), product, policy notes, languages and voice. Collections also sets the bucket (who is called), the **persona and pressure style** (chosen on its own: any bucket can take any persona) and the consequence and benefit lines this lender allows (used in any bucket once ticked).
2. **Source:**
   - **Recommended from the library** (default): the AI scores every library rule per section against the objective, product, persona and languages (a fit score with a reason), picks the best, tailors them, and writes a new rule where the library's best fit is weak (marked *AI-written*, never as library).
   - **A template or live agent:** cards show how well each matches the client (from its Library profile). Its rules and greeting are copied, the other client's names replaced, and every rule rewritten for this client; the AI marks each one *fits*, *check this* or *suggests dropping*, with the reason. The text before tailoring stays one click away (**Original**).
   - **Clean slate:** empty sections, each showing its best library rules for the objective, one click to add (and tailor).
3. **Review:** every rule shows its kind (compliance, questionnaire, objection handling, negotiation, persona, flow, closing…) and can be filtered by it. **Accept**, **Reject** (kept greyed, with Undo) or **Edit**; **Rewrite with AI**, **Show the original** and **Move up** are under each rule's ⋯. A rewrite is saved to the library as a variant only if you tick that box. A bar at the top counts what's open (rules to review, empty required sections, checks) with **Go to the first**; bulk buttons accept the ones the AI says fit or reject the ones it would drop. Bulk accept never takes compliance rules: each is accepted on its own. **Recommend from library** can be run any time. Checks flag an empty greeting, unfilled `[[placeholders]]`, unknown `{{variables}}`, a rule that names another client, and open questions, each with its own fix. They never block saving: open items are kept with the draft.
4. **Knowledge base:** add product and compliance documents (files, folders or pasted text). Product facts and FAQs go into this agent's knowledge base; **Turn these documents into rules** sends compliance and policy rules to Review as proposals. Name and describe the knowledge base (the agent picks a knowledge base by these), **Download for Sarvam (.md)** to attach in the agent's Settings, and the lookup section (when to call the knowledge base query tool with `knowledge_base` and `query`, how to answer, what to say when nothing comes back) is written into the prompt. The knowledge base is saved with the draft, and **Add knowledge base and tidy up** on the agent page starts from it.

Rejected rules are left out of the saved prompt. In any empty box with an "e.g." example, **Tab** puts the example in.

**Best sections.** When you extract best practices, the builder also keeps the best whole version of each section. For every section it compares how each ticked agent wrote it and picks one, with a reason. If the AI can't compare them, it keeps the most complete version and says so. Other lenders' names, links and numbers become placeholders. Each pick is saved as a draft module (`C-BEST-<SECTION>` or `S-BEST-<SECTION>`). A later, different pick becomes a new version. The **Best sections** panel on the Library page lists them; an approver opens each one (**Read and approve**) and approves it. New agent offers only approved versions: step 2 (Source) lists them under **Proven sections from the library**, all ticked until you untick them. Each ticked section replaces what the source gives for that section, is tailored to the client, and arrives in Review as one proposal to accept. Best sections are kept apart from the rule entries, so they never show up as single rules.

**Library cards.** Best-practice agents are cards showing persona, buckets, languages, voice and objective, filterable by each and by pressure line. Click a card for the full profile (objective, how it drives the call, persona and tone, product, buckets, pressure lines, the rules it abides by), read by the AI from its prompt or edited by hand, and **New prompt from this agent**. Library rules show their kind and the persona of the agents they came from, with filters for both.

**Older agents are unchanged.** The persona-led firmness and any-bucket pressure lines apply to agents built with New prompt from this release. Agents built before keep the bucket's firmness and the bucket limits on pressure lines.

### Module library (in git)

Library entries are JSON files in `library/modules/<MODULE-ID>/<version>.json` and structures in `library/skeletons/<type>.json`, not in the database.

- **On Render:** set `GITHUB_TOKEN` (fine-grained token, *Contents: read and write* on this repo only) and `GITHUB_REPO`. The builder reads the library from the `module-library` branch at start, and every module save, approval or delete is a commit there. It's a separate branch so a module save doesn't redeploy the service. Merge `module-library` into `main` whenever you want the library in `main`.
- **On your computer:** leave `GITHUB_TOKEN` empty. Modules are written to `library/modules/` in this folder; commit them like any other change.
- Modules saved in the database before this change are copied into the library once, the first time it starts empty.
- If GitHub can't be reached at start, the builder still runs, but the Modules page shows the error and saving modules is refused until a restart.

### Copy your local data to Render

Render's database starts empty. To bring over your local prompts, versions, feedback, tests and modules (never the Sarvam login):

```bash
DATABASE_URL="<External Database URL from Render>" npm run import-local            # dry run
DATABASE_URL="<External Database URL from Render>" npm run import-local -- --apply  # do it
```

Nothing deployed is overwritten unless you add `--replace` (see the top of `scripts/import-local-data.js`).

## First week of use

1. Sign in to Sarvam, click **Refresh**, then **Load all prompts**.
2. **Calls**: pick an agent and dates, flag mistakes, then use the fix flow to draft one combined fix.
3. **Approvals**: open **See changes**, read the change list, approve, then **Push and go live** (UAT first if linked).
4. If something goes wrong, click **Roll back to this** on the previous live version. It commits that version's prompt again in Sarvam.

## Local development

```bash
npm install
cp .env.example .env          # leave DATABASE_URL empty to use data/store.json
npm run dev                   # http://localhost:3002
```

## Layout

```
server/
  app.js              Express app, auth gate, static files (used by index.js and api/index.js)
  index.js            Starts the app (npm start)
  config.js           Env (users, Sarvam, LLMs)
  db.js               Document store: Postgres (docs table, jsonb) or a JSON file locally
  auth.js             Signed-cookie sessions; roles editor/approver/admin
  lib/sarvam.js       Sarvam MCP client (prompts, clone, commit)
  lib/sarvamRest.js   Sarvam analytics REST (calls, transcripts, recordings)
  lib/llm.js          Claude (Bedrock) → GLM 5 → Gemini JSON completions with fallback (LLM_ORDER)
  lib/libraryStore.js Module library as JSON files in git (GitHub API on Render, local files otherwise)
  lib/jobs.js         Background jobs that carry on after a restart or a cut-off
  lib/aiTasks.js      Prompts for mapping, drafting, review, KB, import grouping (+ rule fallbacks)
  routes/agents.js    Refresh, load prompts, calls, import
  routes/prompts.js   Prompts, versions, approvals, go-live, push, audit
  routes/feedback.js  Feedback items, mapping, drafts, apply
  routes/ai.js        Review and KB drafting
shared/
  blocks.js           Built-in blocks, presets, layers (used by server and browser)
  promptcore.js       Assembly, markdown, validation, diff, feedback and import heuristics
web/                  index.html, css/app.css, fonts/, js/ (app, create, improve, calls, versions, reference, admin, ui)
scripts/              import-local-data.js, export-sarvam-token.js
```

## Security notes

- Every `/api` route needs a signed-in user. Passwords live only in `BUILDER_USERS` on Render, never in the database.
- Prompts can contain client names and policy details. Share the service URL only with the team.
