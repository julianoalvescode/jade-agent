'use strict';
// Main-process side of cross-session recall: validated IPC handlers that forward to the engine (recall_search, recall_summary,
// recall_rebuild, set_recall). The index lives in the engine's config folder; nothing here reads the history files.
const rc = require('./lib/recall');

function register({ handle, call }) {
  handle('jade:recallSearch', async (p) => call('recall_search', rc.recallSearch(p), 30000));
  handle('jade:recallSummary', async (p) => call('recall_summary', rc.recallSummary(p), 240000));
  handle('jade:recallRebuild', async () => call('recall_rebuild', {}, 120000));
  handle('jade:recallSet', async (p) => call('set_recall', rc.recallEnabled(p)));
}

module.exports = { register };