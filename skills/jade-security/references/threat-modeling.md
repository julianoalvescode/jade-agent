# Threat modeling for a change

Based on the four-question framework (Shostack, Threat Modeling Manifesto) and the OWASP Threat Modeling Cheat Sheet. A threat model is a living note kept with the change, not a one-time document.

## When

| Trigger | Depth |
| --- | --- |
| New endpoint, field, queue, job, integration, dependency | Lite: table of 3-8 rows |
| Auth, session, token, permission, money, personal data, upload, multi-tenant, admin, CI/release, LLM tool | Full: data flow, STRIDE per element, abuse cases, residual risk |
| Pure UI or doc change | Skip; record `N/A` |

Update the existing model when one exists (docs, OpenSpec design, ADR). Do not create a parallel one.

## Step 1: What are we working on

- List: actors (anonymous, user, admin, service, third party), entry points, data stores, external systems, secrets, and trust boundaries.
- Draw the data flow as text: `Browser -> API (authn) -> Service -> DB`. Mark each boundary crossing.
- Classify the data: public, internal, personal, sensitive personal, credentials, financial.
- Name assumptions (for example "gateway validates the JWT"). An assumption nobody can show in code or config is a threat.

## Step 2: What can go wrong

Walk STRIDE for every entry point and flow that crosses a boundary:

| Letter | Threat | Typical control to look for |
| --- | --- | --- |
| S | Spoofing identity | Strong authn, token validation, mTLS between services |
| T | Tampering with data or code | Server-side validation, integrity checks, signed artifacts, authorization on writes |
| R | Repudiation | Audit log of who did what, with immutable storage |
| I | Information disclosure | Authorization per object and field, output DTOs, encryption, generic errors |
| D | Denial of service | Rate limits, size limits, pagination, timeouts, bounded queues and loops |
| E | Elevation of privilege | Deny by default, function-level checks, least privilege, no client-supplied roles |

Add abuse cases the change enables:

- Another user's or tenant's identifier in the path, query or body.
- Replay, double submit, race between two requests, skipped step in a multi-step flow.
- Oversized, malformed or unexpected-type input; unexpected extra fields.
- A trusted internal caller sending attacker-controlled data.
- A leaked token, key or log line; a compromised dependency or CI step.
- For LLM or agent features: text in a document, page or tool result that tries to give instructions.

## Step 3: What are we going to do

Per threat pick one response: **mitigate**, **accept** (named owner, reason, expiry), **transfer** (for example a managed service), **avoid** (remove the feature). Prefer controls that already exist in the project. Prefer design changes (narrower scope, deny by default) over added filters.

## Step 4: Did we do a good enough job

- Each mitigation points to evidence: test, config, code line, scan result.
- Ask: what is the worst abuse that still works? Is the residual risk accepted by an owner?
- Re-run the lite pass when the design changes during implementation.

## Output template

```
Scope: <change, boundaries crossed, data classes>
Assumptions: <list>
| Threat (STRIDE) | Entry/flow | Control | Evidence | Status |
| ---------------- | ---------- | ------- | -------- | ------ |
Residual risk: <accepted by whom, until when>
Not covered: <list>
```

Status values: `mitigated`, `accepted`, `open`, `N/A`. Any `open` high or critical row blocks completion.

## Common patterns worth checking first

- Object access by id without ownership check (BOLA/IDOR).
- Client-controlled role, tenant id, price or status accepted from the body.
- Webhooks and callbacks without signature verification and replay protection.
- Password reset, invite, magic link and OTP flows (token entropy, single use, expiry, rate limit).
- File upload and import (type, size, path, parser limits, malware scan where available).
- Background jobs that run with broader privileges than the user who queued them.
- Feature flags and debug endpoints left reachable.
