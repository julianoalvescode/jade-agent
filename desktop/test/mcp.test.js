'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v = require('../src/lib/validate');
const mcp = require('../src/lib/mcp');
const apply = require('../src/lib/mcpapply');
const { createStore } = require('../src/lib/mcpstore');
const ui = require('../renderer/features/mcp.js');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);
const SECRET = 'sk-test-SECRET-0123456789abcd';

const brave = mcp.FALLBACK_CATALOG.find((s) => s.id === 'brave-search');
const fsEntry = mcp.FALLBACK_CATALOG.find((s) => s.id === 'filesystem');
const httpEntry = mcp.normalizeEntry({ id: 'acme', name: 'Acme', transport: 'http', url: 'https://mcp.acme.test/v1', env: [{ name: 'ACME_KEY', secret: true, required: true }], headers: [{ name: 'Authorization', value_template: 'Bearer ${ACME_KEY}' }, { name: 'X-Org', value_template: '${ACME_ORG}' }] });

// -- validators --------------------------------------------------------------------
test('mcpId and mcpSave accept the shapes the UI sends and reject junk', () => {
  assert.deepEqual(v.mcpId({ id: 'brave-search' }), { id: 'brave-search' });
  for (const id of ['', 'A', '../x', 'a b', 'x'.repeat(49), 5, undefined, '-x']) bad(v.mcpId, { id });
  assert.deepEqual(v.mcpSave({ id: 'a', enabled: true, values: { KEY: 'x' } }), { id: 'a', enabled: true, values: { KEY: 'x' }, clear: [] });
  bad(v.mcpSave, { id: 'a', values: { 'bad name': 'x' } });
  bad(v.mcpSave, { id: 'a', values: { KEY: 5 } });
  bad(v.mcpSave, { id: 'a', values: { KEY: 'x'.repeat(4001) } });
  bad(v.mcpSave, { id: 'a', values: [] });
  bad(v.mcpSave, { id: 'a', clear: ['ok', 'no way'] });
  bad(v.mcpSave, null);
});

test('mcpCustom validates stdio and http servers', () => {
  const ok = v.mcpCustom({ name: 'My Tool', transport: 'stdio', command: 'node', args: ['server.js'], rows: [{ key: 'TOKEN', value: 'x', secret: true }] });
  assert.equal(ok.id, 'custom-my-tool');
  assert.equal(ok.rows[0].secret, true);
  const h = v.mcpCustom({ name: 'Remote', transport: 'http', url: 'https://example.com/mcp', rows: [{ key: 'X-Api-Key', value: 'k', secret: true }] });
  assert.equal(h.url, 'https://example.com/mcp');
  assert.ok(v.mcpCustom({ name: 'Local', transport: 'http', url: 'http://localhost:3000/mcp' }));
  bad(v.mcpCustom, { name: 'x', transport: 'http', url: 'http://example.com/mcp' }); // plain http to a remote host
  bad(v.mcpCustom, { name: 'x', transport: 'http', url: 'https://user:pw@example.com/' });
  bad(v.mcpCustom, { name: 'x', transport: 'http', url: 'javascript:alert(1)' });
  bad(v.mcpCustom, { name: '', transport: 'stdio', command: 'node' });
  bad(v.mcpCustom, { name: '!!!', transport: 'stdio', command: 'node' });
  bad(v.mcpCustom, { name: 'x', transport: 'stdio', command: '' });
  bad(v.mcpCustom, { name: 'x', transport: 'stdio', command: 'a\nb' });
  bad(v.mcpCustom, { name: 'x', transport: 'ftp' });
  bad(v.mcpCustom, { name: 'x', transport: 'stdio', command: 'n', rows: [{ key: 'bad name', value: '' }] });
  bad(v.mcpCustom, { name: 'x', transport: 'stdio', command: 'n', rows: [{ key: 'A', value: '' }, { key: 'a', value: '' }] });
  bad(v.mcpCustom, { name: 'x', transport: 'http', url: 'https://e.com', rows: [{ key: 'X_Bad', value: '' }] });
  bad(v.mcpCustom, { name: 'x', transport: 'stdio', command: 'n', args: Array(41).fill('a') });
  bad(v.mcpCustom, { id: 'brave-search', name: 'x', transport: 'stdio', command: 'n' });
});

test('mcpPlan and mcpApply need known tools; apply needs confirm: true', () => {
  const t = { claude: true, codex: false, kiro: true, api: false };
  assert.deepEqual(v.mcpPlan({ targets: t }), { targets: t, refs: false });
  assert.deepEqual(v.mcpApply({ targets: t, refs: true, confirm: true }), { targets: t, refs: true });
  bad(v.mcpApply, { targets: t });
  bad(v.mcpApply, { targets: t, confirm: 'yes' });
  bad(v.mcpPlan, { targets: { ...t, evil: true } });
  bad(v.mcpPlan, { targets: 'all' });
  assert.deepEqual(v.mcpTest({ id: 'a' }), { id: 'a', values: {} });
});

// -- catalog and resolution --------------------------------------------------------------
test('the catalog is checked entry by entry; the fallback is valid and marked as examples', () => {
  const list = mcp.normalizeCatalog([{ id: 'ok', name: 'Ok', transport: 'stdio', command: 'x', docs_url: 'http://insecure.test' }, { id: 'Bad Id', transport: 'stdio', command: 'x' }, { id: 'nocmd', transport: 'stdio' }, null, 'x',
    { id: 'ok', name: 'dup', transport: 'stdio', command: 'y' }, { id: 'h', transport: 'http', url: 'javascript:1' }]);
  assert.deepEqual(list.map((s) => s.id), ['ok']);
  assert.equal(list[0].docs_url, '');
  assert.equal(mcp.FALLBACK_CATALOG.length, 3);
  assert.ok(mcp.FALLBACK_CATALOG.every((s) => s.category === 'Built-in examples' && s.docs_url.startsWith('https://')));
  assert.equal(mcp.docsUrl('https://user:p@example.com/'), '');
  assert.equal(mcp.docsUrl('https://example.com/a b'), '');
});

test('resolveServer fills placeholders and keeps secrets as references when asked', () => {
  const vals = { ALLOWED_DIR: 'C:\\notes' };
  assert.deepEqual(mcp.resolveServer(fsEntry, vals).args, ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\notes']);
  assert.deepEqual(mcp.resolveServer(brave, { BRAVE_API_KEY: SECRET }).env, { BRAVE_API_KEY: SECRET });
  assert.deepEqual(mcp.resolveServer(brave, { BRAVE_API_KEY: SECRET }, { refs: true }).env, { BRAVE_API_KEY: '${BRAVE_API_KEY}' });
  const h = mcp.resolveServer(httpEntry, { ACME_KEY: SECRET });
  assert.deepEqual(h.headers, { Authorization: 'Bearer ' + SECRET }); // X-Org is skipped: its value is not set
  assert.deepEqual(mcp.missingRequired(brave, {}), ['BRAVE_API_KEY']);
  assert.deepEqual(mcp.missingRequired(brave, { BRAVE_API_KEY: 'x' }), []);
  assert.equal(mcp.resolveServer(brave, { BRAVE_API_KEY: '$&$1' }).env.BRAVE_API_KEY, '$&$1');
});

// -- TOML ----------------------------------------------------------------------------------
const lit = (entry, vals) => mcp.resolveServer(entry, vals);
const block = (entry, vals, refs) => mcp.codexBlock(lit(entry, vals), refs ? mcp.resolveServer(entry, vals, { refs: true }) : null);
const USER_TOML = '# my codex config\nmodel = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"\nargs = ["a.js"]\n\n# a comment about profiles\n[profiles.x]\nfoo = 1\n';

test('mergeToml appends a managed table, keeps every other byte, and is idempotent', () => {
  const desired = { 'brave-search': block(brave, { BRAVE_API_KEY: SECRET }) };
  const a = mcp.mergeToml(USER_TOML, desired);
  assert.ok(a.changed);
  assert.ok(a.text.startsWith(USER_TOML), 'the original text is a prefix');
  assert.ok(a.text.includes('# managed by Jade\n[mcp_servers.brave-search]\ncommand = "npx"'));
  assert.ok(a.text.includes('[mcp_servers.brave-search.env]\nBRAVE_API_KEY = "' + SECRET + '"'));
  const b = mcp.mergeToml(a.text, desired);
  assert.equal(b.changed, false);
  assert.equal(b.text, a.text);
});

test('mergeToml removes only managed regions and restores the original text', () => {
  const added = mcp.mergeToml(USER_TOML, { 'brave-search': block(brave, { BRAVE_API_KEY: SECRET }), fetch: mcp.codexBlock(lit(mcp.FALLBACK_CATALOG[1], {})) });
  assert.deepEqual(added.added.sort(), ['brave-search', 'fetch']);
  const gone = mcp.mergeToml(added.text, {});
  assert.deepEqual(gone.removed.sort(), ['brave-search', 'fetch']);
  assert.equal(gone.text, USER_TOML);
  const one = mcp.mergeToml(added.text, { fetch: mcp.codexBlock(lit(mcp.FALLBACK_CATALOG[1], {})) });
  assert.deepEqual(one.removed, ['brave-search']);
  assert.ok(one.text.includes('[mcp_servers.fetch]') && !one.text.includes('brave'));
  assert.ok(one.text.includes('[mcp_servers.mine]') && one.text.includes('# a comment about profiles'));
});

test('mergeToml updates a managed table in place and never touches an unmanaged one', () => {
  const a = mcp.mergeToml(USER_TOML, { 'brave-search': block(brave, { BRAVE_API_KEY: 'first-key-11111111' }) });
  const b = mcp.mergeToml(a.text, { 'brave-search': block(brave, { BRAVE_API_KEY: 'second-key-2222222' }) });
  assert.deepEqual(b.updated, ['brave-search']);
  assert.ok(b.text.includes('second-key-2222222') && !b.text.includes('first-key'));
  const clash = mcp.mergeToml(USER_TOML, { mine: mcp.codexBlock({ ...lit(mcp.FALLBACK_CATALOG[1], {}), id: 'mine' }) });
  assert.equal(clash.changed, false);
  assert.equal(clash.skipped[0].name, 'mine');
  assert.equal(clash.text, USER_TOML);
});

test('mergeToml handles empty files, a missing final newline and CRLF', () => {
  const d = { fetch: mcp.codexBlock(lit(mcp.FALLBACK_CATALOG[1], {})) };
  assert.ok(mcp.mergeToml('', d).text.startsWith('# managed by Jade\n[mcp_servers.fetch]'));
  const crlf = mcp.mergeToml('a = 1\r\n', d);
  assert.ok(crlf.text.startsWith('a = 1\r\n\r\n# managed by Jade\r\n'));
  assert.equal(mcp.mergeToml(crlf.text, d).changed, false);
  assert.equal(mcp.mergeToml(crlf.text, {}).text, 'a = 1\r\n');
  assert.ok(mcp.mergeToml('a = 1', d).text.startsWith('a = 1\n\n# managed'));
});

test('codexBlock escapes values and uses Codex env-var fields for references', () => {
  const b = mcp.codexBlock(lit(fsEntry, { ALLOWED_DIR: 'C:\\a "b"' }));
  assert.ok(b.includes('args = ["-y", "@modelcontextprotocol/server-filesystem", "C:\\\\a \\"b\\""]'));
  const ref = block(brave, { BRAVE_API_KEY: SECRET }, true);
  assert.ok(ref.includes('env_vars = ["BRAVE_API_KEY"]'));
  assert.ok(!ref.join('\n').includes(SECRET));
  const h = mcp.codexBlock(lit(httpEntry, { ACME_KEY: SECRET }), mcp.resolveServer(httpEntry, { ACME_KEY: SECRET }, { refs: true }));
  assert.ok(h.includes('bearer_token_env_var = "ACME_KEY"') && h.includes('url = "https://mcp.acme.test/v1"'));
  assert.ok(!h.join('\n').includes(SECRET));
});

// -- JSON ----------------------------------------------------------------------------------
test('mergeJsonServers keeps unrelated content, is idempotent and removes only managed entries', () => {
  const orig = JSON.stringify({ theme: 'dark', mcpServers: { mine: { command: 'x' } } }, null, 2) + '\n';
  const entry = mcp.kiroEntry(lit(brave, { BRAVE_API_KEY: SECRET }));
  const a = mcp.mergeJsonServers(orig, { 'brave-search': entry }, []);
  assert.deepEqual(JSON.parse(a.text), { theme: 'dark', mcpServers: { mine: { command: 'x' }, 'brave-search': entry } });
  assert.deepEqual(a.managed, ['brave-search']);
  const b = mcp.mergeJsonServers(a.text, { 'brave-search': entry }, a.managed);
  assert.equal(b.changed, false);
  assert.equal(b.text, a.text);
  const c = mcp.mergeJsonServers(a.text, {}, a.managed);
  assert.deepEqual(JSON.parse(c.text), JSON.parse(orig));
  const clash = mcp.mergeJsonServers(orig, { mine: entry }, []);
  assert.equal(clash.changed, false);
  assert.equal(clash.skipped[0].name, 'mine');
  assert.throws(() => mcp.mergeJsonServers('{ nope', {}, []), /not valid JSON/);
  assert.throws(() => mcp.mergeJsonServers('[]', {}, []), /not a JSON object/);
  assert.deepEqual(JSON.parse(mcp.mergeJsonServers('', { x: entry }, []).text), { mcpServers: { x: entry } });
});

test('claudeJson and kiroEntry have the shapes the tools read', () => {
  assert.deepEqual(mcp.claudeJson(lit(brave, { BRAVE_API_KEY: 'k' })), { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-brave-search'], env: { BRAVE_API_KEY: 'k' } });
  assert.deepEqual(mcp.kiroEntry(lit(httpEntry, { ACME_KEY: 'k' })), { url: 'https://mcp.acme.test/v1', headers: { Authorization: 'Bearer k' } });
});

test('maskText hides raw, JSON-escaped and TOML-escaped secrets', () => {
  const s = 'a"b\\c-secret-value';
  const text = `${s} ${JSON.stringify(s)} ${mcp.tomlStr(s)} ok`;
  const out = mcp.maskText(text, [s]);
  assert.ok(!out.includes('secret-value'));
  assert.ok(out.endsWith(' ok'));
});

// -- store: secrets never leave -------------------------------------------------------------
function fakeStore(available = true) {
  const settings = {};
  const crypto = { available: () => available, encrypt: (s) => Buffer.from('X' + s.split('').reverse().join('')).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(1).split('').reverse().join('') };
  return { settings, store: createStore({ read: () => settings, write: (p) => Object.assign(settings, p), crypto }) };
}

test('the store encrypts secrets, shows only the last 4 characters and never the value', () => {
  const { settings, store } = fakeStore();
  store.save(brave, { enabled: true, values: { BRAVE_API_KEY: SECRET } });
  assert.ok(!JSON.stringify(settings).includes(SECRET), 'not in the settings file');
  assert.ok(JSON.stringify(settings).includes('enc:'));
  assert.equal(store.values('brave-search').BRAVE_API_KEY, SECRET);
  const view = store.view(brave);
  assert.ok(!JSON.stringify(view).includes(SECRET));
  assert.equal(view.fields[0].hint, SECRET.slice(-4));
  assert.equal(view.fields[0].value, undefined);
  assert.equal(view.status, 'enabled');
  store.save(brave, { enabled: true, values: { BRAVE_API_KEY: '' } }); // an empty secret keeps the saved one
  assert.equal(store.values('brave-search').BRAVE_API_KEY, SECRET);
  store.save(brave, { enabled: true, values: {}, clear: ['BRAVE_API_KEY'] });
  assert.equal(store.view(brave).status, 'not set');
  store.save(brave, { enabled: false, values: { BRAVE_API_KEY: SECRET } });
  assert.equal(store.view(brave).status, 'ready');
  store.setTest('brave-search', false, 'boom');
  assert.equal(store.view(brave).status, 'error');
  store.setTest('brave-search', true);
  store.remove('brave-search');
  assert.equal(store.view(brave).saved, false);
});

test('short secrets show no hint, plain settings show their value, unknown names are refused', () => {
  const { store } = fakeStore();
  store.save(brave, { enabled: false, values: { BRAVE_API_KEY: 'short' } });
  assert.equal(store.view(brave).fields[0].hint, undefined);
  assert.equal(store.view(brave).fields[0].set, true);
  store.save(fsEntry, { enabled: true, values: { ALLOWED_DIR: 'C:\\notes' } });
  assert.equal(store.view(fsEntry).fields[0].value, 'C:\\notes');
  assert.throws(() => store.save(fsEntry, { enabled: true, values: { OTHER: 'x' } }), /not a setting/);
});

test('without secure storage, secrets are refused and non-secret values still save', () => {
  const { settings, store } = fakeStore(false);
  assert.throws(() => store.save(brave, { enabled: true, values: { BRAVE_API_KEY: SECRET } }), /Secure storage is not available/);
  assert.ok(!JSON.stringify(settings).includes(SECRET));
  store.save(fsEntry, { enabled: true, values: { ALLOWED_DIR: 'x' } });
  assert.equal(store.view(fsEntry).status, 'enabled');
});

test('a custom server keeps its definition and drops values of removed or downgraded fields', () => {
  const { store } = fakeStore();
  const e = mcp.customEntry({ id: 'custom-t', name: 'T', transport: 'http', url: 'https://e.test/mcp', rows: [{ key: 'X-Api-Key', secret: true }] });
  store.save(e, { enabled: true, values: { H_X_API_KEY: SECRET } });
  assert.equal(store.customs()[0].id, 'custom-t');
  const e2 = mcp.customEntry({ id: 'custom-t', name: 'T', transport: 'http', url: 'https://e.test/mcp', rows: [{ key: 'X-Api-Key', secret: false }] });
  store.save(e2, { enabled: true, values: {} });
  assert.equal(store.values('custom-t').H_X_API_KEY, undefined);
});

// -- plan and apply on real files ------------------------------------------------------------
function ctxFor(dir, { targets, applied = {}, refs = false, run, managed = {} } = {}) {
  const vals = { BRAVE_API_KEY: SECRET };
  const maskedVals = { BRAVE_API_KEY: mcp.SECRET_TEXT };
  const items = [{ id: 'brave-search', secretNames: ['BRAVE_API_KEY'], lit: mcp.resolveServer(brave, vals), ref: mcp.resolveServer(brave, vals, { refs: true }), masked: mcp.resolveServer(brave, maskedVals), maskedRef: mcp.resolveServer(brave, maskedVals, { refs: true }) }];
  return { targets, applied: { claude: false, codex: false, kiro: false, api: false, ...applied }, refs, items, secrets: [SECRET], managed: (t) => managed[t] || [], run: run || (async () => ({ code: 0, stdout: '', stderr: '' })),
    paths: { codex: path.join(dir, '.codex', 'config.toml'), kiro: path.join(dir, '.kiro', 'settings', 'mcp.json') } };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jade-mcp-'));
const ALL = { claude: true, codex: true, kiro: true, api: true };

test('the plan shown to the renderer never contains a secret; applying writes the files and backups', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.codex', 'config.toml'), USER_TOML);
  const calls = [];
  const run = async (cmd, args) => { calls.push(args); return { code: args[1] === 'get' ? 1 : 0, stdout: '', stderr: '' }; };
  const plan = await apply.buildPlan(ctxFor(dir, { targets: ALL, run }));
  const shown = JSON.stringify(plan.map((p) => p.pub));
  assert.ok(!shown.includes(SECRET), 'no secret in the public plan');
  assert.ok(shown.includes(mcp.SECRET_TEXT));
  assert.equal(plan.length, 4);
  assert.ok(plan.find((p) => p.pub.target === 'codex').pub.warnings[0].includes('plain text'));
  assert.equal(fs.existsSync(path.join(dir, '.kiro')), false, 'planning writes nothing');
  assert.ok(!calls.some((a) => a[1] === 'add-json'), 'planning adds nothing to Claude Code');

  const results = await apply.runPlan(plan);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const toml = fs.readFileSync(path.join(dir, '.codex', 'config.toml'), 'utf8');
  assert.ok(toml.startsWith(USER_TOML) && toml.includes(SECRET));
  assert.equal(fs.readFileSync(path.join(dir, '.codex', 'config.toml.jade-bak'), 'utf8'), USER_TOML);
  const kiro = JSON.parse(fs.readFileSync(path.join(dir, '.kiro', 'settings', 'mcp.json'), 'utf8'));
  assert.equal(kiro.mcpServers['brave-search'].env.BRAVE_API_KEY, SECRET);
  const add = calls.find((a) => a[1] === 'add-json');
  assert.deepEqual([add[0], add[1], add[2], add[4], add[5]], ['mcp', 'add-json', 'brave-search', '--scope', 'user']);
  assert.equal(JSON.parse(add[3]).env.BRAVE_API_KEY, SECRET);
  assert.deepEqual(results.find((r) => r.target === 'kiro').managed, ['brave-search']);

  // a second apply changes nothing
  const again = await apply.buildPlan(ctxFor(dir, { targets: { codex: true, kiro: true }, applied: { codex: true, kiro: true }, managed: { kiro: ['brave-search'] } }));
  assert.ok(again.every((p) => p.pub.changed === false), 'idempotent');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('unchecking a tool removes only what Jade added', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.kiro', 'settings'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.kiro', 'settings', 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } } }));
  const first = await apply.runPlan(await apply.buildPlan(ctxFor(dir, { targets: { kiro: true } })));
  const plan = await apply.buildPlan(ctxFor(dir, { targets: { kiro: false }, applied: { kiro: true }, managed: { kiro: first[0].managed } }));
  assert.equal(plan[0].pub.mode, 'remove');
  await apply.runPlan(plan);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.kiro', 'settings', 'mcp.json'), 'utf8')), { mcpServers: { mine: { command: 'x' } } });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a missing Claude CLI is reported and nothing is attempted; an invalid Kiro file is left alone', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.kiro', 'settings'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.kiro', 'settings', 'mcp.json'), '{ broken');
  const run = async () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); };
  const plan = await apply.buildPlan(ctxFor(dir, { targets: { claude: true, kiro: true }, run }));
  const claude = plan.find((p) => p.pub.target === 'claude').pub;
  assert.equal(claude.available, false);
  assert.match(claude.note, /not found/);
  const kiro = plan.find((p) => p.pub.target === 'kiro').pub;
  assert.match(kiro.error, /not valid JSON/);
  const res = await apply.runPlan(plan);
  assert.ok(res.every((r) => r.ok === false));
  assert.equal(fs.readFileSync(path.join(dir, '.kiro', 'settings', 'mcp.json'), 'utf8'), '{ broken');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reference mode writes no secret value to Kiro or Codex', async () => {
  const dir = tmp();
  await apply.runPlan(await apply.buildPlan(ctxFor(dir, { targets: { codex: true, kiro: true }, refs: true })));
  const kiro = fs.readFileSync(path.join(dir, '.kiro', 'settings', 'mcp.json'), 'utf8');
  const toml = fs.readFileSync(path.join(dir, '.codex', 'config.toml'), 'utf8');
  assert.ok(!kiro.includes(SECRET) && !toml.includes(SECRET));
  assert.ok(kiro.includes('${BRAVE_API_KEY}') && toml.includes('env_vars = ["BRAVE_API_KEY"]'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// -- main process wiring ---------------------------------------------------------------------
test('every MCP handler validates its payload and none returns raw values or secrets', () => {
  const MAIN = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.ok(MAIN.includes("handle('jade:mcpState'") && MAIN.includes("handle('jade:mcpApply'"));
  for (const name of ['mcpSave', 'mcpCustomSave', 'mcpRemove', 'mcpTest', 'mcpDocs', 'mcpPlan', 'mcpApply']) {
    assert.ok(new RegExp(`handle\\('jade:${name}'[\\s\\S]{0,200}v\\.${name === 'mcpCustomSave' ? 'mcpCustom' : name === 'mcpRemove' || name === 'mcpDocs' ? 'mcpId' : name}\\(`).test(MAIN), name + ' validates');
  }
  const block = MAIN.slice(MAIN.indexOf("handle('jade:mcpState'"), MAIN.indexOf("handle('jade:settingsGet'"));
  assert.ok(!/return\s+mcpStore\.values|return\s+vals\b|return\s+\{[^}]*vals/.test(block), 'handlers never return decrypted values');
  assert.ok(MAIN.includes('mcp_servers = servers'), 'resolved servers go to start_session');
  assert.ok(MAIN.includes("call('mcp_catalog'") && MAIN.includes("call('mcp_test'"));
});

// -- renderer helpers --------------------------------------------------------------------------
test('the catalog is searchable and grouped by category, Custom last', () => {
  const servers = [{ name: 'Zed', category: 'Dev', vendor: 'A', description: 'editor', id: 'z' }, { name: 'Mine', category: 'Custom', vendor: 'Custom', description: '', id: 'c' }, { name: 'Alpha', category: 'Data', vendor: 'B', description: 'database tool', id: 'a' }, { name: 'Beta', category: 'Dev', vendor: 'B', description: '', id: 'b' }];
  assert.deepEqual(ui.groupServers(servers, '').map((g) => g.category), ['Data', 'Dev', 'Custom']);
  assert.deepEqual(ui.groupServers(servers, '').find((g) => g.category === 'Dev').servers.map((s) => s.name), ['Beta', 'Zed']);
  assert.deepEqual(ui.groupServers(servers, 'DATABASE').map((g) => g.servers[0].name), ['Alpha']);
  assert.deepEqual(ui.groupServers(servers, 'nothing'), []);
  assert.equal(ui.statusChip('error').kind, 'fail');
  assert.equal(ui.statusChip('weird').label, 'Not set');
  assert.equal(ui.savedText({ set: true, hint: '1234' }), 'Saved \u2022\u2022\u2022\u20221234');
  assert.equal(ui.savedText({ set: false }), 'Not set');
});

test('the custom form is checked before it is sent', () => {
  const base = { name: 'T', transport: 'stdio', command: 'npx', args: '-y\n\n pkg ', rows: [{ key: 'TOKEN', value: 'v', secret: true }, { key: '', value: '' }] };
  const r = ui.customForm(base);
  assert.deepEqual(r.value.args, ['-y', 'pkg']);
  assert.equal(r.value.rows.length, 1);
  assert.ok(ui.customForm({ ...base, name: ' ' }).error);
  assert.ok(ui.customForm({ ...base, command: '' }).error);
  assert.ok(ui.customForm({ ...base, rows: [{ key: 'bad key', value: 'x' }] }).error);
  assert.ok(ui.customForm({ name: 'x', transport: 'http', url: 'http://remote.test', rows: [] }).error);
  assert.ok(ui.customForm({ name: 'x', transport: 'http', url: 'https://u:p@remote.test', rows: [] }).error);
  assert.ok(ui.customForm({ name: 'x', transport: 'http', url: 'https://remote.test/mcp', rows: [{ key: 'X-Key', value: 'v' }] }).value);
});
