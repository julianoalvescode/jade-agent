/* Jade Desktop: pacing as plain data. The engine (cli/jade_cli/pacing.py) does the math and the wording of statuses; this file only turns what it
   returns into a bar model, a burn-down chart model and the labels of the popover. No DOM here, so it is tested without a window. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadePacing = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const LEVELS = { on_track: 'ok', ahead: 'warn', way_over: 'bad', unknown: 'none' };
  const RANK = { unknown: 0, on_track: 1, ahead: 2, way_over: 3 };

  const L = {
    en: { title: 'Pacing', bar: 'Pacing', open: 'Open pacing details', login: 'Login', today: 'Today', week: 'Week', five: '5h window', can: 'Can use today', ideal: 'Ideal pace', used: 'Used',
      projected: 'Projected', now: 'Today', cap: 'Reserve', runs: 'Runs out', chart: 'Burn-down: used percent of the weekly limit against the ideal pace', suggest: 'Suggestions',
      economy: 'Economy mode', economyHelp: 'When over pace: sub-agents run single, the cheap helper model is used, and Compare or parallel runs ask first.',
      plan: 'Your plan', planHelp: 'Jade needs your plan or a weekly budget to estimate the limit. It asks once.', planPick: 'Plan', tokens: 'Weekly budget (tokens)', percent: 'Used right now (%)', save: 'Save', later: 'Not now',
      settings: 'Settings', reserve: 'Reserve (%)', daily: 'Alert at (% of today)', quiet: 'Quiet hours', from: 'from', to: 'to', holidays: 'Skip pt-BR holidays', days: 'Working days',
      alerts: 'Alerts', desktop: 'Desktop notification', toast: 'In-app toast', away: 'Phone channels (Away mode)', five_alert: '5h window alert (%)', estimated: 'estimated',
      none: 'No limit data yet. Run the agent once, or tell Jade your plan.', weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], askHeavy: 'Run anyway?', yes: 'Run', no: 'Cancel', close: 'Close' },
    pt: { title: 'Ritmo', bar: 'Ritmo', open: 'Abrir detalhes do ritmo', login: 'Conta', today: 'Hoje', week: 'Semana', five: 'Janela de 5h', can: 'Pode usar hoje', ideal: 'Ritmo ideal', used: 'Usado',
      projected: 'Projeção', now: 'Hoje', cap: 'Reserva', runs: 'Acaba', chart: 'Burn-down: percentual usado do limite semanal contra o ritmo ideal', suggest: 'Sugestões',
      economy: 'Modo economia', economyHelp: 'Acima do ritmo: sub-agentes em modo único, modelo barato nos helpers e Compare ou execuções em paralelo pedem confirmação.',
      plan: 'Seu plano', planHelp: 'O Jade precisa do seu plano ou de um orçamento semanal para estimar o limite. Pergunta uma vez só.', planPick: 'Plano', tokens: 'Orçamento semanal (tokens)', percent: 'Usado agora (%)', save: 'Salvar', later: 'Agora não',
      settings: 'Ajustes', reserve: 'Reserva (%)', daily: 'Avisar em (% de hoje)', quiet: 'Horário silencioso', from: 'das', to: 'às', holidays: 'Pular feriados nacionais', days: 'Dias úteis',
      alerts: 'Alertas', desktop: 'Notificação do sistema', toast: 'Aviso no app', away: 'Canais do celular (modo Ausente)', five_alert: 'Alerta da janela de 5h (%)', estimated: 'estimado',
      none: 'Ainda sem dados de limite. Rode o agente uma vez ou informe seu plano.', weekdays: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'], askHeavy: 'Executar mesmo assim?', yes: 'Executar', no: 'Cancelar', close: 'Fechar' },
  };
  const PLANS = [['pro', 'Pro'], ['max5x', 'Max 5x'], ['max20x', 'Max 20x'], ['team', 'Team'], ['manual', '']];
  const planLabel = (id, lang) => (id === 'manual' ? (lang === 'pt' ? 'Orçamento manual' : 'Manual budget') : (PLANS.find((p) => p[0] === id) || [0, id])[1]);
  const labels = (lang) => L[lang === 'pt' ? 'pt' : 'en'];
  const langOf = (tag) => (/^pt/i.test(String(tag || '')) ? 'pt' : 'en');

  const key = (s) => s.backend + ':' + (s.account || '');
  const weeks = (sts) => (sts || []).filter((s) => s.window === 'week' && s.level !== 'unknown');

  /** The status the bar shows: the live session's login when it has one, else the one that is furthest over pace. */
  function primary(sts, backend, account) {
    const list = sts || [];
    const exact = list.filter((s) => s.backend === backend && (s.account || '') === (account || ''));
    const mine = exact.length ? exact : list.filter((s) => s.backend === backend);
    const pool = (mine.length ? mine : list).filter((s) => s.level !== 'unknown');
    const wk = pool.filter((s) => s.window === 'week');
    const best = (wk.length ? wk : pool).slice().sort((a, b) => RANK[b.level] - RANK[a.level] || b.used - a.used)[0];
    return best || list.find((s) => s.level === 'unknown') || null;
  }

  /** What the bottom bar draws: a colored dot, the engine's "today 18% of 20%" text and a tooltip. */
  function barModel(sts, backend, account, lang) {
    const t = labels(lang);
    const s = primary(sts, backend, account);
    if (!s) return { tone: 'none', text: t.none, title: t.none, hidden: true };
    if (s.level === 'unknown') return { tone: 'none', text: s.text ? s.text.line : t.none, title: t.none, hidden: false, needsPlan: !!s.needs_plan, key: key(s) };
    const tx = s.text || {};
    const text = s.window === '5h' ? tx.line : (tx.today || tx.line || '');
    return { tone: LEVELS[s.level], level: s.level, text, title: [tx.level, tx.can, tx.runout].filter(Boolean).join(' · '), hidden: false, key: key(s), needsPlan: false, estimated: !!s.estimated };
  }

  /** Burn-down chart geometry in a w x h box. x is time, y is percent (0 at the bottom, 100 at the top). */
  function chartModel(chart, w, h, pad) {
    const p = Object.assign({ l: 34, r: 12, t: 10, b: 22 }, pad || {});
    const iw = w - p.l - p.r;
    const ih = h - p.t - p.b;
    const span = Math.max(1, chart.end - chart.start);
    const x = (ts) => +(p.l + Math.min(1, Math.max(0, (ts - chart.start) / span)) * iw).toFixed(1);
    const y = (pct) => +(p.t + (1 - Math.min(100, Math.max(0, pct)) / 100) * ih).toFixed(1);
    const pts = (a) => (a || []).map((q) => x(q[0]) + ',' + y(q[1])).join(' ');
    const days = [];
    for (let t = chart.start, i = 0; t < chart.end && i < 9; t += 86400, i++) days.push({ x: x(t), ts: t });
    return {
      w, h, box: { x: p.l, y: p.t, w: iw, h: ih }, ideal: pts(chart.ideal), actual: pts(chart.actual), projected: pts(chart.projected),
      now: { x: x(chart.now), y: y((chart.actual[chart.actual.length - 1] || [0, 0])[1]) }, capY: y(chart.cap), topY: y(100), bottomY: y(0),
      runout: chart.projected && chart.projected.length > 1 && chart.projected[1][1] >= 99.9 ? { x: x(chart.projected[1][0]), y: y(100), ts: chart.projected[1][0] } : null,
      days, yTicks: [0, 50, 100].map((v) => ({ v, y: y(v) })),
    };
  }

  const toneClass = (tone) => 'pc-' + tone;
  const worstLevel = (sts) => (sts || []).reduce((a, s) => (RANK[s.level] > RANK[a] ? s.level : a), 'unknown');

  /** The patch the settings form sends. Numbers are clamped again by the engine (clean_settings). */
  function settingsPatch(f) {
    const days = (f.days || []).map(Number).filter((n) => n >= 0 && n <= 6);
    return {
      reserve: Number(f.reserve), work_days: days, holidays: !!f.holidays,
      alerts: { daily: String(f.daily || '').split(/[ ,;]+/).map(Number).filter((n) => n > 0 && n <= 300), five_hour: Number(f.five), quiet_from: f.from, quiet_to: f.to, desktop: !!f.desktop, toast: !!f.toast, away: !!f.away },
    };
  }

  return { LEVELS, RANK, PLANS, labels, langOf, planLabel, key, weeks, primary, barModel, chartModel, toneClass, worstLevel, settingsPatch };
}));
