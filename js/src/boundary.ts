import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Facts, Edge, ordinal } from './facts.js';
import * as redact from './redact.js';

/** dir: "serves" or "calls". kind: http, message, queue, grpc or wcf. key: what is matched between repositories. */
export interface Door {
  dir: string;
  kind: string;
  key: string;
  text: string;
  member: string;
  file: string | null;
  line: number | null;
  via: string;
  host: string | null;
  partial: boolean;
  inferred: boolean;
  /** For a way in: what the code behind it does (and, where the reader records it, which members of what comes in it uses). */
  does?: Act[];
  does_more?: number;
  /** True when the reader that wrote the door records which members of what comes in are read: only then does an empty list of uses say something. */
  reads_recorded?: boolean;
  /** The members of the message (or of the data a route takes) in that repository's own copy of it. */
  carries?: string[];
  carries_more?: number;
  /** Where the whole object is given to code that was not followed. */
  handed_on?: { to: string; file?: string; line?: number }[];
}

/** what: uses (a member of the message or request), reads or writes (a table), publishes, enqueues, calls. */
export interface Act { what: string; name: string; op?: string; file?: string; line?: number; inferred?: boolean }
const MostActs = 24, Reach = 3, MostReached = 80;
const Whats = ['uses', 'reads', 'writes', 'publishes', 'enqueues', 'calls'];
const Effects: Record<string, string> = { writes_table: 'writes', reads_table: 'reads', publishes: 'publishes', enqueues: 'enqueues', calls_http: 'calls', calls_grpc: 'calls' };

/**
 * What the code behind a way in does, from the facts already read: the handler and what it calls, to three calls away.
 * This reader does not record which properties of a message a handler reads, so there are no "uses" here: the .NET
 * reader writes them into the same list.
 */
function doesOf(facts: Facts, door: Edge, from: Map<string, Edge[]>): { does?: Act[]; does_more?: number } {
  const start = typeof door.attrs.handler === 'string' ? door.attrs.handler : door.src;
  const depth = new Map<string, number>([[start, 0]]);
  const order = [start];
  const sorted = (id: string) => (from.get(id) ?? []).filter(e => !e.attrs.test).sort((a, b) => ordinal(a.file, b.file) || (a.line ?? -1) - (b.line ?? -1) || ordinal(a.dst, b.dst));
  for (let i = 0; i < order.length && order.length < MostReached; i++) {
    const at = depth.get(order[i])!;
    if (at >= Reach) continue;
    for (const c of sorted(order[i])) {
      if (c.rel !== 'calls' && c.rel !== 'resolves_to') continue;
      const to = facts.entities.get(c.dst);
      if (to && to.file !== null && to.kind !== 'external' && !depth.has(c.dst)) { depth.set(c.dst, at + 1); order.push(c.dst); }
    }
  }
  const acts: Act[] = [];
  for (const id of order)
    for (const e of sorted(id)) {
      const what = Effects[e.rel], dst = facts.entities.get(e.dst);
      if (!what || !dst || e.id === door.id) continue;
      const name = e.rel === 'calls_http' && typeof e.attrs.text === 'string' ? e.attrs.text : dst.name;
      const op = typeof e.attrs.op === 'string' ? e.attrs.op : undefined;
      if (acts.some(a => a.what === what && a.name === name && a.op === op)) continue;
      acts.push({ what, name, op, file: e.file ?? undefined, line: e.line ?? undefined, inferred: e.provenance === 'inferred' || undefined });
    }
  if (acts.length === 0) return {};
  return acts.length > MostActs ? { does: acts.slice(0, MostActs), does_more: acts.length - MostActs } : { does: acts };
}

export const Name = 'boundary.json';

const Rels: Record<string, string> = {
  serves_http: 'serves', consumes: 'serves', serves_grpc: 'serves',
  calls_http: 'calls', publishes: 'calls', calls_grpc: 'calls',
  serves_wcf: 'serves', calls_wcf: 'calls',
};

function doorKey(d: Door): string {
  return JSON.stringify([d.dir, d.kind, d.key, d.text, d.member, d.file, d.line, d.via, d.host, d.partial, d.inferred]);
}

export function doorsOf(facts: Facts): Door[] {
  const seen = new Map<string, Door>();
  const from = new Map<string, Edge[]>();
  for (const e of facts.edges.values()) (from.get(e.src) ?? from.set(e.src, []).get(e.src)!).push(e);
  for (const e of facts.edges.values()) {
    const d = doorOf(facts, e);
    if (!d) continue;
    if (d.dir === 'serves') Object.assign(d, doesOf(facts, e, from));
    // One door from two edges keeps the fuller account.
    const had = seen.get(doorKey(d));
    if (!had || (d.does?.length ?? 0) > (had.does?.length ?? 0)) seen.set(doorKey(d), d);
  }
  return sortDoors([...seen.values()]);
}

export function sortDoors(doors: Door[]): Door[] {
  return doors.sort((a, b) => ordinal(a.dir, b.dir) || ordinal(a.kind, b.kind) || ordinal(a.key, b.key) || ordinal(a.file, b.file) ||
    (a.line ?? -1) - (b.line ?? -1) || ordinal(a.member, b.member) || ordinal(a.text, b.text));
}

export function doorOf(facts: Facts, e: Edge): Door | null {
  const dir = Rels[e.rel];
  const dst = facts.entities.get(e.dst);
  if (!dir || !dst) return null;
  if (e.attrs.test) return null; // a test calling the service it tests is not a way in or out
  if (dst.kind === 'grpc_method' || dst.kind === 'wcf_operation' || dst.kind === 'ui_event') return null;
  const kind = dst.kind === 'http_route' ? 'http' : dst.kind === 'queue' ? 'queue' : dst.kind === 'grpc_service' ? 'grpc' : dst.kind === 'wcf_service' ? 'wcf' : 'message';
  const handler = typeof e.attrs.handler === 'string' ? e.attrs.handler : e.src;
  const src = facts.entities.get(handler);
  return {
    dir, kind, key: dst.name, text: typeof e.attrs.text === 'string' ? e.attrs.text : dst.name,
    member: src ? src.name : '', file: e.file, line: e.line,
    via: typeof e.attrs.via === 'string' ? e.attrs.via : '', host: typeof e.attrs.host === 'string' ? e.attrs.host : null,
    partial: e.attrs.partial !== undefined && e.attrs.partial !== null, inferred: e.provenance === 'inferred',
  };
}

export function write(outDir: string, doors: Door[]): void {
  writeFileSync(join(outDir, Name), json(doors));
  writeFileSync(join(outDir, 'boundary.md'), redact.text(page(doors)));
}

/** The doors in the form of boundary.json (format 1, the same as the .NET version writes). */
export function json(doors: Door[]): string {
  const out: { format: number; serves: object[]; calls: object[] } = { format: 1, serves: [], calls: [] };
  for (const d of doors) {
    const o: Record<string, unknown> = { kind: d.kind, key: d.key, text: d.text, member: d.member };
    if (d.file !== null) o.file = d.file;
    if (d.line !== null) o.line = d.line;
    if (d.via.length > 0) o.via = d.via;
    if (d.host !== null) o.host = d.host;
    if (d.partial) o.partial = true;
    if (d.inferred) o.inferred = true;
    if (d.reads_recorded) o.reads_recorded = true;
    if (d.carries && d.carries.length > 0) { o.carries = d.carries; if (d.carries_more) o.carries_more = d.carries_more; }
    if (d.handed_on && d.handed_on.length > 0) o.handed_on = d.handed_on;
    if (d.does && d.does.length > 0) { o.does = d.does; if (d.does_more) o.does_more = d.does_more; }
    (d.dir === 'serves' ? out.serves : out.calls).push(o);
  }
  return JSON.stringify(out, null, 2) + '\n';
}

const cell = (s: string | null | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const where = (d: Door) => (d.file === null ? '' : `\`${d.file}:${d.line}\``);

export function note(d: Door): string {
  return [
    d.via.length > 0 ? d.via : null,
    d.host !== null ? `host ${d.host}` : null,
    d.partial ? 'a prefix may come in front' : null,
    d.inferred && !d.partial ? 'worked out, not written in the code' : null,
  ].filter(x => x !== null).join('; ');
}

function page(doors: Door[]): string {
  const lines: string[] = ['# Boundary', ''];
  lines.push('What this repository offers to other services and what it calls, read from the code. The same list is in `boundary.json`, which `contexus link` in another repository reads to find the connections between the two. Calls made by tests are left out.', '');
  if (doors.length === 0) {
    lines.push('Nothing found: no HTTP routes or calls, no messages, no gRPC services in the code that was read.');
    return lines.join('\n') + '\n';
  }
  const table = (title: string, dir: string, kind: string, first: string, second: string) => {
    const rows = doors.filter(d => d.dir === dir && d.kind === kind);
    if (rows.length === 0) return;
    lines.push(`## ${title}`, '', `| ${first} | ${second} | Where | Note |`, '|---|---|---|---|');
    for (const l of new Set(rows.map(d => `| \`${cell(kind === 'http' ? d.text : d.key)}\` | \`${cell(d.member)}\` | ${where(d)} | ${cell(note(d))} |`))) lines.push(l);
    lines.push('');
  };
  table('HTTP routes served', 'serves', 'http', 'Route', 'Handled by');
  table('HTTP calls made', 'calls', 'http', 'Call', 'Made by');
  table('Messages consumed', 'serves', 'message', 'Message', 'Handled by');
  table('Messages published', 'calls', 'message', 'Message', 'Published by');
  table('Queues and topics read', 'serves', 'queue', 'Name', 'Read by');
  table('Queues and topics written', 'calls', 'queue', 'Name', 'Written by');
  table('gRPC services served', 'serves', 'grpc', 'Service', 'Implemented by');
  table('gRPC services called', 'calls', 'grpc', 'Service', 'Called by');
  table('WCF services served', 'serves', 'wcf', 'Contract', 'Implemented by');
  table('WCF services called', 'calls', 'wcf', 'Contract', 'Called by');
  return lines.join('\n') + '\n';
}

const MaxDoors = 50_000;

export function clean(s: string | null | undefined, max = 240): string {
  if (!s) return '';
  let out = '';
  for (const c of s) {
    if (out.length >= max) { out += '…'; break; }
    const code = c.charCodeAt(0);
    out += code < 32 || (code >= 127 && code < 160) ? ' ' : '`|[]<>'.includes(c) ? '_' : c;
  }
  return out.trim();
}

/** Reads a boundary.json. The file may come from a repository we do not control, so nothing in it is trusted. */
export function parse(text: string): Door[] {
  const doc = JSON.parse(text) as unknown;
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new SyntaxError('not a boundary file');
  const doors: Door[] = [];
  const str = (o: Record<string, unknown>, n: string) => (typeof o[n] === 'string' ? (o[n] as string) : null);
  for (const dir of ['serves', 'calls']) {
    const list = (doc as Record<string, unknown>)[dir];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (doors.length >= MaxDoors) return doors;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      const kind = str(o, 'kind');
      const key = clean(str(o, 'key'));
      if (!kind || !['http', 'message', 'queue', 'grpc', 'wcf'].includes(kind) || key.length === 0) continue;
      const line = typeof o.line === 'number' && Number.isInteger(o.line) ? o.line : null;
      const file = clean(str(o, 'file'));
      const host = clean(str(o, 'host'));
      const t = clean(str(o, 'text'));
      const does: Act[] = [];
      if (Array.isArray(o.does)) for (const item2 of o.does) {
        if (does.length >= MostActs) break;
        if (typeof item2 !== 'object' || item2 === null || Array.isArray(item2)) continue;
        const a = item2 as Record<string, unknown>;
        const what = str(a, 'what'), name = clean(str(a, 'name'));
        if (!what || !Whats.includes(what) || name.length === 0) continue;
        const op = clean(str(a, 'op'), 40), af = clean(str(a, 'file'));
        does.push({ what, name, op: op.length > 0 ? op : undefined, file: af.length > 0 ? af : undefined,
          line: typeof a.line === 'number' && Number.isInteger(a.line) ? a.line : undefined, inferred: a.inferred === true || undefined });
      }
      const door: Door = {
        dir, kind, key, text: t.length > 0 ? t : key, member: clean(str(o, 'member')), file: file.length > 0 ? file : null, line,
        via: clean(str(o, 'via'), 60), host: host.length > 0 ? host : null, partial: o.partial === true, inferred: o.inferred === true,
      };
      if (does.length > 0) { door.does = does; if (typeof o.does_more === 'number' && Number.isInteger(o.does_more) && o.does_more > 0) door.does_more = o.does_more; }
      if (o.reads_recorded === true) door.reads_recorded = true;
      if (Array.isArray(o.carries)) {
        const c = o.carries.filter((x): x is string => typeof x === 'string').map(x => clean(x, 120)).filter(x => x.length > 0).slice(0, 40);
        if (c.length > 0) { door.carries = c; if (typeof o.carries_more === 'number' && Number.isInteger(o.carries_more) && o.carries_more > 0) door.carries_more = o.carries_more; }
      }
      if (Array.isArray(o.handed_on)) {
        const h = o.handed_on.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x))
          .map(x => ({ to: clean(str(x, 'to'), 120), file: clean(str(x, 'file')) || undefined, line: typeof x.line === 'number' && Number.isInteger(x.line) ? x.line : undefined }))
          .filter(x => x.to.length > 0).slice(0, 8);
        if (h.length > 0) door.handed_on = h;
      }
      doors.push(door);
    }
  }
  return doors;
}
