'use strict';
// Pure rules of the saved theme choice (no electron, no disk): which theme is shown, the light/dark pair for "Follow system",
// the accent override and the font overrides. Everything that comes from the page is validated here, so a bad value never reaches settings.json.
const core = require('../../renderer/themes-core');

const DEFAULT_FOLLOW = { on: false, light: 'jade-light', dark: 'jade-navy' };
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_CUSTOM_THEMES = 20;

class ThemeError extends Error {}
const bad = (m) => { throw new ThemeError(m); };
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/** The theme id after renames (high-contrast -> high-contrast-dark); the same id when it was never renamed. */
const canon = (id) => core.resolveId(String(id || ''));

/** All themes the user can pick: the built-ins, then the imported ones (each re-validated, a broken one is dropped). */
function listThemes(stored) {
  const custom = (Array.isArray(stored) ? stored : []).filter((x) => isObj(x) && typeof x.id === 'string' && x.id.startsWith('custom-'))
    .map((x) => { const { id, ...file } = x; const v = core.validateTheme(file); return v.ok ? { ...v.theme, id } : null; }).filter(Boolean);
  return [...core.BUILTIN_THEMES, ...custom];
}

/** { on, light, dark } with ids that exist; the defaults for anything missing. */
function normFollow(raw, themes) {
  const has = (id, mode) => { const t = themes.find((x) => x.id === canon(id)); return t && t.mode === mode ? t.id : null; };
  const f = isObj(raw) ? raw : {};
  return { on: f.on === true, light: has(f.light, 'light') || DEFAULT_FOLLOW.light, dark: has(f.dark, 'dark') || DEFAULT_FOLLOW.dark };
}

/** The state the page needs: every theme, the saved one, the one shown now, the follow pair, the accent and the fonts. */
function resolveState(settings, systemDark) {
  const s = isObj(settings) ? settings : {};
  const themes = listThemes(s.studioThemes);
  const saved = themes.find((t) => t.id === canon(s.studioTheme)) ? canon(s.studioTheme) : 'jade-navy';
  const follow = normFollow(s.studioFollow, themes);
  const effective = follow.on ? (systemDark ? follow.dark : follow.light) : saved;
  const accent = typeof s.studioAccent === 'string' && ACCENT_RE.test(s.studioAccent) ? s.studioAccent.toLowerCase() : null;
  const fonts = {};
  if (isObj(s.studioFonts)) for (const k of ['body', 'mono']) { const f = core.fontStack(s.studioFonts[k]); if (f) fonts[k] = f; }
  const mode = (themes.find((t) => t.id === effective) || themes[0]).mode;
  return { themes, current: saved, effective, follow, accent, fonts, mode };
}

function checkId(id, themes) { if (typeof id !== 'string' || !themes.some((t) => t.id === canon(id))) bad('unknown theme'); return canon(id); }

/** The settings change for "pick this theme". While following the system, the pick fills the slot of its own mode. */
function selectPatch(settings, id) {
  const themes = listThemes(settings.studioThemes);
  const cid = checkId(id, themes);
  const follow = normFollow(settings.studioFollow, themes);
  if (follow.on) { const t = themes.find((x) => x.id === cid); return { studioFollow: { ...follow, [t.mode]: cid } }; }
  return { studioTheme: cid };
}

/** The settings change for the follow-system switch and its light/dark pair. */
function followPatch(settings, p) {
  if (!isObj(p)) bad('invalid request');
  const themes = listThemes(settings.studioThemes);
  const cur = normFollow(settings.studioFollow, themes);
  const next = { ...cur };
  if (p.on !== undefined) { if (typeof p.on !== 'boolean') bad('on must be true or false'); next.on = p.on; }
  for (const mode of ['light', 'dark']) {
    if (p[mode] === undefined) continue;
    const id = checkId(p[mode], themes);
    if (themes.find((t) => t.id === id).mode !== mode) bad(`the ${mode} slot needs a ${mode} theme`);
    next[mode] = id;
  }
  return { studioFollow: next };
}

/** null clears the override; else a #rrggbb color. */
function accentPatch(p) {
  if (!isObj(p)) bad('invalid request');
  if (p.color === null || p.color === '') return { studioAccent: null };
  if (typeof p.color !== 'string' || !ACCENT_RE.test(p.color.trim())) bad('The accent must look like #1f1fff.');
  return { studioAccent: p.color.trim().toLowerCase() };
}

/** { body, mono }: a list of installed font names (never a URL); an empty string clears one slot. */
function fontsPatch(settings, p) {
  if (!isObj(p)) bad('invalid request');
  const next = isObj(settings.studioFonts) ? { ...settings.studioFonts } : {};
  for (const k of Object.keys(p)) {
    if (k !== 'body' && k !== 'mono') bad(`unknown font slot "${String(k).slice(0, 20)}"`);
    if (p[k] === '' || p[k] === null) { delete next[k]; continue; }
    const f = core.fontStack(p[k]);
    if (!f) bad(`Font "${k}" must be a list of installed font names (letters, digits, spaces), no URLs.`);
    next[k] = f;
  }
  return { studioFonts: next };
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'theme';

/** Adds an imported theme (already validated) to the list with a free id. Returns { id, studioThemes }. */
function addCustom(settings, theme) {
  const list = (Array.isArray(settings.studioThemes) ? settings.studioThemes : []).filter((x) => isObj(x) && typeof x.id === 'string');
  if (list.length >= MAX_CUSTOM_THEMES) bad(`You can keep ${MAX_CUSTOM_THEMES} imported themes. Delete one first.`);
  const used = new Set([...core.BUILTIN_THEMES, ...list].map((t) => t.id));
  let id = 'custom-' + slug(theme.name);
  for (let i = 2; used.has(id); i += 1) id = `custom-${slug(theme.name)}-${i}`;
  return { id, studioThemes: [...list, { id, ...theme }] };
}

/** The settings change for deleting an imported theme; a slot that used it goes back to the default of its mode. */
function deletePatch(settings, id) {
  if (typeof id !== 'string' || !id.startsWith('custom-')) bad('only imported themes can be deleted');
  const list = (Array.isArray(settings.studioThemes) ? settings.studioThemes : []).filter((t) => t.id !== id);
  const patch = { studioThemes: list };
  if (settings.studioTheme === id) patch.studioTheme = 'jade-navy';
  if (isObj(settings.studioFollow)) {
    const f = { ...settings.studioFollow };
    if (f.light === id) f.light = DEFAULT_FOLLOW.light;
    if (f.dark === id) f.dark = DEFAULT_FOLLOW.dark;
    patch.studioFollow = f;
  }
  return patch;
}

module.exports = { ThemeError, canon, listThemes, normFollow, resolveState, selectPatch, followPatch, accentPatch, fontsPatch, addCustom, deletePatch, MAX_CUSTOM_THEMES, DEFAULT_FOLLOW };
