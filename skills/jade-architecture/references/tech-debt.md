# Technical debt

Debt is a knowing trade: a shortcut that gives value now and costs more on every later change. Record it when you take the shortcut. Do not record every code smell.

## What counts

| Counts | Does not count |
| --- | --- |
| Deliberate shortcut taken to meet a date or reduce risk | Ordinary bug (use the issue tracker) |
| Known design that no longer fits (boundary leak, shared table, missing abstraction that causes repeated edits) | Style preference |
| Outdated dependency, runtime or API version with a known cost | A wish for a rewrite with no cost named |
| Missing test, observability or automation on a risky path | Feature request |
| Temporary flag, workaround or duplicate that must be removed | |

Classify (Fowler quadrant): deliberate or inadvertent, prudent or reckless. Reckless debt is a defect: fix it now, do not register it.

## Record format

Store where the project tracks work: tickets first, then `docs/tech-debt.md`, then a `TODO(DEBT-id)` code marker that points to a record. One entry per item.

```markdown
## DEBT-NNN Short title

- Status: open | scheduled | in progress | paid | accepted (will not pay)
- Date / author:
- Owner: team or person (required)
- Area: module, service or path
- Type: design | code | test | dependency | infra | docs | data
- Quadrant: deliberate-prudent | inadvertent-prudent
- Context: what shortcut and why (deadline, risk, unknown)
- Principal: effort to fix (S/M/L or days) and what the fix is
- Interest: recurring cost while it stays (extra hours per change, incident risk, blocked feature, slow build)
- Impact scenario: quality attribute hurt, with a measure when known
- Trigger to pay: concrete event (before feature X, when traffic > N, before date D, third consumer)
- Review date: YYYY-MM-DD (at most 90 days)
- Links: ADR, OpenSpec change, issue, PR, code marker
- Guard: check that stops it from growing (lint ratchet, dependency rule, size budget) or `none`
```

Rules:

- Owner, interest, trigger and review date are required. An entry without them is incomplete (`FAIL`).
- Keep the register short. About 20 active entries per team is the useful ceiling; merge or close the rest.
- Interest decides priority, not annoyance: order by (interest x how often the area changes), then by risk, then by principal.
- Do not pay debt inside an unrelated change. Open a new OpenSpec change for it, or a small separate PR the user approves.
- Close with evidence: the PR, the passing guard, the removed marker. Set `paid` and keep the entry.
- `accepted` needs a reason and a reviewer. It is a decision: write an ADR if it is architecture-level.

## When to record during a task

| Event | Action |
| --- | --- |
| You take a shortcut to stay in scope | Add the entry in the same change; link it in `proposal.md` or `design.md` |
| You find debt outside scope | Report it with path and evidence; add an entry only if the user asks or the project does it by default |
| A review finds a deferred item | Entry with owner and trigger, then the reviewer can approve |
| A migration needs a cleanup later (old column, old endpoint, flag) | Dated entry with the removal trigger |

## Ratchets

For debt you cannot pay now, stop it from growing: a lint or test with a baseline that may only improve (cycle count, forbidden imports, file size, coverage on the area). Use the project's tool; state `NOT RUN` if none exists.

## Triage output

When asked to review debt, return a table:

`id | area | interest | principal | trigger | owner | review date | proposal (pay now / schedule / accept / drop)`

Plus: items past review date, items with no owner, and the single item with the highest interest.
