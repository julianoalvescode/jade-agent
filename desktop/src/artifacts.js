'use strict';
// Main-process side of Artifacts. The page hands over the text of an artifact (checked by lib/artifacts.js) and gets back a URL
// of the `jade-artifact:` scheme to put in a sandboxed frame. The scheme only answers GET for ids this process created.
// It also saves an artifact to a file the user picks (Download).
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const A = require('./lib/artifacts');

const SCHEME = 'jade-artifact';
const HOST = 'a';
/** Entry for protocol.registerSchemesAsPrivileged (the editor's registerScheme adds it to its own call: one call only). */
const SCHEME_DEF = { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } };

function idFromUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${SCHEME}:` || u.hostname !== HOST || u.search || u.hash) return null;
  const id = u.pathname.replace(/^\/+/, '');
  return A.isId(id) ? id : null;
}

function register({ handle, getWin, dialog, protocol }) {
  const store = A.createStore(() => randomBytes(12).toString('hex'));
  protocol.handle(SCHEME, async (req) => {
    const id = req.method === 'GET' ? idFromUrl(req.url) : null;
    const r = A.respond(id ? store.get(id) : null);
    return new Response(r.body, { status: r.status, headers: r.headers });
  });
  handle('jade:artifactPut', async (p) => {
    const id = store.put(p);
    const kind = p.kind;
    return { id, url: kind === 'html' || kind === 'svg' ? `${SCHEME}://${HOST}/${id}` : '' };
  });
  handle('jade:artifactSave', async (p) => {
    const v = A.validate(p);
    const r = await dialog.showSaveDialog(getWin(), { title: 'Save artifact', defaultPath: A.fileName(p.name, v.kind) });
    if (r.canceled || !r.filePath) return { saved: false };
    fs.writeFileSync(r.filePath, v.content, 'utf8');
    return { saved: true, name: require('node:path').basename(r.filePath) };
  });
}

module.exports = { register, idFromUrl, SCHEME, HOST, SCHEME_DEF };
