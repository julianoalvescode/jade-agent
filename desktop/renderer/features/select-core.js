/* Jade Desktop: the themed select as plain functions. select.js draws it; this file holds the rules that need no window, so they are tested alone:
   when the list gets a search box, how a query filters, where the highlight goes for each key, typeahead, and which side the popover opens on.
   An item is { label, sub, group, disabled }. Indexes always refer to the list the functions are given (the filtered one when a query is set). */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeSelectCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SEARCH_ABOVE = 8;   // lists longer than this get a search box
  const PAGE = 8;           // rows moved by PageUp / PageDown
  const TYPEAHEAD_MS = 700; // pause that starts a new typeahead word

  const needsSearch = (count) => count > SEARCH_ABOVE;
  const norm = (s) => String(s == null ? '' : s).toLowerCase();

  /** Indexes of the items that match every word of the query, in label or secondary text. An empty query keeps all. */
  function filterItems(items, query) {
    const words = norm(query).split(/\s+/).filter(Boolean);
    const out = [];
    items.forEach((it, i) => {
      const hay = norm(it.label) + ' ' + norm(it.sub);
      if (words.every((w) => hay.includes(w))) out.push(i);
    });
    return out;
  }

  const enabled = (items, i) => i >= 0 && i < items.length && !items[i].disabled;

  /** The first enabled index at or after `from`, walking in `dir` (1 or -1) without wrapping; -1 when none. */
  function seek(items, from, dir) {
    for (let i = from; i >= 0 && i < items.length; i += dir) if (enabled(items, i)) return i;
    return -1;
  }

  /** The highlighted index after a key. Up and Down stop at the ends (like a native list); Home, End and the page keys jump. */
  function move(items, active, key) {
    if (!items.length) return -1;
    const last = items.length - 1;
    const keep = (i) => (i === -1 ? active : i);
    switch (key) {
      case 'ArrowDown': return keep(seek(items, active < 0 ? 0 : active + 1, 1));
      case 'ArrowUp': return keep(seek(items, active < 0 ? last : active - 1, -1));
      case 'Home': return keep(seek(items, 0, 1));
      case 'End': return keep(seek(items, last, -1));
      case 'PageDown': { const t = Math.min(last, (active < 0 ? 0 : active) + PAGE); const f = seek(items, t, -1); return f > active ? f : keep(seek(items, t, 1)); }
      case 'PageUp': { const t = Math.max(0, (active < 0 ? last : active) - PAGE); const f = seek(items, t, 1); return f !== -1 && f < active ? f : keep(seek(items, t, -1)); }
      default: return active;
    }
  }

  /** Typeahead state: a word that grows while keys come quickly. */
  function typeahead(ms) {
    let word = '';
    let at = 0;
    const gap = ms || TYPEAHEAD_MS;
    return {
      push(ch, now) { if (now - at > gap) word = ''; at = now; word += norm(ch); return word; },
      reset() { word = ''; at = 0; },
    };
  }

  /** The next item whose label starts with `word`. The same single letter pressed again walks through the matches. */
  function matchPrefix(items, active, word) {
    if (!word) return -1;
    const same = word.split('').every((c) => c === word[0]);
    const w = same ? word[0] : word;
    const start = same ? active + 1 : Math.max(active, 0);
    for (let k = 0; k < items.length; k++) {
      const i = (start + k) % items.length;
      if (enabled(items, i) && norm(items[i].label).startsWith(w)) return i;
    }
    return -1;
  }

  /** Which side the popover opens on and how tall its list may be. `want` is the height the whole list would take. */
  function place({ top, bottom, viewport, want, gap, min }) {
    const g = gap == null ? 4 : gap;
    const room = 8;
    const below = viewport - bottom - g - room;
    const above = top - g - room;
    const need = Math.min(want, min == null ? 240 : min);
    const up = below < need && above > below;
    const space = Math.max(96, up ? above : below);
    return { up, maxHeight: Math.min(want, space) };
  }

  /** Splits option data into rows: a group heading is a row of its own the first time its group shows. */
  function rows(items, shown) {
    const out = [];
    let group = null;
    shown.forEach((i) => {
      const g = items[i].group || '';
      if (g && g !== group) out.push({ heading: g });
      group = g;
      out.push({ item: i });
    });
    return out;
  }

  return { SEARCH_ABOVE, PAGE, needsSearch, filterItems, move, typeahead, matchPrefix, place, rows };
}));
