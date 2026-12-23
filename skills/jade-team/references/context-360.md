# Context 360

A real team knows the whole application before it changes one line: every repository, every consumer of a contract, the tickets, the design, the environments and how production behaves. Jade builds that picture at the start of each task (phase 0 of the critical team lifecycle), keeps it in memory, and **asks for access instead of guessing** when an input is missing.

## The map

Fill one row per source. A source that exists but was not read is a gap, not a fact.

| Source | What Jade needs from it | Where it is declared | Read with |
| --- | --- | --- | --- |
| Front-end repositories | Screens, shared components, every place showing the same data (detail, list, print, export) | `jade.project.json` `frontend`, `otherRepositories` | Git, code search |
| Back-end repositories | Endpoints, DTOs, consumers, jobs, migrations, the ref deployed in each environment | `backends`, `otherRepositories` | Git at the deployed ref |
| Other services and squads | Who else produces or consumes the contract or event | `otherRepositories` (`role`) | Git, contract files |
| Requirements | U.S. text and rules, acceptance criteria, bug history, comments, parent and sibling items | `jira` or `boards` | `jade-delivery` |
| Design | Figma frames for the flow, states and components | `figma.fileUrls` | `jade-figma-to-code` |
| Documentation | Architecture, ADRs, business rules, runbooks, OpenSpec specs | `confluence`, `docs`, `openspec/` | `jade-delivery`, `rag.py` |
| Environments | URLs, which version runs where, how to tell a deploy finished | `environments`, `pipelines` | `jade-devops` (read status live) |
| Production signals | Logs, dashboards, error tracker, alerts for the touched path | `observability` | `jade-observability` |
| Team knowledge | Past decisions, corrections, glossary, last handoff | `.jade/memory/memory.db` | `jade-memory` `start` |

## Routine

1. **Start from memory.** `memory.py start --query "<ticket and task words>"`: last handoff, decisions, glossary and the project map saved before.
2. **Read the declared sources** in `jade.project.json`. Empty fields are unknown, never "not needed".
3. **Trace the change end to end.** From the screen to the API, the service, the data and every other consumer; and backwards from the data to every screen that shows it. Name each hop with file and line.
4. **Find the blind spots.** For each row of the map: read, not available, or not relevant (with the reason).
5. **Ask for access** for every blind spot that can change the outcome (see below). Continue with the parts that do not depend on it.
6. **Save the map.** `memory.py add project "<repo or source>"` for durable facts (repo purpose, deployed ref rule, owner squad) and `add glossary` for terms and fields confirmed in code. Never store secrets or live status.

## Asking for access

Ask once, grouped, with a reason per item. Never ask for a password or token in the chat; ask the user to grant access, connect the tool, clone the repository or share the page.

```
Access needed - <ticket id>
1. <repo/page/board/dashboard> - why: <question it answers> - blocks: <what waits for it> - without it: <assumption or BLOCKED>
2. ...
I can continue now with: <parts that do not depend on these>.
```

- Ask before building when the gap affects contract, data, security, money or a business rule; otherwise proceed with the assumption written down.
- When access arrives, record it in `jade.project.json` (if the user allows editing it) or in memory as a `project` entry, so the next task does not ask again.
- Access is read-only unless the user authorizes writes. Having access is not permission to change.

## Blind-spot rules

- Never claim "the back end supports it" without reading the back end at the deployed ref.
- Never claim "no other screen is affected" without searching every front-end repository for the same field or endpoint.
- Never claim "no other squad consumes it" without checking the event or contract consumers you can see; unknown consumers make the check `BLOCKED`.
- Never infer production behavior from local data; say what was not observed.

## Context block (in the team critique)

```
Context 360 - <ticket id>
Read: <sources with ref or version>
Traced: <screen -> endpoint -> service -> data -> other consumers, file:line>
Blind spots: <source -> access asked | not relevant: reason>
```
