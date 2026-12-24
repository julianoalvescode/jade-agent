'use strict';
// The window/taskbar icon must come from a packaged folder: build/ is not in the app, so Electron's default icon showed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MAIN = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('the window icon is loaded from renderer/assets, which is packaged', () => {
  const m = /icon:\s*path\.join\(([^)]*)\)/.exec(MAIN);
  assert.ok(m, 'BrowserWindow has an icon');
  assert.ok(!/'build'/.test(m[1]), 'not from build/ (not packaged)');
  assert.ok(/'renderer'/.test(m[1]) && /'assets'/.test(m[1]));
  assert.ok(PKG.build.files.some((f) => f.startsWith('renderer/')), 'renderer/ is packaged');
});

test('prepare-assets copies the icons next to the renderer assets and redraws stale ones', () => {
  const prep = fs.readFileSync(path.join(ROOT, 'scripts', 'prepare-assets.js'), 'utf8');
  assert.ok(/copyFileSync\(iconIco, path\.join\(ASSETS, 'icon\.ico'\)\)/.test(prep));
  assert.ok(/copyFileSync\(iconPng, path\.join\(ASSETS, 'icon\.png'\)\)/.test(prep));
  assert.ok(/stale\(iconPng\) \|\| stale\(iconIco\)/.test(prep));
});
