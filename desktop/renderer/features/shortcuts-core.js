/* Jade Desktop: the keyboard shortcuts, as data. The list of every shortcut (for the Shortcuts page), which of them can be rebound,
   and the pure helpers: reading a combo from a key event, checking one, finding conflicts and turning one into an Electron
   accelerator. Works in the page and in Node (tests, and the main process for the global shortcut). */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeShortcuts = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // keys: the default combo. rebind: the page lets you change it. global: registered with the OS while the app runs.
  const LIST = [
    { id: 'palette', group: 'Navigate', label: 'Command palette', keys: 'Ctrl+K', rebind: true },
    { id: 'sidebar', group: 'Navigate', label: 'Show or hide the sidebar', keys: 'Ctrl+B', rebind: true },
    { id: 'help', group: 'Navigate', label: 'Show the shortcuts', keys: 'Ctrl+/', rebind: true },
    { id: 'jump', group: 'Navigate', label: 'Jump to a file, chat or workspace', keys: 'Ctrl+E', rebind: true },
    { id: 'search', group: 'Navigate', label: 'Search all sessions', keys: 'Ctrl+Shift+F', rebind: true },
    { id: 'panel', group: 'Navigate', label: 'Show or hide the side panel', keys: 'Ctrl+J', rebind: true },
    { id: 'quick', group: 'Navigate', label: 'Quick entry (works when Jade is in the background)', keys: 'Ctrl+Alt+Space', rebind: true, global: true },
    { id: 'send', group: 'Chat', label: 'Send the message', keys: 'Enter' },
    { id: 'newline', group: 'Chat', label: 'New line in the message', keys: 'Shift+Enter' },
    { id: 'stop', group: 'Chat', label: 'Stop the running task', keys: 'Esc' },
    { id: 'steer', group: 'Chat', label: 'Open the steering drawer', keys: 'Ctrl+Shift+Enter' },
    { id: 'agents', group: 'Chat', label: 'Switch single or parallel agents', keys: 'Alt+Shift+A' },
    { id: 'dictate', group: 'Chat', label: 'Dictate (voice to text)', keys: 'Ctrl+Shift+Space' },
    { id: 'split', group: 'Panes', label: 'Split the pane to the right', keys: 'Ctrl+\\' },
    { id: 'splitDown', group: 'Panes', label: 'Split the pane downward', keys: 'Ctrl+Shift+\\' },
    { id: 'paneMove', group: 'Panes', label: 'Move focus between panes', keys: 'Ctrl+Alt+Arrows' },
    { id: 'closeTab', group: 'Editor', label: 'Close the editor tab', keys: 'Ctrl+W' },
    { id: 'commit', group: 'Review', label: 'Commit from the review box', keys: 'Ctrl+Enter' },
    { id: 'termStop', group: 'Terminal', label: 'Interrupt the running command', keys: 'Ctrl+C' },
  ];
  const BY_ID = Object.fromEntries(LIST.map((s) => [s.id, s]));
  const REBINDABLE = LIST.filter((s) => s.rebind).map((s) => s.id);
  // combos the page must never take over: they belong to text editing and to the OS
  const RESERVED = ['Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+W', 'Ctrl+Q', 'Ctrl+R', 'Ctrl+S', 'Ctrl+P', 'Alt+F4', 'Ctrl+Alt+Delete', 'Ctrl+Shift+Enter', 'Ctrl+Enter'];

  const MODS = ['Ctrl', 'Alt', 'Shift'];
  const NAMED = { ' ': 'Space', Spacebar: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };
  const KEY_OK = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space|Up|Down|Left|Right|Enter|Tab|Home|End|PageUp|PageDown|[/\\.,;'[\]=-]|`)$/;

  /** 'ctrl+shift+f' or 'Ctrl+Shift+F' -> the canonical 'Ctrl+Shift+F' (modifiers in a fixed order); null when it is not a combo. */
  function canonical(combo) {
    if (typeof combo !== 'string' || combo.length > 40) return null;
    const bits = combo.split('+').map((s) => s.trim());
    if (bits.some((b) => !b)) return null;
    const key = bits[bits.length - 1];
    const mods = new Set(bits.slice(0, -1).map((m) => ({ ctrl: 'Ctrl', control: 'Ctrl', cmd: 'Ctrl', command: 'Ctrl', commandorcontrol: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift' }[m.toLowerCase()] || null)));
    if (mods.has(null) || mods.size !== bits.length - 1) return null;
    const k = key.length === 1 ? key.toUpperCase() : (NAMED[key] || key.replace(/^./, (c) => c.toUpperCase()));
    if (!KEY_OK.test(k)) return null;
    return [...MODS.filter((m) => mods.has(m)), k].join('+');
  }

  /** The combo of a key event ('Ctrl+Shift+F'); null for a lone modifier key. Ctrl and Cmd both read as Ctrl. */
  function fromEvent(e) {
    const raw = e.key;
    if (!raw || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified'].includes(raw)) return null;
    let key = NAMED[raw] || raw;
    if (e.code && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (e.code && /^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (e.code === 'Backslash') key = '\\';
    if (key.length === 1) key = key.toUpperCase();
    const mods = [(e.ctrlKey || e.metaKey) ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : ''].filter(Boolean);
    return canonical([...mods, key].join('+'));
  }

  /** Can this combo be bound? App shortcuts need Ctrl or Alt (or an F key) so typing is never taken; a global one needs a modifier too. */
  function check(combo, opts) {
    const c = canonical(combo);
    if (!c) return { ok: false, reason: 'That is not a key combination.' };
    const bits = c.split('+');
    const key = bits[bits.length - 1];
    const mods = bits.slice(0, -1);
    if (RESERVED.includes(c)) return { ok: false, reason: c + ' is used by the text box or the system.' };
    if (!mods.length && !/^F\d+$/.test(key)) return { ok: false, reason: 'Add Ctrl or Alt, so typing is not taken over.' };
    if (mods.length === 1 && mods[0] === 'Shift' && !/^F\d+$/.test(key)) return { ok: false, reason: 'Shift alone does not make a shortcut. Add Ctrl or Alt.' };
    if (opts && opts.global && !mods.some((m) => m === 'Ctrl' || m === 'Alt')) return { ok: false, reason: 'A shortcut that works everywhere needs Ctrl or Alt.' };
    return { ok: true, combo: c };
  }

  /** Saved overrides -> only known rebindable ids with valid, unique combos. Never throws. */
  function sanitize(saved) {
    const out = {};
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
    const used = new Set(LIST.filter((s) => !REBINDABLE.includes(s.id)).map((s) => canonical(s.keys)));
    for (const id of REBINDABLE) {
      const v = saved[id];
      if (typeof v !== 'string') continue;
      const r = check(v, { global: !!BY_ID[id].global });
      if (!r.ok || used.has(r.combo)) continue;
      used.add(r.combo);
      out[id] = r.combo;
    }
    return out;
  }
  const effective = (saved) => { const o = sanitize(saved); return Object.fromEntries(LIST.map((s) => [s.id, o[s.id] || s.keys])); };

  /** The id that already uses `combo` (other than `id`), or ''. */
  function conflict(saved, id, combo) {
    const eff = effective(saved);
    const c = canonical(combo);
    const hit = LIST.find((s) => s.id !== id && canonical(eff[s.id]) === c);
    return hit ? hit.id : '';
  }

  /** Electron accelerator for a combo: Ctrl -> CommandOrControl. */
  const toAccelerator = (combo) => { const c = canonical(combo); return c ? c.replace(/^Ctrl\+/, 'CommandOrControl+').replace(/\+Ctrl\+/, '+CommandOrControl+') : null; };

  const matches = (e, combo) => fromEvent(e) === canonical(combo);

  /** KeyboardEvent init that the handlers written for the default combo accept. */
  function eventInit(combo) {
    const c = canonical(combo);
    if (!c) return null;
    const bits = c.split('+');
    const key = bits.pop();
    return { key: key.length === 1 ? key.toLowerCase() : ({ Esc: 'Escape', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight', Space: ' ' }[key] || key), ctrlKey: bits.includes('Ctrl'), altKey: bits.includes('Alt'), shiftKey: bits.includes('Shift'), bubbles: true, cancelable: true };
  }

  const display = (combo, mac) => (canonical(combo) || String(combo)).replace(/Ctrl/g, mac ? 'Cmd' : 'Ctrl');

  return { LIST, BY_ID, REBINDABLE, RESERVED, canonical, fromEvent, check, sanitize, effective, conflict, toAccelerator, matches, eventInit, display };
}));
