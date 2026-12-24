/* Jade Desktop: conversation branches. "Edit" on a user message opens an inline editor; saving it keeps the old continuation as one
   branch and sends the edited message as another. A "< 1/2 >" control on the message switches between them. The chat keeps the
   parked branch's nodes aside; the engine parks and restores its own thread (branch_fork / branch_switch).
   State and rules: branches-core.js. Every node is built with textContent. */
(function () {
  'use strict';
  const B = window.jadeBranches;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!B || !api) return;
  const chat = document.getElementById('chat');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  let state = B.initial();
  let dom = {}; // "turn:variant" -> the nodes of that continuation while it is parked
  let working = false;
  const reduce = (a) => { state = B.reduce(state, a); };
  const userNode = (turn) => chat.querySelector(`.msg-user[data-turn="${turn}"]`);
  const nodesFrom = (node) => { const out = []; for (let n = node; n; n = n.nextElementSibling) out.push(n); return out; };

  // -- the < 1/2 > control ----------------------------------------------------------------------------------------------------------
  function decorate() {
    chat.querySelectorAll('.msg-user[data-turn]').forEach((m) => {
      const old = m.querySelector('.br-nav');
      if (old) old.remove();
      const turn = Number(m.dataset.turn);
      if (!B.group(state, turn)) return;
      const nav = el('div', 'br-nav');
      nav.setAttribute('role', 'group');
      nav.setAttribute('aria-label', 'Versions of this message');
      const mk = (txt, dir, label) => {
        const b = el('button', 'br-btn', txt);
        b.type = 'button';
        b.setAttribute('aria-label', label);
        b.disabled = working || !B.canMove(state, turn, dir);
        b.addEventListener('click', () => go(turn, B.group(state, turn).active + dir));
        return b;
      };
      nav.appendChild(mk('\u2039', -1, 'Previous version of this message'));
      const lab = el('span', 'br-label', B.label(state, turn));
      lab.setAttribute('aria-live', 'polite');
      nav.appendChild(lab);
      nav.appendChild(mk('\u203a', 1, 'Next version of this message'));
      const col = m.querySelector('.msg-col') || m;
      col.insertBefore(nav, col.firstChild.nextSibling);
    });
  }

  async function go(turn, to) {
    if (working) return;
    const st = hub.getState();
    if (st.busy) { toast('Jade is working. Stop it first, then switch.'); return; }
    const g = B.group(state, turn);
    if (!g || to === g.active || to < 0 || to >= g.variants.length) return;
    working = true;
    decorate();
    try {
      const was = g.active;
      const r = await call('branchSwitch', { turn, to: B.parkedTail(state, turn, to) });
      const mine = userNode(turn);
      if (mine) { dom[`${turn}:${was}`] = nodesFrom(mine); dom[`${turn}:${was}`].forEach((n) => n.remove()); }
      (dom[`${turn}:${to}`] || []).forEach((n) => chat.appendChild(n));
      delete dom[`${turn}:${to}`];
      reduce({ type: 'select', turn, to });
      reduce({ type: 'tail', turn, index: was, tail: r.tail });
      reduce({ type: 'taken', turn, index: to });
      if (hub.shell && hub.shell.lib) { /* sessions list unchanged: the same history file keeps the branch in use */ }
      chat.scrollTop = chat.scrollHeight;
    } catch (e) { toast(e.message); }
    working = false;
    decorate();
  }

  // -- editing -----------------------------------------------------------------------------------------------------------------------
  function edit(node, text) {
    if (!node || !node.dataset || node.dataset.turn === undefined) return false; // not a message of this chat thread: the old behavior
    const st = hub.getState();
    if (!st.session || hub.state.viewing) return false;
    if (st.busy) { toast('Jade is working. Stop it first, then edit.'); return true; }
    const col = node.querySelector('.msg-col');
    const bubble = col && col.querySelector('.bubble');
    if (!bubble || col.querySelector('.br-edit')) return true;
    const turn = Number(node.dataset.turn);
    const box = el('div', 'br-edit');
    const ta = el('textarea', 'br-text');
    ta.value = text;
    ta.rows = Math.min(10, Math.max(3, text.split('\n').length + 1));
    ta.maxLength = 20000;
    ta.setAttribute('aria-label', 'Edit message');
    const row = el('div', 'br-row');
    row.appendChild(el('p', 'br-note muted small', 'The old answer stays as the other version of this message.'));
    const cancel = el('button', 'btn btn-ghost btn-sm', 'Cancel');
    cancel.type = 'button';
    const save = el('button', 'btn btn-primary btn-sm', 'Save as new branch');
    save.type = 'button';
    row.appendChild(cancel);
    row.appendChild(save);
    box.appendChild(ta);
    box.appendChild(row);
    bubble.hidden = true;
    col.insertBefore(box, bubble.nextSibling);
    ta.focus();
    const close = () => { box.remove(); bubble.hidden = false; };
    cancel.addEventListener('click', close);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save.click(); }
    });
    save.addEventListener('click', async () => {
      const next = ta.value.trim();
      if (!next) { toast('Write the message first.'); return; }
      if (next === text.trim()) { close(); return; }
      save.disabled = true;
      await fork(node, turn, text, next);
      if (box.isConnected) close();
    });
    return true;
  }

  async function fork(node, turn, oldText, newText) {
    if (working) return;
    working = true;
    try {
      const was = B.group(state, turn) ? B.group(state, turn).active : 0;
      const r = await call('branchFork', { turn });
      dom[`${turn}:${was}`] = nodesFrom(node);
      dom[`${turn}:${was}`].forEach((n) => n.remove());
      reduce({ type: 'fork', turn, oldText, newText });
      reduce({ type: 'tail', turn, index: was, tail: r.tail });
      working = false;
      if (hub.actions && hub.actions.sendText) await hub.actions.sendText(newText);
    } catch (e) { toast(e.message); }
    working = false;
    decorate();
  }

  // -- numbering: the engine says which message a send was ---------------------------------------------------------------------------------
  hub.on('event', (ev) => {
    if (ev.event !== 'turn') return;
    const untagged = Array.from(chat.querySelectorAll('.msg-user:not([data-turn]):not(.pending)')).pop();
    if (untagged) { untagged.dataset.turn = String(ev.index); decorate(); }
  });
  hub.on('chat:clear', () => { state = B.initial(); dom = {}; working = false; });

  hub.branches = { edit, state: () => state, go };
}());
