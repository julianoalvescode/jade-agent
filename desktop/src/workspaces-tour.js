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
const wt = (o) => ({ path: '', name: '', branch: '', title: '', hidden: false, main: false, workspaceId: '', base: 'main', changed: 0, ahead: 0, behind: 0, last: Date.now() / 1000 - 600, mergedAt: 0, locked: false, missing: false, repos: [], ...o });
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

/** Sample data for the Orca-style rail shot: one group, five projects, hidden worktrees (one project with many), an active worktree
 *  with chats and a model chip, an old worktree (dimmed) and a project with its own logo. Fixed data, no engine request. */
function orcaSample() {
  const now = Date.now() / 1000;
  const h = 3600; const d = 86400;
  let s = core.initial();
  const add = (a) => { s = core.reduce(s, a); return s; };
  add({ type: 'addGroup', name: 'mika' });
  const g = s.groups[0].id;
  [['C:\\w\\upp-checkout', 'upp-checkout'], ['C:\\w\\mika-api', 'mika-api'], ['C:\\w\\design-system', 'design-system'], ['C:\\w\\docs', 'docs'], ['C:\\w\\infra', 'infra']]
    .forEach(([p, n], i) => { add({ type: 'addProject', path: p, name: n, group: g }); add({ type: 'setProject', id: s.projects[i].id, color: core.COLORS[[0, 1, 2, 4, 5][i]] }); });
  add({ type: 'hidden', id: s.projects[1].id, open: false });
  add({ type: 'collapse', id: s.projects[4].id, collapsed: true });
  const found = (root, n) => Array.from({ length: n }, (_, i) => wt({ path: `${root}-found${i}`, name: `found${i}`, branch: `old/found-${i}`, title: `chore: leftover ${i}`, hidden: true, last: now - (40 + i) * d }));
  const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#7fd1ae"/><path d="M8 3 13 8 8 13 3 8z" fill="#0b0b1d"/></svg>';
  const trees = {
    'C:\\w\\upp-checkout': { worktrees: [
      wt({ path: 'C:\\w\\upp-checkout', name: 'upp-checkout', branch: 'main', title: 'Merge pull request #212', main: true, base: '', last: now - 3 * d }),
      wt({ path: 'C:\\wt\\upp-2303', name: 'upp 2303', branch: 'feat/UPPP-2303', title: 'feat(UPPP-2303): show installation currency symbol in the cart', workspaceId: 'o1', changed: 3, ahead: 2, last: now - 19 * h }),
      wt({ path: 'C:\\wt\\upp-2290', name: 'upp 2290', branch: 'fix/UPPP-2290', title: 'fix(UPPP-2290): round the coupon discount', workspaceId: 'o2', ahead: 1, mergedAt: now - 30 * d, last: now - 38 * d }),
      ...found('C:\\wt\\upp', 2)] },
    'C:\\w\\mika-api': { worktrees: [
      wt({ path: 'C:\\w\\mika-api', name: 'mika-api', branch: 'main', title: 'chore: bump deps', main: true, base: '', last: now - 5 * h }),
      wt({ path: 'C:\\wt\\api-null', name: 'api null', branch: 'fix/null-cart', title: 'fix: null cart on guest checkout', workspaceId: 'o3', last: now - 56 * d }),
      ...found('C:\\wt\\api', 5)] },
    'C:\\w\\design-system': { icon: 'data:image/svg+xml;base64,' + Buffer.from(logo).toString('base64'), worktrees: [wt({ path: 'C:\\w\\design-system', name: 'design-system', branch: 'main', title: 'feat: add Tooltip', main: true, base: '', last: now - 2 * h })] },
    'C:\\w\\docs': { worktrees: [wt({ path: 'C:\\w\\docs', name: 'docs', branch: 'main', title: 'docs: install guide', main: true, base: '', last: now - 9 * d })] },
    'C:\\w\\infra': { worktrees: [wt({ path: 'C:\\w\\infra', name: 'infra', branch: 'main', title: 'terraform: tag buckets', main: true, base: '', last: now - 12 * d })] },
  };
  const iso = (sec) => new Date((now - sec) * 1000).toISOString();
  const history = [
    { id: 'o-h1', title: 'Show the installment symbol', root: 'C:\\wt\\upp-2303', live: true, backend: 'claude', model: 'claude-opus-5-5', time: iso(40 * 60) },
    { id: 'o-h2', title: 'Review the cart total rules', root: 'C:\\wt\\upp-2303', backend: 'codex', model: 'gpt-5-codex', time: iso(19 * h) },
    { id: 'o-h3', title: 'Map the billing flow', root: 'C:\\w\\upp-checkout', backend: 'kiro', model: 'auto', time: iso(3 * d) },
  ];
  return { state: s, trees, history, live: { path: 'C:\\wt\\upp-2303', busy: false, waiting: false }, lang: 'pt-BR' };
}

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

    // 5. the Orca-style rail: group, badges and logo, hidden worktrees with the hint, an active card with a chat and a model chip
    await js(`window.jadeApp.projects.demo(${JSON.stringify(orcaSample())})`);
    if (!(await until("document.querySelectorAll('#projects-rail .pr-row').length >= 12 && document.querySelector('#projects-rail .pr-hint-row') && document.querySelector('#projects-rail .pr-chipm')", 5000))) fail('the Orca-style rail did not draw');
    await sleep(500);
    await shot('rail-orca');
    await js('window.jadeApp.projects.demo(null)');

    // 6. a workspace folder: a folder of three repositories becomes one header with a project per repository
    const top = path.join(require('node:os').tmpdir(), 'jade-tour-ws-' + process.pid, 'mika');
    const cp = require('node:child_process');
    ['mika-onboarding-portal', 'mikaflex-portal', 'mikaflex-services'].forEach((n) => {
      const d = path.join(top, n); fs.mkdirSync(d, { recursive: true });
      cp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
      cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init ' + n], { cwd: d });
    });
    fs.mkdirSync(path.join(top, 'notes'), { recursive: true }); // a plain folder is not a repository
    await js(`window.jadeApp.projects.add(${JSON.stringify(top)}, { yes: true })`);
    if (!(await until("document.querySelector('#projects-rail .k-group .pr-wsico') && document.querySelectorAll('#projects-rail .k-project').length >= 3", 15000))) fail('the workspace folder did not draw');
    await js("(async () => { const s = window.jadeApp.projects.state(); for (const p of s.projects.filter((x) => x.collapsed)) await window.jade.projectsDispatch({ action: { type: 'collapse', id: p.id, collapsed: false } }); })()");
    await js('window.jadeApp.projects.refresh()');
    await until("document.querySelectorAll('#projects-rail .k-worktree').length >= 3", 15000);
    await sleep(500);
    await shot('rail-workspace-folder');
    await js("(async () => { const g = window.jadeApp.projects.state().groups.find((x) => x.root); if (g) await window.jade.projectsDispatch({ action: { type: 'removeWorkspace', id: g.id } }); })()");
    try { fs.rmSync(path.dirname(top), { recursive: true, force: true, maxRetries: 3 }); } catch { /* git objects are read-only on Windows; the OS temp folder is cleaned later */ }
  } catch (e) { fail(e && e.message); }
}

module.exports = { tourWorkspaces, orcaSample, sampleProjects, sampleTrees, sampleHistory };
