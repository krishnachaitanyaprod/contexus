import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx, Row } from './query.js';
import { ordinal, plural } from './facts.js';
import * as routes from './routes.js';
import { brief, short, noArgs, open, taking } from './names.js';
import { Walker as Steps, type At, type E, type N, type Way } from './walk.js';

// "Who calls this?" (callers) and "what happens when this runs?" (flow) for .NET code, where the facts say more than
// a call: an interface member and the class the registrations choose for it, messages and who handles them, tables,
// exceptions and where they are caught. The store is read into memory as a graph and walked.

export interface Link { id: string; src: string; rel: string; dst: string; file: string | null; line: number | null; attrs: string | null; provenance: string }

const parsed = new WeakMap<Link, Record<string, unknown> | null>();

function attrsOf(l: Link): Record<string, unknown> | null {
  let a = parsed.get(l);
  if (a !== undefined) return a;
  a = null;
  if (l.attrs !== null) try { const v = JSON.parse(l.attrs) as unknown; if (v !== null && typeof v === 'object' && !Array.isArray(v)) a = v as Record<string, unknown>; } catch { /* no attributes */ }
  parsed.set(l, a);
  return a;
}

/** A value of the attributes as text: true is "True", a list is its JSON. */
export function text(v: unknown): string {
  return typeof v === 'string' ? v : v === true ? 'True' : v === false ? 'False' : v === null ? '' : typeof v === 'number' ? String(v) : JSON.stringify(v);
}

export function attr(l: Link, key: string): string | null {
  const a = attrsOf(l);
  return a !== null && key in a ? text(a[key]) : null;
}

/** "12-40" as two numbers. */
function lines(s: string | null): [number, number] | null {
  const parts = s?.split('-');
  return parts && parts.length === 2 && parts.every(p => /^\s*[+-]?\d+\s*$/.test(p)) ? [Number(parts[0]), Number(parts[1])] : null;
}

function distinct<T>(xs: Iterable<T>): T[] { return [...new Set(xs)]; }

function distinctBy<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return xs.filter(x => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Groups in the order their first member came. */
function groupBy<T>(xs: T[], key: (x: T) => string): { key: string; items: T[] }[] {
  const map = new Map<string, T[]>();
  for (const x of xs) { const k = key(x); const g = map.get(k); if (g) g.push(x); else map.set(k, [x]); }
  return [...map.entries()].map(([k, items]) => ({ key: k, items }));
}

/** Numbers in order, one with no number first. */
const byNumber = (a: number | null, b: number | null) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a - b);
const key = (...parts: (string | number | null | undefined)[]) => parts.map(p => (p === null || p === undefined ? '\u0002' : String(p))).join('\u0000');
const dirOf = (file: string) => { const f = file.replace(/\\/g, '/'); const at = f.lastIndexOf('/'); return at < 0 ? '' : f.slice(0, at); };
const fileOf = (file: string) => { const f = file.replace(/\\/g, '/'); return f.slice(f.lastIndexOf('/') + 1); };
const where = (r: Row) => (r.file === null ? '' : ` (${r.file}${r.line_start !== null ? ':' + r.line_start : ''})`);
/** file:line,line for each file, in the order the files came. */
const places = (xs: { file: string | null; line: number | null }[]) =>
  groupBy(xs, x => key(x.file)).map(f => `${f.items[0].file ?? ''}:${distinct(f.items.map(x => x.line)).sort(byNumber).map(n => n ?? '').join(',')}`).join(', ');
/** Nothing in it is written as null: a field with nothing in it is left out. */
const lean = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => (v === null ? undefined : v), 2);

const Doors = ['serves_http', 'consumes', 'serves_grpc', 'serves_wcf', 'handles_event'];
const TypeKinds = ['class', 'record', 'struct', 'interface', 'enum'];

/** The store read into memory as a graph, without the facts no walk needs (field reads, type uses). */
export class Net {
  readonly nodes = new Map<string, Row>();
  readonly out = new Map<string, Link[]>();
  readonly in = new Map<string, Link[]>();
  /** Method that a route's lambda hands the request to -> the facts that say which route. */
  readonly handles = new Map<string, Link[]>();
  readonly tests = new Set<string>();
  private readonly projects = new Map<string, string>();
  private readonly dirs: { dir: string; id: string }[] = [];
  /** Methods that share their name with another method of the same type: named with what they take. */
  private readonly overloads = new Set<string>();
  private sharedNames: Set<string> | null = null;
  /** The one way of walking (walk.ts): callers and flow take their steps from it, as slice and impact do. */
  readonly steps: Steps;
  private readonly facts = new Map<string, Link>();
  private readonly asE = new WeakMap<Link, E>();
  private readonly asN = new Map<string, N | null>();

  /** A stored fact as the walk reads it. */
  e(l: Link): E {
    let e = this.asE.get(l);
    if (!e) { e = { id: l.id, src: l.src, rel: l.rel, dst: l.dst, attrs: attrsOf(l) ?? {}, provenance: l.provenance, file: l.file, line: l.line }; this.asE.set(l, e); }
    return e;
  }
  /** A step of the walk as a fact: the stored one, or the one the walk worked out. */
  link(e: E): Link {
    const had = this.facts.get(e.id);
    if (had) return had;
    const l: Link = { id: e.id, src: e.src, rel: e.rel, dst: e.dst, file: e.file, line: e.line, attrs: JSON.stringify(e.attrs), provenance: e.provenance };
    this.asE.set(l, e);
    return l;
  }

  constructor(c: Ctx) {
    for (const r of c.rows("kind <> 'external' OR id IN (SELECT dst FROM edges WHERE rel IN ('implements', 'overrides', 'consumes', 'publishes'))")) this.nodes.set(r.id, r);
    const links = c.db.prepare("SELECT id, src, rel, dst, evidence_file AS file, evidence_line AS line, attrs, provenance FROM edges WHERE rel NOT IN ('uses', 'uses_type', 'annotated_with', 'references_package') OR (rel = 'uses' AND dst IN (SELECT id FROM entities WHERE kind = 'property'))").all() as unknown as Link[];
    const add = (m: Map<string, Link[]>, k: string, l: Link) => { const g = m.get(k); if (g) g.push(l); else m.set(k, [l]); };
    for (const l of links) {
      this.facts.set(l.id, l);
      add(this.out, l.src, l);
      add(this.in, l.dst, l);
      if (l.rel === 'serves_http' && attr(l, 'handler') !== null) add(this.handles, attr(l, 'handler')!, l);
    }
    const sameName = new Map<string, string[]>();
    for (const n of this.nodes.values())
      if ((n.kind === 'method' || n.kind === 'constructor') && open(n.id) > 0) { const k = n.id.slice(0, open(n.id)); const g = sameName.get(k); if (g) g.push(n.id); else sameName.set(k, [n.id]); }
    for (const g of sameName.values()) if (g.length > 1) for (const id of g) this.overloads.add(id);
    for (const p of this.nodes.values()) {
      if (p.kind !== 'project') continue;
      if (p.file !== null) this.dirs.push({ dir: dirOf(p.file), id: p.id });
      if (p.attrs !== null && p.attrs.includes('"tests":true')) this.tests.add(p.id);
      const stack = this.from(p.id, 'declares').map(l => l.dst);
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (this.projects.has(id)) continue;
        this.projects.set(id, p.id);
        for (const m of this.from(id, 'has_member')) stack.push(m.dst);
      }
    }
    this.dirs.sort((a, b) => b.dir.length - a.dir.length);
    this.steps = new Steps({
      from: (id, rels) => (this.out.get(id) ?? []).filter(l => rels.includes(l.rel)).map(l => this.e(l)),
      to: (id, rels) => (this.in.get(id) ?? []).filter(l => rels.includes(l.rel)).map(l => this.e(l)),
      node: id => {
        let n = this.asN.get(id);
        if (n === undefined) {
          const r = this.nodes.get(id);
          let a: Record<string, unknown> = {};
          if (r && r.attrs !== null) try { a = JSON.parse(r.attrs) as Record<string, unknown>; } catch { /* no attributes */ }
          n = r ? { id: r.id, kind: r.kind, name: r.name, file: r.file, line_start: r.line_start, attrs: a } : null;
          this.asN.set(id, n);
        }
        return n;
      },
      inTests: id => this.inTests(id),
    });
  }

  from(id: string, ...rels: string[]): Link[] { return (this.out.get(id) ?? []).filter(l => rels.includes(l.rel)); }
  to(id: string, ...rels: string[]): Link[] { return (this.in.get(id) ?? []).filter(l => rels.includes(l.rel)); }

  /** The project a thing belongs to. A view or a settings file belongs to the project whose folder it is in. */
  projectId(id: string): string | null {
    const p = this.projects.get(id);
    if (p !== undefined) return p;
    const file = this.nodes.get(id)?.file;
    if (!file) return null;
    const f = file.toLowerCase();
    return this.dirs.find(d => d.dir.length === 0 || f.startsWith(d.dir.toLowerCase() + '/'))?.id ?? null;
  }

  project(id: string): string { const p = this.projectId(id); return p !== null ? this.nodes.get(p)!.name : '(no project)'; }

  /** Whether two things are in projects that one solution holds: a repository with several applications keeps each
   * one's calls with its own services. */
  together(a: string, b: string): boolean {
    const pa = this.projectId(a), pb = this.projectId(b);
    if (pa === null || pb === null) return false;
    if (pa === pb) return true;
    const mine = new Set(this.to(pa, 'contains_project').map(l => l.src));
    return this.to(pb, 'contains_project').some(l => mine.has(l.src));
  }

  inTests(id: string): boolean { const p = this.projectId(id); return p !== null && this.tests.has(p); }

  /** Whether something else prints with the same name: two projects with a class of one name, not one file compiled
   * into several projects (that is one thing to every question). */
  shared(id: string): boolean {
    if (this.sharedNames === null) {
      const kinds = ['method', 'constructor', 'property', 'class', 'record', 'struct', 'interface'];
      this.sharedNames = new Set(groupBy([...this.nodes.values()].filter(n => kinds.includes(n.kind)), n => this.name(n.id))
        .filter(g => new Set(g.items.map(n => key(n.file, n.line_start))).size > 1).flatMap(g => g.items.map(n => n.id)));
    }
    return this.sharedNames.has(id);
  }

  /** The name as the answers say it. Code read by another reader keeps the name it has in the store. */
  name(id: string): string {
    const n = this.nodes.get(id);
    if (!n) return outside(id);
    return (id.startsWith('dotnet:') ? brief(n.kind, n.name) : n.name) + (this.overloads.has(id) ? taking(id) : '');
  }

  at(id: string): string { const n = this.nodes.get(id); return n && n.file !== null ? `${n.file}:${n.line_start ?? ''}` : ''; }

  /** What a way into the code answers to: the routes it serves, the messages it handles. */
  serves(id: string): string[] {
    return distinct(this.from(id, ...Doors).map(l => (l.rel === 'consumes' ? 'message ' : l.rel === 'handles_event' ? 'the event ' : '') + this.name(l.dst))).sort(ordinal);
  }

  /** Everything that calls a member: directly, through the interface or base member it stands behind, or by a rule
   * of the walk (a constructor run for a derived class, an object the container makes). A call the reader's analysis
   * says does not run is kept, and says so itself. */
  callers(id: string): { call: Link; through: string | null; possible: boolean }[] {
    const list: { call: Link; through: string | null; possible: boolean }[] = [];
    const first = this.steps.up(id);
    for (const w of first.ways) {
      if (w.for === undefined) { list.push({ call: this.link(w.by), through: w.through ?? null, possible: w.possible === true }); continue; }
      // The interface's member or the base method: its callers, where the object can be of this class.
      const above = this.steps.up(w.node, { for: id });
      for (const x of above.ways) if (x.for === undefined) list.push({ call: this.link(x.by), through: w.node, possible: x.possible === true || w.possible === true });
      for (const e of above.notRun) list.push({ call: this.link(e), through: w.node, possible: false });
    }
    for (const e of first.notRun) list.push({ call: this.link(e), through: null, possible: false });
    return distinctBy(list.filter(x => x.call.src !== id), x => key(x.call.src, x.call.file, x.call.line));
  }
}

/** A type or method of a package, not kept in the graph: dotnet:class:System.Runtime/System.AggregateException is AggregateException. */
function outside(id: string): string {
  const slash = id.indexOf('/');
  if (!id.startsWith('dotnet:') || slash < 0) return id;
  let name = id.slice(slash + 1);
  if (name.indexOf('(') > 0) name = name.slice(0, name.indexOf('('));
  if (name.indexOf('<') > 0) name = name.slice(0, name.indexOf('<'));
  const parts = name.split('.');
  return id.startsWith('dotnet:class:') || id.startsWith('dotnet:type:') || parts.length < 2
    ? parts[parts.length - 1] : `${parts[parts.length - 2]}.${parts[parts.length - 1]}`.replace('.#ctor', '');
}

/** The method a route is answered by: the one its lambda hands the request to, or the one it is mapped to. */
const handler = (serve: Link) => attr(serve, 'handler') ?? serve.src;

/** The type arguments a call or an `implements` gives, as written. */
function typeArguments(l: Link): string[] {
  const raw = attrsOf(l)?.type_arguments;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
}

/** Those that name a type, not a type parameter passed on (T, TResult). */
const concrete = (l: Link) => typeArguments(l).filter(t => !/^T([A-Z][A-Za-z0-9]*)?$/.test(t) && !t.startsWith('`'));

// ---------------------------------------------------------------- callers

/** Lines the reader could not resolve that name the member: calls that may be there but are not facts. Read from the
 * files as they are, only the place is given. */
/**
 * What the reader could not follow anywhere in the repository and that may hold a call of anything: a member chosen
 * by a name worked out when the program runs, a file left out or read only in part. "Nothing calls it" is said
 * beside this, never alone, when there is any.
 */
export function blind(c: Ctx): string | null {
  const rows = c.db.prepare(`SELECT CASE WHEN reason LIKE 'file left out%' THEN 'files left out'
      WHEN reason LIKE 'file with a syntax error%' THEN 'files with a syntax error'
      ELSE 'calls of a member chosen when the program runs' END AS what, count(*) AS n FROM gaps
    WHERE reason LIKE 'file left out%' OR reason LIKE 'file with a syntax error%' OR reason LIKE 'call of a member chosen by a name%'
    GROUP BY what ORDER BY what`).all() as { what: string; n: number }[];
  if (rows.length === 0) return null;
  return `The reader could not follow ${rows.map(r => `${r.n} ${r.n === 1 ? r.what.replace(/^files/, 'file').replace(/^calls/, 'call') : r.what}`).join(', ')}: a call may be there. They are listed in .ctx/gaps.md.`;
}

function unresolved(c: Ctx, target: Row): string[] {
  const name = short(noArgs(target.name));
  if (name.length < 3 || !['method', 'property', 'constructor'].includes(target.kind)) return [];
  const found: string[] = [];
  const pattern = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[(<]`);
  // Every unresolved line of a file, or only the first where an older index kept no more.
  const rows = c.db.prepare(`SELECT g.file AS file, COALESCE(l.value, g.line) AS line FROM gaps g LEFT JOIN json_each(g.attrs, '$.lines') l
      WHERE g.reason = 'code the compiler could not resolve' AND g.file IS NOT NULL AND g.line IS NOT NULL ORDER BY 1, 2`).all() as { file: string; line: number }[];
  const files = new Map<string, string[]>();
  for (const { file, line } of rows) {
    if (found.length >= 20) break;
    if (file === target.file && line === target.line_start) continue;
    let text = files.get(file);
    if (!text) {
      try { text = readFileSync(join(c.root, file), 'utf8').split(/\r\n|\n|\r/); } catch { text = []; }
      files.set(file, text);
    }
    if (line >= 1 && line <= text.length && pattern.test(text[line - 1]) && !found.includes(`${file}:${line}`)) found.push(`${file}:${line}`);
  }
  return found;
}

/** How many callers, and ways in, one reply lists without --limit: the rest are a --page away, and said so. */
const CallersPage = 25;

export function callers(c: Ctx, target: Row, up: boolean, limit: number | null, page: number, steps: boolean): number {
  const net = new Net(c);
  const all = net.callers(target.id);
  const app = all.filter(x => !net.inTests(x.call.src));
  const tests = all.filter(x => net.inTests(x.call.src));
  const name = net.name(target.id);

  const ways: string[][] = [];
  const loose: string[] = [];
  if (up) {
    // Upwards until something is reached that is a way into the code, or that nothing calls. A way in that another part
    // of the repository calls (a route, a gRPC or WCF service, a message) is followed on from there: the page that is
    // affected may be two services away.
    const reach = ['calls_http', 'calls_grpc', 'calls_wcf', 'publishes'];
    const door = (id: string) => net.to(id, ...Doors).length > 0;
    const isType = (id: string) => ['class', 'record', 'struct'].includes(net.nodes.get(id)?.kind ?? '');
    // A route answered by a lambda belongs to the method the lambda is written in, beside the other routes that method
    // maps: a call inside one lambda leads to that lambda's route only. Such a lambda is a stop of its own on the way
    // up, "method\u0001lines".
    const real = (id: string) => id.split('\u0001')[0];
    const lambdas = (id: string) => net.from(id, 'serves_http').filter(l => lines(attr(l, 'body_lines')) !== null);
    const above = (k: string): string[] => {
      if (k.includes('\u0001')) return distinct(lambdas(real(k)).filter(l => attr(l, 'body_lines') === k.split('\u0001')[1]).map(l => l.dst));
      const id = k;
      if (door(id)) return distinct(net.to(id, ...reach).map(l => l.src).filter(x => !net.inTests(x)));
      if (net.nodes.get(id)?.kind === 'view') return distinct(net.to(id, 'includes', 'renders').map(l => l.src).filter(x => !net.inTests(x)));
      // A class stands for its members here: a generated client that calls a service is used through them.
      if (isType(id)) return distinct(net.from(id, 'has_member').flatMap(m => net.callers(m.dst)).filter(x => attr(x.call, 'unreachable') === null).map(x => x.call.src).filter(x => !net.inTests(x) && !net.to(x, 'has_member').some(t => t.src === id)));
      // The method that maps a route to this one names it without calling it: the route is the way in, not that method.
      // A route whose lambda hands the request to this method is answered by it.
      const served = [...net.from(id, ...Doors).filter(l => lines(attr(l, 'body_lines')) === null).map(l => l.dst), ...(net.handles.get(id) ?? []).map(l => l.dst)];
      const list: string[] = [];
      for (const { call } of net.callers(id).filter(x => attr(x.call, 'unreachable') === null && (served.length === 0 || x.call.rel !== 'references') && !net.inTests(x.call.src))) {
        const inside = lambdas(call.src).filter(l => { const r = lines(attr(l, 'body_lines')); return r !== null && call.line !== null && call.line >= r[0] && call.line <= r[1]; });
        if (inside.length === 0) list.push(call.src);
        else list.push(...inside.filter(l => attr(l, 'handler') !== id).map(l => call.src + '\u0001' + attr(l, 'body_lines')));
      }
      list.push(...served);
      for (const type of net.to(id, 'has_member').map(l => l.src)) {
        // The whole service only when the method is not one of its calls itself.
        if (served.length === 0) list.push(...net.from(type, 'serves_grpc', 'serves_wcf').map(l => l.dst));
        // Nothing calls an event handler of a page: the page does, when it is used.
        if (list.length === 0) list.push(...net.to(type, 'code_behind', 'uses_model').map(l => l.src));
      }
      return distinct(list);
    };
    // Code the program starts with, or the host runs by itself, is a way in too: start-up, a background service.
    const startUp = (id: string): string | null => {
      const n = net.nodes.get(id);
      if (!n || n.kind !== 'method') return null;
      const type = net.to(id, 'has_member').map(l => l.src)[0];
      const t = type !== undefined ? net.nodes.get(type) : undefined;
      const typeName = t ? short(t.name) : '';
      const method = short(n.name);
      if (n.name.endsWith('<Main>$') || method === 'Main' || (typeName === 'Startup' && method.startsWith('Configure'))) return 'start-up ';
      if (type !== undefined && (net.out.get(type) ?? []).some(l => (l.rel === 'inherits' || l.rel === 'implements') && (l.dst.endsWith('.BackgroundService') || l.dst.endsWith('.IHostedService'))) &&
          ['ExecuteAsync', 'StartAsync', 'StopAsync'].includes(method)) return 'background service ';
      return ['Application_Start', 'Session_Start', 'Application_BeginRequest'].includes(method) ? 'start-up ' : null;
    };
    const abstract = (id: string) => net.to(id, 'has_member').some(l => net.nodes.get(l.src)?.kind === 'interface');
    const said: Record<string, string> = { grpc_service: 'gRPC service ', grpc_method: 'gRPC call ', wcf_service: 'WCF service ', wcf_operation: 'WCF call ', ui_event: 'event ' };
    const parent = new Map<string, string | null>([[target.id, null]]);
    const queue = [target.id];
    for (let at = 0; at < queue.length && parent.size < 20000; at++) {
      const id = queue[at];
      const node = net.nodes.get(id);
      const isView = node?.kind === 'view';
      const up1 = above(id);
      const hop = node !== undefined && ['grpc_method', 'grpc_service', 'wcf_operation', 'wcf_service'].includes(node.kind) && up1.length > 0;
      const start = up1.length === 0 && id !== target.id ? startUp(id) : null;
      if (id !== target.id && (door(id) || isView || start !== null) && !hop) {
        const path: string[] = [];
        for (let cur: string | null = id; cur !== null; cur = parent.get(cur) ?? null) {
          const on = net.nodes.get(cur);
          path.push((cur === id && start !== null ? start : !on ? '' : (Object.hasOwn(said, on.kind) ? said[on.kind] : null) ?? (net.to(cur, 'consumes').length > 0 ? 'message ' : '')) + net.name(real(cur)));
        }
        // A _ViewStart file stands for every page it gives its layout to.
        if (isView && node!.attrs !== null) {
          const about = JSON.parse(node!.attrs) as Record<string, unknown>;
          if ('layout_for' in about) path[0] += ` (sets the layout of every page under ${text(about.layout_for)}${Array.isArray(about.layout_not_for) ? ', except ' + about.layout_not_for.map(text).join(', ') : ''})`;
        }
        if (isView) {
          const served = distinct(net.from(id, 'serves_http').map(l => net.name(l.dst))).sort(ordinal);
          if (served.length > 0) path[0] += ` (${served.slice(0, 3).join(', ')}${served.length > 3 ? ', …' : ''})`;
        }
        ways.push(path);
      }
      // An interface's member runs as the classes that implement it, which were followed: not a loose end itself.
      if (up1.length === 0 && id !== target.id && !door(id) && !isView && start === null && !abstract(id)) loose.push(net.name(real(id)));
      for (const a of up1) if (!parent.has(a)) { parent.set(a, id); queue.push(a); }
    }
  }

  // One page of each list (--limit 0: all of it). What is not on this page is counted, by project too, and the command
  // for the next page is given: nothing is left out without saying so.
  const size = limit === 0 ? Infinity : limit ?? CallersPage;
  const sites = [...all].sort((a, b) => ordinal(a.call.file, b.call.file) || byNumber(a.call.line, b.call.line));
  const waysSorted = [...ways].sort((a, b) => ordinal(a[0], b[0]));
  const starts = distinct(loose).sort(ordinal);
  const pages = Math.max(1, Math.ceil(Math.max(sites.length, waysSorted.length, starts.length) / size));
  if (page > pages) page = pages;
  const onPage = <T>(xs: T[]): T[] => (size === Infinity ? xs : xs.slice((page - 1) * size, page * size));
  const next = page < pages ? `contexus callers "${target.id}"${up ? ' --up' : ''}${steps ? ' --steps' : ''}${limit !== null ? ` --limit ${limit}` : ''} --page ${page + 1}${c.json ? ' --json' : ''}` : null;
  // A long way in by its first two steps, how many more, and its last two; --steps gives every step.
  const cut = (w: string[]) => (w.length <= 5 ? w : [w[0], w[1], `(${w.length - 4} more)`, w[w.length - 2], w[w.length - 1]]);
  const byProject = groupBy(app, x => net.project(x.call.src)).sort((a, b) => b.items.length - a.items.length || ordinal(a.key, b.key));
  const unread = unresolved(c, target);
  if (c.json) {
    c.out(lean({
      id: target.id, name: target.name, callers: app.length, callers_in_tests: tests.length, by_project: Object.fromEntries(byProject.map(g => [g.key, g.items.length])),
      page, pages, per_page: size === Infinity ? null : size, next,
      called_by: onPage(sites).map(x => ({
        name: net.nodes.get(x.call.src)?.name ?? x.call.src, id: x.call.src, project: net.project(x.call.src), file: x.call.file, line: x.call.line,
        through: x.through === null ? null : net.name(x.through), worked_out: x.call.provenance === 'inferred' ? attr(x.call, 'via') ?? 'yes' : null, rule: attr(x.call, 'rule'),
        possible: x.possible ? true : null, only_if: attr(x.call, 'cond') !== null ? true : null, test: net.inTests(x.call.src) ? true : null,
        does_not_run: attr(x.call, 'unreachable'),
      })),
      ways_in_total: up ? waysSorted.length : null, ways_in: up ? onPage(waysSorted).map(w => (steps ? w : cut(w))) : null,
      started_by_total: up && starts.length > 0 ? starts.length : null, started_by: up && starts.length > 0 ? onPage(starts) : null,
      unresolved_lines_naming_it: unread.length > 0 ? unread : null,
    }));
    return 0;
  }

  // Every call goes through the same interface member: said once, not on every line.
  const through = distinct(app.map(x => x.through));
  const oneWay = app.length > 0 && through.length === 1 && through[0] !== null && tests.every(x => x.through === through[0]);
  const list = (calls: { call: Link; through: string | null; possible: boolean }[]) => {
    for (const project of groupBy(calls, x => net.project(x.call.src)).sort((a, b) => ordinal(a.key, b.key)))
      for (const dir of groupBy(project.items, x => dirOf(x.call.file ?? '')).sort((a, b) => ordinal(a.key, b.key))) {
        c.out(`${project.key}: ${dir.key}/`);
        for (const caller of groupBy(dir.items, x => x.call.src).sort((a, b) => ordinal(net.name(a.key), net.name(b.key)))) {
          const at = groupBy(caller.items, x => fileOf(x.call.file ?? '')).map(f => `${f.key}:${distinct(f.items.map(x => x.call.line)).sort(byNumber).map(n => n ?? '').join(',')}`).join(', ');
          const notes = distinct([
            ...caller.items.filter(x => x.through !== null && !oneWay).map(x => `${net.from(x.through!, 'implements').some(i => i.dst === target.id) ? 'calls' : 'through'} ${net.name(x.through!)}`),
            ...caller.items.filter(x => x.call.provenance === 'inferred').map(x => `worked out${attr(x.call, 'rule') !== null ? ` (${attr(x.call, 'rule')})` : ''}: ${attr(x.call, 'via') ?? 'not read directly'}`),
            ...caller.items.filter(x => x.possible).map(() => 'possible: which code runs for this call is not known'),
            ...(caller.items.every(x => attr(x.call, 'cond') !== null) ? ['under a condition'] : []),
            // The call is kept and said for what it is: in code the reader's analysis says does not run.
            ...caller.items.filter(x => attr(x.call, 'unreachable') !== null).map(x => `does not run, by the reader's analysis: ${attr(x.call, 'unreachable')}`),
          ]);
          c.out(`  ${net.name(caller.key)}  (${at})${notes.length > 0 ? '  [' + notes.join('; ') + ']' : ''}`);
        }
      }
  };

  const shown = new Set(onPage(sites));
  const inProjects = distinct(app.map(x => net.project(x.call.src)));
  if (app.length === 0) {
    c.out(`${unread.length > 0 ? 'No call the reader could resolve reaches' : 'Nothing in the application calls'} ${name}${where(target)}.`);
    const doors = net.serves(target.id);
    if (doors.length > 0) c.out(`It is a way in: it answers ${doors.join(', ')}.`);
    const maybe = blind(c);
    if (maybe !== null) c.out(maybe);
  } else {
    const n = new Set(app.map(x => x.call.src)).size;
    c.out(`${plural(n, 'place calls', 'places call')} ${name}${where(target)}, ${inProjects.length === 1 ? `${n === 1 ? '' : 'all '}in ${inProjects[0]}` : `in ${inProjects.length} projects`}`
      + (oneWay ? `, through ${net.name(app[0].through!)}:` : ':'));
    if (pages > 1) c.out(`By project: ${byProject.map(g => `${g.key} ${g.items.length}`).join(', ')}.`);
    c.out('');
    list(app.filter(x => shown.has(x)));
  }
  const testsHere = tests.filter(x => shown.has(x));
  if (testsHere.length > 0) {
    c.out('');
    c.out(`Tests that call it (${new Set(tests.map(x => x.call.src)).size}):`);
    list(testsHere);
  }
  // A call the reader could not resolve is not a fact, but it is not nothing either.
  if (unread.length > 0) {
    c.out('');
    c.out(`Lines that name ${short(noArgs(target.name))}( that the reader could not resolve, so they may call it too: ${unread.join(', ')}`);
  }
  if (up) {
    c.out('');
    if (ways.length === 0) c.out('No way into the application (a route, a message, a page) was found that reaches it.');
    else {
      c.out(`Reached from ${plural(ways.length, 'way in', 'ways in')}:`);
      for (const w of onPage(waysSorted)) c.out('  ' + (steps ? w : cut(w)).join(' → '));
      if (!steps && waysSorted.some(w => w.length > 5)) c.out('  (--steps gives every step of each)');
    }
    const startsHere = onPage(starts);
    if (startsHere.length > 0) c.out(`Also reached from ${starts.length === 1 ? 'code' : `${starts.length} places`} that nothing in the repository calls (code a framework or a test runner calls, or that nothing uses): ${startsHere.join(', ')}`);
  }
  if (pages > 1) {
    const first = (page - 1) * size, last = page * size;
    const span = (count: number) => (count === 0 ? 'none' : first >= count ? `none of ${count} on this page` : `${first + 1} to ${Math.min(last, count)} of ${count}`);
    c.out('');
    c.out(`Page ${page} of ${pages}: calls ${span(sites.length)}${up ? `, ways in ${span(waysSorted.length)}` : ''}${starts.length > 0 ? `, other starts ${span(starts.length)}` : ''}.`
      + (next !== null ? ` Next: ${next} (--limit 0 for all).` : ''));
  }
  return 0;
}

// ---------------------------------------------------------------- flow

const StatusWords: Record<string, string | undefined> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 410: 'Gone', 412: 'Precondition Failed',
  413: 'Payload Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Entity', 423: 'Locked', 429: 'Too Many Requests', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable',
};

const statusSaid = (code: string) => (Object.hasOwn(StatusWords, code) ? `${code} ${StatusWords[code]}` : code);

/** An error answer as it reads: 404 Not Found, or 400 Bad Request "Invalid id". */
function refusal(l: Link): string {
  const status = l.dst.split(':').pop()!;
  const said = attr(l, 'message');
  return statusSaid(status) + (said !== null ? ` "${said}"` : '');
}

interface Did { label: string; what: string; by: string; file: string | null; line: number | null; id: string }

class Stage {
  /** The thing the stage is about: the handler, the method behind the route. */
  readonly does: Did[] = [];
  readonly steps: { depth: number; id: string; workedOut: string | null; rule: string | null; possible: boolean; conditional: boolean }[] = [];
  readonly then: Stage[] = [];
  readonly walked = new Set<string>();
  /** Work started and not waited for (Task.Run): a stage of its own, not this one's work. */
  readonly later: { way: Way; from: string }[] = [];
  /** A piece of code is walked once for each thing known of the object it is reached with. */
  readonly done = new Set<string>();
  workedOut = 0;
  repeat = false;
  constructor(readonly title: string, readonly about: string | null) {}
}

const Effects: [string, string][] = [
  ['writes_table', 'writes the table'], ['migrates', 'changes the table'], ['reads_table', 'reads the table'], ['calls_procedure', 'calls the stored procedure'], ['uses_sequence', 'takes the next number of the sequence'],
  ['publishes', 'publishes'], ['calls_http', 'calls over HTTP'], ['calls_grpc', 'calls the gRPC service'], ['calls_wcf', 'calls the WCF service'], ['renders', 'shows the view'],
  ['writes_cache', 'writes the cache key'], ['reads_cache', 'reads the cache key'], ['throws', 'throws'], ['refuses', 'answers with'],
  ['', 'starts in the background'],
];
const Sends = ['publishes', 'calls_http', 'calls_grpc', 'calls_wcf'];

type Start = { id: string; lines: [number, number] | null; at?: At };

class Walker {
  private readonly shown = new Set<string>();
  /** The methods from the start of the stage to the one being read, each with the line of its call to the next. */
  private readonly path: { id: string; at: number | null }[] = [];
  constructor(private readonly net: Net) {}

  walk(title: string, starts: Start[], level: number, about: string | null = null): Stage {
    const net = this.net;
    const stage = new Stage(title, about);
    if (this.shown.has(starts.map(s => s.id).sort(ordinal).join('|'))) { stage.repeat = true; return stage; }
    this.shown.add(starts.map(s => s.id).sort(ordinal).join('|'));
    let sent: Link[] = [];
    for (const s of starts) this.visit(stage, s.id, s.lines, 0, null, sent, s.at ?? {}, null);
    // The exchange every message goes through is how messages travel, not one more message.
    const pipe = (id: string) => net.nodes.get(id)?.kind === 'queue';
    if (sent.some(l => l.rel === 'publishes' && !pipe(l.dst))) {
      sent = sent.filter(l => !(l.rel === 'publishes' && pipe(l.dst)));
      const pipes = new Set([...net.nodes.values()].filter(n => n.kind === 'queue').map(n => net.name(n.id)));
      for (let i = stage.does.length - 1; i >= 0; i--) if (stage.does[i].label === 'publishes' && pipes.has(stage.does[i].what)) stage.does.splice(i, 1);
    }
    if (level >= 4) return stage;

    // Work it starts and does not wait for runs on its own, after or beside it.
    for (const g of groupBy(stage.later, x => x.way.by.dst).sort((a, b) => ordinal(net.name(a.key), net.name(b.key)))) {
      const { way, from } = g.items[0];
      const runs = distinctBy(g.items.filter(x => !stage.walked.has(x.way.node)), x => x.way.node);
      if (runs.length === 0) continue;
      stage.then.push(this.walk(`${net.name(way.by.dst)} runs in the background, started by ${net.name(from)} (${way.how ?? 'not waited for'}, ${way.by.file}:${way.by.line}); this does not wait for it`,
        runs.map(r => ({ id: r.way.node, lines: null, at: { self: r.way.self, exact: r.way.exact, call: r.way.call, from: r.from, body: r.way.body, types: r.way.types } })), level + 1, way.by.dst));
    }

    // What the stage sent out is picked up by something else in the repository: that is the next stage.
    for (const g of groupBy(sent, l => key(l.rel, l.dst)).sort((a, b) => ordinal(net.name(a.items[0].dst), net.name(b.items[0].dst)))) {
      const { rel, dst, src } = g.items[0];
      const what = net.name(dst);
      const from = net.projectId(src);
      let answers = this.answers(rel, dst).filter(a => !net.inTests(a.id) && !stage.walked.has(a.id));
      // Several applications in one repository answer to the same name: the one in the caller's solution is meant.
      const near = answers.filter(a => net.together(src, a.id));
      if (near.length > 0 && near.length < answers.length) answers = near;
      for (const a of [...answers].sort((x, y) => ordinal(net.project(x.id), net.project(y.id)) || ordinal(net.name(x.id), net.name(y.id)))) {
        // A route the same project serves is that project calling itself: not a next stage.
        if (rel === 'calls_http' && net.projectId(a.id) === from) continue;
        const verb = rel === 'publishes' ? 'is handled' : 'is answered';
        const served = rel === 'calls_http' ? net.to(dst, 'serves_http').find(l => l.src === a.id) : undefined;
        const named = served ? handler(served) : a.id;
        stage.then.push(this.walk(`${what} ${verb} in ${net.project(a.id)} by ${net.name(named)} (${net.at(named)})${a.loose ? ' [possible: only the end of the address agrees]' : ''}`,
          [{ id: a.id, lines: a.lines }], level + 1, named));
      }
    }
    return stage;
  }

  private visit(stage: Stage, id: string, range: [number, number] | null, depth: number, workedOut: string | null, sent: Link[], at: At, way: Way | null): void {
    const k = key(id, at.self, at.exact ? 1 : 0, at.call?.id, at.body, at.types?.join(','));
    if (stage.done.has(k)) return;
    stage.done.add(k);
    if (depth > 14 || stage.walked.size > 3000 || stage.done.size > 9000) return;
    // A member that only stands for the ones that override or implement it has no code that runs here: they are the step.
    const own = at.body !== 'none';
    const first = own && !stage.walked.has(id);
    if (first) {
      stage.walked.add(id);
      stage.steps.push({ depth, id, workedOut, rule: way !== null && typeof way.by.attrs.rule === 'string' ? way.by.attrs.rule : null, possible: way?.possible === true || at.body === 'possible', conditional: way?.conditional === true });
      if (workedOut !== null) stage.workedOut++;
    }
    this.path.push({ id, at: null });
    this.read(stage, id, range, own ? depth : depth - 1, sent, at, first);
    this.path.pop();
  }

  private read(stage: Stage, id: string, range: [number, number] | null, depth: number, sent: Link[], at: At, first: boolean): void {
    const net = this.net;
    const last = () => this.path[this.path.length - 1];
    const inRange = (line: number | null) => range === null || line === null || (line >= range[0] && line <= range[1]);
    // What the code does itself, said once however often it is reached.
    if (first) for (const l of [...(net.out.get(id) ?? [])].sort((a, b) => byNumber(a.line, b.line) || ordinal(a.rel, b.rel) || ordinal(a.dst, b.dst))) {
      // A route answered by a lambda: only the lines of that lambda belong to it.
      if (!inRange(l.line)) continue;
      // By the reader's analysis this does not run: said as that with what it rests on, and not walked.
      if (attr(l, 'unreachable') !== null) {
        if (l.rel !== 'creates' && l.rel !== 'uses') stage.does.push({ label: 'does not run, by the reader\'s analysis', what: `${l.rel} ${net.name(l.dst)} (${attr(l, 'unreachable')})`, by: net.name(id), file: l.file, line: l.line, id });
        continue;
      }
      const effect = Effects.find(e => e[0] === l.rel);
      if (!effect) continue;
      last().at = l.line;
      const withRow = l.rel === 'writes_table' ? attr(l, 'with') : null;
      stage.does.push({
        label: effect[1],
        // A table that is saved with the row that holds it is said so: it was worked out, not read.
        what: (l.rel === 'refuses' ? refusal(l) : net.name(l.dst)) + (withRow !== null ? ` (saved together with ${withRow})` : '')
          + (l.rel === 'throws' ? withStatus(attr(l, 'statuses'), this.answered(l)) : '') + (l.rel === 'writes_cache' || l.rel === 'reads_cache' ? this.cached(l) : ''),
        by: net.name(id), file: l.file, line: l.line, id,
      });
      if (Sends.includes(l.rel)) sent.push(l);
    }
    // A generated client hands the call to the channel: it goes over the wire, not to the class in this process.
    if (net.from(id, 'calls_wcf').length > 0) return;
    // The code that runs from here, as the one walk gives it (walk.ts): the constructor and initialisers of an object
    // made, the override of the object's class, the class the container chose, each with the rule it rests on.
    const lineOf = (w: Way) => (w.line !== undefined ? w.line : w.by.line);
    const ways = net.steps.down(id, at).ways.filter(w => inRange(lineOf(w)));
    for (const w of [...ways].sort((a, b) => byNumber(lineOf(a), lineOf(b)))) {
      // A command queued here runs later, on its own: not part of this work.
      if (typeof w.by.attrs.queued === 'string') continue;
      // Started and not waited for (Task.Run, _ =): said here, walked as a stage of its own.
      if (w.background) {
        if (first && !stage.later.some(x => x.way.by === w.by)) stage.does.push({ label: 'starts in the background', what: `${net.name(w.by.dst)} (${w.how ?? 'not waited for'})`, by: net.name(id), file: w.by.file, line: w.by.line, id });
        stage.later.push({ way: w, from: id });
        continue;
      }
      last().at = lineOf(w);
      // A request handed on by a method on the way (a mediator's IdentifiedCommandHandler): that method is on the path
      // too, for the try around its sending on.
      const handedOn = typeof w.by.attrs.handed_on_in === 'string' ? w.by.attrs.handed_on_in : '';
      const handed = handedOn.split('\n').filter(h => h.length > 0).map(h => h.split('\t')).filter(h => h.length === 2 && /^\s*[+-]?\d+\s*$/.test(h[1])).map(h => ({ id: h[0], at: Number(h[1]) as number | null }));
      this.path.push(...handed);
      const why = w.by.provenance === 'inferred' ? (typeof w.by.attrs.via === 'string' ? w.by.attrs.via : 'not read as a direct call') : null;
      this.visit(stage, w.node, null, depth + 1, why, sent, { self: w.self, exact: w.exact, call: w.call, from: id, body: w.body, types: w.types }, w);
      this.path.splice(this.path.length - handed.length, handed.length);
    }
  }

  /** The other side of a cache key: who reads what this writes, who writes what this reads. */
  private cached(l: Link): string {
    const net = this.net;
    const node = net.nodes.get(l.dst);
    let store = '';
    if (node && node.attrs !== null) try { const s = (JSON.parse(node.attrs) as Record<string, unknown>).store; if (typeof s === 'string') store = s; } catch { /* none */ }
    const other = l.rel === 'writes_cache' ? 'reads_cache' : 'writes_cache';
    const them = distinct(net.to(l.dst, other).filter(o => o.src !== l.src && !net.inTests(o.src) && net.together(o.src, l.src)).map(o => net.name(o.src))).sort(ordinal);
    const removes = attr(l, 'removes') !== null ? 'removes it; ' : '';
    return ` (${store} cache; ${removes}${them.length === 0 ? 'nothing else here ' + (l.rel === 'writes_cache' ? 'reads' : 'writes') + ' it' : (l.rel === 'writes_cache' ? 'read by ' : 'written by ') + them.slice(0, 4).join(', ') + (them.length > 4 ? ', …' : '')})`;
  }

  /** What becomes of an exception: the catch on the way that stops it; else the middleware, handler or filter of the
   * application the flow runs in that turns it into a response, for its type or a type it derives from; else the one
   * that takes any exception. */
  private answered(thrown: Link): string {
    const net = this.net;
    const types = [thrown.dst];
    for (let i = 0; i < types.length && i < 8; i++) types.push(...net.from(types[i], 'inherits').map(l => l.dst).filter(t => !types.includes(t)));
    // A try around the call that led here, nearest first.
    const again: string[] = [];
    for (let k = this.path.length - 1; k >= 0; k--) {
      const { id, at } = this.path[k];
      const around = net.from(id, 'catches').filter(c => { const r = lines(attr(c, 'try_lines')); return types.includes(c.dst) && r !== null && at !== null && at >= r[0] && at <= r[1]; }).sort((a, b) => byNumber(a.line, b.line));
      for (const c of around) {
        if (attr(c, 'throws_again') === null) return ` (caught${again.length > 0 ? `, after ${again.join(' and ')} throws it again,` : ''} in ${net.name(id)}, ${c.file}:${c.line})`;
        again.push(`${net.name(id)} (${c.file}:${c.line})`);
      }
    }
    // The middleware of another application in the repository does not see it: only those of the projects the flow's
    // own project is built with.
    const start = this.path.length > 0 ? net.projectId(this.path[0].id) : null;
    const built: string[] = [];
    if (start !== null) {
      built.push(start);
      for (let i = 0; i < built.length && i < 200; i++) built.push(...net.from(built[i], 'references_project').map(l => l.dst).filter(p => !built.includes(p)));
    }
    const seen = (links: Link[]) => links.filter(h => { if (net.inTests(h.src)) return false; if (start === null) return net.together(h.src, thrown.src); const p = net.projectId(h.src); return p !== null && built.includes(p); });
    let by = seen(types.filter(t => !t.endsWith('System.Exception')).flatMap(t => net.to(t, 'handles_exception')));
    const any = by.length > 0 ? '' : 'any exception ';
    if (by.length === 0) by = seen([...net.in.entries()].filter(([k]) => k.endsWith('System.Exception')).flatMap(([, g]) => g).filter(l => l.rel === 'handles_exception'));
    const thrownAgain = again.length > 0 ? `; thrown again by ${again.join(' and ')}` : '';
    if (by.length === 0) return again.length > 0 ? ` (caught and${thrownAgain.slice(1)})` : '';
    return ` (${any}turned into a response by ${distinct(distinctBy(by, h => h.src).map(h => `${net.name(h.src)}, ${attr(h, 'via') ?? ''}${attr(h, 'status') !== null ? `, ${attr(h, 'status')}` : ''}`)).join('; ')}${thrownAgain})`;
  }

  /** What in the repository picks up something that was sent: the handlers of a message, the method behind a route,
   * the class behind a gRPC or WCF service. */
  private answers(rel: string, dst: string): { id: string; lines: [number, number] | null; loose: boolean }[] {
    const net = this.net;
    const found: { id: string; lines: [number, number] | null; loose: boolean }[] = [];
    const same = (x: { id: string; lines: [number, number] | null; loose: boolean }) => key(x.id, x.lines?.[0], x.lines?.[1], String(x.loose));
    if (rel === 'publishes') {
      found.push(...net.to(dst, 'consumes').map(l => ({ id: l.src, lines: null, loose: false })));
      // Two services keep their own copy of a message class: the name is what they share.
      const message = net.nodes.get(dst);
      if (message)
        for (const other of net.nodes.values())
          if (other.id !== dst && other.kind === message.kind && short(other.name) === short(message.name))
            found.push(...net.to(other.id, 'consumes').map(l => ({ id: l.src, lines: null, loose: false })));
    } else if (rel === 'calls_http') {
      let served = net.to(dst, 'serves_http');
      const call = net.nodes.get(dst);
      if (served.length === 0 && call) {
        const all = [...net.nodes.values()].filter(n => n.kind === 'http_route').flatMap(n => net.to(n.id, 'serves_http'));
        const scored = all.map(l => ({ l, score: routes.match(call.name, net.nodes.get(l.dst)!.name, attr(l, 'partial') === 'True') })).filter(x => x.score >= 0);
        if (scored.length > 0) { const best = Math.max(...scored.map(x => x.score)); served = scored.filter(x => x.score === best).map(x => x.l); }
        else return distinctBy(all.filter(l => routes.endsWith(call.name, net.nodes.get(l.dst)!.name)).map(l => ({ id: l.src, lines: lines(attr(l, 'body_lines')), loose: true })), same);
      }
      found.push(...served.map(l => ({ id: l.src, lines: lines(attr(l, 'body_lines')), loose: false })));
    } else if (rel === 'calls_grpc') found.push(...net.to(dst, 'serves_grpc').map(l => ({ id: l.src, lines: null, loose: false })));
    else if (rel === 'calls_wcf') found.push(...net.to(dst, 'serves_wcf').map(l => ({ id: l.src, lines: null, loose: false })));
    return distinctBy(found, same);
  }
}

/** The statuses an exception is made with, put first in what becomes of it: (404 Not Found or 403 Forbidden; ...). */
function withStatus(statuses: string | null, answered: string): string {
  if (statuses === null) return answered;
  const codes = statuses.split(', ').map(statusSaid);
  const said = codes.length === 1 ? codes[0] : `${codes.slice(0, -1).join(', ')} or ${codes[codes.length - 1]}`;
  return answered.length === 0 ? ` (${said})` : ` (${said}; ${answered.slice(2)}`;
}

export function flow(c: Ctx, target: Row, steps: boolean): number {
  const net = new Net(c);
  const walker = new Walker(net);
  const stages: Stage[] = [];
  let askedBy: Link[] = [];
  const site = (id: string) => `${net.name(id)} in ${net.project(id)} (${net.at(id)})`;
  const routeCalls = () => [...net.nodes.values()].filter(n => n.kind === 'http_route').flatMap(n => net.to(n.id, 'calls_http'));
  const reaches = (l: Link, route: Link) => l.dst === route.dst || routes.match(net.nodes.get(l.dst)!.name, net.nodes.get(route.dst)!.name, attr(route, 'partial') === 'True') >= 0;
  const pageHandlers = target.kind !== 'view' ? [] : distinct([
    ...net.from(target.id, 'uses_model').map(l => l.dst).flatMap(m => net.from(m, 'has_member')).map(l => l.dst).filter(m => net.from(m, 'serves_http').length > 0),
    // The handlers that serve the page's own address, written in the page's file.
    ...[...net.nodes.values()].filter(n => n.kind === 'http_route').flatMap(n => net.to(n.id, 'serves_http')).filter(l => l.file === target.file && l.src !== target.id).map(l => l.src),
  ]);

  if (target.kind === 'http_route') {
    let served = net.to(target.id, 'serves_http').filter(l => !net.inTests(l.src));
    const serving = new Set(served.map(l => net.projectId(l.src))).size;
    if (c.project === null && serving > 1) c.err(`contexus: note: ${serving} projects serve ${target.name}; add --project <project name, folder or project file> for one of them.`);
    if (c.project !== null) served = served.filter(l => { const by = net.nodes.get(l.src); return by !== undefined && c.within(by); });
    askedBy.push(...routeCalls().filter(l => l.dst === target.id || served.some(s => routes.match(net.nodes.get(l.dst)!.name, target.name, attr(s, 'partial') === 'True') >= 0)));
    if (served.length === 0) c.out(`Nothing in this repository serves ${target.name}.`);
    for (const s of distinctBy(served, s => key(s.src, attr(s, 'api_version')))) {
      const version = attr(s, 'api_version');
      stages.push(walker.walk(`${target.name}${version !== null ? ` (API version${version.includes(',') ? 's' : ''} ${version})` : ''} is served by ${site(handler(s))}${handler(s) !== s.src ? `, mapped in ${net.name(s.src)} (${s.file}:${s.line})` : ''}`,
        [{ id: s.src, lines: lines(attr(s, 'body_lines')) }], 0, handler(s)));
    }
  } else if (pageHandlers.length > 0) {
    // A page answers its routes through the handlers of its page model (OnGet, OnPost); then it shows itself.
    for (const h of pageHandlers) {
      for (const route of net.from(h, 'serves_http')) askedBy.push(...routeCalls().filter(l => reaches(l, route)));
      askedBy.push(...net.to(h, 'links_to'));
      stages.push(walker.walk(`${site(h)}, which answers ${net.serves(h).join(', ')}`, [{ id: h, lines: null }], 0, h));
    }
    if (net.from(target.id, 'calls', 'renders', 'includes').length > 0)
      stages.push(walker.walk(`the page ${target.name} itself, as it is shown`, [{ id: target.id, lines: null }], 0, target.id));
  } else if (['method', 'constructor', 'property', 'view'].includes(target.kind)) {
    const handled = net.handles.get(target.id) ?? [];
    const doors = distinct([...net.serves(target.id), ...handled.map(l => net.name(l.dst))]);
    for (const route of [...net.from(target.id, 'serves_http'), ...handled]) askedBy.push(...routeCalls().filter(l => reaches(l, route)));
    stages.push(walker.walk(`${site(target.id)}${doors.length > 0 ? `, which answers ${doors.join(', ')}` : ''}`, [{ id: target.id, lines: null }], 0, target.id));
  } else if (['db_table', 'config_key', 'db_procedure'].includes(target.kind)) {
    c.err(`contexus: ${target.name} is a ${target.kind.replace(/_/g, ' ')}, which does nothing by itself. \`contexus show ${target.name}\` lists the code that uses it.`);
    return 2;
  } else {
    // A message: the flow starts where it is handled. A class: at each of its ways in.
    // Each service keeps its own copy of a message class: the name is what they share.
    let copies = [...net.nodes.values()].filter(n => n.id === target.id || (TypeKinds.includes(target.kind) && n.kind === target.kind && short(n.name) === short(target.name) && net.to(n.id, 'consumes', 'publishes').length > 0)).map(n => n.id);
    if (net.to(target.id, 'consumes', 'publishes').length === 0 && target.kind !== 'queue') copies = [target.id];
    const handlers = distinct(copies.flatMap(x => net.to(x, 'consumes', 'handles_event')).map(l => l.src).filter(s => { if (net.inTests(s)) return false; const by = net.nodes.get(s); return c.project === null || copies.length > 1 || (by !== undefined && c.within(by)); }));
    const ways = net.from(target.id, 'has_member').map(l => l.dst).filter(m => net.serves(m).length > 0);
    for (const h of handlers) stages.push(walker.walk(`${net.name(target.id)} is handled by ${site(h)}`, [{ id: h, lines: null }], 0, h));
    for (const w of ways) stages.push(walker.walk(`${site(w)}, which answers ${net.serves(w).join(', ')}`, [{ id: w, lines: null }], 0, w));
    if (handlers.length > 0) askedBy.push(...copies.flatMap(x => net.to(x, 'publishes')));
    if (stages.length === 0) {
      const members = net.from(target.id, 'has_member').map(l => l.dst).filter(m => net.nodes.get(m)?.kind === 'method').map(m => net.name(m)).sort(ordinal);
      c.err(`contexus: ${target.name} is a ${target.kind}: name the method the flow should start at${members.length > 0 ? ':\n  ' + members.join('\n  ') : ''}`);
      return 2;
    }
  }
  askedBy = distinctBy(askedBy.filter(l => !net.inTests(l.src)), l => key(l.src, l.file, l.line))
    .sort((a, b) => ordinal(net.project(a.src), net.project(b.src)) || ordinal(a.file, b.file) || byNumber(a.line, b.line));

  if (c.json) {
    // A method's id is given once, in ids, by its name; inline only where two methods print alike.
    const every = (s: Stage): Stage[] => [s, ...s.then.flatMap(every)];
    const byIds = distinctBy(stages.flatMap(every).flatMap(s => s.does).map(d => ({ by: d.by, id: d.id })), x => key(x.by, x.id));
    const alike = new Set(groupBy(byIds, x => x.by).filter(g => g.items.length > 1).map(g => g.key));
    const shape = (s: Stage): unknown => ({
      what: s.title, id: s.about, shown_above: s.repeat ? true : null,
      does: groupBy(s.does, d => key(d.label, d.what)).map(g => ({
        Label: g.items[0].label, What: g.items[0].what,
        by: distinctBy(g.items.map(d => ({ By: d.by, id: alike.has(d.by) ? d.id : null, File: d.file, Line: d.line })), x => key(x.By, x.id, x.File, x.Line)),
      })),
      steps: steps ? s.steps.map(x => ({ Depth: x.depth, name: net.name(x.id), id: x.id, at: net.at(x.id), worked_out: x.workedOut, rule: x.rule, possible: x.possible ? true : null, only_if: x.conditional ? true : null })) : null,
      then: s.then.length > 0 ? s.then.map(shape) : null,
    });
    c.out(lean({
      started_by: askedBy.map(l => ({ project: net.project(l.src), name: net.name(l.src), id: l.src, file: l.file, line: l.line })),
      flow: stages.map(shape),
      ids: Object.fromEntries(byIds.filter(x => !alike.has(x.by)).sort((a, b) => ordinal(a.by, b.by)).map(x => [x.by, x.id])),
    }));
    return 0;
  }

  const files = new Set<string>();
  const named: string[] = [];
  let methods = 0, workedOut = 0;
  // The same marks as slice and impact give: the rule a worked-out step rests on, one of several, under a condition.
  const mark = (x: Stage['steps'][number]) => {
    const m = [x.possible ? 'possible: which code runs here is not known' : null, x.conditional ? 'under a condition' : null, x.workedOut !== null ? `worked out${x.rule !== null ? ` (${x.rule})` : ''}: ${x.workedOut}` : null].filter(v => v !== null);
    return m.length > 0 ? ` [${m.join('; ')}]` : '';
  };
  const print = (s: Stage, indent: string) => {
    c.out(`${indent}${s.title}${s.repeat ? ' (shown above)' : ''}`);
    if (s.about !== null) named.push(s.about);
    if (s.repeat) return;
    methods += s.walked.size;
    workedOut += s.workedOut;
    for (const id of s.walked) { const f = net.nodes.get(id)?.file; if (f) files.add(f); }
    const groups = groupBy(s.does, d => key(d.label, d.what)).sort((a, b) => Effects.findIndex(e => e[1] === a.items[0].label) - Effects.findIndex(e => e[1] === b.items[0].label) || ordinal(a.items[0].what, b.items[0].what));
    for (const g of groups) {
      named.push(...g.items.map(d => d.id));
      const by = groupBy(g.items, d => d.by).map(b => `${b.key} (${places(b.items)})`);
      c.out(`${indent}  ${g.items[0].label} ${g.items[0].what}: ${by.join('; ')}`);
    }
    if (s.does.length === 0 || steps) {
      // Nothing it does reaches a table, a message or another service: then what it calls is the answer.
      const shown = steps ? s.steps.slice(1) : s.steps.filter(x => x.depth === 1);
      named.push(...shown.map(x => x.id));
      if (shown.length === 0 && s.does.length === 0) c.out(`${indent}  calls nothing else in this repository`);
      else if (!steps) c.out(`${indent}  calls ${distinct(shown.map(x => net.name(x.id) + (x.possible ? ' (possible)' : ''))).join(', ')}`);
      else if (shown.length > 0) {
        c.out(`${indent}  every method on the path:`);
        for (const x of shown) c.out(`${indent}  ${' '.repeat(x.depth * 2)}${net.name(x.id)} (${net.at(x.id)})${mark(x)}`);
      }
    }
    if (s.then.length > 0) {
      c.out(`${indent}  then:`);
      for (const t of s.then) print(t, indent + '    ');
    }
  };

  stages.forEach((s, i) => { if (i > 0) c.out(''); print(s, ''); });
  if (askedBy.length > 0) {
    c.out('');
    c.out('Started by:');
    for (const g of groupBy(askedBy, l => key(net.project(l.src), l.src)))
      c.out(`  ${net.project(g.items[0].src)}: ${net.name(g.items[0].src)} (${places(g.items)})`);
  }
  if (stages.length > 0) {
    c.out('');
    let gaps = 0;
    let gapFiles: string[] = [];
    if (files.size > 0) {
      const some = [...files].slice(0, 900);
      const marks = some.map(() => '?').join(',');
      gaps = (c.db.prepare(`SELECT count(DISTINCT file) AS n FROM gaps WHERE file IN (${marks})`).get(...some) as { n: number }).n;
      gapFiles = (c.db.prepare(`SELECT DISTINCT file FROM gaps WHERE file IN (${marks}) ORDER BY file LIMIT 3`).all(...some) as { file: string }[]).map(r => r.file);
    }
    c.out(`Followed ${plural(methods, 'method', 'methods')}${workedOut > 0 ? `; ${plural(workedOut, 'step was', 'steps were')} worked out rather than read as a direct call${steps ? '' : ': --steps says how'}` : ''}.`
      + (steps ? '' : ' Add --steps to list every method on the path.'));
    if (gaps > 0) c.out(`The reader could not resolve some code in ${plural(gaps, 'file', 'files')} on this path (${gapFiles.join(', ')}${gaps > gapFiles.length ? ', …' : ''}; see gaps.md), so a step may be missing.`);
  }
  // A name above that something else in the repository has too: its id, to ask code, show or callers about this one.
  const shared = distinct(named).filter(id => net.shared(id));
  if (shared.length > 0) {
    c.out('');
    c.out('Names above that something else has too, by id (code, show and callers take the id):');
    for (const id of shared) c.out(`  ${net.name(id)} in ${net.project(id)}: ${id}`);
  }
  return 0;
}
