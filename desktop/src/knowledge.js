'use strict';
// Main-process side of Project knowledge: per project instructions and text files, kept in the settings file (key
// `projectKnowledge`, no secrets) and handed to the engine as `project_context` when a session starts in that project or in
// one of its worktrees. The page sends one action; lib/knowledge.js validates it. Files are read here (the page never gets a path).
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const K = require('./lib/knowledge');

function register({ handle, readSettings, writeSettings, getWin, dialog, projects }) {
  const all = () => K.sanitize(readSettings().projectKnowledge);
  const isProject = (p) => typeof p === 'string' && path.isAbsolute(p) && projects.list().some((x) => K.norm(x) === K.norm(p));
  const keyOf = (p) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('invalid request: root must be a project folder');
    const owner = projects.ownerOf(p);
    const k = owner || (isProject(p) ? p : null);
    if (!k) throw new Error('Add this folder to the Projects rail first.');
    return K.norm(k);
  };
  const rootOf = (p) => { if (!p || typeof p !== 'object') throw new Error('invalid request: payload must be an object'); return p.root; };
  const view = (entry) => {
    const c = K.compose(entry);
    return {
      instructions: entry.instructions, enabled: entry.enabled, limits: K.LIMITS, used: c.used, limit: c.limit, items: c.items,
      files: entry.files.map((f) => ({ id: f.id, name: f.name, chars: f.text.length, enabled: f.enabled })), preview: c.text,
    };
  };
  const save = (key, entry) => { const next = all(); next[key] = entry; writeSettings({ projectKnowledge: next }); return view(entry); };

  handle('jade:knowledgeGet', async (p) => view(all()[keyOf(rootOf(p))] || K.emptyEntry()));
  handle('jade:knowledgeAction', async (p) => {
    const key = keyOf(rootOf(p));
    const a = p.action;
    if (!a || typeof a !== 'object' || !['setInstructions', 'setEnabled', 'removeFile', 'toggleFile'].includes(a.type)) throw new Error('invalid request: unknown action');
    return save(key, K.reduce(all()[key], a));
  });
  handle('jade:knowledgeAddFiles', async (p) => {
    const key = keyOf(rootOf(p));
    const win = getWin();
    const r = await dialog.showOpenDialog(win, { title: 'Add knowledge files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Text files', extensions: ['md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'csv', 'ts', 'tsx', 'js', 'jsx', 'py', 'java', 'go', 'rs', 'sql', 'html', 'css', 'toml', 'xml'] }, { name: 'All files', extensions: ['*'] }] });
    let entry = all()[key] || K.emptyEntry();
    if (r.canceled || !r.filePaths.length) return view(entry);
    const errors = [];
    for (const f of r.filePaths.slice(0, K.LIMITS.files)) {
      try {
        const st = fs.statSync(f);
        if (!st.isFile()) throw new K.KnowledgeError('That is not a file.');
        if (st.size > K.LIMITS.fileBytes) throw new K.KnowledgeError(`${path.basename(f)} is larger than ${Math.round(K.LIMITS.fileBytes / 1000)} KB.`);
        const text = K.cleanFileText(fs.readFileSync(f));
        entry = K.reduce(entry, { type: 'addFile', id: randomBytes(6).toString('hex'), name: path.basename(f), text });
      } catch (e) { errors.push(`${path.basename(f)}: ${e.message}`); }
    }
    const out = save(key, entry);
    if (errors.length) out.errors = errors.slice(0, 5);
    return out;
  });

  /** The block for a session that starts in `root`; '' when the folder is not in a project or the project has none. */
  function contextFor(root) {
    try {
      const owner = projects.ownerOf(root) || (isProject(root) ? root : null);
      if (!owner) return '';
      return K.compose(all()[K.norm(owner)]).text;
    } catch { return ''; }
  }
  return { contextFor };
}

module.exports = { register };
