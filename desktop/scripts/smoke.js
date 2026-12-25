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
// A tiny git project with a few edits, so the side panel's Changes tab has something to show.
try {
  const git = (...a) => require('node:child_process').execFileSync('git', ['-c', 'user.name=jade', '-c', 'user.email=jade@example.invalid', ...a], { cwd: project, stdio: 'ignore' });
  fs.mkdirSync(path.join(project, 'src'));
  fs.writeFileSync(path.join(project, 'README.md'), '# Demo\nOne line.\n');
  fs.writeFileSync(path.join(project, 'src', 'app.js'), 'const a = 1;\nconst b = 2;\n');
  git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(project, 'src', 'app.js'), 'const a = 1;\nconst b = 3;\nconst c = 4;\n');
  fs.writeFileSync(path.join(project, 'notes.txt'), 'new file\n');
} catch { /* git is optional: the tour then shows the empty state */ }
const FAKE = path.join(REPO, 'tests', 'fake_backend.py');
fs.writeFileSync(path.join(cfg, 'config.json'), JSON.stringify({ backends: { claude: { path: FAKE }, codex: { path: FAKE }, kiro: { path: FAKE } } }));

const env = { ...process.env, JADE_CONFIG_DIR: cfg, FAKE_KIND: 'codex', FAKE_LOG: path.join(tmp, 'fake.log'), FAKE_LOGGED: '1', FAKE_MODE: 'ok' };
delete env.ELECTRON_RUN_AS_NODE;
const args = ['.', `--capture-dir=${shots}`, '--tour', `--tour-root=${project}`, '--tour-backend=codex', '--tour-quit', `--user-data-dir=${path.join(tmp, 'ud')}`];
const child = spawn(electron, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
child.stderr.on('data', (d) => { out += d; if (/\[tour\] failed/.test(String(d))) process.stdout.write(d); });
const timer = setTimeout(() => { console.error('smoke: timeout'); child.kill(); }, 900000); // the tour covers every page now (~95 screenshots)
child.on('exit', (code) => {
  clearTimeout(timer);
  const want = ['0-empty', '1-uplinks', '3-chat-answer', 'chat-0-thinking', 'chat-1-tools-queue', 'chat-2-diff-approval', 'chat-3-options', '5-settings', '6-yolo-confirm', 'panel-team', 'panel-changes', 'panel-diff', 'panel-context', 'panel-files', 'agents-switch', 'agents-running', 'agents-done', 'review-comments', 'review-agent-merge', 'review-board', 'control-rewind', 'control-steer', 'control-side', 'markdown-table', 'verify-preview', 'verify-terminal', 'connect-page', 'connect-azure', 'connect-pr', 'connect-create', 'auto-compare', 'auto-compare-dialog', 'auto-schedules', 'auto-schedules-form', 'auto-review', 'auto-review-setting', 'mcpui-catalog', 'mcpui-configure', 'mcpui-apply', 'reports-page', 'reports-pdf', 'thinkart-thinking', 'thinkart-answer', 'navicons-sidebar', 'navicons-collapsed', 'connections-all', 'connections-jira', 'recall-search', 'recall-summary', 'learn-candidates', 'learn-you', 'learn-memory-nudge', 'gateway-page', 'gateway-pairing', 'gateway-slack', 'gateway-teams', 'models-picker', 'models-subagents', 'runtime-backends', 'runtime-export', 'editor-files', 'editor-diff', 'editor-search', 'sessions-switch', 'sessions-continue', 'work-workspaces', 'work-split', 'work-jump', 'work-projects-rail', 'rail-orca', 'agents-uplinks-more', 'agents-usage', 'usage-bar', 'usage-popover', 'usage-accounts', 'studio-design', 'studio-pdf', 'studio-themes', 'studio-plugins', 'polish-chat', 'polish-wide', 'devices-android', 'devices-computer-use', 'remote-hosts', 'remote-pairing', 'remote-companion', 'remote-bots', 'claude-projectsettings', 'claude-artifact', 'claude-branches', 'claude-quickentry', 'claude-sessions', 'claude-shortcuts', 'avatar-empty', 'avatar-thinking', 'avatar-old-session', 'rail-workspace-folder', 'cli-help', 'cli-tab', 'env-page', 'env-detail-logs', 'env-templates', 'env-detail-settings', 'env-images', 'env-setup', 'db-connections', 'db-explorer', 'db-query-results', 'db-edit-pending', 'db-destructive-confirm', 'pacing-bar', 'pacing-popover', 'pacing-alert', 'nano-bots', 'nano-tasks', 'nano-run', 'nano-edit', 'control-db', 'control-editor', 'control-approval', 'control-cards', 'control-stop', 'themes-picker', 'themes-dracula', 'themes-nord', 'themes-solarized-light', 'themes-catppuccin-latte', 'select-branch-open', 'select-branch-filter', 'select-no-matches', 'select-settings', 'select-light-theme', 'select-dracula'];
  for (const s of ['880x600', '1024x700', '1280x800', '1440x900', '1920x1080']) for (const p of ['chat', 'code', 'board', 'settings', 'gateway']) want.push('resp-' + s + '-' + p); // responsive audit shots (src/resp-tour.js)
  // SMOKE_KEEP=<folder> keeps a copy of the screenshots for review.
  if (process.env.SMOKE_KEEP && fs.existsSync(shots)) fs.cpSync(shots, process.env.SMOKE_KEEP, { recursive: true });
  const have = fs.existsSync(shots) ? fs.readdirSync(shots).map((f) => f.replace(/\.png$/, '')) : [];
  const missing = want.filter((w) => !have.includes(w));
  const log = fs.existsSync(env.FAKE_LOG) ? fs.readFileSync(env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const ok = code === 0 && !missing.length && log.length >= 1 && log[0].argv.includes('read-only') && !out.includes('[tour] failed');
  console.log(ok ? `smoke: PASS (${have.length} screenshots, ${log.length} backend runs, plan mode = read-only)` : `smoke: FAIL code=${code} missing=${missing.join(',')} runs=${log.length}`);
  if (!ok) console.log(out.split('\n').filter((l) => /failed|Error/.test(l)).slice(-5).join('\n'));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  process.exit(ok ? 0 : 1);
});
