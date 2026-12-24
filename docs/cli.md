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
jade onboard              first-run setup again: AI login, project, Jade skills
jade update               is there a newer release? (read only: prints the command and the URL, never installs)
jade commands --json      every command and slash command as JSON (editors, the desktop app)
jade --help               the commands grouped by area, with an example each
jade --version
```

`jade --help` is grouped (Work, AI and models, Memory and learning, Sessions and reports, Connect, Setup). `jade <command> --help` has the options of one command.

**Exit codes.** `0` done. `1` the work failed (a task did not finish, a service refused). `2` wrong usage or something to fix first (every such message ends with `Fix: ...`). `130` interrupted with Ctrl+C. `jade update` returns `2` when GitHub cannot be reached.

**First run.** On a terminal, the first `jade` runs three steps and remembers them (`onboarded` in the config; repeat with `jade onboard`): your AI (the same UPLINKS table: logins found on this computer), your project folder, and the core Jade skills (offered only when they are not found; installed offline into `.claude/skills` of the project, nothing outside it).

**Status line.** After each turn the session prints one line that follows the terminal width: `ai claude | mode auto | model ... | tok 12.3k in 987 out | branch main | agents single`. On a narrow terminal the least important parts go first (agents, branch, tokens, model); the AI and the mode stay. Mode is `plan`, `auto` or `yolo`.

**Tab completion.** Slash commands, their arguments (`/model`, `/backend`, `/agents`, `/memory`), model names (`provider/model`, the recent ones first) and file paths (`./src/ap`, `@README`) complete with Tab where Python has `readline` (macOS, Linux). On Windows, where `input()` has no completion, a Tab typed at the prompt lists what would complete (the `termux` fallback). `/help <word>` searches the slash commands and the subcommands.

**Colors.** `NO_COLOR=1` or `--plain` turns them off (also when output is not a terminal). Windows Terminal and current consoles use ANSI; an old console that cannot is switched to plain text. `JADE_FORCE_COLOR=1` keeps colors on a pipe (Jade Desktop's CLI page uses it).

**Startup.** `jade --version`, `--help`, `commands` and `update` import none of the engine (providers, agents, tools); the interactive session loads them once it needs them.

Flags (before or after the subcommand): `--backend --no-picker --provider --model --base-url --max-tokens --max-cost --auto --yolo --title --plain --no-anim --root`.

Slash commands inside a session:

| Command | Does |
| --- | --- |
| `/help [word]` | list commands, or search them (`/help model`) |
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
jade report --out hours.csv --delimiter ";"         CSV with BOM; ";" and decimal comma for Excel in Portuguese-language locales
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

## 13. More agent CLIs, accounts, usage and `jade app`

### Bring your own agent

Besides Claude Code, Codex and Kiro, Jade drives these CLIs in their documented non-interactive mode. Jade never reads their tokens or files; it starts the program (argument list, no shell) and shows what it prints. Pick one in the UPLINKS table (numbers 6 to 13 are the new ones; Gemini keeps number 4) or with `--backend <name>`.

| Name | CLI call (docs) | Plan | Auto | YOLO |
| --- | --- | --- | --- | --- |
| `gemini` | `gemini -p ... --output-format json`, task on stdin ([headless](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md)) | `--approval-mode plan` | `auto_edit` (edits only; shell needs approval, so it is refused headless) | `yolo` |
| `qwen` | `qwen -p ... --output-format json` ([headless](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)) | `--approval-mode plan` | `auto-edit` | `yolo` (no sandbox) |
| `opencode` | `opencode run --standalone "task"` ([commands](https://opencode.ai/docs/cli/commands/)) | no flag: asks are rejected when nobody can answer | same (no edit-only switch; allow edits in `opencode.json`) | `--auto` |
| `copilot` | `copilot -p "task" --silent --no-ask-user` ([programmatic](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)) | no `--allow-tool` | `--allow-tool=write` | `--yolo` |
| `aider` | `aider --message-file F --no-stream --no-pretty` ([options](https://aider.chat/docs/config/options.html)) | `--dry-run` | `--yes-always`, no auto-commit | same as Auto (`--yes-always` is the only switch) |
| `goose` | `goose run --no-session -i -`, task on stdin ([running tasks](https://goose-docs.ai/docs/guides/running-tasks)) | `GOOSE_MODE=approve` (unapproved tools refused when not interactive) | same | `GOOSE_MODE=auto` |
| `amp` | `amp -x`, task on stdin ([execute mode](https://ampcode.com/docs/cli/execute-mode)) | Amp's own rules: a tool needing approval fails the run | same | not offered (the bypass flag is not in Amp's own docs) |
| `grok` | `grok -p "task" --output-format plain` ([headless](https://docs.grok.com/build/cli/headless-scripting)) | `--deny Bash --deny Edit` | allow Edit/Read/Grep, deny Bash | `--always-approve` |
| `custom` | your template, below | your `access_args.read` | `access_args.edit` | only if `access_args.yolo` is set |

Cursor Agent CLI is not added: its documentation now redirects to Grok Build, and its print mode is documented to write files even without `--force`, so Jade could not promise a read-only plan mode. Use the Custom CLI for it.

Login: these CLIs have no documented "am I logged in" command, so the table shows UNKNOWN unless a key variable is set (only its presence is checked). Jade passes the environment through to them (it removes `JADE_API_KEY`); the first run reports a missing login. Each turn is a fresh process: Jade sends the last turns itself (up to 12,000 characters). Tokens are Jade's estimate (characters / 4, shown as `est.`) when the CLI prints none.

### Custom CLI

`backends.custom` in `config.json`, or Usage > Custom CLI in the desktop app:

```json
{"command": "my-agent", "args": ["--print", "{prompt}"], "output": "jsonl", "field": "data.text", "where": "type=msg",
 "join": "line", "cwd": "", "env": {"MY_MODE": "headless"}, "access_args": {"read": ["--read-only"], "edit": ["--write"]}}
```

`{prompt}` inside an argument passes the task there; without it the task is written to stdin. `output` is `text`, `jsonl` (each JSON line, `field` is a dotted path, `where` is `path=value`) or `json` (one object). `env` names that look like secrets are refused: set secrets in your shell. YOLO stays off until `access_args.yolo` exists.

### Accounts and usage

`backends.<cli>.accounts` maps a name to a config folder; the CLI is started with that folder in its documented variable: `CLAUDE_CONFIG_DIR` (Claude Code), `CODEX_HOME` (Codex), `COPILOT_HOME` (Copilot CLI). Log in once per folder (`CLAUDE_CONFIG_DIR=<folder> claude auth login`). `backends.<cli>.account` is the default; the Usage page switches the open chat without logging out (a new conversation starts, threads belong to one login).

Usage page (sidebar): tokens and cost per AI for today, the last 7 days and 14 daily bars, from `usage.jsonl` in the config folder (one line per turn, no prompt text). Plan limits show only where the CLI prints them: Claude Code's `rate_limit_event` is kept in `limits.json`; every other CLI shows "not exposed by this CLI". API-key sessions come from the saved history.

### `jade app`

Drives the running desktop app: `jade app open <folder>`, `jade app new-chat --prompt "..." [--root F] [--backend N]`, `jade app workspace new <name>`, `jade app preview <url>`, `jade app status` (`--json` for raw output; exit 2 = app not reachable). The app listens on 127.0.0.1 only and writes `<config>/app-channel.json` with a random per-run token (mode 0600 on POSIX; on Windows the file sits in your profile folder). Requests need the token, a `127.0.0.1:<port>` Host and no `Origin`; ten bad tokens lock it for 30 seconds. Each action passes the same validators as the buttons (the folder must exist, previews are local addresses only).
### Nano bots

A nano bot is a tiny helper with one job: a name, an element icon, a short instruction, and the AI it uses. The AI is any CLI Jade can drive (Claude Code, Codex, Kiro, Gemini, Copilot, OpenCode, Aider, Goose, Amp, Qwen, Grok or the Custom CLI), with an optional model and an optional saved account from the Usage page. Leave the AI empty to use the one Jade would pick. A bot runs through the same backend code as a chat: your own login, an argument list, no token is read. The API-key backend is not offered for bots.

Five starter bots are created on first use and can be edited or deleted: Fixer (edits files), Test writer (edits files), Docs (edits files), Reviewer (read only) and Translator (read only). Restore starter bots adds back the ones you deleted and leaves the ones you changed.

A task is a prompt for one bot in one project folder, from a quick prompt, the chat draft or a ticket (a reference plus the text you paste). It goes queued, running, then done, failed or cancelled. At most 1 to 4 tasks run at once (default 2, set on the page); the rest wait in order. Each task keeps its output, the AI's error, the time it took and the tokens or credits the CLI reported (an estimate is marked). Cancel stops the CLI process tree. Retry makes a new task with the same bot, prompt and folder. Tasks are saved in `nano.json` in the config folder (last 100); a task whose app stopped shows as failed.

A bot with Edit access changes files in the project folder itself, not in a worktree, so keep the cap low when two bots may touch the same files. Read-only bots use the CLI's plan mode.

```text
jade nano list                                  the bots
jade nano add Linter --backend codex --access read --instruction "List style problems in the file I name."
jade nano run fixer fix the failing date test   run now, wait, print the answer (exit 0 done, 1 failed)
jade nano status [--json]                       the latest tasks
jade nano remove Linter
```

Engine requests (JSON lines, see `cli/jade_cli/serve_nano.py`): `nano_state`, `nano_save`, `nano_delete`, `nano_restore_presets`, `nano_settings`, `nano_run`, `nano_cancel`, `nano_retry`, `nano_clear`; every task change is a `nano_task` event.

## Limits

- Gemini CLI is detected only. Estimated costs only; prices are yours to maintain. No web tools, no MCP client, no deploys. Windows cannot enforce 0600 on the key file.
