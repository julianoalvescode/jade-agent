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
