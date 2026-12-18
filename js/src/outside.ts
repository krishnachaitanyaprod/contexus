import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { Door, json as doorsJson, parse as parseDoors, Name as BoundaryName } from './boundary.js';
import { ordinal, plural } from './facts.js';
import * as linker from './linker.js';
import { openReadOnly } from './sqlite.js';

// The calls nothing in the repository answers, and which of them are still open after link and link --external.
export interface Suggestion { where: string; why: string; serves: number }
export interface OpenTarget { kind: string; target: string; label: string; calls: Door[]; suggestions: Suggestion[] }

export const CalledName = 'outside.json';
export const LinkedName = 'linked.json';

/** By what it calls and who calls it, not by line: lines move when the file is edited. */
export function key(d: Door): string {
  return `${d.kind}\t${d.key}\t${d.host ?? ''}\t${d.file ?? ''}\t${d.member}`;
}

function cache(outDir: string): string {
  const dir = join(outDir, 'cache');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.gitignore'), '*\n');
  return dir;
}

export function write(outDir: string, calls: Door[]): void {
  writeFileSync(join(cache(outDir), CalledName), doorsJson(calls));
}

export function writeLinked(outDir: string, answered: Door[]): void {
  writeFileSync(join(cache(outDir), LinkedName), JSON.stringify([...new Set(answered.map(key))].sort(ordinal)));
}

function linked(ctx: string): Set<string> {
  const path = join(ctx, 'cache', LinkedName);
  try {
    const v = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as unknown) : [];
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}

export function called(root: string): Door[] {
  const ctx = join(root, '.ctx');
  try {
    const cached = join(ctx, 'cache', CalledName);
    if (existsSync(cached)) return parseDoors(readFileSync(cached, 'utf8')).filter(d => d.dir === 'calls');
    const own = join(ctx, BoundaryName);
    if (existsSync(own)) return linker.notServedHere(parseDoors(readFileSync(own, 'utf8')));
  } catch { /* unreadable: nothing known */ }
  return [];
}

/** Services are listed, but `link` has not matched them with the calls `index` found last. */
export function unmatched(root: string): boolean {
  const dir = join(resolve(root), '.ctx', 'cache');
  if (linker.listed(root) === 0) return false;
  const l = join(dir, LinkedName), c = join(dir, CalledName);
  if (!existsSync(l)) return true;
  return existsSync(c) && statSync(l).mtimeMs < statSync(c).mtimeMs;
}

export const RunLinkFirst = 'Services are listed in .ctx/services.txt but not matched since the last index: run contexus link, and what they answer is no longer open.';

export const HowToAnswer = 'Say once where each one is: contexus link <git address or folder>. One outside the system (a payment provider, say): ' +
  'contexus link --external <host, service, messages or queues>.';

export function open(root: string): OpenTarget[] {
  root = resolve(root);
  const ctx = join(root, '.ctx');
  const done = linked(ctx);
  const external = linker.externals(ctx);
  const groups = new Map<string, Door[]>();
  for (const c of called(root)) {
    if (done.has(key(c))) continue;
    const g = group(c);
    const k = `${g.kind}\u0000${g.target}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(c);
  }
  const out: OpenTarget[] = [];
  for (const [k, calls] of groups) {
    const [kind, target] = k.split('\u0000');
    if (external.has(target.toLowerCase())) continue;
    const unique = new Map<string, Door>();
    for (const c of calls) if (!unique.has(key(c))) unique.set(key(c), c);
    out.push({ kind, target, label: labelOf(kind, target), calls: [...unique.values()].sort((a, b) => ordinal(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0)), suggestions: [] });
  }
  out.sort((a, b) => order(a.kind) - order(b.kind) || b.calls.length - a.calls.length || ordinal(a.target, b.target));
  suggest(root, out);
  return out;
}

export function targetOf(d: Door): string {
  return group(d).target;
}

function group(d: Door): { kind: string; target: string } {
  if (d.kind === 'http') return { kind: 'http', target: d.host && d.host.length > 0 ? d.host.toLowerCase() : 'no-host' };
  if (d.kind === 'grpc' || d.kind === 'wcf') return { kind: d.kind, target: d.key };
  if (d.kind === 'queue') return { kind: 'queue', target: 'queues' };
  return { kind: 'message', target: 'messages' };
}

function order(kind: string): number {
  return ({ http: 0, grpc: 1, wcf: 2, message: 3 } as Record<string, number>)[kind] ?? 4;
}

function labelOf(kind: string, target: string): string {
  if (kind === 'http') return target === 'no-host' ? 'HTTP calls whose host is not in the code' : `HTTP calls to host \`${target}\``;
  if (kind === 'grpc') return `gRPC service \`${target}\``;
  if (kind === 'wcf') return `WCF service \`${target}\``;
  if (kind === 'message') return 'Messages published that nothing here consumes';
  return 'Queues and topics written that nothing here reads';
}

export function what(d: Door): string {
  return d.kind === 'http' ? d.text : d.key;
}

function alike(a: string, b: string): boolean {
  return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
}

export function rel(root: string, folder: string): string {
  return relative(root, folder).replace(/\\/g, '/');
}

function looksLikeCode(folder: string, depth = 0): boolean {
  if (depth > 3) return false;
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return false; }
  for (const e of entries) if (e.isFile() && (e.name === 'package.json' || /\.(sln|slnx|csproj|vbproj)$/i.test(e.name))) return true;
  for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.') && looksLikeCode(join(folder, e.name), depth + 1)) return true;
  return false;
}

/** Docker Compose services built from a folder outside the repository. */
function composed(root: string): { service: string; folder: string; file: string }[] {
  const path = join(root, '.ctx', 'store.db');
  const found: { service: string; folder: string; file: string }[] = [];
  if (!existsSync(path)) return found;
  try {
    const db = openReadOnly(path);
    try {
      const rows = db.prepare("SELECT name, file, json_extract(attrs, '$.build_context') AS ctx FROM entities WHERE kind = 'compose_service' AND json_extract(attrs, '$.build_context') LIKE '../%'").all() as { name: string; file: string | null; ctx: string | null }[];
      for (const r of rows) if (r.ctx && existsSync(resolve(root, r.ctx))) found.push({ service: r.name, folder: rel(root, resolve(root, r.ctx)), file: r.file ?? 'a compose file' });
    } finally { db.close(); }
  } catch { /* no such table or column */ }
  return found;
}

function suggest(root: string, questions: OpenTarget[]): void {
  if (questions.length === 0) return;
  const listedFolders = linker.listedFolders(root);
  const comp = composed(root);
  const parent = dirname(root);
  let siblings: string[] = [];
  try {
    siblings = readdirSync(parent, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.') && join(parent, d.name) !== root)
      .map(d => join(parent, d.name)).sort(ordinal).slice(0, 500);
  } catch { siblings = []; }
  const contexts = new Map<string, Door[]>();
  for (const s of siblings) {
    const file = join(s, '.ctx', BoundaryName);
    try { if (existsSync(file)) contexts.set(s, parseDoors(readFileSync(file, 'utf8')).filter(d => d.dir === 'serves')); } catch { /* not readable */ }
  }
  for (const q of questions) {
    const found: Suggestion[] = [];
    for (const [folder, serves] of contexts) {
      const n = q.calls.filter(c => serves.some(s => s.kind === c.kind && linker.score(c, s) >= 0)).length;
      if (n > 0) found.push({ where: rel(root, folder), why: `its own context serves ${q.calls.length === 1 ? 'this call' : n === q.calls.length ? `all ${n} of these calls` : `${n} of these ${q.calls.length} calls`}`, serves: n });
    }
    const name = q.kind === 'http' && q.target !== 'no-host' ? q.target.replace(/:\d+$/, '') : q.kind === 'grpc' || q.kind === 'wcf' ? q.target.slice(q.target.lastIndexOf('.') + 1) : null;
    if (name !== null) {
      const letters = linker.letters(name);
      for (const c of comp.filter(c => alike(linker.letters(c.service), letters)))
        found.push({ where: c.folder, why: `${c.file} builds the service \`${c.service}\` from it`, serves: 0 });
      for (const s of siblings.filter(s => !contexts.has(s) && alike(linker.letters(basename(s)), letters) && looksLikeCode(s)))
        found.push({ where: rel(root, s), why: `it is named like the ${q.kind === 'http' ? 'host' : 'service'} and has no context of its own yet`, serves: 0 });
    }
    const best = new Map<string, Suggestion>();
    for (const f of found) {
      if (listedFolders.has(resolve(root, f.where))) continue;
      const cur = best.get(f.where);
      if (!cur || f.serves > cur.serves) best.set(f.where, f);
    }
    q.suggestions.push(...[...best.values()].sort((a, b) => b.serves - a.serves || ordinal(a.where, b.where)).slice(0, 3));
  }
}

export function print(out: (s: string) => void, list: OpenTarget[], indent = '  '): void {
  for (const q of list) {
    const whats = [...new Set(q.calls.map(what))];
    const examples = q.kind === 'message' || q.kind === 'queue' ? `: ${whats.slice(0, 4).join(', ')}${whats.length > 4 ? ', …' : ''}` : '';
    out(`${indent}- ${q.label} (${plural(q.calls.length, 'call')}${examples})`);
    for (const s of q.suggestions) out(`${indent}    perhaps ${s.where}: ${s.why}`);
  }
}

export function toJson(list: OpenTarget[]): object[] {
  return list.map(q => ({
    kind: q.kind, target: q.target, label: q.label.replace(/`/g, ''),
    calls: q.calls.map(c => ({ call: what(c), member: c.member, file: c.file, line: c.line })),
    suggestions: q.suggestions.map(s => ({ where: s.where, why: s.why, serves: s.serves })),
  }));
}
