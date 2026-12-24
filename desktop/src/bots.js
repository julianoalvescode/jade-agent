'use strict';
// Jade Bots (main process): rules that take a task from chat (the Telegram gateway: `/task ...`), email (IMAP poll, allow-listed
// senders, subject prefix) or a schedule, make a workspace (worktree + branch) and a chat for it, run it, and reply with the result.
// Safety, in this order: the sender is allow-listed; a rate limit per rule; plan mode (read access) unless the rule says edit;
// yolo does not exist here; approvals nobody can answer are refused; one task at a time; every run is logged on the Bots page.
const { createStore } = require('./lib/botsstore');
const bv = require('./lib/botsvalidate');
const { isDue, nextRun } = require('./lib/schedules');
const { redact } = require('./lib/redact');

const TICK_MS = 30000;
const RUN_TIMEOUT_MS = 30 * 60000;
const HOUR = 3600000;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'task';
const stamp = (t) => { const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const firstUrl = (o) => { for (const v of Object.values(o || {})) if (typeof v === 'string' && /^https:\/\/\S+$/.test(v)) return v; return ''; };

/**
 * deps: { handle, send, readSettings, writeSettings, crypto, call(type, payload, ms), makeEngine(), deliverTelegram(title, text), folderExists(p),
 *         now?, timers?: boolean, runTimeoutMs? }
 */
function register(deps) {
  const now = deps.now || Date.now;
  const store = createStore({ read: deps.readSettings, write: deps.writeSettings, crypto: deps.crypto });
  const live = { running: new Set(), queued: [], pollAt: 0, pollError: '', lastPoll: 0 };
  let chain = Promise.resolve();
  let runSeq = 0;
  let pollTimer = null;
  let tickTimer = null;

  const changed = () => deps.send('jade:event', { event: 'bots_update', bots: snapshot() });
  const snapshot = () => ({ ...store.view(), live: { running: [...live.running], queued: live.queued.map((q) => q.runId), pollError: live.pollError, lastPoll: live.lastPoll } });

  const startedLastHour = (ruleId) => store.runs().filter((r) => r.ruleId === ruleId && r.at > now() - HOUR).length;

  // -- one task: workspace + chat + reply ------------------------------------------------------------------
  async function execute(task) {
    const { rule } = task;
    const runId = task.runId;
    store.patchRun(runId, { status: 'running' });
    changed();
    let status = 'done'; let detail = ''; let answer = ''; let ws = null; let pr = '';
    let engine = null;
    try {
      if (!bv.ACCESS.includes(rule.access)) throw new Error('This rule has an access mode a bot may not use.'); // belt and braces: no yolo, ever
      if (!deps.folderExists(rule.root)) throw new Error('The project folder of this rule no longer exists.');
      engine = deps.makeEngine();
      await engine.start();
      const created = await engine.request('workspace_create', { root: rule.root, name: `bot-${slug(rule.name)}-${stamp(task.at)}` }, 120000);
      ws = created.workspace;
      let denied = 0;
      const finished = new Promise((resolve) => {
        engine.on('event', (ev) => {
          if (ev.event === 'approval_request') { denied += 1; engine.request('approve', { approval_id: ev.approval_id, answer: 'n' }, 10000).catch(() => {}); }
          else if (ev.event === 'done') resolve(ev);
        });
        engine.on('exit', () => resolve({ status: 'error', detail: 'the engine stopped' }));
      });
      await engine.request('start_session', { root: ws.path, backend: rule.backend || undefined, access: rule.access, memory: true, title: `Bot: ${rule.name}`, tags: ['bot', task.source] }, 120000);
      const prompt = `This task came from ${task.source}${task.from ? ` (${task.from})` : ''}. Work only inside this workspace.\n\n${task.text}`;
      await engine.request('send', { text: prompt.slice(0, 20000) }, 30000);
      let timer;
      const result = await Promise.race([finished, new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'error', detail: 'timed out' }), deps.runTimeoutMs || RUN_TIMEOUT_MS); })]);
      clearTimeout(timer);
      if (result.detail === 'timed out') engine.request('cancel', {}, 5000).catch(() => {});
      status = result.status === 'done' ? 'done' : 'error';
      detail = String(result.detail || '').slice(0, 300);
      answer = String(result.text || '');
      if (denied) detail = [detail, `${denied} approval${denied === 1 ? '' : 's'} refused (nobody was watching)`].filter(Boolean).join('; ');
      if (status === 'done' && rule.openPr && rule.access === 'edit' && ws && ws.changed !== 0) {
        try { pr = firstUrl(await deps.call('workspace_pr', { id: ws.id, title: `${rule.name}: ${String(task.text).split('\n')[0].slice(0, 100)}`, body: 'Opened by a Jade bot. Review before merging.', draft: true }, 180000)); }
        catch (e) { detail = [detail, `PR not opened: ${redact(String(e.message || e)).slice(0, 120)}`].filter(Boolean).join('; '); }
      }
    } catch (e) {
      status = 'error';
      detail = redact(String((e && e.message) || e)).slice(0, 300);
    } finally {
      if (engine && engine.proc) { try { await engine.request('shutdown', {}, 8000); } catch { /* the process ends below */ } setTimeout(() => { try { engine.proc && engine.proc.kill(); } catch { /* gone */ } }, 3000).unref(); }
    }
    const reply = composeReply(task, status, answer, detail, ws, pr);
    let replied = '';
    try { replied = await sendReply(task, reply); } catch (e) { replied = 'reply failed: ' + redact(String(e.message || e)).slice(0, 120); }
    store.patchRun(runId, { status, detail: [detail, replied].filter(Boolean).join('; '), endedAt: now(), workspace: ws ? { id: ws.id, name: ws.name, branch: ws.branch } : null, pr, answer: redact(answer).slice(0, 2000) });
    deps.send('jade:event', { event: 'bot_run', ruleName: rule.name, status, title: status === 'done' ? `Bot finished: ${rule.name}` : `Bot did not finish: ${rule.name}`, body: detail || (task.text || '').slice(0, 100) });
    changed();
  }

  function composeReply(task, status, answer, detail, ws, pr) {
    const lines = [status === 'done' ? (answer || 'The task finished with no text answer.') : `The task did not finish: ${detail || status}`];
    if (ws) lines.push('', `Workspace: ${ws.name} (branch ${ws.branch})`);
    if (pr) lines.push(`Pull request: ${pr}`);
    if (status === 'done' && task.access === 'read') lines.push('', 'Plan mode: Jade read the project and changed nothing.');
    return redact(lines.join('\n')).slice(0, 8000);
  }

  async function sendReply(task, text) {
    if (task.source === 'email' && task.rule.reply !== false) {
      const cfg = store.mailConfig();
      if (!cfg.smtp || !cfg.smtp.password) return 'no SMTP account: reply not sent';
      await deps.call('bots_reply', { smtp: cfg.smtp, to: task.from, subject: `Re: ${task.subject || task.rule.name}`.slice(0, 200), body: text, in_reply_to: task.messageId || '' }, 60000);
      return 'replied by email';
    }
    if (task.source === 'telegram') {
      const r = await deps.deliverTelegram(`Bot: ${task.rule.name}`, text);
      return r && r.ok ? 'replied on Telegram' : `Telegram reply failed: ${(r && r.error) || 'unknown'}`;
    }
    return '';
  }

  // -- accepting work -------------------------------------------------------------------------------------------
  /** Returns { ok, reason?, runId? }. Rate limit first, then the queue. */
  function submit(rule, task) {
    if (!rule.enabled) return { ok: false, reason: 'the rule is off' };
    if (startedLastHour(rule.id) >= rule.perHour) return { ok: false, reason: `rate limit: ${rule.perHour} per hour for this rule` };
    const at = now();
    runSeq += 1;
    const runId = `${rule.id}-${at.toString(36)}${runSeq.toString(36)}`;
    const full = { ...task, rule, runId, at, access: rule.access };
    store.addRun({ id: runId, ruleId: rule.id, ruleName: rule.name, source: task.source, from: task.from || '', subject: String(task.subject || task.text || '').split('\n')[0].slice(0, 120), at, status: 'queued', detail: '', access: rule.access });
    live.queued.push(full);
    changed();
    chain = chain.then(async () => {
      live.queued.splice(live.queued.indexOf(full), 1);
      live.running.add(runId);
      try { await execute(full); } finally { live.running.delete(runId); changed(); }
    }).catch(() => {});
    return { ok: true, runId };
  }

  async function pollMail() {
    const rules = store.rules().filter((r) => r.enabled && r.source === 'email');
    const cfg = store.mailConfig();
    if (!rules.length || !cfg.imap || !cfg.imap.password) return { skipped: true };
    live.lastPoll = now();
    try {
      const r = await deps.call('bots_poll', { imap: cfg.imap, rules: rules.map((x) => ({ id: x.id, allow: x.allow, prefix: x.prefix })) }, 90000);
      live.pollError = '';
      const done = [];
      for (const m of r.mails || []) {
        const key = m.messageId || `uid:${m.uid}`;
        const entry = { key, at: now(), from: m.from, subject: m.subject, status: m.status, reason: m.reason || '' };
        if (m.status !== 'accepted') { store.noteInbox(entry); continue; }
        if (store.hasSeen(key)) { done.push(m.uid); continue; }
        const rule = rules.find((x) => x.id === m.rule);
        const res = rule ? submit(rule, { source: 'email', from: m.from, subject: m.subject, text: m.body || '', messageId: m.messageId }) : { ok: false, reason: 'the rule is gone' };
        if (res.ok) { store.markSeen(key); done.push(m.uid); store.noteInbox({ ...entry, status: 'accepted', reason: '', runId: res.runId }); }
        else store.noteInbox({ ...entry, status: 'waiting', reason: res.reason }); // stays unread: tried again at the next poll
      }
      if (done.length) await deps.call('bots_mark_seen', { imap: cfg.imap, uids: done }, 60000);
    } catch (e) { live.pollError = redact(String((e && e.message) || e)).slice(0, 200); }
    changed();
    return { ok: !live.pollError };
  }

  /** Telegram: the gateway reports `/task ...` from a paired user. */
  function onGatewayEvent(ev) {
    if (!ev || ev.event !== 'gateway_task') return;
    const rule = store.rules().find((r) => r.enabled && r.source === 'telegram' && (!r.allow.length || r.allow.includes(ev.user_id)));
    const text = String(ev.text || '').slice(0, 4000);
    if (!rule) { store.noteInbox({ key: '', at: now(), from: String(ev.name || ev.user_id), subject: text.slice(0, 80), status: 'ignored', reason: 'no Telegram rule accepts this user' }); changed(); return; }
    const r = submit(rule, { source: 'telegram', from: String(ev.name || ev.user_id), subject: text.slice(0, 80), text });
    store.noteInbox({ key: '', at: now(), from: String(ev.name || ev.user_id), subject: text.slice(0, 80), status: r.ok ? 'accepted' : 'waiting', reason: r.reason || '', runId: r.runId });
    if (!r.ok) deps.deliverTelegram(`Bot: ${rule.name}`, `Not started: ${r.reason}.`).catch(() => {});
    changed();
  }

  function tick() {
    for (const r of store.rules()) {
      if (r.source !== 'schedule' || !r.enabled) continue;
      const s = { ...r.schedule, enabled: true, createdAt: r.createdAt, lastRun: { at: Math.max(...store.runs().filter((x) => x.ruleId === r.id).map((x) => x.at), 0) } };
      if (isDue(s, new Date(now()))) submit(r, { source: 'schedule', from: '', subject: r.name, text: r.prompt });
    }
  }

  const rulePublic = (id) => store.rules().find((r) => r.id === id);
  deps.handle('jade:botsState', async () => snapshot());
  deps.handle('jade:botsRuleSave', async (p) => {
    const clean = bv.rule(p);
    if (!deps.folderExists(clean.root)) throw new Error('That project folder does not exist.');
    const id = p && p.id !== undefined ? bv.ruleId(p) : null;
    if (!id && store.rules().length >= bv.MAX_RULES) throw new Error('Too many rules.');
    store.saveRule(clean, id);
    changed();
    return snapshot();
  });
  deps.handle('jade:botsRuleDelete', async (p) => { store.removeRule(bv.ruleId(p)); changed(); return snapshot(); });
  deps.handle('jade:botsRuleToggle', async (p) => {
    const id = bv.ruleId(p);
    const r = rulePublic(id);
    if (!r) throw new Error('That rule no longer exists.');
    store.saveRule({ enabled: typeof p.enabled === 'boolean' ? p.enabled : !r.enabled }, id);
    changed();
    return snapshot();
  });
  deps.handle('jade:botsMailSave', async (p) => { store.saveMail(bv.mail(p)); changed(); return snapshot(); });
  deps.handle('jade:botsMailCheck', async (p) => {
    const { kind } = bv.mailCheck(p);
    const cfg = store.mailConfig();
    if (!cfg[kind] || !cfg[kind].password) throw new Error('Save the account and its password first.');
    return deps.call('bots_check', { kind, [kind]: cfg[kind] }, 60000);
  });
  deps.handle('jade:botsPollNow', async () => { await pollMail(); return snapshot(); });
  deps.handle('jade:botsRunNow', async (p) => {
    const r = rulePublic(bv.ruleId(p));
    if (!r || r.source !== 'schedule') throw new Error('Only a schedule rule can be run by hand.');
    const res = submit(r, { source: 'schedule', from: '', subject: r.name, text: r.prompt });
    if (!res.ok) throw new Error(res.reason);
    return snapshot();
  });

  function start() {
    if (deps.timers === false) return;
    tickTimer = setInterval(tick, TICK_MS); if (tickTimer.unref) tickTimer.unref();
    const every = () => Math.max(2, store.mailConfig().pollMinutes) * 60000;
    const loop = () => { pollTimer = setTimeout(async () => { await pollMail(); loop(); }, every()); if (pollTimer.unref) pollTimer.unref(); };
    loop();
  }
  function stop() { clearInterval(tickTimer); clearTimeout(pollTimer); }

  return { store, submit, pollMail, onGatewayEvent, tick, start, stop, snapshot, idle: () => chain, nextRun };
}

module.exports = { register };
