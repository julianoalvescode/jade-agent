'use strict';
// Artifacts: a full HTML page, an SVG, a Mermaid diagram or a long document from an answer, opened in the side panel.
// HTML and SVG are shown in a sandboxed frame served from the `jade-artifact:` scheme with a CSP of its own (see src/artifacts.js).
// This file holds the pure rules: what a payload may be, the CSP per kind, the file name for a download, and the store.

const KINDS = Object.freeze(['html', 'svg', 'markdown', 'mermaid']);
const MAX_BYTES = 1024 * 1024;
const MAX_ITEMS = 60;
const EXT = Object.freeze({ html: '.html', svg: '.svg', markdown: '.md', mermaid: '.mmd' });

// HTML may run its own inline script and style but cannot reach the network, other frames, forms or the app (opaque origin).
const CSP = Object.freeze({
  html: "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts",
  // an SVG never runs script: no script-src at all
  svg: "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; object-src 'none'; base-uri 'none'; sandbox",
});

class ArtifactError extends Error {}

function validate(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new ArtifactError('payload must be an object');
  if (!KINDS.includes(p.kind)) throw new ArtifactError('kind must be html, svg, markdown or mermaid');
  if (typeof p.content !== 'string' || !p.content.trim()) throw new ArtifactError('content must be text');
  if (Buffer.byteLength(p.content, 'utf8') > MAX_BYTES) throw new ArtifactError('That artifact is larger than 1 MB.');
  return { kind: p.kind, content: p.content };
}

function fileName(name, kind) {
  const base = String(name === undefined || name === null ? '' : name).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').replace(/^[.\s-]+|[.\s-]+$/g, '').slice(0, 60) || 'artifact';
  const ext = EXT[kind] || '.txt';
  return base.toLowerCase().endsWith(ext) ? base : base + ext;
}

/** An id the scheme accepts: 24 hex characters. */
const isId = (s) => typeof s === 'string' && /^[0-9a-f]{24}$/.test(s);

/** Small store: newest MAX_ITEMS kept, the oldest forgotten. */
function createStore(newId) {
  const items = new Map();
  return {
    put(p) {
      const v = validate(p);
      const id = newId();
      items.set(id, v);
      while (items.size > MAX_ITEMS) items.delete(items.keys().next().value);
      return id;
    },
    get: (id) => (isId(id) ? items.get(id) || null : null),
    size: () => items.size,
  };
}

/** What the scheme answers for one id: status, body and headers; the page never builds these itself. */
function respond(item) {
  if (!item || (item.kind !== 'html' && item.kind !== 'svg')) return { status: 404, body: 'Not found', headers: { 'content-type': 'text/plain; charset=utf-8' } };
  return {
    status: 200, body: item.content,
    headers: { 'content-type': item.kind === 'svg' ? 'image/svg+xml; charset=utf-8' : 'text/html; charset=utf-8', 'content-security-policy': CSP[item.kind], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
  };
}

module.exports = { KINDS, MAX_BYTES, MAX_ITEMS, CSP, ArtifactError, validate, fileName, isId, createStore, respond };
