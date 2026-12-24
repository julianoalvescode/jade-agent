'use strict';
// Jade's product text is English only: no Portuguese UI/CLI/doc strings in the renderer, the main process, the CLI, docs, site or skills.
// Allow-list: user-data fixtures, the CLI's language detection (it must know Portuguese words to detect them), third-party names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const DIRS = ['desktop/renderer', 'desktop/src', 'desktop/scripts', 'cli/jade_cli', 'docs', 'site', 'skills', 'scripts'];
const FILES = ['README.md', 'AGENTS.md'];
const EXT = /\.(js|mjs|html|css|py|md)$/;
const SKIP_DIR = new Set(['node_modules', '.git', 'vs', 'vendor', 'dist', 'out']);

// whole files that may hold Portuguese on purpose (and why)
const ALLOW_FILES = new Set([
  'cli/jade_cli/learn.py', // detects the user's language from their messages: needs Portuguese stop words and decision phrases
  'cli/jade_cli/recall.py', // search stop words
  'cli/jade_cli/serve_services.py', // recognises "criterios de aceite" in tickets written in Portuguese
  'desktop/renderer/themes-data.js', // third-party theme names: Catppuccin Frappe, Rose Pine
  'docs/desktop-themes.md', // the same names
  'site/data/docs/desktop-themes.md', // generated copy of docs/desktop-themes.md
  'desktop/scripts/site-shots.js', // rewrites Portuguese sample data to English for the site screenshots
]);
// symbols that are not letters of a language
const ALLOW_CHARS = /[\u00d7\u00f7]|\\u00(?:d7|f7)/gi;
const ACCENT = /[\u00c0-\u00ff]|\\u00(?:c[0-9a-f]|[def][0-9a-f])/gi;
// words that do not exist in English; a whole word, any case
const PT_WORDS = /\b(ocultando|ocultas?|descobertas?|usado|restante|atualiza|atualizado|gerenciar|remover|renomear|salvar|fechar|adicionar|semanas?|dias|ritmo|nenhum|nenhuma|carregando|configura[cç][oõ]es|voc[eê]s?|redefini[cç][aã]o|mostrando|contas)\b/i;

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(path.join(dir, e.name), out); } else if (EXT.test(e.name)) out.push(path.join(dir, e.name));
  }
  return out;
}

function scan() {
  const files = [];
  for (const d of DIRS) { const p = path.join(ROOT, d); if (fs.existsSync(p)) walk(p, files); }
  for (const f of FILES) { const p = path.join(ROOT, f); if (fs.existsSync(p)) files.push(p); }
  const hits = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    if (ALLOW_FILES.has(rel)) continue;
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      const l = line.replace(ALLOW_CHARS, '');
      if (ACCENT.test(l) || PT_WORDS.test(l)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
      ACCENT.lastIndex = 0;
    });
  }
  return hits;
}

test('product text is English: no accented letters or Portuguese words in renderer, src, CLI, docs, site, skills', () => {
  const hits = scan();
  assert.deepEqual(hits, [], 'Portuguese text found (translate it, or allow-list the file with a reason):\n' + hits.join('\n'));
});

test('the lint catches Portuguese (it is not a test that cannot fail)', () => {
  assert.ok(PT_WORDS.test('Ocultando 2 worktrees'));
  assert.ok(PT_WORDS.test('Gerenciar contas'));
  assert.ok(!PT_WORDS.test('Hiding 2 discovered worktrees'));
  ACCENT.lastIndex = 0;
  assert.ok(ACCENT.test('Redefini\u00e7\u00e3o'));
  ACCENT.lastIndex = 0;
  assert.ok(ACCENT.test('Redefini\\u00e7\\u00e3o'));
  ACCENT.lastIndex = 0;
  assert.ok(!ACCENT.test('Resets in 4h 59m \u00b7 ok'));
});
