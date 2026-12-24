'use strict';
// Studio: theme packs and plugin manifests (validators), plus a static check of the new renderer files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../renderer/studio-core');
const S = require('../src/lib/studio');

test('built-in themes are valid, the first three keep their place, with readable contrast', () => {
  assert.deepEqual(core.BUILTIN_THEMES.slice(0, 3).map((t) => t.name), ['Jade Navy', 'Jade Light', 'High Contrast Dark']);
  for (const t of core.BUILTIN_THEMES) {
    const r = core.validateTheme({ name: t.name, version: 1, mode: t.mode, colors: t.colors, radius: t.radius });
    assert.ok(r.ok, t.name + ': ' + r.error);
    assert.deepEqual(r.warnings, [], t.name);
    assert.ok(core.contrast(t.colors.text, t.colors.win) >= (core.BUILTIN_THEMES.indexOf(t) < 3 ? 7 : 4.5), t.name + ' text contrast');
  }
});

test('theme validator accepts a good file and keeps only known fields', () => {
  const r = core.validateTheme({ name: 'Sunset', version: 1, mode: 'dark', colors: { win: '#1b1020', blue: '#ff5c8a', text: '#fdf0f5', line: 'rgba(255, 92, 138, 0.3)' }, fonts: { body: 'Inter, sans-serif', mono: 'Fira Code, monospace' }, radius: 12 });
  assert.ok(r.ok, r.error);
  assert.equal(r.theme.fonts.body, '"Inter", sans-serif');
  assert.equal(r.theme.radius, 12);
  const v = core.themeVars(r.theme);
  assert.equal(v['--win'], '#1b1020'); assert.match(v['--bg'], /^#[0-9a-f]{6}$/, 'missing colors are derived from the ones given'); assert.equal(v['--radius'], '12px'); assert.equal(v['--font-display'], null);
  assert.equal(core.themeVars({ mode: 'light', colors: {}, fonts: {} })['--text'], '#14143a', 'a light theme without colors is Jade Light');
});

test('theme validator refuses bad input', () => {
  const bad = (o, re) => { const r = core.validateTheme(o); assert.equal(r.ok, false, JSON.stringify(o)); assert.match(r.error, re); };
  bad(null, /JSON object/); bad([], /JSON object/);
  bad({}, /name/); bad({ name: '<b>x</b>' }, /name/);
  bad({ name: 'x', css: 'body{}' }, /Unknown field/);
  bad({ name: 'x', version: 2 }, /version 1/);
  bad({ name: 'x', mode: 'blue' }, /mode/);
  bad({ name: 'x', colors: { nope: '#fff' } }, /Unknown color/);
  for (const c of ['red', 'url(http://x/y.png)', '#12', 'rgb(1,2)', '#fff; background:url(x)', 5, 'expression(1)']) bad({ name: 'x', colors: { win: c } }, /Color "win"/);
  bad({ name: 'x', fonts: { body: 'url(http://x/f.woff)' } }, /Font "body"/);
  bad({ name: 'x', fonts: { body: 'A; } body { x' } }, /Font "body"/);
  bad({ name: 'x', fonts: { huge: 'Inter' } }, /font slot/);
  bad({ name: 'x', radius: 99 }, /radius/); bad({ name: 'x', radius: '8px' }, /radius/);
});

test('low contrast gives a warning, not a refusal', () => {
  const r = core.validateTheme({ name: 'Dim', colors: { text: '#333344' } });
  assert.ok(r.ok);
  assert.ok(r.warnings.some((w) => /^text on win/.test(w)));
});

test('theme file export keeps only validated fields', () => {
  const t = core.validateTheme({ name: 'Mine', colors: { blue: '#123456' }, fonts: { body: 'Inter' }, radius: 4 }).theme;
  const f = core.themeFile({ ...t, id: 'custom-mine', builtin: false });
  assert.deepEqual(Object.keys(f).sort(), ['colors', 'fonts', 'mode', 'name', 'radius', 'version']);
  assert.ok(core.validateTheme(f).ok);
});

const manifest = () => ({ name: 'hello', version: '1.0.0', description: 'A plugin', panels: [{ id: 'main', title: 'Hello', file: 'panel.html' }], commands: [{ id: 'explain', title: 'Explain', prompt: 'Explain this file.' }] });

test('plugin manifest: a good one', () => {
  const r = core.validatePluginManifest(manifest());
  assert.ok(r.ok, r.error);
  assert.equal(r.manifest.panels[0].file, 'panel.html');
  assert.ok(core.validatePluginManifest({ name: 'tiny', version: '0.0.1' }).ok);
});

test('plugin manifest: no code, no remote, no escapes', () => {
  const bad = (m, re) => { const r = core.validatePluginManifest(m); assert.equal(r.ok, false, JSON.stringify(m)); assert.match(r.error, re); };
  bad(null, /JSON object/);
  for (const k of ['main', 'scripts', 'url', 'permissions', 'install', 'dependencies']) bad({ ...manifest(), [k]: 'x' }, /not allowed/);
  bad({ ...manifest(), name: 'Hello World' }, /name/); bad({ ...manifest(), name: '../x' }, /name/);
  bad({ ...manifest(), version: 'latest' }, /version/);
  for (const f of ['../x.html', '/etc/x.html', 'C:/x.html', 'a\\b.html', 'p.js', 'https://x.test/a.html', 'a//b.html', './a.html', 'a/../b.html']) bad({ ...manifest(), panels: [{ id: 'm', title: 't', file: f }] }, /file must be/);
  bad({ ...manifest(), panels: [{ id: 'm', title: 't', file: 'a.html', src: 'x' }] }, /only has id/);
  bad({ ...manifest(), panels: [{ id: 'M', title: 't', file: 'a.html' }] }, /panel id/);
  bad({ ...manifest(), panels: [{ id: 'm', title: 't', file: 'a.html' }, { id: 'm', title: 't', file: 'b.html' }] }, /twice/);
  bad({ ...manifest(), commands: [{ id: 'c', title: 't', prompt: '' }] }, /prompt/);
  bad({ ...manifest(), commands: [{ id: 'c', title: 't', prompt: 'x', run: 'rm -rf /' }] }, /only has id/);
  bad({ ...manifest(), commands: Array.from({ length: 11 }, (_, i) => ({ id: 'c' + i, title: 't', prompt: 'x' })) }, /at most 10/);
});

test('plugin loader reads valid plugins, hides panels until enabled, and refuses escapes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-plug-'));
  const pdir = (n) => path.join(root, '.jade', 'plugins', n);
  fs.mkdirSync(pdir('hello'), { recursive: true });
  fs.writeFileSync(path.join(pdir('hello'), 'plugin.json'), JSON.stringify(manifest()));
  fs.writeFileSync(path.join(pdir('hello'), 'panel.html'), '<h1>Hi</h1>');
  fs.mkdirSync(pdir('broken'), { recursive: true });
  fs.writeFileSync(path.join(pdir('broken'), 'plugin.json'), '{ nope');
  fs.mkdirSync(pdir('wrongname'), { recursive: true });
  fs.writeFileSync(path.join(pdir('wrongname'), 'plugin.json'), JSON.stringify(manifest()));
  fs.mkdirSync(pdir('esc'), { recursive: true });
  fs.writeFileSync(path.join(root, 'outside.html'), 'secret');
  fs.writeFileSync(path.join(pdir('esc'), 'plugin.json'), JSON.stringify({ ...manifest(), name: 'esc', panels: [{ id: 'm', title: 'x', file: 'link/outside.html' }] }));
  try { fs.symlinkSync(root, path.join(pdir('esc'), 'link'), 'junction'); } catch { /* no symlink right: that case is skipped */ }
  const off = S.loadPlugins(root, {});
  const by = Object.fromEntries(off.map((p) => [p.folder, p]));
  assert.equal(by.hello.ok, true); assert.equal(by.hello.enabled, false); assert.equal(by.hello.html, undefined);
  assert.equal(by.broken.ok, false);
  assert.equal(by.wrongname.ok, false); assert.match(by.wrongname.error, /folder name/);
  const on = S.loadPlugins(root, { hello: true, esc: true });
  const byOn = Object.fromEntries(on.map((p) => [p.folder, p]));
  assert.equal(byOn.hello.html.main, '<h1>Hi</h1>');
  if (fs.existsSync(path.join(pdir('esc'), 'link'))) { assert.equal(byOn.esc.ok, false); assert.match(byOn.esc.error, /outside/); }
  assert.deepEqual(S.loadPlugins(path.join(root, 'none'), {}), []);
});

test('Studio renderer files: no innerHTML, no eval, no remote URLs, loaded by the page', () => {
  const R = path.resolve(__dirname, '..', 'renderer');
  const HTML = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
  for (const f of ['studio-core.js', 'features/studio.js', 'features/studio-view.js', 'features/studio-page.js']) {
    const src = fs.readFileSync(path.join(R, f), 'utf8');
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), f);
    assert.ok(!/https?:\/\//.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), f + ' has a remote URL');
    assert.ok(HTML.includes(`src="${f}"`), f + ' is not loaded');
  }
  assert.ok(HTML.includes('features/studio.css'));
  const page = fs.readFileSync(path.join(R, 'features/studio-page.js'), 'utf8');
  assert.ok(/setAttribute\('sandbox', ''\)/.test(page), 'plugin panels are sandboxed with no allowances');
  assert.ok(!/allow-scripts|allow-same-origin/.test(page));
  assert.ok(/default-src 'none'/.test(page));
});
