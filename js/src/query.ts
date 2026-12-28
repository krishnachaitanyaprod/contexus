import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { Database, openReadOnly } from './sqlite.js';
import { ordinal, plural } from './facts.js';
import { hint } from './help.js';
import * as routes from './routes.js';
import * as search from './search.js';
import * as redact from './redact.js';
import * as fresh from './fresh.js';
import * as names from './names.js';
import * as ask from './ask.js';
import * as history from './versions/history.js';
import * as versions from './versions/db.js';
import { Walker, type At, type E, type N, type Way } from './walk.js';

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

/** Said under what is shown of one thing: no gap listed is not the same as nothing missing. */
const NotAllShort = '(what the reader found, not everything the code does: something made in a way the reader does not follow can be missing with no gap listed)';
const CodeKinds = new Set(['function', 'method', 'constructor', 'static_block', 'class', 'object', 'interface', 'type', 'enum', 'property', 'variable', 'module']);
const Callable = new Set(['function', 'method', 'constructor', 'module', 'class']);
const Runnable = new Set(['function', 'method', 'constructor']);

export class Ctx {
  project: string | null = null;
  folders: string[] | null = null;
  /** Set when the facts are those of a commit: its files are read from git, not from the folder. */
  commit: string | null = null;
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
  /** Whether a thing is in the project --project names: .NET code by the project its id names, other code by its folder. */
  within(r: Row): boolean {
    if (this.project === null) return true;
    return this.dotnet(r) ? this.inDotnetProject(r) : this.inProject(r);
  }

  // Which reader a fact came from decides how it is named and worded: the answers about C# are those of the .NET
  // tool, the answers about JavaScript those of this one. A repository can hold both, so it is asked per thing.
  private reader: string | undefined;
  private readonly readBy = new Map<string, boolean>();
  /** Which readers wrote the store: dotnet, js, or dotnet+js. */
  get engine(): string {
    if (this.reader === undefined)
      try { this.reader = (this.db.prepare("SELECT value FROM meta WHERE key = 'engine'").get() as { value: string } | undefined)?.value ?? 'js'; } catch { this.reader = 'js'; }
    return this.reader;
  }
  /** Whether a thing is a fact of .NET code: by its id, or for a thing with no language in its id (a route, a table,
   * a setting) by the reader that found it. What both readers found keeps the wording of this tool. */
  dotnet(r: { id: string } | string): boolean {
    const id = typeof r === 'string' ? r : r.id;
    if (id.startsWith('dotnet:')) return true;
    if (id.startsWith('js:')) return false;
    if (this.engine === 'dotnet') return true;
    if (!this.engine.includes('dotnet')) return false;
    let by = this.readBy.get(id);
    if (by === undefined) {
      try { by = (this.db.prepare('SELECT engine FROM entities WHERE id = ?').get(id) as { engine: string | null } | undefined)?.engine === 'dotnet'; } catch { by = false; }
      this.readBy.set(id, by);
    }
    return by;
  }

  /** The .NET projects --project names, by the name their ids are written with (eShopWinForms~2); null when it names none. */
  private owners: Set<string> | null | undefined;
  private dotnetOwners(): Set<string> | null {
    if (this.owners !== undefined) return this.owners;
    const wanted = this.project!.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    const found: { owner: string; file: string | null; byName: boolean }[] = [];
    for (const p of this.rows("kind = 'project'")) {
      const assembly = attrs(p).assembly;
      const owner = typeof assembly === 'string' ? assembly : p.name;
      const file = p.file?.replace(/\\/g, '/') ?? null;
      const byName = p.name.toLowerCase() === wanted || owner.toLowerCase() === wanted;
      if (byName || (file !== null && (file.toLowerCase() === wanted || ('/' + file).toLowerCase().includes('/' + wanted + '/')))) found.push({ owner, file, byName });
    }
    this.owners = found.length === 0 ? null : new Set(found.map(f => f.owner.toLowerCase()));
    if (found.filter(f => f.byName).length > 1 && new Set(found.map(f => f.file)).size > 1)
      this.err(`contexus: note: --project ${this.project} names ${found.length} projects. For one of them, give its folder or project file: ${found.map(f => f.file ?? f.owner).sort(ordinal).join(', ')}`);
    return this.owners;
  }
  private inDotnetProject(r: Row): boolean {
    if (r.file === null && !r.id.startsWith('dotnet:')) return true; // a route or a table is in no one project
    const project = this.project!.toLowerCase();
    // The project an id names is the answer when --project was resolved to projects: two projects in one folder are told apart.
    const owners = this.dotnetOwners();
    const named = names.owner(r.id) ?? (r.id.startsWith('ui:event:') ? names.owner('dotnet:' + r.id.slice(3)) : null);
    if (owners !== null && named !== null) return owners.has(named.toLowerCase());
    const owner = names.owner(r.id)?.toLowerCase() ?? null;
    const file = r.file?.toLowerCase() ?? null;
    return (owner !== null && (owner === project || (owner.split('~')[0] === project && file === null))) ||
      (file !== null && ('/' + file).includes('/' + project.replace(/^\/+|\/+$/g, '') + '/')) ||
      (file !== null && file.slice(file.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '') === project);
  }
  /** The same as within, but a thing of .NET code that is in no one project (a route, a setting, a table) counts only
   * when something of the project serves, calls, reads or sets it. */
  withinOnly(r: Row): boolean {
    if (this.project === null || !this.dotnet(r)) return this.within(r);
    if (r.file !== null || r.id.startsWith('dotnet:')) return this.within(r);
    return this.rows('id IN (SELECT src FROM edges WHERE dst = ? UNION SELECT dst FROM edges WHERE src = ?)', r.id, r.id)
      .some(n => (n.file !== null || n.id.startsWith('dotnet:')) && this.within(n));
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
      // Each item that cites a changed file says so itself, as a line of the text answer does with [STALE].
      const changed = new Set(inAnswer);
      const mark = (v: unknown): void => {
        if (Array.isArray(v)) { v.forEach(mark); return; }
        if (v === null || typeof v !== 'object') return;
        const o = v as Record<string, unknown>;
        const file = typeof o.file === 'string' ? o.file : typeof o.File === 'string' ? o.File : typeof o.at === 'string' ? o.at.replace(/:\d+$/, '') : null;
        if (file !== null && changed.has(file)) o.stale = true;
        Object.values(o).forEach(mark);
      };
      mark(value);
      out(JSON.stringify({ ...value, changed_since_read: fresh.toJson(stale, inAnswer) }, null, 2));
      return code;
    } catch { /* not one JSON value: printed as it is, with the note */ }
  }
  err(fresh.note(stale, inAnswer));
  // A line that cites a file changed since the read says so itself, as the retrieval replies mark such a fact: the note
  // above goes to another stream and is lost where only the answer is kept.
  const cites = (line: string, p: string) => { for (let at = line.indexOf(p); at >= 0; at = line.indexOf(p, at + 1)) if (at === 0 || !/[\w./-]/.test(line[at - 1])) return true; return false; };
  if (lines.length > 0) out(text.split('\n').map(l => (inAnswer.some(p => cites(l, p)) ? `${l}  [STALE]` : l)).join('\n'));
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
  const kindSaid = kind;
  const limitText = option('--limit');
  const limit = limitText && Number(limitText) > 0 ? Number(limitText) : null;
  const project = option('--project');
  const only = option('--only')?.split(',').map(s => s.trim()).filter(s => s.length > 0) ?? null;
  const range = option('--lines');
  const about = option('--about');
  const at = option('--at');
  const vs = option('--vs');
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
  if (at !== null && command !== 'code') { err('contexus: --at goes with `code`: the lines of one member as they were at a commit'); return 1; }
  if (vs !== null && (command !== 'code' || at === null)) { err('contexus: --vs goes with `code <name> --at <commit>`: what changed in one member between that commit and another (or `--vs now`, the files as they are)'); return 1; }
  const path = join(folder, '.ctx', 'store.db');
  // A member as it was at a commit: looked up in the facts kept of that commit (read now, from its files alone, when it never was), read from git.
  let db: Database, commit: string | null = null;
  if (at !== null) {
    try { ({ db, commit } = atCommit(folder, at)); } catch (e) { err(`contexus: ${(e as Error).message}`); return 1; }
  } else {
    if (!existsSync(path)) { err(`contexus: ${path} is not there: run \`contexus index\` in this repository first`); return 1; }
    db = openReadOnly(path);
  }
  try {
    const c = new Ctx(db, out, err, json, folder);
    c.commit = commit;
    if (project) {
      c.project = project;
      const p = project.replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '');
      const found = c.rows("kind = 'project'").filter(r => r.name.toLowerCase() === p.toLowerCase() || (attrs(r).folder as string | undefined)?.toLowerCase() === p.toLowerCase() || r.file?.toLowerCase() === p.toLowerCase());
      c.folders = found.length > 0 ? found.map(r => (attrs(r).folder as string | undefined) ?? '') : [p];
    }
    const term = args.join(' ');
    // Where only .NET code is read, --lines is checked before the name is looked up, as the .NET tool does.
    if (range !== null && c.engine === 'dotnet') {
      const m = /^\s*[+-]?(\d+)\s*-\s*[+-]?(\d+)\s*$/.exec(range);
      if (!m || range.split('-').length !== 2 || Number(m[1]) < 1 || Number(m[2]) < Number(m[1])) { err('contexus: --lines takes the first and the last line, as in --lines 30-60'); return 1; }
    }
    // The kinds as people say them. A page is a view in .NET code and a route in JavaScript; where both are read, the
    // words only one of them has are kept and the others mean what they mean in JavaScript.
    const said: Record<string, string> = {
      ...(c.engine.includes('dotnet') ? { table: 'db_table', tables: 'db_table', page: 'view', pages: 'view', views: 'view', message: 'queue', messages: 'queue' } : {}),
      route: 'http_route', routes: 'http_route', endpoint: 'http_route', http: 'http_route', setting: 'config_key', settings: 'config_key', config: 'config_key', packages: 'package',
      ...(c.engine !== 'dotnet' ? { env: 'config_key', file: 'module', files: 'module', component: 'function', page: 'http_route' } : {}),
    };
    if (kindSaid !== null) kind = Object.hasOwn(said, kindSaid) ? said[kindSaid] : kindSaid; // not a word every object answers to (constructor)
    if (kind !== null && command !== 'sql') {
      const kinds = (db.prepare('SELECT DISTINCT kind FROM entities ORDER BY kind').all() as { kind: string }[]).map(r => r.kind);
      if (!kinds.includes(kind)) { err(`contexus: nothing in this context is of the kind "${kind}". The kinds here: ${kinds.join(', ')} (also: ${c.engine === 'dotnet' ? 'route, table, page, setting, message' : 'route, setting, file'})`); return 1; }
    }
    switch (command) {
      case 'find': return find(c, term, kind, limit ?? 15);
      // A name is settled, and the thing it stands for answered about, by the rules of the reader the thing came from.
      case 'show': { const r = one(c, term, kind, 'show'); return typeof r === 'number' ? r : c.dotnet(r) ? showDotnet(c, r, limit ?? Number.MAX_SAFE_INTEGER, only) : show(c, r, limit ?? Number.MAX_SAFE_INTEGER, only); }
      case 'callers': { const r = one(c, term, kind, 'callers'); return typeof r === 'number' ? r : c.dotnet(r) ? ask.callers(c, r, up, limitText === '0' ? 0 : limit, page, steps) : callers(c, r, up, limitText === '0' ? 0 : limit, page, steps); }
      case 'flow': { const r = one(c, term, kind, 'flow'); return typeof r === 'number' ? r : c.dotnet(r) ? ask.flow(c, r, steps) : flow(c, r, steps); }
      case 'code': { const r = one(c, term, kind, 'code'); return typeof r === 'number' ? r : vs !== null ? codeVs(c, r, term, kind, vs) : code(c, r, limit ?? 150, range, about); }
      default: return sql(c, term, limit ?? 200);
    }
  } catch (e) {
    const m = (e as Error).message;
    // An empty or cut-off store file is not a question's fault: said as what it is, with what repairs it.
    if (command !== 'sql' && /no such table|malformed|not a database/i.test(m)) { err(`contexus: the store under .ctx is damaged or incomplete (${m}). Run \`contexus index --force\` to read the code again.`); return 2; }
    err(`contexus: ${m}`);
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

/** How well a name answers what was typed: 0 is the name itself, higher is further away. */
function rank(c: Ctx, r: Row, term: string): number {
  if (c.dotnet(r)) {
    // The name of .NET code is asked without the type parameters of its types, unless they were typed.
    const t = term.toLowerCase(), name = (term.includes('<') ? r.name : names.noArgs(r.name)).toLowerCase(), bare = names.bare(name), last = names.short(name);
    const score = name === t || bare === t ? 0 : last === t ? 1 : bare.endsWith('.' + t) ? 2 : last.startsWith(t) ? 3 : 4;
    return score * 2 + (r.kind === 'external' ? 1 : 0); // the repository's own things first
  }
  const t = term.toLowerCase(), name = r.name.toLowerCase(), bare = name.replace(/\(.*$/, '');
  const score = name === t || bare === t ? 0 : short(name) === t ? 1 : bare.endsWith('.' + t) || bare.endsWith('/' + t) ? 2 : short(name).startsWith(t) ? 3 : 4;
  return score * 2 + (r.kind === 'external' ? 1 : 0);
}

function like(text: string): string {
  return '%' + text.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_') + '%';
}

function matches(c: Ctx, term: string, kind: string | null): Row[] {
  let rows = kind === null ? c.rows("name LIKE ? ESCAPE '\\'", like(term)) : c.rows("name LIKE ? ESCAPE '\\' AND kind = ?", like(term), kind);
  // A generic type of .NET code written without its type parameters: TransactionBehavior.Handle.
  if (rows.length === 0 && term.includes('.') && !term.includes('<') && !term.includes(' ') && c.engine.includes('dotnet')) {
    const loose = like(term).replace(/\./g, '%.');
    rows = (kind === null ? c.rows("name LIKE ? ESCAPE '\\'", loose) : c.rows("name LIKE ? ESCAPE '\\' AND kind = ?", loose, kind))
      .filter(r => c.dotnet(r) && names.noArgs(r.name).toLowerCase().includes(term.toLowerCase()));
  }
  const words = term.split(/\s+/).filter(w => w.length > 0);
  if (rows.length === 0 && words.length > 1) {
    const cond = words.map(() => "(name LIKE ? ESCAPE '\\' OR file LIKE ? ESCAPE '\\')").join(' AND ') + (kind === null ? '' : ' AND kind = ?');
    const params: string[] = words.flatMap(w => [like(w), like(w)]);
    if (kind !== null) params.push(kind);
    rows = c.rows(cond, ...params);
  }
  // Among names that fit equally well: for .NET code the name as it was typed, capitals included, comes first; for
  // other code the application comes before its tests.
  const second = (r: Row) => (c.dotnet(r) ? (names.short(r.name) === names.short(term) || r.name === term ? 0 : 1) : Number(isTest(r)));
  return rows.sort((a, b) => rank(c, a, term) - rank(c, b, term) || second(a) - second(b) || a.name.length - b.name.length || ordinal(a.name, b.name) || ordinal(a.id, b.id));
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
  const own = rows.filter(r => !isTest(r) && r.kind !== 'external' && rank(c, r, term) < 4);
  if (isTest(rows[0]) && own.length > 0) rows = own;
  const best = rank(c, rows[0], term);
  let tied = rows.filter(r => rank(c, r, term) === best);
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

/** The one thing a name stands for, or the exit code when there is none or more than one. */
function one(c: Ctx, term: string, kind: string | null, command: string): Row | number {
  if (asksDotnet(c, term, kind)) return pickDotnet(c, term, kind, command);
  return pick(c, term, kind, command === 'callers' ? 'show' : command);
}

const NetTypes = ['class', 'record', 'struct', 'interface', 'enum'];
const isNetType = (r: Row) => NetTypes.includes(r.kind);

/** Whether a name is settled by the rules for .NET code: the store holds nothing else, or the closest name is .NET code. */
function asksDotnet(c: Ctx, term: string, kind: string | null): boolean {
  if (c.engine === 'dotnet') return true;
  if (!c.engine.includes('dotnet')) return false;
  const exact = c.row(term);
  if (exact) return c.dotnet(exact);
  const rows = matches(c, term, kind);
  return rows.length > 0 && c.dotnet(rows[0]);
}

/** The one thing of .NET code a name stands for. When several fit, they are listed and nothing is chosen. */
function pickDotnet(c: Ctx, term: string, kind: string | null, command: string): Row | number {
  const exact = c.row(term);
  if (exact) return exact;
  const esc = (t: string) => t.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  const has = (where: string, ...params: string[]) => c.rows(where, ...params).length > 0;
  const served = (id: string) => c.edges("dst = ? AND rel = 'serves_http' LIMIT 1", id).length > 0;
  // One of several overloads, named with what it takes: Edit(CatalogItem), Edit(int?).
  let taking: string | null = null;
  if (!term.includes(':') && term.indexOf('(') > 0 && term.endsWith(')')) {
    taking = names.params(term.slice(term.indexOf('(')));
    term = term.slice(0, term.indexOf('(')).trim();
  }
  // An id as the pages print it (Program.<Main>$) or without its parameter list.
  if (term.includes(':')) {
    const asId = term.replace('<Main>$', '{Main}$');
    const byId = c.rows("id = ? OR id LIKE ? ESCAPE '\\'", asId, esc(asId) + '(%');
    if (byId.length === 1) return byId[0];
  }
  // A route asked by its verb and path is the route of exactly that key, however its slashes, capitals and variable
  // parts were typed, before any route whose name only holds what was typed (POST /api/orders/ is in POST /api/orders/draft).
  const asRoute = taking === null && (kind === null || kind === 'http_route') ? /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY|ALL)\s+(\/\S*)$/i.exec(term.trim()) : null;
  if (asRoute) {
    const verb = asRoute[1].toUpperCase() === 'ALL' ? 'ANY' : asRoute[1].toUpperCase();
    for (const key of routes.serveKeys(verb, asRoute[2].replace(/[?#].*$/, ''))) {
      const r = c.row(`http:route:${key}`);
      if (r && served(r.id) && c.within(r)) return r;
    }
  }
  let rows = matches(c, term, kind).filter(r => c.within(r));
  if (taking !== null) rows = rows.filter(r => (r.kind === 'method' || r.kind === 'constructor') && names.open(r.id) > 0 && names.params(r.id.slice(names.open(r.id))) === taking);
  // With --project, what is in that project comes before what is in no project at all (a route, a table).
  if (c.project !== null) { const inside = rows.filter(r => r.file !== null || r.id.startsWith('dotnet:')); if (inside.length > 0) rows = inside; }
  // "POST /api/orders" is a route whatever way its variable parts were written.
  if ((rows.length === 0 || rows.every(r => r.kind === 'http_route' && !served(r.id))) && term.includes('/') && term.includes(' ')) {
    const key = routes.serveKeys(term.split(' ')[0].toUpperCase(), term.slice(term.indexOf(' ') + 1))[0];
    const named = rows.length > 0 ? rows : matches(c, key, kind);
    rows = named.filter(r => r.kind !== 'http_route' || served(r.id));
    // A value where the route has a variable part (/api/v1/... for /api/v{version}/...), then a route whose prefix is set
    // where the reader could not see it (a setting, a registry): the end of the path asked about.
    if (rows.length === 0 && (kind === null || kind === 'http_route')) {
      const all = c.rows("kind = 'http_route' AND id IN (SELECT dst FROM edges WHERE rel = 'serves_http')");
      rows = all.map(r => ({ r, s: routes.match(key, r.name, false) })).filter(x => x.s >= 0).sort((x, y) => y.s - x.s).slice(0, 1).map(x => x.r);
      if (rows.length === 0) {
        const loose = c.rows("kind = 'http_route' AND id IN (SELECT dst FROM edges WHERE rel = 'serves_http' AND attrs LIKE '%\"partial\":true%')");
        rows = loose.map(r => ({ r, s: routes.match(key, r.name, true) })).filter(x => x.s >= 0).sort((x, y) => y.s - x.s || y.r.name.length - x.r.name.length).slice(0, 1).map(x => x.r);
      }
    }
    if (rows.length === 0) rows = named;
  }
  const listing = (r: Row, extra = '') => `  ${r.kind.padEnd(12)} ${r.name}${extra}${where(r)}\n               id: ${r.id}`;
  // A file: the thing the file is (a page, a pipeline, a settings file), or the one type or program in it.
  if (rows.length === 0 && term.includes('.')) {
    const inFile = kind === null ? c.rows('file = ?', term) : c.rows('file = ? AND kind = ?', term, kind);
    if (inFile.length > 0) {
      let whole = inFile.filter(r => !r.id.startsWith('dotnet:') && r.kind !== 'db_table');
      if (whole.length === 0) whole = inFile.filter(r => r.name.endsWith('<Main>$'));
      if (whole.length === 0) whole = inFile.filter(isNetType);
      if (whole.length === 1) return whole[0];
      rows = whole.length > 0 ? whole : inFile;
      c.err(`contexus: ${term} holds more than one thing. Name one, or pass its id:`);
      for (const r of rows.slice(0, 20)) c.err(listing(r));
      return 2;
    }
  }
  if (rows.length === 0) {
    c.err(`contexus: nothing in the context has "${term}" in its name${c.project !== null ? ` in the project ${c.project}` : ''} (try: contexus find ${term})`);
    return 1;
  }
  // The application's own code before a test of the same name: a test class called SetQuantities does not stand in
  // front of the method it tests.
  const tests = new Set(c.rows("kind = 'project' AND attrs LIKE '%\"tests\":true%'").map(p => p.name.toLowerCase()));
  const inTest = (r: Row) => { const o = names.owner(r.id); return o !== null && tests.has(o.split('~')[0].toLowerCase()); };
  if (tests.size > 0 && c.project === null && inTest(rows[0])) {
    const own = rows.filter(r => !inTest(r) && r.kind !== 'external' && rank(c, r, term) < 4);
    if (own.length > 0) {
      c.err(`contexus: note: ${rows[0].kind} ${rows[0].name} in the test project ${names.owner(rows[0].id)} has this name too; left aside (add --project ${names.owner(rows[0].id)} for it).`);
      rows = own;
    }
  }
  // The name as it was typed, capitals included, before one that only differs in them (a class WebhooksClient, an app part webhooksclient).
  const typed = (r: Row) => names.short(r.name) === names.short(term);
  if (!typed(rows[0]) && rank(c, rows[0], term) < 4) {
    const asTyped = rows.filter(r => rank(c, r, term) < 4 && r.kind !== 'external' && typed(r));
    if (asTyped.length > 0) rows = [...asTyped, ...rows.filter(r => !asTyped.includes(r))];
  }
  const best = rank(c, rows[0], term);
  const end = rows.findIndex(r => rank(c, r, term) !== best);
  let tied = end < 0 ? [...rows] : rows.slice(0, end);
  let settled = false;
  if (tied.length > 1) {
    // A class and its constructors answer to the same name: the class is what was meant.
    const types = tied.filter(isNetType);
    if (types.length > 0 && tied.every(r => isNetType(r) || r.kind === 'constructor')) tied = types;
    // The name as it was typed, capitals included, before one that differs in them.
    const cased = tied.filter(typed);
    if (cased.length > 0 && cased.length < tied.length) tied = cased;
    const mine = tied.filter(r => !inTest(r));
    if (tests.size > 0 && c.project === null && mine.length > 0 && mine.length < tied.length) {
      c.err(`contexus: note: ${plural(tied.length - mine.length, 'thing', 'things')} of that name in the test projects left aside (name the test project with --project to get one).`);
      tied = mine;
      settled = tied.length === 1;
    }
    // One source file compiled into several projects is one thing.
    if (tied.length > 1 && tied[0].file !== null && tied.every(r => r.kind === tied[0].kind && r.name === tied[0].name && r.file === tied[0].file && r.line_start === tied[0].line_start)
        && new Set(tied.map(r => names.owner(r.id))).size === tied.length) {
      c.err(`contexus: note: ${tied[0].file} is compiled into ${tied.length} projects (${tied.map(r => names.owner(r.id)).join(', ')}); this is ${tied[0].name} as part of ${names.owner(tied[0].id)}. Add --project <name> for it as part of another.`);
      tied = [tied[0]];
      settled = true;
    }
    // Overloads of one method, where the others only hand on to one (UpdateOrCreateApp(app) => UpdateOrCreateApp(app, true)):
    // that one does the work, and who calls the others reaches it through them.
    if (tied.length > 1 && tied.every(r => r.kind === 'method' && r.name.split('(')[0] === tied[0].name.split('(')[0])) {
      const onward = tied.filter(r => tied.some(o => o.id !== r.id && has("id = ? AND id IN (SELECT dst FROM edges WHERE rel = 'calls' AND src = ?)", o.id, r.id)));
      const rest = tied.filter(r => !onward.includes(r));
      if (rest.length === 1 && onward.length === tied.length - 1
          && onward.every(r => c.rows("id IN (SELECT dst FROM edges WHERE rel = 'calls' AND src = ?)", r.id).every(x => tied.some(t => t.id === x.id)))) {
        const worker = rest[0];
        c.err(`contexus: note: ${onward.map(r => names.short(r.name) + names.taking(r.id)).join(' and ')} only ${onward.length === 1 ? 'hands' : 'hand'} on to ${names.short(worker.name)}${names.taking(worker.id)}: this is that one.`);
        tied = [worker];
        settled = true;
      }
    }
    // An interface's member and the members that implement it are asked about as one: who calls either is the same
    // list. `code` wants the lines, which only an implementation has.
    if (tied.length > 1 && tied.every(r => r.kind === 'method' || r.kind === 'property')) {
      const tops = tied.filter(t => tied.every(o => o.id === t.id || has("id = ? AND id IN (SELECT src FROM edges WHERE rel = 'implements' AND dst = ?)", o.id, t.id)));
      if (tops.length === 1 && command !== 'code' && command !== 'brief') tied = [tops[0]];
      else if (tops.length === 1 && tied.length === 2) tied = [tied.find(r => r.id !== tops[0].id)!];
      settled = tied.length === 1;
    }
    // A message that several services each keep a copy of.
    if (tied.length > 1 && tied.every(isNetType) && new Set(tied.map(r => names.short(r.name))).size === 1 && (command === 'show' || command === 'flow')) {
      const links: { rel: string; dst: string; by: Row; file: string | null; line: number | null }[] = [];
      for (const t of tied)
        for (const e of c.edges("dst = ? AND rel IN ('publishes', 'consumes')", t.id)) {
          const by = c.row(e.src);
          if (by && !inTest(by)) links.push({ rel: e.rel, dst: t.id, by, file: e.evidence_file, line: e.evidence_line });
        }
      if (links.length > 0 && command === 'flow') return tied.find(t => links.some(l => l.rel === 'consumes' && l.dst === t.id)) ?? tied[0];
      if (links.length > 0 && command === 'show' && !c.json) {
        c.out(`message ${names.short(tied[0].name)}: ${tied.length} projects each keep their own copy of this class; the name is what they share.`);
        for (const [rel, title] of [['publishes', 'published by'], ['consumes', 'handled by']]) {
          const by = new Map<string, typeof links>();
          for (const l of links.filter(x => x.rel === rel)) (by.get(l.by.id) ?? by.set(l.by.id, []).get(l.by.id)!).push(l);
          const list = [...by.values()].sort((x, y) => ordinal(x[0].by.name, y[0].by.name));
          c.out('');
          c.out(`${title} (${list.length}):`);
          for (const g of list) {
            const files = new Map<string | null, (number | null)[]>();
            for (const l of g) (files.get(l.file) ?? files.set(l.file, []).get(l.file)!).push(l.line);
            c.out(`  ${names.owner(g[0].by.id) ?? '?'}: ${names.brief(g[0].by.kind, g[0].by.name)}  (${[...files.entries()].map(([f, ls]) => `${f ?? ''}:${[...new Set(ls)].sort((x, y) => (x ?? -1) - (y ?? -1)).map(n => n ?? '').join(',')}`).join('; ')})`);
          }
          if (list.length === 0) c.out('  nothing in this repository');
        }
        c.out('');
        c.out('the copies (show one with --project <name>; `flow` on the name follows it from the publisher to the handlers):');
        for (const t of tied) c.out(`  ${t.kind} ${t.name}${where(t)}`);
        return 0;
      }
    }
  }
  // A name alone is enough when one thing answers to it; a partial match has to be the only one.
  // A class and its constructor answer to the same name: the class is what was meant.
  if (tied.length > 1 && best < 6) { const types = tied.filter(isNetType); if (types.length === 1) tied = types; }
  if ((tied.length > 1 || best >= 6) && !(tied.length === 1 && (rows.length === 1 || settled))) {
    // Types before their members and constructors; only the things that fit equally well.
    let listed = [...(tied.length > 1 ? tied : rows)].sort((x, y) => Number(!isNetType(x)) - Number(!isNetType(y)));
    if (listed.some(isNetType) && tied.length > 1) listed = listed.filter(isNetType);
    // A member of an interface is listed through the classes here that implement it: UserManager.ChangePassword (implements IUserManager.ChangePassword).
    const implemented = new Map<string, Row>();
    const first = listed.slice(0, 40);
    for (const r of first) {
      const above = first.find(o => o.id !== r.id && has("id = ? AND id IN (SELECT src FROM edges WHERE rel = 'implements' AND dst = ?)", r.id, o.id));
      if (above) implemented.set(r.id, above);
    }
    const tops = new Set([...implemented.values()].map(r => r.id));
    listed = listed.filter(r => !tops.has(r.id));
    // The type and the member: IUserManager.ChangePassword.
    const member = (name: string) => name.split('(')[0].split('.').slice(-2).join('.');
    if (c.json && command !== 'code') {
      // For a program, the same as data: what was asked, and each thing it may mean, to ask again by its id.
      c.out(JSON.stringify({ asked: term, answer: null, why: 'the name fits more than one thing; ask again with one of these ids',
        candidates: listed.slice(0, 20).map(r => ({ kind: r.kind, name: r.name, file: r.file, line: r.line_start, id: r.id, implements: implemented.get(r.id)?.name ?? null })), more: Math.max(0, listed.length - 20) }, null, 2));
      return 2;
    }
    const sameName = new Set(listed.map(r => r.name)).size === 1;
    c.err(`contexus: "${term}" fits more than one thing. ${c.project !== null && sameName ? `--project ${c.project} holds more than one of them: give the project's folder or project file instead` : sameName ? 'Add --project <project name, folder or project file>' : 'Use the full name, add --kind or --project'}, or pass the id:`);
    for (const r of listed.slice(0, 20)) c.err(listing(r, (r.kind === 'method' || r.kind === 'constructor' ? names.taking(r.id) : '') + (implemented.has(r.id) ? ` (implements ${member(implemented.get(r.id)!.name)})` : '')));
    if (listed.length > 20) c.err(`  … ${listed.length - 20} more`);
    return 2;
  }
  // Something else answers to the same short name (a class and a settings section both called PaymentOptions): said, not hidden.
  const also = rows.filter(r => r.id !== tied[0].id && r.kind !== tied[0].kind && r.kind !== 'constructor' && r.kind !== 'external' && rank(c, r, term) < 4 && kind === null).slice(0, 3);
  if (also.length > 0) c.err(`contexus: note: this is the ${tied[0].kind.replace(/_/g, ' ')} ${tied[0].name}. Also by that name: ${also.map(r => `${r.kind.replace(/_/g, ' ')} ${r.name} (--kind ${r.kind})`).join('; ')}`);
  return tied[0];
}

function find(c: Ctx, term: string, kind: string | null, limit: number): number {
  const named = matches(c, term, kind).filter(r => c.withinOnly(r));
  const order: string[] = named.filter(r => rank(c, r, term) < 8).map(r => r.id);
  const lines = new Map<string, string>();
  const hits = search.ask(c.db, term, kind, id => c.dotnet(id));
  for (const h of hits) lines.set(h.id, h.line);
  const most = hits.length > 0 ? hits[0].matched : 0;
  const words = search.split(term).length;
  const lowOnly = most >= 2 && hits.filter(h => h.matched === most).every(h => h.role >= search.Tests);
  for (const h of hits
    .filter(h => h.matched === most || (((words >= 4 && most >= 3) || lowOnly) && h.matched === most - 1 && h.role < search.Tests))
    .sort((a, b) => Math.floor(a.role / search.Tests) - Math.floor(b.role / search.Tests)))
    if (c.project === null || (c.row(h.id) && c.withinOnly(c.row(h.id)!))) order.push(h.id);
  order.push(...named.map(r => r.id));
  let unique = [...new Set(order)];
  // One source file of .NET code compiled into several projects is one thing to the reader: listed once, the projects named.
  const twins = new Map<string, string[]>();
  if (c.project === null && c.engine.includes('dotnet')) {
    const first = new Map<string, string>();
    const gone = new Set<string>();
    for (const id of unique) {
      const r = names.owner(id) !== null ? c.row(id) : undefined;
      if (!r || r.file === null) continue;
      const k = [r.kind, r.name, r.file, r.line_start].join('\u0000');
      if (!first.has(k)) { first.set(k, r.id); twins.set(r.id, [names.owner(r.id)!]); continue; }
      twins.get(first.get(k)!)!.push(names.owner(r.id)!);
      gone.add(r.id);
    }
    unique = unique.filter(id => !gone.has(id));
  }
  // A route of .NET code whose last part is optional ({id?}) is one route: GET /order/detail and GET /order/detail/{} are listed once.
  const optional = new Set<string>();
  const servers = (route: string) => new Set(c.edges("rel = 'serves_http' AND dst = ?", route).map(e => e.src));
  for (const id of unique.filter(x => x.startsWith('http:route:') && x.endsWith('/{}') && c.dotnet(x))) {
    const without = id.slice(0, -3);
    if (!unique.includes(without)) continue;
    const longer = servers(id), shorter = servers(without);
    if (longer.size > 0 && longer.size === shorter.size && [...longer].every(x => shorter.has(x))) { unique = unique.filter(x => x !== id); optional.add(without); }
  }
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
    const into = twins.get(r.id);
    c.out(`${r.kind.padEnd(12)} ${r.name}${optional.has(r.id) ? '[/{}]' : ''}${where(r)}${into && into.length > 1 ? `  [one file compiled into ${into.length} projects: ${into.join(', ')}]` : ''}`);
    const w = lines.get(r.id);
    if (w) c.out(`${''.padEnd(12)} ${w}`);
  }
  if (unique.length > limit) c.out(`… ${unique.length - limit} more (narrow it with --kind or another word, or raise --limit)`);
  if (shown.some(r => optional.has(r.id))) c.out("([/{}]: the route's last part is optional; the same code answers it with and without it)");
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
          items: list.slice(0, limit).map(f => ({ name: nameOf(f.other), id: f.other, file: f.e.evidence_file, line: f.e.evidence_line, worked_out: f.e.provenance === 'inferred' ? true : undefined, ...said(f.e), ...saysOfItself(attrs(f.e), f.e.provenance), test: !f.out && isTest(c.row(f.other) ?? ({} as Row)) ? true : undefined })) };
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
      const own = [...new Set([...fs.flatMap(f => marksOf(f.e)), ...(d !== '0' && fs.some(f => isTest(c.row(f.other) ?? ({} as Row))) ? ['test'] : [])])];
      const worked = own.length > 0 ? ` [${own.join('; ')}]` : '';
      c.out(`  ${nameOf(o)}${s.length > 0 ? `  (${more(s, 6, '; ')})` : ''}${notes.length > 0 ? `  [${notes.join('; ')}]` : ''}${worked}`);
    }
    if (others.length > limit) c.out(`  … ${others.length - limit} more (raise --limit)`);
  }
  if (showGaps && gaps.length > 0) {
    c.out('');
    c.out(`gaps, where this may be incomplete (${gaps.length}):`);
    for (const g of gaps.slice(0, limit)) c.out(`  ${g.reason}${g.file ? `  (${g.file}:${g.line})` : ''}`);
  }
  if (showGaps) { c.out(''); c.out(NotAllShort); }
  if (!only && keys.length > 6 && facts.length > 60) { c.out(''); c.out(`(for one part of this: contexus show ${short(target.name)} --only "called by")`); }
  return 0;
}

// How the relations of .NET code are said, from the thing and to the thing: the words of the .NET tool.
const DotnetWords: Record<string, [string, string]> = {
  calls: ['calls', 'called by'], references: ['refers to the method', 'referred to by'], creates: ['creates', 'created by'],
  uses: ['reads or writes', 'read or written by'], uses_type: ['uses the type', 'used as a type by'],
  inherits: ['inherits', 'inherited by'], implements: ['implements', 'implemented by'], overrides: ['overrides', 'overridden by'],
  has_member: ['has the members', 'member of'], declares: ['declares', 'declared by'],
  references_project: ['references the projects', 'referenced by'], references_package: ['uses the packages', 'used by'],
  contains_project: ['contains', 'in the solution'], annotated_with: ['has the attributes', 'put on'],
  serves_http: ['serves', 'served by'], calls_http: ['calls over HTTP', 'called by'],
  consumes: ['consumes', 'consumed by'], publishes: ['publishes', 'published by'],
  serves_grpc: ['serves the gRPC service', 'served by'], calls_grpc: ['calls the gRPC service', 'called by'],
  serves_wcf: ['serves the WCF service', 'served by'], calls_wcf: ['calls the WCF service', 'called by'],
  uses_sequence: ['takes the next number of the sequences', 'used by'],
  handles_event: ['is run by the event', 'runs'],
  resolves_to: ['when called, runs (by the registrations)', 'runs when this interface member is called'],
  registered_as: ['is registered for dependency injection as', 'is handed out as'], subscribes: ['registers a handler for the messages', 'has a handler registered by'], maps_to: ['is stored in the table', 'holds the class'],
  relates_to: ['is related to', 'is related from'], reads_table: ['reads the tables', 'read by'], writes_table: ['writes the tables', 'written by'],
  calls_procedure: ['calls the stored procedures', 'called by'], migrates: ['changes the tables', 'changed by the migrations'],
  reads_config: ['reads the settings', 'read by'], binds_config: ['is filled from the settings', 'fills the class'], sets: ['sets', 'set in'],
  renders: ['shows the views', 'shown by'], includes: ['includes', 'included by'], links_to: ['links to', 'linked from'],
  uses_model: ['has the model', 'is the model of'], injects: ['asks for', 'asked for by'], code_behind: ['has its code in', 'is the code of'],
  packages: ['packages the project', 'packaged by'], builds: ['is built from', 'builds'], depends_on: ['depends on', 'needed by'],
  member_door: ['its methods answer', 'answered by'], runs: ['runs the project', 'run as'], uses_resource: ['is given the address of (WithReference)', 'given to'],
  waits_for: ['starts after (WaitFor)', 'waited for by'], hosted_by: ['is on the server', 'holds'],
  throws: ['throws', 'thrown by'], writes_cache: ['writes the cache keys', 'written by'], reads_cache: ['reads the cache keys', 'read by'],
  handles_exception: ['turns these exceptions into a response', 'turned into a response by'], catches: ['catches the exceptions', 'caught by'],
};

interface Fact { out: boolean; rel: string; other: string; file: string | null; line: number | null; attrs: string | null; provenance: string; through: string | null }

/** Everything known about one thing of .NET code, as the .NET tool says it. */
function showDotnet(c: Ctx, target: Row, limit: number, only: string[] | null): number {
  let reached: { e: EdgeRow; possible: boolean }[] | undefined;
  const facts = c.db.prepare(`
    SELECT 1 AS o, rel, dst AS other, evidence_file AS file, evidence_line AS line, attrs, provenance, NULL AS through FROM edges WHERE src = ?
    UNION ALL SELECT 0, rel, src, evidence_file, evidence_line, attrs, provenance, NULL FROM edges WHERE dst = ?
    UNION ALL SELECT 0, c.rel, c.src, c.evidence_file, c.evidence_line, c.attrs, c.provenance, i.dst
        FROM edges i JOIN edges c ON c.dst = i.dst AND c.rel IN ('calls', 'references')
        WHERE i.src = ? AND i.rel IN ('implements', 'overrides') AND c.src <> ?`).all(target.id, target.id, target.id, target.id)
    .map(r => ({ ...(r as unknown as Fact), out: (r as { o: number }).o === 1 }))
    // A caller of the interface's member reaches this one only where the walk every other reply uses says so (walk.ts): not
    // when another class is registered for it, and as possible when which class runs is not known.
    .filter(f => {
      if (f.through === null || f.rel !== 'calls') return true;
      reached ??= callsOf(c, target);
      const hit = reached.filter(x => x.e.src === f.other && x.e.evidence_line === f.line && x.e.evidence_file === f.file);
      if (hit.length === 0) return false;
      if (hit.every(x => x.possible)) f.attrs = JSON.stringify({ ...attrs(f), possible: true });
      return true;
    });
  // A class answers what its methods answer: the routes, messages and events of its members, said with the member.
  if (isNetType(target))
    facts.push(...c.db.prepare(`
      SELECT e.dst AS other, e.evidence_file AS file, e.evidence_line AS line, e.attrs AS attrs, e.provenance AS provenance, m.dst AS through FROM edges m JOIN edges e ON e.src = m.dst
          WHERE m.src = ? AND m.rel = 'has_member' AND e.rel IN ('serves_http', 'serves_grpc', 'serves_wcf', 'consumes', 'handles_event')
      UNION SELECT e.dst, e.evidence_file, e.evidence_line, e.attrs, e.provenance, m.dst FROM edges m JOIN edges e ON e.rel = 'serves_http' AND json_extract(e.attrs, '$.handler') = m.dst
          WHERE m.src = ? AND m.rel = 'has_member'`).all(target.id, target.id).map(r => ({ ...(r as unknown as Fact), out: true, rel: 'member_door' })));
  const others = new Map<string, Row>();
  for (const id of new Set([...facts.map(f => f.other), ...facts.filter(f => f.through !== null).map(f => f.through!)])) { const r = c.row(id); if (r) others.set(id, r); }
  let gaps = c.db.prepare("SELECT reason, file, line FROM gaps WHERE entity = ? OR (? IS NOT NULL AND file = ? AND ? IN ('class','record','struct','interface'))")
    .all(target.id, target.file, target.file, target.kind) as { reason: string; file: string | null; line: number | null }[];

  const label = (out: boolean, rel: string) => (Object.hasOwn(DotnetWords, rel) ? DotnetWords[rel][out ? 0 : 1] : out ? rel : `${rel} (from)`);
  const otherName = (id: string) => others.get(id)?.name ?? id;
  const parse = (f: Fact): Record<string, unknown> | null => { try { const v = f.attrs === null ? null : JSON.parse(f.attrs) as unknown; return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; } };
  const when = (f: Fact) => { const w = parse(f)?.when; return typeof w === 'string' ? w : null; };
  const via = (f: Fact) => { const v = parse(f)?.via; return typeof v === 'string' ? v : null; };
  const byLine = (x: number | null, y: number | null) => (x === y ? 0 : x === null ? -1 : y === null ? 1 : x - y);
  // Code of a test project, by the project the reader found it in.
  const testDirs = c.rows("kind = 'project'").filter(p => attrs(p).tests === true && p.file !== null).map(p => p.file!.slice(0, Math.max(0, p.file!.lastIndexOf('/'))).toLowerCase());
  const inTests = (f: Fact) => { const file = (others.get(f.other)?.file ?? f.file ?? '').toLowerCase(); return file.length > 0 && testDirs.some(d => d.length === 0 || file.startsWith(d + '/')); };
  const grouped = new Map<string, Fact[]>();
  for (const f of facts) { const k = `${f.out ? 0 : 1}\u0000${f.rel}`; (grouped.get(k) ?? grouped.set(k, []).get(k)!).push(f); }
  let groups = [...grouped.entries()].sort((x, y) => ordinal(x[0], y[0])).map(([, list]) => ({ out: list[0].out, rel: list[0].rel, list }));
  // --only "called by,tables": the parts that were asked for, by a word of their heading.
  const part = (o: string, g: { out: boolean; rel: string }) => {
    const w = o.toLowerCase();
    return label(g.out, g.rel).toLowerCase().includes(w) || g.rel.toLowerCase() === w || g.rel.replace(/_/g, ' ').toLowerCase().includes(w.replace(/_/g, ' ')) ||
      (w.startsWith('regist') && g.rel === 'registered_as') || (w.startsWith('route') && (g.rel === 'serves_http' || g.rel === 'member_door')) || (w.startsWith('attribute') && g.rel === 'annotated_with');
  };
  if (only) {
    const every = groups;
    groups = groups.filter(g => only.some(o => part(o, g)));
    // A part that is not there is said, with the parts that are: an empty reply reads as "nothing known".
    const absent = only.filter(o => !'gaps'.includes(o.toLowerCase()) && !groups.some(g => part(o, g)));
    if (!c.json && absent.length > 0)
      c.out(`(${target.name} has no part called ${absent.map(a => `"${a}"`).join(', ')}. Its parts: ${[...new Set(every.map(g => label(g.out, g.rel)))].join(', ')})`);
    if (!only.some(o => 'gaps'.includes(o.toLowerCase()))) gaps = [];
  }

  if (c.json) {
    c.out(JSON.stringify({
      id: target.id, kind: target.kind, name: target.name, file: target.file, line: target.line_start, provenance: target.provenance,
      attrs: target.attrs === null ? null : JSON.parse(target.attrs) as unknown,
      facts: groups.map(g => ({
        what: label(g.out, g.rel), relation: g.rel, direction: g.out ? 'out' : 'in', count: g.list.length,
        items: [...g.list].sort((x, y) => ordinal(otherName(x.other), otherName(y.other)) || ordinal(x.file, y.file) || byLine(x.line, y.line)).slice(0, limit)
          .map(f => ({ name: otherName(f.other), id: f.other, file: f.file, line: f.line, worked_out: f.provenance === 'inferred' ? true : null,
            how: f.provenance === 'inferred' ? via(f) : null, through: f.through === null ? null : otherName(f.through), when: when(f), ...saysOfItself(parse(f) ?? {}, f.provenance, true), test: !f.out && inTests(f) ? true : undefined })),
      })),
      gaps,
    }, null, 2));
    return 0;
  }

  c.out(`${target.kind} ${target.name}${where(target)}`);
  if (target.attrs !== null && !only)
    for (const [k, v] of Object.entries(attrs(target)))
      if (!k.endsWith('_words')) c.out(`  ${k.replace(/_/g, ' ')}: ${Array.isArray(v) ? v.map(ask.text).join(', ') : ask.text(v)}`);
  for (const g of groups) {
    c.out('');
    c.out(`${label(g.out, g.rel)} (${new Set(g.list.map(f => [otherName(f.other), f.file, f.line].join('\u0000'))).size}):`);
    const byOther = new Map<string, Fact[]>();
    for (const f of g.list) (byOther.get(f.other) ?? byOther.set(f.other, []).get(f.other)!).push(f);
    const ordered = [...byOther.entries()].sort((x, y) => ordinal(otherName(x[0]), otherName(y[0])));
    const printed = new Set<string>();
    for (const [other, all] of ordered.slice(0, limit)) {
      // Registered in several places under different conditions: one line for each condition.
      const conditions = new Map<string | null, Fact[]>();
      for (const f of all) (conditions.get(when(f)) ?? conditions.set(when(f), []).get(when(f))!).push(f);
      const firstFile = (x: Fact[]) => x.map(f => f.file ?? '').sort(ordinal)[0];
      const firstLine = (x: Fact[]) => x.map(f => f.line).filter((n): n is number => n !== null).sort((p, q) => p - q)[0] ?? null;
      for (const x of [...conditions.values()].sort((p, q) => ordinal(firstFile(p), firstFile(q)) || byLine(firstLine(p), firstLine(q)))) {
        const byFile = new Map<string, Fact[]>();
        for (const f of x) if (f.file !== null) (byFile.get(f.file) ?? byFile.set(f.file, []).get(f.file)!).push(f);
        const sites = [...byFile.entries()].sort((p, q) => ordinal(p[0], q[0])).map(([file, fs]) => `${file}:${[...new Set(fs.map(f => f.line))].sort(byLine).slice(0, 12).map(n => n ?? '').join(',')}`);
        const how = x.filter(f => f.provenance === 'inferred').map(via).find(v => v !== null);
        const rule = x.map(f => parse(f)?.rule).find(v => typeof v === 'string') as string | undefined;
        let note = x.some(f => f.provenance === 'inferred') ? ` [worked out${rule ? ` (${rule})` : ''}${how ? `: ${how}` : ''}]` : '';
        if (x.some(f => parse(f)?.possible === true)) note += ' [possible: which code runs is not known]';
        if (x.every(f => parse(f)?.cond === true)) note += ' [under a condition]';
        const dead = x.map(f => parse(f)?.unreachable).find(v => typeof v === 'string') as string | undefined;
        if (dead !== undefined) note += ` [does not run, by the reader's analysis: ${dead}]`;
        if (!g.out && x.some(inTests)) note += ' [test]';
        const conditional = x.find(f => f.attrs !== null && f.attrs.includes('"when"'));
        if (conditional && parse(conditional) && 'when' in parse(conditional)!) note += ` [${ask.text(parse(conditional)!.when)}]`;
        // The member of the class that answers it. The member that maps a route to another member of the class is not
        // named: the one that answers is.
        const handlerOf = (f: Fact) => { const h = parse(f)?.handler; return typeof h === 'string' ? h : null; };
        if (g.rel === 'member_door')
          note += ` [by ${[...new Set(x.filter(f => handlerOf(f) === null || handlerOf(f) === f.through || x.every(o => o.through !== handlerOf(f))).map(f => names.brief('method', otherName(f.through!))))].join(', ')}]`;
        // Code that holds the interface calls the interface's member: those callers reach this one too.
        else if (x.every(f => f.through !== null)) note += ` [through ${otherName(x[0].through!)}]`;
        const more = saidDotnet(g.rel, x, parse, others.get(other));
        const line = `  ${otherName(other)}${sites.length > 0 ? `  (${sites.slice(0, 6).join('; ')}${sites.length > 6 ? '; …' : ''})` : ''}${more.said}${note}`;
        // One folder read as two projects gives the same line twice: it is one thing.
        if (printed.has(line)) continue;
        printed.add(line);
        c.out(line);
        for (const b of more.below) c.out(`      ${b}`);
      }
    }
    if (ordered.length > limit) c.out(`  … ${ordered.length - limit} more (raise --limit)`);
  }
  if (gaps.length > 0) {
    c.out('');
    c.out(`gaps, where this may be incomplete (${gaps.length}):`);
    const seen = new Set<string>();
    for (const x of gaps.filter(x => { const k = [x.reason, x.file, x.line].join('\u0000'); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, limit))
      c.out(`  ${x.reason}${x.file !== null ? `  (${x.file}:${x.line ?? ''})` : ''}`);
  }
  if (!only) { c.out(''); c.out(NotAllShort); }
  // A long reply when one fact was wanted: how to ask for the one part.
  if (!only && groups.length > 6 && groups.reduce((n, g) => n + new Set(g.list.map(f => f.other)).size, 0) > 60) {
    c.out('');
    c.out(`(for one part of this: contexus show ${names.short(target.name)} --only "${label(groups[groups.length - 1].out, groups[groups.length - 1].rel)}")`);
  }
  return 0;
}

/** What a fact of .NET code says beyond the two names: the lifetime of a registration, the value a file gives a
 * setting, the type of a member, the columns a migration adds, the address of a service. */
function saidDotnet(rel: string, facts: Fact[], parse: (f: Fact) => Record<string, unknown> | null, other: Row | undefined): { said: string; below: string[] } {
  const said: string[] = [];
  const below: string[] = [];
  for (const f of facts) {
    const a = parse(f);
    if (a === null) continue;
    const text = (k: string): string | null => (k in a ? (Array.isArray(a[k]) ? (a[k] as unknown[]).map(ask.text).join(', ') : ask.text(a[k])) : null);
    switch (rel) {
      case 'registered_as': if (text('lifetime')) said.push(text('lifetime')!); break;
      case 'handles_exception': said.push(`${text('via') ?? ''}${text('status') !== null ? `, answers ${text('status')}` : ''}`); break;
      case 'catches': said.push(`around lines ${text('try_lines') ?? ''}${text('throws_again') === 'True' ? ', throws again' : ''}`); break;
      case 'sets': if (text('value') !== null) said.push(`${f.file !== null && facts.length > 1 ? f.file.slice(f.file.lastIndexOf('/') + 1) + ':' + (f.line ?? '') + ' ' : ''}= ${text('value')}`); break;
      case 'inherits': case 'implements': if (text('type_arguments')) said.push(`with ${text('type_arguments')}`); break;
      case 'serves_http': case 'member_door': {
        // Under a class: only when the method answering is not the member it is mapped in.
        const handler = text('handler');
        if (handler !== null && handler.includes('/') && (rel === 'serves_http' || facts.every(o => o.through !== handler))) said.push(`answered by ${names.brief('method', names.bare(handler.slice(handler.indexOf('/') + 1)))}`);
        // The address as the code writes it: the names and constraints of its variable parts.
        const written = text('text');
        if (written !== null && /\{\w/.test(written)) said.push(`written ${written}`);
        const version = text('api_version');
        if (version !== null) said.push(`API version${version.includes(',') ? 's' : ''} ${version}`);
        break;
      }
      case 'calls_http': case 'calls_grpc': case 'calls_wcf': case 'serves_wcf': { const address = text('text') ?? text('host'); if (address !== null) said.push(address); break; }
      case 'maps_to': if (text('property') !== null) said.push(`${text('context') ?? ''}.${text('property')}`); break;
      case 'migrates':
        if (text('change') !== null) said.push(text('change')!);
        if (Array.isArray(a.detail)) below.push(...(a.detail as unknown[]).map(ask.text));
        break;
    }
  }
  if (rel === 'has_member' && other && ['property', 'field', 'event'].includes(other.kind) && other.attrs !== null && 'type' in attrs(other)) said.push(ask.text(attrs(other).type));
  const all = [...new Set(said)];
  return { said: all.length > 0 ? `  [${all.join('; ')}]` : '', below: [...new Set(below)] };
}

/** What a fact says of itself, in the fields every JSON reply uses: the rule, one of several, under a condition, not run. */
function saysOfItself(a: Record<string, unknown>, provenance: string, nulls = false): Record<string, unknown> {
  const none = nulls ? null : undefined;
  return { rule: typeof a.rule === 'string' ? a.rule : none, how: provenance === 'inferred' && typeof a.via === 'string' ? a.via : none, possible: a.possible === true ? true : none,
    only_if: a.cond === true ? true : none, does_not_run: typeof a.unreachable === 'string' ? a.unreachable : none };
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

// The one way of walking (walk.ts), over the store of this answer: callers and flow take their steps from it, as slice
// and impact do, so a call that does not run, a constructor or one of several implementations is treated alike.
const walkers = new WeakMap<Ctx, { walker: Walker; row: (e: E) => EdgeRow }>();
function walkOf(c: Ctx): { walker: Walker; row: (e: E) => EdgeRow } {
  let w = walkers.get(c);
  if (w) return w;
  const from = new Map<string, E[]>(), to = new Map<string, E[]>(), nodes = new Map<string, N | null>();
  const read = (where: string, id: string): E[] => (c.db.prepare(`SELECT id, src, rel, dst, evidence_file AS file, evidence_line AS line, attrs, provenance FROM edges WHERE ${where} = ?`).all(id) as unknown as (Omit<E, 'attrs'> & { attrs: string | null })[])
    .map(r => ({ ...r, attrs: attrs(r) }));
  const pick = (all: E[], rels: readonly string[]) => all.filter(e => rels.includes(e.rel));
  w = {
    walker: new Walker({
      from: (id, rels) => pick(from.get(id) ?? from.set(id, read('src', id)).get(id)!, rels),
      to: (id, rels) => pick(to.get(id) ?? to.set(id, read('dst', id)).get(id)!, rels),
      node: id => {
        if (!nodes.has(id)) { const r = c.row(id); nodes.set(id, r ? { id: r.id, kind: r.kind, name: r.name, file: r.file, line_start: r.line_start, attrs: attrs(r) } : null); }
        return nodes.get(id)!;
      },
      inTests: id => { const r = c.row(id); return r ? isTest(r) : false; },
    }),
    row: e => ({ src: e.src, rel: e.rel, dst: e.dst, evidence_file: e.file, evidence_line: e.line, attrs: JSON.stringify(e.attrs), provenance: e.provenance }),
  };
  walkers.set(c, w);
  return w;
}

/** What a fact says about itself beyond the call: worked out and by which rule, one of several, under a condition, not run. */
function marksOf(e: EdgeRow, possible = false): string[] {
  const a = attrs(e);
  return [
    e.provenance === 'inferred' ? `worked out${typeof a.rule === 'string' ? ` (${a.rule})` : ''}${typeof a.via === 'string' ? `: ${a.via}` : ''}` : null,
    possible || a.possible === true ? 'possible: which code runs for this call is not known' : null,
    a.cond === true ? 'under a condition' : null,
    typeof a.unreachable === 'string' ? `does not run, by the reader's analysis: ${a.unreachable}` : null,
  ].filter((x): x is string => x !== null);
}

/** The calls of a piece of code, one step back, as the walk gives them: with the calls that do not run, each saying so itself. */
function callsOf(c: Ctx, target: Row): { e: EdgeRow; possible: boolean }[] {
  const { walker, row } = walkOf(c);
  const out: { e: EdgeRow; possible: boolean }[] = [];
  const back = walker.up(target.id);
  for (const w of back.ways) {
    if (w.for === undefined) { out.push({ e: row(w.by), possible: w.possible === true }); continue; }
    const above = walker.up(w.node, { for: target.id });
    for (const x of above.ways) if (x.for === undefined) out.push({ e: row(x.by), possible: x.possible === true || w.possible === true });
    for (const e of above.notRun) out.push({ e: row(e), possible: false });
  }
  for (const e of back.notRun) out.push({ e: row(e), possible: false });
  // A class is used where it is created; a view where it is shown.
  if (!['method', 'constructor', 'property'].includes(target.kind))
    for (const e of c.edges("dst = ? AND rel = 'creates'", target.id)) out.push({ e, possible: false });
  const seen = new Set<string>();
  return out.filter(x => { const k = `${x.e.src}\n${x.e.rel}\n${x.e.evidence_file}\n${x.e.evidence_line}`; if (x.e.src === target.id || seen.has(k)) return false; seen.add(k); return true; });
}

const CallersPage = 25;

function callers(c: Ctx, target: Row, up: boolean, limit: number | null = null, page = 1, steps = false): number {
  // A route is called over HTTP: by the pages and code that send the request.
  const bySite = (a: EdgeRow, b: EdgeRow) => ordinal(a.evidence_file ?? '', b.evidence_file ?? '') || (a.evidence_line ?? 0) - (b.evidence_line ?? 0);
  const found = target.kind === 'http_route' ? c.edges("dst = ? AND rel = 'calls_http'", target.id).filter(e => e.src !== target.id).map(e => ({ e, possible: false })) : callsOf(c, target);
  const possible = new Set(found.filter(x => x.possible).map(x => x.e));
  const calls = found.map(x => x.e).sort(bySite);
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
      callers: onPage(app).map(e => ({ caller: c.name(e.src), id: e.src, how: e.rel, project: projectOf(e.src), file: e.evidence_file, line: e.evidence_line,
        worked_out: e.provenance === 'inferred' ? (attrs(e).via as string | undefined) ?? 'yes' : undefined, rule: attrs(e).rule as string | undefined, possible: possible.has(e) || attrs(e).possible === true ? true : undefined,
        only_if: attrs(e).cond === true ? true : undefined, does_not_run: attrs(e).unreachable as string | undefined })),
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
    const maybe = ask.blind(c);
    if (maybe !== null) c.out(maybe);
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
          const how = [...new Set([...es.map(e => e.rel).filter(r => r !== 'calls' && r !== 'calls_http').map(r => (r === 'references' ? 'hands it on' : r === 'renders' ? 'shows it' : 'creates it')),
            ...es.flatMap(e => marksOf(e, possible.has(e)))])];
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
    const here = c.row(id);
    const ups = (here ? callsOf(c, here).map(x => x.e) : []).filter(e => { const r = c.row(e.src); return r && !isTest(r) && typeof attrs(e).unreachable !== 'string'; });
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

export interface Step { id: string; depth: number; marks?: string[] }

function flow(c: Ctx, start: Row, steps: boolean): number {
  let starts: { id: string; title: string; unfollowed?: string }[];
  if (start.kind === 'http_route') {
    const served = c.edges("dst = ? AND rel = 'serves_http'", start.id);
    if (served.length === 0) {
      const callers = c.edges("dst = ? AND rel = 'calls_http'", start.id);
      c.out(`Nothing in this repository serves ${start.name}.${callers.length > 0 ? ` It is called by ${more([...new Set(callers.map(e => c.name(e.src)))], 6)}: the service that answers it is elsewhere (contexus link).` : ''}`);
      return 0;
    }
    // A handler the reader could not follow (written as a value it cannot resolve) is said to be so: the code that
    // registers the route is not its handler, and what that code calls is not what the route does.
    starts = served.map(e => typeof attrs(e).handler_text === 'string'
      ? { id: e.src, unfollowed: attrs(e).handler_text as string, title: `${(attrs(e).text as string) ?? start.name} → registered in ${c.name(e.src)} (${e.evidence_file}:${e.evidence_line})${attrs(e).via ? ` [${attrs(e).via}]` : ''}${Array.isArray(attrs(e).middleware) ? ` after ${(attrs(e).middleware as string[]).join(', ')}` : ''}` }
      : { id: e.src, title: `${(attrs(e).text as string) ?? start.name} → handled by ${c.name(e.src)} (${e.evidence_file}:${e.evidence_line})${attrs(e).via ? ` [${attrs(e).via}]` : ''}${Array.isArray(attrs(e).middleware) ? ` after ${(attrs(e).middleware as string[]).join(', ')}` : ''}` });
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
      report.push({ start: c.name(id), title, functions: steps ? path.map(p => ({ name: c.name(p.id), id: p.id, depth: p.depth, at: at(c, p.id), marks: p.marks })) : called,
        http_calls: then.map(t => ({ call: attrs(t.call).text, via: attrs(t.call).via, from: c.name(t.call.src), file: t.call.evidence_file, line: t.call.evidence_line,
          handled_here_by: t.handlers.map(h => c.name(h.src)) })), settings, packages: Object.fromEntries([...external.entries()].map(([k, v]) => [k, [...v].sort(ordinal)])), shows });
    } else {
      c.out(`${indent}${title}`);
      if (!steps) c.out(`${indent}  ${called.length === 0 ? 'calls nothing else in this repository' : `calls ${[...new Set(called)].join(', ')}`}`);
      else {
        c.out(`${indent}  every function on the path:`);
        for (const p of path) c.out(`${indent}  ${'  '.repeat(p.depth)}${c.name(p.id)} (${at(c, p.id)})${p.marks ? ` [${p.marks.join('; ')}]` : ''}`);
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
    if (s.unfollowed !== undefined) {
      if (c.json) report.push({ start: c.name(s.id), title: s.title, handler_not_followed: s.unfollowed, functions: [], http_calls: [], settings: [], packages: {}, shows: [] });
      else { c.out(s.title); c.out(`  its handler is written as ${s.unfollowed}, which the reader could not follow: what the route does is not known here. Read the code at that line.`); }
      return;
    }
    done.add(s.id);
    section(s.id, s.title, '', 3);
  });
  if (c.json) { c.out(JSON.stringify({ asked: start.name, flows: report }, null, 2)); return 0; }
  c.out('');
  c.out(`Followed ${plural(followed, 'function')}. Calls made through values the reader could not resolve (callbacks, untyped objects) are not on this path; --steps lists every function that is.`);
  return 0;
}

export function walkCalls(c: Ctx, start: string): Step[] {
  const { walker, row } = walkOf(c);
  const out: Step[] = [];
  const seen = new Set<string>(), done = new Set<string>();
  const visit = (id: string, depth: number, at: At, marks: string[]) => {
    // A piece of code is walked once for each thing known of the object it is reached with, and listed once.
    const k = `${id}\n${at.self ?? ''}\n${at.exact ? 1 : 0}\n${at.call?.id ?? ''}\n${at.body ?? ''}`;
    if (done.has(k) || out.length > 400 || done.size > 1200) return;
    done.add(k);
    const own = at.body !== 'none';
    if (own && !seen.has(id)) { seen.add(id); out.push({ id, depth, marks: marks.length > 0 ? marks : undefined }); }
    if (depth > 14) return;
    const line = (w: Way) => (w.line !== undefined ? w.line : w.by.line) ?? 0;
    // A call the reader's analysis says does not run is not followed.
    for (const w of walker.down(id, at).ways.sort((a, b) => line(a) - line(b))) {
      const r = c.row(w.node);
      if (!r || !CodeKinds.has(r.kind) || r.kind === 'module' || r.kind === 'class' || !Callable.has(r.kind) && r.kind !== 'property' && r.kind !== 'static_block') continue;
      visit(r.id, own ? depth + 1 : depth, { self: w.self, exact: w.exact, call: w.call, from: id, body: w.body, types: w.types }, [...marksOf(row(w.by), w.possible === true || at.body === 'possible'), ...(w.conditional && w.by.attrs.cond !== true ? ['under a condition'] : [])]);
    }
  };
  visit(start, 0, {}, []);
  return out;
}

function at(c: Ctx, id: string): string {
  const r = c.row(id);
  return r?.file ? `${r.file}:${r.line_start}` : '';
}

const DotnetCodeKinds = new Set(['method', 'constructor', 'property', 'field', 'event', 'class', 'record', 'struct', 'interface', 'enum', 'view']);

function code(c: Ctx, target: Row, limit: number, range: string | null, about: string | null): number {
  // .NET code is printed as the .NET tool prints it: the short name, the words asked for as they were looked for,
  // and only what is between double quotes looked at for secrets.
  const net = c.dotnet(target);
  if (!target.file || target.line_start === null || !(net ? DotnetCodeKinds : CodeKinds).has(target.kind)) { c.err(`contexus: ${target.kind} ${target.name} has no code of its own to print (try: contexus show)`); return 1; }
  const file = resolve(c.root, target.file);
  const then = c.commit ? history.blob(c.root, c.commit, target.file) : null;
  if (c.commit ? then === null : !file.startsWith(resolve(c.root) + sep) || !existsSync(file)) { c.err(c.commit ? `contexus: ${target.file} is not in commit ${c.commit.slice(0, 10)} as git has it here` : `contexus: ${target.file} is not in this folder any more: run \`contexus index\` again`); return 1; }
  const all = (then ? then.toString('utf8') : readFileSync(file, 'utf8')).replace(/\r\n/g, '\n').split('\n');
  if (net) {
    // As the .NET tool reads a file: the mark at its start is not text, and the end of the last line is not one more line.
    if (all[0].startsWith('\uFEFF')) all[0] = all[0].slice(1);
    if (all.length > 1 && all[all.length - 1] === '') all.pop();
  }
  const end = net && target.kind === 'view' ? all.length : target.line_end ?? target.line_start;
  let from = Math.min(target.line_start, all.length), to = Math.min(Math.max(end, target.line_start), all.length);
  if (range) {
    const m = /^(\d+)-(\d+)$/.exec(range);
    if (!m) { c.err('contexus: --lines takes the first and the last line, as in --lines 30-60'); return 1; }
    from = Math.max(from, Number(m[1])); to = Math.min(to, Number(m[2]));
    if (from > to) { c.err(`contexus: ${target.name} is at lines ${target.line_start}-${net ? end : target.line_end} of ${target.file}; --lines ${range} is outside it`); return 1; }
  }
  let picked = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const words = about ? search.split(about).map(search.stem) : null;
  const name = net ? names.brief(target.kind, target.name) : target.name;
  const asked = net && words ? [...new Set(words)].join(' ') : about;
  if (words && words.length > 0) {
    const hits = picked.filter(n => search.split(all[n - 1]).map(search.stem).some(w => words.includes(w)));
    if (hits.length === 0) { c.out(`${target.kind} ${name} (${target.file}:${from}-${to}): no line has "${asked}".`); return 0; }
    picked = [...new Set(hits.flatMap(n => [n - 1, n, n + 1]))].filter(n => n >= from && n <= to).sort((a, b) => a - b);
  }
  const lines = picked.slice(0, limit).map(n => ({ n, text: redact.shownOf(all, n, net ? 'x.cs' : 'x.ts') }));
  const more = picked.length > lines.length ? `${picked.length - lines.length} more lines (raise --limit, ${net ? 'ask for one member of it, or for part of it' : 'or ask for part of it'} with --lines from-to or --about words)` : null;
  const last = lines.length > 0 ? lines[lines.length - 1].n : from;
  if (c.json) {
    c.out(JSON.stringify({ id: target.id, name: target.name, file: target.file, ...(net || c.commit ? { at_commit: c.commit } : {}), from, to: last, code: lines.map(l => l.text).join('\n'), more }, null, 2));
    return 0;
  }
  c.out(`${target.kind} ${name} (${target.file}:${from}-${last}), ${c.commit ? `as it was at commit ${c.commit.slice(0, 10)}` : 'as the file is now'}${about ? `, the lines with "${asked}"` : ''}:`);
  lines.forEach((l, i) => {
    if (i > 0 && l.n > lines[i - 1].n + 1) c.out('  ...');
    c.out(`${String(l.n).padStart(5)}  ${l.text}`);
  });
  if (more) c.out(`… ${more}`);
  return 0;
}

/** The facts kept of a commit, as the tables a question is asked of. */
function atCommit(folder: string, ref: string): { db: Database; commit: string } {
  const commit = history.commitOf(folder, ref);
  if (commit === null) throw new Error(`git knows no commit named "${ref}" here`);
  const w = versions.open(folder);
  let rev: string;
  try { rev = history.ofCommit(folder, w, commit, true).row.id; } finally { w.close(); }
  const db = versions.openForReading(folder);
  if (!db) throw new Error(`${versions.pathOf(folder)} is not there`);
  try { versions.views(db, rev, commit); } catch (e) { db.close(); throw e; }
  return { db, commit };
}

/** The lines of a member, masked: from git when the facts are a commit's, else from the folder. Null when it has none there. */
function body(c: Ctx, target: Row): string[] | null {
  if (!target.file || target.line_start === null) return null;
  let text: string;
  if (c.commit) { const b = history.blob(c.root, c.commit, target.file); if (b === null) return null; text = b.toString('utf8'); }
  else { const file = resolve(c.root, target.file); if (!file.startsWith(resolve(c.root) + sep) || !existsSync(file)) return null; text = readFileSync(file, 'utf8'); }
  const all = text.replace(/\r\n/g, '\n').split('\n');
  const net = c.dotnet(target);
  const first = target.line_start, last = Math.min(all.length, Math.max(target.line_end ?? target.line_start, target.line_start));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => redact.shownOf(all, first + i, net ? 'x.cs' : 'x.ts'));
}

/** One member between a commit and another, or the files as they are: the lines that went and the lines that came. */
function codeVs(c: Ctx, target: Row, term: string, kind: string | null, vs: string): number {
  const commit = c.commit!;
  const before = body(c, target);
  if (before === null) { c.err(`contexus: ${target.kind} ${target.name} has no code of its own to print at commit ${commit.slice(0, 10)}`); return 1; }
  let db: Database, other: string | null = null;
  if (vs === 'now' || vs === 'working') {
    const path = join(c.root, '.ctx', 'store.db');
    if (!existsSync(path)) { c.err(`contexus: ${path} is not there: run \`contexus index\` in this repository first`); return 1; }
    db = openReadOnly(path);
  } else {
    try { ({ db, commit: other } = atCommit(c.root, vs)); } catch (e) { c.err(`contexus: ${(e as Error).message}`); return 1; }
  }
  try {
    const d = new Ctx(db, () => {}, () => {}, false, c.root);
    d.commit = other;
    let there: Row | null = d.row(target.id) ?? null;
    if (!there) { const r = one(d, term, kind, 'code'); there = typeof r === 'number' ? null : r; }
    const after = there ? body(d, there) : null;
    const then = `commit ${commit.slice(0, 10)}`, later = other ? `commit ${other.slice(0, 10)}` : 'the files as they are now';
    const name = (c.dotnet(target) ? names.brief(target.kind, target.name) + (target.kind === 'method' || target.kind === 'constructor' ? names.taking(target.id) : '') : target.name);
    if (after === null || there === null) {
      if (c.json) { c.out(JSON.stringify({ id: target.id, name: target.name, from: commit, to: other, gone: true, before: before.join('\n') }, null, 2)); return 0; }
      c.out(`${target.kind} ${name} (${target.file}) is in ${then} and not in ${later}. As it was:`);
      for (const l of before) c.out(`- ${l}`);
      return 0;
    }
    // The longest run of lines both sides share, and around it what went (-) and what came (+).
    const n = before.length, m = after.length;
    const common = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      common[i][j] = before[i].trim() === after[j].trim() ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    const lines: { sign: string; text: string }[] = [];
    for (let i = 0, j = 0; i < n || j < m;) {
      if (i < n && j < m && before[i].trim() === after[j].trim()) { lines.push({ sign: ' ', text: after[j] }); i++; j++; }
      else if (i < n && (j === m || common[i + 1][j] >= common[i][j + 1])) lines.push({ sign: '-', text: before[i++] });
      else lines.push({ sign: '+', text: after[j++] });
    }
    const gone = lines.filter(l => l.sign === '-').length, came = lines.filter(l => l.sign === '+').length;
    if (c.json) {
      c.out(JSON.stringify({ id: target.id, name: target.name, file: there.file, from: commit, to: other, removed: gone, added: came, changes: lines.filter(l => l.sign !== ' ').map(l => `${l.sign} ${l.text}`).join('\n') }, null, 2));
      return 0;
    }
    if (gone + came === 0) { c.out(`${target.kind} ${name} (${there.file}) reads the same in ${then} and in ${later} (${n} lines).`); return 0; }
    c.out(`${target.kind} ${name} (${there.file}${there.file !== target.file ? `, was ${target.file}` : ''}), from ${then} to ${later}: ${plural(gone, 'line', 'lines')} went (-), ${plural(came, 'line', 'lines')} came (+).`);
    // Lines that did not change are shown only next to ones that did.
    const keep = lines.map(() => false);
    lines.forEach((l, i) => { if (l.sign !== ' ') for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 2); k++) keep[k] = true; });
    lines.forEach((l, i) => { if (keep[i]) c.out(`${l.sign} ${l.text}`); else if (i === 0 || keep[i - 1]) c.out('  …'); });
    return 0;
  } finally { db.close(); }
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
