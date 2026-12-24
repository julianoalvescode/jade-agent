/* Jade Desktop: drag files to the agent. Drop files from the explorer (the Files tab), from the operating system or images onto the
   chat or the message box: each becomes an attachment. Images show a small thumbnail (through the existing imageData call). A file
   inside the project folder is attached by its path. A file outside it is copied into <project>/.jade/attachments, but only after you
   confirm, so the agent can read it. The main process checks every path (src/lib/dropfiles.js); this file collects the paths. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const EXPLORER_TYPE = 'application/x-jade-path';
  const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

  /** Absolute path of a project-relative path from the explorer, or null when it is absolute or climbs out of the folder. */
  function explorerPath(root, rel) {
    if (typeof root !== 'string' || !root || typeof rel !== 'string' || !rel || rel.length > 1024 || /[\u0000-\u001f]/.test(rel)) return null;
    if (/^([\\/]|[A-Za-z]:)/.test(rel) || rel.split(/[\\/]/).includes('..')) return null;
    const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
    return root.replace(/[\\/]+$/, '') + sep + rel.split(/[\\/]/).filter(Boolean).join(sep);
  }
  /** True when a drag carries files or an explorer path (so the drop zone lights up and the drop is accepted). */
  const isFileDrag = (types) => Array.from(types || []).some((t) => t === 'Files' || t === EXPLORER_TYPE);

  /** The paths in a drop: OS files (through `pathOf`, the preload's real-path lookup) plus an explorer path. Duplicates removed. */
  function collect(dt, root, pathOf) {
    const out = [];
    const add = (p) => { if (p && !out.includes(p)) out.push(p); };
    Array.from((dt && dt.files) || []).forEach((f) => add(pathOf ? pathOf(f) : ''));
    const rel = dt && typeof dt.getData === 'function' ? dt.getData(EXPLORER_TYPE) : '';
    if (rel) add(explorerPath(root, rel));
    return out;
  }
  /** One sentence for the user about the files that will be copied. */
  function copyText(outside) {
    const names = outside.map((i) => i.name);
    const shown = names.slice(0, 4).join(', ') + (names.length > 4 ? ` and ${names.length - 4} more` : '');
    return `${shown} ${names.length === 1 ? 'is' : 'are'} outside the project folder. Jade can only read files inside it, so ${names.length === 1 ? 'a copy goes' : 'copies go'} into .jade/attachments in the project.`;
  }
  /** Rejected files as one line for a toast. */
  const rejectText = (rej) => (rej || []).slice(0, 3).map((r) => (r.path ? r.path.split(/[\\/]/).pop() + ': ' : '') + r.reason).join(' \u00b7 ');

  const lib = { explorerPath, isFileDrag, collect, copyText, rejectText, EXPLORER_TYPE, IMAGE };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const main = doc.getElementById('main');
    const box = doc.getElementById('attachments');
    if (!main) return;
    const toast = (t) => { if (hub.toast) hub.toast(t); };
    async function call(name, p) {
      const r = await api[name](p);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const attach = (p) => { if (hub.actions && hub.actions.attachPath) hub.actions.attachPath(p); };

    /** Attach dropped paths. `confirmCopy(outside)` resolves true to copy them into the project. Returns the attached paths. */
    async function handle(paths) {
      const st = hub.getState ? hub.getState() : {};
      if (!st.root) { toast('Choose a project folder first.'); return []; }
      if (!paths.length) { toast('Nothing to attach: the dropped items are not files on this computer.'); return []; }
      const prep = await call('dropPrepare', { root: st.root, paths });
      const inside = prep.items.filter((i) => i.inside);
      const outside = prep.items.filter((i) => !i.inside);
      const done = [];
      inside.forEach((i) => { attach(i.path); done.push(i.path); });
      if (outside.length) {
        const ask = hub.workspaces && hub.workspaces.ask;
        const ok = ask ? await ask({ title: 'Copy into the project?', lead: copyText(outside), ok: 'Copy and attach', fields: [], notes: [{ text: outside.map((i) => i.path).join('\n') }] }) : null;
        if (ok) {
          const r = await call('dropCopy', { root: st.root, paths: outside.map((i) => i.path), confirm: true });
          Object.keys(r.copies).forEach((k) => { attach(r.copies[k]); done.push(r.copies[k]); });
          prep.rejected = prep.rejected.concat(r.rejected || []);
        }
      }
      if (prep.rejected.length) toast(rejectText(prep.rejected));
      else if (done.length) toast(`${done.length} file${done.length === 1 ? '' : 's'} attached.`);
      return done;
    }

    let depth = 0;
    const light = (on) => main.classList.toggle('ws-dropping', on);
    main.addEventListener('dragenter', (e) => { if (isFileDrag(e.dataTransfer && e.dataTransfer.types)) { depth += 1; light(true); } });
    main.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) light(false); });
    main.addEventListener('dragover', (e) => { if (isFileDrag(e.dataTransfer && e.dataTransfer.types)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    main.addEventListener('drop', (e) => {
      depth = 0; light(false);
      if (!isFileDrag(e.dataTransfer && e.dataTransfer.types)) return;
      e.preventDefault();
      const st = hub.getState ? hub.getState() : {};
      handle(collect(e.dataTransfer, st.root, (f) => (api.pathForFile ? api.pathForFile(f) : ''))).catch((err) => toast(err.message));
    });
    // a file dropped anywhere else must never open in the window
    ['dragover', 'drop'].forEach((t) => win.addEventListener(t, (e) => { if (isFileDrag(e.dataTransfer && e.dataTransfer.types)) e.preventDefault(); }));

    // explorer rows (Files tab) are the drag source: panel.js marks them with data-path
    doc.addEventListener('dragstart', (e) => {
      const row = e.target && e.target.closest ? e.target.closest('[data-path][draggable="true"]') : null;
      if (!row || !e.dataTransfer || !row.closest('.panel')) return;
      e.dataTransfer.setData(EXPLORER_TYPE, row.dataset.path);
      e.dataTransfer.setData('text/plain', row.dataset.path);
      e.dataTransfer.effectAllowed = 'copy';
    });

    // thumbnails for image attachments, through the existing imageData call (only files picked or dropped in this session answer)
    const thumbs = {};
    function decorate() {
      if (!box) return;
      box.querySelectorAll('.att').forEach((a) => {
        if (a.dataset.thumb) return;
        const p = a.firstChild && a.firstChild.nodeType === 3 ? a.firstChild.textContent : '';
        a.dataset.thumb = '1';
        if (!IMAGE.test(p)) return;
        const put = (url) => { if (!a.isConnected) return; const img = doc.createElement('img'); img.className = 'att-thumb'; img.alt = ''; img.src = url; a.classList.add('has-thumb'); a.prepend(img); };
        if (thumbs[p]) { put(thumbs[p]); return; }
        api.imageData({ path: p }).then((r) => { if (r && r.ok) { thumbs[p] = r.value; put(r.value); } }).catch(() => {});
      });
    }
    if (box && win.MutationObserver) new win.MutationObserver(decorate).observe(box, { childList: true });

    hub.drop = { handle, collect: (dt, root) => collect(dt, root, (f) => (api.pathForFile ? api.pathForFile(f) : '')) };
  };

  return lib;
}));
