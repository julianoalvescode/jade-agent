/* Jade Desktop: the Monaco frame. Runs inside editor/host.html (served over jade-editor://) and talks only to the page that embeds
   it, through postMessage. It has no access to window.jade, the disk or the network: the page reads and saves files.
   Page -> frame: open, show, close, retarget, value, saved, reload, reveal, diff, diffEnd, diffNav, diffRevert, settings, run, focus.
   Frame -> page: ready, dirty, cursor, save, ask, cmd, key, value, toast, diffInfo, error. */
(function () {
  'use strict';
  const parentWin = window.parent;
  if (!parentWin || parentWin === window) return;
  const post = (m) => parentWin.postMessage(m, '*');
  const Core = window.JadeEditorCore;
  const W = window.JADE_MONACO_WORKERS || {};
  const $ = (id) => document.getElementById(id);
  const MAX_ASK = 20000;
  const FORWARD_KEYS = new Set(['k', 'b', '/', ',', 'j', 'n']); // Ctrl/Cmd shortcuts that belong to the app, not to the editor

  const LABEL_WORKER = { json: 'json', css: 'css', scss: 'css', less: 'css', html: 'html', handlebars: 'html', razor: 'html', typescript: 'ts', javascript: 'ts' };
  self.MonacoEnvironment = {
    getWorker(_id, label) {
      const file = W[LABEL_WORKER[label] || 'editor'];
      return new Worker(new URL('../' + file, location.href).href);
    },
  };

  const models = new Map(); // path -> { model, saved }
  let monaco = null;
  let editor = null;
  let diff = null;
  let diffOriginal = null;
  let current = null;
  let mode = 'edit';
  let opts = { fontSize: 13, wordWrap: 'off', tabSize: 2, minimap: true };
  const pending = [];
  const viewStates = new Map();

  const FONT = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  // The theme comes from the page (features/themes.js builds it from the active Jade theme: core.monacoTheme). This frame has no colors of
  // its own: until the first 'theme' message it shows Monaco's plain dark theme. Only #hex colors are accepted, only known CSS variables are set.
  const HEX = /^#[0-9a-fA-F]{3,8}$/;
  const FRAME_VARS = ['win', 'text', 'muted'];
  function defineTheme(data, vars) {
    if (data && typeof data === 'object') {
      const colors = {};
      for (const [k, v] of Object.entries(data.colors || {})) if (typeof v === 'string' && HEX.test(v)) colors[k] = v;
      const rules = (Array.isArray(data.rules) ? data.rules : []).filter((r) => r && typeof r.token === 'string' && (r.foreground === undefined || /^[0-9a-fA-F]{6}$/.test(r.foreground)))
        .map((r) => ({ token: r.token, foreground: r.foreground, ...(r.fontStyle === 'italic' ? { fontStyle: 'italic' } : {}) }));
      monaco.editor.defineTheme('jade-dark', { base: data.base === 'vs' ? 'vs' : 'vs-dark', inherit: true, rules, colors });
    } else monaco.editor.defineTheme('jade-dark', { base: 'vs-dark', inherit: true, rules: [], colors: {} });
    monaco.editor.setTheme('jade-dark');
    const root = document.documentElement.style;
    for (const k of FRAME_VARS) if (vars && typeof vars[k] === 'string' && HEX.test(vars[k])) root.setProperty('--' + k, vars[k]);
  }

  const common = () => ({
    theme: 'jade-dark', fontFamily: FONT, fontSize: opts.fontSize, fontLigatures: false, wordWrap: opts.wordWrap, tabSize: opts.tabSize,
    minimap: { enabled: opts.minimap }, automaticLayout: true, scrollBeyondLastLine: false, bracketPairColorization: { enabled: true },
    guides: { bracketPairs: true, indentation: true }, folding: true, matchBrackets: 'always', renderWhitespace: 'selection', smoothScrolling: true,
    cursorBlinking: 'smooth', padding: { top: 8, bottom: 8 }, fixedOverflowWidgets: true, 'semanticHighlighting.enabled': true, mouseWheelZoom: false,
  });

  function configureTypescript() {
    const ts = monaco.typescript || (monaco.languages && monaco.languages.typescript);
    if (!ts) return;
    const o = {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.NodeJs, allowNonTsExtensions: true, allowJs: true,
      jsx: ts.JsxEmit.Preserve, esModuleInterop: true, noEmit: true, allowSyntheticDefaultImports: true,
    };
    for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
      d.setCompilerOptions(o);
      d.setEagerModelSync(true);
      // Only the opened files are known to the editor, so "cannot find module" would be noise on every import.
      d.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: [2307, 2792, 7016, 2688, 1259] });
    }
  }

  const uriOf = (p) => monaco.Uri.from({ scheme: 'file', path: '/' + p });
  const dirtyOf = (e) => e.model.getAlternativeVersionId() !== e.saved;

  function track(path, e) {
    let timer = null;
    e.model.onDidChangeContent(() => {
      post({ t: 'dirty', path, dirty: dirtyOf(e) });
      if (!/\.sql$/i.test(path)) return;
      clearTimeout(timer); // the SQL editor keeps its text when the page is redrawn
      timer = setTimeout(() => post({ t: 'text', path, value: e.model.getValue() }), 250);
    });
  }

  function openModel(m) {
    let e = models.get(m.path);
    if (!e) {
      const uri = uriOf(m.path);
      const old = monaco.editor.getModel(uri);
      if (old) old.dispose();
      const model = monaco.editor.createModel(String(m.value || ''), undefined, uri);
      const want = m.eol === 'crlf' ? '\r\n' : '\n';
      if (m.eol && model.getEOL() !== want) model.setEOL(m.eol === 'crlf' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      e = { model, saved: model.getAlternativeVersionId() };
      models.set(m.path, e);
      track(m.path, e);
    }
    return e;
  }

  function setMode(next) {
    mode = next;
    $('empty').hidden = next !== 'empty';
    $('ed').hidden = next !== 'edit';
    $('df').hidden = next !== 'diff';
  }

  function showFile(path) {
    const e = models.get(path);
    if (!e) return;
    if (current && models.has(current) && mode === 'edit') viewStates.set(current, editor.saveViewState());
    leaveDiff();
    current = path;
    setMode('edit');
    editor.setModel(e.model);
    const vs = viewStates.get(path);
    if (vs) editor.restoreViewState(vs);
    editor.layout();
    editor.focus();
    post({ t: 'cursor', path, ...cursorInfo() });
  }

  function cursorInfo() {
    const p = editor.getPosition() || { lineNumber: 1, column: 1 };
    const sel = editor.getSelection();
    const m = editor.getModel();
    return { line: p.lineNumber, col: p.column, selected: sel && m && !sel.isEmpty() ? m.getValueInRange(sel).length : 0, eol: m && m.getEOL() === '\r\n' ? 'CRLF' : 'LF', lang: m ? m.getLanguageId() : '' };
  }

  function closeModel(path) {
    const e = models.get(path);
    if (!e) return;
    if (current === path) { current = null; if (mode !== 'diff') setMode('empty'); }
    e.model.dispose();
    models.delete(path);
    viewStates.delete(path);
  }

  function leaveDiff() {
    if (!diff) return;
    diff.setModel(null);
    if (diffOriginal) { diffOriginal.dispose(); diffOriginal = null; }
  }

  function showDiff(m) {
    const e = models.get(m.path);
    if (!e) return;
    if (current && models.has(current) && mode === 'edit') viewStates.set(current, editor.saveViewState());
    leaveDiff();
    current = m.path;
    diffOriginal = monaco.editor.createModel(String(m.original || ''), e.model.getLanguageId());
    setMode('diff');
    diff.setModel({ original: diffOriginal, modified: e.model });
    diff.layout();
    diff.getModifiedEditor().focus();
    const report = () => post({ t: 'diffInfo', path: m.path, hunks: (diff.getLineChanges() || []).length });
    diff.onDidUpdateDiff(report);
    report();
  }

  function hunkAtCursor() {
    const ed = diff.getModifiedEditor();
    const line = (ed.getPosition() || { lineNumber: 1 }).lineNumber;
    const list = diff.getLineChanges() || [];
    const hit = list.find((c) => (c.modifiedEndLineNumber === 0 ? c.modifiedStartLineNumber + 1 === line || c.modifiedStartLineNumber === line : line >= c.modifiedStartLineNumber && line <= c.modifiedEndLineNumber));
    if (hit) return hit;
    return list.find((c) => c.modifiedStartLineNumber >= line) || list[list.length - 1] || null;
  }

  function revertHunk() {
    if (!diffOriginal) return;
    const change = hunkAtCursor();
    if (!change) { post({ t: 'toast', text: 'No changes to undo.' }); return; }
    const model = models.get(current).model;
    const eol = model.getEOL();
    const lines = Core.revertHunk(model.getValue().split(/\r?\n/), diffOriginal.getValue().split(/\r?\n/), change);
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: lines.join(eol) }], () => null);
    post({ t: 'toast', text: 'Change undone in the editor. Save to keep it.' });
  }

  function askPayload(kind) {
    const m = editor.getModel();
    const sel = editor.getSelection();
    const text = kind === 'selection' && sel && !sel.isEmpty() ? m.getValueInRange(sel).slice(0, MAX_ASK) : '';
    return { t: 'ask', kind, path: current, text, startLine: sel ? sel.startLineNumber : 1, endLine: sel ? sel.endLineNumber : 1 };
  }

  function wire() {
    const KM = monaco.KeyMod;
    const KC = monaco.KeyCode;
    editor = monaco.editor.create($('ed'), { ...common(), model: null });
    diff = monaco.editor.createDiffEditor($('df'), { ...common(), renderSideBySide: true, originalEditable: false, ignoreTrimWhitespace: false, renderIndicators: true, enableSplitViewResizing: true, useInlineViewWhenSpaceIsLimited: false });
    const bind = (ed) => {
      ed.addCommand(KM.CtrlCmd | KC.KeyS, () => post({ t: 'save', path: current }));
      ed.addCommand(KM.CtrlCmd | KC.KeyP, () => post({ t: 'cmd', name: 'quickOpen' }));
      ed.addCommand(KM.CtrlCmd | KM.Shift | KC.KeyH, () => post({ t: 'cmd', name: 'search' }));
      ed.addCommand(KM.CtrlCmd | KC.KeyW, () => post({ t: 'cmd', name: 'closeTab' }));
      // The Database page (features/db.js) embeds this frame for its SQL editor and listens for these two.
      ed.addCommand(KM.CtrlCmd | KC.Enter, () => post({ t: 'sql', name: 'run' }));
      ed.addCommand(KM.CtrlCmd | KM.Shift | KC.Enter, () => post({ t: 'sql', name: 'runAll' }));
      ed.addAction({ id: 'jade.askSelection', label: 'Ask Jade about this selection', contextMenuGroupId: '9_jade', contextMenuOrder: 1, run: () => post(askPayload('selection')) });
      ed.addAction({ id: 'jade.askFile', label: 'Ask Jade to edit this file', contextMenuGroupId: '9_jade', contextMenuOrder: 2, run: () => post(askPayload('file')) });
    };
    bind(editor);
    bind(diff.getModifiedEditor());
    editor.onDidChangeCursorPosition(() => { if (mode === 'edit') post({ t: 'cursor', path: current, ...cursorInfo() }); });
    editor.onDidChangeCursorSelection(() => { if (mode === 'edit') post({ t: 'cursor', path: current, ...cursorInfo() }); });
    window.addEventListener('keydown', (ev) => {
      if (ev.defaultPrevented || !(ev.ctrlKey || ev.metaKey) || !FORWARD_KEYS.has(String(ev.key).toLowerCase())) return;
      ev.preventDefault();
      post({ t: 'key', key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey, altKey: ev.altKey });
    });
  }

  function applySettings(s) {
    opts = { ...opts, ...s };
    const o = { fontSize: opts.fontSize, wordWrap: opts.wordWrap, tabSize: opts.tabSize, minimap: { enabled: opts.minimap } };
    if (editor) { editor.updateOptions(o); diff.updateOptions(o); }
    for (const e of models.values()) e.model.updateOptions({ tabSize: opts.tabSize });
  }

  const RUN = new Set(['editor.action.gotoLine', 'actions.find', 'editor.action.startFindReplace', 'editor.action.formatDocument', 'editor.action.quickCommand', 'editor.action.selectHighlights', 'editor.action.commentLine', 'editor.fold', 'editor.unfold', 'editor.foldAll', 'editor.unfoldAll']);

  function handle(m) {
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'open': { const e = openModel(m); if (m.show !== false) showFile(m.path); if (e) post({ t: 'dirty', path: m.path, dirty: dirtyOf(e) }); break; }
      case 'show': showFile(m.path); break;
      case 'close': closeModel(m.path); break;
      case 'retarget': {
        const e = models.get(m.from);
        if (!e) break;
        const value = e.model.getValue();
        const eol = e.model.getEOL() === '\r\n' ? 'crlf' : 'lf';
        const wasCurrent = current === m.from;
        closeModel(m.from);
        const n = openModel({ path: m.to, value, eol });
        if (m.dirty) n.saved = -1; // the unsaved text moves with the file, so it stays marked as changed
        post({ t: 'dirty', path: m.to, dirty: dirtyOf(n) });
        if (wasCurrent) showFile(m.to);
        break;
      }
      case 'value': { const e = models.get(m.path); post({ t: 'value', rid: m.rid, path: m.path, value: e ? e.model.getValue() : null }); break; }
      case 'saved': { const e = models.get(m.path); if (e) { e.saved = e.model.getAlternativeVersionId(); post({ t: 'dirty', path: m.path, dirty: false }); } break; }
      case 'reload': {
        const e = models.get(m.path);
        if (!e) break;
        e.model.setValue(String(m.value || ''));
        e.saved = e.model.getAlternativeVersionId();
        post({ t: 'dirty', path: m.path, dirty: false });
        break;
      }
      case 'reveal': {
        if (!models.has(m.path)) break;
        showFile(m.path);
        const line = Math.max(1, Math.floor(m.line || 1));
        const col = Math.max(1, Math.floor(m.col || 1));
        const end = m.length > 0 ? col + Math.floor(m.length) : col;
        editor.setSelection(new monaco.Range(line, col, line, end));
        editor.revealLineInCenter(line);
        break;
      }
      case 'diff': showDiff(m); break;
      case 'diffEnd': if (current && models.has(current)) showFile(current); else setMode('empty'); break;
      case 'diffNav': if (mode === 'diff') diff.goToDiff(m.dir === 'prev' ? 'previous' : 'next'); break;
      case 'diffRevert': if (mode === 'diff') revertHunk(); break;
      case 'settings': applySettings(m.settings || {}); break;
      case 'theme': defineTheme(m.monaco, m.vars); break;
      case 'run': {
        if (!RUN.has(m.action)) break;
        const ed = mode === 'diff' ? diff.getModifiedEditor() : editor;
        ed.focus();
        const a = ed.getAction(m.action);
        if (!a) break;
        if (m.action === 'editor.action.formatDocument' && !a.isSupported()) { post({ t: 'toast', text: 'No formatter for this kind of file.' }); break; }
        a.run();
        break;
      }
      case 'selection': { // the SQL editor asks what to run: the selected text, the whole text and where the cursor is
        const e = models.get(m.path);
        if (!e) { post({ t: 'selection', rid: m.rid, path: m.path, all: '', selected: '', offset: 0 }); break; }
        const sel = current === m.path ? editor.getSelection() : null;
        const pos = current === m.path ? editor.getPosition() : null;
        post({ t: 'selection', rid: m.rid, path: m.path, all: e.model.getValue(), selected: sel && !sel.isEmpty() ? e.model.getValueInRange(sel) : '', offset: pos ? e.model.getOffsetAt(pos) : 0 });
        break;
      }
      case 'focus': (mode === 'diff' ? diff.getModifiedEditor() : editor).focus(); break;
      case 'empty': setMode('empty'); current = null; break;
      default: break;
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== parentWin) return;
    if (!monaco) { pending.push(ev.data); return; }
    try { handle(ev.data); } catch (e) { post({ t: 'error', text: String(e && e.message || e) }); }
  });

  require.config({ paths: { vs: '../assets/monaco/vs' } });
  require(['vs/editor/editor.main'], function () {
    monaco = window.monaco || self.monaco;
    defineTheme(null, null);
    configureTypescript();
    wire();
    setMode('empty');
    post({ t: 'ready' });
    while (pending.length) { try { handle(pending.shift()); } catch (e) { post({ t: 'error', text: String(e && e.message || e) }); } }
  }, function (err) { post({ t: 'error', text: 'Monaco did not load: ' + String(err && err.message || err) }); });
}());
