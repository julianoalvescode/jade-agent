'use strict';
// Evidence only (--capture-dir and --tour): the Code page on the tour project: explorer with git colors and an open file,
// the side-by-side diff against HEAD, and the project search. The files are the sample project the tour creates.

async function tourEditor({ js, until, shot, sleep, record }) {
  try {
    await js("window.jadeApp.openPage('code')");
    if (!(await until("!!document.querySelector('.ed .ed-row')", 15000))) { record('editor: the explorer did not draw'); return; }
    if (!(await js('window.jadeApp.editor.whenReady()'))) { record('editor: Monaco did not start'); return; }
    await js("window.jadeApp.editor.openFile('README.md', { preview: false })");
    await js("window.jadeApp.editor.openFile('src/app.js', { preview: false, line: 2 })");
    if (!(await until("document.querySelectorAll('.ed-tab').length === 2 && !!document.querySelector('.ed-row.g-m')", 15000))) { record('editor: tabs or git colors missing'); return; }
    await sleep(2500);
    await shot('editor-files');
    await js("window.jadeApp.editor.openDiff('src/app.js')");
    if (!(await until("(document.querySelector('.ed-hunks') || {}).textContent === '1 change' || /change/.test((document.querySelector('.ed-hunks') || {}).textContent || '')", 15000))) record('editor: the diff did not report its changes');
    await sleep(1800);
    await shot('editor-diff');
    await js("window.jadeApp.editor.openFile('src/app.js', { preview: false, line: 2 })");
    await js("window.jadeApp.editor.showSearch('const')");
    if (!(await until("document.querySelectorAll('.ed-shit').length >= 2", 15000))) { record('editor: search results did not draw'); return; }
    await sleep(600);
    await shot('editor-search');
  } catch (e) {
    record('editor: ' + e);
  } finally {
    await js("window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourEditor };
