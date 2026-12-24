"""Route, link, data and sitemap checks for the multi-page site (site/). No browser needed."""
import json
import re
import subprocess
import sys
import unittest
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
BASE = "https://julianoalvescode.github.io/jade-agent/"
ROUTES = ["", "desktop/", "cli/", "skills/", "roles/", "docs/", "changelog/", "faq/"]
NAV_ROUTES = ["desktop/", "cli/", "skills/", "roles/", "docs/", "changelog/", "faq/"]


class Page(HTMLParser):
    """Collects what the checks need from one HTML file."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links, self.assets, self.imgs, self.metas, self.h1 = [], [], [], {}, 0
        self.title, self._in_title, self.base, self.lang, self.nav_links = "", False, None, None, []
        self._in_nav = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "html":
            self.lang = a.get("lang")
        elif tag == "base":
            self.base = a.get("href")
        elif tag == "title":
            self._in_title = True
        elif tag == "h1":
            self.h1 += 1
        elif tag == "meta":
            self.metas[a.get("property") or a.get("name")] = a.get("content")
        elif tag == "nav" and a.get("aria-label") == "Main":
            self._in_nav = True
        elif tag == "a" and a.get("href") is not None:
            self.links.append(a["href"])
            if self._in_nav:
                self.nav_links.append(a["href"])
        elif tag == "img":
            self.imgs.append(a)
            self.assets.append(a.get("src", ""))
        elif tag == "script" and a.get("src"):
            self.assets.append(a["src"])
        elif tag == "link" and a.get("href") and a.get("rel") in ("stylesheet", "icon"):
            self.assets.append(a["href"])

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        elif tag == "nav":
            self._in_nav = False

    def handle_data(self, data):
        if self._in_title:
            self.title += data


def parse(path):
    p = Page()
    p.feed(path.read_text(encoding="utf-8"))
    return p


def page_files():
    return [SITE / "index.html"] + [SITE / r / "index.html" for r in ROUTES[1:]] + [SITE / "404.html"]


def resolve(page_path, href, base):
    """Return the file a relative href points to, or None for external, anchor-only and data URLs."""
    if re.match(r"^([a-z][a-z0-9+.-]*:|//|#)", href, re.I):
        return None
    clean = unquote(urlparse(href).path)
    if base:  # 404.html: <base href="/jade-agent/"> makes every link relative to the site root
        target = SITE / clean
    else:
        target = (page_path.parent / clean).resolve()
    if clean == "" or clean.endswith("/"):
        target = target / "index.html"
    return target


class RouteTests(unittest.TestCase):
    def test_every_route_exists(self):
        for route in ROUTES:
            self.assertTrue((SITE / route / "index.html").is_file(), route)
        self.assertTrue((SITE / "404.html").is_file())

    def test_nav_links_resolve_and_mark_the_current_page(self):
        for path in page_files():
            page = parse(path)
            hrefs = [h for h in page.nav_links if not h.startswith("http")]
            for route in NAV_ROUTES:
                self.assertTrue(any(h.endswith(route) for h in hrefs), f"{path.name}: nav lacks {route}")
            for href in hrefs:
                target = resolve(path, href, page.base)
                self.assertTrue(target and target.is_file(), f"{path}: nav link {href}")
            if path != SITE / "404.html":
                self.assertIn('aria-current="page"', path.read_text(encoding="utf-8"), path)

    def test_no_broken_relative_links_or_assets(self):
        for path in page_files():
            page = parse(path)
            for href in page.links + page.assets:
                target = resolve(path, href, page.base)
                if target is None:
                    continue
                self.assertTrue(target.is_file(), f"{path.relative_to(SITE)}: {href} -> {target}")
                self.assertTrue(str(target).startswith(str(SITE.resolve())), f"{path}: {href} leaves site/")

    def test_same_page_anchors_exist(self):
        for path in page_files():
            html = path.read_text(encoding="utf-8")
            ids = set(re.findall(r'\bid="([^"]+)"', html))
            for frag in re.findall(r'href="#([^"]+)"', html):
                self.assertIn(frag, ids, f"{path.name}: #{frag}")

    def test_pages_have_title_description_open_graph_and_one_h1(self):
        titles = []
        for path in page_files():
            page = parse(path)
            name = path.relative_to(SITE)
            self.assertEqual(page.lang, "en", name)
            self.assertTrue(page.title.strip(), name)
            titles.append(page.title.strip())
            self.assertGreater(len(page.metas.get("description") or ""), 50, name)
            for key in ("og:title", "og:description", "og:type", "og:url", "og:image", "viewport"):
                self.assertTrue(page.metas.get(key), f"{name}: {key}")
            self.assertEqual(page.h1, 1, name)
            self.assertIn('<main id="main"', path.read_text(encoding="utf-8"), name)
        self.assertEqual(len(titles), len(set(titles)), "page titles must be unique")

    def test_images_have_dimensions_and_alt_and_lazy_loading(self):
        for path in page_files():
            for img in parse(path).imgs:
                where = f"{path.name}: {img.get('src')}"
                self.assertIn("alt", img, where)
                self.assertTrue(img.get("width", "").isdigit() and img.get("height", "").isdigit(), where)
                if "/assets/" in "/" + img["src"] and img["src"].endswith(".png"):
                    self.assertEqual(img.get("loading"), "lazy", where)

    def test_gallery_links_carry_size_for_the_lightbox(self):
        html = (SITE / "desktop" / "index.html").read_text(encoding="utf-8")
        gallery = re.findall(r"<a href=\"\.\./assets/[^\"]+\" data-lightbox[^>]*>", html)
        self.assertGreaterEqual(len(gallery), 10)
        for tag in gallery:
            for attr in ("data-w", "data-h", "data-caption"):
                self.assertIn(attr, tag)

    def test_404_uses_the_site_base_and_links_back(self):
        page = parse(SITE / "404.html")
        self.assertEqual(page.base, "/jade-agent/")
        for route in ("desktop/", "docs/"):
            self.assertIn(route, page.links)
        self.assertTrue(any(h in ("./", "") for h in page.links))

    def test_sitemap_lists_every_route_and_robots_points_to_it(self):
        sitemap = (SITE / "sitemap.xml").read_text(encoding="utf-8")
        locs = re.findall(r"<loc>([^<]+)</loc>", sitemap)
        self.assertEqual(sorted(locs), sorted(BASE + r for r in ROUTES))
        self.assertNotIn("404", sitemap)
        robots = (SITE / "robots.txt").read_text(encoding="utf-8")
        self.assertIn(f"Sitemap: {BASE}sitemap.xml", robots)
        for route in ROUTES:
            canonical = parse(SITE / route / "index.html").links
            self.assertIsNotNone(canonical)
            self.assertIn(f'<link rel="canonical" href="{BASE}{route}">', (SITE / route / "index.html").read_text(encoding="utf-8"))


class DataTests(unittest.TestCase):
    def load(self, name):
        return json.loads((SITE / "data" / name).read_text(encoding="utf-8"))

    def test_commands_json_matches_the_cli(self):
        data = self.load("commands.json")
        live = json.loads(subprocess.run([sys.executable, "-m", "jade_cli", "commands", "--json"], cwd=ROOT / "cli",
                                         capture_output=True, text=True, encoding="utf-8", check=True).stdout)
        self.assertEqual(data, live, "site/data/commands.json is stale: run python site/build-data.py")
        self.assertGreaterEqual(len(data["commands"]), 10)
        for c in data["commands"]:
            self.assertIn(c["group"], data["groups"])
            self.assertTrue(c["name"] and c["summary"] and c["usage"])

    def test_cli_page_examples_use_real_commands(self):
        names = {c["name"] for c in self.load("commands.json")["commands"]}
        html = (SITE / "cli" / "index.html").read_text(encoding="utf-8")
        block = html[html.index('id="examples"'):]
        used = set(re.findall(r"\$</span> jade ([a-z][a-z-]*)", block))
        flags_ok = {"run", "team", "gate", "doctor", "config"}
        self.assertTrue(flags_ok <= used, used)
        for name in used:
            self.assertIn(name, names, name)

    def test_skills_json_covers_every_skill_file(self):
        data = self.load("skills.json")
        files = sorted(p.parent.name for p in (ROOT / "skills").glob("*/SKILL.md"))
        self.assertGreaterEqual(len(files), 19)
        self.assertEqual(sorted(s["name"] for s in data["skills"]), files)
        for s in data["skills"]:
            self.assertGreater(len(s["description"]), 40, s["name"])
            self.assertIn(s["group"], data["groups"])
            self.assertTrue(s["url"].startswith("https://github.com/julianoalvescode/jade-agent/blob/main/skills/"))

    def test_releases_json_shape(self):
        data = self.load("releases.json")
        self.assertTrue(data["releases"])
        for r in data["releases"]:
            for key in ("tag", "name", "kind", "published", "url", "body", "assets"):
                self.assertIn(key, r)
            self.assertIn(r["kind"], ("desktop", "agent"))
            self.assertTrue(r["url"].startswith("https://github.com/"))
            for a in r["assets"]:
                self.assertTrue(a["url"].startswith("https://github.com/"))
        self.assertTrue(any(r["kind"] == "desktop" for r in data["releases"]))

    def test_docs_json_points_to_copied_files_and_images(self):
        data = self.load("docs.json")
        slugs = [d["slug"] for d in data["docs"]]
        self.assertEqual(len(slugs), len(set(slugs)))
        for d in data["docs"]:
            self.assertTrue((SITE / d["file"]).is_file(), d["file"])
            self.assertEqual((SITE / d["file"]).read_text(encoding="utf-8"), (ROOT / "docs" / f"{d['slug']}.md").read_text(encoding="utf-8"), d["slug"])
        for name, img in data["images"].items():
            self.assertTrue((SITE / img["src"]).is_file(), name)
            self.assertGreater(img["width"], 0)
        # Every top-level guide in docs/ is on the site or deliberately skipped.
        for md in (ROOT / "docs").glob("*.md"):
            self.assertIn(md.stem, slugs, f"docs/{md.name} is not listed in site/build-data.py DOC_ORDER")

    def test_doc_links_between_guides_resolve(self):
        slugs = {d["slug"] for d in self.load("docs.json")["docs"]}
        for slug in slugs:
            text = (ROOT / "docs" / f"{slug}.md").read_text(encoding="utf-8")
            for target in re.findall(r"\]\(([\w/-]+)\.md(?:#[^)]*)?\)", text):
                self.assertIn(target, slugs, f"{slug}.md links to {target}.md")

    def test_build_data_check_passes(self):
        done = subprocess.run([sys.executable, str(SITE / "build-data.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_pages_workflow_deploys_site_folder(self):
        wf = (ROOT / ".github" / "workflows" / "pages.yml").read_text(encoding="utf-8")
        self.assertIn("path: site", wf)


if __name__ == "__main__":
    unittest.main()
