# The website

The site at https://julianoalvescode.github.io/jade-agent/ is plain HTML, CSS and JavaScript in `site/`. There is no build step and no runtime dependency. `.github/workflows/pages.yml` uploads the `site/` folder on every push to `main` that touches it.

## Routes

Each route is a folder with an `index.html`, so the URLs are clean and every link is relative. That keeps the site working under the `/jade-agent/` base path.

| Route | What it shows |
| --- | --- |
| `/` | Short landing page: hero, what Jade is, highlights, install, links to every route |
| `/desktop/` | Jade Desktop: downloads per system, feature tour, screenshot gallery with a lightbox |
| `/cli/` | Install steps, a recorded session, the five backends, a searchable command table |
| `/skills/` | Every skill with its description, searchable and filterable |
| `/roles/` | The team lifecycle, risk levels, roles and evidence states |
| `/docs/` | The guides in `docs/`, rendered in the browser (`?doc=cli`) |
| `/changelog/` | Release notes from GitHub Releases |
| `/faq/` | Questions and answers |
| `404.html` | GitHub Pages custom 404 page, with links back |

`sitemap.xml` lists the routes (not the 404 page) and `robots.txt` points to it. Add a route in three places: the folder, the nav in every page, and `sitemap.xml`. The tests in `tests/test_site_routes.py` fail when one is missing.

## Data files

Pages read static JSON from `site/data/`. Regenerate it with the standard library script:

```
python site/build-data.py             # commands, skills, docs and releases
python site/build-data.py --offline   # skip releases (no gh needed)
python site/build-data.py --check     # exit 1 when the committed data is stale
```

| File | Source |
| --- | --- |
| `site/data/commands.json` | `python -m jade_cli commands --json`, run in `cli/` |
| `site/data/skills.json` | the frontmatter of `skills/*/SKILL.md` |
| `site/data/releases.json` | `gh release list` and `gh release view`, plus `git tag` |
| `site/data/docs.json` and `site/data/docs/` | copies of `docs/*.md`, listed in `DOC_ORDER` in the script |

Commit the regenerated files. A new guide in `docs/` must be added to `DOC_ORDER`, or a test fails. The desktop page and the changelog also ask the GitHub API for newer releases in the browser, and keep the committed data when that fails.

## Docs renderer

`site/pages.js` renders Markdown by building DOM nodes. It escapes everything and never parses HTML from the file, from the data files or from the API. It supports headings with anchors, lists, tables, code blocks, quotes, links and images. Links to other guides become `?doc=` links, and any other relative link points to GitHub.

## Check a change

```
python -m unittest tests.test_site tests.test_site_routes
```

To try the pages with the real base path, serve a folder that holds `site/` as `jade-agent/` and open `/jade-agent/`.
