'use strict';
// Evidence only (--capture-dir and --tour): Studio. Design mode on a tiny local page (real mouse events into the preview view), the PDF
// preview, a theme preview and a plugin panel. The native views are not part of a window capture, so the tour draws each view's own
// capture into its stage (a data: image), saves, then removes it.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PAGE = `<!doctype html><meta charset="utf-8"><title>Shop</title>
<style>body{margin:0;font:16px system-ui;background:#f4f4fb;color:#14143a}main{max-width:420px;margin:32px auto;padding:24px;background:#fff;border-radius:12px;box-shadow:0 4px 24px #1f1fff22}
h1{margin:0 0 8px;font-size:28px;color:#1f1fff}p{color:#55557a}.buy{padding:8px 16px;background:#1f1fff;color:#fff;border:0;border-radius:8px;font:inherit}</style>
<main><h1 id="title">Summer sale</h1><p class="lead">Everything is 20% off until Sunday.</p><button class="buy">Buy now</button></main>`;

// a one-page PDF with a title and two lines of text (hand written, no library)
function makePdf() {
  const objs = [];
  const stream = 'BT /F1 28 Tf 72 700 Td (Jade Studio: PDF preview) Tj ET\nBT /F1 14 Tf 72 660 Td (Chromium viewer in a sandboxed view of a file inside the project.) Tj ET\nBT /F1 14 Tf 72 636 Td (Only that one file can load.) Tj ET';
  objs.push('<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  return out + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}

async function tourStudio({ studio, panes, root, js, until, shot, sleep, record }) {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const drawInto = async (selector, url, id) => {
    if (!url) { record('studio: a native view could not be captured (' + id + ')'); return; }
    await js('(() => { const s = document.querySelector(' + JSON.stringify(selector) + '); const i = document.createElement("img"); i.id = ' + JSON.stringify(id) + '; i.alt = ""; i.src = ' + JSON.stringify(url) + '; i.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#fff"; s.appendChild(i); return new Promise((r) => { i.onload = r; i.onerror = r; }); })()');
  };
  const rect = async (sel) => JSON.parse(await panes.webContents().executeJavaScript(`JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`));
  const mouse = async (sel, shift) => {
    const wc = panes.webContents();
    const r = await rect(sel);
    const x = Math.round(r.left + r.width / 2); const y = Math.round(r.top + r.height / 2);
    const modifiers = shift ? ['shift'] : [];
    wc.sendInputEvent({ type: 'mouseMove', x, y, modifiers });
    await sleep(250);
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers });
    await sleep(500);
  };
  try {
    // ---- design mode ----
    await js("window.jadeApp.selectPanelTab('preview')");
    await js(`(() => { const i = document.getElementById('vf-url'); i.value = 'http://localhost:${port}/'; document.querySelector('.vf-bar').requestSubmit(); })()`);
    if (!(await until("document.querySelector('.st-design') && !document.querySelector('.st-design').disabled", 15000))) { record('studio: the Design button never enabled'); return; }
    await sleep(600);
    await js("document.querySelector('.st-design').click()");
    if (!(await until("document.querySelector('.st-design').getAttribute('aria-pressed') === 'true'", 5000))) record('studio: design mode did not turn on: ' + await js("document.querySelector('.st-tray .vf-msg').textContent"));
    await sleep(800);
    await mouse('h1');
    if (!(await until("document.querySelectorAll('.st-pick').length === 1", 8000))) record('studio: the first click picked nothing');
    await mouse('.buy', true);
    if (!(await until("document.querySelectorAll('.st-pick').length === 2", 8000))) record('studio: the Shift+click did not add a second element');
    await mouse('.lead'); // hover only look: a plain click would replace; move back over the button instead
    await mouse('h1', false);
    await mouse('.buy', true);
    await until("document.querySelectorAll('.st-pick').length === 2", 8000);
    await sleep(300);
    await drawInto('.vf-stage', await panes.paint(), 'st-tour-img');
    await shot('studio-design');
    await js('(() => { const i = document.getElementById("st-tour-img"); if (i) i.remove(); })()');
    await js("document.querySelector('.st-tray .btn-primary').click()");
    const sent = await js("document.getElementById('composer-input').value");
    if (!/^Change these 2 elements:/.test(sent) || !/h1#title|#title/.test(sent) || !/button\.buy/.test(sent)) record('studio: Send to Jade wrote ' + JSON.stringify(String(sent).slice(0, 120)));
    if (!(await until("document.querySelectorAll('#attachments .att').length >= 1", 5000))) record('studio: the cropped screenshots were not attached');
    await js("(() => { document.querySelectorAll('#attachments .att button').forEach((b) => b.click()); document.getElementById('composer-input').value = ''; document.querySelector('.st-design').click(); })()");
    await sleep(400);

    // ---- rich previews ----
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'spec.pdf'), makePdf());
    fs.writeFileSync(path.join(root, 'docs', 'data.csv'), 'name,qty,price\n"Desk, oak",2,199.90\nLamp,5,24.50\n');
    fs.writeFileSync(path.join(root, 'docs', 'cfg.json'), JSON.stringify({ name: 'demo', ok: true, tags: ['a', 'b'], nested: { n: 1 } }));
    fs.writeFileSync(path.join(root, 'docs', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><script>alert(1)</script><rect width="120" height="60" fill="#1f1fff"/></svg>');
    const open = async (p, expr, label) => {
      await js(`window.jadeApp.studio.openFile(${JSON.stringify(p)})`);
      if (!(await until(expr, 10000))) record(`studio: ${label} did not render: ` + await js("document.querySelector('.st-file .vf-msg').textContent"));
    };
    await open('docs/data.csv', "document.querySelectorAll('.st-table tbody tr').length === 2", 'csv');
    await open('docs/cfg.json', "document.querySelectorAll('.st-jn').length >= 5", 'json');
    await open('docs/logo.svg', "!!document.querySelector('.st-img') && document.querySelectorAll('.st-file svg').length === 0", 'svg');
    await open('../outside.md', "!!document.querySelector('.st-file .vf-msg:not([hidden])')", 'refusal');
    await open('docs/spec.pdf', "!!document.querySelector('.st-pdf')", 'pdf');
    await sleep(2500);
    await drawInto('.st-pdf', await studio.paintPdf(), 'st-tour-pdf');
    await shot('studio-pdf');
    await js('(() => { const i = document.getElementById("st-tour-pdf"); if (i) i.remove(); })()');
    await js("window.jadeApp.selectPanelTab('terminal')"); // hides the PDF view

    // ---- themes and plugins ----
    const pd = path.join(root, '.jade', 'plugins', 'hello');
    fs.mkdirSync(pd, { recursive: true });
    fs.writeFileSync(path.join(pd, 'plugin.json'), JSON.stringify({ name: 'hello', version: '1.0.0', description: 'Shows the release checklist and a review prompt.', panels: [{ id: 'checklist', title: 'Release checklist', file: 'checklist.html' }], commands: [{ id: 'review', title: 'Review this change', prompt: 'Review my staged changes for bugs and missing tests.' }] }));
    fs.writeFileSync(path.join(pd, 'checklist.html'), '<style>body{font:14px system-ui;margin:8px;color:#14143a}h2{color:#1f1fff;margin:0 0 8px}li{margin:4px 0}</style><h2>Before you ship</h2><ul><li>Tests pass</li><li>Changelog updated</li><li>Version bumped</li></ul><script>document.body.innerHTML="HACKED"</script>');
    await js("window.jadeApp.openPage('studio')");
    if (!(await until("document.querySelectorAll('.st-theme').length === 3", 15000))) { record('studio: the theme cards did not draw'); return; }
    await js("Array.from(document.querySelectorAll('.st-theme')).find((b) => /Jade Light/.test(b.textContent)).click()");
    await sleep(500);
    if (!(await js("document.documentElement.dataset.themeMode === 'light' && getComputedStyle(document.documentElement).getPropertyValue('--win').trim() === '#fafaff'"))) record('studio: the Light theme did not apply live');
    await shot('studio-themes');
    await js("Array.from(document.querySelectorAll('.st-theme')).find((b) => /Jade Navy/.test(b.textContent)).click()");
    await js("Array.from(document.querySelectorAll('.st-seg .seg-btn')).find((b) => b.textContent === 'Plugins').click()");
    await until("document.querySelectorAll('.st-plugin').length >= 1", 8000);
    await js("Array.from(document.querySelectorAll('.st-plugin .btn')).find((b) => b.textContent === 'Enable').click()");
    await until("Array.from(document.querySelectorAll('.st-plugin .btn')).some((b) => b.textContent === 'Disable')", 8000);
    await js("window.jadeApp.closePage()");
    await js("window.jadeApp.selectPanelTab('plugins')");
    if (!(await until("!!document.querySelector('.st-frame') && document.querySelectorAll('.st-cmds .btn').length === 1", 8000))) record('studio: the plugin tab did not draw');
    await sleep(800);
    await shot('studio-plugins');
    await js("document.querySelector('.st-cmds .btn').click()");
    if (!(await js("/Review my staged changes/.test(document.getElementById('composer-input').value)"))) record('studio: the plugin command did not fill the message box');
    await js("document.getElementById('composer-input').value = ''");
  } catch (e) {
    record('studio tour error: ' + (e && e.message));
  } finally {
    server.close();
    await js("(() => { try { window.jadeApp.closePage(); } catch (e) {} })()").catch(() => {});
  }
}

module.exports = { tourStudio, makePdf };
