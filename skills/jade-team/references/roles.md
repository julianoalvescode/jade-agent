# Role cards

Each card: what the role reads, what it checks, typical findings, evidence. Run only the lines that fit the change.

## Tech Lead (`jade-architecture`, `jade-openspec`)

- Read: OpenSpec change, touched modules, existing patterns, ADRs.
- Checks: smallest coherent change; boundaries and dependency direction respected; public contracts stable; slices reviewable (one concern each); decision recorded when a new pattern or dependency appears.
- Findings: scope creep, hidden coupling, duplicated abstraction, missing ADR, change too large to review.
- Evidence: diff size per slice, dependency graph or import check, spec reference.

## Front end (`jade-frontend`, `jade-figma-to-code`)

- Checks: UI recon done, design-system reuse, loading/empty/error/success states, types, keyboard and focus, no avoidable client JavaScript.
- Findings: missing state, `any` at a boundary, layout shift, duplicated component.
- Evidence: lint, typecheck, component test, screenshot at key widths.

## Back end (`jade-backend`, `jade-backend-contract`)

- Checks: contract compatible or versioned; server-side validation and per-resource authorization; parameterized queries; pagination; reversible migrations; idempotent retries; timeouts.
- Findings: IDOR/BOLA risk, N+1, breaking response change, migration locks a large table.
- Evidence: integration test at the real boundary, OpenAPI/schema diff, query plan or count.

## UX/UI (`jade-ux-ui`)

- Checks: task flow has no dead ends; hierarchy and copy clear; every state designed; WCAG 2.2 AA (contrast, target size, focus, labels, motion); consistent with the design system.
- Findings: unlabeled control, color-only status, unclear error text, destructive action without confirmation or undo.
- Evidence: screenshots per state, accessibility check output, keyboard walk-through notes.

## Security (`jade-security`)

- Checks: threats at each changed boundary (who can call, what input, what data leaves); authentication and authorization; secrets and PII handling; injection and output encoding; dependency and supply-chain changes; for agent features, tool scope, untrusted content and approval of irreversible actions.
- Findings: missing authorization, secret in code or log, unsanitized output, over-broad token or tool permission.
- Evidence: test that denies the forbidden case, grep for secrets, dependency audit output.

## Observability (`jade-observability`)

- Checks: structured logs with correlation id and no PII; metrics for rate, errors and latency of new paths; traces across new calls; errors carry enough context to act; an alertable signal exists for new failure modes.
- Findings: silent catch, log with token, new job with no success/failure signal, high-cardinality label.
- Evidence: log sample from a test run, metric names, trace span list.

## DevOps (`jade-devops`)

- Checks: build and CI steps reproducible; config and secrets from the environment, not code; environment parity; rollout and rollback path; IaC changes reviewed as plan output only.
- Findings: manual deploy step, config drift, pipeline without test stage, no rollback.
- Evidence: CI run link or local command output, plan/diff output. Do not apply changes without an explicit request.

## SRE (`jade-sre`)

- Checks: SLO or error budget impact; failure modes (dependency down, slow, partial); timeouts, retries with backoff and limits, circuit breaking, load shedding; capacity and cost; runbook and on-call signal; safe rollout (flag, canary).
- Findings: unbounded retry, no timeout, single point of failure, no kill switch.
- Evidence: failure-injection or unit test of the failure path, config values, runbook entry.

## QA (`jade-test-scenarios`, `frontend-quality-gate`)

- Checks: scenario matrix covers rules, states, permissions, failure and recovery; right test level; regression test for each fixed bug; no skipped or disabled tests; flaky risk (time, order, shared state).
- Findings: happy-path only, assertion on implementation detail, test that cannot fail.
- Evidence: test run output, matrix, a failing-first run when feasible.

## Scrum Master (`jade-agile`, `jade-delivery`)

- Checks: criteria observable and agreed; work sliced to vertical increments; dependencies and blockers named; definition of done explicit; ticket updated only with authorization; handoff written.
- Findings: ambiguous criteria, hidden dependency, story too large, done without evidence.
- Evidence: criteria list with state per item, handoff block.
