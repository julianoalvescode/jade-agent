# Pipeline security

Review pipeline files as code that holds production credentials. Findings are proposals; do not change settings, secrets or service connections without an explicit request.

## 1. GitHub Actions

| Rule | What to look for | Evidence |
| --- | --- | --- |
| Pin third-party actions to a full 40-character commit SHA, with the version in a comment | `uses: owner/action@v4` (movable tag) or `@main` | `grep -n "uses:" .github/workflows` |
| First-party and reusable workflows from your own org may use a tag per policy; prefer a SHA for anything that gets secrets | Reusable workflow refs | Workflow YAML |
| Set `permissions:` at workflow level to `contents: read` (or `{}`), then grant per job | Missing `permissions:` means repo default, often write | Workflow YAML |
| Grant `id-token: write` only to the job that assumes a cloud role | Workflow-wide `id-token: write` | Workflow YAML |
| Use OIDC to the cloud, with a trust policy limited to repo, branch or environment; no long-lived cloud keys in secrets | `AWS_ACCESS_KEY_ID`, client secrets in `secrets.*` | Workflow YAML, trust policy text if provided |
| Never put `${{ github.event.* }}` (title, body, branch name, comment) directly in `run:`. Pass it through `env:` and quote the variable | Expression injection in shell | `grep -n '\${{' ` inside `run:` blocks |
| Treat `pull_request_target` and `workflow_run` as privileged. Do not check out or run PR head code with secrets in them | Checkout of `github.event.pull_request.head.*` under those triggers | Trigger plus checkout step |
| Gate deploy jobs with a protected `environment:` (required reviewers, branch rule); secrets live on the environment | Deploy job without `environment:` | Workflow YAML |
| Restrict secrets to the job that needs them; avoid `secrets: inherit` unless required | Broad `inherit` | Workflow YAML |
| Do not echo secrets or write them to artifacts or caches; do not enable debug logging in shared runs | `echo $SECRET`, uploaded `.env` | Workflow YAML |
| Self-hosted runners only for private repos, ephemeral where possible, never for public fork PRs | `runs-on: self-hosted` in a public repo | Workflow YAML |
| Keep actions updated through Dependabot or Renovate so pinned SHAs do not rot | `.github/dependabot.yml` has `github-actions` | File |
| Add `timeout-minutes` and `concurrency` | Missing on long or deploy jobs | Workflow YAML |

Linters that help when installed (do not install them to run a review): `actionlint`, `zizmor`, `pinact`. Without them, review by reading.

## 2. Azure DevOps Pipelines

| Rule | What to look for | Evidence |
| --- | --- | --- |
| Use YAML pipelines in the repo, reviewed by PR; avoid editing classic definitions in the UI | Classic release pipelines for new work | Repo files, project settings |
| Service connections scoped to one resource group or subscription role, not subscription owner; prefer workload identity federation over a stored secret | Wide scope, secret-based connection | Names and scope shown by the user or read-only API |
| Do not grant "all pipelines" access to a service connection, secure file, variable group or environment; authorize specific pipelines | "Grant access to all pipelines" | Resource security page (read-only) |
| Approvals and checks (approvers, branch control, exclusive lock, business hours) sit on the environment or resource | Deploy stage without `environment:` or checks | Pipeline YAML, environment settings |
| Mark secrets as secret variables or read from Key Vault with a variable group or task; never commit them in YAML | Plain `variables:` with token-like names | Pipeline YAML |
| Secret variables are not passed to forked PR builds; keep fork build settings restrictive | Fork builds with secrets enabled | Project settings |
| Use templates from a protected repository and `extends:` templates with required checks for shared guardrails | Copy-pasted steps across pipelines | Pipeline YAML |
| Pin task versions (`Task@2`), pin container images by digest, and pin external repository resources to a ref or commit | Floating task or image tags | Pipeline YAML |
| Restrict who can edit the pipeline and who can run it against protected branches | Branch policy on pipeline repo | Repo policies |
| Do not use a PAT in scripts; use `System.AccessToken` with a limited job authorization scope | PAT in variables | Pipeline YAML |
| Build validation is a required branch policy on the main branch | Missing build policy | Branch policy (read-only) |
| Deploy jobs use `deployment:` with a strategy (`runOnce`, `rolling`, `canary`) and an environment | Plain `job:` deploying to prod | Pipeline YAML |

## 3. Cross-platform

- No secret in command-line arguments, URLs or image build args; they land in logs and layers.
- Artifacts and logs: confirm masking works for the value shapes in use; derived or base64 values may escape masking.
- Supply chain: lockfiles committed, dependency review on PRs, SBOM and image signing where the project has them. Do not add them unasked; propose.
- Audit: a change to a pipeline, environment or service connection is reviewed by someone other than the author.
- If a secret appears in a diff or log: do not copy it. Report file and line, say it must be treated as leaked and rotated by its owner, and stop.

## Output format for findings

`severity | file:line | rule | impact | proposed fix | state`. Severity: critical (secret exposed, prod deploy without gate), high (unpinned action with secrets, write-all token), medium, low.
