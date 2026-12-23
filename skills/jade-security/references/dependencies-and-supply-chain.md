# Dependencies and software supply chain

OWASP Top 10:2025 lists Software Supply Chain Failures as A03. Read-only by default: do not install, upgrade, `audit fix`, publish or change CI without an explicit request.

## Dependency check routine

Run when a manifest or lockfile changes, before a release, or on request.

1. **Inventory the diff.** `git diff` on `package.json`, lockfile, `pom.xml`, `build.gradle`, `requirements*.txt`, `pyproject.toml`, `go.mod`, `*.csproj`. List added, removed and bumped packages, direct and transitive.
2. **Justify each new direct dependency.** Is it needed, maintained (recent releases, active issues), widely used, license-compatible, small? Could the platform or an installed dependency do it? Reject packages with near-identical names to popular ones (typosquatting) or very new with few downloads.
3. **Run the project's audit read-only** and keep the output:

| Stack | Read-only command (examples) |
| --- | --- |
| npm | `npm audit --omit=dev` (also `pnpm audit`, `yarn npm audit`) |
| Maven | OWASP Dependency-Check or `mvn dependency:tree` plus the project's scanner |
| Python | `pip-audit` |
| Go | `govulncheck ./...` |
| Any | `osv-scanner` on the lockfile, when installed |

   If the tool is missing, mark `NOT RUN` with the reason; do not install it without a request.
4. **Check reachability.** Is the vulnerable function used? Is it a dev-only dependency? Is the code path exposed to untrusted input? Record the reasoning.
5. **Triage** each finding with [triage-and-reporting.md](triage-and-reporting.md): KEV listing, EPSS, CVSS 4.0 (or 3.1 if that is what the source gives), exposure.
6. **Propose the fix**: patched version, minimal bump, or a mitigation (config, feature off, replacement). State breaking-change risk. Apply only when authorized, then rerun the tests.
7. **Report** with the table `| Package | Version | Advisory | Severity | Reachable | Fix | Status |`.

## Lockfile and install hygiene

- Commit lockfiles; CI installs from them (`npm ci`, `--frozen-lockfile`, `pip --require-hashes` where used).
- Pin versions; avoid `latest`, wide ranges and git or URL dependencies without a commit hash.
- Check that lockfile changes match manifest changes (no unrelated registry or integrity swaps).
- Scope private package names to your registry, to avoid dependency confusion.
- Install lifecycle scripts (`postinstall`) are code execution: review packages that add them; consider `--ignore-scripts` in CI when the project supports it.
- Maven: use dependency management and a repository allowlist; check plugin and parent versions, not only libraries; use checksum verification.
- A new or newly compromised maintainer, an ownership transfer, or a sudden major release of a small package is a risk signal.

## SBOM

- Produce an SBOM (CycloneDX or SPDX) at build time for releasable artifacts when the project asks for it; store it with the artifact.
- Use it to answer "do we ship package X at version Y" when a new CVE appears.
- An SBOM lists components; it does not prove they are safe.

## Build integrity (SLSA)

SLSA v1.1 Build track: L1 build produces provenance, L2 a hosted build platform signs it, L3 hardened isolated builds. Use it as a target, not a gate, unless the project states a level.

- Build in CI on a hosted runner from a clean checkout; not from a developer laptop.
- Generate provenance and attach it to releases when the platform supports it.
- Sign artifacts and images (for example Sigstore cosign with keyless OIDC identity) and verify signatures and provenance before deploy, when the project has the tooling.
- Release from protected branches with required review; no direct pushes to release branches.

## CI pipeline hygiene

- Workflow token permissions default to read-only; grant write per job.
- Pin third-party actions and orbs to a full commit SHA, not a movable tag.
- Never print secrets; do not pass secrets to pull requests from forks; treat `pull_request_target` and untrusted PR titles, branch names and issue text as injection vectors.
- Use short-lived OIDC credentials to cloud providers instead of stored long-lived keys.
- Protect `.github/`, CI config and deploy scripts with code owners.
- Do not edit CI or release configuration without an explicit request.

## Security tooling in CI

| Tool class | Finds | Notes |
| --- | --- | --- |
| SAST | Insecure code patterns in source | Run on pull requests; tune to avoid noise; triage, do not suppress without a reason |
| SCA | Known-vulnerable dependencies and license risk | Run on pull requests and on a schedule; new CVEs appear after merge |
| Secret scanning | Committed credentials | Pre-commit and CI; push protection when the platform has it |
| DAST | Runtime issues in a running app | Only against a local or authorized test environment, never production |
| IaC and container scan | Misconfiguration, vulnerable base images | Pin base images by digest |

Rules: report which classes exist in the project; propose missing ones as a recommendation, not a change. A scanner that did not run is `NOT RUN`. A scan with zero findings is not proof of safety; state what it covers.

## Evidence

Audit output with date and command, the diff inventory, the triage table, and the lockfile check. No output means no `PASS`.
