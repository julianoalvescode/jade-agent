'use strict';
// Launches the real Electron app against the fake Codex from ../tests, drives the UI with the tour, and checks that
// the answer arrived. No network and no login. Usage: npm run smoke
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const electron = require('electron');

const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-smoke-'));
const cfg = path.join(tmp, 'cfg');
const shots = path.join(tmp, 'shots');
const project = path.join(tmp, 'project');
fs.mkdirSync(cfg); fs.mkdirSync(project);
const FAKE = path.join(REPO, 'tests', 'fake_backend.py');
fs.writeFileSync(path.join(cfg, 'config.json'), JSON.stringify({ backends: { claude: { path: FAKE }, codex: { path: FAKE }, kiro: { path: FAKE } } }));

const env = { ...process.env, JADE_CONFIG_DIR: cfg, FAKE_KIND: 'codex', FAKE_LOG: path.join(tmp, 'fake.log'), FAKE_LOGGED: '1', FAKE_MODE: 'ok' };
delete env.ELECTRON_RUN_AS_NODE;
const args = ['.', `--capture-dir=${shots}`, '--tour', `--tour-root=${project}`, '--tour-backend=codex', '--tour-quit', `--user-data-dir=${path.join(tmp, 'ud')}`];
const child = spawn(electron, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
child.stderr.on('data', (d) => { out += d; });
const timer = setTimeout(() => { console.error('smoke: timeout'); child.kill(); }, 180000);
child.on('exit', (code) => {
  clearTimeout(timer);
  const want = ['0-empty', '1-uplinks', '3-chat-answer', 'chat-1-tools-queue', 'chat-2-diff-approval', 'chat-3-options', '5-settings', '6-yolo-confirm'];
  // SMOKE_KEEP=<folder> keeps a copy of the screenshots for review.
  if (process.env.SMOKE_KEEP && fs.existsSync(shots)) fs.cpSync(shots, process.env.SMOKE_KEEP, { recursive: true });
  const have = fs.existsSync(shots) ? fs.readdirSync(shots).map((f) => f.replace(/\.png$/, '')) : [];
  const missing = want.filter((w) => !have.includes(w));
  const log = fs.existsSync(env.FAKE_LOG) ? fs.readFileSync(env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const ok = code === 0 && !missing.length && log.length >= 1 && log[0].argv.includes('read-only') && !out.includes('[tour] failed');
  console.log(ok ? `smoke: PASS (${have.length} screenshots, ${log.length} backend runs, plan mode = read-only)` : `smoke: FAIL code=${code} missing=${missing.join(',')} runs=${log.length}`);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  process.exit(ok ? 0 : 1);
});
