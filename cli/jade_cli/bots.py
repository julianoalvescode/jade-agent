"""Jade Bots, mail side: read task mails over IMAP (TLS only) and answer over SMTP. Python 3.10+ standard library only.

The desktop (main process) keeps the credentials in its encrypted store and sends them with each request; nothing here writes
them anywhere. A mail becomes a task only when ALL of these hold:
  - the sender address is exactly one of the rule's allow-listed addresses (case-insensitive, `From` header),
  - the subject starts with the rule's prefix (for example `[jade]`),
  - the `Authentication-Results` header (when the mail server wrote one) shows no failed spf, dkim or dmarc,
  - the mail is smaller than MAX_BYTES.
Mails that do not match are never marked as read and never opened further than their headers and size.

shortcut: sender checks trust the `From` header plus the receiving server's Authentication-Results; a server that does not write
that header gives no spoofing protection, so only use a mailbox whose provider does (Gmail, Outlook and Fastmail do).
"""
from __future__ import annotations

import email
import imaplib
import re
import smtplib
import ssl
from email import policy
from email.message import EmailMessage
from email.utils import parseaddr

MAX_BYTES = 256 * 1024
MAX_BODY = 4000
MAX_PER_POLL = 10
TIMEOUT = 30
ADDRESS = re.compile(r"^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$")
PREFIX = re.compile(r"^[\x20-\x7e]{1,24}$")
AUTH_FAIL = re.compile(r"\b(spf|dkim|dmarc)\s*=\s*(fail|softfail|permerror|temperror)\b", re.I)


class BotError(Exception):
    pass


def clean_address(value) -> str:
    """A plain lower-case address, or '' when it is not one (no names, no angle brackets, no control characters)."""
    if not isinstance(value, str):
        return ""
    s = value.strip().lower()
    return s if ADDRESS.match(s) else ""


def clean_prefix(value) -> str:
    if not isinstance(value, str) or not PREFIX.match(value) or '"' in value or "\\" in value:
        raise BotError("the subject prefix must be 1 to 24 plain characters, without quotes")
    return value


def _check_host(cfg: dict, what: str) -> tuple[str, int]:
    host, port = cfg.get("host"), cfg.get("port")
    if not isinstance(host, str) or not re.match(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$", host):
        raise BotError(f"{what} host is not valid")
    if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
        raise BotError(f"{what} port is not valid")
    if not isinstance(cfg.get("user"), str) or not cfg["user"] or not isinstance(cfg.get("password"), str) or not cfg["password"]:
        raise BotError(f"{what} user and password are needed")
    return host, port


def _imap(cfg: dict):
    host, port = _check_host(cfg, "IMAP")
    box = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=TIMEOUT)
    try:
        box.login(cfg["user"], cfg["password"])
    except imaplib.IMAP4.error:
        try:
            box.logout()
        except Exception:  # noqa: BLE001 - closing a failed login
            pass
        raise BotError("the mail server refused the login") from None
    return box


def _verdict(msg, rules: list[dict]) -> dict:
    sender = parseaddr(str(msg.get("From", "")))[1].strip().lower()
    subject = str(msg.get("Subject", "")).replace("\r", " ").replace("\n", " ").strip()
    auth = " ".join(str(h) for h in msg.get_all("Authentication-Results", []))
    out = {"from": sender[:200], "subject": subject[:200], "status": "ignored", "reason": "", "rule": ""}
    if not clean_address(sender):
        out["reason"] = "the sender address is not valid"
        return out
    hit = [r for r in rules if sender in [a.lower() for a in r.get("allow", [])] and subject.lower().startswith(str(r.get("prefix", "")).lower())]
    if not hit:
        out["reason"] = "sender is not on the allow-list or the subject has no prefix of a rule"
        return out
    if AUTH_FAIL.search(auth):
        out["reason"] = "the mail server reported a failed spf, dkim or dmarc check"
        return out
    out.update(status="accepted", rule=str(hit[0].get("id", "")))
    return out


def _body(msg) -> str:
    part = msg.get_body(preferencelist=("plain",))
    text = part.get_content() if part is not None else ""
    return str(text).replace("\r\n", "\n").strip()[:MAX_BODY]


def fetch_tasks(cfg: dict, rules: list[dict], limit: int = MAX_PER_POLL) -> list[dict]:
    """Unread mails whose subject has a rule prefix. Returns one dict per mail with status accepted or ignored.

    Only accepted mails carry a body. Nothing is marked as read here (see mark_seen)."""
    prefixes = sorted({clean_prefix(r.get("prefix")) for r in rules})
    if not prefixes:
        return []
    box = _imap(cfg)
    out: list[dict] = []
    try:
        status, _ = box.select(str(cfg.get("mailbox") or "INBOX"), readonly=True)
        if status != "OK":
            raise BotError("that mailbox does not exist")
        uids: list[bytes] = []
        for p in prefixes:
            st, data = box.uid("SEARCH", None, "UNSEEN", "SUBJECT", f'"{p}"')
            if st == "OK" and data and data[0]:
                uids.extend(u for u in data[0].split() if u not in uids)
        for uid in uids[:limit]:
            st, size_data = box.uid("FETCH", uid, "(RFC822.SIZE)")
            m = re.search(rb"RFC822\.SIZE (\d+)", b" ".join(x if isinstance(x, bytes) else b"" for x in (size_data or [])))
            if st != "OK" or not m or int(m.group(1)) > MAX_BYTES:
                out.append({"uid": uid.decode(), "from": "", "subject": "", "status": "ignored", "reason": "the mail is too large", "rule": "", "messageId": ""})
                continue
            st, data = box.uid("FETCH", uid, "(BODY.PEEK[])")
            raw = next((x[1] for x in (data or []) if isinstance(x, tuple)), b"")
            if st != "OK" or not raw:
                continue
            msg = email.message_from_bytes(raw, policy=policy.default)
            v = _verdict(msg, rules)
            v.update(uid=uid.decode(), messageId=str(msg.get("Message-ID", ""))[:300])
            if v["status"] == "accepted":
                v["body"] = _body(msg)
            out.append(v)
    finally:
        try:
            box.logout()
        except Exception:  # noqa: BLE001
            pass
    return out


def mark_seen(cfg: dict, uids: list[str]) -> int:
    ids = [u for u in uids if isinstance(u, str) and u.isdigit()][:50]
    if not ids:
        return 0
    box = _imap(cfg)
    try:
        box.select(str(cfg.get("mailbox") or "INBOX"))
        for u in ids:
            box.uid("STORE", u, "+FLAGS", "(\\Seen)")
    finally:
        try:
            box.logout()
        except Exception:  # noqa: BLE001
            pass
    return len(ids)


def send_reply(cfg: dict, to: str, subject: str, body: str, in_reply_to: str = "") -> None:
    """One answer to one allow-listed address, over TLS (port 465 implicit TLS, otherwise STARTTLS)."""
    host, port = _check_host(cfg, "SMTP")
    rcpt = clean_address(to)
    sender = clean_address(cfg.get("from") or cfg.get("user"))
    if not rcpt or not sender:
        raise BotError("the sender or recipient address is not valid")
    msg = EmailMessage()
    msg["From"], msg["To"] = sender, rcpt
    msg["Subject"] = re.sub(r"[\r\n]+", " ", subject)[:200]
    if in_reply_to and re.match(r"^<[^<>\s]{1,300}>$", in_reply_to):
        msg["In-Reply-To"] = in_reply_to
    msg["Auto-Submitted"] = "auto-replied"
    msg.set_content(str(body)[:20000])
    ctx = ssl.create_default_context()
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=ctx, timeout=TIMEOUT) as s:
                s.login(cfg["user"], cfg["password"])
                s.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=TIMEOUT) as s:
                s.starttls(context=ctx)
                s.login(cfg["user"], cfg["password"])
                s.send_message(msg)
    except smtplib.SMTPAuthenticationError:
        raise BotError("the mail server refused the login") from None
    except (smtplib.SMTPException, OSError) as e:
        raise BotError(f"could not send the reply: {type(e).__name__}") from None


def check_login(cfg: dict, kind: str) -> str:
    """Connects and logs in, nothing else. kind is imap or smtp. Returns a short message."""
    if kind == "imap":
        _imap(cfg).logout()
        return "IMAP login works."
    send_reply_login(cfg)
    return "SMTP login works."


def send_reply_login(cfg: dict) -> None:
    host, port = _check_host(cfg, "SMTP")
    ctx = ssl.create_default_context()
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=ctx, timeout=TIMEOUT) as s:
                s.login(cfg["user"], cfg["password"])
        else:
            with smtplib.SMTP(host, port, timeout=TIMEOUT) as s:
                s.starttls(context=ctx)
                s.login(cfg["user"], cfg["password"])
    except smtplib.SMTPAuthenticationError:
        raise BotError("the mail server refused the login") from None
    except (smtplib.SMTPException, OSError) as e:
        raise BotError(f"could not connect: {type(e).__name__}") from None
