# Secure review checklist by boundary

Use only the sections that match the changed boundaries. Mark each item `PASS`, `FAIL`, `BLOCKED`, `NOT RUN` or `N/A` with evidence. Anchors: OWASP Top 10:2025, OWASP API Security Top 10:2023, OWASP ASVS 5.0 (Level 1 baseline for every app, Level 2 for apps with sensitive data or money, Level 3 only on request).

## Navigation

1. Input and injection
2. Authentication, sessions and tokens
3. Authorization
4. Data exposure and storage
5. Outbound calls and SSRF
6. Secrets
7. Browser and headers
8. Errors, logging and monitoring
9. Configuration and deployment
10. AI features (LLM and agents)
11. Privacy (LGPD)

## 1. Input and injection

- [ ] Validate at the server boundary: type, length, range, format, allowlist. Client validation is only UX.
- [ ] Queries are parameterized or use the ORM safely; no string-built SQL, NoSQL filters, shell, LDAP, XPath, template or path.
- [ ] Reject unknown fields or ignore them through an input DTO (mass assignment).
- [ ] File upload: check real content type, size, name; store outside the web root; random name; no execution.
- [ ] Parsers have limits (JSON depth, body size, archive expansion, regex on user input is safe from catastrophic backtracking).
- [ ] Redirect targets and file paths from users are allowlisted or normalized.
- [ ] Deserialization of untrusted data uses safe formats and types only.

## 2. Authentication, sessions and tokens

- [ ] Use the project's existing mechanism; do not hand-roll crypto, sessions or password storage.
- [ ] Passwords hashed with a slow, salted function (argon2id, bcrypt, scrypt); never logged.
- [ ] Brute force controls on login, reset and OTP: rate limit, lockout or backoff, generic messages.
- [ ] Reset, invite and magic-link tokens: random, single use, short expiry, bound to the account.
- [ ] Sessions: new id after login, server-side invalidation on logout, idle and absolute timeout; cookies `HttpOnly`, `Secure`, `SameSite`.
- [ ] CSRF protection for cookie-authenticated state-changing requests.
- [ ] JWT (RFC 8725): fixed algorithm allowlist (never `none`, no algorithm chosen by the token), verify signature, `iss`, `aud`, `exp`, token type; keys from a trusted source; short lifetime; no sensitive data in claims; revocation or rotation plan for refresh tokens.
- [ ] OAuth 2.x / OIDC: authorization code flow with PKCE for user-facing clients; exact redirect URI match; `state` and `nonce` checked; no implicit or password grant in new code; least-privilege scopes; client credentials for machine calls.
- [ ] Sensitive actions (email change, payout, role change) require recent re-authentication or step-up.

## 3. Authorization

- [ ] Deny by default; authorization lives on the server, not in the UI.
- [ ] Object level (BOLA/IDOR): each read, update and delete checks that this user or tenant owns or may access this object id, including nested and bulk routes.
- [ ] Function level: admin and privileged routes have an explicit role or permission check; HTTP method is covered.
- [ ] Property level: separate read and write allowlists per role; no client-set role, tenant, owner, price or status.
- [ ] Tenant id comes from the authenticated context, never from the request body.
- [ ] Cross-tenant tests exist: user A cannot read or change user B's object (expect 403 or 404).
- [ ] Workflow steps and state transitions are enforced server-side.
- [ ] Background jobs and internal endpoints do not widen privileges.

## 4. Data exposure and storage

- [ ] Output DTOs list fields explicitly; no internal ids, hashes, tokens or notes leak.
- [ ] Lists are paginated and capped; export endpoints are limited and authorized.
- [ ] TLS everywhere; verify certificates; HSTS on public sites.
- [ ] Sensitive data encrypted at rest where the platform supports it; keys outside the repo.
- [ ] No sensitive data in URLs, local storage, analytics or client logs.
- [ ] Caches do not mix users or tenants; `Cache-Control: no-store` for sensitive responses.

## 5. Outbound calls and SSRF

- [ ] User-supplied URLs use a destination allowlist; block private ranges, loopback and cloud metadata addresses; resolve and re-check after redirects.
- [ ] Timeouts, size limits and retry with backoff on every external call.
- [ ] TLS verification is never disabled.
- [ ] Webhooks received: verify signature, timestamp and replay; respond fast, process async.
- [ ] Third-party responses are validated like user input.

## 6. Secrets

- [ ] No secret in code, tests, fixtures, docs, Docker layers, CI logs or client bundle.
- [ ] Secrets come from env or a vault; `.env` files are git-ignored; example files hold placeholders.
- [ ] Public client variables (`NEXT_PUBLIC_*`, `VITE_*`) hold nothing private.
- [ ] Short-lived and least-privilege credentials; separate per environment.
- [ ] Secret scanning runs in CI or pre-commit when the project has it (for example gitleaks or the platform's push protection). Without it, scan the diff by pattern and record the limit.
- [ ] A found secret is treated as compromised: report type and location only, recommend rotation, and remove it from history only when asked.

## 7. Browser and headers

- [ ] Output encoding by context; no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `document.write` on untrusted data; sanitize rich text with the project's sanitizer.
- [ ] Links with `target=_blank` use `rel="noopener noreferrer"`; URLs from users allow only `http`/`https`.
- [ ] Auth tokens are not stored in `localStorage` unless the project already does and accepts the risk; prefer `HttpOnly` cookies.
- [ ] Headers on responses that serve pages:

| Header | Expectation |
| --- | --- |
| `Content-Security-Policy` | Restrictive default (`default-src 'self'`), nonce or hash for inline scripts, no `unsafe-inline`/`unsafe-eval` for scripts, `frame-ancestors`, `object-src 'none'`; start with report-only when adding to a live site |
| `Strict-Transport-Security` | `max-age` of at least one year on HTTPS sites; `includeSubDomains` only when every subdomain is HTTPS |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` or stricter |
| `Permissions-Policy` | Disable unused features |
| `X-Frame-Options` | `DENY` or rely on CSP `frame-ancestors` |
| CORS | Explicit origins; never `*` with credentials; no reflected `Origin` |

- [ ] Third-party scripts use Subresource Integrity or are self-hosted when feasible.

## 8. Errors, logging and monitoring

- [ ] Client errors are generic; stack traces and SQL stay in the internal log.
- [ ] Failure paths fail closed (deny on error), and exceptions never skip an authorization check.
- [ ] Log security events with time, actor, action, object, outcome and request id: login success and failure, logout, reset, MFA change, permission change, access denied, input validation failures at scale, admin actions, high-value operations.
- [ ] Never log passwords, tokens, keys, full card numbers, session ids or personal documents; neutralize newlines in logged user input (log injection).
- [ ] Logs are append-only or shipped off the host; alerts exist for repeated denials and abnormal volumes when the project has monitoring.

## 9. Configuration and deployment

- [ ] No debug mode, default credentials, sample data or open admin consoles in production config.
- [ ] Least-privilege service accounts, database users and tokens; containers do not run as root.
- [ ] CI workflow permissions are minimal; third-party actions pinned (see the supply chain reference).
- [ ] Rate limits and resource quotas on public endpoints.
- [ ] Infrastructure, IAM and deploy changes are proposals only unless requested.

## 10. AI features (LLM and agents)

Anchors: OWASP Top 10 for LLM Applications 2025 (LLM01 prompt injection through LLM10 unbounded consumption) and the OWASP Top 10 for Agentic Applications (2026 edition, ASI01 agent goal hijack onward). Check for newer editions.

- [ ] All text the model reads (user input, web pages, documents, emails, tool results, retrieved chunks) is untrusted data and may carry hidden instructions. System prompts are not a security boundary.
- [ ] Model output is untrusted: validate and encode before it reaches a browser, SQL, shell, template or another tool. Use structured output with schema validation.
- [ ] Least agency: each tool exposes only the needed functions, scopes and data; read-only by default; separate identity and credentials per agent; no standing admin tokens.
- [ ] Human approval for destructive, financial, external-send or permission-changing actions; show the exact action and arguments.
- [ ] Authorization is enforced by the backend with the end user's identity, not by the model's decision.
- [ ] No secrets or other users' data in prompts, context or memory; retrieval respects per-user access control.
- [ ] Limits on tokens, steps, tool calls, cost and time per request (unbounded consumption).
- [ ] Memory and RAG stores are write-controlled and validated; third-party tools, MCP servers and plugins come from vetted sources with pinned versions.
- [ ] Log prompts, tool calls and decisions in a redacted form so actions can be traced.
- [ ] Do not attempt prompt-injection or jailbreak testing against production or third-party models; use local test fixtures.

## 11. Privacy (LGPD)

Engineering basics, not legal advice; route legal questions to the data protection officer or legal team.

- [ ] Know which personal data the change collects, why (legal basis and purpose), and where it flows. Collect the minimum.
- [ ] Sensitive personal data (health, biometrics, religion, politics, race, children) gets stricter controls and explicit review.
- [ ] Retention and deletion: a defined period and a way to delete or anonymize on request; backups considered.
- [ ] Data subject rights are supportable: access, correction, deletion, portability, consent withdrawal.
- [ ] No personal data in logs, analytics, URLs, test fixtures or error messages; mask in non-production data.
- [ ] Third-party processors and international transfers are listed in the ticket for the owner to confirm.
- [ ] Security incident that affects personal data: escalate to the owner immediately. Under ANPD Resolution 15/2024 the controller notifies the ANPD and data subjects within 3 business days of learning the incident may cause relevant risk or damage; confirm current rules with legal.
