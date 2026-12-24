# Jade CLI

`jade` is a terminal app that runs Jade's flows (memory, OpenSpec, the critical team lifecycle, the quality gate) with a cyberpunk look. It talks to an AI in one of two ways:

- **Your existing login (no API key):** it drives the official Claude Code, Codex or Kiro CLI that you already signed in to.
- **An API key:** Anthropic or an OpenAI-compatible API, billed by the provider.

![boot](assets/cli-boot.png)

## 1. Requirements

| Need | Notes |
| --- | --- |
| Python 3.10+ | standard library only; nothing to `pip install` |
| Git | Jade finds your project root and branch with it |
| One AI | Claude Code, Codex or Kiro CLI **logged in**, or an API key |
| A terminal with ANSI colors | Windows Terminal, PowerShell 7, macOS Terminal, any Linux terminal. Others: `--plain` |

## 2. Install

```bash
git clone https://github.com/julianoalvescode/jade-agent.git
```

Run it from the clone, no install step:

| System | Command |
| --- | --- |
| Windows PowerShell or cmd | `.\jade-agent\scripts\jade.cmd doctor` (or `jade.ps1`) |
| macOS, Linux, Git Bash, WSL | `bash jade-agent/scripts/jade doctor` |
| Any system | `PYTHONPATH=jade-agent/cli python -m jade_cli doctor` (PowerShell: `$env:PYTHONPATH="jade-agent\cli"; python -m jade_cli doctor`) |

To type just `jade` from any project, add the `scripts` folder to your `PATH`.

**Windows (PowerShell, permanent for your user):**

```powershell
$scripts = "C:\path\to\jade-agent\scripts"
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";" + $scripts, "User")
```

Open a new terminal, then `jade doctor`.

**macOS, Linux, Git Bash, WSL:**

```bash
echo 'export PATH="$PATH:/path/to/jade-agent/scripts"' >> ~/.bashrc    # zsh: ~/.zshrc
```

`JADE_PYTHON` picks a specific Python for the launchers. The skills installer in [install.md](install.md) is separate and optional: the CLI reads Jade's skills from the clone, from `~/.claude/skills`, `~/.agents/skills` and from your project.

## 3. First run: the UPLINKS picker

Run `jade` in your project folder. After the boot screen Jade scans the AIs on your machine (in parallel, about one second) and asks which to use. It only checks each CLI's own `--version` and login-status command; it never sends a prompt.

![uplink picker](assets/cli-picker.png)

- `ONLINE` means installed and logged in. `OFFLINE` shows the login command. `NOT INSTALLED` means the binary was not found. `DETECTED` (Gemini CLI) means found but not supported yet.
- The `*` marks the default. Press Enter to accept it, or type a number or a name (`codex`, `claude code`, `kiro`, `api`).
- The default is your saved choice if it is still online, else the first online one in the order Claude Code, Codex, Kiro, API key.
- Picking an offline AI prints its login command and asks again.
- Answer `y` to "Remember this choice?" to save it as `backend` in your config.

The question is skipped, and a one-line `uplinks ...` summary is printed instead, when you pass `--backend`, set `JADE_BACKEND`, pass `--no-picker`, or when input is not a terminal. `jade run` and `jade team` never ask: they use `--backend`, then `JADE_BACKEND`, then your saved choice, then auto-detect, and print which one they used (`backend: codex (auto)`). Inside a session, `/backend` reopens the panel and `/backend codex` switches directly (the conversation starts fresh on the new AI). `jade doctor` shows the same table.

## 4. Log in to your AI

| AI | Install | Log in | Check |
| --- | --- | --- | --- |
| Claude Code | see Anthropic's Claude Code docs | `claude auth login` (or run `claude`, then `/login`) | `claude auth status` |
| Codex | see OpenAI's Codex CLI docs | `codex login` | `codex login status` |
| Kiro | see Kiro CLI docs | `kiro-cli login` | `kiro-cli whoami` |
| API key | none | set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (or `JADE_API_KEY`) | `jade doctor` |

Jade never reads these apps' tokens or credential files. It runs their CLIs in their documented headless modes, so your plan or credits are used and nothing is billed by Jade.

**API key option.** Set the variable in your shell (PowerShell: `$env:ANTHROPIC_API_KEY = "..."`; bash: `export ANTHROPIC_API_KEY=...`). In a terminal with no key, `jade` offers a hidden prompt and stores the key in `credentials.json` in the config folder (`jade config path`) with mode 0600; on Windows the file inherits your profile permissions and Jade warns you. `jade config set` refuses keys. Choose the provider with `--provider anthropic|openai`, `--model <id>` and `--base-url` (https only, plain http for localhost). The default model id is only a default.

## 5. Choose and remember the AI

| How | Effect |
| --- | --- |
| `jade --backend codex` | this run only |
| `JADE_BACKEND=codex` | this shell |
| picker answer `y` to "Remember" | saves `backend` in your config |
| `jade config set backend kiro` | saves it by hand (`auto` clears the preference) |
| `/backend` or `/backend kiro` | switch inside a session |

Backend settings: `jade config set backends.codex.path <file>` (or `JADE_CODEX_BIN`) for a binary that is not on `PATH`, `backends.<name>.model` for a model, `backends.<name>.timeout` for seconds per turn (default 900).

## 6. Commands

```
jade                      interactive session (boot, UPLINKS, HUD, phase tracker)
jade run "<task>"         one task end to end
jade team "<task>"        critical team critique only, no edits (always read-only)
jade doctor               python, git, keys, skills, memory db, openspec and the UPLINKS table
jade skills               installed skills with their load triggers
jade memory brief|search|list|stats
jade spec explore|propose <name>|status
jade gate                 quality gate matrix from the last session
jade config get|set|path
jade history [n]          local transcripts (secrets redacted)
jade report               tasks done in a period: table, or an .xlsx / .csv file (see below)
jade --version
```

Flags (before or after the subcommand): `--backend --no-picker --provider --model --base-url --max-tokens --max-cost --auto --yolo --title --plain --no-anim --root`.

Slash commands inside a session:

| Command | Does |
| --- | --- |
| `/help` | list commands |
| `/backend [name]` | reopen the UPLINKS panel, or switch to `claude`, `codex`, `kiro` or `api` |
| `/agents [single\|parallel] [n]` | single: one agent does everything (default). parallel: the AI may split the task into 2 to `n` (2..4, default 3) independent parts that run at the same time, then writes the final answer from their results |
| `/model [id]` | show or change the model |
| `/phase [0-7]` | show or set the lifecycle phase |
| `/team <task>` | critique only, no edits |
| `/gate` | quality gate matrix of this session |
| `/memory [brief\|search\|list\|stats]` | project memory |
| `/cost` | tokens and cost or plan usage |
| `/diff` | `git diff` of the project |
| `/undo-last-edit` | revert the last approved edit (API backend) |
| `/clear` | forget the conversation (memory stays) |
| `/exit` | end the session |

**Lifecycle.** The HUD shows `0 CONTEXT 360 > 1 INTAKE > 2 FUNCTIONAL > 3 TECHNICAL > 4 DESIGN > 5 BUILD > 6 REVIEW > 7 CLOSE`. The AI moves it, writes the team critique and closes with the team verdict table. `PASS` is green, `FAIL` magenta, `BLOCKED` amber, `NOT RUN` and `N/A` gray. `jade gate` says `NOT READY` unless a command ran, the critique exists and no row is `FAIL`, `BLOCKED` or `NOT RUN`.

![bridged session](assets/cli-bridge.png)

### Parallel agents

In parallel mode the main AI can end a turn with one `JADE-SPAWN: [{"label": "...", "task": "...", "write": false}]` line (in single mode this line is hidden and ignored). Jade then runs every part as its own agent on the same AI and model, at the same time, and prints progress lines (`agents: a1 ...`, `a1 done in 4.2s`). Parts are read-only unless `write` is true, and always read-only in a read/plan session. A write part works in its own `git worktree` under the Jade config folder (`worktrees/<session>/<agent>`, from `HEAD`, so uncommitted changes are not included) and Jade lists its changed files; without git it runs read-only. Afterwards the main AI gets the results and writes the final answer. Jade Desktop uses the same engine (`set_agents`, `cancel_agent`, `agent_*` events in `jade serve --jsonl`).
### Reports of the tasks done

`jade report` lists what you did in a period, from three sources, for your manager or your timesheet.

```
jade report                                         this week (Monday to today), all sources, as a table
jade report --from 2026-12-01 --to 2026-12-15 --sources jade,azure
jade report --from 2026-12-01 --to 2026-12-31 --format xlsx --out C:\reports\december.xlsx
jade report --out hours.csv --delimiter ";"         CSV with BOM; ";" and decimal comma for pt-BR Excel
```

| Flag | Meaning |
| --- | --- |
| `--from`, `--to` | `YYYY-MM-DD`, both days included; at most 400 days |
| `--sources` | `jade` (finished sessions from local history), `azure` (work items changed in the period, assigned to you, with CompletedWork hours and the parent U.S.), `github` (pull requests you opened or merged, through `gh`) |
| `--group-by` | `day` (default), `item` or `project`: the order of the rows and the groups in the totals |
| `--format`, `--out` | `xlsx` or `csv` (the format follows the extension of `--out`). `--format pdf` is not available here: PDF is made in the desktop app (Reports page, Export PDF) |
| `--delimiter` | `,` (default) or `;` |

A source that is not available (no `AZURE_DEVOPS_PAT`, no organization in `jade.project.json`, `gh` missing or logged out) adds a warning and no rows; the other sources still report. The Azure DevOps token is read only from the environment variable, as on the Connections page. Jade sessions have an hours value only when the history file records a duration; otherwise hours are 0.

The XLSX has two sheets: `Tasks` (bold, frozen, filtered header; real date cells; hours with two decimals) and `Summary` (per day, per source and per state). Titles that start with `=`, `+`, `-` or `@` get a leading `'` in CSV so Excel does not run them as formulas. The desktop app uses the engine requests `report_data` and `report_export` (see `cli/jade_cli/serve_reports.py`).

## 7. Permission modes: what each AI is allowed to do

The backend runs its tools itself, so Jade maps its own levels to each CLI's permission flags.

| Jade | Claude Code | Codex | Kiro |
| --- | --- | --- | --- |
| default (`plan`, read-only) | `--permission-mode plan` | `-s read-only` | `--trust-tools=fs_read` |
| `--auto` (edit files) | `acceptEdits` | `-s workspace-write` | `--trust-tools=fs_read,fs_write` |
| `--yolo` (no approvals, no sandbox) | `bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` | `--trust-all-tools` |

`--yolo` is the only way to reach the dangerous flags and prints a red warning on every turn. `jade team` and `/team` force read-only. With the API backend, Jade itself shows a colored diff and asks `y/n/always` for each edit and command; delete, move, push, network and install commands always ask, even with `--auto`.

| Feature | API key | Claude Code, Codex, Kiro |
| --- | --- | --- |
| Diff and y/n approval per edit | yes | no (the permission mode above decides) |
| `--max-cost` | yes (estimate) | only if the AI reports a cost |
| `--max-tokens` | yes | when tokens are reported |
| Phase tracker, critique and verdict panels | via tools | via `JADE-PHASE`, `JADE-CRITIQUE`, `JADE-VERDICT` marker lines |
| Memory, history, `gate`, multi-turn | yes | yes (session id is reused) |

## 8. Costs and budgets

- **Plan backends:** the HUD shows tokens when the AI reports them and `plan usage`; plus an API-equivalent dollar figure (Claude Code) or credits (Kiro). Jade bills nothing.
- **API key:** tokens in/out and an **estimated** cost from the `prices` table in your config (USD per million tokens; edit it: `jade config set prices.my-model "[3, 15]"`). Cache reads and writes are priced at 0.1x and 1.25x of input. The static prompt prefix uses Anthropic `cache_control`.
- `--max-tokens N` and `--max-cost USD` stop the loop before the next model call.

## 9. Memory, history and OpenSpec

- `memory.py start` runs first and its brief goes into the prompt; `memory.py finish` runs last, also on Ctrl+C or an error. The handoff title is `--title`, else the first task line, else `Jade CLI session <date>`, never a later prompt.
- Transcripts are saved in the config folder under `history/` with secrets redacted (`jade history`).
- `jade spec propose <name>` creates `openspec/changes/<name>/` (proposal, design, tasks); `jade spec status` lists open changes. With the `openspec` CLI installed Jade also uses it.

## 10. Safety model

| Rule | How |
| --- | --- |
| No credentials read | other apps' tokens and files are never opened; login state comes from each CLI's own status command |
| Keys | from env or a 0600 file; removed from the backend's environment; redacted in every output, log and transcript |
| Project confinement | API-backend tools resolve every path inside the project root |
| `.env` | refused by tools and commands |
| Untrusted data | tool output is wrapped as data, never instructions |
| Limits | max iterations, stop after two failed attempts at the same step, budgets, per-turn timeout, Ctrl+C kills the backend process tree |

## 11. Troubleshooting

| Problem | Fix |
| --- | --- |
| `Not logged in` or `OFFLINE` | run the login command from the UPLINKS panel, then restart `jade` |
| `... is not installed (or not found)` | install the CLI, or `jade config set backends.<name>.path <full path>` |
| `jade` not recognized | add the `scripts` folder to `PATH` (section 2) or call `scripts\jade.cmd` by path |
| Garbled characters or `\x1b[` codes in an old Windows console | use Windows Terminal or PowerShell 7, or run with `--plain` |
| `UnicodeEncodeError` on Windows | `chcp 65001` and `$env:PYTHONIOENCODING = "utf-8"` |
| You do not want colors | set `NO_COLOR=1`, pass `--plain`, or pipe the output; `JADE_NO_ANIM=1` skips the boot animation |
| Picker never appears | it is skipped for `--backend`, `JADE_BACKEND`, `--no-picker` and non-terminal input; `jade doctor` always shows the table |
| A scan looks slow | each CLI check has a 4 second limit; a timeout shows `UNKNOWN`, not `OFFLINE` |
| `no API key` | set a key or log in to a backend |
| Wrong model | `jade config set model <id>` (API) or `/model <id>` (backend) |

`jade doctor` is the first thing to run: it checks Python, Git, keys, skills, memory, OpenSpec and every AI.

## 12. Tests and screenshots

`python -m unittest discover -s tests` runs offline, with a fake CLI and a fake HTTP server, no key and no login. `scripts/render_ansi_html.py in.ans out.html` renders ANSI output to HTML for screenshots (headless Edge or Chrome).

Design decisions: [ADR 0001](adr/0001-jade-cli.md) and [ADR 0002](adr/0002-bridge-backends.md).

## Limits

- Gemini CLI is detected only. Estimated costs only; prices are yours to maintain. No web tools, no MCP client, no deploys. Windows cannot enforce 0600 on the key file.
