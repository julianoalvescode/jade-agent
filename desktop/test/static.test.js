'use strict';
// Static checks on the app sources: hardening flags, CSP, no innerHTML, no remote content, clean encoding.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MAIN = read('src/main.js');
const PRELOAD = read('src/preload.js');
const HTML = read('renderer/index.html');
const APP = read('renderer/app.js');
const SHELL = read('renderer/features/shell.js');
const MD = read('renderer/markdown.js');
const CHAT = read('renderer/features/chat.js');
const PANEL = read('renderer/features/panel.js');
const PKG = JSON.parse(read('package.json'));

test('BrowserWindow is hardened', () => {
  for (const flag of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webSecurity: true', 'webviewTag: false', 'allowRunningInsecureContent: false']) {
    assert.ok(MAIN.includes(flag), flag);
  }
  assert.ok(!/enableRemoteModule|@electron\/remote|require\(['"]remote['"]\)/.test(MAIN));
  assert.ok(MAIN.includes('setWindowOpenHandler'));
  assert.ok(MAIN.includes("'will-navigate'"));
  assert.ok(MAIN.includes('setPermissionRequestHandler'));
  assert.ok(MAIN.includes('onBeforeRequest'));
});

test('every IPC handler checks the sender and validates the payload', () => {
  assert.ok(MAIN.includes('event.sender !== win.webContents'));
  const handlers = [...MAIN.matchAll(/handle\('jade:(\w+)'/g)].map((m) => m[1]);
  const exposed = [...PRELOAD.matchAll(/'(\w+)'/g)].map((m) => m[1]).filter((n) => handlers.includes(n));
  assert.deepEqual(new Set(exposed), new Set(handlers));
  assert.ok(!/ipcMain\.on\(/.test(MAIN), 'only invoke/handle is used');
});

test('preload exposes a frozen, fixed API and no Node', () => {
  assert.ok(PRELOAD.includes("exposeInMainWorld('jade', Object.freeze(api))"));
  assert.ok(!/require\(['"](fs|child_process|path|os)['"]\)/.test(PRELOAD));
});

test('CSP is strict and nothing loads from the network', () => {
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(HTML)[1];
  for (const d of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'"]) assert.ok(csp.includes(d), d);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
  assert.ok(!/https?:\/\//.test(HTML.replace(/<meta[^>]+>/g, '')), 'no remote URLs in the page');
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(HTML + read('renderer/styles.css')));
  assert.ok(!/<script>/.test(HTML), 'no inline scripts');
});

test('the renderer never uses innerHTML or eval', () => {
  for (const [name, src] of [['app.js', APP], ['markdown.js', MD], ['features/chat.js', CHAT], ['features/shell.js', SHELL], ['features/panel.js', PANEL], ['features/pages.js', read('renderer/features/pages.js')], ['features/thinking.js', read('renderer/features/thinking.js')], ['features/agents.js', read('renderer/features/agents.js')], ['features/auto.js', read('renderer/features/auto.js')], ['features/review.js', read('renderer/features/review.js')], ['features/control.js', read('renderer/features/control.js')], ['features/verify.js', read('renderer/features/verify.js')], ['features/connect.js', read('renderer/features/connect.js')], ['features/mcp.js', read('renderer/features/mcp.js')], ['halftone.js', read('renderer/halftone.js')], ['features/gateway.js', read('renderer/features/gateway.js')]]) {
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), name);
  }
});

test('sources are clean UTF-8 without BOM or mojibake', () => {
  const files = ['src/main.js', 'src/preload.js', 'renderer/index.html', 'renderer/app.js', 'renderer/styles.css', 'renderer/markdown.js', 'renderer/features/chat.js', 'renderer/features/chat.css', 'renderer/features/shell.js', 'renderer/features/shell.css', 'renderer/features/panel.js', 'renderer/features/panel.css', 'renderer/features/pages.js', 'renderer/features/pages.css', 'renderer/features/thinking.js', 'renderer/features/thinking.css', 'renderer/features/agents.js', 'renderer/features/agents.css', 'renderer/features/review.js', 'renderer/features/review.css', 'renderer/halftone.js', 'scripts/prepare-assets.js', 'scripts/make-icons.js', 'scripts/smoke.js', 'renderer/features/auto.js', 'renderer/features/auto.css', 'src/lib/schedules.js', 'src/lib/scheduler.js', 'src/lib/mcp.js', 'src/lib/mcpstore.js', 'src/lib/mcpapply.js', 'renderer/features/mcp.js', 'renderer/features/mcp.css', 'renderer/features/gateway.js', 'renderer/features/gateway.css', 'src/gateway.js', 'src/gateway-tour.js', 'src/lib/gatewaystore.js', 'src/lib/gatewayproc.js', 'src/lib/gatewayvalidate.js'];
  for (const f of files) {
    const t = read(f);
    assert.ok(!t.startsWith('\ufeff'), f + ' has a BOM');
    assert.ok(!/Ã|â€|Â·|ðŸ/.test(t), f + ' has mojibake');
  }
});

test('auto-update and publishing are off', () => {
  assert.equal(PKG.build.publish, null);
  assert.ok(!/autoUpdater|electron-updater/.test(MAIN));
  // the Database page ships three pure JavaScript drivers (SQLite uses node:sqlite); nothing else may be a runtime dependency
  assert.deepEqual(Object.keys(PKG.dependencies || {}).sort(), ['mysql2', 'pg', 'tedious']);
  for (const v of Object.values(PKG.dependencies)) assert.match(v, /^\d+\.\d+\.\d+$/, 'driver versions are pinned');
  for (const v of Object.values(PKG.devDependencies)) assert.match(v, /^\d+\.\d+\.\d+$/, 'versions are pinned');
});

test('installer is per-user and the version matches the repo', () => {
  assert.equal(PKG.build.nsis.perMachine, false);
  assert.equal(PKG.build.nsis.allowElevation, false);
  assert.equal(PKG.build.appId, 'dev.jade.desktop');
  assert.equal(PKG.version, fs.readFileSync(path.join(ROOT, '..', 'VERSION'), 'utf8').trim());
});
