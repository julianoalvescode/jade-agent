/* Jade Desktop: "Usage" page and the `jade app` actions.
   Usage: per AI the tokens and cost Jade measured (today, last 7 days, 14-day bars), plan limits where the CLI prints them ("not exposed by
   this CLI" otherwise), named accounts for CLIs that document a config-folder variable (switch per chat without logging out), the Custom CLI
   template, and what plan / auto / yolo really do for each CLI. The engine does the work (serve_agents.py); this file only draws.
   `jade app ...` actions arrive from the main process (src/anyagents.js) and run through the same functions as the buttons.
   Every node is built with textContent, never HTML. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const NICE = { claude: 'Claude Code', codex: 'Codex', kiro: 'Kiro', gemini: 'Gemini CLI', opencode: 'OpenCode', copilot: 'Copilot CLI', aider: 'Aider', goose: 'Goose', amp: 'Amp',
    qwen: 'Qwen Code', grok: 'Grok Build', custom: 'Custom CLI', api: 'API key' };
  const OUTPUTS = [['text', 'Plain text'], ['jsonl', 'JSON lines (one object per line)'], ['json', 'One JSON object']];
  const MODE_NAMES = { read: 'Plan', edit: 'Auto', yolo: 'YOLO' };

  const nice = (n) => NICE[n] || n;
  /** 12345 -> "12.3k", 2400000 -> "2.4M". */
  function fmtNum(n) {
    const x = Number(n) || 0;
    if (x >= 1e6) return (x / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (x >= 1e3) return (x / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(x));
  }
  const fmtCost = (c) => (Number(c) > 0 ? '$' + Number(c).toFixed(2) : '$0');
  /** "1.2k in / 300 out" with "est." when Jade estimated it. */
  function tokensText(b) {
    return `${fmtNum(b.in)} in / ${fmtNum(b.out)} out` + (b.estimated ? ' est.' : '');
  }
  /** What the Usage page says about a plan limit. resetsAt is epoch seconds as the CLI prints it. */
  function limitText(l, locale) {
    if (!l || l.exposed === false) return (l && l.text) || 'not exposed by this CLI';
    if (!l.status && !l.resetsAt) return l.text || 'none seen yet';
    const bits = [];
    if (l.rateLimitType) bits.push(String(l.rateLimitType).replace(/_/g, ' '));
    if (l.status) bits.push(String(l.status));
    if (typeof l.utilization === 'number') bits.push(Math.round(l.utilization * (l.utilization <= 1 ? 100 : 1)) + '% used');
    if (typeof l.resetsAt === 'number') bits.push('resets ' + new Date(l.resetsAt * 1000).toLocaleString(locale || undefined, { dateStyle: 'medium', timeStyle: 'short' }));
    return bits.join(' \u00b7 ');
  }
  /** Heights (0 to 100) of the day bars, relative to the busiest day. */
  function barPercents(days) {
    const vals = (days || []).map((d) => (Number(d.in) || 0) + (Number(d.out) || 0));
    const max = Math.max(1, ...vals);
    return vals.map((v) => (v ? Math.max(6, Math.round((v / max) * 100)) : 0));
  }
  const toLines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
  /** KEY=VALUE per line -> object. A line without "=" is a mistake worth showing, so it throws. */
  function envFromText(s) {
    const out = {};
    toLines(s).forEach((ln) => {
      const i = ln.indexOf('=');
      if (i < 1) throw new Error(`env line "${ln.slice(0, 30)}" must look like NAME=value`);
      out[ln.slice(0, i).trim()] = ln.slice(i + 1);
    });
    return out;
  }
  const envToText = (e) => Object.entries(e || {}).map(([k, v]) => `${k}=${v}`).join('\n');
  /** The Custom CLI form -> the spec the engine validates. */
  function specFromForm(f) {
    const spec = { command: String(f.command || '').trim(), args: toLines(f.args), output: f.output || 'text', cwd: String(f.cwd || '').trim(), env: envFromText(f.env), join: f.join || 'line' };
    if (spec.output !== 'text') { spec.field = String(f.field || '').trim(); const w = String(f.where || '').trim(); if (w) spec.where = w; }
    const acc = {};
    ['read', 'edit', 'yolo'].forEach((m) => { const l = toLines(f['acc_' + m]); if (l.length || (m === 'yolo' && f.yoloOn)) acc[m] = l; });
    if (Object.keys(acc).length) spec.access_args = acc;
    return spec;
  }
  /** The login command for a named account: the CLI's own login, pointed at the account folder. */
  const loginHint = (envName, dir, cmd, platform) => (platform === 'win32' ? `$env:${envName}="${dir}"; ${cmd}` : `${envName}="${dir}" ${cmd}`);

  const lib = { fmtNum, fmtCost, tokensText, limitText, barPercents, toLines, envFromText, envToText, specFromForm, loginHint, nice, NICE, OUTPUTS, MODE_NAMES };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); else if (hub.actions && hub.actions.toast) hub.actions.toast(t); };
    async function call(name, p) {
      const r = await api[name](p);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const btn = (text, fn, cls) => { const b = el('button', cls || 'btn btn-ghost', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };

    const S = { data: null, info: null, loading: false, err: '', demo: null, msg: '', customMsg: '' };
    const ui = {};

    async function load() {
      if (S.demo) { S.data = S.demo.data; S.info = S.demo.info; paint(); return; }
      S.loading = true; S.err = ''; paint();
      try {
        const [u, i] = await Promise.all([call('usage', {}), call('agentsInfo')]);
        S.data = u; S.info = i;
      } catch (e) { S.err = e.message; }
      S.loading = false; paint();
    }

    // -- drawing -------------------------------------------------------------------------------
    function usageTable() {
      const wrap = el('div', 'uag-scroll');
      const t = el('table', 'uag-table');
      t.setAttribute('aria-label', 'Usage per AI');
      const head = el('tr');
      ['AI', 'Today', 'Last 7 days', 'Last 14 days', 'Plan limit'].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; head.appendChild(th); });
      const thead = el('thead'); thead.appendChild(head); t.appendChild(thead);
      const body = el('tbody');
      const rows = (S.data && S.data.backends) || [];
      if (!rows.length) { const r = el('tr'); const c = el('td', 'uag-empty', 'Nothing measured yet. Every turn you run through a CLI or an API key is counted here.'); c.colSpan = 5; r.appendChild(c); body.appendChild(r); }
      rows.forEach((b) => {
        const r = el('tr');
        const name = el('th', 'uag-name', nice(b.name)); name.scope = 'row'; r.appendChild(name);
        const cell = (v) => { const c = el('td'); c.appendChild(el('span', 'uag-tok', tokensText(v))); c.appendChild(el('span', 'uag-cost', fmtCost(v.cost) + ' \u00b7 ' + v.turns + (v.turns === 1 ? ' turn' : ' turns'))); return c; };
        r.appendChild(cell(b.today)); r.appendChild(cell(b.week));
        const bars = el('td'); bars.appendChild(barsNode(b)); r.appendChild(bars);
        const lim = el('td'); const txt = limitText(b.limits);
        lim.appendChild(el('span', 'uag-limit' + (b.limits && b.limits.exposed === false ? ' none' : ''), txt));
        r.appendChild(lim);
        body.appendChild(r);
      });
      t.appendChild(body); wrap.appendChild(t);
      return wrap;
    }
    function barsNode(b) {
      const box = el('div', 'uag-bars');
      const pct = barPercents(b.days);
      box.setAttribute('role', 'img');
      box.setAttribute('aria-label', `${nice(b.name)}: tokens per day, last ${pct.length} days. ${fmtNum(b.total.in + b.total.out)} tokens in total.`);
      pct.forEach((p, i) => { const d = el('span', 'uag-bar'); d.style.height = p + '%'; d.title = `${b.days[i].date}: ${fmtNum(b.days[i].in + b.days[i].out)} tokens`; box.appendChild(d); });
      return box;
    }
    function accountsSection() {
      const sec = el('section', 'uag-sec'); sec.setAttribute('aria-labelledby', 'uag-h-acc');
      const h = el('h2', 'uag-h', 'Accounts'); h.id = 'uag-h-acc'; sec.appendChild(h);
      sec.appendChild(el('p', 'uag-note', 'Two logins of the same CLI, kept apart by a separate config folder. Jade only points the CLI at the folder (it never reads what is inside). Log in once per account with the command shown, then pick the account for new chats, or switch the chat you are in without logging out.'));
      const info = (S.info && S.info.backends || []).filter((b) => b.account_env);
      info.forEach((b) => {
        const box = el('div', 'uag-acc');
        const head = el('div', 'uag-acc-head');
        head.appendChild(el('strong', '', nice(b.name)));
        head.appendChild(el('code', 'uag-code', b.account_env));
        box.appendChild(head);
        const names = Object.keys(b.accounts || {}).sort();
        if (!names.length) box.appendChild(el('p', 'uag-note', 'No named account. The CLI uses its own default login.'));
        names.forEach((n) => {
          const row = el('div', 'uag-acc-row');
          const text = el('div', 'uag-acc-text');
          text.appendChild(el('span', 'uag-acc-name', n + (b.account === n ? '  (default for new chats)' : '')));
          text.appendChild(el('span', 'uag-acc-dir', b.accounts[n]));
          text.appendChild(el('code', 'uag-code', loginHint(b.account_env, b.accounts[n], b.login_cmd || b.name, platform())));
          row.appendChild(text);
          const acts = el('div', 'uag-acts');
          acts.appendChild(btn(b.account === n ? 'Not the default' : 'Use for new chats', () => act('accountDefault', { backend: b.name, name: b.account === n ? '' : n })));
          acts.appendChild(btn('Switch this chat', () => switchChat(n), 'btn btn-ghost'));
          acts.appendChild(btn('Remove', () => act('accountRemove', { backend: b.name, name: n })));
          row.appendChild(acts);
          box.appendChild(row);
        });
        const form = el('form', 'uag-form');
        const nm = input('Name', 'uag-acc-n-' + b.name, 'work'); const dir = input('Config folder (absolute path)', 'uag-acc-d-' + b.name, platform() === 'win32' ? 'C:\\Users\\you\\.jade-accounts\\work' : '/home/you/.jade-accounts/work');
        form.appendChild(nm.wrap); form.appendChild(dir.wrap);
        const add = el('button', 'btn btn-primary', 'Add account'); add.type = 'submit'; form.appendChild(add);
        form.addEventListener('submit', (e) => { e.preventDefault(); act('accountSave', { backend: b.name, name: nm.field.value.trim(), dir: dir.field.value.trim() }).then(() => { nm.field.value = ''; dir.field.value = ''; }); });
        box.appendChild(form);
        sec.appendChild(box);
      });
      return sec;
    }
    function input(label, id, ph, tag) {
      const wrap = el('div', 'uag-field');
      const l = el('label', 'uag-label', label); l.htmlFor = id;
      const f = el(tag || 'input', 'uag-input'); f.id = id; if (ph) f.placeholder = ph; if (!tag) f.autocomplete = 'off'; else f.rows = 3;
      wrap.appendChild(l); wrap.appendChild(f);
      return { wrap, field: f };
    }
    function customSection() {
      const sec = el('section', 'uag-sec'); sec.setAttribute('aria-labelledby', 'uag-h-cus');
      const h = el('h2', 'uag-h', 'Custom CLI'); h.id = 'uag-h-cus'; sec.appendChild(h);
      sec.appendChild(el('p', 'uag-note', 'Any other agent CLI that runs one task and prints the answer. Put {prompt} in an argument to pass the task there, or leave it out and the task is written to stdin. No shell is used. Jade cannot enforce plan mode on a CLI it does not know: add the flags for each mode below, or the same arguments run in every mode. Secrets stay in your shell environment, not here.'));
      const c = (S.info && S.info.custom) || {};
      const f = el('form', 'uag-form uag-custom');
      const F = {
        command: input('Command (a program name or path)', 'uag-c-command', 'my-agent'),
        args: input('Arguments, one per line', 'uag-c-args', '--print\n{prompt}', 'textarea'),
        cwd: input('Working folder (empty = the project)', 'uag-c-cwd', ''),
        env: input('Environment, NAME=value per line', 'uag-c-env', 'MY_MODE=headless', 'textarea'),
        field: input('Field path of the answer (JSON output)', 'uag-c-field', 'message.text'),
        where: input('Only objects where (optional)', 'uag-c-where', 'type=assistant'),
      };
      const out = el('select', 'uag-input'); out.id = 'uag-c-output';
      OUTPUTS.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; out.appendChild(o); });
      const outWrap = el('div', 'uag-field'); const ol = el('label', 'uag-label', 'Output'); ol.htmlFor = 'uag-c-output'; outWrap.appendChild(ol); outWrap.appendChild(out);
      const acc = {};
      const det = el('details', 'uag-det'); det.appendChild(el('summary', '', 'Extra arguments per permission mode'));
      ['read', 'edit', 'yolo'].forEach((m) => { acc[m] = input(`${MODE_NAMES[m]} mode adds`, 'uag-c-' + m, m === 'read' ? '--read-only' : '', 'textarea'); det.appendChild(acc[m].wrap); });
      det.appendChild(el('p', 'uag-note', 'YOLO stays off for this CLI until you add at least one argument here.'));
      F.command.field.value = c.command || ''; F.args.field.value = (c.args || []).join('\n'); F.cwd.field.value = c.cwd || ''; F.env.field.value = envToText(c.env);
      F.field.field.value = c.field || ''; F.where.field.value = c.where || ''; out.value = c.output || 'text';
      ['read', 'edit', 'yolo'].forEach((m) => { acc[m].field.value = ((c.access_args || {})[m] || []).join('\n'); });
      [F.command.wrap, F.args.wrap, outWrap, F.field.wrap, F.where.wrap, F.cwd.wrap, F.env.wrap, det].forEach((n) => f.appendChild(n));
      const form = () => ({ command: F.command.field.value, args: F.args.field.value, output: out.value, field: F.field.field.value, where: F.where.field.value, cwd: F.cwd.field.value,
        env: F.env.field.value, acc_read: acc.read.field.value, acc_edit: acc.edit.field.value, acc_yolo: acc.yolo.field.value });
      const bar = el('div', 'uag-acts');
      bar.appendChild(btn('Check command', async () => {
        try { const r = await call('customCliTest', { spec: specFromForm(form()) }); S.customMsg = r.found ? 'Found: ' + r.path : 'Not found on PATH. Give the full path.'; } catch (e) { S.customMsg = e.message; }
        ui.customMsg.textContent = S.customMsg;
      }));
      const save = el('button', 'btn btn-primary', 'Save Custom CLI'); save.type = 'submit'; bar.appendChild(save);
      bar.appendChild(btn('Remove', async () => { try { await call('customCliClear'); S.customMsg = 'Removed.'; } catch (e) { S.customMsg = e.message; } await load(); }));
      f.appendChild(bar);
      ui.customMsg = el('p', 'uag-note'); ui.customMsg.setAttribute('role', 'status'); ui.customMsg.textContent = S.customMsg; f.appendChild(ui.customMsg);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        try { await call('customCliSave', { spec: specFromForm(form()) }); S.customMsg = 'Saved. It shows in the AI list as Custom CLI.'; toast('Custom CLI saved.'); await load(); } catch (er) { S.customMsg = er.message; ui.customMsg.textContent = S.customMsg; }
      });
      sec.appendChild(f);
      return sec;
    }
    function modesSection() {
      const sec = el('section', 'uag-sec'); sec.setAttribute('aria-labelledby', 'uag-h-modes');
      const h = el('h2', 'uag-h', 'What the modes really do'); h.id = 'uag-h-modes'; sec.appendChild(h);
      sec.appendChild(el('p', 'uag-note', 'Plan, Auto and YOLO map to each CLI\u2019s own switches. Where a CLI has no equal switch, this says so.'));
      ((S.info && S.info.backends) || []).filter((b) => Object.keys(b.modes || {}).length).forEach((b) => {
        const d = el('details', 'uag-det'); d.appendChild(el('summary', '', nice(b.name)));
        ['read', 'edit', 'yolo'].forEach((m) => { if (b.modes[m]) { const p = el('p', 'uag-mode'); p.appendChild(el('strong', '', MODE_NAMES[m] + ': ')); p.appendChild(doc.createTextNode(b.modes[m])); d.appendChild(p); } });
        if (b.docs_url) { const a = btn('Official docs', () => call('openExternal', { url: b.docs_url }).catch((e) => toast(e.message)), 'btn btn-ghost btn-sm'); a.title = b.docs_url; d.appendChild(a); }
        sec.appendChild(d);
      });
      return sec;
    }
    const platform = () => (win.navigator && /Win/i.test(win.navigator.platform || '') ? 'win32' : 'posix');

    function paint() {
      if (!ui.body) return;
      ui.body.textContent = '';
      if (S.err) ui.body.appendChild(el('p', 'uag-err', S.err));
      const u = el('section', 'uag-sec'); u.setAttribute('aria-labelledby', 'uag-h-use');
      const h = el('h2', 'uag-h', 'Usage'); h.id = 'uag-h-use'; u.appendChild(h);
      u.appendChild(el('p', 'uag-note', 'Measured by Jade from the turns it ran' + (S.data && S.data.since ? ' since ' + S.data.since : '') + '. "est." means the CLI printed no token count and Jade counted characters / 4. Cost is the API-equivalent the CLI reports; Jade bills nothing. Plan limits are shown only where a CLI prints them.'));
      u.appendChild(S.loading && !S.data ? el('p', 'uag-note', 'Loading\u2026') : usageTable());
      ui.body.appendChild(u);
      if (hub.usageHistory && S.data) ui.body.appendChild(hub.usageHistory(S.data));
      ui.body.appendChild(accountsSection());
      ui.body.appendChild(customSection());
      ui.body.appendChild(modesSection());
      if (S.msg) { const m = el('p', 'uag-note', S.msg); m.setAttribute('role', 'status'); ui.body.appendChild(m); }
    }
    async function act(name, p) {
      try { if (!S.demo) await call(name, p); S.msg = ''; } catch (e) { S.msg = e.message; toast(e.message); }
      await load();
    }
    async function switchChat(n) {
      try { await call('setAccount', { account: n }); toast('This chat now uses the account "' + n + '". A new conversation starts.'); } catch (e) { toast(e.message); }
    }
    function renderPage() {
      const frame = hub.pageFrame && hub.pageFrame('Usage', 'Usage & accounts', 'What each AI used, where its plan limit stands when the CLI says so, and which login each chat uses.');
      if (!frame) return;
      frame.textContent = '';
      ui.body = el('div', 'uag-page'); frame.appendChild(ui.body);
      const bar = el('div', 'uag-acts'); bar.appendChild(btn('Refresh', () => load()));
      frame.insertBefore(bar, ui.body);
      load();
    }

    // -- `jade app ...` actions ---------------------------------------------------------------------
    async function runAction(m) {
      const A = hub.actions || {};
      const st = hub.getState ? hub.getState() : {};
      switch (m.action) {
        case 'status': return { root: st.root || '', backend: st.backend || '', access: st.access || '', session: !!st.session, busy: !!st.busy, page: hub.currentPage ? hub.currentPage() : '' };
        case 'open':
          if (st.busy) throw new Error('Jade is working. Stop it first.');
          if (!A.setRoot) throw new Error('This build cannot open folders from outside.');
          A.setRoot(m.folder); return { root: m.folder };
        case 'new_chat': return A.appNewChat ? A.appNewChat(m) : Promise.reject(new Error('This build cannot start chats from outside.'));
        case 'workspace_new': {
          if (typeof api.workspaceCreate !== 'function') throw new Error('Workspaces are not in this build.');
          if (!st.root) throw new Error('Open a folder first (jade app open <folder>).');
          const out = await call('workspaceCreate', { root: st.root, name: m.name });
          if (hub.workspaces && hub.workspaces.refresh) hub.workspaces.refresh();
          toast('Workspace ' + m.name + ' created.');
          return { name: m.name, branch: out && out.workspace ? out.workspace.branch : '' };
        }
        case 'preview':
          if (!hub.verify || !hub.verify.openInPreview) throw new Error('Preview is not available.');
          hub.verify.openInPreview(m.url); return { url: m.url };
        default: throw new Error('unknown action');
      }
    }
    if (typeof api.onAppAction === 'function') {
      api.onAppAction(async (m) => {
        let reply;
        try { reply = { id: m.id, ok: true, value: await runAction(m) }; } catch (e) { reply = { id: m.id, ok: false, error: String(e && e.message || e).slice(0, 300) }; }
        try { await api.appReply(reply); } catch { /* the main process went away */ }
      });
    }

    // Evidence tour only: fixed sample data instead of engine requests.
    function demo(sample) { S.demo = sample || null; if (!sample) { S.data = null; S.info = null; } }

    hub.extraPages = hub.extraPages || {};
    hub.extraPages.usage = renderPage;
    hub.anyagents = { demo, runAction, state: S };
  };

  return lib;
}));
