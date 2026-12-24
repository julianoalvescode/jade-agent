'use strict';
// Evidence only (--capture-dir and --tour): real workspaces on the tour project (git worktrees under the temp config folder), the
// Workspaces page, split panes, Jump anywhere and the Projects rail (on fixed sample data, no engine request).
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/projects-core');

function sampleProjects() {
  let s = core.initial();
  const add = (a) => { s = core.reduce(s, a); return s; };
  add({ type: 'addGroup', name: 'Riachuelo' }); add({ type: 'addGroup', name: 'Pessoal' });
  const g = s.groups.map((x) => x.id);
  add({ type: 'addProject', path: 'C:\\work\\riachuelo\\checkout-web', name: 'checkout-web', group: g[0] });
  add({ type: 'addProject', path: 'C:\\work\\riachuelo\\platform', name: 'platform (api, web, infra)', group: g[0] });
  add({ type: 'addProject', path: 'C:\\home\\blog', name: 'blog', group: g[1] });
  add({ type: 'addProject', path: 'C:\\home\\dotfiles', name: 'dotfiles', group: g[1] });
  add({ type: 'addProject', path: 'C:\\tmp\\scratch', name: 'scratch' });
  const ids = s.projects.map((p) => p.id);
  add({ type: 'setProject', id: ids[1], color: core.COLORS[1] }); add({ type: 'setProject', id: ids[2], color: core.COLORS[3] });
  return s;
}
const wt = (o) => ({ path: '', name: '', branch: '', main: false, workspaceId: '', base: 'main', changed: 0, ahead: 0, behind: 0, last: Date.now() / 1000 - 600, mergedAt: 0, locked: false, missing: false, repos: [], ...o });
function sampleTrees() {
  const now = Date.now() / 1000;
  return {
    'C:\\work\\riachuelo\\checkout-web': { worktrees: [
      wt({ path: 'C:\\work\\riachuelo\\checkout-web', name: 'checkout-web', branch: 'main', main: true, base: '', last: now - 86400 }),
      wt({ path: 'C:\\wt\\fix-coupon', name: 'fix coupon rounding', branch: 'jade/fix-coupon', workspaceId: 'a1', changed: 3, ahead: 2, behind: 1, last: now - 120 }),
      wt({ path: 'C:\\wt\\shipping-line', name: 'shipping line', branch: 'jade/shipping-line', workspaceId: 'a2', changed: 5, ahead: 1, last: now - 3 * 3600 }),
      wt({ path: 'C:\\wt\\old-banner', name: 'old banner', branch: 'jade/old-banner', workspaceId: 'a3', mergedAt: now - 86400 * 2, last: now - 86400 * 2 }),
    ] },
    'C:\\work\\riachuelo\\platform': { multi: true, worktrees: [
      wt({ path: 'C:\\work\\riachuelo\\platform', name: 'platform', main: true, base: '', changed: 1, last: now - 7200, repos: [{ name: 'api', branch: 'main', changed: 1 }, { name: 'web', branch: 'main', changed: 0 }, { name: 'infra', branch: 'main', changed: 0 }] }),
      wt({ path: 'C:\\wt\\platform-sso', name: 'sso login', branch: 'jade/sso-login', workspaceId: 'b1', changed: 4, ahead: 3, last: now - 900, repos: [{ name: 'api', branch: 'jade/sso-login', changed: 3 }, { name: 'web', branch: 'jade/sso-login', changed: 1 }, { name: 'infra', branch: 'jade/sso-login', changed: 0 }] }),
    ] },
    'C:\\home\\blog': { worktrees: [wt({ path: 'C:\\home\\blog', name: 'blog', branch: 'main', main: true, base: '', last: now - 86400 * 9 }), wt({ path: 'C:\\wt\\dark-mode', name: 'dark mode', branch: 'jade/dark-mode', workspaceId: 'c1', changed: 2, last: now - 86400 })] },
    'C:\\home\\dotfiles': { worktrees: [wt({ path: 'C:\\home\\dotfiles', name: 'dotfiles', branch: 'main', main: true, base: '', last: now - 86400 * 30 })] },
    'C:\\tmp\\scratch': { worktrees: [wt({ path: 'C:\\tmp\\scratch', name: 'scratch', branch: 'main', main: true, base: '', changed: 7, last: now - 40 })] },
  };
}
const sampleHistory = () => [
  { id: 'h1', title: 'Fix coupon rounding in the cart', root: 'C:\\wt\\fix-coupon', live: true }, { id: 'h2', title: 'Add a test for 10% discounts', root: 'C:\\wt\\fix-coupon' },
  { id: 'h3', title: 'Shipping line in the summary', root: 'C:\\wt\\shipping-line' }, { id: 'h4', title: 'Map the SSO flow', root: 'C:\\wt\\platform-sso' },
  { id: 'h5', title: 'Review the billing rules', root: 'C:\\work\\riachuelo\\checkout-web' },
];

async function tourWorkspaces({ call, root, js, until, shot, sleep }) {
  const fail = (m) => console.error('[tour] failed workspaces:', m);
  try {
    // 1. real workspaces on the tour project
    const a = (await call('workspace_create', { root, name: 'fix coupon rounding' }, 60000)).workspace;
    const b = (await call('workspace_create', { root, name: 'shipping line' }, 60000)).workspace;
    fs.writeFileSync(path.join(a.path, 'src', 'app.js'), 'const a = 1;\nconst b = 2.5;\n');
    fs.writeFileSync(path.join(a.path, 'coupon.txt'), 'new\n');
    fs.writeFileSync(path.join(b.path, 'ship.txt'), 'line\n');
    await js('window.jadeApp.workspaces.refresh()');
    await js("window.jadeApp.openPage('workspaces')");
    if (!(await until("document.querySelectorAll('.ws-row').length >= 2 && document.querySelector('.ws-chip[data-status=\"review\"]')", 15000))) fail('the workspace rows did not draw');
    await shot('work-workspaces');
    await js("window.jadeApp.closePage()");

    // 2. split panes: chat | terminal, with the changes under the chat
    await js("window.jadeApp.panes.reset(); window.jadeApp.panes.split('terminal', 'right')");
    await js("window.jadeApp.panes.focus('p1'); window.jadeApp.panes.split('changes', 'bottom')");
    if (!(await until("document.querySelectorAll('.sp-leaf').length === 3", 5000))) fail('the panes did not split');
    await sleep(900);
    await shot('work-split');
    await js('window.jadeApp.panes.reset()');
    await until("!window.jadeApp.panes.active()", 3000);

    // 3. jump anywhere
    await js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true }))");
    if (!(await until("document.querySelector('dialog.jmp').open", 3000))) fail('Ctrl+E did not open');
    await js("(() => { const i = document.querySelector('.jmp .sx-pal-input'); i.value = 'coup'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await sleep(500);
    if (!(await until("document.querySelectorAll('.jmp .sx-pal-item').length >= 1", 3000))) fail('no jump result');
    await shot('work-jump');
    await js("document.querySelector('dialog.jmp').close()");

    // 4. the Projects rail on sample data
    const demo = { state: sampleProjects(), trees: sampleTrees(), history: sampleHistory(), live: { path: 'C:\\wt\\fix-coupon', busy: true, waiting: false } };
    demo.trees['C:\\work\\riachuelo\\platform'].worktrees[1].path = 'C:\\wt\\platform-sso';
    demo.live = { path: 'C:\\wt\\platform-sso', busy: true, waiting: true };
    await js(`window.jadeApp.projects.demo(${JSON.stringify(demo)})`);
    if (!(await until("document.querySelectorAll('#projects-rail .pr-row').length >= 12", 5000))) fail('the rail did not draw');
    await sleep(500);
    await shot('work-projects-rail');
    await js('window.jadeApp.projects.demo(null)');
  } catch (e) { fail(e && e.message); }
}

module.exports = { tourWorkspaces, sampleProjects, sampleTrees, sampleHistory };
