"""Static checks for the docs site (site/). No browser needed."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "site" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "site" / "styles.css").read_text(encoding="utf-8")
VERSION = (ROOT / "VERSION").read_text().strip()


class SiteTests(unittest.TestCase):
    def test_ids_unique_and_anchors_resolve(self):
        ids = re.findall(r'\bid="([^"]+)"', HTML)
        self.assertEqual([i for i in set(ids) if ids.count(i) > 1], [])
        for target in re.findall(r'href="#([^"]+)"', HTML):
            self.assertIn(target, ids, target)
        for target in re.findall(r'aria-controls="([^"]+)"', HTML):
            self.assertIn(target, ids, target)
        for target in re.findall(r'aria-labelledby="([^"]+)"', HTML):
            self.assertIn(target, ids, target)

    def test_cli_section_is_complete(self):
        for text in ("id=\"cli\"", "Your AI,", "UPLINKS", "Claude Code", "Codex", "Kiro", "Gemini CLI", "API key", "claude auth login",
                     "codex login", "kiro-cli login", "scripts\\jade.cmd", "scripts/jade doctor", "--backend", "/backend", "--auto", "--yolo",
                     "--max-cost", "Windows PowerShell", "macOS and Linux"):
            self.assertIn(text, HTML, text)
        self.assertIn('href="#cli">CLI</a>', HTML)  # nav link
        self.assertIn('href="#cli">Get the CLI</a>', HTML)  # hero
        self.assertIn('href="#desktop">Get the app</a>', HTML)  # announce bar

    def test_desktop_section(self):
        for text in ('id="desktop"', "Jade Desktop", "Python 3.10+", "SmartScreen", "github.com/julianoalvescode/jade-agent/releases",
                     "Is there a desktop app?", 'href="#desktop">Desktop</a>', "docs/desktop.md"):
            self.assertIn(text, HTML, text)
        img = re.search(r'<img src="(assets/desktop-[^"]+)" alt="([^"]+)"', HTML)
        self.assertIsNotNone(img)
        self.assertTrue((ROOT / "site" / img.group(1)).is_file())

    def test_faq_answers_the_api_key_login_and_approval_questions(self):
        for q in ("Does Jade need an API key?", "Does Jade read my Claude or ChatGPT login?", "Who approves edits?"):
            self.assertIn(q, HTML, q)

    def test_tabs_follow_the_aria_pattern(self):
        self.assertEqual(len(re.findall(r'role="tab"', HTML)), 5)
        self.assertEqual(len(re.findall(r'role="tabpanel"', HTML)), 5)
        self.assertEqual(len(re.findall(r'role="tablist"', HTML)), 2)

    def test_version_and_no_mojibake(self):
        self.assertIn(f"Jade {VERSION}", HTML)
        self.assertNotIn("Jade 2.1", HTML)
        for bad in ("\u00e2\u20ac", "\u00c3", "\ufffd"):
            self.assertNotIn(bad, HTML)
            self.assertNotIn(bad, CSS)

    def test_terminal_block_is_accessible_and_scrollable(self):
        m = re.search(r'<div class="term-body"[^>]*>', HTML)
        self.assertIsNotNone(m)
        tag = m.group(0)
        self.assertIn('tabindex="0"', tag)
        self.assertIn('aria-label="', tag)
        self.assertIn("overflow-x: auto", CSS)

    def test_reduced_motion_is_respected(self):
        js = (ROOT / "site" / "script.js").read_text(encoding="utf-8")
        self.assertIn("prefers-reduced-motion", js)
        self.assertIn("prefers-reduced-motion", CSS)

    def test_site_texts_match_the_cli(self):
        # The UPLINKS rows on the site come from the CLI; keep the key words in sync with its source.
        src = (ROOT / "cli" / "jade_cli" / "backends.py").read_text(encoding="utf-8")
        for word in ("ONLINE", "OFFLINE", "NOT INSTALLED"):
            self.assertIn(word, src)
            self.assertIn(word, HTML)

    def test_no_external_scripts(self):
        self.assertEqual(re.findall(r'<script[^>]+src="https?://', HTML), [])


if __name__ == "__main__":
    unittest.main()
