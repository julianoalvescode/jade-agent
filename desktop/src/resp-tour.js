'use strict';
// Evidence only (--capture-dir with --tour or --tour-resp): the responsive audit. For every window size and page, with the side panel and
// the Projects rail closed and open, it runs renderer/features/audit-core.js in the live page (content that leaves the window or its parent,
// overlapping controls, text cut without an ellipsis, controls under 32 px) and saves resp-<size>-<page>.png for five pages plus a JSON
// report. The tour fails when any finding is left. Nothing here ships in the app's runtime paths.
const fs = require('node:fs');
const path = require('node:path');

const SIZES = process.env.RESP_SIZES ? process.env.RESP_SIZES.split(',').map((s) => s.split('x').map(Number)) : [[880, 600], [1024, 700], [1280, 800], [1440, 900], [1920, 1080]]; // RESP_SIZES=1024x700 for a quick run
const PAGES = ['chat', 'code', 'board', 'connections', 'mcp', 'schedules', 'gateway', 'reports', 'recall', 'workspaces', 'usage', 'studio', 'devices', 'remote', 'bots', 'sessions', 'shortcuts', 'memory', 'skills', 'api', 'settings'];
const SHOT_PAGES = ['chat', 'code', 'board', 'settings', 'gateway'];
// extra passes: browser zoom 125% and 150% (Electron zoom factor) and the S / L app font size, on the pages most likely to break
const ZOOMS = [{ size: [1280, 800], zoom: 1.25 }, { size: [1280, 800], zoom: 1.5 }, { size: [880, 600], zoom: 1.25 }];
const FONTS = ['s', 'l'];
const ZOOM_PAGES = ['chat', 'settings', 'gateway', 'board'];

const AUDIT_SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'features', 'audit-core.js'), 'utf8');
const AUDIT = `(() => { ${AUDIT_SRC}\n; return window.jadeAudit.run(document, window); })()`;
const CLOSE = "document.querySelectorAll('dialog[open]').forEach((d) => d.close())";

async function runResp({ js, shot, sleep, win, shotDir, record, label }) {
  win.webContents.setBackgroundThrottling(false); // an unshown tour window would otherwise run timers once a second and the audit would read a stale layout
  const report = {};
  const { sampleProjects, sampleTrees, sampleHistory } = require('./workspaces-tour');
  const demo = { state: sampleProjects(), trees: sampleTrees(), history: sampleHistory(), live: { path: 'C:\\wt\\fix-coupon', busy: false, waiting: false } };
  await js(`window.jadeApp.projects.demo(${JSON.stringify(demo)})`);
  const open = async (page) => {
    await js(CLOSE);
    await js(`(() => { const b = document.querySelector('.side-link[data-page="${page}"]'); if (b) b.click(); })()`);
    await sleep(700);
  };
  const setState = async (opened) => {
    await js(`(() => { const t = document.getElementById('panel-toggle'); if ((t.getAttribute('aria-pressed') === 'true') !== ${opened}) t.click();
      const p = window.jadeApp.projects; if (p && p.state().rail.collapsed === ${opened}) p.toggle(); })()`);
    await sleep(500);
  };
  const audit = async (key, page, name, wantShot) => {
    const found = await js(AUDIT);
    if (process.env.RESP_DEBUG && found.length) console.log('[tour] top', key, await js("JSON.stringify([...document.querySelector('.top').children].map((c) => [c.id || c.className, Math.round(c.getBoundingClientRect().left), Math.round(c.getBoundingClientRect().right), c.hidden]).concat([document.querySelector('.top').clientWidth, document.getElementById('app').dataset.panel, window.jadeApp.resp.top(), window.jadeApp.resp.error()]))"));
    report[key] = found;
    if (wantShot) await shot(name);
    return found.length;
  };
  const sizeName = (w, h) => `${w}x${h}`;
  try {
    await js(CLOSE);
    for (const [w, h] of SIZES) {
      win.setContentSize(w, h);
      await sleep(900);
      for (const opened of [false, true]) {
        await open('chat');
        await setState(opened);
        for (const page of PAGES) {
          await open(page);
          const key = `${sizeName(w, h)} ${page} ${opened ? 'panel+rail open' : 'closed'}`;
          await audit(key, page, `resp-${sizeName(w, h)}-${page}${opened ? '-open' : ''}`, SHOT_PAGES.includes(page));
        }
        await open('chat');
      }
      await setState(false);
    }
    // drawers: open over the chat with a scrim, keep the keyboard inside, close on Esc and give the focus back
    win.setContentSize(880, 600);
    await sleep(1600);
    await open('chat');
    await setState(false);
    const drawer = await js(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const bad = []; const app = document.getElementById('app'); const esc = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      const tg = document.getElementById('panel-toggle'); tg.focus(); tg.click(); await wait(500);
      if (app.dataset.panel !== 'drawer') bad.push('panel is not a drawer at 880 wide');
      if (document.querySelector('.resp-scrim').hidden) bad.push('no scrim behind the panel drawer');
      if (!document.getElementById('main').inert) bad.push('chat is not inert behind the panel drawer');
      if (!document.getElementById('panel').contains(document.activeElement)) bad.push('focus is not inside the panel drawer');
      esc(); await wait(400);
      if (app.classList.contains('has-panel')) bad.push('Esc did not close the panel drawer');
      if (document.activeElement !== tg) bad.push('focus did not return to the panel toggle');
      const strip = document.querySelector('.pr-strip button'); if (strip) { strip.focus(); strip.click(); await wait(400);
        if (!app.classList.contains('rail-drawer')) bad.push('the Projects strip did not open the rail drawer');
        else { if (!document.querySelector('.pr-rail').contains(document.activeElement)) bad.push('focus is not inside the rail drawer'); esc(); await wait(300);
          if (app.classList.contains('rail-drawer')) bad.push('Esc did not close the rail drawer'); if (document.activeElement !== strip) bad.push('focus did not return to the strip'); } }
      const sb = document.querySelector('.sx-side-btn'); sb.focus(); sb.click(); await wait(400);
      if (!app.classList.contains('side-drawer')) bad.push('the sidebar button did not open the sidebar drawer'); else { esc(); await wait(300); if (app.classList.contains('side-drawer')) bad.push('Esc did not close the sidebar drawer'); }
      return bad; })()`);
    report['880x600 drawers'] = drawer.map((d) => ({ kind: 'drawer', el: '#app', detail: d }));
    // zoom factors and font sizes
    for (const z of ZOOMS) {
      win.setContentSize(z.size[0], z.size[1]);
      win.webContents.setZoomFactor(z.zoom);
      await sleep(900);
      for (const page of ZOOM_PAGES) {
        await open(page);
        await audit(`${sizeName(...z.size)} @${Math.round(z.zoom * 100)}% ${page}`, page, `resp-${sizeName(...z.size)}-zoom${Math.round(z.zoom * 100)}-${page}`, page === 'chat' || page === 'settings');
      }
      win.webContents.setZoomFactor(1);
    }
    for (const f of FONTS) {
      await js(`document.documentElement.dataset.font = '${f}'`);
      win.setContentSize(880, 600);
      await sleep(700);
      for (const page of ZOOM_PAGES) {
        await open(page);
        await audit(`880x600 font-${f} ${page}`, page, `resp-880x600-font${f}-${page}`, page === 'chat');
      }
    }
    await js("document.documentElement.dataset.font = 'm'");
    await open('chat');
  } catch (e) { (record || console.error)('resp: ' + e.message); }
  win.webContents.setZoomFactor(1);
  const total = Object.values(report).reduce((a, v) => a + v.length, 0);
  const bySize = {};
  for (const [k, v] of Object.entries(report)) { const s = k.split(' ')[0]; bySize[s] = (bySize[s] || 0) + v.length; }
  fs.mkdirSync(shotDir, { recursive: true });
  fs.writeFileSync(path.join(shotDir, 'resp-report.json'), JSON.stringify({ label: label || 'resp', total, bySize, findings: report }, null, 1));
  console.log('[resp] findings:', total, JSON.stringify(bySize));
  if (total) {
    for (const [k, v] of Object.entries(report)) for (const f of v.slice(0, 4)) console.error('[tour] failed resp ' + k + ': ' + f.kind + ' ' + f.el + ' ' + f.detail);
  }
  return report;
}

module.exports = { runResp, SIZES, PAGES, SHOT_PAGES };
