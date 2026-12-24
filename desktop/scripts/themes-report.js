'use strict';
// Prints the contrast table of every built-in theme (markdown) and the colors the engine lifted to reach WCAG AA. Run: node scripts/themes-report.js
const T = require('../renderer/themes-core');

const SURF = ['win', 'bg', 'bg-alt', 'bar', 'side', 'bg-card', 'blk', 'bubble', 'field'];
const min = (c, fg, bgs) => Math.min(...bgs.map((b) => T.contrast(c[fg], c[b], c.win)));
const f = (n) => n.toFixed(1);
const rows = T.BUILTIN_THEMES.map((t) => {
  const c = t.colors;
  const status = ['success', 'warning', 'danger', 'info'].map((k) => min(c, k, ['win', 'bg-card', 'bar', 'side', 'bubble']));
  const syn = Math.min(...T.GROUPS.syntax.map((k) => min(c, k, ['code-bg', 'win'])));
  const ansi = Math.min(...T.ANSI_NAMES.slice(1).map((n) => min(c, 'ansi-' + n, ['field', 'code-bg', 'win'])));
  const on = Math.min(T.contrast(c['on-blue'], c.blue), T.contrast(c['on-blue'], c['blue-2']));
  return `| ${t.name} | ${t.mode} | ${f(min(c, 'text', SURF))} | ${f(min(c, 'muted', SURF))} | ${f(min(c, 'link', SURF))} | ${f(on)} | ${f(Math.min(...status))} | ${f(syn)} | ${f(ansi)} | ${f(min(c, 'focus', SURF))} | ${t.adjusted.length} |`;
});
console.log('| Theme | Mode | text | muted | link | on accent | status | syntax | ANSI | focus ring | tokens lifted |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
console.log(rows.join('\n'));
console.log('\nSources:');
for (const t of T.BUILTIN_THEMES) console.log(`- ${t.name} (${t.license}): ${t.source}`);
