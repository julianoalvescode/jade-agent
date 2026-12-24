'use strict';
// Evidence only: captures the screenshots used on the site and in the docs, at 1440x900, with generic sample data.
// It never touches the app code: it copies desktop/ to a sibling folder, resizes the window and swaps the personal sample
// names of the tour (projects, people) for generic ones in that COPY, runs the real tour against the fake backend from ../tests,
// and deletes the copy. Usage: node scripts/site-shots.js <out-folder> [device-scale-factor, default 1]
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'jade-site-shots'));
const dpr = process.argv[3] || '1';
const copy = path.join(REPO, 'desktop-shots');

// the hero shot: the Orca-style rail next to the chat and the side panel on the Team tab
const HERO = [
  "await shot('rail-orca');",
  "await js(\"(() => { const b = document.getElementById('panel-toggle'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); })()\");",
  "await js(\"document.getElementById('panel-tab-changes').click()\");",
  "await until(\"document.querySelectorAll('#panel .file-row').length > 0\", 15000);",
  "await js(\"document.querySelector('#panel .file-row').click()\");",
  "await until(\"document.querySelectorAll('#panel .panel-diff span').length > 1\", 15000);",
  "await sleep(600);",
  "await shot('hero');",
  "await js(\"document.getElementById('panel-toggle').click()\");",
].join('\n    ');
// order matters: longer names first
const SWAPS = [
  ['Juliano Campos Alves Pereira', 'Sam Taylor'], ['juliano@example.com', 'sam@example.com'], ['Juliano Bot', 'Sam Bot'],
  ['Riachuelo', 'Acme'], ['riachuelo', 'acme'], ['Pessoal', 'Personal'],
  ['mika-onboarding-portal', 'acme-onboarding'], ['mikaflex-portal', 'acme-portal'], ['mikaflex-services', 'acme-services'],
  ['mika-api', 'payments-api'], ["'mika'", "'acme'"], ["'jade-tour-ws-' + process.pid, 'mika'", "'jade-tour-ws-' + process.pid, 'acme'"],
  ['upp-checkout', 'acme-web'], ['UPPP-', 'ACME-'], ['upp-2303', 'acme-2303'], ['upp-2290', 'acme-2290'], ['upp 2303', 'acme 2303'], ['upp 2290', 'acme 2290'],
  ["lang: 'pt-BR'", "lang: 'en'"], ['Juliano', 'Sam'], ['juliano', 'sam'], ['web-store', 'acme-web'], ['checkout-web', 'acme-checkout'],
];

function rmCopy() { try { fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ } }
rmCopy();
fs.cpSync(ROOT, copy, { recursive: true, filter: (s) => !s.includes('node_modules') && !s.includes('dist') && path.basename(s) !== 'site-shots.js' });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'), 'junction');
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { if (f.name === 'node_modules') continue; const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.js') && /src/.test(d)) files.push(p); } })(copy);
for (const f of files) {
  let t = fs.readFileSync(f, 'utf8'); const o = t;
  if (path.basename(f) === 'main.js') {
    t = t.replace('width: 1280, height: 820', 'width: 1440, height: 900, useContentSize: true');
    // every tour step gets a time limit, and the steps the site does not need are skipped
    const skip = new RegExp(process.env.SHOTS_SKIP || 'tourRemote|tourClaude|tourStudio|tourDevices|tourShots|tourModels|tourRuntime|tourLearn|tourRecall|tourVerify|tourControl|tourMarkdown|tourConnect');
    t = t.replace(/^(\s*)await ((?:require\('\.\/[\w-]+'\)\.)?tour\w+\(.*\));$/gm, (m, sp, call) => (skip.test(call) ? sp + '// skipped: ' + call.slice(0, 20) : sp + 'await Promise.race([' + call + ', new Promise((r) => setTimeout(r, 120000))]);'));
  }
  if (/-tour\.js$/.test(f) || path.basename(f) === 'main.js') for (const [a, b] of SWAPS) t = t.split(a).join(b);
  if (path.basename(f) === 'workspaces-tour.js') t = t.replace("await shot('rail-orca');", HERO);
  if (t !== o) fs.writeFileSync(f, t);
}

fs.mkdirSync('C:\\jade-shots', { recursive: true }); // a short path with no user name, shown in the project chip
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-site-'));
const cfg = path.join(tmp, 'cfg'); const project = 'C:\\jade-shots\\acme-web'; fs.rmSync(project, { recursive: true, force: true });
fs.mkdirSync(cfg); fs.mkdirSync(project, { recursive: true });
const git = (...a) => execFileSync('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@example.invalid', ...a], { cwd: project, stdio: 'ignore' });
fs.mkdirSync(path.join(project, 'src'));
fs.writeFileSync(path.join(project, 'README.md'), '# acme-web\nStorefront.\n');
fs.writeFileSync(path.join(project, 'src', 'app.js'), 'const a = 1;\nconst b = 2;\n');
git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'init');
fs.writeFileSync(path.join(project, 'src', 'app.js'), 'const a = 1;\nconst b = 3;\nconst c = 4;\n');
fs.writeFileSync(path.join(project, 'notes.txt'), 'new file\n');
const FAKE = path.join(REPO, 'tests', 'fake_backend.py');
fs.writeFileSync(path.join(cfg, 'config.json'), JSON.stringify({ backends: { claude: { path: FAKE }, codex: { path: FAKE }, kiro: { path: FAKE } } }));
const env = { ...process.env, JADE_CONFIG_DIR: cfg, FAKE_KIND: 'codex', FAKE_LOG: path.join(tmp, 'fake.log'), FAKE_LOGGED: '1', FAKE_MODE: 'ok' };
delete env.ELECTRON_RUN_AS_NODE;
const args = ['.', `--force-device-scale-factor=${dpr}`, `--capture-dir=${out}`, '--tour', `--tour-root=${project}`, '--tour-backend=codex', '--tour-quit', `--user-data-dir=${path.join(tmp, 'ud')}`];
const child = spawn(require('electron'), args, { cwd: copy, env, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (d) => { if (/\[tour\] failed/.test(String(d))) process.stdout.write(d); });
child.stderr.on('data', (d) => { if (/\[tour\] failed/.test(String(d))) process.stdout.write(d); });
const timer = setTimeout(() => { console.error('site-shots: timeout'); child.kill(); }, 1200000);
child.on('exit', (code) => {
  clearTimeout(timer); rmCopy(); try { fs.rmSync('C:\\jade-shots', { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* git objects are read-only */ }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  console.log(`site-shots: exit ${code}, ${fs.existsSync(out) ? fs.readdirSync(out).length : 0} files in ${out}`);
});




