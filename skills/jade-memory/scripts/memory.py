#!/usr/bin/env python3
"""Jade project memory stored in SQLite (Python standard library only).

Database: <project>/.jade/memory/memory.db (override with --db or JADE_MEMORY_DB).

Commands:
  init                                  create the database
  where                                 show the project root and database path
  add KIND TITLE --body TEXT --source S add an entry (kinds: project, decision,
                                        lesson, glossary, question, flow, handoff)
  update ID [--title] [--body] [--source]
  supersede ID --by NEW_ID              mark ID as replaced by NEW_ID
  answer ID --decision NEW_ID           close a question with a decision entry
  get ID                                show one entry
  list [--kind K] [--all]               list active entries (--all includes closed)
  search QUERY [--kind K] [--limit N]   full-text search over title and body
  export [--out DIR]                    write one Markdown file per kind
  stats                                 count entries by kind and status

Every entry needs a source. Text that looks like a secret is refused.
"""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

KINDS = ('project', 'decision', 'lesson', 'glossary', 'question', 'flow', 'handoff')
FILES = {
    'project': 'project.md', 'decision': 'decisions.md', 'lesson': 'lessons.md',
    'glossary': 'glossary.md', 'question': 'open-questions.md',
    'flow': 'flows.md', 'handoff': 'handoffs.md',
}
TITLES = {
    'project': 'Project', 'decision': 'Decisions', 'lesson': 'Lessons',
    'glossary': 'Glossary', 'question': 'Open questions',
    'flow': 'Flows', 'handoff': 'Handoffs',
}
SECRET_PATTERNS = [
    re.compile(r'(?i)\b(password|passwd|senha|secret|api[_-]?key|token|bearer)\b\s*[:=]\s*\S{6,}'),
    re.compile(r'(?i)\bbearer\s+[a-z0-9._\-]{20,}'),
    re.compile(r'\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}'),  # JWT
    re.compile(r'\b(ghp|gho|github_pat|glpat|xox[abp])_[A-Za-z0-9_]{16,}'),
    re.compile(r'\bAKIA[0-9A-Z]{16}\b'),
    re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'),
]
SCHEMA = """
CREATE TABLE IF NOT EXISTS entries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  kind          TEXT NOT NULL CHECK (kind IN ('project','decision','lesson','glossary','question','flow','handoff')),
  title         TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  source        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','answered')),
  superseded_by INTEGER REFERENCES entries(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS entries_kind_status ON entries(kind, status);
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  title, body, content='entries', content_rowid='id'
);
CREATE TRIGGER IF NOT EXISTS entries_ai AFTER INSERT ON entries BEGIN
  INSERT INTO entries_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS entries_ad AFTER DELETE ON entries BEGIN
  INSERT INTO entries_fts(entries_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS entries_au AFTER UPDATE ON entries BEGIN
  INSERT INTO entries_fts(entries_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO entries_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
"""


class MemoryError_(ValueError):
    pass


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def project_root(start=None):
    """Root of the project repository: one memory per repository.

    Git worktrees of the same repository share the main checkout's root, so a
    repository with many worktrees keeps a single memory. Outside Git, the nearest
    folder with `.jade/` (or the start folder) is used.
    """
    here = Path(start or Path.cwd()).resolve()
    try:
        common = subprocess.run(
            ['git', '-C', str(here), 'rev-parse', '--path-format=absolute', '--git-common-dir'],
            capture_output=True, text=True, timeout=10, check=True).stdout.strip()
        if common:
            common_path = Path(common).resolve()
            return common_path.parent if common_path.name == '.git' else common_path
    except (OSError, subprocess.SubprocessError):
        pass
    for folder in [here, *here.parents]:
        if (folder / '.jade').is_dir():
            return folder
    return here


def default_db(start=None):
    env = os.environ.get('JADE_MEMORY_DB')
    if env:
        return Path(env)
    return project_root(start) / '.jade' / 'memory' / 'memory.db'


def migrate(conn):
    """Rebuild `entries` when an older database lacks the newer kinds."""
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'entries'").fetchone()
    if not row or "'handoff'" in row[0]:
        return
    conn.executescript("""
    PRAGMA foreign_keys = OFF;
    DROP TRIGGER IF EXISTS entries_ai; DROP TRIGGER IF EXISTS entries_ad; DROP TRIGGER IF EXISTS entries_au;
    DROP TABLE IF EXISTS entries_fts;
    ALTER TABLE entries RENAME TO entries_old;
    """)
    conn.executescript(SCHEMA)
    conn.executescript("""
    INSERT INTO entries (id, kind, title, body, source, status, superseded_by, created_at, updated_at)
      SELECT id, kind, title, body, source, status, superseded_by, created_at, updated_at FROM entries_old;
    DROP TABLE entries_old;
    INSERT INTO entries_fts(entries_fts) VALUES ('rebuild');
    PRAGMA foreign_keys = ON;
    """)
    conn.commit()


def connect(db_path):
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    migrate(conn)
    conn.execute('PRAGMA foreign_keys = ON')
    conn.executescript(SCHEMA)
    return conn


def check_text(*values):
    for value in values:
        if value and any(p.search(value) for p in SECRET_PATTERNS):
            raise MemoryError_('Refused: the text looks like a secret or token. Memory never stores secrets.')


def require(value, name):
    if not value or not str(value).strip():
        raise MemoryError_(f'{name} is required.')
    return str(value).strip()


def row_dict(row):
    return dict(row) if row else None


def add(conn, kind, title, body='', source=''):
    if kind not in KINDS:
        raise MemoryError_(f'Unknown kind {kind!r}. Use one of: {", ".join(KINDS)}.')
    title = require(title, 'title')
    source = require(source, 'source')
    check_text(title, body, source)
    duplicate = conn.execute(
        "SELECT id FROM entries WHERE kind = ? AND lower(title) = lower(?) AND status = 'active'",
        (kind, title)).fetchone()
    if duplicate:
        raise MemoryError_(f'An active {kind} entry with this title exists (id {duplicate["id"]}). Update it instead.')
    stamp = now()
    cur = conn.execute(
        'INSERT INTO entries (kind, title, body, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        (kind, title, body or '', source, stamp, stamp))
    conn.commit()
    return get(conn, cur.lastrowid)


def get(conn, entry_id):
    row = conn.execute('SELECT * FROM entries WHERE id = ?', (entry_id,)).fetchone()
    if not row:
        raise MemoryError_(f'No entry with id {entry_id}.')
    return row_dict(row)


def update(conn, entry_id, title=None, body=None, source=None):
    entry = get(conn, entry_id)
    check_text(title, body, source)
    fields = {'title': title, 'body': body, 'source': source}
    fields = {k: v for k, v in fields.items() if v is not None}
    if not fields:
        raise MemoryError_('Nothing to update.')
    if 'source' in fields:
        fields['source'] = require(fields['source'], 'source')
    fields['updated_at'] = now()
    sets = ', '.join(f'{k} = ?' for k in fields)
    conn.execute(f'UPDATE entries SET {sets} WHERE id = ?', (*fields.values(), entry['id']))
    conn.commit()
    return get(conn, entry_id)


def supersede(conn, entry_id, by_id):
    old, new = get(conn, entry_id), get(conn, by_id)
    if old['id'] == new['id']:
        raise MemoryError_('An entry cannot supersede itself.')
    conn.execute("UPDATE entries SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?",
                 (new['id'], now(), old['id']))
    conn.commit()
    return get(conn, entry_id)


def answer(conn, question_id, decision_id):
    question, decision = get(conn, question_id), get(conn, decision_id)
    if question['kind'] != 'question' or decision['kind'] != 'decision':
        raise MemoryError_('answer links a question entry to a decision entry.')
    conn.execute("UPDATE entries SET status = 'answered', superseded_by = ?, updated_at = ? WHERE id = ?",
                 (decision['id'], now(), question['id']))
    conn.commit()
    return get(conn, question_id)


def list_entries(conn, kind=None, include_closed=False):
    sql, args = 'SELECT * FROM entries WHERE 1 = 1', []
    if kind:
        sql += ' AND kind = ?'; args.append(kind)
    if not include_closed:
        sql += " AND status = 'active'"
    sql += ' ORDER BY kind, updated_at DESC, id DESC'
    return [row_dict(r) for r in conn.execute(sql, args)]


def search(conn, query, kind=None, limit=20):
    terms = [t for t in re.findall(r'\w+', query, re.UNICODE) if t]
    if not terms:
        return []
    fts = ' '.join(f'"{t}"*' for t in terms)
    sql = ("SELECT e.* FROM entries_fts f JOIN entries e ON e.id = f.rowid "
           "WHERE entries_fts MATCH ? AND e.status = 'active'")
    args = [fts]
    if kind:
        sql += ' AND e.kind = ?'; args.append(kind)
    sql += ' ORDER BY bm25(entries_fts) LIMIT ?'; args.append(int(limit))
    return [row_dict(r) for r in conn.execute(sql, args)]


def export(conn, out_dir):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for kind in KINDS:
        rows = list_entries(conn, kind, include_closed=True)
        lines = [f'# {TITLES[kind]}', '', '<!-- Generated from memory.db by jade-memory; edit through scripts/memory.py. -->', '']
        active = [r for r in rows if r['status'] == 'active']
        closed = [r for r in rows if r['status'] != 'active']
        for r in active:
            lines += [f'## {r["title"]}', '']
            if r['body']:
                lines += [r['body'], '']
            lines += [f'- Source: {r["source"]}', f'- Updated: {r["updated_at"][:10]} (id {r["id"]})', '']
        if closed:
            lines += ['## Archive', '']
            for r in closed:
                lines.append(f'- {r["title"]} — {r["status"]} by id {r["superseded_by"]} ({r["updated_at"][:10]}, id {r["id"]})')
            lines.append('')
        path = out_dir / FILES[kind]
        path.write_text('\n'.join(lines), encoding='utf-8', newline='\n')
        written.append(str(path))
    return written


def stats(conn):
    rows = conn.execute('SELECT kind, status, COUNT(*) AS n FROM entries GROUP BY kind, status ORDER BY kind, status')
    return [row_dict(r) for r in rows]


def build_parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--db', type=Path, help='Database path (default: <project>/.jade/memory/memory.db)')
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('init')
    sub.add_parser('where')
    a = sub.add_parser('add'); a.add_argument('kind', choices=KINDS); a.add_argument('title')
    a.add_argument('--body', default=''); a.add_argument('--source', required=True)
    u = sub.add_parser('update'); u.add_argument('id', type=int)
    u.add_argument('--title'); u.add_argument('--body'); u.add_argument('--source')
    s = sub.add_parser('supersede'); s.add_argument('id', type=int); s.add_argument('--by', type=int, required=True)
    q = sub.add_parser('answer'); q.add_argument('id', type=int); q.add_argument('--decision', type=int, required=True)
    g = sub.add_parser('get'); g.add_argument('id', type=int)
    l = sub.add_parser('list'); l.add_argument('--kind', choices=KINDS); l.add_argument('--all', action='store_true')
    f = sub.add_parser('search'); f.add_argument('query'); f.add_argument('--kind', choices=KINDS)
    f.add_argument('--limit', type=int, default=20)
    e = sub.add_parser('export'); e.add_argument('--out', type=Path)
    sub.add_parser('stats')
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    db = args.db or default_db()
    if args.cmd == 'where':
        print(json.dumps({'project_root': str(project_root()), 'db': str(db),
                          'override': bool(args.db or os.environ.get('JADE_MEMORY_DB'))}, indent=2))
        return 0
    try:
        conn = connect(db)
        if args.cmd == 'init':
            result = {'project_root': str(project_root()), 'db': str(db)}
        elif args.cmd == 'add':
            result = add(conn, args.kind, args.title, args.body, args.source)
        elif args.cmd == 'update':
            result = update(conn, args.id, args.title, args.body, args.source)
        elif args.cmd == 'supersede':
            result = supersede(conn, args.id, args.by)
        elif args.cmd == 'answer':
            result = answer(conn, args.id, args.decision)
        elif args.cmd == 'get':
            result = get(conn, args.id)
        elif args.cmd == 'list':
            result = list_entries(conn, args.kind, args.all)
        elif args.cmd == 'search':
            result = search(conn, args.query, args.kind, args.limit)
        elif args.cmd == 'export':
            result = export(conn, args.out or Path(db).parent)
        else:
            result = stats(conn)
    except (MemoryError_, sqlite3.Error) as error:
        print('jade-memory: ' + str(error), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
