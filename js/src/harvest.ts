// Reading the code is the readers' job, one per language family, each run as its own step and each writing only its
// own facts (a part: one store file, docs/schema-v1.md). Everything after that is the same code for every language
// and works from the store made here by putting the parts together: nothing a reader holds in memory is used.
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { longPath, replaceFile } from './files.js';
import { fileURLToPath } from 'node:url';
import { attrsJson, ordinal, sha } from './facts.js';
import * as fingerprint from './fingerprint.js';
import * as gitSafe from './git.js';
import { Database, checkLinks, openForWriting, openReadOnly } from './sqlite.js';
import * as store from './store.js';
import * as testing from './testing.js';
import type { WorkspaceInfo } from './workspace.js';

export type Meta = Record<string, string>;
export class HarvestError extends Error {}

/** The schema of the store everything after the readers works from: a part's tables, and which reader each row came from. */
export const MergedSchema = '5';

// ---- the readers, as programs

export interface Program { engine: string; command: string; args: string[]; version: string; fingerprint: string }
const found = new Map<string, Program | null>();

/**
 * The program that reads code of this engine. The JavaScript reader is this package. The .NET reader is looked for
 * where the person put it (CONTEXUS_DOTNET: its dll or its command) or where `dotnet tool install -g` puts it; never
 * taken from a file in the repository, which could name any program.
 */
export function program(engine: string): Program | null {
  if (found.has(engine)) return found.get(engine)!;
  let h: Program | null = null;
  if (engine === 'js') {
    const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'contexus.js');
    h = { engine, command: process.execPath, args: [bin], version: fingerprint.version(), fingerprint: fingerprint.own() };
  } else if (engine === 'dotnet') {
    const named = process.env.CONTEXUS_DOTNET;
    // The .NET tool's own command, contexus-dotnet; `contexus` is what it was named before 1.0.0-preview.3.
    const exe = (name: string) => join(homedir(), '.dotnet', 'tools', process.platform === 'win32' ? `${name}.exe` : name);
    const tool = existsSync(exe('contexus-dotnet')) ? exe('contexus-dotnet') : exe('contexus');
    // CONTEXUS_DOTNET=none: read without it, whatever is installed.
    if (named === 'none') h = null;
    else if (named && existsSync(named)) h = /\.dll$/i.test(named) ? { engine, command: 'dotnet', args: [resolve(named)], version: '', fingerprint: '' } : { engine, command: resolve(named), args: [], version: '', fingerprint: '' };
    else if (existsSync(tool)) h = { engine, command: tool, args: [], version: '', fingerprint: '' };
    if (h) {
      // Asked of the program itself: the build that will read is the build that is named in the store.
      const v = spawnSync(h.command, [...h.args, 'fingerprint', '--json'], { encoding: 'utf8', timeout: 60_000 });
      try {
        const doc = JSON.parse(v.stdout ?? '') as { version?: string; fingerprint?: string };
        if (v.status === 0 && typeof doc.version === 'string') { h.version = doc.version; h.fingerprint = doc.fingerprint ?? ''; } else { h = null; tooOld = true; }
        // A reader and a core of different versions are not run together: what one writes the other may read another way.
        if (h && h.version !== fingerprint.version() && process.env.CONTEXUS_ANY_VERSION !== '1') { otherVersion = h.version; h = null; }
      } catch { h = null; tooOld = true; }
    }
  }
  found.set(engine, h);
  return h;
}

let tooOld = false;
let otherVersion: string | null = null;
/** Why there is no .NET reader to run: said wherever C# code is left unread. */
export function dotnetMissing(): string {
  return otherVersion !== null ? `the .NET reader on this machine is version ${otherVersion} and this is version ${fingerprint.version()}, and the two are not run together: bring both to the same version (\`dotnet tool update -g Contexus --version ${fingerprint.version()}\`, or \`npm install -g contexus@${otherVersion}\`)`
    : tooOld ? `the .NET reader on this machine is an older version that this one cannot run as a reader: update it with \`dotnet tool update -g Contexus --version ${fingerprint.version()}\``
    : `the .NET reader was not found on this machine: install it with \`dotnet tool install -g Contexus --version ${fingerprint.version()}\` (its command is contexus-dotnet; it needs the .NET SDK 8 or newer), or set CONTEXUS_DOTNET to its dll or command`;
}

/** How the readers on this machine would be named in a store they wrote now: what a kept store or revision is compared with. */
export function pipelineNow(engines: readonly string[]): string {
  return engines.map(e => { const p = program(e); return p ? fingerprint.label(e, p.version, p.fingerprint) : `${e}@not installed`; }).join(', ');
}

// ---- which languages a folder holds

const DotnetCode = /\.(cs|vb|csproj|vbproj|sln|slnx)$/i;
const DotnetSkip = new Set(['bin', 'obj', 'node_modules', '.git', '.ctx']);

/** True when the folder holds code the .NET reader reads. Asked of git where there is one, else of the folder. */
export function hasDotnet(root: string): boolean {
  const inSkipped = (p: string) => p.split('/').slice(0, -1).some(d => DotnetSkip.has(d));
  try {
    const out = execFileSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard']), { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
    return out.split('\0').some(p => DotnetCode.test(p) && !inSkipped(p));
  } catch { /* not a git folder: look at the files */ }
  const walk = (dir: string, depth: number): boolean => {
    if (depth > 12) return false;
    let names: string[];
    try { names = readdirSync(dir); } catch { return false; }
    if (names.some(n => DotnetCode.test(n))) return true;
    return names.some(n => { if (DotnetSkip.has(n) || n.startsWith('.')) return false; try { return statSync(join(dir, n)).isDirectory() && walk(join(dir, n), depth + 1); } catch { return false; } });
  };
  return walk(root, 0);
}

// ---- one part per reader

export interface Part { engine: string; path: string }
export interface JsStats { projects: number; files: number; skipped: number; masked: number; workspaces: WorkspaceInfo[] }
export interface DotnetStats { projects_read: number; projects_full: number; projects_not_read: number; masked: number; problems: string[] }
export interface NotRead { engine: string; why: string }

export interface Options {
  version: string;
  log: (s: string) => void;
  /** The folder is a checkout: the commit, the branch and the uncommitted files are asked of git. Otherwise it is the files of `commit`. */
  workTree: boolean;
  commit?: string;
  /** .NET only: load the projects through MSBuild (runs what they define). Off unless asked. */
  build?: boolean;
  noRestore?: boolean;
  /** Read only these engines again; the other parts are kept as they are. */
  only?: readonly string[];
  /** Keep each reader's own file packed (.db.gz) once the store is written: it holds the facts the store holds, and is opened only to put a store together again. */
  packParts?: boolean;
}

export interface Result { engines: string[]; parts: Part[]; not_read: NotRead[]; js: JsStats | null; dotnet: DotnetStats | null; meta: Meta }

/** The .NET code of a folder, read by the .NET reader as a program. Null when it says there is none. */
function dotnetPart(root: string, out: string, o: Options, p: Program): DotnetStats | null {
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.new${process.pid}`;
  if (existsSync(tmp)) rmSync(tmp);
  const args = [...p.args, 'harvest', root, '--out', tmp, ...(o.workTree ? ['--worktree'] : ['--commit', o.commit ?? '']), ...(o.build ? ['--build'] : []), ...(o.noRestore ? ['--no-restore'] : [])];
  const r = spawnSync(p.command, args, { encoding: 'utf8', timeout: 6 * 3_600_000, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status === 3) return null;
  if (r.status !== 0 || !existsSync(tmp)) {
    if (existsSync(tmp)) rmSync(tmp);
    throw new HarvestError(`the .NET reader could not read ${root}: ${(r.stderr || r.stdout || r.error?.message || 'no output').trim().split('\n').slice(-3).join(' ')}`);
  }
  replaceFile(tmp, out);
  const meta = metaOf(out);
  try { return JSON.parse(meta.summary ?? '') as DotnetStats; } catch { return { projects_read: 0, projects_full: 0, projects_not_read: 0, masked: 0, problems: [] }; }
}

export function metaOf(path: string): Meta {
  const db = openReadOnly(path);
  try { return Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string | null }[]).map(r => [r.key, r.value ?? ''])); } finally { db.close(); }
}

/**
 * Reads a folder with every reader that has code there and writes one store from the parts. `partsDir` keeps each
 * reader's own file, so reading one language again never touches what another reader found. Null when no reader
 * found code. Code of a language whose reader is not on this machine is said in `not_read` and in the store, never
 * passed over in silence.
 */
export async function run(root: string, out: string, partsDir: string, o: Options): Promise<Result | null> {
  root = longPath(root);
  const part = (engine: string) => join(partsDir, `${engine}.db`);
  const packed = (engine: string) => part(engine) + '.gz';
  // A part kept packed is the same part: it is unpacked when it is put into a store again, and never read packed.
  const kept = (engine: string) => existsSync(part(engine)) || existsSync(packed(engine));
  const drop = (engine: string) => { for (const f of [part(engine), packed(engine)]) if (existsSync(f)) rmSync(f); };
  const unpack = async (engine: string) => {
    if (existsSync(part(engine)) || !existsSync(packed(engine))) return;
    const tmp = `${part(engine)}.unpack${process.pid}`;
    try { await pipeline(createReadStream(packed(engine)), createGunzip(), createWriteStream(tmp)); renameSync(tmp, part(engine)); }
    catch (e) { if (existsSync(tmp)) rmSync(tmp); throw new HarvestError(`${packed(engine)} could not be unpacked (${(e as Error).message}): run \`contexus index --force\` to read the code again`); }
  };
  const wanted = (engine: string) => !o.only || o.only.includes(engine) || !kept(engine);
  const not_read: NotRead[] = [];
  let js: JsStats | null = null, dotnet: DotnetStats | null = null;
  const parts: Part[] = [];

  if (hasDotnet(root)) {
    const p = program('dotnet');
    if (!wanted('dotnet')) { await unpack('dotnet'); parts.push({ engine: 'dotnet', path: part('dotnet') }); }
    else if (p === null) {
      // What the .NET reader found before is never thrown away because it is not here to read again: its own file
      // is kept and said to be from an earlier read; a store it wrote alone, in the older layout, is left as it is.
      if (kept('dotnet')) { await unpack('dotnet'); parts.push({ engine: 'dotnet', path: part('dotnet') }); not_read.push({ engine: 'dotnet', why: `${dotnetMissing()}; what it found at its last read is kept and may be out of date` }); }
      else if (existsSync(out) && (metaOf(out).engine ?? '').split('+').includes('dotnet'))
        throw new HarvestError(`${out} holds what the .NET reader found, and it cannot be read again here because ${dotnetMissing()}. It was left as it is.`);
      else not_read.push({ engine: 'dotnet', why: dotnetMissing() });
    }
    else {
      o.log(`Reading the .NET code (${fingerprint.label('dotnet', p.version, p.fingerprint)})`);
      dotnet = dotnetPart(root, part('dotnet'), o, p);
      if (dotnet !== null) { parts.push({ engine: 'dotnet', path: part('dotnet') }); if (existsSync(packed('dotnet'))) rmSync(packed('dotnet')); } else drop('dotnet');
    }
  } else drop('dotnet');

  if (!wanted('js')) { await unpack('js'); parts.push({ engine: 'js', path: part('js') }); }
  else {
    // The JavaScript reader is loaded only when there is something for it to read: nothing after the readers needs the compiler it brings.
    js = (await import('./jsread.js')).part(root, part('js') + `.new${process.pid}`, o);
    if (js !== null) { renameSync(part('js') + `.new${process.pid}`, part('js')); parts.push({ engine: 'js', path: part('js') }); if (existsSync(packed('js'))) rmSync(packed('js')); }
    else drop('js');
  }
  if (parts.length === 0) return not_read.length > 0 ? { engines: [], parts, not_read, js, dotnet, meta: {} } : null;
  parts.sort((a, b) => ordinal(a.engine, b.engine));
  const meta = merge(parts, out, not_read);
  if (o.packParts) for (const p of parts) {
    // The store is written: the part is packed, or, when it was only unpacked for this, removed again. A part that
    // cannot be packed stays as it is.
    const gz = packed(p.engine), tmp = `${gz}.tmp${process.pid}`;
    try {
      if (!existsSync(gz)) { await pipeline(createReadStream(p.path), createGzip({ level: 1 }), createWriteStream(tmp)); renameSync(tmp, gz); }
      rmSync(p.path);
    } catch { if (existsSync(tmp)) rmSync(tmp); }
  }
  return { engines: parts.map(p => p.engine), parts, not_read, js, dotnet, meta };
}

// ---- one store from the parts

/** The tables of .ctx/store.db. Also made empty, in memory, when a folder has documents and no code store (serve/store.ts). */
export const Schema = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE files (path TEXT PRIMARY KEY, hash TEXT NOT NULL, commit_sha TEXT NOT NULL, engine TEXT);
CREATE TABLE entities (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
  file TEXT, line_start INT, line_end INT,
  provenance TEXT NOT NULL, commit_sha TEXT NOT NULL, file_hash TEXT,
  stale INT DEFAULT 0, attrs TEXT, content_hash TEXT, engine TEXT
);
CREATE TABLE edges (
  id TEXT PRIMARY KEY, src TEXT NOT NULL REFERENCES entities(id), rel TEXT NOT NULL, dst TEXT NOT NULL,
  disc TEXT, attrs TEXT, provenance TEXT NOT NULL, origin TEXT, review INT DEFAULT 0,
  evidence_file TEXT, evidence_line INT, commit_sha TEXT NOT NULL, stale INT DEFAULT 0, content_hash TEXT, engine TEXT
);
CREATE TABLE search (id TEXT PRIMARY KEY, words TEXT NOT NULL, context TEXT NOT NULL, role INT NOT NULL, line TEXT NOT NULL);
CREATE TABLE gaps (
  id TEXT PRIMARY KEY, entity TEXT, reason TEXT, file TEXT, line INT, commit_sha TEXT,
  stale INT DEFAULT 0, attrs TEXT, content_hash TEXT, engine TEXT
);
-- A thing more than one reader has (a route one serves and the other calls, a table, a setting): each reader's own row, as it wrote it.
CREATE TABLE entity_parts (id TEXT NOT NULL, engine TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, file TEXT, line_start INT, line_end INT, provenance TEXT NOT NULL, attrs TEXT, PRIMARY KEY (id, engine)) WITHOUT ROWID;`;

const Indexes = `
CREATE INDEX edges_src ON edges(src, rel);
CREATE INDEX edges_dst ON edges(dst, rel);
CREATE INDEX entities_kind ON entities(kind, name);`;

interface EntityRow { id: string; kind: string; name: string; file: string | null; line_start: number | null; line_end: number | null; provenance: string; attrs: string | null; engine?: string }

const parse = <T>(s: string | null | undefined, or: T): T => { try { return s ? JSON.parse(s) as T : or; } catch { return or; } };

/**
 * Puts the parts into one store. A row only one reader has is copied as it is, with the reader's name. A row two
 * readers have is one row that says both: for a thing (an entity) the row of the reader that has it in its own code
 * leads, what only the other knows is added, and each reader's own row is kept beside it in entity_parts; nothing
 * either reader wrote is dropped. Returns the store's meta.
 */
export function merge(parts: readonly Part[], out: string, notRead: readonly NotRead[] = []): Meta {
  const tmp = `${out}.tmp${process.pid}`;
  for (const f of [tmp, tmp + '-journal']) if (existsSync(f)) rmSync(f);
  mkdirSync(dirname(out), { recursive: true });
  const db: Database = openForWriting(tmp);
  const metas: Meta[] = [];
  try {
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA cache_size = -262144; PRAGMA temp_store = MEMORY;');
    db.exec(Schema);
    parts.forEach((p, i) => db.prepare(`ATTACH DATABASE ? AS p${i}`).run(p.path));
    db.exec('BEGIN');
    parts.forEach((p, i) => {
      const e = p.engine, s = `p${i}`;
      const meta = Object.fromEntries((db.prepare(`SELECT key, value FROM ${s}.meta`).all() as { key: string; value: string | null }[]).map(r => [r.key, r.value ?? '']));
      if (meta.schema_version !== store.SchemaVersion) throw new HarvestError(`the ${e} reader wrote schema ${meta.schema_version ?? 'unknown'} and this version puts together schema ${store.SchemaVersion}: update the reader`);
      metas.push(meta);
      db.prepare(`INSERT INTO files(path, hash, commit_sha, engine) SELECT path, hash, commit_sha, ? FROM ${s}.files WHERE true
                  ON CONFLICT(path) DO UPDATE SET engine = files.engine || ',' || excluded.engine`).run(e);

      // Things both readers have: one row, led by the reader that has the thing in its own code.
      const both = db.prepare(`SELECT b.id, b.kind, b.name, b.file, b.line_start, b.line_end, b.provenance, b.attrs,
                                      a.kind AS a_kind, a.name AS a_name, a.file AS a_file, a.line_start AS a_ls, a.line_end AS a_le, a.provenance AS a_prov, a.attrs AS a_attrs, a.engine AS a_engine
                               FROM ${s}.entities b JOIN main.entities a ON a.id = b.id`).all() as unknown as (EntityRow & { a_kind: string; a_name: string; a_file: string | null; a_ls: number | null; a_le: number | null; a_prov: string; a_attrs: string | null; a_engine: string })[];
      const keep = db.prepare('INSERT OR IGNORE INTO entity_parts(id, engine, kind, name, file, line_start, line_end, provenance, attrs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const set = db.prepare('UPDATE entities SET kind = ?, name = ?, file = ?, line_start = ?, line_end = ?, provenance = ?, attrs = ?, content_hash = ?, engine = ? WHERE id = ?');
      const led = new Set<string>();
      for (const b of both) {
        const a: EntityRow = { id: b.id, kind: b.a_kind, name: b.a_name, file: b.a_file, line_start: b.a_ls, line_end: b.a_le, provenance: b.a_prov, attrs: b.a_attrs };
        if (!b.a_engine.includes(',')) keep.run(a.id, b.a_engine, a.kind, a.name, a.file, a.line_start, a.line_end, a.provenance, a.attrs);
        keep.run(b.id, e, b.kind, b.name, b.file, b.line_start, b.line_end, b.provenance, b.attrs);
        const second = (a.kind === 'external' && b.kind !== 'external') || (a.file === null && b.file !== null && !(b.kind === 'external' && a.kind !== 'external'));
        const [lead, other] = second ? [b, a] : [a, b];
        if (second) led.add(b.id);
        const where = lead.file !== null ? lead : other;
        const attrs = attrsJson({ ...parse<Record<string, unknown>>(other.attrs, {}), ...parse<Record<string, unknown>>(lead.attrs, {}) });
        const provenance = a.provenance === 'parsed' || b.provenance === 'parsed' ? 'parsed' : lead.provenance;
        set.run(lead.kind, lead.name, where.file, where.line_start, where.line_end, provenance, attrs,
                sha(lead.kind, lead.name, where.file ?? '', where.line_start?.toString() ?? '', where.line_end?.toString() ?? '', provenance, attrs), `${b.a_engine},${e}`, b.id);
      }
      db.prepare(`INSERT INTO entities(id, kind, name, file, line_start, line_end, provenance, commit_sha, file_hash, stale, attrs, content_hash, engine)
                  SELECT id, kind, name, file, line_start, line_end, provenance, commit_sha, file_hash, stale, attrs, content_hash, ? FROM ${s}.entities WHERE id NOT IN (SELECT id FROM main.entities)`).run(e);

      // A fact both readers have (both read the same .sql file, say) is one fact, and says both read it.
      for (const b of db.prepare(`SELECT b.id, b.attrs, a.attrs AS a_attrs FROM ${s}.edges b JOIN main.edges a ON a.id = b.id`).all() as { id: string; attrs: string | null; a_attrs: string | null }[])
        db.prepare("UPDATE edges SET attrs = ?, engine = engine || ',' || ? WHERE id = ?").run(attrsJson({ ...parse<Record<string, unknown>>(b.attrs, {}), ...parse<Record<string, unknown>>(b.a_attrs, {}) }), e, b.id);
      db.prepare(`INSERT INTO edges(id, src, rel, dst, disc, attrs, provenance, origin, review, evidence_file, evidence_line, commit_sha, stale, content_hash, engine)
                  SELECT id, src, rel, dst, disc, attrs, provenance, origin, review, evidence_file, evidence_line, commit_sha, stale, content_hash, ? FROM ${s}.edges WHERE id NOT IN (SELECT id FROM main.edges)`).run(e);
      db.prepare(`UPDATE gaps SET engine = engine || ',' || ? WHERE id IN (SELECT id FROM ${s}.gaps)`).run(e);
      db.prepare(`INSERT INTO gaps(id, entity, reason, file, line, commit_sha, stale, attrs, content_hash, engine)
                  SELECT id, entity, reason, file, line, commit_sha, stale, attrs, content_hash, ? FROM ${s}.gaps WHERE id NOT IN (SELECT id FROM main.gaps)`).run(e);
      // The words a thing is found by come from the reader whose row leads.
      const take = db.prepare(`INSERT OR REPLACE INTO search(id, words, context, role, line) SELECT id, words, context, role, line FROM ${s}.search WHERE id = ?`);
      for (const id of led) take.run(id);
      db.exec(`INSERT OR IGNORE INTO search(id, words, context, role, line) SELECT id, words, context, role, line FROM ${s}.search`);
    });

    const engines = parts.map(p => p.engine);
    const first = metas[0];
    const union = <T>(key: string, or: T, add: (all: T, one: T) => T) => metas.reduce((all, m) => add(all, parse<T>(m[key], or)), or);
    const partMeta: Record<string, unknown> = {};
    parts.forEach((p, i) => {
      const m = metas[i];
      partMeta[p.engine] = {
        version: m.pipeline_version ?? '', fingerprint: m.fingerprint ?? '', records: (m.records ?? '').split(',').filter(x => x.length > 0), reading: m.reading ?? 'source',
        read_seconds: Number(m.read_seconds) || 0, covers: parse<unknown>(m.covers, null), summary: parse<unknown>(m.summary, null),
      };
    });
    const meta: Meta = {
      schema_version: MergedSchema, engine: engines.join('+'),
      pipeline_version: parts.map((p, i) => fingerprint.label(p.engine, metas[i].pipeline_version ?? '', metas[i].fingerprint ?? '')).join(', '),
      snapshot: first.snapshot ?? '', branch: first.branch ?? '',
      reading: metas.some(m => m.reading === 'build') ? 'build' : 'source',
      read_seconds: metas.reduce((n, m) => n + (Number(m.read_seconds) || 0), 0).toFixed(1),
      uncommitted: JSON.stringify([...new Set(union<string[]>('uncommitted', [], (a, b) => [...a, ...b]))].sort()),
      watched: JSON.stringify(Object.fromEntries(Object.entries(union<Record<string, string>>('watched', {}, (a, b) => ({ ...a, ...b }))).sort(([a], [b]) => ordinal(a, b)))),
      environment: JSON.stringify([...new Set(union<string[]>('environment', [], (a, b) => [...a, ...b]))].sort()),
      parts: JSON.stringify(partMeta), merged_by: fingerprint.label('core', fingerprint.version(), fingerprint.own()),
    };
    // Code that is here and was not read: said in the store, so no answer from it passes for the whole repository.
    if (notRead.length > 0) meta.not_read = JSON.stringify(notRead);
    const m = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)');
    for (const k of Object.keys(meta).sort(ordinal)) m.run(k, meta[k]);
    db.exec(Indexes);
    // What the core works out from the readers' facts, the same way for every language: which test has to do with which code.
    const tests = testing.derive(db);
    meta.derived = JSON.stringify({ tests });
    m.run('derived', meta.derived);
    checkLinks(db, 'the store made from the parts');
    db.exec('COMMIT');
    parts.forEach((_, i) => db.exec(`DETACH DATABASE p${i}`));
    db.close();
    replaceFile(tmp, out);
    return meta;
  } catch (e) {
    try { db.close(); } catch { /* closed already */ }
    for (const f of [tmp, tmp + '-journal']) if (existsSync(f)) rmSync(f);
    throw e;
  }
}
