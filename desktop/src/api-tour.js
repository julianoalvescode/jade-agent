'use strict';
// Evidence only (--capture-dir and --tour): the API client against the mock server that scripts/smoke.js starts on 127.0.0.1
// (its address is in JADE_SMOKE_API). The real page, the real IPC and the real sender are used: the OpenAPI file in the tour project is
// imported, a request is sent to the mock server and the answer is read back. Shots: api-endpoints, api-request, api-response, api-environments.

// The back-end part of the tour project: a pom, a controller and an OpenAPI file whose server is the mock server.
function writeBackend(root, apiBase) {
  const fs = require('node:fs');
  const path = require('node:path');
  const be = path.join(root, 'backend');
  fs.mkdirSync(path.join(be, 'src'), { recursive: true });
  fs.writeFileSync(path.join(be, 'pom.xml'), '<project><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>\n');
  fs.writeFileSync(path.join(be, 'src', 'PetController.java'), '@RestController\n@RequestMapping("/v1/pets")\npublic class PetController {\n  @GetMapping Object list() { return null; }\n  @GetMapping("/{id}") Object one() { return null; }\n  @PostMapping Object add() { return null; }\n}\n');
  fs.writeFileSync(path.join(be, 'openapi.yaml'), ['openapi: 3.0.3', 'info:', '  title: Pet store', '  version: "1"', 'servers:', `  - url: ${apiBase}/v1`, 'security:', '  - bearerAuth: []', 'paths:', '  /pets:', '    get:', '      tags: [pets]', '      summary: List pets', '      parameters:', '        - name: limit', '          in: query', '          schema: { type: integer, example: 10 }', '    post:', '      tags: [pets]', '      summary: Add a pet', '      requestBody:', '        content:', '          application/json:', '            schema:', '              type: object', '              properties:', '                name: { type: string, example: Rex }', '                species: { type: string, example: dog }', '                tags: { type: array, items: { type: string } }', '  /pets/{id}:', '    get:', '      tags: [pets]', '      summary: Get a pet', '      parameters:', '        - name: id', '          in: path', '          required: true', '          schema: { type: integer, example: 1 }', 'components:', '  securitySchemes:', '    bearerAuth: { type: http, scheme: bearer }', ''].join('\n'));
}

async function tourApi({ js, until, shot, record, root }) {
  const fail = (m) => (record || console.error)('api: ' + m);
  const base = process.env.JADE_SMOKE_API;
  if (!base) { fail('JADE_SMOKE_API is not set (run the tour through scripts/smoke.js)'); return; }
  const click = (text, sel = '.api-item') => js(`(() => { const b = Array.from(document.querySelectorAll('${sel}')).find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`);
  try {
    writeBackend(root, base);
    // earlier tour steps can leave the side panel, the jump palette and a toast open: clear them so the shots show only this page
    await js(`(() => {
      const esc = () => ({ key: 'Escape', bubbles: true });
      [document.activeElement, document].forEach((t) => t && t.dispatchEvent(new KeyboardEvent('keydown', esc())));
      const p = document.getElementById('panel');
      if (p && p.getBoundingClientRect().width > 40) document.getElementById('panel-toggle').click();
      document.querySelectorAll('dialog[open]').forEach((d) => d.close());
      const t = document.getElementById('toast'); if (t) t.classList.remove('show');
    })()`);
    await js("window.jadeApp.openPage('api')");
    if (!(await until("!!document.querySelector('.api-grid')", 8000))) { fail('the page did not draw'); return; }
    // seed: two environments (the token is a secret when the OS keychain is available) and the OpenAPI file of the tour project
    const seeded = await js(`(async () => {
      const w = window.jade;
      await w.apiDetect(); // the files were just written: refresh the cached detection
      const enc = (await w.apiState()).value.encryption;
      const a = await w.apiEnvSave({ env: { name: 'local', vars: [{ key: 'baseUrl', value: ${JSON.stringify(base + '/v1')}, secret: false }, { key: 'token', value: 'demo-token-1234', secret: enc }] } });
      if (!a.ok) return 'env: ' + a.error;
      const b = await w.apiEnvSave({ env: { name: 'uat', vars: [{ key: 'baseUrl', value: 'https://uat.example.test/v1', secret: false }, { key: 'token', value: '', secret: enc }] } });
      if (!b.ok) return 'env2: ' + b.error;
      const act = await w.apiEnvActive({ id: a.value.envId });
      if (!act.ok) return 'active: ' + act.error;
      const i = await w.apiImport({ kind: 'project', path: 'backend/openapi.yaml' });
      if (!i.ok) return 'import: ' + i.error;
      const s = await w.apiScan();
      return s.ok ? (enc ? 'ok' : 'ok-plain') : 'scan: ' + s.error;
    })()`);
    if (!String(seeded).startsWith('ok')) { fail('seed failed: ' + seeded); return; }
    await js('window.jadeApp.api.load().then(() => window.jadeApp.api.paint())');
    if (!(await until("document.querySelectorAll('.api-item').length >= 3 && document.querySelectorAll('.api-group').length >= 1", 8000))) { fail('the endpoint list did not draw'); return; }
    if (!(await click('List pets'))) { fail('no List pets endpoint'); return; }
    await js("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); }); window.scrollTo(0, 0); document.scrollingElement.scrollTop = 0");
    await shot('api-endpoints');
    // a request with a JSON body
    if (!(await click('Add a pet'))) { fail('no Add a pet endpoint'); return; }
    await js("Array.from(document.querySelectorAll('.api-tab')).find((t) => t.textContent.startsWith('Body')).click()");
    if (!(await until("!!document.querySelector('.api-jstatus.is-ok')", 4000))) fail('the sample body is not valid JSON');
    await shot('api-request');
    // send a GET with the bearer token taken from the environment, read the answer
    if (!(await click('List pets'))) { fail('no List pets endpoint (2)'); return; }
    await js("(() => { const s = window.jadeApp.api.state; s.authValue = '{{token}}'; s.req.query.forEach((q) => { q.enabled = true; if (!q.value) q.value = '10'; }); })()");
    await js('window.jadeApp.api.send()');
    if (!(await until("!!document.querySelector('.api-st')", 10000))) { fail('no answer came back: ' + (await js("(document.querySelector('.api-fail') || {}).textContent || ''"))); return; }
    const status = await js("document.querySelector('.api-st').textContent");
    if (!/^200/.test(status)) fail('the mock server answered ' + status);
    if (!(await until("document.querySelectorAll('.api-jn').length >= 6", 4000))) fail('the JSON tree did not draw');
    await shot('api-response');
    // the history now holds the request, without the token
    const hist = await js('JSON.stringify(window.jadeApp.api.state.st.history)');
    if (hist.includes('demo-token-1234')) fail('the token reached the history');
    // environments
    await js('window.jadeApp.api.envDialog()');
    if (!(await until("!!document.querySelector('dialog.api-dialog[open]')", 4000))) { fail('the environments dialog did not open'); return; }
    await shot('api-environments');
  } catch (e) { fail(e && e.message); } finally {
    await js("document.querySelectorAll('dialog.api-dialog').forEach((d) => d.close()); window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourApi };
