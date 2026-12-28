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
  /** The classes in `carries` whose own members are the fields that come in: the message or the body, and what it inherits. The other classes are those of their members, one level down or more. */
  top?: string[];
  /** Where the whole object is given to code that was not followed. */
  handed_on?: { to: string; file?: string; line?: number }[];
  /** A member of what comes in whose name on the wire is written in the code: member -> wire name. */
  wire?: Record<string, string>;
  /**
   * For a handler of a message: where the code registers it for that message (bus.AddSubscription<Message, Handler>()),
   * each with the method the registration is written in and the line of the call itself. Only a registration the reader
   * recognised as one: a line that merely names the message and the handler together is not here.
   */
  registered?: Registration[];
  registered_more?: number;
  /** True when the reader that wrote the door records registrations: only then does an empty list say that none was seen. */
  registrations_recorded?: boolean;
  /** For a call: the fields of the body or message given there, and the fields read from the answer. `_open`: not seen whole. */
  sends?: string[]; sends_named?: string; sends_wire?: Record<string, string>; sends_open?: boolean; sends_type?: string;
  reads?: string[]; reads_open?: boolean;
  /** For a way in: the fields its handler reads from the body (where the reader has no types to go by), and what it answers with. */
  takes?: string[]; takes_open?: boolean;
  answers?: string[]; answers_named?: string; answers_wire?: Record<string, string>; answers_open?: boolean; answers_type?: string;
}

const FieldLists = ['sends', 'reads', 'takes', 'answers'] as const;
const FieldFlags = ['sends_open', 'reads_open', 'takes_open', 'answers_open'] as const;
const FieldWords = ['sends_named', 'sends_type', 'answers_named', 'answers_type'] as const;
const FieldMaps = ['sends_wire', 'answers_wire', 'wire'] as const;
const MostFields = 40;
// A field's name is a word of code: anything else (from a file another repository wrote, say) is not taken.
const fieldName = (x: unknown): x is string => typeof x === 'string' && /^[\w.$@-]{1,120}$/.test(x);
const typeName = (x: unknown): x is string => typeof x === 'string' && /^[\w.$<>,\[\]? -]{1,160}$/.test(x);

/** The fields of a contract from a reader's attrs or from another repository's file: only what has the right shape is taken. */
export function fieldsOf(a: Record<string, unknown>, dir: string): Partial<Door> {
  const out: Partial<Door> = {};
  const mine = (k: string) => dir === 'calls' ? /^(sends|reads)/.test(k) : !/^(sends|reads)/.test(k);
  for (const k of FieldLists) if (mine(k) && Array.isArray(a[k])) out[k] = [...new Set((a[k] as unknown[]).filter(fieldName))].sort(ordinal).slice(0, MostFields);
  for (const k of FieldFlags) if (mine(k) && a[k] === true && out[k.replace('_open', '') as typeof FieldLists[number]]) out[k] = true;
  for (const k of FieldWords) if (mine(k) && (k.endsWith('_type') ? typeName(a[k]) : a[k] === 'wire' || a[k] === 'declared') && out[k.split('_')[0] as 'sends' | 'answers']) out[k] = a[k] as string;
  for (const k of FieldMaps) {
    const v = a[k];
    if (!mine(k) || typeof v !== 'object' || v === null || Array.isArray(v)) continue;
    const pairs = Object.entries(v as Record<string, unknown>).filter(([n, w]) => fieldName(n) && fieldName(w)).sort((x, y) => ordinal(x[0], y[0])).slice(0, MostFields) as [string, string][];
    if (pairs.length > 0) out[k] = Object.fromEntries(pairs);
  }
  return out;
}

/** in: the method the registration is written in. how: the call that makes it (AddSubscription). when: the condition it is under. */
export interface Registration { in: string; file: string; line: number; how?: string; when?: string; inferred?: boolean }
const MostRegistrations = 4;

/** Registrations from a file another repository wrote: only what has the right shape is taken. */
function registrationsOf(o: Record<string, unknown>): Partial<Door> {
  const out: Partial<Door> = {};
  if (o.registrations_recorded === true) out.registrations_recorded = true;
  if (!Array.isArray(o.registered)) return out;
  const list: Registration[] = [];
  for (const x of o.registered) {
    if (list.length >= MostRegistrations) break;
    if (typeof x !== 'object' || x === null || Array.isArray(x)) continue;
    const r = x as Record<string, unknown>;
    const file = clean(typeof r.file === 'string' ? r.file : ''), line = typeof r.line === 'number' && Number.isInteger(r.line) && r.line > 0 ? r.line : null;
    if (file.length === 0 || line === null) continue;
    const how = clean(typeof r.how === 'string' ? r.how : '', 60), when = clean(typeof r.when === 'string' ? r.when : '', 160);
    list.push({ in: clean(typeof r.in === 'string' ? r.in : ''), file, line, how: how.length > 0 ? how : undefined, when: when.length > 0 ? when : undefined, inferred: r.inferred === true || undefined });
  }
  if (list.length > 0) { out.registered = list; if (typeof o.registered_more === 'number' && Number.isInteger(o.registered_more) && o.registered_more > 0) out.registered_more = o.registered_more; }
  return out;
}

/** what: uses (a member of the message or request), reads or writes (a table), publishes, enqueues, calls. */
export interface Act { what: string; name: string; op?: string; file?: string; line?: number; inferred?: boolean }
const MostActs = 24, Reach = 3, MostReached = 80;
const Whats = ['uses', 'reads', 'writes', 'publishes', 'enqueues', 'calls'];
const Effects: Record<string, string> = { writes_table: 'writes', reads_table: 'reads', publishes: 'publishes', enqueues: 'enqueues', calls_http: 'calls', calls_grpc: 'calls' };

/**
 * What the code behind a way in does, from the facts already read: the handler and what it calls, to three calls away.
 * "uses" are members of the message (or of the data classes the handler takes) that this code reads. A member handed
 * on as a whole object, or read by reflection or serialisation, is not seen: an empty list is not "nothing is read".
 * The same for every reader: what a reader does not record (member reads, say) is simply not in its facts, and
 * `reads` says whether it records them.
 */
function doesOf(facts: Facts, door: Edge, kind: string, from: Map<string, Edge[]>, ownerOf: Map<string, string>, reads: boolean): Partial<Door> {
  const start = typeof door.attrs.handler === 'string' ? door.attrs.handler : door.src;
  const depth = new Map<string, number>([[start, 0]]);
  const order = [start];
  // A route answered by a lambda written in a longer method: only the lambda's own lines are behind it.
  const lines = start === door.src && typeof door.attrs.body_lines === 'string' ? /^(\d+)-(\d+)$/.exec(door.attrs.body_lines) : null;
  const inBody = (e: Edge) => lines === null || e.src !== start || (e.line !== null && e.line >= Number(lines[1]) && e.line <= Number(lines[2]));
  const sorted = (id: string) => (from.get(id) ?? []).filter(e => !e.attrs.test && typeof e.attrs.unreachable !== 'string' && inBody(e)).sort((a, b) => ordinal(a.file, b.file) || (a.line ?? -1) - (b.line ?? -1) || ordinal(a.dst, b.dst));
  for (let i = 0; i < order.length && order.length < MostReached; i++) {
    const at = depth.get(order[i])!;
    if (at >= Reach) continue;
    for (const c of sorted(order[i])) {
      if (c.rel !== 'calls' && c.rel !== 'resolves_to') continue;
      const to = facts.entities.get(c.dst);
      if (to && to.file !== null && to.kind !== 'external' && !depth.has(c.dst)) { depth.set(c.dst, at + 1); order.push(c.dst); }
    }
  }
  // The classes that carry what comes in: the message, or the data classes the handler takes; then their bases and the classes of their members.
  const data = (type: string): boolean => {
    const t = facts.entities.get(type);
    return !!t && t.file !== null && DataKinds.has(t.kind) && !(from.get(type) ?? []).some(m => m.rel === 'has_member' && facts.entities.get(m.dst)?.kind === 'method');
  };
  const carried = new Set<string>(), tops = new Set<string>();
  const take = (type: string, level: number, top: boolean): void => {
    const t = facts.entities.get(type);
    if (level > 3 || !t || t.file === null) return;
    if (top) tops.add(type);
    if (carried.has(type)) return;
    carried.add(type);
    for (const x of from.get(type) ?? []) {
      if (x.rel === 'inherits') take(x.dst, level + 1, top);
      if (x.rel === 'has_member') for (const u of from.get(x.dst) ?? []) if (u.rel === 'uses_type' && data(u.dst)) take(u.dst, level + 1, false);
    }
  };
  if (reads) {
    if (kind === 'message' || kind === 'queue') take(door.dst, 0, true);
    // A route: the class its reader says the body is read into. A class the handler only uses (the services it is handed,
    // a command it makes from the request) is not what comes in, and where the reader does not say which class is, none is taken.
    else if (typeof door.attrs.body_type === 'string') take(door.attrs.body_type, 0, true);
  }
  const short = (name: string) => name.split('.').slice(-2).join('.');
  const uses: Act[] = [], effects: Act[] = [];
  for (const id of order)
    for (const e of sorted(id)) {
      const dst = facts.entities.get(e.dst);
      if (!dst) continue;
      const what = Effects[e.rel];
      if (e.rel === 'uses' && carried.has(ownerOf.get(e.dst) ?? '')) {
        if (!uses.some(a => a.name === short(dst.name))) uses.push({ what: 'uses', name: short(dst.name), file: e.file ?? undefined, line: e.line ?? undefined, inferred: e.provenance === 'inferred' || undefined });
      } else if (what && e.id !== door.id) {
        const name = e.rel === 'calls_http' && typeof e.attrs.text === 'string' ? e.attrs.text : dst.name;
        const op = typeof e.attrs.op === 'string' ? e.attrs.op : undefined;
        if (!effects.some(a => a.what === what && a.name === name && a.op === op))
          effects.push({ what, name, op, file: e.file ?? undefined, line: e.line ?? undefined, inferred: e.provenance === 'inferred' || undefined });
      }
    }
  const all = [...uses, ...effects];
  const out: Partial<Door> = {};
  if (all.length > 0) { out.does = all.slice(0, MostActs); if (all.length > MostActs) out.does_more = all.length - MostActs; }
  if (!reads) return out;
  out.reads_recorded = true;
  // What its own copy of the message carries: the members a sender may fill, read here or not.
  const members: string[] = [];
  for (const t of [...carried].sort(ordinal)) {
    const names = (from.get(t) ?? []).filter(m => m.rel === 'has_member').map(m => facts.entities.get(m.dst)).filter(m => m && (m.kind === 'property' || m.kind === 'field')).map(m => short(m!.name)).sort(ordinal);
    for (const n of names) if (!members.includes(n)) members.push(n);
  }
  const wire: Record<string, string> = {};
  for (const t of [...carried].sort(ordinal))
    for (const m of (from.get(t) ?? []).filter(m => m.rel === 'has_member').map(m => facts.entities.get(m.dst)))
      if (m && typeof m.attrs.wire_name === 'string' && fieldName(m.attrs.wire_name) && members.slice(0, MostCarried).includes(short(m.name))) wire[short(m.name).split('.').pop()!] = m.attrs.wire_name;
  if (Object.keys(wire).length > 0) out.wire = Object.fromEntries(Object.entries(wire).sort((a, b) => ordinal(a[0], b[0])));
  if (members.length > 0) { out.carries = members.slice(0, MostCarried); if (members.length > MostCarried) out.carries_more = members.length - MostCarried; }
  const top = [...tops].map(t => facts.entities.get(t)!.name.split('.').pop()!).sort(ordinal);
  if (members.length > 0 && top.length > 0) out.top = [...new Set(top)];
  // Given whole to a call that the walk above did not enter (another package, or more than three calls away): unknown from here on.
  const walked = new Set(order);
  const handed: { to: string; file?: string; line?: number }[] = [];
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => String(x)) : []);
  for (const id of order)
    for (const e of (from.get(id) ?? []).filter(e => e.rel === 'hands_on' && carried.has(e.dst) && !e.attrs.test && inBody(e)).sort((a, b) => ordinal(a.file, b.file) || (a.line ?? -1) - (b.line ?? -1))) {
      const followed = new Set(strings(e.attrs.to_ids).filter(i => walked.has(i)).map(i => { const m = facts.entities.get(i); return m ? m.name.split('(')[0].split('.').slice(-2).join('.') : ''; }));
      for (const name of strings(e.attrs.to).filter(n => !followed.has(n)).sort(ordinal))
        if (handed.length < MostHanded && !handed.some(a => a.to === name)) handed.push({ to: name, file: e.file ?? undefined, line: e.line ?? undefined });
    }
  if (handed.length > 0) out.handed_on = handed;
  return out;
}

const DataKinds = new Set(['class', 'record', 'struct', 'interface']);
const MostCarried = 40, MostHanded = 8;

export const Name = 'boundary.json';

const Rels: Record<string, string> = {
  serves_http: 'serves', consumes: 'serves', serves_grpc: 'serves',
  calls_http: 'calls', publishes: 'calls', calls_grpc: 'calls',
  serves_wcf: 'serves', calls_wcf: 'calls',
};

function doorKey(d: Door): string {
  return JSON.stringify([d.dir, d.kind, d.key, d.text, d.member, d.file, d.line, d.via, d.host, d.partial, d.inferred]);
}

/** Whether a reader records which members of an object the code reads. The .NET reader does; a store says so itself from schema 5 on. */
export function recordsReads(meta: Record<string, string> | undefined): boolean {
  if (!meta) return false;
  if (typeof meta.records === 'string') return meta.records.split(',').includes('member_reads');
  return meta.engine === 'dotnet';
}

export function doorsOf(facts: Facts, reads: boolean | ((e: Edge) => boolean) = false, registrations: boolean | ((e: Edge) => boolean) = false): Door[] {
  const seen = new Map<string, Door>();
  const from = new Map<string, Edge[]>();
  const ownerOf = new Map<string, string>();
  for (const e of facts.edges.values()) {
    (from.get(e.src) ?? from.set(e.src, []).get(e.src)!).push(e);
    if (e.rel === 'has_member' && !ownerOf.has(e.dst)) ownerOf.set(e.dst, e.src);
  }
  // Where a handler's class is registered for a message: by message and class.
  const registered = new Map<string, Edge[]>();
  for (const e of facts.edges.values())
    if (e.rel === 'subscribes' && !e.attrs.test && typeof e.attrs.subscriber === 'string' && e.file !== null && e.line !== null) {
      const k = `${e.dst}\n${e.attrs.subscriber}`;
      (registered.get(k) ?? registered.set(k, []).get(k)!).push(e);
    }
  for (const e of facts.edges.values()) {
    const d = doorOf(facts, e);
    if (!d) continue;
    if (e.rel === 'consumes' && d.kind === 'message' && (typeof registrations === 'function' ? registrations(e) : registrations)) {
      d.registrations_recorded = true;
      const all = (registered.get(`${e.dst}\n${ownerOf.get(e.src) ?? ''}`) ?? []).sort((a, b) => ordinal(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || ordinal(a.src, b.src));
      if (all.length > 0) {
        d.registered = all.slice(0, MostRegistrations).map(r => ({ in: facts.entities.get(r.src)?.name ?? '', file: r.file!, line: r.line!,
          how: typeof r.attrs.how === 'string' ? r.attrs.how : undefined, when: typeof r.attrs.when === 'string' ? r.attrs.when : undefined, inferred: r.provenance === 'inferred' || undefined }));
        if (all.length > MostRegistrations) d.registered_more = all.length - MostRegistrations;
      }
    }
    if (d.dir === 'serves') Object.assign(d, doesOf(facts, e, d.kind, from, ownerOf, typeof reads === 'function' ? reads(e) : reads));
    // One door from two edges keeps the fuller account.
    const had = seen.get(doorKey(d));
    const size = (x: Door) => (x.does?.length ?? 0) + (x.does_more ?? 0);
    if (!had || size(d) > size(had)) seen.set(doorKey(d), d);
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
    ...fieldsOf(e.attrs, dir),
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
    if (d.top && d.top.length > 0 && o.carries) o.top = d.top;
    if (d.handed_on && d.handed_on.length > 0) o.handed_on = d.handed_on;
    if (d.does && d.does.length > 0) { o.does = d.does; if (d.does_more) o.does_more = d.does_more; }
    if (d.registrations_recorded) o.registrations_recorded = true;
    if (d.registered && d.registered.length > 0) { o.registered = d.registered; if (d.registered_more) o.registered_more = d.registered_more; }
    for (const k of [...FieldLists, ...FieldFlags, ...FieldWords, ...FieldMaps]) if (d[k] !== undefined) o[k] = d[k];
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
    d.registered && d.registered.length > 0 ? `registered at ${d.registered.map(r => `${r.file}:${r.line}`).join(', ')}${d.registered_more ? ` and ${d.registered_more} more` : ''}` : null,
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
      Object.assign(door, fieldsOf(o, dir));
      if (dir === 'serves') Object.assign(door, registrationsOf(o));
      if (Array.isArray(o.carries)) {
        const c = o.carries.filter((x): x is string => typeof x === 'string').map(x => clean(x, 120)).filter(x => x.length > 0).slice(0, 40);
        if (c.length > 0) { door.carries = c; if (typeof o.carries_more === 'number' && Number.isInteger(o.carries_more) && o.carries_more > 0) door.carries_more = o.carries_more; }
        const top = Array.isArray(o.top) ? o.top.filter((x): x is string => typeof x === 'string').map(x => clean(x, 120)).filter(x => x.length > 0).slice(0, 10) : [];
        if (c.length > 0 && top.length > 0) door.top = top;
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
