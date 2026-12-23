# Runbooks, on-call, toil and production readiness

## Runbooks

A runbook is a tested set of steps a tired person can follow at 3 a.m. Store it with the code or in the project's docs location; follow the existing format.

Each runbook, one per alert or failure scenario:

| Section | Content |
| --- | --- |
| Title and alert | The alert or symptom name it answers; link from the alert |
| Impact | What users see; severity guidance |
| Check first | Dashboards and the one or two queries or commands that confirm the problem |
| Diagnose | Decision steps: if A then check B; common causes ordered by likelihood, recent changes first |
| Mitigate | Safe reversible steps first (roll back, flag off, scale, fail over, restart); exact commands with placeholders, never real secrets |
| Verify | Which signal shows recovery and its normal range |
| Escalate | Who, when, and what information to bring |
| Do not | Dangerous actions (data deletion, unsafe restarts) and why |
| Owner and last reviewed | Role and date |

Rules:

- Steps are imperative and copy-pasteable. Each command states what it changes.
- Mark risky steps and say how to undo them.
- No secrets, tokens or personal data in the file; refer to the vault or secret name.
- A runbook is `PASS` only when someone dry-ran its commands or read-only checks and the output was recorded; otherwise `NOT RUN`.
- Update it after every incident that used it or should have.
- Prefer automation of a stable runbook step over longer prose, but only on request.

## Alert quality (review only)

| Check | Rule |
| --- | --- |
| Actionable | A human action exists and the runbook states it |
| Urgent | Needs a response now; otherwise a ticket or dashboard |
| Symptom-based | Alerts on user-visible symptoms; cause-based alerts are for diagnosis |
| Linked | Alert links to its runbook and dashboard |
| Owned | A team owns it |

Changing alert rules is `jade-observability`. Report gaps.

## On-call hygiene

Review items when the task covers on-call setup, rotas or pages:

- Pages per shift are few enough to investigate each one. A noisy alert is fixed or deleted, not tolerated.
- Every page leads to an action, a ticket or a rule change.
- Primary and secondary exist, with an escalation path and an acknowledgement timeout.
- Handoff notes between shifts: open issues, risky changes in flight, silenced alerts with expiry.
- New services have an owner and are on a rota before taking traffic.
- Operational load is bounded; a team cannot spend most of its time on reactive work and still improve the system.
- Quiet periods are used for reliability work and game days.

Jade does not edit schedules or paging tools.

## Toil

Toil is operational work that is manual, repetitive, automatable, tactical, without lasting value, and grows with service size. Google SRE aims to keep operational work under about half of engineers' time.

| Question | Toil if yes |
| --- | --- |
| Done by hand? | Yes |
| Done again and again? | Yes |
| Could a script or system do it? | Yes |
| Does it leave the service no better afterwards? | Yes |
| Does it grow with users or instances? | Yes |

Reduction order:

1. Remove the cause (fix the bug or the noisy alert).
2. Make it self-service or remove the approval step.
3. Automate it, with tests, logs and a safe failure mode.
4. Reduce its frequency or batch it.

Rules:

- Measure before proposing: count occurrences, time per occurrence, and who does it, from tickets or logs. Without data, state the estimate as an estimate.
- Rank by time saved per effort and by risk reduced.
- An automation is itself production code: review it with the change risk review, with idempotency and a dry-run mode.
- Do not build automation unrequested; deliver the ranked list and the smallest proposal.

## Production readiness review (PRR)

Run for a new service, a new critical endpoint, a new dependency or a first production launch. The review is a checklist, not a gate Jade enforces; report states and let the owner decide.

| Area | Questions | Evidence |
| --- | --- | --- |
| Ownership | Named owner team, on-call route, escalation path | Docs, service catalog |
| Targets | SLIs and SLO defined; error budget policy exists | SLO file or doc |
| Signals | Health checks, key metrics, logs, traces, alerts mapped to SLO | Dashboards, alert rules (via `jade-observability`) |
| Runbooks | One per paging alert; tested | Runbook files |
| Release and revert | Staged rollout or flag; tested revert; migration compatible with old code | Pipeline notes (via `jade-devops`), migration files |
| Dependencies | Listed, classified critical or not, timeouts and fallbacks set | Code, config |
| Capacity | Expected load, limits, headroom, load test result | Load report, capacity table |
| Failure behavior | Graceful degradation tested; behavior after restart and under overload | Test output |
| Data | Backups, restore tested, retention, migration rollback | Docs, restore log |
| Security and access | Reviewed per `jade-backend` section 6; least privilege; secrets in a vault | Review notes |
| Launch plan | Rollout steps, owner on watch, comms, rollback trigger | Plan |

State each row `PASS`, `FAIL`, `BLOCKED`, `NOT RUN` or `N/A` with its evidence. Missing ownership, missing revert path or no way to detect failure are `FAIL` for a production launch.

## Game days and drills

- A game day rehearses incident response or a failure with the people who will respond. Plan scope, scenario, roles, abort conditions and a debrief.
- Run only with the owner's approval and in a non-production environment unless explicitly agreed.
- Output: findings and action items in the postmortem format.
