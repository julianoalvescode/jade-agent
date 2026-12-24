# Validation of release 2.0.0

Date: 2026-11-03. Host: Windows, Python 3.12.10.

| Check | State | Evidence |
| --- | --- | --- |
| Installer and own-skill tests | PASS | `python -m unittest discover -s tests`: 43 tests, 42 passed, 1 skipped |
| Symlink destination test | NOT RUN | Skipped on this host: Windows denies symlink creation without privilege (`WinError 1314`). Runs on Linux CI |
| Portable instruction parity | PASS | `scripts/sync-instructions.py --check` |
| Manifest, names, paths and preload | PASS | Covered by the test suite and `validate.py` checks before `bash -n` |
| Shell wrapper syntax | BLOCKED | `bash -n` unavailable: WSL has no distribution installed on this host. Runs on Linux CI |
| `jade-openspec` mandatory and preloaded | PASS | `OpenSpecSkillTests`: workflow step, agent preload, phase mapping, missing-CLI path |
| `jade-backend` and full-stack pillars | PASS | `FullStackSkillTests` |
| `jade-test-scenarios` registered, routed and installed | PASS | `TestScenariosSkillTests` (10 tests): manifest, core install, techniques, test levels/E2E composition, lazy activation and synthetic data, full E2E journeys with screenshot/video/trace evidence and masking, gate E2E row, routing in front end, back end, workflow and `AGENTS.md`. Suite 2026-12-10: 53 tests, 52 passed, 1 skipped |
| PDF test report script (`test-report.mjs`) | PASS | `node --test tests/`: 12 tests - argument parsing, scenario ID, suite/step/retry parsing, gate states (flaky = FAIL, no evidence = NOT RUN), matrix merge across browsers, attachment size budget, English HTML with escaping, PDF incremental update (offsets, sorted name tree, byte-exact streams, existing `/Names`), xref-stream rejection and `main` wiring |
| PDF report end to end with real Playwright | PASS | Demo journey (Playwright 1.65.2, Chromium headless shell 1248): 1 passed + 1 failing on purpose. PDF of 6 pages opened by `pypdf` in strict mode; 6 screenshots inline with masked fields; 4 attachments (2 videos, 2 traces) byte-size equal to the source files; English sections and states present. Not checked in Acrobat/Foxit |
| English-only skills and instructions | PASS | `EnglishOnlyTests` |
| Full install with community skills | NOT RUN | Not repeated for 2.0.0; the community manifest entries did not change |
| Claude and the team's real connectors | NOT RUN | User authentication and runtime unavailable in this environment |
| Clients other than Claude/Codex | NOT RUN | Directory mappings provided; loading by the client not exercised |

The installation tests do not prove the quality of all community instructions or that the connectors work. The CI workflow runs the same checks on Linux.
