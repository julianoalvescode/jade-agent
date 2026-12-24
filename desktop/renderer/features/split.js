/* Jade Desktop: split panes. The main area can hold several panes side by side or stacked: the chat (with its message box), the
   terminal, the preview, the changes (a diff browser) and any pane another feature file registers with
   window.jadeApp.panes.register(kind, factory, { label }). The rules live in layout-core.js (pure, tested); this file draws them.
   Drag a divider to resize it, drag a pane's tab onto an edge of another pane to split there (the middle swaps them).
   Keyboard: Ctrl+\ splits the focused pane (Ctrl+Shift+\ splits it downwards), Ctrl+Alt+arrows move the focus.
   The layout is saved per workspace (or per project folder when there is no workspace). Every node is built with textContent. */
(function (root, factory) {
  'use strict';
  const core = typeof window !== 'undefined' && window.jadeLayout ? window.jadeLayout : require('./layout-core.js');
  const lib = factory(core);
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function (L) {
  'use strict';

  const KEY_PREFIX = 'jade.layout.';
  const DEFAULT_SPLIT_KINDS = ['terminal', 'changes', 'preview'];

  /** The kind a new split should show: the first built-in one not on screen yet, else another changes view. */
  function nextKind(state, kinds) {
    const used = new Set(L.leaves(state.tree).map((l) => l.kind));
    return DEFAULT_SPLIT_KINDS.find((k) => kinds.includes(k) && !used.has(k)) || (kinds.includes('changes') ? 'changes' : kinds.find((k) => k !== 'chat' && !(L.SINGLE.has(k) && used.has(k))) || null);
  }
  /** Structure of a tree without the ratios: when it does not change, a resize only moves the dividers. */
  function shape(n) { return n.t === 'leaf' ? `${n.id}:${n.kind}` : `(${n.id}${n.dir} ${shape(n.a)} ${shape(n.b)})`; }
  const layoutKey = (ws, root) => KEY_PREFIX + (ws ? 'ws:' + ws : 'root:' + String(root || '').toLowerCase());
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

  const lib = { nextKind, shape, layoutKey };

  lib.mount = function mount(win, doc) {
    const hub = win.jadeApp = win.jadeApp || {};
    const api = win.jade;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const main = doc.getElementById('main');
    const chat = doc.getElementById('chat');
    if (!main || !chat) return;

    // -- registry ----------------------------------------------------------------------------------------------------------
    const kinds = {}; // kind -> { factory, label }
    function register(kind, factory, opts) {
      if (typeof kind !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(kind) || typeof factory !== 'function') throw new Error('panes.register(kind, factory): a lowercase kind and a function');
      kinds[kind] = { factory, label: (opts && opts.label) || cap(kind) };
      if (S.active) draw();
    }
    const kindList = () => Object.keys(kinds);

    // -- state --------------------------------------------------------------------------------------------------------------
    const S = { layout: L.initial(), key: null, active: false, shape: '', leaves: {}, seq: 0 };
    const store = {
      get: (k) => { try { return win.localStorage.getItem(k); } catch { return null; } },
      set: (k, v) => { try { win.localStorage.setItem(k, v); } catch { /* storage is optional */ } },
    };
    const host = el('div', 'sp-host');
    host.id = 'split-host';
    host.hidden = true;
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', 'Panes');
    main.insertBefore(host, chat);
    const past = doc.getElementById('past');
    const composer = doc.getElementById('composer');

    function activeKey() {
      const st = hub.getState ? hub.getState() : {};
      const ws = hub.workspaces && hub.workspaces.activeId ? hub.workspaces.activeId() : null;
      return layoutKey(ws, st.root);
    }
    function dispatch(action) {
      const next = L.reduce(S.layout, action);
      if (next === S.layout) return false;
      S.layout = next;
      if (S.key) store.set(S.key, L.serialize(next));
      draw();
      return true;
    }
    function loadFor(key) {
      if (key === S.key) return;
      S.key = key;
      const saved = store.get(key);
      S.layout = saved ? L.parse(saved, (k) => k === 'chat' || kinds[k]) : L.initial();
      draw();
    }

    // -- panes ------------------------------------------------------------------------------------------------------------
    const chatFactory = (body) => {
      body.classList.add('sp-chatbody');
      body.appendChild(chat);
      if (past) body.appendChild(past);
      if (composer) body.appendChild(composer);
      return { destroy() { /* put back by restoreChat() */ }, focus() { const i = doc.getElementById('composer-input'); if (i) i.focus(); } };
    };
    function restoreChat() {
      host.after(chat);
      if (past) chat.after(past);
      if (composer) (past || chat).after(composer);
    }
    const tabFactory = (id, note) => (body) => {
      const tab = hub.panelTabs ? hub.panelTabs().find((t) => t.id === id) : null;
      if (!tab) { body.appendChild(el('p', 'sp-note', note)); return null; }
      tab.render(body);
      return { destroy() { tab.hide(); } };
    };
    function changesPane(body) {
      const wrap = el('div', 'sp-changes');
      const bar = el('div', 'sp-changes-bar');
      const sum = el('span', 'sp-changes-sum', 'Loading\u2026');
      const refresh = el('button', 'btn btn-ghost btn-sm', 'Refresh'); refresh.type = 'button';
      bar.appendChild(sum); bar.appendChild(refresh);
      const list = el('ul', 'sp-files');
      const diff = el('pre', 'sp-diff'); diff.tabIndex = 0; diff.hidden = true;
      wrap.appendChild(bar); wrap.appendChild(list); wrap.appendChild(diff);
      body.appendChild(wrap);
      let gone = false;
      let sel = '';
      const kindOf = (ln) => (ln.startsWith('+') && !ln.startsWith('+++') ? 'add' : (ln.startsWith('-') && !ln.startsWith('---') ? 'del' : (ln.startsWith('@@') ? 'hunk' : '')));
      async function showDiff(file) {
        sel = file; diff.hidden = false; diff.textContent = 'Loading\u2026';
        const r = await api.changes({ file });
        if (gone || sel !== file) return;
        diff.textContent = '';
        if (!r || !r.ok) { diff.textContent = (r && r.error) || 'Could not read the diff.'; return; }
        (r.value.diff || []).forEach((ln) => diff.appendChild(el('span', 'sp-ln ' + kindOf(ln), ln || ' ')));
        if (!(r.value.diff || []).length) diff.textContent = 'No diff to show (binary or empty file).';
      }
      async function load() {
        const r = await api.changes({});
        if (gone) return;
        list.textContent = '';
        if (!r || !r.ok) { sum.textContent = (r && r.error) || 'Start a chat to see changes.'; return; }
        const v = r.value;
        if (v.git === false) {
          sum.textContent = 'Not a git repository';
          const holder = el('li', 'sp-repos'); list.appendChild(holder);
          if (hub.workspaces && hub.workspaces.repoBlock) hub.workspaces.repoBlock(holder);
          return;
        }
        sum.textContent = v.files.length ? `${v.files.length} file${v.files.length === 1 ? '' : 's'} \u00b7 ${v.summary || ''}` : 'No changes';
        v.files.forEach((f) => {
          const li = el('li');
          const b = el('button', 'sp-file'); b.type = 'button';
          b.appendChild(el('span', 'sp-letter l-' + (f.letter === '?' ? 'q' : f.letter.toLowerCase()), f.letter));
          b.appendChild(el('span', 'sp-fname', f.path));
          if (f.added || f.deleted) b.appendChild(el('span', 'sp-num', `+${f.added || 0} -${f.deleted || 0}`));
          b.addEventListener('click', () => showDiff(f.path));
          li.appendChild(b); list.appendChild(li);
        });
      }
      refresh.addEventListener('click', () => load());
      load();
      const timer = win.setInterval(() => { if (!doc.hidden && !diff.matches(':focus-within')) load(); }, 5000);
      return { destroy() { gone = true; win.clearInterval(timer); } };
    }
    register('chat', chatFactory, { label: 'Chat' });
    register('terminal', tabFactory('terminal', 'The terminal is not available in this window.'), { label: 'Terminal' });
    register('preview', tabFactory('preview', 'The preview is not available in this window.'), { label: 'Preview' });
    register('changes', changesPane, { label: 'Changes' });

    // -- drawing -----------------------------------------------------------------------------------------------------------
    function leafNode(leaf) {
      let rec = S.leaves[leaf.id];
      if (rec && rec.kind !== leaf.kind) { destroyLeaf(leaf.id); rec = null; }
      if (!rec) {
        const node = el('section', 'sp-leaf');
        node.dataset.leaf = leaf.id;
        node.tabIndex = -1;
        const head = el('header', 'sp-head');
        head.draggable = true;
        head.title = 'Drag onto the edge of another pane to split there';
        const tab = el('span', 'sp-tab', '');
        head.appendChild(tab);
        const sel = el('select', 'sp-kind'); sel.setAttribute('aria-label', 'Pane type');
        head.appendChild(sel);
        const acts = el('span', 'sp-acts');
        const mk = (t, label, fn) => { const b = el('button', 'sp-btn', t); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); acts.appendChild(b); return b; };
        mk('\u25eb', 'Split to the right', () => splitFocus(leaf.id, 'right'));
        mk('\u2b12', 'Split below', () => splitFocus(leaf.id, 'bottom'));
        const close = mk('\u00d7', 'Close this pane', () => dispatch({ type: 'close', leaf: leaf.id }));
        head.appendChild(acts);
        const body = el('div', 'sp-body');
        const zone = el('div', 'sp-zone'); zone.hidden = true;
        node.appendChild(head); node.appendChild(body); node.appendChild(zone);
        node.addEventListener('pointerdown', () => { if (S.layout.focus !== leaf.id) dispatch({ type: 'focus', leaf: leaf.id }); }, true);
        node.addEventListener('focusin', () => { if (S.layout.focus !== leaf.id) dispatch({ type: 'focus', leaf: leaf.id }); });
        sel.addEventListener('change', () => dispatch({ type: 'kind', leaf: leaf.id, kind: sel.value }));
        wireDrag(node, head, zone, leaf.id);
        const def = kinds[leaf.kind];
        let inst = null;
        try { inst = def ? def.factory(body, { leaf: leaf.id, kind: leaf.kind, key: S.key }) : null; } catch (e) { body.appendChild(el('p', 'sp-note', 'This pane failed to open: ' + (e && e.message))); }
        if (!def) body.appendChild(el('p', 'sp-note', 'No pane of type "' + leaf.kind + '" is registered in this window.'));
        rec = S.leaves[leaf.id] = { kind: leaf.kind, node, tab, sel, close, body, inst };
      }
      rec.tab.textContent = (kinds[leaf.kind] && kinds[leaf.kind].label) || cap(leaf.kind);
      rec.sel.hidden = leaf.kind === 'chat';
      rec.tab.hidden = leaf.kind !== 'chat';
      rec.close.hidden = leaf.kind === 'chat';
      if (leaf.kind !== 'chat') {
        rec.sel.textContent = '';
        kindList().filter((k) => k !== 'chat' && (k === leaf.kind || !L.SINGLE.has(k) || !L.leaves(S.layout.tree).some((x) => x.kind === k))).forEach((k) => {
          const o = el('option', '', kinds[k].label); o.value = k; rec.sel.appendChild(o);
        });
        rec.sel.value = leaf.kind;
      }
      rec.node.classList.toggle('focus', S.layout.focus === leaf.id);
      return rec.node;
    }
    function destroyLeaf(id) {
      const rec = S.leaves[id];
      if (!rec) return;
      try { if (rec.inst && rec.inst.destroy) rec.inst.destroy(); } catch { /* a pane must not break the others */ }
      if (rec.kind !== 'chat') rec.node.remove();
      delete S.leaves[id];
    }
    function splitNode(n) {
      if (n.t === 'leaf') return leafNode(n);
      const box = el('div', 'sp-split ' + n.dir);
      box.dataset.split = n.id;
      const a = splitNode(n.a);
      const b = splitNode(n.b);
      a.style.flex = `${n.ratio} 1 0`;
      b.style.flex = `${1 - n.ratio} 1 0`;
      const g = el('div', 'sp-gutter');
      g.tabIndex = 0;
      g.setAttribute('role', 'separator');
      g.setAttribute('aria-orientation', n.dir === 'row' ? 'vertical' : 'horizontal');
      g.setAttribute('aria-label', 'Resize panes');
      g.setAttribute('aria-valuemin', '15'); g.setAttribute('aria-valuemax', '85'); g.setAttribute('aria-valuenow', String(Math.round(n.ratio * 100)));
      wireGutter(g, box, a, b, n);
      box.appendChild(a); box.appendChild(g); box.appendChild(b);
      return box;
    }
    function setActive(on) {
      if (on === S.active) return;
      S.active = on;
      host.hidden = !on;
      main.classList.toggle('has-panes', on);
    }
    function draw() {
      const tree = S.layout.tree;
      const ids = new Set(L.leaves(tree).map((l) => l.id));
      if (L.count(S.layout) < 2) {
        Object.keys(S.leaves).forEach((id) => destroyLeaf(id));
        if (S.active) { restoreChat(); host.textContent = ''; }
        setActive(false);
        S.shape = '';
        return;
      }
      Object.keys(S.leaves).forEach((id) => { if (!ids.has(id)) destroyLeaf(id); });
      setActive(true);
      const sh = shape(tree);
      if (sh === S.shape) { // only ratios or the focus changed: no rebuild, so nothing loses its scroll or its state
        L.leaves(tree).forEach((l) => leafNode(l));
        host.querySelectorAll('.sp-split').forEach((box) => {
          const n = findSplit(tree, box.dataset.split);
          if (!n || box.children.length !== 3) return;
          box.children[0].style.flex = `${n.ratio} 1 0`;
          box.children[2].style.flex = `${1 - n.ratio} 1 0`;
          box.children[1].setAttribute('aria-valuenow', String(Math.round(n.ratio * 100)));
        });
        return;
      }
      S.shape = sh;
      const rootNode = splitNode(tree);
      rootNode.classList.add('sp-root');
      host.textContent = '';
      host.appendChild(rootNode);
    }
    function findSplit(n, id) { if (n.t === 'leaf') return null; return n.id === id ? n : (findSplit(n.a, id) || findSplit(n.b, id)); }

    // -- interaction --------------------------------------------------------------------------------------------------------
    function splitFocus(leafId, edge) {
      const kind = nextKind(S.layout, kindList());
      if (!kind) return false;
      return dispatch({ type: 'split', leaf: leafId || S.layout.focus, kind, edge });
    }
    function focusLeaf(id) {
      const rec = S.leaves[id];
      if (!rec) return;
      if (rec.inst && rec.inst.focus) { rec.inst.focus(); return; }
      rec.body.tabIndex = -1;
      rec.body.focus({ preventScroll: true });
    }
    function wireGutter(g, box, a, b, n) {
      const vertical = n.dir === 'row';
      const ratioAt = (e) => { const r = box.getBoundingClientRect(); return L.clamp(vertical ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height); };
      let latest = n.ratio;
      g.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        g.setPointerCapture(e.pointerId);
        host.classList.add('sizing');
        const move = (ev) => { latest = ratioAt(ev); a.style.flex = `${latest} 1 0`; b.style.flex = `${1 - latest} 1 0`; };
        const up = () => {
          g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
          host.classList.remove('sizing');
          dispatch({ type: 'resize', split: n.id, ratio: latest });
        };
        g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
      });
      g.addEventListener('keydown', (e) => {
        const step = { ArrowLeft: -0.05, ArrowUp: -0.05, ArrowRight: 0.05, ArrowDown: 0.05 }[e.key];
        if (step === undefined) return;
        e.preventDefault();
        const cur = findSplit(S.layout.tree, n.id);
        if (cur) dispatch({ type: 'resize', split: n.id, ratio: cur.ratio + step });
      });
    }
    let dragging = null;
    function wireDrag(node, head, zone, id) {
      head.addEventListener('dragstart', (e) => {
        if (e.target.closest && e.target.closest('select, button')) { e.preventDefault(); return; }
        dragging = id;
        e.dataTransfer.setData('application/x-jade-pane', id);
        e.dataTransfer.effectAllowed = 'move';
        host.classList.add('dragging');
      });
      head.addEventListener('dragend', () => { dragging = null; host.classList.remove('dragging'); host.querySelectorAll('.sp-zone').forEach((z) => { z.hidden = true; }); });
      const edgeOf = (e) => { const r = node.getBoundingClientRect(); return L.dropEdge((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); };
      node.addEventListener('dragover', (e) => {
        if (!dragging || dragging === id) return;
        e.preventDefault();
        zone.hidden = false;
        zone.dataset.edge = edgeOf(e);
      });
      node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) zone.hidden = true; });
      node.addEventListener('drop', (e) => {
        if (!dragging || dragging === id) return;
        e.preventDefault();
        zone.hidden = true;
        dispatch({ type: 'move', leaf: dragging, target: id, edge: edgeOf(e) });
        dragging = null;
        host.classList.remove('dragging');
      });
    }

    win.addEventListener('keydown', (e) => {
      if (doc.querySelector('dialog[open]')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && (e.key === '\\' || e.code === 'Backslash')) {
        e.preventDefault();
        splitFocus(null, e.shiftKey ? 'bottom' : 'right');
        return;
      }
      if (mod && e.altKey && !e.shiftKey && /^Arrow(Left|Right|Up|Down)$/.test(e.key) && S.active) {
        e.preventDefault();
        const to = L.neighbor(S.layout, e.key.slice(5).toLowerCase());
        if (to) { dispatch({ type: 'focus', leaf: to }); focusLeaf(to); }
      }
    });

    // -- hooks ------------------------------------------------------------------------------------------------------------------
    hub.panes = {
      register, kinds: kindList, layout: () => S.layout, dispatch, active: () => S.active, key: () => S.key,
      split: (kind, edge) => dispatch({ type: 'split', leaf: S.layout.focus, kind: kind || nextKind(S.layout, kindList()), edge: edge || 'right' }),
      focus: (id) => { if (dispatch({ type: 'focus', leaf: id }) || S.leaves[id]) focusLeaf(id); },
      reset: () => dispatch({ type: 'reset' }),
    };
    (hub.paletteSources = hub.paletteSources || []).push(() => {
      const out = [
        { label: 'Split pane to the right', group: 'View', hint: 'Ctrl+\\', run: () => splitFocus(null, 'right') },
        { label: 'Split pane below', group: 'View', hint: 'Ctrl+Shift+\\', run: () => splitFocus(null, 'bottom') },
      ];
      if (S.active) {
        out.push({ label: 'Close the focused pane', group: 'View', hint: '', run: () => dispatch({ type: 'close', leaf: S.layout.focus }) });
        out.push({ label: 'Reset the pane layout', group: 'View', hint: '', run: () => dispatch({ type: 'reset' }) });
      }
      return out;
    });
    hub.on('state', () => { loadFor(activeKey()); });
    hub.on('workspace:active', () => { loadFor(activeKey()); });
    loadFor(activeKey());
  };

  return lib;
}));
