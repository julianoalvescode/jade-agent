"""Engine requests for Jade Bots (mail side). Mixed into serve.Server. Credentials arrive in the request, are used and dropped.

  bots_poll {imap, rules}                  -> reply {mails: [{uid, from, subject, status, reason, rule, messageId, body?}]}
  bots_mark_seen {imap, uids}              -> reply {marked}
  bots_reply {smtp, to, subject, body, in_reply_to?} -> reply {}
  bots_check {kind: imap|smtp, imap?|smtp?} -> reply {message}
See bots.py for what makes a mail a task.
"""
from __future__ import annotations

from . import bots


def _rules(value) -> list[dict]:
    if not isinstance(value, list) or not value or len(value) > 20:
        raise ValueError("rules must be a list of 1 to 20")
    out = []
    for r in value:
        if not isinstance(r, dict):
            raise ValueError("a rule must be an object")
        allow = [bots.clean_address(a) for a in (r.get("allow") or [])]
        if not allow or not all(allow) or len(allow) > 20:
            raise ValueError("every rule needs 1 to 20 valid allow-listed addresses")
        out.append({"id": str(r.get("id", ""))[:40], "allow": allow, "prefix": bots.clean_prefix(r.get("prefix"))})
    return out


class BotsMixin:
    def do_bots_poll(self, rid, req):
        try:
            mails = bots.fetch_tasks(req.get("imap") or {}, _rules(req.get("rules")))
        except bots.BotError as e:
            raise ValueError(str(e)) from None
        self.reply(rid, mails=mails)

    def do_bots_mark_seen(self, rid, req):
        try:
            n = bots.mark_seen(req.get("imap") or {}, req.get("uids") or [])
        except bots.BotError as e:
            raise ValueError(str(e)) from None
        self.reply(rid, marked=n)

    def do_bots_reply(self, rid, req):
        try:
            bots.send_reply(req.get("smtp") or {}, req.get("to"), str(req.get("subject") or ""), str(req.get("body") or ""), str(req.get("in_reply_to") or ""))
        except bots.BotError as e:
            raise ValueError(str(e)) from None
        self.reply(rid)

    def do_bots_check(self, rid, req):
        kind = req.get("kind")
        if kind not in ("imap", "smtp"):
            raise ValueError("kind must be imap or smtp")
        try:
            msg = bots.check_login(req.get(kind) or {}, kind)
        except bots.BotError as e:
            raise ValueError(str(e)) from None
        self.reply(rid, message=msg)
