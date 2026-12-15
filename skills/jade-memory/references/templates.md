# Entry formats

Use these shapes for `--body`. Keep the title short and unique per kind.

## project

```
title: Front-end stack
body:  React + Vite + TypeScript, Jest, Playwright. Base branch `release`.
source: package.json, 2026-12-15
```

## decision

```
title: Screen text follows the story text over the prototype
body:  Decided by: <name>. Applies to: all screens of <module>.
source: story <id>, comment <id>, 2026-12-07
```

## lesson

```
title: Hours go in the hours field, not in the person field
body:  Do: put front estimates in Custom.EstimativahorasprevistaDev.
       Avoid: writing hours into Custom.DevFrontPrincipal (it stores a person).
       Why: the person field would lose the name.
source: user, 2026-12-15
```

## glossary

```
title: Custom.DevFrontPrincipal
body:  Main front-end developer of the story. Type: person.
source: Azure DevOps fields API, 2026-12-15
```

## question

```
title: Does a removed child open as its own project?
body:  Who answers: <name>. Blocks: redirect rule for removed children.
source: ticket <id>, comment <id>, 2026-12-08
```

## flow

```
title: Open a PR to release in Azure DevOps
body:  1. Branch from origin/release: git switch -c fix/<bug>-<slug> origin/release
       2. Run focused checks: npx tsc --noEmit -p tsconfig.app.json; npx jest --config jest.config.cjs <paths>
       3. Push with the literal branch name: git push -u origin fix/<bug>-<slug>
       4. Create the PR with workItemRefs = the bug id, target refs/heads/release.
       Pitfalls: jest needs --config jest.config.cjs (two configs exist).
source: PR 159093, 2026-12-10
```

## handoff

```
title: Bug 319756 child redirect
body:  Done: ProjectSetChildRedirect on ficha, BOM, BOL, size charts, samples; PR 159106.
       Failed: none.
       Next: wait for QA on bug 319756.
       Open: canvas not covered; removed child opens as its own project.
source: session 2026-12-10
```

## example

```
title: Answer format for a ticket status question
body:  Input: "is bug 321037 in UAT?"
       Output: one-line yes/no, then a table: bug state, PR merge, build with the deploy stage.
       Why approved: short, live status re-read, no extra prose.
source: user, 2026-12-15
```

## Scope, duplicates and conflicts

- `--scope` narrows an entry: empty is the whole project, `module:<name>` or
  `file:<path>` is narrower. A scoped entry wins over a global one that disagrees.
- Titles are compared without case, accents or punctuation. Reuse the title and
  `update` the entry instead of adding a variant.
- When a fact changes, `add` the new entry and `supersede` the old one; the most
  recently updated of two equal-scope entries wins until then.
