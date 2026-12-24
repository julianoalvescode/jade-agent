"""Tests for cli/jade_cli/bots.py (mail side of Jade Bots) with imaplib and smtplib mocked: no network."""
import io
import json
import smtplib
import sys
import unittest
from email.message import EmailMessage
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import bots, serve  # noqa: E402

CFG = {"host": "imap.example.com", "port": 993, "user": "bot@example.com", "password": "pw", "mailbox": "INBOX"}
SMTP = {"host": "smtp.example.com", "port": 465, "user": "bot@example.com", "password": "pw", "from": "bot@example.com"}
RULES = [{"id": "r1", "allow": ["boss@example.com"], "prefix": "[jade]"}]


def mail(frm="boss@example.com", subject="[jade] fix the footer", body="Please fix it.", auth=None):
    m = EmailMessage()
    m["From"], m["To"], m["Subject"], m["Message-ID"] = frm, "bot@example.com", subject, "<abc@example.com>"
    if auth:
        m["Authentication-Results"] = auth
    m.set_content(body)
    return m.as_bytes()


class FakeImap:
    """One mailbox: uid -> raw bytes. Records every call so a test can see that nothing was marked read."""
    def __init__(self, mails, login_ok=True):
        self.mails, self.calls, self.login_ok = mails, [], login_ok

    def login(self, user, password):
        self.calls.append(("login", user))
        if not self.login_ok:
            import imaplib
            raise imaplib.IMAP4.error("bad")

    def select(self, box, readonly=False):
        self.calls.append(("select", box, readonly))
        return "OK", [b"1"]

    def uid(self, cmd, *a):
        self.calls.append((cmd, *a))
        if cmd == "SEARCH":
            return "OK", [b" ".join(str(u).encode() for u in self.mails)]
        if cmd == "FETCH" and "RFC822.SIZE" in a[1]:
            return "OK", [f"{a[0].decode()} (UID {a[0].decode()} RFC822.SIZE {len(self.mails[int(a[0])])})".encode()]
        if cmd == "FETCH":
            return "OK", [(b"1 (BODY[] {10}", self.mails[int(a[0])]), b")"]
        return "OK", [b""]

    def logout(self):
        self.calls.append(("logout",))


class Fetch(unittest.TestCase):
    def run_fetch(self, mails, rules=RULES):
        fake = FakeImap(mails)
        with mock.patch.object(bots.imaplib, "IMAP4_SSL", return_value=fake) as ctor:
            out = bots.fetch_tasks(CFG, rules)
        return out, fake, ctor

    def test_allow_listed_sender_with_prefix_is_accepted(self):
        out, fake, ctor = self.run_fetch({1: mail()})
        self.assertEqual(out[0]["status"], "accepted")
        self.assertEqual(out[0]["body"], "Please fix it.")
        self.assertEqual(out[0]["rule"], "r1")
        self.assertIn("ssl_context", ctor.call_args.kwargs)  # TLS with certificate checks
        self.assertIn(("select", "INBOX", True), fake.calls)  # read-only: nothing is marked as read by polling
        self.assertFalse([c for c in fake.calls if c[0] == "STORE"])

    def test_other_sender_is_ignored_and_has_no_body(self):
        out, _, _ = self.run_fetch({1: mail(frm="stranger@evil.test")})
        self.assertEqual(out[0]["status"], "ignored")
        self.assertNotIn("body", out[0])

    def test_display_name_cannot_fake_the_address(self):
        out, _, _ = self.run_fetch({1: mail(frm='"boss@example.com" <stranger@evil.test>')})
        self.assertEqual(out[0]["status"], "ignored")

    def test_wrong_prefix_is_ignored(self):
        out, _, _ = self.run_fetch({1: mail(subject="hello [jade]")})
        self.assertEqual(out[0]["status"], "ignored")

    def test_failed_spf_or_dkim_is_ignored(self):
        out, _, _ = self.run_fetch({1: mail(auth="mx.example.com; spf=fail smtp.mailfrom=example.com; dkim=pass")})
        self.assertEqual(out[0]["status"], "ignored")
        self.assertIn("spf", out[0]["reason"])
        out, _, _ = self.run_fetch({1: mail(auth="mx.example.com; spf=pass; dkim=pass")})
        self.assertEqual(out[0]["status"], "accepted")

    def test_big_mail_is_not_downloaded(self):
        out, fake, _ = self.run_fetch({1: mail(body="x" * (bots.MAX_BYTES + 10))})
        self.assertEqual(out[0]["status"], "ignored")
        self.assertFalse([c for c in fake.calls if c[0] == "FETCH" and "BODY.PEEK[]" in c[2]])

    def test_login_failure_is_a_short_error(self):
        fake = FakeImap({}, login_ok=False)
        with mock.patch.object(bots.imaplib, "IMAP4_SSL", return_value=fake):
            with self.assertRaises(bots.BotError) as cm:
                bots.fetch_tasks(CFG, RULES)
        self.assertNotIn("pw", str(cm.exception))

    def test_bad_prefix_and_host_are_refused(self):
        with self.assertRaises(bots.BotError):
            bots.fetch_tasks(CFG, [{"allow": ["a@b.co"], "prefix": '"] OR ALL'}])
        with self.assertRaises(bots.BotError):
            bots.fetch_tasks({**CFG, "host": "x y"}, RULES)

    def test_mark_seen_only_digits(self):
        fake = FakeImap({})
        with mock.patch.object(bots.imaplib, "IMAP4_SSL", return_value=fake):
            self.assertEqual(bots.mark_seen(CFG, ["12", "1;DELETE", "x"]), 1)
        self.assertEqual([c for c in fake.calls if c[0] == "STORE"], [("STORE", "12", "+FLAGS", "(\\Seen)")])


class Reply(unittest.TestCase):
    def test_sends_one_message_over_implicit_tls(self):
        smtp = mock.MagicMock()
        smtp.__enter__.return_value = smtp
        with mock.patch.object(bots.smtplib, "SMTP_SSL", return_value=smtp) as ctor:
            bots.send_reply(SMTP, "Boss@Example.com", "Re: [jade] fix\r\nBcc: x@y.zz", "Done. PR: https://example.com/pr/1", "<abc@example.com>")
        self.assertIn("context", ctor.call_args.kwargs)
        sent = smtp.send_message.call_args.args[0]
        self.assertEqual(sent["To"], "boss@example.com")
        self.assertNotIn("Bcc", sent)
        self.assertEqual(sent["In-Reply-To"], "<abc@example.com>")
        smtp.login.assert_called_once_with("bot@example.com", "pw")

    def test_starttls_on_587(self):
        smtp = mock.MagicMock()
        smtp.__enter__.return_value = smtp
        with mock.patch.object(bots.smtplib, "SMTP", return_value=smtp):
            bots.send_reply({**SMTP, "port": 587}, "boss@example.com", "s", "b")
        smtp.starttls.assert_called_once()

    def test_bad_recipient_and_auth_error(self):
        with self.assertRaises(bots.BotError):
            bots.send_reply(SMTP, "a@b.co\nBcc: c@d.co", "s", "b")
        smtp = mock.MagicMock()
        smtp.__enter__.return_value = smtp
        smtp.login.side_effect = smtplib.SMTPAuthenticationError(535, b"no")
        with mock.patch.object(bots.smtplib, "SMTP_SSL", return_value=smtp):
            with self.assertRaises(bots.BotError) as cm:
                bots.send_reply(SMTP, "boss@example.com", "s", "b")
        self.assertNotIn("pw", str(cm.exception))


class Requests(unittest.TestCase):
    def test_poll_request_validates_rules(self):
        out = io.StringIO()
        srv = serve.Server(io.StringIO(), out)
        srv.handle({"id": 1, "type": "bots_poll", "imap": CFG, "rules": [{"allow": [], "prefix": "[jade]"}]})
        self.assertEqual(json.loads(out.getvalue().strip().splitlines()[-1])["event"], "error")
        out.truncate(0)
        out.seek(0)
        fake = FakeImap({1: mail()})
        with mock.patch.object(bots.imaplib, "IMAP4_SSL", return_value=fake):
            srv.handle({"id": 2, "type": "bots_poll", "imap": CFG, "rules": RULES})
        reply = json.loads(out.getvalue().strip().splitlines()[-1])
        self.assertEqual(reply["mails"][0]["status"], "accepted")
        self.assertNotIn("pw", out.getvalue())


if __name__ == "__main__":
    unittest.main()
