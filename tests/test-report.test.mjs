import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  escapeHtml, parseArgs, scenarioId, collectTests, testState, buildRows, summarize,
  planEmbeds, buildHtml, embedFilesInPdf, main,
} from '../skills/jade-test-scenarios/scripts/test-report.mjs';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function report(tests) {
  return {
    stats: { startTime: '2026-12-10T12:00:00.000Z', duration: 4200 },
    suites: [{
      title: 'checkout.e2e.spec.ts',
      file: 'checkout.e2e.spec.ts',
      specs: tests.map((t) => ({
        title: t.title,
        file: 'checkout.e2e.spec.ts',
        line: 10,
        tests: [{
          projectName: t.project || 'chromium',
          status: t.status,
          results: (t.results || [{}]).map((r) => ({
            duration: 1000,
            errors: r.errors || [],
            steps: r.steps || [],
            attachments: r.attachments || [],
          })),
        }],
      })),
    }],
  };
}

const shot = { name: 'S3-01-checkout', contentType: 'image/png', body: PNG_B64 };
const video = { name: 'video', contentType: 'video/webm', path: '/tmp/v.webm' };
const trace = { name: 'trace', contentType: 'application/zip', path: '/tmp/t.zip' };

test('escapeHtml neutralizes markup from test titles and errors', () => {
  assert.equal(escapeHtml('<img src=x onerror="a()">&\''), '&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;');
});

test('parseArgs requires results and out and rejects unknown flags', () => {
  assert.throws(() => parseArgs(['--results', 'r.json']), /Uso:/);
  assert.throws(() => parseArgs(['--results', 'r.json', '--out', 'a.pdf', '--x', '1']), /desconhecido/);
  assert.throws(() => parseArgs(['--results']), /ausente/);
  assert.throws(() => parseArgs(['--results', 'r', '--out', 'o', '--max-embed-mb', '-1']), />= 0/);
  const opts = parseArgs(['--results', 'r.json', '--out', 'a.pdf', '--commit', 'abc123', '--max-embed-mb', '5']);
  assert.equal(opts.commit, 'abc123');
  assert.equal(opts.maxEmbedMb, 5);
  assert.equal(opts.title, 'Relatório de testes');
});

test('scenarioId reads the ID prefix of the test title', () => {
  assert.equal(scenarioId('S3 declined card then retry'), 'S3');
  assert.equal(scenarioId('S12-b refund twice'), 'S12-b');
  assert.equal(scenarioId('checkout works'), null);
});

test('collectTests flattens suites, nested steps and the last retry', () => {
  const tests = collectTests(report([{
    title: 'S3 retry',
    status: 'flaky',
    results: [
      { attachments: [] },
      { steps: [{ title: 'Given checkout', duration: 10, steps: [{ title: 'goto', duration: 5 }] }], attachments: [shot, video] },
    ],
  }]));
  assert.equal(tests.length, 1);
  assert.equal(tests[0].id, 'S3');
  assert.equal(tests[0].retries, 1);
  assert.equal(tests[0].duration, 2000);
  assert.deepEqual(tests[0].steps.map((s) => [s.title, s.depth]), [['Given checkout', 0], ['goto', 1]]);
  assert.deepEqual(tests[0].attachments.map((a) => a.kind), ['screenshot', 'video']);
});

test('testState maps statuses to gate states with the evidence rule', () => {
  const [ok, noEvidence, failed, flaky, skipped] = collectTests(report([
    { title: 'S1 a', status: 'expected', results: [{ attachments: [shot] }] },
    { title: 'S2 b', status: 'expected', results: [{ attachments: [trace] }] },
    { title: 'S3 c', status: 'unexpected', results: [{ attachments: [shot] }] },
    { title: 'S4 d', status: 'flaky', results: [{ attachments: [shot] }] },
    { title: 'S5 e', status: 'skipped' },
  ]));
  assert.equal(testState(ok).state, 'PASS');
  assert.deepEqual(testState(noEvidence), { state: 'NOT RUN', note: 'Sem evidência (screenshot ou vídeo)' });
  assert.equal(testState(failed).state, 'FAIL');
  assert.equal(testState(flaky).state, 'FAIL');
  assert.equal(testState(skipped).state, 'NOT RUN');
  assert.deepEqual(summarize([ok, noEvidence, failed, flaky, skipped]),
    { PASS: 1, FAIL: 2, BLOCKED: 0, 'NOT RUN': 2, 'N/A': 0 });
});

test('buildRows merges the matrix with results across browsers', () => {
  const tests = collectTests(report([
    { title: 'S3 retry', status: 'expected', project: 'chromium', results: [{ attachments: [shot] }] },
    { title: 'S3 retry', status: 'unexpected', project: 'webkit', results: [{ attachments: [shot] }] },
    { title: 'S9 not in matrix', status: 'expected', results: [{ attachments: [shot] }] },
  ]));
  const rows = buildRows([
    { id: 'S3', scenario: 'retry', priority: 'P1', level: 'E2E' },
    { id: 'S1', scenario: 'refund twice', priority: 'P1', level: 'Integration', state: 'PASS' },
    { id: 'S7', scenario: 'never automated', priority: 'P3', level: 'E2E' },
  ], tests);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.S3.state, 'FAIL');
  assert.equal(byId.S3.tests.length, 2);
  assert.equal(byId.S1.state, 'PASS');
  assert.equal(byId.S7.state, 'NOT RUN');
  assert.equal(byId.S9.unplanned, true);
});

test('planEmbeds respects the size budget and keeps names unique', () => {
  const tests = collectTests(report([
    { title: 'S1 a', status: 'expected', results: [{ attachments: [shot, video, trace] }] },
    { title: 'S2 b', status: 'expected', results: [{ attachments: [{ ...video, path: '/tmp/big.webm' }] }] },
  ]));
  const sizes = { '/tmp/v.webm': 100, '/tmp/t.zip': 50, '/tmp/big.webm': 1000 };
  const plan = planEmbeds(tests, 500, (p) => sizes[p]);
  assert.deepEqual(plan.embeds.map((e) => e.name), ['S1-chromium-video.webm', 'S1-chromium-trace.zip']);
  assert.equal(plan.total, 150);
  assert.equal(plan.skipped.length, 1);
  assert.equal(tests[1].attachments[0].embedName, null);
});

test('buildHtml is PT-BR, escapes content and inlines screenshots', () => {
  const r = report([
    { title: 'S3 <script>x</script>', status: 'unexpected', results: [{
      errors: [{ message: 'Expected <b>PAID</b>' }],
      steps: [{ title: 'Given checkout', duration: 1000 }],
      attachments: [shot, video],
    }] },
  ]);
  const tests = collectTests(r);
  const rows = buildRows([{ id: 'S3', scenario: 'retry', priority: 'P1', level: 'E2E' }], tests);
  const plan = planEmbeds(tests, 1e9, () => 10);
  const html = buildHtml({ opts: { title: 'Relatório', project: 'Loja', commit: 'abc123' }, report: r, tests, rows, plan,
    now: new Date('2026-12-10T12:00:00Z') });
  assert.match(html, /<html lang="pt-BR">/);
  for (const label of ['Resumo', 'Matriz de cenários', 'Riscos residuais', 'Anexos', 'Passos', 'Reprovado']) {
    assert.ok(html.includes(label), label);
  }
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(html.includes('Expected &lt;b&gt;PAID&lt;/b&gt;'));
  assert.ok(html.includes(`data:image/png;base64,${PNG_B64}`));
  assert.ok(html.includes('anexado ao PDF como <code>S3-chromium-video.webm</code>'));
  assert.ok(html.includes('abc123'));
  assert.ok(html.includes('<h3>S3 · &lt;script&gt;'), 'ID not repeated in heading');
});

function minimalPdf(objs = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
]) {
  let body = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function lastXref(text) {
  const sx = text.lastIndexOf('startxref');
  return Number(/startxref\s+(\d+)/.exec(text.slice(sx))[1]);
}

test('embedFilesInPdf appends a valid incremental update with attachments', () => {
  const original = minimalPdf();
  const data = Buffer.from([0, 1, 2, 255, 10, 13, 40, 41]);
  const out = embedFilesInPdf(original, [
    { name: 'S3-video.webm', mime: 'video/webm', data, description: 'S3 (vídeo)' },
    { name: 'S1-trace.zip', mime: 'application/zip', data: Buffer.from('zip') },
  ]);
  assert.ok(out.subarray(0, original.length).equals(original), 'original bytes untouched');
  const text = out.toString('latin1');
  const xrefAt = lastXref(text);
  assert.ok(text.startsWith('xref', xrefAt));
  const section = text.slice(xrefAt, text.indexOf('trailer', xrefAt));
  const entries = [...section.matchAll(/(\d+) 1\n(\d{10}) (\d{5}) n \n/g)];
  assert.equal(entries.length, 6);
  assert.ok(section.startsWith('xref\n0 1\n0000000000 65535 f \n'));
  for (const [, num, off, gen] of entries) {
    assert.ok(text.startsWith(`${num} ${Number(gen)} obj`, Number(off)), `obj ${num} at ${off}`);
  }
  assert.match(text, /\/Prev \d+/);
  assert.match(text, /\/Size 9/);
  assert.match(text, /1 0 obj\n<< \/Type \/Catalog \/Pages 2 0 R  \/Names << \/EmbeddedFiles 8 0 R >> \/PageMode \/UseAttachments>>/);
  const tree = /8 0 obj\n<< \/Names \[ (.*) \] >>/.exec(text)[1];
  assert.ok(tree.indexOf('(S1-trace.zip)') < tree.indexOf('(S3-video.webm)'), 'names sorted');
  assert.ok(out.includes(Buffer.concat([Buffer.from('stream\n'), data, Buffer.from('\nendstream')])));
  assert.match(text, /\/Subtype \/video#2Fwebm/);
  assert.ok(text.includes('/Desc (S3 \\(v?deo\\))'));
});

test('embedFilesInPdf extends an existing /Names reference', () => {
  const pdf = minimalPdf([
    '<< /Type /Catalog /Pages 2 0 R /Names 4 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    '<< /Dests 2 0 R >>',
  ]);
  const out = embedFilesInPdf(pdf, [{ name: 'a.zip', mime: 'application/zip', data: Buffer.from('a') }]).toString('latin1');
  assert.match(out, /4 0 obj\n<< \/Dests 2 0 R  \/EmbeddedFiles 7 0 R >>/);
});

test('embedFilesInPdf rejects xref streams and returns input when nothing to embed', () => {
  const pdf = minimalPdf();
  assert.equal(embedFilesInPdf(pdf, []), pdf);
  const broken = Buffer.from(pdf.toString('latin1').replace(/startxref\n\d+/, 'startxref\n9'), 'latin1');
  assert.throws(() => embedFilesInPdf(broken, [{ name: 'a', mime: 'a/b', data: Buffer.from('a') }]), /xref stream/);
});

test('main wires results, matrix, rendering and attachments', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jade-report-'));
  try {
    const videoPath = path.join(dir, 'video.webm');
    writeFileSync(videoPath, Buffer.from('VIDEO-BYTES'));
    writeFileSync(path.join(dir, 'results.json'), JSON.stringify(report([
      { title: 'S3 retry', status: 'expected', results: [{ attachments: [shot, { ...video, path: videoPath }] }] },
    ])));
    writeFileSync(path.join(dir, 'matrix.json'), JSON.stringify([{ id: 'S3', scenario: 'retry', priority: 'P1', level: 'E2E' }]));
    let rendered = '';
    const chromium = {
      launch: async () => ({
        newPage: async () => ({
          route: async () => {},
          setContent: async (html) => { rendered = html; },
          pdf: async () => minimalPdf(),
        }),
        close: async () => {},
      }),
    };
    const result = await main(['--results', 'results.json', '--matrix', 'matrix.json', '--out', 'out.pdf'], { cwd: dir, chromium });
    assert.equal(result.tests, 1);
    assert.equal(result.counts.PASS, 1);
    assert.equal(result.attached, 1);
    assert.ok(rendered.includes('Matriz de cenários'));
    assert.ok(readFileSync(path.join(dir, 'out.pdf')).includes(Buffer.from('VIDEO-BYTES')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
