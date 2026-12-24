'use strict';
// Evidence only (--capture-dir and --tour): the Search page on fixed sample data (no engine request), then the summary.
// [start, end] ranges of the words inside the snippet, as the engine sends them
const marked = (hits, words) => hits.map((h) => ({ ...h, marks: [...h.snippet.matchAll(new RegExp(words.join('|'), 'gi'))].map((m) => [m.index, m.index + m[0].length]) }));
const sample = () => ({
  query: 'coupon rounding', sessions: 42, summary: 'You fixed the coupon total in cart.py on 2026-12-10: it rounded to one decimal, now two decimals with a test.\n'
    + 'On 2026-12-11 the shipping line was added to the summary and the coupon code was left alone.\n'
    + 'Still open: the rounding rule for discounts above 50% was never written down (2026-12-10).',
  hits: marked([
    { session_id: '20261210-100000', title: 'Fix coupon rounding in the cart', project: 'web-store', date: '2026-12-10', time: '2026-12-10T10:00:00', backend: 'claude', role: 'assistant', index: 4,
      snippet: '\u2026Rounded the coupon total to two decimals in cart.py and added a test for the rounding of 10% discounts\u2026', marks: [], score: 3.1, matches: 4 },
    { session_id: '20261211-090000', title: 'Show the shipping line in the summary', project: 'web-store', date: '2026-12-11', time: '2026-12-11T09:00:00', backend: 'codex', role: 'user', index: 0,
      snippet: 'Add the shipping line to the order summary. Do not touch the coupon rounding we fixed yesterday.', marks: [], score: 2.4, matches: 2 },
    { session_id: '20261203-150000', title: 'Discount rules review', project: 'billing', date: '2026-12-03', time: '2026-12-03T15:00:00', backend: 'api', role: 'assistant', index: 8,
      snippet: '\u2026which coupon types exist and how each one affects rounding when the discount is above 50%\u2026', marks: [], score: 1.7, matches: 1 },
    { session_id: '20261125-101500', title: 'Invoice totals', project: 'billing', date: '2026-11-25', time: '2026-11-25T10:15:00', backend: 'kiro', role: 'title', index: -1,
      snippet: 'Invoice totals: rounding and coupon lines', marks: [], score: 1.2, matches: 1 },
  ], ['coupon', 'rounding']),
});

async function tourRecall({ js, until, shot }) {
  const fail = (m) => console.error('[tour] failed recall:', m);
  try {
    await js(`window.jadeApp.recall.demo(${JSON.stringify(sample())})`);
    await js("window.jadeApp.openPage('recall')");
    if (!(await until("document.querySelectorAll('.rcl-hit').length === 4 && document.querySelectorAll('.rcl-mark').length > 4", 5000))) fail('the hits did not draw');
    await shot('recall-search');
    await js("Array.from(document.querySelectorAll('.rcl-bar .btn')).find((b) => b.textContent === 'Summarize these').click()");
    if (!(await until("document.querySelector('.rcl-sum') && !document.querySelector('.rcl-sum').hidden && document.querySelector('.rcl-sum-text').textContent.includes('coupon total')", 5000))) fail('the summary did not show');
    await shot('recall-summary');
  } catch (e) { fail(e && e.message); } finally {
    await js("window.jadeApp.recall.demo(null)").catch(() => {});
    await js("window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourRecall, sample };