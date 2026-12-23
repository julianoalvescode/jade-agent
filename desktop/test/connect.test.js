'use strict';
// Connections: request validators, the openExternal allowlist for Azure DevOps, and the pure helpers of features/connect.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../src/lib/validate');
const { allowExternal } = require('../src/lib/urlallow');
const c = require('../renderer/features/connect');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('allowlist accepts dev.azure.com and <org>.visualstudio.com, nothing near them', () => {
  assert.equal(allowExternal('https://dev.azure.com/acme/web/_workitems/edit/42'), 'https://dev.azure.com/acme/web/_workitems/edit/42');
  assert.equal(allowExternal('https://acme.visualstudio.com/web/_git/repo'), 'https://acme.visualstudio.com/web/_git/repo');
  assert.equal(allowExternal('https://github.com/a/b/pull/1'), 'https://github.com/a/b/pull/1');
  for (const bad of [
    'http://dev.azure.com/acme', 'https://visualstudio.com/x', 'https://.visualstudio.com/x', 'https://a.b.visualstudio.com/x',
    'https://visualstudio.com.evil.com/x', 'https://evildev.azure.com/x', 'https://dev.azure.com.evil.com/x', 'https://x.azure.com/x',
    'https://user:pw@dev.azure.com/x', 'https://dev.azure.com:8443/x', 'https://acme.visualstudio.com@evil.com/x', 'https://acme.visualstudio.com:444/x',
    'https://dev.azure.com/a b', 'javascript:alert(1)', 'https://-bad.visualstudio.com/x', 'https://evil.com/dev.azure.com',
  ]) assert.equal(allowExternal(bad), null, bad);
});

test('gh_pr_create payload: one-line title, bounded body, valid base, boolean draft', () => {
  assert.deepEqual(v.ghPrCreate({ title: ' Add login ', body: 'x', draft: true, base: 'main' }), { title: 'Add login', body: 'x', draft: true, base: 'main' });
  assert.deepEqual(v.ghPrCreate({ title: 't' }), { title: 't', body: '', draft: false });
  for (const bad of [null, {}, { title: '' }, { title: '   ' }, { title: 'a\nb' }, { title: 't', body: 5 }, { title: 't', draft: 'yes' }, { title: 't', base: '--evil' },
    { title: 't', base: 'a b' }, { title: 't', base: 'x;rm' }, { title: 'x'.repeat(257) }, { title: 't', body: 'x'.repeat(20001) }]) {
    assert.throws(() => v.ghPrCreate(bad), v.ValidationError, JSON.stringify(bad).slice(0, 40));
  }
});

test('ado_work_item payload takes a positive integer (also "#12" text)', () => {
  assert.deepEqual(v.adoWorkItem({ id: 42 }), { work_item_id: 42 });
  assert.deepEqual(v.adoWorkItem({ id: '#42' }), { work_item_id: 42 });
  for (const bad of [null, {}, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: 'abc' }, { id: '4 2' }, { id: 3000000000 }, { id: true }, { id: [] }]) assert.throws(() => v.adoWorkItem(bad), v.ValidationError);
});

test('ado_pr_status payload: optional repo and branch, branch is a plain name', () => {
  assert.deepEqual(v.adoPrStatus(), {});
  assert.deepEqual(v.adoPrStatus({ repo: 'web', branch: 'feat/x-1' }), { repo: 'web', branch: 'feat/x-1' });
  assert.throws(() => v.adoPrStatus({ branch: '-x' }), v.ValidationError);
  assert.throws(() => v.adoPrStatus({ branch: 'a b' }), v.ValidationError);
  assert.throws(() => v.adoPrStatus({ repo: 5 }), v.ValidationError);
});

test('connection settings keep only the NAME of the token variable', () => {
  assert.deepEqual(v.uiSettings({ adoPatEnv: 'MY_PAT', adoOrg: 'https://dev.azure.com/acme', adoProject: 'Web' }), { adoPatEnv: 'MY_PAT', adoOrg: 'https://dev.azure.com/acme', adoProject: 'Web' });
  assert.deepEqual(v.uiSettings({ adoPatEnv: '' }), { adoPatEnv: '' });
  assert.throws(() => v.uiSettings({ adoPatEnv: 'abc def' }), v.ValidationError);
  assert.throws(() => v.uiSettings({ adoPatEnv: 'x=1; rm' }), v.ValidationError);
  assert.throws(() => v.uiSettings({ adoOrg: 'a\nb' }), v.ValidationError);
  assert.throws(() => v.uiSettings({ adoPatEnv: 5 }), v.ValidationError);
});

test('work item ids parse from numbers, #numbers and Azure DevOps links only', () => {
  assert.equal(c.parseWorkItemId('1234'), 1234);
  assert.equal(c.parseWorkItemId(' #77 '), 77);
  assert.equal(c.parseWorkItemId('https://dev.azure.com/acme/web/_workitems/edit/55'), 55);
  assert.equal(c.parseWorkItemId('https://acme.visualstudio.com/web/_workitems/edit/56?x=1'), 56);
  for (const bad of ['', 'abc', '0', '12 34', 'https://evil.com/_workitems/edit/55', 'http://dev.azure.com/a/_workitems/edit/5', '99999999999', null, undefined]) assert.equal(c.parseWorkItemId(bad), null, String(bad));
});

test('the composer summary is compact and carries the key fields', () => {
  const item = { id: 42, title: 'Login screen', type: 'User Story', state: 'Active', assigned_to: 'Ana', area: 'P\\Web', iteration: 'P\\S5', description: 'D'.repeat(2000), acceptance: 'A'.repeat(2000), parent: 10, children: [43, 44], url: 'https://dev.azure.com/o/P/_workitems/edit/42' };
  const text = c.workItemContext(item);
  assert.match(text, /^Azure DevOps #42 \(User Story, Active\): Login screen/);
  assert.match(text, /Assigned to Ana/);
  assert.match(text, /Parent #10 \| Children #43, #44/);
  assert.ok(text.endsWith('https://dev.azure.com/o/P/_workitems/edit/42'));
  assert.ok(text.length < 1700, String(text.length));
  assert.equal(c.workItemContext(null), '');
});

test('chips and labels for checks, reviews and votes', () => {
  assert.equal(c.bucketKind('pass'), 'pass');
  assert.equal(c.bucketKind('fail'), 'fail');
  assert.equal(c.bucketKind('pending'), 'blocked');
  assert.equal(c.bucketKind('skipping'), 'idle');
  assert.equal(c.reviewLabel('APPROVED'), 'approved');
  assert.equal(c.reviewLabel(''), 'no review yet');
  assert.equal(c.reviewKind('CHANGES_REQUESTED'), 'fail');
  assert.equal(c.checksText({ pass: 3, fail: 1, pending: 2 }), '3 passed, 1 failed, 2 running');
  assert.equal(c.checksText({}), 'no checks yet');
  assert.equal(c.voteKind(10), 'pass');
  assert.equal(c.voteKind(-5), 'fail');
  assert.equal(c.voteKind(0), 'idle');
  assert.equal(c.buildKind('failed'), 'fail');
  assert.equal(c.ago(12000), '12 s ago');
  assert.equal(c.ago(180000), '3 min ago');
  assert.equal(c.REFRESH_MS, 30000);
});

test('connect.js builds nodes safely and never touches a token', () => {
  const src = read('renderer/features/connect.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(src));
  assert.ok(!/AZURE_DEVOPS_PAT|process\.env|localStorage|console\.log/.test(src.replace(/'AZURE_DEVOPS_PAT'/g, '')));
});

test('the main process hands the engine only the variable NAME, never a token', () => {
  const main = read('src/main.js');
  assert.ok(/pat_env: s\.adoPatEnv/.test(main));
  assert.ok(!/process\.env\.AZURE|process\.env\[[^\]]*(PAT|TOKEN)/i.test(main), 'main does not read the token');
  const html = read('renderer/index.html');
  assert.ok(html.includes('features/connect.js') && html.includes('features/connect.css') && html.includes('data-page="connections"'));
});
