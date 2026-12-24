'use strict';
// An SSH tunnel for one database connection: `ssh -N -L 127.0.0.1:<free port>:<db host>:<db port> <host alias>`, using the hosts the user
// already has in the ssh config (the Remote page). ssh runs without a shell and without prompts (BatchMode), so keys come from the
// ssh agent as always and Jade never sees them.
const net = require('node:net');
const { spawn } = require('node:child_process');
const sh = require('../lib/sshhosts');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
const canConnect = (port) => new Promise((resolve) => {
  const c = net.connect({ host: '127.0.0.1', port }, () => { c.destroy(); resolve(true); });
  c.on('error', () => resolve(false));
});

/** argv for ssh (exported for tests): the alias and the target are validated by dbvalidate before they get here. */
function argv(alias, localPort, host, port) {
  if (!sh.ALIAS.test(alias)) throw new Error('ssh host looks wrong');
  if (!/^[A-Za-z0-9._:[\]-]{1,253}$/.test(host) || !Number.isInteger(port)) throw new Error('database host looks wrong');
  return [...sh.baseOpts({}), '-o', 'ExitOnForwardFailure=yes', '-N', '-L', `127.0.0.1:${localPort}:${host}:${port}`, '--', alias];
}

async function open({ alias, host, port, spawnFn = spawn, wait = 12000 }) {
  const local = await freePort();
  const child = spawnFn('ssh', argv(alias, local, host, port), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let err = '';
  let exited = null;
  child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  child.on('exit', (code) => { exited = code === null ? 1 : code; });
  child.on('error', (e) => { exited = 127; err = e.code === 'ENOENT' ? 'ssh was not found. Install the OpenSSH client.' : String(e.message); });
  const end = Date.now() + wait;
  while (Date.now() < end) {
    if (exited !== null) throw new Error(sh.explainSsh(err, exited));
    if (await canConnect(local)) return { localPort: local, close: () => { try { child.kill(); } catch { /* gone */ } } };
    await new Promise((r) => setTimeout(r, 200));
  }
  try { child.kill(); } catch { /* gone */ }
  throw new Error('The SSH tunnel did not open in time.');
}

module.exports = { open, argv };
