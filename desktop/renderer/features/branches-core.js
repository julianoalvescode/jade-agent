/* Jade Desktop: conversation branches, the pure part. Editing user message N does not overwrite the old continuation: the chat
   keeps both as variants of message N and a "< 1/2 >" control switches between them. This file holds the state and its reducer;
   features/branches.js moves the DOM and asks the engine to re-seed its thread (cli/jade_cli/serve_claude.py).

   state = { groups: { [turn]: { active, variants: [{ text, tail, later }] } } }
     turn     index of the user message in the live chat (0 = the first)
     active   the variant that is in the chat and in the engine thread now
     tail     the engine's name for the parked continuation of a variant that is not active (null for the active one)
     later    the groups of later messages that belong to this variant, stored while it is not active */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeBranches = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAX_VARIANTS = 12;
  class BranchError extends Error {}
  const initial = () => ({ groups: {} });
  const clone = (s) => JSON.parse(JSON.stringify(s));
  const later = (groups, turn) => { const out = {}; for (const k of Object.keys(groups)) if (Number(k) > turn) out[k] = groups[k]; return out; };
  const dropLater = (groups, turn) => { for (const k of Object.keys(groups)) if (Number(k) > turn) delete groups[k]; };

  function reduce(state, a) {
    const s = clone(state || initial());
    if (!a || typeof a !== 'object') throw new BranchError('invalid action');
    const t = a.turn;
    if (!Number.isInteger(t) || t < 0) throw new BranchError('turn must be a message number');
    const g = s.groups[t];
    switch (a.type) {
      case 'fork': {
        if (typeof a.newText !== 'string' || !a.newText.trim()) throw new BranchError('The edited message is empty.');
        if (g && g.variants.length >= MAX_VARIANTS) throw new BranchError('This message already has the most branches it can hold.');
        const keep = later(s.groups, t);
        dropLater(s.groups, t);
        if (g) {
          g.variants[g.active].later = keep;
          g.variants.push({ text: a.newText, tail: null, later: {} });
          g.active = g.variants.length - 1;
        } else {
          s.groups[t] = { active: 1, variants: [{ text: String(a.oldText || ''), tail: null, later: keep }, { text: a.newText, tail: null, later: {} }] };
        }
        return s;
      }
      case 'select': {
        if (!g) throw new BranchError('This message has no branches.');
        if (!Number.isInteger(a.to) || a.to < 0 || a.to >= g.variants.length) throw new BranchError('No such branch.');
        if (a.to === g.active) return s;
        g.variants[g.active].later = later(s.groups, t);
        dropLater(s.groups, t);
        const to = g.variants[a.to];
        Object.assign(s.groups, to.later);
        to.later = {};
        g.active = a.to;
        return s;
      }
      case 'tail': { // the engine named the parked continuation of variant `index`
        if (!g || !g.variants[a.index]) throw new BranchError('No such branch.');
        if (typeof a.tail !== 'string' || !/^b\d{1,4}$/.test(a.tail)) throw new BranchError('invalid branch name');
        g.variants[a.index].tail = a.tail;
        return s;
      }
      case 'taken': { g.variants[a.index].tail = null; return s; } // the engine restored it into the thread
      default: throw new BranchError('unknown action');
    }
  }

  const group = (state, turn) => (state && state.groups ? state.groups[turn] || null : null);
  /** "2/3" for the control; '' when the message has no branches. */
  const label = (state, turn) => { const g = group(state, turn); return g ? `${g.active + 1}/${g.variants.length}` : ''; };
  const canMove = (state, turn, dir) => { const g = group(state, turn); return !!g && g.active + dir >= 0 && g.active + dir < g.variants.length; };
  const parkedTail = (state, turn, index) => { const g = group(state, turn); return g && g.variants[index] ? g.variants[index].tail : null; };

  return { initial, reduce, group, label, canMove, parkedTail, BranchError, MAX_VARIANTS };
}));
