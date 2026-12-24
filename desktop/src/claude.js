'use strict';
// Conversation branches and the session manager: validated pass-through to the engine (cli/jade_cli/serve_claude.py).
const SESSION_ID = /^[0-9A-Za-z_-]{1,40}$/;
const TAIL_ID = /^b\d{1,4}$/;

class Invalid extends Error {}
const obj = (p) => { if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Invalid('payload must be an object'); return p; };
const turn = (v) => { if (!Number.isInteger(v) || v < 0 || v > 5000) throw new Invalid('turn must be a message number'); return v; };
const sid = (v) => { if (typeof v !== 'string' || !SESSION_ID.test(v)) throw new Invalid('session_id is not valid'); return v; };

const v = {
  fork: (p) => ({ turn: turn(obj(p).turn) }),
  switch: (p) => { const q = obj(p); if (typeof q.to !== 'string' || !TAIL_ID.test(q.to)) throw new Invalid('to must be a branch id'); return { turn: turn(q.turn), to: q.to }; },
  overview: (p) => ({ archived: p && p.archived === true, limit: 200 }),
  summary: (p) => ({ session_id: sid(obj(p).sessionId) }),
  message: (p) => { const q = obj(p); if (typeof q.text !== 'string' || !q.text.trim() || q.text.length > 4000) throw new Invalid('text must be 1 to 4000 characters'); return { session_id: sid(q.sessionId), text: q.text }; },
  archive: (p) => { const q = obj(p); return { session_id: sid(q.sessionId), archived: q.archived !== false }; },
};

function register({ handle, call }) {
  handle('jade:branchFork', async (p) => call('branch_fork', v.fork(p), 30000));
  handle('jade:branchSwitch', async (p) => call('branch_switch', v.switch(p), 30000));
  handle('jade:sessionsOverview', async (p) => call('sessions_overview', v.overview(p), 30000));
  handle('jade:sessionSummary', async (p) => call('session_summary', v.summary(p), 30000));
  handle('jade:sessionMessage', async (p) => call('session_message', v.message(p), 30000));
  handle('jade:sessionArchive', async (p) => call('session_archive', v.archive(p), 30000));
}

module.exports = { register, validators: v, Invalid };
