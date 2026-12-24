'use strict';
// Evidence only (--capture-dir and --tour): the model chip menu and Settings > Models on fixed sample data
// (no engine request, no network, no key). The renderer is fed through window.jadeApp.models.demo.
const sample = {
  providers: [
    { id: 'anthropic', label: 'Anthropic', key_set: true, key_source: 'env:ANTHROPIC_API_KEY', needs_key: true, models: [{ id: 'claude-sonnet-4-5' }, { id: 'claude-opus-4-5' }, { id: 'claude-haiku-4-5' }] },
    { id: 'openai', label: 'OpenAI', key_set: false, needs_key: true, models: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] },
    { id: 'openrouter', label: 'OpenRouter', key_set: true, needs_key: true, models: [{ id: 'anthropic/claude-sonnet-4.5', price: [3, 15] }, { id: 'deepseek/deepseek-chat', price: [0.27, 1.1] }, { id: 'google/gemini-2.5-flash', price: [0.3, 2.5] }, { id: 'openai/gpt-4o-mini', price: [0.15, 0.6] }] },
    { id: 'gemini', label: 'Google Gemini', key_set: true, needs_key: true, models: [{ id: 'gemini-2.5-pro' }, { id: 'gemini-2.5-flash' }] },
    { id: 'ollama', label: 'Ollama (local)', local: true, running: true, key_set: false, needs_key: false, models: [{ id: 'llama3.2:3b' }, { id: 'qwen2.5-coder:7b' }] },
    { id: 'custom', label: 'Custom endpoint', key_set: false, needs_key: false, base_url: '', models: [] },
  ],
  test: { ok: true, ms: 120, model: 'qwen2.5-coder:7b', text: 'OK' },
};

async function tourModels({ js, until, shot, sleep }) {
  const fail = (m) => console.error('[tour] failed models:', m);
  try {
    // fixed saved settings: three routes, so the Subagents screen has content (no key is stored)
    await js(`(async () => {
      await window.jade.modelsRoutes({ subagents: { provider: 'openrouter', model: 'deepseek/deepseek-chat', maxParallel: 3, maxCost: 0.5 },
        compare: { provider: 'gemini', model: 'gemini-2.5-flash', maxParallel: 2 }, helper: { provider: 'ollama', model: 'llama3.2:3b' } });
      await window.jade.modelsPick({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5' });
      await window.jade.modelsPick({ provider: 'ollama', model: 'qwen2.5-coder:7b' });
    })()`);
    await js(`window.jadeApp.models.demo(${JSON.stringify(sample)})`);
    await js("document.getElementById('model-meta').click()");
    if (!(await until("document.querySelectorAll('.mdl-menu .mdl-item').length >= 8", 8000))) fail('the menu did not list models');
    await js("(() => { const t = [...document.querySelectorAll('.mdl-menu .btn')].find((b) => b.textContent === 'Test'); t.click(); })()");
    await until("document.querySelector('.mdl-menu .mdl-msg.ok')", 5000);
    await shot('models-picker');
    await js("window.jadeApp.models.closeMenu(false)");
    await js("window.jadeApp.openPage('settings', { tab: 'models' })");
    if (!(await until("document.querySelectorAll('.mdl-route').length === 3", 8000))) fail('the routes did not draw');
    await js("Array.from(document.querySelectorAll('.mdl-h')).find((h) => h.textContent === 'Subagents').scrollIntoView()");
    await sleep(300);
    await shot('models-subagents');
  } catch (e) { fail(e && e.message); } finally {
    await js("window.jadeApp.models.demo(null); window.jadeApp.models.closeMenu(false); window.jadeApp.closePage()").catch(() => {});
    await js("window.jade.modelsRoutes({})").catch(() => {});
  }
}

module.exports = { tourModels };
