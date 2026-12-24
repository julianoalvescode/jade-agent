'use strict';
// Devices, pure parts (no Electron, so they are unit tested): where adb and the emulator live, the argument lists for adb / emulator /
// xcrun simctl, parsers for their output, the validators for every request, the approval gate for actions the AI asks for, and the
// command lines of the computer-use helper for each OS. Nothing here runs a process: src/devices.js does, with execFile (never a shell).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../../renderer/devices-core');

class ValidationError extends Error {}
const bad = (m) => { throw new ValidationError(m); };
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

const SERIAL = /^[A-Za-z0-9._:-]{1,64}$/;
const AVD = /^[A-Za-z0-9._-]{1,64}$/;
const UDID = /^[A-Fa-f0-9-]{36}$/;
const SOURCE = /^(window|screen):\d{1,12}:\d{1,6}$/;
const MAX_COORD = 20000;
const MAX_TEXT = 500;
const ANDROID_KEYS = { back: 4, home: 3, recents: 187, enter: 66, delete: 67, power: 26, volume_up: 24, volume_down: 25, menu: 82 };
// Esc is not in this list on purpose: Esc is the kill switch of computer use.
const COMPUTER_KEYS = { enter: '{ENTER}', tab: '{TAB}', backspace: '{BACKSPACE}', delete: '{DELETE}', up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}', home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}', space: ' ' };
const XDO_KEYS = { enter: 'Return', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', space: 'space' };
const MAC_KEYS = { enter: 36, tab: 48, backspace: 51, delete: 117, up: 126, down: 125, left: 123, right: 124, home: 115, end: 119, pageup: 116, pagedown: 121, space: 49 };

// ---------------------------------------------------------------- finding the tools
/** Folders that may hold the Android SDK, in order: the env vars the user set, then the default install folder of the OS. */
function sdkRoots(env = process.env, platform = process.platform, home = os.homedir()) {
  const list = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT];
  if (platform === 'win32') list.push(path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Android', 'Sdk'));
  else if (platform === 'darwin') list.push(path.join(home, 'Library', 'Android', 'sdk'));
  else list.push(path.join(home, 'Android', 'Sdk'));
  return [...new Set(list.filter((d) => typeof d === 'string' && d.trim()))];
}

/** The full path of adb / emulator (or, for helpers, any program on PATH), or null. `exists` is injectable for tests. */
function findTool(name, { env = process.env, platform = process.platform, exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }, home } = {}) {
  const exe = platform === 'win32' ? name + '.exe' : name;
  const sub = name === 'adb' ? 'platform-tools' : name === 'emulator' ? 'emulator' : null;
  const cands = [];
  if (sub) for (const r of sdkRoots(env, platform, home)) cands.push(path.join(r, sub, exe));
  const sep = platform === 'win32' ? ';' : ':';
  for (const d of String(env.PATH || env.Path || '').split(sep)) if (d.trim()) cands.push(path.join(d.replace(/^"|"$/g, ''), exe));
  return cands.find(exists) || null;
}

// ---------------------------------------------------------------- Android: argument lists
const serialOf = (s) => (typeof s === 'string' && SERIAL.test(s) ? s : bad('serial is not valid'));
const avdOf = (s) => (typeof s === 'string' && AVD.test(s) ? s : bad('AVD name is not valid'));
const coord = (v, name) => (Number.isInteger(v) && v >= 0 && v <= MAX_COORD ? v : bad(`${name} must be a whole number from 0 to ${MAX_COORD}`));

/** adb's `input text` takes one shell word: spaces become %s, and the word is single-quoted for the device's shell. ASCII only. */
function adbTextArg(text) {
  if (typeof text !== 'string' || !text.length || text.length > MAX_TEXT) bad('text must be 1 to ' + MAX_TEXT + ' characters');
  if (/[^\x20-\x7e]/.test(text)) bad('adb can only type plain ASCII text');
  if (text.includes('%')) bad('the % character cannot be typed with adb');
  return "'" + text.replace(/'/g, "'\\''").replace(/ /g, '%s') + "'";
}

const adb = {
  devices: () => ['devices', '-l'],
  size: (serial) => ['-s', serialOf(serial), 'shell', 'wm', 'size'],
  screencap: (serial) => ['-s', serialOf(serial), 'exec-out', 'screencap', '-p'],
  tap: (serial, x, y) => ['-s', serialOf(serial), 'shell', 'input', 'tap', String(coord(x, 'x')), String(coord(y, 'y'))],
  swipe: (serial, x1, y1, x2, y2, ms = 250) => ['-s', serialOf(serial), 'shell', 'input', 'swipe', String(coord(x1, 'x1')), String(coord(y1, 'y1')), String(coord(x2, 'x2')), String(coord(y2, 'y2')), String(Number.isInteger(ms) && ms >= 50 && ms <= 5000 ? ms : bad('ms must be 50 to 5000'))],
  text: (serial, text) => ['-s', serialOf(serial), 'shell', 'input', 'text', adbTextArg(text)],
  key: (serial, key) => ['-s', serialOf(serial), 'shell', 'input', 'keyevent', String(ANDROID_KEYS[key] || bad('key is not allowed'))],
  install: (serial, apk) => (/\.apk$/i.test(String(apk)) && path.isAbsolute(apk) ? ['-s', serialOf(serial), 'install', '-r', apk] : bad('pick an .apk file')),
  stop: (serial) => ['-s', serialOf(serial), 'emu', 'kill'],
};
const emulator = {
  list: () => ['-list-avds'],
  start: (avd) => ['-avd', avdOf(avd), '-no-boot-anim', '-no-snapshot-save'],
};

// ---------------------------------------------------------------- Android: parsers
/** `adb devices -l` -> [{ serial, state, model, emulator }] (header and daemon lines skipped). */
function parseDevices(out) {
  const list = [];
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = /^(\S+)\s+(device|offline|unauthorized|authorizing|no permissions\S*)\b(.*)$/.exec(line.trim());
    if (!m || !SERIAL.test(m[1])) continue;
    const kv = {};
    for (const t of m[3].trim().split(/\s+/)) { const i = t.indexOf(':'); if (i > 0) kv[t.slice(0, i)] = t.slice(i + 1); }
    list.push({ serial: m[1], state: m[2], model: String(kv.model || kv.device || '').replace(/_/g, ' '), emulator: m[1].startsWith('emulator-') });
  }
  return list;
}
/** `emulator -list-avds`: one name per line; INFO/WARNING lines of newer builds are dropped. */
function parseAvds(out) {
  return String(out || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => AVD.test(l) && !/^(INFO|WARNING|ERROR)$/i.test(l));
}
/** `adb shell wm size`: "Physical size: 1080x2400" (an "Override size" line wins when there is one). */
function parseWmSize(out) {
  let found = null;
  for (const m of String(out || '').matchAll(/(Physical|Override) size:\s*(\d{2,5})x(\d{2,5})/g)) if (!found || m[1] === 'Override') found = { w: +m[2], h: +m[3] };
  return found;
}
/** Width and height from a PNG's IHDR chunk, or null when the bytes are not a PNG. */
function pngSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  return w > 0 && h > 0 && w < 20000 && h < 20000 ? { w, h } : null;
}

// ---------------------------------------------------------------- iOS Simulator (macOS only)
const simctl = {
  list: () => ['simctl', 'list', 'devices', 'available', '-j'],
  boot: (udid) => ['simctl', 'boot', udidOf(udid)],
  shutdown: (udid) => ['simctl', 'shutdown', udidOf(udid)],
  shot: (udid, file) => ['simctl', 'io', udidOf(udid), 'screenshot', '--type=png', file],
  openurl: (udid, url) => ['simctl', 'openurl', udidOf(udid), /^https?:\/\/[^\s]{1,2000}$/i.test(String(url)) ? url : bad('only http and https addresses can be opened')],
};
const udidOf = (s) => (typeof s === 'string' && UDID.test(s) ? s : bad('simulator id is not valid'));
/** `simctl list devices available -j` -> [{ udid, name, runtime, state }] */
function parseSimctl(json) {
  let data;
  try { data = typeof json === 'string' ? JSON.parse(json) : json; } catch { return []; }
  const out = [];
  if (!isObj(data) || !isObj(data.devices)) return out;
  for (const [rt, list] of Object.entries(data.devices)) {
    if (!Array.isArray(list)) continue;
    const runtime = rt.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '').replace(/-/g, ' ').replace(/^(\w+) (\d+) (\d+).*/, '$1 $2.$3');
    for (const d of list) if (isObj(d) && UDID.test(String(d.udid)) && /iPhone|iPad/.test(String(d.name))) out.push({ udid: d.udid, name: String(d.name).slice(0, 80), runtime, state: String(d.state || '') });
  }
  return out;
}

// ---------------------------------------------------------------- requests from the page
const only = (p, keys) => { if (!isObj(p)) bad('payload must be an object'); for (const k of Object.keys(p)) if (!keys.includes(k)) bad(`unknown field ${k}`); return p; };
const req = {
  start: (p) => ({ avd: avdOf(only(p, ['avd']).avd) }),
  serial: (p) => ({ serial: serialOf(only(p, ['serial']).serial) }),
  /** One input from the pane: tap, swipe, type or key. */
  input: (p) => {
    only(p, ['serial', 'kind', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'ms', 'text', 'key']);
    const serial = serialOf(p.serial);
    switch (p.kind) {
      case 'tap': return { serial, kind: 'tap', x: coord(p.x, 'x'), y: coord(p.y, 'y') };
      case 'swipe': return { serial, kind: 'swipe', x1: coord(p.x1, 'x1'), y1: coord(p.y1, 'y1'), x2: coord(p.x2, 'x2'), y2: coord(p.y2, 'y2'), ms: p.ms === undefined ? 250 : p.ms };
      case 'text': adbTextArg(p.text); return { serial, kind: 'text', text: p.text };
      case 'key': if (!ANDROID_KEYS[p.key]) bad('key is not allowed'); return { serial, kind: 'key', key: p.key };
      default: return bad('kind is not allowed');
    }
  },
  ios: (p) => {
    only(p, ['op', 'udid', 'url']);
    if (!['boot', 'shutdown', 'shot', 'openurl'].includes(p.op)) bad('op is not allowed');
    const out = { op: p.op, udid: udidOf(p.udid) };
    if (p.op === 'openurl') out.url = simctl.openurl(p.udid, p.url)[3];
    return out;
  },
  computerSet: (p) => { if (!isObj(p) || typeof only(p, ['enabled']).enabled !== 'boolean') bad('enabled must be true or false'); return { enabled: p.enabled }; },
  computerPick: (p) => ({ id: sourceId(only(p, ['id']).id) }),
};
const sourceId = (s) => (typeof s === 'string' && SOURCE.test(s) ? s : bad('window id is not valid'));

// ---------------------------------------------------------------- what the AI may ask for (`jade app device ...`)
const ANDROID_OPS = ['list', 'screenshot', 'tap', 'swipe', 'type', 'key'];
const COMPUTER_OPS = ['status', 'screenshot', 'click', 'type', 'key'];
/** The body of an app-channel `device` action, validated. Same rules as the page; text is checked here and again where it is used. */
function agentAction(body) {
  const b = only(body, ['action', 'target', 'op', 'serial', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'ms', 'text', 'key', 'button', 'double']);
  if (b.target === 'android') {
    if (!ANDROID_OPS.includes(b.op)) bad('op is not allowed for android');
    const out = { action: 'device', target: 'android', op: b.op };
    if (b.serial !== undefined && b.serial !== null && b.serial !== '') out.serial = serialOf(b.serial);
    if (b.op === 'tap') Object.assign(out, { x: coord(b.x, 'x'), y: coord(b.y, 'y') });
    if (b.op === 'swipe') Object.assign(out, { x1: coord(b.x1, 'x1'), y1: coord(b.y1, 'y1'), x2: coord(b.x2, 'x2'), y2: coord(b.y2, 'y2'), ms: b.ms === undefined ? 250 : (adb.swipe('a', 0, 0, 0, 0, b.ms), b.ms) });
    if (b.op === 'type') { adbTextArg(b.text); out.text = b.text; }
    if (b.op === 'key') { if (!ANDROID_KEYS[b.key]) bad('key is not allowed'); out.key = b.key; }
    return out;
  }
  if (b.target === 'computer') {
    if (!COMPUTER_OPS.includes(b.op)) bad('op is not allowed for computer');
    const out = { action: 'device', target: 'computer', op: b.op };
    if (b.op === 'click') {
      Object.assign(out, { x: coord(b.x, 'x'), y: coord(b.y, 'y'), button: b.button === undefined ? 'left' : b.button, double: b.double === true });
      if (!['left', 'right'].includes(out.button)) bad('button must be left or right');
    }
    if (b.op === 'type') out.text = computerText(b.text);
    if (b.op === 'key') { if (!COMPUTER_KEYS[b.key]) bad('key is not allowed (Esc is reserved to stop computer use)'); out.key = b.key; }
    return out;
  }
  return bad('target must be android or computer');
}
function computerText(t) {
  if (typeof t !== 'string' || !t.length || t.length > MAX_TEXT) bad('text must be 1 to ' + MAX_TEXT + ' characters');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(t)) bad('text has control characters');
  return t;
}

// ---------------------------------------------------------------- the approval gate (computer use)
/** One line the user reads in the approval box. Never contains more than the action itself. */
function describe(act) {
  const t = act.target === 'computer' ? 'the chosen window' : (act.serial || 'the Android device');
  switch (act.op) {
    case 'screenshot': return `Take a screenshot of ${t}`;
    case 'click': return `${act.double ? 'Double-click' : act.button === 'right' ? 'Right-click' : 'Click'} at ${act.x}, ${act.y} in ${t}`;
    case 'tap': return `Tap ${act.x}, ${act.y} on ${t}`;
    case 'swipe': return `Swipe from ${act.x1}, ${act.y1} to ${act.x2}, ${act.y2} on ${t}`;
    case 'type': return `Type "${String(act.text).slice(0, 80).replace(/[\r\n]+/g, ' / ')}${String(act.text).length > 80 ? '...' : ''}" in ${t}`;
    case 'key': return `Press ${act.key} in ${t}`;
    default: return `${act.op} on ${t}`;
  }
}
/** Computer use: every action but `status` asks, each time. There is no "always". Android asks in the engine (the chat's approval card). */
const needsApproval = (act) => act.target === 'computer' && act.op !== 'status';
const SESSION_MS = 30 * 60 * 1000;
/** Computer use must be turned on and a window picked (and the pick not too old), or nothing runs. */
function computerGuard(state, act, now = Date.now()) {
  if (act.op === 'status') return;
  if (!state || state.enabled !== true) throw new Error('Computer use is off. Turn it on in Devices first.');
  if (!state.window || !SOURCE.test(state.window.id)) throw new Error('No window is chosen. Pick one in Devices first.');
  if (now - state.pickedAt > SESSION_MS) throw new Error('The chosen window expired. Pick it again in Devices.');
  if (act.op === 'click' && state.image && (act.x >= state.image.w || act.y >= state.image.h)) throw new Error('That point is outside the last screenshot. Take a new screenshot first.');
  if (act.op === 'click' && !state.image) throw new Error('Take a screenshot first, then click on points in it.');
}
/** `ask(text) -> Promise<boolean>`; anything but exactly `true` is a refusal. Returns once the user allowed this one action. */
async function gate(act, ask) {
  if (!needsApproval(act)) return;
  const ok = await ask(describe(act));
  if (ok !== true) throw new Error('The user declined this action.');
}

// ---------------------------------------------------------------- computer-use helper: one command per action and OS
const windowNumber = (id) => /^window:(\d{1,12}):\d{1,6}$/.exec(sourceId(id))?.[1] || null;
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
/** SendKeys treats + ^ % ~ ( ) { } [ ] as commands: each becomes {c}; a newline is Enter. */
function sendKeysEscape(t) { return String(t).replace(/\r\n|\r|\n/g, '\u0000').replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`).replace(/\u0000/g, '{ENTER}'); }

const WIN_TYPES = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class JadeWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
}
'@
`;
const WIN_HEAD = (hwnd) => `$ErrorActionPreference = 'Stop'
${WIN_TYPES}$h = [IntPtr]${hwnd}
if (-not [JadeWin]::IsWindow($h)) { [Console]::Error.WriteLine('The window is closed.'); exit 2 }
if ([JadeWin]::IsIconic($h)) { [void][JadeWin]::ShowWindow($h, 9) }
[void][JadeWin]::SetForegroundWindow($h); Start-Sleep -Milliseconds 150
`;

/** Windows: PowerShell with a tiny user32 P/Invoke (mouse_event, SetCursorPos) and SendKeys. Text travels as base64, so it can never become code. */
function winScript(op, hwnd, p = {}) {
  if (!/^\d{1,12}$/.test(String(hwnd))) bad('window id is not valid');
  if (op === 'rect') return `$ErrorActionPreference = 'Stop'\n${WIN_TYPES}$r = New-Object JadeWin+RECT\n[void][JadeWin]::GetWindowRect([IntPtr]${hwnd}, [ref]$r)\n[Console]::Out.WriteLine("$($r.Left) $($r.Top) $($r.Right) $($r.Bottom)")\n`;
  if (op === 'click') {
    const [px, py, iw, ih] = [coord(p.x, 'x'), coord(p.y, 'y'), coord(p.imgW, 'imgW'), coord(p.imgH, 'imgH')];
    if (!iw || !ih) bad('image size is missing');
    const [down, up] = p.button === 'right' ? [8, 16] : [2, 4];
    const press = `[JadeWin]::mouse_event(${down}, 0, 0, 0, [UIntPtr]::Zero); [JadeWin]::mouse_event(${up}, 0, 0, 0, [UIntPtr]::Zero)`;
    return `${WIN_HEAD(hwnd)}$r = New-Object JadeWin+RECT
[void][JadeWin]::GetWindowRect($h, [ref]$r)
$x = [int]($r.Left + [math]::Round(${px} / ${iw} * ($r.Right - $r.Left)))
$y = [int]($r.Top + [math]::Round(${py} / ${ih} * ($r.Bottom - $r.Top)))
$pt = New-Object JadeWin+POINT; $pt.X = $x; $pt.Y = $y
$top = [JadeWin]::GetAncestor([JadeWin]::WindowFromPoint($pt), 2)
if ($top -ne $h) { [Console]::Error.WriteLine('Another window covers that point.'); exit 3 }
[void][JadeWin]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 40
${press}
${p.double ? `Start-Sleep -Milliseconds 60; ${press}\n` : ''}`;
  }
  if (op === 'type' || op === 'key') {
    const keys = op === 'key' ? (COMPUTER_KEYS[p.key] || bad('key is not allowed')) : sendKeysEscape(computerText(p.text));
    return `${WIN_HEAD(hwnd)}if ([JadeWin]::GetForegroundWindow() -ne $h) { [Console]::Error.WriteLine('The window is not in front.'); exit 3 }
Add-Type -AssemblyName System.Windows.Forms
$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${psq(b64(keys))}))
[System.Windows.Forms.SendKeys]::SendWait($t)
`;
  }
  return bad('op is not allowed');
}
const winCommand = (op, hwnd, p) => ({ cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(winScript(op, hwnd, p), 'utf16le').toString('base64')] });

const jsq = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
/** macOS window bounds through JXA (CoreGraphics window list). Needs the Screen Recording permission. */
const macBoundsJs = (num) => `ObjC.import('CoreGraphics'); const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionIncludingWindow, ${Number(num)}))); const b = l[0].kCGWindowBounds; b.X + ' ' + b.Y + ' ' + (b.X + b.Width) + ' ' + (b.Y + b.Height)`;

/** The command that prints "left top right bottom" of the picked window. */
function boundsCommand(platform, id) {
  const num = windowNumber(id);
  if (!num) return null;
  if (platform === 'win32') return winCommand('rect', num);
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-l', 'JavaScript', '-e', macBoundsJs(num)] };
  return { cmd: 'xdotool', args: ['getwindowgeometry', '--shell', num] };
}
/** "L T R B" (win, mac) or xdotool's `X=..\nY=..\nWIDTH=..\nHEIGHT=..` -> { x, y, w, h }. */
function parseBounds(text) {
  const t = String(text || '');
  const sh = { X: /^X=(-?\d+)/m, Y: /^Y=(-?\d+)/m, W: /^WIDTH=(\d+)/m, H: /^HEIGHT=(\d+)/m };
  if (sh.X.test(t) && sh.W.test(t)) return { x: +sh.X.exec(t)[1], y: +sh.Y.exec(t)[1], w: +sh.W.exec(t)[1], h: +sh.H.exec(t)[1] };
  const m = /(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/.exec(t);
  return m && +m[3] > +m[1] && +m[4] > +m[2] ? { x: +m[1], y: +m[2], w: +m[3] - +m[1], h: +m[4] - +m[2] } : null;
}
/** The point on screen for a point (px, py) of a screenshot of size img, when the window sits at `bounds`. */
const screenPoint = (px, py, img, bounds) => ({ x: Math.round(bounds.x + (px / img.w) * bounds.w), y: Math.round(bounds.y + (py / img.h) * bounds.h) });

/**
 * One command for one computer action. ctx: { id, platform, img: {w,h}, bounds: {x,y,w,h} (macOS, Linux), tools: { cliclick, xdotool } }.
 * On Windows the script finds the window itself and refuses when another window covers the point.
 */
function computerCommand(act, ctx) {
  const { id, platform, img, bounds, tools = {} } = ctx;
  const num = windowNumber(id);
  if (!num) bad('window id is not valid');
  if (platform === 'win32') return winCommand(act.op, num, { ...act, imgW: img && img.w, imgH: img && img.h });
  if (platform === 'darwin') {
    if (act.op === 'click') {
      if (!tools.cliclick) throw new Error('Clicking on macOS needs cliclick (brew install cliclick).');
      const pt = screenPoint(act.x, act.y, img, bounds);
      return { cmd: tools.cliclick, args: [`${act.double ? 'dc' : act.button === 'right' ? 'rc' : 'c'}:${pt.x},${pt.y}`] };
    }
    if (act.op === 'type') return { cmd: 'osascript', args: ['-e', `tell application "System Events" to keystroke ${jsq(computerText(act.text).replace(/\r\n|\r|\n/g, ' '))}`] };
    if (act.op === 'key') return { cmd: 'osascript', args: ['-e', `tell application "System Events" to key code ${MAC_KEYS[act.key] || bad('key is not allowed')}`] };
  }
  if (platform === 'linux') {
    const x = tools.xdotool;
    if (!x) throw new Error('Computer use on Linux needs xdotool (X11 only).');
    if (act.op === 'click') {
      const pt = screenPoint(act.x, act.y, img, bounds);
      return { cmd: x, args: ['windowactivate', '--sync', num, 'mousemove', String(pt.x), String(pt.y), 'click', ...(act.double ? ['--repeat', '2'] : []), act.button === 'right' ? '3' : '1'] };
    }
    if (act.op === 'type') return { cmd: x, args: ['windowactivate', '--sync', num, 'type', '--delay', '20', '--', computerText(act.text)] };
    if (act.op === 'key') return { cmd: x, args: ['windowactivate', '--sync', num, 'key', '--', XDO_KEYS[act.key] || bad('key is not allowed')] };
  }
  return bad('this action is not available on ' + platform);
}

module.exports = {
  ValidationError, SERIAL, AVD, UDID, SOURCE, ANDROID_KEYS, COMPUTER_KEYS, SESSION_MS,
  sdkRoots, findTool, adb, emulator, adbTextArg, parseDevices, parseAvds, parseWmSize, pngSize, simctl, parseSimctl,
  req, sourceId, agentAction, describe, needsApproval, computerGuard, gate,
  windowNumber, sendKeysEscape, winScript, boundsCommand, parseBounds, screenPoint, computerCommand, core,
};
