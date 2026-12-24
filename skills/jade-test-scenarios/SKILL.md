---
name: jade-test-scenarios
description: Design complex test scenarios and full E2E journeys with screenshot, video and trace evidence - state transitions, boundaries, combinations, concurrency, failure and recovery, permissions, data integrity and cross-layer flows - and map each one to the right level (unit, integration, contract or E2E). Use when a change has business rules with many branches, multi-step flows, money or status lifecycles, async or concurrent behavior, or when the user asks for test scenarios, a test plan or edge cases. Do not use for trivial changes with one obvious path.
---

# Complex test scenarios

This skill decides **what** to test. The runners decide **how**: unit and
integration with the project's runner (`javascript-testing-patterns`,
`webapp-testing`), browser flows with `playwright-best-practices` (E2E), and
contract checks with `jade-backend-contract`. Do not rewrite those skills here.

Inside OpenSpec, scenarios come from the delta specs (`#### Scenario:` with
WHEN/THEN). This skill expands them into a scenario matrix; it does not replace
the spec format.

## When to activate (lazy)

Activate when the change has at least one of:

- a rule with three or more interacting conditions (role × status × plan × flag);
- a lifecycle or state machine (order, payment, refund, subscription, onboarding);
- a multi-step or multi-screen flow, wizard or checkout;
- async, retry, queue, webhook, polling, cache or concurrent writes;
- money, quantities, dates, time zones or rounding;
- permissions per resource or per tenant;
- a front ↔ back flow whose failure only shows when both layers run.

Do not activate for copy changes, purely visual tweaks or a single-branch fix;
one regression test is enough there.

## Step 1 - Model the behavior

Read the requirement, delta specs, code and existing tests. Write down, briefly:

- **Actors and permissions:** who acts, on which resource, from which tenant.
- **States and transitions:** valid moves, forbidden moves, terminal states.
- **Inputs and partitions:** valid classes, invalid classes and their boundaries.
- **Dependencies:** API, database, queue, clock, third parties, feature flags.
- **Invariants:** what must always hold (balance never negative, one active
  subscription per account, total = sum of items).

Do not invent rules. A gap in the requirement is a question for the user, not
a scenario guessed into existence.

## Step 2 - Generate scenarios by technique

Apply only the techniques the model calls for.

| Technique | Produces | Example |
| --- | --- | --- |
| Equivalence partitions | One case per valid/invalid class | amount: valid, zero, negative, non-numeric |
| Boundary values | min-1, min, max, max+1 | page size 0, 1, 100, 101 |
| Decision table | One row per meaningful rule combination | role × status × flag → allowed? |
| Pairwise | Smallest set covering every pair of factors | browser × locale × plan when full product explodes |
| State transitions | Each valid move, each forbidden move, terminal state | refund on `PENDING`, `SETTLED`, `REFUNDED` |
| Sequences | Order-dependent flows, back/refresh, resume | leave the wizard at step 3 and come back |
| Concurrency | Double submit, two tabs, race between writers, retry of the same request | idempotency key reused, stale version on update |
| Failure and recovery | Timeout, 4xx, 5xx, partial failure, offline, retry exhausted | payment ok, notification fails |
| Time | Expiry, time zone, DST, end of month, leap day, clock skew | token expires mid-flow |
| Security | BOLA/IDOR, role escalation, tampered payload, mass assignment | user A reads user B's order by id |
| Data integrity | Invariants after every path, rollback, duplicates | total unchanged after a failed partial refund |
| UX states | Loading, empty, error, success, disabled, long content | list with 0, 1 and 10k items |

For a decision table, collapse rows with the same outcome and say so; do not
explode combinations that the code treats identically.

## Step 3 - Prioritize by risk

Score each scenario: **impact** (money, data, security, blocked user) ×
**likelihood** (common path, recent bug, complex code). Keep:

- **P1:** high impact - always automated in this change.
- **P2:** medium - automated when the runner and fixtures already support it.
- **P3:** low - listed as residual risk or manual QA; not automated by default.

## Step 4 - Pick the lowest level that proves it

| Scenario needs | Level |
| --- | --- |
| Pure rule, calculation, partition, decision table | Unit |
| Database, transaction, query, queue, real adapter | Integration |
| Request/response shape, status codes, errors | Contract (`jade-backend-contract`) |
| Real browser, navigation, multi-step UI, cross-layer happy path and critical failures | E2E (`playwright-best-practices`) |

Push combinations **down** to unit tests; keep E2E for a few end-to-end journeys
and the P1 failures only visible across layers. Do not duplicate the same
assertion at several levels without a reason.

## Step 5 - Data and fixtures

- Use synthetic data only: placeholder names, masked card numbers (last 4),
  fake emails on reserved domains (`example.com`), generated ids. Never copy
  production records, real PAN, CVV or personal data into fixtures.
- Each scenario sets up its own state through factories, builders or API seeding;
  no test depends on another test's leftovers.
- Freeze the clock and seed randomness when time or order matters.
- Mock only external boundaries you do not own; do not mock the unit under test.

## Step 6 - Full E2E journeys with evidence

When the scope includes UI, the E2E level covers the **full flow**, not isolated
screens. Read [e2e-evidence.md](references/e2e-evidence.md) for the Playwright
patterns.

- **Journey map:** list every journey from entry to final state (login → action →
  confirmation → resulting state visible elsewhere, such as a list, detail or
  email stub). Each journey has a happy path and its P1 failure branches
  (validation error, server error, forbidden, timeout, retry, back/refresh).
- **One scenario = one journey test**, split into `test.step` blocks that match
  the Given/When/Then lines, so the report reads like the scenario.
- **Evidence per scenario:** a screenshot at the end of every step, a video of the
  whole journey and a trace. Attach them to the test result with the scenario ID
  in the name (`S3-02-payment-confirmed.png`).
- **Assert, then capture.** A screenshot is evidence of an assertion that already
  passed; it never replaces the assertion.
- **Mask sensitive data** in every screenshot and visual snapshot (`mask` option)
  even with synthetic data: card number, document id, email, phone, address,
  tokens. Do not record video of screens that show real credentials.
- **Store evidence locally** (`test-results/`, `playwright-report/`) or in a private
  repository or CI artifact. Never upload it to public or internet-facing storage.
- Reuse the project's Playwright config, fixtures and projects. Enable evidence
  per spec (`test.use`) or with an existing evidence project; do not change the
  default config for everyone without authorization.

## Step 7 - PDF test report

At the end of the E2E run, generate the PDF report with the bundled script
[test-report.mjs](scripts/test-report.mjs). It needs only the project's own
Playwright (it prints the PDF with Playwright's Chromium) and Node 18+.

1. Run the suite with the JSON reporter next to the usual one:
   `npx playwright test --reporter=list,json` with
   `PLAYWRIGHT_JSON_OUTPUT_NAME=test-results/results.json`.
2. Save the scenario matrix as JSON (`test-results/scenarios.json`): an array of
   `{ "id", "scenario", "technique", "priority", "level", "state" }`. `state` is
   used only for rows not covered by E2E (unit, integration, contract).
3. From the project root:
   `node <skill-dir>/scripts/test-report.mjs --results test-results/results.json --matrix test-results/scenarios.json --out test-results/test-report.pdf --project "<name>" --commit "$(git rev-parse --short HEAD)"`.

The report is in English and contains: summary, scenario matrix with gate states,
residual risks, one page per scenario with steps, errors and every screenshot
inline, and the videos and traces **embedded as PDF attachments** (open them in
the PDF reader's attachment panel). `--max-embed-mb` (default 100) caps the
attachments; files above the cap are listed by path instead. Test IDs come from
the test title prefix (`S3 ...`). A passed test without screenshot or video is
reported as `NOT RUN`; a flaky test as `FAIL`.

The PDF carries the same evidence as the screenshots: keep it local, in a
private repository or as a restricted CI artifact. Never publish it.

## Output - scenario matrix

Deliver before or with the tests, in the OpenSpec change (`tasks.md` or
`design.md`) when one exists, otherwise in the response:

```
| ID | Scenario (Given / When / Then) | Technique | Priority | Level | Test | Evidence | State |
| S1 | Given a SETTLED payment, when a partial refund of 30.00 is requested twice with the same key, then one refund exists and balance drops by 30.00 | Concurrency + invariant | P1 | Integration | refund.service.spec.ts | test output | PASS |
| S3 | Given a merchant on the checkout, when the card is declined and retried with another card, then the order is paid once and shows PAID in the list | Sequence + failure | P1 | E2E | checkout.e2e.spec.ts | S3-01..04 .png, S3.webm, trace.zip | PASS |
```

`State` uses the gate's values: `PASS`, `FAIL`, `BLOCKED`, `NOT RUN`, `N/A`.
Every P1 must end `PASS` or have a stated reason. Every E2E row lists its
screenshots, video and trace paths; an E2E row without evidence is `NOT RUN`,
not `PASS`. List P3 and uncovered
scenarios as residual risk. Hand the matrix and the PDF report to
`frontend-quality-gate` as evidence.

## Rules

- Scenarios describe observable behavior, not implementation details.
- One reason to fail per test; the name states the scenario.
- No sleeps or fixed waits; wait on conditions. A flaky test is a failure.
- Do not install a new runner or framework to cover a scenario; record the gap.
- Do not run destructive or load scenarios against shared or production
  environments without explicit authorization.
