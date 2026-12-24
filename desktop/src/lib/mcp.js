'use strict';
// MCP servers: catalog checks, placeholder resolution and the config writers for each AI tool. Pure functions, no Electron,
// no disk access (src/lib/mcpapply.js does the file work). Secrets only exist here as arguments; nothing in this file logs or stores them.

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
const MARK = '# managed by Jade';
const TARGETS = ['claude', 'codex', 'kiro', 'api'];
const SECRET_TEXT = '<secret>';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, n) : '');

/** An https documentation link with no credentials or odd characters, or '' when it is not one. */
function docsUrl(input) {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(input)) return '';
  try {
    const u = new URL(input);
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return '';
    return u.toString();
  } catch { return ''; }
}

function field(f) {
  if (!isObj(f) || typeof f.name !== 'string' || !ENV_RE.test(f.name)) return null;
  return { name: f.name, label: clip(f.label, 80) || f.name, secret: f.secret === true, required: f.required === true, help: clip(f.help, 300) };
}

/** One catalog entry from the engine (or the custom form) in the shape the rest of the app trusts; null when it is malformed. */
function normalizeEntry(e) {
  if (!isObj(e) || typeof e.id !== 'string' || !ID_RE.test(e.id)) return null;
  const transport = e.transport === 'http' ? 'http' : e.transport === 'stdio' ? 'stdio' : null;
  if (!transport) return null;
  const out = {
    id: e.id, name: clip(e.name, 80) || e.id, vendor: clip(e.vendor, 80), category: clip(e.category, 40) || 'Other', description: clip(e.description, 400),
    docs_url: docsUrl(e.docs_url), transport, notes: clip(e.notes, 400),
    env: (Array.isArray(e.env) ? e.env : []).slice(0, 24).map(field).filter(Boolean),
    platforms: (Array.isArray(e.platforms) ? e.platforms : []).slice(0, 6).map((p) => clip(p, 20)).filter(Boolean),
  };
  if (transport === 'stdio') {
    out.command = clip(e.command, 300);
    if (!out.command) return null;
    out.args = (Array.isArray(e.args) ? e.args : []).slice(0, 40).filter((a) => typeof a === 'string').map((a) => clip(a, 500));
  } else {
    out.url = typeof e.url === 'string' && /^https?:\/\/[^\s\u0000-\u001f]{1,500}$/.test(e.url) ? e.url : '';
    if (!out.url) return null;
    out.headers = (Array.isArray(e.headers) ? e.headers : []).slice(0, 16)
      .filter((h) => isObj(h) && typeof h.name === 'string' && HEADER_RE.test(h.name))
      .map((h) => ({ name: h.name, value_template: clip(h.value_template, 500) }));
  }
  if (e.custom === true) out.custom = true;
  return out;
}

function normalizeCatalog(list) {
  const seen = new Set();
  const out = [];
  for (const e of Array.isArray(list) ? list.slice(0, 500) : []) {
    const n = normalizeEntry(e);
    if (n && !seen.has(n.id)) { seen.add(n.id); out.push(n); }
  }
  return out;
}

// Used only when the engine's `mcp_catalog` request fails. Three real, public servers; the UI says they are built in.
const FALLBACK_CATALOG = normalizeCatalog([
  { id: 'filesystem', name: 'Filesystem', vendor: 'Model Context Protocol', category: 'Built-in examples', transport: 'stdio', command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '${ALLOWED_DIR}'], description: 'Lets an AI read and write files inside one folder you choose.',
    docs_url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem', env: [{ name: 'ALLOWED_DIR', label: 'Folder the AI may use', secret: false, required: true, help: 'An absolute path, for example C:\\Users\\you\\notes.' }] },
  { id: 'fetch', name: 'Fetch', vendor: 'Model Context Protocol', category: 'Built-in examples', transport: 'stdio', command: 'uvx', args: ['mcp-server-fetch'],
    description: 'Downloads a web page and gives the AI its text. Needs uv installed.', docs_url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch', env: [] },
  { id: 'brave-search', name: 'Brave Search', vendor: 'Brave', category: 'Built-in examples', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-brave-search'],
    description: 'Web search through the Brave Search API. Needs your own API key.', docs_url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/brave-search',
    env: [{ name: 'BRAVE_API_KEY', label: 'Brave API key', secret: true, required: true, help: 'Created in the Brave Search API dashboard.' }] },
]);

/** Names the entry asks the user for (`env` list), secret ones first marked. */
const secretNames = (entry) => (entry.env || []).filter((f) => f.secret).map((f) => f.name);

function missingRequired(entry, values) {
  return (entry.env || []).filter((f) => f.required && !(values && values[f.name])).map((f) => f.name);
}

/**
 * Turns a catalog entry plus the user's values into the server config the engine and the writers use.
 * With `refs`, secret values stay as `${NAME}` references instead of the real value.
 */
function resolveServer(entry, values, opts = {}) {
  const secrets = new Set(secretNames(entry));
  const get = (n) => {
    const x = values ? values[n] : undefined;
    if (typeof x !== 'string' || x === '') return undefined;
    return opts.refs && secrets.has(n) ? '${' + n + '}' : x;
  };
  const sub = (s) => String(s).replace(PLACEHOLDER, (_m, n) => { const x = get(n); return x === undefined ? '' : x; });
  const unresolved = (s) => [...String(s).matchAll(PLACEHOLDER)].some((m) => get(m[1]) === undefined);
  const out = { id: entry.id, name: entry.name, transport: entry.transport };
  if (entry.transport === 'stdio') {
    out.command = entry.command;
    out.args = (entry.args || []).map(sub);
    out.env = {};
    for (const f of entry.env || []) { const x = get(f.name); if (x !== undefined) out.env[f.name] = x; }
  } else {
    out.url = sub(entry.url);
    out.headers = {};
    for (const h of entry.headers || []) if (!unresolved(h.value_template)) out.headers[h.name] = sub(h.value_template);
  }
  return out;
}

/** A custom server built from the form: stdio gets environment variables, http gets headers. */
function customEntry(c) {
  const id = c.id;
  const rows = c.rows || [];
  if (c.transport === 'stdio') {
    return normalizeEntry({ id, name: c.name, vendor: 'Custom', category: 'Custom', transport: 'stdio', command: c.command, args: c.args || [], custom: true,
      env: rows.map((r) => ({ name: r.key, label: r.key, secret: r.secret === true, required: false })) });
  }
  const names = rows.map((r) => 'H_' + r.key.toUpperCase().replace(/-/g, '_'));
  return normalizeEntry({ id, name: c.name, vendor: 'Custom', category: 'Custom', transport: 'http', url: c.url, custom: true,
    headers: rows.map((r, i) => ({ name: r.key, value_template: '${' + names[i] + '}' })),
    env: rows.map((r, i) => ({ name: names[i], label: r.key, secret: r.secret === true, required: false })) });
}

// -- masking ------------------------------------------------------------------------
const tomlInner = (s) => tomlStr(s).slice(1, -1);
/** Replaces every secret (raw, JSON-escaped and TOML-escaped) in `text` with a marker. */
function maskText(text, secrets) {
  let s = String(text);
  const all = [...new Set((secrets || []).filter((x) => typeof x === 'string' && x.length >= 4))].sort((a, b) => b.length - a.length);
  for (const x of all) for (const form of new Set([x, JSON.stringify(x).slice(1, -1), tomlInner(x)])) s = s.split(form).join(SECRET_TEXT);
  return s;
}
/** "saved" hint: the last 4 characters, only when the secret is long enough that 4 characters reveal little. */
const last4 = (s) => (typeof s === 'string' && s.length >= 12 ? s.slice(-4) : '');

// -- JSON-shaped configs (Claude Code, Kiro) -----------------------------------------
const pruneEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => !(Array.isArray(v) && !v.length) && !(isObj(v) && !Object.keys(v).length)));
function claudeJson(s) {
  return s.transport === 'stdio' ? pruneEmpty({ type: 'stdio', command: s.command, args: s.args, env: s.env }) : pruneEmpty({ type: 'http', url: s.url, headers: s.headers });
}
function kiroEntry(s) {
  return s.transport === 'stdio' ? pruneEmpty({ command: s.command, args: s.args, env: s.env }) : pruneEmpty({ url: s.url, headers: s.headers });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Merges `desired` ({name: entry}) into a JSON config's `mcpServers` object. Only names in `prevManaged` are ever
 * removed or replaced; a name that exists but was not written by Jade is skipped. Unrelated content is untouched.
 * Returns the original text unchanged when nothing changes (so repeated applies are byte-identical).
 */
function mergeJsonServers(text, desired, prevManaged, key = 'mcpServers') {
  let root = {};
  if (String(text).trim()) {
    try { root = JSON.parse(text); } catch { throw new Error('the file is not valid JSON, so Jade left it alone'); }
    if (!isObj(root)) throw new Error('the file is not a JSON object, so Jade left it alone');
  }
  if (root[key] !== undefined && !isObj(root[key])) throw new Error(`"${key}" is not an object, so Jade left the file alone`);
  const servers = root[key] ? { ...root[key] } : {};
  const prev = new Set(prevManaged || []);
  const res = { added: [], updated: [], removed: [], skipped: [], managed: [], changes: [] };
  for (const name of prev) {
    if (!(name in desired) && name in servers) { res.changes.push({ op: 'remove', name, old: servers[name], next: null }); delete servers[name]; res.removed.push(name); }
  }
  for (const [name, entry] of Object.entries(desired)) {
    if (name in servers && !prev.has(name)) { res.skipped.push({ name, reason: 'a server with this name already exists and was not added by Jade' }); continue; }
    res.managed.push(name);
    if (!(name in servers)) { res.added.push(name); res.changes.push({ op: 'add', name, old: null, next: entry }); }
    else if (!same(servers[name], entry)) { res.updated.push(name); res.changes.push({ op: 'update', name, old: servers[name], next: entry }); }
    servers[name] = entry;
  }
  const dirty = res.added.length || res.updated.length || res.removed.length;
  if (!dirty) return { ...res, text, changed: false };
  const next = { ...root };
  next[key] = servers;
  if (!Object.keys(servers).length && root[key] === undefined) delete next[key];
  return { ...res, text: JSON.stringify(next, null, 2) + '\n', changed: true };
}

// -- TOML (Codex config.toml) ----------------------------------------------------------
function tomlStr(s) {
  return '"' + String(s).replace(/[\\"\u0000-\u001f\u007f]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' }[c] || '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))) + '"';
}
const tomlKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlStr(k));
const REF_ONLY = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const REF_BEARER = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

/**
 * The lines Jade writes for one server. `lit` has real values; `ref` (optional) has `${NAME}` for secrets, and is used for
 * Codex's own env-var fields (`env_vars`, `bearer_token_env_var`, `env_http_headers`) where they apply.
 */
function codexBlock(lit, ref) {
  const id = lit.id;
  const L = [MARK, `[mcp_servers.${tomlKey(id)}]`];
  const subs = [];
  if (lit.transport === 'stdio') {
    L.push(`command = ${tomlStr(lit.command)}`);
    if (lit.args && lit.args.length) L.push(`args = [${lit.args.map(tomlStr).join(', ')}]`);
    const env = {};
    const envVars = [];
    for (const [k, val] of Object.entries(lit.env || {})) {
      const r = ref && ref.env ? ref.env[k] : undefined;
      if (r !== undefined && REF_ONLY.test(r)) envVars.push(k); else env[k] = val;
    }
    if (envVars.length) L.push(`env_vars = [${envVars.map(tomlStr).join(', ')}]`);
    if (Object.keys(env).length) subs.push([`mcp_servers.${tomlKey(id)}.env`, env]);
  } else {
    L.push(`url = ${tomlStr(lit.url)}`);
    const hdr = {}; const envHdr = {};
    for (const [k, val] of Object.entries(lit.headers || {})) {
      const r = ref && ref.headers ? ref.headers[k] : undefined;
      let m;
      if (r !== undefined && k.toLowerCase() === 'authorization' && (m = REF_BEARER.exec(r))) L.push(`bearer_token_env_var = ${tomlStr(m[1])}`);
      else if (r !== undefined && (m = REF_ONLY.exec(r))) envHdr[k] = m[1];
      else hdr[k] = val;
    }
    if (Object.keys(hdr).length) subs.push([`mcp_servers.${tomlKey(id)}.http_headers`, hdr]);
    if (Object.keys(envHdr).length) subs.push([`mcp_servers.${tomlKey(id)}.env_http_headers`, envHdr]);
  }
  for (const [name, kv] of subs) { L.push(`[${name}]`); for (const [k, val] of Object.entries(kv)) L.push(`${tomlKey(k)} = ${tomlStr(val)}`); }
  return L;
}

const HEADER_LINE = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(#.*)?$/;
function headerPath(line) {
  const m = HEADER_LINE.exec(line.replace(/\r$/, ''));
  if (!m) return null;
  const parts = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(\.|$)/y;
  let i = 0; const s = m[1];
  while (i < s.length) {
    re.lastIndex = i;
    const t = re.exec(s);
    if (!t) return null;
    parts.push(t[1] !== undefined ? t[1] : t[2] !== undefined ? t[2] : t[3]);
    i = re.lastIndex;
    if (t[4] === '') break;
  }
  return parts;
}
const isMarker = (line) => line.replace(/\r$/, '').trim() === MARK;
const isBlankOrComment = (line) => { const t = line.trim(); return t === '' || t.startsWith('#'); };

/** Every `# managed by Jade` region: [{name, start, end}] (end exclusive, trailing blanks and comments excluded). */
function managedRegions(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!isMarker(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    const p = j < lines.length ? headerPath(lines[j]) : null;
    if (!p || p[0] !== 'mcp_servers' || p.length < 2) continue;
    const name = p[1];
    let k = j + 1;
    for (; k < lines.length; k += 1) {
      if (isMarker(lines[k])) break;
      const q = headerPath(lines[k]);
      if (q && !(q[0] === 'mcp_servers' && q[1] === name)) break;
    }
    let end = k;
    while (end > j + 1 && isBlankOrComment(lines[end - 1])) end -= 1;
    out.push({ name, start: i, end });
    i = end - 1;
  }
  return out;
}

/** Names of [mcp_servers.X] tables that exist outside Jade-managed regions. */
function unmanagedServerNames(lines, regions) {
  const inside = (i) => regions.some((r) => i >= r.start && i < r.end);
  const names = new Set();
  lines.forEach((l, i) => { if (inside(i)) return; const p = headerPath(l); if (p && p[0] === 'mcp_servers' && p.length >= 2) names.add(p[1]); });
  return names;
}

/**
 * Applies `desired` ({name: lines[]}) to a config.toml text. Replaces or removes only `# managed by Jade` regions, appends new ones,
 * and keeps every other byte as it was. A name that exists as an unmanaged table is skipped.
 */
function mergeToml(text, desired) {
  const src = String(text);
  const crlf = src.includes('\r\n');
  const endsNl = src.endsWith('\n');
  const lines = src === '' ? [] : src.split('\n');
  if (endsNl) lines.pop();
  const eolFix = (arr) => (crlf ? arr.map((l) => l + '\r') : arr);
  const regions = managedRegions(lines);
  const unmanaged = unmanagedServerNames(lines, regions);
  const res = { added: [], updated: [], removed: [], skipped: [], changes: [] };
  const want = new Map(Object.entries(desired));
  const done = new Set();
  for (const r of [...regions].reverse()) {
    const old = lines.slice(r.start, r.end);
    if (!want.has(r.name) || done.has(r.name)) {
      lines.splice(r.start, r.end - r.start);
      if (r.start > 0 && lines[r.start - 1].trim() === '') lines.splice(r.start - 1, 1);
      res.removed.push(r.name);
      res.changes.push({ op: 'remove', name: r.name, old: old.map((l) => l.replace(/\r$/, '')), next: [] });
    } else {
      done.add(r.name);
      const next = eolFix(want.get(r.name));
      if (!same(old, next)) { lines.splice(r.start, r.end - r.start, ...next); res.updated.push(r.name); res.changes.push({ op: 'update', name: r.name, old: old.map((l) => l.replace(/\r$/, '')), next: want.get(r.name) }); }
    }
  }
  for (const [name, block] of want) {
    if (done.has(name)) continue;
    if (unmanaged.has(name)) { res.skipped.push({ name, reason: 'a [mcp_servers.' + name + '] table already exists in the file and was not added by Jade' }); continue; }
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push(crlf ? '\r' : '');
    lines.push(...eolFix(block));
    res.added.push(name);
    res.changes.push({ op: 'add', name, old: [], next: block });
  }
  const dirty = res.added.length || res.updated.length || res.removed.length;
  if (!dirty) return { ...res, text: src, changed: false };
  const out = lines.join('\n') + (lines.length && (endsNl || res.added.length || !src) ? '\n' : '');
  return { ...res, text: out, changed: true };
}

// -- line diff (for the preview) ----------------------------------------------------------
/** `+` / `-` / ` ` lines between two line arrays (longest common subsequence; inputs are small). */
function diffLines(a, b) {
  const n = a.length; const m = b.length;
  if (n * m > 250000) return [...a.map((s) => ({ t: '-', s })), ...b.map((s) => ({ t: '+', s }))];
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: ' ', s: a[i] }); i += 1; j += 1; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', s: a[i] }); i += 1; } else { out.push({ t: '+', s: b[j] }); j += 1; }
  }
  while (i < n) { out.push({ t: '-', s: a[i] }); i += 1; }
  while (j < m) { out.push({ t: '+', s: b[j] }); j += 1; }
  return out;
}
const jsonLines = (v) => (v === null || v === undefined ? [] : JSON.stringify(v, null, 2).split('\n'));

module.exports = {
  PLACEHOLDER, ID_RE, ENV_RE, HEADER_RE, MARK, TARGETS, SECRET_TEXT, FALLBACK_CATALOG,
  docsUrl, normalizeEntry, normalizeCatalog, secretNames, missingRequired, resolveServer, customEntry, maskText, last4,
  claudeJson, kiroEntry, mergeJsonServers, tomlStr, codexBlock, mergeToml, managedRegions, headerPath, diffLines, jsonLines,
};
