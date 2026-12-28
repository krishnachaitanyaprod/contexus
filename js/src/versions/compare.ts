// What differs between two kept revisions, fact by fact (docs/schema-v2.md). Nothing here judges a change: each is a
// fact that one side has and the other has not, or has differently, with where each side read it. A line that moved
// is not a change. A difference that may come from how completely each side was read is said to be that.
import { execFileSync } from 'node:child_process';
import { beside } from '../environment.js';
import * as gitSafe from '../git.js';
import { Database } from '../sqlite.js';
import * as versions from './db.js';

export const Groups = ['contracts', 'database', 'validation', 'flows', 'dependencies', 'architecture', 'settings', 'tests', 'other', 'unresolved'] as const;
export type Group = typeof Groups[number];

/** Which kind of change a relation is. A relation not listed is 'other': counted and shown, never dropped. */
export const GroupOf: Record<string, Group> = {
  tests: 'tests', serves_graphql: 'contracts', sends_graphql: 'dependencies',
  serves_http: 'contracts', serves_grpc: 'contracts', serves_wcf: 'contracts', has_member: 'contracts', annotated_with: 'contracts', consumes: 'contracts', handles_event: 'contracts', runs_job: 'contracts',
  reads_table: 'database', writes_table: 'database', relates_to: 'database', migrates: 'database', maps_to: 'database', watches_table: 'database', calls_procedure: 'database',
  uses_model: 'database', reads_cache: 'database', writes_cache: 'database',
  validates: 'validation', refuses: 'validation', checks_model_state: 'validation', guards: 'validation',
  calls: 'flows', creates: 'flows', references: 'flows', uses: 'flows', renders: 'flows', includes: 'flows', publishes: 'flows', enqueues: 'flows', throws: 'flows', catches: 'flows',
  handles_exception: 'flows', exits: 'flows', resolves_to: 'flows',
  references_package: 'dependencies', calls_http: 'dependencies', calls_grpc: 'dependencies', calls_wcf: 'dependencies', imports: 'dependencies', packages: 'dependencies', depends_on: 'dependencies',
  contains_project: 'architecture', references_project: 'architecture', inherits: 'architecture', implements: 'architecture', overrides: 'architecture', injects: 'architecture',
  registered_as: 'architecture', subscribes: 'architecture', declares: 'architecture', builds: 'architecture', links_to: 'architecture',
  reads_config: 'settings', binds_config: 'settings', sets: 'settings',
};
const KindGroup: Record<string, Group> = {
  http_route: 'contracts', graphql_operation: 'contracts', queue: 'contracts', event: 'contracts', job: 'contracts', grpc_service: 'contracts', grpc_method: 'contracts', enum_member: 'contracts',
  method: 'contracts', function: 'contracts', property: 'contracts', field: 'contracts',
  db_table: 'database', db_procedure: 'database', db_trigger: 'database', sql_script: 'database', cache_key: 'database',
  config_key: 'settings', config_file: 'settings',
  package: 'dependencies', external: 'dependencies',
  project: 'architecture', solution: 'architecture', workspace: 'architecture', class: 'architecture', interface: 'architecture', record: 'architecture', struct: 'architecture',
  enum: 'architecture', module: 'architecture', compose_service: 'architecture', dockerfile: 'architecture', cloud_resource: 'architecture', cloud_template: 'architecture',
  pipeline: 'architecture', build_file: 'architecture', view: 'architecture', type: 'architecture', delegate: 'architecture',
};
/** Follows from another change listed already (a class that is new has new members), or says little alone: counted, listed only when asked for. */
const Minor = new Set(['uses_type', 'declares', 'has_member', 'imports']);
const Types = new Set(['class', 'interface', 'record', 'struct', 'enum', 'function', 'module', 'view', 'type', 'delegate']);
/** Attributes that say where, not what: a fact whose only difference is one of these has moved, not changed. */
const Where = new Set(['lines', 'line', 'rules_from', 'at', 'span', 'try_lines', 'body_lines', 'fallback_at', 'middleware_at', 'on_delete_at',
  // About the reading or the text, not about what the code is: how well a project compiled, a digest of a body's text.
  'compile_errors', 'load', 'summary', 'declared_in', 'service_names', 'generated', 'tests', 'code_hash']);

export interface Side { file: string | null; line: number | null; id: string | null; places?: number }
export interface Change {
  group: Group; change: 'added' | 'removed' | 'changed'; what: 'fact' | 'entity' | 'unresolved';
  statement: string; rel: string; src: string | null; dst: string | null; basis: 'resolved' | 'inferred' | 'unresolved';
  before?: Side; after?: Side; detail?: string;
  /** What the fact says of itself, as every other reply gives it: the rule it was inferred by and how, under a condition, one of several, in code that does not run. */
  rule?: string; how?: string; conditional?: boolean; possible?: boolean; unreachable?: string;
  /** Set when this may be a difference in how the two sides were read and not in the code: why. */
  unsure?: string; minor?: boolean;
}
export interface Lineage { from: string; to: string[]; kind: string; name: string; how: 'moved' | 'resigned' | 'possible' | 'ambiguous'; rule: string; from_file: string | null; to_file: (string | null)[] }
export interface Comparison {
  from: SideInfo; to: SideInfo;
  /** Set when the two revisions were not read the same way: every difference may then be one of reading. */
  not_alike: string[];
  changes: Change[];
  lineage: Lineage[];
  /** Facts that are the same and only sit on other lines or in a renamed file. */
  moved: { facts: number; entities: number };
  /** Members whose own text changed while no recorded fact about them did: the diff says how. */
  code_only: { count: number; examples: string[] };
  totals: Record<string, { added: number; removed: number; changed: number; unsure: number; minor: number }>;
  files: { changed: number; renamed: [string, string][] };
  notes: string[];
}
export interface SideInfo { rev: string; commit: string; working: boolean; engine: string; pipeline: string; reading: string; how: string; installed: number; gaps: number; compile_errors: number; read_now: boolean; seconds: number }

interface Ent { id: string; kind: string; name: string; file: string | null; line_start: number | null; line_end: number | null; provenance: string; attrs: string | null }
interface Edge { id: string; src: string; rel: string; dst: string; attrs: string | null; provenance: string; file: string | null; line: number | null }

const parse = (s: string | null): Record<string, unknown> => { try { return s ? JSON.parse(s) as Record<string, unknown> : {}; } catch { return {}; } };
/** A value without the places in it: "src/a.ts:41" is "src/a.ts" whatever the line. */
const placeless = (v: unknown): unknown =>
  typeof v === 'string' ? v.replace(/^([^\s:]+\.[A-Za-z0-9]{1,8}):\d+(-\d+)?$/, '$1')
  : Array.isArray(v) ? v.map(placeless)
  : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().filter(k => !Where.has(k)).map(k => { const x = (v as Record<string, unknown>)[k]; return [k, k === 'stops' && typeof x === 'number' ? true : k === 'result' && typeof x === 'string' ? x.replace(/:\d+$/, '') : placeless(x)]; }))
  : v;
const what = (attrs: string | null): string => JSON.stringify(placeless(parse(attrs)));
const show = (v: unknown) => (v === undefined ? 'not set' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 100);
/** A thing that came or went is said with its signature when it has one: two of one name (other parameters) are told apart. */
const signed = (e: Ent): string => { const s = parse(e.attrs).signature; return typeof s === 'string' && s.length > 0 ? ` (${s})` : ''; };
/** How one attribute differs: for two lists, what was put in and taken out; otherwise the value before and after. */
function differs(k: string, p: unknown, q: unknown): string {
  if (Array.isArray(p ?? []) && Array.isArray(q ?? []) && (Array.isArray(p) || Array.isArray(q))) {
    const x = ((p as unknown[]) ?? []).map(v => JSON.stringify(v)), y = ((q as unknown[]) ?? []).map(v => JSON.stringify(v));
    const put = y.filter(v => !x.includes(v)), took = x.filter(v => !y.includes(v));
    if (put.length + took.length > 0) return `${k}: ${[...took.slice(0, 3).map(v => 'no longer ' + v.slice(0, 90)), ...put.slice(0, 3).map(v => 'now ' + v.slice(0, 90))].join(', ')}${put.length + took.length > 6 ? ', …' : ''}`;
    return `${k}: same entries in another order`;
  }
  return `${k}: ${show(p)} -> ${show(q)}`;
}
const keysThatDiffer = (p: Record<string, unknown>, q: Record<string, unknown>) =>
  [...new Set([...Object.keys(p), ...Object.keys(q)])].filter(k => !Where.has(k) && JSON.stringify(placeless(p[k])) !== JSON.stringify(placeless(q[k]))).sort();

export function sideInfo(row: versions.RevisionRow, commit: string, working: boolean, read_now: boolean, seconds: number): SideInfo {
  return { rev: row.id, commit, working, engine: row.engine, pipeline: row.pipeline, reading: row.reading, how: working || row.states.some(s => s.commit === commit && s.as_commit) ? 'export' : row.how, installed: beside(row.environment).length,
    gaps: row.analysis.gaps, compile_errors: row.analysis.compile_errors, read_now, seconds };
}

/** Files git says were renamed between the two states (old -> new). Null when git cannot say. */
function renames(root: string, from: string, to: string | null): [string, string][] | null {
  try {
    const out = execFileSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', 'diff', '-M', '--name-status', '-z', '--relative', from, ...(to ? [to] : [])]),
      { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }).toString('utf8').split('\0');
    const pairs: [string, string][] = [];
    for (let i = 0; i < out.length; i++) if (/^R\d*$/.test(out[i])) { pairs.push([out[i + 1], out[i + 2]]); i += 2; } else if (/^[A-Z]\d*$/.test(out[i])) i += 1;
    return pairs;
  } catch { return null; }
}

/**
 * Compares two kept revisions. `db` is the versioned store; a and b name the revision and the commit each is read as.
 * `scope`: only changes whose file starts with it, or whose statement names it.
 */
export function compare(root: string, db: Database, a: { row: versions.RevisionRow; commit: string; info: SideInfo }, b: { row: versions.RevisionRow; commit: string; info: SideInfo }, scope: string | null = null): Comparison {
  for (const p of ['a_', 'b_']) for (const t of ['files', 'entities', 'edges', 'gaps', 'search']) db.exec(`DROP VIEW IF EXISTS temp.${p}${t}`);
  for (const p of ['a_', 'b_']) for (const t of ['ru', 'meta']) db.exec(`DROP TABLE IF EXISTS temp.${p}${t}`);
  versions.views(db, a.row.id, a.commit, 'a_');
  versions.views(db, b.row.id, b.commit, 'b_');
  const notes: string[] = [];
  const not_alike: string[] = [];
  if (a.row.engine !== b.row.engine) not_alike.push(`read by different readers (${a.row.engine}, ${b.row.engine})`);
  if (a.row.pipeline !== b.row.pipeline) not_alike.push(`read by different versions of the reader (${a.row.pipeline}, ${b.row.pipeline})`);
  if (a.row.reading !== b.row.reading) not_alike.push(`read in different ways (${a.row.reading}, ${b.row.reading})`);
  if (JSON.stringify(beside(a.row.environment)) !== JSON.stringify(beside(b.row.environment))) not_alike.push('read with different things installed beside the code');
  // Packages taken from this machine's shared folder: a package one side did not ask for is a change in the code;
  // the same package found in another version, or found on one side only, is a difference in the reading.
  const pk = (env: string[]) => new Map(env.filter(e => e.startsWith('package@')).map(e => [e.slice(8, e.lastIndexOf('/')), e.slice(e.lastIndexOf('/') + 1)] as [string, string]));
  const pa = pk(a.row.environment), pb = pk(b.row.environment);
  const other = [...pa].filter(([id, v]) => pb.has(id) && pb.get(id) !== v && (v === '-' || pb.get(id) === '-')).map(([id]) => id);
  if (other.length > 0) not_alike.push(`read with other packages on the machine (${other.slice(0, 3).join(', ')}${other.length > 3 ? ', …' : ''}: there on one side, not on the other)`);
  if (a.info.how !== b.info.how) not_alike.push(`one read from the commit's files alone, the other in a working folder that held more`);

  // Only the groups one side has and the other has not can hold a difference: a group both have is the same rows.
  const only = (x: string, y: string) => `SELECT unit FROM ${x}ru WHERE unit NOT IN (SELECT unit FROM ${y}ru)`;
  const ents = (x: string, y: string) => db.prepare(`SELECT id, kind, name, file, line_start, line_end, provenance, attrs FROM v_entities WHERE unit IN (${only(x, y)})`).all() as unknown as Ent[];
  const edges = (x: string, y: string) => db.prepare(`SELECT id, src, rel, dst, attrs, provenance, evidence_file AS file, evidence_line AS line FROM v_edges WHERE unit IN (${only(x, y)})`).all() as unknown as Edge[];
  const gaps = (x: string, y: string) => db.prepare(`SELECT id, entity, reason, file, line, attrs FROM v_gaps WHERE unit IN (${only(x, y)})`).all() as { id: string; entity: string | null; reason: string; file: string | null; line: number | null; attrs: string | null }[];
  const entA = new Map(ents('a_', 'b_').map(e => [e.id, e])), entB = new Map(ents('b_', 'a_').map(e => [e.id, e]));
  const name = new Map<string, Ent | null>();
  const look = (side: 'a_' | 'b_', id: string): Ent | null => {
    const k = side + id;
    if (!name.has(k)) name.set(k, (db.prepare(`SELECT id, kind, name, file, line_start, line_end, provenance, attrs FROM ${side}entities WHERE id = ?`).get(id) as unknown as Ent | undefined) ?? null);
    return name.get(k)!;
  };
  const changedFiles = (db.prepare(`SELECT COUNT(DISTINCT path) AS n FROM units WHERE file_hash IS NOT NULL AND (id IN (${only('a_', 'b_')}) OR id IN (${only('b_', 'a_')}))`).get() as { n: number }).n;

  // ---- how completely each side was read: projects not read, and the lines the reader could not resolve
  const reading = (side: string) => {
    const lines = new Map<string, Set<number>>(), dirs = new Map<string, string>();
    for (const g of db.prepare(`SELECT g.file AS file, g.line AS line, g.reason AS reason, g.attrs AS attrs, e.kind AS kind, e.file AS pfile, e.attrs AS pattrs FROM ${side}gaps g LEFT JOIN ${side}entities e ON e.id = g.entity`).all() as { file: string | null; line: number | null; reason: string; attrs: string | null; kind: string | null; pfile: string | null; pattrs: string | null }[]) {
      // A project that was not read at all speaks for every file under its folder.
      if (g.kind === 'project' && g.pfile && (g.reason === 'project not read' || parse(g.pattrs).load === 'not read')) dirs.set(g.pfile.includes('/') ? g.pfile.slice(0, g.pfile.lastIndexOf('/') + 1) : '', g.reason);
      if (!g.file) continue;
      const set = lines.get(g.file) ?? lines.set(g.file, new Set()).get(g.file)!;
      const all = parse(g.attrs).lines;
      if (Array.isArray(all)) for (const n of all) if (typeof n === 'number') set.add(n); else if (g.line !== null) set.add(g.line);
      if (!Array.isArray(all) && g.line !== null) set.add(g.line);
    }
    return { lines, dirs };
  };
  const readA = reading('a_'), readB = reading('b_');
  const alike = not_alike.length > 0 ? `the two revisions were ${not_alike[0]}` : undefined;
  /** A file in a project one side did not read. */
  const uneven = (file: string | null): string | undefined => {
    if (alike) return alike;
    if (file === null) return undefined;
    for (const [dir, why] of readA.dirs) if (file.startsWith(dir) && !readB.dirs.has(dir)) return `before, the project at ${dir || 'the root'} was not read (${why})`;
    for (const [dir, why] of readB.dirs) if (file.startsWith(dir) && !readA.dirs.has(dir)) return `after, the project at ${dir || 'the root'} was not read (${why})`;
    return undefined;
  };
  /** Lines in a thing's own range that this side's reader could not resolve. */
  const unresolvedIn = (r: { lines: Map<string, Set<number>> }, e: Ent | null): number[] => {
    if (!e || !e.file || e.line_start === null) return [];
    const set = r.lines.get(e.file);
    return set ? [...set].filter(n => n >= e.line_start! && n <= (e.line_end ?? e.line_start!)).sort((x, y) => x - y) : [];
  };

  // ---- entities: which are new, gone, changed, or the same thing in a renamed file
  const renamed = renames(root, a.commit, b.info.working ? null : b.commit);
  if (renamed === null) notes.push('git could not say which files were renamed between the two: a thing in a renamed file shows as removed and added.');
  const lineage: Lineage[] = [];
  const same = new Map<string, string>();          // id before -> id after, for a thing whose file git says was renamed
  for (const [from, to] of renamed ?? []) {
    for (const x of entA.values()) {
      if (x.file !== from || entB.has(x.id)) continue;
      const y = entB.get(x.id.split(from).join(to));
      if (y && y.kind === x.kind && y.name === x.name && y.file === to) { same.set(x.id, y.id); lineage.push({ from: x.id, to: [y.id], kind: x.kind, name: x.name, how: 'moved', rule: 'lineage.git-rename', from_file: from, to_file: [to] }); }
    }
  }
  // Things of one name declared more than once in a file carry their line in their id (name@41): the same
  // declarations in the same order, on other lines, are the same things.
  const numbered = (m: Map<string, Ent>) => {
    const g = new Map<string, Ent[]>();
    for (const e of m.values()) { const r = /^(.*)@\d+$/.exec(e.id); if (r) (g.get(r[1]) ?? g.set(r[1], []).get(r[1])!).push(e); }
    for (const l of g.values()) l.sort((p, q) => (p.line_start ?? 0) - (q.line_start ?? 0));
    return g;
  };
  const numA = numbered(entA), numB = numbered(entB);
  for (const [base, xs] of numA) {
    const ys = numB.get(base);
    if (!ys || ys.length !== xs.length) continue;
    xs.forEach((x, i) => { if (x.id !== ys[i].id && !entB.has(x.id) && !same.has(x.id) && x.kind === ys[i].kind) same.set(x.id, ys[i].id); });
  }
  // A member told apart by its parameters (C#: Name(int, string)) whose parameters changed: when the type has one
  // member of that name gone and one new, in the same file, it is the same member with another signature. With
  // more than one on either side nothing is paired.
  const bare = (e: Ent) => { const i = e.id.indexOf('('); return i > 0 && e.id.endsWith(')') ? `${e.kind}\0${e.file}\0${e.id.slice(0, i)}` : null; };
  const overA = new Map<string, Ent[]>(), overB = new Map<string, Ent[]>();
  for (const e of entA.values()) { const k = bare(e); if (k && !entB.has(e.id) && !same.has(e.id)) (overA.get(k) ?? overA.set(k, []).get(k)!).push(e); }
  const takenSoFar = new Set(same.values());
  for (const e of entB.values()) { const k = bare(e); if (k && !entA.has(e.id) && !takenSoFar.has(e.id)) (overB.get(k) ?? overB.set(k, []).get(k)!).push(e); }
  for (const [k, xs] of overA) {
    const ys = overB.get(k);
    if (xs.length !== 1 || !ys || ys.length !== 1) continue;
    same.set(xs[0].id, ys[0].id);
    lineage.push({ from: xs[0].id, to: [ys[0].id], kind: xs[0].kind, name: xs[0].name, how: 'resigned', rule: 'lineage.same-member', from_file: xs[0].file, to_file: [ys[0].file] });
  }
  const taken = new Set(same.values());
  const goneE = [...entA.values()].filter(e => !entB.has(e.id) && !same.has(e.id) && look('b_', e.id) === null);
  const newE = [...entB.values()].filter(e => !entA.has(e.id) && !taken.has(e.id) && look('a_', e.id) === null);
  // Same kind and name, gone on one side and new on the other, with no rename to tie them: one of each may be the
  // same thing, and is said to be possible; several are listed as they are, and none is chosen.
  const byName = (list: Ent[]) => { const m = new Map<string, Ent[]>(); for (const e of list) if (Types.has(e.kind)) (m.get(e.kind + '\0' + e.name) ?? m.set(e.kind + '\0' + e.name, []).get(e.kind + '\0' + e.name)!).push(e); return m; };
  const goneBy = byName(goneE), newBy = byName(newE);
  for (const [k, xs] of goneBy) {
    const ys = newBy.get(k);
    if (!ys) continue;
    if (xs.length === 1 && ys.length === 1) lineage.push({ from: xs[0].id, to: [ys[0].id], kind: xs[0].kind, name: xs[0].name, how: 'possible', rule: 'lineage.same-name', from_file: xs[0].file, to_file: [ys[0].file] });
    else for (const x of xs) lineage.push({ from: x.id, to: ys.map(y => y.id), kind: x.kind, name: x.name, how: 'ambiguous', rule: 'lineage.same-name', from_file: x.file, to_file: ys.map(y => y.file) });
  }

  const changes: Change[] = [];
  const moved = { facts: 0, entities: 0 };
  const code_only = { count: 0, examples: [] as string[] };
  const code = (e: Ent) => String(parse(e.attrs).code_hash ?? '');
  // Only code facts are compared here (documents are never in a kept revision); a value other than parsed or inferred is said as itself.
  const basisOf = (p: string): 'resolved' | 'inferred' => (p === 'parsed' ? 'resolved' : p === 'inferred' ? 'inferred' : p as 'inferred');
  const entGroup = (e: Ent): Group => (e.kind === 'constructor' ? 'contracts' : Object.hasOwn(KindGroup, e.kind) ? KindGroup[e.kind] : 'other');
  const goneIds = new Set(goneE.map(e => e.id)), newIds = new Set(newE.map(e => e.id));
  const ownerGone = (e: Ent, side: 'a_' | 'b_', set: Set<string>): boolean =>
    (db.prepare(`SELECT src FROM ${side}edges WHERE dst = ? AND rel IN ('has_member', 'declares')`).all(e.id) as { src: string }[]).some(o => set.has(o.src) && Types.has((side === 'a_' ? entA : entB).get(o.src)?.kind ?? ''));
  for (const e of goneE) {
    if (e.kind === 'external') continue;
    changes.push({ group: entGroup(e), change: 'removed', what: 'entity', statement: `${e.kind} ${e.name}${signed(e)}`, rel: e.kind, src: null, dst: e.name, basis: basisOf(e.provenance),
      before: { file: e.file, line: e.line_start, id: null }, unsure: uneven(e.file), minor: ownerGone(e, 'a_', goneIds) || undefined });
  }
  for (const e of newE) {
    if (e.kind === 'external') continue;
    changes.push({ group: entGroup(e), change: 'added', what: 'entity', statement: `${e.kind} ${e.name}${signed(e)}`, rel: e.kind, src: null, dst: e.name, basis: basisOf(e.provenance),
      after: { file: e.file, line: e.line_start, id: null }, unsure: uneven(e.file), minor: ownerGone(e, 'b_', newIds) || undefined });
  }
  for (const x of entA.values()) {
    const y = entB.get(same.get(x.id) ?? x.id);
    if (!y) continue;
    if (x.kind === y.kind && x.name === y.name && what(x.attrs) === what(y.attrs)) {
      if (code(x) !== code(y)) { code_only.count++; if (code_only.examples.length < 6 && x.kind !== 'constructor' && y.name) code_only.examples.push(y.name); }
      else if (x.file !== y.file || x.line_start !== y.line_start || x.line_end !== y.line_end) moved.entities++;
      continue;
    }
    if (x.kind === 'external') continue;
    const p = parse(x.attrs), q = parse(y.attrs);
    const keys = keysThatDiffer(p, q);
    changes.push({ group: entGroup(y), change: 'changed', what: 'entity', statement: `${y.kind} ${y.name}`, rel: y.kind, src: null, dst: y.name, basis: basisOf(y.provenance),
      before: { file: x.file, line: x.line_start, id: null }, after: { file: y.file, line: y.line_start, id: null },
      detail: [x.kind !== y.kind ? `kind: ${x.kind} -> ${y.kind}` : '', x.name !== y.name ? `name: ${x.name} -> ${y.name}` : '', ...keys.slice(0, 4).map(k => differs(k, p[k], q[k])), keys.length > 4 ? `and ${keys.length - 4} more` : ''].filter(Boolean).join('; '),
      unsure: uneven(y.file) ?? uneven(x.file) });
  }

  // ---- facts: the same source, relation and target on both sides is one fact, in however many places
  const key = (e: Edge, map: boolean) => [map ? same.get(e.src) ?? e.src : e.src, e.rel, map ? same.get(e.dst) ?? e.dst : e.dst, e.provenance].join('\0');
  const groupA = new Map<string, Edge[]>(), groupB = new Map<string, Edge[]>();
  for (const e of edges('a_', 'b_')) (groupA.get(key(e, true)) ?? groupA.set(key(e, true), []).get(key(e, true))!).push(e);
  for (const e of edges('b_', 'a_')) (groupB.get(key(e, false)) ?? groupB.set(key(e, false), []).get(key(e, false))!).push(e);
  const total = (side: 'a_' | 'b_', src: string, rel: string, dst: string, prov: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${side}edges WHERE src = ? AND rel = ? AND dst = ? AND provenance = ?`).get(src, rel, dst, prov) as { n: number }).n;
  const back = new Map([...same].map(([x, y]) => [y, x]));
  const say = (side: 'a_' | 'b_', e: Edge): { text: string; src: string; dst: string } => {
    const s = look(side, e.src), d = look(side, e.dst), at = parse(e.attrs);
    const detail = [at.op, at.text !== d?.name ? at.text : null, at.error, at.message ? `"${String(at.message)}"` : null].filter(x => typeof x === 'string' && x.length > 0).join('; ');
    return { text: `${s?.name ?? e.src} ${e.rel} ${d?.name ?? e.dst}${detail ? ` (${detail.slice(0, 120)})` : ''}`, src: s?.name ?? e.src, dst: d?.name ?? e.dst };
  };
  const first = (list: Edge[]) => [...list].sort((p, q) => (p.file ?? '') < (q.file ?? '') ? -1 : (p.file ?? '') > (q.file ?? '') ? 1 : (p.line ?? 0) - (q.line ?? 0))[0];
  for (const k of new Set([...groupA.keys(), ...groupB.keys()])) {
    const xs = groupA.get(k) ?? [], ys = groupB.get(k) ?? [];
    const sx = xs.map(e => what(e.attrs)).sort(), sy = ys.map(e => what(e.attrs)).sort();
    if (sx.length === sy.length && sx.every((s, i) => s === sy[i])) { moved.facts += xs.length; continue; }
    const [src, rel, dst, prov] = k.split('\0');
    const group: Group = rel === 'serves_http' && sx.length === sy.length ? 'contracts' : (Object.hasOwn(GroupOf, rel) ? GroupOf[rel] : 'other');
    const minor = Minor.has(rel) || undefined;
    const x = xs.length > 0 ? first(xs) : null, y = ys.length > 0 ? first(ys) : null;
    // Places in groups both sides share are the same on both: the counts are of the whole fact on each side.
    const tA = total('a_', back.get(src) ?? src, rel, back.get(dst) ?? dst, prov), tB = total('b_', src, rel, dst, prov);
    const said = y ? say('b_', y) : say('a_', x!);
    const file = (y ?? x)!.file ?? look(y ? 'b_' : 'a_', (y ?? x)!.src)?.file ?? null;
    // A fact one side lacks, where that side's reader could not resolve code inside the same member: the code may hold it and the reading not.
    const srcA = look('a_', back.get(src) ?? src), srcB = look('b_', src);
    // Not when both sides left as many lines of that member unresolved: the reading was as incomplete before as after.
    const evenly = srcA !== null && srcB !== null && unresolvedIn(readA, srcA).length === unresolvedIn(readB, srcB).length;
    const missA = tA === 0 && srcA && !evenly ? unresolvedIn(readA, srcA) : [], missB = tB === 0 && srcB && !evenly ? unresolvedIn(readB, srcB) : [];
    const unsure = uneven(file) ?? (x && y ? uneven(x.file) : undefined)
      ?? (missA.length > 0 ? `before, the reader could not resolve code in ${srcA!.name} (${srcA!.file}:${missA.slice(0, 3).join(', ')}): the fact may have been there unread` : undefined)
      ?? (missB.length > 0 ? `after, the reader could not resolve code in ${srcB!.name} (${srcB!.file}:${missB.slice(0, 3).join(', ')}): the fact may still be there unread` : undefined);
    const own = parse((y ?? x)!.attrs);
    const base = { group, what: 'fact' as const, statement: said.text, rel, src: said.src, dst: said.dst, basis: basisOf(prov), unsure, minor,
      rule: typeof own.rule === 'string' ? own.rule : undefined, how: prov !== 'parsed' && typeof own.via === 'string' ? own.via : undefined,
      conditional: own.cond === true || undefined, possible: own.possible === true || undefined, unreachable: typeof own.unreachable === 'string' ? own.unreachable : undefined };
    const sideOf = (e: Edge | null, n: number): Side | undefined => (e ? { file: e.file, line: e.line, id: 'f:' + e.id, places: n } : undefined);
    // The same fact on both sides, resolved on one and inferred on the other: the code may be the same and the reading not.
    const other = (side: 'a_' | 'b_', s0: string, d0: string) =>
      db.prepare(`SELECT id, evidence_file AS file, evidence_line AS line FROM ${side}edges WHERE src = ? AND rel = ? AND dst = ? AND provenance <> ? LIMIT 1`).get(s0, rel, d0, prov) as { id: string; file: string | null; line: number | null } | undefined;
    if (tA > 0 && tB === 0 && other('b_', src, dst)) continue;       // said once, from the side that has it now
    const flipped = tA === 0 && tB > 0 ? other('a_', back.get(src) ?? src, back.get(dst) ?? dst) : undefined;
    if (flipped) changes.push({ ...base, change: 'changed', before: { file: flipped.file, line: flipped.line, id: 'f:' + flipped.id }, after: sideOf(y, tB),
      detail: `established: ${prov === 'parsed' ? 'inferred before, resolved after' : 'resolved before, inferred after'}`, unsure: base.unsure ?? 'the same fact, established differently on the two sides' });
    else if (tA === 0 && tB > 0) changes.push({ ...base, change: 'added', after: sideOf(y, tB) });
    else if (tA > 0 && tB === 0) changes.push({ ...base, change: 'removed', before: sideOf(x, tA) });
    else {
      const details: string[] = [];
      if (tA !== tB) details.push(`in ${tA} ${tA === 1 ? 'place' : 'places'} before, ${tB} after`);
      if (xs.length === 1 && ys.length === 1) {
        const p = parse(xs[0].attrs), q = parse(ys[0].attrs);
        const keys = keysThatDiffer(p, q);
        details.push(...keys.slice(0, 4).map(c => differs(c, p[c], q[c])), ...(keys.length > 4 ? [`and ${keys.length - 4} more`] : []));
        if (rel === 'serves_http' && keys.includes('validates')) base.group = 'validation';
      } else if (tA === tB) details.push('how it is done differs in at least one place');
      changes.push({ ...base, change: 'changed', before: sideOf(x, tA), after: sideOf(y, tB), detail: details.join('; ') });
    }
  }

  // ---- what the reader could not resolve, on one side only
  const newPath = new Map(renamed ?? []);
  const gkey = (g: { entity: string | null; reason: string; file: string | null }) => [g.reason, same.get(g.entity ?? '') ?? g.entity ?? '', newPath.get(g.file ?? '') ?? g.file ?? ''].join('\0');
  const ga = new Map(gaps('a_', 'b_').map(g => [gkey(g), g])), gb = new Map(gaps('b_', 'a_').map(g => [[g.reason, g.entity ?? '', g.file ?? ''].join('\0'), g]));
  for (const [k, g] of ga) if (!gb.has(k)) changes.push({ group: 'unresolved', change: 'removed', what: 'unresolved', statement: `unresolved: ${g.reason}`, rel: 'unresolved', src: null, dst: null, basis: 'unresolved', before: { file: g.file, line: g.line, id: 'g:' + g.id }, unsure: alike });
  for (const [k, g] of gb) if (!ga.has(k)) changes.push({ group: 'unresolved', change: 'added', what: 'unresolved', statement: `unresolved: ${g.reason}`, rel: 'unresolved', src: null, dst: null, basis: 'unresolved', after: { file: g.file, line: g.line, id: 'g:' + g.id }, unsure: alike });

  const inScope = (c: Change) => scope === null || [c.before?.file, c.after?.file].some(f => f != null && f.startsWith(scope)) || c.statement.toLowerCase().includes(scope.toLowerCase());
  const kept = changes.filter(inScope);
  const totals: Comparison['totals'] = {};
  for (const c of kept) {
    const t = totals[c.group] ??= { added: 0, removed: 0, changed: 0, unsure: 0, minor: 0 };
    if (c.minor) t.minor++; else { t[c.change]++; if (c.unsure) t.unsure++; }
  }
  // Inside a group, what crosses a boundary comes first (a route served, a table written, a message, a package): with a
  // small budget those are listed before attributes and calls.
  const rank = (c: Change) => Groups.indexOf(c.group) * 16 + (c.minor ? 8 : 0) + (c.unsure ? 4 : 0) + (Lead.has(c.rel) ? 0 : 2) + (c.what === 'fact' ? 0 : 1);
  kept.sort((p, q) => rank(p) - rank(q) || ((p.after ?? p.before)?.file ?? '').localeCompare((q.after ?? q.before)?.file ?? '') || ((p.after ?? p.before)?.line ?? 0) - ((q.after ?? q.before)?.line ?? 0) || p.statement.localeCompare(q.statement));
  if (a.row.analysis.gaps > 0 || b.row.analysis.gaps > 0)
    notes.push(`The reader left ${a.row.analysis.gaps} things unresolved before and ${b.row.analysis.gaps} after${a.row.analysis.compile_errors + b.row.analysis.compile_errors > 0 ? ` (compile errors: ${a.row.analysis.compile_errors} and ${b.row.analysis.compile_errors})` : ''}. A fact one side lacks is marked "may be the reading" when that side could not resolve code in the same member, or did not read the project; code reached only through what is unresolved is in neither side.`);
  if (code_only.count > 0) notes.push(`${code_only.count} members have other text and the same recorded facts${code_only.examples.length > 0 ? ` (${code_only.examples.join(', ')}${code_only.count > code_only.examples.length ? ', …' : ''})` : ''}: what changed in them is in the diff, not here.`);
  notes.push('Only facts the reader records are compared: a change inside a method that alters none of them (a different calculation, a changed constant) is not here. Read the diff for those.');
  return { from: a.info, to: b.info, not_alike, changes: kept, lineage, moved, code_only, totals, files: { changed: changedFiles, renamed: renamed ?? [] }, notes };
}

// ---- as text

const tokens = (s: string) => Math.ceil(s.length / 4);

/** Relations that say what crosses a boundary of the code. */
const Lead = new Set(['serves_http', 'calls_http', 'publishes', 'consumes', 'reads_table', 'writes_table', 'calls_procedure', 'validates', 'references_package', 'references_project', 'sets', 'reads_config']);

export function text(c: Comparison, budget = 3000, all = false, only: readonly string[] = [], rels: readonly string[] = []): string {
  const sha = (s: SideInfo) => (s.working ? `the working folder (on ${s.commit.slice(0, 10)}, with uncommitted edits)` : `commit ${s.commit.slice(0, 10)}`);
  const how = (s: SideInfo) => `${s.engine} reader ${s.pipeline}, ${s.how === 'export' ? 'from the files alone' : 'in the working folder'}, ${s.installed > 0 ? 'packages installed' : 'nothing installed beside them'}${s.read_now ? `, read now in ${s.seconds.toFixed(1)} s` : ', kept from before'}`;
  const out = [`compare: ${sha(c.from)} -> ${sha(c.to)}`, `before: revision ${c.from.rev} (${how(c.from)})`, `after:  revision ${c.to.rev} (${how(c.to)})`];
  if (c.not_alike.length > 0) out.push(`! THE TWO SIDES WERE NOT READ ALIKE: ${c.not_alike.join('; ')}. Every difference below may be a difference in the reading, not in the code.`);
  out.push(`${c.files.changed} files hold a difference${c.files.renamed.length > 0 ? `; ${c.files.renamed.length} renamed` : ''}. ${c.moved.facts} facts and ${c.moved.entities} things only moved (other lines, or a renamed file): not listed.`, '');
  const groups = Groups.filter(g => c.totals[g] && (only.length === 0 || only.includes(g)));
  out.push('totals (added / removed / changed; of those, may be the reading; minor not listed):');
  for (const g of groups) { const t = c.totals[g]; out.push(`  ${g}: +${t.added} -${t.removed} ~${t.changed}${t.unsure > 0 ? `; ${t.unsure} may be the reading` : ''}${t.minor > 0 ? `; ${t.minor} minor` : ''}`); }
  if (groups.length === 0) out.push('  no fact differs');
  let used = tokens(out.join('\n'));
  const tail: string[] = [];
  if (c.lineage.length > 0) {
    tail.push('', 'same thing, other place:');
    const m = c.lineage.filter(l => l.how === 'moved');
    if (m.length > 0) tail.push(`  ${m.length} things are in a file git says was renamed, and are compared as the same thing (${[...new Set(m.map(l => `${l.from_file} -> ${l.to_file[0]}`))].slice(0, 4).join(', ')}${new Set(m.map(l => l.from_file)).size > 4 ? ', …' : ''})`);
    const r = c.lineage.filter(l => l.how === 'resigned');
    if (r.length > 0) tail.push(`  ${r.length} members have other parameters and are compared as the same member, by ${r[0].rule} (${r.slice(0, 4).map(l => l.name).join(', ')}${r.length > 4 ? ', …' : ''})`);
    for (const l of c.lineage.filter(l => l.how === 'possible').slice(0, 8)) tail.push(`  possible, inferred by ${l.rule}: ${l.kind} ${l.name} at ${l.from_file ?? '?'} and at ${l.to_file[0] ?? '?'} may be one thing that moved. They are compared as two.`);
    for (const l of c.lineage.filter(l => l.how === 'ambiguous').slice(0, 8)) tail.push(`  not decided: ${l.kind} ${l.name} at ${l.from_file ?? '?'} is gone and ${l.to.length} of that name are new (${l.to_file.join(', ').slice(0, 160)}). None is taken for it.`);
  }
  for (const n of c.notes) tail.push(`note: ${n}`);
  tail.push('Source for a line: `evidence id=<f:…> rev=<commit>` with the commit of that side.');
  tail.push('What uses the changed code, what reaches it and which tests the store relates to it: `context diff=<the earlier commit>`, asked in the working folder of the later side.');
  used += tokens(tail.join('\n'));
  const at = (s: Side | undefined, label: string) => (s && (s.file || s.id) ? ` ${label} ${s.file ?? ''}${s.file && s.line ? `:${s.line}` : ''}${s.id ? ` [${s.id}]` : ''}` : '');
  let left = 0;
  const cut: Record<string, number> = {};
  for (const g of groups) {
    const list = c.changes.filter(x => x.group === g && (all || !x.minor) && (rels.length === 0 || rels.includes(x.rel)));
    if (list.length === 0) continue;
    const head = `\n${g}:`;
    let wrote = false;
    for (const x of list) {
      const line = `  ${x.change === 'added' ? '+' : x.change === 'removed' ? '-' : '~'} ${x.statement}${x.detail ? ` — ${x.detail}` : ''}${x.basis === 'inferred' ? ` (${x.possible ? 'possible, ' : ''}inferred${x.rule ? ` by ${x.rule}` : ''}${x.how ? `: ${x.how.slice(0, 140)}` : ''})` : ''}${x.conditional ? ' (under a condition)' : ''}${x.unreachable ? ` (does not run, by the reader's analysis: ${x.unreachable})` : ''}${at(x.before, 'was')}${at(x.after, 'now')}${x.unsure ? `  ?may be the reading: ${x.unsure}` : ''}`;
      if (used + tokens(line) + (wrote ? 0 : tokens(head)) > budget) { left++; cut[g] = (cut[g] ?? 0) + 1; continue; }
      if (!wrote) { out.push(head); used += tokens(head); wrote = true; }
      out.push(line); used += tokens(line) + 1;
    }
  }
  if (left > 0) out.push('', `not shown, to stay within ${budget} tokens: ${Object.entries(cut).map(([g, n]) => `${n} in ${g}`).join(', ')}. Ask again with groups=<group>, scope=<folder or name>, or a larger budget.`);
  return [...out, ...tail].join('\n');
}
