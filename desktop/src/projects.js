'use strict';
// Main-process side of the Projects rail: the list of projects and groups lives in the settings file (key `projects`). The page never
// writes it directly: it sends one action, this file runs it through the shared reducer (renderer/features/projects-core.js, which throws
// on anything invalid) and saves the result. Removing a project only edits the list: no file is ever deleted.
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/projects-core');
const wv = require('./lib/wsvalidate');

function register({ handle, call, readSettings, writeSettings, shell }) {
  const owners = new Map(); // worktree folder -> the project folder it belongs to (project knowledge follows the project, src/knowledge.js)
  const known = new Set(); // folders the engine reported for a listed project: the only ones the page may ask to reveal
  const norm = core.norm;
  const load = () => core.sanitize(readSettings().projects);
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

  handle('jade:projectsGet', async () => load());
  handle('jade:projectsDispatch', async (p) => {
    if (!p || typeof p !== 'object' || !p.action || typeof p.action !== 'object') throw new Error('invalid request: action is required');
    const a = p.action;
    if (a.type === 'addProject') {
      if (typeof a.path !== 'string' || !path.isAbsolute(a.path)) throw new Error('Choose a folder on this computer.');
      if (!isDir(a.path)) throw new Error('That is not a folder.');
      a.path = path.resolve(a.path);
    }
    const state = load();
    if (a.type === 'addWorkspace' || a.type === 'rescanWorkspace') {
      // the page sends what the scan found; only real repository folders inside the workspace folder are kept
      const g = a.type === 'rescanWorkspace' ? state.groups.find((x) => x.id === a.id) : null;
      const rootIn = a.type === 'rescanWorkspace' ? (g && g.root) : a.root;
      if (typeof rootIn !== 'string' || !path.isAbsolute(rootIn) || !isDir(rootIn)) throw new Error('Choose a folder on this computer.');
      const root = path.resolve(rootIn);
      if (a.type === 'addWorkspace') a.root = root;
      if (!Array.isArray(a.repos)) throw new Error('invalid request: repos must be a list');
      a.repos = a.repos.filter((r) => r && typeof r.path === 'string' && path.isAbsolute(r.path)).map((r) => ({ ...r, path: path.resolve(r.path) }))
        .filter((r) => norm(r.path).startsWith(norm(root) + '/') && isDir(r.path) && fs.existsSync(path.join(r.path, '.git')));
    }
    const next = core.reduce(state, a);
    writeSettings({ projects: next });
    return next;
  });
  handle('jade:projectsTree', async () => {
    const s = load();
    const roots = s.projects.map((x) => x.path).filter(isDir);
    if (!roots.length) return { trees: [] };
    const parts = []; // the engine takes up to 60 folders per request
    for (let i = 0; i < roots.length; i += 60) parts.push(call('projects_tree', { roots: roots.slice(i, i + 60) }, 90000));
    const r = { trees: (await Promise.all(parts)).flatMap((x) => x.trees || []) };
    (r.trees || []).forEach((t) => (t.worktrees || []).forEach((w) => { known.add(norm(w.path)); owners.set(norm(w.path), t.root); }));
    s.projects.forEach((x) => known.add(norm(x.path)));
    return r;
  });
  // Which repositories does this folder hold? The engine reads the folder (stdlib, no git); nothing is added until the page dispatches.
  handle('jade:projectsScan', async (p) => {
    const r = wv.scan(p);
    if (!path.isAbsolute(r.root) || !isDir(r.root)) throw new Error('Choose a folder on this computer.');
    return call('workspace_scan', { root: path.resolve(r.root), depth: r.depth }, 30000);
  });
  handle('jade:projectReveal', async (p) => {
    if (!p || typeof p.path !== 'string' || !path.isAbsolute(p.path)) throw new Error('invalid request: path must be a folder path');
    const target = path.resolve(p.path);
    if (!known.has(norm(target)) && !load().projects.some((x) => norm(x.path) === norm(target))) throw new Error('That folder is not one of your projects.');
    if (!isDir(target)) throw new Error('That folder no longer exists.');
    const err = await shell.openPath(target);
    if (err) throw new Error(err);
    return true;
  });
  return { ownerOf: (folder) => owners.get(norm(folder)) || null, list: () => load().projects.map((x) => x.path) };
}

module.exports = { register };
