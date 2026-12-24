'use strict';
// Evidence only (--capture-dir and --tour): drives the Preview and Terminal tabs against a tiny local page.
const http = require('node:http');

const PAGE = `<!doctype html><meta charset="utf-8"><title>Demo app</title>
<style>body{margin:0;font:16px system-ui;background:#f4f4fb;color:#14143a}main{max-width:420px;margin:48px auto;padding:24px;background:#fff;border-radius:12px;box-shadow:0 4px 24px #1f1fff22}
h1{margin:0 0 8px;font-size:28px}button{padding:8px 16px;background:#1f1fff;color:#fff;border:0;border-radius:8px;font:inherit}p{color:#55557a}</style>
<main><h1>Hello from localhost</h1><p>A tiny page served by the tour. The log below the preview shows what it printed.</p><button>Save</button></main>
<script>console.log('app ready');console.warn('deprecated: use v2 of the api');console.error('Failed to load profile');fetch('/missing.json');</script>`;

async function tourVerify({ panes, js, until, shot, sleep, record }) {
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const pageShot = async (name) => {
    // The preview is a native view above the page, so the page capture does not include it. For the evidence shot the
    // tour draws the view's own capture into the stage (an img with a data: URL, allowed by the CSP), saves, then removes it.
    // A hidden or still-painting native view can return an empty capture: retry a few times before giving up.
    let url = null;
    for (let i = 0; i < 6 && !url; i += 1) {
      await sleep(600 + i * 400);
      url = panes ? await panes.paint() : null;
    }
    if (!url) record('the preview view could not be captured');
    else await js('(() => { const s = document.querySelector(".vf-stage"); const i = document.createElement("img"); i.id = "vf-tour-img"; i.alt = ""; i.src = ' + JSON.stringify(url) + '; i.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:fill"; s.appendChild(i); return new Promise((r) => { i.onload = r; i.onerror = r; }); })()');
    await shot(name);
    await js('(() => { const i = document.getElementById("vf-tour-img"); if (i) i.remove(); })()');
  };
  try {
    // a refused address first: only local pages are allowed
    await js("window.jadeApp.selectPanelTab('preview')");
    await js("(() => { const i = document.getElementById('vf-url'); i.value = 'https://example.com'; document.querySelector('.vf-bar').requestSubmit(); })()");
    if (!(await until("(() => { const n = document.querySelector('.vf-preview .vf-msg'); return n && !n.hidden && /localhost/.test(n.textContent); })()", 5000))) record('the preview did not refuse https://example.com');
    await js(`(() => { const i = document.getElementById('vf-url'); i.value = 'http://localhost:${port}/'; document.querySelector('.vf-bar').requestSubmit(); })()`);
    if (!(await until("document.querySelectorAll('.vf-logrow').length >= 3", 15000))) record('the preview log stayed empty');
    await pageShot('verify-preview');
    // Send to Jade: attaches the screenshot to the composer and adds the console lines
    await js("Array.from(document.querySelectorAll('.vf-preview .btn')).find((b) => b.textContent === 'Send to Jade').click()");
    if (!(await until("document.querySelectorAll('#attachments .att').length >= 1 && /Console of the preview/.test(document.getElementById('composer-input').value)", 15000))) record('Send to Jade did not attach: ' + await js("document.querySelector('.vf-preview .vf-msg').textContent + ' | ' + document.getElementById('attachments').textContent"));
    await js("(() => { document.querySelector('#attachments .att button').click(); document.getElementById('composer-input').value = ''; })()");

    // Terminal: a command that prints colors, a dev server URL and fails once
    await js("window.jadeApp.selectPanelTab('terminal')");
    const run = async (cmd, endRe) => {
      await js(`(() => { const i = document.getElementById('vf-cmd'); i.value = ${JSON.stringify(cmd)}; document.querySelector('.vf-prompt').requestSubmit(); })()`);
      if (!(await until(`(() => { const o = document.querySelector('.vf-out'); return ${endRe}.test(o.textContent) && document.querySelector('.vf-prompt .btn-danger').hidden; })()`, 30000))) record('the command did not finish: ' + cmd);
    };
    const js1 = "console.log('Server ready'); console.log('\\x1b[32m  Local:\\x1b[0m   http://localhost:" + port + "/'); console.error('\\x1b[33mwarn\\x1b[0m slow request'); console.log('\\x1b[1m\\x1b[31m3 failed\\x1b[0m')";
    await run(`node -e "${js1}"`, '/exit 0/');
    await run('node -e "process.exit(2)"', '/exit 2/');
    await js("document.getElementById('vf-cmd').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))");
    if (!(await js("document.getElementById('vf-cmd').value === 'node -e \"process.exit(2)\"'"))) record('ArrowUp did not bring back the last command');
    if (await js("document.querySelectorAll('.vf-out .an-2').length < 1 || document.querySelectorAll('.vf-out .an-1').length < 1")) record('ANSI colors were not mapped');
    await shot('verify-terminal');
    await js("document.getElementById('vf-cmd').value = ''");
    await js("Array.from(document.querySelectorAll('.vf-term .btn')).find((b) => b.textContent === 'Send output to Jade').click()");
    await sleep(300);
    await js("document.getElementById('composer-input').value = ''");
    await js("document.getElementById('panel-toggle').click()");
  } catch (e) { record('verify tour error: ' + (e && e.message)); } finally { server.close(); }
}

module.exports = { tourVerify };
