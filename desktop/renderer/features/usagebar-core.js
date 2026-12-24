/* Jade Desktop: pure helpers of the usage bar (percent, reset time, "updated" text, English strings). No DOM; tested in test/usagebar.test.js. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeUsageBarCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STR = {
    used: 'Used', left: 'Left', usedLong: 'Used', usageAll: 'Usage \u00b7 all agents', refresh: 'Refresh usage', settings: 'Manage accounts',
    resetsIn: 'Resets in', updatedNow: 'Updated just now', updatedAgo: 'Updated', unavailable: 'Usage unavailable',
    afterRun: (n) => `Updates when ${n} runs`, afterRunNote: (n) => `${n} usage only updates after it runs a task.`,
    accounts: 'Accounts', systemDefault: 'System default', manage: 'Manage accounts...', details: 'Usage details and history', week: 'week',
    plan: 'Plan', sort: 'Switch between used and left', notSupported: 'Not supported by this CLI',
    add: 'Add account', addName: 'Account name', rename: 'Rename', remove: 'Remove', makeDefault: 'Make default', isDefault: 'Default', check: 'Check login',
    confirmRemove: 'Remove this account and delete the login folder Jade created?', yes: 'Yes, remove', cancel: 'Cancel', save: 'Save',
    loginStarted: (c) => `Login started with the CLI's own command: ${c}. Finish it in the browser or terminal that opened, then press "Check login".`,
    loggedIn: 'Logged in', notLoggedIn: 'Not logged in yet', close: 'Close', dialogTitle: (n) => `Accounts \u00b7 ${n}`,
    history: 'History per account', tokens: 'tokens', noAccounts: 'No account added. The CLI uses the system default login.',
    noTokens: 'Jade never reads or stores tokens: an account is only a config folder the CLI uses.', thisChat: 'Use in this chat',
  };
  const NICE = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', kiro: 'Kiro' };
  const BADGE = { claude: 'Cl', codex: 'Cx', copilot: 'Cp', kiro: 'Ki' };

  const str = () => STR;

  /** Seconds until a reset: "4h 59m", "3d 3h" from a day on, "59m" under an hour. */
  function fmtReset(resetsAt, now) {
    if (typeof resetsAt !== 'number' || !isFinite(resetsAt)) return '';
    const min = Math.ceil(Math.max(0, resetsAt - now) / 60);
    const d = Math.floor(min / 1440), hh = Math.floor((min % 1440) / 60), m = min % 60;
    if (d > 0) return `${d}d ${hh}h`;
    if (hh > 0) return `${hh}h ${m}m`;
    return `${Math.max(1, m)}m`;
  }
  /** 6.4 -> "6%". `mode` "left" shows what remains. */
  function fmtPercent(p, mode) {
    if (typeof p !== 'number' || !isFinite(p)) return '';
    const v = Math.max(0, Math.min(100, p));
    return Math.round(mode === 'left' ? 100 - v : v) + '%';
  }
  function windowLabel(id) {
    if (id === 'week') return str().week;
    if (id === 'week_opus') return str().week + ' Opus';
    if (id === 'week_sonnet') return str().week + ' Sonnet';
    return id;
  }
  /** "Updated just now" / "Updated 5 min ago". */
  function fmtUpdated(updated, now) {
    const t = str();
    if (typeof updated !== 'number') return t.unavailable;
    const s = Math.max(0, now - updated);
    if (s < 90) return t.updatedNow;
    const unit = s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
    return `${t.updatedAgo} ${unit} ago`;
  }
  /** green / amber / red class for a used percent. */
  const level = (p) => (p >= 90 ? 'high' : p >= 70 ? 'warn' : 'ok');
  /** The text of one agent in the bar: "0% 4h 59m \u00b7 6% 3d 3h", or the note when nothing is known. */
  function barText(agent, now, mode) {
    const t = str();
    const w = (agent.windows || []).filter((x) => typeof x.used_percent === 'number');
    if (!w.length) return agent.live ? t.afterRun(NICE[agent.name] || agent.label) : t.unavailable;
    return w.map((x) => `${fmtPercent(x.used_percent, mode)} ${fmtReset(x.resets_at, now)}`.trim()).join(' \u00b7 ');
  }
  /** The line under an agent name in the popover: "Resets in 4h 59m" for the soonest window. */
  function resetLine(agent, now) {
    const t = str();
    const next = (agent.windows || []).map((x) => x.resets_at).filter((x) => typeof x === 'number').sort((a, b) => a - b)[0];
    return typeof next === 'number' ? `${t.resetsIn} ${fmtReset(next, now)}` : (agent.live ? t.afterRun(NICE[agent.name] || agent.label) : t.unavailable);
  }
  /** "Codex \u00b7 Plus". */
  const title = (agent) => (NICE[agent.name] || agent.label) + (agent.plan ? ' \u00b7 ' + agent.plan.charAt(0).toUpperCase() + agent.plan.slice(1) : '');
  /** Per-account history: tokens per day -> bar heights 0..100 (relative to the busiest day of that account). */
  function history(days) {
    const v = (days || []).map((d) => (Number(d.in) || 0) + (Number(d.out) || 0));
    const max = Math.max(1, ...v);
    return v.map((x) => (x ? Math.max(6, Math.round((x / max) * 100)) : 0));
  }

  return { STR, NICE, BADGE, str, fmtReset, fmtPercent, windowLabel, fmtUpdated, level, barText, resetLine, title, history };
}));
