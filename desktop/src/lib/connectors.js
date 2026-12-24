'use strict';
// Jira, Figma and Datadog on the Connections page. Their credentials live in the SAME encrypted store as the MCP servers
// (mcpstore.js), under the MCP server each tool belongs to, so one place holds each secret. Main process only: the engine gets the
// plain values with every request and the renderer only sees "set / not set" plus the last 4 characters (mcpstore.view).
const DD_SITES = ['datadoghq.com', 'datadoghq.eu', 'us3.datadoghq.com', 'us5.datadoghq.com', 'ap1.datadoghq.com', 'ap2.datadoghq.com', 'ddog-gov.com'];

// `map` is request field -> setting name of the MCP server; `fields` are the settings the Configure dialog shows, in order.
const TOOLS = {
  jira: {
    name: 'Jira', server: 'mcp-atlassian', required: ['site', 'email', 'token'],
    map: { site: 'JIRA_URL', email: 'JIRA_USERNAME', token: 'JIRA_API_TOKEN' },
    fields: [
      { name: 'JIRA_URL', label: 'Jira site', secret: false, required: true, help: 'For example https://your-company.atlassian.net (Atlassian Cloud only).' },
      { name: 'JIRA_USERNAME', label: 'Atlassian e-mail', secret: false, required: true, help: 'The e-mail of the account that owns the API token.' },
      { name: 'JIRA_API_TOKEN', label: 'API token', secret: true, required: true, help: 'Create one at id.atlassian.com > Security > API tokens.' },
    ],
  },
  figma: {
    name: 'Figma', server: 'figma-developer', required: ['token'],
    map: { token: 'FIGMA_API_KEY' },
    fields: [{ name: 'FIGMA_API_KEY', label: 'Personal access token', secret: true, required: true, help: 'Figma > Settings > Security > Personal access tokens (file content: read).' }],
  },
  datadog: {
    name: 'Datadog', server: 'datadog', required: ['api_key', 'app_key'], defaults: { site: 'datadoghq.com' },
    map: { site: 'DD_SITE', api_key: 'DD_API_KEY', app_key: 'DD_APPLICATION_KEY' },
    fields: [
      { name: 'DD_SITE', label: 'Datadog site', secret: false, required: true, help: 'datadoghq.com, datadoghq.eu, us3.datadoghq.com, us5.datadoghq.com, ap1.datadoghq.com, ap2.datadoghq.com or ddog-gov.com.' },
      { name: 'DD_API_KEY', label: 'API key', secret: true, required: true, help: 'Organization settings > API keys. Used by this page.' },
      { name: 'DD_APPLICATION_KEY', label: 'Application key', secret: true, required: true, help: 'Organization settings > Application keys. Used by this page.' },
      { name: 'DD_ACCESS_TOKEN', label: 'Access token for the MCP server (optional here)', secret: true, required: false, help: 'Only the Datadog MCP server uses this one.' },
    ],
  },
};
const TOOL_IDS = Object.keys(TOOLS);
const MAPPED_SERVERS = new Set(TOOL_IDS.map((t) => TOOLS[t].server));

const isTool = (t) => typeof t === 'string' && Object.prototype.hasOwnProperty.call(TOOLS, t);

/** The credentials the engine needs from the saved settings of the tool's MCP server, and the labels still missing. */
function credsFor(tool, values) {
  const t = TOOLS[tool];
  const creds = {};
  for (const [k, setting] of Object.entries(t.map)) {
    const x = values && typeof values[setting] === 'string' ? values[setting].trim() : '';
    if (x) creds[k] = x; else if (t.defaults && t.defaults[k]) creds[k] = t.defaults[k];
  }
  const label = (k) => (t.fields.find((f) => f.name === t.map[k]) || {}).label || k;
  return { creds, missing: t.required.filter((k) => !creds[k]).map(label) };
}

/** Minimal catalog entry, used only when the engine's catalog has no entry of that id (for example the offline fallback). */
const minimalEntry = (tool) => ({ id: TOOLS[tool].server, name: TOOLS[tool].name, env: TOOLS[tool].fields });

/** Only the settings of the tool may be saved through the Connections page (never other servers' secrets). */
function saveInput(tool, values, clear) {
  const allowed = new Set(TOOLS[tool].fields.map((f) => f.name));
  const out = { values: {}, clear: [] };
  for (const [k, x] of Object.entries(values || {})) { if (!allowed.has(k)) throw new Error(`${k} is not a setting of ${TOOLS[tool].name}`); out.values[k] = x; }
  for (const k of clear || []) { if (!allowed.has(k)) throw new Error(`${k} is not a setting of ${TOOLS[tool].name}`); out.clear.push(k); }
  return out;
}

/** What the renderer may see about one tool. `view` is mcpstore.view(entry). */
function describe(tool, view, values) {
  const t = TOOLS[tool];
  const { missing } = credsFor(tool, values);
  const byName = new Map((view.fields || []).map((f) => [f.name, f]));
  const fields = t.fields.map((f) => ({ ...(byName.get(f.name) || {}), name: f.name, label: f.label, secret: f.secret, required: f.required, help: f.help, set: !!(byName.get(f.name) || {}).set }));
  return { tool, name: t.name, ready: missing.length === 0, missing, fields, server: { id: t.server, saved: view.saved, enabled: view.enabled, status: view.status, error: view.error } };
}

module.exports = { TOOLS, TOOL_IDS, MAPPED_SERVERS, DD_SITES, isTool, credsFor, minimalEntry, saveInput, describe };
