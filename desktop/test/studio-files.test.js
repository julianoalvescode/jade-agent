'use strict';
// Studio: preview file types, the path check, CSV and JSON models, dictation, the microphone rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const S = require('../src/lib/studio');
const core = require('../renderer/studio-core');
const studio = require('../renderer/features/studio');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jade-studio-'));

test('previewKind detects the supported types by extension', () => {
  const k = core.previewKind;
  assert.equal(k('a/b.PNG'), 'image'); assert.equal(k('x.svg'), 'image'); assert.equal(k('x.webp'), 'image');
  assert.equal(k('doc.pdf'), 'pdf'); assert.equal(k('README.md'), 'markdown'); assert.equal(k('d.csv'), 'csv'); assert.equal(k('d.tsv'), 'tsv'); assert.equal(k('p.json'), 'json');
  for (const n of ['a.exe', 'a.html', 'a.js', 'noext', '', 'a.png.exe', '.md.bak']) assert.equal(k(n), null, n);
  assert.equal(k(null), null);
});

test('path validator: inside the root, symlinks, attachments, size and type', () => {
  const root = tmp(); const out = tmp();
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'docs', 'a.md'), '# hi');
  fs.writeFileSync(path.join(out, 'secret.json'), '{}');
  fs.writeFileSync(path.join(root, 'big.csv'), Buffer.alloc(2 * 1024 * 1024 + 1));
  const ok = S.resolvePreviewFile({ root, input: 'docs/a.md' });
  assert.equal(ok.kind, 'markdown'); assert.equal(ok.size, 4);
  assert.throws(() => S.resolvePreviewFile({ root, input: '../' + path.basename(out) + '/secret.json' }), /inside the project/);
  assert.throws(() => S.resolvePreviewFile({ root, input: path.join(out, 'secret.json') }), /inside the project/);
  assert.throws(() => S.resolvePreviewFile({ root, input: 'docs/a.txt' }), /can preview/);
  assert.throws(() => S.resolvePreviewFile({ root, input: 'nope.md' }), /does not exist/);
  assert.throws(() => S.resolvePreviewFile({ root, input: 'big.csv' }), /larger than/);
  assert.throws(() => S.resolvePreviewFile({ root: '', input: 'a.md' }), /Start a chat/);
  assert.throws(() => S.resolvePreviewFile({ root, input: 'a\u0000.md' }), /not a file path/);
  // an attached file outside the root is allowed only when it was picked
  assert.equal(S.resolvePreviewFile({ root, input: path.join(out, 'secret.json'), allowed: new Set([path.join(out, 'secret.json')]) }).kind, 'json');
  try { fs.symlinkSync(out, path.join(root, 'link'), 'junction'); } catch { return; }
  assert.throws(() => S.resolvePreviewFile({ root, input: 'link/secret.json' }), /inside the project/);
});

test('CSV and TSV: quotes, doubled quotes, newlines in cells, BOM, limits', () => {
  const r = core.parseDelimited('\ufeffname,note\r\n"Ann, B","say ""hi"""\n"two\nlines",x\n\n', ',');
  assert.deepEqual(r.rows, [['name', 'note'], ['Ann, B', 'say "hi"'], ['two\nlines', 'x']]);
  assert.deepEqual(core.parseDelimited('a\tb\n1\t2', '\t').rows, [['a', 'b'], ['1', '2']]);
  const big = core.parseDelimited(Array.from({ length: 2500 }, (_, i) => 'r' + i).join('\n'), ',');
  assert.equal(big.rows.length, core.MAX_ROWS); assert.equal(big.truncated, true);
  assert.equal(core.parseDelimited('', ',').rows.length, 0);
});

test('JSON model: types, sizes and caps', () => {
  const m = core.jsonModel({ a: [1, 'x', null, true], b: { c: {} } });
  assert.equal(m.type, 'object'); assert.equal(m.size, 2);
  assert.deepEqual(m.children[0].children.map((c) => c.type), ['number', 'string', 'null', 'boolean']);
  const deep = core.jsonModel(JSON.parse('['.repeat(30) + ']'.repeat(30)));
  let n = deep; let d = 0; while (n.children && n.children.length) { n = n.children[0]; d += 1; }
  assert.ok(d <= 13);
  const wide = core.jsonModel(Array.from({ length: 5000 }, (_, i) => i));
  assert.ok(wide.children.length <= 3000 && wide.cut);
});

test('dictation: key choice, request shape, refusals', () => {
  assert.equal(S.resolveVoice({}), null);
  assert.deepEqual(S.resolveVoice({ models: { openaiKey: 'sk-1' }, gateway: { api_key: 'g' } }), { source: 'models', key: 'sk-1', base: 'https://api.openai.com/v1', model: 'whisper-1' });
  assert.equal(S.resolveVoice({ gateway: { api_key: 'g', base_url: 'https://x.test/v1', model: 'm' } }).model, 'm');
  assert.equal(S.resolveVoice({ models: { customBase: 'http://127.0.0.1:1234/v1' } }).source, 'models');
  assert.equal(S.resolveVoice({ models: { customBase: 'https://x.test/v1' } }), null, 'a remote custom endpoint needs a key');
  const audio = Buffer.alloc(500, 1);
  const r = S.buildTranscription({ base: 'https://api.openai.com/v1/', key: 'sk-secret', model: 'whisper-1', audio, mime: 'audio/webm;codecs=opus' });
  assert.equal(r.url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(r.headers.Authorization, 'Bearer sk-secret');
  assert.match(r.headers['Content-Type'], /^multipart\/form-data; boundary=/);
  const text = r.body.toString('latin1');
  assert.match(text, /name="model"\r\n\r\nwhisper-1/); assert.match(text, /filename="dictation\.webm"/); assert.match(text, /Content-Type: audio\/webm\r\n/);
  assert.equal(r.headers['Content-Length'], String(r.body.length));
  assert.throws(() => S.buildTranscription({ base: 'http://evil.test/v1', key: 'k', audio, mime: 'audio/webm' }), /https/);
  assert.throws(() => S.buildTranscription({ base: 'https://u:p@x.test', key: 'k', audio, mime: 'audio/webm' }), /password/);
  assert.throws(() => S.buildTranscription({ base: 'https://x.test', key: 'k', audio, mime: 'video/mp4' }), /format/);
  assert.throws(() => S.buildTranscription({ base: 'https://x.test', key: 'k', audio: Buffer.alloc(10), mime: 'audio/webm' }), /empty/);
  assert.doesNotThrow(() => S.buildTranscription({ base: 'http://localhost:9/v1', key: '', audio, mime: 'audio/ogg' }));
});

test('dictation: the request reaches a mock server and the text comes back; errors hide the key', async () => {
  let seen = null; let mode = 'ok';
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, len: Buffer.concat(chunks).length };
      if (mode === 'ok') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: '  hello world ' })); } else if (mode === '401') { res.statusCode = 401; res.end('{"error":{"message":"bad key sk-secret"}}'); } else { res.statusCode = 500; res.end('{"error":{"message":"boom"}}'); }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/v1`;
  try {
    const req = S.buildTranscription({ base, key: 'sk-secret', model: 'm', audio: Buffer.alloc(300, 2), mime: 'audio/webm' });
    assert.equal(await S.postTranscription(req), 'hello world');
    assert.equal(seen.url, '/v1/audio/transcriptions'); assert.equal(seen.auth, 'Bearer sk-secret'); assert.ok(seen.len > 300);
    mode = '401';
    await assert.rejects(S.postTranscription(req), (e) => /refused the key/.test(e.message) && !/sk-secret/.test(e.message));
    mode = '500';
    await assert.rejects(S.postTranscription(req), /answered 500: boom/);
  } finally { srv.close(); }
  await assert.rejects(S.postTranscription(S.buildTranscription({ base: 'http://127.0.0.1:1/v1', key: 'k', audio: Buffer.alloc(300), mime: 'audio/webm' })), /Could not reach/);
});

test('microphone rule: audio only, the main window only, the app page only', () => {
  const a = S.allowPermission;
  assert.equal(a('media', { mediaTypes: ['audio'], requestingUrl: 'file:///app/index.html' }, true), true);
  assert.equal(a('media', { mediaType: 'audio', securityOrigin: 'file:///' }, true), true);
  assert.equal(a('media', { mediaTypes: ['audio', 'video'] }, true), false);
  assert.equal(a('media', { mediaTypes: [] }, true), false);
  assert.equal(a('media', { mediaTypes: ['audio'] }, false), false, 'the preview and other views never get it');
  assert.equal(a('media', { mediaTypes: ['audio'], requestingUrl: 'https://evil.test/' }, true), false);
  for (const p of ['geolocation', 'notifications', 'clipboard-read', 'openExternal', 'camera', 'display-capture']) assert.equal(a(p, { mediaTypes: ['audio'] }, true), false, p);
});

test('dictation text goes in at the caret and is never sent', () => {
  assert.deepEqual(studio.insertAt('', 0, 0, 'hello'), { value: 'hello', caret: 5 });
  assert.deepEqual(studio.insertAt('fix the', 7, 7, ' bug '), { value: 'fix the bug', caret: 11 });
  assert.deepEqual(studio.insertAt('ab cd', 3, 3, 'X'), { value: 'ab X cd', caret: 4 });
  assert.deepEqual(studio.insertAt('a b c', 2, 3, 'X'), { value: 'a X c', caret: 3 });
  assert.equal(studio.insertAt('keep', 4, 4, '   ').value, 'keep');
  assert.equal(studio.clock(75), '1:15');
});

test('design picks: a click replaces, Shift adds, the same element once, at most five', () => {
  const p = (s, shift) => ({ selector: s, shift: !!shift, text: 'el ' + s });
  let l = studio.addPick([], p('a'));
  l = studio.addPick(l, p('b', true)); l = studio.addPick(l, p('a', true));
  assert.deepEqual(l.map((x) => x.selector), ['b', 'a']);
  assert.deepEqual(studio.addPick(l, p('z')).map((x) => x.selector), ['z']);
  let m = []; for (let i = 0; i < 8; i += 1) m = studio.addPick(m, p('s' + i, i > 0));
  assert.equal(m.length, 5);
  assert.equal(studio.designText([p('a')]), 'Change this element: el a');
  assert.match(studio.designText(l), /^Change these 2 elements:\n\n1\. el b\n\n2\. el a$/);
  assert.equal(studio.designText([]), '');
});
