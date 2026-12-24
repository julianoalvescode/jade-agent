/* Jade Desktop: the pane layout as plain data. A layout is a binary tree: a leaf holds one pane (kind: chat, terminal, ...), a split holds
   two children side by side ('row') or stacked ('col') with a ratio for the first child. Every function here is pure (no DOM), so the
   split view (split.js) only draws what these return and the rules are tested without a window. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeLayout = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAX_LEAVES = 6;
  const MAX_DEPTH = 5;
  const MIN_RATIO = 0.15;
  const MAX_RATIO = 0.85;
  const ID_RE = /^[ps]\d{1,4}$/;
  const SINGLE = new Set(['chat', 'terminal', 'preview']); // one of each; asking for another focuses the one that exists
  const EDGES = { left: ['row', true], right: ['row', false], top: ['col', true], bottom: ['col', false] };

  const clamp = (r) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, Number.isFinite(r) ? r : 0.5));
  const isLeaf = (n) => n && n.t === 'leaf';

  function initial() { return { tree: { t: 'leaf', id: 'p1', kind: 'chat' }, focus: 'p1', seq: 1 }; }

  function leaves(n, out = []) {
    if (!n) return out;
    if (isLeaf(n)) out.push(n); else { leaves(n.a, out); leaves(n.b, out); }
    return out;
  }
  const find = (n, id) => leaves(n).find((l) => l.id === id) || null;
  const count = (state) => leaves(state.tree).length;

  function depth(n) { return isLeaf(n) ? 0 : 1 + Math.max(depth(n.a), depth(n.b)); }

  /** Replace the node `id` with `fn(node)`; returns a new tree (the old one is not changed). */
  function replace(n, id, fn) {
    if (n.id === id) return fn(n);
    if (isLeaf(n)) return n;
    const a = replace(n.a, id, fn);
    const b = replace(n.b, id, fn);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  }
  /** The tree without leaf `id`; its sibling takes the place of their parent. null when the leaf was the whole tree. */
  function remove(n, id) {
    if (isLeaf(n)) return n.id === id ? null : n;
    if (n.a.id === id) return n.b;
    if (n.b.id === id) return n.a;
    const a = remove(n.a, id);
    const b = remove(n.b, id);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  }

  function addNextTo(state, targetId, leaf, edge) {
    const [dir, before] = EDGES[edge] || EDGES.right;
    const sid = 's' + (state.seq + 1);
    const tree = replace(state.tree, targetId, (t) => ({ t: 'split', id: sid, dir, ratio: 0.5, a: before ? leaf : t, b: before ? t : leaf }));
    return { tree, focus: leaf.id, seq: state.seq + 1 };
  }

  /** The one reducer. Unknown or impossible actions return the same state object. */
  function reduce(state, action) {
    if (!action || typeof action !== 'object') return state;
    switch (action.type) {
      case 'focus': return find(state.tree, action.leaf) && state.focus !== action.leaf ? { ...state, focus: action.leaf } : state;
      case 'split': {
        const target = find(state.tree, action.leaf || state.focus);
        const kind = String(action.kind || '');
        if (!target || !kind) return state;
        const same = SINGLE.has(kind) ? leaves(state.tree).find((l) => l.kind === kind) : null;
        if (same) return reduce(state, { type: 'focus', leaf: same.id });
        if (count(state) >= MAX_LEAVES) return state;
        const leaf = { t: 'leaf', id: 'p' + (state.seq + 1), kind };
        const next = addNextTo({ ...state, seq: state.seq }, target.id, leaf, action.edge || (action.dir === 'col' ? 'bottom' : 'right'));
        return depth(next.tree) > MAX_DEPTH ? state : { ...next, seq: state.seq + 2 };
      }
      case 'close': {
        const l = find(state.tree, action.leaf);
        if (!l || l.kind === 'chat' || count(state) < 2) return state; // the chat pane stays: it holds the message box
        const tree = remove(state.tree, l.id);
        const focus = state.focus === l.id ? leaves(tree)[0].id : state.focus;
        return { ...state, tree, focus };
      }
      case 'resize': return { ...state, tree: replace(state.tree, action.split, (s) => (s.t === 'split' && s.ratio !== clamp(action.ratio) ? { ...s, ratio: clamp(action.ratio) } : s)) };
      case 'kind': {
        const l = find(state.tree, action.leaf);
        const kind = String(action.kind || '');
        if (!l || !kind || l.kind === 'chat' || l.kind === kind) return state;
        if (SINGLE.has(kind) && leaves(state.tree).some((x) => x.kind === kind)) return state;
        return { ...state, tree: replace(state.tree, l.id, (x) => ({ ...x, kind })) };
      }
      case 'move': { // drag a pane's tab onto an edge of another pane (left/right/top/bottom) or its middle (swap)
        const from = find(state.tree, action.leaf);
        const to = find(state.tree, action.target);
        if (!from || !to || from.id === to.id) return state;
        if (action.edge === 'center') {
          const swap = (t) => replace(replace(t, from.id, () => ({ ...from, kind: to.kind })), to.id, () => ({ ...to, kind: from.kind }));
          return { ...state, tree: swap(state.tree) };
        }
        if (!EDGES[action.edge]) return state;
        const rest = remove(state.tree, from.id);
        return addNextTo({ ...state, tree: rest }, to.id, from, action.edge);
      }
      case 'reset': return initial();
      default: return state;
    }
  }

  /** Unit rectangles {x, y, w, h} of every leaf, in 0..1. */
  function rects(n, r = { x: 0, y: 0, w: 1, h: 1 }, out = {}) {
    if (isLeaf(n)) { out[n.id] = r; return out; }
    if (n.dir === 'row') {
      rects(n.a, { x: r.x, y: r.y, w: r.w * n.ratio, h: r.h }, out);
      rects(n.b, { x: r.x + r.w * n.ratio, y: r.y, w: r.w * (1 - n.ratio), h: r.h }, out);
    } else {
      rects(n.a, { x: r.x, y: r.y, w: r.w, h: r.h * n.ratio }, out);
      rects(n.b, { x: r.x, y: r.y + r.h * n.ratio, w: r.w, h: r.h * (1 - n.ratio) }, out);
    }
    return out;
  }

  /** The pane next to the focused one in a direction ('left' | 'right' | 'up' | 'down'): the touching pane with the most shared edge. */
  function neighbor(state, dir) {
    const rs = rects(state.tree);
    const me = rs[state.focus];
    if (!me) return null;
    const eps = 1e-6;
    let best = null;
    let bestOverlap = 0;
    Object.keys(rs).forEach((id) => {
      if (id === state.focus) return;
      const r = rs[id];
      let touches;
      let overlap;
      if (dir === 'left' || dir === 'right') {
        touches = dir === 'left' ? Math.abs(r.x + r.w - me.x) < eps : Math.abs(me.x + me.w - r.x) < eps;
        overlap = Math.min(me.y + me.h, r.y + r.h) - Math.max(me.y, r.y);
      } else {
        touches = dir === 'up' ? Math.abs(r.y + r.h - me.y) < eps : Math.abs(me.y + me.h - r.y) < eps;
        overlap = Math.min(me.x + me.w, r.x + r.w) - Math.max(me.x, r.x);
      }
      if (touches && overlap > bestOverlap + eps) { best = id; bestOverlap = overlap; }
    });
    return best;
  }

  /** Which drop zone of a pane a point is in: the four edge bands (28%) or the middle. x and y are 0..1 inside the pane. */
  function dropEdge(x, y) {
    const band = 0.28;
    const d = { left: x, right: 1 - x, top: y, bottom: 1 - y };
    const nearest = Object.keys(d).sort((p, q) => d[p] - d[q])[0];
    return d[nearest] < band ? nearest : 'center';
  }

  // -- saved layouts -----------------------------------------------------------------------------------------------------
  function serialize(state) { return JSON.stringify({ v: 1, tree: state.tree, focus: state.focus, seq: state.seq }); }

  /** Read a saved layout. Anything odd (bad JSON, unknown shape, too big, unknown kinds) gives the default layout or drops that pane. */
  function parse(text, validKind) {
    let data;
    try { data = JSON.parse(text); } catch { return initial(); }
    if (!data || data.v !== 1 || !data.tree) return initial();
    let n = 0;
    let maxId = 0;
    function clean(t, d) {
      if (!t || typeof t !== 'object' || d > MAX_DEPTH + 1 || n > 40) return null;
      n += 1;
      if (typeof t.id === 'string' && ID_RE.test(t.id)) maxId = Math.max(maxId, Number(t.id.slice(1)));
      if (t.t === 'leaf') {
        if (typeof t.id !== 'string' || !ID_RE.test(t.id) || typeof t.kind !== 'string' || t.kind.length > 40) return null;
        if (validKind && !validKind(t.kind)) return null;
        return { t: 'leaf', id: t.id, kind: t.kind };
      }
      if (t.t !== 'split' || typeof t.id !== 'string' || !ID_RE.test(t.id) || (t.dir !== 'row' && t.dir !== 'col')) return null;
      const a = clean(t.a, d + 1);
      const b = clean(t.b, d + 1);
      if (a && b) return { t: 'split', id: t.id, dir: t.dir, ratio: clamp(t.ratio), a, b };
      return a || b;
    }
    const tree = clean(data.tree, 0);
    if (!tree) return initial();
    const ls = leaves(tree);
    const ids = new Set(ls.map((l) => l.id));
    if (ids.size !== ls.length || ls.length > MAX_LEAVES || ls.filter((l) => l.kind === 'chat').length !== 1) return initial();
    if ([...SINGLE].some((k) => ls.filter((l) => l.kind === k).length > 1)) return initial();
    return { tree, focus: ids.has(data.focus) ? data.focus : ls[0].id, seq: Math.max(maxId, Number.isInteger(data.seq) ? Math.min(data.seq, 9999) : 0) };
  }

  return { initial, reduce, leaves, find, count, rects, neighbor, dropEdge, serialize, parse, clamp, MAX_LEAVES, MIN_RATIO, MAX_RATIO, SINGLE };
}));
