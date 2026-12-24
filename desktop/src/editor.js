'use strict';
// Code editor in the main process: file tree, read, save, create, rename, delete, quick-open list, project search and the
// committed text of a file. Everything works on the project folder of the open session (settings.lastRoot) and nothing else:
// the renderer sends relative paths only (see lib/editorfs.js for the checks).
//
// The editor itself (Monaco) runs in its own frame, served from the app folder over the `jade-editor:` scheme. It needs a
// real origin for its web workers (a file: page cannot start them) and its own CSP (it writes <style> elements). The main
// window keeps its strict CSP; the frame has no access to window.jade and only exchanges messages with the page.
const fs = require('node:fs');
const path = require('node:path');
const fsx = require('./lib/editorfs');

const SCHEME = 'jade-editor';
const HOST = 'app';
const ALLOWED = ['editor', 'assets']; // the only folders of renderer/ the scheme serves
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

class InvalidError extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const need = (p) => { if (!isObj(p)) throw new InvalidError('payload must be an object'); return p; };
const flag = (v) => v === true;

/** Maps a jade-editor://app/<path> URL to a file under renderer/editor or renderer/assets; null for anything else. */
function fileFor(rendererDir, url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${SCHEME}:` || u.hostname !== HOST || u.search || u.hash) return null;
  let rel;
  try { rel = decodeURIComponent(u.pathname).replace(/^\/+/, ''); } catch { return null; }
  const parts = rel.split('/');
  if (!ALLOWED.includes(parts[0]) || parts.some((p) => p === '' || p === '.' || p === '..' || /[\u0000-\u001f\\:]/.test(p))) return null;
  const abs = path.join(rendererDir, ...parts);
  const back = path.relative(rendererDir, abs);
  return back.startsWith('..') || path.isAbsolute(back) ? null : abs;
}

/** Call before the app is ready. */
function registerScheme(protocol, extra) {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }, ...(extra || [])]);
}

/** Call after the app is ready: serves the editor page and the bundled Monaco files, read only. */
function serve(protocol, rendererDir) {
  protocol.handle(SCHEME, async (req) => {
    const abs = req.method === 'GET' ? fileFor(rendererDir, req.url) : null;
    if (!abs) return new Response('Not found', { status: 404 });
    try {
      const body = await fs.promises.readFile(abs);
      const headers = { 'content-type': TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' };
      if (abs.endsWith('.html')) headers['content-security-policy'] = CSP;
      return new Response(body, { status: 200, headers });
    } catch { return new Response('Not found', { status: 404 }); }
  });
}

/** deps: { handle, call, readSettings, trash? } */
function register(deps) {
  const { handle, call, readSettings, trash, remote } = deps;
  const rem = () => (remote && remote.active() ? remote : null); // a remote project is open: the engine on the host does the file work
  const root = () => {
    const r = readSettings().lastRoot;
    if (!r || !fs.existsSync(r) || !fs.statSync(r).isDirectory()) throw new Error('Open a project first.');
    return r;
  };
  const rootName = () => path.basename(root()) || root();

  handle('jade:editorTree', async (p) => {
    const q = p === undefined || p === null ? {} : need(p);
    if (rem()) return { ...(await remote.fs('list', { path: q.path === undefined ? '' : q.path, showIgnored: flag(q.showIgnored) })), root: remote.root().split('/').pop() || remote.root() };
    const r = root();
    return { ...fsx.listDir(r, q.path === undefined ? '' : q.path, { showIgnored: flag(q.showIgnored) }), root: rootName() };
  });
  handle('jade:editorFiles', async (p) => (rem() ? remote.fs('files', { showIgnored: flag(p && p.showIgnored) }) : fsx.listFiles(root(), { showIgnored: flag(p && p.showIgnored) })));
  handle('jade:editorRead', async (p) => (rem() ? remote.fs('read', { path: need(p).path }) : fsx.readFile(root(), need(p).path)));
  handle('jade:editorWrite', async (p) => {
    const q = need(p);
    if (q.expectedMtime !== undefined && typeof q.expectedMtime !== 'number') throw new InvalidError('expectedMtime must be a number');
    if (rem()) return remote.fs('write', { path: q.path, content: q.content, bom: flag(q.bom), expectedMtime: q.expectedMtime, force: flag(q.force) });
    return fsx.writeFile(root(), q.path, q.content, { bom: flag(q.bom), expectedMtime: q.expectedMtime, force: flag(q.force) });
  });
  handle('jade:editorCreate', async (p) => { const q = need(p); if (rem()) return remote.fs('create', { path: q.path, kind: q.kind }); return fsx.create(root(), q.path, q.kind); });
  handle('jade:editorRename', async (p) => { const q = need(p); if (rem()) return remote.fs('rename', { from: q.from, to: q.to }); return fsx.rename(root(), q.from, q.to); });
  handle('jade:editorDelete', async (p) => (rem() ? remote.fs('delete', { path: need(p).path }) : fsx.remove(root(), need(p).path, trash)));
  handle('jade:editorStat', async (p) => (rem() ? remote.fs('stat', { paths: need(p).paths }) : fsx.stat(root(), need(p).paths)));
  handle('jade:editorSearch', async (p) => {
    const q = need(p);
    if (typeof q.query !== 'string' || !q.query || q.query.length > 200) throw new InvalidError('query must be 1 to 200 characters');
    if (q.include !== undefined && (typeof q.include !== 'string' || q.include.length > 200)) throw new InvalidError('include must be short text');
    if (rem()) return remote.fs('search', { query: q.query, regex: flag(q.regex), case: flag(q.case), word: flag(q.word), include: q.include, limit: Number.isInteger(q.limit) ? q.limit : 300 });
    const req = { root: root(), query: q.query, regex: flag(q.regex), case: flag(q.case), word: flag(q.word), limit: Number.isInteger(q.limit) ? q.limit : 300 };
    if (q.include) req.include = q.include;
    return call('editor_search', req, 30000);
  });
  handle('jade:editorHead', async (p) => {
    const file = fsx.cleanRel(need(p).path);
    if (rem()) return remote.fs('head', { path: file });
    return call('editor_head', { root: root(), file }, 20000);
  });
}

module.exports = { register, registerScheme, serve, fileFor, SCHEME, CSP, InvalidError };
