// The retrieval layer reads what a harvester wrote and nothing else: .ctx/store.db (schema in docs/schema-v1.md),
// .ctx/links.json, and the files of the working tree. It imports no reader code, so either harvester can feed it
// (from harvest.ts it takes the layout of the store only, to make an empty one where there are documents and no code).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openReadOnly, Database, DatabaseSync } from '../sqlite.js';
import { MergedSchema, Schema as CodeSchema } from '../harvest.js';
import * as gitSafe from '../git.js';
import { differences } from '../fresh.js';
import * as versions from '../versions/db.js';
import * as overlay from '../knowledge/overlay.js';
import { nameOfDocument } from '../redact.js';

export interface Ent { id: string; kind: string; name: string; file: string | null; line_start: number | null; line_end: number | null; provenance: string; attrs: Record<string, unknown> }
export interface Edge { id: string; src: string; rel: string; dst: string; attrs: Record<string, unknown>; provenance: string; file: string | null; line: number | null }
export interface Gap { id: string; entity: string | null; reason: string; file: string | null; line: number | null; attrs: Record<string, unknown> }

/** committed: as in the commit that was read. uncommitted: read from an edited file that is still the same.
 *  stale: the file changed after it was read, or is gone. unknown: the store kept no fingerprint of the file. */
export type FileState = 'committed' | 'uncommitted' | 'stale' | 'unknown';

export interface Revision {
  engine: string;
  read_at_commit: string | null;
  read_at_branch: string | null;
  /** Files that already differed from that commit when they were read. */
  read_with_uncommitted: number;
  head: string | null;
  head_is_read_commit: boolean | null;
  /** Files the store read that are different now, or gone. Facts from them are marked stale. */
  changed_since_read: string[];
  /** Code files that did not exist when the store was read: nothing in the store is about them. */
  new_since_read: string[];
  /** False when git could not say which files changed: only the files a reply cites were compared. */
  whole_tree_checked: boolean;
  state: 'current' | 'stale';
  /** Set when the folder has no code store and the reply is from documents alone: nothing was looked for in code, so a
   *  reply without code facts says nothing about the code. Absent whenever a code store answered. */
  code?: 'unavailable';
  /** Set when the facts come from a kept revision of a commit and not from the working folder as last read. */
  kept?: { rev: string; asked: string; how: string; pipeline: string; reading: string; installed: number; gaps: number; compile_errors: number; read_now: boolean; seconds: number };
}

/** A kept revision to read in place of .ctx/store.db: the facts of `commit`, whose files are read from git. */
export interface Kept { row: versions.RevisionRow; commit: string; asked: string; read_now: boolean; seconds: number }

/** 3: as Milestone 1 wrote it. 4: edge ids hold no line. Both are read; only 4 can be kept as a revision. */
export const SupportedSchema = ['3', '4', '5'];
/** The ids of what a document source gives: an issue, a page, a section, a change. */
const FromDocument = /^(jira|confluence):/;
const EnvFile = /(^|\/)\.env(\.[^/]+)?$/;
const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');
const json = (s: string | null): Record<string, unknown> => { try { return s ? JSON.parse(s) as Record<string, unknown> : {}; } catch { return {}; } };

export class StoreError extends Error {}

/**
 * True when this folder has no code store at all and its .ctx/sources.json chooses documents: a question is then
 * answered from the documents alone. False for a store that is there in any form (damaged, of another layout, a link,
 * not readable): that is said as it always was. Whether the folder has code is not looked at.
 */
export function documentsOnly(root: string): boolean {
  try { lstatSync(join(root, '.ctx', 'store.db')); return false; }
  catch (e) { const c = (e as NodeJS.ErrnoException).code; if (c !== 'ENOENT' && c !== 'ENOTDIR') return false; }
  try { return (overlay.config(root)?.scopes.length ?? 0) > 0; } catch { return false; }
}

export class Store {
  readonly root: string;
  readonly db: Database;
  readonly meta: Record<string, string>;
  private readonly files = new Map<string, string>();
  private readonly edited: Set<string>;
  private readonly now = new Map<string, string | null>();
  private refs: Map<string, string> | null = null;
  private rev: Revision | null = null;

  /** Set when this reads a kept revision: every file is then the file as that commit has it, never the working folder's. */
  readonly kept: Kept | null;
  /** Set when there is no code store and documents answer alone: the tables of a code store, empty and in memory. Nothing is written under .ctx. */
  readonly codeless: boolean = false;
  /** Documents laid over the code's facts for this question (knowledge/overlay.ts), or null when none are configured. */
  readonly knowledge: overlay.Knowledge | null;
  private besideRels: string[] | null = null;
  private prefix: string | null = null;
  private readonly text = new Map<string, Buffer | null>();

  /**
   * `at`: an ISO time to take documents at; without it, a kept revision takes them at its commit's date, else their latest version.
   * `documents` false: the documents are not attached or tied to the code at all, for a question that asked for none.
   */
  constructor(root: string, kept: Kept | null = null, at: string | null = null, documents = true) {
    this.root = resolve(root);
    this.kept = kept;
    if (kept) {
      const db = versions.openForReading(this.root);
      if (!db) throw new StoreError(`${versions.pathOf(this.root)} is not there`);
      try { versions.views(db, kept.row.id, kept.commit); } catch (e) { db.close(); throw new StoreError((e as Error).message); }
      this.db = db;
    } else {
      const path = join(this.root, '.ctx', 'store.db');
      if (documentsOnly(this.root)) {
        this.codeless = true;
        this.db = new DatabaseSync(':memory:');
        this.db.exec(CodeSchema);
        this.db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('schema_version', MergedSchema);
      } else {
        if (!existsSync(path)) throw new StoreError(`${path} is not there: run \`contexus index\` in ${this.root} first`);
        this.db = openReadOnly(path);
      }
    }
    this.meta = Object.fromEntries((this.db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
    if (!SupportedSchema.includes(this.meta.schema_version ?? ''))
      throw new StoreError(`the store has schema ${this.meta.schema_version ?? 'unknown'} and this version reads schema ${SupportedSchema.join(' and ')}: run \`contexus index\` again`);
    let by: overlay.Knowledge['by'] = at !== null ? 'date' : 'latest';
    if (at === null && kept) { const t = this.git('log', '-1', '--format=%cI', kept.commit)?.trim(); if (t) { at = overlay.isoTime(t); by = 'commit date'; } }
    try { this.knowledge = documents ? overlay.attach(this.db, this.root, at, by, kept ? kept.commit : null) : null; }
    catch (e) { this.db.close(); throw new StoreError((e as Error).message); }
    // A code store is opened read-only, and the documents attached to it with it. The store in memory is not: from here on it only reads.
    if (this.codeless) this.db.exec('PRAGMA query_only = ON');
    for (const r of this.db.prepare('SELECT path, hash FROM files').all() as { path: string; hash: string }[]) this.files.set(r.path, r.hash);
    let edited: string[] = [];
    try { edited = JSON.parse(this.meta.uncommitted ?? '[]') as string[]; } catch { /* none recorded */ }
    this.edited = new Set(kept ? [] : edited);
    // A kept revision also knows the hash of each file it read besides the code (a manifest, a SQL file), so their source can be shown.
    // A settings file is known by the names in it only: its text cannot be checked, and is not shown.
    if (kept) {
      try { for (const [p, h] of Object.entries(JSON.parse(this.meta.watched ?? '{}') as Record<string, string>)) if (!this.files.has(p) && !h.startsWith('names:')) this.files.set(p, h); }
      catch { /* none recorded */ }
    }
  }

  /** A file's bytes as the kept revision's commit has them: null when it is not in that commit, or the commit is not in this clone. */
  private atCommit(file: string): Buffer | null {
    if (this.text.has(file)) return this.text.get(file)!;
    this.prefix ??= (this.git('rev-parse', '--show-prefix') ?? '').trim();
    let b: Buffer | null = null;
    try {
      b = execFileSync('git', gitSafe.args(this.root, ['cat-file', 'blob', `${this.kept!.commit}:${this.prefix}${file}`]), { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });
    } catch { /* not there */ }
    this.text.set(file, b);
    return b;
  }

  close(): void { this.db.close(); }

  /** The relations documents state about code: listed beside it, never walked. */
  besideRelations(): string[] { return this.besideRels ??= this.knowledge?.documents ? overlay.beside(this.db) : []; }
  /** A document's section as one version holds it. */
  /** The scopes that hold a document. */
  docScopes(doc: string): string[] {
    try { return (this.db.prepare('SELECT scope FROM k.doc_scopes WHERE doc = ?').all(doc) as { scope: string }[]).map(r => r.scope); } catch { /* a store of before */ }
    try { const s = (this.db.prepare('SELECT scope FROM k.documents WHERE id = ?').get(doc) as { scope: string } | undefined)?.scope; return s ? [s] : []; } catch { return []; }
  }
  /** The documents answered now whose key, or whose title, is exactly this (letters of either case): their ids. */
  docsNamed(term: string): string[] {
    if (!this.knowledge?.documents) return [];
    try {
      return (this.db.prepare('SELECT d.id FROM k.documents d JOIN temp.kpick p ON p.doc = d.id WHERE d.key = ? OR lower(d.title) = lower(?) ORDER BY d.id LIMIT 12').all(term.toUpperCase(), term) as { id: string }[]).map(r => r.id);
    } catch { return []; }
  }
  /** Every version of a document the store knows, newest first: its number, when the source timed it, how it came to be held, and whether its text is held. */
  docVersions(doc: string): { number: number; source_time: string; how: string; held: boolean }[] {
    try { return (this.db.prepare('SELECT number, source_time, how, held FROM k.versions WHERE doc = ? ORDER BY number DESC').all(doc) as { number: number; source_time: string; how: string; held: number }[]).map(v => ({ ...v, held: v.held === 1 })); }
    catch { return []; }
  }
  /** When a version of a document was made at its source, or null. */
  versionTime(doc: string, version: number): string | null {
    try { return (this.db.prepare('SELECT source_time FROM k.versions WHERE doc = ? AND number = ?').get(doc, version) as { source_time: string } | undefined)?.source_time ?? null; } catch { return null; }
  }
  section(doc: string, version: number, anchor: string | null): overlay.Held | null { return this.knowledge?.documents ? overlay.section(this.db, doc, version, anchor) : null; }

  // ---- rows

  private ent(r: Record<string, unknown> | undefined): Ent | null {
    if (!r) return null;
    // A thing of a document is named by whoever wrote the document: its name, and what it carries beside it, are shown as data.
    if (FromDocument.test(r.id as string)) {
      const attrs = json(r.attrs as string | null);
      for (const k in attrs) if (typeof attrs[k] === 'string') attrs[k] = nameOfDocument(attrs[k] as string);
      return { id: r.id as string, kind: r.kind as string, name: nameOfDocument(r.name as string), file: r.file as string | null, line_start: r.line_start as number | null,
        line_end: r.line_end as number | null, provenance: r.provenance as string, attrs };
    }
    return { id: r.id as string, kind: r.kind as string, name: r.name as string, file: r.file as string | null, line_start: r.line_start as number | null,
      line_end: r.line_end as number | null, provenance: r.provenance as string, attrs: json(r.attrs as string | null) };
  }
  private edge(r: Record<string, unknown>): Edge {
    return { id: r.id as string, src: r.src as string, rel: r.rel as string, dst: r.dst as string, attrs: json(r.attrs as string | null),
      provenance: r.provenance as string, file: r.evidence_file as string | null, line: r.evidence_line as number | null };
  }

  entity(id: string): Ent | null {
    return this.ent(this.db.prepare('SELECT * FROM entities WHERE id = ?').get(id) as Record<string, unknown> | undefined);
  }

  /** One number asked of the store (the query names its result n). */
  count(sql: string): number { return Number((this.db.prepare(sql).get() as { n: number } | undefined)?.n ?? 0); }
  edgeById(id: string): Edge | null {
    const r = this.db.prepare('SELECT * FROM edges WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.edge(r) : null;
  }
  from(id: string, rels?: readonly string[]): Edge[] { return this.edges('src', id, rels); }
  to(id: string, rels?: readonly string[]): Edge[] { return this.edges('dst', id, rels); }
  private edges(col: 'src' | 'dst', id: string, rels?: readonly string[]): Edge[] {
    const where = rels && rels.length > 0 ? ` AND rel IN (${rels.map(() => '?').join(',')})` : '';
    // The statement is made once for each form of the question (the column, and how many relations are named) and
    // kept with this store: a question asks for the connections of many things, and making the statement anew for
    // each took most of the time of asking.
    const sql = `SELECT * FROM edges WHERE ${col} = ?${where} ORDER BY rel, evidence_file, evidence_line, id`;
    let q = this.asked.get(sql);
    if (!q) this.asked.set(sql, q = this.db.prepare(sql));
    const rows = q.all(id, ...(rels ?? [])) as Record<string, unknown>[];
    return rows.map(r => this.edge(r));
  }
  private readonly asked = new Map<string, ReturnType<Database['prepare']>>();
  inFile(file: string): Ent[] {
    return (this.db.prepare('SELECT * FROM entities WHERE file = ? ORDER BY line_start, id').all(file) as Record<string, unknown>[]).map(r => this.ent(r)!);
  }
  byName(name: string, kind: string | null): Ent[] {
    const rows = (kind
      ? this.db.prepare('SELECT * FROM entities WHERE kind = ? AND (name = ? COLLATE NOCASE OR name LIKE ? ESCAPE \'\\\') ORDER BY length(name), id LIMIT 200').all(kind, name, '%.' + like(name))
      : this.db.prepare('SELECT * FROM entities WHERE name = ? COLLATE NOCASE OR name LIKE ? ESCAPE \'\\\' ORDER BY length(name), id LIMIT 200').all(name, '%.' + like(name))) as Record<string, unknown>[];
    return rows.map(r => this.ent(r)!);
  }
  gapsOf(ids: readonly string[]): Gap[] {
    const out: Gap[] = [];
    const q = this.db.prepare('SELECT * FROM gaps WHERE entity = ? ORDER BY file, line, id');
    for (const id of ids) for (const r of q.all(id) as Record<string, unknown>[])
      out.push({ id: r.id as string, entity: r.entity as string | null, reason: r.reason as string, file: r.file as string | null, line: r.line as number | null, attrs: json(r.attrs as string | null) });
    return out;
  }

  /** A short handle for an entity: ids of .NET members are whole signatures. */
  ref(id: string): string { return 'e:' + createHash('sha1').update(id).digest('hex').slice(0, 12); }
  fromRef(ref: string): string | null {
    if (!this.refs) {
      this.refs = new Map();
      for (const r of this.db.prepare('SELECT id FROM entities').all() as { id: string }[]) this.refs.set(this.ref(r.id), r.id);
    }
    return this.refs.get(ref) ?? null;
  }

  // ---- which revision of the code a fact is about

  private fingerprint(file: string): string | null {
    if (this.now.has(file)) return this.now.get(file)!;
    let h: string | null = null;
    if (this.kept) {
      const b = this.atCommit(file);
      h = b ? sha1(b) : null;
      // The revision was read from files git wrote, and where git converts line endings on the way out (Git for
      // Windows by default, or by .gitattributes) those have CR LF where the commit has LF: the same file. It is the
      // file that was read when the commit's bytes, with the endings git writes here, are the bytes that were read.
      const read = this.files.get(file);
      if (b && read !== undefined && h !== read) { const out = this.asCheckedOut(file, b); if (out && sha1(out) === read) h = read; }
    }
    else try { const abs = join(this.root, file); if (statSync(abs).isFile()) h = sha1(readFileSync(abs)); } catch { /* gone */ }
    this.now.set(file, h);
    return h;
  }

  private endings: { autocrlf: string; eol: string } | null = null;
  /**
   * A commit's file with the line endings git gives it on checkout in this repository, when those are CR LF, else null:
   * by the file's attributes (text, eol; .gitattributes as the kept commit has it, where this git can read that, else
   * as the folder has it) and core.autocrlf and core.eol, as git decides it. Only git's own conversion of endings is
   * followed: no filter the repository names is run or read, and git is asked only for attributes and settings.
   */
  private asCheckedOut(file: string, b: Buffer): Buffer | null {
    if (!b.includes(10)) return null;
    this.endings ??= { autocrlf: (this.git('config', '--get', 'core.autocrlf') ?? '').trim().toLowerCase(), eol: (this.git('config', '--get', 'core.eol') ?? '').trim().toLowerCase() };
    const said = this.git('check-attr', '--source', this.kept!.commit, '-z', 'text', 'eol', '--', file) ?? this.git('check-attr', '-z', 'text', 'eol', '--', file);
    if (said === null) return null;
    const parts = said.split('\0'), attr: Record<string, string> = {};
    for (let i = 0; i + 2 < parts.length; i += 3) attr[parts[i + 1]] = parts[i + 2];
    const text = attr.text ?? 'unspecified', eol = attr.eol ?? 'unspecified', { autocrlf } = this.endings;
    // -text: never converted. eol=lf, or core.autocrlf=input: LF on the way out.
    if (text === 'unset' || eol === 'lf') return null;
    const sure = text === 'set' || eol === 'crlf';   // said to be text: converted whatever is in it
    let crlf: boolean;
    if (eol === 'crlf') crlf = true;
    else if (autocrlf === 'true') crlf = true;
    else if (autocrlf === 'input' || text === 'unspecified') crlf = false;
    else crlf = this.endings.eol === 'crlf' || ((this.endings.eol === '' || this.endings.eol === 'native') && process.platform === 'win32');
    if (!crlf) return null;
    // Where git decides by looking (text=auto, or core.autocrlf with no attribute), a file with a NUL or with a CR in the commit is left as it is.
    if (!sure && (b.includes(0) || b.includes(13))) return null;
    const out: number[] = [];
    for (let i = 0; i < b.length; i++) { if (b[i] === 10 && (i === 0 || b[i - 1] !== 13)) out.push(13); out.push(b[i]); }
    return Buffer.from(out);
  }

  stateOf(file: string | null): FileState {
    if (file === null) return 'unknown';
    const read = this.files.get(file);
    if (read === undefined) return this.kept ? 'unknown' : existsSync(join(this.root, file)) ? 'unknown' : 'stale';
    if (this.fingerprint(file) !== read) return 'stale';
    return this.edited.has(file) ? 'uncommitted' : 'committed';
  }

  revision(): Revision {
    if (this.rev) return this.rev;
    if (this.kept) {
      const k = this.kept, head = this.git('rev-parse', 'HEAD')?.trim() || null;
      return this.rev = {
        engine: k.row.engine, read_at_commit: k.commit, read_at_branch: null, read_with_uncommitted: 0, head, head_is_read_commit: head === null ? null : head === k.commit,
        changed_since_read: [], new_since_read: [], whole_tree_checked: true, state: 'current',
        kept: { rev: k.row.id, asked: k.asked, how: k.row.how, pipeline: k.row.pipeline, reading: k.row.reading, installed: k.row.environment.length,
          gaps: k.row.analysis.gaps, compile_errors: k.row.analysis.compile_errors, read_now: k.read_now, seconds: k.seconds },
      };
    }
    if (this.codeless)
      return this.rev = { engine: 'none', read_at_commit: null, read_at_branch: null, read_with_uncommitted: 0, head: this.git('rev-parse', 'HEAD')?.trim() || null, head_is_read_commit: null,
        changed_since_read: [], new_since_read: [], whole_tree_checked: false, state: 'current', code: 'unavailable' };
    const commit = this.meta.snapshot && this.meta.snapshot.length > 0 ? this.meta.snapshot : null;
    const head = this.git('rev-parse', 'HEAD')?.trim() || null;
    // The comparison `status` and a question on the command line make (fresh.ts), not one of its own: the tools then
    // call a folder changed exactly when they do, and start a read in the background only for a file a reader takes in.
    const d = differences(this.root, this.meta, this.files);
    this.rev = {
      engine: this.meta.engine ?? 'unknown', read_at_commit: commit, read_at_branch: this.meta.branch ?? null, read_with_uncommitted: this.edited.size,
      head, head_is_read_commit: head !== null && commit !== null ? head === commit : null,
      changed_since_read: d.changed, new_since_read: d.added, whole_tree_checked: true,
      state: d.changed.length > 0 || d.added.length > 0 ? 'stale' : 'current',
    };
    return this.rev;
  }

  /** A file a reply cites turned out stale though git did not name it (no git here): the revision says so too. */
  noteStale(file: string): void {
    const r = this.revision();
    if (!r.changed_since_read.includes(file)) { r.changed_since_read.push(file); r.changed_since_read.sort(); r.state = 'stale'; }
  }

  git(...args: string[]): string | null {
    try {
      return execFileSync('git', gitSafe.args(this.root, ['-c', 'core.quotepath=off', ...args]), { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).toString('utf8');
    } catch { return null; }
  }

  /** Lines of a file as it is now (for a kept revision: as its commit has it, never the working folder's), or null. */
  lines(file: string): string[] | null {
    if (this.kept) return this.atCommit(file)?.toString('utf8').split(/\r?\n/) ?? null;
    try { return readFileSync(join(this.root, file), 'utf8').split(/\r?\n/); } catch { return null; }
  }
}

const like = (s: string) => s.replace(/[\\%_]/g, c => '\\' + c);
