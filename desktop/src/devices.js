'use strict';
// Main-process side of Devices: Android emulators through the user's own Android SDK (adb, emulator), the iOS Simulator on macOS
// (xcrun simctl), and opt-in computer use (screenshot of one window the user picked, click and type through an OS helper).
// The renderer sends small validated requests; nothing runs through a shell (execFile with argument lists, see lib/devices.js).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const D = require('./lib/devices');

const SHOT_KEEP = 20;
const OVERLAY_HTML = '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden;background:transparent;font:600 14px system-ui,sans-serif}' +
  'body{box-sizing:border-box;border:6px solid #e5232d;box-shadow:inset 0 0 0 2px rgba(255,255,255,.55)}' +
  '.t{position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#e5232d;color:#fff;padding:6px 14px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.4)}</style>' +
  '<div class="t">Jade is controlling a window. Press Esc to stop.</div>';

/** Runs a program with an argument list. Resolves { code, stdout: Buffer, stderr: string }; never rejects on a non-zero exit. */
function defaultExec(cmd, args, { timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true, encoding: 'buffer', maxBuffer: 48 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') { reject(new Error(`${path.basename(String(cmd))} was not found.`)); return; }
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || Buffer.alloc(0), stderr: String(stderr || '').trim().slice(0, 600) });
    });
  });
}

/** ctx: { handle, getWin, send, readSettings, writeSettings, userData, dialog, pickedFiles, desktopCapturer, screen, globalShortcut, BrowserWindow,
 *         exec?, platform?, env?, askUser? } (exec, platform, env and askUser are injected by tests only) */
function register(ctx) {
  const { handle, getWin, send, readSettings, writeSettings, userData, dialog, pickedFiles, desktopCapturer, screen, globalShortcut, BrowserWindow } = ctx;
  const platform = ctx.platform || process.platform;
  const env = ctx.env || process.env;
  const exec = ctx.exec || defaultExec;
  const tools = () => ({
    adb: D.findTool('adb', { env, platform }), emulator: D.findTool('emulator', { env, platform }),
    xcrun: platform === 'darwin' ? D.findTool('xcrun', { env, platform }) : null,
    cliclick: platform === 'darwin' ? D.findTool('cliclick', { env, platform }) : null,
    xdotool: platform === 'linux' ? D.findTool('xdotool', { env, platform }) : null,
  });
  const run = async (cmd, args, opt) => exec(cmd, args, opt);
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout.toString('utf8').slice(0, 300) || 'exit ' + r.code}`); return r; };
  const shotDir = () => { const d = path.join(userData(), 'device-shots'); fs.mkdirSync(d, { recursive: true }); return d; };
  function saveShot(prefix, png) {
    const dir = shotDir();
    const file = path.join(dir, `${prefix}-${Date.now()}.png`);
    fs.writeFileSync(file, png);
    pickedFiles.add(path.resolve(file));
    try { fs.readdirSync(dir).filter((f) => f.startsWith(prefix + '-')).sort().slice(0, -SHOT_KEEP).forEach((f) => fs.unlinkSync(path.join(dir, f))); } catch { /* best effort */ }
    return file;
  }
  const dataUrl = (png) => 'data:image/png;base64,' + png.toString('base64');

  // ======================== Android ========================
  async function listAndroid() {
    const t = tools();
    const out = { adb: t.adb, emulator: t.emulator, avds: [], devices: [], note: '' };
    if (!t.adb && !t.emulator) { out.note = 'The Android SDK was not found. Install Android Studio, or set ANDROID_HOME to the SDK folder.'; return out; }
    if (t.emulator) { try { out.avds = D.parseAvds((await run(t.emulator, D.emulator.list(), { timeout: 15000 })).stdout.toString('utf8')); } catch (e) { out.note = e.message; } }
    if (t.adb) { try { out.devices = D.parseDevices((await run(t.adb, D.adb.devices(), { timeout: 15000 })).stdout.toString('utf8')); } catch (e) { out.note = e.message; } }
    else out.note = 'adb was not found in the SDK platform-tools folder.';
    return out;
  }
  const needAdb = () => { const a = tools().adb; if (!a) throw new Error('adb was not found. Install Android Studio or set ANDROID_HOME.'); return a; };

  async function androidShot(serial) {
    const a = needAdb();
    const r = must(await run(a, D.adb.screencap(serial), { timeout: 15000 }), 'screencap');
    const size = D.pngSize(r.stdout);
    if (!size) throw new Error('The device did not return a picture. Is the screen on?');
    return { png: r.stdout, w: size.w, h: size.h };
  }
  async function androidInput(p) {
    const a = needAdb();
    const args = p.kind === 'tap' ? D.adb.tap(p.serial, p.x, p.y) : p.kind === 'swipe' ? D.adb.swipe(p.serial, p.x1, p.y1, p.x2, p.y2, p.ms)
      : p.kind === 'text' ? D.adb.text(p.serial, p.text) : D.adb.key(p.serial, p.key);
    must(await run(a, args, { timeout: 15000 }), 'input');
    return { ok: true };
  }
  async function startAvd({ avd }) {
    const t = tools();
    if (!t.emulator) throw new Error('The Android emulator was not found in the SDK.');
    const known = D.parseAvds((await run(t.emulator, D.emulator.list(), { timeout: 15000 })).stdout.toString('utf8'));
    if (!known.includes(avd)) throw new Error('That virtual device does not exist.');
    const child = spawn(t.emulator, D.emulator.start(avd), { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return { started: avd };
  }
  const onlyDevice = async (serial) => {
    if (serial) return serial;
    const ready = (await listAndroid()).devices.filter((d) => d.state === 'device');
    if (ready.length !== 1) throw new Error(ready.length ? 'More than one device is running. Give the serial.' : 'No Android device is running.');
    return ready[0].serial;
  };

  // ======================== iOS Simulator (macOS) ========================
  const iosNote = () => (platform !== 'darwin' ? `The iOS Simulator needs a Mac with Xcode. This computer runs ${platform === 'win32' ? 'Windows' : 'Linux'}.` : (tools().xcrun ? '' : 'xcrun was not found. Install Xcode and run: xcode-select --install'));
  async function listIos() {
    const note = iosNote();
    if (note) return { supported: false, devices: [], note };
    const r = await run(tools().xcrun, D.simctl.list(), { timeout: 20000 });
    return { supported: true, devices: D.parseSimctl(r.stdout.toString('utf8')), note: '' };
  }
  async function iosOp(p) {
    if (iosNote()) throw new Error(iosNote());
    const x = tools().xcrun;
    if (p.op === 'boot') { const r = await run(x, D.simctl.boot(p.udid)); if (r.code !== 0 && !/current state: Booted/i.test(r.stderr)) must(r, 'boot'); return { ok: true }; }
    if (p.op === 'shutdown') { must(await run(x, D.simctl.shutdown(p.udid)), 'shutdown'); return { ok: true }; }
    if (p.op === 'openurl') { must(await run(x, D.simctl.openurl(p.udid, p.url)), 'openurl'); return { ok: true }; }
    const tmp = path.join(os.tmpdir(), `jade-sim-${process.pid}-${Date.now()}.png`);
    try {
      must(await run(x, D.simctl.shot(p.udid, tmp), { timeout: 20000 }), 'screenshot');
      const png = fs.readFileSync(tmp);
      const size = D.pngSize(png);
      if (!size) throw new Error('The simulator did not return a picture.');
      return { url: dataUrl(png), w: size.w, h: size.h };
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  // ======================== computer use ========================
  const cs = { window: null, pickedAt: 0, image: null, child: null, overlay: null, timer: null };
  const enabled = () => !!(readSettings().computerUse && readSettings().computerUse.enabled === true);
  const guardState = () => ({ enabled: enabled(), window: cs.window, pickedAt: cs.pickedAt, image: cs.image });
  const notify = (msg) => { try { send('jade:devices', msg); } catch { /* the window is gone */ } };
  const computerStatus = () => ({
    enabled: enabled(), platform, active: !!cs.window, window: cs.window ? { name: cs.window.name, kind: cs.window.id.startsWith('screen') ? 'screen' : 'window' } : null,
    helper: platform === 'win32' ? 'PowerShell (built in)' : platform === 'darwin' ? (tools().cliclick ? 'cliclick + osascript' : 'osascript only (install cliclick to click)') : (tools().xdotool ? 'xdotool' : 'missing: install xdotool (X11)'),
    note: platform === 'linux' ? 'Linux needs X11 and xdotool. Wayland is not supported.' : platform === 'darwin' ? 'macOS asks for Screen Recording and Accessibility permission the first time.' : '',
  });

  function closeOverlay() { if (cs.overlay && !cs.overlay.isDestroyed()) cs.overlay.destroy(); cs.overlay = null; }
  function stopComputer(why) {
    if (cs.child) { try { cs.child.kill(); } catch { /* gone */ } cs.child = null; }
    if (cs.timer) { clearTimeout(cs.timer); cs.timer = null; }
    try { if (globalShortcut) globalShortcut.unregister('Escape'); } catch { /* not registered */ }
    closeOverlay();
    const was = !!cs.window;
    cs.window = null; cs.image = null; cs.pickedAt = 0;
    if (was) notify({ type: 'computer', active: false, reason: why || '' });
    return computerStatus();
  }
  async function showOverlay(bounds) {
    closeOverlay();
    if (!BrowserWindow || !screen) return;
    const display = bounds ? screen.getDisplayNearestPoint({ x: Math.round(bounds.x + bounds.w / 2), y: Math.round(bounds.y + bounds.h / 2) }) : screen.getPrimaryDisplay();
    const b = display.bounds;
    const w = new BrowserWindow({ x: b.x, y: b.y, width: b.width, height: b.height, transparent: true, frame: false, focusable: false, skipTaskbar: true, resizable: false, movable: false, hasShadow: false, show: false, alwaysOnTop: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
    w.setIgnoreMouseEvents(true);
    w.setAlwaysOnTop(true, 'screen-saver');
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(OVERLAY_HTML));
    if (!w.isDestroyed()) { w.showInactive(); cs.overlay = w; }
  }
  async function windowBounds(id) {
    const c = D.boundsCommand(platform, id);
    if (!c) return null;
    const r = await run(c.cmd, c.args, { timeout: 10000 });
    return r.code === 0 ? D.parseBounds(r.stdout.toString('utf8')) : null;
  }
  async function sources() {
    const own = getWin() && !getWin().isDestroyed() ? getWin().getMediaSourceId() : '';
    const list = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 240, height: 150 }, fetchWindowIcons: false });
    return list.filter((s) => s.id !== own && D.SOURCE.test(s.id) && s.name).map((s) => ({ id: s.id, name: String(s.name).slice(0, 80), kind: s.id.startsWith('screen') ? 'screen' : 'window', thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '' }));
  }
  async function pick({ id }) {
    if (!enabled()) throw new Error('Computer use is off.');
    const found = (await sources()).find((s) => s.id === id);
    if (!found) throw new Error('That window is not available any more. Refresh the list.');
    stopComputer('');
    cs.window = { id: found.id, name: found.name };
    cs.pickedAt = Date.now();
    const b = found.kind === 'window' ? await windowBounds(found.id).catch(() => null) : null;
    await showOverlay(b).catch(() => {});
    if (globalShortcut) { try { globalShortcut.register('Escape', () => stopComputer('Stopped with Esc.')); } catch { /* another app owns it */ } }
    cs.timer = setTimeout(() => stopComputer('The session ended after 30 minutes.'), D.SESSION_MS);
    notify({ type: 'computer', active: true });
    return computerStatus();
  }
  async function computerShot() {
    if (!cs.window) throw new Error('No window is chosen.');
    const list = await desktopCapturer.getSources({ types: [cs.window.id.startsWith('screen') ? 'screen' : 'window'], thumbnailSize: { width: 3840, height: 2160 }, fetchWindowIcons: false });
    const s = list.find((x) => x.id === cs.window.id);
    if (!s || s.thumbnail.isEmpty()) throw new Error('The window cannot be seen (minimized or closed). Bring it back and try again.');
    const sz = s.thumbnail.getSize();
    cs.image = { w: sz.width, h: sz.height };
    const png = s.thumbnail.toPNG();
    return { png, w: sz.width, h: sz.height };
  }
  async function computerAct(act) {
    if (cs.window.id.startsWith('screen')) throw new Error('Clicks and typing work on a window, not on a whole screen. Pick a window.');
    const bounds = platform === 'win32' ? null : await windowBounds(cs.window.id);
    if (platform !== 'win32' && !bounds) throw new Error('Could not read the window position.');
    const c = D.computerCommand(act, { id: cs.window.id, platform, img: cs.image, bounds, tools: tools() });
    const r = await new Promise((resolve, reject) => {
      const child = execFile(c.cmd, c.args, { timeout: 20000, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => { cs.child = null; if (err && err.code === 'ENOENT') reject(new Error(`${c.cmd} was not found.`)); else resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stderr: String(stderr || '').trim().split(/\r?\n/).filter((l) => !/^#<|CLIXML/.test(l))[0] || '' }); });
      cs.child = child;
    });
    if (r.code !== 0) throw new Error(r.stderr ? r.stderr.slice(0, 200) : `The action failed (exit ${r.code}).`);
    if (cs.pickedAt) cs.pickedAt = Date.now();
  }

  const askUser = ctx.askUser || (async (text) => {
    const win = getWin();
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'warning', title: 'Jade wants to control your computer', message: 'Allow this one action?', detail: `${text}\n\nOnly the window you picked is touched. Press Esc at any time to stop.`,
      buttons: ['Allow once', 'Deny'], defaultId: 1, cancelId: 1, noLink: true,
    });
    return r.response === 0;
  });

  /** `jade app device ...`: what the AI may ask for. Already validated by D.agentAction. Computer actions ask the user every time. */
  async function agent(act) {
    if (act.target === 'android') {
      if (act.op === 'list') return listAndroid();
      const serial = await onlyDevice(act.serial);
      if (act.op === 'screenshot') { const s = await androidShot(serial); return { path: saveShot('android', s.png), width: s.w, height: s.h }; }
      await androidInput({ ...act, kind: act.op, serial });
      return { done: act.op };
    }
    D.computerGuard(guardState(), act);
    if (act.op === 'status') return computerStatus();
    await D.gate(act, askUser);
    D.computerGuard(guardState(), act); // the pick may have ended while the dialog was open
    if (act.op === 'screenshot') { const s = await computerShot(); return { path: saveShot('computer', s.png), width: s.w, height: s.h }; }
    await computerAct(act);
    notify({ type: 'computer', action: D.describe(act) });
    return { done: act.op };
  }

  // ======================== IPC ========================
  handle('jade:devicesState', async () => ({ android: await listAndroid(), ios: await listIos(), computer: computerStatus(), platform }));
  handle('jade:devicesStart', async (p) => startAvd(D.req.start(p)));
  handle('jade:devicesStop', async (p) => { const { serial } = D.req.serial(p); must(await run(needAdb(), D.adb.stop(serial)), 'stop'); return { ok: true }; });
  handle('jade:devicesShot', async (p) => { const s = await androidShot(D.req.serial(p).serial); return { url: dataUrl(s.png), w: s.w, h: s.h }; });
  handle('jade:devicesInput', async (p) => androidInput(D.req.input(p)));
  handle('jade:devicesInstall', async (p) => {
    const { serial } = D.req.serial(p);
    const a = needAdb();
    const root = readSettings().lastRoot;
    const r = await dialog.showOpenDialog(getWin(), { title: 'Choose an APK to install', defaultPath: root && fs.existsSync(root) ? root : undefined, filters: [{ name: 'Android package', extensions: ['apk'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const out = await run(a, D.adb.install(serial, r.filePaths[0]), { timeout: 240000 });
    must(out, 'install');
    return { canceled: false, name: path.basename(r.filePaths[0]) };
  });
  handle('jade:devicesIos', async (p) => iosOp(D.req.ios(p)));
  handle('jade:computerState', async () => computerStatus());
  handle('jade:computerSet', async (p) => {
    const { enabled: on } = D.req.computerSet(p);
    if (on) {
      const r = await dialog.showMessageBox(getWin(), { type: 'warning', title: 'Turn on computer use', message: 'Let Jade control one window on this computer?',
        detail: 'When you pick a window, the AI can take screenshots of it and click and type in it. You approve every single action. A red border shows while it is active, and Esc stops it. Do not pick a window with passwords or private messages.',
        buttons: ['Turn on', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true });
      if (r.response !== 0) return computerStatus();
    } else stopComputer('Turned off.');
    writeSettings({ computerUse: { enabled: on } });
    return computerStatus();
  });
  handle('jade:computerSources', async () => { if (!enabled()) throw new Error('Computer use is off.'); return { sources: await sources() }; });
  handle('jade:computerPick', async (p) => pick(D.req.computerPick(p)));
  handle('jade:computerStop', async () => stopComputer('Stopped.'));
  handle('jade:computerShot', async () => { const s = await computerShot(); return { url: dataUrl(s.png), w: s.w, h: s.h }; });

  return { handlers: { device: agent }, agent, stopComputer, destroy: () => stopComputer(''), computerStatus, listAndroid, _cs: cs };
}

module.exports = { register, defaultExec, OVERLAY_HTML };
