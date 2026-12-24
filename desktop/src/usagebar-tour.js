'use strict';
// Evidence only (--capture-dir and --tour): the usage bar, the popover with the Claude side popover (two accounts) and the accounts dialog,
// on fixed sample data (no engine request, no real account).
const NOW = 1798329600;
const acc = (name, extra) => ({ name, dir: name ? 'C:\\Users\\dev\\AppData\\Roaming\\jade\\accounts\\x\\' + name : '', active: false, email: '', org: '', logged_in: null, method: '', plan: '', windows: [], updated: null, ...extra });
const agent = (name, label, extra) => ({ name, label, installed: true, docs_url: '', supports_accounts: true, account_env: '', login_cmd: '', live: false, plan: '', windows: [], updated: null, active: '', accounts: [acc('', { active: true })], ...extra });

function sample() {
  const codexWins = [{ id: '5h', used_percent: 0, resets_at: NOW + 4 * 3600 + 59 * 60 }, { id: 'week', used_percent: 6, resets_at: NOW + 3 * 86400 + 3 * 3600 }];
  return {
    now: NOW,
    agents: [
      agent('claude', 'CLAUDE CODE', {
        account_env: 'CLAUDE_CONFIG_DIR', login_cmd: 'claude auth login', live: true, plan: 'max', active: 'Trabalho', updated: NOW - 20,
        windows: [{ id: '5h', used_percent: 42, resets_at: NOW + 2 * 3600 + 10 * 60 }, { id: 'week', used_percent: 18, resets_at: NOW + 4 * 86400 + 2 * 3600 }],
        accounts: [acc('', { plan: '' }), acc('Trabalho', { active: true, email: 'dev@acme.example', org: 'Acme', logged_in: true, plan: 'max', updated: NOW - 20,
          windows: [{ id: '5h', used_percent: 42, resets_at: NOW + 2 * 3600 + 10 * 60 }, { id: 'week', used_percent: 18, resets_at: NOW + 4 * 86400 + 2 * 3600 }] }),
        acc('Pessoal', { email: 'eu@example.com', org: '', logged_in: true, plan: 'pro' })],
      }),
      agent('codex', 'CODEX', { account_env: 'CODEX_HOME', login_cmd: 'codex login', live: true, plan: 'plus', windows: codexWins, updated: NOW - 5, accounts: [acc('', { active: true, plan: 'plus', windows: codexWins, updated: NOW - 5 })] }),
      agent('copilot', 'COPILOT CLI', { account_env: 'COPILOT_HOME', login_cmd: 'copilot login', plan: 'free' }),
      agent('kiro', 'KIRO', { installed: true, supports_accounts: false }),
    ],
  };
}

async function tourUsageBar({ js, until, shot }) {
  const fail = (m) => console.error('[tour] failed usagebar:', m);
  try {
    await js(`window.jadeApp.usagebar.demo(${JSON.stringify(sample())}, 'pt')`);
    if (!(await until("document.querySelectorAll('#usage-bar .ubar-seg').length === 4", 5000))) fail('the bar did not draw');
    await shot('usage-bar');
    await js("window.jadeApp.usagebar.open('claude')");
    if (!(await until("document.querySelectorAll('.ubar-pop .ubar-row').length === 4 && document.querySelector('.ubar-sub .ubar-acc')", 5000))) fail('the popover did not draw');
    await shot('usage-popover');
    await js("window.jadeApp.usagebar.close(); window.jadeApp.usagebar.dialog('claude')");
    if (!(await until("document.querySelector('.ubar-dlg[open] .ubar-arow')", 5000))) fail('the accounts dialog did not draw');
    await shot('usage-accounts');
  } catch (e) { fail(e && e.message); } finally {
    await js("window.jadeApp.usagebar.close(); window.jadeApp.usagebar.demo(null)").catch(() => {});
  }
}

module.exports = { tourUsageBar, sample };
