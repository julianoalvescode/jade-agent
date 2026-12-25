'use strict';
// Jade Desktop main process. Owns the engine, every OS action and all validation. The renderer is sandboxed.
const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu, clipboard, nativeTheme, Notification, desktopCapturer, screen, globalShortcut } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Engine, findPython } = require('./lib/engine');
const v = require('./lib/validate');
const studioLib = require('./lib/studio');
const vl = require('./lib/learn');
const { allowExternal, isOwnPage } = require('./lib/urlallow');
const { redact, scrub } = require('./lib/redact');
const verify = require('./verify');
const { createScheduler } = require('./lib/scheduler');
const { randomUUID } = require('node:crypto');
const editorApi = require('./editor');
const artifactsApi = require('./artifacts');
editorApi.registerScheme(require('electron').protocol, [artifactsApi.SCHEME_DEF]); // before ready: the schemes the code editor frame and the artifact frames are served from
const mcp = require('./lib/mcp');
const mcpApply = require('./lib/mcpapply');
const conn = require('./lib/connectors');
const { createStore: createMcpStore } = require('./lib/mcpstore');

const DEV = process.argv.includes('--dev');
const SHOT_DIR = (process.argv.find((a) => a.startsWith('--capture-dir=')) || '').slice('--capture-dir='.length) || null;
const RENDERER = path.join(__dirname, '..', 'renderer', 'index.html');
const RENDERER_URL = pathToFileURL(RENDERER).toString();

app.setAppUserModelId('dev.jade.desktop');
nativeTheme.themeSource = 'dark';
// Single instance: a second launch focuses the first window.
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let engine = null;
let python = null;
let engineError = null;
let verifyPanes = null;
let reportsApi = null;
let gatewayApi = null;
let remoteApi = null; // remote hosts over ssh (src/remote.js)
let companionApi = null; // LAN phone page (src/companion.js)
let botsApi = null; // Jade Bots (src/bots.js)
let modelsApi = null;
let runtimeApi = null;
let envsApi = null;
let dbApi = null;
let studioApi = null;
let scheduler = null;
let anyAgents = null;
let devicesApi = null;
let appCtl = null;
let knowledgeApi = null;
let cliApi = null; // the Jade CLI page and the jade command (src/clitab.js)
let quickApi = null;
const pickedFiles = new Set();
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// -- settings (no secrets live here) ------------------------------------------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2));
  return next;
}

// UI preferences only (the renderer may read and write these keys, nothing else in the file)
const uiSettings = () => { const all = readSettings(); return Object.fromEntries(Object.keys(v.UI_SETTINGS).filter((k) => k in all).map((k) => [k, all[k]])); };

// -- scheduled tasks: stored in the settings file, run by their own headless engine while the app is open ------------
const readSchedules = () => (Array.isArray(readSettings().schedules) ? readSettings().schedules : []);
function startScheduler() {
  scheduler = createScheduler({
    read: readSchedules,
    write: (schedules) => writeSettings({ schedules }),
    exists: (folder) => fs.existsSync(folder) && fs.statSync(folder).isDirectory(),
    makeEngine: () => {
      if (!python) throw new Error('Python 3.10+ was not found.');
      return new Engine({ enginePath: enginePath(), python, cwd: app.getPath('home') });
    },
    changed: (s) => send('jade:event', { event: 'schedule_update', schedule: s }),
    // the renderer turns this into a bell entry and, while the window is not focused, the system notification (jade:notify)
    notify: (n) => {
      send('jade:event', { event: 'schedule_run', schedule_id: n.id, status: n.status, title: n.title, body: n.body });
      // Deliver to Telegram / Slack / Discord / Teams (src/gateway.js); the renderer shows the outcome as a toast
      if (gatewayApi && n.deliver && n.deliver !== 'desktop') gatewayApi.deliverTo(n.deliver, n.title, n.text || n.body).then((r) => send('jade:event', { event: 'schedule_delivery', schedule_id: n.id, target: n.deliver, ok: r.ok, error: r.error }));
    },
  });
  if (!SHOT_DIR) scheduler.start(); // the evidence tour must not start real runs on a timer
}

// -- engine ------------------------------------------------------------------
function enginePath() {
  // packaged: resources/engine/cli; dev: the repo's cli/ folder
  const packed = path.join(process.resourcesPath || '', 'engine', 'cli');
  return app.isPackaged && fs.existsSync(packed) ? packed : path.join(__dirname, '..', '..', 'cli');
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, scrub(payload));
}

async function startEngine() {
  engineError = null;
  python = findPython(readSettings().pythonPath || null);
  if (!python) { engineError = 'python-missing'; send('jade:engine', { state: 'python-missing' }); return false; }
  const home = app.getPath('home');
  engine = new Engine({ enginePath: enginePath(), python, cwd: home });
  engine.on('event', (ev) => { if (companionApi) companionApi.feed(ev); if (gatewayApi) gatewayApi.onEngineEvent(ev); send('jade:event', ev); });
  engine.on('exit', ({ code, stderr }) => {
    send('jade:engine', { state: 'stopped', code, detail: redact(String(stderr || '').trim().split('\n').slice(-3).join('\n')) });
    engine = null;
  });
  try {
    const ready = await engine.start();
    send('jade:engine', { state: 'ready', version: ready.version, python: python.version });
    return true;
  } catch (e) {
    engineError = String(e.message || e);
    send('jade:engine', { state: 'failed', detail: redact(engineError) });
    engine = null;
    return false;
  }
}

async function call(type, payload, timeoutMs) {
  if (remoteApi && remoteApi.routes(type)) return scrub(await remoteApi.call(type, payload, timeoutMs)); // a remote project is the open one
  if (!engine) throw new Error('The Jade engine is not running.');
  const reply = await engine.request(type, payload, timeoutMs);
  return scrub(reply);
}

// -- MCP servers: helpers ----------------------------------------------------------------
const { safeStorage } = require('electron');
const mcpStore = createMcpStore({
  read: readSettings, write: writeSettings,
  crypto: {
    available: () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
    encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')),
  },
});
let mcpCatalogCache = null;
async function mcpLoadCatalog(force) {
  if (mcpCatalogCache && !force && mcpCatalogCache.source === 'engine') return mcpCatalogCache;
  try {
    const r = await call('mcp_catalog', {}, 20000);
    const servers = mcp.normalizeCatalog(r && r.servers);
    if (!servers.length) throw new Error('the engine returned no servers');
    mcpCatalogCache = { servers, source: 'engine', error: '' };
  } catch (e) {
    mcpCatalogCache = { servers: mcp.FALLBACK_CATALOG, source: 'fallback', error: redact(String(e.message || e)).slice(0, 200) };
  }
  return mcpCatalogCache;
}
async function mcpEntry(id) {
  const custom = mcpStore.customs().find((c) => c.id === id);
  if (custom) return custom;
  const e = (await mcpLoadCatalog(false)).servers.find((s) => s.id === id);
  if (!e) throw new Error('Unknown MCP server.');
  return e;
}
const mcpPublic = (entry) => ({ ...entry, ...mcpStore.view(entry) });
async function mcpState(refresh) {
  const cat = await mcpLoadCatalog(refresh);
  const servers = [...cat.servers, ...mcpStore.customs()].map(mcpPublic);
  return { servers, source: cat.source, error: cat.error, encryption: mcpStore.canEncrypt(), targets: mcpStore.targets(), platform: process.platform };
}
// Servers saved and enabled, with their real values. Used for the config writers and for the Jade API backend (start_session).
async function mcpEnabled() {
  const out = [];
  for (const id of mcpStore.enabledIds()) {
    let entry; try { entry = await mcpEntry(id); } catch { continue; }
    const vals = mcpStore.values(id);
    if (mcp.missingRequired(entry, vals).length) continue;
    out.push({ entry, vals });
  }
  return out;
}
async function mcpServersForSession() {
  if (!mcpStore.targets().api) return [];
  try { return (await mcpEnabled()).map(({ entry, vals }) => mcp.resolveServer(entry, vals)); } catch { return []; }
}
function mcpRunner(cmd, args) {
  return new Promise((resolve, reject) => {
    require('node:child_process').execFile(cmd, args, { timeout: 30000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err && (err.code === 'ENOENT' || err.code === 'EINVAL' || err.code === 'EACCES')) { reject(err); return; }
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
async function mcpMakePlan(req) {
  const enabled = await mcpEnabled();
  const items = enabled.map(({ entry, vals }) => {
    const secret = new Set(mcp.secretNames(entry));
    const maskedVals = Object.fromEntries(Object.entries(vals).map(([k, x]) => [k, secret.has(k) ? mcp.SECRET_TEXT : x]));
    return {
      id: entry.id, secretNames: [...secret].filter((n) => vals[n]),
      lit: mcp.resolveServer(entry, vals), ref: mcp.resolveServer(entry, vals, { refs: true }),
      masked: mcp.resolveServer(entry, maskedVals), maskedRef: mcp.resolveServer(entry, maskedVals, { refs: true }),
    };
  });
  const secrets = enabled.flatMap(({ entry, vals }) => mcp.secretNames(entry).map((n) => vals[n]).filter(Boolean));
  const home = app.getPath('home');
  return mcpApply.buildPlan({
    targets: req.targets, applied: mcpStore.targets(), refs: req.refs, items, secrets, managed: (t) => mcpStore.managed(t), run: mcpRunner,
    paths: { codex: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'), kiro: path.join(home, '.kiro', 'settings', 'mcp.json') },
  });
}
const mcpPlanPublic = (plan) => ({ targets: plan.map((p) => p.pub) });

// -- IPC: one handler per action, payload validated first ---------------------
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, payload) => {
    if (!win || event.sender !== win.webContents || !isOwnPage(event.senderFrame.url, RENDERER_URL)) throw new Error('blocked sender');
    try {
      return { ok: true, value: await fn(payload) };
    } catch (e) {
      return { ok: false, error: redact(e instanceof v.ValidationError ? `invalid request: ${e.message}` : String(e.message || e)) };
    }
  });
}

function registerIpc() {
  verifyPanes = verify.register({ handle, getWin: () => win, send, readSettings, pickedFiles, userData: () => app.getPath('userData'), remote: () => remoteApi });
  reportsApi = require('./reports').register({ handle, getWin: () => win, call, readSettings, writeSettings, app, dialog, shell, BrowserWindow, autoPath: SHOT_DIR ? (name) => path.join(require('node:os').tmpdir(), 'jade-report-tour', name) : null });
  gatewayApi = require('./gateway').register({ handle, send, readSettings, writeSettings, safeStorage: require('electron').safeStorage, getPython: () => python, enginePath, home: () => app.getPath('home'), folderExists: (f) => fs.existsSync(f) && fs.statSync(f).isDirectory(),
  approve: (id, answer) => call('approve', { approval_id: id, answer }) });
  cliApi = require('./clitab').register({
    handle, send, readSettings, getPython: () => python, enginePath, home: () => app.getPath('home'), folderExists: (f) => fs.existsSync(f) && fs.statSync(f).isDirectory(),
    confirm: async (message, detail) => (await dialog.showMessageBox(win, { type: 'question', buttons: ['Continue', 'Cancel'], defaultId: 1, cancelId: 1, message, detail, noLink: true })).response === 0,
  });
  modelsApi = require('./models').register({ handle, call, readSettings, writeSettings });
  remoteApi = require('./remote').register({ handle, send, readSettings, writeSettings, enginePath });
  companionApi = require('./companion').register({ handle, send, readSettings, writeSettings, call, validate: v, rendererDir: path.join(__dirname, '..', 'renderer') });
  botsApi = require('./bots').register({
    handle, send, readSettings, writeSettings, call, timers: !SHOT_DIR, crypto: gatewayApi.cryptoFor(),
    makeEngine: () => { if (!python) throw new Error('Python 3.10+ was not found.'); return new Engine({ enginePath: enginePath(), python, cwd: app.getPath('home') }); },
    deliverTelegram: (title, text) => gatewayApi.deliverTo('telegram', title, text), folderExists: (f) => fs.existsSync(f) && fs.statSync(f).isDirectory(),
  });
  gatewayApi.onEvent((ev) => botsApi.onGatewayEvent(ev)); // `/task ...` from Telegram
  editorApi.register({ handle, call, readSettings, trash: (f) => shell.trashItem(f), remote: remoteApi }); // code editor: files, search, HEAD text
  runtimeApi = require('./runtime').register({ handle, getWin: () => win, call, readSettings, writeSettings, app, dialog, autoPath: SHOT_DIR ? (name) => path.join(require('node:os').tmpdir(), 'jade-runtime-tour', name) : null });
  studioApi = require('./studio').register({ handle, getWin: () => win, send, readSettings, writeSettings, pickedFiles, userData: () => app.getPath('userData'), dialog, preview: verifyPanes, models: modelsApi, gateway: gatewayApi });
  handle('jade:status', async () => ({
    engine: engine && engine.ready ? 'ready' : (engineError === 'python-missing' ? 'python-missing' : (engine ? 'starting' : 'stopped')),
    python: python ? python.version : null, pythonCmd: python ? [python.cmd, ...python.args].join(' ') : null, version: app.getVersion(), home: app.getPath('home'),
    lastRoot: readSettings().lastRoot || null, platform: process.platform, dev: DEV,
  }));
  handle('jade:restartEngine', async () => { if (engine) await engine.stop(); return startEngine(); });
  handle('jade:uplinks', async (p) => call('uplinks', v.rootOnly(p), 60000));
  handle('jade:doctor', async (p) => call('doctor', v.rootOnly(p), 60000));
  handle('jade:history', async (p) => call('history', v.history(p), 30000));
  handle('jade:startSession', async (p) => {
    const req = v.startSession(p);
    if (remoteApi.owns(req.root)) return call('start_session', { ...req, memory: false }, 120000); // the open remote project: the engine on the host
    remoteApi.useLocal(); // a local folder: chat requests go to the local engine again
    if (!fs.existsSync(req.root) || !fs.statSync(req.root).isDirectory()) throw new Error('That folder does not exist.');
    if (!/[\\/]worktrees[\\/]ws[\\/]/.test(req.root)) writeSettings({ lastRoot: req.root }); // a workspace worktree may be archived: do not reopen it at launch
    const servers = await mcpServersForSession();
    if (servers.length) req.mcp_servers = servers;
    Object.assign(req, modelsApi.sessionExtras(req, p)); // provider, model, keys and routes from Settings > Models
    req.runtime = runtimeApi.forRoot(req.root); // API backend only; the bridge CLIs keep running their own tools
    if (envsApi) await envsApi.applyToSession(req); // the project's environment, when the user turned that on (Environments > Settings)
    const knowledge = knowledgeApi.contextFor(req.root); // the project's instructions and knowledge files (Project settings)
    if (knowledge) req.project_context = knowledge;
    return call('start_session', req, 120000);
  });
  handle('jade:renameSession', async (p) => call('rename_session', v.renameSession(p)));
  handle('jade:deleteSession', async (p) => call('delete_session', v.deleteSession(p)));
  handle('jade:pinSession', async (p) => call('pin_session', v.pinSession(p)));
  handle('jade:notify', async (p) => {
    // a system notification only while the window is not focused; clicking it brings the window back
    const n = v.notify(p);
    if (!win || win.isFocused() || !Notification.isSupported()) return false;
    const note = new Notification({ title: n.title, body: redact(n.body), silent: false });
    note.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
    note.show();
    return true;
  });
  handle('jade:changes', async (p) => call('changes', v.changes(p), 20000));
  handle('jade:ls', async (p) => call('ls', v.ls(p), 20000));
  handle('jade:context', async () => call('context', {}, 10000));
  handle('jade:showFolder', async (p) => {
    // local path only: the saved project folder, or a file inside it. Nothing else is ever opened.
    const rel = v.showFolder(p).file;
    const root = readSettings().lastRoot;
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('There is no project folder.');
    if (!rel) { const err = await shell.openPath(root); if (err) throw new Error(err); return true; }
    const target = path.resolve(root, rel);
    const inside = path.relative(path.resolve(root), target);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('That file is outside the project.');
    if (!fs.existsSync(target)) throw new Error('That file no longer exists.');
    shell.showItemInFolder(target);
    return true;
  });
  handle('jade:send', async (p) => call('send', v.send(p), 30000));
  handle('jade:approve', async (p) => call('approve', v.approve(p)));
  handle('jade:cancel', async () => call('cancel', {}));
  handle('jade:setBackend', async (p) => call('set_backend', v.backend(p), 120000));
  handle('jade:setAgents', async (p) => call('set_agents', v.setAgents(p)));
  handle('jade:cancelAgent', async (p) => call('cancel_agent', v.cancelAgent(p)));
  handle('jade:reviewCommentSend', async (p) => call('review_comment_send', v.reviewComments(p), 30000));
  handle('jade:fileAccept', async (p) => call('file_accept', v.reviewFile(p), 30000));
  handle('jade:fileReject', async (p) => call('file_reject', v.reviewFile(p), 30000));
  handle('jade:agentMerge', async (p) => call('agent_merge', v.agentRef(p), 120000));
  handle('jade:agentDiscard', async (p) => call('agent_discard', v.agentRef(p), 60000));
  handle('jade:board', async () => call('board', {}, 20000));
  handle('jade:checkpoints', async () => call('checkpoints', {}, 10000));
  handle('jade:rewind', async (p) => call('rewind', v.rewind(p), 60000));
  handle('jade:steer', async (p) => call('steer', v.textOnly(p), 15000));
  handle('jade:sideAsk', async (p) => call('side_ask', v.textOnly(p), 15000));
  handle('jade:compare', async (p) => call('compare', v.compare(p), 30000));
  handle('jade:setAutoReview', async (p) => call('set_auto_review', v.autoReview(p)));
  require('./workspaces').register({ handle, call, pickedFiles });
  const projectsApi = require('./projects').register({ handle, call, readSettings, writeSettings, shell }); // the Projects rail: saved projects and groups
  envsApi = require('./envs').register({ handle, call, send, readSettings, writeSettings, safeStorage: require('electron').safeStorage, clipboard, projects: () => projectsApi.list() }); // Environments: Docker / Podman per project // worktree workspaces and dropped files
  dbApi = require('./db').register({ handle, call, readSettings, writeSettings, safeStorage: require('electron').safeStorage, userData: () => app.getPath('userData'), dialog, getWin: () => win, onQuit: (fn) => app.on('will-quit', fn),
    forbidden: () => [app.getAppPath(), path.dirname(process.execPath), process.resourcesPath, path.join(__dirname, '..')], autoPath: SHOT_DIR ? (name) => path.join(require('node:os').tmpdir(), 'jade-db-tour', name) : null }); // Database: browse, query and edit databases
  knowledgeApi = require('./knowledge').register({ handle, readSettings, writeSettings, getWin: () => win, dialog, projects: projectsApi }); // Project settings: instructions and knowledge files
  artifactsApi.register({ handle, getWin: () => win, dialog, protocol: require('electron').protocol }); // Artifacts panel: sandboxed frames and Download
  require('./claude').register({ handle, call }); // conversation branches and the session manager
  quickApi = require('./quickentry').register({ handle, getWin: () => win, send, readSettings, writeSettings, app, BrowserWindow, globalShortcut, desktopCapturer, screen, ipcMain, pickedFiles, tour: !!SHOT_DIR }); // quick entry, screen capture, shortcuts
  require('./recall').register({ handle, call }); // cross-session recall: search, summarize, rebuild, setting
  devicesApi = require('./devices').register({ handle, getWin: () => win, send, readSettings, writeSettings, userData: () => app.getPath('userData'), dialog, pickedFiles, desktopCapturer, screen, globalShortcut, BrowserWindow }); // emulators, simulators, computer use
  require('./nano').register({ handle, call }); // nano bots: tiny helpers that run small tasks on any AI
  require('./pacing').register({ handle, call, getGateway: () => gatewayApi }); // pacing: weekly limit budget, alerts, Economy mode
  require('./api').register({ handle, readSettings, writeSettings, safeStorage: require('electron').safeStorage, userData: () => app.getPath('userData'), dialog, getWin: () => win }); // API client: send requests to the project's back end
  appCtl = require('./appctl').register({ handle, getWin: () => win, send, readSettings, writeSettings, userData: () => app.getPath('userData'), pickedFiles }); // the agent drives the app (ADR 0004)
  anyAgents = require('./anyagents').register({ handle, call, getWin: () => win, send, version: app.getVersion(), extraHandlers: devicesApi.handlers });
  Object.assign(anyAgents.handlers, appCtl.handlers); // the same channel carries the agent's app-control actions // usage, accounts, Custom CLI, `jade app` channel
  handle('jade:schedulesList', async () => scheduler.list());
  handle('jade:scheduleSave', async (p) => {
    const s = v.schedule(p);
    if (!fs.existsSync(s.root) || !fs.statSync(s.root).isDirectory()) throw new Error('That folder does not exist.');
    const list = readSchedules();
    const at = list.findIndex((x) => x.id === s.id);
    // saving starts the schedule from now: an edited time never fires for a slot that has already passed
    if (s.id) {
      if (at < 0) throw new Error('That schedule no longer exists.');
      list[at] = { ...s, createdAt: Date.now(), lastRun: list[at].lastRun };
    } else {
      if (list.length >= v.MAX_SCHEDULES) throw new Error(`You can keep up to ${v.MAX_SCHEDULES} schedules.`);
      list.push({ ...s, id: randomUUID(), createdAt: Date.now() });
    }
    writeSettings({ schedules: list });
    return scheduler.list();
  });
  handle('jade:scheduleDelete', async (p) => {
    const { id } = v.scheduleId(p);
    if (scheduler.isRunning(id)) throw new Error('This schedule is running. Wait for it to finish.');
    writeSettings({ schedules: readSchedules().filter((x) => x.id !== id) });
    return scheduler.list();
  });
  handle('jade:scheduleRunNow', async (p) => { scheduler.runNow(v.scheduleId(p).id); return scheduler.list(); });
  handle('jade:setAccess', async (p) => call('set_access', v.access(p)));
  handle('jade:rememberBackend', async (p) => call('remember_backend', v.remember(p)));
  handle('jade:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a project folder', properties: ['openDirectory'], defaultPath: readSettings().lastRoot || app.getPath('home') });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('jade:pickFiles', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Attach file paths (only the path is sent)', properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return [];
    const picked = r.filePaths.slice(0, 20);
    picked.forEach((f) => pickedFiles.add(path.resolve(f)));
    return picked;
  });
  handle('jade:imageData', async (p) => {
    // thumbnails for files the user picked in this session only; local read, returned as a data: URL (no network)
    const file = path.resolve(v.imagePath(p));
    if (!pickedFiles.has(file)) throw new Error('That file was not attached in this session.');
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_IMAGE_BYTES) throw new Error('Image is missing or larger than 5 MB.');
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext];
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  });
  handle('jade:pickPython', async () => {
    const r = await dialog.showOpenDialog(win, { title: process.platform === 'win32' ? 'Choose python.exe' : 'Choose python3', properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'Python', extensions: ['exe'] }] : [] });
    if (r.canceled) return null;
    const s = v.settings({ pythonPath: r.filePaths[0] });
    writeSettings(s);
    return s.pythonPath;
  });
  handle('jade:openExternal', async (p) => {
    const url = allowExternal(p && p.url);
    if (!url) throw new Error('This link is not on the allowlist.');
    await shell.openExternal(url);
    return true;
  });
  handle('jade:memoryList', async (p) => call('memory_list', v.memoryList(p), 60000));
  handle('jade:memorySearch', async (p) => call('memory_search', v.memorySearch(p), 60000));
  handle('jade:skillsList', async (p) => call('skills_list', v.rootOnly(p), 30000));
  handle('jade:skillRead', async (p) => call('skill_read', v.skillRead(p), 30000));
  // Learning loop (cli/jade_cli/serve_learn.py): candidate skills, skill patches, memory suggestions, the user profile. Nothing goes live without an approve.
  const learnRoot = (p) => ({ ...(readSettings().lastRoot ? { root: readSettings().lastRoot } : {}), ...p });
  handle('jade:learnCandidates', async (p) => call('learn_candidates', learnRoot(vl.rootOnly(p)), 30000));
  handle('jade:learnEdit', async (p) => call('learn_edit', learnRoot(vl.candidateEdit(p)), 30000));
  handle('jade:learnApprove', async (p) => call('learn_approve', learnRoot(vl.candidate(p)), 30000));
  handle('jade:learnReject', async (p) => call('learn_reject', learnRoot(vl.candidate(p)), 30000));
  handle('jade:skillPatchList', async (p) => call('skill_patch_list', learnRoot(vl.rootOnly(p)), 30000));
  handle('jade:skillPatchApprove', async (p) => call('skill_patch_approve', learnRoot(vl.patchId(p)), 30000));
  handle('jade:skillPatchReject', async (p) => call('skill_patch_reject', learnRoot(vl.patchId(p)), 30000));
  handle('jade:memorySuggest', async () => call('memory_suggest', {}, 30000));
  handle('jade:memorySave', async (p) => call('memory_save', learnRoot(vl.memorySave(p)), 60000));
  handle('jade:profileGet', async () => call('profile_get', {}, 20000));
  handle('jade:profileSet', async (p) => call('profile_set', vl.profile(p), 20000));
  handle('jade:learnSettings', async (p) => call('learn_settings', vl.settings(p), 20000));
  // Connections: GitHub through the user's own `gh` login, Azure DevOps with a token the engine reads from an environment variable.
  // Only the NAME of that variable (plus org and project) is stored in settings; this process never reads the token.
  const connectRoot = (p) => ({ ...(readSettings().lastRoot ? { root: readSettings().lastRoot } : {}), ...v.rootOnly(p) });
  const adoConn = () => {
    const s = readSettings();
    return { ...(s.adoPatEnv ? { pat_env: s.adoPatEnv } : {}), ...(s.adoOrg ? { org: s.adoOrg } : {}), ...(s.adoProject ? { project: s.adoProject } : {}) };
  };
  handle('jade:ghStatus', async (p) => call('gh_status', connectRoot(p), 60000));
  handle('jade:ghChecks', async (p) => call('gh_checks', connectRoot(p), 60000));
  handle('jade:ghPrCreate', async (p) => { const r = v.ghPrCreate(p); return call('gh_pr_create', { ...connectRoot({ root: r.root }), ...r }, 90000); });
  handle('jade:adoStatus', async (p) => call('ado_status', { ...connectRoot(p), ...adoConn() }, 20000));
  handle('jade:adoWorkItem', async (p) => call('ado_work_item', { ...connectRoot(), ...adoConn(), ...v.adoWorkItem(p) }, 40000));
  handle('jade:adoMyItems', async () => call('ado_my_items', { ...connectRoot(), ...adoConn() }, 60000));
  handle('jade:adoPrStatus', async (p) => call('ado_pr_status', { ...connectRoot(), ...adoConn(), ...v.adoPrStatus(p) }, 60000));
  // Jira, Figma and Datadog: the credentials are the settings of the matching MCP server in the encrypted store above. They are read
  // here, sent to the engine with each request and never returned to the page; the engine keeps nothing.
  const connEntry = async (tool) => { try { return await mcpEntry(conn.TOOLS[tool].server); } catch { return conn.minimalEntry(tool); } };
  const connCreds = (tool) => {
    const r = conn.credsFor(tool, mcpStore.values(conn.TOOLS[tool].server));
    if (r.missing.length) throw new Error(`${conn.TOOLS[tool].name} is not configured: fill in ${r.missing.join(', ')} with Configure.`);
    return r.creds;
  };
  handle('jade:connectState', async (p) => {
    const cat = await mcpLoadCatalog(!!(p && p.refresh === true));
    const tools = {};
    for (const t of conn.TOOL_IDS) {
      const entry = await connEntry(t);
      tools[t] = conn.describe(t, mcpStore.view(entry), mcpStore.values(conn.TOOLS[t].server));
    }
    const others = [...cat.servers, ...mcpStore.customs()].filter((s) => !conn.MAPPED_SERVERS.has(s.id)).map(mcpPublic).filter((s) => s.enabled)
      .map((s) => ({ id: s.id, name: s.name, vendor: s.vendor, transport: s.transport, status: s.status, error: s.error }));
    return { tools, others, encryption: mcpStore.canEncrypt() };
  });
  handle('jade:connectSave', async (p) => {
    const r = v.connectSave(p);
    const entry = await connEntry(r.tool);
    const input = conn.saveInput(r.tool, r.values, r.clear);
    const old = mcpStore.rec(entry.id);
    mcpStore.save(entry, { enabled: !!(old && old.enabled), values: input.values, clear: input.clear });
    return conn.describe(r.tool, mcpStore.view(entry), mcpStore.values(entry.id));
  });
  handle('jade:jiraStatus', async () => call('jira_status', connCreds('jira'), 30000));
  handle('jade:jiraIssue', async (p) => call('jira_issue', { ...connCreds('jira'), ...v.jiraIssue(p) }, 40000));
  handle('jade:jiraMyIssues', async () => call('jira_my_issues', connCreds('jira'), 40000));
  handle('jade:figmaStatus', async () => call('figma_status', connCreds('figma'), 30000));
  handle('jade:figmaFile', async (p) => call('figma_file', { ...connCreds('figma'), ...v.figmaFile(p) }, 60000));
  handle('jade:figmaAttach', async (p) => {
    const dir = path.join(app.getPath('userData'), 'attachments');
    fs.mkdirSync(dir, { recursive: true });
    const r = await call('figma_image', { ...connCreds('figma'), ...v.figmaFile(p), dest_dir: dir }, 90000);
    pickedFiles.add(path.resolve(r.path)); // so the thumbnail (imageData) may show it
    return { path: r.path };
  });
  handle('jade:datadogStatus', async () => call('datadog_status', connCreds('datadog'), 30000));
  handle('jade:datadogMonitors', async () => call('datadog_monitors', connCreds('datadog'), 40000));
  handle('jade:datadogLogs', async (p) => call('datadog_logs', { ...connCreds('datadog'), ...v.datadogLogs(p) }, 40000));
  // MCP servers: catalog from the engine, values in this process (secrets encrypted with safeStorage), config files written here.
  // The renderer only receives public views (set / not set, last 4 characters); resolved servers never leave this process
  // except to the engine (mcp_test, start_session) and the config files the user confirmed.
  handle('jade:mcpState', async (p) => mcpState(p && p.refresh === true));
  handle('jade:mcpSave', async (p) => {
    const r = v.mcpSave(p);
    const entry = await mcpEntry(r.id);
    mcpStore.save(entry, r);
    return mcpPublic(entry);
  });
  handle('jade:mcpCustomSave', async (p) => {
    const r = v.mcpCustom(p);
    const entry = mcp.customEntry(r);
    if (!entry) throw new v.ValidationError('this server is not valid');
    if (!p.id && mcpStore.rec(r.id)) throw new v.ValidationError('a custom server with this name already exists');
    const names = entry.env.map((f) => f.name);
    const values = {};
    r.rows.forEach((row, i) => { if (row.value !== '') values[names[i]] = row.value; });
    mcpStore.save(entry, { enabled: r.enabled, values });
    return mcpPublic(entry);
  });
  handle('jade:mcpRemove', async (p) => { const { id } = v.mcpId(p); mcpStore.remove(id); return true; });
  handle('jade:mcpTest', async (p) => {
    const r = v.mcpTest(p);
    const entry = await mcpEntry(r.id);
    const vals = { ...mcpStore.values(r.id), ...Object.fromEntries(Object.entries(r.values).filter(([, x]) => x !== '')) };
    const missing = mcp.missingRequired(entry, vals);
    if (missing.length) return { ok: false, tools: [], error: `Fill in ${missing.join(', ')} first.` };
    const secrets = Object.values(vals);
    const clean = (s, n) => mcp.maskText(redact(String(s || '')), secrets).slice(0, n);
    let reply;
    try { reply = await call('mcp_test', { server: mcp.resolveServer(entry, vals) }, 40000); } catch (e) { reply = { ok: false, error: String(e.message || e) }; }
    const out = {
      ok: !!(reply && reply.ok), error: clean(reply && reply.error, 600),
      tools: (reply && Array.isArray(reply.tools) ? reply.tools : []).slice(0, 200).map((t) => ({ name: clean(t && t.name, 120), description: clean(t && t.description, 300) })),
    };
    if (mcpStore.rec(r.id)) mcpStore.setTest(r.id, out.ok, out.error);
    return out;
  });
  handle('jade:mcpDocs', async (p) => {
    const { id } = v.mcpId(p);
    const entry = await mcpEntry(id);
    const url = mcp.docsUrl(entry && entry.docs_url);
    if (!url) throw new Error('This server has no documentation link.');
    if (!allowExternal(url)) {
      const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Open in browser', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Open documentation', message: 'Open this link in your browser?', detail: url });
      if (r.response !== 0) return false;
    }
    await shell.openExternal(url);
    return true;
  });
  handle('jade:mcpPlan', async (p) => mcpPlanPublic(await mcpMakePlan(v.mcpPlan(p))));
  handle('jade:mcpApply', async (p) => {
    const req = v.mcpApply(p);
    const plan = await mcpMakePlan(req);
    const results = await mcpApply.runPlan(plan);
    const applied = { ...mcpStore.targets() };
    for (const r of results) {
      if (!r.ok) continue;
      applied[r.target] = !!req.targets[r.target];
      if (r.managed) mcpStore.setManaged(r.target, r.managed);
      else if (r.target !== 'api' && !req.targets[r.target]) mcpStore.setManaged(r.target, []);
    }
    mcpStore.setTargets(applied);
    return { results: results.map((r) => ({ target: r.target, label: r.label, ok: r.ok, error: r.error, errors: r.errors, wrote: r.wrote, removed: r.removed, skipped: r.skipped, backup: r.backup ? path.basename(r.backup) : '' })), targets: mcpStore.targets() };
  });
  handle('jade:settingsGet', async () => uiSettings());
  handle('jade:settingsSet', async (p) => { writeSettings(v.uiSettings(p)); return uiSettings(); });
  handle('jade:copy', async (p) => {
    if (!p || typeof p.text !== 'string' || p.text.length > 500000) throw new v.ValidationError('text must be a string');
    clipboard.writeText(p.text);
    return true;
  });
  handle('jade:capture', async (p) => {
    // debug only: saves a PNG of the window for docs and evidence (enabled with --capture-dir=<folder>)
    if (!SHOT_DIR) throw new Error('capture is off');
    const name = String(p && p.name || '');
    if (!/^[a-z0-9-]{1,40}$/.test(name)) throw new v.ValidationError('bad name');
    const img = await win.webContents.capturePage();
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, name + '.png');
    fs.writeFileSync(file, img.toPNG());
    return file;
  });
}

// -- window and hardening ------------------------------------------------------
function harden() {
  const ses = session.defaultSession;
  // the microphone (audio only, the app's own page only) is the one permission ever granted: dictation. Everything else stays denied.
  const mainWc = (wc) => !!win && !win.isDestroyed() && wc === win.webContents;
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(studioLib.allowPermission(perm, details, mainWc(wc))));
  ses.setPermissionCheckHandler((wc, perm, _origin, details) => studioLib.allowPermission(perm, details, mainWc(wc)));
  ses.webRequest.onBeforeRequest((details, cb) => {
    // only the app's own files load; everything else (http, https, ws) is cancelled
    const ok = details.url.startsWith('file:') || details.url.startsWith('devtools:') || details.url.startsWith('data:image/') || details.url.startsWith('jade-editor://app/') || details.url.startsWith('jade-artifact://a/');
    cb({ cancel: !ok });
  });
  require('./studio').getPdfSession(); // the PDF preview has its own session too
  verify.getPreviewSession(); // the preview pane has its own session and its own (local-only) rules in verify.js
  app.on('web-contents-created', (_e, contents) => {
    if (verify.isPreviewSession(contents.session) || require('./studio').isPdfSession(contents.session)) return;
    contents.setWindowOpenHandler(({ url }) => {
      const safe = allowExternal(url);
      if (safe) shell.openExternal(safe);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (e, url) => { if (!isOwnPage(url, RENDERER_URL)) e.preventDefault(); });
    contents.on('will-redirect', (e, url) => { if (!isOwnPage(url, RENDERER_URL)) e.preventDefault(); });
    contents.on('will-attach-webview', (e) => e.preventDefault());
  });
}

// the window's first paint: the saved theme's background, not a fixed navy
function startBackground() {
  const st = require('./lib/themestate').resolveState(readSettings(), nativeTheme.shouldUseDarkColors);
  const t = st.themes.find((x) => x.id === st.effective) || st.themes[0];
  return require('../renderer/themes-core').resolveColors(t).win;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 880, minHeight: 600, show: false, backgroundColor: startBackground(), title: 'Jade',
    // packaged builds have no build/ folder: the icon ships in renderer/assets (copied by prepare-assets.js)
    icon: path.join(__dirname, '..', 'renderer', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'), autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: DEV,
      navigateOnDragDrop: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  if (SHOT_DIR) win.webContents.on('console-message', (e) => console.log('[renderer]', e.level, e.message));
  win.loadFile(RENDERER);
  win.on('closed', () => { if (quickApi) quickApi.destroy(); if (verifyPanes) verifyPanes.destroy(); if (studioApi) studioApi.destroy(); if (devicesApi) devicesApi.destroy(); win = null; });
}

// -- evidence tour (only with --capture-dir and --tour): drives the real UI and saves screenshots -------------------
const TOUR_ROOT = (process.argv.find((a) => a.startsWith('--tour-root=')) || '').slice('--tour-root='.length) || null;
const TOUR_BACKEND = (process.argv.find((a) => a.startsWith('--tour-backend=')) || '').slice('--tour-backend='.length) || 'codex';
const TOUR_PROMPTS = [
  'Reply with exactly: JADE ONLINE',
  'Do a tiny read-only team check of the VERSION file in this repo. Print each marker alone on its own line, with no code fences: '
  + 'first JADE-PHASE: 0, then JADE-PHASE: 3, then one JADE-CRITIQUE line with a JSON object answering "Does the rule make sense?" and '
  + '"How do we prove it?", then JADE-PHASE: 7, then one JADE-VERDICT line with a JSON array of two rows (role, question, verdict, evidence, '
  + 'state) using PASS and N/A. Then one short sentence.',
];
// Evidence only: a few saved sessions (several days, one pinned) so the sessions list has something to group.
function sampleTranscript() {
  const m = (role, content) => ({ t: '2026-06-17T09:00:00', role, content: JSON.stringify(content) });
  return [m('user', 'The login redirect sends people to the home page. Fix it.'),
    m('assistant', 'The redirect ignored the `next` parameter. I now read it, check it is a local path, and fall back to the dashboard.\n\n- `auth/redirect.ts`: reads `next`\n- one test added'),
    m('user', 'Add a test for an external URL.'),
    m('assistant', 'Added: an external `next` is ignored and the user lands on the dashboard.')];
}
function seedSessions() {
  const cfg = process.env.JADE_CONFIG_DIR;
  if (!cfg) return;
  const dir = path.join(cfg, 'history');
  fs.mkdirSync(dir, { recursive: true });
  const pad = (n) => String(n).padStart(2, '0');
  const rows = [[0, 'Fix the login redirect', 'web-app'], [1, 'Review the billing PR', 'billing'], [3, 'Plan the API migration', 'api'], [20, 'Tidy the docs site', 'docs'], [30, 'Spike: offline cache', 'web-app']];
  const ids = rows.map(([ago, title, project], i) => {
    const d = new Date(Date.now() - ago * 86400000 - i * 3600000);
    const id = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}00`;
    const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ title, status: 'done', project, time, transcript: i === 0 ? sampleTranscript() : [] }));
    return id;
  });
  fs.writeFileSync(path.join(cfg, 'sessions_meta.json'), JSON.stringify({ pinned: [ids[2]] }));
}
// sessions tour: opening a saved session must keep the live chat; Continue starts a live session seeded with it
async function tourSessions(js, until, shot) {
  const fail = (m) => console.error('[tour] failed: sessions: ' + m);
  const settle = () => js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 600))))');
  const open = "(() => { const b = Array.from(document.querySelectorAll('#history .sx-main')).find((x) => x.querySelector('.h-title').textContent === 'Fix the login redirect'); if (b) b.click(); return !!b; })()";
  const live = "document.getElementById('chat').children.length";
  const before = await js(live);
  await js('window.jadeApp.actions.loadHistory()');
  await until("document.querySelectorAll('#history .sx-row').length >= 5", 10000);
  if (!(await js(open))) return fail('seeded row not found');
  await until("!document.getElementById('past').hidden", 10000);
  if (!(await js("document.getElementById('chat').hidden")) || (await js(live)) !== before) fail('the live chat changed when a saved session opened');
  await settle();
  await shot('sessions-switch');
  // regression: avatars in a saved transcript must keep an explicit size (they once filled the whole chat)
  const big = await js("Array.from(document.querySelectorAll('#past-body .msg-jade > .art, #past-body .msg-jade > .avatar')).filter((n) => { const r = n.getBoundingClientRect(); return r.width > 64 || r.height > 64; }).length");
  if (big) fail('an avatar in the saved session is larger than 64px');
  if (!(await js("document.querySelectorAll('#past-body .msg-jade > .art, #past-body .msg-jade > .avatar').length > 0"))) fail('the saved session shows no avatar');
  await shot('avatar-old-session');
  await js("document.getElementById('past-back').click()");
  if ((await js("document.getElementById('chat').hidden")) || (await js(live)) !== before) fail('Back did not restore the live chat as it was');
  if (!(await js("document.querySelectorAll('#history .sx-row').length >= 5"))) fail('the session list emptied after a click');
  if (!(await js(open)) || !(await until("!document.getElementById('past').hidden", 10000))) return fail('a saved session did not open a second time');
  await js("document.getElementById('past-continue').click()");
  if (!(await until("Array.from(document.querySelectorAll('#chat .status-line')).some((n) => n.textContent.startsWith('Continued from'))", 25000))) {
    return fail('Continue did not start a session: ' + (await js("document.getElementById('toast').textContent")));
  }
  if (!(await js("document.getElementById('past').hidden"))) fail('the saved view stayed open after Continue');
  await settle();
  await shot('sessions-continue');
}
// pages tour: seeds two memory entries (through the real memory script), then shows Memory, Skills and Settings
async function tourPages(js, until, shot) {
  if (TOUR_ROOT && python) {
    const script = path.join(__dirname, '..', '..', 'skills', 'jade-memory', 'scripts', 'memory.py');
    const add = (kind, title, body) => { try { require('node:child_process').execFileSync(python.cmd, [...python.args, script, 'add', kind, title, '--body', body, '--source', 'tour'], { cwd: TOUR_ROOT, stdio: 'ignore', timeout: 20000 }); } catch { /* the page then shows its empty state */ } };
    add('decision', 'Keep the engine stdlib-only', 'The desktop app talks to a Python engine over JSON lines. No third-party Python packages, so the installer stays small and the supply chain short.');
    add('lesson', 'Run the doctor before blaming the AI', 'Most failed sessions came from a missing login or an old Python, not from the model.');
  }
  await js("window.jadeApp.openPage('memory')");
  await until("document.querySelectorAll('.mem-card').length >= 1", 30000);
  await shot('pages-memory');
  await js("window.jadeApp.openPage('skills')");
  await until("document.querySelectorAll('.skill-card').length >= 1", 30000);
  await shot('pages-skills');
  await js("window.jadeApp.openPage('settings', { tab: 'engine' })");
  await until("document.querySelector('.tab-panel .set-actions')", 10000);
  await js("document.querySelectorAll('.tab-panel .set-actions .btn')[2].click()");
  await until("document.querySelectorAll('.doctor tbody tr').length > 3", 60000);
  await shot('5-settings');
  await js("window.jadeApp.openPage('settings', { tab: 'appearance' })");
  await shot('pages-appearance');
  await js("window.jadeApp.closePage()");
}

// agents tour: the engine part is built separately, so this feeds the renderer engine-shaped events (like the chat tour above)
async function tourAgents(js, until, shot, sleep) {
  const ev = (o) => js('window.jadeApp.handleEvent(' + JSON.stringify(o) + ')');
  await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
  await ev({ event: 'session', backend: TOUR_BACKEND, access: 'read', model: 'tour-model', memory: 'off', agents_mode: 'parallel', agents_max: 3 });
  await until("document.querySelector('[data-agents-mode=\"parallel\"]').getAttribute('aria-checked') === 'true' && !document.getElementById('agents-max').hidden", 5000);
  await shot('agents-switch');
  await js("(() => { const a = window.jadeApp; a.addUser('Review the desktop app in three parts and fix what is small.', []); a.state.busy = true; a.renderTop(); })()");
  await ev({ event: 'agents_plan', agents: [
    { agent_id: 'a1', label: 'Renderer review', task: 'Read desktop/renderer and list UI problems. Read only.', write: false },
    { agent_id: 'a2', label: 'Main process review', task: 'Read desktop/src and check the IPC validation.', write: false },
    { agent_id: 'a3', label: 'Fix small issues', task: 'Fix the typos found in desktop/renderer/app.js.', write: true }] });
  const dir = path.join(TOUR_ROOT || '.', '.jade-worktrees');
  for (const [id, label] of [['a1', 'Renderer review'], ['a2', 'Main process review'], ['a3', 'Fix small issues']]) await ev({ event: 'agent_start', agent_id: id, label, workdir: path.join(dir, id) });
  await ev({ event: 'agent_tool', agent_id: 'a1', name: 'read_file', detail: 'desktop/renderer/app.js' });
  await ev({ event: 'agent_text', agent_id: 'a2', text: '## IPC check\n\nEvery handler validates its payload.\n\n- `send`: text length is capped\n- `approve`: id must be a positive integer\n' });
  await ev({ event: 'agent_tool', agent_id: 'a2', name: 'grep', detail: "handle('jade:" });
  await ev({ event: 'agent_tool', agent_id: 'a3', name: 'edit_file', detail: 'desktop/renderer/app.js' });
  await ev({ event: 'approval_request', approval_id: 9998, agent_id: 'a3', prompt: 'Edit desktop/renderer/app.js? [y]es [n]o', choices: ['y', 'a', 'n'] });
  await js("document.querySelectorAll('.ag-toggle')[1].click()");
  await sleep(2600);
  await js("(() => { const c = document.getElementById('chat'); const k = document.querySelector('.ag-card'); c.scrollTop = k.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - 16; })()");
  await shot('agents-running');
  await ev({ event: 'agent_done', agent_id: 'a1', status: 'done', text: 'Found **two** small UI problems: a missing label and a tight gap.', detail: '', elapsed_ms: 14200, changed_files: [] });
  await ev({ event: 'agent_done', agent_id: 'a2', status: 'done', text: '## IPC check\n\nEvery handler validates its payload.\n\n- `send`: text length is capped\n- `approve`: id must be a positive integer\n', detail: '', elapsed_ms: 21000, changed_files: [] });
  await ev({ event: 'agent_done', agent_id: 'a3', status: 'error', text: 'Stopped: the edit was not approved.', detail: 'edit rejected', elapsed_ms: 9100, changed_files: ['desktop/renderer/app.js'] });
  await ev({ event: 'agents_done', count: 3, ok: 2, failed: 1 });
  await ev({ event: 'text_delta', text: 'Two of three sub-agents finished. The renderer has two small UI problems; the IPC handlers all validate input. The fix agent stopped because the edit was rejected.' });
  await ev({ event: 'done', status: 'done', text: '', detail: '' });
  await js("document.getElementById('panel-toggle').click()");
  await js("document.getElementById('panel-tab-agents').click()");
  await until("document.querySelectorAll('#panel .pa-item').length === 3", 5000);
  await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
  await shot('agents-done');
  await js("document.getElementById('panel-toggle').click()");
  await ev({ event: 'session', backend: TOUR_BACKEND, access: 'read', model: 'tour-model', memory: 'off', agents_mode: 'single', agents_max: 3 });
}

// review tour: line comments in the panel diff, merge and discard of write sub-agents, and the Board (engine-shaped events feed the agents)
async function tourReview(js, until, shot, sleep) {
  const ev = (o) => js('window.jadeApp.handleEvent(' + JSON.stringify(o) + ')');
  await js("document.getElementById('panel-toggle').click()");
  await js("document.getElementById('panel-tab-changes').click()");
  await until("document.querySelectorAll('#panel .file-row').length > 0", 15000);
  await js("(() => { const r = Array.from(document.querySelectorAll('#panel .file-row')).find((b) => /app\\.js/.test(b.textContent)) || document.querySelector('#panel .file-row'); r.click(); })()");
  await until("document.querySelectorAll('#panel .rv-num').length > 1", 15000);
  const type = (text, enter) => js(`(() => { const t = document.querySelector('.rv-editor .rv-text'); t.value = ${JSON.stringify(text)}; ${enter ? "t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))" : ''} })()`);
  await js("Array.from(document.querySelectorAll('#panel .rv-num'))[1].click()");
  await type('Why 3? Keep the constant named so the next reader sees the intent.', true);
  await js("Array.from(document.querySelectorAll('#panel .rv-num'))[2].click()");
  await type('Add a test for c.', false);
  await sleep(1500);
  await shot('review-comments');
  await js("document.querySelector('.rv-editor .btn-primary').click()");
  await js("window.jadeApp.review.clear()");
  // write agents that finished with files in their own worktree
  const dir = path.join(TOUR_ROOT || '.', '.jade-worktrees');
  await js("window.jadeApp.addUser('Split the cleanup: tests, typos and docs.', [])");
  await ev({ event: 'agents_plan', agents: [
    { agent_id: 'a4', label: 'Add tests', task: 'Add unit tests for the parser.', write: true },
    { agent_id: 'a5', label: 'Fix typos', task: 'Fix typos in the docs.', write: true },
    { agent_id: 'a6', label: 'Update docs', task: 'Update docs/desktop.md.', write: true }] });
  for (const [id, label] of [['a4', 'Add tests'], ['a5', 'Fix typos'], ['a6', 'Update docs']]) await ev({ event: 'agent_start', agent_id: id, label, workdir: path.join(dir, id) });
  await ev({ event: 'agent_done', agent_id: 'a4', status: 'done', text: 'Added **4** tests for the parser.', detail: '', elapsed_ms: 31000, changed_files: ['tests/test_parser.py', 'src/parser.py'] });
  await ev({ event: 'agent_done', agent_id: 'a5', status: 'done', text: 'Fixed 3 typos.', detail: '', elapsed_ms: 12000, changed_files: ['docs/desktop.md'] });
  await ev({ event: 'agent_review', agent_id: 'a5', state: 'merged', files: ['docs/desktop.md'], detail: '1 file applied and staged in the project' });
  await js("document.getElementById('panel-tab-agents').click()");
  await until("document.querySelectorAll('#panel .pa-item').length >= 6", 5000);
  await js("(() => { const c = document.getElementById('chat'); const k = Array.from(document.querySelectorAll('.ag-card')).pop(); c.scrollTop = k.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - 16; })()");
  await js("(() => { const k = Array.from(document.querySelectorAll('.ag-card')).pop(); k.querySelector('.rv-agent.on .btn-primary').click(); })()");
  await sleep(1500);
  await shot('review-agent-merge');
  await js("document.querySelectorAll('.rv-agent .rv-ask').forEach((q) => q.parentNode.querySelector('.btn-ghost').click())");
  // the board: a running agent, an approval waiting, two agents to review, a merged one and the saved chats
  await ev({ event: 'approval_request', approval_id: 9997, agent_id: 'a6', prompt: 'Edit docs/desktop.md? [y]es [n]o', choices: ['y', 'a', 'n'] });
  await js("document.getElementById('panel-toggle').click()");
  await js("window.jadeApp.openPage('board')");
  await until("document.querySelectorAll('.bd-card').length >= 6", 15000);
  await sleep(1500);
  await shot('review-board');
  await js("window.jadeApp.closePage()");
  await js("document.querySelectorAll('.approval:not(.resolved) .btn-ghost').forEach((b) => b.dataset.key === 'n' && b.click())");
}

// control tour: real checkpoints from the chat tour above, a real side question on the fake backend, a fed steer
async function tourControl(js, until, shot, sleep) {
  if (TOUR_ROOT) {
    try {
      fs.writeFileSync(path.join(TOUR_ROOT, 'src', 'app.js'), 'const a = 1;\nconst b = 7;\nconst c = 9;\nconst d = 10;\n');
      fs.writeFileSync(path.join(TOUR_ROOT, 'scratch-run.log.txt'), 'created after the checkpoint\n');
    } catch { /* the dialog then shows an empty file list */ }
  }
  const ev = (o) => js('window.jadeApp.handleEvent(' + JSON.stringify(o) + ')');
  await js("document.getElementById('toast').classList.remove('show')");
  await js("window.jadeApp.control.openRewind()");
  await until("document.querySelectorAll('.ctl-cp').length >= 1 && document.querySelectorAll('.ctl-file').length >= 1", 15000);
  await shot('control-rewind');
  await js("document.querySelector('.ctl-dialog').close()");
  // steer: a run is busy, the user sends a correction, the engine confirms
  await js("(() => { const a = window.jadeApp; a.addUser('Add a retry to the upload helper.', []); a.state.busy = true; a.renderTop(); })()");
  await ev({ event: 'tool_call', name: 'read_file', detail: 'src/upload.js' });
  await ev({ event: 'text_delta', text: 'I will wrap the upload call in a retry loop with three attempts and a short delay.' });
  await js("window.jadeApp.control.showSteered('Use exponential backoff, not a fixed delay.', [])");
  await ev({ event: 'status', level: 'info', text: 'steer delivered' });
  await ev({ event: 'text_delta', text: 'Understood. Switching to exponential backoff: 200 ms, 400 ms, 800 ms.' });
  await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
  await shot('control-steer');
  await ev({ event: 'done', status: 'done', text: '', detail: '' });
  // side question: a real one-shot read-only instance of the fake backend
  await js("window.jadeApp.control.openSide()");
  await js("(() => { document.querySelector('.ctl-side-input').value = 'Which file did we change last, in one line?'; document.querySelector('.ctl-side .btn-primary').click(); })()");
  await until("(document.querySelector('.ctl-side-state') || {}).textContent && document.querySelector('.ctl-side-state').textContent.startsWith('Done')", 30000);
  await shot('control-side');
  await js("window.jadeApp.control.closeSide()");
}

// connections tour: fixed sample data (no gh call, no network) shown through the real page and PR tab code
async function tourConnect(js, until, shot) {
  const gh = { gh: { installed: true, logged_in: true }, repo: { git: true, provider: 'github', host: 'github.com', repo: 'acme/web-store' }, branch: 'feat/checkout-totals',
    pr: { number: 31, state: 'OPEN', url: 'https://github.com/acme/web-store/pull/31', title: 'Show the order total with shipping at checkout', draft: false, review: 'REVIEW_REQUIRED', base: 'main' },
    suggest: { base: 'main', title: 'Show the order total with shipping at checkout', body: '- add shipping line to the summary\n- round totals to two decimals\n- cover the empty cart case', commits: 3 } };
  const checks = { summary: { pass: 3, fail: 1, pending: 1, other: 0 }, checks: [
    { name: 'build', state: 'SUCCESS', bucket: 'pass', url: 'https://github.com/acme/web-store/actions/runs/1', workflow: 'CI' },
    { name: 'unit tests', state: 'SUCCESS', bucket: 'pass', url: 'https://github.com/acme/web-store/actions/runs/2', workflow: 'CI' },
    { name: 'lint', state: 'SUCCESS', bucket: 'pass', url: '', workflow: 'CI' },
    { name: 'e2e (chromium)', state: 'FAILURE', bucket: 'fail', url: 'https://github.com/acme/web-store/actions/runs/3', workflow: 'E2E' },
    { name: 'deploy preview', state: 'IN_PROGRESS', bucket: 'pending', url: '', workflow: 'Preview' }] };
  const ado = { org: 'acme', project: 'Web Store', pat_env: 'AZURE_DEVOPS_PAT', token_present: true, configured: true };
  const item = { id: 4821, title: 'Checkout shows the order total with shipping', type: 'User Story', state: 'Active', assigned_to: 'Ana Souza', area: 'Web Store\\Checkout', iteration: 'Web Store\\Sprint 14',
    description: 'As a shopper I want to see the final price, shipping included, before I pay, so there are no surprises.', acceptance: '- The summary lists items, shipping and total\n- An empty cart shows no total\n- Totals use two decimals',
    parent: 4700, children: [4822, 4823, 4824], url: 'https://dev.azure.com/acme/Web%20Store/_workitems/edit/4821' };
  const mine = ['4821|User Story|Active|Checkout shows the order total with shipping', '4822|Task|Active|Add the shipping line to the summary component', '4830|Bug|New|Coupon field accepts spaces',
    '4799|Task|Active|Write unit tests for the totals helper', '4788|User Story|Resolved|Wishlist share link'].map((s) => { const [id, type, state, title] = s.split('|'); return { id: Number(id), type, state, title }; });
  const seed = (extra) => js(`window.jadeApp.connect.demo(${JSON.stringify({ gh, checks, ado, item, mine, ...extra })})`);
  await seed({});
  await js("window.jadeApp.openPage('connections')");
  await until("document.querySelectorAll('.cn-card').length === 6", 5000);
  await shot('connect-page');
  await js("document.getElementById('page-host').scrollTop = 460");
  await shot('connect-azure');
  // Jira, Figma, Datadog and the other MCP servers: fixed fake data (no engine request is made while the demo is on)
  const fld = (name, label, secret, set, extra) => ({ name, label, secret, required: true, help: '', set, ...extra });
  const tools = { encryption: true,
    jira: { tool: 'jira', name: 'Jira', ready: true, missing: [], fields: [fld('JIRA_URL', 'Jira site', false, true, { value: 'https://acme.atlassian.net' })], server: { id: 'mcp-atlassian', saved: true, enabled: true, status: 'enabled', error: '' } },
    figma: { tool: 'figma', name: 'Figma', ready: true, missing: [], fields: [fld('FIGMA_API_KEY', 'Personal access token', true, true, { hint: '9f3a' })], server: { id: 'figma-developer', saved: true, enabled: false, status: 'ready', error: '' } },
    datadog: { tool: 'datadog', name: 'Datadog', ready: true, missing: [], fields: [fld('DD_API_KEY', 'API key', true, true, { hint: 'c0de' })], server: { id: 'datadog', saved: false, enabled: false, status: 'not set', error: '' } },
    others: [{ id: 'sentry', name: 'Sentry', vendor: 'Sentry', transport: 'http', status: 'enabled', error: '' }, { id: 'context7', name: 'Context7', vendor: 'Upstash', transport: 'http', status: 'enabled', error: '' },
      { id: 'postgres', name: 'PostgreSQL', vendor: 'Community', transport: 'stdio', status: 'error', error: 'connection refused' }] };
  const jiraItem = { key: 'WEB-212', summary: 'Checkout shows the order total with shipping', type: 'Story', status: 'In Progress', assignee: 'Ana Souza', priority: 'High', sprint: 'Sprint 14',
    description: 'As a shopper I want to see the final price, shipping included, before I pay.', acceptance: '- The summary lists items, shipping and total\n- An empty cart shows no total',
    subtasks: [{ key: 'WEB-213', summary: 'Shipping line component', status: 'Done' }, { key: 'WEB-214', summary: 'Rounding helper', status: 'To Do' }], links: [{ relation: 'blocks', key: 'WEB-230', summary: 'Payment step', status: 'To Do' }],
    url: 'https://acme.atlassian.net/browse/WEB-212' };
  const jmine = [['WEB-212', 'Story', 'In Progress', 'Checkout shows the order total with shipping'], ['WEB-231', 'Bug', 'To Do', 'Coupon field accepts spaces'], ['WEB-198', 'Task', 'In Review', 'Totals helper unit tests']]
    .map(([key, type, status, summary]) => ({ key, type, status, summary, priority: 'Medium', url: 'https://acme.atlassian.net/browse/' + key }));
  const svc = {
    jira: { status: { connected: true, site: 'https://acme.atlassian.net', name: 'Ana Souza' }, item: jiraItem, query: 'WEB-212', mine: jmine },
    figma: { status: { connected: true, handle: 'ana.souza' }, query: 'https://www.figma.com/design/AbCdEfGhIjKlMn/Web-Store?node-id=12-34',
      file: { key: 'AbCdEfGhIjKlMn', name: 'Web Store', last_modified: '2026-12-21T14:05:00Z', pages: [{ id: '0:1', name: 'Checkout' }, { id: '0:2', name: 'Components' }], node: { id: '12:34', name: 'Order summary', type: 'FRAME' }, render_url: 'https://s3-alpha.figma.com/img/demo.png', render_error: '', url: 'https://www.figma.com/design/AbCdEfGhIjKlMn?node-id=12-34' } },
    datadog: { status: { connected: true, app_key_ok: true, site: 'datadoghq.eu' }, query: 'service:checkout status:error',
      monitors: [{ id: 1, name: 'Checkout p95 latency above 800 ms', status: 'Alert', type: 'metric alert', priority: 2, url: 'https://app.datadoghq.eu/monitors/1' }, { id: 2, name: 'Payments error rate', status: 'Warn', type: 'metric alert', priority: 3, url: 'https://app.datadoghq.eu/monitors/2' }],
      logs: [{ timestamp: '2026-12-23T20:31:07Z', status: 'error', service: 'checkout', message: 'Timeout calling shipping-rates (800 ms)' }, { timestamp: '2026-12-23T20:30:52Z', status: 'warn', service: 'checkout', message: 'Retrying shipping-rates, attempt 2' }] } };
  await seed({ tools, svc });
  await until("document.querySelectorAll('.cn-card[data-tool]').length === 3", 5000);
  // overview: no opened issue, file or log search, so every card is short enough to fit one screenshot
  await seed({ tools, item: null, mine: [], svc: { jira: { ...svc.jira, item: null, mine: [] }, figma: { ...svc.figma, file: null }, datadog: { ...svc.datadog, logs: null, monitors: [] } } });
  await js("document.getElementById('page-host').scrollTop = 0; document.getElementById('page-host').style.zoom = '0.34'");
  await shot('connections-all');
  await seed({ tools, item, mine, svc });
  await js("document.getElementById('page-host').style.zoom = ''; document.querySelector('.cn-card[data-tool=jira]').scrollIntoView({ block: 'start' })");
  await shot('connections-jira');
  await js("document.getElementById('page-host').scrollTop = 0");
  await js("window.jadeApp.closePage()");
  await js("document.getElementById('panel-toggle').click()");
  await js("document.getElementById('panel-tab-pr').click()");
  await until("document.querySelectorAll('#panel .cn-check').length === 5", 5000);
  await shot('connect-pr');
  await seed({ gh: { ...gh, pr: null }, checks: null });
  await until("!!document.querySelector('#panel .cn-form')", 5000);
  await shot('connect-create');
  await js("document.getElementById('panel-tab-changes').click()");
  await js("document.getElementById('panel-toggle').click()");
  await js("window.jadeApp.connect.demo({ demo: false })");
}

// automation tour: compare (engine-shaped events), schedules (real IPC and one real run on the fake backend), auto-review
async function tourAuto(js, until, shot, sleep) {
  const ev = (o) => js('window.jadeApp.handleEvent(' + JSON.stringify(o) + ')');
  const clear = () => js("Array.from(document.getElementById('chat').children).forEach((c) => { if (c.id !== 'empty') c.remove(); })");
  const bottom = () => js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
  await clear();
  await ev({ event: 'session', backend: TOUR_BACKEND, access: 'edit', model: 'tour-model', memory: 'off', agents_mode: 'single', agents_max: 3 });
  // 1. Compare: the dialog, then a finished compare card
  await js("(() => { const i = document.getElementById('composer-input'); i.value = 'Add a --version flag to the CLI and a test for it.'; document.getElementById('compare-btn').click(); })()");
  await until("document.querySelector('.cmp-dlg').open", 5000);
  await js("(() => { const boxes = document.querySelectorAll('.cmp-dlg .cmp-row input[type=checkbox]'); for (let i = 0; i < Math.min(3, boxes.length); i += 1) { if (!boxes[i].disabled) { boxes[i].checked = true; boxes[i].dispatchEvent(new Event('change')); } } const m = document.querySelectorAll('.cmp-dlg .cmp-model'); if (m[0]) { m[0].value = 'opus'; m[0].dispatchEvent(new Event('input')); } })()");
  await shot('auto-compare-dialog');
  await js("document.querySelector('.cmp-dlg').close('cancel'); document.getElementById('composer-input').value = ''");
  await js("(() => { const a = window.jadeApp; a.addUser('Add a --version flag to the CLI and a test for it.', []); a.state.busy = true; a.renderTop(); })()");
  const dir = path.join(TOUR_ROOT || '.', '.jade-worktrees');
  await ev({ event: 'agents_plan', compare: true, agents: [
    { agent_id: 'a1', label: 'Claude Code opus', task: 'Add a --version flag', write: true, backend: 'claude', model: 'opus' },
    { agent_id: 'a2', label: 'Codex', task: 'Add a --version flag', write: true, backend: 'codex', model: '' },
    { agent_id: 'a3', label: 'Kiro', task: 'Add a --version flag', write: true, backend: 'kiro', model: '' }] });
  for (const id of ['a1', 'a2', 'a3']) await ev({ event: 'agent_start', agent_id: id, label: id, workdir: path.join(dir, id) });
  await ev({ event: 'agent_done', agent_id: 'a1', status: 'done', text: 'Added `--version` to `cli/main.py` and a test in `tests/test_version.py`.\n\n- prints the package version\n- exit code 0', detail: '', elapsed_ms: 48200, changed_files: ['cli/main.py', 'tests/test_version.py', 'README.md'] });
  await ev({ event: 'agent_done', agent_id: 'a2', status: 'done', text: 'Added the flag and one test. All tests pass.', detail: '', elapsed_ms: 31400, changed_files: ['cli/main.py', 'tests/test_version.py'] });
  await ev({ event: 'agent_done', agent_id: 'a3', status: 'error', text: '', detail: 'KIRO not found; install it and run: kiro-cli login', elapsed_ms: 1200, changed_files: [] });
  await ev({ event: 'agents_done', count: 3, ok: 2, failed: 1 });
  const diffA = ['diff --git a/cli/main.py b/cli/main.py', '--- a/cli/main.py', '+++ b/cli/main.py', '@@ -4,6 +4,10 @@ def main(argv):', '     parser = argparse.ArgumentParser()', "+    parser.add_argument('--version', action='version', version=__version__)", '     args = parser.parse_args(argv)', '-    return run(args)', '+    return run(args) or 0'];
  const diffB = ['diff --git a/cli/main.py b/cli/main.py', '--- a/cli/main.py', '+++ b/cli/main.py', '@@ -4,6 +4,8 @@ def main(argv):', "+    parser.add_argument('--version', action='store_true')", '     args = parser.parse_args(argv)', '+    if args.version:', "+        print(__version__)"];
  await ev({ event: 'compare_done', agents: [
    { agent_id: 'a1', label: 'Claude Code opus', backend: 'claude', model: 'opus', status: 'done', elapsed_ms: 48200, changed_files: ['cli/main.py', 'tests/test_version.py', 'README.md'], diffstat: { files: 3, additions: 42, deletions: 6 }, diff: diffA, detail: '' },
    { agent_id: 'a2', label: 'Codex', backend: 'codex', model: '', status: 'done', elapsed_ms: 31400, changed_files: ['cli/main.py', 'tests/test_version.py'], diffstat: { files: 2, additions: 18, deletions: 2 }, diff: diffB, detail: '' },
    { agent_id: 'a3', label: 'Kiro', backend: 'kiro', model: '', status: 'error', elapsed_ms: 1200, changed_files: [], diffstat: { files: 0, additions: 0, deletions: 0 }, diff: [], detail: 'KIRO not found; install it and run: kiro-cli login' }] });
  await ev({ event: 'done', status: 'done', text: 'Compared 3 runs: 2 finished.', detail: '' });
  await js("(() => { const c = document.getElementById('chat'); const k = document.querySelector('.cmp-card'); c.scrollTop = k.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - 16; })()");
  await shot('auto-compare');

  // 2. Schedules: saved through the real IPC, one run for real on the fake backend
  if (TOUR_ROOT) {
    const save = (o) => js(`window.jade.scheduleSave(${JSON.stringify(o)}).then((r) => r.ok ? r.value : Promise.reject(r.error))`);
    const common = { root: TOUR_ROOT, backend: TOUR_BACKEND, access: 'read' };
    await save({ ...common, title: 'Weekday standup digest', prompt: 'Summarise what changed in this repo since yesterday. Reply with exactly: JADE ONLINE', mode: 'days', days: [1, 2, 3, 4, 5], time: '09:00' });
    await save({ ...common, title: 'Dependency check', prompt: 'List outdated dependencies and say which are risky.', mode: 'hours', everyHours: 6 });
    const list = await save({ ...common, title: 'Friday docs review', prompt: 'Check the docs for stale commands.', mode: 'days', days: [5], time: '16:30', enabled: false });
    const first = list.find((s) => s.title === 'Weekday standup digest');
    await js(`window.jade.scheduleRunNow({ id: ${JSON.stringify(first.id)} })`);
    const ran = await until(`window.jade.schedulesList().then((r) => r.value.some((s) => s.lastRun && s.lastRun.status === 'done'))`, 120000);
    if (!ran) console.error('[tour] failed: the scheduled run did not finish');
    const hist = path.join(process.env.JADE_CONFIG_DIR || '', 'history');
    const tagged = fs.existsSync(hist) && fs.readdirSync(hist).some((f) => { try { return (JSON.parse(fs.readFileSync(path.join(hist, f), 'utf8')).tags || []).includes('scheduled'); } catch { return false; } });
    if (!tagged) console.error('[tour] failed: no history file is tagged scheduled');
  }
  await js("window.jadeApp.openPage('schedules')");
  await until("document.querySelectorAll('.sch-card').length >= 1", 10000);
  await shot('auto-schedules');
  await js("document.querySelector('.page-toolbar .btn-primary').click()");
  await until("document.querySelector('.sch-dlg').open", 5000);
  await js("(() => { const t = document.querySelector('.sch-dlg input[type=text]'); t.value = 'Morning review'; const p = document.querySelector('.sch-dlg textarea'); p.value = 'Review the open changes and list risks.'; })()");
  await shot('auto-schedules-form');
  await js("document.querySelector('.sch-dlg').close('cancel')");
  await js("window.jadeApp.closePage()");

  // 3. Auto-review: the setting, then approval cards with the reviewer's note
  await js("window.jadeApp.auto.setAutoReview(true)");
  await js("window.jadeApp.openPage('settings', { tab: 'security' })");
  await until("document.querySelector('.tab-panel .set-row')", 5000);
  await shot('auto-review-setting');
  await js("window.jadeApp.closePage()");
  await clear();
  await js("(() => { const a = window.jadeApp; a.addUser('Run the tests, then install left-pad.', []); a.state.busy = true; a.renderTop(); })()");
  await ev({ event: 'approval_request', approval_id: 9101, prompt: 'Run npm test in the project? [y]es [n]o', choices: ['y', 'n'] });
  await ev({ event: 'auto_review', approval_id: 9101, decision: 'APPROVE', reason: 'Runs the project\u2019s own test script. Local and read only.' });
  await ev({ event: 'approval_request', approval_id: 9102, prompt: 'Run npm install left-pad? [y]es [n]o', choices: ['y', 'n'] });
  await ev({ event: 'auto_review', approval_id: 9102, decision: 'ASK', reason: 'It installs packages.' });
  await bottom();
  await shot('auto-review');
  await ev({ event: 'done', status: 'done', text: '', detail: '' });
  await js("window.jadeApp.auto.setAutoReview(false)");
}

// MCP servers tour: real IPC (secrets go through safeStorage into the temporary profile), the engine's catalog request fails in the
// smoke run (the fake engine has no catalog), so the page shows the three built-in examples. The test result is a demo value.
async function tourMcp(js, until, shot, sleep) {
  process.env.CODEX_HOME = path.join(app.getPath('userData'), 'codex-demo'); // plan only; the tour never applies
  const seedOk = await js(`(async () => {
    const a = await window.jade.mcpSave({ id: 'brave-search', enabled: true, values: { BRAVE_API_KEY: 'BSA-demo-key-000000000abcd1234' } });
    const b = await window.jade.mcpSave({ id: 'filesystem', enabled: true, values: { ALLOWED_DIR: 'C:\\\\Users\\\\you\\\\notes' } });
    return !!(a && a.ok && b && b.ok);
  })()`);
  await js("window.jadeApp.openPage('mcp')");
  await until("document.querySelectorAll('.mcp-card').length >= 3", 15000);
  await js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'); await sleep(800);
  await shot('mcpui-catalog');
  await js("window.jadeApp.mcp.demo({ test: { ok: true, error: '', tools: [{ name: 'brave_web_search', description: 'Search the web with Brave' }, { name: 'brave_local_search', description: 'Find places near a location' }] } })");
  await js("window.jadeApp.mcp.openConfigure('brave-search')");
  await until("document.querySelector('dialog.mcp-dlg[open]')", 5000);
  await js("(() => { const b = [...document.querySelectorAll('dialog.mcp-dlg[open] button')].find((x) => x.textContent === 'Test connection'); b && b.click(); })()");
  await until("document.querySelector('.mcp-test.ok')", 5000);
  await shot('mcpui-configure');
  await js("window.jadeApp.mcp.demo(null); window.jadeApp.mcp.closeDialogs()");
  await js("window.jadeApp.mcp.openPreview({ claude: true, codex: true, kiro: true, api: true })");
  await until("document.querySelectorAll('dialog.mcp-dlg[open] .mcp-plan').length >= 3", 20000);
  await js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'); await sleep(800);
  await shot('mcpui-apply');
  await js("window.jadeApp.mcp.closeDialogs(); window.jadeApp.closePage()");
  await js("Promise.all([window.jade.mcpRemove({ id: 'brave-search' }), window.jade.mcpRemove({ id: 'filesystem' })])");
  if (!seedOk) console.error('[tour] note: safeStorage was unavailable, the MCP screenshots show unsaved servers');
}
// markdown tour: the table from a user's screenshot plus a task list, rendered by the real renderer inside a chat answer
async function tourMarkdown(js, shot) {
  const md = [
    'Summary of the day, straight from the session:',
    '| Time | Area | What was done |', '|---|:---:|---|',
    '| 09:00 | **Chat** | Fixed `parse()` for GFM tables |', '| 10:30 | Agents | Cards and drawer share one `markdown.js` |', '| 14:00 | ~~Docs~~ | Postponed |',
    '', '- [x] Tables', '- [ ] Review the drawer', '  - nested item', '', '> Streaming: an incomplete table shows as text until it closes.',
  ].join('\n');
  await js(`(() => { const chat = document.getElementById('chat'); const wrap = document.createElement('div'); wrap.className = 'msg msg-jade'; const a = document.createElement('div'); a.className = 'answer'; wrap.appendChild(a); chat.appendChild(wrap); const m = window.JadeMarkdown; m.render(document, m.parse(${JSON.stringify(md)}), a, {}); chat.scrollTop = chat.scrollHeight; })()`);
  await shot('markdown-table');
}
async function tour() {
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (expr, ms = 120000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(expr)) return true; await sleep(300); } return false; };
  const shot = async (name) => { await sleep(400); const img = await win.webContents.capturePage(); fs.mkdirSync(SHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(SHOT_DIR, name + '.png'), img.toPNG()); console.log('[tour] saved', name); };
  try {
    if (TOUR_ROOT) writeSettings({ lastRoot: TOUR_ROOT });
    await until("document.querySelectorAll('#uplinks .uplink').length >= 5", 60000);
    await shot('1-uplinks');
    await js(`(() => { const b = document.querySelector('#uplinks .uplink[data-name="${TOUR_BACKEND}"]'); b && b.click(); document.getElementById('uplinks-ok').click(); })()`);
    await until("document.getElementById('backend-dot').classList.contains('on')", 60000);
    await shot('0-empty');
    await shot('avatar-empty');
    let done = 0;
    for (const p of TOUR_PROMPTS) {
      await js(`(() => { const i = document.getElementById('composer-input'); i.value = ${JSON.stringify(p)}; document.getElementById('composer').requestSubmit(); })()`);
      await sleep(1500);
      if (done === 0) await shot('2-streaming');
      await until("document.getElementById('send').disabled === false", 300000);
      done += 1;
      await shot(done === 1 ? '3-chat-answer' : '4-phases-verdict');
      if (done === 1) await shot('thinkart-answer');
    }
    // side panel: one shot per tab, then a file diff, then close it so the later shots are unchanged
    await js("document.getElementById('panel-toggle').click()");
    // the fake backend prints no team markers, so feed the panel a few engine-shaped events for the Team shot
    send('jade:event', { event: 'phase', phase: 5, name: 'BUILD' });
    send('jade:event', { event: 'critique', items: [{ question: 'Does the rule make sense?', answer: 'Yes, it matches the U.S.' }, { question: 'How do we prove it?', answer: 'Unit test plus one E2E.' }] });
    send('jade:event', { event: 'verdict', rows: [
      { role: 'Front end', question: 'Is the UI done?', verdict: 'PASS', evidence: 'npm test', state: 'PASS' },
      { role: 'Back end', question: 'Contract ok?', verdict: 'FAIL', evidence: 'missing field', state: 'FAIL' },
      { role: 'Security', question: 'Input validated?', verdict: 'BLOCKED', evidence: 'needs review', state: 'BLOCKED' },
      { role: 'SRE', question: 'Runbook?', verdict: 'N/A', evidence: '', state: 'NOT RUN' }] });
    await js("document.getElementById('panel-tab-team').click()");
    await sleep(300);
    await shot('panel-team');
    await js("document.getElementById('panel-tab-changes').click()");
    await until("document.querySelectorAll('#panel .file-row').length > 0", 15000);
    await shot('panel-changes');
    await js("document.querySelector('#panel .file-row').click()");
    await until("document.querySelectorAll('#panel .panel-diff span').length > 1", 15000);
    await shot('panel-diff');
    await require('./themes-tour').tourThemes({ js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await js("document.getElementById('panel-tab-context').click()");
    await shot('panel-context');
    await js("document.getElementById('panel-tab-files').click()");
    await until("document.querySelectorAll('#panel .tree-row').length > 0", 15000);
    await js("(() => { const b = document.querySelector('#panel .tree-btn[aria-expanded]'); if (b) b.click(); })()");
    await shot('panel-files');
    await js("document.getElementById('panel-toggle').click()");
    // shell: sessions list with groups, pin and the row menu; command palette; notification center
    seedSessions();
    await js('window.jadeApp.actions.loadHistory()');
    await until("document.querySelectorAll('#history .sx-row').length >= 5", 10000);
    await js("document.querySelector('#history .sx-row .sx-more').click()");
    await shot('shell-sessions');
    await js("document.querySelector('.sx-menu .sx-item').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    const key = (k) => js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, ctrlKey: true, bubbles: true }))`);
    await shot('navicons-sidebar');
    await key('b');
    if (!(await js("document.getElementById('app').classList.contains('side-collapsed')"))) console.error('[tour] failed: Ctrl+B did not collapse');
    await sleep(1200);
    await shot('navicons-collapsed');
    await key('b');
    await key('k');
    await js("(() => { const i = document.querySelector('.sx-pal-input'); i.value = 'se'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await shot('shell-palette');
    await js("document.querySelector('.sx-palette').close()");
    await js("document.querySelector('.sx-bell').click()");
    await shot('shell-notifications');
    await js("document.querySelector('.sx-bell').click()");
    // chat experience: sample events through the real renderer code (no engine run)
    await js("document.querySelector('.access-btn[data-access=\"read\"]').click()");
    const icon = path.join(__dirname, '..', 'build', 'icon.png');
    if (fs.existsSync(icon)) pickedFiles.add(path.resolve(icon));
    await js(`(() => { const a = window.jadeApp; a.addUser('Bump the version and check the attached icon.', [${JSON.stringify(icon)}]); a.state.busy = true; a.renderTop(); })()`);
    await sleep(1200);
    await shot('chat-0-thinking');
    await shot('thinkart-thinking');
    await shot('avatar-thinking');
    for (const [name, detail] of [['read_file', 'VERSION'], ['grep', 'version in desktop/package.json'], ['edit_file', 'desktop/package.json'], ['run_tests', 'npm test']]) {
      await js(`window.jadeApp.handleEvent({ event: 'tool_call', name: ${JSON.stringify(name)}, detail: ${JSON.stringify(detail)} })`);
      await sleep(350);
    }
    await js("Array.from(document.querySelectorAll('.tgroup-head')).pop().click()");
    await js("window.jadeApp.sendText('Also update the changelog.', [])");
    await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
    await shot('chat-1-tools-queue');
    await js("document.querySelector('.pending-note .act').click()");
    const lines = ['--- a/desktop/package.json', '+++ b/desktop/package.json', '@@ -1,6 +1,6 @@', ' {', '   "name": "jade-desktop",', '-  "version": "2.3.0",', '+  "version": "2.4.0",', '   "private": true,'];
    for (let i = 0; i < 14; i += 1) lines.push(i % 3 === 0 ? `+  "extra${i}": true,` : `   "key${i}": ${i},`);
    await js(`window.jadeApp.handleEvent({ event: 'diff', name: 'desktop/package.json', lines: ${JSON.stringify(lines)}, truncated: 12 })`);
    await js("window.jadeApp.handleEvent({ event: 'approval_request', approval_id: 9999, prompt: 'Run npm test in the project? [y]es [n]o', choices: ['y', 'a', 'n'] })");
    await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
    await shot('chat-2-diff-approval');
    await js("window.jadeApp.handleEvent({ event: 'text_delta', text: 'Version is now 2.4.0 and the tests ran.\\n\\n```js\\nconsole.log(\"2.4.0\");\\n```\\n\\nWhat next?\\n[OPTIONS: Update the changelog | Open a PR | Run the E2E tests]' })");
    await sleep(300);
    await js("window.jadeApp.handleEvent({ event: 'done', status: 'done', text: '', detail: '' })");
    await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
    await js("Array.from(document.querySelectorAll('.msg-jade')).pop().querySelector('.msg-actions').style.opacity = '1'");
    await shot('chat-3-options');
    await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
    await tourSessions(js, until, shot);
    await tourControl(js, until, shot, sleep);
  await tourMarkdown(js, shot);
    await tourAgents(js, until, shot, sleep);
    await tourReview(js, until, shot, sleep);
    await tourPages(js, until, shot);
    await require('./verify-tour').tourVerify({ panes: verifyPanes, js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await tourConnect(js, until, shot);
    await require('./recall-tour').tourRecall({ js, until, shot });
    await require('./workspaces-tour').tourWorkspaces({ call, root: TOUR_ROOT, js, until, shot, sleep });
    await require('./reports-tour').tourReports({ reports: reportsApi, js, until, shot, shotDir: SHOT_DIR });
    await tourAuto(js, until, shot, sleep);
  await tourMcp(js, until, shot, sleep);
    await require('./learn-tour').tourLearn({ js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./gateway-tour').tourGateway({ gateway: gatewayApi, js, until, shot });
    await require('./cli-tour').tourCli({ python, enginePath: enginePath(), root: TOUR_ROOT, js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./remote-tour').tourRemote({ companion: companionApi, shotDir: SHOT_DIR, js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./models-tour').tourModels({ js, until, shot, sleep });
    await require('./runtime-tour').tourRuntime({ js, until, shot, record: (m) => console.error('[tour] failed', m) });
  await require('./db-tour').tourDb({ db: dbApi, root: TOUR_ROOT, js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
  await require('./envs-tour').tourEnvs({ js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./editor-tour').tourEditor({ js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./claude-tour').tourClaude({ js, until, shot, sleep, record: (m) => console.error('[tour] failed', m), root: TOUR_ROOT, readSettings, writeSettings, quick: quickApi, shotDir: SHOT_DIR });
    await require('./studio-tour').tourStudio({ studio: studioApi, panes: verifyPanes, root: TOUR_ROOT, js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./devices-tour').tourDevices({ js, until, shot, record: (m) => console.error('[tour] failed', m) });
    // after studio: the select tour switches pages and themes, and the studio clicks need the preview as the earlier tours leave it
    await require('./select-tour').tourSelects({ js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await js("document.querySelector('.access-btn[data-access=\"yolo\"]').click()");
    await until("document.getElementById('yolo-modal').open", 5000);
    await shot('6-yolo-confirm');
    await js("document.getElementById('yolo-modal').close('cancel')");
    await require('./anyagents-tour').tourAnyAgents({ js, until, shot });
    await require('./usagebar-tour').tourUsageBar({ js, until, shot });
    await require('./pacing-tour').tourPacing({ js, until, shot });
    await require('./nano-tour').tourNano({ js, until, shot });
    await require('./api-tour').tourApi({ root: TOUR_ROOT, js, until, shot, record: (m) => console.error('[tour] failed', m) });
    await require('./appctl-tour').tourAppCtl({ python, enginePath: enginePath(), root: TOUR_ROOT, js, until, shot, sleep, record: (m) => console.error('[tour] failed', m) });
    await require('./polish-tour').tourShots({ js, shot, sleep, win, shotDir: SHOT_DIR });
  } catch (e) {
    console.error('[tour] failed', e);
  }
  if (process.argv.includes('--tour-quit')) app.quit();
}

// polish run (--tour-polish): layout audit at three window sizes plus the polish-*.png shots, without the long tour
async function tourPolishOnly() {
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (expr, ms = 120000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(expr)) return true; await sleep(300); } return false; };
  const shot = async (name) => { await sleep(400); const img = await win.webContents.capturePage(); fs.mkdirSync(SHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(SHOT_DIR, name + '.png'), img.toPNG()); console.log('[tour] saved', name); };
  try {
    await require('./polish-tour').runPolish({ js, until, shot, sleep, win, shotDir: SHOT_DIR, backend: TOUR_BACKEND, seedSessions, record: (m) => console.error('[tour] failed', m) });
  } catch (e) { console.error('[tour] failed', e); }
  app.quit();
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  Menu.setApplicationMenu(DEV ? Menu.getApplicationMenu() : null);
  harden();
  editorApi.serve(require('electron').protocol, path.join(__dirname, '..', 'renderer'));
  registerIpc();
  startScheduler();
  createWindow();
  if (!SHOT_DIR || process.env.JADE_CONFIG_DIR) anyAgents.startChannel().catch((e) => console.warn('app channel not started:', e.message)); // tours without a private config folder never write the real token file
  if (SHOT_DIR && TOUR_ROOT) writeSettings({ lastRoot: TOUR_ROOT });
  const ok = await startEngine();
  if (!SHOT_DIR && gatewayApi) gatewayApi.init();
  if (botsApi) botsApi.start();
  if (cliApi && !SHOT_DIR) cliApi.refresh(); // an installed jade command follows this app's engine folder
  if (ok && SHOT_DIR && process.argv.includes('--tour')) setTimeout(tour, 1500);
  if (ok && SHOT_DIR && process.argv.includes('--tour-polish')) setTimeout(tourPolishOnly, 1500);
});

let quitting = false;
app.on('before-quit', async (e) => {
  if (scheduler) scheduler.stop();
  if (botsApi) botsApi.stop();
  if (companionApi) companionApi.stop().catch(() => {}); // the phone page goes off with the app
  if (remoteApi) remoteApi.shutdown().catch(() => {});
  if (anyAgents) anyAgents.stopChannel().catch(() => {}); // the token file goes first: nothing can drive a closing app
  if (quitting || (!engine && !(gatewayApi && gatewayApi.running()))) return;
  e.preventDefault();
  quitting = true;
  try { if (cliApi) await cliApi.shutdown(); } catch { /* exiting anyway */ }
    try { if (gatewayApi) await gatewayApi.shutdown(); } catch { /* exiting anyway */ }
  try { if (engine) await engine.stop(); } catch { /* exiting anyway */ }
  app.quit();
});
app.on('window-all-closed', () => app.quit());
