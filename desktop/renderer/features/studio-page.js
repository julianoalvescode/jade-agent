/* Jade Desktop: Studio, part 3. The Studio page (theme packs and plugins) and the "Plugins" side-panel tab.
   Themes: the picker of features/themes.js (JSON of Jade tokens, built-in themes, import and export).
   Plugins: data only. A folder .jade/plugins/<name>/plugin.json with static HTML panels (sandboxed iframe, no scripts, strict CSP of its own)
   and prompt templates that go into the message box. No remote install and no code with app privileges.
   Every node is built with textContent. */
(function () {
  'use strict';
  const core = window.jadeStudioCore;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api) return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const S = { section: 'themes', plugins: null, pmsg: '' };
  let body = null;

  // ============================== themes ==============================
  // The picker (live preview cards, follow system, accent, fonts, import and export) is shared with Settings > Appearance: features/themes.js.
  function renderThemes(box) {
    if (hub.themes) hub.themes.renderPicker(box);
    else box.appendChild(el('p', 'panel-note', 'Themes are not available.'));
  }

  // ============================== plugins ==============================
  async function loadPlugins() {
    try { S.plugins = await call('pluginsList'); } catch (e) { S.pmsg = e.message; S.plugins = { root: '', plugins: [] }; }
  }
  async function setEnabled(name, enabled) {
    try { S.plugins = await call('pluginsEnable', { name, enabled }); S.pmsg = ''; } catch (e) { S.pmsg = e.message; }
    paint();
    hub.emit && hub.emit('plugins');
  }
  function renderPlugins(box) {
    box.appendChild(el('p', 'page-lead', 'A plugin is a folder in your project: .jade/plugins/<name>/plugin.json. It can add side-panel pages written in static HTML and prompt templates. It cannot run code. Nothing is installed from the internet.'));
    const info = S.plugins;
    if (!info) { box.appendChild(el('p', 'panel-note', 'Loading\u2026')); return; }
    if (!info.root) box.appendChild(el('p', 'panel-note', 'Start a chat to choose a project folder first.'));
    else if (!info.plugins.length) {
      const w = el('div', 'vf-hint');
      w.appendChild(el('p', 'panel-empty-title', 'No plugins in this project'));
      w.appendChild(el('p', '', 'Create .jade/plugins/hello/plugin.json with a name, a version, optional panels (an HTML file each) and commands (a prompt template each).'));
      box.appendChild(w);
    }
    const list = el('ul', 'st-plugins');
    (info.plugins || []).forEach((p) => {
      const li = el('li', 'st-plugin');
      const top = el('div', 'st-plugin-top');
      top.appendChild(el('strong', 'st-plugin-name', p.ok ? p.manifest.name : p.folder));
      if (p.ok) top.appendChild(el('span', 'muted small', 'v' + p.manifest.version));
      top.appendChild(el('span', 'panel-spacer'));
      if (p.ok) {
        const sw = button(p.enabled ? 'Disable' : 'Enable', p.enabled ? 'btn-ghost btn-sm' : 'btn-primary btn-sm', () => setEnabled(p.manifest.name, !p.enabled));
        sw.setAttribute('aria-pressed', String(p.enabled));
        top.appendChild(sw);
      }
      li.appendChild(top);
      if (!p.ok) { li.appendChild(el('p', 'st-warn small', 'Not loaded: ' + p.error)); } else {
        if (p.manifest.description) li.appendChild(el('p', 'muted small', p.manifest.description));
        const bits = [];
        if (p.manifest.panels.length) bits.push(`${p.manifest.panels.length} panel${p.manifest.panels.length === 1 ? '' : 's'}: ${p.manifest.panels.map((x) => x.title).join(', ')}`);
        if (p.manifest.commands.length) bits.push(`${p.manifest.commands.length} command${p.manifest.commands.length === 1 ? '' : 's'}: ${p.manifest.commands.map((x) => x.title).join(', ')}`);
        li.appendChild(el('p', 'muted small', (bits.join(' \u00b7 ') || 'Nothing to show.') + (p.enabled ? '  \u00b7  open the Plugins tab in the side panel.' : '')));
      }
      list.appendChild(li);
    });
    box.appendChild(list);
    const s = el('p', 'muted small st-status', S.pmsg);
    s.setAttribute('role', 'status');
    box.appendChild(s);
    box.appendChild(button('Refresh', 'btn-ghost', async () => { await loadPlugins(); paint(); }));
  }

  // ============================== the page ==============================
  function paint() {
    if (!body) return;
    body.textContent = '';
    const seg = el('div', 'seg st-seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', 'Studio section');
    [['themes', 'Themes'], ['plugins', 'Plugins']].forEach(([id, label]) => {
      const b = el('button', 'seg-btn', label);
      b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(S.section === id));
      b.addEventListener('click', async () => { S.section = id; if (id === 'plugins') await loadPlugins(); paint(); });
      seg.appendChild(b);
    });
    body.appendChild(seg);
    const box = el('div', 'st-section');
    body.appendChild(box);
    if (S.section === 'plugins') renderPlugins(box); else renderThemes(box);
  }
  async function renderPage(opts) {
    body = hub.pageFrame('Studio', 'Studio', 'Make Jade look the way you want, and add your own panels and prompts.');
    if (opts && opts.section) S.section = opts.section;
    if (S.section === 'plugins') await loadPlugins();
    paint();
  }
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.studio = renderPage;

  // ============================== side panel: Plugins ==============================
  const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";
  const tab = el('div', 'vf-pane st-plug-tab');
  async function renderTab(host) {
    if (tab.parentNode !== host) host.appendChild(tab);
    await loadPlugins();
    tab.textContent = '';
    const on = ((S.plugins && S.plugins.plugins) || []).filter((p) => p.ok && p.enabled);
    if (!on.length) {
      const w = el('div', 'vf-hint');
      w.appendChild(el('p', 'panel-empty-title', 'No plugins turned on'));
      w.appendChild(el('p', '', 'Turn a plugin on in Studio > Plugins to see its panels and commands here.'));
      w.appendChild(button('Open Studio', 'btn-primary btn-sm', () => hub.openPage('studio', { section: 'plugins' })));
      tab.appendChild(w);
      return;
    }
    on.forEach((p) => {
      const sec = el('section', 'st-plug');
      sec.appendChild(el('h3', 'st-plug-title', p.manifest.name));
      if (p.manifest.commands.length) {
        const row = el('div', 'st-cmds');
        p.manifest.commands.forEach((c) => row.appendChild(button(c.title, 'btn-ghost btn-sm', () => {
          if (hub.actions && hub.actions.appendComposer) { hub.actions.appendComposer(c.prompt); if (hub.actions.focusComposer) hub.actions.focusComposer(); }
          toast('The prompt is in the message box. Edit it, then send.');
        })));
        sec.appendChild(row);
      }
      p.manifest.panels.forEach((pn) => {
        sec.appendChild(el('h4', 'st-plug-panel', pn.title));
        const f = el('iframe', 'st-frame');
        f.setAttribute('sandbox', ''); // no scripts, no forms, no same-origin: a static page
        f.setAttribute('referrerpolicy', 'no-referrer');
        f.setAttribute('title', `${p.manifest.name}: ${pn.title}`);
        f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${CSP}">` + ((p.html && p.html[pn.id]) || '');
        sec.appendChild(f);
      });
      tab.appendChild(sec);
    });
  }
  if (typeof hub.registerPanelTab === 'function') hub.registerPanelTab('plugins', 'Plugins', (host) => { renderTab(host); }, () => {});
  hub.studio = Object.assign(hub.studio || {}, { state: S });
}());
