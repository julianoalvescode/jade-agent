---
name: jade-token-economy
description: Spend fewer tokens without losing correctness. Use on every Jade invocation — memory and RAG before reading, saved flows and handoffs instead of rediscovery, rtk to compress command output, focused reads and checks, lean context and cache-friendly sessions. Never trade correctness, security or evidence for tokens.
---

# Jade — token economy

Every turn re-sends the whole context, so waste compounds. Spend tokens where
they buy correctness; cut everything else. Correctness, security and real
evidence always win over savings.

## Order of operations

1. **Remember before reading.** Run `jade-memory`: lessons and glossary, then
   `search` the task's key words. `list --kind handoff` when resuming work.
2. **Reuse a flow.** `search` flows for the task (PR, E2E, release, ticket
   update). Follow a matching flow instead of rediscovering steps.
3. **Retrieve before scanning.** `rag.py context "<question>" --k 5` before
   opening folders. Open only the cited `path:start-end`.
4. **Read narrow.** Symbol or name search first, then the smallest range that
   answers the question. Do not reread a file that has not changed.
5. **Run narrow.** Focused tests and checks for the changed paths; the full suite
   only at the gate.
6. **Compress output.** Route noisy commands through `rtk` (below).
7. **Save what you learned.** Store new flows, decisions, lessons and a handoff
   in `jade-memory` before ending, so the next session starts warm.

## rtk — command output compression

[rtk](https://github.com/rtk-ai/rtk) filters command output before it reaches
the context (failures only for tests, compact diffs, grouped search results).

- Check with `rtk --version`. If missing, tell the user it installs with
  `winget install rtk-ai.rtk` (Windows) or `brew install rtk`, then
  `rtk init -g` for Claude Code. Do not install it without authorization.
- When the client has no automatic rtk hook (for example PowerShell sessions),
  prefix commands yourself:

| Instead of | Use |
| --- | --- |
| `git status` / `git diff` / `git log` | `rtk git status` / `rtk git diff` / `rtk git log` |
| `npm test`, `npx jest ...`, `npx vitest ...` | `rtk test npx jest ...`, `rtk jest ...`, `rtk vitest ...` |
| `npx tsc --noEmit`, `npx eslint ...` | `rtk err npx tsc --noEmit`, `rtk err npx eslint ...` |
| `grep -rn` / `rg` | `rtk grep ...` / `rtk rg ...` |
| `gh pr view`, `gh run view --log-failed` | `rtk gh ...` |
| long logs | `rtk log <file>` |
| large JSON responses | `rtk json <file>` (or `--keys-only`) |

- `rtk gain` shows the savings; `rtk discover` lists missed chances.
- **Exceptions:** when the exact bytes matter (a diff you will quote as evidence,
  a failing assertion you must read in full, a file you will edit), run the raw
  command or read the file directly. Never let compressed output hide a failure:
  if rtk reports an error, read the real output before concluding.
- Without rtk, cap output yourself: reporters that print failures only
  (`--reporter=dot`, `--silent`), `| Select-Object -Last 40` or `| tail -40`,
  and `--porcelain` / `--stat` for Git.

## Lean context

- Keep `CLAUDE.md` / `AGENTS.md` short; move procedures into skills or `flow`
  entries. Skills load on demand; instruction files load every turn.
- Load a Jade skill only at the step that needs it (progressive disclosure).
- Prefer CLIs (`gh`, `az`, `git`) over MCP servers for simple reads; disable MCP
  servers the task does not use.
- Keep the session prefix stable so the prompt cache stays warm: do not rewrite
  instruction files or swap tools mid-task.
- Delegate verbose, answer-only work (wide searches, long logs, doc fetches) to a
  subagent on a smaller model and keep only its summary.
- Between unrelated tasks, suggest `/clear`; before compaction, record a
  `handoff` and tell `/compact` what to keep (decisions, file paths, open items).
- Match effort to the task: lower effort for mechanical edits, higher for design
  and debugging.

## Output

- Report results, not raw tool output. Quote only the lines that prove a claim.
- Do not repeat file contents you just wrote; reference the path and line.
- Prefer tables and short lists over long prose.

## Measure

When the user asks about cost or a session felt heavy, report what you can see:
`rtk gain` for command savings, the client's usage view (`/usage` or `/context`
in Claude Code) for context size, and which steps read the most. Do not invent
numbers.
