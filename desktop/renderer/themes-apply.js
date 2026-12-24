/* Jade Desktop: puts a theme state (from the main process) on the page: one CSS variable per token on <html>, the light/dark mode
   for native controls, and a 'jade-theme' event for the parts that paint on their own (halftone art, the Monaco frame).
   Shared by the main window and the quick-entry window. Only CSSOM calls (setProperty); no markup, no inline style attributes. */
(function () {
  'use strict';
  const core = window.jadeThemesCore;
  if (!core) return;
  let last = null;

  /** The theme shown by a state ({ themes, effective, accent, fonts }). */
  const themeOf = (st) => (st && Array.isArray(st.themes) ? st.themes.find((t) => t.id === st.effective) || st.themes[0] : null);

  /** Sets every token of the state's theme on <html>. Returns { id, mode, colors } (colors = token -> value, accent override included). */
  function apply(st) {
    const t = themeOf(st);
    if (!t) return null;
    const vars = core.themeVars(t, { accent: st.accent, fonts: st.fonts });
    const style = document.documentElement.style;
    for (const [k, v] of Object.entries(vars)) { if (v === null) style.removeProperty(k); else style.setProperty(k, v); }
    const mode = t.mode === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.themeMode = mode;
    document.documentElement.dataset.theme = t.id;
    style.setProperty('color-scheme', mode);
    const colors = {};
    for (const k of core.COLOR_TOKENS) colors[k] = vars['--' + k];
    last = { id: t.id, mode, colors };
    window.dispatchEvent(new CustomEvent('jade-theme', { detail: last }));
    return last;
  }

  window.jadeThemeApply = { apply, themeOf, current: () => last };
}());
