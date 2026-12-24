'use strict';
// Evidence only (--capture-dir and --tour): the Environments page with FIXED SAMPLE DATA (no docker, no engine run, no real project is touched).
// The renderer's store has a demo hook: it takes the detection, the rows and a table of fake call handlers, and the page runs unchanged on them.
// Shots: env-page, env-detail-logs, env-templates, plus env-detail-settings, env-images, env-setup and env-chip.

const CONTAINER = (name, service, image, state, health, status, ports) => ({ id: name.slice(-6), name, service, image, state, health, status, exit_code: 0, ports });
const P = (host, container) => ({ host, container, bind: '127.0.0.1', proto: 'tcp' });

function demoSource(here) {
  const store = [
    { root: here, name: 'storefront-api', exists: true, state: 'running', agent: true, ports: [], containers: [
      CONTAINER('jade-storefront-api-3f9a1c-app', 'app', 'node:22-bookworm-slim', 'running', '', 'Up 12 minutes', [P(3000, 3000)]),
      CONTAINER('jade-storefront-api-3f9a1c-db', 'db', 'postgres:16.4-alpine', 'running', 'healthy', 'Up 12 minutes (healthy)', [P(5432, 5432)]),
      CONTAINER('jade-storefront-api-3f9a1c-cache', 'cache', 'redis:7.4.1-alpine', 'running', 'healthy', 'Up 12 minutes (healthy)', [P(6379, 6379)])] },
    { root: 'C:/work/billing-service', name: 'billing-service', exists: true, state: 'partial', agent: false, ports: [], containers: [
      CONTAINER('jade-billing-service-81c20d-app', 'app', 'maven:3.9.9-eclipse-temurin-21', 'running', '', 'Up 3 minutes', [P(8080, 8080)]),
      CONTAINER('jade-billing-service-81c20d-db', 'db', 'mysql:8.4.3', 'exited', '', 'Exited (1) 3 minutes ago', [])] },
    { root: 'C:/work/ml-notebooks', name: 'ml-notebooks', exists: true, state: 'stopped', agent: false, ports: [], containers: [
      CONTAINER('jade-ml-notebooks-5d77e2-app', 'app', 'python:3.12-slim', 'exited', '', 'Exited (0) 2 days ago', [])] },
    { root: 'C:/work/docs-site', name: 'docs-site', exists: false, state: 'unconfigured', agent: false, ports: [], containers: [], sources: [{ kind: 'compose', file: 'docker-compose.yml' }, { kind: 'dockerfile', file: 'Dockerfile' }] },
  ];
  const first = store[0];
  const env = {
    version: 1, image: 'node:22-bookworm-slim', ports: ['127.0.0.1:3000:3000'], env: { NODE_ENV: 'development' }, secrets: ['API_TOKEN'], volumes: [{ name: 'node_modules', target: '/workspace/node_modules' }],
    setup: ['npm ci'], start: 'npm run dev', limits: { cpus: 2, memory: '2g' }, healthcheck: { test: ['CMD-SHELL', 'curl -f http://localhost:3000'], interval: '10s' },
    services: [{ name: 'db', template: 'postgres' }, { name: 'cache', template: 'redis' }],
  };
  const T = (id, label, image, ports, extra) => ({ id, label, env: { version: 1, image, ports, ...(extra || {}) } });
  return `(() => {
    const rows = ${JSON.stringify(store)};
    const env = ${JSON.stringify(env)};
    const mk = (n, level, svc, text, t) => ({ service: svc, ts: '2026-12-24T14:' + t, text, level });
    const lines = [
      mk(0, 'info', 'db', 'database system is ready to accept connections', '02:11.120Z'), mk(1, 'info', 'cache', 'Ready to accept connections tcp', '02:11.480Z'),
      mk(2, 'info', 'app', '> storefront-api@4.2.0 dev', '02:14.020Z'), mk(3, 'info', 'app', 'Listening on http://0.0.0.0:3000', '02:15.310Z'),
      mk(4, 'info', 'app', 'GET /health 200 3ms', '02:20.004Z'), mk(5, 'warn', 'app', 'slow query: orders.findByCustomer took 912ms', '02:31.870Z'),
      mk(6, 'info', 'app', 'GET /orders?customer=2210 200 931ms', '02:31.902Z'), mk(7, 'info', 'db', 'checkpoint complete: wrote 42 buffers (0.3%)', '03:05.220Z'),
      mk(8, 'error', 'app', 'POST /checkout 500 PaymentGatewayError: upstream timeout after 5000ms', '03:41.015Z'), mk(9, 'info', 'app', 'GET /health 200 2ms', '03:50.004Z'),
      mk(10, 'info', 'cache', '1 changes in 3600 seconds. Saving...', '04:12.600Z'), mk(11, 'info', 'app', 'GET /orders?customer=2211 200 41ms', '04:30.771Z')];
    const stats = (root) => (rows.find((r) => r.root === root) || rows[0]).containers.filter((c) => c.state === 'running').map((c, i) => ({ name: c.name, id: c.id, cpu: [2.4, 0.6, 0.3][i % 3], mem_used: [186e6, 74e6, 9e6][i % 3], mem_limit: [2147e6, 1073e6, 1073e6][i % 3], mem_pct: [8.7, 6.9, 0.8][i % 3], net_in: 1.2e6 * (i + 1), net_out: 0.8e6 * (i + 1) }));
    window.jadeApp.envs.demo({
      detect: { ready: true, active: 'docker', platform: 'win32', guidance: [], wsl: { available: true, wsl2: true, default_version: 2, distros: [] },
        engines: [{ kind: 'docker', installed: true, running: true, desktop: true, client: '27.3.1', server: '27.3.1', compose: '2.29.7', error: '' }, { kind: 'podman', installed: false, running: false, compose: '', error: '' }] },
      rows,
      calls: {
        envOverview: async () => ({ rows }), envDetect: async () => ({}),
        envGet: async (p) => { const r = rows.find((x) => x.root === p.root) || rows[0]; return { exists: r.exists, env: r.exists ? env : null, warnings: [], errors: [], sources: r.sources || [{ kind: 'dockerfile', file: 'Dockerfile' }], dotenv: ['DATABASE_POOL', 'SENTRY_ENV'], secrets: ['API_TOKEN', 'POSTGRES_PASSWORD'], generatable: ['POSTGRES_PASSWORD'], project: 'jade-storefront-api-3f9a1c', agent: r.agent,
          connections: [{ service: 'db', label: 'PostgreSQL', url: 'postgresql://app:<password>@localhost:5432/app', needs_secret: 'POSTGRES_PASSWORD' }, { service: 'cache', label: 'Redis', url: 'redis://localhost:6379', needs_secret: '' }] }; },
        envStatus: async (p) => { const r = rows.find((x) => x.root === p.root) || rows[0]; return { status: { state: r.state, containers: r.containers, warnings: [], project: 'jade-storefront-api-3f9a1c' }, conflicts: [] }; },
        envStats: async (p) => ({ stats: stats(p.root) }), envLogs: async () => ({ lines }), envLogsStop: async () => ({}),
        envSecretsState: async () => ({ encryption: true, rows: [{ name: 'API_TOKEN', set: true, source: 'keychain', generatable: false }, { name: 'POSTGRES_PASSWORD', set: true, source: 'keychain', generatable: true }] }),
        envValidate: async () => ({ ok: true, errors: [], warnings: [], secrets: ['API_TOKEN', 'POSTGRES_PASSWORD'] }),
        envSettings: async () => ({}), envCopyConnection: async () => ({ copied: true, withPassword: true }),
        envTemplates: async () => ({ projects: [
          { id: 'node', label: 'Node.js', env: { version: 1, image: 'node:22-bookworm-slim', ports: ['3000:3000'] } }, { id: 'python', label: 'Python', env: { version: 1, image: 'python:3.12-slim', ports: ['8000:8000'] } },
          { id: 'java-spring', label: 'Java / Spring', env: { version: 1, image: 'maven:3.9.9-eclipse-temurin-21', ports: ['8080:8080'] } }, { id: 'dotnet', label: '.NET', env: { version: 1, image: 'mcr.microsoft.com/dotnet/sdk:8.0', ports: ['5000:5000'] } },
          { id: 'go', label: 'Go', env: { version: 1, image: 'golang:1.23-bookworm', ports: ['8080:8080'] } }, { id: 'postgres-redis', label: 'App + Postgres + Redis', env: { version: 1, image: 'debian:12-slim', ports: ['8080:8080'], services: [{ name: 'db', template: 'postgres' }, { name: 'cache', template: 'redis' }] } },
          { id: 'localstack', label: 'App + LocalStack', env: { version: 1, image: 'alpine:3.20', services: [{ name: 'localstack', template: 'localstack' }] } }],
          services: [{ id: 'postgres', label: 'PostgreSQL', image: 'postgres:16.4-alpine', ports: ['5432:5432'] }, { id: 'redis', label: 'Redis', image: 'redis:7.4.1-alpine', ports: ['6379:6379'] }, { id: 'mysql', label: 'MySQL', image: 'mysql:8.4.3', ports: ['3306:3306'] },
            { id: 'mongo', label: 'MongoDB', image: 'mongo:7.0.14', ports: ['27017:27017'] }, { id: 'rabbitmq', label: 'RabbitMQ', image: 'rabbitmq:3.13.7-management-alpine', ports: ['5672:5672', '15672:15672'] }, { id: 'localstack', label: 'LocalStack (AWS)', image: 'localstack/localstack:3.8.1', ports: ['4566:4566'] }] }),
        envImages: async () => ({ images: [
          { id: '4b8f1e0c9a21', name: 'node', tag: '22-bookworm-slim', size: 226e6, size_text: '226MB', created: '2 weeks ago', in_use: true }, { id: '9a1c77d02e45', name: 'postgres', tag: '16.4-alpine', size: 275e6, size_text: '275MB', created: '3 weeks ago', in_use: true },
          { id: '1f0d33aa7b90', name: 'redis', tag: '7.4.1-alpine', size: 61e6, size_text: '61MB', created: '3 weeks ago', in_use: true }, { id: '77c0e1b4d812', name: 'maven', tag: '3.9.9-eclipse-temurin-21', size: 812e6, size_text: '812MB', created: '2 months ago', in_use: true },
          { id: 'c91b2a05e3f7', name: 'python', tag: '3.11-slim', size: 131e6, size_text: '131MB', created: '4 months ago', in_use: false }, { id: 'e5502dd18a6c', name: 'mysql', tag: '8.0.36', size: 596e6, size_text: '596MB', created: '8 months ago', in_use: false }] }),
        envImagesPrune: async () => ({ result: 'Total reclaimed space: 727MB' }), envVolumes: async () => ({ volumes: [] }),
      },
    });
    window.jadeApp.openPage('envs');
    return true;
  })()`;
}

async function tourEnvs({ js, until, shot: rawShot, sleep, record }) {
  const shot = async (n) => { await js("(() => { const h = document.getElementById('page-host'); if (h) h.scrollTop = 0; document.querySelectorAll('.page-body, .page').forEach((x) => { x.scrollTop = 0; }); })()"); await rawShot(n); };
  try {
    const here = await js("(window.jadeApp.getState && window.jadeApp.getState().root) || 'C:/work/storefront-api'");
    await js(demoSource(String(here).replace(/\\/g, '/')));
    if (!(await until("!!document.querySelector('.env-card .env-table')", 15000))) { record('envs: the list did not draw'); return; }
    await sleep(300);
    await shot('env-page');
    await js("document.querySelector('.env-name').click()");
    if (!(await until("!!document.querySelector('.env-dhead') && !!document.querySelector('#envtab-logs')", 15000))) { record('envs: the detail did not draw'); return; }
    await sleep(200);
    await shot('env-detail-overview');
    await js("document.querySelector('#envtab-logs').click()");
    if (!(await until("document.querySelectorAll('.env-logline').length > 5", 15000))) { record('envs: the log did not draw'); return; }
    await js("(() => { const q = document.querySelector('.env-search'); q.value = 'app'; q.dispatchEvent(new Event('input')); })()");
    await sleep(200);
    await shot('env-detail-logs');
    await js("document.querySelector('#envtab-stats').click()");
    await until("!!document.querySelector('.env-spark')", 10000);
    await shot('env-detail-stats');
    await js("document.querySelector('#envtab-settings').click()");
    if (await until("!!document.querySelector('.env-editor') && document.querySelectorAll('.env-secrets .env-conn').length > 1", 10000)) { await js("document.querySelector('.env-editor').scrollIntoView({ block: 'start' })"); await shot('env-detail-settings'); } else record('envs: settings did not draw');
    await js("window.jadeApp.envsPage.setView('templates')");
    if (!(await until("document.querySelectorAll('.env-tpl').length >= 7", 15000))) { record('envs: the templates did not draw'); return; }
    await shot('env-templates');
    await js("window.jadeApp.envsPage.setView('images')");
    if (await until("!!document.querySelector('.env-table')", 10000)) await shot('env-images'); else record('envs: images did not draw');
    // the setup guidance (no engine): same page, other detection
    await js("(() => { const d = window.jadeApp.envs.S.detect; window.jadeApp.envs.S.detect = { ready: false, active: '', platform: 'win32', wsl: { available: false, wsl2: false, distros: [] }, engines: [{ kind: 'docker', installed: false, running: false, compose: '' }, { kind: 'podman', installed: false, running: false, compose: '' }], guidance: [{ id: 'install-desktop', level: 'error', title: 'Install Docker Desktop (or Podman)', url: 'https://docs.docker.com/desktop/', text: 'No container engine was found. Docker Desktop for Windows needs WSL 2. Install it from the official page, restart Jade, then press Check again.' }, { id: 'wsl-missing', level: 'warn', title: 'WSL is not installed', url: 'https://learn.microsoft.com/windows/wsl/install', text: 'Docker Desktop and Podman on Windows use WSL 2. Install it from the official page.' }] }; window.jadeApp.envsPage.setView('list'); window.__envDetect = d; })()");
    if (await until("!!document.querySelector('.env-setup')", 10000)) await shot('env-setup'); else record('envs: the setup card did not draw');
    await js("window.jadeApp.envs.S.detect = window.__envDetect; window.jadeApp.closePage()");
    await sleep(300);
    await shot('env-chip');
  } catch (e) {
    record('envs: ' + e);
  } finally {
    await js("window.jadeApp.envs.demo(null); window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourEnvs, demoSource };
