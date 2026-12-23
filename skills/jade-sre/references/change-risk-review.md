# Change risk review

Read-only analysis of a diff, ticket or plan. Output is a table plus a verdict. Scale to impact: low gets the one-line note, medium sections 1 to 4, high everything.

## Inputs to collect

| Input | Where to look |
| --- | --- |
| What changes | Diff, PR, migration files, config and flag files, ticket |
| Who calls it | Callers via grep, routes, jobs, consumers, API clients |
| What it calls | Outbound clients, queues, caches, databases, third parties |
| Traffic and size | Existing metrics, load notes, table sizes in docs; mark unknown if unavailable |
| Targets | SLO files, alert rules, runbooks, README, `jade.project.json` |
| History | Past incidents, postmortems, `jade-memory` lessons for the same area |

If an input is not reachable, write `unknown` and `BLOCKED` for that row. Do not estimate silently.

## 1. Blast radius

- List affected users, tenants, regions, data sets and downstream services.
- A shared component (auth middleware, base client, common table, shared cache key space) widens radius to every caller.
- State the worst realistic case in one sentence: what breaks, for whom, how visibly.

## 2. Reversibility

| Change type | Revert path to name | Irreversible side effects to check |
| --- | --- | --- |
| Code only | Previous version redeploy or flag off | None usually; check emitted messages and external calls |
| Config or flag | Previous value | Cached values, in-flight requests |
| Schema migration | Down migration or forward fix | Dropped columns, rewritten data, long locks |
| Data backfill | Snapshot or reverse script | Overwritten values, notifications sent |
| Queue or event contract | Dual-read or dual-write window | Messages already published in the new shape |
| Money or external side effect | Compensating transaction | Charges, emails, webhooks already sent |

Rules:

- Migrations follow expand, then contract: add nullable or new structures first, switch code, remove old structures in a later release.
- Old and new code run together during a rollout. Check both read and write paths against both schema versions.
- A change with no revert path is `HIGH` unless it is purely additive.

## 3. Exposure control

Prefer the project's existing mechanism: feature flag, percentage rollout, canary, tenant allowlist, dark launch or shadow traffic. Record which one applies and what the flag default is. "None" is a valid answer for low impact and a finding for high impact. Do not create rollout tooling; route that to `jade-devops`.

## 4. Failure modes

Walk each that applies. Mark the rest `N/A` with a reason.

| Mode | Question |
| --- | --- |
| Dependency down | What does the caller return? Is there a timeout, a degraded result, a cached fallback? |
| Dependency slow | Do threads, connections or workers pile up? Is there a concurrency or queue limit? |
| Retry storm | Do retries use backoff and jitter with a cap? Can several layers retry the same call and multiply load? |
| Duplicate or reordered input | Is the operation idempotent? Does the consumer tolerate redelivery? |
| Partial deploy | Does old code survive new data and new code survive old data? |
| Bad input | Empty, huge, malformed, unexpected encoding; are limits enforced at the boundary? |
| Startup and restart | Cold cache, thundering herd, slow warm-up, health check order |
| Resource exhaustion | Memory growth, unbounded list, connection leak, disk, file descriptors |
| Time | Clock skew, timezone, expiring token or certificate, scheduled job overlap |
| Cascading | Can this path take down unrelated paths through shared pools or locks? |

## 5. Detection

- Name the existing signal that would show this change failing (error rate, latency percentile, queue depth, saturation) and the alert or dashboard that carries it.
- Estimate time to detect: immediate, minutes, or only by a user report.
- No signal: record a gap and route instrumentation to `jade-observability`. Do not add it from this skill.

## 6. Capacity

- Extra queries, calls, bytes or messages per request, and the expected request rate.
- Query shape: new index needed, full scan risk, lock duration on large tables.
- Fan-out and amplification: one request causing N downstream calls.
- When numbers are unknown, require a measurement (see [resilience.md](resilience.md) load testing) for high impact, or state the assumption.

## 7. Verdict table

```markdown
| Dimension | Finding | Evidence (file, line, command, link) | State |
| --- | --- | --- | --- |
| Blast radius | | | |
| Reversibility | | | |
| Exposure control | | | |
| Failure modes | | | |
| Detection | | | |
| Capacity | | | |

Verdict: LOW | MEDIUM | HIGH
Reasons: ...
Required before merge: ...
Recommended after merge: ...
Open questions and unknowns: ...
```

Verdict guide:

- `HIGH`: no revert path, irreversible side effects, shared component, money, auth or PII, no detection signal, unknown capacity on a hot path.
- `MEDIUM`: revert path exists but costs time or a deploy; partial detection; new dependency with a defined fallback.
- `LOW`: additive, behind a flag or isolated, instant revert, existing detection.

A `HIGH` verdict does not block by itself. It lists the mitigations required, and the person who owns the release decides. Never approve or merge on the user's behalf.

## Release timing

- Avoid recommending high-risk changes outside business hours support, on Fridays or during an open incident, or when the project's error budget policy says to freeze. Quote the policy when it exists.
- Recommend a small, separately revertable change over a bundled one. Suggest splitting a high-risk PR when the parts can ship independently.
