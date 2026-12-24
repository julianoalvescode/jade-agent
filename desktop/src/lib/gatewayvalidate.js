'use strict';
// Payloads for the Gateway page. Same rules as cli/jade_cli/gateway.py (which checks again): https webhooks on the right hosts.
const { ValidationError } = require('./validate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const PLATFORMS = ['telegram', 'slack', 'discord', 'teams'];
const HOOK_RULES = {
  slack: [/^hooks\.slack\.com$/, /^\/services\/.+/],
  discord: [/^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/, /^\/api\/webhooks\/.+/],
  teams: [/^(?:[\w-]+\.)*(?:webhook\.office\.com|logic\.azure\.com|powerplatform\.com|office\.com)$/, /^\/.+/],
};
const SECRET_NAMES = ['telegramToken', 'voiceKey', 'slack', 'discord', 'teams'];

function text(v, name, max) {
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f]/.test(v)) bad(`${name} is not valid`);
  return v.trim();
}

function hookUrl(platform, v) {
  const s = text(v, platform, 2000);
  let u;
  try { u = new URL(s); } catch { bad(`${platform} must be a URL`); }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) bad(`${platform} must be an https URL`);
  const [host, pathRe] = HOOK_RULES[platform];
  if (!host.test(u.hostname.toLowerCase()) || !pathRe.test(u.pathname)) bad(`that does not look like a ${platform} incoming-webhook URL`);
  return s;
}

function baseUrl(v) {
  const s = text(v, 'voiceBaseUrl', 300).replace(/\/+$/, '');
  let u;
  try { u = new URL(s); } catch { bad('voiceBaseUrl must be a URL'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || u.username || u.password) bad('voiceBaseUrl must be https (http only for localhost)');
  return s;
}

function gatewaySave(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = { secrets: {}, clear: [] };
  if (p.root !== undefined) { out.root = text(p.root, 'root', 1024); }
  if (p.auto !== undefined) { if (typeof p.auto !== 'boolean') bad('auto must be true or false'); out.auto = p.auto; }
  if (p.backend !== undefined) { if (!['', 'claude', 'codex', 'kiro', 'api'].includes(p.backend)) bad('backend is not allowed'); out.backend = p.backend; }
  if (p.voiceBaseUrl !== undefined) out.voiceBaseUrl = p.voiceBaseUrl === '' ? '' : baseUrl(p.voiceBaseUrl);
  if (p.voiceModel !== undefined) out.voiceModel = text(p.voiceModel, 'voiceModel', 80);
  if (p.telegramToken) {
    out.secrets.telegramToken = text(p.telegramToken, 'telegramToken', 120);
    if (!/^\d{3,15}:[\w-]{20,80}$/.test(out.secrets.telegramToken)) bad('the Telegram bot token looks wrong (expected 123456:ABC...)');
  }
  if (p.voiceKey) out.secrets.voiceKey = text(p.voiceKey, 'voiceKey', 300);
  for (const h of ['slack', 'discord', 'teams']) if (p[h]) out.secrets[h] = hookUrl(h, p[h]);
  if (p.clear !== undefined) {
    if (!Array.isArray(p.clear) || p.clear.length > 5 || !p.clear.every((c) => SECRET_NAMES.includes(c))) bad('clear lists secret names');
    out.clear = [...new Set(p.clear)];
  }
  return out;
}

function gatewayPair(p) {
  if (!isObj(p) || typeof p.code !== 'string' || !/^\d{6}$/.test(p.code) || typeof p.accept !== 'boolean') bad('pair needs a 6 digit code and accept true or false');
  return { code: p.code, accept: p.accept };
}

function gatewayUnpair(p) {
  if (!isObj(p) || !Number.isInteger(p.userId) || p.userId < 1) bad('userId must be a positive whole number');
  return { userId: p.userId };
}

function gatewayTest(p) {
  if (!isObj(p) || !PLATFORMS.includes(p.target)) bad('target is not allowed');
  return { target: p.target };
}

module.exports = { gatewaySave, gatewayPair, gatewayUnpair, gatewayTest, hookUrl, PLATFORMS };
