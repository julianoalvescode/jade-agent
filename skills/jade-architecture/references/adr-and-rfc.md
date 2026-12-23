# ADR and RFC

## Choose the artifact

| Situation | Artifact |
| --- | --- |
| One decision, one team, clear options | ADR (one page) |
| Several teams affected, or 3+ alternatives, or months of impact | RFC / design doc first, then one ADR per decision it makes |
| Change-local trade-off | `design.md` in the OpenSpec change |

Use the project's template and folder when they exist. Default folder: `docs/adr/`. File name: `NNNN-short-noun-phrase.md`, numbered in order, never renumbered.

## ADR template (MADR-style, trimmed)

```markdown
# NNNN. Short title as a noun phrase

- Status: proposed | accepted | deprecated | superseded by NNNN
- Date: YYYY-MM-DD
- Deciders: names or roles
- Change: openspec/changes/<change> (if any)

## Context
Facts and forces only: technical, product, team, cost, deadline. No opinion.

## Decision drivers
- Quality scenario 1 (stimulus -> response -> measure)
- Constraint (existing stack, team skill, compliance, budget)

## Options considered
1. Option A - one line
2. Option B - one line
3. Do nothing

## Decision
We will <option>, because <the drivers it satisfies>.

## Consequences
- Good: ...
- Bad / accepted cost: ...
- Risks and how we notice them: ...

## Pros and cons of the options
Per option, 2-4 bullets against the drivers.

## Guard (fitness function)
Automated check that keeps the decision true (test, lint, dependency rule, budget) or `none: reason`.

## Revisit when
Concrete trigger (traffic above X, second consumer appears, vendor change) or date.
```

Rules for the file:

- Immutable once `accepted`. Changes go in a new ADR that sets the old one to `superseded by NNNN`; edit only the old status line.
- Keep it to one or two pages. Link the long analysis (RFC, spike, benchmark) instead of pasting it.
- Write the context neutrally. Write the decision so one sentence tells what will happen.
- Include the rejected options and why. An ADR without alternatives is an announcement, not a record.
- Add a one-line rule that a check can confirm (for example "module `billing` is not imported outside `billing/api`"). This makes the ADR usable by agents and CI.
- Keep an index (`docs/adr/README.md`) when the project already has one; add the new line there.

## RFC / design doc skeleton

Use for cross-team or high-risk changes. Aim for 1-3 pages.

| Section | Content |
| --- | --- |
| Context and scope | Problem, who is affected, what is in scope |
| Goals / non-goals | Measurable goals; explicit non-goals |
| Design | Diagram (C4 level that fits), data flow, contract, migration and rollout |
| Alternatives considered | Options with trade-offs |
| Cross-cutting | Security, privacy, observability, cost, accessibility, operations |
| Risks and open questions | Each with owner and how it will be resolved |
| Reviewers and deadline | Teams that must comment, decision date |
| Rollout and rollback | Steps, flags, how to undo |

Process:

1. Draft (author). 2. Name reviewers from every affected squad. 3. Fixed comment window. 4. Decide and record the outcome as ADR(s). 5. Tell the teams that must act. 6. Link the implementation (OpenSpec change, PRs).

The agent drafts the document. It does not announce, message or invite people unless the user authorizes it. Without a review window the status stays `proposed`.

## Diagrams (C4)

Pick the lowest level that answers the question; keep text in the repo (Mermaid, PlantUML or Structurizr DSL) when the project already uses one.

| Level | Shows | Use when |
| --- | --- | --- |
| 1 Context | System, users, external systems | Scope and integrations change |
| 2 Containers | Deployable units, datastores, protocols | New service, store or queue |
| 3 Components | Modules inside one container | Boundary or layering change |
| 4 Code | Classes | Almost never; read the code |

Label every arrow with direction, protocol and purpose. A diagram with unlabeled arrows is `FAIL`.

## Existing decisions

- Read the ADR index before proposing. If the proposal contradicts an accepted ADR, say so and propose a superseding ADR; do not ignore it.
- If an ADR has no evidence it still holds (no check, code diverged), report it as "stale" with the file path; do not rewrite it.
