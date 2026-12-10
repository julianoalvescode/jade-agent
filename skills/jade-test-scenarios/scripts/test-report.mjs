#!/usr/bin/env node
// Builds a PT-BR PDF test report from Playwright JSON results and a scenario matrix.
// Screenshots are rendered inline; videos and traces are embedded as PDF attachments.
// No dependencies besides the project's own Playwright (used to print the PDF).
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const STATE_LABEL = {
  PASS: 'Aprovado',
  FAIL: 'Reprovado',
  BLOCKED: 'Bloqueado',
  'NOT RUN': 'Não executado',
  'N/A': 'Não se aplica',
};

const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'video/webm': 'webm',
  'application/zip': 'zip',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export function parseArgs(argv) {
  const opts = { matrix: null, title: 'Relatório de testes', project: '', commit: '', maxEmbedMb: 100 };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Valor ausente para ${key}`);
      i += 1;
      return argv[i];
    };
    if (key === '--results') opts.results = next();
    else if (key === '--matrix') opts.matrix = next();
    else if (key === '--out') opts.out = next();
    else if (key === '--title') opts.title = next();
    else if (key === '--project') opts.project = next();
    else if (key === '--commit') opts.commit = next();
    else if (key === '--max-embed-mb') opts.maxEmbedMb = Number(next());
    else throw new Error(`Argumento desconhecido: ${key}`);
  }
  if (!opts.results || !opts.out) {
    throw new Error('Uso: test-report.mjs --results <playwright.json> --out <relatorio.pdf> '
      + '[--matrix <cenarios.json>] [--title <t>] [--project <p>] [--commit <sha>] [--max-embed-mb <n>]');
  }
  if (!(opts.maxEmbedMb >= 0)) throw new Error('--max-embed-mb deve ser um número >= 0');
  return opts;
}

export function scenarioId(title) {
  const match = /^(S\d+[A-Za-z0-9-]*)\b/.exec(String(title).trim());
  return match ? match[1] : null;
}

function attachmentKind(att) {
  const type = att.contentType || '';
  if (type.startsWith('image/')) return 'screenshot';
  if (type.startsWith('video/')) return 'video';
  if (att.name === 'trace' || type === 'application/zip') return 'trace';
  return 'other';
}

function flattenSteps(steps = [], depth = 0) {
  return steps.flatMap((s) => [
    { title: s.title, duration: s.duration, error: s.error?.message || null, depth },
    ...flattenSteps(s.steps, depth + 1),
  ]);
}

// Walks the Playwright JSON reporter output and returns one entry per test × project.
export function collectTests(report) {
  const tests = [];
  const walk = (suite, parents) => {
    const trail = suite.title ? [...parents, suite.title] : parents;
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        const results = t.results || [];
        const last = results[results.length - 1] || {};
        const attachments = (last.attachments || []).map((a) => ({ ...a, kind: attachmentKind(a) }));
        tests.push({
          id: scenarioId(spec.title),
          title: spec.title,
          file: spec.file || suite.file || '',
          line: spec.line,
          describe: trail.slice(1).join(' › '),
          project: t.projectName || '',
          pwStatus: t.status,
          duration: results.reduce((sum, r) => sum + (r.duration || 0), 0),
          retries: Math.max(0, results.length - 1),
          steps: flattenSteps(last.steps),
          errors: (last.errors || []).map((e) => e.message || String(e)),
          attachments,
        });
      }
    }
    for (const child of suite.suites || []) walk(child, trail);
  };
  for (const suite of report.suites || []) walk(suite, []);
  return tests;
}

// Maps Playwright status to the gate's states. A flaky test is a failure and a
// passed E2E test without screenshot or video is NOT RUN (no evidence).
export function testState(test) {
  if (test.pwStatus === 'skipped') return { state: 'NOT RUN', note: 'Teste pulado' };
  if (test.pwStatus === 'unexpected') return { state: 'FAIL', note: '' };
  if (test.pwStatus === 'flaky') return { state: 'FAIL', note: 'Instável: passou só após nova tentativa' };
  const hasEvidence = test.attachments.some((a) => a.kind === 'screenshot' || a.kind === 'video');
  if (!hasEvidence) return { state: 'NOT RUN', note: 'Sem evidência (screenshot ou vídeo)' };
  return { state: 'PASS', note: '' };
}

function combineStates(states) {
  if (states.includes('FAIL')) return 'FAIL';
  if (states.includes('BLOCKED')) return 'BLOCKED';
  if (states.length && states.every((s) => s === 'PASS')) return 'PASS';
  return 'NOT RUN';
}

export function buildRows(matrix, tests) {
  const byId = new Map();
  for (const t of tests) {
    if (!t.id) continue;
    if (!byId.has(t.id)) byId.set(t.id, []);
    byId.get(t.id).push(t);
  }
  const rows = (matrix || []).map((m) => {
    const linked = byId.get(m.id) || [];
    const state = linked.length ? combineStates(linked.map((t) => testState(t).state)) : (m.state || 'NOT RUN');
    return { ...m, state, tests: linked };
  });
  const known = new Set(rows.map((r) => r.id));
  for (const [id, linked] of byId) {
    if (known.has(id)) continue;
    rows.push({
      id,
      scenario: linked[0].title,
      priority: '',
      level: 'E2E',
      technique: '',
      state: combineStates(linked.map((t) => testState(t).state)),
      tests: linked,
      unplanned: true,
    });
  }
  return rows;
}

export function summarize(tests) {
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, 'NOT RUN': 0, 'N/A': 0 };
  for (const t of tests) counts[testState(t).state] += 1;
  return counts;
}

function safeName(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'anexo';
}

// Decides which videos/traces go inside the PDF, respecting the size budget.
export function planEmbeds(tests, maxBytes, sizeOf = (p) => statSync(p).size) {
  const embeds = [];
  const skipped = [];
  const used = new Set();
  let total = 0;
  for (const t of tests) {
    for (const att of t.attachments) {
      if (att.kind !== 'video' && att.kind !== 'trace') continue;
      if (!att.path) continue;
      const ext = MIME_EXT[att.contentType] || path.extname(att.path).slice(1) || 'bin';
      let name = safeName(`${t.id || 'teste'}-${t.project || 'default'}-${att.kind}.${ext}`);
      for (let n = 2; used.has(name); n += 1) name = safeName(`${t.id || 'teste'}-${t.project || 'default'}-${att.kind}-${n}.${ext}`);
      const size = sizeOf(att.path);
      if (total + size > maxBytes) {
        skipped.push({ test: t, att, name, size, reason: 'excede o limite de anexos' });
        att.embedName = null;
        continue;
      }
      used.add(name);
      total += size;
      att.embedName = name;
      embeds.push({ name, path: att.path, mime: att.contentType || 'application/octet-stream', size,
        description: `${t.id || t.title} - ${att.kind} (${t.project || 'default'})` });
    }
  }
  return { embeds, skipped, total };
}

function formatDuration(ms) {
  const s = Math.round((ms || 0) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

function formatBytes(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function badge(state) {
  const cls = { PASS: 'ok', FAIL: 'fail', BLOCKED: 'warn', 'NOT RUN': 'warn', 'N/A': 'muted' }[state] || 'muted';
  return `<span class="badge ${cls}">${escapeHtml(state)} · ${escapeHtml(STATE_LABEL[state] || state)}</span>`;
}

function imageSrc(att, readFile) {
  if (att.body) return `data:${att.contentType};base64,${att.body}`;
  if (att.path && existsSync(att.path)) return `data:${att.contentType};base64,${readFile(att.path).toString('base64')}`;
  return null;
}

const CSS = `
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1a1a1a; font-size: 10.5pt; line-height: 1.45; margin: 0; }
  h1 { font-size: 22pt; margin: 0 0 4px; }
  h2 { font-size: 14pt; margin: 24px 0 8px; border-bottom: 2px solid #1a1a1a; padding-bottom: 4px; }
  h3 { font-size: 12pt; margin: 0 0 6px; }
  .meta { color: #555; margin: 0 0 16px; }
  .cards { display: flex; gap: 8px; margin: 12px 0; }
  .card { flex: 1; border: 1px solid #ddd; border-radius: 6px; padding: 8px 12px; }
  .card b { display: block; font-size: 18pt; }
  table { width: 100%; border-collapse: collapse; font-size: 9pt; }
  th, td { border: 1px solid #ddd; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: #f3f3f3; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 8.5pt; font-weight: 600; white-space: nowrap; }
  .ok { background: #dcf5e3; color: #0f5b25; }
  .fail { background: #fde0e0; color: #8a1111; }
  .warn { background: #fff1cc; color: #6b4a00; }
  .muted { background: #eee; color: #444; }
  .scenario { break-before: page; }
  .steps { margin: 6px 0; padding-left: 0; list-style: none; }
  .steps li { padding: 2px 0; }
  .err { background: #fde0e0; border-radius: 4px; padding: 6px 8px; white-space: pre-wrap; font-family: Consolas, monospace; font-size: 8.5pt; }
  figure { margin: 10px 0; break-inside: avoid; }
  figure img { max-width: 100%; max-height: 520px; border: 1px solid #ccc; }
  figcaption { font-size: 8.5pt; color: #555; }
  .note { color: #555; font-size: 9pt; }
  code { font-family: Consolas, monospace; font-size: 9pt; }
`;

export function buildHtml({ opts, report, tests, rows, plan, now = new Date(), readFile = readFileSync }) {
  const shownPath = (p) => (p ? path.relative(opts.cwd || process.cwd(), p) || p : '');
  const counts = summarize(tests);
  const stats = report.stats || {};
  const duration = stats.duration ?? tests.reduce((s, t) => s + t.duration, 0);
  const started = stats.startTime ? new Date(stats.startTime) : now;
  const fmtDate = (d) => d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

  const matrixRows = rows.map((r) => {
    const shots = r.tests.reduce((n, t) => n + t.attachments.filter((a) => a.kind === 'screenshot').length, 0);
    const videos = r.tests.reduce((n, t) => n + t.attachments.filter((a) => a.kind === 'video').length, 0);
    const traces = r.tests.reduce((n, t) => n + t.attachments.filter((a) => a.kind === 'trace').length, 0);
    const evidence = r.tests.length ? `${shots} screenshot(s), ${videos} vídeo(s), ${traces} trace(s)` : escapeHtml(r.evidence || '-');
    return `<tr><td><b>${escapeHtml(r.id)}</b>${r.unplanned ? '<br><span class="note">fora da matriz</span>' : ''}</td>`
      + `<td>${escapeHtml(r.scenario)}</td><td>${escapeHtml(r.technique || '-')}</td><td>${escapeHtml(r.priority || '-')}</td>`
      + `<td>${escapeHtml(r.level || '-')}</td><td>${evidence}</td><td>${badge(r.state)}</td></tr>`;
  }).join('');

  const details = tests.map((t) => {
    const { state, note } = testState(t);
    const steps = t.steps.length
      ? `<ul class="steps">${t.steps.map((s) => `<li style="padding-left:${s.depth * 16}px">${s.error ? '✗' : '✓'} ${escapeHtml(s.title)} <span class="note">(${formatDuration(s.duration)})</span></li>`).join('')}</ul>`
      : '<p class="note">Sem passos registrados (use test.step).</p>';
    const errors = t.errors.map((e) => `<div class="err">${escapeHtml(e.slice(0, 4000))}</div>`).join('');
    const shots = t.attachments.filter((a) => a.kind === 'screenshot').map((a) => {
      const src = imageSrc(a, readFile);
      return src
        ? `<figure><img src="${src}" alt="${escapeHtml(a.name)}"><figcaption>${escapeHtml(a.name)}</figcaption></figure>`
        : `<p class="note">Screenshot ${escapeHtml(a.name)} não encontrado.</p>`;
    }).join('');
    const media = t.attachments.filter((a) => a.kind === 'video' || a.kind === 'trace').map((a) => {
      const where = a.embedName ? `anexado ao PDF como <code>${escapeHtml(a.embedName)}</code>` : 'não anexado (limite de tamanho)';
      const extra = a.kind === 'trace' ? ' · abrir com <code>npx playwright show-trace</code>' : '';
      return `<li>${a.kind === 'video' ? 'Vídeo' : 'Trace'}: <code>${escapeHtml(shownPath(a.path) || a.name)}</code> - ${where}${extra}</li>`;
    }).join('');
    return `<section class="scenario">
      <h3>${escapeHtml(t.id || '-')} · ${escapeHtml(t.id ? t.title.slice(t.id.length).trim() : t.title)}</h3>
      <p>${badge(state)} ${note ? `<span class="note">${escapeHtml(note)}</span>` : ''}</p>
      <table><tr><th>Arquivo</th><td><code>${escapeHtml(t.file)}${t.line ? `:${t.line}` : ''}</code></td></tr>
      <tr><th>Projeto / navegador</th><td>${escapeHtml(t.project || '-')}</td></tr>
      ${t.describe ? `<tr><th>Grupo</th><td>${escapeHtml(t.describe)}</td></tr>` : ''}
      <tr><th>Duração</th><td>${formatDuration(t.duration)}${t.retries ? ` · ${t.retries} nova(s) tentativa(s)` : ''}</td></tr></table>
      <h3 style="margin-top:12px">Passos</h3>${steps}${errors}
      ${media ? `<h3>Vídeo e trace</h3><ul>${media}</ul>` : ''}
      ${shots ? `<h3>Screenshots</h3>${shots}` : '<p class="note">Nenhum screenshot.</p>'}
    </section>`;
  }).join('');

  const risks = rows.filter((r) => r.state !== 'PASS' || r.priority === 'P3');
  const riskList = risks.length
    ? `<ul>${risks.map((r) => `<li><b>${escapeHtml(r.id)}</b> (${escapeHtml(r.priority || 'sem prioridade')}) - ${badge(r.state)} ${escapeHtml(r.scenario)}</li>`).join('')}</ul>`
    : '<p>Nenhum risco residual registrado.</p>';

  const attachList = plan.embeds.length || plan.skipped.length
    ? `<table><tr><th>Arquivo</th><th>Descrição</th><th>Tamanho</th><th>Situação</th></tr>${
      plan.embeds.map((e) => `<tr><td><code>${escapeHtml(e.name)}</code></td><td>${escapeHtml(e.description)}</td><td>${formatBytes(e.size)}</td><td>Anexado</td></tr>`).join('')}${
      plan.skipped.map((s) => `<tr><td><code>${escapeHtml(shownPath(s.att.path))}</code></td><td>${escapeHtml(s.test.id || s.test.title)}</td><td>${formatBytes(s.size)}</td><td>Não anexado: ${escapeHtml(s.reason)}</td></tr>`).join('')}</table>
      <p class="note">Os anexos ficam no painel de anexos do leitor de PDF (Acrobat, Foxit, Firefox). Total anexado: ${formatBytes(plan.total)}.</p>`
    : '<p>Sem vídeos ou traces para anexar.</p>';

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escapeHtml(opts.title)}</title><style>${CSS}</style></head><body>
    <h1>${escapeHtml(opts.title)}</h1>
    <p class="meta">${opts.project ? `Projeto: <b>${escapeHtml(opts.project)}</b> · ` : ''}${opts.commit ? `Commit: <code>${escapeHtml(opts.commit)}</code> · ` : ''}Execução: ${escapeHtml(fmtDate(started))} · Duração: ${formatDuration(duration)} · Gerado em ${escapeHtml(fmtDate(now))}</p>
    <h2>Resumo</h2>
    <div class="cards">
      <div class="card"><b>${tests.length}</b>Testes E2E</div>
      <div class="card"><b>${counts.PASS}</b>Aprovados</div>
      <div class="card"><b>${counts.FAIL}</b>Reprovados</div>
      <div class="card"><b>${counts['NOT RUN']}</b>Não executados</div>
    </div>
    <h2>Matriz de cenários</h2>
    ${rows.length ? `<table><tr><th>ID</th><th>Cenário</th><th>Técnica</th><th>Prioridade</th><th>Nível</th><th>Evidência</th><th>Estado</th></tr>${matrixRows}</table>` : '<p>Nenhum cenário informado.</p>'}
    <h2>Riscos residuais</h2>${riskList}
    <h2>Anexos</h2>${attachList}
    ${details}
  </body></html>`;
}

// ---------------------------------------------------------------------------
// PDF attachments: appends an incremental update with an /EmbeddedFiles name
// tree. Works on PDFs with a classic xref table (Chromium/Skia output).

function pdfString(value) {
  return `(${String(value).replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, '?')})`;
}

function pdfName(value) {
  return `/${String(value).replace(/[^A-Za-z0-9._-]/g, (c) => `#${c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`)}`;
}

function findObject(text, num, gen) {
  const re = new RegExp(`(?:^|[\\r\\n\\s])${num}\\s+${gen}\\s+obj\\b`, 'g');
  let last = null;
  let m;
  while ((m = re.exec(text))) last = m;
  if (!last) throw new Error(`Objeto ${num} ${gen} não encontrado no PDF`);
  const start = last.index + last[0].length;
  const end = text.indexOf('endobj', start);
  return text.slice(start, end).trim();
}

function stripOuterDict(body) {
  const s = body.trim();
  if (!s.startsWith('<<') || !s.endsWith('>>')) throw new Error('Catálogo do PDF em formato inesperado');
  return s.slice(2, -2);
}

export function embedFilesInPdf(pdf, files) {
  if (!files.length) return pdf;
  const text = pdf.toString('latin1');
  const sx = text.lastIndexOf('startxref');
  if (sx < 0) throw new Error('PDF sem startxref');
  const prev = Number(/startxref\s+(\d+)/.exec(text.slice(sx))[1]);
  if (!text.startsWith('xref', prev)) throw new Error('PDF usa xref stream; anexos não suportados');
  const trailerAt = text.lastIndexOf('trailer');
  const trailer = text.slice(trailerAt, sx);
  const size = Number(/\/Size\s+(\d+)/.exec(trailer)[1]);
  const root = /\/Root\s+(\d+)\s+(\d+)\s+R/.exec(trailer);
  const info = /\/Info\s+\d+\s+\d+\s+R/.exec(trailer);
  const id = /\/ID\s*\[[^\]]*\]/.exec(trailer);
  const [rootNum, rootGen] = [Number(root[1]), Number(root[2])];
  const catalog = stripOuterDict(findObject(text, rootNum, rootGen));

  const parts = [];
  const offsets = new Map();
  let cursor = pdf.length;
  const emit = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'latin1');
    parts.push(buf);
    cursor += buf.length;
  };
  if (pdf[pdf.length - 1] !== 0x0a) emit('\n');

  let next = size;
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const specs = [];
  for (const f of sorted) {
    const streamNum = next++;
    const specNum = next++;
    offsets.set(streamNum, cursor);
    emit(`${streamNum} 0 obj\n<< /Type /EmbeddedFile /Subtype ${pdfName(f.mime)} /Length ${f.data.length} /Params << /Size ${f.data.length} >> >>\nstream\n`);
    emit(f.data);
    emit('\nendstream\nendobj\n');
    offsets.set(specNum, cursor);
    emit(`${specNum} 0 obj\n<< /Type /Filespec /F ${pdfString(f.name)} /UF ${pdfString(f.name)} /Desc ${pdfString(f.description || f.name)} /AFRelationship /Supplement /EF << /F ${streamNum} 0 R >> >>\nendobj\n`);
    specs.push(`${pdfString(f.name)} ${specNum} 0 R`);
  }
  const treeNum = next++;
  offsets.set(treeNum, cursor);
  emit(`${treeNum} 0 obj\n<< /Names [ ${specs.join(' ')} ] >>\nendobj\n`);

  let newCatalog = catalog;
  const namesRef = /\/Names\s+(\d+)\s+(\d+)\s+R/.exec(catalog);
  if (namesRef) {
    const [nNum, nGen] = [Number(namesRef[1]), Number(namesRef[2])];
    const namesDict = stripOuterDict(findObject(text, nNum, nGen)).replace(/\/EmbeddedFiles\s+\d+\s+\d+\s+R/, '');
    offsets.set(nNum, cursor);
    emit(`${nNum} ${nGen} obj\n<<${namesDict} /EmbeddedFiles ${treeNum} 0 R >>\nendobj\n`);
  } else if (/\/Names\s*<</.test(catalog)) {
    newCatalog = catalog.replace(/\/Names\s*<</, `/Names << /EmbeddedFiles ${treeNum} 0 R `);
  } else {
    newCatalog = `${catalog} /Names << /EmbeddedFiles ${treeNum} 0 R >>`;
  }
  if (!/\/PageMode/.test(newCatalog)) newCatalog += ' /PageMode /UseAttachments';
  offsets.set(rootNum, cursor);
  emit(`${rootNum} ${rootGen} obj\n<<${newCatalog}>>\nendobj\n`);

  const xrefAt = cursor;
  const gens = new Map([[rootNum, rootGen]]);
  if (namesRef) gens.set(Number(namesRef[1]), Number(namesRef[2]));
  const entries = [...offsets.keys()].sort((a, b) => a - b);
  let xref = 'xref\n0 1\n0000000000 65535 f \n';
  for (const num of entries) {
    xref += `${num} 1\n${String(offsets.get(num)).padStart(10, '0')} ${String(gens.get(num) || 0).padStart(5, '0')} n \n`;
  }
  const trailerParts = [`/Size ${next}`, `/Root ${rootNum} ${rootGen} R`];
  if (info) trailerParts.push(info[0]);
  if (id) trailerParts.push(id[0]);
  trailerParts.push(`/Prev ${prev}`);
  emit(`${xref}trailer\n<< ${trailerParts.join(' ')} >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return Buffer.concat([pdf, ...parts]);
}

// ---------------------------------------------------------------------------

function loadChromium(cwd) {
  const require = createRequire(path.join(cwd, 'package.json'));
  for (const id of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      return require(id).chromium;
    } catch { /* try the next package name */ }
  }
  throw new Error('Playwright não encontrado no projeto. Rode o script a partir da raiz do projeto que usa Playwright.');
}

export async function renderPdf(html, chromium) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load' });
    return await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '16mm', bottom: '16mm', left: '14mm', right: '14mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#777">Página <span class="pageNumber"></span> de <span class="totalPages"></span></div>',
    });
  } finally {
    await browser.close();
  }
}

export async function main(argv, { cwd = process.cwd(), chromium } = {}) {
  const opts = parseArgs(argv);
  const resolve = (p) => path.resolve(cwd, p);
  const report = JSON.parse(readFileSync(resolve(opts.results), 'utf8'));
  const matrix = opts.matrix ? JSON.parse(readFileSync(resolve(opts.matrix), 'utf8')) : [];
  const tests = collectTests(report);
  const rows = buildRows(matrix, tests);
  const plan = planEmbeds(tests, opts.maxEmbedMb * 1048576);
  const html = buildHtml({ opts: { ...opts, cwd }, report, tests, rows, plan });
  const pdf = await renderPdf(html, chromium || loadChromium(cwd));
  const files = plan.embeds.map((e) => ({ ...e, data: readFileSync(e.path) }));
  const out = resolve(opts.out);
  writeFileSync(out, embedFilesInPdf(Buffer.from(pdf), files));
  const counts = summarize(tests);
  return { out, tests: tests.length, counts, attached: plan.embeds.length, skipped: plan.skipped.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((r) => {
    console.log(`Relatório: ${r.out}`);
    console.log(`Testes: ${r.tests} · PASS ${r.counts.PASS} · FAIL ${r.counts.FAIL} · NOT RUN ${r.counts['NOT RUN']} · anexos ${r.attached}${r.skipped ? ` (${r.skipped} acima do limite)` : ''}`);
  }).catch((err) => {
    console.error(err.message);
    process.exitCode = 2;
  });
}
