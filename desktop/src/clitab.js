'use strict';
// Jade CLI inside the app (main process): runs `python -m jade_cli` with pipes (no node-pty), and installs the `jade` command.
// The renderer gets output chunks as events and sends one line at a time. The session uses the same project folder and the same
// history folder as the terminal CLI, so sessions started in either show up in the other (the CLI saves them after every turn).
const fs = require('node:fs');
const path = require('node:path');
const { spawn: nodeSpawn, execFile } = require('node:child_process');
const { createInstaller, winRegistry } = require('./lib/cliinstall');
const { redact } = require('./lib/redact');

const MAX_LINE = 8000;
const MAX_CHUNK = 64 * 1024;

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { windowsHide: true, timeout: 15000, encoding: 'utf8' }, (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || '') }));
});

function register({ handle, send, readSettings, getPython, enginePath, home, folderExists, confirm, spawn, installer, platform, execJson }) {
  const plat = platform || process.platform;
  const inst = installer || createInstaller({ fs, platform: plat, env: process.env, home: home(), registry: plat === 'win32' ? winRegistry(run) : undefined });
  let proc = null;
  let commands = null;

  const absPython = () => { const p = getPython(); return p && path.isAbsolute(p.cmd) ? p.cmd : null; };
  const status = () => ({ running: !!proc, pid: proc ? proc.pid : 0 });
  const emit = (ev) => send('jade:event', { event: 'cli', ...ev });

  function start(root) {
    if (proc) return status();
    const python = getPython();
    if (!python) throw new Error('Python 3.10+ was not found, so the Jade CLI cannot start. Choose python.exe in Settings > Engine.');
    if (!root || !folderExists(root)) throw new Error('Open a project folder first; the CLI works in it.');
    const env = { ...process.env, PYTHONPATH: enginePath(), PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', JADE_FORCE_COLOR: '1', JADE_NO_ANIM: '1', JADE_NO_ONBOARD: '1', COLUMNS: '110' };
    delete env.NO_COLOR; delete env.PYTHONHOME;
    const args = [...python.args, '-m', 'jade_cli', '--root', root, '--no-picker', '--no-anim'];
    const child = (spawn || nodeSpawn)(python.cmd, args, { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    proc = child;
    const out = (d) => emit({ type: 'output', data: redact(String(d).slice(0, MAX_CHUNK)) });
    child.stdout.on('data', out);
    child.stderr.on('data', out);
    child.on('error', (e) => { proc = null; emit({ type: 'exit', code: -1, error: redact(String(e.message || e)) }); });
    child.on('exit', (code) => { if (proc === child) proc = null; emit({ type: 'exit', code: code === null ? -1 : code }); });
    emit({ type: 'started', root });
    return status();
  }

  function sendLine(line) {
    if (!proc) throw new Error('The Jade CLI is not running. Press Start.');
    if (typeof line !== 'string' || line.length > MAX_LINE || /[\0\r\n]/.test(line)) throw new Error('That line is not valid input for the CLI.');
    proc.stdin.write(line + '\n');
    return true;
  }

  function stop() {
    if (proc) { try { proc.stdin.end(); } catch { /* already closed */ } const p = proc; setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 1500).unref(); }
    return status();
  }

  async function loadCommands() {
    if (commands) return commands;
    const python = getPython();
    if (!python) throw new Error('Python 3.10+ was not found.');
    const env = { ...process.env, PYTHONPATH: enginePath(), PYTHONIOENCODING: 'utf-8' };
    const r = await (execJson || ((cmd, args, e) => new Promise((resolve) => execFile(cmd, args, { env: e, windowsHide: true, timeout: 20000, encoding: 'utf8' }, (err, stdout) => resolve({ code: err ? 1 : 0, stdout: String(stdout || '') })))))(python.cmd, [...python.args, '-m', 'jade_cli', 'commands', '--json'], env);
    if (r.code !== 0) throw new Error('The CLI did not answer `jade commands --json`.');
    commands = JSON.parse(r.stdout);
    return commands;
  }

  async function installState() {
    return { ...(await inst.state()), python: !!getPython() };
  }

  handle('jade:cliStart', async (p) => start(String((p && p.root) || readSettings().lastRoot || '')));
  handle('jade:cliSend', async (p) => sendLine(p && p.line));
  handle('jade:cliStop', async () => stop());
  handle('jade:cliCommands', async () => loadCommands());
  handle('jade:cliInstallState', async () => installState());
  handle('jade:cliInstall', async () => {
    if (!getPython()) throw new Error('Python 3.10+ was not found, so the jade command could not run. Choose python.exe in Settings > Engine first.');
    const where = inst.file;
    const ok = await confirm('Install the jade command?',
      plat === 'win32'
        ? `Jade will write ${where} and add its folder to your user PATH (HKCU\\Environment). You can undo this from the same switch. Open a new terminal afterwards.`
        : `Jade will write ${where}. If ~/.local/bin is not on your PATH, add it to your shell profile. You can undo this from the same switch.`);
    if (!ok) return installState();
    await inst.install({ engine: enginePath(), python: absPython() });
    return installState();
  });
  handle('jade:cliUninstall', async () => {
    const ok = await confirm('Remove the jade command?', `Jade will delete ${inst.file}${plat === 'win32' ? ' and take its folder out of your user PATH' : ''}. The app and your sessions stay.`);
    if (ok) await inst.uninstall();
    return installState();
  });

  return {
    status, start, sendLine, stop, loadCommands, installState, installer: inst,
    /** App start: keep an installed launcher pointing at this app's engine folder. */
    refresh: () => inst.refresh({ engine: enginePath(), python: absPython() }).catch(() => false),
    shutdown: async () => { if (proc) { const p = proc; stop(); await new Promise((r) => { p.once('exit', r); setTimeout(r, 2000).unref(); }); } },
    /** Tour and test hook: feeds output as if the process had printed it. */
    feed: (data) => emit({ type: 'output', data }),
  };
}

module.exports = { register };
