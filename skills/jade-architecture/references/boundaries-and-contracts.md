# Boundaries, ownership and cross-team contracts

A boundary is also a relationship between teams. Decide who owns what before deciding the protocol.

## Define the boundary (DDD)

- Group by business capability and domain language, not by technical layer.
- One bounded context (or module) has one owner, one model and one public entry point.
- The same word with a different meaning in two places means two contexts. Translate at the edge; do not share the model.
- Data ownership: exactly one module writes a given table or topic. Others read through its API, events or a read model. Cross-module foreign keys and joins are `FAIL` unless an ADR allows them.

## Context relationship (pick one per integration)

| Pattern | Use when | Cost |
| --- | --- | --- |
| Customer-supplier | Downstream needs shape upstream's roadmap | Upstream must plan for the consumer |
| Conformist | Upstream will not change (vendor, legacy) and the model is acceptable | Downstream bends to the foreign model |
| Anti-corruption layer | Foreign model is poor or unstable | A translation layer to build and test |
| Open host service + published language | Many consumers | Upstream keeps a stable, versioned contract |
| Shared kernel | Two squads co-own a small piece | Joint changes and joint tests; keep it tiny |
| Separate ways | Integration is not worth its cost | Duplication |

Record the choice in the ADR or `design.md` with the owner of each side.

## Cross-team contract checklist

Use for any change that touches an API, event, schema, shared library, queue, feature flag or shared table that another squad, repository or front end uses. Each row ends in a state (`PASS`, `FAIL`, `BLOCKED`, `NOT RUN`, `N/A`).

| # | Check | Evidence |
| --- | --- | --- |
| 1 | Owner team and contact named for both sides | ADR, CODEOWNERS or `jade.project.json` |
| 2 | Source of truth identified (OpenAPI, GraphQL schema, JSON Schema, protobuf, event schema) and versioned | File path and SHA |
| 3 | All consumers listed (front end, other squads, jobs, partners). Unknown consumers: `BLOCKED`, not "none" | Code search, API gateway or log query, team confirmation |
| 4 | Change is additive, or a new version exists with a deprecation window and end date | Schema diff |
| 5 | Old and new versions run together during rollout; order is provider first, then consumers, then removal | Rollout plan |
| 6 | Request, response, error, pagination, auth and status codes specified, including failure and empty cases | Spec or contract test |
| 7 | Nullability, enums and defaults stated; unknown enum value handled by consumers | Schema and consumer test |
| 8 | Idempotency, retry and timeout semantics stated for each call or event | Spec lines |
| 9 | Event contract: name, version, ordering and delivery guarantee, replay and duplicate handling, owner of the topic | Event schema |
| 10 | Consumer-driven or provider contract tests exist and run in CI | Test output |
| 11 | Performance and rate limits agreed (p95, quota, payload size) | Spec or SLO note |
| 12 | Security: authn/authz per resource, data classification, no PII or secrets in logs or events | Authz test, data-flow note |
| 13 | Data ownership: one writer; migration and backfill plan; no shared writes | Schema, migration plan |
| 14 | Observability: correlation id passes through; each side logs the contract version | Log sample |
| 15 | Rollback: provider can revert without breaking consumers; flag or version switch named | Rollout plan |
| 16 | Communication: affected teams informed through a channel the user chose (agent drafts, does not send unless authorized) | Draft text, link |
| 17 | Docs and examples updated; changelog entry | Diff |

## Front end and back end

- Front-end types derive from the contract (generated or checked). A hand-copied type is a risk; name it.
- Mock responses prove nothing about the real API. Mark the integration `NOT RUN` until a real call or contract test passes.
- Back end not in scope: record the dependency with the compatibility strategy; do not change it. Use `jade-backend-contract` for field-level checks and `jade-backend` when implementing.

## Breaking-change protocol

1. Prove it is breaking (schema diff, consumer test), not assumed.
2. Prefer an additive path: new field, new endpoint or new event version.
3. Announce the deprecation with a date and a migration note (draft only unless authorized).
4. Keep both versions until every named consumer reports migrated or the window ends. Track the removal as a dated debt entry (see [tech-debt.md](tech-debt.md)).
5. Remove only on explicit request.

## Enforce the boundary

- Public entry point per module (a facade, an `api` package, an exports map). Everything else is internal.
- Dependency rule in CI. Without a tool: a test that fails on a forbidden import.
- Events or interfaces between modules instead of direct calls into internals.
- Review rule: a PR that adds a new cross-module dependency needs a one-line justification and, if it adds a dependency direction, an ADR.
