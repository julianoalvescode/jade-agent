'use strict';
// Evidence only (--capture-dir and --tour): the Gateway page on fixed sample data (no process, no network, no secrets):
// running with paired phones, a Telegram pairing request waiting, the Slack setup and the Teams sign-in.

function sample(extra) {
  const now = Date.now();
  return {
    encryption: true, root: 'C:\\Users\\you\\projects\\web-store', auto: false, autostart: true, backend: '', python: true,
    telegram: { tokenSet: true, tokenHint: 'x9Kq', allow: [{ id: 482113907, name: 'juliano' }] },
    slack: { botSet: true, botHint: 'Q4rT', appSet: true, appHint: 'm7Zx', allow: [{ id: 'U05DEMO123', name: 'U05DEMO123' }] },
    teams: { tenant: 'contoso.onmicrosoft.com', clientId: '11111111-2222-3333-4444-555555555555', signedIn: true, meName: 'Juliano', chatId: '48:notes', chatLabel: 'Notes (chat with yourself)', allow: [] },
    away: { on: true, channels: ['slack', 'teams'] },
    channels: { slack: { state: 'running', bot: 'jade', detail: '' }, teams: { state: 'running', bot: 'Teams chat', detail: '' } },
    codes: [], login: { state: 'idle', userCode: '', url: '', detail: '' }, chats: [], chatsError: '',
    voice: { keySet: true, keyHint: 'a1b2', baseUrl: '', model: '' },
    hooks: { slack: { set: true, host: 'hooks.slack.com', hint: 'Qw3z' }, discord: { set: false, host: '', hint: '' }, teams: { set: false, host: '', hint: '' } },
    run: { state: 'running', bot: 'jade_helper_bot', detail: '' },
    pending: [],
    messages: [
      { direction: 'in', who: 'juliano', text: 'what changed in the checkout since yesterday?', at: now - 9 * 60000 },
      { direction: 'out', who: 'juliano', text: '\u2022 read_file src/checkout/summary.ts', at: now - 9 * 60000 + 4000 },
      { direction: 'out', who: 'juliano', text: 'Three files changed: the summary now shows shipping, totals are rounded to two decimals, and the coupon field trims spaces.', at: now - 9 * 60000 + 21000 },
      { direction: 'in', who: 'juliano', text: '/status', at: now - 4 * 60000 },
      { direction: 'out', who: 'juliano', text: 'Session: ready\nMode: plan\nProject: web-store', at: now - 4 * 60000 + 800 },
      { direction: 'in', who: 'U05DEMO123', text: 'status', at: now - 3 * 60000, platform: 'slack' },
      { direction: 'out', who: 'U05DEMO123', text: '\u23f8 Waiting on you. Jade asks to: Run npm test', at: now - 2 * 60000, platform: 'slack' },
      { direction: 'in', who: 'Juliano', text: 'approve 3', at: now - 60000, platform: 'teams' },
    ],
    ...extra,
  };
}

async function tourGateway({ gateway, js, until, shot }) {
  const fail = (m) => console.error('[tour] failed gateway:', m);
  try {
    await js(`window.jadeApp.gateway.demo(${JSON.stringify(sample())})`);
    await js("window.jadeApp.openPage('gateway')");
    if (!(await until("document.querySelectorAll('.gw-card').length >= 4", 5000))) fail('the platform cards did not draw');
    await shot('gateway-page');
    const pending = [{ code: '482913', userId: 771204558, name: 'maria_dev', at: Date.now() - 2 * 60000 }];
    await js(`window.jadeApp.gateway.demo(${JSON.stringify(sample({ pending }))})`);
    if (!(await until("document.querySelector('.gw-pair-code')", 5000))) fail('the pairing request did not draw');
    await js("document.querySelector('.gw-pair').scrollIntoView({ block: 'center' })");
    await shot('gateway-pairing');
    // Slack: the setup dialog (manifest, two tokens) with the channel running and a pairing code waiting
    const codes = [{ platform: 'slack', code: '604182', at: Date.now() - 60000 }];
    await js(`window.jadeApp.gateway.demo(${JSON.stringify(sample({ codes }))})`);
    await js('window.jadeApp.gateway.openSlack()');
    if (!(await until("document.querySelector('dialog.gw-dlg[open]')", 5000))) fail('the Slack dialog did not open');
    await shot('gateway-slack');
    await js('window.jadeApp.gateway.closeDialogs()');
    // Teams: device-code sign-in in progress, then the chat list to pick from
    const login = { state: 'code', userCode: 'F7K9-QX2M', url: 'https://microsoft.com/devicelogin', detail: '' };
    const chats = [{ id: '48:notes', label: 'Notes (chat with yourself)', type: 'self' }, { id: '19:aaaa@unq.gbl.spaces', label: 'Jade (Juliano Bot)', type: 'oneOnOne' }, { id: '19:bbbb@thread.v2', label: 'Platform team', type: 'group' }];
    await js(`window.jadeApp.gateway.demo(${JSON.stringify(sample({ teams: { ...sample().teams, signedIn: false, meName: '', chatId: '', chatLabel: '' }, channels: { slack: { state: 'running', bot: 'jade', detail: '' }, teams: { state: 'stopped', bot: '', detail: '' } }, login }))})`);
    await js('window.jadeApp.gateway.openTeams()');
    if (!(await until("document.querySelector('dialog.gw-dlg[open] .gw-pair-code')", 5000))) fail('the Teams sign-in code did not draw');
    await shot('gateway-teams-signin');
    await js('window.jadeApp.gateway.closeDialogs()');
    await js(`window.jadeApp.gateway.demo(${JSON.stringify(sample({ chats }))})`);
    await js('window.jadeApp.gateway.openTeams()');
    if (!(await until("document.querySelectorAll('dialog.gw-dlg[open] .gw-user').length >= 3", 5000))) fail('the Teams chat list did not draw');
    await js("(() => { const d = document.querySelector('dialog.gw-dlg[open]'); const u = d && d.querySelectorAll('.gw-user'); if (u && u.length) u[u.length - 1].scrollIntoView({ block: 'end' }); })()");
    await shot('gateway-teams');
    await js('window.jadeApp.gateway.closeDialogs(); window.jadeApp.gateway.demo(null); window.jadeApp.closePage()');
  } catch (e) { fail(String((e && e.message) || e)); }
  void gateway;
}

module.exports = { tourGateway, sample };
