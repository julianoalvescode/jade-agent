# Reporting, impediments, flow and hygiene

## 1. Status and standup (short)

- Read the live state first (ticket state, linked PR, CI) in this turn. Quote the state read. Never report from memory.
- Order: Done, Doing, Blocked, Risk. One line each. Ticket ID, then the user-visible result.
- Say `implemented`, `validated`, `PR open`, `merged`, `deployed` precisely; they are different states.
- Use dates, not "soon". A blocker without an owner and a date is incomplete.
- Manager version: outcome, risk, ask, date. No jargon, no ticket archaeology.
- Team version (standup): progress toward the sprint goal, what is in the way, what help is needed. It is for the developers, not a status meeting for managers.
- Do not report hours or percent complete unless asked and sourced.

Template:

```
Sprint goal: <goal> - on track | at risk (why)
Done: PROJ-12 user can reset a password by email
Doing: PROJ-15 error states for the reset form (next: demo Thursday)
Blocked: PROJ-18 needs final copy from PO - owner: PO - needed by: Wed
Risk: back-end contract for PROJ-20 not published
```

## 2. Impediments

| Field | Content |
| --- | --- |
| What | The thing stopping work, in one line |
| Impact | Which tickets and the sprint goal |
| Owner | A named role or person who can remove it |
| Needed | The exact action and the date |
| Age | Days open |
| Escalate | Yes when older than the team's agreed limit or when it threatens the sprint goal |

Rules: separate what the team can solve from what needs outside help; do not mark a ticket blocked because it is waiting for the agent. Do not set the blocked flag or tag unless asked.

## 3. Sprint goal

- One sentence stating the outcome and the reason, not a list of tickets. It gives focus and allows scope to be renegotiated with the PO without changing the goal.
- When asked to draft: derive from the top-ordered items; check that every item supports it; flag items that do not.
- Mid-sprint, if work threatens the goal, report it early with options (cut, swap, extend), not a decision.

## 4. Flow metrics (Kanban Guide set)

| Metric | Meaning | Use |
| --- | --- | --- |
| Work in progress (WIP) | Items started, not finished | Keep low; many items open means waiting |
| Work item age | Time since an open item started | Best early warning; list the oldest first |
| Cycle time | Start to finish of a completed item | Forecast; use percentiles ("85% finish in 10 days or less"), needs about 30 samples |
| Throughput | Items finished per period | Capacity trend |

- Define where work starts and where it finishes before counting. Use the tracker's real state changes as evidence; say `NOT RUN` if history is unavailable.
- Cycle time describes finished items. Work item age describes unfinished ones. Do not mix them.
- Metrics are for the team to improve the system. Never rank individuals. Averages hide outliers; prefer percentiles.
- Velocity is a planning aid for one team, not a target and not comparable across teams.

## 5. Azure Boards hygiene (read-only checks)

Report findings; do not fix unless asked.

| Check | Finding |
| --- | --- |
| State vs reality | State disagrees with PR, branch or CI evidence |
| Parent and links | U.S. without parent, task without U.S., bug not linked to its U.S. |
| Acceptance criteria | Field empty or criteria in comments only |
| Stale items | No change for longer than the team's limit while open |
| Blocked | Blocked flag or tag with no reason or owner |
| Remaining work, hours | Missing or contradicting the state; mention only, never edit |
| Iteration and area | Wrong sprint, wrong area path |
| Duplicates | Same title or same linked PR in two items |
| Test cases | U.S. without scenarios, or scenarios not linked (Tested By) |

State changes follow the process workflow (states, transitions, reasons). Do not skip states or invent custom ones. Check the process before proposing a transition. Moving a state or logging hours is a write: only on explicit request, with the real value, after a reread.

## 6. Retrospective note

Draft only when asked. Keep it small and evidence-based.

| Section | Content |
| --- | --- |
| What went well | 2-3 items with ticket or metric evidence |
| What slowed us | 2-3 items: old WIP, blockers, refinement gaps, reopened bugs |
| One experiment | A single change, an owner, a date, and how to see if it worked |
| Last experiment | Result of the previous one |

Formats (pick one, rotate if it gets stale): Start-Stop-Continue; Mad-Sad-Glad; 4Ls (liked, learned, lacked, longed for); Sailboat. The format matters less than a concrete, checkable action. Fewer actions done beat a long unfinished list.

## 7. Sprint review and planning notes

- Review: show working increments against the sprint goal; collect feedback; update the backlog order. Show only what meets the team's Definition of Done.
- Planning: why is this sprint valuable (goal), what can be done, how will it be done. The team plans tasks; do not assign work for them.
- Refinement: ongoing, a small share of capacity; break items down and add detail (description, order, size).
