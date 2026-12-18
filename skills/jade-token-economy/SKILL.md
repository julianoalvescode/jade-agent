---
name: jade-token-economy
description: Spend fewer tokens without losing correctness. Use on every Jade invocation — triage when to skip memory and RAG, a per-turn context budget, distilled passages, progressive session summaries, memory and RAG before reading, saved flows and handoffs instead of rediscovery, rtk to compress command output, focused reads and checks, lean context and cache-friendly sessions. Never trade correctness, security or evidence for tokens.
---

# Jade — token economy

Every turn re-sends the whole context, so waste compounds. Spend tokens where
they buy correctness; cut everything else. Correctness, security and real
evidence always win over savings.

## Triage: when to skip memory and RAG

Retrieval costs tokens too. Decide first, in this order:

| Situation | Memory `brief` | RAG `context` |
| --- | --- | --- |
| Small talk, thanks, a yes/no about the last answer | Skip | Skip |
| The user's message holds every fact needed (pasted text, explicit values) | Skip | Skip |
| Follow-up inside the same task, brief already in context | Skip | Only for a new question |
| General knowledge (language syntax, public library API) | Skip | Skip |
| Mechanical edit in a file already open | Skip | Skip |
| Anything about this project: names, fields, rules, conventions, past decisions | Run | When memory does not answer |
| Before asking the user a question | Run | Run |

When unsure, run `brief` with a short query; it is capped and cheap.

## Context budget

Default ceilings per turn. Lower them for a small task; raise one only with a
reason you can state.

| Block | Ceiling | How |
| --- | --- | --- |
| `<active_memory>` start pack | 2,500 chars (~600 tokens) | `memory.py start --max-chars 2500` (same pack as `brief`) |
| `<rag_context>` | 2,400 chars (~600 tokens), at most 5 passages | `rag.py context --max-chars 2400` or `--max-tokens 600` |
| `<reference_examples>` | 1,500 chars, at most 3 | `memory.py examples --k 3` |
| One file read | the smallest range that answers; about 200 lines | read by symbol or line range |
| Command output | failures and the last 40 lines | `rtk`, `--reporter=dot`, `Select-Object -Last 40` |

If the budget runs out before the evidence is enough, stop and say which fact is
missing; do not widen every ceiling at once.

## Distill before keeping

- Keep only the lines that answer the question and cite their `path:start-end`;
  `rag.py` already does this when a ceiling is set.
- Replace a long log or response with its key lines plus where to find the rest.
- Drop near-duplicates: one passage per file section is enough.
- Never distill away an error message, a failing assertion or evidence you will
  quote; keep those verbatim.

## Progressive summary for long sessions

- Every few completed steps, and always before compaction or a context switch,
  write or update one `handoff` for the topic: Goal, Decisions, Done, Failed,
  Next, Open. Keep it under about 15 lines.
- Supersede the previous handoff of the same topic instead of adding another.
- `memory.py handoff "<topic>"` (or `finish` at the end) supersedes it for you.
- After compaction, resume from the handoff and `brief`, not from memory of the
  conversation; re-read live status before reporting it.

## Order of operations

1. **Remember before reading.** Run `jade-memory` `start --query "<task words>"`
   (last handoff, lessons, glossary, short RAG excerpts under one budget; it also
   refreshes the docs index, so `rag.py ingest` is only needed for code areas).
   Widen with `search` or `list --kind handoff` only when the brief is not enough.
2. **Reuse a flow.** `search` flows for the task (PR, E2E, release, ticket
   update). Follow a matching flow instead of rediscovering steps.
3. **Retrieve before scanning.** `rag.py context "<question>" --k 5` before
   opening folders. Open only the cited `path:start-end`. `NO_EVIDENCE` means
   the index does not know: say so instead of guessing.
4. **Read narrow.** Symbol or name search first, then the smallest range that
   answers the question. Do not reread a file that has not changed.
5. **Run narrow.** Focused tests and checks for the changed paths; the full suite
   only at the gate.
6. **Compress output.** Route noisy commands through `rtk` (below).
7. **Save what you learned.** Store new flows, decisions and lessons in
   `jade-memory` when they happen, and end with `memory.py finish` (the handoff),
   so the next session starts warm.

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
