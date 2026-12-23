# Handoff format

A handoff moves work from one role to the next, or from one session to the next. It carries facts and one ask. It is the contract between roles: the receiver must not need the sender's chat history.

## Template

```
From: <role> -> To: <role>
Goal: <one sentence, observable>
Risk: R0|R1|R2|R3   Roles selected: <list>   Skipped: <role: reason>
Done: <what changed; files by absolute or repo-relative path>
Decisions: <choice + reason, one line each>
Open: <questions, assumptions, unknowns>
Evidence: <check: command or file -> PASS|FAIL|BLOCKED|NOT RUN|N/A>
Ask: <the one thing the receiver must check or decide>
```

## Rules

- Under 12 lines; link files instead of pasting them.
- State assumptions as assumptions. Never present a guess as a fact.
- List only evidence that exists. A check not run is `NOT RUN`.
- One `Ask` per handoff. Several asks mean several handoffs.
- Do not include secrets, tokens or personal data.
- Record durable decisions and the final handoff with `jade-memory` (`memory.py finish --done ... --next ...`).

## Example

```
From: Back end -> To: Security
Goal: Add GET /orders/{id}/invoice for the order owner.
Risk: R3   Roles selected: Tech Lead, Back end, Security, QA, SRE   Skipped: DevOps: no pipeline change
Done: OrdersController, InvoiceService, openapi.yaml
Decisions: 404 (not 403) for other users' orders to avoid id probing.
Open: Is the invoice PDF cached by the CDN? Unknown.
Evidence: integration test owner/other user -> PASS; openapi diff -> PASS; load test -> NOT RUN
Ask: Check authorization per resource and the response headers for caching.
```

## Common handoff paths

| From | To | Typical ask |
| --- | --- | --- |
| Scrum Master | Tech Lead | Confirm slices and design fit |
| Tech Lead | Front end / Back end | Implement slice N inside these boundaries |
| Back end | Front end | Contract changed: types and error codes |
| Front end | UX/UI | Check states, copy and accessibility |
| Builder roles | Security, Observability, SRE | Review the changed boundary |
| Any | QA | Build the scenario matrix and run the checks |
| QA | Scrum Master | Evidence per criterion, open risks, done or not |
