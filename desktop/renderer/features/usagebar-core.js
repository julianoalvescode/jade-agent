/* Jade Desktop: pure helpers of the usage bar (percent, reset time, "updated" text, pt/en strings). No DOM; tested in test/usagebar.test.js. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeUsageBarCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STR = {
    pt: {
      used: 'Usado', left: 'Restante', usedLong: 'Usado', usageAll: 'Uso \u00b7 todos os agentes', refresh: 'Atualizar uso', settings: 'Gerenciar contas',
      resetsIn: 'Redefini\u00e7\u00e3o em', updatedNow: 'Atualizado agora mesmo', updatedAgo: 'Atualizado h\u00e1', unavailable: 'Uso indispon\u00edvel',
      afterRun: (n) => `Atualiza quando o ${n} \u00e9 executado`, afterRunNote: (n) => `O uso do ${n} s\u00f3 atualiza depois que ele roda uma tarefa.`,
      accounts: 'Contas', systemDefault: 'Padr\u00e3o do sistema', manage: 'Gerenciar contas...', details: 'Detalhes e hist\u00f3rico de uso', week: 'semana',
      plan: 'Plano', sort: 'Alternar entre usado e restante', notSupported: 'N\u00e3o suportado por este CLI',
      add: 'Adicionar conta', addName: 'Nome da conta', rename: 'Renomear', remove: 'Remover', makeDefault: 'Usar como padr\u00e3o', isDefault: 'Padr\u00e3o', check: 'Verificar login',
      confirmRemove: 'Remover esta conta e apagar a pasta de login criada pelo Jade?', yes: 'Sim, remover', cancel: 'Cancelar', save: 'Salvar',
      loginStarted: (c) => `Login iniciado com o comando do pr\u00f3prio CLI: ${c}. Conclua no navegador ou no terminal que abriu e use "Verificar login".`,
      loggedIn: 'Login ativo', notLoggedIn: 'Sem login ainda', close: 'Fechar', dialogTitle: (n) => `Contas \u00b7 ${n}`,
      history: 'Hist\u00f3rico por conta', tokens: 'tokens', noAccounts: 'Nenhuma conta adicionada. O CLI usa o login padr\u00e3o do sistema.',
      noTokens: 'O Jade nunca l\u00ea nem guarda tokens: a conta \u00e9 s\u00f3 uma pasta de configura\u00e7\u00e3o que o CLI usa.', thisChat: 'Usar neste chat',
    },
    en: {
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
    },
  };
  const NICE = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', kiro: 'Kiro' };
  const BADGE = { claude: 'Cl', codex: 'Cx', copilot: 'Cp', kiro: 'Ki' };

  const normLang = (l) => (/^pt/i.test(String(l || '')) ? 'pt' : 'en');
  const str = (lang) => STR[normLang(lang)];

  /** Seconds until a reset. "4h 59min" (compact, the bar), "4 h 59 min" (the popover), "3d 3h" from a day on, "59 min" under an hour. */
  function fmtReset(resetsAt, now, compact) {
    if (typeof resetsAt !== 'number' || !isFinite(resetsAt)) return '';
    const min = Math.ceil(Math.max(0, resetsAt - now) / 60);
    const d = Math.floor(min / 1440), hh = Math.floor((min % 1440) / 60), m = min % 60;
    if (d > 0) return `${d}d ${hh}h`;
    if (hh > 0) return compact ? `${hh}h ${m}min` : `${hh} h ${m} min`;
    return compact ? `${Math.max(1, m)}min` : `${Math.max(1, m)} min`;
  }
  /** 6.4 -> "6%". `mode` "left" shows what remains. */
  function fmtPercent(p, mode) {
    if (typeof p !== 'number' || !isFinite(p)) return '';
    const v = Math.max(0, Math.min(100, p));
    return Math.round(mode === 'left' ? 100 - v : v) + '%';
  }
  function windowLabel(id, lang) {
    if (id === 'week') return str(lang).week;
    if (id === 'week_opus') return str(lang).week + ' Opus';
    if (id === 'week_sonnet') return str(lang).week + ' Sonnet';
    return id;
  }
  /** "Atualizado agora mesmo" / "Atualizado h\u00e1 5 min". */
  function fmtUpdated(updated, now, lang) {
    const t = str(lang);
    if (typeof updated !== 'number') return t.unavailable;
    const s = Math.max(0, now - updated);
    if (s < 90) return t.updatedNow;
    const unit = s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
    return normLang(lang) === 'pt' ? `${t.updatedAgo} ${unit}` : `${t.updatedAgo} ${unit} ago`;
  }
  /** green / amber / red class for a used percent. */
  const level = (p) => (p >= 90 ? 'high' : p >= 70 ? 'warn' : 'ok');
  /** The text of one agent in the bar: "0% 4h 59min \u00b7 6% 3d 3h", or the note when nothing is known. */
  function barText(agent, now, lang, mode) {
    const t = str(lang);
    const w = (agent.windows || []).filter((x) => typeof x.used_percent === 'number');
    if (!w.length) return agent.live ? t.afterRun(NICE[agent.name] || agent.label) : t.unavailable;
    return w.map((x) => `${fmtPercent(x.used_percent, mode)} ${fmtReset(x.resets_at, now, true)}`.trim()).join(' \u00b7 ');
  }
  /** The line under an agent name in the popover: "Resets in 4 h 59 min" for the soonest window. */
  function resetLine(agent, now, lang) {
    const t = str(lang);
    const next = (agent.windows || []).map((x) => x.resets_at).filter((x) => typeof x === 'number').sort((a, b) => a - b)[0];
    return typeof next === 'number' ? `${t.resetsIn} ${fmtReset(next, now, false)}` : (agent.live ? t.afterRun(NICE[agent.name] || agent.label) : t.unavailable);
  }
  /** "Codex \u00b7 Plus". */
  const title = (agent) => (NICE[agent.name] || agent.label) + (agent.plan ? ' \u00b7 ' + agent.plan.charAt(0).toUpperCase() + agent.plan.slice(1) : '');
  /** Per-account history: tokens per day -> bar heights 0..100 (relative to the busiest day of that account). */
  function history(days) {
    const v = (days || []).map((d) => (Number(d.in) || 0) + (Number(d.out) || 0));
    const max = Math.max(1, ...v);
    return v.map((x) => (x ? Math.max(6, Math.round((x / max) * 100)) : 0));
  }

  return { STR, NICE, BADGE, normLang, str, fmtReset, fmtPercent, windowLabel, fmtUpdated, level, barText, resetLine, title, history };
}));
