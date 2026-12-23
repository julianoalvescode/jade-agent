# Runtime and rollout

IaC, containers, Kubernetes, flags, progressive delivery and migrations. Review and plan; never `apply`, `deploy` or change live resources without an explicit request.

## 1. IaC review (Terraform, Bicep, CloudFormation)

Start from the plan, not the code. Run `terraform plan` (or `what-if` for Bicep) only when state access is already authorized and read-only; otherwise ask for the plan output or mark `BLOCKED`.

| Check | Rule |
| --- | --- |
| Destroy or replace | Any `destroy` or `-/+` on stateful resources (database, disk, bucket, key) is a blocker until justified with a backup and data plan |
| Blast radius | Count adds, changes, destroys; a small diff with a large plan means a variable or provider change |
| Unexpected diffs | Changes you did not author point to drift or a provider default change; investigate before merge |
| State | Remote, locked and encrypted; no state file in the repo; no apply from a laptop |
| Secrets | None in code, variables files or outputs; mark sensitive outputs; use a vault reference |
| Least privilege | IAM and role assignments scoped by resource; no wildcard actions or owner role without a reason |
| Network | No `0.0.0.0/0` on admin ports or data stores; private endpoints where the project uses them |
| Data protection | Encryption at rest, backups, deletion protection, versioning on stores |
| Versions | Provider and module versions pinned; modules from trusted sources, pinned to a tag or commit |
| Tags, naming, cost | Follows the repo convention; flag large or unbounded resources |
| Scanning | IaC scanner on the PR (for example tfsec, Checkov, Trivy) and policy on the plan when the project has them |
| Environments | Same module across environments with per-environment variables; no copy-paste per environment |
| Drift | Scheduled drift detection exists or is proposed; fix drift in code, not in the console |

## 2. Containers (Dockerfile and compose)

| Rule | Evidence |
| --- | --- |
| Small trusted base (slim, distroless or a vetted hardened image), pinned by version and ideally digest; never `latest` | `FROM` lines |
| Multi-stage build: compilers, source and dev dependencies stay out of the final stage | Stage layout |
| Run as non-root: create a user with a numeric UID and set `USER` before `CMD` | `USER` line |
| No secrets in `ENV`, `ARG`, `COPY` or layers; use BuildKit secret mounts for build-time secrets | Dockerfile; `docker history` if available |
| `.dockerignore` excludes `.git`, `.env`, node_modules, build output, local config | File exists and content |
| Order layers for cache: dependency manifests copied and installed before source | `COPY` order |
| Prefer `COPY` over `ADD`; exec-form `CMD` and `ENTRYPOINT` so signals reach the process | Dockerfile |
| Install with lockfile; clean package caches in the same layer; pin OS package versions when the project does | `RUN` lines |
| `HEALTHCHECK` or an orchestrator probe exists for long-running services | Dockerfile or manifest |
| Image scan in CI with a severity policy; sign and record provenance when the project does | CI job |
| Compose: no `privileged`, no docker socket mount, no host network without a reason; secrets via secret files, not inline | `docker-compose.yml` |

## 3. Kubernetes and Helm manifests

| Rule | Evidence |
| --- | --- |
| `securityContext`: `runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault`, read-only root filesystem when the app allows | Pod and container spec |
| No `privileged`, `hostNetwork`, `hostPID`, `hostPath` unless justified | Manifest |
| Namespace enforces the Pod Security Standards `restricted` profile, or `baseline` with a recorded reason | Namespace labels |
| Requests and limits set for CPU and memory | `resources` block |
| Liveness, readiness and (slow apps) startup probes with sane thresholds; readiness gates traffic | Probes |
| Image pinned by tag or digest, never `latest`; `imagePullPolicy` consistent | `image:` |
| Secrets via Secret or external secret operator, not in ConfigMap or env literals; ConfigMap for non-secret config | Env sources |
| Replicas of 2 or more and a `PodDisruptionBudget` for services that must stay up; anti-affinity or topology spread for critical ones | Deployment, PDB |
| Rolling update `maxUnavailable` and `maxSurge` defined; `terminationGracePeriodSeconds` and a `preStop` fit the app | Strategy |
| ServiceAccount per workload, no default account with broad RBAC; `automountServiceAccountToken: false` when unused | RBAC and spec |
| NetworkPolicy limits ingress and egress where the cluster enforces it | Policies |
| Helm: values per environment, no secrets in `values.yaml`, `helm template` and `helm lint` output reviewed; `kubectl diff` before any apply | Command output |
| Labels and selectors consistent; immutable selector fields are not changed in an upgrade | Manifest diff |

## 4. Feature flags and progressive delivery

Flags
- Every flag has a name, default (off for new risky behavior), owner, scope and a removal ticket or date. Stale flags are debt; list flags older than the team norm.
- Release flags are short-lived; ops and permission flags are long-lived and documented as such.
- Code paths on and off both have tests. The flag-off path must equal the previous behavior.
- Evaluate flags server-side for security-relevant behavior. Never use a client flag to protect data.
- Flipping a flag in an environment is a release action: do it only when asked.

Strategies

| Strategy | Use when | Watch for |
| --- | --- | --- |
| Rolling | Stateless services, backward-compatible change | Mixed versions during rollout; readiness probes |
| Blue-green | Fast switch-back wanted, double capacity affordable | Shared database must work for both versions; session state |
| Canary | Real traffic needed to detect regressions, good metrics exist | Sample size, a clear abort threshold, per-version metrics |
| Flag rollout | Behavior must reach users in steps or by cohort | Flag cleanup, combinatorial states |

Plan template: stages and percentages, hold time per stage, metrics with thresholds (error rate, latency, saturation, business signal) taken from existing SLOs or alerts, who watches, the abort action, and the rollback command. If no metrics exist, say so; the safe default is a smaller blast radius and manual checks, not an invented threshold.

## 5. Database migration rollout

- Use expand and contract. Expand: add nullable columns, new tables or indexes without breaking the running version. Migrate: dual-write, backfill in batches, switch reads. Contract: drop old structures in a later release after the old code is gone.
- Each step is its own deploy and is safe to stop at. Old and new application versions must both run against the schema at every step.
- Run the migration before the code that needs it; run destructive steps only after the code that stops using them is live.
- Avoid in one step: rename, type change, drop column, adding `NOT NULL` without a default, and long locks. Add indexes online when the engine supports it.
- Backfills run in batches with limits, are resumable and idempotent, and do not hold long transactions.
- State the rollback: which steps are reversible, what data is lost on reverse, and the roll-forward fix when reverse is unsafe.
- A migration run against a shared or production database needs an explicit request. Evidence: migration file, a dry run or plan on a disposable database when available, and the version compatibility statement.

## 6. Rollback plan (minimum content)

1. Trigger: the metric or symptom that starts a rollback and who decides.
2. Method: redeploy previous artifact digest, switch traffic back, flip flag off, or roll forward with a named fix.
3. Data: migrations, queues, caches and external side effects, and how each is handled.
4. Time: expected duration and the last point after which rollback is no longer safe.
5. Verification: the check that proves the previous version is serving again.
6. Evidence: it was tried in a lower environment, or the state is `NOT RUN` with the risk.
