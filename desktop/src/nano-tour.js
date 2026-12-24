'use strict';
// Evidence only (--capture-dir and --tour): the Nano bots page, the run dialog and the edit dialog on fixed sample data (no engine
// request, no AI is run). The renderer is fed through window.jadeApp.nano.demo.
function sample(now = Date.now() / 1000) {
  const bot = (id, name, element, access, backend, model, instruction) => ({ id, name, element, access, backend, model, account: '', instruction, preset: true });
  const task = (id, b, status, prompt, extra) => ({ id, bot_id: b.id, bot: b.name, element: b.element, backend: b.backend, model: b.model, access: b.access, prompt, root: '/work/web-store',
    source: 'quick', ref: '', status, created: now - 600, started: 0, finished: 0, output: '', error: '', usage: {}, attempt: 1, retry_of: '', ...extra });
  const fixer = bot('fixer', 'Fixer', 'flame', 'edit', 'claude', 'claude-sonnet-4-5', 'Fix the one bug described in the task. Find the root cause, change the fewest lines, and say what you changed and why.');
  const tests = bot('test-writer', 'Test writer', 'leaf', 'edit', 'codex', '', 'Write focused tests for the code named in the task, in the style of the tests already in this project. Run them and report the result.');
  const docs = bot('docs', 'Docs', 'wave', 'edit', 'gemini', 'gemini-2.5-flash', 'Write or update the documentation the task asks for: short, accurate, with one runnable example. Do not change code.');
  const reviewer = bot('reviewer', 'Reviewer', 'stone', 'read', '', '', 'Review the change or file named in the task. List real problems first (bugs, security, missing tests), each with file and line. Do not edit files.');
  const translator = bot('translator', 'Translator', 'wind', 'read', 'copilot', '', 'Translate the text in the task to the language it asks for. Keep names, code and formatting. Reply with the translation only.');
  return {
    bots: [fixer, tests, docs, reviewer, translator],
    backends: [{ name: 'claude', label: 'Claude Code', accounts: ['work'] }, { name: 'codex', label: 'Codex', accounts: [] }, { name: 'gemini', label: 'Gemini CLI', accounts: [] }, { name: 'copilot', label: 'Copilot CLI', accounts: [] }],
    max: 2,
    open: ['t0000003'],
    tasks: [
      task('t0000001', fixer, 'running', 'The order total drops the cents when the cart has a coupon', { started: now - 74, source: 'ticket', ref: 'AB#1432' }),
      task('t0000002', tests, 'running', 'Cover formatPrice in src/lib/money.js', { started: now - 31 }),
      task('t0000006', reviewer, 'queued', 'Review the diff of the last commit', { created: now - 20 }),
      task('t0000003', docs, 'done', 'Document the retry option of the uploader', { started: now - 300, finished: now - 252, output: 'Added a "Retries" section to docs/uploader.md with the three options and one runnable example.\nNo code was changed.', usage: { in_tokens: 5400, out_tokens: 620 } }),
      task('t0000004', translator, 'failed', 'Translate the release notes to Portuguese', { started: now - 500, finished: now - 490, error: 'Copilot CLI exited with code 1: not logged in' }),
      task('t0000005', fixer, 'cancelled', 'Fix the flaky date test', { started: now - 560, finished: now - 540 }),
    ],
  };
}

async function tourNano({ js, until, shot }) {
  const fail = (m) => console.error('[tour] failed nano:', m);
  try {
    await js(`window.jadeApp.nano.demo(${JSON.stringify(sample())}); window.jadeApp.openPage('nano')`);
    if (!(await until("document.querySelectorAll('.nano-card').length === 5 && document.querySelectorAll('.nano-task').length === 6", 8000))) fail('the page did not draw');
    await shot('nano-bots');
    await js("document.querySelector('.nano-thd').scrollIntoView()");
    await shot('nano-tasks');
    await js("document.querySelector('.nano-thd').parentNode.scrollTop = 0");
    await js("window.jadeApp.nano.runDialog(window.jadeApp.nano.state.bots[0])");
    if (!(await until("!!document.querySelector('dialog.nano-dialog[open]')", 4000))) fail('the run dialog did not open');
    await js("(() => { const t = document.querySelector('.nano-dialog textarea'); t.value = 'The order total drops the cents when the cart has a coupon.'; })()");
    await shot('nano-run');
    await js("document.querySelector('.nano-dialog').close()");
    await js("window.jadeApp.nano.editDialog(window.jadeApp.nano.state.bots[2])");
    if (!(await until("!!document.querySelector('dialog.nano-dialog[open]')", 4000))) fail('the edit dialog did not open');
    await shot('nano-edit');
  } catch (e) { fail(e && e.message); } finally {
    await js("document.querySelectorAll('dialog.nano-dialog').forEach((d) => d.close()); window.jadeApp.nano.demo(null); window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourNano, sample };
