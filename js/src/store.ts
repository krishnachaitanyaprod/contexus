import { existsSync, rmSync } from 'node:fs';
import { replaceFile } from './files.js';
import { checkLinks, openForWriting } from './sqlite.js';
import { Facts, attrsJson, sha, ordinal, storedEdgeIds } from './facts.js';
import * as search from './search.js';

// Same tables and columns as the .NET version (meta, files, entities, edges, gaps, search), so the same queries read either.
// 4: an edge's id no longer holds its line (see storedEdgeIds), and meta says what was installed beside the code (environment).
export const SchemaVersion = '4';

const Schema = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE files (path TEXT PRIMARY KEY, hash TEXT NOT NULL, commit_sha TEXT NOT NULL);
CREATE TABLE entities (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
  file TEXT, line_start INT, line_end INT,
  provenance TEXT NOT NULL, commit_sha TEXT NOT NULL, file_hash TEXT,
  stale INT DEFAULT 0, attrs TEXT, content_hash TEXT
);
CREATE TABLE edges (
  id TEXT PRIMARY KEY, src TEXT NOT NULL REFERENCES entities(id), rel TEXT NOT NULL, dst TEXT NOT NULL,
  disc TEXT, attrs TEXT, provenance TEXT NOT NULL, origin TEXT, review INT DEFAULT 0,
  evidence_file TEXT, evidence_line INT, commit_sha TEXT NOT NULL, stale INT DEFAULT 0, content_hash TEXT
);
CREATE TABLE search (id TEXT PRIMARY KEY, words TEXT NOT NULL, context TEXT NOT NULL, role INT NOT NULL, line TEXT NOT NULL);
CREATE TABLE gaps (
  id TEXT PRIMARY KEY, entity TEXT, reason TEXT, file TEXT, line INT, commit_sha TEXT,
  stale INT DEFAULT 0, attrs TEXT, content_hash TEXT
);`;

// Made after the rows are in: one sort instead of an update per row.
const Indexes = `
CREATE INDEX edges_src ON edges(src, rel);
CREATE INDEX edges_dst ON edges(dst, rel);
CREATE INDEX entities_kind ON entities(kind, name);`;

export function write(path: string, facts: Facts, meta: Record<string, string>, commit: string): void {
  // Each reading its own file, renamed into place when complete: a question asked meanwhile reads the last whole store.
  const tmp = `${path}.tmp${process.pid}`;
  for (const f of [tmp, tmp + '-journal']) if (existsSync(f)) rmSync(f);
  const db = openForWriting(tmp);
  try {
    // A new file that is renamed into place only when complete: no journal or syncing is needed while it is written.
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA cache_size = -262144; PRAGMA temp_store = MEMORY;');
    db.exec(Schema);
    db.exec('BEGIN');
    const m = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)');
    for (const k of Object.keys(meta).sort(ordinal)) m.run(k, meta[k]);
    const f = db.prepare('INSERT INTO files(path, hash, commit_sha) VALUES (?, ?, ?)');
    for (const p of [...facts.files.keys()].sort(ordinal)) f.run(p, facts.files.get(p)!, commit);
    const en = db.prepare(`INSERT INTO entities(id, kind, name, file, line_start, line_end, provenance, commit_sha, file_hash, attrs, content_hash)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const e of [...facts.entities.values()].sort((a, b) => ordinal(a.id, b.id))) {
      const attrs = attrsJson(e.attrs);
      en.run(e.id, e.kind, e.name, e.file, e.lineStart, e.lineEnd, e.provenance, commit,
             e.file !== null ? facts.files.get(e.file) ?? null : null, attrs,
             sha(e.kind, e.name, e.file ?? '', e.lineStart?.toString() ?? '', e.lineEnd?.toString() ?? '', e.provenance, attrs));
    }
    const ed = db.prepare(`INSERT INTO edges(id, src, rel, dst, disc, attrs, provenance, origin, evidence_file, evidence_line, commit_sha, content_hash)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const stored = storedEdgeIds(facts);
    // Written in the order they always were (by the id they have while read), so a query with no order of its own answers as before.
    for (const e of [...facts.edges.values()].sort((a, b) => ordinal(a.id, b.id))) {
      const attrs = attrsJson(e.attrs);
      ed.run(stored.get(e.id)![0], e.src, e.rel, e.dst, stored.get(e.id)![1], attrs, e.provenance, e.origin, e.file, e.line, commit,
             sha(e.file ?? '', e.line?.toString() ?? '', attrs));
    }
    const g = db.prepare(`INSERT INTO gaps(id, entity, reason, file, line, commit_sha, attrs, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const x of [...facts.gaps.values()].sort((a, b) => ordinal(a.id, b.id))) {
      const attrs = attrsJson(x.attrs);
      g.run(x.id, x.entity, x.reason, x.file, x.line, commit, attrs, sha(x.reason, attrs));
    }
    const s = db.prepare('INSERT INTO search(id, words, context, role, line) VALUES (?, ?, ?, ?, ?)');
    for (const r of search.rows(facts)) s.run(r.id, r.words, r.context, r.role, r.line);
    db.exec(Indexes);
    checkLinks(db, 'a reader\'s part');
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  replaceFile(tmp, path);
}
