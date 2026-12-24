'use strict';
// Evidence only (--capture-dir and --tour): the Pacing bar, popover (over-pace state with the burn-down chart) and an alert, on fixed
// engine-shaped sample data (no engine request, no clock). Thursday 17 December 2026 14:00 in a week that renews Monday 21 at 00:00.
const H = 3600;
const DAY = 24 * H;
const START = Date.UTC(2026, 11, 14, 3) / 1000; // Monday 00:00 at UTC-3
const NOW = START + 3 * DAY + 14 * H;
const RESET = START + 7 * DAY;

function sample() {
  const cap = 90;
  const ideal = [[START, 0]];
  for (let d = 1; d <= 7; d++) ideal.push([START + d * DAY, Math.min(cap, d * 18)]);
  const actual = [[START + 9 * H, 2], [START + DAY + 10 * H, 14], [START + DAY + 17 * H, 27], [START + 2 * DAY + 11 * H, 38], [START + 2 * DAY + 18 * H, 51], [START + 3 * DAY + 9 * H, 60], [NOW, 78]];
  const week = {
    key: 'claude:work', backend: 'claude', account: 'work', window: 'week', used: 78, reset: RESET, start: START, cap, ideal: 64.5, delta: 13.5, level: 'way_over',
    today_used: 18, allowance: 15, can_use: 0, today_off: false, runout: START + 4 * DAY + 14 * H, runs_out: true, estimated: false, needs_plan: false,
    text: { level: 'Muito acima do ritmo', today: 'hoje 18% de 15%', can: 'Nada sobrando para hoje', runout: 'No ritmo atual acaba sexta 14h. Acaba antes da renovação', reset: 'renova segunda 0h', line: 'Muito acima do ritmo · hoje 18% de 15%' },
    chart: { start: START, end: RESET, now: NOW, cap, ideal, actual, projected: [[NOW, 78], [START + 4 * DAY + 14 * H, 100]] },
  };
  const five = { key: 'claude:work', backend: 'claude', account: 'work', window: '5h', used: 86, reset: NOW + 2 * H, start: NOW - 3 * H, cap: 100, ideal: 60, delta: 0, level: 'ahead', runout: NOW + H, runs_out: true, estimated: true, needs_plan: false,
    text: { level: 'Acima do ritmo', line: 'Janela de 5h 86% (estimado)', runout: 'No ritmo atual acaba quinta 15h' } };
  const other = { key: 'claude:personal', backend: 'claude', account: 'personal', window: 'week', used: 22, reset: RESET, start: START, cap, ideal: 64.5, delta: -42.5, level: 'on_track', today_used: 3, allowance: 22, can_use: 19, today_off: false, runout: null, runs_out: false, estimated: false, needs_plan: false,
    text: { level: 'No ritmo', today: 'hoje 3% de 22%', can: 'Você pode usar ~19% hoje', runout: 'Dura até a renovação', reset: 'renova segunda 0h', line: 'No ritmo · hoje 3% de 22%' },
    chart: { start: START, end: RESET, now: NOW, cap, ideal, actual: [[START + 9 * H, 1], [START + 2 * DAY, 9], [NOW, 22]], projected: [] } };
  return {
    lang: 'pt', alerts: [], heavy: { parallel: 'Esta rodada (parallel) consome várias vezes mais: você já está acima do ritmo.', compare: '' }, economy: { on: true, applied: true },
    settings: { enabled: true, work_days: [0, 1, 2, 3, 4], holidays: false, reserve: 10, alerts: { daily: [80, 100], five_hour: 80, quiet_from: '22:00', quiet_to: '08:00', desktop: true, toast: true, away: true }, economy: { on: true, cheap_model: 'openai/gpt-4o-mini' } },
    statuses: [week, five, other],
    suggestions: [{ kind: 'switch_account', backend: 'claude', to: 'personal', text: 'Trocar para a conta personal: 22% usado' }, { kind: 'cheap_helper', model: 'openai/gpt-4o-mini', text: 'Usar openai/gpt-4o-mini nos helpers e sub-agentes' }],
  };
}

async function tourPacing({ js, until, shot }) {
  const fail = (m) => console.error('[tour] failed pacing:', m);
  const usage = require('./usagebar-tour').sample();
  try {
    await js(`window.jadeApp.usagebar && window.jadeApp.usagebar.demo(${JSON.stringify(usage)}, 'pt')`);
    await js(`window.jadeApp.pacing.demo(${JSON.stringify(sample())}, false)`);
    if (!(await until("!document.getElementById('pacing-bar').hidden && !!document.querySelector('#usage-bar #pacing-bar') && /18%/.test(document.getElementById('pacing-chip').textContent)", 5000))) fail('the bar did not draw');
    await shot('pacing-bar');
    await js("window.jadeApp.usagebar.open(''); window.jadeApp.pacing.toggle(true)");
    if (!(await until("!!document.querySelector('.ubar-pop #pacing-sec .pacing-chart') && document.querySelectorAll('#pacing-pop .pacing-suggest button').length === 2", 5000))) fail('the popover did not draw');
    await shot('pacing-popover');
    await js('window.jadeApp.pacing.toggle(false); window.jadeApp.usagebar.close()');
    const s = sample();
    const alert = { id: 'x', kind: 'daily_100', level: 'crit', backend: 'claude', account: 'work', title: 'claude (work): 100% da cota de hoje', text: 'hoje 18% de 15%. Nada sobrando para hoje' };
    await js(`window.jadeApp.pacing.deliver([${JSON.stringify(alert)}], ${JSON.stringify(s.settings)})`);
    if (!(await until("document.getElementById('toast').classList.contains('show')", 3000))) fail('the alert toast did not show');
    await shot('pacing-alert');
  } catch (e) { fail(e && e.message); } finally {
    await js('window.jadeApp.pacing.demo(null)').catch(() => {});
    await js('window.jadeApp.usagebar && (window.jadeApp.usagebar.close(), window.jadeApp.usagebar.demo(null))').catch(() => {});
  }
}

module.exports = { tourPacing, sample };
