'use strict';
// Gateway settings (Telegram bot, voice key, Slack/Discord/Teams webhooks), kept in the main process. Every secret is encrypted with
// Electron's safeStorage (passed in as `crypto` so tests can use a fake); the renderer only gets the public view: "set / not set" and
// at most the last 4 characters (for a webhook, its host).
const ENC = 'enc:';
const PLATFORMS = ['telegram', 'slack', 'discord', 'teams'];
const HOOKS = ['slack', 'discord', 'teams'];

function createStore({ read, write, crypto }) {
  const g = () => (read().gateway && typeof read().gateway === 'object' ? read().gateway : {});
  const put = (patch) => write({ gateway: { ...g(), ...patch } });
  const canEncrypt = () => { try { return !!crypto.available(); } catch { return false; } };
  const encode = (value) => {
    if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save the gateway secrets. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade.');
    return ENC + crypto.encrypt(value);
  };
  const decode = (stored) => {
    if (typeof stored !== 'string' || !stored.startsWith(ENC)) return '';
    try { return crypto.decrypt(stored.slice(ENC.length)) || ''; } catch { return ''; }
  };
  const last4 = (s) => (s.length > 8 ? s.slice(-4) : '');
  const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

  const secrets = () => g().secrets || {};
  const secret = (k) => decode(secrets()[k]);
  const allow = () => (Array.isArray(g().allow) ? g().allow.filter((a) => Number.isInteger(a.id) && a.id > 0).map((a) => ({ id: a.id, name: String(a.name || '').slice(0, 64) })) : []);

  /** What the renderer may see: no secret value, ever. */
  function view() {
    const s = g();
    const tok = secret('telegramToken');
    const key = secret('voiceKey');
    return {
      encryption: canEncrypt(),
      root: typeof s.root === 'string' ? s.root : '',
      auto: s.auto === true,
      autostart: s.autostart === true,
      backend: ['claude', 'codex', 'kiro', 'api'].includes(s.backend) ? s.backend : '',
      telegram: { tokenSet: !!tok, tokenHint: last4(tok), allow: allow() },
      voice: { keySet: !!key, keyHint: last4(key), baseUrl: typeof s.voiceBaseUrl === 'string' ? s.voiceBaseUrl : '', model: typeof s.voiceModel === 'string' ? s.voiceModel : '' },
      hooks: Object.fromEntries(HOOKS.map((h) => { const u = secret(h); return [h, { set: !!u, host: hostOf(u), hint: last4(u) }]; })),
    };
  }

  /** Plain config for the gateway process (stdin only). Main process only; never return this to the renderer. */
  function config(fallbackRoot) {
    const s = g();
    return {
      telegram: { token: secret('telegramToken'), allow: allow(), root: s.root || fallbackRoot || '', auto: s.auto === true, backend: s.backend || null },
      voice: { api_key: secret('voiceKey'), base_url: s.voiceBaseUrl || undefined, model: s.voiceModel || undefined },
      webhooks: Object.fromEntries(HOOKS.map((h) => [h, secret(h)])),
    };
  }

  /** p: { root, auto, backend, voiceBaseUrl, voiceModel, secrets: {telegramToken, voiceKey, slack, discord, teams}, clear: [names] } (already validated). */
  function save(p) {
    const next = { ...secrets() };
    const patch = {};
    for (const k of ['root', 'auto', 'backend', 'autostart', 'voiceBaseUrl', 'voiceModel']) if (p[k] !== undefined) patch[k] = p[k];
    for (const [k, v] of Object.entries(p.secrets || {})) if (v) next[k] = encode(v); // an empty value keeps what is saved
    for (const k of p.clear || []) delete next[k];
    put({ ...patch, secrets: next });
    return view();
  }

  const setAllow = (list) => put({ allow: list });
  const setAutostart = (on) => put({ autostart: on === true });
  const hasToken = () => !!secret('telegramToken');
  const hook = (name) => secret(name);

  return { canEncrypt, view, config, save, setAllow, setAutostart, hasToken, hook, allow };
}

module.exports = { createStore, PLATFORMS, HOOKS };
