'use strict';
// Evidence only (--capture-dir and --tour): the themed select in the real window. A New workspace style dialog with a long branch list
// (open, filtered, no matches), the keyboard and the 'change' event, the Settings page, a light theme and Dracula. It also checks that no
// native select is left on the page and that the combobox attributes are right.
const BRANCHES = ['main', 'develop', 'chore/jest-isolated-modules', 'feat/252650-aprovacao-massa-amostras', 'feat/252650-integracao-back', 'feat/257451-nova-amostra-reprovacao', 'feat/257513-logs-tabela-medidas',
  'feat/261058-conjunto-listagens', 'feat/261062-bom-conjunto', 'feat/261063-bol-conjunto', 'feat/262350-precotacao-conjunto', 'feat/265228-graficos-amostras-home', 'feat/265230-editar-ma2', 'feat/265230-fluxo-revisao',
  'feat/265230-listagem-amostras-home', 'feat/265230-similar-erp-code', 'feat/265239-logs-amostras', 'feat/266298-amostras-conjunto', 'feat/266298-front-back-final', 'feat/290556-262350-simulacao-conjunto', 'feat/290556-simul-conjuntos', 'feat/312984-bol-conjunto-sem-mock', 'fix/login-redirect', 'release/2.6'];

async function tourSelects({ js, until, shot, sleep, record }) {
  const fail = (m) => record('selects: ' + m);
  const open = (sel) => js(`(() => { const t = document.querySelector(${JSON.stringify(sel)}); if (t) t.click(); return !!t; })()`);
  const popReady = (n) => until(`!!document.querySelector('.jsel-pop') && document.querySelectorAll('.jsel-opt').length ${n}`, 5000);
  const wasPanel = await js("document.getElementById('app').classList.contains('has-panel')");
  try {
    // 1. a dialog like New workspace, with a long branch list
    await js(`(() => {
      const d = document.createElement('dialog'); d.className = 'modal ws-dialog'; d.id = 'sel-demo'; d.setAttribute('aria-label', 'New workspace');
      const f = document.createElement('form'); f.className = 'modal-body'; f.method = 'dialog';
      const h = document.createElement('h2'); h.className = 'modal-title'; h.textContent = 'New workspace'; f.appendChild(h);
      const row = document.createElement('div'); row.className = 'ws-field';
      const l = document.createElement('label'); l.className = 'ws-label'; l.htmlFor = 'sel-demo-base'; l.textContent = 'Base branch'; row.appendChild(l);
      const s = document.createElement('select'); s.className = 'ws-input'; s.id = 'sel-demo-base';
      ${JSON.stringify(BRANCHES)}.forEach((b, i) => { const o = document.createElement('option'); o.value = b; o.textContent = b; o.dataset.sub = i === 0 ? 'current' : 'local'; s.appendChild(o); });
      s.value = 'feat/265228-graficos-amostras-home'; window.__selChanges = 0; s.addEventListener('change', () => { window.__selChanges++; });
      row.appendChild(s); f.appendChild(row);
      const a = document.createElement('div'); a.className = 'modal-actions';
      const c = document.createElement('button'); c.type = 'button'; c.className = 'btn btn-ghost'; c.textContent = 'Cancel';
      const g = document.createElement('button'); g.type = 'submit'; g.className = 'btn btn-primary'; g.textContent = 'Create and open';
      a.append(c, g); f.appendChild(a); d.appendChild(f); document.body.appendChild(d); d.showModal();
    })()`);
    if (!(await until("!!document.querySelector('#sel-demo .jsel-trigger')", 5000))) { fail('the dialog select was not enhanced'); return; }
    const info = await js(`(() => { const t = document.querySelector('#sel-demo .jsel-trigger'); return JSON.stringify({ role: t.getAttribute('role'), exp: t.getAttribute('aria-expanded'), name: t.getAttribute('aria-label'), text: t.textContent, hidden: getComputedStyle(document.getElementById('sel-demo-base')).display }); })()`);
    const i0 = JSON.parse(info);
    if (i0.role !== 'combobox' || i0.exp !== 'false' || i0.name !== 'Base branch' || i0.hidden !== 'none' || i0.text !== 'feat/265228-graficos-amostras-home') fail('trigger attributes: ' + info);

    // 2. open: search box, check on the chosen row, aria wiring
    await open('#sel-demo .jsel-trigger');
    if (!(await popReady('> 20'))) { fail('the list did not open'); return; }
    const op = JSON.parse(await js(`(() => { const t = document.querySelector('#sel-demo .jsel-trigger'); const i = document.querySelector('.jsel-search'); const sel = document.querySelector('.jsel-opt[aria-selected="true"]');
      return JSON.stringify({ exp: t.getAttribute('aria-expanded'), inDialog: !!document.querySelector('#sel-demo .jsel-pop'), search: !!i, role: i && i.getAttribute('role'), act: i && i.getAttribute('aria-activedescendant'), selText: sel && sel.textContent, focus: document.activeElement === i, listRole: document.querySelector('.jsel-list').getAttribute('role') }); })()`));
    if (op.exp !== 'true' || !op.inDialog || !op.search || op.role !== 'combobox' || !op.act || !op.focus || op.listRole !== 'listbox' || !/265228-graficos/.test(op.selText || '')) fail('open state: ' + JSON.stringify(op));
    await sleep(250);
    await shot('select-branch-open');

    // 3. filter, then no matches
    await js(`(() => { const i = document.querySelector('.jsel-search'); i.value = '265230'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    if (!(await popReady('=== 4'))) fail('filtering "265230" should leave 4 rows: ' + await js("document.querySelectorAll('.jsel-opt').length"));
    await shot('select-branch-filter');
    await js(`(() => { const i = document.querySelector('.jsel-search'); i.value = 'zzzz'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    if (!(await until("document.querySelector('.jsel-empty') && !document.querySelector('.jsel-empty').hidden && /No matches/.test(document.querySelector('.jsel-empty').textContent)", 3000))) fail('no "No matches" state');
    await shot('select-no-matches');

    // 4. keyboard: filter, Down, Enter picks and fires change; Escape closes only the list
    await js(`(() => { const i = document.querySelector('.jsel-search'); i.value = 'amostras'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await popReady('=== 5');
    const key = (k, target) => js(`document.${target || 'activeElement'}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))`);
    await key('ArrowDown');
    await key('ArrowDown');
    await key('Enter');
    const picked = JSON.parse(await js(`JSON.stringify({ v: document.getElementById('sel-demo-base').value, n: window.__selChanges, open: !!document.querySelector('.jsel-pop'), dlg: document.getElementById('sel-demo').open, exp: document.querySelector('#sel-demo .jsel-trigger').getAttribute('aria-expanded'), text: document.querySelector('#sel-demo .jsel-trigger').textContent, focus: document.activeElement === document.querySelector('#sel-demo .jsel-trigger') })`));
    if (picked.n !== 1 || picked.open || !picked.dlg || picked.exp !== 'false' || !picked.focus || picked.v !== picked.text || !/listagem|amostras/.test(picked.v)) fail('pick by keyboard: ' + JSON.stringify(picked));
    await js("document.querySelector('#sel-demo .jsel-trigger').focus()");
    await key('ArrowDown');
    if (!(await popReady('> 20'))) fail('ArrowDown on the button did not open the list');
    await key('End');
    await key('Escape');
    const esc = JSON.parse(await js(`JSON.stringify({ open: !!document.querySelector('.jsel-pop'), dlg: document.getElementById('sel-demo').open, v: document.getElementById('sel-demo-base').value })`));
    if (esc.open || !esc.dlg || esc.v !== picked.v) fail('Escape: ' + JSON.stringify(esc));
    // script writes still show on the button
    await js("document.getElementById('sel-demo-base').value = 'release/2.6'");
    if (!(await until("document.querySelector('#sel-demo .jsel-trigger').textContent === 'release/2.6'", 2000))) fail('setting .value from script did not update the button');
    // a short list opens without a search box and flips up near the bottom of the window
    await js("document.getElementById('sel-demo').close(); document.getElementById('sel-demo').remove()");

    if (wasPanel) await js("document.getElementById('panel-toggle').click()"); // the panel would cover the settings fields
    await sleep(300);
    // 5. the Settings page (a real select, 14 AIs) and no native select left anywhere
    await js("window.jadeApp.openPage('settings', { tab: 'general' })");
    if (!(await until("!!document.querySelector('.jsel-trigger[aria-label=\"Default AI\"]')", 10000))) { fail('settings has no themed select: ' + await js("JSON.stringify({ sel: document.querySelectorAll('select').length, trig: document.querySelectorAll('.jsel-trigger').length, host: !!document.querySelector('.page-host'), tab: (document.querySelector('[role=tab][aria-selected=true]') || {}).textContent, where: Array.from(document.querySelectorAll('.jsel-trigger')).map((x) => x.parentElement.className + '|' + x.getAttribute('aria-label')) })")); return; }
    const left = await js("document.querySelectorAll('select:not(.jsel-native)').length");
    if (left !== 0) fail(left + ' native select(s) left on the page');
    await open('.jsel-trigger[aria-label=\"Default AI\"]');
    await popReady('> 5');
    await sleep(250);
    await shot('select-settings');
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");

    // 6. light theme and Dracula
    for (const [theme, name] of [['solarized-light', 'select-light-theme'], ['dracula', 'select-dracula']]) {
      await js(`window.jadeApp.themes.select(${JSON.stringify(theme)})`);
      await sleep(600);
      await js("window.jadeApp.openPage('settings', { tab: 'general' })");
      if (!(await until("!!document.querySelector('.jsel-trigger[aria-label=\"Default AI\"]')", 10000))) { fail(theme + ': settings did not draw'); continue; }
      await open('.jsel-trigger[aria-label=\"Default AI\"]');
      await popReady('> 5');
      await js("(() => { const i = document.querySelector('.jsel-search'); i.value = 'c'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await sleep(250);
      await shot(name);
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    }
  } catch (e) { fail(e && e.message); } finally {
    if (wasPanel && !(await js("document.getElementById('app').classList.contains('has-panel')").catch(() => true))) await js("document.getElementById('panel-toggle').click()").catch(() => {});
    await js("(() => { const d = document.getElementById('sel-demo'); if (d) { d.close(); d.remove(); } })()").catch(() => {});
    await js("window.jadeApp.themes.select('jade-navy')").catch(() => {});
    await js("window.jadeApp.openPage('chat')").catch(() => {});
  }
}
module.exports = { tourSelects };
