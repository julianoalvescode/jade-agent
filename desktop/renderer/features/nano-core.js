/* Jade Desktop: Nano bots, pure part. Shapes what the engine returns (nano_state, nano_task events) for the page: element icons, status
   labels, durations, usage text, task order and filters, and the merge of a live event into the list. No DOM: tested in Node. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeNano = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // One small 16x16 line shape per element (stroke only, currentColor). Tone = the theme variable that colors it.
  const ELEMENTS = {
    spark: { name: 'Spark', tone: 'warning', d: 'M8 1.5l1.6 4.9 4.9 1.6-4.9 1.6L8 14.5l-1.6-4.9L1.5 8l4.9-1.6z' },
    flame: { name: 'Flame', tone: 'danger', d: 'M8 14.5c-2.8 0-4.5-1.9-4.5-4.2 0-2.2 1.6-3.3 2.4-5 .5 1 .9 1.4 1.6 1.7C7.5 5 8.3 3.3 9.5 1.5c2 2.2 3 4.3 3 8.6 0 2.5-1.7 4.4-4.5 4.4z' },
    wave: { name: 'Wave', tone: 'info', d: 'M1.5 6c2-2 3.5-2 5 0s3.5 2 5 0 2-1.5 3-1M1.5 11c2-2 3.5-2 5 0s3.5 2 5 0 2-1.5 3-1' },
    leaf: { name: 'Leaf', tone: 'success', d: 'M3 13C3 7 6.500 3 13 3c0 6.500-4 10-9 10zM3 13l5-5' },
    stone: { name: 'Stone', tone: 'muted', d: 'M3 11.5l1.5-6 4-2.5 4 2.5 1 6-4.500 2z' },
    wind: { name: 'Wind', tone: 'link', d: 'M2 6h7.500a2 2 0 1 0-2-2M2 9.500h10a2 2 0 1 1-2 2M2 13h4' },
    bolt: { name: 'Bolt', tone: 'warning', d: 'M9 1.500L3.500 9H8l-1 5.500L12.500 7H8z' },
    moon: { name: 'Moon', tone: 'link', d: 'M12.500 10.500A5.500 5.500 0 0 1 5.500 3.500a5.500 5.500 0 1 0 7 7z' },
  };
  const elementOf = (name) => ELEMENTS[name] || ELEMENTS.spark;

  const STATUS = { queued: 'Queued', running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
  const TONE = { queued: 'muted', running: 'info', done: 'success', failed: 'danger', cancelled: 'warning' };
  const statusLabel = (s) => STATUS[s] || 'Unknown';
  const statusTone = (s) => TONE[s] || 'muted';
  const isActive = (t) => t.status === 'queued' || t.status === 'running';
  const isFinished = (t) => !isActive(t);
  const canCancel = isActive;
  const canRetry = isFinished;

  /** "12s", "3m 05s": time from start (or creation) to the end (or now), in seconds since the epoch. */
  function duration(t, now) {
    const start = t.started || (t.status === 'queued' ? 0 : t.created);
    if (!start) return '';
    const end = t.finished || (isActive(t) ? now : start);
    const s = Math.max(0, Math.round(end - start));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  }

  const num = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n)));
  /** "1.2k in / 340 out tokens (estimate)", "0.35 credits", or '' when the AI reported nothing. */
  function usageText(t) {
    const u = t.usage || {};
    const bits = [];
    if (u.in_tokens || u.out_tokens) bits.push(`${num(u.in_tokens || 0)} in / ${num(u.out_tokens || 0)} out tokens${t.estimated ? ' (estimate)' : ''}`);
    if (u.credits) bits.push(`${u.credits} credits`);
    if (u.cost_usd) bits.push(`$${Number(u.cost_usd).toFixed(2)}`);
    return bits.join(' \u00b7 ');
  }

  /** Active tasks first (running before queued, oldest first), then the finished ones, newest first. */
  function order(tasks) {
    const rank = { running: 0, queued: 1 };
    const act = tasks.filter(isActive).sort((a, b) => rank[a.status] - rank[b.status] || a.created - b.created);
    const fin = tasks.filter(isFinished).sort((a, b) => (b.finished || b.created) - (a.finished || a.created));
    return [...act, ...fin];
  }

  const FILTERS = ['all', 'active', 'done', 'failed'];
  function filter(tasks, f, bot) {
    return tasks.filter((t) => (!bot || t.bot_id === bot) && (f === 'all' || (f === 'active' && isActive(t)) || (f === 'done' && t.status === 'done') || (f === 'failed' && (t.status === 'failed' || t.status === 'cancelled'))));
  }
  function counts(tasks) {
    const c = { all: tasks.length, active: 0, done: 0, failed: 0 };
    tasks.forEach((t) => { if (isActive(t)) c.active += 1; else if (t.status === 'done') c.done += 1; else c.failed += 1; });
    return c;
  }

  /** A task event from the engine replaces the task with the same id, or is added. Anything that is not a task is ignored. */
  function merge(tasks, ev) {
    const t = ev && ev.event === 'nano_task' ? ev.task : null;
    if (!t || typeof t.id !== 'string' || !STATUS[t.status]) return tasks;
    return tasks.some((x) => x.id === t.id) ? tasks.map((x) => (x.id === t.id ? t : x)) : [t, ...tasks];
  }

  /** What the AI row of a bot says: "Claude Code \u00b7 claude-sonnet-4-5" or "Default AI". */
  function aiText(bot, backends) {
    if (!bot.backend) return 'Default AI' + (bot.model ? ' \u00b7 ' + bot.model : '');
    const b = (backends || []).find((x) => x.name === bot.backend);
    return (b ? b.label : bot.backend) + (bot.model ? ' \u00b7 ' + bot.model : '') + (bot.account ? ' \u00b7 ' + bot.account : '');
  }

  /** The prompt that a ticket becomes: its reference first, then the details the user pasted. */
  function ticketPrompt(ref, details) {
    return [ref ? `Ticket ${ref}` : '', details || ''].filter(Boolean).join('\n\n').trim();
  }

  return { ELEMENTS, elementOf, statusLabel, statusTone, isActive, canCancel, canRetry, duration, usageText, order, filter, counts, merge, aiText, ticketPrompt, FILTERS };
}));
