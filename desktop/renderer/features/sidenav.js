/* Jade Desktop: a calm left sidebar. The page links are grouped: a few pinned pages stay in view, every other page is one click away
   in the "More" menu, where each page can be pinned or unpinned. The pinned list is kept in localStorage (page names only, checked
   against the links that exist). The 15+ links stay in the DOM, so aria-current, the collapsed rail and the command palette keep working.
   The two creation buttons (New chat, New workspace) sit in one row. Nodes are built with textContent only. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined') lib.mount(document, root);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const KEY = 'jade.nav.pinned';
  const DEFAULT_PINS = ['chat', 'code', 'board', 'workspaces', 'connections', 'recall'];
  const FIXED = ['chat'];       // Chat can never be unpinned
  const ALWAYS = ['settings'];  // Settings has its own place and is never in the pin list

  /** The pinned pages to show: stored names that exist, Chat first, defaults when nothing valid is stored. */
  function resolvePins(stored, known) {
    const ok = (Array.isArray(stored) ? stored : []).filter((p, i, a) => typeof p === 'string' && known.includes(p) && !ALWAYS.includes(p) && a.indexOf(p) === i);
    const base = ok.length ? ok : DEFAULT_PINS.filter((p) => known.includes(p));
    return FIXED.filter((p) => known.includes(p) && !base.includes(p)).concat(base);
  }
  /** Pin or unpin one page. Chat stays; unknown names are ignored. */
  function togglePin(pins, page, known) {
    if (!known.includes(page) || FIXED.includes(page) || ALWAYS.includes(page)) return pins.slice();
    return pins.includes(page) ? pins.filter((p) => p !== page) : pins.concat(page);
  }

  const lib = { KEY, DEFAULT_PINS, resolvePins, togglePin };

  lib.mount = function mount(doc, win) {
    const nav = doc.querySelector('.side-nav');
    const side = doc.querySelector('.side');
    if (!nav || !side) return;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    const links = () => Array.from(nav.querySelectorAll('.side-link[data-page]'));
    const known = () => links().map((b) => b.dataset.page);
    const nameOf = (b) => b.getAttribute('aria-label') || b.title || b.dataset.page;
    const read = () => { try { return JSON.parse(win.localStorage.getItem(KEY)); } catch (e) { return null; } };
    const write = (pins) => { try { win.localStorage.setItem(KEY, JSON.stringify(pins)); } catch (e) { /* storage off */ } };
    let pins = resolvePins(read(), known());

    // New chat and New workspace share one row (workspaces.js adds its button right after New chat).
    const nc = doc.getElementById('new-chat');
    const ws = side.querySelector('.ws-new');
    if (nc && ws && nc.parentNode === ws.parentNode) {
      const row = el('div', 'side-actions');
      nc.before(row); row.appendChild(nc); row.appendChild(ws);
    }

    const more = el('button', 'side-link side-more', '');
    more.type = 'button'; more.id = 'side-more';
    more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false');
    more.title = 'All pages, and pin the ones you use most'; more.setAttribute('aria-label', 'More pages');
    const dots = el('span', 'nav-ico', ''); dots.setAttribute('aria-hidden', 'true');
    dots.appendChild(el('span', 'more-dots', '\u22ef'));
    more.appendChild(dots); more.appendChild(el('span', 'nav-label', 'More'));
    const settings = nav.querySelector('.side-link[data-page="settings"]');
    if (settings) nav.insertBefore(more, settings); else nav.appendChild(more);

    function apply() {
      links().forEach((b) => b.classList.toggle('nav-hidden', !pins.includes(b.dataset.page) && !ALWAYS.includes(b.dataset.page)));
      nav.dataset.pinned = String(pins.length);
    }

    // -- the menu ----------------------------------------------------------------------------------------------------
    let menu = null;
    function close(refocus) {
      if (!menu) return;
      menu.remove(); menu = null; more.setAttribute('aria-expanded', 'false');
      doc.removeEventListener('mousedown', outside, true);
      if (refocus) more.focus();
    }
    function outside(e) { if (menu && !menu.contains(e.target) && e.target !== more && !more.contains(e.target)) close(false); }
    function open() {
      if (menu) { close(true); return; }
      menu = el('div', 'sx-menu sn-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'All pages');
      links().filter((b) => b.dataset.page !== 'settings').forEach((b) => {
        const page = b.dataset.page; const name = b.querySelector('.nav-label') ? b.querySelector('.nav-label').textContent : nameOf(b);
        const row = el('div', 'sn-row');
        const go = el('button', 'sx-item sn-go', ''); go.type = 'button'; go.setAttribute('role', 'menuitem');
        const ico = b.querySelector('.nav-svg'); if (ico) { const c = ico.cloneNode(true); c.classList.add('sn-ico'); go.appendChild(c); }
        go.appendChild(el('span', 'sn-name', name));
        go.addEventListener('click', () => { close(false); b.click(); });
        const pinned = pins.includes(page); const fixed = FIXED.includes(page);
        const pin = el('button', 'sn-pin' + (pinned ? ' on' : ''), pinned ? 'Pinned' : 'Pin'); pin.type = 'button';
        pin.setAttribute('aria-pressed', String(pinned)); pin.disabled = fixed;
        pin.setAttribute('aria-label', (pinned ? 'Unpin ' : 'Pin ') + name + (pinned ? ' from' : ' to') + ' the sidebar');
        pin.addEventListener('click', () => {
          pins = togglePin(pins, page, known()); write(pins); apply();
          const now = pins.includes(page); pin.textContent = now ? 'Pinned' : 'Pin'; pin.classList.toggle('on', now); pin.setAttribute('aria-pressed', String(now));
          pin.setAttribute('aria-label', (now ? 'Unpin ' : 'Pin ') + name + (now ? ' from' : ' to') + ' the sidebar');
        });
        row.appendChild(go); row.appendChild(pin); menu.appendChild(row);
      });
      doc.body.appendChild(menu);
      const r = more.getBoundingClientRect(); const mh = menu.offsetHeight; const mw = menu.offsetWidth;
      menu.style.left = Math.max(8, Math.min(r.left, win.innerWidth - mw - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(r.top - mh - 8, win.innerHeight - mh - 8)) + 'px';
      more.setAttribute('aria-expanded', 'true');
      doc.addEventListener('mousedown', outside, true);
      const first = menu.querySelector('.sn-go'); if (first) first.focus();
    }
    more.addEventListener('click', open);
    doc.addEventListener('keydown', (e) => {
      if (!menu) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(menu.querySelectorAll('.sn-go')); const i = items.indexOf(doc.activeElement);
        if (i < 0 && doc.activeElement && doc.activeElement.classList.contains('sn-pin')) { const rows = Array.from(menu.querySelectorAll('.sn-row')); const k = rows.indexOf(doc.activeElement.parentNode); items[Math.max(0, Math.min(items.length - 1, k + (e.key === 'ArrowDown' ? 1 : -1)))].focus(); e.preventDefault(); return; }
        e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    }, true);
    // With the side panel open on a window under 1500 px the chat column gets too narrow, so the sidebar folds to its icon rail
    // by itself and comes back when the panel closes (a manual toggle in between is respected: we only act when "crowded" changes).
    const app = doc.getElementById('app');
    const CROWDED_BELOW = 1500;
    let crowded = false;
    function fit() {
      const now = !!app && app.classList.contains('has-panel') && win.innerWidth < CROWDED_BELOW;
      if (now === crowded) return;
      crowded = now;
      app.classList.toggle('side-collapsed', now);
      const b = doc.querySelector('.sx-side-btn'); if (b) b.setAttribute('aria-expanded', String(!now));
    }
    if (app) {
      new MutationObserver(fit).observe(app, { attributes: true, attributeFilter: ['class'] });
      win.addEventListener('resize', fit);
    }
    apply();
    win.jadeApp = win.jadeApp || {};
    win.jadeApp.sidenav = { pins: () => pins.slice(), open, close, more };
  };

  return lib;
}));
