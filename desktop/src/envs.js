'use strict';
// Main-process side of Environments (Docker / Podman per project). The page sends small validated requests; this file adds the things the
// page must never hold: the project's secrets (encrypted with the OS keychain through Electron's safeStorage, injected for one call only),
// the saved preference for running Jade's commands inside the environment, and the clipboard for connection strings.
// The engine (cli/jade_cli/serve_envs.py) runs every docker / podman command with argument lists.
const crypto = require('node:crypto');
const ev = require('./lib/envvalidate');

const ENC = 'enc:';

/** One argument of a command line for the Terminal pane (it runs through the platform shell). Safe quoting only; the values are our own. */
function quoteArg(a, platform = process.platform) {
  const s = String(a);
  if (s !== '' && /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(s) && !(platform === 'win32' && /[\\]$/.test(s))) return s;
  if (platform === 'win32') return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'; // CRT rules: double the backslashes before a quote or the closing quote
  return "'" + s.replace(/'/g, "'\\''") + "'";
}
const commandText = (argv, platform) => argv.map((a) => quoteArg(a, platform)).join(' ');

/** deps: { handle, call, send, readSettings, writeSettings, safeStorage, clipboard, projects: () => [folder], tour? } */
function register(deps) {
  const { handle, call, send, readSettings, writeSettings, safeStorage, clipboard, projects } = deps;
  let lastRows = [];

  const canEncrypt = () => { try { return !!safeStorage && safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text'); } catch { return false; } };
  const store = () => { const s = readSettings().envSecrets; return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; };
  const engineOf = (p) => (p && p.engine) || readSettings().envEngine || undefined;
  const agentMap = () => { const a = readSettings().envAgent; return a && typeof a === 'object' && !Array.isArray(a) ? a : {}; };
  const req = (p, extra) => { const e = engineOf(p); return { root: p.root, ...(e ? { engine: e } : {}), ...(extra || {}) }; };

  // -- secrets: names are public, values never leave this file ---------------------------------
  function readSecret(root, name) {
    const stored = (store()[root] || {})[name];
    if (typeof stored !== 'string' || !stored.startsWith(ENC)) return undefined;
    try { return safeStorage.decryptString(Buffer.from(stored.slice(ENC.length), 'base64')); } catch { return undefined; }
  }
  function putSecret(root, name, value) {
    if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save secrets. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade.');
    const all = { ...store() };
    all[root] = { ...(all[root] || {}), [name]: ENC + safeStorage.encryptString(value).toString('base64') };
    writeSettings({ envSecrets: all });
  }
  function dropSecret(root, name) {
    const all = { ...store() };
    if (!all[root]) return;
    const mine = { ...all[root] };
    delete mine[name];
    if (Object.keys(mine).length) all[root] = mine; else delete all[root];
    writeSettings({ envSecrets: all });
  }
  /** What the environment needs: [{name, set, source, generatable}]. */
  async function secretRows(p) {
    const g = await call('env_get', { root: p.root }, 30000);
    return (g.secrets || []).map((name) => {
      const inStore = readSecret(p.root, name) !== undefined;
      const inEnv = !inStore && typeof process.env[name] === 'string' && process.env[name] !== '';
      return { name, set: inStore || inEnv, source: inStore ? 'keychain' : (inEnv ? 'environment' : ''), generatable: (g.generatable || []).includes(name) };
    });
  }
  const generate = () => crypto.randomBytes(18).toString('base64url');
  /** The values for one start: stored ones, plus a generated password for database services that have none yet. */
  async function secretsForStart(p) {
    const rows = await secretRows(p);
    const out = {};
    for (const r of rows) {
      let v = readSecret(p.root, r.name);
      if (v === undefined && !r.set && r.generatable && canEncrypt()) { v = generate(); putSecret(p.root, r.name, v); }
      if (v !== undefined) out[r.name] = v;
    }
    return out;
  }

  // -- requests --------------------------------------------------------------------------------
  handle('jade:envDetect', async (p) => { const e = engineOf(ev.envDetect(p)); return (await call('env_detect', e ? { engine: e } : {}, 90000)).detect; });
  handle('jade:envTemplates', async () => { const r = await call('env_templates', {}, 15000); return { projects: r.projects, services: r.services }; });
  handle('jade:envOverview', async () => {
    const roots = [...new Set([...(projects() || []), readSettings().lastRoot].filter((x) => typeof x === 'string' && x))].slice(0, 80);
    if (!roots.length) { lastRows = []; return { rows: [] }; }
    const e = engineOf({});
    const r = await call('env_overview', { roots, ...(e ? { engine: e } : {}) }, 120000);
    lastRows = r.rows || [];
    return { rows: lastRows.map((row) => ({ ...row, agent: agentMap()[row.root] === true })) };
  });
  handle('jade:envGet', async (p) => { const { root } = ev.envRoot(p); const g = await call('env_get', { root }, 30000); return { ...g, agent: agentMap()[root] === true }; });
  handle('jade:envValidate', async (p) => { const r = ev.envValidate(p); return call('env_validate', r, 20000); });
  handle('jade:envSave', async (p) => { const r = ev.envEnv(p); return call('env_save', { root: r.root, env: r.env }, 30000); });
  handle('jade:envInit', async (p) => { const r = ev.envInit(p); return call('env_init', r, 30000); });
  handle('jade:envImport', async (p) => { const r = ev.envImport(p); return call('env_import', { root: r.root, source: r.source }, 30000); });
  handle('jade:envStatus', async (p) => { const r = ev.envRoot(p); return call('env_status', req(r), 60000); });
  handle('jade:envStats', async (p) => { const r = ev.envRoot(p); return call('env_stats', req(r), 60000); });
  handle('jade:envLogs', async (p) => { const r = ev.envLogs(p); return call('env_logs', req(r, { ...(r.service ? { service: r.service } : {}), ...(r.tail !== undefined ? { tail: r.tail } : {}) }), 60000); });
  handle('jade:envLogsStart', async (p) => {
    const r = ev.envLogs(p);
    const secrets = {};
    for (const row of await secretRows(r)) { const v = readSecret(r.root, row.name); if (v !== undefined) secrets[row.name] = v; } // so the engine can hide them in the log
    return call('env_logs_start', req(r, { ...(r.service ? { service: r.service } : {}), ...(r.tail !== undefined ? { tail: r.tail } : {}), secrets }), 30000);
  });
  handle('jade:envLogsStop', async (p) => call('env_logs_stop', ev.envLogsStop(p), 15000));
  handle('jade:envAction', async (p) => {
    const r = ev.envAction(p);
    const extra = { action: r.action, ...(r.delete_data ? { delete_data: true } : {}) };
    if (r.action === 'up' || r.action === 'rebuild' || r.action === 'start' || r.action === 'restart') extra.secrets = await secretsForStart(r);
    const others = {};
    lastRows.filter((x) => x.root !== r.root && ['running', 'starting', 'partial', 'paused'].includes(x.state)).forEach((x) => {
      others[x.name] = { ports: (x.ports || []).map((q) => `${q.bind || '127.0.0.1'}:${q.host}:${q.container}${q.proto && q.proto !== 'tcp' ? '/' + q.proto : ''}`) };
    });
    if (Object.keys(others).length) extra.others = others;
    return call('env_action', req(r, extra), 900000);
  });
  handle('jade:envExec', async (p) => {
    const r = ev.envExec(p);
    const out = await call('env_exec_prefix', req(r, r.service ? { service: r.service } : {}), 30000);
    return { text: commandText(out.argv) + ' ' };
  });
  handle('jade:envConnections', async (p) => { const r = ev.envRoot(p); return call('env_connections', { root: r.root }, 20000); });
  handle('jade:envCopyConnection', async (p) => {
    const r = ev.envConnection(p);
    const rows = (await call('env_connections', { root: r.root }, 20000)).rows || [];
    const row = rows.find((x) => x.service === r.service);
    if (!row) throw new Error('That service has no connection string.');
    let url = row.url;
    let withPassword = false;
    if (row.needs_secret) {
      const pw = readSecret(r.root, row.needs_secret) || process.env[row.needs_secret];
      if (pw) { url = url.split('<password>').join(encodeURIComponent(pw)); withPassword = true; }
    }
    clipboard.writeText(url);
    return { copied: true, withPassword };
  });
  handle('jade:envImages', async () => call('env_images', { ...(engineOf({}) ? { engine: engineOf({}) } : {}) }, 60000));
  handle('jade:envImagesPrune', async () => call('env_images_prune', { ...(engineOf({}) ? { engine: engineOf({}) } : {}) }, 330000));
  handle('jade:envVolumes', async (p) => { const r = ev.envRoot(p); return call('env_volumes', req(r), 90000); });
  handle('jade:envVolumeRm', async (p) => { const r = ev.envVolume(p); return call('env_volume_rm', req(r, { name: r.name }), 90000); });

  handle('jade:envSecretsState', async (p) => ({ rows: await secretRows(ev.envRoot(p)), encryption: canEncrypt() }));
  handle('jade:envSecretSet', async (p) => { const r = ev.envSecret(p); if (r.value === undefined) throw new Error('invalid request: value is required'); putSecret(r.root, r.name, r.value); return { rows: await secretRows(r) }; });
  handle('jade:envSecretGenerate', async (p) => { const r = ev.envSecret(p); putSecret(r.root, r.name, generate()); return { rows: await secretRows(r) }; });
  handle('jade:envSecretClear', async (p) => { const r = ev.envSecret(p); dropSecret(r.root, r.name); return { rows: await secretRows(r) }; });

  handle('jade:envSettings', async (p) => {
    const r = ev.envSettings(p);
    if (r.agent !== undefined) { const a = { ...agentMap() }; if (r.agent) a[r.root] = true; else delete a[r.root]; writeSettings({ envAgent: a }); }
    if (r.engine !== undefined) writeSettings({ envEngine: r.engine });
    return { agent: agentMap()[r.root] === true, engine: readSettings().envEngine || '' };
  });
  handle('jade:envPrefs', async () => ({ engine: readSettings().envEngine || '' }));

  /** startSession hook: when "run Jade's commands inside the environment" is on and the container runs, the API agent's tools use the
   *  Docker runtime and bridge CLIs use `docker exec` (the engine checks the CLI exists in the image). Otherwise the host is kept. */
  async function applyToSession(sreq) {
    if (agentMap()[sreq.root] !== true) return;
    const note = (text) => { try { send('jade:event', { event: 'status', level: 'warn', text }); } catch { /* window gone */ } };
    try {
      const e = engineOf({});
      const r = await call('env_runtime', { root: sreq.root, ...(e ? { engine: e } : {}) }, 45000);
      if (r.runtime) { sreq.runtime = r.runtime; sreq.env_exec = { cli: e || 'docker', container: r.runtime.container, workdir: r.runtime.workdir }; return; }
      note(r.note || 'The environment is not running, so commands stay on this computer.');
    } catch (err) {
      note('Could not reach the environment (' + String(err.message || err).slice(0, 160) + '). Commands stay on this computer.');
    }
  }

  return { applyToSession, quoteArg, commandText, rows: () => lastRows };
}

module.exports = { register, quoteArg, commandText };
