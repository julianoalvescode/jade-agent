/* Jade Desktop: the themed select. Every native <select> in the window (single choice) is enhanced in place:
   - The native element stays in the page, hidden, as the source of truth. Code keeps reading and writing .value, .selectedIndex, .disabled,
     its <option>s, and listening to 'input' / 'change' on it. Setting .value from script updates the visible button too.
   - A button (role=combobox) takes its place and opens a list in the theme surface: check on the chosen row, a search box when the list is
     long, "No matches", groups (<optgroup>) and small secondary text (data-sub on an <option>), flips up when there is no room below.
   - Keys: Up/Down/Home/End/PageUp/PageDown move, Enter or Space picks, Escape closes (and does not close the dialog around it), Tab closes,
     typing jumps to a match (or filters, when there is a search box). Click outside closes. Moved to the nearest dialog so it works there.
   Opt out with data-native on a select. Rules without a window live in select-core.js. Nodes are built with DOM calls and textContent only. */
(function () {
  'use strict';
  const C = window.jadeSelectCore;
  const doc = document;
  if (!C || !window.HTMLSelectElement) return;
  const SEL = window.HTMLSelectElement.prototype;
  const own = (p) => Object.getOwnPropertyDescriptor(SEL, p);
  const NATIVE = { value: own('value'), selectedIndex: own('selectedIndex') };
  const insts = new WeakMap();
  const live = new Set();
  let uid = 0;
  let current = null; // the instance whose list is open

  function el(tag, cls, text) { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

  function itemsOf(sel) {
    const out = [];
    const walk = (parent, group, off) => {
      for (const ch of parent.children) {
        if (ch.tagName === 'OPTION') out.push({ label: ch.label || ch.textContent, sub: ch.dataset.sub || '', group, disabled: off || ch.disabled, opt: ch });
        else if (ch.tagName === 'OPTGROUP') walk(ch, ch.label || '', off || ch.disabled);
      }
    };
    walk(sel, '', false);
    return out;
  }

  /** Where the list is mounted: inside the dialog or floating panel around the button (so a dialog's top layer and a panel's
      "click outside closes me" rule both see it as part of themselves), else on the page body. */
  function hostOf(trigger) {
    for (let n = trigger.parentElement; n && n !== doc.body && n !== doc.documentElement; n = n.parentElement) {
      if (n.tagName === 'DIALOG') return n;
      const cs = window.getComputedStyle(n);
      if (cs.position === 'fixed') return cs.transform === 'none' && cs.filter === 'none' && cs.contain === 'none' && cs.perspective === 'none' ? n : doc.body;
    }
    return doc.body;
  }

  function nameOf(inst) {
    const sel = inst.sel;
    const a = sel.getAttribute('aria-label');
    if (a) return a;
    const by = sel.getAttribute('aria-labelledby');
    if (by) { const t = by.split(/\s+/).map((id) => { const n = doc.getElementById(id); return n ? n.textContent : ''; }).join(' ').trim(); if (t) return t; }
    const l = sel.labels && sel.labels[0];
    if (!l) return '';
    return Array.from(l.childNodes).filter((n) => n !== sel && n !== inst.trigger && !(n.nodeType === 1 && /^(SELECT|BUTTON)$/.test(n.tagName))).map((n) => n.textContent).join(' ').trim();
  }

  function make(sel) {
    const id = 'jsel-' + (++uid);
    const trigger = el('button', 'jsel-trigger');
    trigger.type = 'button';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const val = el('span', 'jsel-value');
    const chev = el('span', 'jsel-chev'); chev.setAttribute('aria-hidden', 'true');
    trigger.append(val, chev);
    const inst = { sel, id, trigger, val, isOpen: false, pop: null, list: null, input: null, empty: null, items: [], shown: [], active: -1, ta: C.typeahead(), stop: null };

    const selIndex = () => NATIVE.selectedIndex.get.call(sel);

    inst.sync = function () {
      const cur = sel.options[selIndex()];
      val.textContent = cur ? (cur.label || cur.textContent) : (sel.dataset.placeholder || '');
      val.classList.toggle('jsel-placeholder', !cur);
      trigger.className = 'jsel-trigger ' + Array.from(sel.classList).filter((c) => c !== 'jsel-native').join(' ');
      trigger.disabled = sel.disabled;
      trigger.hidden = sel.hidden || sel.style.display === 'none';
      trigger.title = sel.title || '';
      const n = nameOf(inst);
      if (n) trigger.setAttribute('aria-label', n); else trigger.removeAttribute('aria-label');
      if (inst.isOpen && !inst.pop.isConnected) inst.close(false);
    };

    function setActive(i, scroll) {
      const prev = inst.list && inst.list.querySelector('.jsel-active');
      if (prev) prev.classList.remove('jsel-active');
      inst.active = i;
      const li = i >= 0 && inst.list ? doc.getElementById(id + '-o' + i) : null;
      const owner = inst.input || trigger;
      if (li) { li.classList.add('jsel-active'); owner.setAttribute('aria-activedescendant', li.id); if (scroll !== false) li.scrollIntoView({ block: 'nearest' }); } else owner.removeAttribute('aria-activedescendant');
    }

    function render() {
      inst.list.replaceChildren();
      const selected = selIndex();
      C.rows(inst.items, inst.shown).forEach((r) => {
        if (r.heading) { const h = el('li', 'jsel-group', r.heading); h.setAttribute('role', 'presentation'); inst.list.appendChild(h); return; }
        const it = inst.items[r.item];
        const li = el('li', 'jsel-opt');
        li.id = id + '-o' + r.item;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(it.opt.index === selected));
        if (it.disabled) li.setAttribute('aria-disabled', 'true');
        li.dataset.i = String(r.item);
        const chk = el('span', 'jsel-check'); chk.setAttribute('aria-hidden', 'true');
        const txt = el('span', 'jsel-label', it.label); txt.title = it.label;
        li.append(chk, txt);
        if (it.sub) li.appendChild(el('span', 'jsel-sub', it.sub));
        inst.list.appendChild(li);
      });
      inst.empty.hidden = inst.shown.length > 0;
      inst.list.hidden = inst.shown.length === 0;
    }

    function position() {
      const r = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pop = inst.pop;
      pop.style.maxHeight = 'none';
      pop.style.minWidth = Math.min(r.width, vw - 16) + 'px';
      pop.style.maxWidth = (vw - 16) + 'px';
      const want = pop.offsetHeight;
      const p = C.place({ top: r.top, bottom: r.bottom, viewport: vh, want });
      pop.style.maxHeight = p.maxHeight + 'px';
      const left = Math.max(8, Math.min(r.left, vw - pop.offsetWidth - 8));
      pop.style.left = left + 'px';
      if (p.up) { pop.style.top = 'auto'; pop.style.bottom = (vh - r.top + 4) + 'px'; } else { pop.style.bottom = 'auto'; pop.style.top = (r.bottom + 4) + 'px'; }
      pop.dataset.side = p.up ? 'up' : 'down';
    }

    function filter(q) {
      inst.query = q;
      inst.shown = C.filterItems(inst.items, q);
      render();
      const keep = inst.shown.indexOf(inst.active) !== -1 && !inst.items[inst.active].disabled;
      const first = inst.shown.find((i) => !inst.items[i].disabled);
      setActive(keep ? inst.active : (first === undefined ? -1 : first));
      position();
    }

    function step(key) {
      const sub = inst.shown.map((i) => inst.items[i]);
      const n = C.move(sub, inst.shown.indexOf(inst.active), key);
      if (n >= 0) setActive(inst.shown[n]);
    }

    inst.choose = function (i) {
      const it = inst.items[i];
      if (!it || it.disabled) return;
      const changed = selIndex() !== it.opt.index;
      NATIVE.selectedIndex.set.call(sel, it.opt.index);
      inst.close(true);
      inst.sync();
      if (changed) { sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); }
    };

    inst.open = function () {
      if (inst.isOpen || trigger.disabled || !sel.isConnected) return;
      if (current && current !== inst) current.close(false);
      inst.items = itemsOf(sel);
      inst.shown = inst.items.map((_, i) => i);
      inst.query = '';
      inst.ta.reset();
      const searchable = C.needsSearch(inst.items.length);
      const pop = el('div', 'jsel-pop');
      pop.addEventListener('mousedown', (e) => { if (e.target !== inst.input) e.preventDefault(); });
      inst.pop = pop;
      const name = nameOf(inst);
      inst.input = null;
      if (searchable) {
        const inp = el('input', 'jsel-search');
        inp.type = 'text'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.placeholder = 'Type to filter';
        inp.setAttribute('role', 'combobox');
        inp.setAttribute('aria-autocomplete', 'list');
        inp.setAttribute('aria-expanded', 'true');
        inp.setAttribute('aria-controls', id + '-list');
        inp.setAttribute('aria-label', name ? 'Filter ' + name : 'Filter options');
        inp.addEventListener('input', () => filter(inp.value));
        inp.addEventListener('keydown', onKey);
        inp.addEventListener('blur', (e) => { if (inst.isOpen && !(e.relatedTarget && (pop.contains(e.relatedTarget) || trigger.contains(e.relatedTarget)))) inst.close(false); });
        inst.input = inp;
        pop.appendChild(inp);
      }
      const list = el('ul', 'jsel-list');
      list.id = id + '-list';
      list.setAttribute('role', 'listbox');
      if (name) list.setAttribute('aria-label', name);
      list.addEventListener('click', (e) => { const li = e.target.closest && e.target.closest('.jsel-opt'); if (li) inst.choose(Number(li.dataset.i)); });
      list.addEventListener('mousemove', (e) => { const li = e.target.closest && e.target.closest('.jsel-opt'); if (li && !li.classList.contains('jsel-active') && li.getAttribute('aria-disabled') !== 'true') setActive(Number(li.dataset.i), false); });
      const empty = el('div', 'jsel-empty', 'No matches');
      empty.setAttribute('role', 'status'); empty.hidden = true;
      inst.list = list; inst.empty = empty;
      pop.append(list, empty);
      const at = inst.items.findIndex((it) => it.opt.index === selIndex());
      const first = inst.items.findIndex((it) => !it.disabled);
      hostOf(trigger).appendChild(pop);
      render();
      inst.isOpen = true; current = inst;
      trigger.setAttribute('aria-expanded', 'true');
      trigger.setAttribute('aria-controls', id + '-list');
      setActive(at >= 0 && !inst.items[at].disabled ? at : first);
      position();
      setActive(inst.active); // scroll the chosen row into view now that the list has its final height
      const onDoc = (e) => { if (!pop.contains(e.target) && !trigger.contains(e.target)) inst.close(false); };
      const onMove = (e) => { if (e.type === 'scroll' && pop.contains(e.target)) return; if (trigger.isConnected) position(); else inst.close(false); };
      const onBlur = () => inst.close(false);
      doc.addEventListener('pointerdown', onDoc, true);
      window.addEventListener('resize', onMove);
      window.addEventListener('scroll', onMove, true);
      window.addEventListener('blur', onBlur);
      inst.stop = () => { doc.removeEventListener('pointerdown', onDoc, true); window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true); window.removeEventListener('blur', onBlur); };
      if (inst.input) inst.input.focus(); else trigger.focus();
    };

    inst.close = function (back) {
      if (!inst.isOpen) return;
      inst.isOpen = false;
      if (current === inst) current = null;
      if (inst.stop) inst.stop();
      inst.pop.remove();
      inst.pop = inst.list = inst.input = inst.empty = null;
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      trigger.removeAttribute('aria-activedescendant');
      if (back && trigger.isConnected) trigger.focus();
    };

    function onKey(e) {
      const k = e.key;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (!inst.isOpen) {
        if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') { e.preventDefault(); e.stopPropagation(); inst.open(); return; }
        if (k.length === 1 && plain) { // typing on the closed button picks a match, like a native select
          const items = itemsOf(sel);
          const m = C.matchPrefix(items, items.findIndex((it) => it.opt.index === selIndex()), inst.ta.push(k, Date.now()));
          if (m >= 0) { e.preventDefault(); inst.items = items; inst.choose(m); }
        }
        return;
      }
      const searching = !!inst.input;
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'PageDown' || k === 'PageUp' || ((k === 'Home' || k === 'End') && (!searching || !inst.query))) { e.preventDefault(); e.stopPropagation(); step(k); return; }
      if (k === 'Enter' || (k === ' ' && !searching)) { e.preventDefault(); e.stopPropagation(); if (inst.active >= 0) inst.choose(inst.active); return; }
      if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); inst.close(true); return; }
      if (k === 'Tab') { inst.close(true); return; }
      if (!searching && k.length === 1 && plain) {
        const sub = inst.shown.map((i) => inst.items[i]);
        const m = C.matchPrefix(sub, inst.shown.indexOf(inst.active), inst.ta.push(k, Date.now()));
        if (m >= 0) { e.preventDefault(); setActive(inst.shown[m]); }
      }
    }

    trigger.addEventListener('click', () => { if (inst.isOpen) inst.close(true); else inst.open(); });
    trigger.addEventListener('keydown', onKey);
    trigger.addEventListener('blur', (e) => { if (inst.isOpen && !inst.input && !(e.relatedTarget && inst.pop.contains(e.relatedTarget))) inst.close(false); });

    // the native element keeps working for the code that owns it
    Object.defineProperty(sel, 'value', { configurable: true, get() { return NATIVE.value.get.call(this); }, set(v) { NATIVE.value.set.call(this, v); inst.sync(); } });
    Object.defineProperty(sel, 'selectedIndex', { configurable: true, get() { return NATIVE.selectedIndex.get.call(this); }, set(v) { NATIVE.selectedIndex.set.call(this, v); inst.sync(); } });
    sel.focus = (o) => trigger.focus(o);
    new MutationObserver(() => inst.sync()).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'style', 'class', 'aria-label', 'aria-labelledby', 'title', 'label', 'selected', 'data-placeholder'] });
    return inst;
  }

  function place(inst) { if (inst.sel.isConnected && inst.sel.nextElementSibling !== inst.trigger) inst.sel.after(inst.trigger); }

  function attach(sel) {
    if (sel.multiple || sel.size > 1 || sel.hasAttribute('data-native')) return null;
    let inst = insts.get(sel);
    const fresh = !inst;
    if (fresh) { inst = make(sel); insts.set(sel, inst); sel.classList.add('jsel-native'); }
    live.add(inst);
    place(inst);
    inst.sync();
    if (fresh) {
      Array.from(sel.labels || []).forEach((l) => l.addEventListener('click', () => { if (!l.contains(inst.trigger)) inst.trigger.focus(); }));
      if (doc.activeElement === sel) inst.trigger.focus(); // code that focused the select before it was enhanced
    }
    return inst;
  }

  function scan(node) {
    if (node.tagName === 'SELECT') attach(node);
    else if (node.firstElementChild) node.querySelectorAll('select').forEach(attach);
  }

  function tidy() {
    live.forEach((inst) => {
      if (!inst.sel.isConnected) { inst.close(false); inst.trigger.remove(); live.delete(inst); } else place(inst);
    });
  }

  function start() {
    scan(doc.documentElement);
    new MutationObserver((recs) => {
      for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && !(n.classList && n.classList.contains('jsel-pop'))) scan(n);
      tidy();
    }).observe(doc.documentElement, { childList: true, subtree: true });
  }

  window.jadeSelect = { attach, scan, count: () => live.size, open: () => current };
  start();
}());
