# Triage and reporting

## Severity for code findings

Use four levels. Base them on exploitability, exposure and impact in this system, not on the category name.

| Severity | Meaning | Examples | Gate |
| --- | --- | --- | --- |
| Critical | Remote, unauthenticated or easy exploit with severe impact | Auth bypass, SQL injection on a public route, committed production secret, cross-tenant data read | Blocks completion; fix now |
| High | Exploitable by a normal user or needs one precondition; large impact | BOLA on a user object, stored XSS, SSRF to internal network, weak token validation | Blocks completion if introduced by the change |
| Medium | Limited impact or needs significant preconditions | Missing rate limit on login, verbose error, missing CSRF on low-risk action | Fix or accept with an owner and date |
| Low | Hardening, defense in depth | Missing header, weak log hygiene | Backlog |

Raise severity for money, personal data, admin functions and internet exposure. Lower it only with evidence (not reachable, mitigated by a named control).

## Severity for known vulnerabilities (CVE)

Do not rank by one number. Combine signals:

1. **CISA KEV** (known exploited): listed and the component is present and reachable means fix first.
2. **EPSS** (FIRST): probability of exploitation activity in the next 30 days. Use it to order what is left. It is a likelihood estimate, not a risk score.
3. **CVSS 4.0** (FIRST): technical severity. The base score alone is not risk; use Threat and Environmental metrics when the data is available (CVSS-BTE). If an advisory only gives 3.1, say so.
4. **Exposure and context:** internet-facing or internal, vulnerable function reachable, compensating controls, data sensitivity, patch availability.

| Condition | Priority |
| --- | --- |
| In KEV, reachable, exposed | Immediate |
| High EPSS or CVSS 9.0+ and reachable | This sprint |
| Reachable, moderate scores | Planned |
| Dev-only, not reachable, or no fix and mitigated | Track, document the reasoning |

Record the decision per finding: fix, upgrade, mitigate, accept (owner, expiry) or false positive (reason).

## Finding format

One block per finding:

```
[SEVERITY] Title
Where: path:line or component
Category: OWASP Top 10:2025 id / API Top 10:2023 id / CWE / CVE
What: the weakness in one or two sentences
Impact: what an attacker or mistake gains, for whom
Evidence: code reading, test, tool output (never a secret value)
Fix: smallest concrete change; where; how to test it
Status: open | fixed | accepted(owner, date) | false positive(reason)
```

Rules:

- Write the minimal reproduction as a test or a code path description, never a weaponized payload or a working attack on a live system.
- Mask secrets and personal data in evidence.
- One root cause, one finding; list affected locations inside it.
- Say what you could not verify (`NOT RUN`, `BLOCKED`) and why.

## Report skeleton

```
Verdict: PASS | FAIL | BLOCKED (one line, with the reason)
Scope: repo, branch, boundaries reviewed, standards used
Findings: critical, high, medium, low (blocks above)
Checks: Threat model | Input | AuthN | AuthZ | Data | Outbound | Secrets | Browser/headers | Logging | Dependencies | AI | Privacy -> PASS/FAIL/BLOCKED/NOT RUN/N/A + evidence
Assumptions and not checked: list
Next: smallest set of actions in priority order
```

## Disclosure and escalation

- A confirmed finding in this repository goes to the ticket or PR the user named. Do not publish it elsewhere.
- A finding in a third-party component: recommend reporting through the vendor's security policy; do not contact them yourself.
- A leaked credential or a likely personal data incident: tell the owner now, recommend rotation and the incident process, and stop further exploration.
- Never test against production or other people's systems to confirm a finding.
