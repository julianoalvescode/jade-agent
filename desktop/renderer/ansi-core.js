/* Jade Desktop: ANSI to Jade tokens for the Jade CLI page (UMD, no DOM, no Node).
   The CLI paints with 24-bit colors from its own palette (cli/jade_cli/ui.py PALETTE). Each color becomes the nearest Jade token
   (a CSS class such as ansi-cyan), so the page can follow the theme. Streams are chunked: an escape sequence or a lone CR at the end
   of a chunk is carried to the next call. Other escape sequences (cursor moves, erase) are dropped. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else root.jadeAnsi = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const TOKENS = { cyan: [0, 240, 255], magenta: [255, 0, 170], green: [120, 255, 0], amber: [255, 176, 0], red: [255, 40, 60], gray: [110, 118, 135], white: [225, 230, 240] };
  const BASIC = { 30: 'gray', 31: 'red', 32: 'green', 33: 'amber', 34: 'cyan', 35: 'magenta', 36: 'cyan', 37: 'white', 90: 'gray', 91: 'red', 92: 'green', 93: 'amber', 94: 'cyan', 95: 'magenta', 96: 'cyan', 97: 'white' };

  /** The Jade token whose color is closest to r,g,b. */
  function nearest(r, g, b) {
    let best = 'white'; let bd = Infinity;
    for (const [name, [tr, tg, tb]] of Object.entries(TOKENS)) {
      const d = (r - tr) ** 2 + (g - tg) ** 2 + (b - tb) ** 2;
      if (d < bd) { bd = d; best = name; }
    }
    return best;
  }

  function color256(n) {
    if (n < 8) return BASIC[30 + n]; if (n < 16) return BASIC[82 + n];
    if (n >= 232) { const v = 8 + (n - 232) * 10; return nearest(v, v, v); }
    const i = n - 16; const lv = (x) => (x ? 55 + x * 40 : 0);
    return nearest(lv(Math.floor(i / 36)), lv(Math.floor(i / 6) % 6), lv(i % 6));
  }

  const fresh = () => ({ fg: '', bold: false, dim: false });

  /** Applies one SGR parameter list to a style (returns a new style). */
  function sgr(style, params) {
    const s = { ...style };
    const p = params.length ? params : [0];
    for (let i = 0; i < p.length; i += 1) {
      const n = p[i];
      if (n === 0) Object.assign(s, fresh());
      else if (n === 1) s.bold = true;
      else if (n === 2) s.dim = true;
      else if (n === 22) { s.bold = false; s.dim = false; }
      else if (n === 39) s.fg = '';
      else if (BASIC[n]) s.fg = BASIC[n];
      else if (n === 38 && p[i + 1] === 2) { s.fg = nearest(p[i + 2] | 0, p[i + 3] | 0, p[i + 4] | 0); i += 4; }
      else if (n === 38 && p[i + 1] === 5) { s.fg = color256(p[i + 2] | 0) || ''; i += 2; }
    }
    return s;
  }

  /** The CSS class list for a style, e.g. "ansi-cyan ansi-bold". Empty for the default. */
  function classOf(style) {
    const c = [];
    if (style.fg) c.push('ansi-' + style.fg);
    if (style.bold) c.push('ansi-bold');
    if (style.dim) c.push('ansi-dim');
    return c.join(' ');
  }

  const CSI = /^\x1b\[([0-9;?]*)([A-Za-z])/;

  /** Splits a chunk into operations. State is { style, carry }; pass the returned state to the next call.
      ops: { type: 'text', text, cls } | { type: 'newline' } | { type: 'cr' } (a lone CR: the line is redrawn). */
  function tokenize(chunk, state) {
    let { style, carry } = state || { style: fresh(), carry: '' };
    style = style || fresh();
    let s = (carry || '') + String(chunk || '');
    carry = '';
    const ops = [];
    let buf = '';
    const flush = () => { if (buf) { ops.push({ type: 'text', text: buf, cls: classOf(style) }); buf = ''; } };
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === '\x1b') {
        const m = CSI.exec(s.slice(i));
        if (m) {
          if (m[2] === 'm') { flush(); style = sgr(style, m[1] ? m[1].split(';').map((x) => Number(x) || 0) : []); }
          i += m[0].length - 1;
        } else if (/^\x1b(\[[0-9;?]*)?$/.test(s.slice(i))) { carry = s.slice(i); break; } // an incomplete sequence: wait for more
        // an unknown escape: dropped
      } else if (ch === '\r') {
        if (i === s.length - 1) { carry = '\r'; break; }
        if (s[i + 1] === '\n') continue;
        flush(); ops.push({ type: 'cr' });
      } else if (ch === '\n') { flush(); ops.push({ type: 'newline' }); }
      else if (ch === '\t') buf += '    ';
      else if (ch >= ' ' || ch === '\u00a0') buf += ch;
    }
    flush();
    return { ops, state: { style, carry } };
  }

  /** Text with every escape sequence removed. */
  const strip = (text) => String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

  return { TOKENS, nearest, tokenize, classOf, sgr, strip, fresh };
}));
