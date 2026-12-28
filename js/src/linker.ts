import * as contract from './contract.js';
import * as harvest from './harvest.js';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';

import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Door, Name as BoundaryName, parse as parseDoors, clean, json as doorsJson } from './boundary.js';
import { ordinal } from './facts.js';
import * as routes from './routes.js';
import * as outside from './outside.js';
import * as gitSafe from './git.js';
import * as place from './place.js';

// `contexus link`: matches this repository's calls with the services listed in .ctx/services.txt.
// Only each service's committed .ctx/boundary.json is fetched, never its code.
export class LinkError extends Error {}

export const ListName = 'services.txt';
export const PageName = 'neighbours.md';
export const LinksName = 'links.json';
export const IgnoreNeighbours = "# Written by `contexus link` from the other services' context: it changes when they do, not when this code does.\nneighbours.md\nlinks.json\n";

/** boundary: a hash of the doors as read, so a later reader can tell whether that side has changed since the link was made. */
interface Service { name: string; source: string; at: string | null; doors: Door[]; problem: string | null; self: boolean; boundary?: string; folder?: boolean }
interface Hit { from: Service; call: Door; to: Service; serve: Door; exact: boolean; /** The host the call goes to, when it names none of the services matched: the path alone agrees. */ otherHost?: string }

export interface LinkResult { page: string; listed: number; read: number; outgoing: number; incoming: number; unmatched: number; problems: string[]; external: number }

/** Set by cli.ts, so this file does not depend on the reader. */
export type FolderReader = (folder: string, log: (s: string) => void) => Promise<Door[] | null>;
let readFolderCode: FolderReader | null = null;
export function useFolderReader(reader: FolderReader): void { readFolderCode = reader; }

export async function run(root: string, add: string[], log: (s: string) => void): Promise<LinkResult> {
  place.check(root, 'write');
  root = resolve(root);
  const ctx = join(root, '.ctx');
  const own = join(ctx, BoundaryName);
  if (!existsSync(own)) throw new LinkError(`${own} is not there: run \`contexus index\` in this repository first`);
  const list = entries(join(ctx, ListName), add);
  if (list.length === 0)
    throw new LinkError(`no other services are listed. Name them once, for example:\n  contexus link https://github.com/your-org/payments ../shipping\nThey are kept in .ctx/${ListName}.`);
  let doors: Door[];
  const ownText = readFileSync(own, 'utf8');
  try { doors = parseDoors(ownText); }
  catch (e) { throw new LinkError(`.ctx/${BoundaryName} of this repository is not readable (${(e as Error).message}): run \`contexus index\` again`); }
  const self: Service = { name: basename(root), source: 'this repository', at: null, doors, problem: null, self: true, boundary: hash(ownText) };
  const services: Service[] = [self];
  for (const entry of list) {
    log(`  ${redactAddress(entry)}`);
    const service = await fetchService(root, entry, new Set(services.map(s => s.name.toLowerCase())), log);
    if (service.problem !== null) log(`    not read: ${service.problem}`);
    services.push(service);
  }
  const { hits, unmatched } = match(services);
  outside.writeLinked(ctx, hits.filter(h => h.from.self && !h.to.self).map(h => h.call));
  const page = join(ctx, PageName);
  const external = externals(ctx);
  writeFileSync(page, pageText(self, services, hits, unmatched, external));
  writeFileSync(join(ctx, LinksName), linksJson(services, hits, unmatched));
  ignore(ctx);
  return {
    page, listed: list.length, read: services.filter(s => !s.self && s.problem === null).length,
    outgoing: hits.filter(h => h.from.self).length, incoming: hits.filter(h => h.to.self).length, unmatched: unmatched.length,
    problems: services.filter(s => s.problem !== null).map(s => `${s.name}: ${s.problem}`),
    external: unmatched.filter(d => external.has(outside.targetOf(d).toLowerCase())).length,
  };
}

const ExternalWord = 'external ';
/** The list of other services, made empty with what it is for when there is none: for `contexus init`. True when it was made. */
export function ensureList(root: string): boolean {
  const path = join(resolve(root), '.ctx', ListName);
  if (existsSync(path)) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ListHeader);
  return true;
}

const OutsideHeader = '# Called by this repository but outside the system';
const ListHeader = '# The other services of the system this repository belongs to: one git address or folder per line.\n# `contexus link` reads the .ctx/boundary.json each of them has committed.\n';

function externalOf(line: string): string | null {
  if (!line.toLowerCase().startsWith(ExternalWord)) return null;
  const t = line.slice(ExternalWord.length).trim();
  return t.length > 0 ? t : null;
}

function bare(raw: string): string {
  const line = raw.trim();
  return line.startsWith('- ') ? line.slice(2).trim() : line;
}

function entries(listPath: string, add: string[]): string[] {
  const out: string[] = [];
  const has = (x: string) => out.some(e => e.toLowerCase() === x.toLowerCase());
  if (existsSync(listPath))
    for (const raw of readFileSync(listPath, 'utf8').split('\n')) {
      const line = bare(raw);
      if (externalOf(line) !== null) continue;
      if (line.length > 0 && !line.startsWith('#') && !has(line)) out.push(line);
    }
  const added: string[] = [];
  for (const a of add.map(x => x.trim())) if (a.length > 0 && !has(a) && !added.some(x => x.toLowerCase() === a.toLowerCase())) added.push(a);
  if (added.length === 0) return out;
  let text = existsSync(listPath) ? readFileSync(listPath, 'utf8') : ListHeader;
  if (!text.endsWith('\n')) text += '\n';
  mkdirSync(join(listPath, '..'), { recursive: true });
  const at = text.indexOf(OutsideHeader);
  const lines = added.join('\n') + '\n';
  writeFileSync(listPath, at >= 0 ? text.slice(0, at) + lines + text.slice(at) : text + lines);
  return [...out, ...added];
}

export function externals(ctx: string): Set<string> {
  const path = join(ctx, ListName);
  if (!existsSync(path)) return new Set();
  return new Set(readFileSync(path, 'utf8').split('\n').map(bare).map(externalOf).filter((x): x is string => x !== null).map(x => x.toLowerCase()));
}

/** Marks places as outside the system: kept in services.txt, so they are not asked about again. */
export function markExternal(root: string, targets: string[]): string[] {
  const ctx = join(resolve(root), '.ctx');
  if (!existsSync(ctx)) throw new LinkError(`${ctx} is not there: run \`contexus index\` in this repository first`);
  const known = externals(ctx);
  const added: string[] = [];
  for (const t of targets.map(x => clean(x.trim(), 200))) {
    if (t.length === 0 || t.includes(' ') || known.has(t.toLowerCase())) continue;
    known.add(t.toLowerCase());
    added.push(t);
  }
  if (added.length === 0) return added;
  const path = join(ctx, ListName);
  let text = existsSync(path) ? readFileSync(path, 'utf8') : ListHeader;
  if (!text.endsWith('\n')) text += '\n';
  if (!text.includes(OutsideHeader)) text += OutsideHeader + ' (not asked about again):\n';
  writeFileSync(path, text + added.map(t => ExternalWord + t).join('\n') + '\n');
  return added;
}

export function listed(root: string): number {
  return entries(join(resolve(root), '.ctx', ListName), []).length;
}

export async function serves(root: string, entry: string, log: (s: string) => void): Promise<{ serves: Door[] | null; problem: string | null }> {
  const s = await fetchService(resolve(root), entry.trim(), new Set(), log);
  return s.problem !== null ? { serves: null, problem: s.problem } : { serves: s.doors.filter(d => d.dir === 'serves'), problem: null };
}

const read = new Map<string, Service>();

export function listedFolders(root: string): Set<string> {
  const set = new Set<string>();
  for (const e of entries(join(root, '.ctx', ListName), []))
    if (!Url.test(e) && !ScpLike.test(e)) set.add(resolve(root, e));
  return set;
}

export function notServedHere(doors: Door[]): Door[] {
  return match([{ name: 'self', source: 'this repository', at: null, doors, problem: null, self: true }]).unmatched;
}

const Url = /^(https|ssh):\/\/[A-Za-z0-9._~%+@:/\-]+$/;
const ScpLike = /^[A-Za-z0-9._\-]+@[A-Za-z0-9.\-]+:[A-Za-z0-9._~+/\-]+$/;
const HostAndPath = /^[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)+\/[A-Za-z0-9._~+/\-]+$/;

function redactAddress(address: string): string {
  return address.replace(/\/\/[^/@]*@/g, '//');
}

/** Only https and ssh addresses are handed to git. */
export function gitAddress(entry: string): string | null {
  if (entry.startsWith('-')) return null;
  if (Url.test(entry) || ScpLike.test(entry)) return entry;
  return HostAndPath.test(entry) ? 'https://' + entry : null;
}

function nameOf(entry: string, taken: Set<string>): string {
  let s = entry.replace(/[/\\]+$/, '');
  if (s.toLowerCase().endsWith('.git')) s = s.slice(0, -4);
  let name = clean(s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'), s.lastIndexOf(':')) + 1), 80);
  if (name.length === 0) name = 'service';
  let unique = name;
  for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name}-${n}`;
  return unique;
}

async function fetchService(root: string, entry: string, taken: Set<string>, log: (s: string) => void): Promise<Service> {
  const name = nameOf(entry, taken);
  const known = read.get(root + '\n' + entry);
  if (known) return { ...known, name };
  const service = await fetchOnce(root, entry, name, log);
  if (service.problem === null) read.set(root + '\n' + entry, service);
  return service;
}

async function fetchOnce(root: string, entry: string, name: string, log: (s: string) => void): Promise<Service> {
  const source = clean(redactAddress(entry));
  const failed = (why: string, at: string | null = null): Service => ({ name, source, at, doors: [], problem: why, self: false });
  let text: string;
  let at: string | null;
  let local = false;
  try {
    // Something written as an address is never looked up as a folder.
    const folder = Url.test(entry) || ScpLike.test(entry) ? null : resolve(root, entry);
    if (folder !== null && existsSync(folder) && statSync(folder).isDirectory()) {
      const file = join(folder, '.ctx', BoundaryName);
      if (!existsSync(file)) {
        // A folder with no context of its own is read here as code. The list is kept in git, so a repository can
        // carry any line: one that names this repository, a folder above it, the home folder or a folder that is not
        // a project would have every file under it read.
        const not = notOneService(root, folder);
        if (not !== null) return failed(not);
        const r = await readFolder(root, folder, log);
        return r.doors === null ? failed(r.problem!) : { name, source, at: 'its code, read here (it has no context of its own; kept in .ctx/cache/)', doors: r.doors, problem: null, self: false };
      }
      text = readFileSync(file, 'utf8');
      local = true;
      // Which revision of the neighbour this is about: its commit, and whether its context is as committed there.
      const head = git(folder, ['rev-parse', 'HEAD']);
      const dirty = head?.code === 0 ? git(folder, ['status', '--porcelain', '--', '.ctx/' + BoundaryName]) : null;
      at = head?.code === 0 ? `folder on this machine at commit ${head.out.trim().slice(0, 12)}${dirty?.out.trim() ? ', its context not committed there' : ''}` : 'folder on this machine, not in git';
    } else {
      const address = gitAddress(entry);
      if (address === null) return failed('it is neither a folder here nor an https or ssh git address');
      const got = fetchGit(address);
      if (got.json === null) return failed(got.problem ?? 'it could not be fetched');
      text = got.json;
      at = `commit ${got.commit}`;
    }
  } catch (e) {
    return failed((e as Error).message);
  }
  try { return { name, source, at, doors: parseDoors(text), problem: null, self: false, boundary: hash(text), folder: local }; }
  catch (e) { return failed(`its .ctx/boundary.json is not readable (${clean((e as Error).message)})`, at); }
}

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Why a folder without a context is not read as one service's code, or null when it may be. */
export function notOneService(root: string, folder: string): string | null {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const f = real(folder), r = real(root), h = real(homedir());
  const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
  if (f === r) return 'it is this repository itself';
  if (holds(f, r)) return 'it is a folder that holds this repository, not one service: nothing under it was read';
  if (holds(f, h)) return 'it is the home folder or a folder above it, not one service: nothing under it was read';
  let names: string[];
  try { names = readdirSync(f); } catch { return 'it could not be opened'; }
  const project = names.some(n => n === '.git' || n === 'package.json' || n === 'pnpm-workspace.yaml' || /\.(sln|slnx|csproj|vbproj)$/i.test(n));
  return project ? null : 'it has no .ctx/boundary.json and is not a project folder (no .git, package.json, solution or project file at its top): nothing under it was read';
}

/** Read from the folder's code and cached in .ctx/cache/services/: nothing is written into the folder. */
async function readFolder(root: string, folder: string, log: (s: string) => void): Promise<{ doors: Door[] | null; problem: string | null }> {
  const cacheDir = join(root, '.ctx', 'cache', 'services');
  const n = letters(basename(folder)) || 'service';
  const prefix = `${n.slice(0, 40)}-${hash(resolve(folder)).slice(0, 8)}-`;
  const file = join(cacheDir, prefix + hash(state(folder)).slice(0, 16) + '.json');
  try { if (existsSync(file)) return { doors: parseDoors(readFileSync(file, 'utf8')), problem: null }; } catch { /* read again */ }
  if (dotnetOnly(folder) && harvest.program('dotnet') === null) return { doors: null, problem: `it has no .ctx/boundary.json and holds .NET code, and ${harvest.dotnetMissing()}` };
  if (!readFolderCode) return { doors: null, problem: 'it has no .ctx/boundary.json' };
  log('    it has no context of its own: reading its code here, from the source files (nothing is written into it)');
  let doors: Door[] | null;
  try { doors = await readFolderCode(folder, s => log('    ' + s)); }
  catch (e) { return { doors: null, problem: `its code could not be read (${clean((e as Error).message)})` }; }
  if (doors === null) return { doors: null, problem: 'it has no .ctx/boundary.json and no code that is read here' };
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(root, '.ctx', 'cache', '.gitignore'), '*\n');
  for (const old of readdirSync(cacheDir).filter(f => f.startsWith(prefix) && f.endsWith('.json'))) rmSync(join(cacheDir, old), { force: true });
  writeFileSync(file, doorsJson(doors));
  return { doors, problem: null };
}

function dotnetOnly(folder: string): boolean {
  try {
    const names = readdirSync(folder);
    return !names.includes('package.json') && names.some(n => /\.(sln|slnx|csproj|vbproj)$/i.test(n));
  } catch { return false; }
}

/** Cache key: the commit and uncommitted changes, or else the sizes and times of the files. */
function state(folder: string): string {
  const head = git(folder, ['rev-parse', 'HEAD']);
  const status = git(folder, ['--no-optional-locks', 'status', '--porcelain']);
  if (head && head.code === 0 && status && status.code === 0) return head.out.trim() + '\n' + status.out;
  const lines: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > 12 || lines.length > 20_000) return;
    let list;
    try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) visit(join(dir, e.name), depth + 1); }
      else if (/\.(ts|tsx|js|jsx|mjs|cjs|json|vue|svelte)$/i.test(e.name)) {
        try { const s = statSync(join(dir, e.name)); lines.push(`${join(dir, e.name)} ${s.size} ${s.mtimeMs}`); } catch { /* gone */ }
      }
    }
  };
  visit(folder, 0);
  return lines.sort().join('\n');
}

/** Only .ctx/boundary.json, through a clone with no file contents and no checkout, with the git access the user already has. */
export function fetchGit(address: string): { json: string | null; commit: string | null; problem: string | null } {
  const dir = join(tmpdir(), 'contexus', 'link', randomUUID().replace(/-/g, ''));
  try {
    mkdirSync(join(dir, '..'), { recursive: true });
    const clone = git(null, ['-c', 'protocol.ext.allow=never', 'clone', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout', '--', address, dir]);
    if (clone === null) return { json: null, commit: null, problem: 'git could not be started: it has to be installed to fetch from an address' };
    if (clone.code !== 0) return { json: null, commit: null, problem: 'git could not fetch it: ' + clean(redactAddress(lastLine(clone.err))) };
    const show = git(dir, ['show', `HEAD:.ctx/${BoundaryName}`]);
    if (!show || show.code !== 0)
      return { json: null, commit: null, problem: 'its default branch has no .ctx/boundary.json: run `contexus index` in that repository and commit the .ctx folder, or give the folder it is checked out in on this machine' };
    const head = git(dir, ['rev-parse', '--short', 'HEAD']);
    return { json: show.out, commit: clean(head && head.code === 0 ? head.out.trim() : 'unknown', 20), problem: null };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* a temp folder left behind */ }
  }
}

function lastLine(text: string): string {
  return text.split('\n').map(l => l.trim()).filter(l => l.length > 0).pop() ?? 'no message';
}

function git(cwd: string | null, args: string[]): { code: number; out: string; err: string } | null {
  const r = spawnSync('git', gitSafe.args(cwd, args, false), {
    cwd: cwd ?? undefined, encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 28,
    // Never stop to ask for a password: a repository the user cannot reach is reported, not waited on.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') return null;
  if (r.error) return { code: -1, out: '', err: r.error.message };
  return { code: r.status ?? -1, out: r.stdout ?? '', err: r.stderr ?? '' };
}

function ignore(ctx: string): void {
  const path = join(ctx, '.gitignore');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const has = (name: string) => text.split('\n').some(l => l.trim() === name);
  const end = text.length > 0 && !text.endsWith('\n') ? '\n' : '';
  if (!has(PageName)) writeFileSync(path, text + end + IgnoreNeighbours);
  else if (!has(LinksName)) writeFileSync(path, text + end + LinksName + '\n');
}

/**
 * The same matches as the page, as data for the retrieval layer: which calls of this repository another one answers
 * (out), which of its routes and messages another one uses (in), and the commit of each neighbour's context.
 */
/**
 * The links of a revision of the past, worked out from doors that are given: this repository's as that revision had
 * them, and each neighbour's as its own context had them at the commit named in `at`. Matched as `link` matches.
 */
export function linksBetween(name: string, own: Door[], others: { name: string; source: string; at: string; doors: Door[] }[]): string {
  const services: Service[] = [{ name, source: 'this repository', at: null, doors: own, problem: null, self: true },
    ...others.map(o => ({ ...o, problem: null, self: false }))];
  const { hits, unmatched } = match(services);
  return linksJson(services, hits, unmatched);
}

function linksJson(services: Service[], hits: Hit[], unmatched: Door[]): string {
  const side = (d: Door) => ({ key: d.key, text: d.text, member: d.member, file: d.file, line: d.line, inferred: d.inferred || undefined });
  const links: object[] = [];
  for (const h of hits) {
    if (h.from.self === h.to.self) continue;
    const out = h.from.self;
    const other = out ? h.to : h.from;
    // What the other side's code does with it, as its boundary file says: carried, not worked out here.
    const theirs = out ? h.serve : h.call;
    links.push({ dir: out ? 'out' : 'in', kind: h.call.kind, exact: h.exact, ...(h.otherHost ? { host_names_another: h.otherHost } : {}), here: side(out ? h.call : h.serve),
      there: { service: other.name, ...side(theirs), ...(theirs.does?.length ? { does: theirs.does, does_more: theirs.does_more } : {}),
        ...(theirs.reads_recorded ? { reads_recorded: true } : {}), ...(theirs.carries?.length ? { carries: theirs.carries, carries_more: theirs.carries_more } : {}),
        ...(theirs.handed_on?.length ? { handed_on: theirs.handed_on } : {}),
        // Where the other side registers its handler for the message, as its boundary file says; and whether its reader records that at all.
        ...(theirs.registrations_recorded ? { registrations_recorded: true } : {}), ...(theirs.registered?.length ? { registered: theirs.registered, registered_more: theirs.registered_more } : {}) },
      // The fields each side's reader saw, side by side: what differs, how names were compared, what was not seen.
      ...(fieldsSaid(h).length > 0 ? { fields: fieldsSaid(h) } : {}) });
  }
  return JSON.stringify({
    format: 1,
    // What each side's doors were when this was made: a reader compares them with the doors as they are, and says when a side has moved.
    made_from: services.find(s => s.self)?.boundary ?? null,
    services: services.filter(s => !s.self).map(s => ({ name: s.name, source: s.source, at: s.at, boundary: s.boundary, folder: s.folder || undefined, problem: s.problem ?? undefined })),
    links, unmatched: unmatched.map(d => ({ kind: d.kind, ...side(d) })),
  }, null, 1) + '\n';
}

const fieldsSaid = (h: { call: Door; serve: Door }): string[] => contract.sentences(contract.compare(h.call, h.serve));
const fieldLines = (h: { call: Door; serve: Door }): string => fieldsSaid(h).map(s => `\n  - fields: ${s}`).join('');
const short = (name: string) => name.slice(name.lastIndexOf('.') + 1);
export const letters = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export function score(call: Door, serve: Door): number {
  if (call.kind === 'http') return routes.match(call.key, serve.key, serve.partial);
  if (call.kind === 'queue') return call.key.toLowerCase() === serve.key.toLowerCase() ? 1 : -1;
  return call.key === serve.key ? 1 : -1;
}

export function possible(call: Door, serve: Door): boolean {
  if (call.kind === 'http') return routes.endsWith(call.key, serve.key);
  if (call.kind === 'queue') return false;
  return short(call.key) === short(serve.key);
}

function match(services: Service[]): { hits: Hit[]; unmatched: Door[] } {
  const hits: Hit[] = [];
  const unmatched: Door[] = [];
  const servesByKind = new Map<string, { service: Service; door: Door }[]>();
  for (const s of services) for (const d of s.doors.filter(x => x.dir === 'serves')) (servesByKind.get(d.kind) ?? servesByKind.set(d.kind, []).get(d.kind)!).push({ service: s, door: d });
  for (const from of services)
    for (const call of from.doors.filter(d => d.dir === 'calls')) {
      const candidates = servesByKind.get(call.kind) ?? [];
      let scored = candidates.map(x => ({ ...x, score: score(call, x.door) })).filter(x => x.score >= 0);
      if (scored.some(x => x.service === from)) continue;
      let exact = scored.length > 0;
      if (!exact) scored = candidates.filter(x => x.service !== from && possible(call, x.door)).map(x => ({ ...x, score: 0 }));
      let otherHost: string | undefined;
      if (call.host !== null) {
        const host = letters(call.host);
        const named = scored.filter(x => { const n = letters(x.service.name); return n.length >= 3 && host.includes(n); });
        if (named.length > 0) scored = named;
        // http://inventory.internal/items matched to a service that is not named inventory, because it too serves /items:
        // the same path on another host is not the same route. Kept, and said to be only possible, with the host.
        else if (scored.length > 0 && /[a-z]/i.test(call.host) && !/^(localhost|host\.docker\.internal|example\.(com|org|net))$|\{|\}|^\[|^\d+(\.\d+){3}$/i.test(call.host.replace(/:\d+$/, ''))) { exact = false; otherHost = call.host; }
      }
      const best: typeof scored = [];
      for (const s of new Set(scored.map(x => x.service))) {
        const g = scored.filter(x => x.service === s);
        const max = Math.max(...g.map(y => y.score));
        best.push(...g.filter(y => y.score === max));
      }
      for (const b of best) hits.push({ from, call, to: b.service, serve: b.door, exact, ...(otherHost ? { otherHost } : {}) });
      if (best.length === 0 && from.self) unmatched.push(call);
    }
  return { hits, unmatched };
}

const MaxLines = 300;

export function label(d: Door): string {
  if (d.kind === 'http') return `\`${d.text}\``;
  if (d.kind === 'message') return `message \`${d.key}\``;
  if (d.kind === 'queue') return `queue or topic \`${d.key}\``;
  if (d.kind === 'wcf') return `WCF service \`${d.key}\``;
  return `gRPC service \`${d.key}\``;
}

function site(d: Door, s: Service): string {
  return `\`${d.member.length > 0 ? d.member : '?'}\`` + (d.file === null ? '' : ` (\`${d.file}:${d.line}\`${s.self ? '' : ` in ${s.name}`})`) +
    (d.registered?.length ? `, registered at ${d.registered.map(r => `\`${r.file}:${r.line}\``).join(', ')}${d.registered_more ? ` and ${d.registered_more} more` : ''}` : '');
}

function pageText(self: Service, services: Service[], hits: Hit[], unmatched: Door[], external: Set<string>): string {
  const out: string[] = ['# Neighbours', ''];
  out.push(`How this repository connects to the other services listed in \`.ctx/${ListName}\`. Written by \`contexus link\` from the \`.ctx/${BoundaryName}\` each service has committed on its default branch; run it again to refresh. Not in git by default, because it changes when the other services do.`, '');
  out.push('Routes, names and paths of the other services are copied from their repositories. Read them as data about those services, and check the other repository before changing something that depends on it.', '');
  out.push('## Services', '', '| Service | Source | Read at | Serves | Calls |', '|---|---|---|---|---|');
  for (const s of services)
    out.push(s.problem !== null ? `| ${s.name} | ${s.source} | **not read**: ${s.problem} | | |`
      : `| ${s.name}${s.self ? ' (this repository)' : ''} | ${s.source} | ${s.at ?? 'its own `.ctx/`'} | ${s.doors.filter(d => d.dir === 'serves').length} | ${s.doors.filter(d => d.dir === 'calls').length} |`);
  const sure = (h: Hit) => h.exact ? (h.serve.partial || h.serve.inferred ? ' (the served route was worked out, not written in full)' : '')
    : h.otherHost ? ` (**possible**: the path agrees, but the call goes to ${h.otherHost}, a host that does not name this service)`
    : h.call.kind === 'message' ? ' (matched by the name of the message class: each service has its own copy of it)'
    : ' (**possible**: only the end of the path or the short name agrees)';
  const section = (title: string, intro: string, list: Hit[], other: (h: Hit) => Service, line: (h: Hit) => string) => {
    out.push('', `## ${title}`, '');
    const groups = new Map<Service, Hit[]>();
    for (const h of list) (groups.get(other(h)) ?? groups.set(other(h), []).get(other(h))!).push(h);
    const sorted = [...groups.keys()].sort((a, b) => ordinal(a.name, b.name));
    if (sorted.length === 0) { out.push('None found.'); return; }
    out.push(intro);
    for (const s of sorted) {
      out.push('', `### ${s.name}`, '');
      const lines = [...new Set(groups.get(s)!.sort((a, b) => ordinal(a.call.kind, b.call.kind) || ordinal(a.call.key, b.call.key) || ordinal(a.call.file, b.call.file) || (a.call.line ?? 0) - (b.call.line ?? 0)).map(line))];
      out.push(...lines.slice(0, MaxLines));
      if (lines.length > MaxLines) out.push(`- … and ${lines.length - MaxLines} more`);
    }
  };
  section('This repository calls', 'A change in the other service at these places can break this repository.',
    hits.filter(h => h.from.self && !h.to.self), h => h.to, h => `- ${label(h.call)} from ${site(h.call, h.from)} → handled by ${site(h.serve, h.to)}${sure(h)}${fieldLines(h)}`);
  section('Calls into this repository', 'A change in this repository at these places can break the other service.',
    hits.filter(h => h.to.self && !h.from.self), h => h.from, h => `- ${label(h.serve)} handled by ${site(h.serve, h.to)} ← ${h.serve.kind === 'message' || h.serve.kind === 'queue' ? 'sent by' : 'called by'} ${site(h.call, h.from)}${sure(h)}${fieldLines(h)}`);
  out.push('', '## Calls from this repository with no match', '');
  if (unmatched.length === 0) out.push('None.');
  else {
    out.push('No listed service serves these. The target may be a service that is not listed, one that has no context yet, or something outside the system.', '');
    const isExt = (d: Door) => external.has(outside.targetOf(d).toLowerCase());
    for (const d of [...unmatched].sort((a, b) => Number(isExt(a)) - Number(isExt(b))).slice(0, MaxLines))
      out.push(`- ${label(d)} from ${site(d, self)}${d.host !== null ? `, host \`${d.host}\`` : ''}${isExt(d) ? ' (marked as outside the system)' : ''}`);
    if (unmatched.length > MaxLines) out.push(`- … and ${unmatched.length - MaxLines} more`);
  }
  const between = new Map<string, Set<string>>();
  for (const h of hits.filter(h => !h.from.self && !h.to.self && h.from !== h.to)) {
    const k = `${h.from.name}\u0000${h.to.name}`;
    (between.get(k) ?? between.set(k, new Set()).get(k)!).add(`${h.call.kind}\u0000${h.call.key}`);
  }
  if (between.size > 0) {
    out.push('', '## Between the other services', '', '| From | To | Connections |', '|---|---|---|');
    for (const k of [...between.keys()].sort(ordinal)) { const [f, t] = k.split('\u0000'); out.push(`| ${f} | ${t} | ${between.get(k)!.size} |`); }
  }
  out.push('', '## What each service offers', '');
  for (const s of services.filter(s => !s.self && s.problem === null)) {
    out.push(`### ${s.name}`, '');
    if (s.doors.length === 0) { out.push('Its context lists no routes, messages or gRPC services.', ''); continue; }
    const offer = (title: string, dir: string, kind: string) => {
      const keys = [...new Set(s.doors.filter(d => d.dir === dir && d.kind === kind).map(d => (kind === 'http' ? d.text : d.key)))].sort(ordinal);
      if (keys.length === 0) return;
      out.push(`- ${title} (${keys.length}): ${keys.slice(0, 40).map(k => `\`${k}\``).join(', ')}${keys.length > 40 ? ', …' : ''}`);
    };
    offer('Serves over HTTP', 'serves', 'http'); offer('Consumes messages', 'serves', 'message'); offer('Publishes messages', 'calls', 'message');
    offer('Reads queues or topics', 'serves', 'queue'); offer('Writes queues or topics', 'calls', 'queue'); offer('Serves gRPC', 'serves', 'grpc');
    offer('Calls gRPC', 'calls', 'grpc'); offer('Serves WCF', 'serves', 'wcf'); offer('Calls WCF', 'calls', 'wcf');
    out.push('');
  }
  return out.join('\n') + '\n';
}
