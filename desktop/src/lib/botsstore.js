'use strict';
// Bots settings in the settings file (key `bots`): rules, mail account, run log, inbox log and the ids of mails already handled.
// The two mail passwords are encrypted with safeStorage (`crypto` is passed in so tests can fake it); the page only gets "set / not set".
const ENC = 'enc:';
const MAX_RUNS = 100;
const MAX_INBOX = 100;
const MAX_SEEN = 500;

function createStore({ read, write, crypto, now = Date.now, randomHex }) {
  const b = () => (read().bots && typeof read().bots === 'object' ? read().bots : {});
  const put = (patch) => write({ bots: { ...b(), ...patch } });
  const canEncrypt = () => { try { return !!crypto.available(); } catch { return false; } };
  const enc = (v) => { if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save the mail passwords.'); return ENC + crypto.encrypt(v); };
  const dec = (s) => { if (typeof s !== 'string' || !s.startsWith(ENC)) return ''; try { return crypto.decrypt(s.slice(ENC.length)) || ''; } catch { return ''; } };
  const hex = randomHex || (() => require('node:crypto').randomBytes(4).toString('hex'));

  const rules = () => (Array.isArray(b().rules) ? b().rules : []);
  const mail = () => (b().mail && typeof b().mail === 'object' ? b().mail : {});
  const secrets = () => b().secrets || {};
  const runs = () => (Array.isArray(b().runs) ? b().runs : []);
  const inbox = () => (Array.isArray(b().inbox) ? b().inbox : []);
  const seen = () => (Array.isArray(b().seen) ? b().seen : []);

  function view() {
    const m = mail();
    return {
      encryption: canEncrypt(),
      mail: { imap: m.imap || null, smtp: m.smtp || null, pollMinutes: m.pollMinutes || 5, imapSet: !!dec(secrets().imapPassword), smtpSet: !!dec(secrets().smtpPassword) },
      rules: rules(), runs: runs(), inbox: inbox(),
    };
  }
  /** Main process only: mail settings with the real passwords. */
  function mailConfig() {
    const m = mail();
    return {
      imap: m.imap ? { ...m.imap, password: dec(secrets().imapPassword) } : null,
      smtp: m.smtp ? { ...m.smtp, password: dec(secrets().smtpPassword) } : null,
      pollMinutes: m.pollMinutes || 5,
    };
  }
  function saveMail(p) {
    const next = { ...secrets() };
    for (const [k, v] of Object.entries(p.secrets || {})) next[k] = enc(v);
    for (const k of p.clear || []) delete next[k];
    const m = { ...mail() };
    for (const k of ['imap', 'smtp', 'pollMinutes']) if (p[k] !== undefined) m[k] = p[k];
    put({ mail: m, secrets: next });
  }
  function saveRule(clean, id) {
    const list = rules();
    if (id) {
      const i = list.findIndex((r) => r.id === id);
      if (i < 0) throw new Error('That rule no longer exists.');
      list[i] = { ...list[i], ...clean, id };
      put({ rules: list });
      return list[i];
    }
    const r = { ...clean, id: 'b' + hex(), createdAt: now() };
    put({ rules: [...list, r] });
    return r;
  }
  const removeRule = (id) => put({ rules: rules().filter((r) => r.id !== id) });
  const addRun = (run) => { const list = runs().filter((r) => r.id !== run.id); list.push(run); put({ runs: list.slice(-MAX_RUNS) }); };
  const patchRun = (id, patch) => { const list = runs(); const r = list.find((x) => x.id === id); if (r) { Object.assign(r, patch); put({ runs: list }); } };
  /** One inbox line per mail (keyed by its Message-ID); a repeat updates the line instead of adding another. */
  function noteInbox(entry) {
    const list = inbox();
    const i = entry.key ? list.findIndex((x) => x.key === entry.key) : -1;
    if (i >= 0) list[i] = { ...list[i], ...entry }; else list.push(entry);
    put({ inbox: list.slice(-MAX_INBOX) });
  }
  const markSeen = (key) => { if (key && !seen().includes(key)) put({ seen: [...seen(), key].slice(-MAX_SEEN) }); };

  return { view, mailConfig, saveMail, saveRule, removeRule, rules, runs, inbox, addRun, patchRun, noteInbox, markSeen, hasSeen: (k) => seen().includes(k), canEncrypt };
}

module.exports = { createStore };
