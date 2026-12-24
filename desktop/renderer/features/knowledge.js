/* Jade Desktop: Project settings. Per project (Projects rail > project menu > Project settings): custom instructions and a few
   knowledge files (docs, specs). Every chat that starts in that project, or in one of its worktrees, gets them as one compact block
   in its prompt. The dialog shows the size limit, what is included in full, trimmed or left out, and the exact text that is sent.
   The text lives in the main process (settings file); this page only holds what the dialog shows. Nodes are built with textContent. */
(function () {
  'use strict';
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!api || typeof api.knowledgeGet !== 'function') return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const STATE = { full: 'in full', trimmed: 'trimmed to fit', omitted: 'left out (no room)' };

  async function open(project) {
    let view;
    try { view = await call('knowledgeGet', { root: project.path }); } catch (e) { toast(e.message); return; }
    const dlg = el('dialog', 'kn-dialog');
    dlg.setAttribute('aria-labelledby', 'kn-title');
    const form = el('form', 'kn-form');
    form.method = 'dialog';
    form.appendChild(el('h2', 'kn-title', 'Project settings'));
    form.lastChild.id = 'kn-title';
    form.appendChild(el('p', 'muted small kn-lead', `${project.name}: what Jade knows about this project in every chat that starts here, including its workspaces.`));

    const on = el('label', 'kn-on');
    const onBox = el('input'); onBox.type = 'checkbox'; onBox.checked = view.enabled;
    on.appendChild(onBox); on.appendChild(el('span', '', ' Use these instructions and files'));
    form.appendChild(on);

    const insLabel = el('label', 'kn-label', 'Custom instructions');
    insLabel.htmlFor = 'kn-ins';
    const ins = el('textarea', 'kn-ins'); ins.id = 'kn-ins'; ins.rows = 6; ins.maxLength = view.limits.instructions; ins.value = view.instructions;
    ins.placeholder = 'How to work in this project: stack, naming, what to avoid, who reviews.';
    const count = el('span', 'kn-count muted small');
    const insHead = el('div', 'kn-row'); insHead.appendChild(insLabel); insHead.appendChild(count);
    form.appendChild(insHead); form.appendChild(ins);

    const filesHead = el('div', 'kn-row');
    filesHead.appendChild(el('span', 'kn-label', 'Knowledge files'));
    const add = el('button', 'btn btn-ghost btn-sm', 'Add files\u2026'); add.type = 'button';
    filesHead.appendChild(add);
    form.appendChild(filesHead);
    const files = el('ul', 'kn-files');
    form.appendChild(files);

    const meter = el('div', 'kn-meter'); meter.setAttribute('role', 'progressbar'); meter.setAttribute('aria-label', 'Space used in each chat');
    const fill = el('span', 'kn-fill'); meter.appendChild(fill);
    const meterText = el('p', 'muted small kn-meter-text');
    form.appendChild(meter); form.appendChild(meterText);
    const inc = el('ul', 'kn-included'); form.appendChild(inc);
    const det = el('details', 'kn-preview');
    det.appendChild(el('summary', '', 'Show the exact text sent'));
    const pre = el('pre', 'kn-pre'); det.appendChild(pre);
    form.appendChild(det);
    const msg = el('p', 'kn-msg small'); msg.setAttribute('role', 'status'); form.appendChild(msg);

    const row = el('div', 'kn-actions');
    const close = el('button', 'btn btn-ghost', 'Close'); close.type = 'button';
    const save = el('button', 'btn btn-primary', 'Save instructions'); save.type = 'button';
    row.appendChild(close); row.appendChild(save);
    form.appendChild(row);
    dlg.appendChild(form);
    document.body.appendChild(dlg);

    function paint() {
      count.textContent = `${ins.value.length} / ${view.limits.instructions}`;
      files.textContent = '';
      if (!view.files.length) files.appendChild(el('li', 'kn-none muted small', `No files yet. Add up to ${view.limits.files} text files (md, txt, json, code), each up to ${Math.round(view.limits.fileBytes / 1000)} KB.`));
      view.files.forEach((f) => {
        const li = el('li', 'kn-file');
        const cb = el('input'); cb.type = 'checkbox'; cb.checked = f.enabled; cb.setAttribute('aria-label', 'Include ' + f.name);
        cb.addEventListener('change', () => act({ type: 'toggleFile', id: f.id, value: cb.checked }));
        li.appendChild(cb);
        li.appendChild(el('span', 'kn-fname', f.name));
        li.appendChild(el('span', 'muted small', f.chars + ' chars'));
        const rm = el('button', 'btn btn-ghost btn-sm', 'Remove'); rm.type = 'button';
        rm.setAttribute('aria-label', 'Remove ' + f.name);
        rm.addEventListener('click', () => act({ type: 'removeFile', id: f.id }));
        li.appendChild(rm);
        files.appendChild(li);
      });
      const pct = Math.min(100, Math.round((view.used / view.limit) * 100));
      fill.style.width = pct + '%';
      fill.classList.toggle('full', pct >= 90);
      meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', String(view.limit)); meter.setAttribute('aria-valuenow', String(view.used));
      meterText.textContent = view.enabled ? `${view.used} of ${view.limit} characters go into each chat.` : 'Turned off: nothing is added to the chats of this project.';
      inc.textContent = '';
      view.items.forEach((i) => inc.appendChild(el('li', 'kn-inc kn-' + i.state, `${i.name}: ${STATE[i.state]}`)));
      pre.textContent = view.preview || '(nothing is sent)';
      onBox.checked = view.enabled;
    }
    async function act(action) {
      try { view = await call('knowledgeAction', { root: project.path, action }); msg.textContent = ''; paint(); } catch (e) { msg.textContent = e.message; }
    }
    ins.addEventListener('input', () => { count.textContent = `${ins.value.length} / ${view.limits.instructions}`; });
    onBox.addEventListener('change', () => act({ type: 'setEnabled', value: onBox.checked }));
    save.addEventListener('click', async () => { await act({ type: 'setInstructions', text: ins.value }); if (!msg.textContent) { msg.textContent = 'Saved. New chats in this project use it.'; } });
    add.addEventListener('click', async () => {
      try { view = await call('knowledgeAddFiles', { root: project.path }); msg.textContent = (view.errors || []).join(' ') ; paint(); } catch (e) { msg.textContent = e.message; }
    });
    close.addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => dlg.remove());
    paint();
    dlg.showModal();
    ins.focus();
  }

  (hub.projectMenu = hub.projectMenu || []).push((p) => ({ label: 'Project settings\u2026', run: () => open(p) }));
  hub.knowledge = { open };
}());
