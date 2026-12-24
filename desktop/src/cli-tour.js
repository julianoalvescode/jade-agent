'use strict';
// Evidence only (--capture-dir and --tour): the Jade CLI page twice.
//   cli-help: the real output of `jade --help` (colors on), drawn in the page.
//   cli-tab:  a live `jade` session over pipes: /help sent for real, then "/mo" typed to show the completion list.
const { execFileSync } = require('node:child_process');

async function tourCli({ python, enginePath, root, js, until, shot, sleep, record }) {
  const fail = (m) => record('cli ' + m);
  if (!python) return fail('python is missing');
  try {
    const env = { ...process.env, PYTHONPATH: enginePath, PYTHONIOENCODING: 'utf-8', JADE_FORCE_COLOR: '1' };
    delete env.NO_COLOR;
    const help = execFileSync(python.cmd, [...python.args, '-m', 'jade_cli', '--help'], { env, encoding: 'utf8', timeout: 20000 });
    await js('window.jadeApp.cli.demo(true)');
    await js(`window.jadeApp.cli.feed(${JSON.stringify('jade --help\n' + help)}); window.jadeApp.cli.setStatus('running')`);
    await js("window.jadeApp.openPage('cli')");
    if (!(await until("document.querySelectorAll('.cli-line .ansi-cyan').length > 8", 5000))) fail('the help output did not draw');
    await js("document.querySelector('.cli-out').scrollTop = 0");
    await shot('cli-help');
    await js('window.jadeApp.closePage()');

    // a real session
    await js('window.jadeApp.cli.demo(false)');
    await js("window.jadeApp.openPage('cli')");
    await js("document.querySelector('.cli-bar .btn-primary').click()");
    if (!(await until("document.querySelector('.cli-chip.pass') && /jade:\\/\\/>/.test(window.jadeApp.cli.text())", 60000))) return fail('the CLI did not reach its prompt');
    await js("document.querySelector('.cli-input').value = '/help'; document.querySelector('.cli-input').dispatchEvent(new Event('input')); document.querySelector('.cli-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))");
    if (!(await until("/\\/undo-last-edit/.test(window.jadeApp.cli.text())", 30000))) fail('/help did not answer');
    await sleep(300);
    await js("document.querySelector('.cli-input').value = '/mo'; document.querySelector('.cli-input').dispatchEvent(new Event('input'))");
    if (!(await until("document.querySelectorAll('.cli-sugg').length >= 1", 20000))) fail('no completion list');
    await shot('cli-tab');
    await js("document.querySelector('.cli-bar .btn:nth-of-type(3)') && document.querySelectorAll('.cli-bar .btn')[1].click()");
    await sleep(500);
    await js('window.jadeApp.closePage()');
  } catch (e) { fail(String((e && e.message) || e)); }
}

module.exports = { tourCli };
