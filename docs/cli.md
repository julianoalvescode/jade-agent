# Jade CLI

`jade` is a standalone terminal agent. It calls a model API with your own key and runs Jade's flows natively: memory, OpenSpec, the critical team lifecycle with Context 360, and the quality gate. Python 3.10+ standard library only, no install step beyond Python.

![boot](assets/cli-boot.png)

## Install

```bash
# macOS / Linux / WSL
bash scripts/jade doctor
# Windows
scripts\jade.cmd doctor        # or: scripts\jade.ps1 doctor
# any OS
PYTHONPATH=cli python -m jade_cli doctor
```

Put `scripts/` on your `PATH` (or alias `jade`) to run it from any project. `JADE_PYTHON` picks the interpreter. The installer (`scripts/install.py`) is unchanged: the CLI is optional.

## Backends: use your Claude, Codex or Kiro login (no API key)

`jade` drives the official CLIs you already logged in to, in their headless modes, and keeps its own UI, HUD, phases and flows on top. It never reads their tokens or credential files and never calls private endpoints.

![bridged session](assets/cli-bridge.png)

| Backend | Binary | Headless mode used | Log in with | Session reuse |
| --- | --- | --- | --- | --- |
| `claude` | `claude` | `claude -p --output-format stream-json --verbose --include-partial-messages` | `claude auth login` (or `claude`, then `/login`) | `--resume <id>` |
| `codex` | `codex` | `codex exec --json` | `codex login` | `codex exec resume <id>` |
| `kiro` | `kiro-cli` | `kiro-cli chat --no-interactive --output-format stream-json` | `kiro-cli login` | `--resume-id <id>` |
| `gemini` | `gemini` | detected only, not driven yet | | |
| `api` | none | API key (see below), spends API tokens | | |

- Pick with `--backend claude|codex|kiro|api|auto`, `jade config set backend <name>`, or `/backend <name>` inside a session. The default is `auto`: a logged-in backend wins over an installed one that is not logged in, in the order Claude Code, Codex, Kiro, else `api`. The first interactive run with nothing saved shows a picker and saves your choice.
- `jade doctor` lists each backend: installed, version, logged in (via the CLI's own status command, no prompt is sent) and the login command when needed.
- The HUD shows `BACKEND: CODEX (plan)`, tokens when the backend reports them, `plan usage`, plus `≈$ api-equiv` (Claude) or credits (Kiro). Nothing is billed by Jade.
- Custom binary: `jade config set backends.codex.path <file>`, or `JADE_CODEX_BIN`. Model: `backends.<name>.model` or `/model <id>`. Timeout per turn: `backends.<name>.timeout` (seconds, default 900).
- `API_KEY` variables are removed from the child environment so your plan login is used, never API billing.

**Access levels** (the backend runs tools itself, so Jade maps to its own permission flags):

| Jade | Claude Code | Codex | Kiro |
| --- | --- | --- | --- |
| default | `--permission-mode plan` (read-only) | `-s read-only` | `--trust-tools=fs_read` |
| `--auto` | `acceptEdits` | `-s workspace-write` | `--trust-tools=fs_read,fs_write` |
| `--yolo` (red warning) | `bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` | `--trust-all-tools` |

`jade team` and `/team` are always read-only. Without `--yolo` no dangerous flag is ever passed.

**Which features need which backend**

| Feature | `api` | bridge |
| --- | --- | --- |
| Colored diff and y/n approval of each edit | yes | no (the backend's permission mode decides) |
| `--max-cost` budget | yes | only if the backend reports a cost (Claude); `--max-tokens` when tokens are reported |
| Prompt caching, price table | yes | handled by the backend |
| Phase tracker, team critique and verdict panels | via tools | via `JADE-PHASE` / `JADE-CRITIQUE` / `JADE-VERDICT` marker lines |
| Memory start/finish, history, `gate` | yes | yes |
| Multi-turn chat | yes | yes (session id) |
| Backend skills (`~/.claude/skills`, `~/.agents/skills`) | loaded by Jade | seen by the backend itself |

## Keys and providers (`api` backend)

| Provider | Default | Key env vars |
| --- | --- | --- |
| `anthropic` | yes (Messages API, streaming, tool use, prompt caching) | `JADE_API_KEY`, `ANTHROPIC_API_KEY` |
| `openai` | OpenAI-compatible Chat Completions (OpenAI, Azure OpenAI, local servers) | `JADE_API_KEY`, `OPENAI_API_KEY` |

- Keys come from the environment, or from a hidden prompt on first run, stored in `credentials.json` in the config dir (`jade config path`) with mode 0600. On Windows the file inherits your profile permissions and Jade warns you.
- `jade config set` refuses keys. Keys are never written to the repo, logs, transcripts or memory, and every output passes through a redactor.
- `--provider`, `--model`, `--base-url` (or `JADE_PROVIDER`, `JADE_MODEL`, `JADE_BASE_URL`, or `jade config set model <id>`). The default model id is only a default; change it freely. `http://` base URLs are accepted only for localhost.

## Costs and budgets

The HUD shows tokens in/out and an **estimated** cost from the `prices` table in the config (USD per million tokens, edit it to match your contract: `jade config set prices.my-model "[3, 15]"`). Cache reads and writes are priced at 0.1x and 1.25x of input. `--max-tokens` and `--max-cost` stop the loop before the next model call. The static prefix (jade-workflow + jade-openspec + CLI rules) is sent with Anthropic `cache_control`.

## Safety model

| Rule | How |
| --- | --- |
| Project confinement | every path is resolved and must stay inside the project root (`extra_roots` in config to allow more) |
| No `.env` | tools refuse `.env*` files and commands that mention them; child processes do not inherit variables named like keys or tokens |
| Approvals | `write_file` and `edit_file` show a colored diff and ask `y/n/always`; `run_command` shows the command and asks unless it is on `allow_commands` |
| External and destructive | delete, move, push, network (`curl`, `ssh`...), installs, deploy tools always ask, even with `--auto`, and never offer "always" |
| Untrusted data | tool output is wrapped in `<untrusted_data>`; the system prompt says it is data, never instructions |
| Loop limits | `max_iterations` (25), and a stop after two failed attempts at the same step |
| Transcripts | `history/` in the config dir, redacted |

## Flows and commands

```
jade                      interactive session (boot, HUD, phase tracker)
jade run "<task>"         one task end to end
jade team "<task>"        critical team critique only, no edits (read-only tools)
jade doctor               python, git, key present (never printed), skills, memory db, openspec
jade skills               installed skills with their load triggers
jade memory brief|search|list|stats
jade spec explore|propose <name>|status
jade gate                 quality gate matrix from the last session
jade config get|set|path
jade history [n]          local transcripts
jade --version
```

Flags (before or after the subcommand): `--model --provider --base-url --max-tokens --max-cost --auto --plain --no-anim --root`.

Slash commands: `/help /model /phase /team /gate /memory /cost /diff /undo-last-edit /clear /exit`.

**Lifecycle.** The HUD shows `0 CONTEXT 360 > 1 INTAKE > 2 FUNCTIONAL > 3 TECHNICAL > 4 DESIGN > 5 BUILD > 6 REVIEW > 7 CLOSE`. The model moves it with `set_phase`, writes the team critique with `team_critique` and closes with `team_verdict`; both render as panels. `PASS` is green, `FAIL` magenta, `BLOCKED` amber, `NOT RUN` and `N/A` gray. `jade gate` reports `NOT READY` unless a command ran, the critique exists and no row is `FAIL`, `BLOCKED` or `NOT RUN`.

**Memory.** `memory.py start --query` runs first and its brief goes into the prompt; `memory.py finish` runs last, also on Ctrl+C or error.

**Skills.** Only `jade-workflow` and `jade-openspec` are preloaded. The model loads others with `load_skill` and `read_reference`, searched in `.claude/skills`, `.agents/skills`, `~/.claude/skills`, `~/.agents/skills`, `skills/`.

![verdict](assets/cli-verdict.png)
![diff](assets/cli-diff.png)

## Plain output

No colors, animation or box drawing when `NO_COLOR` is set, stdout is not a TTY or `--plain` is passed. `JADE_NO_ANIM=1` or `--no-anim` skips the boot animation (under 1.5 s otherwise). Minimum width is 60 columns.

## Tests and screenshots

`python -m unittest tests.test_cli` runs offline against a fake HTTP server, with no key. `scripts/render_ansi_html.py in.ans out.html` renders ANSI output to HTML for screenshots (headless Edge/Chrome).

Design decisions: [ADR 0001](adr/0001-jade-cli.md).

## Limits

- Estimated costs only; prices are yours to maintain.
- No web tools, no MCP client, no deploys.
- Windows cannot enforce 0600 on the key file.
