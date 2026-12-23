# Resilience, capacity, load tests and chaos

Review and design rules. Running experiments against shared or production systems needs an explicit request, an owner and a stop condition. Default output is a plan and the code or test changes in scope.

## Dependency failure handling

Treat every call across a process or network boundary as able to fail, hang or answer wrongly.

| Rule | Check |
| --- | --- |
| Explicit timeout on every outbound call (connect and total) | Grep the client config; no default-infinite timeouts |
| Timeouts nest: inner call timeout is shorter than the caller's deadline | Compare values along the call chain |
| Retry only idempotent or keyed operations, only on transient errors | Retry condition is a list, not "any error" |
| Backoff with jitter, a max attempts and a total time cap | No tight retry loops |
| One retry layer per path | Do not retry at client, gateway and caller together |
| Circuit breaker or fail-fast when the project already uses the pattern | Reuse the existing library and settings |
| Bulkheads: separate pools or limits per dependency | A slow dependency cannot take every worker |
| Bounded queues and concurrency | No unbounded memory or thread growth |
| Load shedding: reject early when saturated | Return a fast 429 or 503 with Retry-After instead of timing out |
| Deadline propagation | Pass remaining time downstream when the stack supports it |

## Graceful degradation

Turn hard dependencies into soft ones where the product allows: the component keeps its core function when a dependency is unhealthy.

| Degraded result | Use when |
| --- | --- |
| Stale cached value (with age bound) | Reads that tolerate staleness |
| Default or static response | Recommendations, personalization, banners |
| Reduced feature (hide the widget, disable the optional step) | Non-critical features |
| Queue the work and accept now, process later | Writes that tolerate delay |
| Read-only mode | Write path down, read path healthy |
| Clear error with retry guidance | No safe fallback; never fake success for money or data writes |

Rules:

- Classify each dependency as critical (core function fails without it) or non-critical (feature degrades). Record it.
- The degraded path must be tested, not only written. A fallback never exercised is `NOT RUN`.
- Degraded responses are observable: a log field or metric says "degraded" (instrumentation is `jade-observability`).
- Liveness checks do not depend on external services. Readiness may reflect critical dependencies only, never optional ones.
- On the front end, the user sees a calm, specific state, not a blank page or raw error (see `jade-frontend` states).

## Capacity planning

- Start from demand: current and forecast request rate, data growth, peak versus average, known events (campaigns, month end, batch windows).
- Find the limiting resource per component: CPU, memory, connections, disk, IOPS, rate limits of third parties, queue consumers.
- Keep headroom for failure: the service must carry peak load with one instance or zone lost.
- Prefer measured per-unit cost (CPU per request, rows per query) over guesses. Record the source and date of each number.
- Check limits that grow with data: unindexed filters, unbounded pagination, report exports, per-tenant maximums.
- Autoscaling is not capacity planning. Check scaling lag, max replicas, cold start and downstream limits (database connections) that scaling cannot lift.
- Output: a short table (resource, current, forecast, limit, headroom, action) and assumptions. Provisioning belongs to `jade-devops`.

## Load testing basics (k6)

Use the project's existing load tool and scripts first. If the project uses k6 or asks for it, follow these rules. Do not add k6 as a dependency without request.

| Test type | Purpose | Shape |
| --- | --- | --- |
| Smoke | Script works; baseline at minimal load | A few virtual users, short |
| Average load | Behavior at typical production load | Ramp up, hold, ramp down |
| Stress | Behavior above typical load; where it degrades | Higher plateau, longer ramp |
| Spike | Sudden surge and recovery | Abrupt rise, short hold, drop |
| Soak | Leaks and drift over hours | Typical load, long duration |
| Breakpoint | Find the outer limit | Rising load until thresholds fail; dedicated environment only |

Rules:

- Target an authorized environment you own, never production or third parties, unless the user explicitly approves the exact host and window. Record the host in the evidence.
- Define pass criteria as thresholds before running: for example error rate under 1% and p95 latency under the SLO value. A test with no threshold proves nothing.
- Use realistic data, think time and a request mix taken from real traffic shares. Avoid hitting one cached URL.
- Separate the load generator from the system under test and watch its own saturation.
- Run the smoke test first, then increase. Stop on threshold failure, error spike or a signal from the owner.
- Use test accounts and synthetic data. Never put real credentials or personal data in scripts; read secrets from the environment.
- Report: test type, target, duration, load shape, thresholds, results (requests, error rate, p95 and p99), the bottleneck observed, and the limits of the test.
- A load test result is `PASS` only with the threshold output. Without an authorized target the state is `BLOCKED`.

Minimal threshold sketch (adapt to project style and the real SLO values):

```javascript
export const options = {
  stages: [
    { duration: '2m', target: 50 },
    { duration: '5m', target: 50 },
    { duration: '1m', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};
```

## Chaos engineering principles

Chaos engineering is experiments that build confidence the system survives turbulent conditions. It is not random breakage.

1. Define steady state with user-facing measurements (success rate, latency against the SLO), not internal counters.
2. Write a hypothesis: "when X fails, Y stays within Z".
3. Inject realistic faults: instance loss, dependency latency or errors, network partition, full disk, expired certificate, bad deploy.
4. Limit the blast radius: smallest scope first, a non-production environment first, a kill switch, abort conditions tied to the SLO.
5. Run with the owner present, during working hours, with on-call informed.
6. Compare with the hypothesis, record the finding, fix, and rerun to confirm.
7. Automate only after a manual run was understood.

Do not run fault injection from this skill without an explicit request. Without one, produce the experiment plan:

```markdown
Experiment: <name>
Hypothesis: when <fault>, <steady-state metric> stays <bound>
Scope and environment: <where, which share of traffic>
Fault and duration: <what is injected>
Abort conditions: <metric thresholds, owner call>
Observability needed: <signals to watch>
Rollback of the experiment: <how the fault is removed>
Owner and window: <role, time>
```

## Resilience review of a change (quick pass)

- [ ] Each new outbound call has timeout, bounded retry, and a defined failure result.
- [ ] Failure of a non-critical dependency does not fail the request.
- [ ] Queues and pools are bounded; overload is rejected fast.
- [ ] Idempotency holds under retry and redelivery.
- [ ] Degraded path has a test; recovery after the dependency returns is tested.
- [ ] No new hard dependency on a health check or startup path.
- [ ] Capacity impact estimated; load test planned for high impact.
