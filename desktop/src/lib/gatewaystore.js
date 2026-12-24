'use strict';
// Gateway settings (Telegram bot, Slack app tokens, Teams sign-in, voice key, Slack/Discord/Teams webhooks), kept in the main process.
// Every secret (the Teams refresh token included) is encrypted with Electron's safeStorage (passed in as `crypto` so tests can use a
// fake); the renderer only gets the public view: "set / not set" and at most the last 4 characters (for a webhook, its host).
const ENC = 'enc:';
const PLATFORMS = ['telegram', 'slack', 'discord', 'teams'];
const HOOKS = ['slack', 'discord', 'teams'];
const ID_RE = /^[\w.@-]{1,80}$/;
const AWAY_CHANNELS = ['telegram', 'slack', 'teams'];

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
  const allowOf = (p) => (Array.isArray(g()[p + 'Allow']) ? g()[p + 'Allow'].filter((a) => a && typeof a.id === 'string' && ID_RE.test(a.id)).map((a) => ({ id: a.id, name: String(a.name || '').slice(0, 64) })) : []);
  const away = () => { const a = g().away || {}; return { on: a.on === true, channels: Array.isArray(a.channels) ? a.channels.filter((c) => AWAY_CHANNELS.includes(c)) : [] }; };
  const allow = () => (Array.isArray(g().allow) ? g().allow.filter((a) => Number.isInteger(a.id) && a.id > 0).map((a) => ({ id: a.id, name: String(a.name || '').slice(0, 64) })) : []);

  /** What the renderer may see: no secret value, ever. */
  function view() {
    const s = g();
    const tok = secret('telegramToken');
    const key = secret('voiceKey');
    const bot = secret('slackBot');
    const app = secret('slackApp');
    return {
      away: away(),
      slack: { botSet: !!bot, botHint: last4(bot), appSet: !!app, appHint: last4(app), allow: allowOf('slack') },
      teams: {
        tenant: typeof s.teamsTenant === 'string' ? s.teamsTenant : '', clientId: typeof s.teamsClientId === 'string' ? s.teamsClientId : '',
        signedIn: !!secret('teamsRefresh'), meName: typeof s.teamsMeName === 'string' ? s.teamsMeName : '',
        chatId: typeof s.teamsChatId === 'string' ? s.teamsChatId : '', chatLabel: typeof s.teamsChatLabel === 'string' ? s.teamsChatLabel : '', allow: allowOf('teams'),
      },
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
  function config(fallbackRoot, workspaces) {
    const s = g();
    const shared = { root: s.root || fallbackRoot || '', auto: s.auto === true, backend: s.backend || null };
    return {
      telegram: { token: secret('telegramToken'), allow: allow(), ...shared },
      slack: { bot_token: secret('slackBot'), app_token: secret('slackApp'), allow: allowOf('slack'), ...shared },
      teams: { tenant: s.teamsTenant || 'organizations', client_id: s.teamsClientId || '', refresh_token: secret('teamsRefresh'), chat_id: s.teamsChatId || '', me_id: s.teamsMeId || '', allow: allowOf('teams'), ...shared },
      workspaces: Array.isArray(workspaces) ? workspaces : [],
      voice: { api_key: secret('voiceKey'), base_url: s.voiceBaseUrl || undefined, model: s.voiceModel || undefined },
      webhooks: Object.fromEntries(HOOKS.map((h) => [h, secret(h)])),
    };
  }

  /** p: { root, auto, backend, voiceBaseUrl, voiceModel, secrets: {telegramToken, voiceKey, slack, discord, teams}, clear: [names] } (already validated). */
  function save(p) {
    const next = { ...secrets() };
    const patch = {};
    for (const k of ['root', 'auto', 'backend', 'autostart', 'voiceBaseUrl', 'voiceModel', 'teamsTenant', 'teamsClientId', 'teamsChatId', 'teamsChatLabel', 'teamsMeId', 'teamsMeName', 'slackOn', 'teamsOn']) if (p[k] !== undefined) patch[k] = p[k];
    if (p.away !== undefined) patch.away = p.away;
    if (p.signOut) Object.assign(patch, { teamsChatId: '', teamsChatLabel: '', teamsMeId: '', teamsMeName: '' });
    for (const [k, v] of Object.entries(p.secrets || {})) if (v) next[k] = encode(v); // an empty value keeps what is saved
    for (const k of p.clear || []) delete next[k];
    put({ ...patch, secrets: next });
    return view();
  }

  const setAllow = (list) => put({ allow: list });
  const setAllowFor = (platform, list) => put({ [platform + 'Allow']: list.filter((a) => a && typeof a.id === 'string' && ID_RE.test(a.id)).map((a) => ({ id: a.id, name: String(a.name || '').slice(0, 64) })) });
  /** The Teams refresh token rotates on every refresh: the process sends the new one and it is stored encrypted, never forwarded. */
  const setTeamsRefresh = (token) => put({ secrets: { ...secrets(), teamsRefresh: encode(token) } });
  const away_ = () => away();
  const setAutostart = (on) => put({ autostart: on === true });
  const hasToken = () => !!secret('telegramToken');
  const hook = (name) => secret(name);

  return { canEncrypt, view, config, save, setAllow, setAllowFor, setTeamsRefresh, setAutostart, hasToken, hook, allow, away: away_, hasSlack: () => !!(secret('slackBot') && secret('slackApp')), hasTeams: () => !!(secret('teamsRefresh') && g().teamsChatId) };
}

module.exports = { createStore, PLATFORMS, HOOKS, AWAY_CHANNELS };
