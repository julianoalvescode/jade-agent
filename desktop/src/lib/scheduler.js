'use strict';
// Runs scheduled tasks while the app is open. Each run uses its OWN headless engine process (the same engine the app uses),
// never the chat's. No Electron imports: the main process passes storage, the engine factory and the notifier in.
const { isDue, nextRun } = require('./schedules');

const TICK_MS = 30000;
const RUN_TIMEOUT_MS = 30 * 60000;
const STOP_WAIT_MS = 30000;

/**
 * deps: read() -> schedules[], write(schedules[]), makeEngine() -> Engine, notify({ title, body, status, id }), changed(publicSchedule),
 *       now() -> Date (tests), exists(folder) -> boolean
 */
function createScheduler(deps) {
  const now = deps.now || (() => new Date());
  const running = new Set();
  const queued = [];
  let chain = Promise.resolve();
  let timer = null;

  const all = () => deps.read();
  const find = (id) => all().find((s) => s.id === id);
  function patch(id, fn) {
    const list = all();
    const s = list.find((x) => x.id === id);
    if (!s) return null;
    fn(s);
    deps.write(list);
    return s;
  }
  const view = (s) => {
    const n = nextRun(s, now());
    return { ...s, running: running.has(s.id) || queued.includes(s.id), nextRun: n === null ? null : n };
  };
  const emit = (id) => { const s = find(id); if (s && deps.changed) deps.changed(view(s)); };

  async function execute(s) {
    const t0 = now().getTime();
    patch(s.id, (x) => { x.lastRun = { at: t0, status: 'running', detail: '' }; });
    emit(s.id);
    let status = 'done';
    let detail = '';
    let answer = '';
    let engine = null;
    try {
      if (!deps.exists(s.root)) throw new Error('The project folder no longer exists.');
      engine = deps.makeEngine();
      await engine.start();
      let denied = 0;
      const finished = new Promise((resolve) => {
        engine.on('event', (ev) => {
          if (ev.event === 'approval_request') {
            // nobody is watching: every approval is refused, so an unattended run can only do what its mode allows without asking
            denied += 1;
            engine.request('approve', { approval_id: ev.approval_id, answer: 'n' }, 10000).catch(() => {});
          } else if (ev.event === 'done') resolve(ev);
        });
        engine.on('exit', () => resolve({ status: 'error', detail: 'the engine stopped' }));
      });
      await engine.request('start_session', { root: s.root, backend: s.backend, access: s.access, memory: true, title: `Scheduled: ${s.title}`, tags: ['scheduled'] }, 120000);
      await engine.request('send', { text: s.prompt }, 30000);
      let timeout;
      const result = await Promise.race([finished, new Promise((resolve) => { timeout = setTimeout(() => resolve({ status: 'error', detail: 'timed out after 30 minutes' }), deps.runTimeoutMs || RUN_TIMEOUT_MS); })]);
      clearTimeout(timeout);
      if (result.detail === 'timed out after 30 minutes') engine.request('cancel', {}, 5000).catch(() => {});
      status = result.status === 'done' ? 'done' : (result.status === 'interrupted' ? 'interrupted' : 'error');
      detail = String(result.detail || '').slice(0, 300);
      answer = String(result.text || '');
      if (denied) detail = [detail, `${denied} approval${denied === 1 ? '' : 's'} refused (nobody was watching)`].filter(Boolean).join('; ');
    } catch (e) {
      status = 'error';
      detail = String((e && e.message) || e).slice(0, 300);
    } finally {
      await stopEngine(engine);
    }
    patch(s.id, (x) => { x.lastRun = { at: t0, endedAt: now().getTime(), status, detail }; });
    emit(s.id);
    if (deps.notify) deps.notify({ id: s.id, status, deliver: s.deliver || 'desktop', text: answer, title: status === 'done' ? `Scheduled: ${s.title}` : `Scheduled run did not finish: ${s.title}`, body: detail || (status === 'done' ? 'The run finished. Its transcript is in your sessions.' : status) });
  }

  // Closing the session is what saves the transcript, so wait for the process to exit instead of killing it after a moment.
  async function stopEngine(engine) {
    if (!engine || !engine.proc) return;
    const exited = new Promise((resolve) => engine.once('exit', resolve));
    try { await engine.request('shutdown', {}, 8000); } catch { /* the wait below ends it */ }
    const gave = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), deps.stopWaitMs || STOP_WAIT_MS))]);
    if (!gave && engine.proc) { try { engine.proc.kill(); } catch { /* gone */ } }
  }

  function enqueue(id) {
    if (running.has(id) || queued.includes(id)) return false;
    queued.push(id);
    emit(id);
    chain = chain.then(async () => {
      queued.splice(queued.indexOf(id), 1);
      const s = find(id);
      if (!s) return;
      running.add(id);
      try { await execute(s); } finally { running.delete(id); emit(id); }
    }).catch(() => {});
    return true;
  }

  function tick() {
    const d = now();
    all().forEach((s) => { if (isDue(s, d)) enqueue(s.id); });
  }

  return {
    /** Start-up: a run that was cut off by closing the app is marked stopped; one catch-up run per due schedule. */
    start() {
      const list = all();
      let dirty = false;
      list.forEach((s) => { if (s.lastRun && s.lastRun.status === 'running') { s.lastRun.status = 'interrupted'; s.lastRun.detail = 'the app was closed during the run'; dirty = true; } });
      if (dirty) deps.write(list);
      tick();
      timer = setInterval(tick, deps.tickMs || TICK_MS);
      if (timer.unref) timer.unref();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
    tick,
    runNow: (id) => { if (!find(id)) throw new Error('That schedule no longer exists.'); return enqueue(id); },
    list: () => all().map(view),
    view,
    idle: () => chain,
    isRunning: (id) => running.has(id),
  };
}

module.exports = { createScheduler, TICK_MS };
