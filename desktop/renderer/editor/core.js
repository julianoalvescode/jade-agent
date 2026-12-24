/* Jade Desktop: pure helpers of the code editor, shared by the page (features/editor.js), the Monaco frame (editor/host.js) and the
   tests. No DOM here. Quick-open matching, "path:line" parsing, hunk revert and a few small tables. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.JadeEditorCore = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Fuzzy score of `query` against a file path, or -1 when the letters do not appear in order.
   * Higher is better: matches in the file name beat matches in folders, runs of letters and word starts add points,
   * shorter paths win ties.
   */
  function score(query, filePath) {
    const q = String(query || '').toLowerCase().replace(/\s+/g, '');
    const p = String(filePath || '');
    if (!q) return 0;
    const lower = p.toLowerCase();
    const slash = lower.lastIndexOf('/');
    const base = lower.slice(slash + 1);
    let s = 0;
    if (base === q) s += 200;
    else if (base.startsWith(q)) s += 120;
    else if (base.includes(q)) s += 80;
    else if (lower.includes(q)) s += 40;
    let at = -1;
    let run = 0;
    for (let i = 0; i < q.length; i += 1) {
      const next = lower.indexOf(q[i], at + 1);
      if (next < 0) return -1;
      run = next === at + 1 ? run + 1 : 0;
      s += 1 + run * 3;
      const prev = lower[next - 1];
      if (next === 0 || prev === '/' || prev === '.' || prev === '_' || prev === '-') s += 6;
      if (next > slash) s += 2;
      at = next;
    }
    return s - p.length * 0.05;
  }

  /** The best `limit` paths for `query`, best first. An empty query lists the first paths as they came. */
  function rank(query, paths, limit) {
    const max = limit || 50;
    if (!String(query || '').trim()) return paths.slice(0, max).map((p) => ({ path: p, score: 0 }));
    const out = [];
    for (const p of paths) {
      const s = score(query, p);
      if (s >= 0) out.push({ path: p, score: s });
    }
    out.sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
    return out.slice(0, max);
  }

  /** 'src/app.js:12:5' -> { path, line, col }; no line part gives line 0. A Windows drive letter is not mistaken for a line. */
  function parseLocation(text) {
    const m = /^(.*?)(?::(\d{1,7}))?(?::(\d{1,5}))?$/.exec(String(text || '').trim());
    if (!m || !m[1]) return null;
    return { path: m[1].replace(/\\/g, '/'), line: m[2] ? Number(m[2]) : 0, col: m[3] ? Number(m[3]) : 0 };
  }

  /**
   * A file mention in chat text: a path with an extension, optionally followed by :line[:col] or #L12.
   * Returns { path, line, col } or null. Absolute paths, '..' and URLs are not file mentions.
   */
  function fileMention(text) {
    const t = String(text || '').trim().replace(/#L(\d+)(?:-L?\d+)?$/, ':$1');
    if (!t || t.length > 300 || /\s/.test(t) || /^[a-z]+:\/\//i.test(t) || /^[\\/]/.test(t) || /^[A-Za-z]:[\\/]/.test(t)) return null;
    const loc = parseLocation(t);
    if (!loc || loc.path.split('/').includes('..') || !/^[\w@.+~-]+(?:\/[\w@.+~ -]+)*\.[A-Za-z0-9]{1,8}$/.test(loc.path)) return null;
    return loc;
  }

  /**
   * Undo one hunk of a line diff. `change` is Monaco's line change ({originalStartLineNumber, originalEndLineNumber,
   * modifiedStartLineNumber, modifiedEndLineNumber}; an end of 0 means no lines on that side). Returns the new list of lines.
   */
  function revertHunk(modLines, origLines, change) {
    const oS = change.originalStartLineNumber;
    const oE = change.originalEndLineNumber;
    const mS = change.modifiedStartLineNumber;
    const mE = change.modifiedEndLineNumber;
    const put = oE === 0 ? [] : origLines.slice(oS - 1, oE);
    const from = mE === 0 ? mS : mS - 1; // lines before the hunk
    const to = mE === 0 ? mS : mE; // lines up to the end of the hunk
    return [...modLines.slice(0, from), ...put, ...modLines.slice(to)];
  }

  const EXT_LABEL = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript React', ts: 'TypeScript', tsx: 'TypeScript React', json: 'JSON', css: 'CSS', scss: 'SCSS', html: 'HTML', md: 'Markdown', py: 'Python', yml: 'YAML', yaml: 'YAML', sh: 'Shell', java: 'Java', go: 'Go', rs: 'Rust', c: 'C', cpp: 'C++', cs: 'C#', rb: 'Ruby', php: 'PHP', sql: 'SQL', xml: 'XML', toml: 'TOML', txt: 'Plain text' };
  const languageLabel = (p) => EXT_LABEL[(/\.([A-Za-z0-9]+)$/.exec(String(p || '')) || [])[1]?.toLowerCase()] || 'Plain text';

  /** Git status letter of a path for the explorer: its own letter, or the strongest letter of a file inside a folder. */
  const LETTER_ORDER = ['U', 'D', 'M', 'A', '?', 'R'];
  function gitLetter(statusByPath, p, isDir) {
    if (!isDir) return statusByPath[p] || '';
    let best = '';
    const pre = p + '/';
    for (const k of Object.keys(statusByPath)) {
      if (!k.startsWith(pre)) continue;
      const l = statusByPath[k];
      if (!best || LETTER_ORDER.indexOf(l) < LETTER_ORDER.indexOf(best)) best = l;
    }
    return best;
  }

  const baseName = (p) => String(p).slice(String(p).lastIndexOf('/') + 1);
  const dirName = (p) => { const i = String(p).lastIndexOf('/'); return i < 0 ? '' : String(p).slice(0, i); };

  return { score, rank, parseLocation, fileMention, revertHunk, languageLabel, gitLetter, baseName, dirName };
}));
