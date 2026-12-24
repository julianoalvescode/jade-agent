"""Static checks for the docs site (site/): content of each page. No browser needed.

Route, link, data and sitemap checks live in test_site_routes.py.
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
CSS = (SITE / "styles.css").read_text(encoding="utf-8")
VERSION = (ROOT / "VERSION").read_text().strip()
PAGES = {
    "home": SITE / "index.html",
    "desktop": SITE / "desktop" / "index.html",
    "cli": SITE / "cli" / "index.html",
    "skills": SITE / "skills" / "index.html",
    "roles": SITE / "roles" / "index.html",
    "docs": SITE / "docs" / "index.html",
    "changelog": SITE / "changelog" / "index.html",
    "faq": SITE / "faq" / "index.html",
    "404": SITE / "404.html",
}
HTML = {name: path.read_text(encoding="utf-8") for name, path in PAGES.items()}


class SiteTests(unittest.TestCase):
    def test_ids_unique_and_anchors_resolve(self):
        for name, html in HTML.items():
            ids = re.findall(r'\bid="([^"]+)"', html)
            self.assertEqual([i for i in set(ids) if ids.count(i) > 1], [], name)
            targets = re.findall(r'href="#([^"]+)"', html)
            targets += re.findall(r'aria-controls="([^"]+)"', html)
            targets += re.findall(r'aria-labelledby="([^"]+)"', html)
            for target in targets:
                self.assertIn(target, ids, f"{name}: {target}")

    def test_cli_page_is_complete(self):
        html = HTML["cli"]
        for text in ("UPLINKS", "Claude Code", "Codex", "Kiro", "Gemini CLI", "API key", "claude auth login",
                     "codex login", "kiro-cli login", "scripts\\jade.cmd", "scripts/jade doctor", "--backend", "/backend", "--auto", "--yolo",
                     "--max-cost", "Windows PowerShell", "macOS and Linux", "data-commands"):
            self.assertIn(text, html, text)

    def test_home_links_to_the_other_routes(self):
        for href in ("desktop/", "cli/", "skills/", "roles/", "docs/", "changelog/"):
            self.assertIn(f'href="{href}"', HTML["home"], href)
        self.assertIn("Get Jade Desktop", HTML["home"])

    def test_desktop_page(self):
        html = HTML["desktop"]
        for text in ("Jade Desktop", "Python 3.10+", "SmartScreen", "github.com/julianoalvescode/jade-agent/releases", "data-downloads",
                     "data-release-meta", "data-lightbox", "doc=desktop"):
            self.assertIn(text, html, text)
        for section in ("projects", "editor", "agents", "review", "mcp", "gateway", "reports", "usage", "environments", "themes", "gallery"):
            self.assertIn(f'id="{section}"', html, section)
        shots = sorted(p.name for p in (SITE / "assets").glob("desktop-*.png"))
        self.assertGreaterEqual(len(shots), 10)
        for name in shots:
            self.assertIn(f"assets/{name}", html, name)

    def test_faq_answers_the_api_key_login_and_approval_questions(self):
        for q in ("Does Jade need an API key?", "Does Jade read my Claude or ChatGPT login?", "Who approves edits?", "Is there a desktop app?"):
            self.assertIn(q, HTML["faq"], q)

    def test_tabs_follow_the_aria_pattern(self):
        home, cli = HTML["home"], HTML["cli"]
        self.assertEqual(len(re.findall(r'role="tab"', home)), 3)
        self.assertEqual(len(re.findall(r'role="tabpanel"', home)), 3)
        self.assertEqual(len(re.findall(r'role="tablist"', home)), 1)
        self.assertEqual(len(re.findall(r'role="tab"', cli)), 2)
        self.assertEqual(len(re.findall(r'role="tabpanel"', cli)), 2)
        self.assertEqual(len(re.findall(r'role="tablist"', cli)), 1)

    def test_version_and_no_mojibake(self):
        for name, html in HTML.items():
            if name in ("home", "faq", "desktop", "cli", "skills", "roles", "docs", "changelog", "404"):
                self.assertIn(f"Jade {VERSION}", html, name)
            self.assertNotIn("Jade 2.1", html)
            for bad in ("\u00e2\u20ac", "\u00c3", "\ufffd"):
                self.assertNotIn(bad, html, name)
        for bad in ("\u00e2\u20ac", "\u00c3", "\ufffd"):
            self.assertNotIn(bad, CSS)

    def test_terminal_blocks_are_accessible_and_scrollable(self):
        for name in ("home", "cli"):
            tags = re.findall(r'<div class="term-body"[^>]*>', HTML[name])
            if name == "home":
                self.assertEqual(tags, [])
                continue
            self.assertGreaterEqual(len(tags), 2)
            for tag in tags:
                self.assertIn('tabindex="0"', tag)
                self.assertIn('aria-label="', tag)
        self.assertIn("overflow-x: auto", CSS)

    def test_reduced_motion_is_respected(self):
        js = (SITE / "script.js").read_text(encoding="utf-8")
        self.assertIn("prefers-reduced-motion", js)
        self.assertIn("prefers-reduced-motion", CSS)

    def test_site_texts_match_the_cli(self):
        # The UPLINKS rows on the site come from the CLI; keep the key words in sync with its source.
        src = (ROOT / "cli" / "jade_cli" / "backends.py").read_text(encoding="utf-8")
        for word in ("ONLINE", "OFFLINE", "NOT INSTALLED"):
            self.assertIn(word, src)
            self.assertIn(word, HTML["cli"])

    def test_no_external_scripts(self):
        for name, html in HTML.items():
            self.assertEqual(re.findall(r'<script[^>]+src="https?://', html), [], name)

    def test_pages_js_never_writes_html_strings(self):
        js = (SITE / "pages.js").read_text(encoding="utf-8")
        for banned in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("):
            self.assertNotIn(banned, js, banned)


if __name__ == "__main__":
    unittest.main()
