# Reliability targets and error budgets

Based on the Google SRE book and workbook chapters on SLOs and error budget policy.

## Terms

| Term | Meaning | Example |
| --- | --- | --- |
| SLI | A measured ratio of good events to valid events | Requests with status < 500 and latency < 300 ms, divided by all valid requests |
| SLO | Target for an SLI over a window | 99.9% over 28 days |
| SLA | Contract with consequences; looser than the SLO | Refund above 99.5% breach |
| Error budget | 1 minus the SLO, over the window | 0.1% of requests, about 43 minutes of full outage in 30 days |
| Burn rate | Speed of budget spend relative to an even spend | 1 spends exactly the budget by window end; 14.4 spends 2% in one hour of a 30-day window |

## Choosing SLIs

- Start from the user journey: what must work for the user (log in, pay, see the list).
- Typical SLIs per service type:

| Service | Availability SLI | Quality SLI |
| --- | --- | --- |
| Request-serving API | Valid requests answered successfully | Share of requests under a latency threshold (use a percentile or a threshold ratio, not the mean) |
| Async pipeline or queue | Messages processed successfully | Share processed within a freshness target |
| Batch job | Runs that completed | Runs finished before a deadline |
| Data store | Successful reads and writes | Correctness or staleness within bound |

- Define "valid" explicitly: exclude client errors (4xx caused by the caller), health checks, and synthetic traffic that is not a user.
- Measure as close to the user as is practical (load balancer or gateway beats application log beats host metric).
- Keep two to four SLIs per service. More dilutes attention.

## Setting an SLO

- Use existing SLOs from the repo, docs or ticket first. Do not replace them.
- Without one, draft from observed data: pick a level slightly below what the service achieves and users tolerate. Label it `DRAFT, unconfirmed` and name who must confirm.
- Never propose 100%. Each extra nine costs more, and dependencies cap what is reachable.
- A service cannot be more reliable than its hard dependencies in series. If a hard dependency has a lower SLO, either soften the dependency (see [resilience.md](resilience.md)) or lower the target.
- Window: a rolling 28 or 30 days is common. Say which one.

## Budget arithmetic

Allowed downtime for a window: `window_minutes * (1 - SLO)`.

| SLO | 30 days |
| --- | --- |
| 99% | 432 minutes |
| 99.9% | 43.2 minutes |
| 99.95% | 21.6 minutes |
| 99.99% | 4.3 minutes |

Request-based budget: `total_requests * (1 - SLO)` failed requests. State the request count source.

## Alerting on budget burn

Alert on the rate at which budget is consumed, not on a raw threshold alone. A common multiwindow pattern pairs a long and a short window so a page means "burning fast and still burning":

| Severity | Burn rate | Long window | Short window |
| --- | --- | --- | --- |
| Page | 14.4 | 1 hour | 5 minutes |
| Page | 6 | 6 hours | 30 minutes |
| Ticket | 1 | 3 days | 6 hours |

The numbers are a starting point. The project's existing alert rules win. Writing or editing the rules is `jade-observability`; this skill checks that the thresholds map to the SLO and that each page has a runbook.

## Error budget policy

A written policy says what happens at each budget state. Check whether the project has one; if so, quote it. If asked to draft one, use this skeleton and label values `DRAFT`:

```markdown
## Error budget policy: <service>
Owner: <team>   Approved by: <role, unconfirmed>   SLO: <target, window>

| Budget state | Actions |
| --- | --- |
| Healthy (more than X% left) | Normal release cadence and feature work |
| At risk (less than X% left) | Extra review on risky changes; reliability work prioritized in planning |
| Exhausted | Freeze changes except incident fixes, rollbacks and security patches until back within SLO; owners meet to prioritize reliability work |
| Single incident burned more than Y% | A postmortem is required and its P0 actions are scheduled |

Escalation: if the owners disagree on whether the budget is exhausted, <named role> decides.
```

The Google workbook example freezes releases (except top-priority and security fixes) when the four-week budget is exceeded, and requires a postmortem when one incident consumes a large share. Treat that as an example, not a rule.

## Review checklist for a proposed SLO or alert

- [ ] SLI measures a user-visible outcome and defines valid events.
- [ ] Measurement source and query exist (link or command) or the row is `BLOCKED`.
- [ ] Target is justified by data, user need or contract, not by habit.
- [ ] Window is stated.
- [ ] A consequence exists when the budget is spent (policy or an explicit "none yet").
- [ ] Every paging alert links to a runbook and maps to an SLO or a clear user harm.
- [ ] Dependencies' targets are compatible.
