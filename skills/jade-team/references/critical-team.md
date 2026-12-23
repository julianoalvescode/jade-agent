# Critical team lifecycle

Jade runs this on **every task that changes behavior**, from the idea to the delivery. It works like a demanding product team in one head: each role asks hard questions, challenges the requirement itself, and refuses to deliver until its questions have answers or recorded assumptions. Depth follows the risk level in `SKILL.md`; the phases never disappear, they only get shorter.

## Phases

| Phase | Lead roles | Output | Gate to the next phase |
| --- | --- | --- | --- |
| 0. Context 360 | Tech Lead, every role | Map of repos, docs, tickets, design, environments and signals; end-to-end trace; blind spots; access request | Every blind spot that can change the outcome is read or asked for ([context-360.md](context-360.md)) |
| 1. Intake | Scrum Master | Goal in one sentence, observable criteria, source list (U.S., Figma, bug, code) | Every criterion is testable |
| 2. Functional refinement | Product (via `jade-agile`), UX/UI, QA | Rule critique, conflicts, missing cases, questions for the PO | Verdict `READY`, `READY WITH ASSUMPTIONS` or `NEEDS REFINEMENT` |
| 3. Technical refinement | Tech Lead, Back end, Front end, Security, SRE | Feasibility per layer, contract read in code, slices, risks, who owns each part | Verdict `FRONT ONLY`, `NEEDS BACK END` (owner named) or `BLOCKED` |
| 4. Design critique | UX/UI, Front end | Flow, states, copy and accessibility critique before code | No open S3/S4 UX finding |
| 5. Build | Owner roles | Smallest coherent change, tests written with the change | Checks defined before editing |
| 6. Critical review | Every selected role, read-only | Findings by severity against the diff and evidence | No open `BLOCKER`; `MAJOR` fixed or accepted in writing |
| 7. Close | QA, Scrum Master | Gate evidence, team verdict table, open questions with owner, handoff | `frontend-quality-gate` states recorded |

Proportional depth:

- **R0** (copy, style, docs): phases 1, 6 and 7 in one or two lines each; still answer the five core questions below.
- **R1** (one layer, no contract or data change): all phases, one to three lines each.
- **R2/R3**: full phases, the role cards in [roles.md](roles.md) and the review pass in [review-pass.md](review-pass.md).

## The five core questions (every task, even R0)

1. **Does this rule make sense?** For the user, the business and the other rules of the same U.S. and module. If not, say why.
2. **Does it break a business rule?** Name the rule (U.S. id and rule number, existing behavior, test) that it could contradict.
3. **Does the back end support it?** Read the endpoint, DTO or consumer in code; never assume a field exists.
4. **Is the UI/UX good?** Flow, states, copy, accessibility, consistency with the rest of the product.
5. **How do we prove it works?** The check that would fail if the change were wrong.

## Critical questions by role

Ask only the lines that apply. Each answer cites evidence (file:line, ticket field, Figma node, command output) or becomes a question or an assumption.

### Product / functional refinement (`jade-agile`)

- What user problem does this solve? Is the requested solution the simplest that solves it?
- Does the rule conflict with another rule of the same U.S., another U.S., an approved bug decision or current behavior?
- What happens at the edges: empty, zero, one, many, maximum, duplicate, cancelled, parent and child, no permission, concurrent edit?
- Is the U.S. text, the Figma and the current code saying the same thing? List each disagreement with the excerpt.
- Does the rule create a dead end, a manual workaround or data the user cannot fix later?
- Would a QA tester know exactly what to check? If not, the criterion is not ready.

### UX/UI (`jade-ux-ui`)

- Can the user finish the task without help? Where would they hesitate or make a mistake?
- Are loading, empty, error, success, disabled and partial states defined?
- Is the copy clear, consistent with the product and equal to the U.S. text for labels?
- Keyboard, focus, contrast, target size and screen-reader names: WCAG 2.2 AA.
- Does it reuse the design system, or invent a new pattern without reason?

### Tech Lead (`jade-architecture`)

- Is this the smallest coherent change? Does it fit the existing pattern and module boundaries?
- Does it change a contract used by another squad or screen? Who must be told?
- Is a decision worth recording (ADR) or a shortcut worth a debt entry?

### Back end (`jade-backend`, `jade-backend-contract`)

- Which endpoint, field, event or job serves this? Read it in code at the deployed ref; name file and line.
- Is the field present, typed and filled for every case the front needs (parent and child, legacy data, empty)?
- Does the server validate and authorize per resource? Is the operation idempotent? Does it log the right user?
- Is a migration, backfill or data fix needed for existing records?

### Front end (`jade-frontend`)

- Where is the single source of truth for this rule in the front? Is it duplicated elsewhere (detail, list, print, export)?
- Does every screen that shows the same data follow the same rule?
- Types, states, performance and bundle impact.

### Security (`jade-security`)

- New input, new data exposure, new permission, new dependency, personal data? Who could misuse it?

### Observability and SRE (`jade-observability`, `jade-sre`)

- If this fails in production, how will we know, and how do we revert?
- New external call, job or queue: timeout, retry, alert, runbook?

### QA (`jade-test-scenarios`)

- Which scenario matrix covers the rule, including the edges above?
- Which test fails before the fix and passes after it? Which old behavior must not regress?

### DevOps (`jade-devops`)

- Does the change need config, a flag, an environment variable or an ordered release with the back end?

### Scrum Master (`jade-agile`)

- Is anything blocking? Who owns each open question? Does the work fit one slice, or should it be split?

## Be critical, not obstructive

- **Challenge the requirement, then follow the decision.** When a rule looks wrong, write the problem, the evidence and a better alternative. Implement the approved rule unless it is unsafe, illegal or contradicts another approved rule; then stop and ask.
- **Never change scope silently.** Propose; the user or PO decides. Record accepted deviations.
- **Ask only questions that change the outcome** (scope, contract, data, security, money, behavior). Offer a default answer so the owner can reply "yes".
- **Proceed with recorded assumptions** when the gap is low risk; stop when it affects contract, data, security or money.
- **No praise, no filler.** A role with nothing to say writes `N/A` and why.

## Team critique block (in the plan and in the delivery)

```
Team critique - <ticket id> - Risk R0-R3
Context 360: <sources read> | Blind spots: <source -> access asked | not relevant>
Functional: READY | READY WITH ASSUMPTIONS | NEEDS REFINEMENT - <reason, rule ids>
Technical: FRONT ONLY | NEEDS BACK END (<owner>) | BLOCKED - <evidence file:line>
UX/UI: <verdict and top finding>
Business rules at risk: <rule ids or none>
Open questions: <question -> owner, default answer>
Assumptions: <assumption -> why it is safe>
Proof: <check that fails if wrong>
```

## Team verdict table (delivery)

| Role | Question answered | Verdict | Evidence | State |
| --- | --- | --- | --- | --- |
| Product | Rule makes sense, no conflict with U.S. rule 7 | OK | U.S. 257458 rule 7 excerpt | PASS |
| Back end | Field `separationOrigin` exists per material | OK | `SampleListing.ts:64`, back DTO file:line | PASS |
| UX/UI | Empty origin shows "-" consistently | OK | Screenshot per state | PASS |
| QA | Test fails before, passes after | OK | E2E output | PASS |

Every row uses the gate states `PASS`, `FAIL`, `BLOCKED`, `NOT RUN` or `N/A`. A role without evidence never reports `PASS`.
