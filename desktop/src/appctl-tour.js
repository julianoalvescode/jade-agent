'use strict';
// Evidence only (--capture-dir and --tour): app control end to end. The REAL engine tool (cli/jade_cli/appctl_tool.py, a scripted agent
// that calls it the way the model would) talks to the running app through the real `jade app` channel, and the app opens the pages.
// Shots: control-db, control-editor, control-approval, control-cards, control-stop.
const { execFile } = require('node:child_process');

const SCRIPT = `
import json, sys
from pathlib import Path
from jade_cli import appctl_tool
cfg = json.loads(sys.argv[1])
cards, asked = [], []
class Con:
    def app_action(self, **kw): cards.append(kw)
class Sess:
    root = Path(cfg["root"]); console = Con()
    readonly = cfg["mode"] == "plan"; auto = cfg["mode"] == "auto"; yolo = cfg["mode"] == "yolo"
    def approve(self, kind, summary, external=False):
        asked.append([kind, summary, external]); return cfg["answer"]
s = Sess(); out = []
for action, args in cfg["steps"]:
    try:
        out.append({"action": action, "ok": True, "text": appctl_tool.run(s, action, args)[:400]})
    except Exception as e:
        out.append({"action": action, "ok": False, "text": str(e)[:300]})
print(json.dumps({"out": out, "cards": cards, "asked": asked}))
`;

function engine({ python, enginePath, root, mode = 'ask', answer = true, steps }) {
  const env = { ...process.env, PYTHONPATH: enginePath, PYTHONIOENCODING: 'utf-8' };
  return new Promise((resolve, reject) => {
    execFile(python.cmd, [...python.args, '-c', SCRIPT, JSON.stringify({ root, mode, answer, steps })], { env, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { reject(new Error((stderr || err.message).slice(0, 400))); return; }
      try { resolve(JSON.parse(stdout.trim().split('\n').pop())); } catch { reject(new Error('the engine answered with something else: ' + stdout.slice(0, 200))); }
    });
  });
}

async function tourAppCtl({ python, enginePath, root, js, until, shot, sleep, record }) {
  const fail = (m) => record('appctl: ' + m);
  if (!python || !process.env.JADE_CONFIG_DIR) { fail('needs python and a private config folder (the channel)'); return; }
  const run = (o) => engine({ python, enginePath, root: appRoot, ...o });
  let appRoot = '';
  try {
    appRoot = await js('window.jadeApp.getState().root');
    const R = JSON.stringify(appRoot);
    const have = await js(`window.jade.dbList({ root: ${R} }).then((r) => r.ok && r.value.conns.some((c) => c.name === 'Sample shop'))`);
    if (!have) await js(`window.jade.dbSave({ root: ${R}, conn: { kind: 'sqlite', name: 'Sample shop', file: ${JSON.stringify(require('node:path').join(root, 'sample-shop.db'))}, tag: 'dev', readOnly: false } })`);
    await js('window.jadeApp.closePage()');
    await js("(document.querySelector('.panel-close') || { click() {} }).click()"); // earlier tours leave the side panel open
    await js("window.jade.appctlResume()");

    // 1. the agent opens the Database page, connects and runs a query: the page opens, the banner shows, the result is on screen
    const q = 'SELECT c.name, c.city, COUNT(o.id) AS orders FROM customers c LEFT JOIN orders o ON o.customer_id = c.id GROUP BY c.id ORDER BY orders DESC';
    const db = await run({ steps: [['open_page', { page: 'db' }], ['db_connect', { connection: 'Sample shop' }], ['db_run_query', { sql: q }], ['db_results', { max_rows: 3 }]] });
    if (!db.out.every((s) => s.ok)) fail('database steps: ' + JSON.stringify(db.out.filter((s) => !s.ok)));
    if (db.asked.length) fail('a read asked for approval');
    if (!(await until("document.querySelectorAll('.db-row').length >= 5 && !document.querySelector('.appctl-banner').hidden", 15000))) fail('the query result or the banner is not visible');
    await shot('control-db');

    // 2. the editor (the API client page is not on main yet: it adds its actions with addAction when it lands)
    const ed = await run({ steps: [['editor_open_file', { path: 'src/app.js', line: 2 }]] });
    if (!ed.out[0].ok) fail('editor: ' + ed.out[0].text);
    await sleep(1800); // the Monaco frame
    await shot('control-editor');

    // 2b. the API client: fill a request, send it to a tiny local server, read the response
    const srv = require('node:http').createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ orders: [{ id: 1, status: 'paid', total: 42.5 }, { id: 2, status: 'new', total: 19 }], password: 'must-not-leave-1234' })); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${srv.address().port}/orders`;
      const apiRun = await run({ steps: [['open_page', { page: 'api' }], ['api_fill', { method: 'GET', url }], ['api_send', { method: 'GET' }], ['api_response', { max_chars: 500 }]] });
      if (!apiRun.out.every((s) => s.ok)) fail('api steps: ' + JSON.stringify(apiRun.out.filter((s) => !s.ok)));
      if (/must-not-leave/.test(JSON.stringify(apiRun.out))) fail('a secret reached the agent');
      if (apiRun.asked.length) fail('a GET asked for approval');
      const post = await run({ mode: 'plan', steps: [['api_fill', { method: 'POST' }], ['api_send', { method: 'POST' }]] });
      if (post.out[1].ok || !/Plan mode/.test(post.out[1].text)) fail('plan mode sent a POST: ' + JSON.stringify(post.out));
      await run({ steps: [['api_fill', { method: 'GET', url }]] });
      await until("document.querySelector('.api-st')", 8000);
      await sleep(500);
      await shot('control-api');
    } finally { srv.close(); }

    // 3. the page as a tree, and a click by ref, on the Settings page
    const tree = await run({ steps: [['open_page', { page: 'settings', tab: 'security' }], ['ui_tree', { max: 60 }]] });
    if (!tree.out.every((s) => s.ok) || !/e1 /.test(tree.out[1].text)) fail('the tree is empty: ' + JSON.stringify(tree.out).slice(0, 300));
    const pal = await run({ steps: [['palette_list', { query: 'Open Database' }], ['palette_run', { label: 'Open Database' }]] });
    if (!pal.out.every((s) => s.ok)) fail('palette: ' + JSON.stringify(pal.out));
    if ((await js('window.jadeApp.currentPage()')) !== 'db') fail('palette_run did not open the Database page');

    // 4. rules per mode, through the real engine tool
    const plan = await run({ mode: 'plan', steps: [['env_start', { project: 'web' }], ['ui_click', { ref: 'e1' }], ['open_page', { page: 'envs' }]] });
    if (plan.out[0].ok || !/Plan mode/.test(plan.out[0].text) || plan.out[1].ok || !plan.out[2].ok) fail('plan mode: ' + JSON.stringify(plan.out));
    const declined = await run({ mode: 'ask', answer: false, steps: [['env_start', { project: 'web' }]] });
    if (!/declined/.test(declined.out[0].text) || declined.asked.length !== 1 || declined.cards[0].status !== 'declined') fail('a declined change: ' + JSON.stringify(declined));
    const yolo = await run({ mode: 'yolo', steps: [['env_stop', { project: 'no-such-env' }]] });
    if (yolo.asked.length || !/No environment/.test(yolo.out[0].text)) fail('yolo asked, or did not reach the page: ' + JSON.stringify(yolo));
    const rail = await run({ mode: 'yolo', steps: [['palette_run', { label: 'Permission mode: yolo (no approvals)' }]] });
    if (rail.out[0].ok) fail('the permission mode rail was crossed');

    // 5. the cards in the chat, as the engine emits them, and an approval waiting
    await js('window.jadeApp.closePage()');
    await js("window.jadeApp.handleEvent({ event: 'text_delta', text: 'I will check the orders in the Database page.\\n' })");
    const cards = [...db.cards, ...ed.cards, ...declined.cards];
    for (const c of cards) {
      await js(`window.jadeApp.handleEvent({ event: 'tool_call', name: 'app', detail: ${JSON.stringify(c.name)} })`);
      await js(`window.jadeApp.handleEvent(${JSON.stringify({ event: 'app_action', ...c })})`);
    }
    await js("window.jadeApp.handleEvent({ event: 'text_delta', text: 'The three customers with the most orders are in the table.' })");
    await js("window.jadeApp.handleEvent({ event: 'done', status: 'done', text: '', detail: '' })");
    await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
    if (!(await until("document.querySelectorAll('.appctl-card').length >= 5", 5000))) fail('the cards did not draw');
    await shot('control-cards');
    await js("window.jadeApp.handleEvent({ event: 'approval_request', approval_id: 9997, prompt: 'app: start the containers of \"web\"? [y]es [n]o [a]lways this session', choices: ['y', 'a', 'n'] })");
    await js("document.getElementById('chat').scrollTop = document.getElementById('chat').scrollHeight");
    await shot('control-approval');
    await js("document.querySelectorAll('.card.approval').forEach((n) => n.remove())");

    // 6. Stop: the banner changes, the next call is refused, and Let Jade continue works
    await run({ steps: [['open_page', { page: 'envs' }]] });
    await js('window.jadeApp.appctl.stop()');
    await sleep(400);
    await shot('control-stop');
    const stopped = await run({ steps: [['app_state', {}]] });
    if (stopped.out[0].ok || !/Stop/.test(stopped.out[0].text)) fail('a call ran after Stop: ' + JSON.stringify(stopped.out));
    await js('window.jadeApp.appctl.resume()');
    const again = await run({ steps: [['app_state', {}]] });
    if (!again.out[0].ok) fail('Jade could not continue after Let Jade continue');

    // 7. the setting off refuses everything; the audit log has it all
    await js("window.jade.settingsSet({ appControl: false })");
    const off = await run({ steps: [['app_state', {}]] });
    if (off.out[0].ok || !/turned off/.test(off.out[0].text)) fail('the setting off did not refuse: ' + JSON.stringify(off.out));
    await js("window.jade.settingsSet({ appControl: true })");
    const audit = await js('window.jade.appctlAudit().then((r) => r.value.items.map((x) => x.status + ":" + x.name))');
    for (const need of ['done:db_run_query', 'denied:env_start', 'done:open_page']) if (!audit.includes(need)) fail('the audit log lacks ' + need);
    await js('window.jadeApp.closePage()');
    await js('window.jade.appctlResume()');
  } catch (e) {
    fail(String((e && e.stack) || e));
    await js('window.jade.appctlResume()').catch(() => {});
  }
}

module.exports = { tourAppCtl, engine };
