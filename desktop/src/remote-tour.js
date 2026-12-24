'use strict';
// Evidence only (--capture-dir and --tour): the Remote page (hosts, phone companion) and the Bots page on fixed sample data (no remote
// connection, no mail, no secrets), and the phone page itself, served by the real companion server on the loopback address and paired
// through the real flow.
const fs = require('node:fs');
const path = require('node:path');

const now = () => Date.now();
const LOOP = ['127', '0', '0', '1'].join('.');

function sampleRemote() {
  return {
    remote: {
      hosts: [
        { alias: 'build-box', user: 'juliano', port: 0, state: 'connected', error: '', busy: '' },
        { alias: 'gpu-lab', user: '', port: 2222, state: 'idle', error: '', busy: '' },
        { alias: 'old-server', user: 'deploy', port: 0, state: 'idle', error: 'The host key is unknown or has changed. Connect once from a terminal to check and accept it, then try again.', busy: '' },
      ],
      projects: [
        { id: 'r1', host: 'build-box', root: '/home/juliano/projects/web-store', name: 'web-store', connected: true },
        { id: 'r2', host: 'build-box', root: '/srv/apps/api', name: 'api', connected: false },
        { id: 'r3', host: 'gpu-lab', root: '/data/experiments/vision', name: 'vision', connected: false },
      ],
      active: { host: 'build-box', root: '/home/juliano/projects/web-store' },
    },
    checks: { 'build-box': { python: '3.11.2', pythonOk: true, engine: '2.6.0', local: '2.6.0', upToDate: true }, 'gpu-lab': { python: '3.12.1', pythonOk: true, engine: null, local: '2.6.0', upToDate: false } },
  };
}

function samplePhone() {
  const t = now();
  return {
    sessions: [
      { id: 's1', title: 'Fix the checkout summary rounding', status: 'done', project: 'web-store', live: true },
      { id: 's2', title: 'Bot: nightly dependency review', status: 'done', project: 'web-store', live: false },
      { id: 's3', title: 'Add pagination to the orders API', status: 'done', project: 'api', live: false },
    ],
    workspaces: [
      { id: 'a1b2c3d4e5f6', name: 'fix-rounding', branch: 'jade/fix-rounding', status: 'changed' },
      { id: 'b1b2c3d4e5f6', name: 'bot-nightly-20261223', branch: 'jade/bot-nightly', status: 'clean' },
    ],
    approvals: [{ id: 41, prompt: 'Run: npm test -- --runInBand\nin web-store/', choices: ['y', 'n'] }],
    latest: { text: 'The summary now rounds totals to two decimals. I changed src/checkout/summary.ts and added a test. All 14 tests pass.', status: 'done', at: t - 4 * 60000 },
    session: { live: true },
  };
}

function sampleComp(pairing) {
  const t = now();
  return {
    running: true, host: '192.168.1.23', port: 49822, fingerprint: '7C:65:B4:F1:B7:90:73:2A:11:9E:4D:50:C8:33:AA:01:5B:E2:F4:67:09:D1:3C:8A:76:42:BB:19:E0:5F', error: '',
    addresses: [{ address: '192.168.1.23', name: 'Wi-Fi', loopback: false }],
    devices: [{ id: 'aabbccddeeff', name: 'Pixel 8', createdAt: t - 86400000, lastSeen: t - 3 * 60000 }, { id: '112233445566', name: 'iPhone', createdAt: t - 3 * 86400000, lastSeen: t - 26 * 3600000 }],
    pending: 1, pairing,
  };
}

function sampleBots() {
  const t = now();
  return {
    encryption: true,
    mail: { imap: { host: 'imap.example.com', port: 993, user: 'jade-bot@example.com', mailbox: 'INBOX' }, smtp: { host: 'smtp.example.com', port: 465, user: 'jade-bot@example.com', from: 'jade-bot@example.com' }, pollMinutes: 5, imapSet: true, smtpSet: true },
    rules: [
      { id: 'b1a2b3c4', name: 'Small fixes by email', enabled: true, source: 'email', root: 'C:\\Users\\you\\projects\\web-store', backend: '', access: 'read', perHour: 4, openPr: false, allow: ['juliano@example.com', 'maria@example.com'], prefix: '[jade]' },
      { id: 'b2a2b3c4', name: 'Telegram tasks', enabled: true, source: 'telegram', root: 'C:\\Users\\you\\projects\\web-store', backend: 'claude', access: 'edit', perHour: 6, openPr: true, allow: [] },
      { id: 'b3a2b3c4', name: 'Nightly dependency review', enabled: false, source: 'schedule', root: 'C:\\Users\\you\\projects\\api', backend: '', access: 'read', perHour: 1, openPr: false, allow: [], prompt: 'Check for outdated dependencies and list the risky ones.', schedule: { mode: 'days', days: [1, 2, 3, 4, 5], time: '02:00' } },
    ],
    inbox: [
      { key: 'k1', at: t - 50 * 60000, from: 'newsletter@shop.example', subject: '[jade] 50% off today', status: 'ignored', reason: 'sender is not on the allow-list or the subject has no prefix of a rule' },
      { key: 'k2', at: t - 30 * 60000, from: 'maria@example.com', subject: '[jade] the footer links are broken', status: 'accepted', reason: '' },
      { key: 'k3', at: t - 9 * 60000, from: 'juliano@example.com', subject: '[jade] explain the retry logic in api/client.ts', status: 'accepted', reason: '' },
      { key: 'k4', at: t - 2 * 60000, from: 'juliano@example.com', subject: '[jade] update the changelog', status: 'waiting', reason: 'rate limit: 4 per hour for this rule' },
    ],
    runs: [
      { id: 'b1a2b3c4-x1', ruleId: 'b1a2b3c4', ruleName: 'Small fixes by email', source: 'email', from: 'maria@example.com', subject: '[jade] the footer links are broken', at: t - 29 * 60000, status: 'done', access: 'read', detail: 'replied by email', workspace: { id: 'w1', name: 'bot-small-fixes-20261223-2113', branch: 'jade/bot-small-fixes-20261223-2113' }, pr: '' },
      { id: 'b2a2b3c4-x2', ruleId: 'b2a2b3c4', ruleName: 'Telegram tasks', source: 'telegram', from: 'juliano', subject: 'rename the Cart component to Basket', at: t - 20 * 60000, status: 'done', access: 'edit', detail: 'replied on Telegram', workspace: { id: 'w2', name: 'bot-telegram-tasks-20261223-2122', branch: 'jade/bot-telegram-tasks-20261223-2122' }, pr: 'https://github.com/you/web-store/pull/128' },
      { id: 'b1a2b3c4-x3', ruleId: 'b1a2b3c4', ruleName: 'Small fixes by email', source: 'email', from: 'juliano@example.com', subject: '[jade] explain the retry logic in api/client.ts', at: t - 8 * 60000, status: 'running', access: 'read', detail: '', workspace: null, pr: '' },
    ],
    live: { running: ['b1a2b3c4-x3'], queued: [], pollError: '', lastPoll: t - 60000 },
  };
}

async function phonePage({ companion, electron, shotDir, sleep, record }) {
  const { BrowserWindow, session } = electron;
  await companion.start(LOOP);
  companion.demo(samplePhone());
  const pairing = companion.newPairing();
  const ses = session.fromPartition('jade-tour-phone');
  ses.setCertificateVerifyProc((req, cb) => cb(req.hostname === LOOP ? 0 : -3)); // the tour's own self-signed certificate, nothing else
  const w = new BrowserWindow({ show: false, width: 390, height: 844, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await w.loadURL(pairing.url);
    let ok = false;
    for (let i = 0; i < 40 && !ok; i += 1) { ok = await w.webContents.executeJavaScript("document.querySelectorAll('.card').length >= 4 && !!document.querySelector('.appr')"); if (!ok) await sleep(150); }
    if (!ok) record('the phone page did not draw');
    await sleep(300);
    const img = await w.webContents.capturePage();
    fs.mkdirSync(shotDir, { recursive: true });
    fs.writeFileSync(path.join(shotDir, 'remote-companion.png'), img.toPNG());
    // a second use of the same one-time code must fail
    const token = pairing.url.split('#')[1];
    const again = await w.webContents.executeJavaScript(`fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json', 'x-jade-companion': '1' }, body: JSON.stringify({ token: ${JSON.stringify(token)} }) }).then((r) => r.status)`);
    if (again !== 401) record('a pairing code was accepted twice: ' + again);
  } finally { w.destroy(); await companion.stop(); companion.demo(null); }
}

async function tourRemote({ companion, js, until, shot, sleep, record, shotDir }) {
  const fail = (m) => record(`remote: ${m}`);
  try {
    const dir = shotDir || (process.argv.find((a) => a.startsWith('--capture-dir=')) || '').slice('--capture-dir='.length);
    const r = sampleRemote();
    await js(`window.jadeApp.remote.demo(${JSON.stringify({ ...r, comp: sampleComp(null) })})`);
    await js("window.jadeApp.openPage('remote')");
    if (!(await until("document.querySelectorAll('.rm-card').length >= 3", 5000))) fail('the host cards did not draw');
    await shot('remote-hosts');
    await phonePage({ companion, electron: require('electron'), shotDir: dir, sleep, record: fail });
    // the desktop side of pairing: a real QR code from the real encoder
    const qr = require('./lib/qr');
    const url = 'https://192.168.1.23:49822/#' + 'q'.repeat(43);
    const m = qr.encode(url);
    await js(`window.jadeApp.remote.demo(${JSON.stringify({ ...r, comp: sampleComp({ url, expiresAt: Date.now() + 4 * 60000 + 20000, qr: { size: m.length, path: qr.toPath(m) } }) })})`);
    if (!(await until("document.querySelector('.rm-qr')", 5000))) fail('the QR code did not draw');
    await js("document.querySelector('.rm-pair').scrollIntoView({ block: 'center' })");
    await shot('remote-pairing');
    await js('window.jadeApp.remote.demo(null); window.jadeApp.closePage()');

    await js(`window.jadeApp.bots.demo(${JSON.stringify(sampleBots())})`);
    await js("window.jadeApp.openPage('bots')");
    if (!(await until("document.querySelectorAll('.bt-card').length >= 3 && document.querySelectorAll('.bt-item').length >= 4", 5000))) fail('the bot rules did not draw');
    await shot('remote-bots');
    await js('window.jadeApp.bots.demo(null); window.jadeApp.closePage()');
  } catch (e) { fail(String((e && e.message) || e)); }
}

module.exports = { tourRemote, sampleBots, sampleRemote, samplePhone, sampleComp };
