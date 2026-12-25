'use strict';
// API client, main-process side: the importers (OpenAPI, Postman, cURL), variables, redaction, the sender (timeout, cancel, size cap,
// redirects) against a local server, the route scan, the IPC validators and the handlers with a fake encrypted store.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { parseYaml } = require('../src/lib/apiyaml');
const f = require('../src/lib/apiformat');
const sender = require('../src/lib/apisend');
const scanner = require('../src/lib/apiscan');
const av = require('../src/lib/apivalidate');
const v = require('../src/lib/validate');
const { createStore, forHistory } = require('../src/lib/apistore');
const { register } = require('../src/api');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jade-api-test-'));

const SPEC_YAML = `openapi: 3.0.3
info:
  title: Pet store
  version: "1"
servers:
  - url: https://api.example.test/v1
security:
  - bearerAuth: []
paths:
  /pets:
    get:
      tags: [pets]
      summary: List pets
      parameters:
        - name: limit
          in: query
          required: true
          schema: { type: integer, example: 10 }
        - $ref: '#/components/parameters/Trace'
    post:
      tags:
        - pets
      summary: Add a pet
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Pet'
  /pets/{id}:
    parameters:
      - name: id
        in: path
        required: true
        schema: { type: string }
    delete:
      tags: [pets]
      summary: Remove a pet
components:
  parameters:
    Trace:
      name: X-Trace
      in: header
      schema: { type: string }
  schemas:
    Pet:
      type: object
      properties:
        name: { type: string, example: Rex }
        tags:
          type: array
          items: { type: string }
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
`;

test('the YAML reader handles maps, lists, flow values, quotes, comments and text blocks', () => {
  const d = parseYaml('a: 1 # note\nb:\n  - x\n  - y: "q: z"\n    n: true\nc: [1, two, "3"]\nd: { k: v }\ne: |\n  line1\n  line2\nf: \'it\'\'s\'\n');
  assert.deepEqual(d, { a: 1, b: ['x', { y: 'q: z', n: true }], c: [1, 'two', '3'], d: { k: 'v' }, e: 'line1\nline2', f: "it's" });
  assert.deepEqual(parseYaml('k:\n- a\n- b\n'), { k: ['a', 'b'] });
  assert.equal(Object.keys(parseYaml('__proto__: 1\nok: 2')).join(), 'ok');
});

test('OpenAPI in YAML: endpoints grouped by tag, parameters, a body sample from $ref and auth from the security scheme', () => {
  const r = f.importText(SPEC_YAML, 'spec.yaml');
  assert.equal(r.kind, 'openapi');
  assert.equal(r.title, 'Pet store');
  assert.equal(r.baseUrl, 'https://api.example.test/v1');
  assert.deepEqual(r.endpoints.map((e) => `${e.method} ${e.url}`), ['GET {{baseUrl}}/pets', 'POST {{baseUrl}}/pets', 'DELETE {{baseUrl}}/pets/{id}']);
  const list = r.endpoints[0];
  assert.equal(list.group, 'pets');
  assert.deepEqual(list.query, [{ key: 'limit', value: '10', enabled: true }]);
  assert.equal(list.headers[0].key, 'X-Trace');
  assert.equal(list.auth.type, 'bearer');
  assert.deepEqual(JSON.parse(r.endpoints[1].body.text), { name: 'Rex', tags: ['string'] });
  assert.equal(r.endpoints[1].body.type, 'json');
  assert.equal(r.endpoints[2].pathParams[0].key, 'id');
});

test('OpenAPI in JSON and Swagger 2 give the same shapes; a non-API file is refused', () => {
  const swagger = { swagger: '2.0', info: { title: 'Old' }, host: 'old.test', basePath: '/api', schemes: ['http'], paths: { '/a': { post: { parameters: [{ in: 'body', name: 'b', schema: { type: 'object', properties: { n: { type: 'integer' } } } }] } } } };
  const r = f.importText(JSON.stringify(swagger), 'x');
  assert.equal(r.baseUrl, 'http://old.test/api');
  assert.deepEqual(JSON.parse(r.endpoints[0].body.text), { n: 0 });
  assert.throws(() => f.importText('{"hello": 1}'), /could not tell/);
  assert.throws(() => f.importText(''), /empty/);
  assert.throws(() => f.importOpenAPI({ openapi: '3.0.0', paths: {} }), /no operations/);
});

test('Postman v2.1: folders become collections, variables and auth references are kept, literal secrets are not', () => {
  const doc = { info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, variable: [{ key: 'baseUrl', value: 'http://localhost:3000' }],
    item: [{ name: 'Orders', item: [
      { name: 'List', request: { method: 'GET', url: { raw: '{{baseUrl}}/orders?page=1', query: [{ key: 'page', value: '1' }] }, header: [{ key: 'X-A', value: '1', disabled: true }], auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] } } },
      { name: 'Add', request: { method: 'POST', url: '{{baseUrl}}/orders/:id', body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } }, auth: { type: 'bearer', bearer: [{ key: 'token', value: 'literal-secret-value' }] } } }] }] };
  const r = f.importText(JSON.stringify(doc));
  assert.equal(r.saved.length, 2);
  assert.equal(r.saved[0].collection, 'Shop / Orders');
  assert.deepEqual(r.saved[0].headers[0], { key: 'X-A', value: '1', enabled: false });
  assert.equal(r.saved[0].auth.value, '{{token}}');
  assert.equal(r.saved[1].auth.value, '');
  assert.equal(r.saved[1].url, '{{baseUrl}}/orders/{id}');
  assert.equal(r.saved[1].body.type, 'json');
  assert.deepEqual(r.variables, [{ key: 'baseUrl', value: 'http://localhost:3000', secret: false }]);
  assert.ok(!JSON.stringify(r).includes('literal-secret-value'));
  const back = f.toPostman('Out', r.saved);
  assert.equal(back.info.schema, 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
  assert.equal(back.item.length, 2);
});

test('cURL: method, headers, JSON body, query, bearer and basic credentials are split out of the request', () => {
  const c = f.parseCurl(`curl -X POST 'https://api.test/items?limit=5&q=a%20b' \\\n  -H 'Content-Type: application/json' -H "Authorization: Bearer abc.def.ghi-123456" -d '{"n":1}'`);
  assert.equal(c.request.method, 'POST');
  assert.equal(c.request.url, 'https://api.test/items');
  assert.deepEqual(c.request.query, [{ key: 'limit', value: '5', enabled: true }, { key: 'q', value: 'a b', enabled: true }]);
  assert.equal(c.request.auth.type, 'bearer');
  assert.equal(c.authValue, 'abc.def.ghi-123456');
  assert.ok(!JSON.stringify(c.request).includes('abc.def'), 'the token is returned apart from the request');
  assert.equal(c.request.body.type, 'json');
  assert.equal(c.request.body.text, '{\n  "n": 1\n}');
  const b = f.parseCurl('curl -u alice:s3cret https://x.test/me');
  assert.deepEqual([b.request.auth.type, b.request.auth.username, b.authValue, b.request.method], ['basic', 'alice', 's3cret', 'GET']);
  const form = f.parseCurl('curl -d "a=1&b=two" https://x.test/f');
  assert.deepEqual([form.request.method, form.request.body.type, form.request.body.form.length], ['POST', 'form', 2]);
  assert.throws(() => f.parseCurl('wget https://x'), /not a cURL/);
  assert.throws(() => f.parseCurl("curl 'https://x"), /unclosed/);
});

test('cURL export keeps secrets out: placeholders for auth and credential headers, plain variables filled in', () => {
  const req = f.normRequest({ method: 'POST', url: '{{baseUrl}}/a/{id}', pathParams: [{ key: 'id', value: '7' }], query: [{ key: 'q', value: "o'k" }], headers: [{ key: 'X-Api-Key', value: 'topsecretvalue' }, { key: 'X-Id', value: '{{rid}}' }],
    auth: { type: 'bearer', secret: true }, body: { type: 'json', text: '{"a":1}' } });
  const out = f.toCurl(req, { baseUrl: 'http://localhost:8080', rid: '42' });
  assert.ok(out.startsWith("curl -X POST 'http://localhost:8080/a/7?q=o'\\''k'"), out);
  assert.ok(out.includes("'X-Api-Key: <value>'") && out.includes("'X-Id: 42'") && out.includes("'Authorization: Bearer <token>'"));
  assert.ok(!out.includes('topsecretvalue'));
  assert.ok(out.includes("--data-raw '{\"a\":1}'"));
  const round = f.parseCurl(out);
  assert.equal(round.request.method, 'POST');
});

test('variables: substitution, missing names, path parameters and the query string', () => {
  assert.deepEqual(f.substitute('{{a}}/{{ b }}/{{c}}', { a: '1', b: '2' }), { text: '1/2/{{c}}', missing: ['c'] });
  assert.deepEqual(f.varsIn('{{x}} {{y}} {{x}}'), ['x', 'y']);
  const r = f.normRequest({ url: '{{base}}/u/{id}#top', pathParams: [{ key: 'id', value: 'a b/c' }], query: [{ key: 'k', value: '{{v}}' }, { key: 'off', value: '1', enabled: false }] });
  const b = f.buildUrl(r, { base: 'http://h', v: 'x&y' });
  assert.equal(b.url, 'http://h/u/a%20b%2Fc?k=x%26y#top');
  assert.deepEqual([b.missing, b.unfilled], [[], []]);
  assert.deepEqual(f.buildUrl(f.normRequest({ url: 'http://h/{id}/{{n}}' }), {}).unfilled, ['id']);
});

test('redaction: known secret values, credential headers and token patterns are hidden before text leaves the client', () => {
  const secret = 'sup3r-secret-value-9999';
  const text = f.askText({ mode: 'ask', request: { method: 'GET' }, resolved: { url: `http://h/x?token=${secret}`, headers: [['Authorization', `Bearer ${secret}`], ['X-Api-Key', 'k'], ['Accept', 'application/json']], body: `{"password":"${secret}"}` },
    response: { status: 200, statusText: 'OK', ms: 5, size: 20, headers: [['Set-Cookie', 'sid=abc'], ['Content-Type', 'application/json']], body: `{"echo":"${secret}","jwt":"sk-abcdefghijklmnopqrstuvwxyz"}` }, secretValues: [secret] });
  assert.ok(!text.includes(secret) && !text.includes('sid=abc') && !text.includes('sk-abcdef'), text);
  assert.ok(text.includes('Authorization: [REDACTED]') && text.includes('Set-Cookie: [REDACTED]') && text.includes('Accept: application/json'));
  assert.ok(f.askText({ mode: 'test', request: { method: 'GET' }, resolved: { url: 'http://h', headers: [], body: '' }, testHint: 'pytest' }).includes('(pytest)'));
  const h = forHistory(f.normRequest({ headers: [{ key: 'Authorization', value: 'Bearer zzzzzzzzzzzz' }, { key: 'X-Token', value: '{{t}}' }, { key: 'cookie', value: '{{c}}' }] }));
  assert.deepEqual(h.headers.map((x) => x.value), ['[REDACTED]', '{{t}}', '{{c}}']);
});

// -- the sender ---------------------------------------------------------------------------------------------------------------------
function server(handler) {
  return new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve({ s, base: `http://127.0.0.1:${s.address().port}` })); });
}
const prep = (o, vars = {}, auth = '') => sender.prepare(f.normRequest(o), vars, auth);

test('send: status, headers, JSON body, auth headers and a JSON body reach the server', async () => {
  let seen;
  const { s, base } = await server((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { seen = { m: req.method, u: req.url, h: req.headers, b }; res.writeHead(201, { 'content-type': 'application/json', 'x-n': '1' }); res.end('{"ok":true}'); }); });
  try {
    const spec = prep({ method: 'POST', url: '{{base}}/a/{id}', pathParams: [{ key: 'id', value: '5' }], query: [{ key: 'q', value: '1' }], headers: [{ key: 'X-T', value: 't' }], auth: { type: 'bearer' }, body: { type: 'json', text: '{"a":1}' } }, { base }, 'tok-123');
    const r = await sender.send(spec, {});
    assert.equal(r.status, 201);
    assert.equal(r.body, '{"ok":true}');
    assert.equal(r.size, 11);
    assert.ok(r.headers.some(([k, val]) => k === 'x-n' && val === '1'));
    assert.deepEqual([seen.m, seen.u, seen.h.authorization, seen.h['content-type'], seen.b], ['POST', '/a/5?q=1', 'Bearer tok-123', 'application/json', '{"a":1}']);
    const basic = await sender.send(prep({ url: base + '/x', auth: { type: 'basic', username: 'al' } }, {}, 'pw'), {});
    assert.equal(basic.status, 201);
    assert.equal(seen.h.authorization, 'Basic ' + Buffer.from('al:pw').toString('base64'));
    await sender.send(prep({ url: base + '/k', auth: { type: 'apikey', keyName: 'key', keyIn: 'query' } }, {}, 'v v'), {});
    assert.equal(seen.u, '/k?key=v%20v');
  } finally { s.close(); }
});

test('send: a timeout, a cancel and a connection error come back as an error, never a throw', async () => {
  const { s, base } = await server(() => { /* never answers */ });
  try {
    const t = await sender.send(prep({ url: base + '/slow' }), { timeoutMs: 1000 });
    assert.ok(t.timeout && /No answer/.test(t.error));
    const ctl = new AbortController();
    const p = sender.send(prep({ url: base + '/slow' }), { timeoutMs: 30000 }, ctl.signal);
    setTimeout(() => ctl.abort(), 50);
    const c = await p;
    assert.ok(c.cancelled && c.error === 'Cancelled.');
    assert.ok((await sender.send(prep({ url: base + '/x' }), {}, AbortSignal.abort())).cancelled);
  } finally { s.closeAllConnections(); s.close(); }
  const refused = await sender.send(prep({ url: base + '/x' }), { timeoutMs: 2000 });
  assert.match(refused.error, /refused/);
});

test('send: the answer is cut at the size limit and flagged; binary bodies are not shipped as text', async () => {
  const { s, base } = await server((req, res) => {
    if (req.url === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('x'.repeat(5000)); } else { res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.from([0, 1, 2, 3])); }
  });
  try {
    const r = await sender.send(prep({ url: base + '/big' }), { maxBytes: 1024 });
    assert.equal(r.status, 200);
    assert.ok(r.truncated);
    assert.equal(r.size, 1024);
    assert.equal(r.body.length, 1024);
    const bin = await sender.send(prep({ url: base + '/bin' }), {});
    assert.ok(bin.binary && bin.body === '' && bin.size === 4);
  } finally { s.close(); }
});

test('send: redirects are followed up to a limit, can be turned off, and credentials do not cross hosts', async () => {
  const hits = [];
  const { s: other, base: otherBase } = await server((req, res) => { hits.push({ auth: req.headers.authorization, u: req.url }); res.end('other'); });
  const { s, base } = await server((req, res) => {
    hits.push({ auth: req.headers.authorization, u: req.url });
    if (req.url === '/a') { res.writeHead(302, { location: '/b' }); res.end(); } else if (req.url === '/b') { res.writeHead(307, { location: otherBase + '/c' }); res.end(); } else if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); res.end(); } else res.end('here');
  });
  try {
    const spec = prep({ url: base + '/a', auth: { type: 'bearer' } }, {}, 'tok');
    const r = await sender.send(spec, {});
    assert.equal(r.body, 'other');
    assert.equal(r.redirects.length, 2);
    assert.deepEqual(hits.map((h) => h.auth), ['Bearer tok', 'Bearer tok', undefined]);
    const off = await sender.send(spec, { followRedirects: false });
    assert.equal(off.status, 302);
    assert.match((await sender.send(prep({ url: base + '/loop' }), {})).error, /Too many redirects/);
  } finally { s.close(); other.close(); }
});

test('prepare: undefined variables, unfilled path parameters, bad URLs and bad headers are explained and nothing is sent', () => {
  assert.throws(() => prep({ url: '{{base}}/x' }), /Define these variables first: base/);
  assert.throws(() => prep({ url: 'http://h/{id}' }), /path parameter: id/);
  assert.throws(() => prep({ url: 'not a url' }), /not valid/);
  assert.throws(() => prep({ url: 'ftp://h/x' }), /Only http/);
  assert.throws(() => prep({ url: 'http://h/x', headers: [{ key: 'X', value: 'a\r\nB: c' }] }), /not valid/);
  assert.throws(() => prep({ url: 'http://h/x', auth: { type: 'bearer', value: '{{tok}}' } }), /tok/);
  assert.equal(prep({ url: 'http://h/x', auth: { type: 'bearer', value: '{{tok}}' } }, { tok: 'T' }).headers.find(([k]) => k === 'Authorization')[1], 'Bearer T');
  assert.deepEqual(sender.options({ timeoutMs: 1, maxBytes: 1e12, verifyTls: undefined }), { timeoutMs: 1000, maxBytes: 50 * 1024 * 1024, followRedirects: true, verifyTls: true });
});

// -- scan ---------------------------------------------------------------------------------------------------------------------------
test('detect and scan: Spring, Nest, Express, FastAPI, ASP.NET and Go routes, plus an OpenAPI file, in a throwaway project', () => {
  const d = tmp();
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), text); };
  try {
    assert.equal(scanner.detect(d).backend, false);
    w('pom.xml', '<dependency>spring-boot-starter-web</dependency><dependency>spring-boot-starter-test</dependency>');
    w('src/main/java/PetController.java', '@RestController\n@RequestMapping("/pets")\npublic class PetController {\n  @GetMapping("/{id}") X a() {}\n  @PostMapping X b() {}\n  @RequestMapping(value = "/old", method = RequestMethod.PUT) X c() {}\n}');
    w('api/users.controller.ts', "@Controller('users')\nexport class UsersController {\n  @Get(':id') one() {}\n  @Delete() del() {}\n}");
    w('server.js', "const app = require('express')();\napp.get('/health', h);\nrouter.post('/orders/:id/pay', h);\naxios.get('/not-a-route');");
    w('app/main.py', "router = APIRouter(prefix='/v1')\n@router.get('/items/{item_id}')\ndef a(): pass\n@app.route('/x', methods=['POST', 'PUT'])\ndef b(): pass");
    w('Controllers/OrderController.cs', '[Route("api/[controller]")]\npublic class OrderController {\n [HttpGet("{id}")]\n public X A() {}\n [HttpPost]\n public X B() {} }');
    w('main.go', 'func main(){ http.HandleFunc("POST /go/items", h); r.GET("/go/ping", h) }');
    w('node_modules/x/index.js', "app.get('/skipped', h)");
    w('docs/openapi.yaml', 'openapi: 3.0.0\ninfo: {title: t}\npaths: {}\n');
    const det = scanner.detect(d);
    assert.equal(det.backend, true);
    assert.deepEqual(det.specs, ['docs/openapi.yaml']);
    assert.match(det.testHint, /Spring Boot Test/);
    const got = scanner.scan(d).endpoints.map((e) => `${e.method} ${e.url.replace('{{baseUrl}}', '')}`).sort();
    for (const want of ['GET /pets/{id}', 'POST /pets', 'PUT /pets/old', 'GET /users/{id}', 'DELETE /users', 'GET /health', 'POST /orders/{id}/pay', 'GET /v1/items/{item_id}', 'POST /x', 'PUT /x', 'GET /api/order/{id}', 'POST /api/order', 'POST /go/items', 'GET /go/ping']) assert.ok(got.includes(want), `${want} in ${got.join(' | ')}`);
    assert.ok(!got.some((g) => /skipped|not-a-route/.test(g)));
    const first = scanner.scan(d).endpoints.find((e) => e.url.endsWith('/pets/{id}'));
    assert.equal(first.group, 'PetController');
    assert.match(first.source, /PetController\.java:\d+/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// -- validators ---------------------------------------------------------------------------------------------------------------------
test('IPC validators accept the exact shapes and refuse the rest', () => {
  assert.deepEqual(av.apiImport({ kind: 'project', path: 'openapi.yaml' }), { kind: 'project', path: 'openapi.yaml' });
  bad(av.apiImport, { kind: 'url', url: 'file:///etc/passwd' });
  bad(av.apiImport, { kind: 'url', url: 'nope' });
  bad(av.apiImport, { kind: 'shell', text: 'x' });
  bad(av.apiImport, null);
  bad(av.apiSave, { request: 'x' });
  assert.equal(av.apiSave({ request: { method: 'nope', url: 'http://h', auth: { type: 'bearer', value: 'literal-not-a-ref' } } }).request.auth.value, '', 'a literal value never survives normalisation');
  assert.equal(av.apiSave({ request: { method: 'post' } }).request.method, 'POST');
  bad(av.apiDelete, { list: 'users', id: 'abcdef0123' });
  bad(av.apiDelete, { list: 'saved', id: '../etc' });
  assert.deepEqual(av.apiDelete({ list: 'history', all: true }), { list: 'history', all: true });
  bad(av.apiEnvSave, { env: { name: 'x', vars: [{ key: 'bad key', value: '1' }] } });
  bad(av.apiEnvSave, { env: { name: 'x', vars: [{ key: 'a', value: '1' }, { key: 'a', value: '2' }] } });
  bad(av.apiEnvSave, { env: { name: '', vars: [] } });
  assert.equal(av.apiEnvSave({ env: { id: 'abcdef0123', name: 'dev', vars: [{ key: 'token', secret: true, keep: true }] } }).env.vars[0].keep, true);
  bad(av.apiPrefs, { prefs: { timeoutMs: 5, maxMb: 5 } });
  bad(av.apiPrefs, { prefs: { timeoutMs: 5000, maxMb: 500 } });
  bad(av.apiSend, { request: {}, sendId: 'a b' });
  bad(av.apiSend, { sendId: 'abcd1234' });
  assert.equal(av.apiSend({ request: { url: 'http://h' }, sendId: 'abcd1234', envId: 'abcdef0123' }).envId, 'abcdef0123');
  bad(av.apiSend, { request: {}, sendId: 'abcd1234', envId: '../x' });
  bad(av.apiCancel, { sendId: '' });
  bad(av.apiAsk, { mode: 'rm', request: {} });
  assert.equal(av.apiAsk({ mode: 'ask', request: {}, response: { status: 200, body: 'x', headers: [['a', 'b'], 5] } }).response.headers.length, 1);
});

// -- handlers with a fake encrypted store -------------------------------------------------------------------------------------------
function harness() {
  const data = tmp(); const project = tmp();
  let settings = { lastRoot: project };
  const handlers = {};
  const fake = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('E' + Buffer.from(s).toString('hex')), decryptString: (b) => Buffer.from(b.toString().slice(1), 'hex').toString() };
  register({ handle: (n, fn) => { handlers[n] = fn; }, readSettings: () => settings, writeSettings: (p) => { settings = { ...settings, ...p }; }, safeStorage: fake, userData: () => data,
    dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) }, getWin: () => null });
  return { handlers, data, project, settings: () => settings, done: () => { fs.rmSync(data, { recursive: true, force: true }); fs.rmSync(project, { recursive: true, force: true }); } };
}
const call = (h, name, p) => h.handlers['jade:' + name](p);

test('handlers: secrets stay in the encrypted store, never in the project data file, history or returned state', async () => {
  const h = harness();
  const { s, base } = await server((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ auth: req.headers.authorization || '', key: req.headers['x-key'] || '' })); });
  try {
    let st = await call(h, 'apiEnvSave', { env: { name: 'local', vars: [{ key: 'baseUrl', value: base }, { key: 'apiKey', value: 'ENV-SECRET-111', secret: true }] } });
    const envId = st.envId;
    assert.equal(st.activeEnv, envId);
    assert.deepEqual(st.envs[0].vars.map((x) => [x.key, x.value, x.secret, x.set]), [['baseUrl', base, false, true], ['apiKey', '', true, true]]);
    st = await call(h, 'apiSave', { request: { name: 'Me', method: 'GET', url: '{{baseUrl}}/me', headers: [{ key: 'X-Key', value: '{{apiKey}}' }], auth: { type: 'bearer' } }, authValue: 'AUTH-SECRET-222' });
    const saved = st.saved[0];
    assert.equal(saved.auth.secret, true);
    assert.equal(saved.auth.value, '');
    const res = await call(h, 'apiSend', { request: saved, sendId: 'send-0001' });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { auth: 'Bearer AUTH-SECRET-222', key: 'ENV-SECRET-111' });
    assert.equal(res.history[0].status, 200);
    // nothing readable on disk: the data folder, the project folder and the returned state hold no secret value
    const files = fs.readdirSync(path.join(h.data, 'api')).map((n) => fs.readFileSync(path.join(h.data, 'api', n), 'utf8')).join('\n');
    assert.ok(!files.includes('AUTH-SECRET-222') && !files.includes('ENV-SECRET-111'));
    assert.deepEqual(fs.readdirSync(h.project), []);
    assert.ok(!JSON.stringify(await call(h, 'apiState')).includes('SECRET'));
    const stored = JSON.stringify(h.settings().apiSecrets);
    assert.ok(!stored.includes('AUTH-SECRET-222') && Object.values(Object.values(h.settings().apiSecrets)[0]).length === 2);
    // keep: an empty secret value with keep leaves the stored one; dropping the variable removes it
    st = await call(h, 'apiEnvSave', { env: { id: envId, name: 'local', vars: [{ key: 'baseUrl', value: base }, { key: 'apiKey', secret: true, keep: true }] } });
    assert.equal(JSON.parse((await call(h, 'apiSend', { request: saved, sendId: 'send-0002' })).body).key, 'ENV-SECRET-111');
    await call(h, 'apiEnvSave', { env: { id: envId, name: 'local', vars: [{ key: 'baseUrl', value: base }] } });
    assert.equal(Object.keys(Object.values(h.settings().apiSecrets)[0]).length, 1);
    // ask text hides the values it knows
    const ask = await call(h, 'apiAsk', { mode: 'ask', request: saved, response: { status: 200, body: JSON.stringify({ auth: 'Bearer AUTH-SECRET-222' }), headers: [] } });
    assert.ok(!ask.text.includes('AUTH-SECRET-222'), ask.text);
    // cURL export has placeholders
    const curl = await call(h, 'apiCurl', { request: saved });
    assert.ok(curl.curl.includes('Bearer <token>') && !curl.curl.includes('AUTH-SECRET'));
    // deleting the request drops its credential
    await call(h, 'apiDelete', { list: 'saved', id: saved.id });
    assert.deepEqual(h.settings().apiSecrets, {});
  } finally { s.close(); h.done(); }
});

test('handlers: a request with an undefined variable is not sent; cancel stops an open request; history is capped and clearable', async () => {
  const h = harness();
  const { s, base } = await server(() => { /* hangs */ });
  try {
    const miss = await call(h, 'apiSend', { request: { method: 'GET', url: '{{nope}}/x' }, sendId: 'send-0001' });
    assert.ok(miss.notSent && /nope/.test(miss.error));
    const p = call(h, 'apiSend', { request: { method: 'GET', url: base + '/hang' }, sendId: 'send-0002' });
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(await call(h, 'apiCancel', { sendId: 'send-0002' }), { cancelled: true });
    assert.equal((await p).cancelled, true);
    assert.deepEqual(await call(h, 'apiCancel', { sendId: 'send-0002' }), { cancelled: false });
    const st = await call(h, 'apiState');
    assert.equal(st.history.length, 1);
    assert.equal((await call(h, 'apiDelete', { list: 'history', all: true })).history.length, 0);
    await assert.rejects(() => call(h, 'apiExport'), /no saved requests/);
  } finally { s.closeAllConnections(); s.close(); h.done(); }
});

test('handlers: import fills endpoints and a baseUrl variable; cURL is returned to the page and not stored; project files stay inside the project', async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.project, 'openapi.yaml'), SPEC_YAML);
    let st = await call(h, 'apiImport', { kind: 'project', path: 'openapi.yaml' });
    assert.equal(st.imported.count, 3);
    assert.equal(st.endpoints.length, 3);
    assert.deepEqual(st.envs[0].vars.map((x) => [x.key, x.value]), [['baseUrl', 'https://api.example.test/v1']]);
    st = await call(h, 'apiImport', { kind: 'project', path: 'openapi.yaml' });
    assert.equal(st.endpoints.length, 3, 'importing the same file again replaces, not appends');
    await assert.rejects(() => call(h, 'apiImport', { kind: 'project', path: '../secret.txt' }), /inside the project/);
    const c = await call(h, 'apiImport', { kind: 'text', text: 'curl -H "Authorization: Bearer abcdefghijklmnop123" https://x.test/a' });
    assert.equal(c.imported.authValue, 'abcdefghijklmnop123');
    assert.equal(c.saved.length, 0);
    assert.ok(!JSON.stringify(c.endpoints).includes('abcdefghijklmnop123'));
    assert.deepEqual(await call(h, 'apiImport', { kind: 'file' }), { cancelled: true });
    const scanned = await call(h, 'apiScan');
    assert.equal(scanned.scanned.found, 0);
    assert.ok(createStore(h.data).file(h.project).endsWith('.json'));
  } finally { h.done(); }
});

test('handlers: with no project open the client says so', async () => {
  const h = harness();
  try {
    h.settings().lastRoot = '';
    await assert.rejects(() => call(h, 'apiState'), /Open a project/);
    assert.equal((await call(h, 'apiDetect')).backend, false);
  } finally { h.done(); }
});

test('wiring: every handler is exposed by the preload, the page is in the sidebar and the files load in order', () => {
  const R = path.resolve(__dirname, '..');
  const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');
  const names = [...read('src/api.js').matchAll(/handle\('jade:(\w+)'/g)].map((m) => m[1]);
  assert.equal(names.length, 15);
  for (const n of names) assert.ok(read('src/preload.js').includes(`'${n}'`), n);
  assert.ok(read('src/main.js').includes("require('./api').register("));
  const html = read('renderer/index.html');
  assert.match(html, /data-page="api"[^>]*aria-label="API client"/);
  for (const file of ['features/api.css', 'features/api-core.js', 'features/api.js']) assert.ok(html.includes(file), file);
  assert.ok(html.indexOf('api-core.js') < html.indexOf('features/api.js'));
});
