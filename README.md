<div align="center">

<img src="docs/assets/jade-banner.png" alt="Jade 2.1: the agent that thinks like a team. A jade gem with a J monogram, drawn in halftone dots." width="100%">

# Jade

**A senior full-stack engineer for Claude Code — one agent, many skills, always with OpenSpec.**

Implements and reviews front end (React, Next.js, TypeScript) and back end (APIs,
data, queues) with a focus on quality, scalability, security, performance and
UI/UX — with real context from Jira, Confluence, GitHub and Figma, spec-driven by
OpenSpec, and evidence criterion by criterion.

<sub>Version 2.6.2 · Claude Code · Codex · Cursor · Copilot · Windsurf · Gemini CLI · Cline · Kiro</sub>

**[Documentation site →](https://julianoalvescode.github.io/jade-agent/)**

</div>

---

## What is Jade

Jade is one engineering playbook delivered two ways:

1. **Skills** that make your AI client (Claude Code, Codex, Cursor, Copilot, Windsurf, Gemini CLI, Cline, Kiro) work like a senior full-stack engineer: investigate first, reuse what exists, follow OpenSpec, and finish with evidence.
2. **The `jade` CLI**, a terminal app that runs the same flows with its own screen (HUD, phase tracker, team panels). It uses the AI you already log in to, or an API key.

## Quick start

| Which path is for me? | You need | Time |
| --- | --- | --- |
| **(a) Install the skills into my AI client** and keep using that client as usual | Python 3.10+, Git, one supported client | 2 min |
| **(b) Use the `jade` CLI with the AI I already log in to** (Claude Code, Codex or Kiro), no API key | Python 3.10+, Git, that CLI logged in | 3 min |
| **(c) Use the `jade` CLI with an API key** (Anthropic or OpenAI) | Python 3.10+, Git, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` | 3 min |
| **(d) Use Jade Desktop**, a Windows app with a chat window | Python 3.10+, one AI logged in | 2 min |

Start with the clone (all paths):

```bash
git clone https://github.com/julianoalvescode/jade-agent.git
cd jade-agent
```

**(a) Skills in your client.** Replace `claude-code` with `codex`, `cursor`, `github-copilot`, `windsurf`, `gemini-cli`, `cline` or `universal` (Kiro). Add `--core-only` to skip the community skills and the network.

```powershell
# Windows PowerShell
python scripts\install.py claude-code --project C:\path\to\my-project
```

```bash
# macOS / Linux / Git Bash / WSL
bash scripts/install-skills.sh claude-code --project /path/to/my-project
```

Open the client in that project and ask: `Use the Jade agent. List the Jade skills you can see.` Every client, update, uninstall, OpenSpec, connectors and `jade.project.json`: [docs/install.md](docs/install.md).

**(b) CLI with the AI you already use.** Log in to at least one: `claude auth login`, `codex login` or `kiro-cli login`.

```powershell
# Windows PowerShell
.\scripts\jade.cmd doctor     # shows which AIs are online
.\scripts\jade.cmd            # asks which one to use, then opens the session
```

```bash
# macOS / Linux / Git Bash / WSL
bash scripts/jade doctor
bash scripts/jade
```

**(c) CLI with an API key.**

```powershell
$env:ANTHROPIC_API_KEY = "your-key"        # or OPENAI_API_KEY
.\scripts\jade.cmd --backend api run "say hello and list the repo root" --max-cost 0.05
```

```bash
export ANTHROPIC_API_KEY=your-key          # or OPENAI_API_KEY
bash scripts/jade --backend api run "say hello and list the repo root" --max-cost 0.05
```

Everything about the CLI (PATH, picker, logins, permissions, costs, troubleshooting): [docs/cli.md](docs/cli.md).

## Where to read next

| I want to | Read |
| --- | --- |
| Install skills in a client, update, uninstall, set up connectors | [docs/install.md](docs/install.md) |
| Use the `jade` CLI | [docs/cli.md](docs/cli.md) |
| Use Jade Desktop (Windows app) | [docs/desktop.md](docs/desktop.md) |
| Connect Jira, Confluence, GitHub, Figma | [docs/connectors.md](docs/connectors.md) |
| See the site | [julianoalvescode.github.io/jade-agent](https://julianoalvescode.github.io/jade-agent/) |
| Understand the design | [ADR 0001](docs/adr/0001-jade-cli.md), [ADR 0002](docs/adr/0002-bridge-backends.md) |

## Why Jade

Jade **is not a screen generator**. She is a senior full-stack engineer who
investigates before editing, reuses what the project already has, respects the
existing stack and never declares done without evidence. A single agent
(`jade`) preloads only `jade-workflow` and `jade-openspec`, and **discovers the
other skills on demand**, according to the task impact — no subagents, no wasted
context.

> [!NOTE]
> **One agent, many skills.** Only `jade-workflow` (the core) and `jade-openspec`
> (the spec-driven flow) are preloaded. UI, Figma, back end, delivery, tests and
> security load as separate skills only when the task needs them.

## Own skills

| Skill | Role |
| --- | --- |
| **`jade-workflow`** | Operating core: pillars, start, routing and evidence-backed delivery. Preloaded. |
| **`jade-openspec`** | 🆕 Mandatory OpenSpec flow: explore, propose, apply, verify and archive with Jade's rules. Preloaded. |
| **`jade-frontend`** | Front-end engineering: UI recon, reuse, 8-point grid, web performance and UX. |
| **`jade-backend`** | 🆕 Back-end engineering: API, data and migrations, scalability, OWASP API security, performance and observability. |
| **`jade-figma-to-code`** | Coordinates Figma → code with selective reading, component reuse and token economy. |
| **`jade-backend-contract`** | Optional/lazy: validates the front ↔ back contract (endpoint, request, response, types) via `contract-first`. |
| **`jade-delivery`** | Jira, Confluence, GitHub and cross-repo contracts, without duplicate records. |
| **`jade-test-scenarios`** | 🆕 Complex test scenarios: decision tables, state transitions, concurrency, failure, security; maps each to unit, integration, contract or E2E; full E2E journeys with screenshots, video and trace as evidence, and a PDF test report with them attached. |
| **`jade-memory`** | 🆕 Project memory in SQLite, one database per repository (shared by its Git worktrees) at `.jade/memory/memory.db`, full-text search: facts, decisions, user corrections, glossary and open questions, each with a source and a date; refuses secret-like text; Markdown export for review; lexical RAG (`rag.py`) over docs, specs and code with cited `path:line` passages. |
| **`jade-token-economy`** | 🆕 Spend fewer tokens: memory, saved flows and RAG before reading; `rtk` for noisy commands; narrow reads and checks; lean, cache-friendly context; a handoff before ending. |
| **`jade-team`** | 🆕 Jade as a whole team: picks roles by risk (Tech Lead, Front end, Back end, UX/UI, Security, Observability, DevOps, SRE, QA, Scrum Master), runs a multi-role review with findings by severity, hands off between roles and settles conflicts in a fixed order. |
| **`jade-architecture`** | 🆕 Tech lead: when a change needs an ADR, ADR template, design review by quality attribute, cross-team contract checklist and a tech-debt record. |
| **`jade-ux-ui`** | 🆕 UX/UI review with severity scale, keyboard walk, WCAG 2.2 AA, states, content and forms; U.S. text wins over Figma for labels, with a deviation log. |
| **`jade-security`** | 🆕 AppSec: threat-model-lite, secure review by boundary, dependency and supply chain check, LLM/agent features, LGPD basics, triage with severity and fix; authorized scope only. |
| **`jade-observability`** | 🆕 What to instrument for each change (OpenTelemetry, structured logs, RED/USE, Web Vitals), signal naming, what must never be logged, and how to prove it. |
| **`jade-devops`** | 🆕 CI/CD and release review: pipeline security, containers and IaC, rollout and rollback, PR and release readiness, reading pipeline and deploy status live. Never deploys on its own. |
| **`jade-sre`** | 🆕 Reliability: SLOs and error budgets, change risk review, resilience, runbooks, incidents and blameless postmortems. |
| **`jade-agile`** | 🆕 Scrum Master and refinement: ticket readiness, questions for the PO, story slicing, bug root-cause classification and status notes; read-only on tickets by default. |
| **`frontend-quality-gate`** | Full-stack evidence gate: `PASS`/`FAIL`/`BLOCKED`/`NOT RUN`/`N/A` (name kept for compatibility). |

Plus **21 community skills** (pinned by commit in `skills-lock.json`)
complement Jade's own rules: `ui-recon`, `spacing-system`,
`contract-first`, `figma-design-to-code`, `react-hook-form`, `state-management`,
`owasp-security-check`, `systematic-debugging`, among others.

## Pillars

| Pillar | Front end | Back end |
| --- | --- | --- |
| Quality | Strict TypeScript, behavior tests, review | Project layers, unit and integration tests |
| Scalability | Reusable components, pagination, virtualization | No local state, idempotency, queues, cache, limits |
| Security | XSS, tokens, CSP, OWASP client-side | BOLA/IDOR, mass assignment, injection, SSRF, secrets |
| Performance | Web Vitals (LCP, INP, CLS), bundle, waterfalls | N+1, indexes, `EXPLAIN`, timeouts, pool |
| UI/UX | Design system, 8pt grid, states, WCAG 2.2 AA | Clear errors and correct HTTP statuses |

## 📐 Always with OpenSpec (`jade-openspec`)

Every Jade invocation runs inside [OpenSpec](https://github.com/Fission-AI/OpenSpec).
OpenSpec defines **what** to build; Jade's skills define **how**.

| OpenSpec phase | What Jade does |
| --- | --- |
| explore | Investigates the repo and compares options on the five pillars; no code |
| propose | Writes `proposal.md`, delta specs, `design.md` (with one line per pillar) and `tasks.md` |
| apply | Implements tasks in order with the right skills; ticks a task only with evidence |
| verify | Runs `frontend-quality-gate` against every requirement and scenario |
| sync / archive | Only after the gate is `READY` and the user agrees |

Questions and reviews use explore. Any code change, even a small fix, gets a
change. If `openspec/` is missing and the CLI exists, Jade runs `openspec init`.
If the CLI is missing, Jade asks you to install it
(`npm install -g @fission-ai/openspec@latest`) and writes the artifacts by hand
in the same structure meanwhile. Jade does not commit `openspec/` unless the
project already versions it or you ask.

## 🎨 Figma → code (`jade-figma-to-code`)

Triggered automatically when the request includes a Figma frame, node or URL
("implement this screen", "convert this node to React", "match the UI to the
design"). It coordinates the flow without rewriting the official skills:

```
A. Discovery       → identify the exact node (requires node-id)
B. Project Mapping → ui-recon: map existing component/token
C. Extraction      → figma-design-to-code: get_design_context (1 call)
D. Implementation  → production code on the real stack + 8pt grid
E. Validation      → targeted lint/types/tests + visual comparison
F. Delivery        → evidence-backed summary and real open items
```

### Token economy in three levels

| Level | Reads | Stops when |
| --- | --- | --- |
| **1 — minimal** | stack, conventions and candidates via **symbol/name/import search** + 1 node call | enough to map |
| **2 — specific** | only the feature and node files (excerpts, not whole files) | the implementation is covered |
| **3 — expanded** | extra dependencies (subnodes, API contract) **only with proven need** | — |

Firm rules: never load the whole Figma file, one MCP call per node (reusing the
context), never reread an unchanged file, short outputs. **Never** sacrifice
correctness, security or visual fidelity for tokens.

### Stack-agnostic

Jade **detects** the framework, TS/JS, UI library, design system, styling
(Tailwind, CSS Modules, Styled Components, shadcn…), state, tests and lint — and
**the project's existing pattern beats the agent's preferences**. If a `Button`,
`Input` or `Modal` already exists, she reuses it before creating one.

## 🔌 Front ↔ back contract (`jade-backend-contract`)

An **optional** skill with **lazy loading**: loaded only when the task touches an
API boundary — a Figma screen that consumes an API, a Jira ticket with endpoints,
changes to services/requests/responses/DTOs, auth/authz, or an explicit contract
check request. It is **not** loaded for purely visual tasks (CSS, layout,
responsiveness, static components).

It coordinates the community skill [`contract-first`](https://skills.sh/affaan-m/ecc/contract-first)
(source of truth and verification) with Jade's cross-repo discovery:

1. detects the back-end repo (via `jade.project.json`, instructions, Jira/Confluence
   links and Jade's GitHub integration);
2. locates **only** the task's endpoints (route/symbol search);
3. picks the source of truth (OpenAPI, GraphQL Schema, JSON Schema; otherwise the
   real implementation, with a confidence level);
4. compares the front end's endpoint, request, response and TS types with the
   contract and **reports mismatches** — without inventing contracts. When the back
   end is in scope, `jade-backend` implements both sides.

Stacks: Java/Spring Boot, Node (Express, NestJS, Fastify), REST + OpenAPI/Swagger,
GraphQL. Back end unreachable → `BLOCKED` with the possible checks, without
simulating approval.

## Jade CLI

`jade` is a standalone terminal agent (Python stdlib only) that runs Jade's flows on top of your existing **Claude Code, Codex or Kiro login (no API key)**, or with an API key: memory, OpenSpec, the critical team lifecycle and the quality gate, in a cyberpunk terminal UI. Every time you start it, it shows which AIs are connected and lets you choose:

![Jade CLI uplink picker](docs/assets/cli-picker.png)

![Jade CLI bridged to Codex](docs/assets/cli-bridge.png)

Setup, logins, permissions and troubleshooting: [docs/cli.md](docs/cli.md) · [ADR 0001](docs/adr/0001-jade-cli.md) · [ADR 0002 (backends)](docs/adr/0002-bridge-backends.md)

## Jade Desktop

A Windows, macOS and Linux app with a chat window, like the Claude or ChatGPT desktop apps, on the same engine as the CLI. It uses your Claude Code, Codex or Kiro login, or an API key; shows the UPLINKS picker, the team lifecycle stepper, tool calls, diffs with Approve and Reject, and the team verdict. Hardened Electron (sandbox, context isolation, strict CSP, no remote content, auto-update off).

![Jade Desktop 2.6: chat, side panel with a diff, and the Projects rail](docs/assets/desktop-hero.png)

Download `Jade.Setup.<version>.exe` (per-user installer) or `Jade.<version>.exe` (portable) from [GitHub Releases](https://github.com/julianoalvescode/jade-agent/releases), install Python 3.10+, log in to one AI and run it. On macOS use `Jade-<version>-arm64.dmg` (Apple Silicon) or `Jade-<version>-x64.dmg` (Intel). On Linux (x64) use `Jade-<version>-x86_64.AppImage` or `jade-desktop_<version>_amd64.deb`. The builds are unsigned for now: SmartScreen asks you to confirm, and on macOS you right-click Jade.app and choose **Open** the first time. Build from source: `cd desktop && npm ci && npm run build:win` (`build:mac` on a Mac, `build:linux` on Linux). Details: [docs/desktop.md](docs/desktop.md) · [ADR 0003](docs/adr/0003-jade-desktop.md)

## Install in your project

Requirements: **Python 3.10+** and **Git**. The full install needs network access
to fetch the manifest commits; Node/npm are not needed to install Jade (only to
install the OpenSpec CLI).

```bash
# full install (19 own skills + 21 community skills)
bash /path/jade-agent/scripts/install-skills.sh claude-code --project /path/my-project

# only the 19 own skills, no network
bash /path/jade-agent/scripts/install-skills.sh claude-code --project /path/my-project --core-only

# update while preserving differing files (backup in .jade/backups/)
bash /path/jade-agent/scripts/install-skills.sh claude-code --project /path/my-project --replace
```

On Windows PowerShell call the installer directly: `python scripts\install.py claude-code --project C:\path\my-project`. Per-client folders, update, uninstall: [docs/install.md](docs/install.md).

The installer does **not** change `CLAUDE.md`, `AGENTS.md`, `.mcp.json` or personal
configuration: conflicts are reported before writing. It also accepts `codex`,
`cursor`, `github-copilot`, `windsurf`, `gemini-cli`, `cline` and `universal` —
those modes install into `.agents/skills` (or equivalent) and write `JADE.md`.

## Configure and use

1. Copy `jade.project.example.json` to `jade.project.json` and fill in the known repos,
   documents and environments (empty fields = unknown, not a contract).
2. Reuse the authenticated connectors — Jira/Confluence, GitHub and **Figma**. See
   [docs/connectors.md](docs/connectors.md). The MCP example has no credentials.
3. Install the OpenSpec CLI and run `openspec init` in the project (or let Jade do it).
4. Open a Claude session in the project and ask.
5. Calling Jade from your own orchestrator? Use the prompt template in
   [docs/orchestrator-prompt.md](docs/orchestrator-prompt.md): it injects memory,
   approved examples and RAG context, and returns durable learnings in a `<learning>` tag.

**Example — full ticket:**

> Use the Jade agent to implement ticket PROJ-123. Read the linked documents,
> check the back-end contract and validate the criteria. Prepare the PR
> with the evidence.

**Example — Figma → code:**

> Jade, implement this Figma screen:
> `https://www.figma.com/design/<fileKey>/Screen?node-id=12-345`.
> Reuse the project components and keep the 8-point grid.

> [!IMPORTANT]
> **Figma MCP.** If `get_design_context` is not exposed/authenticated, Jade
> records `BLOCKED` on the visual step and **does not recreate the screen from memory**.
> Connect the `figma` server (`claude mcp add --transport http figma https://mcp.figma.com/mcp`)
> and complete OAuth in `/mcp`. The entry is also in `.mcp.example.json`.

## Evidence-backed delivery

Each task links **criterion → implementation → evidence → state**, using
`PASS`, `FAIL`, `BLOCKED`, `NOT RUN` or `N/A`. Jade distinguishes implemented code,
validation, open PR, merge and deploy — and, when resuming, checks the remote
state before writing, avoiding duplicates.

## Maintenance and verification

The canonical source of the shared rules is `skills/jade-workflow/SKILL.md`. After
changing it:

```bash
python3 scripts/sync-instructions.py            # regenerates AGENTS.md, AGENT-PROMPT.md and jade.md
python3 scripts/validate.py                      # manifest, skills, references, preload and parity
python3 -m unittest discover -s tests -v         # installer and own-skill tests
```

No command needs network access. CI runs these checks
([.github/workflows/validate-agent.yml](.github/workflows/validate-agent.yml)) and
offers a full smoke test on `workflow_dispatch`. The installer only consumes
the manifest, fetches the exact SHA, checks the skill name and **does not run
third-party scripts** during installation. See [docs/validation.md](docs/validation.md) and
[docs/evaluation-scenarios.md](docs/evaluation-scenarios.md).

## Provenance

Jade's own skills and engineering rules evolve the original configuration of
`julianoalvescode/jade-agent` (base `5f9af5a777be07db7f316ca60512d8f38ff33b6d`).
Third-party skills are downloaded from the manifest repositories and commits,
keeping their files; the package does not redistribute them as its own content.
Pinning the commit guarantees traceability; it does not replace a security review.
