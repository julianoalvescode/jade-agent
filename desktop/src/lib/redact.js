'use strict';
// Same patterns as cli/jade_cli/safety.py. Applied in the main process before anything reaches the renderer or a log.
const REDACTED = '[REDACTED]';
const PLAIN = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /\bbearer\s+[A-Za-z0-9._-]{16,}/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
const ASSIGN = /\b(x-api-key|api[_-]?key|apikey|secret|token|password)("?\s*[:=]\s*"?)[^\s"',;]{8,}/gi;

function redact(text) {
  let s = typeof text === 'string' ? text : String(text);
  for (const re of PLAIN) s = s.replace(re, REDACTED);
  return s.replace(ASSIGN, (_m, k, sep) => k + sep + REDACTED);
}

/** Redact every string inside a JSON-like value. */
function scrub(value, depth = 0) {
  if (depth > 20) return null;
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v, depth + 1);
    return out;
  }
  return value;
}

module.exports = { redact, scrub, REDACTED };
