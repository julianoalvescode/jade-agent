'use strict';
// "Install the jade command": a small launcher that runs the engine bundled with Jade Desktop, so `jade` works in any terminal.
//   Windows: jade.cmd in %LOCALAPPDATA%\Programs\jade-desktop\bin, and that folder added to the user PATH (HKCU\Environment).
//   macOS / Linux: an executable `jade` script in ~/.local/bin (no shell rc file is edited; the state says when the folder is not on PATH).
// Nothing here touches the machine unless the caller passes the real `fs` and registry: tests pass a temp folder and a fake registry.
const path = require('node:path');

const SAFE = /^[^%"'\r\n\0]+$/; // a path that can sit inside a .cmd or sh quote without escaping

function launcherDir({ platform, env, home }) {
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Programs', 'jade-desktop', 'bin');
  return path.posix.join(home, '.local', 'bin');
}
const launcherName = (platform) => (platform === 'win32' ? 'jade.cmd' : 'jade');

function checkPath(p, what) {
  if (!p || typeof p !== 'string' || !SAFE.test(p)) throw new Error(`${what} has a character the launcher cannot hold safely (% " ' or a line break).`);
  return p;
}

/** The .cmd text. `python` is the absolute interpreter the app found, or null (then py -3, python). No parenthesised blocks: a path may contain ")". */
function windowsLauncher({ engine, python }) {
  checkPath(engine, 'The engine folder');
  const lines = [
    '@echo off',
    'rem Written by Jade Desktop (Settings > Install the jade command). Remove it there, or delete this file.',
    'setlocal',
    `set "PYTHONPATH=${engine};%PYTHONPATH%"`,
    'set "PYTHONIOENCODING=utf-8"',
  ];
  if (python) lines.push(`set "JADE_PY=${checkPath(python, 'The Python path')}"`, 'if exist "%JADE_PY%" goto direct');
  lines.push('where py >nul 2>nul && goto viapy', 'python -m jade_cli %*', 'exit /b %ERRORLEVEL%');
  if (python) lines.push(':direct', '"%JADE_PY%" -m jade_cli %*', 'exit /b %ERRORLEVEL%');
  lines.push(':viapy', 'py -3 -m jade_cli %*', 'exit /b %ERRORLEVEL%');
  return lines.join('\r\n') + '\r\n';
}

function posixLauncher({ engine, python }) {
  checkPath(engine, 'The engine folder');
  const lines = [
    '#!/bin/sh',
    '# Written by Jade Desktop (Settings > Install the jade command). Remove it there, or delete this file.',
    `PYTHONPATH='${engine}'\${PYTHONPATH:+":$PYTHONPATH"}`,
    'export PYTHONPATH',
  ];
  if (python) lines.push(`if [ -x '${checkPath(python, 'The Python path')}' ]; then exec '${python}' -m jade_cli "$@"; fi`);
  lines.push('for p in python3 python; do command -v "$p" >/dev/null 2>&1 && exec "$p" -m jade_cli "$@"; done', 'echo "jade: Python 3.10+ was not found" >&2', 'exit 127');
  return lines.join('\n') + '\n';
}

const norm = (s) => String(s).replace(/[\\/]+$/, '').toLowerCase();
const parts = (value) => String(value || '').split(';').filter((x) => x !== '');
const pathHas = (value, dir) => parts(value).some((x) => norm(x) === norm(dir));
const pathAdd = (value, dir) => (pathHas(value, dir) ? String(value || '') : [...parts(value), dir].join(';'));
const pathRemove = (value, dir) => parts(value).filter((x) => norm(x) !== norm(dir)).join(';');

/** `reg.exe` as a registry: read() -> { value, type } | null, write(value, type). `run(cmd, args) -> Promise<{ code, stdout }>`. */
function winRegistry(run) {
  const KEY = 'HKCU\\Environment';
  return {
    async read() {
      const r = await run('reg', ['query', KEY, '/v', 'Path']);
      if (r.code !== 0) return null;
      const m = /^\s*Path\s+(REG_\w+)\s*(.*)$/im.exec(r.stdout);
      return m ? { type: m[1], value: m[2].replace(/\r$/, '') } : null;
    },
    async write(value, type) {
      const r = await run('reg', ['add', KEY, '/v', 'Path', '/t', type === 'REG_SZ' ? 'REG_SZ' : 'REG_EXPAND_SZ', '/d', value, '/f']);
      if (r.code !== 0) throw new Error('Windows refused the PATH change.');
      // Tell running programs (Explorer, new terminals) the environment changed; best effort.
      await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        "Add-Type -Namespace J -Name N -MemberDefinition '[DllImport(\"user32.dll\",SetLastError=true,CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,UIntPtr w,string l,uint f,uint t,out UIntPtr r);'; $r=[UIntPtr]::Zero; [J.N]::SendMessageTimeout([IntPtr]0xffff,0x1A,[UIntPtr]::Zero,'Environment',2,2000,[ref]$r) | Out-Null"]).catch(() => null);
    },
  };
}

/** deps: { fs, platform, env, home, registry } (registry only on Windows). All file work goes through `fs`. */
function createInstaller({ fs, platform, env, home, registry }) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const dir = launcherDir({ platform, env, home });
  const file = P.join(dir, launcherName(platform));
  const marker = P.join(dir, '.jade-desktop.json');
  const readMarker = () => { try { return JSON.parse(fs.readFileSync(marker, 'utf8')); } catch { return {}; } };

  async function state() {
    const installed = fs.existsSync(file);
    let onPath = false;
    if (platform === 'win32' && registry) {
      try { const cur = await registry.read(); onPath = !!cur && pathHas(cur.value, dir); } catch { onPath = false; }
    } else onPath = String(env.PATH || '').split(P.delimiter).some((x) => norm(x) === norm(dir));
    return { supported: platform === 'win32' || platform === 'darwin' || platform === 'linux', platform, dir, file, installed, onPath, addedToPath: !!readMarker().addedToPath };
  }

  /** Writes the launcher (and on Windows adds the folder to the user PATH). The caller has already asked the person. */
  async function install({ engine, python }) {
    const text = platform === 'win32' ? windowsLauncher({ engine, python }) : posixLauncher({ engine, python });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, text, platform === 'win32' ? 'latin1' : 'utf8');
    if (platform !== 'win32') fs.chmodSync(file, 0o755);
    let added = false;
    if (platform === 'win32' && registry) {
      const cur = await registry.read();
      if (!cur || !pathHas(cur.value, dir)) { await registry.write(pathAdd(cur ? cur.value : '', dir), cur ? cur.type : 'REG_EXPAND_SZ'); added = true; }
    }
    fs.writeFileSync(marker, JSON.stringify({ addedToPath: added || readMarker().addedToPath === true, engine }), 'utf8');
    return state();
  }

  /** The undo: removes the launcher and, only if this app added it, the PATH entry. */
  async function uninstall() {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    if (platform === 'win32' && registry && readMarker().addedToPath) {
      const cur = await registry.read();
      if (cur && pathHas(cur.value, dir)) await registry.write(pathRemove(cur.value, dir), cur.type);
    }
    fs.rmSync(marker, { force: true });
    return state();
  }

  /** After an app update the engine folder may move: rewrite the launcher when it was installed and now points elsewhere. */
  async function refresh({ engine, python }) {
    if (!fs.existsSync(file) || readMarker().engine === engine) return false;
    const text = platform === 'win32' ? windowsLauncher({ engine, python }) : posixLauncher({ engine, python });
    fs.writeFileSync(file, text, platform === 'win32' ? 'latin1' : 'utf8');
    fs.writeFileSync(marker, JSON.stringify({ ...readMarker(), engine }), 'utf8');
    return true;
  }

  return { state, install, uninstall, refresh, dir, file };
}

module.exports = { launcherDir, launcherName, windowsLauncher, posixLauncher, pathHas, pathAdd, pathRemove, winRegistry, createInstaller };
