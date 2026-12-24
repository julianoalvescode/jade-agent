'use strict';
// Main-process side of workspaces and file drops: validated IPC handlers that forward to the engine (workspace_*, repos_status) or
// check dropped files (src/lib/dropfiles.js). The engine does the git work; a workspace is only ever named by its registry id.
const fs = require('node:fs');
const path = require('node:path');
const wv = require('./lib/wsvalidate');
const drop = require('./lib/dropfiles');

function register({ handle, call, pickedFiles }) {
  const dir = (p) => { if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error('That folder does not exist.'); return p; };
  handle('jade:workspaceBranches', async (p) => call('workspace_branches', { root: dir(wv.rootOnly(p).root) }, 30000));
  handle('jade:workspaceCreate', async (p) => { const r = wv.create(p); dir(r.root); return call('workspace_create', r, 120000); });
  handle('jade:workspaceList', async () => call('workspace_list', {}, 60000));
  handle('jade:workspaceMerge', async (p) => call('workspace_merge', wv.merge(p), 120000));
  handle('jade:workspaceArchive', async (p) => call('workspace_archive', wv.force(p), 120000));
  handle('jade:workspaceDeleteBranch', async (p) => call('workspace_delete_branch', wv.force(p), 60000));
  handle('jade:workspacePr', async (p) => call('workspace_pr', wv.pr(p), 120000));
  handle('jade:workspaceTouch', async (p) => call('workspace_touch', wv.idOnly(p), 10000));
  handle('jade:reposStatus', async (p) => call('repos_status', { root: dir(wv.rootOnly(p).root) }, 60000));

  // Dropped files: classify them against the project root. Files that may be shown as thumbnails are remembered for imageData.
  handle('jade:dropPrepare', async (p) => {
    const r = wv.drop(p);
    const c = drop.classify(r.paths, r.root);
    c.items.forEach((it) => { if (it.kind === 'image') pickedFiles.add(path.resolve(it.path)); });
    return c;
  });
  // Copy the files that are outside the project into <root>/.jade/attachments. Only after the user confirmed in the page.
  handle('jade:dropCopy', async (p) => {
    const r = wv.dropCopy(p);
    if (!r.confirm) throw new Error('Copying files into the project needs your confirmation.');
    const c = drop.classify(r.paths, r.root);
    const outside = c.items.filter((it) => !it.inside);
    const copies = drop.copyInto(outside, r.root);
    copies.forEach((f) => pickedFiles.add(path.resolve(f)));
    const map = {};
    outside.forEach((it, i) => { map[it.path] = copies[i]; });
    return { copies: map, rejected: c.rejected };
  });
}

module.exports = { register };
