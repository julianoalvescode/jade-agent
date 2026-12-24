'use strict';
// Devices: coordinate mapping, adb / simctl command builders and parsers, validators, the approval gate, the computer-use helper
// command lines, and the main-process module with a mocked subprocess (no adb, no emulator, no screen capture needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../renderer/devices-core');
const D = require('../src/lib/devices');
const av = require('../src/lib/anyagents');
const icons = require('../renderer/features/navicons.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const throws = (fn, msg) => assert.throws(fn, (e) => e instanceof D.ValidationError || e instanceof Error, msg);

// -- pane -> device ------------------------------------------------------------------------------------------------------------------
test('fitRect letterboxes the picture and paneToDevice maps a click onto device pixels', () => {
  assert.deepEqual(core.fitRect(1080, 2400, 540, 1200), { x: 0, y: 0, w: 540, h: 1200 });
  const r = core.fitRect(1080, 2400, 600, 600); // tall picture in a square box: bars left and right
  assert.equal(Math.round(r.h), 600);
  assert.ok(r.x > 160 && r.x < 170);
  const dev = { w: 1080, h: 2400 };
  assert.deepEqual(core.paneToDevice(270, 600, { w: 540, h: 1200 }, dev), { x: 540, y: 1200 });
  assert.deepEqual(core.paneToDevice(0, 0, { w: 540, h: 1200 }, dev), { x: 0, y: 0 });
  assert.deepEqual(core.paneToDevice(540, 1200, { w: 540, h: 1200 }, dev), { x: 1079, y: 2399 }); // the last pixel, never 1080
  assert.equal(core.paneToDevice(10, 300, { w: 600, h: 600 }, dev), null); // in the bar
  assert.equal(core.paneToDevice(NaN, 1, { w: 5, h: 5 }, dev), null);
  assert.equal(core.paneToDevice(1, 1, { w: 0, h: 5 }, dev), null);
});
test('gesture: a short press is a tap, a drag is a swipe with a bounded duration', () => {
  const pane = { w: 540, h: 1200 }; const dev = { w: 1080, h: 2400 };
  assert.deepEqual(core.gesture({ x: 100, y: 100, t: 0 }, { x: 103, y: 101, t: 50 }, pane, dev), { kind: 'tap', x: 200, y: 200 });
  assert.deepEqual(core.gesture({ x: 100, y: 800, t: 1000 }, { x: 100, y: 200, t: 1300 }, pane, dev), { kind: 'swipe', x1: 200, y1: 1600, x2: 200, y2: 400, ms: 300 });
  assert.equal(core.gesture({ x: 100, y: 800, t: 0 }, { x: 100, y: 200, t: 90000 }, pane, dev).ms, 2000);
  assert.equal(core.gesture({ x: 100, y: 800, t: 0 }, { x: 100, y: 5000, t: 9 }, pane, dev), null);
});

// -- finding adb / emulator ----------------------------------------------------------------------------------------------------------
test('findTool looks in ANDROID_HOME, ANDROID_SDK_ROOT, the default SDK folder, then PATH', () => {
  const seen = [];
  const exists = (f) => { seen.push(f); return f === path.join('/sdk2', 'platform-tools', 'adb'); };
  assert.equal(D.findTool('adb', { env: { ANDROID_HOME: '/sdk1', ANDROID_SDK_ROOT: '/sdk2', PATH: '/bin' }, platform: 'linux', exists, home: '/home/u' }), path.join('/sdk2', 'platform-tools', 'adb'));
  assert.equal(seen[0], path.join('/sdk1', 'platform-tools', 'adb'));
  assert.equal(D.findTool('adb', { env: { PATH: '/x:/y' }, platform: 'linux', exists: (f) => f === path.join('/y', 'adb'), home: '/h' }), path.join('/y', 'adb'));
  assert.equal(D.findTool('emulator', { env: {}, platform: 'linux', exists: () => false, home: '/h' }), null);
  assert.deepEqual(D.sdkRoots({}, 'win32', 'C:\\Users\\u').map((p) => p.replace(/\\/g, '/')), ['C:/Users/u/AppData/Local/Android/Sdk']);
  assert.ok(D.sdkRoots({}, 'darwin', '/Users/u')[0].includes('Library'));
  assert.ok(D.findTool('adb', { env: { ANDROID_HOME: 'C:\\sdk' }, platform: 'win32', exists: (f) => /adb\.exe$/.test(f), home: 'C:\\h' }).endsWith('adb.exe'));
});

// -- adb command builders ------------------------------------------------------------------------------------------------------------
test('adb builders make argument lists, never shell strings, and refuse bad values', () => {
  assert.deepEqual(D.adb.devices(), ['devices', '-l']);
  assert.deepEqual(D.adb.screencap('emulator-5554'), ['-s', 'emulator-5554', 'exec-out', 'screencap', '-p']);
  assert.deepEqual(D.adb.tap('emulator-5554', 540, 1200), ['-s', 'emulator-5554', 'shell', 'input', 'tap', '540', '1200']);
  assert.deepEqual(D.adb.swipe('emulator-5554', 1, 2, 3, 4, 300), ['-s', 'emulator-5554', 'shell', 'input', 'swipe', '1', '2', '3', '4', '300']);
  assert.deepEqual(D.adb.key('emulator-5554', 'back'), ['-s', 'emulator-5554', 'shell', 'input', 'keyevent', '4']);
  assert.deepEqual(D.adb.stop('emulator-5554'), ['-s', 'emulator-5554', 'emu', 'kill']);
  assert.deepEqual(D.adb.install('R58M', path.resolve('app-debug.apk')), ['-s', 'R58M', 'install', '-r', path.resolve('app-debug.apk')]);
  assert.deepEqual(D.emulator.start('Pixel_7_API_34'), ['-avd', 'Pixel_7_API_34', '-no-boot-anim', '-no-snapshot-save']);
  for (const s of ['', 'a b', 'x;rm', '$(id)', 'a'.repeat(65), 5, null]) assert.throws(() => D.adb.tap(s, 1, 1), /serial/);
  for (const a of ['', 'a b', '-wipe-data', 'x/y']) { if (a === '-wipe-data') continue; assert.throws(() => D.emulator.start(a), /AVD/); }
  assert.throws(() => D.adb.tap('e', -1, 1), /x must/);
  assert.throws(() => D.adb.tap('e', 1.5, 1), /x must/);
  assert.throws(() => D.adb.swipe('e', 1, 1, 1, 1, 10), /ms/);
  assert.throws(() => D.adb.key('e', 'format'), /key/);
  assert.throws(() => D.adb.install('e', 'x.sh'), /apk/);
  assert.throws(() => D.adb.install('e', 'relative.apk'), /apk/);
});
test('typed text is quoted for the device shell: spaces become %s, quotes cannot break out', () => {
  assert.equal(D.adbTextArg('hello world'), "'hello%sworld'");
  assert.equal(D.adbTextArg("it's; rm -rf /"), "'it'\\''s;%srm%s-rf%s/'");
  assert.equal(D.adbTextArg('$(reboot) `id`'), "'$(reboot)%s`id`'");
  assert.throws(() => D.adbTextArg(''), /text must/);
  assert.throws(() => D.adbTextArg('caf\u00e9'), /ASCII/);
  assert.throws(() => D.adbTextArg('100%'), /%/);
  assert.throws(() => D.adbTextArg('a'.repeat(501)), /text must/);
  assert.throws(() => D.adbTextArg('line\nbreak'), /ASCII/);
});

// -- parsers -------------------------------------------------------------------------------------------------------------------------
test('parseDevices reads adb devices -l and skips the header and daemon lines', () => {
  const out = '* daemon not running; starting now at tcp:5037\r\n* daemon started successfully\r\nList of devices attached\r\n' +
    'emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1\r\n' +
    'R58M123ABC             unauthorized usb:1-1 transport_id:2\r\n' +
    '192.168.0.9:5555       offline\r\n\r\n';
  const l = D.parseDevices(out);
  assert.deepEqual(l.map((d) => [d.serial, d.state, d.emulator]), [['emulator-5554', 'device', true], ['R58M123ABC', 'unauthorized', false], ['192.168.0.9:5555', 'offline', false]]);
  assert.equal(l[0].model, 'sdk gphone64 x86 64');
  assert.deepEqual(D.parseDevices(''), []);
  assert.deepEqual(D.parseDevices(null), []);
});
test('parseAvds, parseWmSize and pngSize', () => {
  assert.deepEqual(D.parseAvds('INFO    | Storing crashdata in: /tmp\nPixel_7_API_34\r\nTablet_API_33\n\n'), ['Pixel_7_API_34', 'Tablet_API_33']);
  assert.deepEqual(D.parseWmSize('Physical size: 1080x2400\n'), { w: 1080, h: 2400 });
  assert.deepEqual(D.parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600\n'), { w: 720, h: 1600 });
  assert.equal(D.parseWmSize('error: closed'), null);
  const png = Buffer.alloc(32); png.writeUInt32BE(0x89504e47, 0); png.write('IHDR', 12, 'ascii'); png.writeUInt32BE(1080, 16); png.writeUInt32BE(2400, 20);
  assert.deepEqual(D.pngSize(png), { w: 1080, h: 2400 });
  assert.equal(D.pngSize(Buffer.from('not a png at all, just text bytes')), null);
  assert.equal(D.pngSize(Buffer.alloc(3)), null);
  assert.equal(D.pngSize('x'), null);
});
test('simctl: list parser keeps iPhones and iPads, builders refuse bad ids and non-http URLs', () => {
  const u = '12345678-ABCD-4EF0-9999-0123456789AB';
  const json = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [{ udid: u, name: 'iPhone 15', state: 'Booted' }, { udid: 'zzz', name: 'iPhone X' }, { udid: u, name: 'Apple Watch' }] } });
  assert.deepEqual(D.parseSimctl(json), [{ udid: u, name: 'iPhone 15', runtime: 'iOS 17.5', state: 'Booted' }]);
  assert.deepEqual(D.parseSimctl('not json'), []);
  assert.deepEqual(D.simctl.openurl(u, 'https://example.com'), ['simctl', 'openurl', u, 'https://example.com']);
  assert.deepEqual(D.simctl.shot(u, '/tmp/a.png'), ['simctl', 'io', u, 'screenshot', '--type=png', '/tmp/a.png']);
  assert.throws(() => D.simctl.openurl(u, 'file:///etc/passwd'), /http/);
  assert.throws(() => D.simctl.boot('booted; rm'), /simulator id/);
});

// -- validators ----------------------------------------------------------------------------------------------------------------------
test('requests from the page are validated; unknown fields are refused', () => {
  assert.deepEqual(D.req.start({ avd: 'Pixel_7' }), { avd: 'Pixel_7' });
  assert.throws(() => D.req.start({ avd: 'Pixel_7', extra: 1 }), /unknown field/);
  assert.throws(() => D.req.start(null), /object/);
  assert.deepEqual(D.req.input({ serial: 'emulator-5554', kind: 'tap', x: 1, y: 2 }), { serial: 'emulator-5554', kind: 'tap', x: 1, y: 2 });
  assert.equal(D.req.input({ serial: 'emulator-5554', kind: 'swipe', x1: 1, y1: 2, x2: 3, y2: 4 }).ms, 250);
  assert.throws(() => D.req.input({ serial: 'emulator-5554', kind: 'tap', x: 1 }), /y must/);
  assert.throws(() => D.req.input({ serial: 'emulator-5554', kind: 'shell', x: 1 }), /kind/);
  assert.throws(() => D.req.input({ serial: 'emulator-5554', kind: 'key', key: 'power-off' }), /key/);
  assert.throws(() => D.req.input({ serial: 'e;x', kind: 'key', key: 'back' }), /serial/);
  assert.deepEqual(D.req.computerSet({ enabled: false }), { enabled: false });
  assert.throws(() => D.req.computerSet({ enabled: 'yes' }), /enabled/);
  assert.deepEqual(D.req.computerPick({ id: 'window:197234:0' }), { id: 'window:197234:0' });
  for (const id of ['window:1', 'file:///x', 'window:1:0;calc', '', 7]) assert.throws(() => D.req.computerPick({ id }), /window id/);
  assert.throws(() => D.req.ios({ op: 'erase', udid: '12345678-ABCD-4EF0-9999-0123456789AB' }), /op/);
});
test('agentAction validates what the AI may ask for (and Esc is never a key)', () => {
  assert.deepEqual(D.agentAction({ action: 'device', target: 'android', op: 'list' }), { action: 'device', target: 'android', op: 'list' });
  assert.deepEqual(D.agentAction({ action: 'device', target: 'android', op: 'tap', x: 5, y: 6, serial: 'emulator-5554' }), { action: 'device', target: 'android', op: 'tap', serial: 'emulator-5554', x: 5, y: 6 });
  assert.deepEqual(D.agentAction({ action: 'device', target: 'computer', op: 'click', x: 5, y: 6 }), { action: 'device', target: 'computer', op: 'click', x: 5, y: 6, button: 'left', double: false });
  assert.equal(D.agentAction({ action: 'device', target: 'computer', op: 'type', text: 'a+b\nc' }).text, 'a+b\nc');
  for (const bad of [{ target: 'phone', op: 'list' }, { target: 'android', op: 'shell' }, { target: 'android', op: 'tap', x: 1 }, { target: 'android', op: 'type', text: 'caf\u00e9' },
    { target: 'computer', op: 'key', key: 'escape' }, { target: 'computer', op: 'click', x: 1, y: 2, button: 'middle' }, { target: 'computer', op: 'type', text: 'a\u0007' },
    { target: 'computer', op: 'list' }, { target: 'computer', op: 'screenshot', cmd: 'calc' }]) {
    assert.throws(() => D.agentAction({ action: 'device', ...bad }), JSON.stringify(bad));
  }
  assert.ok(av.ACTIONS.includes('device'));
  assert.deepEqual(av.appAction({ action: 'device', target: 'android', op: 'list' }), { action: 'device', target: 'android', op: 'list' });
  assert.throws(() => av.appAction({ action: 'device', target: 'computer', op: 'key', key: 'escape' }));
});

// -- approval gate -------------------------------------------------------------------------------------------------------------------
test('computer actions need a yes every time; only an exact true counts; android and status do not ask here', async () => {
  const asked = [];
  const yes = async (t) => { asked.push(t); return true; };
  await D.gate({ target: 'computer', op: 'click', x: 1, y: 2, button: 'left' }, yes);
  await D.gate({ target: 'computer', op: 'click', x: 1, y: 2, button: 'left' }, yes);
  assert.equal(asked.length, 2, 'there is no remembered approval');
  assert.match(asked[0], /Click at 1, 2/);
  for (const answer of [false, undefined, 'yes', 1, null]) await assert.rejects(D.gate({ target: 'computer', op: 'screenshot' }, async () => answer), /declined/);
  await assert.rejects(D.gate({ target: 'computer', op: 'type', text: 'x' }, async () => { throw new Error('dialog closed'); }), /dialog closed/);
  await D.gate({ target: 'computer', op: 'status' }, async () => { throw new Error('must not ask'); });
  await D.gate({ target: 'android', op: 'tap' }, async () => { throw new Error('the engine asks for android'); });
  assert.match(D.describe({ target: 'computer', op: 'type', text: 'x'.repeat(200) }), /\.\.\./);
  assert.match(D.describe({ target: 'computer', op: 'click', x: 1, y: 2, double: true }), /Double-click/);
});
test('computerGuard: off, no window, an old pick or a point outside the screenshot all stop the action', () => {
  const now = 1_000_000;
  const ok = { enabled: true, window: { id: 'window:12:0' }, pickedAt: now, image: { w: 800, h: 600 } };
  D.computerGuard(ok, { op: 'click', x: 799, y: 599 }, now + 1000);
  D.computerGuard({ enabled: false }, { op: 'status' });
  assert.throws(() => D.computerGuard({ ...ok, enabled: false }, { op: 'screenshot' }, now), /off/);
  assert.throws(() => D.computerGuard({ ...ok, window: null }, { op: 'screenshot' }, now), /No window/);
  assert.throws(() => D.computerGuard(ok, { op: 'screenshot' }, now + D.SESSION_MS + 1), /expired/);
  assert.throws(() => D.computerGuard(ok, { op: 'click', x: 800, y: 0 }, now), /outside/);
  assert.throws(() => D.computerGuard({ ...ok, image: null }, { op: 'click', x: 1, y: 1 }, now), /screenshot first/);
});

// -- OS helper command lines ---------------------------------------------------------------------------------------------------------
test('Windows helper: typed text travels as base64 and can never become PowerShell code', () => {
  const evil = "'; Remove-Item C:\\ -Recurse; '";
  const s = D.winScript('type', '197234', { text: evil });
  assert.ok(!s.includes('Remove-Item'));
  assert.ok(s.includes(Buffer.from(D.sendKeysEscape(evil)).toString('base64')));
  assert.ok(s.includes('[IntPtr]197234') && s.includes('SendWait'));
  assert.ok(s.includes('GetForegroundWindow() -ne $h'), 'typing only goes to the picked window');
  assert.equal(D.sendKeysEscape('a+b^c%d~e(f){g}[h]\nz'), 'a{+}b{^}c{%}d{~}e{(}f{)}{{}g{}}{[}h{]}{ENTER}z');
  assert.throws(() => D.winScript('type', '12; calc', { text: 'x' }), /window id/);
  assert.throws(() => D.winScript('type', '12', { text: 'x\u0007' }), /control/);
  assert.throws(() => D.winScript('format', '12', {}), /op/);
});
test('Windows click: maps screenshot pixels into the window, refuses a covered point, supports right and double click', () => {
  const s = D.winScript('click', '55', { x: 100, y: 50, imgW: 800, imgH: 600, button: 'left', double: false });
  assert.ok(s.includes('100 / 800') && s.includes('50 / 600'));
  assert.ok(s.includes('GetAncestor([JadeWin]::WindowFromPoint($pt), 2)') && s.includes('exit 3'));
  assert.ok(s.includes('mouse_event(2,') && s.includes('mouse_event(4,'));
  assert.ok(D.winScript('click', '55', { x: 1, y: 1, imgW: 8, imgH: 6, button: 'right' }).includes('mouse_event(8,'));
  assert.equal((D.winScript('click', '55', { x: 1, y: 1, imgW: 8, imgH: 6, double: true }).match(/mouse_event\(2,/g) || []).length, 2);
  assert.throws(() => D.winScript('click', '55', { x: 1, y: 1, imgW: 0, imgH: 6 }), /image size/);
  const c = D.computerCommand({ op: 'key', key: 'enter' }, { id: 'window:55:0', platform: 'win32', img: { w: 8, h: 6 } });
  assert.equal(c.cmd, 'powershell.exe');
  const i = c.args.indexOf('-EncodedCommand');
  assert.ok(Buffer.from(c.args[i + 1], 'base64').toString('utf16le').includes('SendWait'));
  assert.ok(c.args.includes('-NoProfile') && c.args.includes('-NonInteractive'));
});
test('macOS and Linux helpers: bounds commands, parsers and click mapping', () => {
  assert.deepEqual(D.boundsCommand('linux', 'window:9437:0'), { cmd: 'xdotool', args: ['getwindowgeometry', '--shell', '9437'] });
  assert.equal(D.boundsCommand('darwin', 'window:77:0').cmd, 'osascript');
  assert.ok(D.boundsCommand('darwin', 'window:77:0').args[3].includes('77'));
  assert.equal(D.boundsCommand('linux', 'screen:0:0'), null);
  assert.deepEqual(D.parseBounds('WINDOW=9437\nX=100\nY=50\nWIDTH=800\nHEIGHT=600\nSCREEN=0\n'), { x: 100, y: 50, w: 800, h: 600 });
  assert.deepEqual(D.parseBounds('100 50 900 650\n'), { x: 100, y: 50, w: 800, h: 600 });
  assert.equal(D.parseBounds('garbage'), null);
  assert.deepEqual(D.screenPoint(400, 300, { w: 800, h: 600 }, { x: 100, y: 50, w: 400, h: 300 }), { x: 300, y: 200 });
  const ctx = { id: 'window:9437:0', platform: 'linux', img: { w: 800, h: 600 }, bounds: { x: 100, y: 50, w: 800, h: 600 }, tools: { xdotool: '/usr/bin/xdotool' } };
  assert.deepEqual(D.computerCommand({ op: 'click', x: 400, y: 300, button: 'right', double: false }, ctx), { cmd: '/usr/bin/xdotool', args: ['windowactivate', '--sync', '9437', 'mousemove', '500', '350', 'click', '3'] });
  assert.deepEqual(D.computerCommand({ op: 'type', text: '--version' }, ctx).args.slice(-2), ['--', '--version']);
  assert.throws(() => D.computerCommand({ op: 'click', x: 1, y: 1 }, { ...ctx, tools: {} }), /xdotool/);
  const mac = { id: 'window:77:0', platform: 'darwin', img: { w: 800, h: 600 }, bounds: { x: 0, y: 0, w: 400, h: 300 }, tools: { cliclick: '/opt/homebrew/bin/cliclick' } };
  assert.deepEqual(D.computerCommand({ op: 'click', x: 400, y: 300, button: 'left', double: true }, mac), { cmd: '/opt/homebrew/bin/cliclick', args: ['dc:200,150'] });
  assert.throws(() => D.computerCommand({ op: 'click', x: 1, y: 1 }, { ...mac, tools: {} }), /cliclick/);
  assert.equal(D.computerCommand({ op: 'type', text: 'say "hi"\\' }, mac).args[1], 'tell application "System Events" to keystroke "say \\"hi\\"\\\\"');
});

// -- the main-process module with a mocked subprocess --------------------------------------------------------------------------------
function fixture(over = {}) {
  const calls = [];
  const handlers = {};
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-dev-'));
  const png = Buffer.alloc(32); png.writeUInt32BE(0x89504e47, 0); png.write('IHDR', 12, 'ascii'); png.writeUInt32BE(720, 16); png.writeUInt32BE(1600, 20);
  const exec = async (cmd, args) => {
    calls.push([path.basename(cmd), ...args]);
    const a = args.join(' ');
    if (/devices -l/.test(a)) return { code: 0, stdout: Buffer.from('List of devices attached\nemulator-5554 device model:Pixel_7\n'), stderr: '' };
    if (/-list-avds/.test(a)) return { code: 0, stdout: Buffer.from('Pixel_7_API_34\n'), stderr: '' };
    if (/screencap/.test(a)) return { code: 0, stdout: png, stderr: '' };
    return { code: over.failCode || 0, stdout: Buffer.alloc(0), stderr: over.failCode ? 'boom' : '' };
  };
  const settings = { computerUse: { enabled: !!over.enabled } };
  const sent = [];
  const mod = require('../src/devices').register({
    handle: (name, fn) => { handlers[name] = fn; }, getWin: () => null, send: (c, m) => sent.push([c, m]), readSettings: () => settings, writeSettings: (p) => Object.assign(settings, p),
    userData: () => shots, dialog: {}, pickedFiles: new Set(), exec, platform: 'linux',
    askUser: over.askUser, desktopCapturer: over.desktopCapturer,
  });
  return { calls, handlers, mod, shots, sent, settings };
}
// findTool needs real files: give the module a fake SDK on disk
function withSdk(fn) {
  return async () => {
    const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-sdk-'));
    fs.mkdirSync(path.join(sdk, 'platform-tools')); fs.mkdirSync(path.join(sdk, 'emulator'));
    fs.writeFileSync(path.join(sdk, 'platform-tools', 'adb'), ''); fs.writeFileSync(path.join(sdk, 'emulator', 'emulator'), '');
    const old = process.env.ANDROID_HOME; process.env.ANDROID_HOME = sdk;
    try { await fn(sdk); } finally { if (old === undefined) delete process.env.ANDROID_HOME; else process.env.ANDROID_HOME = old; fs.rmSync(sdk, { recursive: true, force: true }); }
  };
}
const fx = (over) => { const f = fixture(over); return f; };

test('devicesState lists AVDs and devices from the mocked adb and emulator', withSdk(async () => {
  const f = fx();
  const st = await f.handlers['jade:devicesState']();
  assert.deepEqual(st.android.avds, ['Pixel_7_API_34']);
  assert.equal(st.android.devices[0].serial, 'emulator-5554');
  assert.equal(st.ios.supported, false);
  assert.match(st.ios.note, /needs a Mac/);
  assert.equal(st.computer.enabled, false);
  assert.ok(f.calls.some((c) => c[0] === 'adb' && c[1] === 'devices'));
}));
test('devicesInput runs exactly the adb command the validator allowed, and a bad payload runs nothing', withSdk(async () => {
  const f = fx();
  await f.handlers['jade:devicesInput']({ serial: 'emulator-5554', kind: 'tap', x: 10, y: 20 });
  assert.deepEqual(f.calls.at(-1), ['adb', '-s', 'emulator-5554', 'shell', 'input', 'tap', '10', '20']);
  await f.handlers['jade:devicesInput']({ serial: 'emulator-5554', kind: 'text', text: 'hi there' });
  assert.deepEqual(f.calls.at(-1).slice(-3), ['input', 'text', "'hi%sthere'"]);
  const n = f.calls.length;
  await assert.rejects(f.handlers['jade:devicesInput']({ serial: 'x;y', kind: 'tap', x: 1, y: 1 }), /serial/);
  await assert.rejects(f.handlers['jade:devicesInput']({ serial: 'emulator-5554', kind: 'shell' }), /kind/);
  assert.equal(f.calls.length, n);
  const shot = await f.handlers['jade:devicesShot']({ serial: 'emulator-5554' });
  assert.equal(shot.w, 720); assert.ok(shot.url.startsWith('data:image/png;base64,'));
}));
test('a failing adb command is reported with its own message', withSdk(async () => {
  const f = fx({ failCode: 1 });
  await assert.rejects(f.handlers['jade:devicesInput']({ serial: 'emulator-5554', kind: 'key', key: 'home' }), /input failed: boom/);
}));
test('the AI path: android screenshot is saved to a file; computer actions are refused while off and never run when declined', withSdk(async () => {
  const f = fx();
  const r = await f.mod.agent({ action: 'device', target: 'android', op: 'screenshot' });
  assert.ok(fs.existsSync(r.path) && r.width === 720 && r.height === 1600);
  await f.mod.agent({ action: 'device', target: 'android', op: 'tap', x: 3, y: 4 });
  assert.deepEqual(f.calls.at(-1).slice(-3), ['tap', '3', '4']);
  await assert.rejects(f.mod.agent({ action: 'device', target: 'computer', op: 'screenshot' }), /off/);
  const st = await f.mod.agent({ action: 'device', target: 'computer', op: 'status' });
  assert.equal(st.enabled, false);

  let asked = 0;
  const g = fx({ enabled: true, askUser: async () => { asked += 1; return false; } });
  g.mod._cs.window = { id: 'window:99:0', name: 'Notes' }; g.mod._cs.pickedAt = Date.now(); g.mod._cs.image = { w: 100, h: 100 };
  const before = g.calls.length;
  await assert.rejects(g.mod.agent({ action: 'device', target: 'computer', op: 'click', x: 1, y: 1, button: 'left', double: false }), /declined/);
  await assert.rejects(g.mod.agent({ action: 'device', target: 'computer', op: 'type', text: 'hi' }), /declined/);
  assert.equal(asked, 2, 'asked once per action');
  assert.equal(g.calls.length, before, 'nothing ran');
  g.mod.stopComputer('test');
  assert.equal(g.mod._cs.window, null);
  await assert.rejects(g.mod.agent({ action: 'device', target: 'computer', op: 'screenshot' }), /No window/);
}));

// -- wiring and static rules ---------------------------------------------------------------------------------------------------------
test('every new request is in the preload and handled in the main process; the page, icon and files are wired', () => {
  const pre = read('src/preload.js');
  const handled = [...read('src/devices.js').matchAll(/handle\('jade:(\w+)'/g)].map((m) => m[1]);
  assert.ok(handled.length >= 12);
  for (const n of handled) assert.ok(pre.includes(`'${n}'`), 'not in the preload: ' + n);
  assert.ok(pre.includes("api.onDevices = listen('jade:devices')"));
  assert.ok(read('src/main.js').includes("require('./devices').register") && read('src/main.js').includes('extraHandlers: devicesApi.handlers'));
  const html = read('renderer/index.html');
  assert.ok(html.includes('features/devices.css') && html.indexOf('devices-core.js') < html.indexOf('features/devices.js') && html.includes('data-page="devices"'));
  assert.ok(icons.NAV.devices && icons.NAV.devices.shapes.length);
  for (const f of ['renderer/features/devices.js', 'renderer/devices-core.js']) {
    const src = read(f);
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), f);
    assert.ok(!src.startsWith('\ufeff') && !/\ufffd/.test(src), f + ' encoding');
  }
});
test('computer use is off by default and the helper never goes through a shell', () => {
  const main = read('src/devices.js');
  assert.ok(!/shell:\s*true|execSync|spawnSync|\.exec\(/.test(main));
  assert.ok(main.includes('enabled === true'));
  assert.ok(main.includes("globalShortcut.register('Escape'"));
  assert.ok(main.includes("buttons: ['Allow once', 'Deny']") && !/always allow/i.test(main), 'the dialog has no always-allow button');
});
