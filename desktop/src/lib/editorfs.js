'use strict';
// File access for the code editor. Every path comes from the renderer, so each one is checked here before it touches the disk:
// a relative path, no "..", no control characters, and the real location (after symlinks) must stay inside the project folder.
// No Electron in this file, so it can be tested on its own.
const fs = require('node:fs');
const path = require('node:path');

const MAX_READ = 2 * 1024 * 1024; // larger files are not opened in the editor
const MAX_WRITE = 5 * 1024 * 1024;
const MAX_LIST = 2000; // entries of one folder
const MAX_FILES = 20000; // quick open
const MAX_STAT = 50;
const JUNK = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', '.jade', '.next', '.cache', '.pytest_cache', '.mypy_cache']);

class PathError extends Error {}
const bad = (m) => { throw new PathError(m); };

/** A clean project-relative path with forward slashes ('' is the project folder itself). */
function cleanRel(v, { allowEmpty = false } = {}) {
  if (typeof v !== 'string') bad('path must be a string');
  if (v.length > 1024) bad('path is too long');
  if (/[\u0000-\u001f]/.test(v)) bad('path has control characters');
  const s = v.replace(/\\/g, '/');
  if (/^(\/|[A-Za-z]:)/.test(s)) bad('path must be relative to the project');
  const parts = s.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) bad('path must stay inside the project');
  if (!parts.length && !allowEmpty) bad('path is empty');
  return parts.join('/');
}

const inside = (base, target) => {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The deepest existing ancestor of `abs` (the path itself when it exists), as a real path. */
function realExisting(abs) {
  let cur = abs;
  for (;;) {
    try { return fs.realpathSync.native(cur); } catch (e) {
      const up = path.dirname(cur);
      if (up === cur) throw e;
      cur = up;
    }
  }
}

/** Returns { rel, abs, realRoot }. Throws PathError when the path would leave the project (also through a symlink). */
function resolveIn(root, v, opts = {}) {
  if (typeof root !== 'string' || !root) bad('there is no project folder');
  const rel = cleanRel(v, opts);
  let realRoot;
  try { realRoot = fs.realpathSync.native(root); } catch { bad('the project folder is gone'); }
  const abs = path.join(realRoot, ...rel.split('/').filter(Boolean));
  if (!inside(realRoot, abs)) bad('path must stay inside the project');
  if (!inside(realRoot, realExisting(abs))) bad('path leaves the project through a link');
  if (opts.noGit && rel.split('/').some((p) => p.toLowerCase() === '.git')) bad('the .git folder is not editable here');
  return { rel, abs, realRoot };
}

/** Folders and files one level down. Junk folders are hidden unless `showIgnored`. Links that leave the project are not followed. */
function listDir(root, v, { showIgnored = false } = {}) {
  const { rel, abs, realRoot } = resolveIn(root, v || '', { allowEmpty: true });
  const out = [];
  let truncated = false;
  let names;
  try { names = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { bad(e.code === 'ENOENT' ? 'that folder no longer exists' : 'cannot read that folder'); }
  for (const d of names) {
    if (!showIgnored && JUNK.has(d.name)) continue;
    if (out.length >= MAX_LIST) { truncated = true; break; }
    let dir = d.isDirectory();
    let link = false;
    if (d.isSymbolicLink()) {
      link = true;
      try {
        const real = fs.realpathSync.native(path.join(abs, d.name));
        dir = inside(realRoot, real) && fs.statSync(real).isDirectory();
      } catch { dir = false; }
    }
    out.push({ name: d.name, path: rel ? `${rel}/${d.name}` : d.name, dir, ...(link ? { link: true } : {}) });
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : (a.dir ? -1 : 1)));
  return { path: rel, entries: out, truncated };
}

/** Every file of the project (for quick open): breadth first, no junk folders, no links. */
function listFiles(root, { showIgnored = false } = {}) {
  const { realRoot } = resolveIn(root, '', { allowEmpty: true });
  const files = [];
  const queue = [''];
  let truncated = false;
  while (queue.length && !truncated) {
    const rel = queue.shift();
    let items;
    try { items = fs.readdirSync(rel ? path.join(realRoot, rel) : realRoot, { withFileTypes: true }); } catch { continue; }
    for (const d of items) {
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) { if (showIgnored || !JUNK.has(d.name)) queue.push(rel ? `${rel}/${d.name}` : d.name); continue; }
      if (!d.isFile()) continue;
      if (files.length >= MAX_FILES) { truncated = true; break; }
      files.push(rel ? `${rel}/${d.name}` : d.name);
    }
  }
  return { files, truncated };
}

/** Reads a text file. Binary, non-UTF-8 and very large files are reported, not returned. */
function readFile(root, v) {
  const { rel, abs } = resolveIn(root, v);
  let st;
  try { st = fs.statSync(abs); } catch (e) { bad(e.code === 'ENOENT' ? 'that file no longer exists' : 'cannot read that file'); }
  if (!st.isFile()) bad('that is not a file');
  const base = { path: rel, size: st.size, mtimeMs: st.mtimeMs };
  if (st.size > MAX_READ) return { ...base, tooLarge: true };
  const buf = fs.readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0)) return { ...base, binary: true };
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bom ? buf.subarray(3) : buf); } catch { return { ...base, notUtf8: true }; }
  const crlf = (content.match(/\r\n/g) || []).length;
  const lf = (content.match(/(?<!\r)\n/g) || []).length;
  return { ...base, content, bom, eol: crlf > lf ? 'crlf' : 'lf' };
}

/**
 * Writes a text file inside the project. The content already carries its line endings; a BOM is put back when the file had one.
 * With `expectedMtime`, a file changed on disk since it was read is not overwritten: the result says `conflict` (unless `force`).
 */
function writeFile(root, v, content, { bom = false, expectedMtime, force = false } = {}) {
  if (typeof content !== 'string') bad('content must be text');
  const { rel, abs } = resolveIn(root, v, { noGit: true });
  const data = Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(content, 'utf8')]);
  if (data.length > MAX_WRITE) bad('that file is too large to save from the editor');
  let st = null;
  try { st = fs.statSync(abs); } catch (e) { if (e.code !== 'ENOENT') bad('cannot write that file'); }
  if (st && !st.isFile()) bad('that is not a file');
  if (!st && !fs.existsSync(path.dirname(abs))) bad('the folder of this file no longer exists');
  if (st && !force && typeof expectedMtime === 'number' && Math.abs(st.mtimeMs - expectedMtime) > 1) return { conflict: true, path: rel, mtimeMs: st.mtimeMs };
  fs.writeFileSync(abs, data);
  const now = fs.statSync(abs);
  return { path: rel, size: now.size, mtimeMs: now.mtimeMs };
}

function create(root, v, kind) {
  if (kind !== 'file' && kind !== 'folder') bad('kind must be file or folder');
  const { rel, abs } = resolveIn(root, v, { noGit: true });
  if (!fs.existsSync(path.dirname(abs))) bad('the parent folder does not exist');
  if (fs.existsSync(abs)) bad('something with that name already exists');
  if (kind === 'file') fs.writeFileSync(abs, '', { flag: 'wx' }); else fs.mkdirSync(abs);
  return { path: rel };
}

function rename(root, from, to) {
  const a = resolveIn(root, from, { noGit: true });
  const b = resolveIn(root, to, { noGit: true });
  if (!fs.existsSync(a.abs)) bad('that file no longer exists');
  if (fs.existsSync(b.abs)) bad('something with that name already exists');
  if (!fs.existsSync(path.dirname(b.abs))) bad('the target folder does not exist');
  fs.renameSync(a.abs, b.abs);
  return { from: a.rel, path: b.rel };
}

/** Deletes a file or folder. `trash(absPath)` (the OS recycle bin) is used when given; otherwise the file is removed for good. */
async function remove(root, v, trash) {
  const { rel, abs } = resolveIn(root, v, { noGit: true });
  if (!fs.lstatSync(abs, { throwIfNoEntry: false })) bad('that file no longer exists');
  if (typeof trash === 'function') { try { await trash(abs); return { path: rel, trashed: true }; } catch { /* fall back */ } }
  fs.rmSync(abs, { recursive: true, force: true });
  return { path: rel, trashed: false };
}

/** mtime and size of up to 50 files, to spot a change made outside the editor. A missing file is null. */
function stat(root, paths) {
  if (!Array.isArray(paths) || paths.length > MAX_STAT) bad(`send up to ${MAX_STAT} paths`);
  const out = {};
  for (const p of paths) {
    const { rel, abs } = resolveIn(root, p);
    try { const st = fs.statSync(abs); out[rel] = st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : null; } catch { out[rel] = null; }
  }
  return out;
}

module.exports = { PathError, cleanRel, resolveIn, listDir, listFiles, readFile, writeFile, create, rename, remove, stat, MAX_READ, MAX_WRITE, JUNK };
