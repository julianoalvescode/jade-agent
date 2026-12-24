/* Jade Desktop: Connections (GitHub through the user's own `gh` login, Azure DevOps through a token the engine reads from an
   environment variable). Three surfaces share one state: the Connections page, the side-panel PR tab and the Settings tab.
   The renderer never sees a token: it only learns whether one is present. Every node is built with textContent.
   Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const REFRESH_MS = 30000;
  const STALE_MS = 5000;
  const DRAFT_PROMPT = 'Draft the PR title and body';

  // -- pure helpers --------------------------------------------------------------
  /** A work item number from "1234", "#" plus the number, or a dev.azure.com / visualstudio.com work item URL. Null when it is none of those. */
  function parseWorkItemId(text) {
    const s = String(text === undefined || text === null ? '' : text).trim();
    let m = /^#?(\d{1,10})$/.exec(s);
    if (!m) m = /^https:\/\/(?:dev\.azure\.com|[a-z0-9-]+\.visualstudio\.com)\/[^\s?#]*\/_workitems\/edit\/(\d{1,10})(?:[/?#]\S*)?$/i.exec(s);
    const n = m ? Number(m[1]) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= 2000000000 ? n : null;
  }

  const clip = (s, n) => { const t = String(s || '').replace(/\s+\n/g, '\n').trim(); return t.length > n ? t.slice(0, n).trimEnd() + '\u2026' : t; };

  /** The compact text "Use as context" puts into the composer. Short on purpose: the full item stays in Azure DevOps. */
  function workItemContext(it) {
    if (!it) return '';
    const lines = [`Azure DevOps #${it.id} (${[it.type, it.state].filter(Boolean).join(', ')}): ${it.title}`];
    const meta = [it.assigned_to && `Assigned to ${it.assigned_to}`, it.iteration && `Iteration ${it.iteration}`, it.area && `Area ${it.area}`].filter(Boolean);
    if (meta.length) lines.push(meta.join(' | '));
    if (it.description) lines.push('Description: ' + clip(it.description, 500));
    if (it.acceptance) lines.push('Acceptance criteria: ' + clip(it.acceptance, 700));
    const rel = [it.parent && `Parent #${it.parent}`, it.children && it.children.length && 'Children ' + it.children.slice(0, 8).map((c) => '#' + c).join(', ')].filter(Boolean);
    if (rel.length) lines.push(rel.join(' | '));
    if (it.url) lines.push(it.url);
    return lines.join('\n');
  }

  /** Check bucket from `gh pr checks` to a chip class. */
  function bucketKind(b) {
    return { pass: 'pass', fail: 'fail', cancel: 'fail', pending: 'blocked', skipping: 'idle' }[b] || 'idle';
  }

  function reviewLabel(decision) {
    return { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required' }[decision] || 'no review yet';
  }

  function reviewKind(decision) {
    return { APPROVED: 'pass', CHANGES_REQUESTED: 'fail', REVIEW_REQUIRED: 'blocked' }[decision] || 'idle';
  }

  function checksText(sum) {
    const s = sum || {};
    const bits = [s.pass && `${s.pass} passed`, s.fail && `${s.fail} failed`, s.pending && `${s.pending} running`].filter(Boolean);
    return bits.length ? bits.join(', ') : 'no checks yet';
  }

  function voteKind(vote) {
    return vote >= 5 ? 'pass' : vote < 0 ? 'fail' : 'idle';
  }

  function buildKind(b) {
    return { passed: 'pass', failed: 'fail', running: 'blocked' }[b] || 'idle';
  }

  /** Short relative time for "updated 12 s ago". */
  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
  }

  /** A Jira issue key from "ABC-123" or a browse / board link of an Atlassian cloud site. Null when it is none of those. */
  function parseJiraKey(text) {
    const s = String(text === undefined || text === null ? '' : text).trim();
    let m = /^([A-Za-z][A-Za-z0-9_]{1,19}-\d{1,9})$/.exec(s);
    if (!m) m = /^https:\/\/[a-z0-9-]+\.atlassian\.net\/\S*?(?:browse\/|selectedIssue=)([A-Za-z][A-Za-z0-9_]{1,19}-\d{1,9})(?:[/?#&]\S*)?$/i.exec(s);
    return m ? m[1].toUpperCase() : null;
  }

  /** Compact text for "Use as context" of a Jira issue. */
  function jiraContext(it) {
    if (!it) return '';
    const lines = [`Jira ${it.key} (${[it.type, it.status, it.priority && 'priority ' + it.priority].filter(Boolean).join(', ')}): ${it.summary}`];
    const meta = [it.assignee && `Assigned to ${it.assignee}`, it.sprint && `Sprint ${it.sprint}`].filter(Boolean);
    if (meta.length) lines.push(meta.join(' | '));
    if (it.description) lines.push('Description: ' + clip(it.description, 500));
    if (it.acceptance) lines.push('Acceptance criteria: ' + clip(it.acceptance, 700));
    if (it.subtasks && it.subtasks.length) lines.push('Subtasks: ' + it.subtasks.slice(0, 8).map((s) => `${s.key} ${s.summary}`).join('; '));
    if (it.links && it.links.length) lines.push('Links: ' + it.links.slice(0, 6).map((l) => `${l.relation} ${l.key}`).join('; '));
    if (it.url) lines.push(it.url);
    return lines.join('\n');
  }

  /** Compact text for "Use as context" of a Figma file or frame. The image is attached separately. */
  function figmaContext(f) {
    if (!f) return '';
    const lines = [`Figma file "${f.name}"${f.node && f.node.name ? `, ${String(f.node.type || 'node').toLowerCase()} "${f.node.name}" (${f.node.id})` : ''}`];
    if (f.last_modified) lines.push('Last modified ' + f.last_modified);
    if (f.pages && f.pages.length) lines.push('Pages: ' + f.pages.slice(0, 12).map((p) => p.name).join(', '));
    if (f.url) lines.push(f.url);
    return lines.join('\n');
  }

  /** Compact text for "Use as context" of the Datadog monitors and the last log search. */
  function datadogContext(d) {
    const lines = [];
    const mons = (d && d.monitors) || [];
    const logs = (d && d.logs) || [];
    if (mons.length) lines.push('Datadog monitors in alert or warning:', ...mons.slice(0, 15).map((m) => `- [${m.status}] ${m.name}${m.url ? ' ' + m.url : ''}`));
    if (logs.length) lines.push(`Datadog logs (last 15 min, query "${(d && d.query) || '*'}"), newest first:`, ...logs.slice(0, 20).map((l) => `${l.timestamp} ${l.status || ''} ${l.service || ''}: ${clip(l.message, 200)}`));
    return lines.join('\n');
  }

  const lib = { REFRESH_MS, DRAFT_PROMPT, parseJiraKey, jiraContext, figmaContext, datadogContext, parseWorkItemId, workItemContext, bucketKind, reviewLabel, reviewKind, checksText, voteKind, buildKind, ago };

  // -- DOM -----------------------------------------------------------------------
  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    async function call(name, payload) {
      const r = await api[name](payload);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); };
    const openLink = (url) => call('openExternal', { url }).catch((e) => toast(e.message));
    const btn = (text, fn, cls) => { const b = el('button', cls || 'btn btn-ghost btn-sm', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
    const chip = (text, kind) => el('span', 'pn-chip c-' + (kind || 'idle'), text);

    // One state for the page, the PR tab and the Settings tab.
    const S = {
      gh: null, ghErr: '', checks: null, checksErr: '', ado: null, adoErr: '', adoPr: null, adoPrErr: '', at: 0, loading: false,
      form: { title: '', body: '', draft: true, base: '', touched: false }, confirm: false, creating: false, createErr: '',
      item: null, itemErr: '', itemBusy: false, query: '', mine: null, mineErr: '', mineBusy: false,
      tools: null, toolsErr: '', svc: { jira: {}, figma: {}, datadog: {} },
    };
    const views = new Set(); // functions that repaint a surface that is on screen

    function repaint(force) { views.forEach((fn) => { try { fn(force); } catch (e) { console.warn('connect repaint failed:', e && e.message); } }); }
    const busyInput = (host) => { const a = doc.activeElement; return !!a && host.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };

    // -- data --------------------------------------------------------------------
    async function loadAll(force) {
      if (S.loading || S.demo) return;
      if (!force && Date.now() - S.at < STALE_MS) return;
      S.loading = true;
      repaint(false);
      try { S.gh = await call('ghStatus'); S.ghErr = ''; } catch (e) { S.gh = null; S.ghErr = e.message; }
      const pr = S.gh && S.gh.pr;
      const logged = S.gh && S.gh.gh && S.gh.gh.logged_in;
      S.checks = null; S.checksErr = '';
      if (pr && logged) { try { S.checks = await call('ghChecks'); } catch (e) { S.checksErr = e.message; } }
      if (S.gh && S.gh.suggest && !S.form.touched) {
        S.form.title = S.gh.suggest.title; S.form.body = S.gh.suggest.body; S.form.base = S.gh.suggest.base;
      }
      const azure = S.gh && S.gh.repo && S.gh.repo.provider === 'azure';
      S.adoPr = null; S.adoPrErr = '';
      if (azure) { try { S.adoPr = await call('adoPrStatus'); } catch (e) { S.adoPrErr = e.message; } }
      try { S.ado = await call('adoStatus'); S.adoErr = ''; } catch (e) { S.ado = null; S.adoErr = e.message; }
      S.at = Date.now();
      S.loading = false;
      repaint(false);
      if (hub.emit) hub.emit('connect:change', { pr: !!pr });
    }

    async function findItem(text) {
      const id = parseWorkItemId(text);
      S.query = text;
      if (!id) { S.itemErr = 'Type a work item number, like 1234, or paste its link.'; S.item = null; repaint(true); return; }
      S.itemBusy = true; S.itemErr = ''; repaint(true);
      try { S.item = (await call('adoWorkItem', { id })).item; } catch (e) { S.item = null; S.itemErr = e.message; }
      S.itemBusy = false;
      repaint(true);
    }
    async function loadMine() {
      S.mineBusy = true; S.mineErr = ''; repaint(true);
      try { S.mine = (await call('adoMyItems')).items; } catch (e) { S.mine = null; S.mineErr = e.message; }
      S.mineBusy = false;
      repaint(true);
    }
    async function createPr() {
      S.creating = true; S.createErr = ''; repaint(true);
      try {
        const r = await call('ghPrCreate', { title: S.form.title, body: S.form.body, draft: S.form.draft, base: S.form.base || undefined });
        S.confirm = false;
        toast('Pull request created.');
        S.form.touched = false;
        S.creating = false;
        await loadAll(true);
        return;
      } catch (e) { S.createErr = e.message; S.confirm = false; }
      S.creating = false;
      repaint(true);
    }
    function useAsContext(item) {
      const input = doc.getElementById('composer-input');
      if (!input) return;
      const text = workItemContext(item);
      if (typeof hub.closePage === 'function') hub.closePage(false);
      input.value = input.value.trim() ? input.value.replace(/\s+$/, '') + '\n\n' + text : text;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      input.focus();
      toast(`Work item #${item.id} added to the message.`);
    }
    function draftWithJade() {
      if (typeof hub.sendText !== 'function') return;
      const st = typeof hub.getState === 'function' ? hub.getState() : {};
      if (!st.session) { toast('Start a chat first, then ask Jade to draft the text.'); return; }
      if (typeof hub.closePage === 'function') hub.closePage(false);
      hub.sendText(DRAFT_PROMPT, []);
    }

    // -- shared pieces -------------------------------------------------------------
    function fact(dl, k, v) { dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v === undefined || v === null || v === '' ? '-' : v)); }

    function ghChip() {
      if (S.ghErr) return chip('error', 'fail');
      if (!S.gh) return chip('checking', 'idle');
      if (!S.gh.gh.installed) return chip('gh not installed', 'fail');
      if (!S.gh.gh.logged_in) return chip('not logged in', 'blocked');
      return chip('connected', 'pass');
    }
    function adoChip() {
      if (S.adoErr) return chip('error', 'fail');
      if (!S.ado) return chip('checking', 'idle');
      if (!S.ado.configured) return chip('not configured', 'blocked');
      return S.ado.token_present ? chip('connected', 'pass') : chip('token missing', 'blocked');
    }
    function ghHelp() {
      if (!S.gh) return '';
      if (!S.gh.gh.installed) return 'Install the GitHub CLI (cli.github.com), then run gh auth login in a terminal.';
      if (!S.gh.gh.logged_in) return 'Run gh auth login in a terminal. Jade uses that login and never reads the token.';
      return '';
    }
    function adoHelp() {
      if (!S.ado) return '';
      if (!S.ado.configured) return 'Set boards.organizationUrl and boards.project in jade.project.json, or fill them in Settings > Connections.';
      if (!S.ado.token_present) return `Set the environment variable ${S.ado.pat_env} to an Azure DevOps personal access token (work items: read; code: read), then restart Jade.`;
      return '';
    }

    function checkList(compact) {
      const ul = el('ul', 'panel-list cn-checks');
      ul.setAttribute('aria-label', 'Checks of the pull request');
      S.checks.checks.forEach((c) => {
        const li = el('li', 'cn-check');
        li.appendChild(chip(c.bucket === 'pass' ? 'PASS' : c.bucket === 'fail' ? 'FAIL' : c.bucket === 'pending' ? 'RUNNING' : String(c.state || 'N/A').toUpperCase().slice(0, 8), bucketKind(c.bucket)));
        const name = el('span', 'cn-check-name', c.name);
        if (c.workflow && !compact) name.title = c.workflow;
        li.appendChild(name);
        if (c.url) { const o = btn('Open', () => openLink(c.url), 'btn btn-ghost btn-sm cn-open'); o.setAttribute('aria-label', 'Open check ' + c.name); li.appendChild(o); }
        ul.appendChild(li);
      });
      return ul;
    }

    function prCard(pr) {
      const card = el('div', 'cn-pr');
      const top = el('div', 'panel-row');
      top.appendChild(el('span', 'cn-pr-num', '#' + pr.number));
      top.appendChild(chip(pr.draft ? 'DRAFT' : String(pr.state || '').toUpperCase(), pr.state === 'MERGED' ? 'pass' : pr.state === 'CLOSED' ? 'fail' : 'idle'));
      top.appendChild(chip(reviewLabel(pr.review), reviewKind(pr.review)));
      top.appendChild(el('span', 'panel-spacer'));
      if (pr.url) top.appendChild(btn('Open', () => openLink(pr.url)));
      card.appendChild(top);
      card.appendChild(el('p', 'cn-pr-title', pr.title));
      return card;
    }

    function createForm() {
      const f = el('form', 'cn-form');
      f.setAttribute('aria-label', 'New pull request');
      f.noValidate = true;
      const field = (id, label, node) => { const w = el('div', 'cn-field'); const l = el('label', 'cn-label', label); l.htmlFor = id; node.id = id; w.appendChild(l); w.appendChild(node); return w; };
      const title = el('input', 'field'); title.type = 'text'; title.maxLength = 256; title.value = S.form.title; title.autocomplete = 'off';
      const body = el('textarea', 'field cn-body'); body.rows = 6; body.maxLength = 20000; body.value = S.form.body;
      const base = el('input', 'field'); base.type = 'text'; base.maxLength = 200; base.value = S.form.base; base.autocomplete = 'off';
      const bind = (node, key) => node.addEventListener('input', () => { S.form[key] = node.value; S.form.touched = true; S.confirm = false; });
      bind(title, 'title'); bind(body, 'body'); bind(base, 'base');
      f.appendChild(field('cn-t', 'Title', title));
      f.appendChild(field('cn-b', 'Description', body));
      f.appendChild(field('cn-base', 'Base branch', base));
      const dl = el('label', 'check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = S.form.draft;
      cb.addEventListener('change', () => { S.form.draft = cb.checked; });
      dl.appendChild(cb); dl.appendChild(doc.createTextNode(' Open as draft'));
      f.appendChild(dl);
      if (S.createErr) { const p = el('p', 'panel-note err', S.createErr); p.setAttribute('role', 'alert'); f.appendChild(p); }
      const row = el('div', 'panel-row');
      row.appendChild(btn('Draft with Jade', draftWithJade));
      row.appendChild(el('span', 'panel-spacer'));
      const ready = () => S.form.title.trim().length > 0;
      if (S.confirm) {
        row.appendChild(btn('Cancel', () => { S.confirm = false; repaint(true); }));
        const go = btn(S.creating ? 'Creating\u2026' : 'Yes, create on GitHub', createPr, 'btn btn-primary btn-sm');
        go.disabled = S.creating;
        row.appendChild(go);
      } else {
        const make = btn('Create pull request', () => { if (!ready()) { toast('Write a title first.'); return; } S.confirm = true; repaint(true); }, 'btn btn-primary btn-sm');
        row.appendChild(make);
      }
      f.appendChild(row);
      if (S.confirm) f.appendChild(el('p', 'panel-note', `This creates ${S.form.draft ? 'a draft ' : 'a '}pull request on GitHub from ${S.gh && S.gh.branch} into ${S.form.base || 'the default branch'}. The branch must already be pushed.`));
      f.addEventListener('submit', (e) => e.preventDefault());
      return f;
    }

    function adoPrCard() {
      const card = el('div', 'cn-pr');
      if (S.adoPrErr) { card.appendChild(el('p', 'panel-note err', S.adoPrErr)); return card; }
      const r = S.adoPr;
      if (!r) return card;
      if (!r.found) { card.appendChild(el('p', 'panel-note', r.reason === 'no pull request for this branch' ? 'No Azure Repos pull request for this branch yet.' : (r.reason || 'No pull request found.'))); return card; }
      const p = r.pr;
      const top = el('div', 'panel-row');
      top.appendChild(el('span', 'cn-pr-num', '!' + p.id));
      top.appendChild(chip(p.draft ? 'DRAFT' : String(p.status || '').toUpperCase(), p.status === 'completed' ? 'pass' : p.status === 'abandoned' ? 'fail' : 'idle'));
      top.appendChild(chip('build ' + p.build, buildKind(p.build)));
      top.appendChild(el('span', 'panel-spacer'));
      if (p.url) top.appendChild(btn('Open', () => openLink(p.url)));
      card.appendChild(top);
      card.appendChild(el('p', 'cn-pr-title', p.title));
      card.appendChild(el('p', 'panel-note', `${p.source} \u2192 ${p.target}${p.merge ? ' \u00b7 merge ' + p.merge : ''}`));
      if (p.reviewers.length) {
        const ul = el('ul', 'panel-list cn-checks');
        ul.setAttribute('aria-label', 'Reviewers');
        p.reviewers.forEach((v) => {
          const li = el('li', 'cn-check');
          li.appendChild(chip(v.vote_text.toUpperCase(), voteKind(v.vote)));
          li.appendChild(el('span', 'cn-check-name', v.name + (v.required ? ' (required)' : '')));
          ul.appendChild(li);
        });
        card.appendChild(ul);
      }
      const pols = (p.policies || []).filter((x) => x.status !== 'notApplicable');
      if (pols.length) {
        const ul = el('ul', 'panel-list cn-checks');
        ul.setAttribute('aria-label', 'Branch policies');
        pols.forEach((x) => {
          const li = el('li', 'cn-check');
          li.appendChild(chip(String(x.status).toUpperCase(), x.status === 'approved' ? 'pass' : x.status === 'rejected' || x.status === 'broken' ? 'fail' : 'blocked'));
          li.appendChild(el('span', 'cn-check-name', x.name + (x.blocking ? '' : ' (optional)')));
          ul.appendChild(li);
        });
        card.appendChild(ul);
      }
      return card;
    }

    // -- PR tab (side panel) ---------------------------------------------------------
    let prHost = null;
    let timer = null;
    function prVisible() {
      const panel = doc.getElementById('panel');
      return !!prHost && prHost.isConnected && prHost.querySelector('.cn-pr-root') && panel && !panel.hidden && !doc.hidden;
    }
    function paintPr(force) {
      if (!prHost || !prHost.isConnected) return;
      if (!force && busyInput(prHost)) return;
      prHost.textContent = '';
      const rootEl = el('div', 'cn-pr-root');
      prHost.appendChild(rootEl);
      const g = S.gh;
      const top = el('div', 'panel-row');
      top.appendChild(el('span', 'panel-label', 'Pull request'));
      top.appendChild(el('span', 'panel-spacer'));
      top.appendChild(btn(S.loading ? 'Refreshing\u2026' : 'Refresh', () => loadAll(true)));
      rootEl.appendChild(top);
      if (S.ghErr) rootEl.appendChild(el('p', 'panel-note err', S.ghErr));
      if (!g) { if (!S.ghErr) rootEl.appendChild(el('p', 'panel-note', 'Loading\u2026')); return; }
      if (g.repo && g.repo.git === false) { rootEl.appendChild(el('p', 'panel-note', 'This folder is not a git repository.')); return; }
      const meta = el('div', 'panel-row');
      meta.appendChild(el('span', 'cn-branch', g.branch || 'detached HEAD'));
      meta.appendChild(el('span', 'cn-repo', g.repo && g.repo.repo ? g.repo.repo : ''));
      rootEl.appendChild(meta);
      if (g.repo && g.repo.provider === 'azure') {
        rootEl.appendChild(adoPrCard());
        const help = adoHelp();
        if (help) rootEl.appendChild(el('p', 'panel-note', help));
      } else if (g.repo && g.repo.provider === 'github') {
        const help = ghHelp();
        if (help) rootEl.appendChild(el('p', 'panel-note', help));
        else if (g.pr) {
          rootEl.appendChild(prCard(g.pr));
          const sum = el('div', 'panel-row');
          sum.appendChild(el('span', 'panel-label', 'Checks'));
          if (S.checks) sum.appendChild(el('span', 'panel-sum', checksText(S.checks.summary)));
          rootEl.appendChild(sum);
          if (S.checksErr) rootEl.appendChild(el('p', 'panel-note err', S.checksErr));
          else if (S.checks && S.checks.checks.length) rootEl.appendChild(checkList(true));
          else if (S.checks) rootEl.appendChild(el('p', 'panel-note', 'This pull request has no checks.'));
        } else if (g.branch) {
          rootEl.appendChild(el('p', 'panel-note', `No pull request for ${g.branch} yet.`));
          rootEl.appendChild(createForm());
        }
      } else {
        rootEl.appendChild(el('p', 'panel-note', 'The remote of this project is not GitHub or Azure Repos, so there is no pull request to show.'));
      }
      const foot = el('p', 'panel-note cn-foot', S.at ? `Updated ${ago(Date.now() - S.at)}. Refreshes every 30 s while this tab is open.` : '');
      rootEl.appendChild(foot);
    }
    function tick() {
      if (!prVisible()) { clearInterval(timer); timer = null; views.delete(prPaint); return; }
      loadAll(true);
    }
    const prPaint = (force) => paintPr(force === true);
    /** Called by panel.js each time the PR tab is drawn. */
    function renderPrTab(body) {
      prHost = body;
      views.add(prPaint);
      paintPr(true);
      if (!timer) timer = setInterval(tick, REFRESH_MS);
      loadAll(false);
    }

    // -- Connections page --------------------------------------------------------------
    function card(title, chipNode) {
      const c = el('section', 'cn-card');
      const h = el('div', 'cn-card-head');
      h.appendChild(el('h2', 'cn-card-title', title));
      h.appendChild(chipNode);
      c.appendChild(h);
      return c;
    }
    function itemCard(it) {
      const c = el('div', 'cn-item');
      const top = el('div', 'panel-row');
      top.appendChild(el('span', 'cn-pr-num', '#' + it.id));
      top.appendChild(chip(String(it.type || 'item').toUpperCase(), 'idle'));
      top.appendChild(chip(String(it.state || '').toUpperCase(), /^(done|closed|resolved)$/i.test(it.state) ? 'pass' : 'blocked'));
      c.appendChild(top);
      c.appendChild(el('h3', 'cn-item-title', it.title));
      const dl = el('dl', 'facts panel-facts');
      fact(dl, 'Assigned to', it.assigned_to); fact(dl, 'Area', it.area); fact(dl, 'Iteration', it.iteration);
      fact(dl, 'Parent', it.parent ? '#' + it.parent : ''); fact(dl, 'Children', it.children && it.children.length ? it.children.map((x) => '#' + x).join(', ') : '');
      c.appendChild(dl);
      if (it.description) { c.appendChild(el('p', 'panel-label', 'Description')); c.appendChild(el('p', 'cn-text', clip(it.description, 1200))); }
      if (it.acceptance) { c.appendChild(el('p', 'panel-label', 'Acceptance criteria')); c.appendChild(el('p', 'cn-text', clip(it.acceptance, 1200))); }
      const row = el('div', 'panel-row cn-actions');
      row.appendChild(btn('Use as context', () => useAsContext(it), 'btn btn-primary btn-sm'));
      row.appendChild(btn('Open', () => openLink(it.url)));
      c.appendChild(row);
      return c;
    }

    // -- Jira, Figma, Datadog ------------------------------------------------------------
    // Credentials sit in the same encrypted store as the MCP servers (main process). This code only learns "set / not set".
    const SVC = {
      jira: { status: 'jiraStatus', lead: 'Atlassian Cloud with an API token.' },
      figma: { status: 'figmaStatus', lead: 'Personal access token.' },
      datadog: { status: 'datadogStatus', lead: 'API key and application key.' },
    };
    const sv = (t) => S.svc[t] || (S.svc[t] = {});
    async function checkTool(t) {
      const x = sv(t);
      if (!S.tools || !S.tools[t] || !S.tools[t].ready) { x.status = null; x.err = ''; return; }
      x.busy = true; x.err = ''; repaint(false);
      try { x.status = await call(SVC[t].status); } catch (e) { x.status = null; x.err = e.message; }
      x.busy = false;
      repaint(false);
    }
    async function loadTools(refresh) {
      if (S.demo) return;
      try { S.tools = await call('connectState', refresh ? { refresh: true } : {}); S.toolsErr = ''; } catch (e) { S.tools = null; S.toolsErr = e.message; }
      repaint(false);
      if (S.tools) {
        await Promise.all(['jira', 'figma', 'datadog'].map(checkTool));
        const j = sv('jira'), d = sv('datadog');
        if (j.status && j.mine === undefined && !j.mineBusy) loadJiraMine();
        if (d.status && d.monitors === undefined && !d.monBusy) loadMonitors();
      }
    }
    function toComposer(text, note) {
      const input = doc.getElementById('composer-input');
      if (!input || !text) return;
      if (typeof hub.closePage === 'function') hub.closePage(false);
      input.value = input.value.trim() ? input.value.replace(/\s+$/, '') + '\n\n' + text : text;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      input.focus();
      toast(note);
    }
    async function findJira(text) {
      const x = sv('jira'); const key = parseJiraKey(text);
      x.query = text;
      if (!key) { x.itemErr = 'Type an issue key, like ABC-123, or paste its link.'; x.item = null; repaint(true); return; }
      x.itemBusy = true; x.itemErr = ''; repaint(true);
      try { x.item = (await call('jiraIssue', { key })).issue; } catch (e) { x.item = null; x.itemErr = e.message; }
      x.itemBusy = false; repaint(true);
    }
    async function loadJiraMine() {
      const x = sv('jira'); x.mineBusy = true; x.mineErr = ''; repaint(true);
      try { x.mine = (await call('jiraMyIssues')).issues; } catch (e) { x.mine = null; x.mineErr = e.message; }
      x.mineBusy = false; repaint(true);
    }
    async function openFigma(text) {
      const x = sv('figma'); x.query = text;
      if (!String(text).trim()) { x.fileErr = 'Paste a Figma link or a file key.'; x.file = null; repaint(true); return; }
      x.busy2 = true; x.fileErr = ''; repaint(true);
      try { x.file = (await call('figmaFile', { file: text.trim() })).file; } catch (e) { x.file = null; x.fileErr = e.message; }
      x.busy2 = false; repaint(true);
    }
    async function attachFigma() {
      const x = sv('figma');
      if (!x.file || !hub.actions || !hub.actions.attachPath) return;
      x.imgBusy = true; repaint(true);
      try { const r = await call('figmaAttach', { file: x.file.url }); hub.actions.attachPath(r.path); toast('Image attached to the next message.'); } catch (e) { toast(e.message); }
      x.imgBusy = false; repaint(true);
    }
    async function loadMonitors() {
      const x = sv('datadog'); x.monBusy = true; x.monErr = ''; repaint(true);
      try { x.monitors = (await call('datadogMonitors')).monitors; } catch (e) { x.monitors = null; x.monErr = e.message; }
      x.monBusy = false; repaint(true);
    }
    async function searchLogs(query) {
      const x = sv('datadog'); x.query = query; x.logBusy = true; x.logErr = ''; repaint(true);
      try { x.logs = (await call('datadogLogs', { query: query.trim() || undefined, from: 'now-15m' })).logs; } catch (e) { x.logs = null; x.logErr = e.message; }
      x.logBusy = false; repaint(true);
    }
    function openMcp(id) {
      if (typeof hub.openPage === 'function') hub.openPage('mcp');
      if (hub.mcp && hub.mcp.focus) hub.mcp.focus(id);
    }

    const MCP_CHIP = { 'not set': ['not set', 'idle'], ready: ['configured, off', 'blocked'], enabled: ['enabled', 'pass'], error: ['error', 'fail'] };
    function toolChip(t) {
      const d = S.tools && S.tools[t]; const x = sv(t);
      if (S.toolsErr) return chip('error', 'fail');
      if (!d) return chip('checking', 'idle');
      if (!d.ready) return chip('not configured', 'blocked');
      if (x.err) return chip('error', 'fail');
      return x.status ? chip('connected', 'pass') : chip('checking', 'idle');
    }
    function configureDialog(t) {
      const d = S.tools && S.tools[t];
      if (!d) return;
      const dlg = el('dialog', 'modal mcp-dlg modal-wide');
      dlg.setAttribute('aria-label', 'Configure ' + d.name);
      doc.body.appendChild(dlg);
      const form = el('form', 'modal-body');
      form.method = 'dialog';
      form.appendChild(el('p', 'label', 'Connection'));
      form.appendChild(el('h2', 'modal-title', d.name));
      form.appendChild(el('p', 'modal-lead', `Saved in the same encrypted store as the MCP server "${d.server.id}", so one place holds each secret. Secret values are never shown again.`));
      const inputs = {};
      let n = 0;
      d.fields.forEach((f) => {
        n += 1;
        const w = el('div', 'mcp-field');
        const inp = el('input', 'field'); inp.id = `cn-cfg-${t}-${n}`; inp.type = f.secret ? 'password' : 'text'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.maxLength = 4000;
        if (f.secret) inp.placeholder = f.set ? 'Saved' + (f.hint ? ' \u2022\u2022\u2022\u2022' + f.hint : '') + ' (leave empty to keep)' : 'Not set'; else if (f.value !== undefined) inp.value = f.value;
        if (f.secret && S.tools.encryption === false) inp.disabled = true;
        const l = el('label', 'mcp-label', f.label + (f.required ? ' *' : '')); l.htmlFor = inp.id;
        w.appendChild(l); w.appendChild(inp);
        if (f.help) { const h = el('p', 'muted small', f.help); h.id = inp.id + '-h'; inp.setAttribute('aria-describedby', h.id); w.appendChild(h); }
        inputs[f.name] = inp;
        form.appendChild(w);
      });
      if (S.tools.encryption === false) form.appendChild(el('p', 'mcp-banner warn', 'Secure storage is not available on this computer, so secret values cannot be saved.'));
      const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert');
      const actions = el('div', 'modal-actions');
      const cancel = btn('Cancel', () => { dlg.close('cancel'); }, 'btn btn-ghost');
      const save = btn('Save', null, 'btn btn-primary'); save.type = 'submit';
      actions.append(cancel, save);
      form.append(msg, actions);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const values = {};
        d.fields.forEach((f) => { values[f.name] = inputs[f.name].value.trim(); });
        const miss = d.fields.filter((f) => f.required && !values[f.name] && !f.set);
        if (miss.length) { msg.textContent = 'Fill in: ' + miss.map((f) => f.label).join(', ') + '.'; return; }
        save.disabled = true;
        try {
          S.tools[t] = await call('connectSave', { tool: t, values });
          dlg.close('saved'); toast(d.name + ' saved.');
          S.svc[t] = {};
          await checkTool(t);
          if (t === 'jira' && sv('jira').status) loadJiraMine();
          if (t === 'datadog' && sv('datadog').status) loadMonitors();
        } catch (err) { msg.textContent = err.message; }
        save.disabled = false;
      });
      dlg.addEventListener('close', () => dlg.remove());
      dlg.appendChild(form);
      dlg.showModal();
    }
    function mcpLine(t) {
      const d = S.tools && S.tools[t];
      const row = el('div', 'panel-row cn-mcp');
      if (!d) return row;
      const c = MCP_CHIP[d.server.status] || MCP_CHIP['not set'];
      row.appendChild(el('span', 'panel-label', 'MCP server'));
      row.appendChild(el('span', 'cn-mcp-name', d.server.id));
      row.appendChild(chip(c[0], c[1]));
      return row;
    }
    function toolCard(t) {
      const d = S.tools && S.tools[t]; const x = sv(t);
      const c = card(d ? d.name : { jira: 'Jira', figma: 'Figma', datadog: 'Datadog' }[t], toolChip(t));
      c.dataset.tool = t;
      const dl = el('dl', 'facts panel-facts');
      if (t === 'jira') { fact(dl, 'Site', x.status && x.status.site); fact(dl, 'Account', x.status && (x.status.name || x.status.email)); }
      if (t === 'figma') fact(dl, 'Account', x.status && (x.status.handle || x.status.email));
      if (t === 'datadog') { fact(dl, 'Site', x.status && x.status.site); fact(dl, 'Keys', x.status ? (x.status.app_key_ok ? 'API key and application key accepted' : 'API key accepted, application key not accepted') : ''); }
      c.appendChild(dl);
      const help = S.toolsErr || (d && !d.ready ? `Not configured yet. Missing: ${d.missing.join(', ')}.` : '') || x.err;
      if (help) { const p = el('p', 'panel-note' + (S.toolsErr || x.err ? ' err' : ''), help); if (S.toolsErr || x.err) p.setAttribute('role', 'alert'); c.appendChild(p); }
      c.appendChild(mcpLine(t));
      const row = el('div', 'panel-row cn-actions');
      row.appendChild(btn(d && d.ready ? 'Configure' : 'Set up', () => configureDialog(t), 'btn btn-primary btn-sm'));
      if (d) row.appendChild(btn('Open MCP server', () => openMcp(d.server.id)));
      if (d && d.ready) row.appendChild(btn(x.busy ? 'Checking\u2026' : 'Refresh', () => { checkTool(t); if (t === 'jira') loadJiraMine(); if (t === 'datadog') loadMonitors(); }));
      c.appendChild(row);
      if (d && d.ready && x.status) ({ jira: jiraBody, figma: figmaBody, datadog: datadogBody })[t](c, x);
      return c;
    }
    function searchForm(id, label, ph, value, busy, go, btnText) {
      const f = el('form', 'cn-search'); f.setAttribute('role', 'search');
      const lab = el('label', 'sr-only', label); lab.htmlFor = id;
      const q = el('input', 'field'); q.id = id; q.type = 'text'; q.placeholder = ph; q.value = value || ''; q.autocomplete = 'off'; q.maxLength = 600;
      const b = el('button', 'btn btn-primary', busy ? 'Searching\u2026' : btnText); b.type = 'submit'; b.disabled = !!busy;
      f.append(lab, q, b);
      f.addEventListener('submit', (e) => { e.preventDefault(); go(q.value); });
      return f;
    }
    function listBlock(c, title, items, err, busy, reload, rowFn, emptyText) {
      const h = el('div', 'panel-row');
      h.appendChild(el('h3', 'cn-sub', title)); h.appendChild(el('span', 'panel-spacer')); h.appendChild(btn(busy ? 'Loading\u2026' : 'Refresh', reload));
      c.appendChild(h);
      if (err) c.appendChild(el('p', 'panel-note err', err));
      else if (items && !items.length) c.appendChild(el('p', 'panel-note', emptyText));
      else if (items) { const ul = el('ul', 'cn-mine'); items.forEach((it) => { const li = el('li'); li.appendChild(rowFn(it)); ul.appendChild(li); }); c.appendChild(ul); }
    }
    function jiraBody(c, x) {
      c.appendChild(searchForm('cn-jq', 'Issue key', 'Issue key, like ABC-123', x.query, x.itemBusy, findJira, 'Find'));
      if (x.itemErr) { const p = el('p', 'panel-note err', x.itemErr); p.setAttribute('role', 'alert'); c.appendChild(p); }
      const it = x.item;
      if (it) {
        const box = el('div', 'cn-item');
        const top = el('div', 'panel-row');
        top.appendChild(el('span', 'cn-pr-num', it.key)); top.appendChild(chip(String(it.type || 'issue').toUpperCase(), 'idle')); top.appendChild(chip(String(it.status || '').toUpperCase(), /^(done|closed|resolved)$/i.test(it.status) ? 'pass' : 'blocked'));
        box.appendChild(top);
        box.appendChild(el('h3', 'cn-item-title', it.summary));
        const dl = el('dl', 'facts panel-facts');
        fact(dl, 'Assignee', it.assignee); fact(dl, 'Priority', it.priority); fact(dl, 'Sprint', it.sprint);
        fact(dl, 'Subtasks', it.subtasks && it.subtasks.length ? it.subtasks.map((s) => s.key).join(', ') : '');
        fact(dl, 'Links', it.links && it.links.length ? it.links.map((l) => `${l.relation} ${l.key}`).join(', ') : '');
        box.appendChild(dl);
        if (it.description) { box.appendChild(el('p', 'panel-label', 'Description')); box.appendChild(el('p', 'cn-text', clip(it.description, 1200))); }
        if (it.acceptance) { box.appendChild(el('p', 'panel-label', 'Acceptance criteria')); box.appendChild(el('p', 'cn-text', clip(it.acceptance, 1200))); }
        const row = el('div', 'panel-row cn-actions');
        row.appendChild(btn('Use as context', () => toComposer(jiraContext(it), `Jira ${it.key} added to the message.`), 'btn btn-primary btn-sm'));
        row.appendChild(btn('Open', () => openLink(it.url)));
        box.appendChild(row);
        c.appendChild(box);
      }
      listBlock(c, 'My issues', x.mine, x.mineErr, x.mineBusy, loadJiraMine, (i) => {
        const b = el('button', 'cn-mine-row'); b.type = 'button';
        b.setAttribute('aria-label', `Issue ${i.key}, ${i.type}, ${i.status}: ${i.summary}`);
        b.append(el('span', 'cn-mine-id', i.key), el('span', 'cn-mine-type', i.type), el('span', 'cn-mine-title', i.summary), el('span', 'cn-mine-state', i.status));
        b.addEventListener('click', () => findJira(i.key));
        return b;
      }, 'Nothing is assigned to you right now.');
    }
    function figmaBody(c, x) {
      c.appendChild(searchForm('cn-fq', 'Figma link or file key', 'Figma link (with a frame) or file key', x.query, x.busy2, openFigma, 'Open'));
      if (x.fileErr) { const p = el('p', 'panel-note err', x.fileErr); p.setAttribute('role', 'alert'); c.appendChild(p); }
      const f = x.file;
      if (!f) return;
      const box = el('div', 'cn-item');
      box.appendChild(el('h3', 'cn-item-title', f.name));
      const dl = el('dl', 'facts panel-facts');
      fact(dl, 'Frame', f.node && f.node.name ? `${f.node.name} (${f.node.id})` : ''); fact(dl, 'Last modified', f.last_modified);
      fact(dl, 'Pages', f.pages && f.pages.length ? f.pages.map((p) => p.name).join(', ') : '');
      fact(dl, 'PNG render', f.render_url ? 'ready' : f.render_error || 'not available');
      box.appendChild(dl);
      const row = el('div', 'panel-row cn-actions');
      row.appendChild(btn('Use as context', () => toComposer(figmaContext(f), 'Figma file added to the message.'), 'btn btn-primary btn-sm'));
      const a = btn(x.imgBusy ? 'Downloading\u2026' : 'Attach image', attachFigma); a.disabled = !f.render_url || !!x.imgBusy;
      row.appendChild(a);
      row.appendChild(btn('Open in Figma', () => openLink(f.url)));
      box.appendChild(row);
      c.appendChild(box);
    }
    function datadogBody(c, x) {
      listBlock(c, 'Monitors in alert or warning', x.monitors, x.monErr, x.monBusy, loadMonitors, (m) => {
        const b = el('button', 'cn-mine-row'); b.type = 'button';
        b.setAttribute('aria-label', `Open monitor ${m.name}, ${m.status}`);
        b.append(el('span', 'cn-mine-id', m.status), el('span', 'cn-mine-type', m.type), el('span', 'cn-mine-title', m.name), el('span', 'cn-mine-state', m.priority ? 'P' + m.priority : ''));
        if (m.url) b.addEventListener('click', () => openLink(m.url));
        return b;
      }, 'No monitor is in alert or warning.');
      const h = el('div', 'panel-row'); h.appendChild(el('h3', 'cn-sub', 'Logs, last 15 minutes')); c.appendChild(h);
      c.appendChild(searchForm('cn-dq', 'Log query', 'Log query, like service:web status:error', x.query, x.logBusy, searchLogs, 'Search'));
      if (x.logErr) { const p = el('p', 'panel-note err', x.logErr); p.setAttribute('role', 'alert'); c.appendChild(p); }
      else if (x.logs && !x.logs.length) c.appendChild(el('p', 'panel-note', 'No log lines in the last 15 minutes for this query.'));
      else if (x.logs) {
        const ul = el('ul', 'cn-logs'); ul.setAttribute('aria-label', 'Log lines');
        x.logs.forEach((l) => { const li = el('li', 'cn-log'); li.appendChild(chip(String(l.status || 'log').toUpperCase().slice(0, 8), /err|crit|alert|emerg/i.test(l.status) ? 'fail' : /warn/i.test(l.status) ? 'blocked' : 'idle')); li.appendChild(el('span', 'cn-log-text', `${String(l.timestamp).slice(11, 19)} ${l.service ? l.service + ': ' : ''}${l.message}`)); ul.appendChild(li); });
        c.appendChild(ul);
      }
      if ((x.monitors && x.monitors.length) || (x.logs && x.logs.length)) {
        const row = el('div', 'panel-row cn-actions');
        row.appendChild(btn('Use as context', () => toComposer(datadogContext({ monitors: x.monitors, logs: x.logs, query: x.query }), 'Datadog data added to the message.'), 'btn btn-primary btn-sm'));
        c.appendChild(row);
      }
    }
    function othersCard() {
      const c = el('section', 'cn-card');
      const h = el('div', 'cn-card-head');
      h.appendChild(el('h2', 'cn-card-title cn-card-title-sm', 'Other connected tools'));
      h.appendChild(btn('MCP servers', () => openMcp(''), 'btn btn-ghost btn-sm'));
      c.appendChild(h);
      const list = S.tools && S.tools.others;
      if (!S.tools) c.appendChild(el('p', 'panel-note', S.toolsErr || 'Loading\u2026'));
      else if (!list.length) c.appendChild(el('p', 'panel-note', 'No other MCP server is enabled. Turn servers on in MCP servers.'));
      else {
        const ul = el('ul', 'cn-others'); ul.setAttribute('aria-label', 'Enabled MCP servers');
        list.forEach((s) => {
          const li = el('li', 'cn-other');
          const k = (MCP_CHIP[s.status] || MCP_CHIP['not set']);
          li.appendChild(el('span', 'cn-other-name', s.name));
          li.appendChild(el('span', 'cn-other-meta', (s.transport === 'http' ? 'remote' : 'local') + (s.vendor ? ' \u00b7 ' + s.vendor : '')));
          const ch = chip(k[0], k[1]); if (s.error) ch.title = s.error;
          li.appendChild(ch);
          const o = btn('Open', () => openMcp(s.id)); o.setAttribute('aria-label', 'Open MCP server ' + s.name); li.appendChild(o);
          ul.appendChild(li);
        });
        c.appendChild(ul);
      }
      return c;
    }

    function renderPage(body) {
      views.add(pagePaint);
      pageHost = body;
      pagePaint();
      loadAll(false);
      loadTools(false);
      if (S.mine === null && !S.mineBusy) loadMine();
    }
    let pageHost = null;
    function pagePaint(force) {
      if (!pageHost || !pageHost.isConnected) { views.delete(pagePaint); return; }
      if (force !== true && busyInput(pageHost)) return;
      const keep = doc.activeElement && doc.activeElement.id;
      pageHost.textContent = '';
      // GitHub
      const gh = card('GitHub', ghChip());
      const g = S.gh;
      const dl = el('dl', 'facts panel-facts');
      fact(dl, 'Sign-in', g ? (g.gh.logged_in ? 'through your gh login' : g.gh.installed ? 'not logged in' : 'gh not installed') : 'checking');
      fact(dl, 'Repository', g && g.repo && g.repo.repo);
      fact(dl, 'Branch', g && g.branch);
      fact(dl, 'Pull request', g && g.pr ? `#${g.pr.number} ${String(g.pr.state).toLowerCase()}, ${reviewLabel(g.pr.review)}` : g && g.repo && g.repo.provider === 'github' ? 'none for this branch' : '');
      gh.appendChild(dl);
      const help = S.ghErr || ghHelp();
      if (help) gh.appendChild(el('p', 'panel-note' + (S.ghErr ? ' err' : ''), help));
      const gr = el('div', 'panel-row cn-actions');
      gr.appendChild(btn('Refresh', () => loadAll(true)));
      if (g && g.pr && g.pr.url) gr.appendChild(btn('Open pull request', () => openLink(g.pr.url)));
      gh.appendChild(gr);
      gh.appendChild(el('p', 'panel-note', 'Checks and the new pull request form are in the PR tab of the side panel.'));
      pageHost.appendChild(gh);
      // Azure DevOps
      const az = card('Azure DevOps', adoChip());
      const adl = el('dl', 'facts panel-facts');
      fact(adl, 'Organization', S.ado && S.ado.org); fact(adl, 'Project', S.ado && S.ado.project);
      fact(adl, 'Token', S.ado ? (S.ado.token_present ? `found in ${S.ado.pat_env}` : `missing: set ${S.ado.pat_env}`) : 'checking');
      az.appendChild(adl);
      const ahelp = S.adoErr || adoHelp();
      if (ahelp) az.appendChild(el('p', 'panel-note' + (S.adoErr ? ' err' : ''), ahelp));
      if (S.ado && S.ado.configured && S.ado.token_present) {
        const f = el('form', 'cn-search');
        f.setAttribute('role', 'search');
        const lab = el('label', 'sr-only', 'Work item number'); lab.htmlFor = 'cn-q';
        const q = el('input', 'field'); q.id = 'cn-q'; q.type = 'text'; q.placeholder = 'Work item number, like 1234'; q.value = S.query; q.autocomplete = 'off'; q.maxLength = 300;
        const go = el('button', 'btn btn-primary', S.itemBusy ? 'Searching\u2026' : 'Find'); go.type = 'submit'; go.disabled = S.itemBusy;
        f.appendChild(lab); f.appendChild(q); f.appendChild(go);
        f.addEventListener('submit', (e) => { e.preventDefault(); findItem(q.value); });
        az.appendChild(f);
        if (S.itemErr) { const p = el('p', 'panel-note err', S.itemErr); p.setAttribute('role', 'alert'); az.appendChild(p); }
        if (S.item) az.appendChild(itemCard(S.item));
        const mh = el('div', 'panel-row');
        mh.appendChild(el('h3', 'cn-sub', 'My work items'));
        mh.appendChild(el('span', 'panel-spacer'));
        mh.appendChild(btn(S.mineBusy ? 'Loading\u2026' : 'Refresh', loadMine));
        az.appendChild(mh);
        if (S.mineErr) az.appendChild(el('p', 'panel-note err', S.mineErr));
        else if (S.mine && !S.mine.length) az.appendChild(el('p', 'panel-note', 'Nothing is assigned to you right now.'));
        else if (S.mine) {
          const ul = el('ul', 'cn-mine');
          S.mine.forEach((it) => {
            const li = el('li');
            const b = el('button', 'cn-mine-row'); b.type = 'button';
            b.setAttribute('aria-label', `Work item ${it.id}, ${it.type}, ${it.state}: ${it.title}`);
            b.appendChild(el('span', 'cn-mine-id', '#' + it.id));
            b.appendChild(el('span', 'cn-mine-type', it.type));
            b.appendChild(el('span', 'cn-mine-title', it.title));
            b.appendChild(el('span', 'cn-mine-state', it.state));
            b.addEventListener('click', () => { S.query = String(it.id); findItem(String(it.id)); });
            li.appendChild(b);
            ul.appendChild(li);
          });
          az.appendChild(ul);
        }
      }
      pageHost.appendChild(az);
      ['jira', 'figma', 'datadog'].forEach((t) => pageHost.appendChild(toolCard(t)));
      pageHost.appendChild(othersCard());
      if (keep) { const n = doc.getElementById(keep); if (n) n.focus(); }
    }

    // -- Settings tab (status only) ------------------------------------------------------
    function renderSettings(panel) {
      let saved = {};
      const draw = (force) => {
        if (!panel.isConnected) { views.delete(draw); return; }
        if (force !== true && busyInput(panel)) return;
        panel.textContent = '';
        const status = (label, hint, node) => {
          const r = el('div', 'set-row'); const t = el('div', 'set-text');
          t.appendChild(el('p', 'set-label', label)); if (hint) t.appendChild(el('p', 'set-hint muted small', hint));
          r.appendChild(t); r.appendChild(node); return r;
        };
        panel.appendChild(status('GitHub', ghHelp() || 'Uses your own gh login. Jade never reads the token.', ghChip()));
        panel.appendChild(status('Azure DevOps', adoHelp() || (S.ado ? `Token read from ${S.ado.pat_env}. It is never shown or stored by Jade.` : ''), adoChip()));
        const form = el('form', 'cn-settings');
        const mk = (id, label, hint, value, ph) => {
          const w = el('div', 'set-row'); const t = el('div', 'set-text');
          const l = el('label', 'set-label', label); l.htmlFor = id; t.appendChild(l); t.appendChild(el('p', 'set-hint muted small', hint));
          const i = el('input', 'field'); i.id = id; i.type = 'text'; i.value = value || ''; i.placeholder = ph; i.autocomplete = 'off'; i.maxLength = 200;
          w.appendChild(t); w.appendChild(i); form.appendChild(w); return i;
        };
        const env = mk('cn-env', 'Token variable name', 'Name of the environment variable that holds the personal access token. Not the token itself.', saved.adoPatEnv, 'AZURE_DEVOPS_PAT');
        const org = mk('cn-org', 'Organization', 'Overrides boards.organizationUrl in jade.project.json.', saved.adoOrg, 'https://dev.azure.com/your-org');
        const proj = mk('cn-proj', 'Project', 'Overrides boards.project in jade.project.json.', saved.adoProject, 'Your project');
        const row = el('div', 'panel-row');
        const save = el('button', 'btn btn-primary', 'Save'); save.type = 'submit';
        row.appendChild(save);
        form.appendChild(row);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            saved = await call('settingsSet', { adoPatEnv: env.value.trim(), adoOrg: org.value.trim(), adoProject: proj.value.trim() });
            toast('Connection settings saved.');
            await loadAll(true);
            draw(true);
          } catch (err) { toast(err.message); }
        });
        panel.appendChild(form);
      };
      views.add(draw);
      draw(true);
      call('settingsGet').then((s) => { saved = s || {}; draw(true); }).catch((e) => toast(e.message));
      loadAll(false);
    }

    // Evidence tour only: show fixed sample data instead of calling gh or Azure DevOps (no engine request is made while on).
    function demo(sample) {
      Object.assign(S, sample, { demo: true, at: Date.now(), loading: false });
      if (sample.gh && sample.gh.suggest && !S.form.touched) { S.form.title = sample.gh.suggest.title; S.form.body = sample.gh.suggest.body; S.form.base = sample.gh.suggest.base; }
      repaint(true);
    }

    hub.connect = { renderPrTab, renderPage, renderSettings, refresh: () => loadAll(true), demo, lib };
  };

  return lib;
}));
