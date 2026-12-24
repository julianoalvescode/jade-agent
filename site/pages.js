// Page features for the Jade site: downloads, gallery lightbox, filters, docs viewer, changelog.
// Plain DOM calls only. Nothing from data files or the GitHub API is ever parsed as HTML.
(() => {
  const ROOT = document.body.dataset.root || '';
  const REPO = 'julianoalvescode/jade-agent';
  const page = document.body.dataset.page;

  const el = (tag, props, ...kids) => {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    kids.flat().forEach((kid) => { if (kid !== null && kid !== undefined) node.append(kid); });
    return node;
  };
  const getJson = async (path) => {
    const res = await fetch(ROOT + path);
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  };
  const fmtDate = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  };
  const fmtSize = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  const status = (text) => { const live = document.querySelector('[data-status]'); if (live) live.textContent = text; };

  // ---------- Tiny markdown renderer: builds DOM nodes, so raw markdown is never parsed as HTML ----------
  const slugify = (text) => text.toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
  const INLINE = /`([^`]+)`|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|(https?:\/\/[^\s<)]+[^\s<).,;:])/g;

  const markdown = (source, opts = {}) => {
    const resolveLink = opts.link || ((href) => (/^https?:|^mailto:/.test(href) ? { href, external: true } : null));
    const resolveImage = opts.image || (() => null);
    const used = new Set();

    const inline = (text, parent) => {
      let last = 0;
      for (const m of text.matchAll(INLINE)) {
        if (m.index > last) parent.append(text.slice(last, m.index));
        last = m.index + m[0].length;
        if (m[1] !== undefined) parent.append(el('code', { text: m[1] }));
        else if (m[3] !== undefined) {
          const img = resolveImage(m[3]);
          if (img) parent.append(el('img', { src: img.src, alt: m[2], width: img.width, height: img.height, loading: 'lazy' }));
          else parent.append(m[2]);
        } else if (m[5] !== undefined) {
          const target = resolveLink(m[5]);
          if (!target) { inline(m[4], parent); continue; }
          const a = el('a', { href: target.href, rel: target.external ? 'noopener noreferrer' : false });
          inline(m[4], a);
          parent.append(a);
        } else if (m[6] !== undefined) { const b = el('strong'); inline(m[6], b); parent.append(b); }
        else if (m[7] !== undefined) { const i = el('em'); inline(m[7], i); parent.append(i); }
        else parent.append(el('a', { href: m[8], rel: 'noopener noreferrer', text: m[8] }));
      }
      if (last < text.length) parent.append(text.slice(last));
    };

    const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
    const isRule = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
    const LIST = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

    const list = (lines, start, container) => {
      const base = lines[start].match(LIST)[1].length;
      const ordered = /\d/.test(lines[start].match(LIST)[2]);
      const ul = el(ordered ? 'ol' : 'ul');
      let i = start;
      while (i < lines.length) {
        const m = lines[i].match(LIST);
        if (!m || m[1].length < base) break;
        if (m[1].length > base) {
          i = list(lines, i, ul.lastElementChild || ul);
          continue;
        }
        const li = el('li');
        inline(m[3], li);
        i += 1;
        while (i < lines.length && lines[i].trim() && !LIST.test(lines[i]) && /^\s+\S/.test(lines[i])) { li.append(' '); inline(lines[i].trim(), li); i += 1; }
        ul.append(li);
      }
      container.append(ul);
      return i;
    };

    const out = document.createDocumentFragment();
    const lines = source.replace(/\r\n/g, '\n').split('\n');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (!line.trim()) { i += 1; continue; }
      if (/^\s*<!--.*-->\s*$/.test(line)) { i += 1; continue; }
      if ((m = line.match(/^```\s*([\w+-]*)/))) {
        const body = [];
        i += 1;
        while (i < lines.length && !/^```/.test(lines[i])) { body.push(lines[i]); i += 1; }
        i += 1;
        const code = el('code', { text: body.join('\n') });
        const pre = el('pre', { tabindex: '0', 'data-lang': m[1] || false }, code);
        out.append(el('div', { class: 'code' }, pre));
      } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
        const text = m[2].replace(/\s*#+\s*$/, '');
        let id = slugify(text) || 'section';
        for (let n = 2; used.has(id); n += 1) id = `${slugify(text)}-${n}`;
        used.add(id);
        const h = el(`h${m[1].length}`, { id });
        inline(text, h);
        if (opts.anchors) h.append(el('a', { class: 'anchor', href: `${opts.anchors}#${id}`, 'aria-label': `Link to ${text.replace(/`/g, '')}`, text: '#' }));
        out.append(h);
        i += 1;
      } else if (line.startsWith('|') && i + 1 < lines.length && isRule(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const table = el('table');
        const tr = el('tr');
        head.forEach((h) => { const th = el('th', { scope: 'col' }); inline(h, th); tr.append(th); });
        table.append(el('thead', null, tr));
        const tbody = el('tbody');
        while (i < lines.length && lines[i].startsWith('|')) {
          const row = el('tr');
          cells(lines[i]).forEach((c, idx) => { const td = el('td', { 'data-label': head[idx] ? head[idx].replace(/`/g, '') : false }); inline(c, td); row.append(td); });
          tbody.append(row);
          i += 1;
        }
        table.append(tbody);
        out.append(el('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Table, scrollable' }, table));
      } else if (LIST.test(line)) {
        i = list(lines, i, out);
      } else if (/^>\s?/.test(line)) {
        const body = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { body.push(lines[i].replace(/^>\s?/, '')); i += 1; }
        const bq = el('blockquote');
        inline(body.join(' '), bq);
        out.append(bq);
      } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
        out.append(el('hr'));
        i += 1;
      } else {
        const body = [];
        while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|>\s?|\|)/.test(lines[i]) && !LIST.test(lines[i]) && !/^\s*<!--/.test(lines[i])) { body.push(lines[i].trim()); i += 1; }
        if (!body.length) { i += 1; continue; }
        const p = el('p');
        inline(body.join(' '), p);
        out.append(p);
      }
    }
    return out;
  };

  // ---------- Downloads on /desktop/ ----------
  const classify = (asset) => {
    const n = asset.name;
    if (/Setup.*\.exe$/i.test(n)) return { os: 'windows', label: 'Installer (.exe)', note: 'Per user, no admin' };
    if (/\.exe$/i.test(n)) return { os: 'windows', label: 'Portable (.exe)', note: 'No install' };
    if (/arm64\.dmg$/i.test(n)) return { os: 'macos', label: 'Apple Silicon (.dmg)', note: 'M1 and later' };
    if (/\.dmg$/i.test(n)) return { os: 'macos', label: 'Intel (.dmg)', note: 'x64' };
    if (/\.AppImage$/i.test(n)) return { os: 'linux', label: 'AppImage', note: 'Any distro, x64' };
    if (/\.deb$/i.test(n)) return { os: 'linux', label: 'Debian / Ubuntu (.deb)', note: 'x64' };
    return null;
  };
  const OS_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };
  const detectOs = () => {
    const ua = navigator.userAgent;
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac/i.test(ua) && !/iPhone|iPad/i.test(ua)) return 'macos';
    if (/Linux|X11/i.test(ua) && !/Android/i.test(ua)) return 'linux';
    return '';
  };
  const desktopRelease = (releases) => releases.find((r) => /^desktop-v/.test(r.tag) && !r.prerelease);

  const renderDownloads = (box, release) => {
    const mine = detectOs();
    const byOs = { windows: [], macos: [], linux: [] };
    release.assets.forEach((a) => { const c = classify(a); if (c) byOs[c.os].push({ ...a, ...c }); });
    box.replaceChildren();
    Object.entries(byOs).forEach(([os, files]) => {
      if (!files.length) return;
      const card = el('li', { class: `card dl${os === mine ? ' dl-mine' : ''}` },
        el('p', { class: 'eyebrow', text: os === mine ? 'Your system' : 'Download for' }),
        el('h3', { text: OS_NAMES[os] }),
        el('ul', { class: 'dl-files' }, files.map((f) => el('li', null,
          el('a', { class: 'btn btn-sm', href: f.url, text: f.label }),
          el('span', { class: 'dl-note', text: `${f.note} · ${fmtSize(f.size)}` })))));
      box.append(card);
    });
    const sums = release.assets.find((a) => /SHA256SUMS/i.test(a.name));
    const meta = document.querySelector('[data-release-meta]');
    if (meta) {
      meta.replaceChildren(`Latest desktop release: `, el('a', { href: release.url, text: release.name }), ` (${fmtDate(release.published)}). `);
      if (sums) meta.append(el('a', { href: sums.url, text: 'SHA256SUMS.txt' }), ' lets you verify each file.');
    }
  };

  const downloads = async () => {
    const box = document.querySelector('[data-downloads]');
    if (!box) return;
    try { renderDownloads(box, desktopRelease((await getJson('data/releases.json')).releases)); } catch { /* the static buttons stay */ }
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) return;
      const live = (await res.json()).filter((r) => !r.draft).map(apiRelease);
      const latest = desktopRelease(live);
      if (latest) renderDownloads(box, latest);
    } catch { /* offline or rate limited: the shipped data is already on screen */ }
  };
  const apiRelease = (r) => ({
    tag: r.tag_name, name: r.name || r.tag_name, kind: /^desktop-v/.test(r.tag_name) ? 'desktop' : 'agent', published: r.published_at,
    prerelease: r.prerelease, url: r.html_url, body: r.body || '',
    assets: (r.assets || []).map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url })),
  });

  // ---------- Gallery lightbox ----------
  const lightbox = () => {
    const links = Array.from(document.querySelectorAll('a[data-lightbox]'));
    if (!links.length || typeof HTMLDialogElement === 'undefined') return;
    const img = el('img', { alt: '' });
    const caption = el('p', { class: 'lb-caption' });
    const counter = el('p', { class: 'lb-count', 'aria-live': 'polite' });
    const btn = (label, text, cls) => el('button', { type: 'button', class: `lb-btn ${cls}`, 'aria-label': label, text });
    const prev = btn('Previous screenshot', '\u2039', 'lb-prev');
    const next = btn('Next screenshot', '\u203a', 'lb-next');
    const close = btn('Close', '\u00d7', 'lb-close');
    const dialog = el('dialog', { class: 'lightbox', 'aria-label': 'Screenshot viewer' }, close, prev, el('figure', null, img, caption), next, counter);
    document.body.append(dialog);
    let index = 0;
    let opener = null;
    const show = (n) => {
      index = (n + links.length) % links.length;
      const link = links[index];
      const thumb = link.querySelector('img');
      img.src = link.getAttribute('href');
      img.alt = thumb ? thumb.alt : '';
      img.width = Number(link.dataset.w) || 1440;
      img.height = Number(link.dataset.h) || 900;
      caption.textContent = link.dataset.caption || '';
      counter.textContent = `${index + 1} of ${links.length}`;
    };
    links.forEach((link, n) => link.addEventListener('click', (event) => {
      event.preventDefault();
      opener = link;
      show(n);
      dialog.showModal();
      close.focus();
    }));
    prev.addEventListener('click', () => show(index - 1));
    next.addEventListener('click', () => show(index + 1));
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); show(index - 1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); show(index + 1); }
    });
    dialog.addEventListener('close', () => { if (opener) opener.focus(); });
  };

  // ---------- Filter bars (skills, commands) ----------
  const filterBar = (bar, groups, onChange) => {
    const state = { q: '', group: '' };
    const input = bar.querySelector('input[type="search"]');
    const chips = bar.querySelector('[data-chips]');
    const mk = (label, value) => {
      const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.group === value), text: label });
      b.addEventListener('click', () => {
        state.group = value;
        chips.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        onChange(state);
      });
      return b;
    };
    chips.replaceChildren(mk('All', ''), ...groups.map((g) => mk(g, g)));
    chips.firstElementChild.setAttribute('aria-pressed', 'true');
    input.addEventListener('input', () => { state.q = input.value.trim().toLowerCase(); onChange(state); });
    bar.hidden = false;
    onChange(state);
  };

  const skills = async () => {
    const list = document.querySelector('[data-skills]');
    const bar = document.querySelector('[data-filter]');
    if (!list) return;
    const data = await getJson('data/skills.json');
    const render = (s) => {
      const hits = data.skills.filter((k) => (!s.group || k.group === s.group) && (!s.q || `${k.name} ${k.description}`.toLowerCase().includes(s.q)));
      list.replaceChildren(...hits.map((k) => {
        const first = k.description.split(/(?<=\.)\s/)[0];
        const rest = k.description.slice(first.length).trim();
        return el('li', { class: 'card skill', id: k.name },
          el('p', { class: 'eyebrow', text: k.group }),
          el('h3', null, el('code', { text: k.name })),
          el('p', { text: first }),
          rest ? el('details', null, el('summary', { text: 'When to use it' }), el('p', { text: rest })) : null,
          el('a', { class: 'link-arrow', href: k.url, text: 'Read the skill on GitHub' }));
      }));
      status(`${hits.length} of ${data.skills.length} skills shown`);
      document.querySelector('[data-empty]').hidden = hits.length > 0;
    };
    filterBar(bar, data.groups, render);
  };

  const commands = async () => {
    const body = document.querySelector('[data-commands]');
    const bar = document.querySelector('[data-filter]');
    if (!body) return;
    const data = await getJson('data/commands.json');
    const render = (s) => {
      const hits = data.commands.filter((c) => (!s.group || c.group === s.group) && (!s.q || `${c.name} ${c.summary} ${c.usage}`.toLowerCase().includes(s.q)));
      body.replaceChildren(...hits.map((c) => el('tr', null,
        el('th', { scope: 'row' }, el('code', { text: `jade ${c.name}` })),
        el('td', { 'data-label': 'What it does' }, el('span', { class: 'cmd-group', text: c.group }), c.summary),
        el('td', { 'data-label': 'Usage' }, el('code', { text: c.usage })),
        el('td', { 'data-label': 'Example' }, ...(c.examples || []).slice(0, 2).map((x) => el('code', { class: 'ex', text: x }))))));
      status(`${hits.length} of ${data.commands.length} commands shown`);
      document.querySelector('[data-empty]').hidden = hits.length > 0;
    };
    filterBar(bar, data.groups, render);
  };

  // ---------- Docs viewer ----------
  const docs = async () => {
    const article = document.querySelector('[data-doc]');
    if (!article) return;
    const index = await getJson('data/docs.json');
    const params = new URLSearchParams(location.search);
    const slug = params.get('doc') || index.docs[0].slug;
    const current = index.docs.find((d) => d.slug === slug) || index.docs[0];
    const nav = document.querySelector('[data-docs-nav]');
    const sections = [...new Set(index.docs.map((d) => d.section))];
    nav.replaceChildren(...sections.map((section) => el('div', { class: 'docs-group' },
      el('p', { class: 'eyebrow', text: section }),
      el('ul', null, index.docs.filter((d) => d.section === section).map((d) => el('li', null,
        el('a', { href: `?doc=${d.slug}`, 'aria-current': d.slug === current.slug ? 'page' : false, text: d.title })))))));

    const resolveLink = (href) => {
      if (/^https?:|^mailto:/.test(href)) return { href, external: true };
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
      if (href.startsWith('#')) return { href: `?doc=${current.slug}${href}` };
      const url = new URL(href, `${index.github}${current.slug}.md`);
      const m = url.pathname.match(/\/blob\/main\/docs\/(.+)\.md$/);
      if (m && index.docs.some((d) => d.slug === m[1])) return { href: `?doc=${m[1]}${url.hash}` };
      return { href: url.href, external: true };
    };
    const resolveImage = (src) => {
      const name = src.replace(/^assets\//, '');
      const img = index.images[name];
      return img ? { src: ROOT + img.src, width: img.width, height: img.height } : null;
    };
    const res = await fetch(ROOT + current.file);
    if (!res.ok) throw new Error(`doc ${res.status}`);
    const text = await res.text();
    article.replaceChildren(markdown(text, { link: resolveLink, image: resolveImage, anchors: `?doc=${current.slug}` }));
    document.title = `${current.title} | Jade docs`;

    const toc = document.querySelector('[data-toc]');
    const heads = Array.from(article.querySelectorAll('h2'));
    if (heads.length > 2) {
      toc.replaceChildren(el('p', { class: 'eyebrow', text: 'On this page' }),
        el('ul', null, heads.map((h) => el('li', null, el('a', { href: `?doc=${current.slug}#${h.id}`, text: Array.from(h.childNodes).filter((n) => !(n.classList && n.classList.contains('anchor'))).map((n) => n.textContent).join('') })))));
    } else toc.hidden = true;

    const at = index.docs.indexOf(current);
    const pager = document.querySelector('[data-pager]');
    const link = (doc, dir) => el('a', { class: `pager-${dir}`, href: `?doc=${doc.slug}`, rel: dir }, el('span', { text: dir === 'prev' ? 'Previous' : 'Next' }), el('strong', { text: doc.title }));
    pager.replaceChildren(at > 0 ? link(index.docs[at - 1], 'prev') : el('span'), at < index.docs.length - 1 ? link(index.docs[at + 1], 'next') : el('span'));
    document.querySelector('[data-github-link]').href = current.github;
    if (location.hash) { const target = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (target) target.scrollIntoView(); }
  };

  // ---------- Changelog ----------
  const changelog = async () => {
    const list = document.querySelector('[data-releases]');
    if (!list) return;
    let kind = 'all';
    let releases = [];
    const render = () => {
      const hits = releases.filter((r) => kind === 'all' || r.kind === kind);
      list.replaceChildren(...hits.map((r) => {
        const body = el('div', { class: 'prose rel-body' }, markdown(r.body || 'No notes.', { anchors: false }));
        body.querySelectorAll('h1,h2,h3').forEach((h) => h.removeAttribute('id'));
        const files = r.assets.length ? el('p', { class: 'hint', text: `${r.assets.length} files attached: ` }, el('a', { href: r.url, text: 'download from the release page' })) : null;
        return el('li', { class: 'rel' },
          el('div', { class: 'rel-head' },
            el('h2', null, el('a', { href: r.url, text: r.name })),
            el('p', { class: 'rel-meta' }, el('span', { class: 'chip-static', text: r.kind === 'desktop' ? 'Desktop' : 'Agent and CLI' }), el('time', { datetime: r.published, text: fmtDate(r.published) }), r.prerelease ? el('span', { class: 'chip-static', text: 'Pre-release' }) : null)),
          body, files);
      }));
      status(`${hits.length} releases shown`);
    };
    document.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
      kind = b.dataset.kind;
      document.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      render();
    }));
    releases = (await getJson('data/releases.json')).releases;
    render();
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) return;
      const live = (await res.json()).filter((r) => !r.draft).map(apiRelease);
      if (!live.length) return;
      releases = live;
      render();
      const note = document.querySelector('[data-live-note]');
      if (note) note.textContent = 'Refreshed live from GitHub.';
    } catch { /* keep the shipped notes */ }
  };

  const run = (fn) => Promise.resolve().then(fn).catch(() => {
    const fail = document.querySelector('[data-fail]');
    if (fail) fail.hidden = false;
  });
  const jobs = { desktop: [downloads, lightbox], skills: [skills], cli: [commands], docs: [docs], changelog: [changelog] };
  (jobs[page] || []).forEach(run);
})();
