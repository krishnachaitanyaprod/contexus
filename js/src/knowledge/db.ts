// The knowledge store: documents read from outside the repository (Jira issues, Confluence pages), every version of
// each that was seen or that the source itself keeps, and the facts each version states. One file per tenant and
// identity (home.ts). The code store never holds any of it: retrieval lays it over the code's facts when it answers
// (overlay.ts), so taking a document out here takes it out of every reply.
//
// Contract (docs/knowledge-store.md):
// - A version is held only as the source gave it: `observed` (read as the current version) or `recovered` (read from
//   the source's own history). A version known to exist whose text was never read is listed with held = 0 and is never
//   filled in from another.
// - Every fact is about one version of one document. Entities state what the document says (provenance `stated`);
//   a tie to code is `inferred` and names its rule, or `stated` when the source itself links it.
// - Relations are from a fixed list, none of which is a relation the code walks, so a document is never followed as
//   if it were code.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { privateDir, privateFile } from './home.js';
import { dirname } from 'node:path';
import { DatabaseSync, Database, openReadOnly } from '../sqlite.js';
import * as search from '../search.js';
import { checkOutsideRepositories } from './home.js';
import { refs } from './text.js';

export const Format = '1';
/**
 * What is derived from each version's text, and what is kept beside the documents: '2' adds a section entity per
 * section and the references in k_refs; '3' adds which scopes hold each document (doc_scopes) and which repository
 * chose which scope (claims), so that one repository's sync does not decide for another.
 */
const Layout = '3';
/** A claim whose repository folder is no longer there is kept this long, in case the folder is only away (a drive not mounted). */
export const ClaimGraceMs = 30 * 24 * 3600_000;

const Sharing = `
CREATE TABLE IF NOT EXISTS doc_scopes (doc TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY (doc, scope));
CREATE INDEX IF NOT EXISTS doc_scopes_scope ON doc_scopes(scope);
CREATE TABLE IF NOT EXISTS claims (repo TEXT NOT NULL, scope TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (repo, scope));`;

/** The relations a document's facts may have. beside: listed next to the code it is about, never walked. within: between documents. */
export const Relations: Record<string, 'beside' | 'within'> = {
  mentions: 'beside', specifies: 'beside', changed_in: 'beside', links_to_code: 'beside',
  has_section: 'within', child_of: 'within', links_to: 'within', comments_on: 'within',
};

/** Fields that would name a person: refused, so a source cannot put them in by mistake. An account id is kept as an opaque id. */
const Personal = /^(email|e_?mail_?address|display_?name|author_?name|full_?name|name_of_|avatar|avatar_?url|phone|timezone|locale)$/i;

export class KnowledgeError extends Error {}

const Schema = `
CREATE TABLE info (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE documents (id TEXT PRIMARY KEY, source TEXT NOT NULL, scope TEXT NOT NULL, key TEXT, title TEXT, url TEXT,
  state TEXT NOT NULL DEFAULT 'visible', state_at TEXT, first_seen TEXT NOT NULL, checked_at TEXT NOT NULL);
CREATE TABLE versions (doc TEXT NOT NULL, number INT NOT NULL, source_time TEXT NOT NULL, observed_at TEXT, how TEXT NOT NULL,
  held INT NOT NULL, body_hash TEXT, PRIMARY KEY (doc, number));
CREATE TABLE sections (doc TEXT NOT NULL, version INT NOT NULL, anchor TEXT NOT NULL, ord INT NOT NULL, title TEXT, text TEXT NOT NULL,
  PRIMARY KEY (doc, version, anchor));
CREATE TABLE k_entities (doc TEXT NOT NULL, version INT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
  provenance TEXT NOT NULL, attrs TEXT, PRIMARY KEY (doc, version, id));
CREATE TABLE k_edges (doc TEXT NOT NULL, version INT NOT NULL, id TEXT NOT NULL, src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL,
  provenance TEXT NOT NULL, attrs TEXT, PRIMARY KEY (doc, version, id));
CREATE TABLE k_search (doc TEXT NOT NULL, version INT NOT NULL, id TEXT NOT NULL, words TEXT NOT NULL, context TEXT NOT NULL, line TEXT NOT NULL,
  PRIMARY KEY (doc, version, id));
CREATE TABLE relations (rel TEXT PRIMARY KEY, role TEXT NOT NULL);
CREATE TABLE syncs (source TEXT NOT NULL, scope TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, outcome TEXT, detail TEXT,
  PRIMARY KEY (source, scope, started_at));
CREATE TABLE removed (doc_hash TEXT PRIMARY KEY, at TEXT NOT NULL, why TEXT NOT NULL);
CREATE TABLE k_refs (doc TEXT NOT NULL, version INT NOT NULL, anchor TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
  PRIMARY KEY (doc, version, anchor, kind, ref));
CREATE INDEX k_refs_ref ON k_refs(kind, ref);
CREATE INDEX k_edges_src ON k_edges(src, rel);
CREATE INDEX k_edges_dst ON k_edges(dst, rel);
CREATE INDEX k_entities_id ON k_entities(id);
CREATE INDEX versions_time ON versions(doc, source_time);` + Sharing;

const now = () => new Date().toISOString();
/** Times are kept as ISO UTC, so that comparing them as text compares them as times. */
function iso(s: string, what: string): string {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new KnowledgeError(`${what} "${s}" is not a time`);
  return new Date(t).toISOString();
}
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

/**
 * Opens a store for writing, making it if it is not there. Deleted rows are overwritten in the file (secure_delete), and
 * the journal is removed after each write, so text taken out does not stay in free pages of the file.
 */
export function open(path: string, tenant: string, identity: string): Database {
  checkOutsideRepositories(path, null);
  const fresh = !existsSync(path);
  privateDir(dirname(path));
  const db = new DatabaseSync(path);
  privateFile(path);
  // A sync and a question may use the store at once (a question while a sync writes, two syncs): each waits for the
  // other for up to ten seconds and then goes on, where without this it would fail at once with "database is locked".
  db.exec('PRAGMA busy_timeout = 10000; PRAGMA secure_delete = ON; PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF;');
  if (fresh) {
    db.exec(Schema);
    const put = db.prepare('INSERT INTO info(key, value) VALUES (?, ?)');
    put.run('format', Format); put.run('tenant', tenant); put.run('identity', identity); put.run('created_at', now());
    const rel = db.prepare('INSERT INTO relations(rel, role) VALUES (?, ?)');
    for (const [r, role] of Object.entries(Relations)) rel.run(r, role);
  }
  const info = infoOf(db);
  if (info.format !== Format) { db.close(); throw new KnowledgeError(`${path} has format ${info.format ?? 'unknown'}; this version reads format ${Format}`); }
  if (info.tenant !== tenant || info.identity !== identity) { db.close(); throw new KnowledgeError(`${path} belongs to another tenant or identity`); }
  if (fresh) db.prepare("INSERT INTO info(key, value) VALUES ('layout', ?)").run(Layout);
  else if (info.layout !== Layout) upgrade(db, info.layout);
  return db;
}

/**
 * A store written before layout 2: the section entities and references of every held version are derived from its text.
 * One written before layout 3: every document is held by the one scope it was kept under, and each such scope gets a
 * claim of no named repository, which lasts for the grace time: the repositories that chose them are not known yet.
 */
function upgrade(db: Database, from: string | undefined): void {
  db.exec('BEGIN');
  try {
    db.exec(Sharing);
    db.exec('INSERT OR IGNORE INTO doc_scopes(doc, scope) SELECT id, scope FROM documents');
    db.prepare("INSERT OR IGNORE INTO claims(repo, scope, at) SELECT DISTINCT '', scope, ? FROM documents").run(now());
    if (from === '2') { db.prepare("INSERT OR REPLACE INTO info(key, value) VALUES ('layout', ?)").run(Layout); db.exec('COMMIT'); return; }
    db.exec(`CREATE TABLE IF NOT EXISTS k_refs (doc TEXT NOT NULL, version INT NOT NULL, anchor TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
      PRIMARY KEY (doc, version, anchor, kind, ref)); CREATE INDEX IF NOT EXISTS k_refs_ref ON k_refs(kind, ref);`);
    const versions = db.prepare('SELECT v.doc, v.number, d.key, d.title FROM versions v JOIN documents d ON d.id = v.doc WHERE v.held = 1').all() as { doc: string; number: number; key: string | null; title: string | null }[];
    for (const v of versions) {
      const secs = db.prepare('SELECT anchor, title, text FROM sections WHERE doc = ? AND version = ? ORDER BY ord').all(v.doc, v.number) as unknown as Section[];
      const ents = (db.prepare('SELECT id, kind, name, attrs FROM k_entities WHERE doc = ? AND version = ?').all(v.doc, v.number) as { id: string; kind: string; name: string; attrs: string | null }[])
        .map(e => ({ id: e.id, kind: e.kind, name: e.name, attrs: e.attrs ? JSON.parse(e.attrs) as Record<string, unknown> : {} }));
      derive(db, { id: v.doc, key: v.key, title: v.title, url: null }, v.number, secs, ents);
    }
    db.prepare("INSERT OR REPLACE INTO info(key, value) VALUES ('layout', ?)").run(Layout);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/**
 * What every version gets from its own text, whatever the reader gave: an entity per section that has none (so a
 * question finds the section, not only the document, and search reaches every part of a long page), tied to the
 * document by has_section; and the references in each section (text.refs), which retrieval matches against the code
 * of the repository asking (correlate.ts). Nothing here is matched yet: the knowledge store is not about one repository.
 */
function derive(db: Database, doc: Pick<Doc, 'id' | 'key' | 'title' | 'url'>, version: number, sections: Section[], entities: KEntity[]): void {
  const have = new Set(entities.map(e => typeof e.attrs?.anchor === 'string' ? e.attrs.anchor : null));
  const top = entities.find(e => e.id === doc.id);
  const en = db.prepare('INSERT OR IGNORE INTO k_entities(doc, version, id, kind, name, provenance, attrs) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const ed = db.prepare('INSERT OR IGNORE INTO k_edges(doc, version, id, src, rel, dst, provenance, attrs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const sr = db.prepare('INSERT OR IGNORE INTO k_search(doc, version, id, words, context, line) VALUES (?, ?, ?, ?, ?, ?)');
  const rf = db.prepare('INSERT OR IGNORE INTO k_refs(doc, version, anchor, kind, ref) VALUES (?, ?, ?, ?, ?)');
  const label = doc.key ?? doc.title ?? doc.id;
  for (const s of sections) {
    for (const r of refs(`${s.title ?? ''}\n${s.text}`)) rf.run(doc.id, version, s.anchor, r.kind, r.ref);
    if (have.has(s.anchor)) continue;
    const id = `${doc.id}#${s.anchor}`, name = `${label}: ${s.title ?? s.anchor}`;
    const evidence = { kind: 'address', doc: doc.id, version, anchor: s.anchor, url: doc.url };
    en.run(doc.id, version, id, 'doc:section', name, 'stated', JSON.stringify({ anchor: s.anchor, ...(doc.key ? { key: doc.key } : {}), evidence }));
    sr.run(doc.id, version, id, [...new Set(search.split(`${label} ${s.title ?? ''}`))].join(' '), [...new Set(search.split(s.text))].slice(0, 2000).join(' '), name.slice(0, 220));
    if (top) ed.run(doc.id, version, sha1(`${top.id}\u0000has_section\u0000${id}\u0000stated`).slice(0, 16), top.id, 'has_section', id, 'stated', JSON.stringify({ evidence }));
  }
}

export function openForReading(path: string): Database | null {
  if (!existsSync(path)) return null;
  const db = openReadOnly(path);
  db.exec('PRAGMA busy_timeout = 10000');
  if (infoOf(db).format !== Format) { db.close(); throw new KnowledgeError(`${path} is not a knowledge store this version reads`); }
  return db;
}

export function infoOf(db: Database, prefix = ''): Record<string, string> {
  return Object.fromEntries((db.prepare(`SELECT key, value FROM ${prefix}info`).all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
}

export interface Doc { id: string; source: string; scope: string; key: string | null; title: string | null; url: string | null }
export interface Section { anchor: string; title: string | null; text: string }
export interface KEntity { id: string; kind: string; name: string; attrs?: Record<string, unknown> }
export interface KEdge { src: string; rel: string; dst: string; provenance: 'stated' | 'inferred'; attrs?: Record<string, unknown> }
export interface Version { number: number; source_time: string; how: 'observed' | 'recovered'; observed_at?: string }

function checkAttrs(attrs: Record<string, unknown> | undefined, where: string): void {
  for (const k of Object.keys(attrs ?? {})) if (Personal.test(k)) throw new KnowledgeError(`${where}: the field "${k}" would name a person and is not kept`);
}

export function bodyHash(sections: Section[]): string {
  return sha1(sections.map(s => `${s.anchor}\u0000${s.title ?? ''}\u0000${s.text}`).join('\u0001'));
}

/**
 * Keeps one version of a document with its text and facts, in one transaction. A version already held with the same
 * text changes nothing; one held with other text is refused, since a source's version numbers do not change their text.
 */
export function putVersion(db: Database, doc: Doc, v: Version, sections: Section[], entities: KEntity[], edges: KEdge[]): 'added' | 'same' {
  if (!doc.id.startsWith(`${doc.source}:`)) throw new KnowledgeError(`document id ${doc.id} does not start with its source "${doc.source}:"`);
  if (v.how !== 'observed' && v.how !== 'recovered') throw new KnowledgeError(`a version is observed or recovered, not ${String(v.how)}`);
  const own = new Set(entities.map(e => e.id));
  for (const e of entities) {
    if (!e.id.startsWith(`${doc.source}:`)) throw new KnowledgeError(`entity ${e.id} does not start with its source "${doc.source}:"`);
    checkAttrs(e.attrs, e.id);
  }
  for (const e of edges) {
    if (!Object.hasOwn(Relations, e.rel)) throw new KnowledgeError(`"${e.rel}" is not a relation a document may have (${Object.keys(Relations).join(', ')})`);
    if (!own.has(e.src)) throw new KnowledgeError(`a fact of ${doc.id} starts at ${e.src}, which is not one of its own entities`);
    if (e.provenance !== 'stated' && e.provenance !== 'inferred') throw new KnowledgeError(`a document's fact is stated or inferred, not ${String(e.provenance)}`);
    if (e.provenance === 'inferred' && typeof e.attrs?.rule !== 'string') throw new KnowledgeError(`an inferred tie from ${e.src} to ${e.dst} names no rule`);
    checkAttrs(e.attrs, `${e.src} ${e.rel} ${e.dst}`);
  }
  const hash = bodyHash(sections);
  const had = db.prepare('SELECT held, body_hash FROM versions WHERE doc = ? AND number = ?').get(doc.id, v.number) as { held: number; body_hash: string | null } | undefined;
  if (had && had.held === 1) {
    if (had.body_hash === hash) return 'same';
    throw new KnowledgeError(`${doc.id} version ${v.number} is held with other text; a version's text does not change`);
  }
  const t = now();
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO documents(id, source, scope, key, title, url, state, first_seen, checked_at) VALUES (?, ?, ?, ?, ?, ?, 'visible', ?, ?)
                ON CONFLICT(id) DO UPDATE SET key = excluded.key, title = excluded.title, url = excluded.url, state = 'visible', state_at = NULL, checked_at = excluded.checked_at`)
      .run(doc.id, doc.source, doc.scope, doc.key, doc.title, doc.url, t, t);
    db.prepare('INSERT OR IGNORE INTO doc_scopes(doc, scope) VALUES (?, ?)').run(doc.id, doc.scope);
    db.prepare(`INSERT OR REPLACE INTO versions(doc, number, source_time, observed_at, how, held, body_hash) VALUES (?, ?, ?, ?, ?, 1, ?)`)
      .run(doc.id, v.number, iso(v.source_time, 'source_time'), v.observed_at ? iso(v.observed_at, 'observed_at') : v.how === 'observed' ? t : null, v.how, hash);
    const sec = db.prepare('INSERT INTO sections(doc, version, anchor, ord, title, text) VALUES (?, ?, ?, ?, ?, ?)');
    sections.forEach((s, i) => sec.run(doc.id, v.number, s.anchor, i, s.title, s.text));
    const en = db.prepare('INSERT INTO k_entities(doc, version, id, kind, name, provenance, attrs) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const sr = db.prepare('INSERT INTO k_search(doc, version, id, words, context, line) VALUES (?, ?, ?, ?, ?, ?)');
    for (const e of entities) {
      const attrs = { ...(e.attrs ?? {}), evidence: { kind: 'address', doc: doc.id, version: v.number, anchor: typeof e.attrs?.anchor === 'string' ? e.attrs.anchor : null, url: doc.url } };
      en.run(doc.id, v.number, e.id, e.kind, e.name, 'stated', JSON.stringify(attrs));
      const body = sections.find(s => s.anchor === e.attrs?.anchor)?.text ?? (e.id === doc.id ? sections.map(s => s.text).join(' ') : '');
      sr.run(doc.id, v.number, e.id, [...new Set(search.split(`${doc.key ?? ''} ${e.name}`))].join(' '),
        [...new Set(search.split(body).slice(0, 400))].join(' '), `${doc.key ? doc.key + ' ' : ''}${e.name}`.slice(0, 220));
    }
    const ed = db.prepare('INSERT OR REPLACE INTO k_edges(doc, version, id, src, rel, dst, provenance, attrs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const e of edges) {
      const anchor = (entities.find(x => x.id === e.src)?.attrs?.anchor as string | undefined) ?? null;
      const attrs = { ...(e.attrs ?? {}), evidence: { kind: 'address', doc: doc.id, version: v.number, anchor, url: doc.url } };
      ed.run(doc.id, v.number, sha1(`${e.src}\u0000${e.rel}\u0000${e.dst}\u0000${e.provenance}`).slice(0, 16), e.src, e.rel, e.dst, e.provenance, JSON.stringify(attrs));
    }
    derive(db, doc, v.number, sections, entities);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return 'added';
}

/** A version the source says exists, whose text was not read: listed so that a question about its time is not answered from another. */
export function knowVersion(db: Database, doc: Doc, v: Version): void {
  const t = now();
  db.prepare(`INSERT INTO documents(id, source, scope, key, title, url, state, first_seen, checked_at) VALUES (?, ?, ?, ?, ?, ?, 'visible', ?, ?)
              ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at`).run(doc.id, doc.source, doc.scope, doc.key, doc.title, doc.url, t, t);
  db.prepare('INSERT OR IGNORE INTO doc_scopes(doc, scope) VALUES (?, ?)').run(doc.id, doc.scope);
  db.prepare('INSERT OR IGNORE INTO versions(doc, number, source_time, observed_at, how, held, body_hash) VALUES (?, ?, ?, NULL, ?, 0, NULL)')
    .run(doc.id, v.number, iso(v.source_time, 'source_time'), v.how);
}

/** A document still visible to the identity but put aside by the source (a trashed page): left out of answers from `at` on, its history kept. */
export function setState(db: Database, doc: string, state: 'visible' | 'trashed', at: string): void {
  db.prepare('UPDATE documents SET state = ?, state_at = ?, checked_at = ? WHERE id = ?').run(state, state === 'visible' ? null : iso(at, 'state time'), now(), doc);
}

/**
 * The identity can no longer read the document (confirmed by the source): every version, section and fact of it is
 * deleted, and only a hash of its id is kept with the date and the reason, so a later sync does not read it as new.
 */
export function forget(db: Database, doc: string, why: string): number {
  db.exec('BEGIN');
  let n = 0;
  try {
    // A tie written by another document to this one goes too: it would name what can no longer be read.
    n += Number(db.prepare('DELETE FROM k_edges WHERE dst = ? OR dst IN (SELECT id FROM k_entities WHERE doc = ?)').run(doc, doc).changes);
    for (const t of ['k_edges', 'k_entities', 'k_search', 'k_refs', 'sections', 'versions', 'doc_scopes']) n += Number(db.prepare(`DELETE FROM ${t} WHERE doc = ?`).run(doc).changes);
    n += Number(db.prepare('DELETE FROM documents WHERE id = ?').run(doc).changes);
    db.prepare('INSERT OR REPLACE INTO removed(doc_hash, at, why) VALUES (?, ?, ?)').run(sha1(doc), now(), why);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  db.exec('VACUUM');
  return n;
}

export function noteSync(db: Database, source: string, scope: string, started: string, outcome: 'complete' | 'partial' | 'failed', detail = ''): void {
  db.prepare('INSERT OR REPLACE INTO syncs(source, scope, started_at, finished_at, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)').run(source, scope, started, now(), outcome, detail);
}

/**
 * Records which scopes a repository chose (its .ctx/sources.json as it is now) and returns every scope some repository
 * still chooses. `check` says what another repository chooses now: its scopes, null when it chooses none of this
 * tenant any more, or undefined when that cannot be told (its folder is away, its file cannot be read). A claim that
 * cannot be told is kept for the grace time, counted from that repository's last sync.
 */
export function claim(db: Database, repo: string, scopes: string[], check: (repo: string) => string[] | null | undefined, nowMs = Date.now()): string[] {
  const t = new Date(nowMs).toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM claims WHERE repo = ?').run(repo);
    const put = db.prepare('INSERT OR REPLACE INTO claims(repo, scope, at) VALUES (?, ?, ?)');
    for (const s of scopes) put.run(repo, s, t);
    const others = db.prepare('SELECT repo, max(at) AS at FROM claims WHERE repo <> ? GROUP BY repo').all(repo) as { repo: string; at: string }[];
    for (const o of others) {
      const now2 = o.repo === '' ? undefined : check(o.repo);
      if (now2 === undefined) { if (nowMs - Date.parse(o.at) > ClaimGraceMs) db.prepare('DELETE FROM claims WHERE repo = ?').run(o.repo); continue; }
      if (now2 === null) { db.prepare('DELETE FROM claims WHERE repo = ?').run(o.repo); continue; }
      for (const r of db.prepare('SELECT scope FROM claims WHERE repo = ?').all(o.repo) as { scope: string }[]) if (!now2.includes(r.scope)) db.prepare('DELETE FROM claims WHERE repo = ? AND scope = ?').run(o.repo, r.scope);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return (db.prepare('SELECT DISTINCT scope FROM claims ORDER BY scope').all() as { scope: string }[]).map(r => r.scope);
}

/** The scopes other repositories chose, with how many repositories each. */
export function claimedElsewhere(db: Database, repo: string): { scope: string; repos: number }[] {
  try { return (db.prepare("SELECT scope, count(*) AS repos FROM claims WHERE repo <> ? AND repo <> '' GROUP BY scope ORDER BY scope").all(repo) as { scope: string; repos: number }[]).map(r => ({ scope: r.scope, repos: Number(r.repos) })); }
  catch { return []; }
}

/** documents.scope names one scope that holds the document now: after a scope let go of some, it is set to one that still does. */
export function settle(db: Database): void {
  db.exec(`UPDATE documents SET scope = (SELECT min(s.scope) FROM doc_scopes s WHERE s.doc = documents.id)
           WHERE NOT EXISTS (SELECT 1 FROM doc_scopes s WHERE s.doc = documents.id AND s.scope = documents.scope)
             AND EXISTS (SELECT 1 FROM doc_scopes s WHERE s.doc = documents.id)`);
}
