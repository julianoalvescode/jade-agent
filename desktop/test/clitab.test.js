'use strict';
// The Jade CLI inside the app: the ANSI mapping, the page reducer, the launcher writer with its PATH edit (a fake registry and a
// temp folder, never the real PATH), the main-process module with a fake process, and the wiring (preload, page, palette, settings).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const ansi = require('../renderer/ansi-core.js');
const core = require('../renderer/features/cli-core.js');
const L = require('../src/lib/cliinstall.js');
const icons = require('../renderer/features/navicons.js');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jade-cli-test-'));
const E = '\x1b[';

// -- ANSI -----------------------------------------------------------------------------
test('ansi: the CLI palette maps to Jade tokens', () => {
  const { PALETTE } = { PALETTE: { cyan: [0, 240, 255], magenta: [255, 0, 170], green: [120, 255, 0], amber: [255, 176, 0], red: [255, 40, 60], gray: [110, 118, 135], white: [225, 230, 240] } };
  for (const [name, [r, g, b]] of Object.entries(PALETTE)) assert.equal(ansi.nearest(r, g, b), name);
  assert.equal(ansi.nearest(10, 235, 250), 'cyan');
  // and the table in the page is the one in cli/jade_cli/ui.py
  const ui = fs.readFileSync(path.join(ROOT, '..', 'cli', 'jade_cli', 'ui.py'), 'utf8');
  for (const [name, [r, g, b]] of Object.entries(ansi.TOKENS)) assert.ok(ui.includes(`"${name}": "38;2;${r};${g};${b}"`), name);
});

test('ansi: colors, bold, reset and a style that survives across text', () => {
  const r = ansi.tokenize(`${E}1;38;2;0;240;255mJADE${E}0m plain ${E}38;2;255;0;170mpink${E}0m`);
  assert.deepEqual(r.ops, [
    { type: 'text', text: 'JADE', cls: 'ansi-cyan ansi-bold' },
    { type: 'text', text: ' plain ', cls: '' },
    { type: 'text', text: 'pink', cls: 'ansi-magenta' },
  ]);
  assert.equal(ansi.classOf({ fg: 'gray', bold: false, dim: true }), 'ansi-gray ansi-dim');
});

test('ansi: basic, 256 colors, unknown sequences and tabs', () => {
  const t = (s) => ansi.tokenize(s).ops.filter((o) => o.type === 'text');
  assert.equal(t(`${E}32mok`)[0].cls, 'ansi-green');
  assert.equal(t(`${E}91mno`)[0].cls, 'ansi-red');
  assert.equal(t(`${E}38;5;46mx`)[0].cls, 'ansi-green');
  assert.equal(t(`${E}2Kgone${E}1Aa`).map((o) => o.text).join(''), 'gonea'); // erase and cursor moves are dropped
  assert.equal(t('a\tb')[0].text, 'a    b');
  assert.equal(ansi.strip(`${E}1mX${E}0m`), 'X');
});

test('ansi: a stream cut in the middle of an escape or before a LF is carried over', () => {
  let r = ansi.tokenize(`ab${E}38;2;0;24`);
  assert.deepEqual(r.ops, [{ type: 'text', text: 'ab', cls: '' }]);
  r = ansi.tokenize(`0;255mcd`, r.state);
  assert.deepEqual(r.ops, [{ type: 'text', text: 'cd', cls: 'ansi-cyan' }]);
  r = ansi.tokenize('x\r', r.state);
  r = ansi.tokenize('\ny', r.state);
  assert.deepEqual(r.ops.map((o) => o.type), ['newline', 'text']); // CR LF is one line break, not a redraw
  assert.deepEqual(ansi.tokenize('one\rtwo').ops.map((o) => o.type), ['text', 'cr', 'text']);
});

// -- reducer --------------------------------------------------------------------------
const COMMANDS = { slash: [{ name: '/help', summary: 'this list', args: [] }, { name: '/model', summary: 'switch the model', args: ['list', 'test'] }, { name: '/memory', summary: 'memory', args: ['brief'] }], models: ['openai/gpt-4o'] };
const reduce = (s, ...actions) => actions.reduce((st, a) => core.reduce(st, a), s);

test('cli tab: output becomes lines with Jade classes, and a prompt stays on the open line', () => {
  let s = reduce(core.initial(), { type: 'output', data: `${E}38;2;255;0;170;1mjade${E}0m://> ` });
  assert.equal(s.lines.length, 0);
  assert.equal(core.toText(s), 'jade://> ');
  s = reduce(s, { type: 'input', text: '/help' }, { type: 'submit' });
  assert.equal(core.toText(s), 'jade://> /help'); // the CLI does not echo piped input: the page does
  s = reduce(s, { type: 'output', data: 'line one\nline two\n' });
  assert.deepEqual(s.lines.map((l) => l.map((x) => x.t).join('')), ['jade://> /help', 'line one', 'line two']);
  assert.equal(s.lines[0][0].c, 'ansi-magenta ansi-bold');
});

test('cli tab: a CR redraws the open line and the transcript is capped', () => {
  let s = reduce(core.initial(), { type: 'output', data: 'loading 10%\rloading 90%\r\n' });
  assert.equal(core.toText(s), 'loading 90%');
  let big = ''; for (let i = 0; i < core.MAX_LINES + 50; i += 1) big += `l${i}\n`;
  s = reduce(core.initial(), { type: 'output', data: big });
  assert.equal(s.lines.length, core.MAX_LINES);
  assert.equal(s.lines[s.lines.length - 1][0].t, `l${core.MAX_LINES + 49}`);
});

test('cli tab: slash suggestions come from the CLI list, with arguments and model names', () => {
  assert.deepEqual(core.suggest(COMMANDS, '/me').map((x) => x.name), ['/memory']);
  assert.deepEqual(core.suggest(COMMANDS, '/m').map((x) => x.name), ['/model', '/memory']);
  assert.deepEqual(core.suggest(COMMANDS, '/model ').map((x) => x.insert), ['/model list', '/model test', '/model openai/gpt-4o']);
  assert.deepEqual(core.suggest(COMMANDS, '/model op').map((x) => x.insert), ['/model openai/gpt-4o']);
  assert.deepEqual(core.suggest(COMMANDS, '/help'), []); // already complete
  assert.deepEqual(core.suggest(COMMANDS, 'hello'), []);
  assert.deepEqual(core.suggest(null, '/m'), []);
  let s = reduce(core.initial(), { type: 'commands', commands: COMMANDS }, { type: 'input', text: '/m' });
  assert.equal(s.suggIndex, 0);
  s = reduce(s, { type: 'suggMove', dir: 'down' });
  assert.equal(s.sugg[s.suggIndex].name, '/memory');
  s = reduce(s, { type: 'suggAccept' });
  assert.equal(s.input, '/memory ');
});

test('cli tab: history keeps the last lines, no duplicates in a row, and walks up and down', () => {
  let s = core.initial();
  for (const t of ['one', 'two', 'two', 'three']) s = reduce(s, { type: 'input', text: t }, { type: 'submit' });
  assert.deepEqual(s.hist, ['three', 'two', 'one']);
  s = reduce(s, { type: 'hist', dir: 'up' }, { type: 'hist', dir: 'up' });
  assert.equal(s.input, 'two');
  s = reduce(s, { type: 'hist', dir: 'down' }, { type: 'hist', dir: 'down' });
  assert.equal(s.input, '');
  assert.equal(reduce(core.initial(), { type: 'input', text: '   ' }, { type: 'submit' }).lines.length, 0); // blank lines are not sent
  assert.equal(reduce(s, { type: 'status', status: 'exited', error: 'x' }).error, 'x');
  assert.equal(reduce(s, { type: 'clear' }).lines.length, 0);
});

// -- launcher writer ------------------------------------------------------------------
function fakeRegistry(initial) {
  const reg = { value: initial, type: 'REG_EXPAND_SZ', writes: [], async read() { return reg.value === null ? null : { value: reg.value, type: reg.type }; }, async write(v, t) { reg.writes.push([v, t]); reg.value = v; reg.type = t; } };
  return reg;
}
const winEnv = (d) => ({ LOCALAPPDATA: d, PATH: '' });

test('launcher: the Windows .cmd runs the bundled engine with the found Python and keeps %* and the exit code', () => {
  const text = L.windowsLauncher({ engine: 'C:\\Users\\me\\AppData\\Local\\Programs\\Jade\\resources\\engine\\cli', python: 'C:\\Python312\\python.exe' });
  assert.match(text, /^@echo off\r\n/);
  assert.ok(text.includes('set "PYTHONPATH=C:\\Users\\me\\AppData\\Local\\Programs\\Jade\\resources\\engine\\cli;%PYTHONPATH%"'));
  assert.ok(text.includes('"%JADE_PY%" -m jade_cli %*'));
  assert.ok(text.includes('py -3 -m jade_cli %*'));
  assert.equal((text.match(/exit \/b %ERRORLEVEL%/g) || []).length, 3);
  assert.ok(!/[()]\s*$/m.test(text.replace(/set "[^"]*"/g, '')), 'no parenthesised blocks'); // a path may contain ")"
  assert.ok(!L.windowsLauncher({ engine: 'C:\\e', python: null }).includes('JADE_PY'));
});

test('launcher: a path that cannot sit in a quote is refused', () => {
  assert.throws(() => L.windowsLauncher({ engine: 'C:\\50%\\e', python: null }), /cannot hold/);
  assert.throws(() => L.posixLauncher({ engine: "/home/o'neil/e", python: null }), /cannot hold/);
  assert.throws(() => L.windowsLauncher({ engine: 'C:\\e', python: 'C:\\x"y\\python.exe' }), /cannot hold/);
});

test('launcher: the sh script falls back from the found Python to python3 and python', () => {
  const text = L.posixLauncher({ engine: '/opt/jade/engine/cli', python: '/usr/bin/python3.12' });
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.ok(text.includes("PYTHONPATH='/opt/jade/engine/cli'"));
  assert.ok(text.includes(`exec '/usr/bin/python3.12' -m jade_cli "$@"`));
  assert.ok(text.includes('for p in python3 python'));
  assert.ok(text.trimEnd().endsWith('exit 127'));
});

test('PATH helpers: case, trailing slash and removal', () => {
  assert.equal(L.pathHas('C:\\A;C:\\Bin\\', 'c:\\bin'), true);
  assert.equal(L.pathAdd('C:\\A', 'C:\\B'), 'C:\\A;C:\\B');
  assert.equal(L.pathAdd('C:\\A;C:\\B', 'C:\\b'), 'C:\\A;C:\\B');
  assert.equal(L.pathAdd('', 'C:\\B'), 'C:\\B');
  assert.equal(L.pathRemove('C:\\A;C:\\B;C:\\C', 'c:\\b\\'), 'C:\\A;C:\\C');
  assert.equal(L.launcherDir({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L' }, home: 'C:\\h' }), 'C:\\L\\Programs\\jade-desktop\\bin');
  assert.equal(L.launcherDir({ platform: 'linux', env: {}, home: '/home/me' }), '/home/me/.local/bin');
});

test('Windows install writes jade.cmd, adds the folder to the user PATH once, and uninstall undoes exactly that', async () => {
  const d = tmp();
  const registry = fakeRegistry('%USERPROFILE%\\bin;C:\\Tools');
  const inst = L.createInstaller({ fs, platform: 'win32', env: winEnv(d), home: d, registry });
  assert.equal((await inst.state()).installed, false);
  const st = await inst.install({ engine: 'C:\\engine\\cli', python: 'C:\\Python312\\python.exe' });
  assert.equal(st.installed, true);
  assert.equal(st.onPath, true);
  // the installer builds Windows paths (path.win32) on purpose; on a Linux CI runner that is one literal file name
  const binDir = L.launcherDir({ platform: 'win32', env: winEnv(d), home: d });
  assert.ok(fs.existsSync(path.win32.join(binDir, 'jade.cmd')));
  assert.equal(registry.writes.length, 1);
  assert.ok(registry.value.startsWith('%USERPROFILE%\\bin;C:\\Tools;'), 'the old entries and their %vars% stay as they were');
  assert.equal(registry.type, 'REG_EXPAND_SZ');
  await inst.install({ engine: 'C:\\engine\\cli', python: null }); // a second install does not duplicate the entry
  assert.equal(registry.writes.length, 1);
  const gone = await inst.uninstall();
  assert.equal(gone.installed, false);
  assert.equal(registry.value, '%USERPROFILE%\\bin;C:\\Tools');
  assert.equal(registry.writes.length, 2);
  fs.rmSync(d, { recursive: true, force: true });
});

test('Windows uninstall leaves a PATH entry the person had before the app', async () => {
  const d = tmp();
  const dir = L.launcherDir({ platform: 'win32', env: winEnv(d), home: d });
  const registry = fakeRegistry('C:\\Tools;' + dir);
  const inst = L.createInstaller({ fs, platform: 'win32', env: winEnv(d), home: d, registry });
  await inst.install({ engine: 'C:\\e', python: null });
  assert.equal(registry.writes.length, 0, 'already on PATH: nothing to write');
  await inst.uninstall();
  assert.equal(registry.writes.length, 0, 'not added by the app: not removed by the app');
  fs.rmSync(d, { recursive: true, force: true });
});

test('Windows with no user Path value creates one; reg.exe output is parsed and written as REG_EXPAND_SZ', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'query') return { code: 0, stdout: '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\Tools\r\n\r\n' };
    return { code: 0, stdout: '' };
  };
  const reg = L.winRegistry(run);
  assert.deepEqual(await reg.read(), { type: 'REG_EXPAND_SZ', value: '%USERPROFILE%\\bin;C:\\Tools' });
  await reg.write('C:\\x', 'REG_EXPAND_SZ');
  assert.deepEqual(calls[1], ['reg', 'add', 'HKCU\\Environment', '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', 'C:\\x', '/f']);
  assert.equal(calls[2][0], 'powershell'); // the settings-changed broadcast
  assert.equal(await L.winRegistry(async () => ({ code: 1, stdout: '' })).read(), null);
  await assert.rejects(L.winRegistry(async () => ({ code: 1, stdout: '' })).write('x'), /refused/);
  const d = tmp();
  const registry = fakeRegistry(null);
  const inst = L.createInstaller({ fs, platform: 'win32', env: winEnv(d), home: d, registry });
  await inst.install({ engine: 'C:\\e', python: null });
  assert.equal(registry.writes.length, 1);
  assert.equal(registry.writes[0][1], 'REG_EXPAND_SZ');
  fs.rmSync(d, { recursive: true, force: true });
});

test('macOS and Linux install an executable script in ~/.local/bin and never edit a shell profile', async () => {
  const d = tmp();
  const inst = L.createInstaller({ fs, platform: 'linux', env: { PATH: '/usr/bin' }, home: d });
  const st = await inst.install({ engine: '/opt/jade/engine/cli', python: '/usr/bin/python3' });
  assert.equal(st.installed, true);
  assert.equal(st.onPath, false); // the page tells the person to add the folder
  const file = path.join(d, '.local', 'bin', 'jade');
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('#!/bin/sh'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o111, 0o111);
  assert.deepEqual(fs.readdirSync(d), ['.local']);
  assert.equal((await inst.uninstall()).installed, false);
  fs.rmSync(d, { recursive: true, force: true });
});

test('refresh rewrites an installed launcher when the engine folder moved, and does nothing when it did not', async () => {
  const d = tmp();
  const inst = L.createInstaller({ fs, platform: 'linux', env: { PATH: '' }, home: d });
  assert.equal(await inst.refresh({ engine: '/a', python: null }), false); // not installed: nothing to keep up to date
  await inst.install({ engine: '/a', python: null });
  assert.equal(await inst.refresh({ engine: '/a', python: null }), false);
  assert.equal(await inst.refresh({ engine: '/b', python: null }), true);
  assert.ok(fs.readFileSync(inst.file, 'utf8').includes("PYTHONPATH='/b'"));
  fs.rmSync(d, { recursive: true, force: true });
});

// -- main-process module --------------------------------------------------------------
function harness(over = {}) {
  const handlers = {}; const events = []; const writes = [];
  const child = Object.assign(new EventEmitter(), { pid: 42, stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { write: (s) => writes.push(s), end() {} }, kill() {} });
  const spawned = [];
  const d = tmp();
  const reg = require('../src/clitab.js').register({
    handle: (name, fn) => { handlers[name] = fn; }, send: (ch, ev) => events.push(ev), readSettings: () => ({ lastRoot: d }),
    getPython: () => ({ cmd: 'python3', args: [], version: '3.12.0' }), enginePath: () => '/engine/cli', home: () => d, folderExists: (f) => fs.existsSync(f),
    confirm: async () => true, spawn: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return child; }, platform: 'linux',
    execJson: async () => ({ code: 0, stdout: JSON.stringify({ schema: 1, slash: [] }) }),
    installer: { state: async () => ({ installed: false }), install: async () => ({}), uninstall: async () => ({}), refresh: async () => false, file: path.join(d, 'jade') },
    ...over,
  });
  return { handlers, events, writes, child, spawned, reg, d };
}

test('cli main: starts python -m jade_cli in the project with color forced and no animation, and streams output', async () => {
  const h = harness();
  assert.deepEqual(await h.handlers['jade:cliStart']({}), { running: true, pid: 42 });
  const s = h.spawned[0];
  assert.deepEqual(s.args, ['-m', 'jade_cli', '--root', h.d, '--no-picker', '--no-anim']);
  assert.equal(s.opts.cwd, h.d);
  assert.equal(s.opts.env.PYTHONPATH, '/engine/cli');
  assert.equal(s.opts.env.JADE_FORCE_COLOR, '1');
  assert.equal(s.opts.env.NO_COLOR, undefined);
  h.child.stdout.emit('data', Buffer.from('hello\n'));
  h.child.stderr.emit('data', 'oops');
  assert.deepEqual(h.events.filter((e) => e.type === 'output').map((e) => e.data), ['hello\n', 'oops']);
  await h.handlers['jade:cliSend']({ line: '/help' });
  assert.deepEqual(h.writes, ['/help\n']);
  h.child.emit('exit', 0);
  assert.equal(h.events.at(-1).type, 'exit');
  await assert.rejects(h.handlers['jade:cliSend']({ line: 'x' }), /not running/);
});

test('cli main: refuses bad input, a missing folder and a missing Python', async () => {
  const h = harness();
  await assert.rejects(h.handlers['jade:cliStart']({ root: path.join(h.d, 'nope') }), /project folder/);
  await h.handlers['jade:cliStart']({ root: h.d });
  for (const bad of ['a\nb', 'x\0', 'y'.repeat(9000), 42, undefined]) await assert.rejects(h.handlers['jade:cliSend']({ line: bad }), /not valid/);
  await assert.rejects(harness({ getPython: () => null }).handlers['jade:cliStart']({}), /Python 3.10/);
});

test('cli main: the command list comes from `jade commands --json` once', async () => {
  let n = 0;
  const h = harness({ execJson: async (cmd, args) => { n += 1; assert.deepEqual(args.slice(-3), ['jade_cli', 'commands', '--json']); return { code: 0, stdout: '{"schema":1,"slash":[]}' }; } });
  assert.deepEqual(await h.handlers['jade:cliCommands'](), { schema: 1, slash: [] });
  await h.handlers['jade:cliCommands']();
  assert.equal(n, 1);
  await assert.rejects(harness({ execJson: async () => ({ code: 1, stdout: '' }) }).handlers['jade:cliCommands'](), /did not answer/);
});

test('cli main: install asks first; a refusal changes nothing, an approval writes with the found Python', async () => {
  const calls = [];
  const inst = { state: async () => ({ installed: false }), install: async (a) => { calls.push(a); }, uninstall: async () => { calls.push('un'); }, refresh: async () => false, file: '/x/jade' };
  const asked = [];
  const no = harness({ installer: inst, confirm: async (m, detail) => { asked.push(detail); return false; } });
  await no.handlers['jade:cliInstall']();
  assert.deepEqual(calls, []);
  assert.match(asked[0], /\/x\/jade/);
  const yes = harness({ installer: inst, getPython: () => ({ cmd: '/usr/bin/python3', args: [] }) });
  await yes.handlers['jade:cliInstall']();
  assert.deepEqual(calls, [{ engine: '/engine/cli', python: '/usr/bin/python3' }]);
  await yes.handlers['jade:cliUninstall']();
  assert.equal(calls[1], 'un');
  await assert.rejects(harness({ getPython: () => null }).handlers['jade:cliInstall'](), /Python 3.10/);
});

// -- wiring ---------------------------------------------------------------------------
test('wiring: preload names, page scripts, sidebar link, icon, palette and settings row', () => {
  const pre = read('src/preload.js');
  const main = read('src/clitab.js');
  for (const name of ['cliStart', 'cliSend', 'cliStop', 'cliCommands', 'cliInstallState', 'cliInstall', 'cliUninstall']) {
    assert.ok(pre.includes(`'${name}'`), name);
    assert.ok(main.includes(`handle('jade:${name}'`), name);
  }
  const html = read('renderer/index.html');
  for (const f of ['features/clitab.css', 'ansi-core.js', 'features/cli-core.js', 'features/clitab.js']) assert.ok(html.includes(f), f);
  assert.ok(html.indexOf('ansi-core.js') < html.indexOf('features/cli-core.js') && html.indexOf('features/cli-core.js') < html.indexOf('features/clitab.js'));
  assert.ok(html.includes('data-page="cli"'));
  assert.ok(icons.NAV.cli && icons.NAV.cli.shapes.length);
  assert.ok(read('renderer/features/shell.js').includes("['cli', 'Jade CLI']"));
  assert.ok(read('renderer/features/clitab.js').includes("label: 'Install the jade command\\u2026'"));
  assert.ok(read('renderer/features/pages.js').includes('J.cli.settingsRows()'));
  const css = read('renderer/features/clitab.css');
  for (const t of Object.keys(ansi.TOKENS)) assert.ok(css.includes(`.ansi-${t} `), t);
  for (const f of ['renderer/features/clitab.js', 'renderer/features/cli-core.js', 'renderer/ansi-core.js']) assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function/.test(read(f)), f);
});
