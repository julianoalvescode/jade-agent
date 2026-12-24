'use strict';
// Runtime in the main process: which backend runs the API agent's commands for each project (Settings > Engine > Run commands in),
// the Test button, and the trajectory export (the user picks the file in the Save dialog; the renderer never gives a path).
// Only the Docker image name or the SSH host name and folder are stored, in settings.json. No password, no key: ssh keys stay in the
// user's ssh agent and ssh runs with BatchMode in the engine.
const fs = require('node:fs');
const path = require('node:path');
const rc = require('./lib/runtimecfg');

const FILTERS = [{ name: 'JSON Lines', extensions: ['jsonl'] }, { name: 'JSON', extensions: ['json'] }];
const LOCAL = { kind: 'local' };

/** deps: { handle, getWin, call, readSettings, writeSettings, app, dialog, autoPath? } (autoPath replaces the Save dialog: evidence tour only) */
function register(deps) {
  const { handle, getWin, call, readSettings, writeSettings, app, dialog, autoPath } = deps;

  const all = () => { const r = readSettings().runtimes; return r && typeof r === 'object' && !Array.isArray(r) ? r : {}; };
  /** The saved runtime of a project; a bad or missing value is "local". Sent with every start_session. */
  function forRoot(root) {
    try { return rc.runtimeCfg(all()[root]); } catch { return LOCAL; }
  }

  const forbidden = () => [app.getAppPath(), path.dirname(process.execPath), process.resourcesPath, path.join(__dirname, '..')].filter(Boolean);
  function checkPath(file) {
    const f = path.resolve(file);
    for (const dir of forbidden()) {
      const rel = path.relative(path.resolve(dir), f);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('Pick a folder outside the app.');
    }
    return /\.(jsonl|json)$/i.test(f) ? f : f + '.jsonl';
  }

  handle('jade:runtimeGet', async (p) => ({ runtime: forRoot(rc.runtimeGet(p).root) }));
  handle('jade:runtimeSet', async (p) => {
    const r = rc.runtimeSet(p);
    const next = { ...all() };
    if (r.runtime.kind === 'local') delete next[r.root]; else next[r.root] = r.runtime;
    writeSettings({ runtimes: next });
    return { runtime: r.runtime };
  });
  handle('jade:runtimeTest', async (p) => {
    const r = rc.runtimeTest(p);
    const root = readSettings().lastRoot;
    const out = await call('runtime_test', { runtime: r.runtime, ...(root ? { root } : {}) }, 90000);
    return { ok: out.ok === true, detail: String(out.detail || '').slice(0, 400) };
  });
  handle('jade:exportSessions', async (p) => {
    const req = rc.exportReq(p);
    let file;
    if (autoPath) { file = autoPath('jade-trajectories.jsonl'); fs.mkdirSync(path.dirname(file), { recursive: true }); } else {
      const name = `jade-trajectories_${req.from || 'all'}_${req.to || new Date().toISOString().slice(0, 10)}.jsonl`;
      const dir = readSettings().lastReportDir;
      const r = await dialog.showSaveDialog(getWin(), { title: 'Save the trajectories', defaultPath: path.join(dir && fs.existsSync(dir) ? dir : app.getPath('documents'), name), filters: FILTERS });
      if (r.canceled || !r.filePath) return { canceled: true };
      file = checkPath(r.filePath);
    }
    const out = await call('export_sessions', { ...req, path: file }, 120000);
    writeSettings({ lastReportDir: path.dirname(file) });
    return { canceled: false, count: out.count, name: path.basename(file), bytes: out.bytes };
  });

  return { forRoot };
}

module.exports = { register };
