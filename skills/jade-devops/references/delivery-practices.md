# Delivery practices

Rules for branches, commits, CI design, release notes and promotion. Evidence for each rule is a command, a file, a run or a metric.

## 1. Branch and PR hygiene

| Rule | Evidence |
| --- | --- |
| Follow the repo's model (trunk-based, GitHub flow, release branches). Do not propose a new model unprompted | Branch protection, CONTRIBUTING, recent merged PRs |
| Branches live hours to a couple of days. Flag a branch older than the team norm or far behind the base | `git log base..head`, `git merge-base`, branch age |
| One purpose per PR. Split refactors, formatting and dependency bumps from behavior changes | `git diff --stat`, file list |
| Keep PRs small enough to review in one sitting. Waiting for review counts as branch life | Diff size, time open |
| Rebase or merge per project convention; never force-push a shared branch | Project docs; history |
| Protected main: required checks and reviews, no direct push, no bypass | Branch protection rules (read-only) |
| Use a merge queue or up-to-date requirement when main goes red often | Repo settings |
| Draft PR for work in progress; ready only when the PR checklist passes | PR state |
| Delete merged branches per project convention | Repo settings |

DORA research treats trunk-based development with small batches as a core capability for continuous integration. Teams measure throughput and stability together; improving one while the other drops is a regression signal, not a win.

## 2. Commits

- Use Conventional Commits when the repo uses them or a commit linter exists: `type(scope): description`, optional body, optional footers.
- `feat` adds a feature (minor), `fix` repairs a bug (patch). Other types such as `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` are allowed and carry no version effect.
- A breaking change uses `!` after the type or scope, or a `BREAKING CHANGE:` footer. Any type can be breaking.
- The description is imperative, short and states the change. Put the reason in the body. Reference the ticket in a footer such as `Refs: #123`.
- One logical change per commit; do not mix a revert with new work.
- Do not rewrite commits that others pulled. Do not add co-author or tool trailers unless the project requires them.
- Check: run the repo's commit linter or compare `git log --oneline base..head` with the convention. No linter and no convention: `N/A`.

## 3. CI pipeline design

| Rule | Evidence |
| --- | --- |
| Fast feedback first: lint, type check and unit tests in the first stage; slow suites after, in parallel | Pipeline graph, stage timings |
| Fail fast; cancel superseded runs on the same ref (`concurrency` or `batch`) | Workflow or pipeline YAML |
| Cache dependencies by lockfile hash; never cache secrets or build outputs that hide a dirty build | Cache key definition |
| Reproducible builds: lockfile install (`npm ci`, `pip --require-hashes`, `dotnet restore --locked-mode`), pinned tool versions | Install command |
| Build the artifact once; later stages download it, not rebuild it | Artifact publish and download steps |
| Required checks name stable jobs. Renaming a job silently drops it from branch protection | Branch protection vs job names |
| A path filter must not skip a required check; use an always-run job that reports `success` when skipped | Trigger and rules |
| Tests that flake are quarantined with a ticket, not retried forever | Retry settings, ticket |
| Set a job timeout; unbounded jobs hide hangs and burn minutes | `timeout-minutes`, `timeoutInMinutes` |
| Matrix only over what matters; keep the PR path under about 10 minutes when possible | Run duration history |
| Security scans (secrets, dependencies, SAST, IaC, image) run on PRs; findings gate by severity policy | Scan job and policy |
| Pipeline as code in the repo, reviewed like application code | File location |
| Environment-specific values come from variables or a vault, not from branches or copied YAML | Config files |

Anti-patterns to flag: `continue-on-error` on a required job, `|| true` after a test, tests disabled in the diff, manual steps outside the pipeline, deploy from a developer machine.

## 4. Release notes

- Write for the reader: users get behavior and impact; operators get config, flags, migrations and rollback; developers get breaking changes and upgrade steps.
- Group by: breaking changes, features, fixes, security, deprecations, operations. Link PRs or tickets.
- Derive from merged PRs and conventional commits between two tags; verify each line against the diff. Do not invent items.
- State version, date, artifact digest, flags added or flipped, migrations and the rollback note.
- Never include secrets, internal hostnames or unfixed vulnerability details.
- Publishing a note, tag or GitHub release is an external write: prepare it, and publish only when asked.

## 5. Environment promotion (dev, UAT, prod)

| Rule | Evidence |
| --- | --- |
| Same artifact and digest in every environment; only configuration changes | Deploy records per environment |
| Promotion order is dev, then UAT, then prod. No skipping without a recorded approval | Environment history |
| Each stage has an exit criterion: smoke tests in dev, acceptance and data checks in UAT, health and SLOs in prod | Test run, dashboard |
| Approvals and checks are configured on the environment resource, not in scripts | Environment settings (read-only) |
| UAT mirrors prod in topology, versions and config shape; list known differences | Config diff by name |
| Config drift between environments is reviewed by key name; never print values | Config key lists |
| A hotfix still passes the pipeline and ends on the main branch; no manual patch on a server | Git history, deploy log |
| Freeze windows and change tickets are respected; the agent does not override them | Calendar, ticket |

## Sources behind this file

DORA 2024 report and capability pages, Conventional Commits 1.0.0, Mergify and Unleash trunk-based development guides. Full list in the notes file delivered with this skill.
