# Memory file templates

Copy the block for the file you need into `.jade/memory/<file>`. Replace the
example lines; keep the headings.

## README.md

```markdown
# Jade memory

Project memory for the Jade agent. Facts here are data with a source and a date.
The repo, tickets and OpenSpec stay the source of truth. Do not store secrets,
tokens, PII or live ticket/PR/CI status. Edit or delete any entry that is wrong.
```

## project.md

```markdown
# Project

## Stack
- Front end: React + Vite + TypeScript, Jest, Playwright. Source: package.json (2026-12-15)

## Repositories
- portal-industrial (front), branch base `release`. Source: git remote (2026-12-15)

## Environments
- UAT: <url>. Source: jade.project.json (2026-12-15)

## Conventions
- PRs target `release` and link only the bug or story. Source: user, 2026-12-07

## People and roles
- <name>: back end for <area>. Source: ticket <id> (2026-12-07)
```

## decisions.md

```markdown
# Decisions

## 2026-12-07 — Screen text follows the story text over the prototype
- Decided by: <name>
- Recorded in: story <id>, comment <id>
- Applies to: all screens of <module>
```

## lessons.md

```markdown
# Lessons

## 2026-12-15 — Write hours in the hours field, not in the person field
- Do: put front estimates in `Custom.EstimativahorasprevistaDev`.
- Avoid: writing hours into `Custom.DevFrontPrincipal` (it stores a person).
- Why: the user asked for hours; the person field would lose the name.
```

## glossary.md

```markdown
# Glossary

| Term or field | Meaning | Type | Source |
| --- | --- | --- | --- |
| `Custom.DevFrontPrincipal` | Main front-end developer of the story | person | Azure fields API, 2026-12-15 |
| `Custom.EstimativahorasprevistaDev` | Planned dev hours | text (number) | Azure fields API, 2026-12-15 |
```

## open-questions.md

```markdown
# Open questions

## Since 2026-12-08 — Does the removed child open as its own project?
- Who answers: <name>
- Blocks: redirect rule for removed children
- Asked in: ticket <id>, comment <id>
```
