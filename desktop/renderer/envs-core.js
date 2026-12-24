/* Jade Desktop: Environments, the pure part (no DOM, no IPC). State labels, number formatting, log filtering, the form <-> env.json
   conversion used by the Settings tab, and the text of the rail badge and the composer chip. Tested with node:test. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.jadeEnvsCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STATES = {
    running: { label: 'Running', tone: 'ok' }, starting: { label: 'Starting', tone: 'busy' }, paused: { label: 'Paused', tone: 'warn' },
    stopped: { label: 'Stopped', tone: 'idle' }, partial: { label: 'Partly running', tone: 'warn' }, unhealthy: { label: 'Unhealthy', tone: 'bad' },
    error: { label: 'Error', tone: 'bad' }, none: { label: 'Not created', tone: 'idle' }, unconfigured: { label: 'No environment', tone: 'idle' },
    missing: { label: 'Folder missing', tone: 'bad' },
  };
  const BUSY = { up: 'Starting', start: 'Starting', stop: 'Stopping', restart: 'Restarting', rebuild: 'Rebuilding', pause: 'Pausing', unpause: 'Resuming', remove: 'Removing' };

  /** {label, tone} for an environment state word; a running action (busy) wins. */
  function stateInfo(state, busy) {
    if (busy) return { label: BUSY[busy] || 'Working', tone: 'busy' };
    return STATES[state] || { label: 'Unknown', tone: 'idle' };
  }

  /** Which buttons make sense in a state: { up, stop, restart, rebuild, pause, resume, remove }. */
  function actionsFor(state, exists) {
    const live = ['running', 'starting', 'partial', 'unhealthy'].includes(state);
    return {
      up: !!exists && !live && state !== 'paused', stop: live || state === 'paused', restart: live, rebuild: !!exists,
      pause: live, resume: state === 'paused', remove: !!exists && state !== 'none' && state !== 'unconfigured',
    };
  }

  function fmtBytes(n) {
    n = Number(n);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1000 && i < u.length - 1) { n /= 1000; i += 1; }
    return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i];
  }
  const fmtPct = (n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(Number(n) >= 10 ? 0 : 1) + '%' : '-');

  const portText = (p) => `${p.bind && p.bind !== '0.0.0.0' && p.bind !== '::' ? p.bind + ':' : ''}${p.host}\u2192${p.container}${p.proto && p.proto !== 'tcp' ? '/' + p.proto : ''}`;
  const portUrl = (p) => `http://localhost:${p.host}`;
  /** TCP ports that may be a web page: [{service, host, container, url}], deduplicated. */
  function webPorts(containers) {
    const out = [];
    (containers || []).forEach((c) => (c.ports || []).forEach((p) => {
      if ((p.proto || 'tcp') === 'tcp' && !out.some((o) => o.host === p.host)) out.push({ service: c.service, host: p.host, container: p.container, url: portUrl(p) });
    }));
    return out;
  }

  // -- logs -------------------------------------------------------------------------------------
  const MAX_LOG = 2000;
  function appendLogs(buf, lines, max) {
    const cap = max || MAX_LOG;
    const next = buf.concat(lines || []);
    return next.length > cap ? next.slice(next.length - cap) : next;
  }
  /** Lines that match the search words (case-insensitive, all words), a service and a minimum level. */
  function filterLogs(lines, { query, service, level } = {}) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const rank = { info: 0, warn: 1, error: 2 };
    const min = rank[level] || 0;
    return (lines || []).filter((l) => (!service || l.service === service) && (rank[l.level] || 0) >= min && words.every((w) => (l.text + ' ' + l.service).toLowerCase().includes(w)));
  }
  const logText = (lines) => (lines || []).map((l) => `${l.service ? l.service + ' | ' : ''}${l.text}`).join('\n');

  // -- stats history ----------------------------------------------------------------------------
  /** hist: { [container]: { cpu: [...], mem: [...] } } keeping the last `max` samples. Returns a new object. */
  function pushStats(hist, rows, max) {
    const cap = max || 60;
    const out = { ...hist };
    (rows || []).forEach((r) => {
      const h = out[r.name] || { cpu: [], mem: [] };
      out[r.name] = { cpu: h.cpu.concat(r.cpu).slice(-cap), mem: h.mem.concat(r.mem_pct).slice(-cap) };
    });
    return out;
  }
  /** SVG polyline points (0..w, 0..h) for a series with a fixed or auto maximum. */
  function sparkPoints(series, w, h, ceil) {
    if (!series || series.length < 2) return '';
    const top = ceil || Math.max(1, ...series);
    return series.map((v, i) => `${((i / (series.length - 1)) * w).toFixed(1)},${(h - Math.min(1, v / top) * h).toFixed(1)}`).join(' ');
  }

  // -- the rail badge and the composer chip -----------------------------------------------------
  /** Small container state for a Projects rail row: null when the project has no environment. */
  function railBadge(row, busy) {
    if (!row || !row.exists || row.state === 'unconfigured' || row.state === 'missing') return null;
    const s = stateInfo(row.state, busy);
    const n = (row.containers || []).filter((c) => c.state === 'running').length;
    return { tone: s.tone, text: s.label, title: `Environment: ${s.label.toLowerCase()}${(row.containers || []).length ? ` (${n} of ${row.containers.length} containers running)` : ''}` };
  }
  /** Composer chip: { text, tone, title }. `agent` is "run Jade's commands inside the environment". */
  function chipInfo(row, agent, busy) {
    if (!row || !row.exists) return null;
    const s = stateInfo(row.state, busy);
    const live = row.state === 'running' || row.state === 'starting';
    let title = `Environment ${s.label.toLowerCase()}.`;
    if (agent) title += live ? ' Jade runs its commands inside it.' : ' Jade would run commands inside it, but it is not running, so they stay on this computer.';
    else title += ' Commands run on this computer. Change this in Environments > Settings.';
    return { text: 'env ' + (live ? (agent ? 'running \u00b7 in use' : 'running') : s.label.toLowerCase()), tone: s.tone, title };
  }
  /** One-line summary for the page header. */
  function summarize(rows) {
    const list = (rows || []).filter((r) => r.exists);
    const run = list.filter((r) => r.state === 'running' || r.state === 'starting').length;
    return list.length ? `${list.length} environment${list.length === 1 ? '' : 's'}, ${run} running` : 'No environments yet';
  }

  // -- the Settings form <-> env.json -----------------------------------------------------------
  const lines = (s) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

  /** The form model the Settings tab edits, from an env.json object (strings and booleans only). */
  function formFromEnv(env) {
    const e = env || {};
    return {
      mode: e.compose ? 'compose' : (e.dockerfile ? 'dockerfile' : 'image'),
      image: e.image || '', dockerfile: e.dockerfile || '', context: e.context || '', composeFile: (e.compose && e.compose.file) || '', agentService: e.agent_service || '',
      ports: (e.ports || []).join('\n'), env: Object.entries(e.env || {}).map(([k, v]) => `${k}=${v}`).join('\n'), secrets: (e.secrets || []).join('\n'),
      envFile: e.env_file || '', volumes: (e.volumes || []).map((v) => `${v.name || v.path}:${v.target}`).join('\n'),
      setup: (e.setup || []).join('\n'), start: e.start || '', cpus: e.limits && e.limits.cpus !== undefined ? String(e.limits.cpus) : '', memory: (e.limits && e.limits.memory) || '',
      health: e.healthcheck ? (e.healthcheck.test || []).slice(1).join(' ') : '', privileged: !!e.privileged, hostNetwork: !!e.host_network,
      services: (e.services || []).map((s) => ({ name: s.name, template: s.template || '', image: s.image || '', ports: (s.ports || []).join(', ') })),
      name: e.name || '',
    };
  }

  /** env.json from the form model. Only builds the object; the engine does the strict validation. */
  function envFromForm(f) {
    const out = { version: 1 };
    if (f.name) out.name = f.name.trim();
    if (f.mode === 'compose') {
      out.compose = { file: f.composeFile.trim() };
      if (f.agentService.trim()) out.agent_service = f.agentService.trim();
      const sec = lines(f.secrets);
      if (sec.length) out.secrets = sec;
      return out;
    }
    if (f.mode === 'dockerfile') { out.dockerfile = f.dockerfile.trim(); if (f.context.trim()) out.context = f.context.trim(); } else out.image = f.image.trim();
    const ports = lines(f.ports);
    if (ports.length) out.ports = ports;
    const env = {};
    lines(f.env).forEach((l) => { const i = l.indexOf('='); if (i > 0) env[l.slice(0, i).trim()] = l.slice(i + 1); else env[l] = ''; });
    if (Object.keys(env).length) out.env = env;
    const sec = lines(f.secrets);
    if (sec.length) out.secrets = sec;
    if (f.envFile.trim()) out.env_file = f.envFile.trim();
    const vols = lines(f.volumes).map((l) => {
      const i = l.lastIndexOf(':');
      const src = i > 0 ? l.slice(0, i) : l;
      const target = i > 0 ? l.slice(i + 1) : '';
      return /^\.{0,2}\//.test(src) || src.includes('/') ? { path: src, target } : { name: src, target };
    });
    if (vols.length) out.volumes = vols;
    const setup = lines(f.setup);
    if (setup.length) out.setup = setup;
    if (f.start.trim()) out.start = f.start.trim();
    const limits = {};
    if (f.cpus.trim() !== '') limits.cpus = Number(f.cpus);
    if (f.memory.trim()) limits.memory = f.memory.trim();
    if (Object.keys(limits).length) out.limits = limits;
    if (f.health.trim()) out.healthcheck = { test: ['CMD-SHELL', f.health.trim()], interval: '10s', timeout: '3s', retries: 5 };
    if (f.privileged) out.privileged = true;
    if (f.hostNetwork) out.host_network = true;
    const svcs = (f.services || []).filter((s) => s.name.trim()).map((s) => {
      const o = { name: s.name.trim() };
      if (s.template) o.template = s.template;
      if (s.image && s.image.trim()) o.image = s.image.trim();
      const p = String(s.ports || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (p.length) o.ports = p;
      return o;
    });
    if (svcs.length) out.services = svcs;
    return out;
  }

  /** "Add a service" from the catalog: a free name (db, db2, ...) and the template. Returns a new services list. */
  function addService(services, template) {
    const taken = new Set(['app', ...services.map((s) => s.name)]);
    let name = { postgres: 'db', mysql: 'mysql', mongo: 'mongo', redis: 'cache', rabbitmq: 'queue', localstack: 'localstack' }[template] || template;
    for (let i = 2; taken.has(name); i += 1) name = name.replace(/\d+$/, '') + i;
    return services.concat({ name, template, image: '', ports: '' });
  }

  /** `postgresql://app:<password>@localhost:5432/app` style text is built by the engine; this only reports which rows can be copied. */
  const copyable = (rows) => (rows || []).filter((r) => r.url);

  return { stateInfo, actionsFor, fmtBytes, fmtPct, portText, portUrl, webPorts, appendLogs, filterLogs, logText, pushStats, sparkPoints, railBadge, chipInfo, summarize,
    formFromEnv, envFromForm, addService, copyable, lines, MAX_LOG };
}));
