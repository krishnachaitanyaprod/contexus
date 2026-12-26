// The versioned store, .ctx/versions.db (docs/schema-v2.md). A harvester writes the facts of one state of the code
// (.ctx/store.db, or a snapshot of a commit); this file keeps the states that were read, each fact group stored once
// however many revisions hold it. It imports no reader code, so either harvester can feed it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beside } from '../environment.js';
import { Database, DatabaseSync, openReadOnly } from '../sqlite.js';

export const Format = 1;
/** The store schemas a revision can be made from: a reader's own file (4) and the store put together from the readers' files (5). */
export const KeptSchemas = ['4', '5'];
export const FileName = 'versions.db';
/** Rows that name no file (a package, a settings key) are spread over this many groups, so one new row rewrites one small group. */
const Buckets = 256;

const Schema = `
CREATE TABLE info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE revisions (
  id TEXT PRIMARY KEY, engine TEXT NOT NULL, pipeline TEXT NOT NULL, reading TEXT NOT NULL, environment TEXT NOT NULL, tree TEXT NOT NULL,
  how TEXT NOT NULL, analysis TEXT NOT NULL, meta TEXT NOT NULL, facts INT NOT NULL, read_seconds REAL,
  added_at TEXT NOT NULL, used_at TEXT NOT NULL, pinned INT NOT NULL DEFAULT 0, note TEXT, complete INT NOT NULL DEFAULT 0
);
CREATE TABLE revision_states (
  rev TEXT NOT NULL, commit_sha TEXT NOT NULL, dirty TEXT NOT NULL, uncommitted TEXT NOT NULL, branch TEXT, seen_at TEXT NOT NULL, as_commit INT NOT NULL DEFAULT 0,
  PRIMARY KEY (rev, commit_sha, dirty)
) WITHOUT ROWID;
CREATE INDEX revision_states_commit ON revision_states(commit_sha);
CREATE TABLE units (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, path TEXT NOT NULL, file_hash TEXT, n INT NOT NULL, bytes INT NOT NULL);
CREATE TABLE revision_units (rev TEXT NOT NULL, unit INT NOT NULL, PRIMARY KEY (rev, unit)) WITHOUT ROWID;
CREATE INDEX revision_units_unit ON revision_units(unit);
CREATE TABLE v_entities (unit INT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, file TEXT, line_start INT, line_end INT, provenance TEXT NOT NULL, attrs TEXT, engine TEXT);
CREATE TABLE v_edges (unit INT NOT NULL, id TEXT NOT NULL, src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, disc TEXT, attrs TEXT, provenance TEXT NOT NULL, origin TEXT, evidence_file TEXT, evidence_line INT, engine TEXT);
CREATE TABLE v_gaps (unit INT NOT NULL, id TEXT NOT NULL, entity TEXT, reason TEXT, file TEXT, line INT, attrs TEXT, engine TEXT);
CREATE TABLE v_search (unit INT NOT NULL, id TEXT NOT NULL, words TEXT NOT NULL, context TEXT NOT NULL, role INT NOT NULL, line TEXT NOT NULL);
CREATE INDEX v_entities_id ON v_entities(id);
CREATE INDEX v_entities_kind ON v_entities(kind, name);
CREATE INDEX v_entities_file ON v_entities(file);
CREATE INDEX v_entities_unit ON v_entities(unit);
CREATE INDEX v_edges_src ON v_edges(src, rel);
CREATE INDEX v_edges_dst ON v_edges(dst, rel);
CREATE INDEX v_edges_id ON v_edges(id);
CREATE INDEX v_edges_unit ON v_edges(unit);
CREATE INDEX v_gaps_entity ON v_gaps(entity);
CREATE INDEX v_gaps_unit ON v_gaps(unit);
CREATE INDEX v_search_unit ON v_search(unit);
-- Correlation with other repositories, per revision: the ways in and out this revision had, and the links made from them.
CREATE TABLE boundaries (rev TEXT PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE boundary_docs (hash TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE link_sets (rev TEXT PRIMARY KEY, made_from TEXT, json TEXT NOT NULL, kept_at TEXT NOT NULL);
CREATE TABLE link_sides (rev TEXT NOT NULL, service TEXT NOT NULL, source TEXT, other_boundary TEXT, other_commit TEXT, other_rev TEXT, PRIMARY KEY (rev, service)) WITHOUT ROWID;
`;

export interface RevisionRow {
  id: string; engine: string; pipeline: string; reading: string; environment: string[]; tree: string; how: string;
  analysis: Analysis; meta: Record<string, string>; facts: number; read_seconds: number | null; added_at: string; used_at: string;
  pinned: boolean; note: string | null; states: State[];
}
/** as_commit: the files read were exactly the commit's (an export, or a working folder with nothing besides them and nothing installed). */
export interface State { commit: string; dirty: string; uncommitted: string[]; branch: string | null; seen_at: string; as_commit: boolean }
/** How completely the code was read: what a comparison needs to tell a change in the code from a change in the reading. */
export interface Analysis { gaps: number; files_with_gaps: number; compile_errors: number; projects_not_read: string[]; inferred: number }

export class VersionsError extends Error {}

const sha1 = (s: string | Buffer) => createHash('sha1').update(s).digest('hex');
const now = () => new Date().toISOString();
const parse = <T>(s: string | null | undefined, or: T): T => { try { return s ? JSON.parse(s) as T : or; } catch { return or; } };
const bucket = (id: string) => '~' + (parseInt(sha1(id).slice(0, 4), 16) % Buckets).toString(16).padStart(2, '0');

export function pathOf(root: string): string { return join(root, '.ctx', FileName); }

/** Opens the versioned store for writing, making it when it is not there. A store of another format is left alone and refused. */
export function open(root: string): Database {
  const path = pathOf(root);
  if (!existsSync(path)) {
    // Asked about history before any `contexus index`: the folder is made, and kept out of git until index writes what belongs in it.
    const dir = dirname(path);
    if (!existsSync(dir)) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, '.gitignore'), '*\n'); }
    // Made under another name and renamed when whole: a half-made file is never taken for the store.
    const tmp = `${path}.tmp${process.pid}`;
    for (const f of [tmp, tmp + '-journal', tmp + '-wal', tmp + '-shm']) if (existsSync(f)) rmSync(f);
    const made = new DatabaseSync(tmp);
    try { made.exec(Schema); made.prepare('INSERT INTO info(key, value) VALUES (?, ?)').run('format', String(Format)); } finally { made.close(); }
    if (!existsSync(path)) renameSync(tmp, path); else rmSync(tmp);
  }
  let db: Database, format: string | undefined;
  try {
    db = new DatabaseSync(path);
    // The page cache is room SQLite may use, not room it takes: with the default (2 MB) keeping a large store spent most of its
    // time writing index pages out and reading them back (n8n, 2.9 million rows: 173 s). The rows kept are the same.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 60000; PRAGMA cache_size = -400000; PRAGMA temp_store = MEMORY;');
    format = (db.prepare("SELECT value FROM info WHERE key = 'format'").get() as { value?: string } | undefined)?.value;
  } catch (e) { throw damaged(path, e); }
  if (format !== String(Format)) { db.close(); throw new VersionsError(`${path} has format ${format ?? 'unknown'} and this version keeps format ${Format}: it was left as it is. Move it away to start a new one.`); }
  // Made before a row said which reader it came from: the column is added, and the rows kept so far are their revision's one reader's.
  for (const t of ['v_entities', 'v_edges', 'v_gaps'])
    if (!(db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some(c => c.name === 'engine')) db.exec(`ALTER TABLE ${t} ADD COLUMN engine TEXT`);
  return db;
}

export function openForReading(root: string): Database | null {
  const path = pathOf(root);
  if (!existsSync(path)) return null;
  try {
    const db = openReadOnly(path);
    db.exec('PRAGMA busy_timeout = 60000;');
    db.prepare("SELECT value FROM info WHERE key = 'format'").get();
    return db;
  } catch (e) { throw damaged(path, e); }
}

/**
 * A file that is not a database, or one cut short: said as what it is and what to do, never as SQLite's words alone.
 * It is not removed: it holds the revisions kept and pinned, which the person may want to look at first.
 */
function damaged(path: string, e: unknown): Error {
  const m = (e as Error).message ?? String(e);
  if (!/not a database|malformed|no such table|disk image/i.test(m)) return e as Error;
  return new VersionsError(`${path} is damaged (${m}): the earlier states of the code kept in it cannot be read, and no new one is kept. The facts of the code as it is now are in store.db and are not affected. Move the file away or delete it, then run \`contexus index --force\`: revisions are kept again from then on.`);
}

// ---- which revision a store is

export interface Identity { id: string; engine: string; pipeline: string; reading: string; environment: string[]; tree: string }

/** The state of the code a store was read from, as its own tables say: every file read with its hash, and the files watched besides. */
export function treeOf(files: { path: string; hash: string }[], watched: Record<string, string>): string {
  const h = createHash('sha1');
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) h.update(`${f.path}\0${f.hash}\n`);
  h.update('\n');
  for (const k of Object.keys(watched).sort()) h.update(`${k}\0${watched[k]}\n`);
  return h.digest('hex');
}

/**
 * A revision is the facts of one state of the code as one reader read it: the same files, read by the same tool and
 * version, the same way, with the same things installed beside them, giving the same facts. Change any of these and
 * it is another revision. The commit is not part of it: two commits whose read files are the same share a revision.
 * `digest` is of the facts themselves (every file group's hash), so two stores are one revision only when they hold
 * the same rows, whatever a harvester's list of files says.
 */
export function identity(meta: Record<string, string>, files: { path: string; hash: string }[], digest: string): Identity {
  const engine = meta.engine ?? 'unknown', pipeline = meta.pipeline_version ?? 'unknown', reading = meta.reading ?? 'source';
  const environment = parse<string[]>(meta.environment, []).filter(x => typeof x === 'string').sort();
  const tree = treeOf(files, parse<Record<string, string>>(meta.watched, {}));
  return { id: sha1([engine, pipeline, reading, JSON.stringify(environment), tree, digest].join('\0')).slice(0, 20), engine, pipeline, reading, environment, tree };
}

// ---- keeping a store as a revision

export interface Ingested { rev: string; known: boolean; units: number; new_units: number; rows: number; new_rows: number; seconds: number }

interface Unit { path: string; file_hash: string | null; rows: string[]; ents: unknown[][]; edges: unknown[][]; gaps: unknown[][]; search: unknown[][] }

/**
 * Keeps the store file at `snapshot` as a revision. One transaction: the revision is there whole or not at all, and
 * a second process doing the same waits, then finds it done. `how` says where the files were: 'in place' (the working
 * folder, with what was installed there) or 'export' (a commit's files alone in a temporary folder).
 */
export function ingest(db: Database, snapshot: string, how: 'in place' | 'export', ctxDir: string | null = null, edited: string[] | null = null, tracked: ReadonlySet<string> | null = null): Ingested {
  const started = Date.now();
  const src = openReadOnly(snapshot);
  try {
    const meta = Object.fromEntries((src.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
    if (!KeptSchemas.includes(meta.schema_version ?? '')) throw new VersionsError(`the store has schema ${meta.schema_version ?? 'unknown'}: only schema 4 and 5 can be kept as a revision (its fact ids do not move with the lines). Run \`contexus index --force\` first.`);
    const files = src.prepare('SELECT path, hash FROM files').all() as { path: string; hash: string }[];
    // `edited`: the files of the folder read that were uncommitted edits laid over the commit's files (the store itself cannot know).
    const uncommitted = (edited ?? parse<string[]>(meta.uncommitted, [])).slice().sort();
    const fileHash = new Map(files.map(f => [f.path, f.hash]));
    const watched = parse<Record<string, string>>(meta.watched, {});
    const dirty = uncommitted.length === 0 ? '' : sha1(uncommitted.map(p => `${p}\0${fileHash.get(p) ?? watched[p] ?? 'gone'}`).join('\n')).slice(0, 20);
    const units = new Map<string, Unit>();
    const unit = (path: string): Unit => {
      let u = units.get(path);
      if (!u) { u = { path, file_hash: fileHash.get(path) ?? null, rows: [], ents: [], edges: [], gaps: [], search: [] }; units.set(path, u); }
      return u;
    };
    // Every file read has a group, even one nothing was read from: its hash is how a later change to it is seen.
    for (const f of files) unit(f.path);
    const entFile = new Map<string, string | null>();
    let inferred = 0;
    const col = meta.schema_version === '5' ? ', engine' : ', NULL AS engine';
    for (const r of src.prepare(`SELECT id, kind, name, file, line_start, line_end, provenance, attrs${col} FROM entities`).all() as Record<string, unknown>[]) {
      const row = [r.id, r.kind, r.name, r.file, r.line_start, r.line_end, r.provenance, r.attrs, r.engine];
      entFile.set(r.id as string, r.file as string | null);
      const u = unit((r.file as string | null) ?? bucket(r.id as string));
      u.ents.push(row); u.rows.push('n' + JSON.stringify(row));
    }
    for (const r of src.prepare(`SELECT id, src, rel, dst, disc, attrs, provenance, origin, evidence_file, evidence_line${col} FROM edges`).all() as Record<string, unknown>[]) {
      const row = [r.id, r.src, r.rel, r.dst, r.disc, r.attrs, r.provenance, r.origin, r.evidence_file, r.evidence_line, r.engine];
      if (r.provenance !== 'parsed') inferred++;
      const u = unit((r.evidence_file as string | null) ?? entFile.get(r.src as string) ?? bucket(r.id as string));
      u.edges.push(row); u.rows.push('e' + JSON.stringify(row));
    }
    const gapFiles = new Set<string>();
    let gaps = 0;
    for (const r of src.prepare(`SELECT id, entity, reason, file, line, attrs${col} FROM gaps`).all() as Record<string, unknown>[]) {
      const row = [r.id, r.entity, r.reason, r.file, r.line, r.attrs, r.engine];
      gaps++;
      if (typeof r.file === 'string') gapFiles.add(r.file);
      const u = unit((r.file as string | null) ?? bucket(r.id as string));
      u.gaps.push(row); u.rows.push('g' + JSON.stringify(row));
    }
    for (const r of src.prepare('SELECT id, words, context, role, line FROM search').all() as Record<string, unknown>[]) {
      const row = [r.id, r.words, r.context, r.role, r.line];
      const u = unit(entFile.get(r.id as string) ?? bucket(r.id as string));
      u.search.push(row); u.rows.push('s' + JSON.stringify(row));
    }
    const projects = src.prepare("SELECT id, attrs FROM entities WHERE kind = 'project'").all() as { id: string; attrs: string | null }[];
    const analysis: Analysis = {
      gaps, files_with_gaps: gapFiles.size, inferred,
      compile_errors: projects.reduce((n, p) => n + (Number(parse<Record<string, unknown>>(p.attrs, {}).compile_errors) || 0), 0),
      projects_not_read: projects.filter(p => parse<Record<string, unknown>>(p.attrs, {}).load === 'not read').map(p => p.id).sort(),
    };

    const hashes = new Map<Unit, { hash: string; body: string }>();
    for (const u of units.values()) {
      u.rows.sort();
      const body = u.rows.join('\n');
      hashes.set(u, { hash: sha1(`${u.path}\0${u.file_hash ?? ''}\0${body}`), body });
    }
    const idn = identity(meta, files, sha1([...hashes.values()].map(h => h.hash).sort().join('\n')));
    // `tracked`: the files the commit holds. A working folder that read only those, unedited, with nothing installed, read what an export would.
    const asCommit = edited === null && (how === 'export' || (uncommitted.length === 0 && beside(idn.environment).length === 0 && tracked !== null
      && files.every(f => tracked.has(f.path)) && Object.keys(watched).every(k => tracked.has(k))));
    const state = { commit: meta.snapshot ?? '', dirty, uncommitted: JSON.stringify(uncommitted), branch: meta.branch || null };

    db.exec('BEGIN IMMEDIATE');
    try {
      const had = db.prepare('SELECT complete FROM revisions WHERE id = ?').get(idn.id) as { complete: number } | undefined;
      const result: Ingested = { rev: idn.id, known: had?.complete === 1, units: 0, new_units: 0, rows: 0, new_rows: 0, seconds: 0 };
      if (!result.known) {
        if (had) forget(db, idn.id);
        const find = db.prepare('SELECT id FROM units WHERE hash = ?');
        const add = db.prepare('INSERT INTO units(hash, path, file_hash, n, bytes) VALUES (?, ?, ?, ?, ?)');
        const tie = db.prepare('INSERT INTO revision_units(rev, unit) VALUES (?, ?)');
        const en = db.prepare('INSERT INTO v_entities(unit, id, kind, name, file, line_start, line_end, provenance, attrs, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const ed = db.prepare('INSERT INTO v_edges(unit, id, src, rel, dst, disc, attrs, provenance, origin, evidence_file, evidence_line, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const ga = db.prepare('INSERT INTO v_gaps(unit, id, entity, reason, file, line, attrs, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        const se = db.prepare('INSERT INTO v_search(unit, id, words, context, role, line) VALUES (?, ?, ?, ?, ?, ?)');
        db.prepare(`INSERT INTO revisions(id, engine, pipeline, reading, environment, tree, how, analysis, meta, facts, read_seconds, added_at, used_at, complete)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0)`)
          .run(idn.id, idn.engine, idn.pipeline, idn.reading, JSON.stringify(idn.environment), idn.tree, how, JSON.stringify(analysis), JSON.stringify(meta),
               Number(meta.read_seconds) || null, now(), now());
        // The first revision of a large store: its rows go into empty tables, so the indexes are built once at the end
        // and not page by page for each row. Inside the same transaction: the file holds the same rows and indexes after it.
        const rowsToKeep = [...units.values()].reduce((n, u) => n + u.rows.length, 0);
        const empty = rowsToKeep > 200_000 && !db.prepare('SELECT 1 FROM v_edges LIMIT 1').get() && !db.prepare('SELECT 1 FROM v_entities LIMIT 1').get() && !db.prepare('SELECT 1 FROM v_search LIMIT 1').get();
        const indexes = empty ? db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('v_entities', 'v_edges', 'v_gaps', 'v_search') AND sql IS NOT NULL").all() as { name: string; sql: string }[] : [];
        for (const i of indexes) db.exec(`DROP INDEX "${i.name}"`);
        for (const u of units.values()) {
          const { hash, body } = hashes.get(u)!;
          let id = (find.get(hash) as { id: number } | undefined)?.id;
          result.units++; result.rows += u.rows.length;
          if (id === undefined) {
            id = Number(add.run(hash, u.path, u.file_hash, u.rows.length, body.length).lastInsertRowid);
            result.new_units++; result.new_rows += u.rows.length;
            for (const r of u.ents) en.run(id, ...(r as never[]));
            for (const r of u.edges) ed.run(id, ...(r as never[]));
            for (const r of u.gaps) ga.run(id, ...(r as never[]));
            for (const r of u.search) se.run(id, ...(r as never[]));
          }
          tie.run(idn.id, id);
        }
        for (const i of indexes) db.exec(i.sql);
        db.prepare('UPDATE revisions SET facts = ?, complete = 1 WHERE id = ?').run(result.rows, idn.id);
      }
      db.prepare(`INSERT INTO revision_states(rev, commit_sha, dirty, uncommitted, branch, seen_at, as_commit) VALUES (?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(rev, commit_sha, dirty) DO UPDATE SET seen_at = excluded.seen_at, branch = COALESCE(excluded.branch, branch), as_commit = MAX(as_commit, excluded.as_commit)`)
        .run(idn.id, state.commit, state.dirty, state.uncommitted, state.branch, now(), asCommit ? 1 : 0);
      db.prepare('UPDATE revisions SET used_at = ? WHERE id = ?').run(now(), idn.id);
      if (ctxDir !== null) keepCorrelation(db, idn.id, ctxDir, snapshot, state.commit);
      db.exec('COMMIT');
      result.seconds = (Date.now() - started) / 1000;
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally {
    src.close();
  }
}

/**
 * The ways in and out this revision had (boundary.json) and the links made from them (links.json), kept with the
 * revision when they were written for it: the boundary no older than the store, the links made from that boundary.
 */
function keepCorrelation(db: Database, rev: string, ctxDir: string, snapshot: string, commit: string | null = null): void {
  const bpath = join(ctxDir, 'boundary.json');
  let hash: string | null = null;
  try {
    if (statSync(bpath).mtimeMs + 2000 >= statSync(snapshot).mtimeMs) {
      const text = readFileSync(bpath, 'utf8');
      hash = createHash('sha256').update(text, 'utf8').digest('hex');
      db.prepare('INSERT INTO boundaries(rev, hash) VALUES (?, ?) ON CONFLICT(rev) DO UPDATE SET hash = excluded.hash').run(rev, hash);
      db.prepare('INSERT OR IGNORE INTO boundary_docs(hash, json) VALUES (?, ?)').run(hash, text);
    }
  } catch { /* no boundary written beside this store */ }
  hash ??= (db.prepare('SELECT hash FROM boundaries WHERE rev = ?').get(rev) as { hash: string } | undefined)?.hash ?? null;
  if (hash === null) return;
  try {
    const text = readFileSync(join(ctxDir, 'links.json'), 'utf8');
    const doc = JSON.parse(text) as { made_from?: string | null; services?: { name: string; source?: string; boundary?: string; commit?: string }[] };
    if (doc.made_from !== hash) return;
    db.prepare('INSERT INTO link_sets(rev, made_from, json, kept_at) VALUES (?, ?, ?, ?) ON CONFLICT(rev) DO UPDATE SET made_from = excluded.made_from, json = excluded.json, kept_at = excluded.kept_at')
      .run(rev, doc.made_from, commit ? JSON.stringify({ ...doc, kept_at_commit: commit }) : text, now());
    db.prepare('DELETE FROM link_sides WHERE rev = ?').run(rev);
    const side = db.prepare('INSERT OR REPLACE INTO link_sides(rev, service, source, other_boundary, other_commit, other_rev) VALUES (?, ?, ?, ?, ?, ?)');
    for (const s of doc.services ?? []) {
      // The other side's revision, when its own versioned store holds one with these ways in.
      let otherRev: string | null = null, otherCommit: string | null = s.commit ?? null;
      if (s.source && s.boundary) {
        try {
          const other = openForReading(join(ctxDir, '..', s.source));
          if (other) {
            try {
              const r = other.prepare(`SELECT b.rev, (SELECT commit_sha FROM revision_states s WHERE s.rev = b.rev ORDER BY seen_at DESC LIMIT 1) AS c
                                       FROM boundaries b JOIN revisions r ON r.id = b.rev WHERE b.hash = ? ORDER BY r.used_at DESC LIMIT 1`).get(s.boundary) as { rev: string; c: string | null } | undefined;
              if (r) { otherRev = r.rev; otherCommit ??= r.c; }
            } finally { other.close(); }
          }
        } catch { /* the other side keeps no versions, or cannot be read from here */ }
      }
      side.run(rev, s.name, s.source ?? null, s.boundary ?? null, otherCommit, otherRev);
    }
  } catch { /* no links made here */ }
}

// ---- reading a revision

export function revisions(db: Database): RevisionRow[] {
  const states = new Map<string, State[]>();
  for (const s of db.prepare('SELECT rev, commit_sha, dirty, uncommitted, branch, seen_at, as_commit FROM revision_states ORDER BY seen_at DESC').all() as Record<string, string | null>[]) {
    const list = states.get(s.rev!) ?? [];
    list.push({ commit: s.commit_sha!, dirty: s.dirty!, uncommitted: parse<string[]>(s.uncommitted, []), branch: s.branch, seen_at: s.seen_at!, as_commit: Number(s.as_commit) === 1 });
    states.set(s.rev!, list);
  }
  return (db.prepare('SELECT * FROM revisions WHERE complete = 1 ORDER BY used_at DESC, id').all() as Record<string, unknown>[]).map(r => ({
    id: r.id as string, engine: r.engine as string, pipeline: r.pipeline as string, reading: r.reading as string,
    environment: parse<string[]>(r.environment as string, []), tree: r.tree as string, how: r.how as string,
    analysis: parse<Analysis>(r.analysis as string, { gaps: 0, files_with_gaps: 0, compile_errors: 0, projects_not_read: [], inferred: 0 }),
    meta: parse<Record<string, string>>(r.meta as string, {}), facts: r.facts as number, read_seconds: r.read_seconds as number | null,
    added_at: r.added_at as string, used_at: r.used_at as string, pinned: r.pinned === 1, note: r.note as string | null, states: states.get(r.id as string) ?? [],
  }));
}

export function revision(db: Database, id: string): RevisionRow | null {
  return revisions(db).find(r => r.id === id) ?? null;
}

/**
 * Makes the tables a store has (meta, files, entities, edges, gaps, search) for one revision, as views of this
 * connection only: the queries written for .ctx/store.db read a kept revision unchanged. `prefix` lets two revisions
 * be open on one connection (a_edges, b_edges).
 */
export function views(db: Database, rev: string, commit: string, prefix = ''): void {
  const r = db.prepare('SELECT meta, engine FROM revisions WHERE id = ? AND complete = 1').get(rev) as { meta: string; engine: string } | undefined;
  if (!r) throw new VersionsError(`no revision ${rev} is kept`);
  const p = prefix, c = commit.replace(/[^0-9a-f]/gi, ''), one = r.engine.replace(/[^a-z+]/g, '');
  const hasEngine = (db.prepare('PRAGMA table_info(v_entities)').all() as { name: string }[]).some(x => x.name === 'engine');
  const eng = hasEngine ? `COALESCE(engine, '${one}')` : `'${one}'`;
  db.exec(`
    CREATE TEMP TABLE ${p}ru (unit INTEGER PRIMARY KEY);
    CREATE TEMP TABLE ${p}meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TEMP VIEW ${p}files AS SELECT path, file_hash AS hash, '${c}' AS commit_sha FROM units WHERE file_hash IS NOT NULL AND id IN (SELECT unit FROM ${p}ru);
    CREATE TEMP VIEW ${p}entities AS SELECT id, kind, name, file, line_start, line_end, provenance, '${c}' AS commit_sha, NULL AS file_hash, 0 AS stale, attrs, NULL AS content_hash, unit, ${eng} AS engine
      FROM v_entities WHERE unit IN (SELECT unit FROM ${p}ru);
    CREATE TEMP VIEW ${p}edges AS SELECT id, src, rel, dst, disc, attrs, provenance, origin, 0 AS review, evidence_file, evidence_line, '${c}' AS commit_sha, 0 AS stale, NULL AS content_hash, unit, ${eng} AS engine
      FROM v_edges WHERE unit IN (SELECT unit FROM ${p}ru);
    CREATE TEMP VIEW ${p}gaps AS SELECT id, entity, reason, file, line, '${c}' AS commit_sha, 0 AS stale, attrs, NULL AS content_hash, unit, ${eng} AS engine FROM v_gaps WHERE unit IN (SELECT unit FROM ${p}ru);
    CREATE TEMP VIEW ${p}search AS SELECT id, words, context, role, line FROM v_search WHERE unit IN (SELECT unit FROM ${p}ru);`);
  db.prepare(`INSERT INTO ${p}ru(unit) SELECT unit FROM revision_units WHERE rev = ?`).run(rev);
  const put = db.prepare(`INSERT OR REPLACE INTO ${p}meta(key, value) VALUES (?, ?)`);
  const meta = parse<Record<string, string>>(r.meta, {});
  for (const k of Object.keys(meta)) put.run(k, meta[k]);
  put.run('snapshot', commit);
}

/** The kept revisions that are the facts of exactly this commit (no uncommitted edits), most recently used first. */
export function ofCommit(db: Database, commit: string): RevisionRow[] {
  const ids = new Set((db.prepare("SELECT rev FROM revision_states WHERE commit_sha = ? AND dirty = ''").all(commit) as { rev: string }[]).map(r => r.rev));
  return revisions(db).filter(r => ids.has(r.id));
}

export function touch(db: Database, rev: string): void {
  db.prepare('UPDATE revisions SET used_at = ? WHERE id = ?').run(now(), rev);
}

// ---- keeping, pinning, pruning

export interface Settings { keep_revisions: number | null; keep_megabytes: number | null; keep_days: number | null }
export const Defaults: Settings = { keep_revisions: 50, keep_megabytes: null, keep_days: null };

export function settings(db: Database): Settings {
  const s = { ...Defaults };
  for (const r of db.prepare("SELECT key, value FROM info WHERE key LIKE 'keep_%'").all() as { key: keyof Settings; value: string }[])
    s[r.key] = r.value === 'none' ? null : Number(r.value);
  return s;
}

export function set(db: Database, key: keyof Settings, value: number | null): void {
  db.prepare('INSERT INTO info(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value === null ? 'none' : String(value));
}

export function pin(db: Database, rev: string, pinned: boolean, note: string | null = null): boolean {
  return db.prepare('UPDATE revisions SET pinned = ?, note = COALESCE(?, note) WHERE id = ? AND complete = 1').run(pinned ? 1 : 0, note, rev).changes > 0;
}

function forget(db: Database, rev: string): void {
  for (const t of ['revision_units', 'revision_states', 'boundaries', 'link_sets', 'link_sides']) db.prepare(`DELETE FROM ${t} WHERE rev = ?`).run(rev);
  db.prepare('DELETE FROM revisions WHERE id = ?').run(rev);
}

export interface Pruned { removed: RevisionRow[]; kept: number; units_removed: number; bytes_before: number; bytes_after: number }

/**
 * Which revisions the settings would drop, least recently used first. Never a pinned one, and never `keep` (the
 * revisions in use now). Nothing is removed unless `apply`: pruning is always asked for, never done in passing.
 */
export function prune(db: Database, path: string, keep: readonly string[], apply: boolean, only: readonly string[] | null = null): Pruned {
  const s = settings(db);
  const all = revisions(db);
  const free = all.filter(r => !r.pinned && !keep.includes(r.id)).sort((a, b) => (a.used_at < b.used_at ? -1 : a.used_at > b.used_at ? 1 : 0));
  const drop = new Set<string>();
  if (only !== null) { for (const r of free) if (only.includes(r.id)) drop.add(r.id); }
  else {
    if (s.keep_days !== null) { const before = new Date(Date.now() - s.keep_days * 86_400_000).toISOString(); for (const r of free) if (r.used_at < before) drop.add(r.id); }
    if (s.keep_revisions !== null) for (const r of free.slice(0, Math.max(0, all.length - s.keep_revisions))) drop.add(r.id);
    if (s.keep_megabytes !== null) {
      // Size is what the file holds; what a revision alone holds is the groups no other revision has.
      let size = statSync(path).size;
      const own = db.prepare(`SELECT COALESCE(SUM(u.bytes), 0) AS b FROM revision_units ru JOIN units u ON u.id = ru.unit
                              WHERE ru.rev = ? AND NOT EXISTS (SELECT 1 FROM revision_units o WHERE o.unit = ru.unit AND o.rev <> ru.rev)`);
      for (const r of free) {
        if (size <= s.keep_megabytes * 1_048_576) break;
        if (!drop.has(r.id)) { drop.add(r.id); }
        size -= ((own.get(r.id) as { b: number }).b) * 2;
      }
    }
  }
  const removed = all.filter(r => drop.has(r.id));
  const before = statSync(path).size;
  let units = 0;
  if (apply && removed.length > 0) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of removed) forget(db, r.id);
      db.exec('CREATE TEMP TABLE IF NOT EXISTS gone (id INTEGER PRIMARY KEY); DELETE FROM gone; INSERT INTO gone SELECT id FROM units WHERE id NOT IN (SELECT unit FROM revision_units);');
      units = (db.prepare('SELECT COUNT(*) AS n FROM gone').get() as { n: number }).n;
      for (const t of ['v_entities', 'v_edges', 'v_gaps', 'v_search']) db.exec(`DELETE FROM ${t} WHERE unit IN (SELECT id FROM gone)`);
      db.exec('DELETE FROM units WHERE id IN (SELECT id FROM gone)');
      db.exec('DELETE FROM boundary_docs WHERE hash NOT IN (SELECT hash FROM boundaries)');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
  }
  return { removed, kept: all.length - removed.length, units_removed: units, bytes_before: before, bytes_after: statSync(path).size };
}

/** What a revision holds that no other does, and what it shares: how much keeping it costs. */
export function sizeOf(db: Database, rev: string): { units: number; own_units: number; own_bytes: number } {
  const r = db.prepare(`SELECT COUNT(*) AS units,
      COALESCE(SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM revision_units o WHERE o.unit = ru.unit AND o.rev <> ru.rev) THEN 1 ELSE 0 END), 0) AS own_units,
      COALESCE(SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM revision_units o WHERE o.unit = ru.unit AND o.rev <> ru.rev) THEN u.bytes ELSE 0 END), 0) AS own_bytes
    FROM revision_units ru JOIN units u ON u.id = ru.unit WHERE ru.rev = ?`).get(rev) as { units: number; own_units: number; own_bytes: number };
  return r;
}
