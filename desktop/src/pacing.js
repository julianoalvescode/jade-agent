'use strict';
// Main-process side of Pacing: validated IPC to the engine (cli/jade_cli/serve_pacing.py) and delivery of an alert to the phone channels
// when Away mode is on (src/gateway.js). The math lives in the engine; nothing here decides what is over pace.
const pv = require('./lib/pacing');

function register({ handle, call, getGateway }) {
  handle('jade:pacing', async (p) => call('pacing', pv.pacing(p), 30000));
  handle('jade:pacingSave', async (p) => call('pacing_save', pv.pacingSave(p), 30000));
  handle('jade:pacingPlan', async (p) => call('pacing_plan', pv.pacingPlan(p), 30000));
  handle('jade:pacingAway', async (p) => {
    const g = getGateway();
    const a = pv.pacingAway(p);
    return g && g.deliverAway ? g.deliverAway('\u26a0 ' + a.title, a.text) : { sent: 0 };
  });
}

module.exports = { register };
