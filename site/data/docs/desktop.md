# Jade Desktop

Jade Desktop is a Windows app with a chat window, like the Claude or ChatGPT desktop apps, with the same fonts and colors as the docs site. It runs the same engine as the [`jade` CLI](cli.md) and uses the AI you already log in to (Claude Code, Codex or Kiro), or an API key.

![Jade Desktop 2.6: chat, side panel with a diff, and the Projects rail](assets/desktop-hero.png)

A tour of the app (sample data, version 2.7.0):

| | |
| --- | --- |
| ![New chat with the halftone banner](assets/desktop-newchat.png)<br>New chat | ![Projects rail with workspaces, worktrees and chats](assets/desktop-rail.png)<br>Projects rail |
| ![Code editor with a diff against HEAD](assets/desktop-code.png)<br>Code editor | ![Agents running as cards in the chat](assets/desktop-agents.png)<br>Agents |
| ![Board page](assets/desktop-board.png)<br>Board | ![Workspaces page](assets/desktop-workspaces.png)<br>Workspaces |
| ![MCP servers catalog](assets/desktop-mcp.png)<br>MCP servers | ![Gateway with the Slack dialog](assets/desktop-gateway.png)<br>Gateway (Slack, Teams, Telegram) |
| ![Reports page](assets/desktop-reports.png)<br>Reports | ![Usage and accounts page](assets/desktop-usage.png)<br>Usage and accounts |
| ![Settings, Appearance tab](assets/desktop-settings.png)<br>Settings | ![Report exported as PDF](assets/desktop-report-pdf.png)<br>Report as PDF |

## 1. Install

1. Install **Python 3.10 or newer** from [python.org](https://www.python.org/downloads/). On Windows tick "Add python.exe to PATH" (the `py` launcher also works).
2. Download from [GitHub Releases](https://github.com/julianoalvescode/jade-agent/releases):
   - `Jade.Setup.<version>.exe`: installs for your user only (no admin), adds a Start menu shortcut and an uninstaller.
   - `Jade.<version>.exe`: portable, runs without installing.
3. Run it. The build is **not signed yet**, so Windows SmartScreen shows "Windows protected your PC". Click **More info**, then **Run anyway**. Check the file came from the Releases page of this repository first.

The app carries its own copy of the engine (`cli/`) and Jade's skills, so no repo clone is needed.

## 2. Log in to an AI

Jade drives the official CLIs you are logged in to. It never reads their tokens or credential files.

| AI | Log in | Check |
| --- | --- | --- |
| Claude Code | `claude auth login` | `claude auth status` |
| Codex | `codex login` | `codex login status` |
| Kiro | `kiro-cli login` | `kiro-cli whoami` |
| API key | set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in your user environment, then restart Jade | Settings > Run doctor |

## 3. Use it

![UPLINKS picker](assets/desktop-uplinks.png)

- **Project:** pick a folder in the sidebar. Jade works only inside it.
- **UPLINKS:** at start and on every new chat, Jade lists each AI as `ONLINE`, `OFFLINE` (with its login command), `NOT INSTALLED` or `DETECTED` (Gemini CLI, not driven yet). Arrow keys move, Enter picks. Tick "Remember this choice" to skip the question next time. The chip in the top bar reopens it.
- **Chat:** Enter sends, Shift+Enter makes a new line, **Stop** (or Esc) cancels. The paperclip attaches file **paths** (the file is not uploaded; the AI reads it in the project). "Critique only" runs the team critique with read-only access.
- **Lifecycle:** the stepper shows `0 CONTEXT 360` to `7 CLOSE`. Tool calls, the team critique and the team verdict (PASS, FAIL, BLOCKED, NOT RUN, N/A) appear as cards.
- **History:** past sessions (redacted) are in the sidebar; opening one shows it read-only.

### Everything in the app (2.7.0)

| Area | What you get | Where |
| --- | --- | --- |
| Sessions | search, groups by date, pin, rename (F2), delete | sidebar |
| Command palette | every action, page and session | Ctrl+K (Ctrl+/ lists the shortcuts) |
| Notifications | bell with unread count; system notification when the window is in the background | top bar |
| Chat | tool cards, diff blocks, quick-reply chips from `[OPTIONS: ...]`, image thumbnails, copy / retry / edit, jump to latest | chat |
| Thinking row | "Jade is thinking", tool in use, agents left, timer | bottom of the chat |
| Steer | send a correction while Jade works, without stopping (queued when the AI cannot take it) | composer, button reads **Steer** |
| Side question | ask something with the session's context, kept out of the main chat | **Side question** or Ctrl+Shift+Enter |
| Checkpoints | every message saves your files first; rewind code, conversation or both (shows what changes) | message hover bar, palette "Rewind…", Esc Esc |
| Agents | single or parallel (2-4); live card per agent with Stop; write agents work in their own git worktree | top bar switch, Alt+Shift+A |
| Review | comment on diff lines and send the review; accept (stage) or reject (restore) a file; merge or discard a write agent | panel Changes / Agents, agent cards |
| Compare | run one message on 2-3 AIs side by side and pick the best | **Compare on…** |
| Board | Running / Waiting on you / To review / Done | Board page |
| Side panel | Changes, Team, Context, Files, Agents, PR, Preview, Terminal | Ctrl+J |
| Preview | your local dev server (localhost only), console log, "Send to Jade" with a screenshot | panel Preview |
| Terminal | run a command you type in the project, Stop, history, "Send output to Jade" | panel Terminal |
| GitHub | PR of the branch, checks, create a PR (uses your `gh` login) | panel PR, Connections page |
| Azure DevOps | work item by id ("Use as context"), my work items, Azure Repos PR status; token only from the `AZURE_DEVOPS_PAT` environment variable | Connections page |
| Schedules | prompts that run on days and times while Jade is open (plan or auto, never yolo) | Schedules page |
| Auto-review | a reviewer approves safe steps; delete, push, network and installs always ask you | Settings, palette |
| MCP servers | catalog of 60+ servers (Jira, GitHub, Azure DevOps, Datadog, Figma, Sentry, Slack…), configure with secrets encrypted, test, apply to Claude Code / Codex / Kiro / Jade API | MCP page |
| Jira, Figma, Datadog | issue / file / monitors and logs lookup with "Use as context", next to GitHub and Azure DevOps | Connections page |
| Reports | tasks done from Jade, Azure DevOps and GitHub by period; export Excel (.xlsx), CSV or PDF | Reports page, `jade report` |
| Search sessions | full-text search over every past session, AI summary, past context recalled automatically | Search page, Ctrl+Shift+F, `jade search` |
| Learning | skills drafted after hard tasks and skill patches (approve first), memory suggestions, your profile | Skills > Learned, Memory > You, `/learn` |
| Gateway | control Jade from your phone through Telegram, Slack (Socket Mode) or Teams (Graph), with pairing, approvals, Away mode; notices to Discord | Gateway page, `jade gateway` |
| Models | OpenRouter, OpenAI-compatible endpoints, Ollama, Gemini, Anthropic, OpenAI; sub-agent routes; cheap helper model | model chip, Settings > Models, `/model` |
| Runtime | run the API agent's commands in Docker or over SSH, `jade script`, export trajectories, CLI autocomplete | Settings > Engine, Reports, `jade export` |
| Sessions | live session kept when you open another; "Continue" an old one; saved after every answer | sidebar |
| Code editor | Monaco in an isolated frame: explorer, tabs, find/replace, IntelliSense for JS/TS, Ctrl+P, search in files, diff vs HEAD, "Ask Jade about this selection" | Code page or side panel |
| Projects rail | projects in groups, each with its worktrees and chats, status, changed files, ahead/behind; New workspace in one click | right side (left in Settings) |
| Workspaces | one git worktree + branch + chat per task; merge, PR, archive; multi-repo parents; split panes; Ctrl+E jump; drag files into the prompt | Workspaces page, rail |
| Any CLI agent | Gemini CLI, OpenCode, Copilot CLI, Aider, Goose, Amp, Qwen Code, Grok, plus a Custom CLI template | UPLINKS picker, `--backend` |
| Usage and accounts | tokens and cost per day/week, plan limits where the CLI shows them, several accounts per CLI | Usage page |
| Studio | design mode in the preview, previews of images / PDF / Markdown / CSV / JSON, dictation, themes, sandboxed plugins | Studio page, preview |
| Projects knowledge, artifacts, branches | per-project instructions and files, artifact panel for HTML / SVG / diagrams, branch a chat by editing a message | Projects rail, side panel, messages |
| Quick entry and capture | Ctrl+Alt+Space prompt window, attach a screenshot of a screen or window | anywhere |
| Remote, phone, bots | projects on SSH hosts, LAN phone companion paired by QR, bots that take tasks from Telegram, e-mail or a schedule | Remote and Bots pages |
| Nano bots | tiny helper bots (name, element icon, short instruction, any AI and model you pick): hand one a small task from a quick prompt, the chat draft or a ticket, run several at once, see status, output, usage, cancel and retry; starter bots Fixer, Test writer, Docs, Reviewer, Translator | Nano bots page, command palette, jade nano |
| API client | a built-in HTTP client for back-end projects: import OpenAPI / Swagger, a Postman collection or a cURL command, or scan the routes in the source; environments with masked secrets; response viewer and history | API page (shown when a back end is detected, always in the command palette) |
| Devices | Android emulator pane (iOS Simulator on macOS), opt-in computer use with approval per action | Devices page |
| `jade app` | drive the running app from the terminal | `jade app ...` |
| Memory, Skills, Settings | project memory, skill viewer, tabs General / Appearance / Engine / Security / Connections / About | pages |

### API client

The **API** page is a small Postman inside Jade, for testing the endpoints of a back-end repository. The sidebar link (under **More**) shows when Jade finds a back end in the open project: an OpenAPI or Swagger file, Spring Boot or Quarkus, Express, Fastify or Nest, FastAPI, Flask or Django, ASP.NET, or Go. For any other project the page is still one command-palette entry away ("API client").

| Part | What it does |
| --- | --- |
| Endpoints | import an OpenAPI or Swagger file (JSON or YAML) from a file, from this project, from a URL or pasted; import a Postman collection (v2.1); paste a cURL command into the builder; **Scan project** reads route annotations and decorators (Spring, JAX-RS, Nest, Express, FastAPI, Flask, Django, ASP.NET, Go) as a best effort. Endpoints are grouped by tag or controller and show a method chip. |
| Request builder | method, URL with `{{variables}}` and `{path}` parameters, query rows, headers, auth (none, bearer, basic, API key in a header or in the query) and a body (JSON with validation and pretty print, form, raw). **Copy as cURL** exports the request with credentials as placeholders. |
| Environments | per project (for example local, dev, uat), each with variables. A variable marked **Secret** is stored encrypted by the operating system keychain and is never shown again. |
| Response viewer | status, time, size, redirects, a collapsible JSON tree, raw text, headers, copy. The last 100 requests are kept as history. |
| Ask Jade | **Ask Jade about this response** and **Generate test** send the request and the response to the chat with credentials hidden. A generated test goes through the normal approval flow in your repository's own test framework. |
| Options | timeout, largest answer kept, follow redirects, verify TLS (on by default, with a warning when off). They apply to the whole project. |

How it stays safe:

- Requests are sent by the main process, never by the page, and only when you press **Send**. Nothing is sent when you import, scan or open a request.
- Secret values (environment secrets and typed credentials) live only in the encrypted store. They are not written to the project, to Jade's request files, to history or to a log, and they are removed from anything sent to the chat or exported. A header such as `Authorization` typed by hand is hidden in history. Without a keyring (some Linux setups) secrets cannot be saved; you can still type a value for one send.
- Saved requests, environments and history are kept per project under Jade's own data folder (`api/` inside the app data folder), not in the repository. Use **Export saved** to write a Postman collection yourself; credentials are not included.
- The answer is cut at a size limit (5 MB by default) and flagged. Redirects are followed up to 10 times and the `Authorization` header is dropped when a redirect leaves the host.
- The route scan uses regular expressions, not a parser: a route built at run time is not found. Import an OpenAPI file when you have one.
### Database

The **Database** page browses, queries and edits the databases of the current project. Drivers: PostgreSQL, MySQL / MariaDB, SQL Server and SQLite (all pure JavaScript or built into Electron, so the Windows, Linux and macOS builds need no native module).

| Part | What it does |
|---|---|
| Connections | One list per project. Type, host, port, database, user, SSL and an optional SSH tunnel alias. **Test connection** before saving. Hints are read from docker-compose files, `application.yml`, `.env.example` and SQLite files in the project. Real `.env` files are never read. |
| Passwords | Typed into a write-only box and stored with the operating system keychain (Electron safeStorage). They never go to a project file, a log, an error message or the page. |
| Explorer | Schemas, tables and views with a search box. Structure shows type, null, primary key, foreign key and indexes. |
| SQL editor | The same Monaco frame as the Code page. `Ctrl+Enter` runs the selection or the statement at the cursor, `Ctrl+Shift+Enter` runs everything. History and saved queries (per project, kept outside the project folder). |
| Results | Virtualized grid, click a header to sort, NULL is shown apart from an empty text, copy a cell or all rows, export CSV, JSON or XLSX. A SELECT without a limit gets `LIMIT 200`; **Show up to 1000 rows** raises it. Time and row count under the grid. |
| Editing | For a table with a primary key, double-click a cell. Changes are staged as pending changes with the SQL preview, then **Apply in a transaction** (all or nothing, parameterized) or **Discard**. |
| Safety | Read-only per connection (on by default for the `prod` and `uat` tags), a confirm dialog for DROP, TRUNCATE, ALTER and for DELETE or UPDATE without WHERE, a statement timeout, Cancel, and a maximum row count. |
| Ask Jade | Writes, explains or optimizes SQL. Jade gets table and column names only. Sample rows go along only if you tick the box, and emails, long numbers and columns named like password or token are masked. The text lands in the chat box and you press Send. |
| Explain | Shows the execution plan of the statement at the cursor without running it. |
| Terminal | `jade db list` shows connection hints; `jade db query <file.db> "<SELECT ...>"` runs one read-only query on a SQLite file. |

Not included: Oracle, MongoDB and Redis (they need heavier drivers).

### Permission modes

| Mode | Claude Code | Codex | Kiro | API key |
| --- | --- | --- | --- | --- |
| `plan` (default) | `--permission-mode plan` | `-s read-only` | `--trust-tools=fs_read` | every edit and command asks you |
| `auto` | `acceptEdits` | `-s workspace-write` | `fs_read,fs_write` | edits are approved, commands still ask |
| `yolo` (red confirm) | `bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` | `--trust-all-tools` | not allowed |

With an API key Jade shows the diff of each edit with **Approve** and **Reject**. Delete, push, network and install commands always ask and never offer "always".

### Jade controls the app

Jade can use its own app and show you: open any page, open a file at a line, connect to a database and run SQL, start or stop an environment, run a nano bot, create a workspace, run any command palette entry, take a screenshot, or read the current page as a list of elements and click, type, choose, scroll and press keys. The page opens in place of the chat, the element Jade touches is outlined, a banner says "Jade is using the Database page" with **Back to chat** and **Stop**, and each action is a small card in the chat with **Show me**.

- **Modes.** Plan only navigates and reads. Auto asks before anything that changes something (you can allow it for the session). YOLO (bridge CLIs only) does not ask, but the app's own rails stay: the Database page still shows its confirmation for destructive SQL and Jade cannot click it, read-only connections stay read-only, and Jade cannot change the permission mode.
- **Secrets.** Passwords and keys are never shown to Jade. It cannot type into password fields.
- **Settings > Security > Let Jade control the app.** On by default, with an override for each project, and the list of recent actions (the audit log).
- **From a terminal or a bridged CLI:** `jade app do list` shows every action; `jade app do open_page --args '{"page":"db"}'`.
- Design and the rules in [ADR 0004](adr/0004-app-control.md).

### The Jade CLI inside the app

- **Jade CLI page** (sidebar, or Ctrl+K: *Open Jade CLI*): runs the interactive `jade` of the bundled engine in the open project, over pipes (no pseudo-terminal, no extra dependency). Output keeps the CLI's colors, mapped to Jade's palette. Type a task or a `/command`; Tab completes slash commands from the CLI's own list (`jade commands --json`). Sessions started here are saved in the same history folder as the terminal CLI, so they show in the sidebar, and sessions from either side can be continued. *Stop* ends the process; Ctrl+C-style interrupt is not available over pipes.
- **Install the jade command** (Settings > Engine, or Ctrl+K): writes a launcher that runs the bundled engine with the Python the app found, so `jade` works in any terminal. Windows: `jade.cmd` in `%LOCALAPPDATA%\Programs\jade-desktop\bin`, and that folder is added to your *user* PATH (HKCU\Environment) after you confirm. Turning the switch off deletes the launcher and removes the PATH entry only if the app added it. macOS and Linux: an executable `jade` in `~/.local/bin` (no shell profile is edited; add the folder to PATH if it is not there). Open a new terminal afterwards. The launcher is rewritten when an app update moves the engine folder.

## 4. Settings

Settings shows the Jade, engine and Python versions, the current AI, mode and project, and a **Run doctor** table (Python, Git, keys present, skills, memory, OpenSpec and every AI). **Choose python.exe** saves a custom Python path; **Restart engine** reloads it. Auto-update is off. Settings are stored in `%APPDATA%\Jade\settings.json` (only the Python path and the last project). The engine keeps its config and history in `%APPDATA%\jade\`.

If Python is missing, Jade shows a setup screen with a download link, a "Choose python.exe" button and "Try again".

## 5. Security model

| Area | What Jade does |
| --- | --- |
| Renderer | `contextIsolation`, `sandbox`, no `nodeIntegration`, no `webview`, no `remote` module |
| Bridge | a preload exposes a frozen list of calls; every payload is validated in the main process, and calls from any other frame are refused |
| Content | strict CSP (`default-src 'none'`, scripts and styles only from the app), fonts bundled, every network request from the page is cancelled |
| Model output | rendered by a small markdown renderer that builds DOM nodes with `textContent`; raw HTML shows as text; only `https` links, opened in your browser through an allowlist |
| Navigation | `window.open` and navigation to anything but the app page are blocked; permissions (camera, mic, notifications…) are denied |
| Secrets | API keys never reach the renderer; key-like text is redacted in the engine and again in the main process |
| Processes | the engine runs as `python -m jade_cli serve --jsonl` with list arguments (no shell); Stop kills the backend process tree |
| Updates | off; nothing is downloaded at run time |

## 6. Build from source

Requirements: Node.js 22.12+ and npm, Python 3.10+.

```powershell
cd desktop
npm ci
npm test               # validation, allowlist, redaction, JSONL, markdown, hardening checks, engine round trip
npm run smoke          # real Electron window against the fake Codex from ../tests (no network, no login)
npm run dev            # run from source with DevTools
npm run build:win      # dist\Jade.Setup.<version>.exe and dist\Jade.<version>.exe
```

`npm run build:mac` runs only on a Mac and gives `dist/Jade-<version>-arm64.dmg` (Apple Silicon) and `dist/Jade-<version>-x64.dmg` (Intel). The workflow `.github/workflows/desktop-build.yml` builds Windows, macOS and Linux on GitHub runners (on PRs that touch `desktop/` or `cli/`, on `desktop-v*` tags, or by hand) and keeps the files as run artifacts for 14 days. The macOS build is unsigned: on first open, right-click Jade.app and choose **Open**, or run `xattr -dr com.apple.quarantine /Applications/Jade.app`. On macOS the engine needs `python3` 3.10+ on the PATH (for example `brew install python`). `npm run build:linux` gives `dist/Jade-<version>-x86_64.AppImage` and `dist/jade-desktop_<version>_amd64.deb` (x64) and is built by the workflow on Ubuntu. `scripts/prepare-assets.js` copies the bundled fonts (Barlow Condensed, Inter and JetBrains Mono from `@fontsource`, each with its SIL Open Font License file) and draws the icon from `site/jade-avatar.svg`. Electron and electron-builder are pinned exact in `package.json` with the lockfile committed; they are the only npm dependencies in the repository.

**Evidence screenshots.** Any build accepts `--capture-dir=<folder> --tour --tour-root=<project> [--tour-backend=codex] [--tour-quit]`: it drives the real UI (uplinks, two prompts, settings, yolo confirm) and saves PNGs. It sends real prompts to the chosen AI. The images on the site and in these docs come from `node scripts/site-shots.js <out-folder>` (in `desktop/`): it runs the tour at 1440x900 on a copy of the app with generic sample data and the fake backend from `tests/`, so no login or personal data is involved.

### Release (automatic)

The workflow `.github/workflows/desktop-build.yml` builds Windows, macOS and Linux and publishes a GitHub Release with
`Jade.Setup.<version>.exe`, `Jade.<version>.exe`, `Jade-<version>-arm64.dmg`, `Jade-<version>-x64.dmg`,
`Jade-<version>-x86_64.AppImage`, `jade-desktop_<version>_amd64.deb` and `SHA256SUMS.txt` (a SHA-256 line for every file).

1. Bump `VERSION`, `desktop/package.json`, `skills-lock.json`, README and the site footer, and merge to `main`.
2. The push to `main` starts the release by itself: a `plan` job reads the version in `desktop/package.json`, and if the tag `desktop-v<version>` does not exist yet it builds all three systems and the `release` job creates the tag at that commit and publishes. If the tag exists, nothing is built. Two more ways to start it:
   - push a tag that matches the app version: `git tag desktop-v2.7.0` then `git push origin desktop-v2.7.0`;
   - or open Actions > **Build Jade Desktop** > **Run workflow** on `main`, tick **release** (and **prerelease** if you want). Use this to refill a release whose build failed.
3. The tag must equal `desktop-v<desktop/package.json version>`, so a wrong tag fails before anything is published. Running it again for the same tag replaces the files.
4. Only the `release` job has `contents: write`. Pull requests that touch `desktop/` or `cli/` still run the three builds and keep the files as run artifacts for 14 days.
5. macOS builds on `macos-14` (both dmg files from one runner). Each job has a `timeout-minutes` and the build step retries once, because dmg creation and the Linux packager download fail now and then.

Local build still works: `npm ci && npm test && npm run build:win` (Windows) or `npm run build:mac` (Mac).

### Signing later

Get a code-signing certificate (OV or EV, or Azure Trusted Signing), then set `CSC_LINK` (path or base64 of the `.pfx`) and `CSC_KEY_PASSWORD` in the build environment, or configure `win.azureSignOptions`. electron-builder signs the installer, the uninstaller and the app automatically. SmartScreen reputation still builds up over downloads.

## 7. Troubleshooting

| Problem | Fix |
| --- | --- |
| "Jade needs Python 3.10+" | install Python, or Settings > Choose python.exe, then Try again |
| An AI shows OFFLINE | run its login command in a terminal, then press Scan again |
| SmartScreen blocks the app | More info > Run anyway (unsigned build) |
| The engine stopped | Settings > Restart engine; the last lines of its error are shown in the chat |
| Nothing happens after Stop with an API key | the current model call finishes first, then the task stops |

Design decisions: [ADR 0003](adr/0003-jade-desktop.md).
