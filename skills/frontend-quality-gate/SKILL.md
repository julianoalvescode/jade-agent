---
name: frontend-quality-gate
description: Verify requirements and readiness of front-end and back-end changes with evidence from code, contract, UI, data, security, performance, tests and CI. Use for review, PR preparation, regression and completion of Jade tasks.
---

# Full-stack quality gate

The name `frontend-quality-gate` is kept for compatibility; the gate covers front end and back end.

Choose review (read-only), execution (authorized changes) or PR preparation/publication according to the request. Read the ticket and available documents, the diff and the repo instructions. Do not assume access to external systems.

## States

- `PASS`: executed or inspected with concrete evidence matching the criterion.
- `FAIL`: check executed and requirement violated.
- `BLOCKED`: access, environment, data or a decision prevents a required check.
- `NOT RUN`: relevant check not executed; explain the reason and the risk.
- `N/A`: the change does not affect the check; justify it.

Never infer PASS from the absence of errors. A build does not replace a functional test. A mock does not prove a real integration. Evidence from another commit does not prove the current diff.

## Checks by impact

| Area | Adequate evidence |
| --- | --- |
| Requirement | Criterion linked to behavior, file and test/inspection |
| Contract | Schema/code and SHA; payload, error, auth and environment |
| UI | Components/tokens, grid, states, responsiveness and rendered comparison |
| E2E journeys | Full flow per scenario with assertions, step screenshots, video and trace (masked), plus the PDF test report; see `jade-test-scenarios` |
| Accessibility | Relevant keyboard, focus, semantics, labels and contrast |
| UX | Loading, empty, error, success, action feedback and clear messages |
| Tests and code | Real commands, output/exit code and affected cases |
| Security | Data flow and controls at the changed boundaries; per-resource authz on the server; no secrets/PII in logs or the client |
| Performance | Evidence proportional to the changed path (Web Vitals, bundle, `EXPLAIN`, query count); no invented metrics |
| Scalability | Pagination, limits, idempotency, cache with invalidation and no fragile local state |
| Data | Reversible and compatible migration, constraints, indexes and short transactions |
| Operations | Structured logs without sensitive data, generic errors to the client and a rollback plan |
| CI and delivery | Run on the correct commit, required checks/reviews, conflicts and real state |
| Documentation | Changed decision or behavior reflected when authorized |
| Context 360 | Sources read with ref or version, end-to-end trace with file:line, blind spots listed with access asked or a reason; "back end supports it" only with the back end read at the deployed ref |
| Team critique | `jade-team` critique block written before editing (functional and technical refinement verdicts, business rules at risk, open questions with owner) and the five core questions answered with evidence |
| Team review | `jade-team` findings by role with severity and evidence; no open `BLOCKER`; skipped roles justified; team verdict table in the delivery |
| UX review | `jade-ux-ui` findings with severity, `file:line` and a screenshot per state; keyboard walk in a browser; labels match the U.S. text and each U.S.-vs-Figma difference is in the deviation log |
| Web Vitals and bundle | Field data or interaction trace for INP/LCP/CLS and route bundle before and after, against the project budget; lab data is not field p75 |
| Threat model | `jade-security` threat-model-lite table (threat, boundary, control, evidence, status); no open high or critical row |
| Supply chain | Read-only audit output, manifest and lockfile diff inventory, triage by KEV/EPSS/CVSS and reachability; `NOT RUN` when the tool is missing |
| Observability | Per new path: log line with trace id, span and RED metric from a test or local run; bounded labels; a sentinel secret absent from logs, spans and labels |
| Pipeline and deploy status | Run or deploy read live in this turn: id, head SHA, job conclusions, environment and running version; never from memory |
| Runtime and rollout | Dockerfile, manifest or IaC plan reviewed (non-root, pinned images, probes, no unjustified destroy), rollout with abort criteria and a rollback path |
| Reliability | `jade-sre` change risk review with verdict and revert path; resilience shown by test output (timeout, dependency failure, recovery) |
| Readiness and root cause | `jade-agile` verdict per criterion with the ticket field, Figma node or page read; bug class backed by requirement excerpt, prototype reference and observed behavior |
| Architecture decision | `jade-architecture` triage line (ADR needed or "no ADR needed: reason"); cross-team consumers named with compatibility strategy; debt entry with owner and review date |
| Memory | `jade-memory` `status` JSON: `started` true and, after `finish`, `handoff_since_start` true; the `written` entries listed in the delivery. Missing session → `NOT RUN` with the reason |

Start with inspection and focused tests; widen according to risk and the repo's real gates. Do not change dependencies/lockfiles/configuration just to get green. Distinguish introduced failure, demonstrated pre-existing failure and unknown origin.

After editing code or receiving a new commit, rerun the affected checks. For UI, do not present static inspection as browser validation.

## Result

Use `READY` only when the required criteria/gates are satisfied; `READY WITH CAVEATS` for explained non-blocking residual limitations; `NOT READY` when a required criterion/gate fails or is blocked/not validated. An optional check not executed does not automatically block a low-risk change.

Deliver findings by severity, location, impact and fix, followed by a `criterion → implementation → evidence → state` matrix. Report commands, limitations, remaining QA and external actions taken/proposed. Do not confuse technical readiness with authorization to merge or publish.
