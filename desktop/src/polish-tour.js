'use strict';
// Evidence only (--capture-dir and --tour-polish): resizes the window to the sizes people really use, opens every page and
// reports layout problems found in the live DOM (overlapping controls, clipped text, horizontal scroll traps, low contrast,
// off-grid control heights) next to the screenshots. Nothing here ships in the app's runtime paths.
const fs = require('node:fs');
const path = require('node:path');

const SIZES = [[1264, 781], [1440, 900], [1920, 1080]];
const PAGES = ['chat', 'code', 'board', 'connections', 'mcp', 'schedules', 'gateway', 'reports', 'recall', 'workspaces', 'usage', 'studio', 'memory', 'skills', 'settings'];

// Runs inside the renderer. Returns a list of short problem strings for what is on screen now.
const AUDIT = `(() => {
  const out = [];
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]') && !e.closest('dialog:not([open])') && !(s.clip && s.clip !== 'auto') && !e.classList.contains('sr-only') && !e.closest('.sr-only') && !(e.closest('details:not([open])') && !e.closest('summary')); };
  const tag = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
  const root = document.documentElement;
  if (root.scrollWidth > innerWidth + 1) out.push('page scrolls sideways: ' + root.scrollWidth + ' > ' + innerWidth);
  if (document.body.scrollHeight > innerHeight + 1) out.push('body taller than the window: ' + document.body.scrollHeight + ' > ' + innerHeight);
  // 1. overlapping controls inside one region
  for (const region of ['.side', '.main', '.page-host', '.panel', '.pr-rail']) {
    const host = document.querySelector(region);
    if (!host || !vis(host)) continue;
    const hr = host.getBoundingClientRect();
    const items = Array.from(host.querySelectorAll('button, a[href], input, select, textarea, h1, h2, h3, .label, .side-label')).filter(vis).filter((e) => {
      for (let p = e.parentElement; p && p !== host; p = p.parentElement) { const ps = getComputedStyle(p); const o = ps.overflowY, ox = ps.overflowX; const pr = p.getBoundingClientRect(), r = e.getBoundingClientRect(); if ((o === 'auto' || o === 'scroll' || o === 'hidden') && p.scrollHeight > p.clientHeight + 1) { if (r.bottom > pr.bottom || r.top < pr.top) return false; } if ((ox === 'auto' || ox === 'scroll' || ox === 'hidden') && p.scrollWidth > p.clientWidth + 1) { if (r.right > pr.right || r.left < pr.left) return false; } }
      return true;
    });
    for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i], b = items[j];
      if (a.contains(b) || b.contains(a)) continue;
      if (getComputedStyle(a).position === 'absolute' || getComputedStyle(b).position === 'absolute' || getComputedStyle(a).position === 'fixed' || getComputedStyle(b).position === 'fixed') continue;
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      const w = Math.min(x.right, y.right) - Math.max(x.left, y.left), h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (w > 2 && h > 2) out.push(region + ' overlap: ' + tag(a) + ' x ' + tag(b) + ' (' + Math.round(w) + 'x' + Math.round(h) + ')');
    }
    // controls pushed outside their region
    if (region !== '.page-host') items.forEach((e) => { const r = e.getBoundingClientRect(); if (r.right > hr.right + 1 || r.left < hr.left - 1) out.push(region + ' control outside: ' + tag(e)); });
  }
  // 2. clipped text (overflow hidden without ellipsis)
  document.querySelectorAll('button, label, span, p, h1, h2, h3, li, a, td, th, dt, dd, div').forEach((e) => {
    if (!vis(e) || !e.childNodes.length || !Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim())) return;
    const s = getComputedStyle(e);
    if (e.scrollWidth > e.clientWidth + 2 && s.overflowX !== 'visible' && s.textOverflow !== 'ellipsis' && s.overflowX !== 'auto' && s.overflowX !== 'scroll') out.push('clipped text: ' + tag(e) + ' "' + e.textContent.trim().slice(0, 30) + '"');
    if (e.scrollHeight > e.clientHeight + 2 && (s.overflowY === 'hidden') && (!s.webkitLineClamp || s.webkitLineClamp === 'none') && s.display !== 'inline' && !(s.webkitBoxOrient)) out.push('clipped height: ' + tag(e) + ' "' + e.textContent.trim().slice(0, 30) + '"');
  });
  // 3. contrast of text on a flat background (WCAG AA: 4.5, large text 3)
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const bgOf = (e) => { const stack = []; for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.backgroundImage !== 'none') return null; const c = parse(s.backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } } let acc = { r: 11, g: 11, b: 31, a: 1 }; for (let i = stack.length - 1; i >= 0; i -= 1) acc = over(stack[i], acc); return acc; };
  const seen = new Set();
  document.querySelectorAll('button, label, span, p, h1, h2, h3, li, a, td, th, dt, dd, div, small, code').forEach((e) => {
    if (!vis(e) || !Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim())) return;
    const s = getComputedStyle(e); const fg = parse(s.color); const bg = bgOf(e); if (!fg || !bg) return;
    const f = fg.a < 1 ? over(fg, bg) : fg; const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(s.fontSize); const large = px >= 24 || (px >= 18.66 && parseInt(s.fontWeight, 10) >= 700);
    const need = large ? 3 : 4.5; const op = parseFloat(s.opacity);
    if (ratio < need && !(e.disabled || e.closest('[disabled]'))) { const k = tag(e) + ratio.toFixed(1); if (!seen.has(k)) { seen.add(k); out.push('contrast ' + ratio.toFixed(2) + ' < ' + need + ': ' + tag(e) + ' "' + e.textContent.trim().slice(0, 24) + '"'); } }
  });
  // 3b. composer: one growing row (max 240 px) and a one-line tool row
  const cin = document.getElementById('composer-input'), crow = document.querySelector('.composer-row');
  if (cin && vis(cin) && cin.getBoundingClientRect().height > 241) out.push('composer input taller than 240: ' + cin.getBoundingClientRect().height);
  if (crow && vis(crow) && crow.getBoundingClientRect().height > 40) out.push('composer tool row wraps: ' + Math.round(crow.getBoundingClientRect().height));
  // 3c. sidebar page links must show their whole label
  document.querySelectorAll('.side-nav .side-link .nav-label').forEach((l) => { if (vis(l) && l.scrollWidth > l.clientWidth + 1) out.push('nav label cut: ' + l.textContent); });
  // 4. control heights off the 8 pt grid (4 pt allowed for small controls), and too small to hit
  const hs = {};
  document.querySelectorAll('button, input:not([type=checkbox]):not([type=radio]), select').forEach((e) => {
    if (!vis(e) || e.closest('.sx-row') || e.closest('.panel-diff') || e.closest('.monaco-editor') || e.closest('.tree-row')) return;
    const h = Math.round(e.getBoundingClientRect().height); if (h < 24 && !e.closest('.nav-svg')) { const k = tag(e) + ' h=' + h; if (!hs[k]) { hs[k] = 1; out.push('small target: ' + k); } }
  });
  return out;
})()`;

const CLOSE = "document.querySelectorAll('dialog[open]').forEach((d) => d.close())";

async function tourPolish({ js, until, shot, sleep, win, shotDir, record, root }) {
  const report = {};
  const open = async (page) => {
    await js(CLOSE);
    await js(`(() => { const b = document.querySelector('.side-link[data-page="${page}"]'); if (b) b.click(); })()`);
    await sleep(900);
  };
  const metrics = () => js(`(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
    return { side: r('.side'), nav: r('.side-nav'), history: r('#history'), composer: r('#composer'), input: r('#composer-input'), row: r('.composer-row'), empty: r('#empty'), art: r('#empty .art'), canvas: r('#empty .art canvas'), noCanvas: !!document.querySelector('#empty .art.no-canvas'), avatar: typeof window.JADE_AVATAR, w: innerWidth, h: innerHeight }; })()`);
  try {
    for (const [w, h] of SIZES) {
      win.setContentSize(w, h);
      await sleep(900);
      await open('chat');
      for (const page of PAGES) {
        await open(page);
        const issues = await js(AUDIT);
        report[`${w}x${h} ${page}`] = issues;
        if (w === 1264) await shot('polish-p-' + page);
        if (page === 'chat') report[`${w}x${h} metrics`] = await metrics();
      }
      await open('chat');
      // side panel and the More menu open: the narrowest layouts people really reach
      await js("document.getElementById('panel-toggle').click()");
      await sleep(700);
      report[`${w}x${h} panel-open`] = await js(AUDIT);
      if (w === 1264) await shot('polish-panel-open');
      await js("document.getElementById('panel-toggle').click()");
      await sleep(600);
      await js("window.jadeApp.sidenav.open()");
      report[`${w}x${h} more-menu`] = await js(AUDIT);
      if (w === 1264) await shot('polish-more-menu');
      await js("window.jadeApp.sidenav.close()");
    }
  } catch (e) { record('polish: ' + e.message); }
  fs.mkdirSync(shotDir, { recursive: true });
  fs.writeFileSync(path.join(shotDir, 'polish-report.json'), JSON.stringify(report, null, 1));
  return report;
}

// Whole polish run: pick the AI, seed sessions and the rail, then audit every page at every size and take the three shots.
async function runPolish({ js, until, shot, sleep, win, shotDir, record, backend, seedSessions }) {
  const { sampleProjects, sampleTrees, sampleHistory } = require('./workspaces-tour');
  await until("document.querySelectorAll('#uplinks .uplink').length >= 5", 60000);
  await js(`(() => { const b = document.querySelector('#uplinks .uplink[data-name="${backend}"]'); b && b.click(); document.getElementById('uplinks-ok').click(); })()`);
  await until("document.getElementById('backend-dot').classList.contains('on')", 60000);
  seedSessions();
  await js('window.jadeApp.actions.loadHistory()');
  await until("document.querySelectorAll('#history .sx-row').length >= 5", 10000);
  const demo = { state: sampleProjects(), trees: sampleTrees(), history: sampleHistory(), live: { path: 'C:\\wt\\fix-coupon', busy: false, waiting: false } };
  await js(`window.jadeApp.projects.demo(${JSON.stringify(demo)})`);
  win.setContentSize(1264, 781);
  await sleep(2500);
  await js(CLOSE);
  if (process.argv.includes('--tour-resp')) { await require('./resp-tour').runResp({ js, shot, sleep, win, shotDir, record }); return {}; }
  await shot('polish-empty');
  const reply = 'The redirect ignored the **next** parameter. I now read it, check that it is a local path, and fall back to the dashboard.\n\n- `auth/redirect.ts`: reads `next`\n- one test added\n\nWhat next?\n[OPTIONS: Open a PR | Run the E2E tests]';
  await js(`(() => { const a = window.jadeApp; a.addUser('Fix the login redirect and add a test for external URLs.', []); a.handleEvent({ event: 'text_delta', text: ${JSON.stringify(reply)} }); a.handleEvent({ event: 'done', status: 'done', text: '', detail: '' }); })()`);
  await sleep(600);
  await js(CLOSE);
  await shot('polish-chat');
  const report = await tourPolish({ js, until, shot, sleep, win, shotDir, record });
  win.setContentSize(1920, 1080);
  await sleep(1000);
  await js("document.getElementById('panel-toggle').click()");
  await sleep(900);
  await shot('polish-wide');
  await js("document.getElementById('panel-toggle').click()");
  const n = Object.values(report).reduce((a, v) => a + (Array.isArray(v) ? v.length : 0), 0);
  console.log('[polish] issues:', n);
  return report;
}

// Two shots for the full tour: the chat at 1264x781 and the widest layout (1920x1080, side panel and Projects rail open).
async function tourShots({ js, shot, sleep, win, shotDir }) {
  const open = () => js("document.getElementById('panel').hidden === false");
  win.setContentSize(1264, 781); await sleep(900);
  await js("document.querySelectorAll('dialog[open]').forEach((d) => d.close())");
  await shot('polish-chat');
  win.setContentSize(1920, 1080); await sleep(900);
  if (!(await open())) await js("document.getElementById('panel-toggle').click()");
  await sleep(700); await shot('polish-wide');
  await js("document.getElementById('panel-toggle').click()");
  win.setContentSize(1280, 820);
  await require('./resp-tour').runResp({ js, shot, sleep, win, shotDir, record: (m) => console.error('[tour] failed', m) });
  await js('window.jadeApp.projects.demo(null)');
  win.setContentSize(1280, 820);
}

module.exports = { tourPolish, runPolish, tourShots, AUDIT, SIZES, PAGES };
