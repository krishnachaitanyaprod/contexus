import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { Database, openReadOnly } from './sqlite.js';
import { ordinal, plural } from './facts.js';
import { hint } from './help.js';
import * as routes from './routes.js';
import * as search from './search.js';
import * as redact from './redact.js';
import { brief, overview } from './brief.js';
import * as fresh from './fresh.js';

// find, show, callers, flow, brief, code and sql, answered from .ctx/store.db opened read-only.
export interface Row { id: string; kind: string; name: string; file: string | null; line_start: number | null; line_end: number | null; attrs: string | null; provenance: string }
export interface EdgeRow { src: string; rel: string; dst: string; evidence_file: string | null; evidence_line: number | null; attrs: string | null; provenance: string }

type Out = (s: string) => void;

const Words: Record<string, [string, string]> = {
  calls: ['calls', 'called by'], references: ['hands on the function', 'handed on by'], creates: ['creates', 'created by'],
  inherits: ['inherits', 'inherited by'], implements: ['implements', 'implemented by'], has_member: ['has the members', 'member of'],
  declares: ['declares', 'declared by'], imports: ['imports', 'imported by'], renders: ['shows', 'shown by'],
  references_project: ['uses the packages of the repository', 'used by'], references_package: ['depends on', 'used by'],
  contains_project: ['contains', 'in the workspace'], serves_http: ['serves', 'served by'], calls_http: ['calls over HTTP', 'called by'],
  reads_config: ['reads the settings', 'read by'], sets: ['sets', 'set in'], consumes: ['consumes', 'consumed by'], publishes: ['publishes', 'published by'],
};

const CodeKinds = new Set(['function', 'method', 'constructor', 'class', 'object', 'interface', 'type', 'enum', 'property', 'variable', 'module']);
const Callable = new Set(['function', 'method', 'constructor', 'module', 'class']);
const Runnable = new Set(['function', 'method', 'constructor']);

export class Ctx {
  project: string | null = null;
  folders: string[] | null = null;
  constructor(readonly db: Database, readonly out: Out, readonly err: Out, readonly json: boolean, readonly root: string) {}

  rows(where: string, ...params: (string | number)[]): Row[] {
    return this.db.prepare(`SELECT id, kind, name, file, line_start, line_end, attrs, provenance FROM entities WHERE ${where}`).all(...params) as unknown as Row[];
  }
  row(id: string): Row | undefined { return this.rows('id = ?', id)[0]; }
  edges(where: string, ...params: (string | number)[]): EdgeRow[] {
    return this.db.prepare(`SELECT src, rel, dst, evidence_file, evidence_line, attrs, provenance FROM edges WHERE ${where}`).all(...params) as unknown as EdgeRow[];
  }
  name(id: string): string { return this.row(id)?.name ?? id; }
  inProject(r: Row): boolean {
    if (this.folders === null) return true;
    if (r.file === null) return true;
    return this.folders.some(f => f === '' || r.file!.startsWith(f + '/'));
  }
}

export function attrs(r: { attrs: string | null }): Record<string, unknown> {
  try { return r.attrs ? (JSON.parse(r.attrs) as Record<string, unknown>) : {}; } catch { return {}; }
}

const where = (r: Row) => (r.file === null ? '' : ` (${r.file}${r.line_start !== null ? ':' + r.line_start : ''})`);
const short = (name: string) => { const bare = name.replace(/\(.*$/, ''); return bare.slice(bare.lastIndexOf('.') + 1); };
export const isTest = (r: Row) => !!r.file && (/\.(test|spec|e2e-spec|cy)\.[cm]?[jt]sx?$/i.test(r.file) || /(^|\/)(__tests__|__mocks__|test|tests|e2e|cypress)\//i.test(r.file));

export function run(command: string, args: string[], out: Out, err: Out, stale: fresh.Stale | null = null): number {
  if (stale === null) return answer(command, args, out, err);
  // Held back until the answer is complete, to say which of the changed files it shows.
  const lines: string[] = [];
  const wantsJson = args.includes('--json');
  const code = answer(command, args, s => lines.push(s), err);
  const text = lines.join('\n');
  const inAnswer = stale.changed.filter(p => text.includes(p));
  if (wantsJson) {
    try {
      const value = JSON.parse(text) as Record<string, unknown>;
      out(JSON.stringify({ ...value, changed_since_read: fresh.toJson(stale, inAnswer) }, null, 2));
      return code;
    } catch { /* not one JSON value: printed as it is, with the note */ }
  }
  err(fresh.note(stale, inAnswer));
  if (lines.length > 0) out(text);
  return code;
}

function answer(command: string, args: string[], out: Out, err: Out): number {
  const option = (name: string): string | null => {
    const at = args.indexOf(name);
    if (at < 0 || at + 1 >= args.length) return null;
    const v = args[at + 1];
    args.splice(at, 2);
    return v;
  };
  const folder = resolve(option('--in') ?? '.');
  let kind = option('--kind')?.toLowerCase() ?? null;
  kind = kind === null ? null : ({ route: 'http_route', routes: 'http_route', endpoint: 'http_route', http: 'http_route', setting: 'config_key', settings: 'config_key', env: 'config_key', config: 'config_key', file: 'module', files: 'module', component: 'function', page: 'http_route', packages: 'package' } as Record<string, string>)[kind] ?? kind;
  const limitText = option('--limit');
  const limit = limitText && Number(limitText) > 0 ? Number(limitText) : null;
  const project = option('--project');
  const only = option('--only')?.split(',').map(s => s.trim()).filter(s => s.length > 0) ?? null;
  const range = option('--lines');
  const about = option('--about');
  const pageText = option('--page');
  const page = pageText === null ? 1 : Number(pageText);
  const json = remove(args, '--json');
  const up = remove(args, '--up');
  const steps = remove(args, '--steps');
  const bad = args.find(a => a.startsWith('--'));
  if (bad) { err(`contexus: unknown option ${bad}. ${hint(command)}`); return 1; }
  if ((range || about) && command !== 'code') { err('contexus: --lines and --about go with `code`: part of a long function'); return 1; }
  if (pageText !== null && (command !== 'callers' || !Number.isInteger(page) || page < 1)) { err('contexus: --page goes with `callers`, and takes a page number from 1'); return 1; }
  if (args.length === 0 && command !== 'brief') { err(`contexus: ${command} needs ${command === 'sql' ? 'a query' : 'a name'}`); return 1; }
  const path = join(folder, '.ctx', 'store.db');
  if (!existsSync(path)) { err(`contexus: ${path} is not there: run \`contexus index\` in this repository first`); return 1; }
  const db = openReadOnly(path);
  try {
    const c = new Ctx(db, out, err, json, folder);
    if (project) {
      c.project = project;
      const p = project.replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '');
      const found = c.rows("kind = 'project'").filter(r => r.name.toLowerCase() === p.toLowerCase() || (attrs(r).folder as string | undefined)?.toLowerCase() === p.toLowerCase() || r.file?.toLowerCase() === p.toLowerCase());
      c.folders = found.length > 0 ? found.map(r => (attrs(r).folder as string | undefined) ?? '') : [p];
    }
    const term = args.join(' ');
    if (kind !== null && command !== 'sql') {
      const kinds = (db.prepare('SELECT DISTINCT kind FROM entities ORDER BY kind').all() as { kind: string }[]).map(r => r.kind);
      if (!kinds.includes(kind)) { err(`contexus: nothing in this context is of the kind "${kind}". The kinds here: ${kinds.join(', ')} (also: route, setting, file)`); return 1; }
    }
    switch (command) {
      case 'find': return find(c, term, kind, limit ?? 15);
      case 'show': { const r = pick(c, term, kind); return typeof r === 'number' ? r : show(c, r, limit ?? Number.MAX_SAFE_INTEGER, only); }
      case 'callers': { const r = pick(c, term, kind); return typeof r === 'number' ? r : callers(c, r, up, limitText === '0' ? 0 : limit, page, steps); }
      case 'flow': { const r = pick(c, term, kind, 'flow'); return typeof r === 'number' ? r : flow(c, r, steps); }
      case 'code': { const r = pick(c, term, kind, 'code'); return typeof r === 'number' ? r : code(c, r, limit ?? 150, range, about); }
      case 'brief': { if (term === '') return overview(c); const r = pick(c, term, kind, 'brief'); return typeof r === 'number' ? r : brief(c, r); }
      default: return sql(c, term, limit ?? 200);
    }
  } catch (e) {
    err(`contexus: ${(e as Error).message}`);
    if (command === 'sql')
      for (const t of ['entities', 'edges', 'gaps'])
        try { err(`  ${t}: ${(db.prepare(`SELECT group_concat(name, ', ') AS c FROM pragma_table_info('${t}')`).get() as { c: string }).c}`); } catch { /* ignore */ }
    return 1;
  } finally {
    db.close();
  }
}

/** The first ones of a list, then how many were left out: never a list cut without saying so. */
function more(xs: string[], first: number, sep = ', '): string {
  return xs.length <= first ? xs.join(sep) : `${xs.slice(0, first).join(sep)}${sep}and ${xs.length - first} more`;
}

function remove(args: string[], flag: string): boolean {
  const at = args.indexOf(flag);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

function rank(r: Row, term: string): number {
  const t = term.toLowerCase(), name = r.name.toLowerCase(), bare = name.replace(/\(.*$/, '');
  const score = name === t || bare === t ? 0 : short(name) === t ? 1 : bare.endsWith('.' + t) || bare.endsWith('/' + t) ? 2 : short(name).startsWith(t) ? 3 : 4;
  return score * 2 + (r.kind === 'external' ? 1 : 0);
}

function like(text: string): string {
  return '%' + text.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_') + '%';
}

function matches(c: Ctx, term: string, kind: string | null): Row[] {
  let rows = kind === null ? c.rows("name LIKE ? ESCAPE '\\'", like(term)) : c.rows("name LIKE ? ESCAPE '\\' AND kind = ?", like(term), kind);
  const words = term.split(/\s+/).filter(w => w.length > 0);
  if (rows.length === 0 && words.length > 1) {
    const cond = words.map(() => "(name LIKE ? ESCAPE '\\' OR file LIKE ? ESCAPE '\\')").join(' AND ') + (kind === null ? '' : ' AND kind = ?');
    const params: string[] = words.flatMap(w => [like(w), like(w)]);
    if (kind !== null) params.push(kind);
    rows = c.rows(cond, ...params);
  }
  return rows.sort((a, b) => rank(a, term) - rank(b, term) || Number(isTest(a)) - Number(isTest(b)) || a.name.length - b.name.length || ordinal(a.name, b.name) || ordinal(a.id, b.id));
}

/** The route a term names, written any way a framework writes it: GET /orders/:id, GET /orders/[id], GET /orders/{id}. */
function routeOf(c: Ctx, term: string): Row | null {
  const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY|ALL)\s+(\S+)$/i.exec(term.trim());
  if (!m) return null;
  const verb = m[1].toUpperCase() === 'ALL' ? 'ANY' : m[1].toUpperCase();
  let path = m[2];
  try { if (/^[a-z]+:\/\//i.test(path)) path = new URL(path).pathname; } catch { /* as written */ }
  // A route the code only calls (a test, a client) gives way to the route that is served: GET /users/me is served as /users/{}.
  const serves = (r: Row) => c.edges("dst = ? AND rel = 'serves_http'", r.id).length > 0;
  let named: Row | null = null;
  for (const key of routes.serveKeys(verb, routes.template(path))) {
    const r = c.row(`http:route:${key}`);
    if (r && serves(r)) return r;
    named ??= r ?? null;
  }
  // A call written with a value where the route has a variable part: GET /orders/5.
  const asked = routes.serveKeys(verb, routes.template(path))[0];
  const call = routes.callPath(path).path;
  const hits = c.rows("kind = 'http_route'").map(r => ({ r, s: call ? routes.match(`${verb} ${call}`, r.name, false) : -1 })).filter(x => x.s >= 0 && x.r.id !== named?.id);
  const served = hits.filter(x => serves(x.r)).sort((a, b) => b.s - a.s);
  if (served.length > 0) return served[0].r;
  // A route whose prefix is set where the reader could not see it (a setting, a registry): the end of the path asked about.
  const loose = c.rows("kind = 'http_route' AND id IN (SELECT dst FROM edges WHERE rel = 'serves_http' AND attrs LIKE '%\"partial\":true%')")
    .map(r => ({ r, s: routes.match(asked, r.name, true) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s || b.r.name.length - a.r.name.length);
  if (loose.length > 0) return loose[0].r;
  return named ?? hits.sort((a, b) => b.s - a.s)[0]?.r ?? null;
}

function pick(c: Ctx, term: string, kind: string | null, command = 'show'): Row | number {
  const exact = c.row(term);
  if (exact) return exact;
  const route = routeOf(c, term);
  if (route) return route;
  // For brief, a table asked by its name or its model's (TeamUser is team_user), unless a function has that very name.
  if (command === 'brief' && !/\s/.test(term)) {
    const t = term.toLowerCase();
    const tables = c.rows("kind IN ('db_table', 'db_view')").filter(r => c.inProject(r) && (r.name.toLowerCase() === t || String(attrs(r).model ?? '').toLowerCase() === t));
    if (tables.length === 1 && !c.rows("kind IN ('function', 'method') AND name = ?", term).some(r => !isTest(r))) return tables[0];
  }
  const byFile = c.rows("file = ? AND kind IN ('module', 'config_file')", term.replace(/^\.\//, ''));
  if (byFile.length === 1 && kind === null) return byFile[0];
  let rows = matches(c, term, kind).filter(r => c.inProject(r));
  if (rows.length === 0) {
    c.err(`contexus: nothing in the context has "${term}" in its name${c.project ? ` in the project ${c.project}` : ''} (try: contexus find ${term})`);
    return 1;
  }
  // The application before a test of the same name.
  const own = rows.filter(r => !isTest(r) && r.kind !== 'external' && rank(r, term) < 4);
  if (isTest(rows[0]) && own.length > 0) rows = own;
  const best = rank(rows[0], term);
  let tied = rows.filter(r => rank(r, term) === best);
  const app = tied.filter(r => !isTest(r));
  if (app.length > 0 && app.length < tied.length) tied = app;
  if (tied.length > 1) {
    // A class and its constructor answer to the same name: the class is what was meant.
    const types = tied.filter(r => search.TypeKinds.has(r.kind));
    if (types.length > 0 && tied.every(r => search.TypeKinds.has(r.kind) || r.kind === 'constructor')) tied = types;
    // The name as it was typed, capitals included.
    const cased = tied.filter(r => short(r.name) === short(term) || r.name === term);
    if (cased.length > 0 && cased.length < tied.length) tied = cased;
    // For flow and callers, something that runs before something that does not.
    if (command !== 'show') { const runs = tied.filter(r => Callable.has(r.kind) || r.kind === 'http_route'); if (runs.length > 0 && runs.length < tied.length) tied = runs; }
    // Code a generator wrote (an API client) and declarations with no body come after the code that does the work.
    if (command !== 'show') { const real = tied.filter(r => !/(^|\/)(generated|__generated__|gen)\/|\.d\.ts$/i.test(r.file ?? '')); if (real.length > 0 && real.length < tied.length) tied = real; }
    // For brief, the one table the name fits: the table itself, or the model declared as it (a Mongoose model, an entity).
    if (command === 'brief' && tied.length > 1) {
      const tableOf = (r: Row) => r.kind === 'db_table' || r.kind === 'db_view' ? r.id
        : r.file ? c.rows("kind IN ('db_table', 'db_view') AND file = ?", r.file).find(t => attrs(t).model === short(r.name))?.id : undefined;
      const ids = new Set(tied.map(tableOf).filter(x => x));
      if (ids.size === 1) tied = [c.row([...ids][0]!)!];
    }
  }
  // For brief, flow and callers: the name fits an object or a value exactly, and a function of a class by its last part
  // (wikijs: the tool object updatePage, and Pages.updatePage). Which was meant is not known, so both are listed.
  if (command !== 'show' && tied.length === 1 && ['object', 'variable', 'property'].includes(tied[0].kind)
      && c.edges("src = ? AND rel IN ('calls', 'creates', 'writes_table', 'reads_table')", tied[0].id).length === 0) {
    const t = term.toLowerCase();
    const fns = rows.filter(r => r.id !== tied[0].id && Runnable.has(r.kind) && !isTest(r) && r.name.replace(/\(.*$/, '').toLowerCase().split('.').pop() === t);
    if (fns.length > 0) tied = [tied[0], ...fns];
  }
  if (tied.length > 1 || best >= 6 && rows.length > 1) {
    const listed = (tied.length > 1 ? tied : rows).slice(0, 20);
    // For a program, the same as data: what was asked, and each thing it may mean, to ask again by its id.
    if (c.json) {
      const all = tied.length > 1 ? tied : rows;
      c.out(JSON.stringify({ asked: term, answer: null, why: 'the name fits more than one thing; ask again with one of these ids',
        candidates: listed.map(r => ({ kind: r.kind, name: r.name, file: r.file, line: r.line_start, id: r.id })), more: Math.max(0, all.length - listed.length) }, null, 2));
      return 2;
    }
    c.err(`contexus: "${term}" fits more than one thing. Use the full name, add --kind or --project <package name or folder>, or pass the id:`);
    for (const r of listed) c.err(`  ${r.kind.padEnd(12)} ${r.name}${where(r)}\n               id: ${r.id}`);
    if ((tied.length > 1 ? tied : rows).length > 20) c.err(`  … ${(tied.length > 1 ? tied : rows).length - 20} more`);
    return 2;
  }
  return tied[0];
}

function find(c: Ctx, term: string, kind: string | null, limit: number): number {
  const named = matches(c, term, kind).filter(r => c.inProject(r));
  const order: string[] = named.filter(r => rank(r, term) < 8).map(r => r.id);
  const lines = new Map<string, string>();
  const hits = search.ask(c.db, term, kind);
  for (const h of hits) lines.set(h.id, h.line);
  const most = hits.length > 0 ? hits[0].matched : 0;
  const words = search.split(term).length;
  const lowOnly = most >= 2 && hits.filter(h => h.matched === most).every(h => h.role >= search.Tests);
  for (const h of hits
    .filter(h => h.matched === most || (((words >= 4 && most >= 3) || lowOnly) && h.matched === most - 1 && h.role < search.Tests))
    .sort((a, b) => Math.floor(a.role / search.Tests) - Math.floor(b.role / search.Tests)))
    if (c.folders === null || (c.row(h.id) && c.inProject(c.row(h.id)!))) order.push(h.id);
  order.push(...named.map(r => r.id));
  const unique = [...new Set(order)];
  // A route whose last part is optional is one route: listed once.
  const shown = unique.slice(0, limit).map(id => c.row(id)!).filter(r => r);
  for (const r of shown.filter(r => !lines.has(r.id))) {
    const l = c.db.prepare('SELECT line FROM search WHERE id = ?').get(r.id) as { line: string } | undefined;
    if (l) lines.set(r.id, l.line);
  }
  if (c.json) {
    c.out(JSON.stringify({ asked: term, matches: unique.length, shown: shown.map(r => ({ id: r.id, kind: r.kind, name: r.name, file: r.file, line: r.line_start, what: lines.get(r.id) || null })) }, null, 2));
    return 0;
  }
  if (unique.length === 0) { c.out(`Nothing in the context matches "${term}".`); return 0; }
  c.out(unique.length === 1 ? `1 thing matches "${term}":` : unique.length <= limit ? `${unique.length} things match "${term}":` : `${unique.length} things match "${term}". The closest ${limit}:`);
  for (const r of shown) {
    c.out(`${r.kind.padEnd(12)} ${r.name}${where(r)}`);
    const w = lines.get(r.id);
    if (w) c.out(`${''.padEnd(12)} ${w}`);
  }
  if (unique.length > limit) c.out(`… ${unique.length - limit} more (narrow it with --kind or another word, or raise --limit)`);
  return 0;
}

function show(c: Ctx, target: Row, limit: number, only: string[] | null): number {
  const facts: { out: boolean; e: EdgeRow; other: string }[] = [
    ...c.edges('src = ?', target.id).map(e => ({ out: true, e, other: e.dst })),
    ...c.edges('dst = ?', target.id).map(e => ({ out: false, e, other: e.src })),
  ];
  // A class answers what its methods answer: the routes of its members, said with the member.
  if (search.TypeKinds.has(target.kind) || target.kind === 'module')
    for (const m of c.edges("src = ? AND rel = 'has_member'", target.id))
      for (const e of c.edges("src = ? AND rel = 'serves_http'", m.dst)) facts.push({ out: true, e: { ...e, rel: 'member_door' }, other: e.dst });
  const label = (out: boolean, rel: string) => rel === 'member_door' ? 'its members serve' : Words[rel] ? Words[rel][out ? 0 : 1] : out ? rel : `${rel} (from)`;
  const groups = new Map<string, typeof facts>();
  for (const f of facts) { const k = `${f.out ? 0 : 1}\u0000${f.e.rel}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(f); }
  let keys = [...groups.keys()].sort(ordinal);
  const part = (o: string, k: string) => {
    const [dir, rel] = k.split('\u0000');
    const l = label(dir === '0', rel).toLowerCase();
    return l.includes(o.toLowerCase()) || rel === o || rel.replace(/_/g, ' ').includes(o.toLowerCase()) || (o.toLowerCase().startsWith('route') && (rel === 'serves_http' || rel === 'member_door'));
  };
  const gaps = c.db.prepare('SELECT reason, file, line FROM gaps WHERE entity = ?').all(target.id) as { reason: string; file: string | null; line: number | null }[];
  let showGaps = true;
  if (only) {
    const every = keys;
    keys = keys.filter(k => only.some(o => part(o, k)));
    const absent = only.filter(o => !'gaps'.includes(o.toLowerCase()) && !keys.some(k => part(o, k)));
    if (!c.json && absent.length > 0)
      c.out(`(${target.name} has no part called ${absent.map(a => `"${a}"`).join(', ')}. Its parts: ${[...new Set(every.map(k => { const [d, r] = k.split('\u0000'); return label(d === '0', r); }))].join(', ')})`);
    showGaps = only.some(o => 'gaps'.includes(o.toLowerCase()));
  }
  const names = new Map<string, string>();
  const nameOf = (id: string) => { if (!names.has(id)) names.set(id, c.name(id)); return names.get(id)!; };
  if (c.json) {
    c.out(JSON.stringify({
      id: target.id, kind: target.kind, name: target.name, file: target.file, line: target.line_start, provenance: target.provenance, attrs: attrs(target),
      facts: keys.map(k => {
        const [d, rel] = k.split('\u0000');
        const list = groups.get(k)!.sort((a, b) => ordinal(nameOf(a.other), nameOf(b.other)) || ordinal(a.e.evidence_file, b.e.evidence_file) || (a.e.evidence_line ?? 0) - (b.e.evidence_line ?? 0));
        return { what: label(d === '0', rel), relation: rel, direction: d === '0' ? 'out' : 'in', count: list.length,
          items: list.slice(0, limit).map(f => ({ name: nameOf(f.other), id: f.other, file: f.e.evidence_file, line: f.e.evidence_line, worked_out: f.e.provenance === 'inferred' ? true : undefined, ...said(f.e) })) };
      }),
      gaps: showGaps ? gaps : [],
    }, null, 2));
    return 0;
  }
  c.out(`${target.kind} ${target.name}${where(target)}`);
  if (!only) for (const [k, v] of Object.entries(attrs(target))) c.out(`  ${k.replace(/_/g, ' ')}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
  for (const k of keys) {
    const [d, rel] = k.split('\u0000');
    const list = groups.get(k)!;
    const byOther = new Map<string, typeof list>();
    for (const f of list) (byOther.get(f.other) ?? byOther.set(f.other, []).get(f.other)!).push(f);
    c.out('');
    c.out(`${label(d === '0', rel)} (${byOther.size}):`);
    const others = [...byOther.keys()].sort((a, b) => ordinal(nameOf(a), nameOf(b)));
    for (const o of others.slice(0, limit)) {
      const fs = byOther.get(o)!;
      const sites = new Map<string, number[]>();
      for (const f of fs) if (f.e.evidence_file) (sites.get(f.e.evidence_file) ?? sites.set(f.e.evidence_file, []).get(f.e.evidence_file)!).push(f.e.evidence_line ?? 0);
      const s = [...sites.entries()].sort((a, b) => ordinal(a[0], b[0])).map(([file, ls]) => `${file}:${more([...new Set(ls)].sort((x, y) => x - y).map(String), 12, ',')}`);
      const notes = [...new Set(fs.flatMap(f => Object.values(said(f.e)).filter((x): x is string => typeof x === 'string')))];
      const worked = fs.some(f => f.e.provenance === 'inferred') ? ' [worked out]' : '';
      c.out(`  ${nameOf(o)}${s.length > 0 ? `  (${more(s, 6, '; ')})` : ''}${notes.length > 0 ? `  [${notes.join('; ')}]` : ''}${worked}`);
    }
    if (others.length > limit) c.out(`  … ${others.length - limit} more (raise --limit)`);
  }
  if (showGaps && gaps.length > 0) {
    c.out('');
    c.out(`gaps, where this may be incomplete (${gaps.length}):`);
    for (const g of gaps.slice(0, limit)) c.out(`  ${g.reason}${g.file ? `  (${g.file}:${g.line})` : ''}`);
  }
  if (!only && keys.length > 6 && facts.length > 60) { c.out(''); c.out(`(for one part of this: contexus show ${short(target.name)} --only "called by")`); }
  return 0;
}

function said(e: EdgeRow): Record<string, string | undefined> {
  const a = attrs(e);
  const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : Array.isArray(a[k]) ? (a[k] as string[]).join(', ') : undefined);
  switch (e.rel) {
    case 'serves_http': case 'member_door':
      return { written: s('text'), via: s('via'), middleware: s('middleware') ? `after ${s('middleware')}` : undefined, prefix: a.partial ? 'a prefix may come in front' : undefined };
    case 'calls_http': return { address: s('text'), via: s('via') };
    case 'references_package': return { version: s('version'), dev: a.dev ? 'development only' : undefined };
    case 'inherits': case 'implements': return { with: s('type_arguments') };
    default: return {};
  }
}

const CallRels = "('calls', 'references', 'creates', 'renders')";

const CallersPage = 25;

function callers(c: Ctx, target: Row, up: boolean, limit: number | null = null, page = 1, steps = false): number {
  // A route is called over HTTP: by the pages and code that send the request.
  const bySite = (a: EdgeRow, b: EdgeRow) => ordinal(a.evidence_file ?? '', b.evidence_file ?? '') || (a.evidence_line ?? 0) - (b.evidence_line ?? 0);
  const calls = c.edges(`dst = ? AND rel IN ${target.kind === 'http_route' ? "('calls_http')" : CallRels}`, target.id).filter(e => e.src !== target.id).sort(bySite);
  const tests = calls.filter(e => { const r = c.row(e.src); return r ? isTest(r) : false; });
  const app = calls.filter(e => !tests.includes(e));
  const projectOf = projectsOf(c);
  const ways = up ? waysIn(c, target, Infinity) : null;
  const doors = c.edges("src = ? AND rel = 'serves_http'", target.id).map(e => (attrs(e).text as string) ?? c.name(e.dst));
  // One page of each list (--limit 0: all of it). What is not on this page is counted, by project too, and the
  // command for the next page is given: nothing is left out without saying so.
  const size = limit === 0 ? Infinity : limit ?? CallersPage;
  const testNames = [...new Set(tests.map(e => c.name(e.src)))];
  const pages = Math.max(1, Math.ceil(Math.max(app.length, testNames.length, ways?.paths.length ?? 0, ways?.loose.length ?? 0) / size));
  if (page > pages) page = pages;
  const first = size === Infinity ? 0 : (page - 1) * size;
  const onPage = <T>(xs: T[]): T[] => (size === Infinity ? xs : xs.slice(first, first + size));
  const next = page < pages ? `contexus callers "${target.id}"${up ? ' --up' : ''}${steps ? ' --steps' : ''}${limit !== null ? ` --limit ${limit}` : ''} --page ${page + 1}${c.json ? ' --json' : ''}` : null;
  // A long way in by its first two steps, how many more, and its last two; --steps gives every step.
  const cut = (w: string[]) => (steps || w.length <= 5 ? w : [w[0], w[1], `(${w.length - 4} more)`, w[w.length - 2], w[w.length - 1]]);
  const perProject = [...app.reduce((m, e) => m.set(projectOf(e.src), (m.get(projectOf(e.src)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || ordinal(a[0], b[0]));
  if (c.json) {
    c.out(JSON.stringify({
      id: target.id, name: target.name, file: target.file, line: target.line_start,
      callers_total: app.length, tests_total: tests.length, by_project: Object.fromEntries(perProject),
      page, pages, per_page: size === Infinity ? undefined : size, next: next ?? undefined,
      callers: onPage(app).map(e => ({ caller: c.name(e.src), id: e.src, how: e.rel, project: projectOf(e.src), file: e.evidence_file, line: e.evidence_line })),
      tests: onPage(tests).map(e => ({ caller: c.name(e.src), id: e.src, file: e.evidence_file, line: e.evidence_line })),
      serves: doors.length > 0 ? doors : undefined,
      ways_in_total: ways ? ways.paths.length : undefined,
      ways_in: ways ? onPage(ways.paths).map(cut) : undefined,
      started_by_total: ways && ways.loose.length > 0 ? ways.loose.length : undefined,
      started_by: ways && ways.loose.length > 0 ? onPage(ways.loose) : undefined,
      search_stopped: ways?.cut ? true : undefined,
    }, null, 2));
    return 0;
  }
  if (app.length === 0) {
    c.out(`Nothing in the application calls ${target.name}${where(target)}.`);
    if (doors.length > 0) c.out(`It is a way in: it answers ${[...new Set(doors)].join(', ')}.`);
  } else {
    const byProject = new Map<string, Map<string, EdgeRow[]>>();
    for (const e of onPage(app)) {
      const p = projectOf(e.src);
      const r = c.row(e.src);
      const dir = r?.file ? r.file.slice(0, Math.max(0, r.file.lastIndexOf('/'))) || '.' : '?';
      const m = byProject.get(p) ?? byProject.set(p, new Map()).get(p)!;
      (m.get(dir) ?? m.set(dir, []).get(dir)!).push(e);
    }
    const places = new Set(app.map(e => e.src)).size;
    c.out(`${plural(places, 'place calls', 'places call')} ${target.name}${where(target)}, ${byProject.size === 1 ? `${places === 1 ? '' : 'all '}in ${[...byProject.keys()][0]}` : `in ${byProject.size} projects`}:`);
    if (pages > 1) c.out(`By project: ${perProject.map(([p, n]) => `${p} ${n}`).join(', ')}.`);
    for (const p of [...byProject.keys()].sort(ordinal))
      for (const dir of [...byProject.get(p)!.keys()].sort(ordinal)) {
        c.out('');
        c.out(`${p}: ${dir}/`);
        const bySrc = new Map<string, EdgeRow[]>();
        for (const e of byProject.get(p)!.get(dir)!) (bySrc.get(e.src) ?? bySrc.set(e.src, []).get(e.src)!).push(e);
        for (const src of [...bySrc.keys()].sort((a, b) => ordinal(c.name(a), c.name(b)))) {
          const es = bySrc.get(src)!;
          const how = [...new Set(es.map(e => e.rel))].filter(r => r !== 'calls' && r !== 'calls_http').map(r => (r === 'references' ? 'hands it on' : r === 'renders' ? 'shows it' : 'creates it'));
          c.out(`  ${c.name(src)}  (${es[0].evidence_file}:${[...new Set(es.map(e => e.evidence_line))].sort((x, y) => (x ?? 0) - (y ?? 0)).join(',')})${how.length > 0 ? `  [${how.join('; ')}]` : ''}`);
        }
      }
  }
  if (onPage(testNames).length > 0) {
    c.out('');
    c.out(`Tests that call it (${testNames.length}): ${onPage(testNames).join(', ')}`);
  }
  if (ways) {
    c.out('');
    if (ways.paths.length === 0) c.out('No way into the application (a route or a page) was found that reaches it.');
    else {
      c.out(`Reached from ${plural(ways.paths.length, 'way in', 'ways in')}${ways.cut ? ' (the search stopped at 20000 steps: there may be more)' : ''}:`);
      for (const w of onPage(ways.paths)) c.out('  ' + cut(w).join(' → '));
      if (!steps && ways.paths.some(w => w.length > 5)) c.out('  (--steps gives every step of each)');
    }
    if (onPage(ways.loose).length > 0) c.out(`Also reached from ${ways.loose.length === 1 ? 'code' : `${ways.loose.length} places`} that nothing in the repository calls (code a framework or a test runner calls, or top-level code): ${onPage(ways.loose).join(', ')}`);
  }
  if (pages > 1) {
    const span = (n: number) => (n === 0 ? 'none' : first >= n ? `none of ${n} on this page` : `${first + 1} to ${Math.min(first + size, n)} of ${n}`);
    c.out('');
    c.out(`Page ${page} of ${pages}: calls ${span(app.length)}${tests.length > 0 ? `, tests ${span(testNames.length)}` : ''}${ways ? `, ways in ${span(ways.paths.length)}` : ''}${ways && ways.loose.length > 0 ? `, other starts ${span(ways.loose.length)}` : ''}.${next ? ` Next: ${next} (--limit 0 for all).` : ''}`);
  }
  return 0;
}

function projectsOf(c: Ctx): (id: string) => string {
  const projects = c.rows("kind = 'project'").map(p => ({ name: p.name, folder: (attrs(p).folder as string | undefined) ?? '' })).sort((a, b) => b.folder.length - a.folder.length);
  return (id: string) => {
    const f = c.row(id)?.file;
    if (!f) return '(no project)';
    return projects.find(p => p.folder === '' || f.startsWith(p.folder + '/'))?.name ?? '(no project)';
  };
}

// Stops after `most` ways in (or 20000 steps up), and says so with cut.
export function waysIn(c: Ctx, target: Row, most = 30): { paths: string[][]; loose: string[]; looseIds: string[]; serves: EdgeRow[]; cut: boolean } {
  const paths: string[][] = [];
  const served: EdgeRow[] = [];
  const loose = new Set<string>(), looseIds = new Set<string>();
  const queue: { id: string; path: string[] }[] = [{ id: target.id, path: [c.name(target.id)] }];
  const seen = new Set<string>([target.id]);
  while (queue.length > 0 && paths.length < most && seen.size < 20000) {
    const { id, path } = queue.shift()!;
    const serves = c.edges("src = ? AND rel = 'serves_http'", id).filter(e => !attrs(e).test);
    for (const s of serves) { paths.push([(attrs(s).text as string) ?? c.name(s.dst), ...path]); served.push(s); }
    // A handler other code calls (a batch route that hands each item to the send route's POST) is reached from that code too.
    if (serves.length > 0 && !c.edges(`dst = ? AND rel IN ${CallRels}`, id).some(e => { const r = c.row(e.src); return r && !isTest(r); })) continue;
    // A server action is a way in of its own, like a route: the page that calls it is the sender.
    if (attrs(c.row(id) ?? ({} as Row)).server_action) { if (id !== target.id) { loose.add(c.name(id)); looseIds.add(id); } continue; }
    const ups = c.edges(`dst = ? AND rel IN ${CallRels}`, id).filter(e => { const r = c.row(e.src); return r && !isTest(r); });
    if (ups.length === 0 && id !== target.id) { loose.add(c.name(id)); looseIds.add(id); continue; }
    if (path.length > 10) continue;
    for (const e of ups) {
      if (seen.has(e.src)) continue;
      seen.add(e.src);
      queue.push({ id: e.src, path: [c.name(e.src), ...path] });
    }
  }
  const unique = new Map(paths.map(p => [p.join(' → '), p]));
  // The nearest ways in first: the route that runs it before the routes that reach it through that route's handler.
  return { paths: [...unique.values()].sort((a, b) => a.length - b.length || ordinal(a[0], b[0])), loose: [...loose].sort(ordinal), looseIds: [...looseIds].sort(ordinal), serves: served, cut: queue.length > 0 };
}

export interface Step { id: string; depth: number }

function flow(c: Ctx, start: Row, steps: boolean): number {
  let starts: { id: string; title: string }[];
  if (start.kind === 'http_route') {
    const served = c.edges("dst = ? AND rel = 'serves_http'", start.id);
    if (served.length === 0) {
      const callers = c.edges("dst = ? AND rel = 'calls_http'", start.id);
      c.out(`Nothing in this repository serves ${start.name}.${callers.length > 0 ? ` It is called by ${more([...new Set(callers.map(e => c.name(e.src)))], 6)}: the service that answers it is elsewhere (contexus link).` : ''}`);
      return 0;
    }
    starts = served.map(e => ({ id: e.src, title: `${(attrs(e).text as string) ?? start.name} → handled by ${c.name(e.src)} (${e.evidence_file}:${e.evidence_line})${attrs(e).via ? ` [${attrs(e).via}]` : ''}${Array.isArray(attrs(e).middleware) ? ` after ${(attrs(e).middleware as string[]).join(', ')}` : ''}` }));
  } else starts = [{ id: start.id, title: `${start.kind} ${start.name}${where(start)}` }];

  const report: object[] = [];
  const done = new Set<string>();
  let followed = 0;
  const section = (id: string, title: string, indent: string, depthLeft: number) => {
    const path = walkCalls(c, id);
    followed += path.length;
    const ids = path.map(p => p.id);
    const http = ids.flatMap(x => c.edges("src = ? AND rel = 'calls_http'", x));
    const settings = [...new Set(ids.flatMap(x => c.edges("src = ? AND rel = 'reads_config'", x)).map(e => c.name(e.dst)))].sort(ordinal);
    const external = new Map<string, Set<string>>();
    for (const e of ids.flatMap(x => c.edges("src = ? AND rel IN ('calls', 'creates')", x))) {
      const r = c.row(e.dst);
      if (!r || r.kind !== 'external') continue;
      const pkg = (attrs(r).package as string) ?? '?';
      (external.get(pkg) ?? external.set(pkg, new Set()).get(pkg)!).add(r.name);
    }
    const shows = [...new Set(ids.flatMap(x => c.edges("src = ? AND rel = 'renders'", x)).map(e => c.name(e.dst)))].sort(ordinal);
    const called = path.filter(p => p.depth > 0).map(p => c.name(p.id));
    const then: { call: EdgeRow; handlers: EdgeRow[] }[] = http.map(call => {
      const key = c.name(call.dst);
      const handlers = c.edges("dst = ? AND rel = 'serves_http'", call.dst);
      if (handlers.length > 0) return { call, handlers };
      // A served route that answers the call with other words for its variable parts.
      const served = c.rows("kind = 'http_route' AND id IN (SELECT dst FROM edges WHERE rel = 'serves_http')").map(r => ({ r, s: routes.match(key, r.name, false) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s);
      return { call, handlers: served.length > 0 ? c.edges("dst = ? AND rel = 'serves_http'", served[0].r.id) : [] };
    });
    if (c.json) {
      report.push({ start: c.name(id), title, functions: steps ? path.map(p => ({ name: c.name(p.id), id: p.id, depth: p.depth, at: at(c, p.id) })) : called,
        http_calls: then.map(t => ({ call: attrs(t.call).text, via: attrs(t.call).via, from: c.name(t.call.src), file: t.call.evidence_file, line: t.call.evidence_line,
          handled_here_by: t.handlers.map(h => c.name(h.src)) })), settings, packages: Object.fromEntries([...external.entries()].map(([k, v]) => [k, [...v].sort(ordinal)])), shows });
    } else {
      c.out(`${indent}${title}`);
      if (!steps) c.out(`${indent}  ${called.length === 0 ? 'calls nothing else in this repository' : `calls ${[...new Set(called)].join(', ')}`}`);
      else {
        c.out(`${indent}  every function on the path:`);
        for (const p of path) c.out(`${indent}  ${'  '.repeat(p.depth)}${c.name(p.id)} (${at(c, p.id)})`);
      }
      for (const t of then)
        c.out(`${indent}  calls over HTTP: ${attrs(t.call).text} (${attrs(t.call).via}, from ${c.name(t.call.src)} at ${t.call.evidence_file}:${t.call.evidence_line})${t.handlers.length > 0 ? ` → answered here by ${[...new Set(t.handlers.map(h => c.name(h.src)))].join(', ')}` : ' → nothing in this repository answers it (.ctx/neighbours.md, from contexus link, names the service that does)'}`);
      if (settings.length > 0) c.out(`${indent}  reads the settings ${settings.join(', ')}`);
      if (shows.length > 0) c.out(`${indent}  shows ${more(shows, 12)}`);
      if (external.size > 0) c.out(`${indent}  uses packages: ${[...external.entries()].sort((a, b) => ordinal(a[0], b[0])).map(([k, v]) => `${k} (${more([...v].sort(ordinal), 4)})`).join('; ')}`);
    }
    if (depthLeft <= 0) return;
    for (const t of then)
      for (const h of t.handlers) {
        if (done.has(h.src)) continue;
        done.add(h.src);
        if (!c.json) c.out(`${indent}  then:`);
        section(h.src, `${attrs(h).text ?? c.name(h.dst)} → handled by ${c.name(h.src)} (${h.evidence_file}:${h.evidence_line})`, indent + '    ', depthLeft - 1);
      }
  };
  starts.forEach((s, i) => {
    if (i > 0 && !c.json) c.out('');
    done.add(s.id);
    section(s.id, s.title, '', 3);
  });
  if (c.json) { c.out(JSON.stringify({ asked: start.name, flows: report }, null, 2)); return 0; }
  c.out('');
  c.out(`Followed ${plural(followed, 'function')}. Calls made through values the reader could not resolve (callbacks, untyped objects) are not on this path; --steps lists every function that is.`);
  return 0;
}

export function walkCalls(c: Ctx, start: string): Step[] {
  const out: Step[] = [];
  const seen = new Set<string>();
  const visit = (id: string, depth: number) => {
    if (seen.has(id) || out.length > 400) return;
    seen.add(id);
    out.push({ id, depth });
    if (depth > 14) return;
    for (const e of c.edges("src = ? AND rel IN ('calls', 'references', 'creates')", id).sort((a, b) => (a.evidence_line ?? 0) - (b.evidence_line ?? 0))) {
      const r = c.row(e.dst);
      if (!r || !CodeKinds.has(r.kind) || r.kind === 'module') continue;
      if (r.kind === 'class') {
        const ctor = c.rows("kind = 'constructor' AND id IN (SELECT dst FROM edges WHERE src = ? AND rel = 'has_member')", r.id)[0];
        if (ctor) visit(ctor.id, depth + 1);
        continue;
      }
      if (Callable.has(r.kind)) visit(r.id, depth + 1);
    }
  };
  visit(start, 0);
  return out;
}

function at(c: Ctx, id: string): string {
  const r = c.row(id);
  return r?.file ? `${r.file}:${r.line_start}` : '';
}

function code(c: Ctx, target: Row, limit: number, range: string | null, about: string | null): number {
  if (!target.file || target.line_start === null || !CodeKinds.has(target.kind)) { c.err(`contexus: ${target.kind} ${target.name} has no code of its own to print (try: contexus show)`); return 1; }
  const file = resolve(c.root, target.file);
  if (!file.startsWith(resolve(c.root) + sep) || !existsSync(file)) { c.err(`contexus: ${target.file} is not in this folder any more: run \`contexus index\` again`); return 1; }
  const all = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
  let from = Math.min(target.line_start, all.length), to = Math.min(target.line_end ?? target.line_start, all.length);
  if (range) {
    const m = /^(\d+)-(\d+)$/.exec(range);
    if (!m) { c.err('contexus: --lines takes the first and the last line, as in --lines 30-60'); return 1; }
    from = Math.max(from, Number(m[1])); to = Math.min(to, Number(m[2]));
    if (from > to) { c.err(`contexus: ${target.name} is at lines ${target.line_start}-${target.line_end} of ${target.file}; --lines ${range} is outside it`); return 1; }
  }
  let picked = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const words = about ? search.split(about).map(search.stem) : null;
  if (words && words.length > 0) {
    const hits = picked.filter(n => search.split(all[n - 1]).map(search.stem).some(w => words.includes(w)));
    if (hits.length === 0) { c.out(`${target.kind} ${target.name} (${target.file}:${from}-${to}): no line has "${about}".`); return 0; }
    picked = [...new Set(hits.flatMap(n => [n - 1, n, n + 1]))].filter(n => n >= from && n <= to).sort((a, b) => a - b);
  }
  const lines = picked.slice(0, limit).map(n => ({ n, text: redact.maskCode(all[n - 1]) }));
  const more = picked.length > lines.length ? `${picked.length - lines.length} more lines (raise --limit, or ask for part of it with --lines from-to or --about words)` : null;
  if (c.json) {
    c.out(JSON.stringify({ id: target.id, name: target.name, file: target.file, from, to: lines.length > 0 ? lines[lines.length - 1].n : from, code: lines.map(l => l.text).join('\n'), more }, null, 2));
    return 0;
  }
  c.out(`${target.kind} ${target.name} (${target.file}:${from}-${lines.length > 0 ? lines[lines.length - 1].n : from}), as the file is now${about ? `, the lines with "${about}"` : ''}:`);
  lines.forEach((l, i) => {
    if (i > 0 && l.n > lines[i - 1].n + 1) c.out('  ...');
    c.out(`${String(l.n).padStart(5)}  ${l.text}`);
  });
  if (more) c.out(`… ${more}`);
  return 0;
}

function sql(c: Ctx, text: string, limit: number): number {
  const stmt = c.db.prepare(text);
  const rows: Record<string, unknown>[] = [];
  let more = false;
  for (const r of stmt.iterate() as Iterable<Record<string, unknown>>) {
    if (rows.length >= limit) { more = true; break; }
    rows.push({ ...r });
  }
  if (c.json) { c.out(JSON.stringify(rows, null, 2)); return 0; }
  const cols = rows.length > 0 ? Object.keys(rows[0]) : stmt.columns().map(x => x.name);
  c.out(cols.join('\t'));
  let cut = false;
  const cell = (v: unknown) => {
    const t = v === null || v === undefined ? '' : String(v).replace(/[\t\n]/g, ' ');
    if (t.length <= 300) return t;
    cut = true;
    return t.slice(0, 300) + `…[${t.length - 300} more characters]`;
  };
  for (const r of rows) c.out(cols.map(k => cell(r[k])).join('\t'));
  if (more) c.out(`… more rows (raise --limit, now ${limit})`);
  if (cut) c.out('(long cells were cut at 300 characters: --json gives them whole, or ask for less with substr() or json_extract())');
  return 0;
}
