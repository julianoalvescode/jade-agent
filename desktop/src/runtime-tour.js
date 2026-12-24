'use strict';
// Evidence only (--capture-dir and --tour): Settings > Engine > Run commands in (an SSH host with a passing Test), and the
// trajectory export card on the Reports page. The Test result and the export status are fixed sample text: no docker, ssh or engine run.

async function tourRuntime({ js, until, shot, record }) {
  try {
    await js("window.jadeApp.runtime.demoState = { kind: 'ssh', host: 'devbox', path: '/srv/app', status: { text: 'Works. connected to devbox; /srv/app exists.', kind: 'ok' } }");
    await js("window.jadeApp.openPage('settings', { tab: 'engine' })");
    if (!(await until("!!document.querySelector('.rt-box .seg')", 15000))) { record('runtime: the Run commands in section did not draw'); return; }
    await js("document.querySelector('.rt-box').scrollIntoView({ block: 'start' })");
    await shot('runtime-backends');
    await js("window.jadeApp.runtime.demoState = null; window.jadeApp.runtime.demoExport = 'Saved jade-trajectories.jsonl with 12 sessions. Key-like text was removed.'");
    await js("window.jadeApp.openPage('reports')");
    if (!(await until("!!document.querySelector('.rt-export')", 15000))) { record('runtime: the export card did not draw'); return; }
    await js("document.querySelector('.rt-export').scrollIntoView({ block: 'end' })");
    await shot('runtime-export');
  } catch (e) {
    record('runtime: ' + e);
  } finally {
    await js("window.jadeApp.runtime.demoState = null; window.jadeApp.runtime.demoExport = ''; window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourRuntime };
