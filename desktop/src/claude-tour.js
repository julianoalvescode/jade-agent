'use strict';
// Evidence only (--capture-dir and --tour): Project settings, an artifact in the side panel (with a second version), a conversation
// branch ("< 2/2 >" after editing an earlier message, then back to 1/2), the quick-entry window, the Sessions page and the Shortcuts page.
const path = require('node:path');
const K = require('./lib/knowledge');

const PAGE = (h1, extra) => '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Cart summary</title>\n<style>\n body { font-family: system-ui, sans-serif; margin: 0; padding: 24px; background: #f6f7fb; color: #14142b; }\n .card { max-width: 420px; padding: 16px 24px; background: #fff; border-radius: 12px; box-shadow: 0 2px 12px rgba(20,20,43,.12); }\n h1 { margin: 0 0 8px; font-size: 22px; }\n li { display: flex; justify-content: space-between; padding: 4px 0; }\n .total { font-weight: 700; border-top: 1px solid #ddd; margin-top: 8px; padding-top: 8px; }\n</style>\n</head>\n<body>\n<div class="card">\n<h1>' + h1 + '</h1>\n<ul id="rows"><li><span>Keyboard</span><span>$ 120.00</span></li><li><span>Cable</span><span>$ 15.50</span></li>' + extra + '</ul>\n<div class="total">Total <span id="t"></span></div>\n</div>\n<script>document.getElementById("t").textContent = "(sum computed by the page)";</script>\n</body>\n</html>';

async function tourClaude({ js, until, shot, sleep, record, root, readSettings, writeSettings, quick, shotDir }) {
  try {
    // 1. Project settings
    const ok = await js(`window.jade.projectsDispatch({ action: { type: 'addProject', path: ${JSON.stringify(root)} } }).then((r) => !!(r && r.ok))`);
    if (!ok) record('claude: the tour project could not be added to the rail');
    const key = K.norm(root);
    const all = K.sanitize(readSettings().projectKnowledge);
    let e = K.reduce(all[key], { type: 'setInstructions', text: 'Answer in short sentences. Money is shown with two decimals and a currency symbol.\nNever change files under migrations/.' });
    e = K.reduce(e, { type: 'addFile', id: 'spec00000001', name: 'checkout-spec.md', text: '# Checkout\n\nThe summary lists items, shipping and total.\nAn empty cart shows no total.\n' });
    e = K.reduce(e, { type: 'addFile', id: 'spec00000002', name: 'api-notes.md', text: '# API\n\nPOST /orders returns 201 with the order id.\n'.repeat(40) });
    writeSettings({ projectKnowledge: { ...all, [key]: e } });
    await js(`window.jadeApp.knowledge.open({ path: ${JSON.stringify(root)}, name: 'project' })`);
    if (!(await until("!!document.querySelector('.kn-dialog[open] .kn-file')", 10000))) record('claude: the project settings dialog did not draw');
    await sleep(500);
    await shot('claude-projectsettings');
    await js("document.querySelector('.kn-dialog').close()");

    // 2. Artifact: a full page, then the same page updated (version 2)
    await js("window.jadeApp.useBackend('codex')");
    await sleep(1500);
    const say = (text) => js(`(async () => { window.jadeApp.addUser('Make me a cart summary page.'); window.jadeApp.handleEvent({ event: 'text_delta', text: ${JSON.stringify(text)} }); window.jadeApp.handleEvent({ event: 'done', status: 'done', text: '', detail: '' }); })()`);
    await say('Here is the page.\n\n```html\n' + PAGE('Cart summary', '') + '\n```\n\nIt shows the items and a total.');
    if (!(await until("!!document.querySelector('.art-card')", 10000))) { record('claude: no artifact card'); return; }
    await say('I added shipping.\n\n```html\n' + PAGE('Cart summary with shipping', '<li><span>Shipping</span><span>$ 9.90</span></li>').replace('<title>Cart summary with shipping</title>', '<title>Cart summary</title>') + '\n```\n');
    if (!(await until("document.querySelectorAll('.art-card').length === 2 && /v2/.test(document.querySelectorAll('.art-card')[1].textContent)", 10000))) record('claude: the update did not become version 2');
    await js("document.querySelectorAll('.art-card .btn')[1].click()");
    if (!(await until("!!document.querySelector('.art-frame')", 15000))) { record('claude: the artifact frame did not open'); return; }
    await sleep(1500);
    await shot('claude-artifact');
    await js("window.jadeApp.closePage && window.jadeApp.closePage()");

    // 3. Branches: two real turns, edit the first, save as a branch, switch back
    await js("window.jadeApp.useBackend('codex')");
    await sleep(1500);
    await js("window.jadeApp.sendText('Reply with exactly: FIRST')");
    if (!(await until("!document.getElementById('send').textContent.includes('Steer') && document.querySelectorAll('#chat .msg-user[data-turn]').length === 1", 40000))) { record('claude: the first turn did not finish'); return; }
    await js("window.jadeApp.sendText('Reply with exactly: SECOND')");
    if (!(await until("!document.getElementById('send').textContent.includes('Steer') && document.querySelectorAll('#chat .msg-user[data-turn]').length === 2", 40000))) { record('claude: the second turn did not finish'); return; }
    await js("(() => { const n = document.querySelectorAll('#chat .msg-user')[1]; window.jadeApp.branches.edit(n, 'Reply with exactly: SECOND'); const t = document.querySelector('.br-text'); t.value = 'Reply with exactly: SECOND, EDITED'; document.querySelector('.br-edit .btn-primary').click(); })()");
    if (!(await until("document.querySelectorAll('.br-nav').length === 1 && /2\\/2/.test(document.querySelector('.br-label').textContent) && !document.getElementById('send').textContent.includes('Steer')", 40000))) { record('claude: the branch did not appear: ' + await js("JSON.stringify({ toast: document.getElementById('toast').textContent, navs: document.querySelectorAll('.br-nav').length, users: Array.from(document.querySelectorAll('#chat .msg-user')).map((n) => [n.dataset.turn, n.querySelector('.bubble') && n.querySelector('.bubble').textContent]), edit: !!document.querySelector('.br-edit'), send: document.getElementById('send').textContent, state: JSON.stringify(window.jadeApp.branches.state()) })")); return; }
    await js("(() => { const c = document.querySelector('.panel-close'); if (c && !document.getElementById('panel').hidden) c.click(); const n = document.querySelector('.br-nav'); if (n) n.scrollIntoView({ block: 'center' }); })()");
    await sleep(900);
    await shot('claude-branches');
    await js("document.querySelector('.br-nav .br-btn').click()");
    if (!(await until("/1\\/2/.test((document.querySelector('.br-label') || {}).textContent || '') && Array.from(document.querySelectorAll('#chat .bubble')).some((b) => b.textContent === 'Reply with exactly: SECOND')", 15000))) record('claude: switching back to version 1 did not restore the old message');
    await js("window.jadeApp.sendText('Reply with exactly: THIRD')");
    await until("!document.getElementById('send').textContent.includes('Steer')", 40000);

    // 4. Quick entry window
    if (quick) await quick.tourShot(path.join(shotDir, 'claude-quickentry.png'), 'Summarize the open pull request and list what is left to review.');

    // 5. Sessions and shortcuts pages
    await js("window.jadeApp.openPage('sessions')");
    if (!(await until("document.querySelectorAll('.sv-row').length >= 4", 15000))) record('claude: the sessions page did not list sessions');
    await js("(() => { const b = Array.from(document.querySelectorAll('.sv-row .btn')).find((x) => x.textContent === 'Summary'); if (b) b.click(); })()");
    await sleep(900);
    await shot('claude-sessions');
    await js("window.jadeApp.openPage('shortcuts')");
    if (!(await until("document.querySelectorAll('.sc-row').length >= 15", 15000))) record('claude: the shortcuts page did not draw');
    await sleep(500);
    await shot('claude-shortcuts');
  } catch (err) {
    record('claude: ' + err);
  } finally {
    await js('window.jadeApp.closePage()').catch(() => {});
  }
}

module.exports = { tourClaude };
