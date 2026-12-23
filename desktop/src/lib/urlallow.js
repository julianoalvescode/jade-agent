'use strict';
// External links open in the OS browser only when the URL passes this allowlist.
const HOSTS = new Set([
  'github.com', 'www.github.com', 'julianoalvescode.github.io',
  'python.org', 'www.python.org',
  'code.claude.com', 'docs.anthropic.com', 'claude.com', 'www.claude.com',
  'developers.openai.com', 'openai.com', 'kiro.dev', 'nodejs.org',
]);

/** Returns the normalized URL string when allowed, else null. */
function allowExternal(input) {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(input)) return null;
  let u;
  try { u = new URL(input); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== '443') return null;
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return null;
  return u.toString();
}

/** True when `url` is the app's own page (a file URL inside `rendererDir`). */
function isOwnPage(url, rendererFileUrl) {
  try {
    const a = new URL(url);
    const b = new URL(rendererFileUrl);
    return a.protocol === 'file:' && a.pathname === b.pathname;
  } catch { return false; }
}

module.exports = { allowExternal, isOwnPage, HOSTS };
