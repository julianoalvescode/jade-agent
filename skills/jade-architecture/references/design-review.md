# Design review

Review read-only unless authorized. Order: design, then function, then the rest. Seek continuous improvement, not perfection: block on a violated rule, missing evidence or an unrecorded trade-off.

## Step 1: pick the top attributes

ISO/IEC 25010:2023 has nine product quality characteristics. Choose at most three that drive this change and write each as a scenario.

| Characteristic | Ask |
| --- | --- |
| Functional suitability | Does the design cover every requirement and scenario, including failure and empty states? |
| Performance efficiency | Latency, throughput and resource budget on the changed path: stated and measurable? |
| Compatibility | Coexistence with other systems; interoperability of formats and protocols? |
| Interaction capability | Usability, accessibility, error messages, self-descriptive API and UI? |
| Reliability | Failure modes, timeouts, retries, idempotency, recovery, data loss window (RPO) and recovery time (RTO)? |
| Security | Authn/authz per resource, input validation, secrets, data exposure, audit trail? |
| Maintainability | Modularity, testability, analyzability, replaceability; can one team change it safely? |
| Flexibility | Scalability, configurability, portability, installability? |
| Safety | Can it harm people, assets or environment on failure? Usually `N/A`; state it. |

Scenario format (six parts): source, stimulus, artifact, environment, response, response measure.
Example: "Under 500 requests/s (environment), a client (source) lists orders (stimulus) on the orders API (artifact); p95 latency stays under 300 ms (response measure)."

An attribute with no measure is `OPEN`. Do not invent numbers: ask or mark `BLOCKED`.

## Step 2: checklist by quality attribute

Apply only the rows for the chosen attributes. Each unchecked item needs evidence or a recorded reason.

| Attribute | Checks | Evidence |
| --- | --- | --- |
| Design fit | Belongs in this codebase, not a library or another service; integrates with existing patterns; no speculative generality; now is the right time | Diff, module map, existing ADRs |
| Maintainability | Dependencies point one way; no cycles; names follow the domain language; one reason to change per module; tests at the real boundary | Dependency-rule or lint output, test list |
| Reliability | Timeout, bounded retry with backoff, idempotency key, circuit or fallback on each remote call; partial failure handled; migration reversible | Code lines, failure test, migration up/down |
| Performance | Budget stated; no N+1 or unbounded list; pagination; cache has an invalidation rule | `EXPLAIN`, query count, benchmark, bundle size |
| Security | Server-side authz per resource; trust boundaries drawn; secrets not in code or logs; least privilege | Authz test, data-flow note, secret scan |
| Compatibility | Additive change, or a versioned break with consumers named; old and new run together during rollout | Schema diff, consumer list, contract test |
| Flexibility | Stateless where it must scale; config via environment; no hard-coded host or tenant | Config review, load or scale note |
| Interaction | Errors are actionable; API is consistent with neighbors; accessible states complete | Error samples, API examples |
| Operability | Logs, metrics and traces at the new boundary; health check; alert or SLO impact; rollback plan | Log lines, dashboard link, runbook note |
| Data | Owner named; constraints; indexes; retention; backfill plan; no shared writes across modules | Schema, migration plan |
| Cost | New paid resource, instance size or egress named | Estimate or `OPEN` |

## Step 3: trade-off analysis (ATAM lite)

Run this for any ADR-level decision, in order, in 10 lines or fewer:

1. **Drivers:** top 3 scenarios with measures.
2. **Approach:** the option, in one sentence per option.
3. **Sensitivity points:** parameters where a small change moves one attribute a lot (pool size, cache TTL, batch size).
4. **Trade-off points:** one decision that moves two attributes in opposite directions (consistency vs latency; autonomy vs operations cost).
5. **Risks:** a decision that threatens a driver, with the scenario it breaks.
6. **Non-risks:** decisions checked and fine.
7. **Mitigation:** fitness function, spike, feature flag or rollback for each risk.

Output as a table: `risk | scenario threatened | likelihood | impact | mitigation | state`.

## Step 4: evolutionary guard (fitness functions)

An architectural rule that matters gets an automated check, run in CI or a local command. Use the project's tool; do not install one without authorization.

| Rule | Check type |
| --- | --- |
| Module A does not import module B internals | Dependency rule (ArchUnit, Spring Modulith `verify()`, dependency-cruiser, import-linter, or a grep test) |
| No cycles between packages | Cycle test in the same tool |
| Response time budget | Benchmark or load test with a threshold |
| Bundle or image size budget | CI size check |
| Public API unchanged except additions | OpenAPI/schema diff or contract test |
| Layering (controller does not touch repository) | Dependency rule |
| No shared tables across modules | Query/migration review test |

If the project has no tool, propose the smallest check (a test that fails on a forbidden import) and mark the tool `NOT RUN`.

## Step 5: code review at tech-lead level

| Look at | Question |
| --- | --- |
| Design | Do the pieces interact sensibly; is the change in the right layer? |
| Functionality | Does it behave well for users, including concurrency and failure? |
| Complexity | Could another engineer understand it fast; any over-engineering? |
| Tests | Do they fail when the code is broken; do they sit at the right level? |
| Naming and comments | Do they say why, not what? |
| Consistency | Does it follow the project's pattern over personal taste? |
| Documentation | Are ADR, README, API docs and OpenSpec artifacts updated? |

Rules:

- Small, focused changes. Ask to split a diff that mixes refactor, feature and migration.
- Approve when the change improves code health, even if not perfect. Prefix optional remarks with `Nit:`.
- Technical facts and data beat opinions. The project's style guide and ADRs beat preference.
- Report findings as severity, location, impact, fix. Severities: `blocker` (violates a rule or loses data), `major` (risk without mitigation), `minor`, `nit`.

## Modular monolith vs services

| Signal | Lean to |
| --- | --- |
| One team, domain still moving, no independent scaling need | Modular monolith with enforced boundaries |
| Part needs separate scaling, release cadence, failure isolation or language | Extract that module as a service |
| Several teams block each other on one deploy | Extract along a proven bounded context |
| No automated deploy, monitoring or tracing yet | Do not add services |

Before extracting, check: module has its own tables, a public API, no shared transactions, an owner, and a rollback path. State the operations cost accepted (network failure, eventual consistency, deployment, tracing).
