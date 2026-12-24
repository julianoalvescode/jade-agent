# MCP servers in Jade

Jade ships a catalog of MCP (Model Context Protocol) servers and an MCP client in the engine. The desktop app (Settings > MCP) reads the
catalog, stores your values (secrets encrypted by the operating system, never shown again) and writes each AI CLI's own MCP config.
The engine does two things with MCP:

1. **`mcp_test`**: a real handshake with a server so you can see it works before you rely on it.
2. **MCP tools for the Jade API provider**: with the `api` backend, the enabled servers' tools reach the agent as `mcp__<server>__<tool>`.
   The bridge CLIs (Claude, Codex, Kiro) read their own config files and are not touched by the engine.

## Catalog file

`cli/jade_cli/mcp_catalog.json` is a list of entries. Every entry was checked against the vendor's own page (`docs_url`) and, for npm and
PyPI packages, against the registry. Re-check a package name when you update an entry.

| Field | Meaning |
|---|---|
| `id` | Lowercase id (letters, digits, `-`, single `_`), unique. |
| `name`, `vendor`, `category`, `description` | Display text. |
| `docs_url` | The https page the entry was taken from. |
| `transport` | `stdio` (Jade starts `command` + `args`) or `http` (Streamable HTTP at `url`). |
| `command`, `args`, `url`, `headers` | Templates. `${NAME}` is replaced with the user's value for the env field `NAME`. |
| `env` | Fields to ask for: `name`, `label`, `secret`, `required`, `help`, optional `default`, optional `as_env` (false = used only inside templates, do not export it to the process environment). |
| `write_capable` | `true` when the server can change things. Calls to a write-capable server are asked every time (no "always"), unless access is yolo. |
| `auth` | `none`, `env` (token in an environment variable), `header` (token in an HTTP header) or `oauth`. |
| `oauth_only` | `true` when the vendor documents only OAuth: Jade cannot sign in, so the note says "OAuth: configure in the AI CLI". |
| `official` | `false` for community servers. |
| `status` | Optional: `archived` or `legacy`. |
| `platforms`, `notes` | Optional. |

Rules for the app that resolves an entry: skip empty optional values; never log a resolved config; send `enabled` and `write`
(`write_capable`) with the resolved server.

## Engine requests

```
mcp_catalog {}                 -> reply {servers: [...]}
mcp_test {server}              -> reply {ok, tools: [{name, description}], server, error}
start_session {mcp_servers: [server, ...]}
```

`server` is a resolved config: `{id, transport, command, args, url, env, headers, enabled?, write?}` where `env` and `headers` are
`{NAME: value}` objects. `write` defaults to `true` (safe side). Plain `http://` is accepted only for localhost.

`mcp_test` runs the real handshake (stdio: newline-delimited JSON-RPC 2.0; HTTP: POST with `Accept: application/json, text/event-stream`,
SSE answers and `Mcp-Session-Id` handled): `initialize`, `notifications/initialized`, `tools/list`. It stops after 20 seconds,
kills the whole process tree and replaces the server's own secret values (and key-like text) with `[REDACTED]` in every error.

For the API provider every MCP call goes through the approval flow (asked in `read` and `edit`; never auto-approved by `edit`).
A server that is write-capable is asked each time; a read-only server can be remembered for the session with "always".
In team (read-only) turns only the tools of servers marked `write: false` are offered.

## Catalog (63 servers)

| id | Server | Transport | Auth | Writes | Source |
|---|---|---|---|---|---|
| `atlassian-remote` | Atlassian (Jira, Confluence, Bitbucket) | http | OAuth only | yes | <https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/> |
| `atlassian-remote-token` | Atlassian remote (API token) | http | token in header | yes | <https://support.atlassian.com/atlassian-rovo-mcp-server/docs/configuring-authentication-via-api-token/> |
| `mcp-atlassian` | Atlassian (community mcp-atlassian) (community) | stdio | token in env | yes | <https://github.com/sooperset/mcp-atlassian> |
| `github-remote` | GitHub (remote, token) | http | token in header | yes | <https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp/set-up-the-github-mcp-server> |
| `github-remote-readonly` | GitHub (remote, read-only) | http | token in header | no | <https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md> |
| `github-local` | GitHub (local, Docker) | stdio | token in env | yes | <https://github.com/github/github-mcp-server> |
| `gitlab` | GitLab | http | token in header | yes | <https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/> |
| `azure-devops-remote` | Azure DevOps (remote) | http | OAuth only | yes | <https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server> |
| `azure-devops` | Azure DevOps (local, PAT) | stdio | token in env | yes | <https://github.com/microsoft/azure-devops-mcp/blob/main/docs/GETTINGSTARTED.md> |
| `datadog` | Datadog | http | token in header | yes | <https://docs.datadoghq.com/bits_ai/mcp_server/> |
| `sentry` | Sentry (remote) | http | token in header | yes | <https://github.com/getsentry/sentry-mcp> |
| `sentry-local` | Sentry (local, npx) [legacy] | stdio | token in env | yes | <https://github.com/getsentry/sentry-mcp> |
| `grafana` | Grafana | stdio | token in env | yes | <https://github.com/grafana/mcp-grafana> |
| `pagerduty` | PagerDuty | stdio | token in env | no | <https://github.com/PagerDuty/pagerduty-mcp-server> |
| `newrelic` | New Relic | http | token in header | yes | <https://docs.newrelic.com/docs/agentic-ai/mcp/setup/> |
| `elastic-agent-builder` | Elastic Agent Builder | http | token in header | yes | <https://www.elastic.co/docs/solutions/search/agent-builder/mcp-server> |
| `figma` | Figma (remote) | http | OAuth only | yes | <https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/> |
| `figma-desktop` | Figma (desktop app) | http | none | no | <https://developers.figma.com/docs/figma-mcp-server/local-server-installation/> |
| `slack` | Slack | http | OAuth only | yes | <https://docs.slack.dev/ai/mcp-server> |
| `linear` | Linear | http | token in header | yes | <https://linear.app/docs/mcp> |
| `linear-readonly` | Linear (read-only) | http | token in header | no | <https://linear.app/docs/mcp> |
| `notion` | Notion (remote) | http | OAuth only | yes | <https://developers.notion.com/docs/get-started-with-mcp> |
| `notion-local` | Notion (local, npx) | stdio | token in env | yes | <https://github.com/makenotion/notion-mcp-server> |
| `asana` | Asana | http | OAuth only | yes | <https://developers.asana.com/docs/using-asanas-mcp-server> |
| `postgres` | PostgreSQL (Postgres MCP Pro) (community) | stdio | token in env | no | <https://github.com/crystaldba/postgres-mcp> |
| `sqlite` | SQLite [archived] | stdio | none | yes | <https://github.com/modelcontextprotocol/servers-archived/tree/main/src/sqlite> |
| `mongodb` | MongoDB | stdio | token in env | no | <https://github.com/mongodb-js/mongodb-mcp-server> |
| `redis` | Redis | stdio | token in env | yes | <https://github.com/redis/mcp-redis> |
| `supabase` | Supabase | http | OAuth only | no | <https://supabase.com/docs/guides/getting-started/mcp> |
| `filesystem` | Filesystem | stdio | none | yes | <https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem> |
| `filesystem-readonly` | Filesystem (read-only) | stdio | none | no | <https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem> |
| `git` | Git | stdio | none | yes | <https://github.com/modelcontextprotocol/servers/tree/main/src/git> |
| `fetch` | Fetch | stdio | none | no | <https://github.com/modelcontextprotocol/servers/tree/main/src/fetch> |
| `memory` | Memory (knowledge graph) | stdio | none | yes | <https://github.com/modelcontextprotocol/servers/tree/main/src/memory> |
| `sequential-thinking` | Sequential Thinking | stdio | none | no | <https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking> |
| `time` | Time | stdio | none | no | <https://github.com/modelcontextprotocol/servers/tree/main/src/time> |
| `playwright` | Playwright | stdio | none | yes | <https://github.com/microsoft/playwright-mcp> |
| `chrome-devtools` | Chrome DevTools | stdio | none | yes | <https://github.com/ChromeDevTools/chrome-devtools-mcp> |
| `context7` | Context7 (library docs) | http | none | no | <https://github.com/upstash/context7> |
| `context7-key` | Context7 (with API key) | http | token in header | no | <https://context7.com/docs/resources/all-clients> |
| `ms-learn` | Microsoft Learn docs | http | none | no | <https://learn.microsoft.com/en-us/training/support/mcp> |
| `brave-search` | Brave Search | stdio | token in env | no | <https://github.com/brave/brave-search-mcp-server> |
| `exa` | Exa search | http | none | no | <https://github.com/exa-labs/exa-mcp-server> |
| `tavily` | Tavily | stdio | token in env | no | <https://github.com/tavily-ai/tavily-mcp> |
| `firecrawl` | Firecrawl | stdio | token in env | no | <https://github.com/mendableai/firecrawl-mcp-server> |
| `stripe` | Stripe | http | token in header | yes | <https://docs.stripe.com/mcp> |
| `cloudflare` | Cloudflare | http | token in header | yes | <https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/> |
| `aws-documentation` | AWS Documentation | stdio | none | no | <https://github.com/awslabs/mcp/tree/main/src/aws-documentation-mcp-server> |
| `aws-iac` | AWS IaC (CloudFormation, CDK) | stdio | token in env | yes | <https://github.com/awslabs/mcp/tree/main/src/aws-iac-mcp-server> |
| `aws-eks` | Amazon EKS | stdio | token in env | yes | <https://github.com/awslabs/mcp/tree/main/src/eks-mcp-server> |
| `aws-cloudwatch` | Amazon CloudWatch | stdio | token in env | no | <https://github.com/awslabs/mcp/tree/main/src/cloudwatch-mcp-server> |
| `kubernetes` | Kubernetes (community) | stdio | none | yes | <https://github.com/containers/kubernetes-mcp-server> |
| `docker` | Docker MCP Gateway | stdio | none | yes | <https://docs.docker.com/ai/mcp-catalog-and-toolkit/get-started/> |
| `terraform` | Terraform | stdio | token in env | yes | <https://github.com/hashicorp/terraform-mcp-server> |
| `vercel` | Vercel | http | OAuth only | yes | <https://vercel.com/docs/agent-resources/vercel-mcp> |
| `neon` | Neon | http | token in header | yes | <https://neon.com/docs/ai/neon-mcp-server> |
| `firebase` | Firebase | stdio | none | yes | <https://firebase.google.com/docs/ai-assistance/mcp-server> |
| `huggingface` | Hugging Face | http | none | no | <https://huggingface.co/docs/hub/en/hf-mcp-server> |
| `google-gmail` | Gmail | http | OAuth only | yes | <https://developers.google.com/workspace/guides/configure-mcp-servers> |
| `google-drive` | Google Drive | http | OAuth only | yes | <https://developers.google.com/workspace/guides/configure-mcp-servers> |
| `google-calendar` | Google Calendar | http | OAuth only | yes | <https://developers.google.com/workspace/guides/configure-mcp-servers> |
| `google-docs` | Google Docs | http | OAuth only | yes | <https://developers.google.com/workspace/guides/configure-mcp-servers> |
| `google-sheets` | Google Sheets | http | OAuth only | yes | <https://developers.google.com/workspace/guides/configure-mcp-servers> |

Not in the catalog: the Puppeteer, Slack (stdio), Google Drive, GitHub, GitLab, Sentry, Redis and Postgres reference servers of
`modelcontextprotocol/servers` are archived by the MCP project (the entries above use the vendors' current servers instead), and
`mcp-server-elasticsearch` is deprecated in favour of Elastic Agent Builder.
