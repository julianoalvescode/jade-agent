'use strict';
// Evidence only (--capture-dir and --tour): the AI picker with every CLI, then the Usage page, on fixed sample data (no engine request).
const day = (i, n) => { const d = new Date(Date.UTC(2026, 11, 23 - (13 - i))); return d.toISOString().slice(0, 10) + (n ? '' : ''); };
const series = (vals, est) => vals.map((v, i) => ({ date: day(i), in: v * 3, out: v, cost: est ? 0 : +(v * 0.0004).toFixed(4), turns: v ? Math.ceil(v / 900) : 0, estimated: !!est }));
const sum = (days) => days.reduce((a, d) => ({ in: a.in + d.in, out: a.out + d.out, cost: +(a.cost + d.cost).toFixed(4), turns: a.turns + d.turns, estimated: a.estimated || d.estimated }), { in: 0, out: 0, cost: 0, turns: 0, estimated: false });
const backend = (name, vals, limits, est, accounts) => {
  const days = series(vals, est);
  return { name, label: name.toUpperCase(), today: days[13], week: sum(days.slice(7)), total: sum(days), days, weeks: [], accounts: accounts || [], limits };
};
const NONE = { exposed: false, text: 'not exposed by this CLI' };

function usageSample() {
  return {
    data: {
      since: '2026-12-10', days: 14, weeks: 8,
      backends: [
        backend('claude', [0, 4200, 9800, 0, 15200, 22100, 8000, 0, 3100, 12400, 18800, 9600, 26400, 14800], { exposed: true, status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1798329600, utilization: 0.42 }),
        backend('codex', [0, 0, 5200, 7400, 0, 0, 9100, 12500, 4300, 0, 6100, 8800, 3900, 7200], NONE),
        backend('grok', [0, 0, 0, 0, 0, 0, 0, 0, 2200, 4100, 0, 3300, 6700, 2800], NONE, true),
        backend('gemini', [0, 0, 0, 0, 0, 0, 1800, 0, 0, 2600, 0, 0, 3900, 0], NONE),
        { ...backend('api', [1200, 0, 0, 3400, 0, 0, 0, 2100, 0, 0, 0, 1700, 0, 0], { exposed: false, text: 'an API key has no plan limit' }) },
      ],
    },
    info: {
      custom: { command: 'my-agent', args: ['--print', '{prompt}'], output: 'text', field: '', where: '', cwd: '', env: { MY_MODE: 'headless' }, access_args: { read: ['--read-only'] }, join: 'line' },
      backends: [
        { name: 'claude', label: 'CLAUDE CODE', account_env: 'CLAUDE_CONFIG_DIR', login_cmd: 'claude auth login', accounts: { work: 'C:\\Users\\dev\\.jade-accounts\\claude-work', personal: 'C:\\Users\\dev\\.jade-accounts\\claude-home' }, account: 'work',
          modes: { read: 'plan: Claude Code plan mode', edit: 'acceptEdits', yolo: 'bypassPermissions' }, docs_url: '' },
        { name: 'codex', label: 'CODEX', account_env: 'CODEX_HOME', login_cmd: 'codex login', accounts: {}, account: '', modes: {}, docs_url: '' },
        { name: 'copilot', label: 'COPILOT CLI', account_env: 'COPILOT_HOME', login_cmd: 'copilot login', accounts: {}, account: '', docs_url: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference',
          modes: { read: 'no --allow-tool: tools that need permission are not approved (the run never prompts)', edit: '--allow-tool=write: file writes are approved, shell is not', yolo: '--yolo: all permissions (tools, paths, URLs)' } },
        { name: 'goose', label: 'GOOSE', account_env: '', accounts: {}, account: '', docs_url: 'https://goose-docs.ai/docs/guides/running-tasks',
          modes: { read: 'GOOSE_MODE=approve: a tool call that needs approval is refused when the run is not interactive', edit: 'same as plan: goose has no edit-only mode in the docs', yolo: 'GOOSE_MODE=auto: tool calls run without approval' } },
      ],
    },
  };
}

const row = (slot, name, label, installed, status, note, extra) => ({ slot, name, label, installed, version: installed ? '1.0.0' : '', logged_in: status === 'ONLINE' ? true : null, status, note, login_cmd: name, usable: installed, spends: '', modes: {}, accounts: [], ...extra });
function uplinksSample() {
  return {
    event: 'uplinks', default: 'claude', saved: null,
    uplinks: [
      row(1, 'claude', 'CLAUDE CODE', true, 'ONLINE', 'plan'), row(2, 'codex', 'CODEX', true, 'ONLINE', 'plan'), row(3, 'kiro', 'KIRO', false, 'NOT INSTALLED', 'install it, then: kiro-cli login'),
      row(4, 'gemini', 'GEMINI CLI', true, 'ONLINE', 'google login or key'), { ...row(5, 'api', 'API KEY', true, 'OFFLINE', 'set ANTHROPIC_API_KEY or OPENAI_API_KEY'), logged_in: false },
      row(6, 'opencode', 'OPENCODE', true, 'UNKNOWN', 'login not readable; the first run reports it'), row(7, 'copilot', 'COPILOT CLI', true, 'ONLINE', 'copilot plan'),
      row(8, 'aider', 'AIDER', false, 'NOT INSTALLED', 'install it, then: set an API key'), row(9, 'goose', 'GOOSE', true, 'UNKNOWN', 'login not readable; the first run reports it'),
      row(10, 'amp', 'AMP', false, 'NOT INSTALLED', 'install it, then: amp login'), row(11, 'qwen', 'QWEN CODE', false, 'NOT INSTALLED', 'install it, then: qwen'),
      row(12, 'grok', 'GROK BUILD', true, 'ONLINE', 'grok plan or key'), row(13, 'custom', 'CUSTOM CLI', true, 'UNKNOWN', 'set up by you'),
    ],
  };
}

async function tourAnyAgents({ js, until, shot }) {
  const fail = (m) => console.error('[tour] failed agents:', m);
  try {
    await js(`window.jadeApp.handleEvent(${JSON.stringify(uplinksSample())})`);
    await js("document.getElementById('uplinks-modal').showModal()");
    if (!(await until("document.querySelectorAll('#uplinks .u-slot').length === 13", 5000))) fail('the picker did not draw 13 AIs');
    await shot('agents-uplinks-more');
    await js("document.getElementById('uplinks-modal').close()");
    const s = usageSample();
    await js(`window.jadeApp.anyagents.demo(${JSON.stringify(s)})`);
    await js("window.jadeApp.openPage('usage')");
    if (!(await until("document.querySelectorAll('.uag-table tbody tr').length === 5 && document.querySelectorAll('.uag-acc').length >= 2", 5000))) fail('the usage page did not draw');
    await shot('agents-usage');
  } catch (e) { fail(e && e.message); } finally {
    await js('window.jadeApp.anyagents.demo(null)').catch(() => {});
    await js('window.jadeApp.closePage()').catch(() => {});
  }
}

module.exports = { tourAnyAgents, usageSample, uplinksSample };
