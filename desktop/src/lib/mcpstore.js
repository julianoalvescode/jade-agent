'use strict';
// Saved MCP server settings, kept in the main process. Secret values are encrypted with Electron's safeStorage (passed in as
// `crypto` so tests can use a fake); the renderer only ever gets the public views built here: "set / not set" and at most the last 4 characters.
const mcp = require('./mcp');

const ENC = 'enc:';
const TXT = 'txt:';

function createStore({ read, write, crypto }) {
  const all = () => (Array.isArray(read().mcpServers) ? read().mcpServers : []);
  const put = (list) => write({ mcpServers: list });

  const canEncrypt = () => { try { return !!crypto.available(); } catch { return false; } };
  const encode = (secret, value) => {
    if (!secret) return TXT + value;
    if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save secrets. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade.');
    return ENC + crypto.encrypt(value);
  };
  const decode = (stored) => {
    if (typeof stored !== 'string') return undefined;
    if (stored.startsWith(TXT)) return stored.slice(TXT.length);
    if (stored.startsWith(ENC)) { try { return crypto.decrypt(stored.slice(ENC.length)); } catch { return undefined; } }
    return undefined;
  };

  const rec = (id) => all().find((r) => r.id === id) || null;
  /** Plain values of one server. Main process only; never return this to the renderer. */
  const values = (id) => {
    const r = rec(id);
    const out = {};
    if (r && r.values) for (const [k, s] of Object.entries(r.values)) { const x = decode(s); if (x !== undefined && x !== '') out[k] = x; }
    return out;
  };

  function save(entry, { enabled, values: vals = {}, clear = [] }) {
    const names = new Map((entry.env || []).map((f) => [f.name, f]));
    const list = all().filter((r) => r.id !== entry.id);
    const old = rec(entry.id);
    const next = { id: entry.id, enabled: enabled === true, values: { ...((old && old.values) || {}) } };
    if (entry.custom) next.custom = entry;
    for (const n of clear) delete next.values[n];
    for (const [n, x] of Object.entries(vals)) {
      const f = names.get(n);
      if (!f) throw new Error(`${n} is not a setting of this server`);
      if (x === '') { if (!f.secret) delete next.values[n]; continue; } // an empty secret field means "keep what is saved"
      next.values[n] = encode(f.secret, x);
    }
    for (const n of Object.keys(next.values)) {
      const f = names.get(n);
      // a name that is gone, or a field that used to be secret and no longer is: drop the old value (it would otherwise show as plain text)
      if (!f || (!f.secret && String(next.values[n]).startsWith(ENC))) delete next.values[n];
    }
    if (old && old.lastTest) next.lastTest = old.lastTest;
    list.push(next);
    put(list);
    return next;
  }

  const remove = (id) => put(all().filter((r) => r.id !== id));
  function setTest(id, ok, error) {
    const list = all();
    const r = list.find((x) => x.id === id);
    if (!r) return;
    r.lastTest = ok ? { ok: true } : { ok: false, error: String(error || 'failed').slice(0, 300) };
    put(list);
  }

  /** What the renderer may see about one server: no secret value, ever. */
  function view(entry) {
    const r = rec(entry.id);
    const vals = values(entry.id);
    const fields = (entry.env || []).map((f) => {
      const v = vals[f.name];
      const out = { name: f.name, label: f.label, secret: f.secret, required: f.required, help: f.help, set: v !== undefined };
      if (f.secret) { if (v !== undefined && mcp.last4(v)) out.hint = mcp.last4(v); } else if (v !== undefined) out.value = v;
      return out;
    });
    const missing = mcp.missingRequired(entry, vals);
    let status = 'not set';
    if (r && !missing.length) status = r.lastTest && r.lastTest.ok === false ? 'error' : r.enabled ? 'enabled' : 'ready';
    return { saved: !!r, enabled: !!(r && r.enabled), status, fields, error: r && r.lastTest && r.lastTest.ok === false ? r.lastTest.error : '' };
  }

  const customs = () => all().filter((r) => r.custom).map((r) => mcp.normalizeEntry({ ...r.custom, custom: true })).filter(Boolean);
  const targets = () => ({ claude: false, codex: false, kiro: false, api: false, ...(read().mcpTargets || {}) });
  const setTargets = (t) => write({ mcpTargets: { ...targets(), ...t } });
  const managed = (target) => (read().mcpManaged && Array.isArray(read().mcpManaged[target]) ? read().mcpManaged[target] : []);
  const setManaged = (target, names) => write({ mcpManaged: { ...(read().mcpManaged || {}), [target]: names } });
  const enabledIds = () => all().filter((r) => r.enabled).map((r) => r.id);

  return { canEncrypt, values, save, remove, setTest, view, customs, targets, setTargets, managed, setManaged, enabledIds, rec };
}

module.exports = { createStore };
