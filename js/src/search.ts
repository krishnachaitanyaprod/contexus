import type { Database } from './sqlite.js';
import { Facts, Edge, Entity, ordinal } from './facts.js';
import * as graph from './graph.js';

// find: one row per thing in the store (the words of its name and around it), scored against the words asked.
// The same method as the .NET version.
export interface Row { id: string; words: string; context: string; role: number; line: string }

export const Entry = 0, Code = 1, Detail = 2, Tests = 3;

export const TypeKinds = new Set(['class', 'interface', 'enum', 'type', 'object']);
const Details = new Set(['property', 'field', 'constructor', 'enum_member', 'event', 'package', 'file', 'variable']);
const Doors = new Set(['serves_http', 'consumes', 'serves_grpc', 'serves_wcf', 'handles_event']);

const LetterOrDigit = /[\p{L}\p{N}]/u, Upper = /\p{Lu}/u, Lower = /\p{Ll}/u, Digit = /\p{N}/u;

/** The words in a name or a sentence, in lower case: createOrderAsync -> create, order, async; "POST /api/orders" -> post, api, orders. */
export function split(text: string | null | undefined): string[] {
  const words: string[] = [];
  if (!text) return words;
  let sb = '';
  const flush = () => { if (sb.length > 0) { words.push(sb.toLowerCase()); sb = ''; } };
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (!LetterOrDigit.test(c)) { flush(); continue; }
    const prev = chars[i - 1], next = chars[i + 1];
    if (sb.length > 0 && Upper.test(c) && (Lower.test(prev) || (next !== undefined && Lower.test(next) && Upper.test(prev)))) flush();
    else if (sb.length > 0 && Digit.test(c) !== Digit.test(prev)) flush();
    sb += c;
  }
  flush();
  return words;
}

export function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es') && 'sxh'.includes(w[w.length - 3])) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

// Words people use for the same act. Code says create where a person says place or add.
const Alike = [
  ['create', 'add', 'new', 'place', 'submit', 'insert', 'register', 'make', 'post'],
  ['delete', 'remove', 'cancel', 'drop', 'clear', 'destroy'],
  ['update', 'edit', 'change', 'modify', 'set', 'save', 'put', 'patch'],
  ['get', 'fetch', 'read', 'load', 'list', 'find', 'query', 'search', 'show', 'view', 'retrieve'],
  ['send', 'publish', 'emit', 'raise', 'notify', 'dispatch'],
  ['handle', 'consume', 'receive', 'process', 'subscribe'],
  ['login', 'signin', 'authenticate', 'auth', 'logon'],
  ['logout', 'signout', 'logoff'],
  ['pay', 'payment', 'charge', 'checkout', 'purchase', 'buy'],
  ['user', 'customer', 'account', 'buyer', 'member'],
  ['item', 'product', 'catalog'],
  ['cart', 'basket'],
  ['email', 'mail'],
  ['setting', 'config', 'configuration', 'option', 'env', 'environment'],
  ['database', 'db', 'table', 'sql'],
  ['page', 'screen', 'view', 'component'],
];

// The same lists as the .NET tool has them, for the rows of .NET code: an answer about C# is the same from either tool.
const AlikeDotnet = Alike.slice(0, 15).map(g => g.filter(w => !['destroy', 'env', 'environment'].includes(w)));

const Filler = new Set(['the', 'a', 'an', 'is', 'are', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'what', 'where', 'which', 'who', 'how', 'does', 'do', 'when', 'it', 'this', 'that', 'with', 'by', 'from', 'happens', 'happen', 'all']);

const KindWords: Record<string, string> = {
  http_route: 'route endpoint http', config_key: 'setting config env environment variable', config_file: 'settings config configuration file env',
  view: 'view page screen', module: 'module file', package: 'package dependency library', workspace: 'workspace monorepo',
  project: 'project package app', db_table: 'database table', queue: 'queue exchange broker',
  db_view: 'database view', db_procedure: 'database procedure function', db_trigger: 'database trigger', sql_script: 'sql script seed',
};

function names(facts: Facts, edges: Edge[], other: (e: Edge) => string, max = 3): string {
  const list = [...new Set(edges.map(other).map(id => facts.entities.get(id)?.name ?? id))].sort(ordinal);
  return list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');
}

export function rows(facts: Facts): Row[] {
  const { out, in: into } = graph.index(facts);
  const projectOf = graph.projects(facts);
  const testProjects = new Set([...facts.entities.values()].filter(e => e.kind === 'project' && e.attrs.tests === true).map(e => e.id));
  const name = (id: string) => facts.entities.get(id)?.name ?? id;
  const inTests = (e: Entity | undefined): boolean =>
    !!e && ((e.file !== null && facts.tests.has(e.file)) || testProjects.has(projectOf.get(e.id) ?? ''));
  const result: Row[] = [];
  for (const e of [...facts.entities.values()].sort((a, b) => ordinal(a.id, b.id))) {
    if (e.kind === 'external') continue; // things from packages are found by name only
    const mine = out.get(e.id) ?? [];
    const toMe = into.get(e.id) ?? [];
    const Out = (...rels: string[]) => mine.filter(x => rels.includes(x.rel));
    const In = (...rels: string[]) => toMe.filter(x => rels.includes(x.rel));
    const context: string[] = [];
    const line: string[] = [];
    const say = (what: string, edges: Edge[], other: (x: Edge) => string) => {
      if (edges.length === 0) return;
      line.push(`${what} ${names(facts, edges, other)}`);
      for (const id of new Set(edges.map(other))) context.push(name(id));
    };
    const summary = typeof e.attrs.summary === 'string' ? e.attrs.summary : null;
    if (summary) context.push(summary);
    if (e.file) context.push(e.file);
    if (!e.id.startsWith('js:')) context.push(KindWords[e.kind] ?? e.kind.replace(/_/g, ' '));
    if (e.attrs.component === true) context.push('component react');
    if (typeof e.attrs.page === 'string') context.push('page screen ' + e.attrs.page);
    if (Array.isArray(e.attrs.decorators)) context.push(...(e.attrs.decorators as string[]));
    if (Array.isArray(e.attrs.frameworks)) context.push(...(e.attrs.frameworks as string[]));

    say('serves', Out('serves_http', 'serves_grpc', 'serves_wcf'), x => x.dst);
    say('handles the message', Out('consumes'), x => x.dst);
    say('publishes', Out('publishes'), x => x.dst);
    say('calls over the network', Out('calls_http', 'calls_grpc', 'calls_wcf'), x => x.dst);
    say('reads the setting', Out('reads_config'), x => x.dst);
    say('shows', Out('renders'), x => x.dst);
    switch (e.kind) {
      case 'http_route':
        say('served by', In('serves_http'), x => (typeof x.attrs.handler === 'string' ? x.attrs.handler : x.src));
        say('called by', In('calls_http'), x => x.src);
        break;
      case 'config_key':
        say('set in', In('sets'), x => x.src);
        say('read by', In('reads_config'), x => x.src);
        break;
      case 'package':
        say('used by', In('references_package'), x => x.src);
        break;
      case 'project':
        say('uses the projects', Out('references_project'), x => x.dst);
        break;
      default:
        if (e.kind === 'function' && e.attrs.component === true) say('shown by', In('renders'), x => x.src);
        break;
    }
    if (TypeKinds.has(e.kind)) {
      context.push(...Out('inherits', 'implements').map(x => name(x.dst)));
      if (line.length === 0 && !summary) {
        const above = names(facts, Out('inherits', 'implements'), x => x.dst, 2);
        if (above.length > 0) line.push(`is a ${above}`);
      }
    }
    if (line.length === 0 && e.attrs.component === true) line.push('a component');
    let said = line.slice(0, 3).join('; ');
    if (summary) said = said.length === 0 ? summary : `${said}. ${summary}`;
    if (said.length > 220) said = said.slice(0, 220) + '…';

    let role = Out(...Doors).length > 0 || e.kind === 'http_route' || e.kind === 'view' ? Entry
      : Details.has(e.kind) || e.kind === 'config_key' ? Detail : Code;
    // Tests, code a tool wrote, and an address only a test calls come after the application's own code.
    const calledByTestsOnly = e.kind === 'http_route' && In('serves_http').length === 0 && In('calls_http').length > 0 &&
      In('calls_http').every(x => inTests(facts.entities.get(x.src)));
    if (inTests(e) || (e.file !== null && facts.generated.has(e.file)) || calledByTestsOnly) role += Tests;
    result.push({
      id: e.id, words: [...new Set(split(e.name))].join(' '),
      context: [...new Set(context.flatMap(split))].join(' '), role, line: said,
    });
  }
  return result;
}

export interface Hit { id: string; role: number; line: string; matched: number; score: number }

/** Most words matched first; then ways in, code, details; the application before its tests.
 * dotnet says which rows are of .NET code: those are matched with the word lists of the .NET tool. */
export function ask(db: Database, text: string, kind: string | null, dotnet: (id: string) => boolean = () => false): Hit[] {
  let asked = [...new Set(split(text).filter(w => !Filler.has(w)).map(stem))];
  if (asked.length === 0) asked = [...new Set(split(text).map(stem))];
  if (asked.length === 0) return [];
  const same = (lists: string[][]) => new Map(asked.map(w => [w, new Set(lists.filter(g => g.includes(w)).flat().filter(x => x !== w))]));
  const alikeJs = same(Alike), alikeDotnet = same(AlikeDotnet);
  const sql = kind === null ? 'SELECT id, words, context, role, line FROM search'
    : 'SELECT s.id, s.words, s.context, s.role, s.line FROM search s JOIN entities e ON e.id = s.id WHERE e.kind = ?';
  const raw = (kind === null ? db.prepare(sql).all() : db.prepare(sql).all(kind)) as unknown as Row[];
  const rows = raw.map(r => ({
    id: r.id, words: new Set(r.words.split(' ').map(stem)), context: new Set(r.context.split(' ').map(stem)), role: Number(r.role), line: r.line,
  }));
  if (rows.length === 0) return [];
  const weight = new Map(asked.map(w => [w, Math.log(1 + rows.length / (1 + rows.filter(x => x.words.has(w) || x.context.has(w)).length))]));
  const overlaps = (a: Set<string>, b: Set<string>) => { for (const x of a) if (b.has(x)) return true; return false; };
  const hits: Hit[] = [];
  for (const row of rows) {
    let matched = 0, score = 0;
    const alike = dotnet(row.id) ? alikeDotnet : alikeJs;
    for (const w of asked) {
      const got = row.words.has(w) ? 3 : row.context.has(w) ? 1 : overlaps(alike.get(w)!, row.words) ? 1.5 : overlaps(alike.get(w)!, row.context) ? 0.5 : 0;
      if (got === 0) continue;
      matched++;
      score += got * weight.get(w)!;
    }
    if (matched > 0) hits.push({ id: row.id, role: row.role, line: row.line, matched, score });
  }
  const lift = (role: number) => { const r = role % Tests; return r === Entry ? 1.25 : r === Code ? 1 : 0.7; };
  return hits.sort((a, b) => b.matched - a.matched || Math.floor(a.role / Tests) - Math.floor(b.role / Tests) ||
    b.score * lift(b.role) - a.score * lift(a.role) || a.role - b.role || a.id.length - b.id.length || ordinal(a.id, b.id));
}
