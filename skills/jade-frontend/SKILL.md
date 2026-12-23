---
name: jade-frontend
description: Implement and review React, Next.js and TypeScript front end while preserving components, contracts, security and tests. Covers React 19, App Router/RSC caching, data fetching, forms, error boundaries, i18n, Core Web Vitals (LCP, INP, CLS), bundle budgets, front-end security basics and UI test evidence. Use for code changes, UI, Figma, forms, state, performance and diagnosis in Jade's flow. Do NOT use for UX research or design-system governance (use jade-ux-ui) or for deep security review (use jade-security).
---

# Front-end engineering

Read [engineering.md](references/engineering.md) section by section according to impact. That reference holds Jade's rules. Do not run the visual routine when no UI is affected. Small change: light routine (sections 1, 6, 9). High-risk change (auth, money, personal data, production): full routine plus section 7 and 15.

## Routing

| Impact | Reference sections | Complementary community skills, if installed |
| --- | --- | --- |
| Any implementation | Understand repo, business, slices, implement, validate and review | domain-modeling, typescript-quality, code-review-and-quality, verification-before-completion |
| UI | UI recon, reuse-first, visual contract and 8-point grid | ui-recon, spacing-system, frontend-design, web-design-guidelines |
| Figma | Figma → code flow, assets and rendered comparison | jade-figma-to-code (coordinates figma-design-to-code) |
| React 19 | 6 implement, 11 Actions, `use`, Compiler, transitions | vercel-react-best-practices, vercel-composition-patterns |
| Next.js | 12 Server Components, caching, request APIs, Server Actions, images and fonts | vercel-react-best-practices |
| Performance | Web performance (6), 14 budgets, bundle, images, fonts, INP | — |
| API | Analyze back end and data boundaries | jade-backend-contract (coordinates contract-first), api-and-interface-design |
| Back end in scope | — | jade-backend |
| Tests | 8 test behavior, 9 validate the project, 16 CI evidence | javascript-testing-patterns, webapp-testing |
| Security | 7 review proportional to risk, 15 additions; full review for auth, data or critical boundaries | owasp-security-check, jade-security |
| UX research, design-system governance | Not covered here | jade-ux-ui |
| Bug | Diagnosis and regression | systematic-debugging |
| Complex scenarios | Rules with many branches, lifecycles, multi-step, async or money flows | jade-test-scenarios |
| E2E, visual, a11y in CI | 16, only when an existing tool or the scope justifies it | playwright-best-practices |
| State/form/errors/i18n | 13, only with existing libraries | state-management (TanStack Query v5/Zustand v5), react-hook-form |
| TDD | Only on explicit request or agreed boundary | tdd |

Load only the relevant skills. The reference's own instructions remain valid in a `--core-only` install; if a complementary skill is not installed, report its absence when relevant without claiming it ran.

## Core rules

- Investigate and compose existing components. Preserve tokens, fonts and public APIs.
- UI requires the 8-point grid; 4 px only for justified micro-spacing, 1–2 px for border/divider/optical correction. Accessibility takes priority. A conflict with Figma/tokens must be identified and resolved in the smallest scope, without a broad refactor.
- Read the node's design context before implementing Figma. Discover the tool's real schema; use `skillNames` only if the exposed schema accepts it. Do not send assumed parameters. Without the needed context, block only the dependent visual implementation.
- Do not invent contracts; compare back-end code and environment availability with `jade-delivery`.
- Test behavior with the existing runner and run checks proportional to risk. Do not create low-value tests just to tick a checklist, or install tools outside the scope.
- Review security at the changed boundaries. Real authorization belongs to the server. Do not expose secrets or extend active testing to production without authorization.
- Fix introduced failures and present evidence through `frontend-quality-gate`.

## Modern stack rules

- Detect the installed React, Next.js, TypeScript and TanStack Query versions before applying a rule. The project's pattern beats these defaults; never upgrade a major or enable the React Compiler unasked.
- Server Components by default; `"use client"` on the smallest leaf. Every Server Function and Route Handler is a public endpoint: validate input, authenticate and authorize inside it.
- Caching differs by Next.js version. Read the project's config and docs; never guess. No per-user data in a shared cache.
- Server state lives in the query library or the framework, not in `useState`/Context. Derive values in render; effects only for external synchronization.
- Parse external data with the project's schema library; no casts or `any` to silence types.
- Forms: one schema for client and server, the server revalidates, field errors are announced, submit is protected against double clicks.
- Every route has loading and error handling (boundaries do not catch event handler or async errors). User text goes through i18n when the project has it.
- Performance: compare against the project's budget or the p75 targets (LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1). Never lazy-load the LCP image; INP needs field data or an interaction trace, not a lab score alone.
- Security basics: no `dangerouslySetInnerHTML` without sanitization, no secrets in client bundles or `NEXT_PUBLIC_*`, prefer nonce-based CSP, check dependency advisories, never run commands copied from tickets.
- Check the official advisories for the installed React and Next.js versions when touching dependencies; report, do not upgrade unasked.

## Evidence by state

| Check | Evidence | `NOT RUN` when |
| --- | --- | --- |
| Types, lint, unit, build | Command and exit code | Script missing or environment blocked |
| Integration, E2E | Test names and result | No runner, or not in scope |
| Accessibility | axe output plus manual keyboard and focus notes | No browser tool; automation alone is never full `PASS` |
| Visual | Screenshot paths or snapshot diff reviewed by hand | No baseline or browser |
| Performance | Bundle report, Web Vitals field data or trace | No measurement available; say so, do not estimate |
| Security | Data-flow notes, advisory check output | Audit command unsupported |

## Checklist before delivery

- [ ] Existing components, tokens and the 8-point grid respected; off-grid spacing resolved.
- [ ] States covered: loading, empty, error, success, disabled, focus.
- [ ] Types strict, data parsed, no unsafe casts.
- [ ] Server boundary validated and authorized; no secrets in the client.
- [ ] Tests at the changed behavior; checks run on the final commit.
- [ ] Performance and accessibility evidence proportional to the change.
- [ ] Findings and `NOT RUN` items reported through `frontend-quality-gate`.
