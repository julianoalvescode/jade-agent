/* Jade Desktop: one original 16x16 line icon per page (sidebar, collapsed rail, command palette).
   Drawn here as plain geometry and built with createElementNS (DOM calls only, no sprite fetch, so the CSP stays as it is).
   Stroke 1.5, currentColor, round caps and joins. Loaded before shell.js. */
(function () {
  'use strict';
  const SVG = 'http://www.w3.org/2000/svg';
  const rect = (x, y, w, h, r) => ['rect', { x, y, width: w, height: h, rx: r === undefined ? 1.5 : r }];
  const path = (d) => ['path', { d }];

  // Names are what the page links announce. `short` is the label shown beside the icon when the full name is long.
  const NAV = {
    chat: { name: 'Chat', shapes: [path('M2.5 3h11v7.5h-6L4.5 13v-2.5h-2z')] },
    memory: { name: 'Memory', shapes: [rect(4, 2, 9, 12), path('M4 5H2.5M4 8H2.5M4 11H2.5M7 5.5h3.5M7 8h3.5')] },
    skills: { name: 'Skills', shapes: [rect(2, 3, 3, 10, 0.75), rect(6.5, 3, 3, 10, 0.75), path('M10.8 4.2l2.7-.7 2 8.6-2.7.7z')] },
    code: { name: 'Code', shapes: [path('M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3l-2 10')] },
    board: { name: 'Board', shapes: [rect(2, 2.5, 3.5, 11, 1), rect(6.25, 2.5, 3.5, 6.5, 1), rect(10.5, 2.5, 3.5, 9, 1)] },
    connections: { name: 'Connections', shapes: [path('M5.5 2v3M10.5 2v3M4 5h8v2.5a4 4 0 0 1-8 0z M8 11.5V14')] },
    mcp: { name: 'MCP servers', short: 'MCP', shapes: [rect(2, 2.5, 12, 4.5), rect(2, 9, 12, 4.5), path('M4.75 4.75h.01M4.75 11.25h.01')] },
    schedules: { name: 'Schedules', shapes: [rect(2, 3, 12, 10.5), path('M2 6.5h12M5.5 1.5v3M10.5 1.5v3M8 8.5V10.5l1.5 1')] },
    reports: { name: 'Reports', shapes: [path('M2 14h12M4 14V8.5M8 14V3M12 14V6')] },
    recall: { name: 'Search sessions', short: 'Search', shapes: [['circle', { cx: 7, cy: 7, r: 4.5 }], path('M10.4 10.4L14 14')] },
    workspaces: { name: 'Workspaces', shapes: [path('M4 2.5v8'), ['circle', { cx: 4, cy: 12, r: 1.5 }], ['circle', { cx: 4, cy: 2.5, r: 1.5 }], ['circle', { cx: 12, cy: 5.5, r: 1.5 }], path('M12 7v.5a3 3 0 0 1-3 3H6.5')] },
    usage: { name: 'Usage and accounts', short: 'Usage', shapes: [path('M2 14h12'), rect(3, 8, 2.5, 6, 0.5), rect(6.75, 4.5, 2.5, 9.5, 0.5), rect(10.5, 2, 2.5, 12, 0.5)] },
    cli: { name: 'Jade CLI', shapes: [rect(1.5, 2.5, 13, 11, 1.5), path('M4.5 6.5L7 8.5l-2.5 2M8.5 10.5h3')] },
  gateway: { name: 'Gateway', shapes: [path('M2 7.5L14 2.5l-3 11-3.5-4z'), path('M7.5 9.5L14 2.5')] },
    remote: { name: 'Remote hosts and phone', short: 'Remote', shapes: [rect(2, 2.5, 12, 7, 1), path('M5.5 13.5h5M8 9.5v4')] },
    bots: { name: 'Bots', shapes: [rect(3, 5, 10, 8, 2), path('M8 5V2.5M6 8.5h.01M10 8.5h.01M6 11h4')] },
    nano: { name: 'Nano bots', short: 'Nano', shapes: [rect(4, 5.5, 8, 7, 2), path('M8 5.5V3.5M6.25 8.75h.01M9.75 8.75h.01'), ['circle', { cx: 8, cy: 2.5, r: 1 }]] },
    api: { name: 'API client', short: 'API', shapes: [path('M6 2.5c-1.5 0-1.5 1-1.5 2.5v1.2c0 .9-.6 1.8-1.5 1.8.9 0 1.5.9 1.5 1.8V11c0 1.5 0 2.5 1.5 2.5M10 2.5c1.5 0 1.5 1 1.5 2.5v1.2c0 .9.6 1.8 1.5 1.8-.9 0-1.5.9-1.5 1.8V11c0 1.5 0 2.5-1.5 2.5M8 6.5v3')] },
    studio: { name: 'Studio', shapes: [path('M2.5 4.5h11M2.5 8h11M2.5 11.5h11'), ['circle', { cx: 10, cy: 4.5, r: 1.5 }], ['circle', { cx: 5.5, cy: 8, r: 1.5 }], ['circle', { cx: 9, cy: 11.5, r: 1.5 }]] },
    envs: { name: 'Environments', short: 'Env', shapes: [path('M8 1.5l5.5 3v6L8 13.5l-5.5-3v-6z'), path('M2.5 4.5L8 7.5l5.5-3M8 7.5v6')] },
    db: { name: 'Database', short: 'Database', shapes: [['ellipse', { cx: 8, cy: 3.75, rx: 5, ry: 2 }], path('M3 3.75v8.5c0 1.1 2.24 2 5 2s5-.9 5-2v-8.5M3 8c0 1.1 2.24 2 5 2s5-.9 5-2')] },
    devices: { name: 'Devices', shapes: [rect(4.5, 1.5, 7, 13, 1.5), path('M7 12.5h2')] },
    sessions: { name: 'Sessions', shapes: [path('M2.5 4h1.5M6.5 4h7M2.5 8h1.5M6.5 8h7M2.5 12h1.5M6.5 12h7')] },
    shortcuts: { name: 'Shortcuts', shapes: [rect(1.5, 3.5, 13, 9, 1.5), path('M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M12 6.75h.01M5 9.75h6')] },
    settings: { name: 'Settings', shapes: [['circle', { cx: 8, cy: 8, r: 4.5 }], ['circle', { cx: 8, cy: 8, r: 1.5 }],
      path('M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3')] },
  };

  function icon(page) {
    const spec = NAV[page];
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'nav-svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (!spec) return svg;
    spec.shapes.forEach(([tag, attrs]) => {
      const n = document.createElementNS(SVG, tag);
      Object.keys(attrs).forEach((k) => n.setAttribute(k, String(attrs[k])));
      svg.appendChild(n);
    });
    return svg;
  }

  const api = { NAV, icon, pages: () => Object.keys(NAV) };
  if (typeof document === 'undefined') { if (typeof module === 'object' && module && module.exports) module.exports = api; return; }
  window.jadeNavIcons = api;
  // Fill the sidebar links: the icon slot is in the markup, the drawing is added here.
  document.querySelectorAll('.side-nav .side-link[data-page]').forEach((b) => {
    const slot = b.querySelector('.nav-ico');
    if (slot && NAV[b.dataset.page]) slot.appendChild(icon(b.dataset.page));
  });
})();
