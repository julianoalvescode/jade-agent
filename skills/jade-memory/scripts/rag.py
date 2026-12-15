#!/usr/bin/env python3
"""Jade RAG: index project knowledge into SQLite and retrieve the best passages.

Lexical retrieval (SQLite FTS5, BM25 ranking), Python standard library only.
One index per repository: <repo>/.jade/memory/memory.db, shared by all Git
worktrees of that repository (override with --db or JADE_MEMORY_DB).
Only files inside the repository are indexed; paths are stored relative to it.

Commands:
  ingest PATH... [--tag T] [--max-kb N]   index files or folders (re-indexes only changed files)
  retrieve QUERY [--k N] [--tag T]        top passages with path, line range and score
  context QUERY [--k N] [--tag T]         same, as a Markdown block ready to cite
  forget PATH...                          remove indexed files under these paths
  sources [--tag T]                       list indexed files
  stats                                   documents, chunks and tags

Only text files are indexed. Secret-like content, .env files, lockfiles,
binaries and build folders are skipped.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from memory import SECRET_PATTERNS, default_db, project_root  # noqa: E402

TEXT_EXT = {'.md', '.mdx', '.txt', '.rst', '.adoc', '.json', '.yaml', '.yml', '.toml',
            '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.java', '.kt', '.go',
            '.cs', '.sql', '.graphql', '.gql', '.html', '.css', '.scss', '.feature', '.csv'}
SKIP_DIRS = {'.git', 'node_modules', 'dist', 'build', 'coverage', '.next', 'out', 'target',
             '.venv', 'venv', '__pycache__', '.jade', 'playwright-report', 'test-results'}
SKIP_FILES = re.compile(r'(^\.env(\..*)?$|lock\.json$|\.lock$|^pnpm-lock\.yaml$|\.min\.(js|css)$)', re.I)
CHUNK_LINES = 40
OVERLAP = 8

SCHEMA = """
CREATE TABLE IF NOT EXISTS rag_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,
  tag TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL,
  lines INTEGER NOT NULL,
  indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rag_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES rag_documents(id) ON DELETE CASCADE,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rag_chunks_doc ON rag_chunks(document_id);
CREATE VIRTUAL TABLE IF NOT EXISTS rag_chunks_fts USING fts5(
  heading, text, content='rag_chunks', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS rag_chunks_ai AFTER INSERT ON rag_chunks BEGIN
  INSERT INTO rag_chunks_fts(rowid, heading, text) VALUES (new.id, new.heading, new.text);
END;
CREATE TRIGGER IF NOT EXISTS rag_chunks_ad AFTER DELETE ON rag_chunks BEGIN
  INSERT INTO rag_chunks_fts(rag_chunks_fts, rowid, heading, text) VALUES ('delete', old.id, old.heading, old.text);
END;
"""


def connect(db_path):
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    conn.executescript(SCHEMA)
    return conn


def inside(path, root):
    try:
        path.resolve().relative_to(root)
        return True
    except ValueError:
        return False


def rel(path, root):
    return path.resolve().relative_to(root).as_posix()


def iter_files(paths, max_bytes, project, report):
    for raw in paths:
        root = Path(raw).resolve()
        if not inside(root, project):
            report['outside_project'] += 1
            continue
        candidates = [root] if root.is_file() else (
            p for p in root.rglob('*') if p.is_file() and not (set(p.relative_to(root).parts[:-1]) & SKIP_DIRS))
        for path in candidates:
            if path.suffix.lower() not in TEXT_EXT or SKIP_FILES.search(path.name):
                continue
            if path.stat().st_size > max_bytes:
                continue
            yield path


def read_text(path):
    data = path.read_bytes()
    if b'\0' in data[:4096]:
        return None
    try:
        return data.decode('utf-8')
    except UnicodeDecodeError:
        return data.decode('latin-1')


def chunk(lines, path):
    """Split by Markdown headings when present, otherwise by fixed line windows."""
    is_md = path.suffix.lower() in {'.md', '.mdx', '.rst', '.adoc', '.txt'}
    chunks, heading, start = [], '', 0
    if is_md:
        sections = []
        for i, line in enumerate(lines):
            if re.match(r'^#{1,6}\s', line) and i > start:
                sections.append((start, i, heading))
                start = i
            if re.match(r'^#{1,6}\s', line):
                heading = line.lstrip('#').strip()
        sections.append((start, len(lines), heading))
    else:
        sections = [(0, len(lines), '')]
    for s, e, h in sections:
        i = s
        while i < e:
            j = min(i + CHUNK_LINES, e)
            text = '\n'.join(lines[i:j]).strip()
            if text:
                chunks.append((i + 1, j, h, text))
            if j == e:
                break
            i = j - OVERLAP
    return chunks


def has_secret(text):
    return any(p.search(text) for p in SECRET_PATTERNS)


def ingest(conn, paths, tag='', max_kb=512, root=None):
    project = Path(root or project_root()).resolve()
    report = {'project_root': str(project), 'indexed': 0, 'unchanged': 0, 'skipped_secret': 0,
              'skipped_binary': 0, 'outside_project': 0, 'chunks': 0}
    for path in iter_files(paths, max_kb * 1024, project, report):
        text = read_text(path)
        if text is None:
            report['skipped_binary'] += 1
            continue
        if has_secret(text):
            report['skipped_secret'] += 1
            continue
        sha = hashlib.sha256(text.encode('utf-8')).hexdigest()
        key = rel(path, project)
        row = conn.execute('SELECT id, sha256 FROM rag_documents WHERE path = ?', (key,)).fetchone()
        if row and row['sha256'] == sha:
            report['unchanged'] += 1
            continue
        if row:
            conn.execute('DELETE FROM rag_chunks WHERE document_id = ?', (row['id'],))
            conn.execute('DELETE FROM rag_documents WHERE id = ?', (row['id'],))
        lines = text.splitlines()
        cur = conn.execute('INSERT INTO rag_documents (path, tag, sha256, lines) VALUES (?, ?, ?, ?)',
                           (key, tag, sha, len(lines)))
        pieces = chunk(lines, path)
        conn.executemany(
            'INSERT INTO rag_chunks (document_id, start_line, end_line, heading, text) VALUES (?, ?, ?, ?, ?)',
            [(cur.lastrowid, s, e, h, t) for s, e, h, t in pieces])
        report['indexed'] += 1
        report['chunks'] += len(pieces)
    conn.commit()
    return report


def fts_query(query):
    terms = [t for t in re.findall(r'\w+', query, re.UNICODE) if len(t) > 1]
    return ' OR '.join(f'"{t}"*' for t in terms)


def retrieve(conn, query, k=5, tag=None):
    q = fts_query(query)
    if not q:
        return []
    sql = ("SELECT d.path, d.tag, c.start_line, c.end_line, c.heading, c.text, "
           "bm25(rag_chunks_fts, 2.0, 1.0) AS score "
           "FROM rag_chunks_fts f JOIN rag_chunks c ON c.id = f.rowid "
           "JOIN rag_documents d ON d.id = c.document_id WHERE rag_chunks_fts MATCH ?")
    args = [q]
    if tag:
        sql += ' AND d.tag = ?'
        args.append(tag)
    sql += ' ORDER BY score LIMIT ?'
    args.append(int(k))
    return [dict(r) for r in conn.execute(sql, args)]


def context(conn, query, k=5, tag=None):
    hits = retrieve(conn, query, k, tag)
    if not hits:
        return f'No indexed passage matches: {query}'
    parts = [f'Retrieved {len(hits)} passage(s) for: {query}', '']
    for n, h in enumerate(hits, 1):
        where = f'{h["path"]}:{h["start_line"]}-{h["end_line"]}'
        title = f' — {h["heading"]}' if h['heading'] else ''
        parts += [f'[{n}] {where}{title}', '```', h['text'], '```', '']
    return '\n'.join(parts)


def forget(conn, paths, root=None):
    project = Path(root or project_root()).resolve()
    removed = 0
    for raw in paths:
        target = Path(raw)
        if not target.is_absolute():
            target = Path.cwd() / target
        if not inside(target, project):
            continue
        prefix = rel(target, project)
        rows = conn.execute("SELECT id FROM rag_documents WHERE path = ? OR path LIKE ?",
                            (prefix, prefix.rstrip('/') + '/%')).fetchall()
        for row in rows:
            conn.execute('DELETE FROM rag_chunks WHERE document_id = ?', (row['id'],))
            conn.execute('DELETE FROM rag_documents WHERE id = ?', (row['id'],))
            removed += 1
    conn.commit()
    return {'removed': removed}


def sources(conn, tag=None):
    sql, args = 'SELECT path, tag, lines, indexed_at FROM rag_documents', []
    if tag:
        sql += ' WHERE tag = ?'
        args.append(tag)
    return [dict(r) for r in conn.execute(sql + ' ORDER BY path', args)]


def stats(conn):
    docs = conn.execute('SELECT COUNT(*) FROM rag_documents').fetchone()[0]
    chunks = conn.execute('SELECT COUNT(*) FROM rag_chunks').fetchone()[0]
    tags = [dict(r) for r in conn.execute(
        "SELECT tag, COUNT(*) AS documents FROM rag_documents GROUP BY tag ORDER BY tag")]
    return {'documents': docs, 'chunks': chunks, 'tags': tags}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--db', type=Path)
    sub = p.add_subparsers(dest='cmd', required=True)
    i = sub.add_parser('ingest'); i.add_argument('paths', nargs='+')
    i.add_argument('--tag', default=''); i.add_argument('--max-kb', type=int, default=512)
    for name in ('retrieve', 'context'):
        r = sub.add_parser(name); r.add_argument('query'); r.add_argument('--k', type=int, default=5)
        r.add_argument('--tag')
    f = sub.add_parser('forget'); f.add_argument('paths', nargs='+')
    s = sub.add_parser('sources'); s.add_argument('--tag')
    sub.add_parser('stats')
    args = p.parse_args(argv)
    try:
        conn = connect(args.db or default_db())
        if args.cmd == 'ingest':
            out = ingest(conn, args.paths, args.tag, args.max_kb)
        elif args.cmd == 'retrieve':
            out = retrieve(conn, args.query, args.k, args.tag)
        elif args.cmd == 'context':
            print(context(conn, args.query, args.k, args.tag))
            return 0
        elif args.cmd == 'forget':
            out = forget(conn, args.paths)
        elif args.cmd == 'sources':
            out = sources(conn, args.tag)
        else:
            out = stats(conn)
    except sqlite3.Error as error:
        print('jade-rag: ' + str(error), file=sys.stderr)
        return 1
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
