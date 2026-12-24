'use strict';
// "Jade is thinking" indicator: shown at the bottom of the chat while a run is busy and nothing is streaming.
// Listens to the window.jadeApp hub ('state' and 'event'); never touches the engine. No innerHTML.
(function () {
  const hub = window.jadeApp;
  const chat = document.getElementById('chat');
  if (!hub || !hub.on || !chat) return;

  const IDLE_MS = 1200; // a quiet stream for this long means Jade is thinking again
  let node = null, labelEl = null, timeEl = null, started = 0, tick = null, idle = null, busy = false, agentsLeft = 0;

  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const pinned = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
  const fmt = (ms) => { const s = Math.floor(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };

  function build() {
    node = mk('div', 'thinking');
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    const img = window.jadeHalftone && window.jadeHalftone.face ? window.jadeHalftone.face(40) : mk('img', 'avatar');
    if (img.tagName === 'IMG') { img.src = 'assets/jade-avatar.svg'; img.alt = ''; }
    const box = mk('div', 'thinking-box');
    const dots = mk('span', 'thinking-dots'); dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i += 1) dots.appendChild(mk('span', 'thinking-dot'));
    labelEl = mk('span', 'thinking-label');
    timeEl = mk('span', 'thinking-time'); timeEl.setAttribute('aria-hidden', 'true');
    box.append(dots, labelEl, timeEl);
    node.append(img, box);
  }

  function show(label) {
    if (!busy) return;
    if (!node) build();
    labelEl.textContent = label;
    const stick = pinned();
    if (node.parentNode !== chat || chat.lastElementChild !== node) chat.appendChild(node);
    node.hidden = false;
    if (!tick) tick = setInterval(() => { timeEl.textContent = fmt(Date.now() - started); }, 1000);
    timeEl.textContent = fmt(Date.now() - started);
    if (stick) chat.scrollTop = chat.scrollHeight;
  }
  function hide() { if (node) node.hidden = true; }
  function rearm(label) { clearTimeout(idle); idle = setTimeout(() => show(label || 'Jade is thinking'), IDLE_MS); }
  function stop() {
    busy = false; agentsLeft = 0;
    clearTimeout(idle); clearInterval(tick); tick = null;
    if (node && node.parentNode) node.remove();
  }

  // keep the indicator as the last item when other cards are appended under it
  new MutationObserver(() => {
    if (node && !node.hidden && node.parentNode === chat && chat.lastElementChild !== node) chat.appendChild(node);
    if (node && node.parentNode && node.parentNode !== chat) node.remove(); // chat cleared
  }).observe(chat, { childList: true });

  hub.on('state', () => {
    const s = hub.getState ? hub.getState() : {};
    if (s.busy && !busy) { busy = true; started = Date.now(); show('Jade is thinking'); }
    else if (!s.busy && busy) stop();
  });
  hub.on('chat:clear', stop);
  hub.on('event', (ev) => {
    if (!busy || !ev) return;
    switch (ev.event) {
      case 'text_delta': hide(); rearm(); break;
      case 'tool_call': show('Jade is working · ' + String(ev.name || 'tool').slice(0, 40)); rearm(); break;
      case 'approval_request': hide(); clearTimeout(idle); break; // waiting on you, not on Jade
      case 'agents_plan': agentsLeft = (ev.agents || []).length; show(`Jade is waiting on ${agentsLeft} agents`); clearTimeout(idle); break;
      case 'agent_text': case 'agent_tool': case 'agent_start': if (agentsLeft) { show(`Jade is waiting on ${agentsLeft} agents`); clearTimeout(idle); } break;
      case 'agent_done': if (agentsLeft) agentsLeft -= 1; show(agentsLeft ? `Jade is waiting on ${agentsLeft} agents` : 'Jade is thinking'); clearTimeout(idle); break;
      case 'agents_done': agentsLeft = 0; show('Jade is putting the answers together'); clearTimeout(idle); break;
      case 'done': case 'error': stop(); break;
      default: if (node && node.hidden) rearm(); break;
    }
  });
}());
