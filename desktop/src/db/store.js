'use strict';
// What the Database page keeps on this computer. Connections (no passwords) live in the app settings, per project folder. Passwords are
// encrypted with the OS keychain through Electron's safeStorage, the same way Environments keeps its secrets, and never leave this file.
// Query history and saved queries live in db-data.json in the app data folder, never inside the project, so they cannot reach git.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ENC = 'enc:';
const MAX_CONNS = 60;
const MAX_HISTORY = 100;
const MAX_SAVED = 200;
const MAX_SQL_KEPT = 20000;
const PROTECTED_TAGS = ['prod', 'uat'];

function createStore({ readSettings, writeSettings, safeStorage, userData, platform = process.platform }) {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const canEncrypt = () => {
    try {
      return !!safeStorage && safeStorage.isEncryptionAvailable()
        && !(platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text');
    } catch { return false; }
  };

  // -- connections ---------------------------------------------------------------------------
  const allConns = () => (isObj(readSettings().dbConns) ? readSettings().dbConns : {});
  const conns = (root) => (Array.isArray(allConns()[root]) ? allConns()[root] : []);
  const get = (root, id) => conns(root).find((c) => c.id === id) || null;
  function save(root, c) {
    const list = conns(root).slice();
    const id = c.id || crypto.randomBytes(8).toString('hex');
    const old = list.findIndex((x) => x.id === id);
    if (old < 0 && list.length >= MAX_CONNS) throw new Error(`A project can have at most ${MAX_CONNS} connections.`);
    // Read-only is on by default for prod and uat. Someone who turns it off on purpose keeps that choice.
    const readOnly = typeof c.readOnly === 'boolean' ? c.readOnly : PROTECTED_TAGS.includes(c.tag);
    const clean = { ...c, id, readOnly };
    delete clean.password;
    if (old >= 0) list[old] = clean; else list.push(clean);
    writeSettings({ dbConns: { ...allConns(), [root]: list } });
    return clean;
  }
  function remove(root, id) {
    const list = conns(root).filter((c) => c.id !== id);
    const all = { ...allConns() };
    if (list.length) all[root] = list; else delete all[root];
    writeSettings({ dbConns: all });
    dropSecret(root, id);
    const d = readData();
    if (d.history[id]) { delete d.history[id]; writeData(d); }
  }

  // -- passwords -----------------------------------------------------------------------------
  const secrets = () => (isObj(readSettings().dbSecrets) ? readSettings().dbSecrets : {});
  function readSecret(root, id) {
    const v = (secrets()[root] || {})[id];
    if (typeof v !== 'string' || !v.startsWith(ENC)) return undefined;
    try { return safeStorage.decryptString(Buffer.from(v.slice(ENC.length), 'base64')); } catch { return undefined; }
  }
  function putSecret(root, id, value) {
    if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save passwords. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade.');
    const all = { ...secrets() };
    all[root] = { ...(all[root] || {}), [id]: ENC + safeStorage.encryptString(value).toString('base64') };
    writeSettings({ dbSecrets: all });
  }
  function dropSecret(root, id) {
    const all = { ...secrets() };
    if (!all[root]) return;
    const mine = { ...all[root] };
    delete mine[id];
    if (Object.keys(mine).length) all[root] = mine; else delete all[root];
    writeSettings({ dbSecrets: all });
  }
  const hasSecret = (root, id) => readSecret(root, id) !== undefined;

  // -- history and saved queries -------------------------------------------------------------
  const file = () => path.join(userData(), 'db-data.json');
  function readData() {
    try {
      const d = JSON.parse(fs.readFileSync(file(), 'utf8'));
      return { history: isObj(d.history) ? d.history : {}, saved: isObj(d.saved) ? d.saved : {} };
    } catch { return { history: {}, saved: {} }; }
  }
  function writeData(d) {
    const f = file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 });
    fs.renameSync(tmp, f);
  }
  const history = (connId) => (readData().history[connId] || []);
  function addHistory(connId, entry) {
    const d = readData();
    const list = d.history[connId] || [];
    list.unshift({ ...entry, sql: String(entry.sql).slice(0, MAX_SQL_KEPT), at: Date.now() });
    d.history[connId] = list.slice(0, MAX_HISTORY);
    writeData(d);
  }
  function clearHistory(connId) { const d = readData(); delete d.history[connId]; writeData(d); }
  const saved = (root) => (readData().saved[root] || []);
  function saveQuery(root, q) {
    const d = readData();
    const list = d.saved[root] || [];
    const id = q.id || crypto.randomBytes(8).toString('hex');
    const item = { id, name: q.name, sql: String(q.sql).slice(0, MAX_SQL_KEPT), ...(q.connId ? { connId: q.connId } : {}), at: Date.now() };
    const i = list.findIndex((x) => x.id === id);
    if (i >= 0) list[i] = item; else { if (list.length >= MAX_SAVED) throw new Error(`A project can keep at most ${MAX_SAVED} saved queries.`); list.push(item); }
    d.saved[root] = list;
    writeData(d);
    return item;
  }
  function deleteQuery(root, id) { const d = readData(); d.saved[root] = (d.saved[root] || []).filter((x) => x.id !== id); if (!d.saved[root].length) delete d.saved[root]; writeData(d); }

  return { canEncrypt, conns, get, save, remove, readSecret, putSecret, dropSecret, hasSecret, history, addHistory, clearHistory, saved, saveQuery, deleteQuery };
}

module.exports = { createStore, PROTECTED_TAGS, MAX_HISTORY };
