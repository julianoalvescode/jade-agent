'use strict';
// Finds out whether a project folder is a back end, lists its OpenAPI files and reads route annotations and decorators from the
// source as a best effort (regular expressions, not a parser: a route built at run time is not found). Read only; stays inside the folder.
const fs = require('node:fs');
const path = require('node:path');
const { blankRequest, newId } = require('./apiformat');

const SKIP = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', 'out', 'target', 'bin', 'obj', 'vendor', '.gradle', '.idea', '.vscode', 'coverage', '.next', '.cache', '.jade', '.jade-worktrees', 'site-packages']);
const CODE = /\.(java|kt|cs|js|jsx|ts|mjs|cjs|py|go)$/i;
const MAX_VISIT = 6000; // files looked at per scan
const MAX_BYTES = 400 * 1024;
const MAX_DEPTH = 8;
const SPEC_NAME = /(openapi|swagger)[^/\\]*\.(json|ya?ml)$/i;

function walk(root, fn) {
  let seen = 0;
  const go = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (seen >= MAX_VISIT) return;
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name) && depth < MAX_DEPTH) go(p, depth + 1); } else if (e.isFile()) { seen += 1; fn(p, e.name); }
    }
  };
  go(root, 0);
  return seen >= MAX_VISIT;
}
const readSmall = (p, max = MAX_BYTES) => { try { const st = fs.statSync(p); if (st.size > max) return ''; return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');

const FRAMEWORKS = [
  { file: /^pom\.xml$/, test: /spring-boot-starter-web|spring-webmvc|quarkus-(resteasy|rest)|jersey|micronaut-http|vertx-web/i, name: 'Java (Spring, Quarkus or Jakarta REST)' },
  { file: /^build\.gradle(\.kts)?$/, test: /spring-boot-starter-web|spring-webmvc|quarkus|jersey|micronaut-http|ktor/i, name: 'Java or Kotlin (Spring, Quarkus or Ktor)' },
  { file: /^package\.json$/, test: /"(express|fastify|@nestjs\/core|koa|@hapi\/hapi|hono|restify|@trpc\/server)"/, name: 'Node.js (Express, Fastify, Nest or similar)' },
  { file: /^(requirements[^/]*\.txt|pyproject\.toml|Pipfile|setup\.py)$/, test: /\b(fastapi|flask|django|starlette|aiohttp|sanic|tornado)\b/i, name: 'Python (FastAPI, Flask or Django)' },
  { file: /\.csproj$/, test: /Microsoft\.NET\.Sdk\.Web|Microsoft\.AspNetCore/i, name: 'ASP.NET' },
  { file: /^go\.mod$/, test: /gin-gonic\/gin|labstack\/echo|go-chi\/chi|gorilla\/mux|gofiber\/fiber|julienschmidt\/httprouter|^module\s/m, name: 'Go' },
  { file: /^manage\.py$/, test: /django/i, name: 'Python (Django)' },
];

/** { backend, frameworks[], specs[] (project-relative), testHint }. Cheap: manifests and spec files only. */
function detect(root) {
  const frameworks = new Set(); const specs = []; const tests = new Set();
  const capped = walk(root, (p, name) => {
    const depth = rel(root, p).split('/').length;
    if (depth <= 4) {
      for (const f of FRAMEWORKS) {
        if (!f.file.test(name)) continue;
        const t = readSmall(p, 200 * 1024);
        if (name === 'go.mod' ? /(gin-gonic|labstack|go-chi|gorilla\/mux|gofiber|httprouter)/.test(t) : f.test.test(t)) frameworks.add(f.name);
        if (name === 'package.json') for (const k of ['jest', 'vitest', 'mocha', 'supertest', 'ava', 'tap']) if (new RegExp(`"${k}"`).test(t)) tests.add(k);
        if (name === 'pom.xml' || /^build\.gradle/.test(name)) { if (/quarkus/i.test(t)) tests.add('JUnit 5 with Quarkus test'); else if (/spring-boot-starter-test|spring-boot/i.test(t)) tests.add('JUnit 5 with Spring Boot Test'); if (/rest-assured/i.test(t)) tests.add('REST Assured'); }
        if (/^(requirements|pyproject|Pipfile)/.test(name) && /pytest/i.test(t)) tests.add('pytest');
        if (/\.csproj$/.test(name)) { if (/xunit/i.test(t)) tests.add('xUnit'); else if (/nunit/i.test(t)) tests.add('NUnit'); }
      }
    }
    if (SPEC_NAME.test(name) && depth <= 5 && specs.length < 20) {
      const head = readSmall(p, 2 * 1024 * 1024).slice(0, 4000);
      if (/["']?(openapi|swagger)["']?\s*:/i.test(head)) specs.push(rel(root, p));
    }
  });
  if (!frameworks.size && !specs.length) { // plain Go net/http, a Python app with no manifest entry: look for a route in a few files
    let n = 0;
    walk(root, (p, name) => { if (n < 400 && /\.go$/.test(name) && /http\.HandleFunc\(|http\.ListenAndServe\(/.test(readSmall(p, 60 * 1024))) { frameworks.add('Go'); } n += 1; });
  }
  const hint = [...tests];
  if (frameworks.has('Go')) hint.push('go test');
  return { backend: frameworks.size > 0 || specs.length > 0, frameworks: [...frameworks], specs, testHint: hint.join(', '), capped };
}

// -- route scan -------------------------------------------------------------------------------------------------------------------------
function norm(...parts) {
  let s = '/' + parts.filter((x) => typeof x === 'string' && x !== '').map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
  s = s.replace(/\{([A-Za-z0-9_]+)(?::[^}]*)?\}/g, '{$1}').replace(/<(?:[A-Za-z]+:)?([A-Za-z0-9_]+)>/g, '{$1}').replace(/\/:([A-Za-z0-9_]+)\??/g, '/{$1}').replace(/\/\*[A-Za-z0-9_]*/g, '/{wildcard}');
  return s.length > 300 ? s.slice(0, 300) : s;
}
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const ROUTE_NOISE = /^(axios|http|https|got|superagent|request|supertest|cy|client|api|ky|\$http|this\.http|fetch)$/;

function scanFile(text, file) {
  const out = [];
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  const add = (method, p, group, idx) => { if (p === null || p === undefined) return; out.push({ method: method.toUpperCase(), path: p, group, line: lineOf(text, idx) }); };
  const ext = path.extname(file).toLowerCase();

  if (ext === '.java' || ext === '.kt') {
    const cm = /\b(?:class|interface)\s+(\w+)/.exec(text);
    const classIdx = cm ? cm.index : text.length;
    const group = cm ? cm[1] : base;
    const classBase = (() => { const m = /@(?:RequestMapping|Path)\s*\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)"/.exec(text.slice(0, classIdx)); return m ? m[1] : ''; })();
    for (const m of text.matchAll(/@(Get|Post|Put|Patch|Delete)Mapping\b(?:\s*\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)")?/g)) if (m.index > classIdx) add(m[1], norm(classBase, m[2] || ''), group, m.index);
    for (const m of text.matchAll(/@RequestMapping\s*\(([^)]*)\)/g)) {
      if (m.index < classIdx) continue;
      const meth = /RequestMethod\.(\w+)/.exec(m[1]); const pth = /(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)"/.exec(m[1]);
      add(meth ? meth[1] : 'GET', norm(classBase, pth ? pth[1] : ''), group, m.index);
    }
    for (const m of text.matchAll(/@(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
      if (m.index < classIdx) continue;
      const near = text.slice(Math.max(classIdx, m.index - 160), m.index + 220);
      const pm = /@Path\s*\(\s*"([^"]*)"/.exec(near);
      add(m[1], norm(classBase, pm ? pm[1] : ''), group, m.index);
    }
  } else if (ext === '.cs') {
    const cm = /\bclass\s+(\w+?)(?:Controller)?\b/.exec(text); const classIdx = cm ? cm.index : text.length;
    const group = cm ? cm[1] : base;
    const rm = /\[Route\(\s*"([^"]*)"/.exec(text.slice(0, classIdx));
    const classBase = rm ? rm[1].replace(/\[controller\]/gi, group.toLowerCase()) : '';
    for (const m of text.matchAll(/\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/g)) if (m.index > classIdx) add(m[1], norm(classBase, m[2] || ''), group, m.index);
    for (const m of text.matchAll(/\.Map(Get|Post|Put|Patch|Delete)\(\s*"([^"]*)"/g)) add(m[1], norm(m[2]), base, m.index);
  } else if (ext === '.py') {
    const pre = /APIRouter\([^)]*prefix\s*=\s*['"]([^'"]*)['"]/.exec(text);
    for (const m of text.matchAll(/^\s*@(\w+)\.(get|post|put|patch|delete|head|options)\(\s*(['"])([^'"]*)\3/gm)) add(m[2], norm(pre ? pre[1] : '', m[4]), m[1] === 'app' ? base : m[1] + ' (' + base + ')', m.index);
    for (const m of text.matchAll(/^\s*@(\w+)\.route\(\s*(['"])([^'"]*)\2([^)]*)\)/gm)) {
      const ms = /methods\s*=\s*[[(]([^\])]*)[\])]/.exec(m[4]);
      const list = ms ? [...ms[1].matchAll(/['"](\w+)['"]/g)].map((x) => x[1]) : ['GET'];
      for (const meth of list) add(meth, norm(m[3]), base, m.index);
    }
    if (/urls?\.py$/.test(file)) for (const m of text.matchAll(/\b(?:re_)?path\(\s*r?(['"])([^'"]*)\1/g)) if (!/^\^|\$$/.test(m[2])) add('GET', norm(m[2]), base, m.index);
  } else if (ext === '.go') {
    for (const m of text.matchAll(/\b(?:http|mux|r|router|e|g|app|api|v\d|group)\.(?:HandleFunc|Handle)\(\s*"(?:(GET|POST|PUT|PATCH|DELETE)\s+)?([^"]+)"/g)) add(m[1] || 'GET', norm(m[2]), base, m.index);
    for (const m of text.matchAll(/\b\w+\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(\s*"(\/[^"]*)"/g)) add(m[1], norm(m[2]), base, m.index);
  } else {
    const nestBase = (() => { const m = /@Controller\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/.exec(text); return m ? m[1] || '' : null; })();
    if (nestBase !== null) {
      const cn = /\bclass\s+(\w+)/.exec(text);
      for (const m of text.matchAll(/@(Get|Post|Put|Patch|Delete|Head|Options)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g)) add(m[1], norm(nestBase, m[2] || ''), cn ? cn[1] : base, m.index);
    }
    for (const m of text.matchAll(/\b([A-Za-z_$][\w$.]*)\.(get|post|put|patch|delete|head|options|all)\(\s*(['"`])(\/[^'"`\s]*)\3/g)) if (!ROUTE_NOISE.test(m[1])) add(m[2] === 'all' ? 'GET' : m[2], norm(m[4]), m[1] === 'app' || m[1] === 'fastify' || m[1] === 'server' ? base : `${m[1]} (${base})`, m.index);
  }
  return out;
}

/** Route annotations and decorators found in the source: [{ request, file, line }], newest first by file path. */
function scan(root) {
  const found = []; let files = 0;
  const capped = walk(root, (p, name) => {
    if (!CODE.test(name) || /\.(test|spec)\.|\.d\.ts$|\.min\./i.test(name) || /(^|[/\\])(tests?|__tests__|e2e)[/\\]/i.test(rel(root, p))) return;
    const text = readSmall(p);
    if (!text) return;
    files += 1;
    for (const r of scanFile(text, p)) if (found.length < 5000) found.push({ ...r, file: rel(root, p) });
  });
  const seen = new Set();
  const endpoints = [];
  for (const f of found) {
    const k = `${f.method} ${f.path} ${f.file}`;
    if (seen.has(k)) continue;
    seen.add(k);
    endpoints.push(blankRequest({
      id: newId(), name: `${f.method} ${f.path}`, method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(f.method) ? f.method : 'GET', url: '{{baseUrl}}' + f.path, group: f.group.slice(0, 120), source: `${f.file}:${f.line}`,
      pathParams: [...f.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => ({ key: m[1], value: '', enabled: true })),
    }));
  }
  endpoints.sort((a, b) => a.group.localeCompare(b.group) || a.url.localeCompare(b.url));
  return { endpoints, files, capped };
}

module.exports = { detect, scan, scanFile, norm };
