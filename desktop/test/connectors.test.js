'use strict';
// Jira, Figma and Datadog on the Connections page: allowlist, validators, shared credential store, helpers, and that no secret reaches the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../src/lib/validate');
const conn = require('../src/lib/connectors');
const { allowExternal } = require('../src/lib/urlallow');
const { createStore } = require('../src/lib/mcpstore');
const c = require('../renderer/features/connect');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const SECRET = 'atl-token-SECRET-0123456789';
const fakeCrypto = { available: () => true, encrypt: (s) => Buffer.from('x' + s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(1) };
const mem = () => { let st = {}; return createStore({ read: () => st, write: (p) => { st = { ...st, ...p }; }, crypto: fakeCrypto }); };

test('openExternal: one-label atlassian cloud hosts, www.figma.com and the Datadog app hosts only', () => {
  for (const ok of ['https://acme.atlassian.net/browse/ABC-1', 'https://www.figma.com/design/AbC/x?node-id=1-2', 'https://app.datadoghq.com/monitors/1',
    'https://app.datadoghq.eu/monitors/1', 'https://us3.datadoghq.com/monitors/1', 'https://us5.datadoghq.com/logs']) assert.ok(allowExternal(ok), ok);
  for (const bad of ['http://acme.atlassian.net/x', 'https://atlassian.net/x', 'https://a.b.atlassian.net/x', 'https://acme.atlassian.net.evil.com/x', 'https://evilacme.atlassian.net@evil.com/x',
    'https://user@acme.atlassian.net/x', 'https://acme.atlassian.net:8443/x', 'https://-x.atlassian.net/x', 'https://figma.com/x', 'https://api.figma.com/v1/me', 'https://evil.com/www.figma.com',
    'https://www.figma.com.evil.com/x', 'https://app.datadoghq.com.evil.com/x', 'https://api.datadoghq.com/x', 'https://x.datadoghq.com/x', 'https://app.evil.com/x',
    'https://s3.amazonaws.com/figma.png']) assert.equal(allowExternal(bad), null, bad);
});

test('validators for the new requests', () => {
  assert.equal(conn.isTool('jira') && conn.isTool('figma') && conn.isTool('datadog'), true);
  assert.equal(conn.isTool('__proto__') || conn.isTool('constructor') || conn.isTool('github'), false);
  assert.equal(v.connectTool({ tool: 'figma' }), 'figma');
  assert.deepEqual(v.connectSave({ tool: 'figma', values: { FIGMA_API_KEY: 'x' } }), { tool: 'figma', values: { FIGMA_API_KEY: 'x' }, clear: [] });
  assert.deepEqual(v.jiraIssue({ key: 'abc-12' }), { key: 'ABC-12' });
  assert.deepEqual(v.figmaFile({ file: 'AbCdEfGhIjKl', node: '1-2' }), { file: 'AbCdEfGhIjKl', node: '1-2' });
  assert.deepEqual(v.datadogLogs({ query: 'service:web', from: 'now-5m' }), { query: 'service:web', from: 'now-5m' });
  assert.deepEqual(v.datadogLogs(undefined), {});
  for (const f of [() => v.connectTool({ tool: 'x' }), () => v.connectTool(null), () => v.connectSave({ tool: 'jira', values: { bad: 5 } }), () => v.connectSave({ tool: 'jira', clear: ['a b'] }),
    () => v.jiraIssue({ key: '../x' }), () => v.jiraIssue({}), () => v.figmaFile({ file: '' }), () => v.figmaFile({ file: 'a\nb' }), () => v.figmaFile({ file: 'k', node: 'x;y' }),
    () => v.datadogLogs({ from: 'now-2h' }), () => v.datadogLogs({ query: 'x'.repeat(501) }), () => v.datadogLogs({ query: 'a\nb' })]) assert.throws(f, v.ValidationError);
});

test('the Connections page saves into the MCP server store and the renderer never sees the secret', () => {
  const store = mem();
  const entry = conn.minimalEntry('jira');
  assert.equal(entry.id, 'mcp-atlassian');
  const input = conn.saveInput('jira', { JIRA_URL: 'https://acme.atlassian.net', JIRA_USERNAME: 'me@acme.com', JIRA_API_TOKEN: SECRET }, []);
  store.save(entry, { enabled: false, ...input });
  // the same record the MCP page reads
  assert.equal(store.values('mcp-atlassian').JIRA_API_TOKEN, SECRET);
  const { creds, missing } = conn.credsFor('jira', store.values('mcp-atlassian'));
  assert.deepEqual(missing, []);
  assert.deepEqual(creds, { site: 'https://acme.atlassian.net', email: 'me@acme.com', token: SECRET });
  const shown = JSON.stringify(conn.describe('jira', store.view(entry), store.values('mcp-atlassian')));
  assert.ok(!shown.includes(SECRET), 'no secret in what the page gets');
  assert.ok(shown.includes('"ready":true'));
  assert.throws(() => conn.saveInput('jira', { CONFLUENCE_API_TOKEN: 'x' }, []), /not a setting/);
  assert.throws(() => conn.saveInput('jira', {}, ['GITHUB_PERSONAL_ACCESS_TOKEN']), /not a setting/);
});

test('missing credentials are listed by label; Datadog defaults to the US1 site', () => {
  assert.deepEqual(conn.credsFor('jira', {}).missing, ['Jira site', 'Atlassian e-mail', 'API token']);
  const d = conn.credsFor('datadog', { DD_API_KEY: 'a', DD_APPLICATION_KEY: 'b' });
  assert.deepEqual(d.missing, []);
  assert.equal(d.creds.site, 'datadoghq.com');
  assert.deepEqual(conn.credsFor('figma', { FIGMA_API_KEY: ' tok ' }).creds, { token: 'tok' });
});

test('main passes credentials per request and returns none to the page', () => {
  const main = read('src/main.js');
  assert.ok(/handle\('jade:jiraIssue'[^\n]*connCreds\('jira'\)/.test(main));
  assert.ok(/handle\('jade:datadogLogs'[^\n]*connCreds\('datadog'\)/.test(main));
  const state = main.slice(main.indexOf("handle('jade:connectState'"), main.indexOf("handle('jade:connectSave'"));
  assert.ok(!/values\(/.test(state.replace(/mcpStore\.values\(conn\.TOOLS\[t\]\.server\)/, '')), 'connectState hands over only the described view');
  const pre = read('src/preload.js');
  for (const n of ['connectState', 'connectSave', 'jiraStatus', 'jiraIssue', 'jiraMyIssues', 'figmaStatus', 'figmaFile', 'figmaAttach', 'datadogStatus', 'datadogMonitors', 'datadogLogs']) assert.ok(pre.includes(`'${n}'`), n);
  const src = read('renderer/features/connect.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/.test(src));
});

test('catalog has the entries behind the three cards', () => {
  const cat = JSON.parse(read('../cli/jade_cli/mcp_catalog.json'));
  for (const t of conn.TOOL_IDS) {
    const e = cat.find((s) => s.id === conn.TOOLS[t].server);
    assert.ok(e, t);
    for (const f of conn.TOOLS[t].fields) assert.ok(e.env.some((x) => x.name === f.name && x.secret === f.secret), `${t}.${f.name}`);
  }
});

test('helpers: Jira key, context texts', () => {
  assert.equal(c.parseJiraKey('abc-123'), 'ABC-123');
  assert.equal(c.parseJiraKey('https://acme.atlassian.net/browse/ABC-9?x=1'), 'ABC-9');
  assert.equal(c.parseJiraKey('https://acme.atlassian.net/jira/software/projects/ABC/boards/1?selectedIssue=ABC-77'), 'ABC-77');
  for (const b of ['', '12', 'ABC', 'https://evil.com/browse/ABC-1', 'ABC-1 ABC-2', null]) assert.equal(c.parseJiraKey(b), null, String(b));
  const t = c.jiraContext({ key: 'ABC-1', type: 'Story', status: 'To Do', priority: 'High', summary: 'Login', assignee: 'Ana', sprint: 'S2', description: 'd', acceptance: 'a', subtasks: [{ key: 'ABC-2', summary: 'API' }], links: [{ relation: 'blocks', key: 'ABC-3' }], url: 'https://acme.atlassian.net/browse/ABC-1' });
  assert.match(t, /^Jira ABC-1 \(Story, To Do, priority High\): Login\nAssigned to Ana \| Sprint S2/);
  assert.match(t, /Acceptance criteria: a/);
  assert.match(c.figmaContext({ name: 'Shop', node: { id: '1:2', name: 'Login', type: 'FRAME' }, last_modified: '2026', pages: [{ name: 'P1' }], url: 'u' }), /Figma file "Shop", frame "Login" \(1:2\)/);
  const d = c.datadogContext({ monitors: [{ status: 'Alert', name: 'CPU', url: 'u' }], logs: [{ timestamp: 't', status: 'error', service: 'web', message: 'boom' }], query: 'service:web' });
  assert.match(d, /\[Alert\] CPU/);
  assert.match(d, /query "service:web"/);
});
