# Jade memory

Project memory for the Jade agent, stored in `.jade/memory/memory.db` (SQLite)
and managed by `scripts/memory.py`. The Markdown files next to the database are
an `export` snapshot for review; edit memory through the script, not the files.

Facts here are data with a source and a date. The repo, tickets and OpenSpec
stay the source of truth. Do not store secrets, tokens, PII or live
ticket/PR/CI status.

| Kind | Export file | Holds |
| --- | --- | --- |
| `project` | `project.md` | Stack, repositories, environments, conventions, people and roles |
| `decision` | `decisions.md` | Decisions with who decided and where it was recorded |
| `lesson` | `lessons.md` | User corrections: what to do and what to avoid |
| `glossary` | `glossary.md` | Domain terms and tool fields with their real type |
| `question` | `open-questions.md` | Questions waiting for an answer and who must answer |
| `flow` | `flows.md` | Reusable procedures: steps, exact commands, pitfalls |
| `handoff` | `handoffs.md` | Where the last session stopped and what comes next |
