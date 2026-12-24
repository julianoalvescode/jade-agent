'use strict';
// Authentication for the LAN companion (no Electron, no network: testable alone).
//  - A pairing token is random, shown once inside the QR code, valid for 5 minutes and burned the first time it is used.
//  - A paired device gets its own random token (kept in an HttpOnly cookie on the phone). Only its SHA-256 is saved here, so the
//    settings file cannot be used to sign in. Tokens are revoked one by one or all at once from Settings.
//  - Wrong pairing tokens are rate limited per address; every request is rate limited per device.
const crypto = require('node:crypto');

const PAIR_TTL_MS = 5 * 60000;
const MAX_PAIRINGS = 3;
const MAX_DEVICES = 10;
const FAIL_LIMIT = 5;
const FAIL_WINDOW_MS = 60000;
const LOCK_MS = 5 * 60000;
const REQ_LIMIT = 240; // per device per minute
const NAME_MAX = 40;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const token = () => crypto.randomBytes(32).toString('base64url');

/** RFC 1918, loopback and link-local IPv4 (also as an IPv4-mapped IPv6 address). The companion answers nobody else. */
function isPrivateAddress(addr) {
  const a = String(addr || '').replace(/^::ffff:/i, '');
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return a === '::1';
  const [o1, o2] = [Number(m[1]), Number(m[2])];
  return o1 === 10 || o1 === 127 || (o1 === 192 && o2 === 168) || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 169 && o2 === 254);
}

/** The IPv4 addresses the user may pick: private LAN addresses of this computer, plus loopback. `interfaces` = os.networkInterfaces(). */
function lanAddresses(interfaces) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' && i.family !== 4) continue;
      if (isPrivateAddress(i.address) && !i.address.startsWith('169.254.')) out.push({ name, address: i.address, loopback: !!i.internal });
    }
  }
  return out;
}

/** deps: { read() -> { devices: [...] }, write(devices), now() }. */
function createAuth(deps) {
  const now = deps.now || Date.now;
  const pairings = new Map(); // hash -> expires
  const fails = new Map(); // address -> { n, first, lockedUntil }
  const hits = new Map(); // device id -> { n, start }

  const devices = () => deps.read();
  const clean = () => { for (const [h, exp] of pairings) if (exp <= now()) pairings.delete(h); };

  function newPairing() {
    clean();
    if (pairings.size >= MAX_PAIRINGS) pairings.delete(pairings.keys().next().value);
    const t = token();
    const expiresAt = now() + PAIR_TTL_MS;
    pairings.set(sha(t), expiresAt);
    return { token: t, expiresAt };
  }

  function locked(addr) { const f = fails.get(addr); return !!(f && f.lockedUntil > now()); }
  function fail(addr) {
    const f = fails.get(addr);
    if (!f || now() - f.first > FAIL_WINDOW_MS) { fails.set(addr, { n: 1, first: now(), lockedUntil: 0 }); return; }
    f.n += 1;
    if (f.n >= FAIL_LIMIT) f.lockedUntil = now() + LOCK_MS;
  }

  /** Trades a pairing token for a device token. Returns { token, device } or { error, status }. */
  function redeem(pairToken, deviceName, addr) {
    clean();
    if (locked(addr)) return { error: 'Too many wrong codes. Try again in a few minutes.', status: 429 };
    const h = typeof pairToken === 'string' && pairToken.length <= 100 ? sha(pairToken) : '';
    let ok = false;
    for (const k of pairings.keys()) if (h && eq(k, h)) ok = true;
    if (!ok) { fail(addr); return { error: 'That pairing code is not valid or has expired. Create a new one on the computer.', status: 401 }; }
    pairings.delete(h);
    const list = devices();
    if (list.length >= MAX_DEVICES) return { error: 'Too many paired phones. Revoke one in Jade first.', status: 409 };
    const t = token();
    const name = String(deviceName || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, NAME_MAX) || 'Phone';
    const device = { id: crypto.randomBytes(6).toString('hex'), name, hash: sha(t), createdAt: now(), lastSeen: now() };
    deps.write([...list, device]);
    return { token: t, device: publicView(device) };
  }

  /** The device that owns this token, or null. Updates "last seen" at most once a minute. */
  function verify(t) {
    if (typeof t !== 'string' || t.length < 20 || t.length > 100) return null;
    const h = sha(t);
    const list = devices();
    const d = list.find((x) => eq(x.hash, h));
    if (!d) return null;
    if (now() - d.lastSeen > 60000) { d.lastSeen = now(); deps.write(list); }
    return d;
  }

  function allow(deviceId) {
    const h = hits.get(deviceId);
    if (!h || now() - h.start > 60000) { hits.set(deviceId, { n: 1, start: now() }); return true; }
    h.n += 1;
    return h.n <= REQ_LIMIT;
  }

  const publicView = (d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeen: d.lastSeen });
  const list = () => devices().map(publicView);
  const revoke = (id) => { const before = devices(); const next = before.filter((d) => d.id !== id); deps.write(next); return before.length !== next.length; };
  const revokeAll = () => { deps.write([]); pairings.clear(); };
  const dropPairings = () => pairings.clear();

  return { newPairing, redeem, verify, allow, list, revoke, revokeAll, dropPairings, locked, PAIR_TTL_MS };
}

module.exports = { createAuth, isPrivateAddress, lanAddresses, PAIR_TTL_MS, MAX_DEVICES };
