'use strict';
// Evidence only (--capture-dir and --tour): the Gateway page on fixed sample data (no process, no network, no secrets),
// once running with one paired phone and once with a pairing request waiting for approval.

function sample(extra) {
  const now = Date.now();
  return {
    encryption: true, root: 'C:\\Users\\you\\projects\\web-store', auto: false, autostart: true, backend: '', python: true,
    telegram: { tokenSet: true, tokenHint: 'x9Kq', allow: [{ id: 482113907, name: 'juliano' }] },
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
    await js('window.jadeApp.gateway.demo(null); window.jadeApp.closePage()');
  } catch (e) { fail(String((e && e.message) || e)); }
  void gateway;
}

module.exports = { tourGateway, sample };
