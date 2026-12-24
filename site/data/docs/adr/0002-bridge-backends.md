# ADR 0002: Bridge backends (use the user's existing Claude Code, Codex and Kiro login)

Status: accepted (2026-12-23). Extends ADR 0001.

## Context
The `api` provider needs an API key and spends API tokens. The owner already pays for and is logged in to Claude Code, Codex (ChatGPT plan) and Kiro, and wants Jade's UI and flows on top of those accounts.

## Decision
- Drive the **official CLIs** in their documented headless modes with `subprocess` (argument list, no shell): `claude -p --output-format stream-json`, `codex exec --json`, `kiro-cli chat --no-interactive --output-format stream-json`.
- Jade **never reads tokens, cookies or credential files** of those apps and never calls private endpoints of claude.ai or chatgpt.com. Login state is read only through each CLI's own status command (`claude auth status`, `codex login status`, `kiro-cli whoami`). Detection never sends a prompt.
- Multi-turn by reusing the backend's session id (`--resume`, `exec resume`, `--resume-id`).
- Jade's identity goes in through the backend's own channel: `--append-system-prompt` (Claude) or the first message (Codex, Kiro). It is the static prefix, the lifecycle summary, the bridge rules and the memory brief, capped at 9,000 characters.
- Jade's approval levels map to each backend's permission flags: default `plan` / `read-only` / `fs_read`; `--auto` edits (`acceptEdits` / `workspace-write` / `fs_read,fs_write`); `--yolo` is the only way to the dangerous flags and prints a red warning. `jade team` is always read-only.
- Prompts go through stdin (Claude, Codex) so they never appear on a command line. `*_API_KEY` variables are removed from the child environment so the plan login is used, never API billing.
- Backend output passes through Jade's redactor. Ctrl+C and a per-turn timeout kill the whole process tree.
- Lifecycle in a bridged session cannot use Jade's tools, so the model prints marker lines (`JADE-PHASE`, `JADE-CRITIQUE`, `JADE-VERDICT`) that Jade renders as the phase tracker and panels.
- Every interactive start on a terminal scans all backends in parallel (4 s limit each; a timeout is `UNKNOWN`, never `OFFLINE`) and shows the UPLINKS panel; `--backend`, `JADE_BACKEND`, `--no-picker` and non-terminal input skip the question, and `run`/`team` never ask.
- Default backend `auto`: a logged-in backend wins over an installed one that is not logged in; order Claude Code, Codex, Kiro; else `api`.

## Alternatives
- Reuse OAuth tokens from the other apps: violates their terms and our security rules. Rejected.
- Private web endpoints: same. Rejected.
- Agent Client Protocol / SDKs: dependencies, and not available for all three. Possible later.

## Consequences
+ No API key and no API bill. + The backend's own tools, skills and sandbox do the work.
- Jade cannot show per-edit diffs for the backend's edits; the backend's permission mode is the gate.
- Output formats belong to third parties and can change; parsers ignore unknown events and tests use recorded streams.
- Kiro tool names for `--trust-tools` differ between engines (best effort). Claude streaming was verified only against the documented shape (not logged in on the test machine).
- Gemini CLI is detected but not driven (flags not verified).
