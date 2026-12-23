# ADR 0003: Jade Desktop (Electron) on top of the Python engine

Status: accepted (2026-12-23). Extends ADR 0001 and 0002.

## Context
The owner wants Jade as a desktop app that installs and runs as a Windows `.exe`, with a chat window like the Claude or ChatGPT apps. The engine (agent loop, bridge backends, memory, OpenSpec flows) already exists in Python with no dependencies and must stay that way.

## Decision
- **Engine stays `jade_cli`.** A machine mode, `jade serve --jsonl`, speaks JSON lines on stdin/stdout. Requests: `start_session`, `send`, `approve`, `cancel`, `set_backend`, `set_access`, `remember_backend`, `uplinks`, `doctor`, `history`, `shutdown`. Events: `uplinks`, `phase`, `text_delta`, `tool_call`, `diff`, `approval_request`, `usage`, `critique`, `verdict`, `status`, `error`, `done`. It reuses the existing agent loop, tools, bridge backends and memory bridge through an `EventConsole` that emits events instead of ANSI text. The TUI is untouched.
- **Electron app in `desktop/`**, the only place with npm dependencies (Electron and electron-builder, pinned exact, lockfile committed). Plain HTML/CSS/JS renderer, no framework and no bundler: smaller attack surface and nothing to transpile.
- **Main process spawns the engine** (`python -m jade_cli serve --jsonl`, `cli/` on `PYTHONPATH`; Python from config, `py -3`, `python`). `cli/` and `skills/` ship as app resources, so the installed app works without a repo clone. Missing Python shows a setup screen with the download link.
- **Hardening:** `contextIsolation`, `sandbox`, no `nodeIntegration`, a preload exposing a small whitelisted `contextBridge` API, strict CSP, fonts bundled, blocked `window.open` and cross-origin navigation, external links through an allowlist, every IPC payload validated, secrets never sent to the renderer, redaction at both ends, auto-update off.
- **Look:** the same tokens, fonts and components as the docs site's hero app mockup (`site/styles.css`): navy, electric blue fills, light blue labels, Barlow Condensed, Inter and JetBrains Mono, bundled with their OFL licenses.
- **Safe markdown:** the renderer builds DOM nodes (no `innerHTML` for model text), so raw HTML in an answer is shown as text.
- **Packaging:** electron-builder, NSIS per-user installer (no admin) and a portable `.exe`. Unsigned; signing is documented as a later step. No release is created by the build.

## Alternatives
- Rewrite the engine in Node: duplicates memory, skills and flows, and breaks the dependency-free rule. Rejected.
- Embed Python in the installer: much larger and heavier to maintain; Python is a documented requirement instead. Possible later with a bundled runtime.
- Tauri or a web server: no Node-free Windows shell is available here, and a local HTTP server widens the attack surface. Rejected.
- React and a bundler: more dependencies for a screen this size. Rejected.

## Consequences
+ One engine for the TUI and the app. + The protocol is testable without Electron.
- Python must be installed. - Unsigned builds trigger SmartScreen. - A cancel during an API-backend model call takes effect after the call returns.
- macOS and Linux targets are configured but not verified.
