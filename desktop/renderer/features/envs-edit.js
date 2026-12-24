/* Jade Desktop: Environments, editing. The Settings tab (a form and the raw JSON, both validated by the engine as you type), the
   project's secrets (values go to the OS keychain and never come back to this page), and the template gallery that writes .jade/env.json.
   Every node is built with textContent. */
(function () {
  'use strict';
  const core = window.jadeEnvsCore;
  const hub = window.jadeApp = window.jadeApp || {};
  const store = hub.envs;
  if (!core || !store) return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost') + ' btn-sm', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  let catalog = null;
  async function templates(call) {
    if (catalog) return catalog;
    try { catalog = await call('envTemplates', {}); } catch { catalog = { projects: [], services: [] }; }
    return catalog;
  }

  function field(label, node, help) {
    const w = el('div', 'env-field'); const l = el('label', 'label', label);
    if (!node.id) node.id = 'envf-' + Math.random().toString(36).slice(2, 8);
    l.htmlFor = node.id; w.appendChild(l); w.appendChild(node);
    if (help) w.appendChild(el('p', 'muted small', help));
    return w;
  }
  function input(value, cls, ph) { const i = el('input', 'rt-input ' + (cls || '')); i.type = 'text'; i.value = value || ''; if (ph) i.placeholder = ph; i.spellcheck = false; return i; }
  function area(value, rows, ph) { const a = el('textarea', 'rt-input env-area'); a.rows = rows || 3; a.value = value || ''; if (ph) a.placeholder = ph; a.spellcheck = false; return a; }

  // ---------------------------------------------------------------- Settings tab
  function settingsTab(panel, ctx) {
    const { root, get, call, toast } = ctx;
    const sources = (get.sources || []).filter((s) => !(get.env && get.env.compose && s.file === get.env.compose.file));
    let form = core.formFromEnv(get.env || {});
    let mode = 'form';
    let last = { ok: true, errors: [], warnings: [], ports: [] };
    let timer = 0;

    const status = el('div', 'env-valid'); status.setAttribute('aria-live', 'polite');
    const save = button('Save to .jade/env.json', 'btn-primary', async () => {
      try { const env = currentEnv(); const r = await call('envSave', { root, env }); toast('Saved ' + r.path.split(/[\\/]/).slice(-2).join('/') + '.'); await ctx.reload(); } catch (e) { toast(e.message); }
    });
    let rawBox = null;
    const currentEnv = () => {
      if (mode === 'raw') { return JSON.parse(rawBox.value); }
      return core.envFromForm(form);
    };
    async function validate() {
      let env;
      try { env = currentEnv(); } catch (e) { last = { ok: false, errors: ['Not valid JSON: ' + e.message], warnings: [] }; paintStatus(); return; }
      try { last = await call('envValidate', { env, root }); } catch (e) { last = { ok: false, errors: [e.message], warnings: [] }; }
      paintStatus();
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(validate, 350); };
    function paintStatus() {
      status.textContent = '';
      if (last.ok) status.appendChild(el('p', 'env-note ok', 'Valid.' + ((last.secrets || []).length ? ` Secrets needed: ${last.secrets.join(', ')}.` : '')));
      (last.errors || []).forEach((e) => { const p = el('p', 'env-note bad', e); p.setAttribute('role', 'alert'); status.appendChild(p); });
      (last.warnings || []).forEach((w) => status.appendChild(el('p', 'env-note warn', w)));
      save.disabled = !last.ok;
    }

    const modeBar = el('div', 'seg'); modeBar.setAttribute('role', 'radiogroup'); modeBar.setAttribute('aria-label', 'Editor');
    const body = el('div', 'env-editor');
    [['form', 'Form'], ['raw', 'Raw JSON']].forEach(([id, label]) => {
      const b = el('button', 'seg-btn', label); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(mode === id));
      b.addEventListener('click', () => {
        if (id === mode) return;
        if (mode === 'raw') { try { form = core.formFromEnv(JSON.parse(rawBox.value)); } catch (e) { toast('Fix the JSON first: ' + e.message); return; } }
        mode = id; modeBar.querySelectorAll('.seg-btn').forEach((x) => x.setAttribute('aria-checked', String(x === b))); drawBody(); validate();
      });
      modeBar.appendChild(b);
    });

    function drawBody() {
      body.textContent = '';
      if (mode === 'raw') {
        let text = '';
        try { text = JSON.stringify(core.envFromForm(form), null, 2); } catch { text = '{}'; }
        rawBox = area(text, 18); rawBox.classList.add('env-raw'); rawBox.setAttribute('aria-label', 'env.json'); rawBox.addEventListener('input', later);
        body.appendChild(rawBox); return;
      }
      const bind = (node, key, isCheck) => { node.addEventListener('input', () => { form[key] = isCheck ? node.checked : node.value; later(); }); return node; };
      const sel = el('select', 'rt-input'); [['image', 'A Docker image'], ['dockerfile', 'A Dockerfile in the project'], ['compose', 'Use my compose file as it is']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === form.mode) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', () => { form.mode = sel.value; drawBody(); later(); });
      body.appendChild(field('The project runs in', sel));
      if (form.mode === 'compose') {
        body.appendChild(field('Compose file', bind(input(form.composeFile, 'env-mono', 'docker-compose.yml'), 'composeFile'), 'Jade runs your file untouched; it never rewrites it.'));
        body.appendChild(field('Service Jade runs commands in', bind(input(form.agentService, 'env-mono', 'app'), 'agentService')));
        body.appendChild(field('Secrets (names, one per line)', bind(area(form.secrets, 2), 'secrets'), 'Values are kept in the keychain below.'));
        return;
      }
      if (form.mode === 'image') body.appendChild(field('Image', bind(input(form.image, 'env-mono', 'node:22-bookworm-slim'), 'image'), 'Use a version tag, not latest.'));
      else { body.appendChild(field('Dockerfile', bind(input(form.dockerfile, 'env-mono', 'Dockerfile'), 'dockerfile'))); body.appendChild(field('Build folder', bind(input(form.context, 'env-mono', '.'), 'context'))); }
      body.appendChild(field('Ports (host:container, one per line)', bind(area(form.ports, 3, '3000:3000'), 'ports'), 'Published on 127.0.0.1 only. Use 0.0.0.0:3000:3000 to share on your network (Jade warns).'));
      body.appendChild(field('Environment variables (NAME=value)', bind(area(form.env, 3, 'NODE_ENV=development'), 'env'), 'Names that look like passwords or tokens are refused here: list them under Secrets.'));
      body.appendChild(field('Secrets (names only, one per line)', bind(area(form.secrets, 2, 'API_TOKEN'), 'secrets'), 'Values are stored in the keychain and given to the containers when they start. They are never written to a file.'));
      body.appendChild(field('Read variables from a file (read only)', bind(input(form.envFile, 'env-mono', '.env'), 'envFile'), 'Docker reads this file; Jade never changes it.'));
      body.appendChild(field('Volumes (name:/path or ./folder:/path)', bind(area(form.volumes, 3, 'node_modules:/workspace/node_modules'), 'volumes'), 'The project folder is always mounted at /workspace. Your home folder and the Docker socket cannot be mounted.'));
      body.appendChild(field('Startup commands, run in order', bind(area(form.setup, 3, 'npm ci'), 'setup'), 'Install, migrate, seed. They run each time the container starts, so keep them repeatable.'));
      body.appendChild(field('Command that keeps running', bind(input(form.start, 'env-mono', 'npm run dev'), 'start'), 'Leave empty to keep the container idle so you can run commands in it.'));
      body.appendChild(field('Health check command', bind(input(form.health, 'env-mono', 'curl -f http://localhost:3000'), 'health')));
      const lim = el('div', 'rt-row'); lim.appendChild(field('CPUs', bind(input(form.cpus, '', '2'), 'cpus'))); lim.appendChild(field('Memory', bind(input(form.memory, '', '2g'), 'memory'))); body.appendChild(lim);
      const risk = el('fieldset', 'env-risk'); risk.appendChild(el('legend', 'label', 'Isolation'));
      [['privileged', 'Privileged: full access to this computer'], ['hostNetwork', 'Host network: no port isolation']].forEach(([k, t]) => {
        const l = el('label', 'check'); const c = el('input'); c.type = 'checkbox'; c.checked = !!form[k]; bind(c, k, true); l.appendChild(c); l.appendChild(document.createTextNode(' ' + t)); risk.appendChild(l);
      });
      body.appendChild(risk);
      body.appendChild(servicesEditor());
    }

    function servicesEditor() {
      const s = el('section', 'env-sec'); s.appendChild(el('h3', 'env-h', 'Services'));
      const list = el('div', 'env-svcs');
      const draw = () => {
        list.textContent = '';
        form.services.forEach((svc, i) => {
          const r = el('div', 'env-svc');
          const n = input(svc.name, 'env-mono', 'name'); n.setAttribute('aria-label', 'Service name'); n.addEventListener('input', () => { svc.name = n.value; later(); });
          const t = el('span', 'env-tag', svc.template || svc.image || 'custom');
          const p = input(svc.ports, 'env-mono', 'default ports'); p.setAttribute('aria-label', 'Ports of ' + svc.name); p.addEventListener('input', () => { svc.ports = p.value; later(); });
          r.appendChild(n); r.appendChild(t); r.appendChild(p); r.appendChild(button('Remove', 'btn-ghost', () => { form.services.splice(i, 1); draw(); later(); }));
          list.appendChild(r);
        });
      };
      draw(); s.appendChild(list);
      const add = el('select', 'rt-input env-sel'); add.setAttribute('aria-label', 'Add a service');
      const first = el('option', '', 'Add a service\u2026'); first.value = ''; add.appendChild(first);
      templates(call).then((c) => c.services.forEach((x) => { const o = el('option', '', `${x.label} (${x.image})`); o.value = x.id; add.appendChild(o); }));
      add.addEventListener('change', () => { if (add.value) { form.services = core.addService(form.services, add.value); draw(); add.value = ''; later(); } });
      s.appendChild(add);
      return s;
    }

    panel.appendChild(modeBar); panel.appendChild(body); drawBody();
    const bar = el('div', 'env-actions'); bar.appendChild(save); panel.appendChild(bar); panel.appendChild(status);
    if (sources.length) {
      const s = el('section', 'env-sec'); s.appendChild(el('h3', 'env-h', 'Files already in this project'));
      sources.forEach((src) => { const r = el('div', 'env-conn'); r.appendChild(el('span', 'env-mono', `${src.file} (${src.kind})`)); r.appendChild(button('Use this', 'btn-ghost', async () => {
        const c = await ctx.ask('Replace the environment?', [`The settings above are replaced by what Jade reads from ${src.file}. Nothing is saved until you press Save.`], 'Replace');
        if (!c.ok) return;
        try { const r2 = await call('envImport', { root, source: { kind: src.kind, file: src.file } }); form = core.formFromEnv(r2.env); mode = 'form'; drawBody(); validate(); if ((r2.notes || []).length) toast(r2.notes.join(' ')); } catch (e) { toast(e.message); }
      })); s.appendChild(r); });
      panel.appendChild(s);
    }
    panel.appendChild(secretsSection(ctx));
    validate();
  }

  // ---------------------------------------------------------------- secrets
  function secretsSection(ctx) {
    const { root, call, toast } = ctx;
    const sec = el('section', 'env-sec'); sec.appendChild(el('h3', 'env-h', 'Secrets'));
    sec.appendChild(el('p', 'muted small', 'Values are encrypted with your system keychain and handed to the containers when they start. They never appear in env.json, in the generated compose file or in logs.'));
    const box = el('div', 'env-secrets'); sec.appendChild(box);
    const draw = (rows, enc) => {
      box.textContent = '';
      if (enc === false) box.appendChild(el('p', 'env-note warn', 'Secure storage is not available on this computer, so Jade cannot save secrets. Export them as environment variables before starting Jade instead.'));
      if (!rows.length) { box.appendChild(el('p', 'muted small', 'This environment needs no secrets.')); return; }
      rows.forEach((r) => {
        const row = el('div', 'env-conn'); row.appendChild(el('span', 'env-mono', r.name));
        row.appendChild(el('span', 'env-tag' + (r.set ? '' : ' env-tag-warn'), r.set ? (r.source === 'environment' ? 'set (environment)' : 'set') : (r.generatable ? 'will be generated' : 'missing')));
        const pw = el('input', 'rt-input env-pw'); pw.type = 'password'; pw.autocomplete = 'off'; pw.placeholder = 'New value'; pw.setAttribute('aria-label', 'Value of ' + r.name);
        const setB = button('Save value', 'btn-ghost', async () => { if (!pw.value) return; try { const x = await call('envSecretSet', { root, name: r.name, value: pw.value }); pw.value = ''; draw(x.rows, true); toast('Saved.'); } catch (e) { toast(e.message); } });
        row.appendChild(pw); row.appendChild(setB);
        if (r.generatable) row.appendChild(button('Generate', 'btn-ghost', async () => { try { const x = await call('envSecretGenerate', { root, name: r.name }); draw(x.rows, true); toast('Generated and stored.'); } catch (e) { toast(e.message); } }));
        if (r.source === 'keychain') row.appendChild(button('Clear', 'btn-ghost', async () => { try { const x = await call('envSecretClear', { root, name: r.name }); draw(x.rows, true); } catch (e) { toast(e.message); } }));
        box.appendChild(row);
      });
    };
    call('envSecretsState', { root }).then((x) => draw(x.rows, x.encryption)).catch((e) => box.appendChild(el('p', 'env-note bad', e.message)));
    return sec;
  }

  // ---------------------------------------------------------------- template gallery
  async function templatesView(box, ctx) {
    const { rows, call, toast, ask } = ctx;
    const cat = await templates(call);
    const targets = rows.filter((r) => r.state !== 'missing');
    if (!targets.length) { box.appendChild(el('p', 'env-note muted', 'Add a project folder in the Projects rail first. A template writes .jade/env.json inside it.')); return; }
    let root = targets.some((r) => r.root === ctx.root) ? ctx.root : targets[0].root;
    const head = el('div', 'env-actions'); const sel = el('select', 'rt-input env-sel'); sel.setAttribute('aria-label', 'Project');
    targets.forEach((r) => { const o = el('option', '', r.name + (r.exists ? ' (has an environment)' : '')); o.value = r.root; if (r.root === root) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', () => { root = sel.value; drawSources(); });
    head.appendChild(el('span', 'label', 'Create for')); head.appendChild(sel); box.appendChild(head);
    const srcBox = el('div', 'env-sec'); box.appendChild(srcBox);
    function drawSources() {
      srcBox.textContent = '';
      const row = rows.find((r) => r.root === root);
      const found = (row && row.sources) || [];
      if (!found.length) return;
      srcBox.appendChild(el('h3', 'env-h', 'Already in this project'));
      srcBox.appendChild(el('p', 'muted small', 'Jade found these files. Use one instead of a template, or ignore them.'));
      found.forEach((s) => { const r = el('div', 'env-conn'); r.appendChild(el('span', 'env-mono', `${s.file} (${s.kind})`)); r.appendChild(button('Use this', 'btn-ghost', async () => {
        try { const x = await call('envImport', { root, source: s }); await call('envSave', { root, env: x.env }); toast((x.notes || [])[0] || 'Environment created.'); ctx.done(root); } catch (e) { toast(e.message); }
      })); srcBox.appendChild(r); });
    }
    drawSources();
    const grid = el('ul', 'env-gallery'); grid.setAttribute('aria-label', 'Templates');
    cat.projects.forEach((t) => {
      const li = el('li', 'env-tpl'); li.appendChild(el('strong', '', t.label)); li.appendChild(el('p', 'env-mono small', t.env.image));
      const bits = [(t.env.ports || []).map((p) => p.split(':').slice(-2)[0]).join(', ') && 'ports ' + (t.env.ports || []).map((p) => p.split(':')[0]).join(', '), (t.env.services || []).map((s) => s.template).join(' + ')].filter(Boolean);
      li.appendChild(el('p', 'muted small', bits.join(' \u00b7 ') || 'a shell to work in'));
      li.appendChild(button('Use this template', 'btn-primary', async () => {
        const row = rows.find((r) => r.root === root); let overwrite = false;
        if (row && row.exists) { const c = await ask('Replace the environment?', ['This project already has .jade/env.json. The template replaces it.'], 'Replace'); if (!c.ok) return; overwrite = true; }
        try { await call('envInit', { root, template: t.id, ...(overwrite ? { overwrite: true } : {}) }); toast('Created .jade/env.json from ' + t.label + '.'); ctx.done(root); } catch (e) { toast(e.message); }
      }));
      grid.appendChild(li);
    });
    box.appendChild(grid);
    const sv = el('section', 'env-sec'); sv.appendChild(el('h3', 'env-h', 'Services you can add'));
    sv.appendChild(el('p', 'muted small', 'Official images pinned to a version. Add them in Settings > Services.'));
    const ul = el('ul', 'env-gallery env-gallery-sm');
    cat.services.forEach((s) => { const li = el('li', 'env-tpl'); li.appendChild(el('strong', '', s.label)); li.appendChild(el('p', 'env-mono small', s.image)); li.appendChild(el('p', 'muted small', 'ports ' + s.ports.map((p) => p.split(':')[0]).join(', '))); ul.appendChild(li); });
    sv.appendChild(ul); box.appendChild(sv);
  }

  hub.envs.settingsTab = settingsTab;
  hub.envs.templatesView = templatesView;
}());
