'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../renderer/themes-core');
const S = require('../src/lib/themestate');

const SURFACES = ['win', 'bg', 'bg-alt', 'bar', 'side', 'bg-card', 'blk', 'bubble', 'field'];
const names = T.BUILTIN_THEMES.map((t) => t.name);
const ratio = (c, a, b) => T.contrast(a, b, c.win);

test('the built-in themes are the requested ones', () => {
  for (const n of ['Jade Navy', 'Jade Light', 'High Contrast Dark', 'High Contrast Light', 'Dracula', 'Nord', 'One Dark', 'Solarized Dark', 'Solarized Light', 'Gruvbox Dark', 'Gruvbox Light',
    'Tokyo Night', 'Catppuccin Latte', 'Catppuccin Frappé', 'Catppuccin Macchiato', 'Catppuccin Mocha', 'Monokai', 'GitHub Dark', 'GitHub Light', 'Rosé Pine', 'Rosé Pine Dawn']) assert.ok(names.includes(n), n);
  assert.equal(T.BUILTIN_THEMES[0].id, 'jade-navy');
  assert.equal(new Set(T.BUILTIN_THEMES.map((t) => t.id)).size, T.BUILTIN_THEMES.length);
  assert.equal(T.resolveId('high-contrast'), 'high-contrast-dark', 'the old id still resolves');
});

test('every built-in defines every semantic token with a valid color, cites a source and a permissive license', () => {
  for (const t of T.BUILTIN_THEMES) {
    for (const k of T.COLOR_TOKENS) assert.ok(T.COLOR_RE.test(t.colors[k] || ''), `${t.name}: ${k} = ${t.colors[k]}`);
    assert.match(t.source, /^https:\/\//, t.name);
    assert.match(t.license, /^(MIT|Apache-2\.0|Jade)/, t.name);
  }
});

for (const t of T.BUILTIN_THEMES) {
  test(`contrast (WCAG AA): ${t.name}`, () => {
    const c = t.colors;
    for (const fg of ['text', 'muted', 'link']) for (const s of SURFACES) assert.ok(ratio(c, c[fg], c[s]) >= 4.5, `${fg} on ${s}: ${ratio(c, c[fg], c[s]).toFixed(2)}`);
    assert.ok(ratio(c, c.strong, c.bg) >= 4.5, 'strong fills carry --bg text');
    for (const b of ['blue', 'blue-2']) assert.ok(ratio(c, c['on-blue'], c[b]) >= 4.5, `on-blue on ${b}`);
    assert.ok(ratio(c, c.text, c['blue-deep']) >= 4.5, 'text on blue-deep');
    for (const k of ['success', 'warning', 'danger', 'info', 'diff-add', 'diff-del']) for (const s of ['win', 'bg-card', 'bar', 'side', 'bubble']) assert.ok(ratio(c, c[k], c[s]) >= 4.5, `${k} on ${s}`);
    for (const k of T.GROUPS.syntax) for (const s of ['code-bg', 'win']) assert.ok(ratio(c, c[k], c[s]) >= 4.5, `${k} on ${s}: ${ratio(c, c[k], c[s]).toFixed(2)}`);
    T.ANSI_NAMES.forEach((n, i) => { for (const s of ['field', 'code-bg', 'win']) assert.ok(ratio(c, c['ansi-' + n], c[s]) >= (i === 0 ? 3 : 4.5), `ansi-${n} on ${s}`); });
    for (const s of SURFACES) assert.ok(ratio(c, c.focus, c[s]) >= 3, `focus ring on ${s}`);
    for (const s of ['win', 'bar', 'side']) assert.ok(ratio(c, c['dot-idle'], c[s]) >= 3, `idle dot on ${s}`);
    assert.ok(ratio(c, c['ht-dot'], c['ht-bg']) >= 3, 'halftone dots on their fill');
    assert.ok(T.contrast(c.paper, c.ink) >= 15, 'QR paper and ink');
    if (t.id.startsWith('high-contrast')) { assert.ok(ratio(c, c.line, c.win) >= 3, 'HC borders'); assert.ok(ratio(c, c.text, c.win) >= 7, 'HC text is AAA'); }
  });
}

test('lifted colors are listed in `adjusted` and only built from palette colors', () => {
  const dracula = T.BUILTIN_THEMES.find((t) => t.id === 'dracula');
  assert.ok(dracula.adjusted.every((a) => T.COLOR_RE.test(a.from) && T.COLOR_RE.test(a.to) && a.from !== a.to));
  const sol = T.BUILTIN_THEMES.find((t) => t.id === 'solarized-dark');
  assert.ok(sol.adjusted.some((a) => a.token === 'text'), 'Solarized base0 misses 4.5:1 and is lifted');
  const navy = T.BUILTIN_THEMES.find((t) => t.id === 'jade-navy');
  assert.equal(navy.colors.win, '#0e0e26', 'the default keeps its pinned colors');
});

test('theme schema: strict keys, colors and fonts (no CSS can get in)', () => {
  const bad = (x, re) => { const r = T.validateTheme(x); assert.equal(r.ok, false); assert.match(r.error, re); };
  bad(null, /JSON object/);
  bad({ name: 'x', css: 'body{}' }, /Unknown field/);
  bad({ name: 'x', colors: { nope: '#fff' } }, /Unknown color/);
  for (const c of ['red', 'url(http://x/y.png)', '#12', 'rgb(1,2)', '#fff; background:url(x)', 5, 'expression(1)', 'var(--text)', 'color-mix(in srgb, red, blue)']) bad({ name: 'x', colors: { win: c } }, /Color "win"/);
  bad({ name: 'x', fonts: { body: 'url(http://x)' } }, /Font "body"/);
  bad({ name: 'x', fonts: { body: 'a; b' } }, /Font "body"/);
  bad({ name: '<script>', colors: {} }, /name/);
  bad({ name: 'x', radius: 99 }, /radius/);
  bad({ name: 'x', mode: 'blue' }, /mode/);
  const ok = T.validateTheme({ name: 'Sunset ✓'.replace('✓', 'é'), colors: { win: '#1b1020', 'syn-keyword': '#ff5c8a', 'ansi-red': 'rgba(255, 0, 0, 0.5)' }, fonts: { mono: 'Fira Code, monospace' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.theme.fonts.mono, '"Fira Code", monospace');
});

test('every built-in exports as a valid file and imports back unchanged', () => {
  for (const t of T.BUILTIN_THEMES) {
    const file = T.themeFile({ ...t, colors: T.resolveColors(t) });
    const r = T.validateTheme(JSON.parse(JSON.stringify(file)));
    assert.equal(r.ok, true, t.name + ' ' + r.error);
    assert.deepEqual(T.resolveColors(r.theme), t.colors, t.name);
    assert.ok(JSON.stringify(file).length < 8 * 1024);
  }
});

test('a partial theme gets every token and a low contrast warning', () => {
  const v = T.themeVars(T.validateTheme({ name: 'Sunset', colors: { win: '#1b1020', blue: '#ff5c8a', text: '#fdf0f5' } }).theme);
  for (const k of T.COLOR_TOKENS) assert.ok(T.COLOR_RE.test(v['--' + k]), k);
  assert.equal(v['--win'], '#1b1020');
  const w = T.validateTheme({ name: 'Dim', colors: { text: '#333344', win: '#222233' } });
  assert.ok(w.warnings.some((x) => /text on win/.test(x)));
});

test('accent override keeps readable text on the accent', () => {
  for (const id of ['jade-navy', 'jade-light', 'dracula', 'catppuccin-latte']) {
    const t = T.BUILTIN_THEMES.find((x) => x.id === id);
    for (const accent of ['#ff0000', '#ffee00', '#808080', '#00ff88']) {
      const c = T.withAccent(t.colors, accent, t.mode);
      assert.ok(T.contrast(c['on-blue'], c.blue) >= 4.5 && T.contrast(c['on-blue'], c['blue-2']) >= 4.5, `${id} ${accent}`);
    }
  }
  assert.deepEqual(T.withAccent(T.NAVY, 'red; x', 'dark'), T.NAVY, 'a bad accent changes nothing');
});

test('Monaco theme: every color is hex and follows the tokens; light themes use the light base', () => {
  for (const t of T.BUILTIN_THEMES) {
    const m = T.monacoTheme(t.colors, t.mode);
    assert.equal(m.base, t.mode === 'light' ? 'vs' : 'vs-dark');
    for (const [k, v] of Object.entries(m.colors)) assert.match(v, /^#[0-9a-f]{6}([0-9a-f]{2})?$/i, `${t.name} ${k}`);
    for (const r of m.rules) assert.match(r.foreground, /^[0-9a-f]{6}$/i);
    assert.equal(m.colors['editor.background'], t.colors.win);
    assert.equal(m.rules.find((r) => r.token === 'keyword').foreground, t.colors['syn-keyword'].slice(1));
  }
});

test('terminal (xterm-like) theme maps the 16 ANSI colors', () => {
  const t = T.terminalTheme(T.NAVY);
  assert.equal(t.red, T.NAVY['ansi-red']);
  assert.equal(t.brightBlue, T.NAVY['ansi-bright-blue']);
  assert.equal(Object.keys(t).length, 4 + 16);
});

test('VS Code importer: maps the main keys and reports the rest', () => {
  const text = `// a comment
  { "name": "My Dark", "type": "dark",
    "colors": { "editor.background": "#101820", "editor.foreground": "#e0e6ee", "sideBar.background": "#0c121a", "button.background": "#2b7de9", "terminal.ansiRed": "#ff5555",
      "terminal.ansiBrightGreen": "#55ff88", "editor.selectionBackground": "#2b7de955", "activityBar.badge.background": "#f00", "some.unknown.key": "#123456", },
    "tokenColors": [ { "scope": ["comment", "punctuation.definition.comment"], "settings": { "foreground": "#7a8a99" } }, { "scope": "keyword.control", "settings": { "foreground": "#c792ea" } },
      { "scope": "string.quoted", "settings": { "foreground": "#c3e88d" } } ] }`;
  const r = T.importVSCode(text);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.theme.name, 'My Dark');
  assert.equal(r.theme.colors.win, '#101820');
  assert.equal(r.theme.colors.side, '#0c121a');
  assert.equal(r.theme.colors.blue, '#2b7de9');
  assert.equal(r.theme.colors['ansi-red'], '#ff5555');
  assert.equal(r.theme.colors['ansi-bright-green'], '#55ff88');
  assert.equal(r.theme.colors['syn-comment'], '#7a8a99');
  assert.equal(r.theme.colors['syn-keyword'], '#c792ea');
  assert.equal(r.theme.colors['syn-string'], '#c3e88d');
  assert.ok(r.report.unmapped.includes('some.unknown.key') && r.report.unmapped.includes('activityBar.badge.background'));
  assert.ok(r.report.mapped.length >= 8);
  const full = T.resolveColors(r.theme);
  for (const k of T.COLOR_TOKENS) assert.ok(T.COLOR_RE.test(full[k]), k);
});

test('VS Code importer: refuses what is not a theme and drops non-hex values', () => {
  assert.equal(T.importVSCode('not json').ok, false);
  assert.equal(T.importVSCode('{"name":"x"}').ok, false);
  assert.equal(T.importVSCode('x'.repeat(3 * 1024 * 1024)).ok, false);
  const r = T.importVSCode('{"colors":{"editor.background":"url(http://evil/x)","editor.foreground":"#fff; x"}, "tokenColors":[{"scope":"comment","settings":{"foreground":"#888888"}}]}');
  assert.equal(r.ok, true);
  assert.equal(r.theme.colors.win, undefined);
  assert.ok(r.report.ignored.length === 2);
});

test('saved choice: follow system, aliases, accent and fonts are validated', () => {
  let st = S.resolveState({}, true);
  assert.equal(st.effective, 'jade-navy');
  st = S.resolveState({ studioTheme: 'high-contrast' }, true);
  assert.equal(st.current, 'high-contrast-dark');
  const patch = S.followPatch({}, { on: true, light: 'solarized-light', dark: 'dracula' });
  assert.equal(S.resolveState(patch, true).effective, 'dracula');
  assert.equal(S.resolveState(patch, false).effective, 'solarized-light');
  assert.throws(() => S.followPatch({}, { dark: 'solarized-light' }), /needs a dark theme/);
  assert.throws(() => S.followPatch({}, { light: 'nope' }), /unknown theme/);
  assert.deepEqual(S.selectPatch({ studioFollow: { on: true } }, 'nord'), { studioFollow: { on: true, light: 'jade-light', dark: 'nord' } }, 'while following, a pick fills the slot of its mode');
  assert.deepEqual(S.accentPatch({ color: '#ABCDEF' }), { studioAccent: '#abcdef' });
  for (const c of ['red', '#abc', '#abcdefg', 'url(x)', 5]) assert.throws(() => S.accentPatch({ color: c }), /accent/);
  assert.deepEqual(S.accentPatch({ color: null }), { studioAccent: null });
  assert.deepEqual(S.fontsPatch({}, { mono: 'Fira Code' }), { studioFonts: { mono: '"Fira Code"' } });
  assert.throws(() => S.fontsPatch({}, { body: 'x; y' }), /Font/);
  assert.throws(() => S.fontsPatch({}, { display: 'Inter' }), /unknown font slot/);
  assert.equal(S.resolveState({ studioAccent: 'bad', studioFonts: { body: 'url(x)' } }, true).accent, null, 'a hand-edited settings file cannot inject');
  assert.throws(() => S.selectPatch({}, 'nope'), /unknown theme/);
});

test('imported themes: id, limit and delete', () => {
  const theme = T.validateTheme({ name: 'Mine', colors: { blue: '#123456' } }).theme;
  const a = S.addCustom({}, theme);
  assert.equal(a.id, 'custom-mine');
  const b = S.addCustom({ studioThemes: a.studioThemes }, theme);
  assert.equal(b.id, 'custom-mine-2');
  assert.equal(S.listThemes(b.studioThemes).length, T.BUILTIN_THEMES.length + 2);
  assert.throws(() => S.addCustom({ studioThemes: Array.from({ length: S.MAX_CUSTOM_THEMES }, (_, i) => ({ id: 'custom-' + i })) }, theme), /Delete one first/);
  const d = S.deletePatch({ studioTheme: 'custom-mine', studioThemes: b.studioThemes, studioFollow: { on: true, dark: 'custom-mine' } }, 'custom-mine');
  assert.equal(d.studioTheme, 'jade-navy');
  assert.equal(d.studioFollow.dark, 'jade-navy');
  assert.throws(() => S.deletePatch({}, 'nord'), /only imported/);
});

const DATA = { rows: [], totals: {}, meta: { from: '2026-05-01', to: '2026-05-31' } };
test('report colors: print by default, the theme on request, solid hex only', () => {
  const v = T.reportVars(T.themeVars(T.BUILTIN_THEMES.find((t) => t.id === 'dracula')));
  assert.equal(Object.keys(v).length, 8);
  for (const x of Object.values(v)) assert.match(x, /^#[0-9a-f]{6}$/);
  assert.ok(T.contrast(v['--rp-ink'], v['--rp-paper']) >= 4.5 && T.contrast(v['--rp-on-accent'], v['--rp-accent']) >= 4.5);
  assert.equal(require('../src/lib/reports').reportSave({ format: 'pdf', data: DATA }).paper, 'print');
  assert.throws(() => require('../src/lib/reports').reportSave({ format: 'pdf', paper: 'x', data: DATA }), /paper/);
});
