'use strict';
// A self-signed TLS certificate made with node:crypto only (ECDSA P-256, SHA-256), for the LAN companion. node has no certificate
// builder, so the few DER structures are written by hand. The certificate is valid for 30 days and names the IP the server binds to.
const crypto = require('node:crypto');

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 128 ? Buffer.from([n]) : (n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const seq = (...p) => der(0x30, ...p);
const set = (...p) => der(0x31, ...p);
const oid = (bytes) => der(0x06, Buffer.from(bytes));
const utf8 = (s) => der(0x0c, Buffer.from(s, 'utf8'));
const octets = (b) => der(0x04, b);
const ctx = (n, ...p) => der(0xa0 + n, ...p);
const time = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return der(0x17, Buffer.from(`${String(d.getUTCFullYear()).slice(2)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`));
};

const OID_ECDSA_SHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02];
const OID_CN = [0x55, 0x04, 0x03];
const OID_SAN = [0x55, 0x1d, 0x11];
const OID_BASIC = [0x55, 0x1d, 0x13];

function ipBytes(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m || m.slice(1).some((n) => Number(n) > 255)) throw new Error('The certificate needs an IPv4 address.');
  return Buffer.from(m.slice(1).map(Number));
}

/** { key, cert } as PEM strings, valid for `days` from `now`, for the IPv4 address `ip` (also `localhost`). */
function selfSigned(ip, { now = new Date(), days = 30 } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = seq(set(seq(oid(OID_CN), utf8('Jade Companion'))));
  const sigAlg = seq(oid(OID_ECDSA_SHA256));
  const san = seq(oid(OID_SAN), octets(seq(der(0x82, Buffer.from('localhost')), der(0x87, ipBytes(ip)))));
  const basic = seq(oid(OID_BASIC), der(0x01, Buffer.from([0xff])), octets(seq(der(0x01, Buffer.from([0x00])))));
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; if (serial[0] === 0) serial[0] = 1;
  const tbs = seq(
    ctx(0, der(0x02, Buffer.from([2]))), // version 3
    der(0x02, serial), sigAlg, name,
    seq(time(new Date(now.getTime() - 60000)), time(new Date(now.getTime() + days * 86400000))),
    name, publicKey.export({ type: 'spki', format: 'der' }),
    ctx(3, seq(san, basic)),
  );
  const signature = crypto.sign('sha256', tbs, privateKey); // DER encoded ECDSA signature
  const cert = seq(tbs, sigAlg, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const b64 = cert.toString('base64').match(/.{1,64}/g).join('\n');
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n` };
}

module.exports = { selfSigned };
