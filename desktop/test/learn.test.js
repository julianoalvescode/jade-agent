'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ValidationError } = require('../src/lib/validate');
const vl = require('../src/lib/learn');
const L = require('../renderer/features/learn.js');

const bad = (fn, ...a) => assert.throws(() => fn(...a), ValidationError);
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('candidate payloads only take a plain skill name and a known scope', () => {
  assert.deepEqual(vl.candidate({ name: 'login-fix', scope: 'user', root: 'C:\\p' }), { root: 'C:\\p', scope: 'user', name: 'login-fix' });
  assert.deepEqual(vl.candidate({ name: 'x' }), { scope: 'project', name: 'x' });
  for (const n of ['../x', 'a/b', 'A', '', 'candidates', 'patches', 'x'.repeat(65), 5, undefined]) bad(vl.candidate, { name: n });
  bad(vl.candidate, { name: 'ok', scope: 'system' });
  bad(vl.candidate, null === 1 ? 1 : []);
});

test('candidateEdit bounds the text', () => {
  assert.equal(vl.candidateEdit({ name: 'ok', text: '---\n' }).text, '---\n');
  for (const t of ['', 5, 'x'.repeat(60001), 'a\u0000b', undefined]) bad(vl.candidateEdit, { name: 'ok', text: t });
});

test('patch ids are 12 hex characters', () => {
  assert.equal(vl.patchId({ id: '0123456789ab' }).id, '0123456789ab');
  for (const id of ['../../x', '0123456789AB', '0123456789a', '0123456789abc', '', 5, undefined]) bad(vl.patchId, { id });
});

test('memorySave takes decision, lesson or preference with bounded text', () => {
  assert.deepEqual(vl.memorySave({ kind: 'decision', title: 'Use SQLite', body: 'Stdlib only' }), { kind: 'decision', title: 'Use SQLite', body: 'Stdlib only' });
  assert.deepEqual(vl.memorySave({ kind: 'preference', title: 'Uses pnpm', field: 'tools', value: 'pnpm' }), { kind: 'preference', title: 'Uses pnpm', body: '', field: 'tools', value: 'pnpm' });
  bad(vl.memorySave, { kind: 'project', title: 'x' });
  bad(vl.memorySave, { kind: 'lesson', title: '   ' });
  bad(vl.memorySave, { kind: 'lesson', title: 'x'.repeat(201) });
  bad(vl.memorySave, { kind: 'lesson', title: 'x', body: 'y'.repeat(2001) });
  bad(vl.memorySave, { kind: 'preference', title: 'x', field: 'shell', value: 'rm' });
  bad(vl.memorySave, { kind: 'preference', title: 'x', field: 'tools' });
});

test('profile and settings are validated', () => {
  const ok = { profile: { language: 'pt-BR', style: 'short', tools: ['pnpm'], notes: ['no emojis'] } };
  assert.deepEqual(vl.profile(ok), ok);
  assert.deepEqual(vl.profile({ profile: { tools: [' a ', ''] } }).profile.tools, ['a']);
  for (const p of [{}, { profile: [] }, { profile: { language: 'x'.repeat(41) } }, { profile: { tools: 'pnpm' } }, { profile: { tools: new Array(21).fill('a') } }, { profile: { notes: ['a\nb'] } }, { profile: { notes: [5] } }]) bad(vl.profile, p);
  assert.deepEqual(vl.settings({ nudge_every: 0, auto_skills: false, save: true }), { nudge_every: 0, auto_skills: false, save: true });
  assert.deepEqual(vl.settings(undefined), {});
  for (const p of [{ nudge_every: -1 }, { nudge_every: 51 }, { nudge_every: '5' }, { nudge_every: 1.5 }, { auto_skills: 'yes' }]) bad(vl.settings, p);
});

test('pure helpers: diff classes, profile form and the saved payload', () => {
  assert.deepEqual(['+++ b/x', '--- a/x', '@@ -1 +1 @@', '+new', '-old', ' same'].map(L.diffClass), ['d-file', 'd-file', 'd-hunk', 'd-add', 'd-del', 'd-ctx']);
  assert.deepEqual(L.splitList('pnpm, gh ,, uv\nmake'), ['pnpm', 'gh', 'uv', 'make']);
  assert.equal(L.splitList(new Array(40).fill('a').join(',')).length, 20);
  const p = L.profileFromForm({ language: ' pt-BR ', style: '', tools: 'pnpm, gh', notes: 'one\n\n two ' });
  assert.deepEqual(p, { language: 'pt-BR', style: '', tools: ['pnpm', 'gh'], notes: ['one', 'two'] });
  assert.equal(L.profileBrief(p), '[user profile] language pt-BR; tools pnpm, gh; one; two');
  assert.equal(L.profileBrief({ language: '', style: '', tools: [], notes: [] }), '');
  assert.ok(L.profileBrief({ language: '', style: '', tools: [], notes: ['n'.repeat(190)].concat(new Array(10).fill('m'.repeat(190))) }).length <= 500);
  assert.deepEqual(L.savePayload({ kind: 'decision' }, ' Use SQLite ', ' Stdlib '), { kind: 'decision', title: 'Use SQLite', body: 'Stdlib' });
  assert.deepEqual(L.savePayload({ kind: 'preference', field: 'tools', value: 'pnpm' }, 'Uses pnpm', ''), { kind: 'preference', title: 'Uses pnpm', body: '', field: 'tools', value: 'pnpm' });
  assert.equal(L.savePayload({ kind: 'preference', field: 'notes', value: 'old' }, 'edited note', '').value, 'edited note');
});

test('the learn feature is wired, safe and exposed through the preload', () => {
  const html = read('renderer/index.html');
  const js = read('renderer/features/learn.js');
  const css = read('renderer/features/learn.css');
  const main = read('src/main.js');
  const pre = read('src/preload.js');
  assert.ok(html.includes('features/learn.css') && html.includes('features/learn.js'));
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(js));
  assert.ok(!/https?:\/\//.test(css));
  for (const n of ['learnCandidates', 'learnEdit', 'learnApprove', 'learnReject', 'skillPatchList', 'skillPatchApprove', 'skillPatchReject', 'memorySuggest', 'memorySave', 'profileGet', 'profileSet', 'learnSettings']) {
    assert.ok(main.includes(`handle('jade:${n}'`), n + ' handler');
    assert.ok(pre.includes(`'${n}'`), n + ' preload');
  }
  const pages = read('renderer/features/pages.js');
  assert.ok(pages.includes('J.learn.skillsTabs(b)') && pages.includes('J.learn.memoryYou(b)') && pages.includes('J.learn.settingsRows()'));
  assert.ok(!/\u00c3|\u00e2\u20ac/.test(js + css), 'no mojibake');
});
