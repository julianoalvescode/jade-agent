/* Jade Desktop: the state of the Jade CLI page, as a reducer (UMD, no DOM, no Node). The page sends actions and paints the state.
   state = { status, lines, cur, ansi, input, hist, histPos, commands, sugg, suggIndex, error }
   lines and cur hold segments: [{ t: text, c: css classes }]. */
(function (root, factory) {
  'use strict';
  const lib = factory(typeof module === 'object' && module && module.exports ? require('../ansi-core.js') : root.jadeAnsi);
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else root.jadeCliCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function (ansi) {
  'use strict';

  const MAX_LINES = 2000;
  const MAX_HIST = 100;
  const MAX_SUGG = 8;

  function initial() {
    return { status: 'stopped', lines: [], cur: [], ansi: { style: ansi.fresh(), carry: '' }, input: '', hist: [], histPos: -1, commands: null, sugg: [], suggIndex: -1, error: '' };
  }

  /** Suggestions from the CLI's own list (`jade commands --json`): slash words, then the arguments a slash command takes. */
  function suggest(commands, text) {
    if (!commands || !Array.isArray(commands.slash) || typeof text !== 'string' || !text.startsWith('/')) return [];
    const sp = text.indexOf(' ');
    if (sp < 0) {
      const w = text.toLowerCase();
      return commands.slash.filter((c) => c.name.toLowerCase().startsWith(w) && c.name.toLowerCase() !== w).slice(0, MAX_SUGG).map((c) => ({ name: c.name, summary: c.summary, insert: c.name + ' ' }));
    }
    const word = text.slice(0, sp).toLowerCase();
    const c = commands.slash.find((x) => x.name.toLowerCase() === word);
    if (!c || !c.args || !c.args.length) return [];
    const rest = text.slice(sp + 1);
    if (rest.includes(' ')) return [];
    const pool = word === '/model' ? [...c.args, ...(commands.models || [])] : c.args;
    return pool.filter((a) => a.toLowerCase().startsWith(rest.toLowerCase()) && a.toLowerCase() !== rest.toLowerCase()).slice(0, MAX_SUGG).map((a) => ({ name: word + ' ' + a, summary: '', insert: word + ' ' + a }));
  }

  function pushLine(state, segs) {
    const lines = state.lines.concat([segs]);
    return lines.length > MAX_LINES ? lines.slice(lines.length - MAX_LINES) : lines;
  }

  function addSeg(segs, t, c) {
    const last = segs[segs.length - 1];
    if (last && last.c === c) return segs.slice(0, -1).concat([{ t: last.t + t, c }]);
    return segs.concat([{ t, c }]);
  }

  function output(state, data) {
    const r = ansi.tokenize(data, state.ansi);
    let lines = state.lines; let cur = state.cur;
    let st = { ...state, ansi: r.state };
    for (const op of r.ops) {
      if (op.type === 'text') cur = addSeg(cur, op.text, op.cls);
      else if (op.type === 'newline') { st = { ...st, lines, cur }; lines = pushLine(st, cur); cur = []; }
      else if (op.type === 'cr') cur = [];
    }
    return { ...st, lines, cur };
  }

  function withSugg(state) {
    const sugg = suggest(state.commands, state.input);
    return { ...state, sugg, suggIndex: sugg.length ? 0 : -1 };
  }

  function reduce(state, action) {
    switch (action.type) {
      case 'status': return { ...state, status: action.status, error: action.error || '' };
      case 'commands': return withSugg({ ...state, commands: action.commands });
      case 'output': return output(state, action.data);
      case 'input': return withSugg({ ...state, input: String(action.text || ''), histPos: -1 });
      case 'submit': {
        const text = state.input;
        if (!text.trim()) return state;
        const hist = state.hist[0] === text ? state.hist : [text, ...state.hist].slice(0, MAX_HIST);
        // the CLI does not echo piped input: show the line after its prompt, as a terminal would
        const cur = addSeg(state.cur, text, '');
        return { ...state, input: '', sugg: [], suggIndex: -1, hist, histPos: -1, lines: pushLine(state, cur), cur: [] };
      }
      case 'hist': {
        const n = state.hist.length;
        if (!n) return state;
        const pos = action.dir === 'up' ? Math.min(n - 1, state.histPos + 1) : state.histPos - 1;
        if (pos < 0) return { ...state, histPos: -1, input: '', sugg: [], suggIndex: -1 };
        return { ...state, histPos: pos, input: state.hist[pos], sugg: [], suggIndex: -1 };
      }
      case 'suggMove': {
        const n = state.sugg.length;
        if (!n) return state;
        return { ...state, suggIndex: (state.suggIndex + (action.dir === 'down' ? 1 : n - 1)) % n };
      }
      case 'suggAccept': {
        const s = state.sugg[state.suggIndex];
        return s ? withSugg({ ...state, input: s.insert }) : state;
      }
      case 'clear': return { ...state, lines: [], cur: [] };
      default: return state;
    }
  }

  /** Plain text of the whole transcript (for copy). */
  const toText = (state) => state.lines.concat(state.cur.length ? [state.cur] : []).map((segs) => segs.map((s) => s.t).join('')).join('\n');

  return { initial, reduce, suggest, toText, MAX_LINES };
}));
