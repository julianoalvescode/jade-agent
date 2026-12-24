'use strict';
// Main-process side of Nano bots: validated IPC to the engine (cli/jade_cli/serve_nano.py). The engine owns the bots, the queue and the
// runs; task changes come back as `nano_task` events on the normal event channel.
const nv = require('./lib/nano');

function register({ handle, call }) {
  handle('jade:nanoState', async () => call('nano_state', {}, 30000));
  handle('jade:nanoSave', async (p) => call('nano_save', nv.nanoSave(p), 30000));
  handle('jade:nanoDelete', async (p) => call('nano_delete', nv.nanoDelete(p), 30000));
  handle('jade:nanoRestore', async () => call('nano_restore_presets', {}, 30000));
  handle('jade:nanoSettings', async (p) => call('nano_settings', nv.nanoSettings(p), 30000));
  handle('jade:nanoRun', async (p) => call('nano_run', nv.nanoRun(p), 30000));
  handle('jade:nanoCancel', async (p) => call('nano_cancel', nv.nanoTask(p), 30000));
  handle('jade:nanoRetry', async (p) => call('nano_retry', nv.nanoTask(p), 30000));
  handle('jade:nanoClear', async () => call('nano_clear', {}, 30000));
}

module.exports = { register };
