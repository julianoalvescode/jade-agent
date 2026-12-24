"""Requests behind the Claude-Desktop-style features of Jade Desktop (mixed into serve.Server).

  branch_fork {turn}            -> {tail}   a user message is edited: the conversation goes back to just before message `turn`
                                            (0 = the first), the old continuation is kept under `tail`
  branch_switch {turn, to}      -> {tail}   at message `turn`, park the current continuation and bring back the one kept as `to`
  sessions_overview             -> {sessions}  every saved session across projects and workspaces; the live one says if it runs
  session_summary {session_id}  -> {session}   title, status, a short digest of the conversation
  session_message {session_id, text}           leave a message in a session's inbox (read before its next turn)
  session_archive {session_id, archived?}      hide a session from the lists (the file stays)

Branches live in memory while the session is open; the saved history file keeps the branch in use. A bridge CLI cannot cut its
own thread, so a new branch starts a new thread seeded with a short summary of the shared part (as a conversation rewind does);
switching back restores the thread the branch had, so that CLI continues with its own memory.
"""
from __future__ import annotations

from . import sessions_mgr
from .serve_control import digest

MAX_TAILS = 40
MAX_CONTEXT = 24000


def clean_context(v) -> str:
    """Project knowledge sent by the app: text only, one size limit; never raises on empty."""
    if v is None:
        return ""
    if not isinstance(v, str) or len(v) > MAX_CONTEXT or "\0" in v:
        raise ValueError(f"project_context must be text up to {MAX_CONTEXT} characters")
    return v.strip()


class ClaudeMixin:
    # -- branches -------------------------------------------------------------
    def branch_mark(self, rt) -> None:
        """Called by `send` before each user turn: where the conversation stood, so message `n` can be edited later."""
        a = rt.agent
        marks = rt.__dict__.setdefault("turn_marks", [])
        marks.append({"t": len(getattr(a, "transcript", [])), "m": len(getattr(a, "messages", [])), "first": getattr(rt, "first_task", None)})
        self.emit({"event": "turn", "index": len(marks) - 1})  # the app numbers its user messages with this
        rt.sess.history_id = rt.history_id  # the session tools need to know which session they run in
        self.pending_inbox = sessions_mgr.take_inbox(rt.history_id) if rt.history_id else ""

    def _tails(self, rt) -> dict:
        return rt.__dict__.setdefault("branch_tails", {})

    def _cut(self, rt, turn: int) -> dict:
        """Remove everything from user message `turn` on and return it as a tail."""
        marks = rt.turn_marks
        mk, a = marks[turn], rt.agent
        tail = {"t": a.transcript[mk["t"]:], "m": a.messages[mk["m"]:], "sid": getattr(a, "session_id", None), "marks": marks[turn:], "first": rt.first_task}
        summary = digest(a.transcript[:mk["t"]])
        del a.transcript[mk["t"]:]
        del a.messages[mk["m"]:]
        del marks[turn:]
        if getattr(a, "backend", None) is not None:  # a bridge CLI cannot truncate its thread: new thread, seeded with a summary
            a.session_id = ""
            a.seed = ("Context: this is a continuation. Summary of the conversation so far:\n" + summary + "\n\n") if summary else ""
        rt.first_task = mk["first"]
        return tail

    def _park(self, rt, tail) -> str:
        tails = self._tails(rt)
        if len(tails) >= MAX_TAILS:
            raise ValueError("too many branches in this session")
        rt.__dict__["tail_seq"] = rt.__dict__.get("tail_seq", 0) + 1
        tid = f"b{rt.tail_seq}"
        tails[tid] = tail
        return tid

    def _turn(self, rt, req) -> int:
        turn = req.get("turn")
        marks = getattr(rt, "turn_marks", [])
        if isinstance(turn, bool) or not isinstance(turn, int) or not 0 <= turn < len(marks):
            raise ValueError("that message cannot be branched")
        return turn

    def _save_now(self, rt) -> None:
        from .app import session_title

        try:
            rt.save_history(session_title(getattr(rt, "first_task", None), rt.title))
        except Exception:
            pass

    def do_branch_fork(self, rid, req):
        rt = self._need_session()
        if self._busy():
            raise ValueError("a task is running; stop it before editing a message")
        turn = self._turn(rt, req)
        tid = self._park(rt, self._cut(rt, turn))
        self._save_now(rt)
        self.emit({"event": "branch", "action": "fork", "turn": turn, "tail": tid})
        self.reply(rid, tail=tid, turn=turn)

    def do_branch_switch(self, rid, req):
        rt = self._need_session()
        if self._busy():
            raise ValueError("a task is running; stop it before switching branches")
        turn, to = self._turn(rt, req), req.get("to")
        tails = self._tails(rt)
        if not isinstance(to, str) or to not in tails:
            raise ValueError("no such branch")
        want = tails.pop(to)
        cur = self._park(rt, self._cut(rt, turn))
        a = rt.agent
        a.transcript.extend(want["t"])
        a.messages.extend(want["m"])
        rt.turn_marks.extend(want["marks"])
        rt.first_task = want["first"] or rt.first_task
        if getattr(a, "backend", None) is not None:
            a.session_id, a.seed = want["sid"] or "", ""
        self._save_now(rt)
        self.emit({"event": "branch", "action": "switch", "turn": turn, "tail": cur})
        self.reply(rid, tail=cur, turn=turn)

    # -- sessions ---------------------------------------------------------------
    def do_sessions_overview(self, rid, req):
        self.reply(rid, sessions=sessions_mgr.list_sessions(self._live_id(), self._busy(), req.get("limit", 200) if isinstance(req.get("limit", 200), int) else 200,
                                                          req.get("archived") is True))

    def do_session_summary(self, rid, req):
        self.reply(rid, session=sessions_mgr.summary(req.get("session_id")))

    def do_session_message(self, rid, req):
        if req.get("session_id") == self._live_id():
            raise ValueError("that is the open session; write in the chat instead")
        self.reply(rid, **sessions_mgr.leave_message(req.get("session_id"), req.get("text"), "the desktop app"))

    def do_session_archive(self, rid, req):
        if req.get("session_id") == self._live_id() and req.get("archived", True) is True:
            raise ValueError("that is the open session; close it first")
        self.reply(rid, **sessions_mgr.archive(req.get("session_id"), req.get("archived", True)))
