/* Jade Desktop: the learning loop. Skills > Learned (candidate skills and skill patches), Memory > You (the user profile),
   the "Save to memory?" card in the chat and the nudge settings. Nothing goes live without a click on Approve.
   Pure helpers also load from Node for tests. Every node is built with createElement/textContent; no innerHTML. */
(function (root) {
  'use strict';

  // -- pure helpers --------------------------------------------------------------
  const NUDGES = [[0, 'Off'], [3, 'Every 3 turns'], [5, 'Every 5 turns'], [10, 'Every 10 turns'], [20, 'Every 20 turns']];
  const KIND_LABEL = { decision: 'decision', lesson: 'lesson', preference: 'preference' };

  /** Class for one line of a unified diff. */
  function diffClass(line) {
    const s = String(line || '');
    if (s.startsWith('+++') || s.startsWith('---')) return 'd-file';
    if (s.startsWith('@@')) return 'd-hunk';
    if (s.startsWith('+')) return 'd-add';
    if (s.startsWith('-')) return 'd-del';
    return 'd-ctx';
  }

  /** "a, b ,, c" -> ['a','b','c'] (at most 20 items of 40 characters). */
  const splitList = (text) => String(text || '').split(/[,\n]/).map((s) => s.trim().slice(0, 40)).filter(Boolean).slice(0, 20);
  const splitLines = (text) => String(text || '').split(/\r?\n/).map((s) => s.trim().slice(0, 200)).filter(Boolean).slice(0, 20);

  /** The profile the form shows -> the object the engine stores. */
  function profileFromForm(f) {
    return { language: String(f.language || '').trim().slice(0, 40), style: String(f.style || '').trim().slice(0, 80), tools: splitList(f.tools), notes: splitLines(f.notes) };
  }

  /** The compact line the engine puts in the prompt (mirrors cli/jade_cli/learn.py profile_brief). */
  function profileBrief(p) {
    const parts = [];
    if (p.language) parts.push('language ' + p.language);
    if (p.style) parts.push('style ' + p.style);
    if (p.tools && p.tools.length) parts.push('tools ' + p.tools.join(', '));
    (p.notes || []).forEach((n) => parts.push(n));
    return parts.length ? ('[user profile] ' + parts.join('; ')).slice(0, 500) : '';
  }

  /** What Save sends for a suggestion, after the user may have edited it. */
  function savePayload(s, title, body) {
    const out = { kind: s.kind, title: String(title).trim(), body: String(body || '').trim() };
    if (s.kind === 'preference') { out.field = s.field || 'notes'; out.value = out.field === 'notes' ? out.title : (s.value || out.title); }
    return out;
  }

  const pure = { NUDGES, diffClass, splitList, splitLines, profileFromForm, profileBrief, savePayload };
  if (typeof module !== 'undefined' && module.exports) { module.exports = pure; return; }

  // -- DOM -------------------------------------------------------------------------
  const api = root.jade;
  const doc = root.document;
  if (!api || !doc) return;
  const J = (root.jadeApp = root.jadeApp || {});
  const $ = (id) => doc.getElementById(id);
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const state = () => (typeof J.getState === 'function' ? J.getState() : {}) || {};
  const rootArg = () => (state().root ? { root: state().root } : {});
  const toast = (t) => { if (typeof J.toast === 'function') J.toast(t); };

  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const say = (node, text, bad) => { node.textContent = text || ''; node.classList.toggle('learn-bad', !!bad); };

  const L = { wantLearned: false, demoData: null };

  // -- settings (Skills > Learned and Settings > General) ----------------------------
  function settingsRows() {
    const rows = [];
    const mk = (label, hint, control) => {
      const r = el('div', 'set-row');
      const t = el('div', 'set-text');
      t.appendChild(el('p', 'set-label', label));
      t.appendChild(el('p', 'set-hint muted small', hint));
      r.appendChild(t); r.appendChild(control);
      return r;
    };
    const msg = el('p', 'learn-msg muted small');
    msg.setAttribute('role', 'status');
    const lab = el('label', 'check');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = true; cb.disabled = true;
    lab.appendChild(cb); lab.appendChild(doc.createTextNode(' On'));
    const sel = el('select', 'field');
    sel.setAttribute('aria-label', 'Memory suggestions');
    NUDGES.forEach(([v, t]) => { const o = el('option', '', t); o.value = String(v); sel.appendChild(o); });
    sel.value = '5'; sel.disabled = true;
    const save = (patch) => call('learnSettings', { ...patch, save: true }).then((r) => { say(msg, 'Saved.'); return r; }).catch((e) => say(msg, e.message, true));
    cb.addEventListener('change', () => save({ auto_skills: cb.checked }));
    sel.addEventListener('change', () => save({ nudge_every: Number(sel.value) }));
    (L.demoData ? Promise.resolve({ settings: { auto_skills: true, nudge_every: 5 } }) : call('learnSettings', {})).then((r) => {
      const s = r.settings || {};
      cb.checked = s.auto_skills !== false; cb.disabled = false;
      sel.value = String(NUDGES.some(([v]) => v === s.nudge_every) ? s.nudge_every : 5); sel.disabled = false;
    }).catch(() => { say(msg, 'The engine is not running, so these cannot change now.'); });
    rows.push(mk('Learn skills from complex tasks', 'After a long task, a fix after failures or a \u201cit worked\u201d, Jade drafts a candidate skill. It stays a candidate until you approve it.', lab));
    rows.push(mk('Memory suggestions', 'How often Jade offers to save a decision, lesson or preference. You always choose Save, Edit or Skip.', sel));
    rows.push(msg);
    return rows;
  }

  // -- Skills > Learned ----------------------------------------------------------------
  function skillsTabs(b) {
    const tabs = el('div', 'tabs learn-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Skills');
    const pane = el('div', 'learn-pane');
    pane.id = 'learn-pane';
    const mk = (id, label) => { const t = el('button', 'tab', label); t.type = 'button'; t.id = 'skills-tab-' + id; t.setAttribute('role', 'tab'); return t; };
    const tInstalled = mk('installed', 'Installed');
    const tLearned = mk('learned', 'Learned');
    tabs.appendChild(tInstalled); tabs.appendChild(tLearned);
    const others = () => Array.from(b.children).filter((c) => c !== tabs && c !== pane);
    b.insertBefore(tabs, b.firstChild);
    b.appendChild(pane);
    function select(id, focus) {
      const learned = id === 'learned';
      [[tInstalled, !learned], [tLearned, learned]].forEach(([t, on]) => { t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus(); });
      others().forEach((c) => { c.hidden = learned; });
      pane.hidden = !learned;
      if (learned) renderLearned(pane, count);
    }
    tabs.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      select(tLearned.getAttribute('aria-selected') === 'true' ? 'installed' : 'learned', true);
    });
    tInstalled.addEventListener('click', () => select('installed'));
    tLearned.addEventListener('click', () => select('learned'));
    function count(n) { tLearned.textContent = n ? `Learned (${n})` : 'Learned'; }
    loadData().then((d) => count((d.candidates || []).length + (d.patches || []).length)).catch(() => {});
    const want = L.wantLearned;
    L.wantLearned = false;
    select(want ? 'learned' : 'installed');
  }

  const loadData = () => (L.demoData ? Promise.resolve(L.demoData) : call('learnCandidates', rootArg()));
  const empty = (title, text) => { const d = el('div', 'learn-empty'); d.appendChild(el('p', 'learn-empty-title', title)); d.appendChild(el('p', 'muted', text)); return d; };

  async function renderLearned(pane, setCount) {
    pane.textContent = '';
    if (!state().root && !L.demoData) { pane.appendChild(empty('Choose a project first', 'Learned skills are kept per project. Pick a folder in the sidebar, then come back.')); return; }
    settingsRows().forEach((r) => pane.appendChild(r));
    const body = el('div', 'learn-body');
    pane.appendChild(body);
    body.appendChild(el('p', 'muted', 'Reading what Jade learned\u2026'));
    let data;
    try { data = await loadData(); } catch (e) { body.textContent = ''; body.appendChild(empty('Could not read what Jade learned', e.message)); return; }
    body.textContent = '';
    const cands = data.candidates || [];
    const patches = data.patches || [];
    if (setCount) setCount(cands.length + patches.length);
    const refresh = () => renderLearned(pane, setCount);
    body.appendChild(el('h2', 'learn-h', 'Candidate skills'));
    body.appendChild(el('p', 'muted small', 'Drafted from your sessions into .jade/skills/candidates. Not active until you approve.'));
    if (!cands.length) body.appendChild(empty('No candidates yet', 'After a complex task Jade drafts a reusable skill here for you to review.'));
    cands.forEach((c) => body.appendChild(candidateCard(c, refresh)));
    body.appendChild(el('h2', 'learn-h', 'Proposed skill patches'));
    body.appendChild(el('p', 'muted small', 'Changes Jade proposes to a skill that hit problems. Skills outside .jade/skills are never edited; approving saves an updated copy in .jade/skills.'));
    if (!patches.length) body.appendChild(empty('No patches waiting', 'When a skill was used in a run that hit problems, Jade proposes a fix here.'));
    patches.forEach((p) => body.appendChild(patchCard(p, refresh)));
  }

  function afterChange(refresh, text) {
    toast(text);
    L.wantLearned = true; // the Skills page redraws its Installed list so a newly approved skill shows up
    const rescan = Array.from(doc.querySelectorAll('.page-toolbar .btn')).find((x) => x.textContent === 'Rescan');
    if (rescan && !L.demoData) rescan.click(); else refresh();
  }

  function candidateCard(c, refresh) {
    const card = el('article', 'learn-cand');
    const top = el('div', 'learn-top');
    top.appendChild(el('h3', 'learn-name', c.name));
    top.appendChild(el('span', 'st st-warn', 'candidate'));
    top.appendChild(el('span', 'st st-idle', c.scope));
    if (c.created) top.appendChild(el('time', 'mem-date', c.created));
    card.appendChild(top);
    card.appendChild(el('p', 'learn-desc', c.description || 'No description.'));
    if (c.triggers) card.appendChild(el('p', 'mem-meta', 'triggers: ' + c.triggers));
    const pre = el('pre', 'learn-pre', c.text || '');
    pre.hidden = true;
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', 'SKILL.md of ' + c.name);
    const show = el('button', 'link-btn', 'Show SKILL.md');
    show.type = 'button'; show.setAttribute('aria-expanded', 'false');
    show.addEventListener('click', () => { pre.hidden = !pre.hidden; show.textContent = pre.hidden ? 'Show SKILL.md' : 'Hide SKILL.md'; show.setAttribute('aria-expanded', String(!pre.hidden)); });
    card.appendChild(show); card.appendChild(pre);
    const msg = el('p', 'learn-msg small'); msg.setAttribute('role', 'status');
    const actions = el('div', 'learn-actions');
    const key = { name: c.name, scope: c.scope, ...rootArg() };
    const approve = button('Approve', 'btn-primary', async () => {
      approve.disabled = true;
      try { if (!L.demoData) await call('learnApprove', key); afterChange(refresh, `Approved ${c.name}. It is active now.`); } catch (e) { say(msg, e.message, true); approve.disabled = false; }
    });
    const edit = button('Edit', 'btn-ghost', () => openEditor());
    const reject = button('Reject', 'btn-ghost', async () => {
      reject.disabled = true;
      try { if (!L.demoData) await call('learnReject', key); afterChange(refresh, `Rejected ${c.name}.`); } catch (e) { say(msg, e.message, true); reject.disabled = false; }
    });
    [approve, edit, reject].forEach((x) => actions.appendChild(x));
    card.appendChild(actions); card.appendChild(msg);
    function openEditor() {
      const ed = el('div', 'learn-editor');
      const l = el('label', 'sr-only', 'SKILL.md text'); l.htmlFor = 'learn-ed-' + c.name;
      const ta = el('textarea', 'field learn-text'); ta.id = 'learn-ed-' + c.name; ta.value = c.text || ''; ta.rows = 16; ta.maxLength = 60000; ta.spellcheck = false;
      const row = el('div', 'learn-actions');
      const save = button('Save changes', 'btn-primary', async () => {
        save.disabled = true;
        try { if (!L.demoData) await call('learnEdit', { ...key, text: ta.value }); c.text = ta.value; pre.textContent = ta.value; ed.remove(); actions.hidden = false; say(msg, 'Saved. Still a candidate.'); } catch (e) { say(msg, e.message, true); }
        save.disabled = false;
      });
      const cancel = button('Cancel', 'btn-ghost', () => { ed.remove(); actions.hidden = false; });
      row.appendChild(save); row.appendChild(cancel);
      ed.appendChild(l); ed.appendChild(ta); ed.appendChild(row);
      actions.hidden = true;
      card.insertBefore(ed, msg);
      ta.focus();
    }
    return card;
  }

  function patchCard(p, refresh) {
    const card = el('article', 'learn-cand');
    const top = el('div', 'learn-top');
    top.appendChild(el('h3', 'learn-name', p.skill));
    top.appendChild(el('span', 'st st-warn', 'patch'));
    if (p.created) top.appendChild(el('time', 'mem-date', p.created));
    card.appendChild(top);
    card.appendChild(el('p', 'learn-desc', p.reason || 'Proposed change.'));
    const diff = el('pre', 'learn-diff');
    diff.tabIndex = 0;
    diff.setAttribute('aria-label', 'Diff for ' + p.skill);
    (p.diff || []).forEach((ln) => { const s = el('span', 'd-line ' + diffClass(ln), ln); diff.appendChild(s); diff.appendChild(doc.createTextNode('\n')); });
    card.appendChild(diff);
    const msg = el('p', 'learn-msg small'); msg.setAttribute('role', 'status');
    const actions = el('div', 'learn-actions');
    const key = { id: p.id, ...rootArg() };
    const approve = button('Approve patch', 'btn-primary', async () => {
      approve.disabled = true;
      try { if (!L.demoData) await call('skillPatchApprove', key); afterChange(refresh, `Patched ${p.skill}.`); } catch (e) { say(msg, e.message, true); approve.disabled = false; }
    });
    const reject = button('Reject', 'btn-ghost', async () => {
      reject.disabled = true;
      try { if (!L.demoData) await call('skillPatchReject', key); afterChange(refresh, 'Patch rejected.'); } catch (e) { say(msg, e.message, true); reject.disabled = false; }
    });
    actions.appendChild(approve); actions.appendChild(reject);
    card.appendChild(actions); card.appendChild(msg);
    return card;
  }

  // -- Memory > You ---------------------------------------------------------------------------------
  function memoryYou(b) {
    const sec = el('section', 'learn-you');
    sec.setAttribute('aria-labelledby', 'learn-you-title');
    const h = el('h2', 'learn-h', 'You'); h.id = 'learn-you-title';
    sec.appendChild(h);
    sec.appendChild(el('p', 'muted small', 'What Jade has learned about how you like to work. Edit it any time. A short summary goes into every new session.'));
    const form = el('form', 'learn-form');
    const field = (id, label, node) => { const w = el('div', 'learn-field'); const l = el('label', 'label', label); l.htmlFor = id; node.id = id; w.appendChild(l); w.appendChild(node); form.appendChild(w); return node; };
    const input = (max, ph) => { const i = el('input', 'field'); i.type = 'text'; i.maxLength = max; i.placeholder = ph; i.autocomplete = 'off'; return i; };
    const lang = field('you-language', 'Language', input(40, 'for example pt-BR'));
    const style = field('you-style', 'Style', input(80, 'for example short, direct answers'));
    const tools = field('you-tools', 'Tools (comma separated)', input(400, 'pnpm, gh'));
    const notes = field('you-notes', 'Notes (one per line)', Object.assign(el('textarea', 'field learn-notes'), { rows: 3, maxLength: 4000 }));
    const prev = el('p', 'mem-meta learn-prev');
    const msg = el('p', 'learn-msg small'); msg.setAttribute('role', 'status');
    const row = el('div', 'learn-actions');
    const save = button('Save', 'btn-primary');
    save.type = 'submit';
    row.appendChild(save);
    form.appendChild(prev); form.appendChild(row); form.appendChild(msg);
    sec.appendChild(form);
    b.insertBefore(sec, b.firstChild);
    const read = () => profileFromForm({ language: lang.value, style: style.value, tools: tools.value, notes: notes.value });
    const fill = (p) => { lang.value = p.language || ''; style.value = p.style || ''; tools.value = (p.tools || []).join(', '); notes.value = (p.notes || []).join('\n'); show(); };
    const show = () => { prev.textContent = profileBrief(read()) || 'Nothing here yet, so nothing is added to the prompt.'; };
    form.addEventListener('input', show);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      save.disabled = true;
      try { const r = L.demoProfile ? { profile: read() } : await call('profileSet', { profile: read() }); fill(r.profile); say(msg, 'Saved. New sessions use it.'); } catch (err) { say(msg, err.message, true); }
      save.disabled = false;
    });
    (L.demoProfile ? Promise.resolve({ profile: L.demoProfile }) : call('profileGet', {})).then((r) => fill(r.profile)).catch((err) => { say(msg, 'Could not read your profile: ' + err.message, true); });
  }

  // -- "Save to memory?" card in the chat ------------------------------------------------------------
  function suggestCard(s) {
    const card = el('div', 'learn-card');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', 'Save to memory?');
    const head = el('div', 'learn-card-head');
    head.appendChild(el('span', 'label', 'Save to memory?'));
    head.appendChild(el('span', 'st st-idle', KIND_LABEL[s.kind] || s.kind));
    card.appendChild(head);
    const title = el('p', 'learn-card-title', s.title);
    const body = el('p', 'learn-card-body muted small', s.body || '');
    card.appendChild(title);
    if (s.body && s.body !== s.title) card.appendChild(body);
    const msg = el('p', 'learn-msg small'); msg.setAttribute('role', 'status');
    const actions = el('div', 'learn-actions');
    let ti = null, bi = null;
    const doSave = async () => {
      const payload = savePayload(s, ti ? ti.value : s.title, bi ? bi.value : s.body);
      if (!payload.title) { say(msg, 'Add a title first.', true); return; }
      save.disabled = true;
      try {
        const r = L.demoData ? { saved_to: s.kind === 'preference' ? 'profile' : 'memory' } : await call('memorySave', { ...rootArg(), ...payload });
        actions.remove(); if (ti) { ti.parentNode.remove(); }
        say(msg, r.saved_to === 'profile' ? 'Saved to your profile.' : 'Saved to memory.');
        card.classList.add('done');
      } catch (e) { say(msg, e.message, true); save.disabled = false; }
    };
    const save = button('Save', 'btn-primary', doSave);
    const edit = button('Edit', 'btn-ghost', () => {
      if (ti) return;
      const w = el('div', 'learn-editor');
      ti = el('input', 'field'); ti.type = 'text'; ti.maxLength = 200; ti.value = s.title; ti.setAttribute('aria-label', 'Title');
      bi = el('textarea', 'field'); bi.rows = 3; bi.maxLength = 2000; bi.value = s.body || ''; bi.setAttribute('aria-label', 'Details');
      w.appendChild(ti); if (s.kind !== 'preference') w.appendChild(bi);
      card.insertBefore(w, actions);
      ti.focus();
    });
    const skip = button('Skip', 'btn-ghost', () => card.remove());
    [save, edit, skip].forEach((x) => actions.appendChild(x));
    card.appendChild(actions); card.appendChild(msg);
    return card;
  }

  function addToChat(node) {
    const chat = $('chat');
    if (!chat) return;
    const e = $('empty'); if (e) e.hidden = true;
    chat.appendChild(node);
    chat.scrollTop = chat.scrollHeight;
  }

  function infoCard(text, action, onAction) {
    const card = el('div', 'learn-card learn-note');
    card.appendChild(el('p', 'learn-card-title', text));
    const row = el('div', 'learn-actions');
    row.appendChild(button(action, 'btn-ghost', () => { onAction(); card.remove(); }));
    row.appendChild(button('Dismiss', 'btn-ghost', () => card.remove()));
    card.appendChild(row);
    return card;
  }

  function onEvent(ev) {
    if (!ev || typeof ev.event !== 'string') return;
    if (ev.event === 'memory_suggest') (ev.suggestions || []).slice(0, 4).forEach((s) => { if (s && s.title) addToChat(suggestCard(s)); });
    else if (ev.event === 'learn_candidate') addToChat(infoCard(`Jade drafted a skill from this task: ${ev.name}. It is a candidate until you approve it.`, 'Review', () => { L.wantLearned = true; if (J.openPage) J.openPage('skills'); }));
    else if (ev.event === 'skill_patch_proposed') addToChat(infoCard(`Jade proposes a fix to the skill ${ev.skill}, which hit problems in this run.`, 'Review', () => { L.wantLearned = true; if (J.openPage) J.openPage('skills'); }));
  }
  if (typeof J.on === 'function') J.on('event', onEvent);

  // evidence tour only: fixed sample data, no engine request
  function demo(d) { L.demoData = d && d.learned ? d.learned : null; L.demoProfile = d && d.profile ? d.profile : null; }

  J.learn = { skillsTabs, memoryYou, settingsRows, suggestCard, addToChat, onEvent, demo, ...pure };
})(typeof window !== 'undefined' ? window : globalThis);
