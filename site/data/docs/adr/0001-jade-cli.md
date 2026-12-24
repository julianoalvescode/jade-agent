# ADR 0001: Jade CLI, a standalone terminal agent

Status: accepted (2026-12-23)

## Context
Jade is a bundle of skills that runs inside other clients. The owner wants a native terminal agent that spends their own API tokens and runs Jade's flows (memory, OpenSpec, critical team lifecycle) first-class. The repo rule is no new runtime dependency.

## Decision
- Python 3.10+ standard library only. `urllib` for HTTP, ANSI and box drawing for UI.
- Two providers behind one interface: Anthropic Messages (default, `cache_control` on the static prefix) and OpenAI-compatible Chat Completions (`base_url` covers Azure and local servers).
- Internal messages use Anthropic-shaped content blocks; the OpenAI provider converts at the edge.
- The system prompt is `jade-workflow` + `jade-openspec`; other skills load on demand through `load_skill`.
- Tools are confined to the project root, refuse `.env`, ask before writes, commands and external actions; destructive or external actions ask even in auto mode.
- Tool output is wrapped as untrusted data. Keys come from env or a 0600 file and are redacted everywhere.
- Memory runs `memory.py start` and `finish` automatically through a bridge to the existing script.

## Alternatives
- Node/TypeScript with an SDK: adds a dependency and a toolchain; rejected.
- Wrapping an existing CLI agent: no control over cost, safety or flows; rejected.
- Provider SDKs: dependency; rejected.

## Consequences
+ No install step beyond Python. + Testable offline with a fake server.
- Hand-written SSE and retry code to maintain. - Windows 0600 perms are best effort (warned).
- Price table is an estimate the user edits.
