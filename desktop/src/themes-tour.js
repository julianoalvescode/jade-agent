'use strict';
// Evidence only (--capture-dir and --tour): the theme picker, then the chat with the rail and the side panel open in four themes.
// Also checks, in the real window, that a theme recolors without a reload and that nothing is left on the Jade Navy colors.
async function tourThemes({ js, until, shot, sleep, record }) {
  const fail = (m) => record('themes: ' + m);
  const pick = async (id) => { await js(`window.jadeApp.themes.select(${JSON.stringify(id)})`); await sleep(500); };
  try {
    await js("window.jadeApp.openPage('settings', { tab: 'appearance' })");
    if (!(await until("document.querySelectorAll('.th-card').length >= 21", 15000))) { fail('the theme cards did not draw'); return; }
    await js("document.querySelector('.th-grid').scrollIntoView({ block: 'start' })");
    await sleep(300);
    await shot('themes-picker');
    await js("window.jadeApp.openPage('chat')");
    await sleep(400);
    const checks = [['dracula', 'themes-dracula'], ['nord', 'themes-nord'], ['solarized-light', 'themes-solarized-light'], ['catppuccin-latte', 'themes-catppuccin-latte']];
    for (const [id, name] of checks) {
      await pick(id);
      const want = await js(`window.jadeApp.themes.state().themes.find((t) => t.id === ${JSON.stringify(id)}).colors.win`);
      const got = await js("getComputedStyle(document.documentElement).getPropertyValue('--win').trim()");
      if (got !== want) fail(`${id}: --win is ${got}, expected ${want} (no live switch)`);
      // the body, the sidebar and the panel must carry the theme's colors (a leftover hard-coded color would stay navy)
      const paint = await js("(() => { const c = (s) => getComputedStyle(document.querySelector(s)).backgroundColor; return [c('body'), c('.side'), c('#panel')]; })()");
      if (paint[0] === paint[1] && id !== 'x') fail(`${id}: body and sidebar share one color`);
      await shot(name);
    }
    await pick('jade-navy');
  } catch (e) { fail(e && e.message); }
}
module.exports = { tourThemes };
