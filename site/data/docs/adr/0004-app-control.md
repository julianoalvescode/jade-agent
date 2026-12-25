# ADR 0004: App control (the agent drives Jade Desktop)

Status: accepted (2026-12-24). Extends ADR 0003 and the `jade app` channel.

## Context
The owner wants Jade to have full control of its own app: if it needs the Database page, the editor, an environment or any other feature, it opens it, uses it and shows the user what it does. "Full" means every page, button, form and command, and the coverage has to stay complete as pages are added.

## Decision
- **One typed registry in the main process** (`desktop/src/lib/appctl.js`, no Electron, unit tested). Each action has a name, a JSON schema (checked by a small validator: types, enums, lengths, ranges, patterns, no extra fields), a risk level (`nav`, `read`, `write`, `danger`; `db_run_query` classifies the SQL with the Database page's own classifier) and a one-line summary for approval cards. A page that loads later adds one entry with `addAction` and one page handler with `jadeApp.appctl.register`.
- **Transport: the existing local `jade app` channel** (127.0.0.1, per-run token, no Origin) with a new action `appctl`. The engine's API agent gets one tool, `app` (`action`, `args`), next to `device`, which already uses the same channel. The bridge CLIs (Claude Code, Codex, Kiro) have no Jade tools, so they use `jade app do <action> --args JSON`. An MCP server was rejected: it needs a second process and a second token for no gain, since the channel is already authenticated and validated.
- **The app is the authority.** `src/appctl.js` validates, applies the gate (below), sends the clean call to the page (`jade:appctl`), scrubs the result and writes the audit log. The page never sees an unchecked argument.
- **Gate** (`decide`): the setting "Let Jade control the app" (on by default, per-project override) and the Stop button come first. Navigation and reads always run. Plan mode refuses every change, even with approval. In ask and auto mode a change comes back as `needsApproval`; the engine asks with its own approval flow and repeats the call with `approved`. In YOLO a write runs without asking. `danger` (destructive SQL, changing a setting) still asks outside YOLO.
- **Hard rails that no mode lifts:** the Database page shows its own confirmation for destructive SQL and the agent cannot click it; read-only and prod/uat connections stay read-only in the main process; passwords and keys are redacted by key name and by pattern and never leave (password fields show `[hidden]` in the tree and cannot be typed into); the generic fallback only touches elements of Jade's own window and refuses red danger buttons, the permission-mode switch, links that leave the app and the banner itself; `Permission mode:` palette commands are refused.
- **Full coverage:** (1) pages register actions (open, read state, run, results); (2) `palette_list` and `palette_run` reach every command of the command palette; (3) the fallback `ui_tree` reads the page as an accessible tree with element refs (`e1 button "Run"`), and `ui_click`, `ui_type`, `ui_select`, `ui_scroll`, `ui_key` act on them; (4) `desktop/test/appctl.test.js` fails when a sidebar page or a feature page has no `open_page` route, when an action has no page handler, and when the engine's list drifts from the registry.
- **Live UX:** the target page opens in place of the chat, a banner "Jade is using the Database page" offers Back to chat and Stop, the touched element is outlined, and each action is a compact card in the chat (`app_action` event) with Show me. Stop cancels the call in flight, stops the chat run and refuses new calls until the user lets Jade continue or sends a new message.
- **Audit log:** `appctl-audit.jsonl` in the app data folder, last 500 actions, arguments and results scrubbed, shown in Settings > Security.

## Alternatives
- One tool per action in the engine: 30+ schemas in every prompt. A single `app` tool plus `action=list` costs one.
- Let the page validate: a compromised renderer would then validate itself. Rejected.
- Computer-use style screenshots and coordinates: slower and blind to state. The accessible tree is the fallback, `screenshot` is there for the agent to look.

## Consequences
+ Any new page is reachable at once through `ui_*` and the palette, and the lint forces a named route. + The same actions serve the API agent and the bridge CLIs.
- The tree is as good as the page's labels; unlabeled controls show their text or id. The API client page is not on main yet: it registers its actions with `addAction` when it lands. The bridge CLIs choose their own `--mode`; their backend's permission prompt is the gate there.
