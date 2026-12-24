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
const SECRET_NAMES = ['telegramToken', 'voiceKey', 'slack', 'discord', 'teams', 'slackBot', 'slackApp'];
const CHANNELS = ['telegram', 'slack', 'teams'];
const TENANT_RE = /^(?:organizations|common|consumers|[0-9a-fA-F-]{36}|(?:[\w-]+\.)+[A-Za-z]{2,})$/;
const GUID_RE = /^[0-9a-fA-F-]{36}$/;
const ID_RE = /^[\w.@-]{1,80}$/;
const CHAT_RE = /^[\w:.@%=+-]{1,200}$/;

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
  if (p.slackBot) { out.secrets.slackBot = text(p.slackBot, 'slackBot', 220); if (!/^xoxb-[\w-]{10,200}$/.test(out.secrets.slackBot)) bad('the Slack bot token looks wrong (it starts with xoxb-)'); }
  if (p.slackApp) { out.secrets.slackApp = text(p.slackApp, 'slackApp', 320); if (!/^xapp-[\w-]{10,300}$/.test(out.secrets.slackApp)) bad('the Slack app-level token looks wrong (it starts with xapp-)'); }
  if (p.teamsTenant !== undefined) { out.teamsTenant = text(p.teamsTenant, 'teamsTenant', 80); if (out.teamsTenant && !TENANT_RE.test(out.teamsTenant)) bad('the tenant is a domain, a GUID, or "organizations"'); }
  if (p.teamsClientId !== undefined) { out.teamsClientId = text(p.teamsClientId, 'teamsClientId', 80); if (out.teamsClientId && !GUID_RE.test(out.teamsClientId)) bad('the Application (client) ID is a GUID like 11111111-2222-3333-4444-555555555555'); }
  if (p.teamsChatId !== undefined) { out.teamsChatId = text(p.teamsChatId, 'teamsChatId', 200); if (out.teamsChatId && !CHAT_RE.test(out.teamsChatId)) bad('that does not look like a Teams chat id'); }
  if (p.teamsChatLabel !== undefined) out.teamsChatLabel = text(p.teamsChatLabel, 'teamsChatLabel', 80);
  if (p.signOut === true) { out.signOut = true; }
  if (p.away !== undefined) {
    if (!isObj(p.away) || typeof p.away.on !== 'boolean' || !Array.isArray(p.away.channels) || !p.away.channels.every((c) => CHANNELS.includes(c))) bad('away needs on (true or false) and a list of channels');
    out.away = { on: p.away.on, channels: [...new Set(p.away.channels)] };
  }
  for (const h of ['slack', 'discord', 'teams']) if (p[h]) out.secrets[h] = hookUrl(h, p[h]);
  if (p.clear !== undefined) {
    if (!Array.isArray(p.clear) || p.clear.length > 8 || !p.clear.every((c) => SECRET_NAMES.includes(c))) bad('clear lists secret names');
    out.clear = [...new Set(p.clear)];
  }
  return out;
}

function gatewayPair(p) {
  if (!isObj(p) || typeof p.code !== 'string' || !/^\d{6}$/.test(p.code) || typeof p.accept !== 'boolean') bad('pair needs a 6 digit code and accept true or false');
  return { code: p.code, accept: p.accept };
}

function gatewayUnpair(p) {
  const platform = isObj(p) && p.platform !== undefined ? p.platform : 'telegram';
  if (!CHANNELS.includes(platform)) bad('platform is not allowed');
  if (platform === 'telegram') {
    if (!isObj(p) || !Number.isInteger(p.userId) || p.userId < 1) bad('userId must be a positive whole number');
  } else if (!isObj(p) || typeof p.userId !== 'string' || !ID_RE.test(p.userId)) bad('userId is not valid');
  return { userId: p.userId, platform };
}

function gatewayChannel(p) {
  if (!isObj(p) || !CHANNELS.includes(p.platform)) bad('platform is not allowed');
  return { platform: p.platform };
}

function gatewayTeamsPick(p) {
  if (!isObj(p) || typeof p.id !== 'string' || !CHAT_RE.test(p.id)) bad('that does not look like a Teams chat id');
  return { id: p.id, label: text(typeof p.label === 'string' ? p.label : '', 'label', 80) };
}

function gatewayTest(p) {
  if (!isObj(p) || !PLATFORMS.includes(p.target)) bad('target is not allowed');
  return { target: p.target };
}

module.exports = { gatewaySave, gatewayPair, gatewayUnpair, gatewayChannel, gatewayTeamsPick, gatewayTest, hookUrl, PLATFORMS, CHANNELS };
