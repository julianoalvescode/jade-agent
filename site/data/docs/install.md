# Install Jade's skills in your AI client

This page installs Jade's **skills** (the playbook your AI client follows). To use the standalone terminal app instead, see [cli.md](cli.md).

Every command below was checked against `scripts/install.py`. The installer has no other flags than the ones shown.

## 1. Requirements

| Need | Why | Check |
| --- | --- | --- |
| Python 3.10+ | runs the installer | `python --version` (Windows: `py -3 --version`) |
| Git | the full install downloads 21 community skills at pinned commits | `git --version` |
| Node and npm (optional) | only for the OpenSpec CLI | `node --version` |

No network? Add `--core-only`: it installs only Jade's own 19 skills and never calls Git.

## 2. Get Jade

```bash
git clone https://github.com/julianoalvescode/jade-agent.git
cd jade-agent
```

## 3. Install into a project

Pick the line for your client. `--project` is the folder of **your** project (default: the current folder). Run from the `jade-agent` folder.

| Client | Command argument | Skills go to | Also written |
| --- | --- | --- | --- |
| Claude Code | `claude-code` | `.claude/skills/` | `.claude/agents/jade.md` (the Jade agent) |
| Codex | `codex` | `.agents/skills/` | `JADE.md` |
| Cursor | `cursor` | `.cursor/skills/` | `JADE.md` |
| GitHub Copilot | `github-copilot` | `.github/skills/` | `JADE.md` |
| Windsurf | `windsurf` | `.windsurf/skills/` | `JADE.md` |
| Gemini CLI | `gemini-cli` | `.gemini/skills/` | `JADE.md` |
| Cline | `cline` | `.cline/skills/` | `JADE.md` |
| Kiro, and any other client that reads `.agents/skills` | `universal` | `.agents/skills/` | `JADE.md` |

Every install also writes `jade.project.example.json`, `.mcp.jade.example.json` and a receipt `.jade/installation-<client>.json`. It never edits your `CLAUDE.md`, `AGENTS.md`, `.mcp.json` or personal settings.

**PowerShell (Windows)**

```powershell
python scripts\install.py claude-code --project C:\path\to\my-project
python scripts\install.py codex --project C:\path\to\my-project --core-only
```

**bash (macOS, Linux, Git Bash, WSL)**

```bash
bash scripts/install-skills.sh claude-code --project /path/to/my-project
bash scripts/install-skills.sh codex --project /path/to/my-project --core-only
```

`install-skills.sh` only calls `python3 scripts/install.py` with your arguments, so both forms are the same.

### Claude Code: project or global

- Project (recommended): `--project /path/to/my-project`. The skills live in the repo and travel with it.
- Global (every project): point `--project` at your home folder: `python scripts\install.py claude-code --project $HOME` (PowerShell) or `... --project ~` (bash). The skills land in `~/.claude/skills` and the agent in `~/.claude/agents/jade.md`. The example files and the receipt are written into your home folder too.

### Codex, Cursor, Copilot, Windsurf, Gemini CLI, Cline, Kiro

These clients get the same skill folders in the folder shown above, plus `JADE.md` (the Jade operating prompt). The installer does not touch your `AGENTS.md` or rules file, so connect them yourself: add one line to the client's rules or instructions file, for example `Read JADE.md and follow it for every task.` Check the client's own documentation for where it reads skills and rules; the folders above are the ones this installer writes.

Kiro has no dedicated target: use `universal`. The `jade` CLI also works with your Kiro login, with no skills install: see [cli.md](cli.md).

## 4. Check it worked

```bash
ls .claude/skills/jade-workflow/SKILL.md      # Claude Code; use the folder from the table for other clients
cat .jade/installation-claude-code.json       # lists every installed path with a fingerprint
```

PowerShell: `Test-Path .claude\skills\jade-workflow\SKILL.md` and `Get-Content .jade\installation-claude-code.json`.

Then open the client in the project and ask: `Use the Jade agent. List the Jade skills you can see.` It should name `jade-workflow`, `jade-openspec`, `jade-team` and the others. In Claude Code you can also run `/agents` and look for `jade`.

If the installer prints `Installation not completed: Existing file differs: ...`, a file already exists with other content. Review it, then use `--replace` (next section).

## 5. Update

Pull the new version of Jade, then run the same command with `--replace`:

```bash
git -C /path/to/jade-agent pull
bash scripts/install-skills.sh claude-code --project /path/to/my-project --replace
```

Files that differ are replaced and the old copies are kept under `.jade/backups/install-<random>/`. Identical files are left alone. If any step fails, the installer restores what it had already changed.

## 6. Uninstall

There is no uninstall command. The receipt lists exactly what was installed. First list it (nothing is deleted):

```bash
python3 - <<'EOF'
import json
r = json.load(open(".jade/installation-claude-code.json"))
print("\n".join(sorted(r["files"])))
EOF
```

PowerShell: `(Get-Content .jade\installation-claude-code.json | ConvertFrom-Json).files.PSObject.Properties.Name`.

Delete those paths, then `.jade/installation-claude-code.json`. Leave `.jade/memory/` if you want to keep Jade's project memory.

## 7. OpenSpec

Jade always works inside OpenSpec. Install the CLI once, then initialize each project:

```bash
npm install -g @fission-ai/openspec@latest
openspec --version
openspec init
```

Without the CLI Jade writes the same files by hand and reports `openspec validate` as `NOT RUN`. Jade does not commit `openspec/` unless the project already versions it or you ask.

## 8. Connectors (Jira, Confluence, GitHub, Figma)

Jade reuses connectors already authenticated in your client and never stores credentials. The installer writes `.mcp.jade.example.json`; copy only the entries you need into your own MCP config.

```bash
claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp
claude mcp add --transport http figma https://mcp.figma.com/mcp
```

Then open `/mcp` in Claude Code and finish the sign-in for each. For GitHub use an authenticated `gh` CLI, or the entry in the example file with the `JADE_GITHUB_PAT` environment variable (set it in your shell, never in a file). Without Figma's `get_design_context` Jade records `BLOCKED` on the visual step. More detail: [connectors.md](connectors.md).

## 9. `jade.project.json`

Copy `jade.project.example.json` to `jade.project.json` (it is git-ignored) and fill in only what you know. An empty field means unknown, not a contract. Never put tokens, cookies, passwords or customer data in it. A URL names a resource; it does not grant permission.

| Field | What to put |
| --- | --- |
| `projectName` | Short name of the project |
| `frontend` | `repository`, `localPath`, `baseBranch`, `validationCommands` (lint, types, tests to run) |
| `backends[]` | One entry per back end: `name`, `repository`, `localPath`, `ref` (branch or tag), `contractPaths` (OpenAPI or schema files) |
| `otherRepositories[]` | Any other repo Jade should know: `name`, `repository`, `localPath`, `ref`, `role` (for example `shared-ui`, `infra`) |
| `jira` | `siteUrl`, `projectKey` |
| `boards` | Work board: `provider`, `organizationUrl`, `project`, `areaPath` |
| `confluence` | `siteUrl`, `spaceKey`, `authoritativePages[]` |
| `docs[]` | Other documents: `name`, `url`, `authoritative` (true when it wins over other sources) |
| `environments[]` | `name`, `url`, `deploymentEvidenceUrl` (where a deploy is proven) |
| `pipelines[]` | `name`, `url`, `deployStage` |
| `observability` | `logs`, `dashboards[]`, `errorTracking` |
| `figma` | `fileUrls[]` |
| `definitionOfDone[]` | Your team's checklist, one line each |

Jade reads this file at the start of a task ("Context 360") and asks you for access to anything that is missing and matters.
