# Bug triage and root-cause classification

## 1. Gather (read only)

- Bug ticket: steps, expected, actual, environment, build or version, severity, attachments, linked U.S.
- The U.S. the bug is about: text, criteria, comments, version history if available.
- The prototype or Figma frame for the affected flow.
- Code and tests for the affected path (read only) and recent PRs.
- Reproduce when allowed and cheap; else record `NOT RUN` with the reason.

## 2. Compare three truths

| Source | Question |
| --- | --- |
| Approved requirement | What does the text and criteria say should happen? |
| Prototype | What does Figma or the mock show? |
| Behavior | What does the build do, and what does the code intend? |

Write the three side by side with excerpts. The classification follows from where they differ.

## 3. Root-cause classes

| Class | Test | Typical fix owner |
| --- | --- | --- |
| Refinement gap | The requirement is silent, vague or missing this case; the team built a reasonable reading | PO and team: clarify, add criteria, then implement |
| Requirement conflict | Text, Figma, parent ticket or API disagree and nobody decided | PO decides; then code |
| Code defect | The requirement and prototype agree and are clear; the build does something else | Developer |
| Prototype mismatch | The requirement is clear, the build follows it, but it differs from Figma (or Figma differs from the approved text) | UX and PO decide which is authoritative; then code or design |
| Contract or integration | Front end and back end disagree on shape, status, field or auth | Owners of both sides; use `jade-backend-contract` |
| Data or environment | Only certain data, config, flag or environment shows it | Whoever owns the data or environment |
| Regression | It worked before; a later change broke it | Developer; add a test |
| Test or expectation error | The report is wrong: the behavior matches the approved requirement | QA closes with explanation |
| Cannot determine | Evidence is incomplete | Say what is missing; do not guess |

Rules:

- Pick one primary class; list a secondary if it applies (for example Code defect plus a missing test).
- A class needs evidence: an excerpt from the requirement, a node id, a reproduction or code reference.
- Do not blame a person. Describe the process gap or the code behavior.
- If the requirement is silent, it is a refinement gap even when the fix is one line.

## 4. Severity and priority

- Severity = impact on users or data (blocker, major, minor, trivial). Priority = order of fixing, set by the PO. Do not conflate them.
- High severity: money, data loss, security, access, production outage, legal. Treat as full routine and tell the user at once.
- Check duplicates and linked bugs before proposing a new record.

## 5. Output

```
Bug <id>: <one line>
Class: Refinement gap (secondary: missing test)
Evidence: requirement says "..." (U.S. <id>, criterion 4); Figma node <id> shows ...; build shows ...
Impact: <who, how often, data risk>
Suggested next step: <ask PO Q... | fix in <area> | update Figma | close as expected>
Prevention: <one rule to add to refinement or Done, only if a pattern repeats>
```

## 6. Learning loop

- Count classes over a sprint when asked: many refinement gaps means refine earlier or slice smaller; many regressions means tests; many prototype mismatches means design handoff.
- Suggest at most one process change per finding. Put it in the retrospective note, not in a ticket, unless asked.
- Do not change bug state, severity, tags, assignee or links unless the user asked.
