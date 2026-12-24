'use strict';
// Real Python engine + the fake backend CLI from ../tests. Skipped when Python 3.10+ is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Engine, findPython } = require('../src/lib/engine');

const REPO = path.resolve(__dirname, '..', '..');
const FAKE = path.join(REPO, 'tests', 'fake_backend.py');
const python = findPython(null);

function waitFor(engine, pred, ms = 30000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { engine.off('event', on); reject(new Error('timeout waiting for an event')); }, ms);
    const on = (e) => { if (pred(e)) { clearTimeout(t); engine.off('event', on); resolve(e); } };
    engine.on('event', on);
  });
}

test('engine round trip with a fake Codex', { skip: !python && 'Python 3.10+ not found' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-desktop-'));
  const cfg = path.join(tmp, 'cfg');
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'config.json'), JSON.stringify({ backends: { codex: { path: FAKE } } }));
  const project = path.join(tmp, 'proj');
  fs.mkdirSync(project);
  Object.assign(process.env, { JADE_CONFIG_DIR: cfg, FAKE_KIND: 'codex', FAKE_LOG: path.join(tmp, 'fake.log'), FAKE_LOGGED: '1', FAKE_MODE: 'ok', NO_COLOR: '1' });
  const engine = new Engine({ enginePath: path.join(REPO, 'cli'), python, cwd: tmp });
  try {
    await engine.start();
    const up = waitFor(engine, (e) => e.event === 'uplinks');
    await engine.request('uplinks', { root: project });
    const rows = (await up).uplinks;
    assert.deepEqual(rows.map((r) => r.name), ['claude', 'codex', 'kiro', 'gemini', 'api', 'opencode', 'copilot', 'aider', 'goose', 'amp', 'qwen', 'grok', 'custom']);

    await engine.request('start_session', { root: project, backend: 'codex', access: 'read', memory: false });
    const done = waitFor(engine, (e) => e.event === 'done');
    await engine.request('send', { text: 'Reply with exactly: JADE ONLINE' });
    const d = await done;
    assert.equal(d.status, 'done');
    assert.equal(d.text, 'JADE ONLINE');

    // an engine error comes back as a rejected promise, not as a renderer event
    await assert.rejects(engine.request('send', { text: '' }), /text/);
    await assert.rejects(engine.request('bogus'), /unknown request/);
  } finally {
    await engine.stop();
  }
  // the engine may still hold a file for a moment on Windows; temp cleanup is best effort
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left for the OS */ }
});

test('engine reports a clear error when Python cannot start the module', { skip: !python && 'Python 3.10+ not found' }, async () => {
  const engine = new Engine({ enginePath: path.join(os.tmpdir(), 'no-such-engine'), python, cwd: os.tmpdir() });
  await assert.rejects(engine.start(8000), /engine/i);
});
