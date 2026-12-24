'use strict';
// Main-process side of the Projects rail: the list of projects and groups lives in the settings file (key `projects`). The page never
// writes it directly: it sends one action, this file runs it through the shared reducer (renderer/features/projects-core.js, which throws
// on anything invalid) and saves the result. Removing a project only edits the list: no file is ever deleted.
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/projects-core');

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
    const next = core.reduce(load(), a);
    writeSettings({ projects: next });
    return next;
  });
  handle('jade:projectsTree', async () => {
    const s = load();
    const roots = s.projects.map((x) => x.path).filter(isDir);
    if (!roots.length) return { trees: [] };
    const r = await call('projects_tree', { roots }, 90000);
    (r.trees || []).forEach((t) => (t.worktrees || []).forEach((w) => { known.add(norm(w.path)); owners.set(norm(w.path), t.root); }));
    s.projects.forEach((x) => known.add(norm(x.path)));
    return r;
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
