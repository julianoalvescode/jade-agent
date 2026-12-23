'use strict';
// Pure helpers for the Preview pane and the Terminal pane (main process side). No Electron here, so they are unit tested.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Returns the normalized URL when it is http://localhost:<port>, http://127.0.0.1:<port> or http://[::1]:<port> (no port means 80); else null. */
function allowPreviewUrl(input) {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(input)) return null;
  let u;
  try { u = new URL(input); } catch { return null; }
  if (u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  if (!LOCAL_HOSTS.has(u.hostname.toLowerCase())) return null;
  const port = Number(u.port || 80); // an http URL without a port is port 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return u.toString();
}

/** What the user types in the URL bar: "3000", ":3000", "localhost:3000/x" or a full URL. Returns an allowed URL or null. */
function parsePreviewInput(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  if (!s) return null;
  if (/^:?\d{1,5}$/.test(s)) s = 'http://localhost:' + s.replace(':', '');
  else if (/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(s)) s = 'http://' + s;
  return allowPreviewUrl(s);
}

/** Sub-resources and sockets the preview page may load: local http/ws, inline data and blobs. Everything else is cancelled. */
function allowPreviewRequest(url) {
  if (typeof url !== 'string') return false;
  if (/^(data|blob|about|devtools):/i.test(url)) return true;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'ws:') return false;
  return LOCAL_HOSTS.has(u.hostname.toLowerCase()) && !u.username && !u.password;
}

const MAX_COMMAND = 4000;
/** One command line typed by the user: a non-empty string, no NUL, no line break, no other control characters. */
function checkCommand(text) {
  if (typeof text !== 'string') return { ok: false, error: 'command must be a string' };
  const s = text.trim();
  if (!s) return { ok: false, error: 'command is empty' };
  if (s.length > MAX_COMMAND) return { ok: false, error: 'command is too long' };
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(s)) return { ok: false, error: 'command must be one line without control characters' };
  return { ok: true, command: s };
}

// Names that may carry a secret, or that configure Jade/Electron itself, never reach the user's command.
const SECRET_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PWD_?FILE|CREDENTIALS?|PAT|COOKIE|AUTH|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY|SESSION_?KEY)(_|$)|KEY$|^(JADE_|ELECTRON_|NODE_OPTIONS$|ANTHROPIC_|OPENAI_|CODEX_|CLAUDE|KIRO_|GITHUB_|GH_|AWS_|AZURE_|SYSTEM_ACCESSTOKEN$)/i;
function cleanEnv(env) {
  const out = {};
  for (const [k, val] of Object.entries(env || {})) {
    if (typeof val !== 'string' || SECRET_NAME.test(k)) continue;
    out[k] = val;
  }
  return out;
}

const MAX_LINES = 5000;
const MAX_LINE_CHARS = 4000;
/** Keeps the last `max` lines of a stream. `\r` rewinds the current line (progress bars), `\r\n` and `\n` end it. */
class OutputBuffer {
  constructor(max = MAX_LINES) { this.max = max; this.lines = []; this.cur = ''; this.cr = false; this.dropped = 0; }
  /** Returns the lines this chunk completed and how many old lines fell off the front. */
  push(chunk) {
    const done = [];
    for (const ch of String(chunk)) {
      if (this.cr) { this.cr = false; if (ch === '\n') { done.push(this.cur); this.cur = ''; continue; } this.cur = ''; }
      if (ch === '\r') this.cr = true;
      else if (ch === '\n') { done.push(this.cur); this.cur = ''; }
      else if (this.cur.length < MAX_LINE_CHARS) this.cur += ch;
    }
    this.lines.push(...done);
    const over = Math.max(0, this.lines.length - this.max);
    if (over) { this.lines.splice(0, over); this.dropped += over; }
    return { done, over };
  }
  text() { return this.lines.concat(this.cur ? [this.cur] : []).join('\n'); }
}

// CSI (colors, cursor), OSC (titles, links) and lone ESC sequences. Used for text that goes to the AI.
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\u001b/g;
function stripAnsi(s) { return String(s).replace(ANSI_RE, ''); }

/** The tail of an output for the composer: ANSI stripped, last `maxLines` lines, at most `maxChars` characters. */
function tailText(text, maxLines = 200, maxChars = 20000) {
  let lines = stripAnsi(text).split('\n');
  if (lines.length > maxLines) lines = lines.slice(-maxLines);
  const t = lines.join('\n');
  return t.length > maxChars ? t.slice(-maxChars) : t;
}

module.exports = { stripAnsi, tailText, allowPreviewUrl, parsePreviewInput, allowPreviewRequest, checkCommand, cleanEnv, OutputBuffer, LOCAL_HOSTS, MAX_COMMAND, MAX_LINES };
