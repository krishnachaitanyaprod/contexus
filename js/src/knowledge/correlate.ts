// Ties between documents and the code of the repository asking, made when a question is asked and never stored: the
// knowledge store holds documents for a tenant and identity, not for one repository, and the code changes on its own.
// Every tie is exact or it is not made:
//   doc.exact-symbol  a name written as code (text.refs) that one thing in the code has; two to five fits are given as
//                     possible ties, each marked so; more fit nothing
//   doc.exact-path    a file path, or a file name, that one file of the code has
//   doc.exact-route   a route written with its method, the same as a route the code serves
//   doc.issue-key     an issue key that is one of the documents answered: a tie between the two documents
//   doc.page-link     the address of a Confluence page that is one of the documents answered, written in the text or
//                     listed by Jira under the issue's web links: a tie between the two documents
//   code.issue-key    a line of a file git tracks that names the key of an issue answered (a comment, a test name, a
//                     note): the issue is tied to the file, with the file and line as the evidence
//   git.issue-key     a commit whose message names an issue key of a configured project: the issue is tied to the
//                     files the commit changed, with the commit as the evidence (read from git, as history.ts does)
// No similarity, no words of meaning, no model. A path or a route a document names that the code does not have is
// listed as unresolved for that section: the document may be about code that is gone.
import { spawnSync } from 'node:child_process';
import type { Database } from '../sqlite.js';
import * as gitSafe from '../git.js';
import { shallowBoundary, subjectOf } from '../history.js';

interface Picked { doc: string; version: number; key: string | null; url: string | null }
interface Code { id: string; kind: string; name: string; file: string | null }
export interface Tie { src: string; rel: 'mentions' | 'links_to' | 'changed_in' | 'links_to_code'; dst: string; doc: string; version: number; anchor: string | null; url: string | null; attrs: Record<string, unknown> }
export interface Missing { entity: string; doc: string; version: number; anchor: string; reason: string }

/** Kinds that are not code of this repository: a tie to one would say nothing about it. */
const NotHere = new Set(['external', 'package', 'project', 'workspace', 'solution']);
const Candidates = 5;

/** The ties of the documents picked in temp.kpick to the code in `db` (main store, or the kept revision laid as views). */
export function correlate(db: Database, root: string, head: string | null, projects: string[]): { ties: Tie[]; missing: Missing[]; notes: string[] } {
  const ties: Tie[] = [], missing: Missing[] = [], notes: string[] = [];
  // Ties that rest on one bare name, and the files something else of each document points at.
  const lone: { tie: Tie; file: string | null }[] = [], pointed = new Set<string>();
  const at = (doc: string, file: string | null) => `${doc}\u0000${file ?? ''}`;
  const picked = db.prepare('SELECT p.doc, p.version, d.key, d.url FROM temp.kpick p JOIN k.documents d ON d.id = p.doc').all() as unknown as Picked[];
  if (picked.length === 0) return { ties, missing, notes };
  const byDoc = new Map(picked.map(p => [p.doc, p]));
  let hasRefs = true;
  try { db.prepare('SELECT 1 FROM k.k_refs LIMIT 1').get(); } catch { hasRefs = false; }
  // The entity a tie starts from: the section's own, else the document's.
  const sectionOf = new Map<string, string>();
  for (const r of db.prepare(`SELECT e.doc, e.id, json_extract(e.attrs, '$.anchor') AS anchor FROM k.k_entities e JOIN temp.kpick p ON p.doc = e.doc AND p.version = e.version
                              WHERE json_extract(e.attrs, '$.anchor') IS NOT NULL`).all() as { doc: string; id: string; anchor: string }[]) sectionOf.set(`${r.doc}#${r.anchor}`, r.id);
  const from = (doc: string, anchor: string) => sectionOf.get(`${doc}#${anchor}`) ?? doc;

  if (hasRefs) {
    const refs = db.prepare('SELECT r.doc, r.version, r.anchor, r.kind, r.ref FROM k.k_refs r JOIN temp.kpick p ON p.doc = r.doc AND p.version = r.version').all() as { doc: string; version: number; anchor: string; kind: string; ref: string }[];
    const fits = new Map<string, Code[]>();
    const look = (kind: string, ref: string): Code[] => {
      const k = `${kind}\u0000${ref}`;
      let f = fits.get(k);
      if (f === undefined) { f = find(db, kind, ref); fits.set(k, f); }
      return f;
    };
    // Documents answered, by their key, for a key one of them names.
    const keyed = new Map(picked.filter(p => p.key).map(p => [p.key!, p.doc]));
    const site = (u: string | null) => { try { return u ? new URL(u).hostname.toLowerCase() : null; } catch { return null; } };
    const paged = new Map(picked.filter(p => p.doc.startsWith('confluence:') && site(p.url)).map(p => [`${site(p.url)}/${p.doc.slice('confluence:'.length)}`, p.doc]));
    for (const r of refs) {
      const p = byDoc.get(r.doc)!;
      const src = from(r.doc, r.anchor);
      const base = { doc: r.doc, version: r.version, anchor: r.anchor, url: p.url };
      if (r.kind === 'key') {
        const other = keyed.get(r.ref);
        if (other && other !== r.doc) ties.push({ ...base, src, rel: 'links_to', dst: other, attrs: { rule: 'doc.issue-key', how: `the text names ${r.ref}` } });
        continue;
      }
      if (r.kind === 'page') {
        const other = paged.get(r.ref);
        if (other && other !== r.doc) ties.push({ ...base, src, rel: 'links_to', dst: other, attrs: { rule: 'doc.page-link', how: r.anchor === 'web-links' ? 'Jira lists the page under the issue\'s web links' : 'the text gives the page\'s address' } });
        continue;
      }
      const f = look(r.kind, r.ref);
      const rule = r.kind === 'path' ? 'doc.exact-path' : r.kind === 'route' ? 'doc.exact-route' : 'doc.exact-symbol';
      if (f.length === 1) {
        const tie: Tie = { ...base, src, rel: 'mentions', dst: f[0].id, attrs: { rule, how: `the text names ${r.ref}` } };
        // A path, a route and a name written with its type say where; a bare name says only that the word is the same.
        if (r.kind === 'name' && !r.ref.includes('.')) lone.push({ tie, file: f[0].file });
        else if (f[0].file) pointed.add(at(r.doc, f[0].file));
        // A route has no file of its own: it points at the files that declare and handle it.
        else if (r.kind === 'route') for (const e of db.prepare('SELECT DISTINCT evidence_file AS file FROM edges WHERE (src = ? OR dst = ?) AND evidence_file IS NOT NULL').all(f[0].id, f[0].id) as { file: string }[]) pointed.add(at(r.doc, e.file));
        ties.push(tie);
      }
      else if (f.length > 1 && f.length <= Candidates) for (const c of f) ties.push({ ...base, src, rel: 'mentions', dst: c.id, attrs: { rule, possible: true, how: `the text names ${r.ref}, which ${f.length} things in the code have: one of them, or none` } });
      else if (f.length === 0 && (r.kind === 'path' && r.ref.includes('/') || r.kind === 'route')) {
        missing.push({ entity: src, doc: r.doc, version: r.version, anchor: r.anchor, reason: `the document names ${r.ref}, which the code read here does not have` });
      }
    }
  }

  // Commits and lines of code that name an issue answered. The projects are those configured and those of the issues
  // answered (an issue chosen by key or by a filter is of a project that is not itself configured).
  const issues = new Map(picked.filter(p => p.key && p.doc.startsWith('jira:')).map(p => [p.key!, p]));
  projects = [...new Set([...projects, ...[...issues.keys()].map(k => k.slice(0, k.lastIndexOf('-')))])].filter(p => /^[A-Z][A-Z0-9_]*$/.test(p)).sort().slice(0, 50);
  if (projects.length > 0 && issues.size > 0) {
    const log = commits(root, head, projects);
    if (log === null) notes.push('Commits were not read for issue keys: git could not be read here.');
    else {
      if (log.capped) notes.push(`Commits were read for issue keys up to the newest ${MaxCommits} that name one; older ones are not tied.`);
      const moduleOf = new Map<string, string | null>();
      const target = (file: string) => {
        if (!moduleOf.has(file)) moduleOf.set(file, (db.prepare("SELECT id FROM entities WHERE file = ? ORDER BY (kind = 'module') DESC, line_start, id LIMIT 1").get(file) as { id: string } | undefined)?.id ?? null);
        return moduleOf.get(file)!;
      };
      const per = new Map<string, Tie>();
      // The commit a shallow clone stops at has no commit before it here: git lists every file as changed by it. What
      // it changed is not known, so it ties its issues to nothing, and the reply says so.
      const edge = new Set(shallowBoundary(root)), unknown = new Set<string>();
      for (const c of log.list) for (const key of c.keys) {
        const p = issues.get(key);
        if (!p) continue;
        if (edge.has(c.sha)) { unknown.add(`${key} (commit ${c.sha.slice(0, 12)})`); continue; }
        for (const f of c.files) {
          const dst = target(f);
          if (!dst) continue;
          const k = `${p.doc}\u0000${dst}`;
          const had = per.get(k);
          if (had) { had.attrs.commits = (had.attrs.commits as number) + 1; if ((had.attrs.shas as string[]).length < MaxShas) (had.attrs.shas as string[]).push(c.sha); continue; }
          per.set(k, { src: p.doc, rel: 'changed_in', dst, doc: p.doc, version: p.version, anchor: null, url: p.url,
            attrs: { rule: 'git.issue-key', how: `commit ${c.sha.slice(0, 12)} of ${new Date(c.time * 1000).toISOString().slice(0, 10)} names ${key} and changed ${f}: "${c.subject}"`, commit: c.sha, commit_time: new Date(c.time * 1000).toISOString(), commits: 1, shas: [c.sha], file: f } });
        }
      }
      ties.push(...per.values());
      if (unknown.size > 0) notes.push(`This clone is shallow: the history stops at a commit that names ${[...unknown].sort().slice(0, 10).join(', ')}${unknown.size > 10 ? ` and ${unknown.size - 10} more` : ''}. Which files that commit changed is not known here, so it ties ${unknown.size === 1 ? 'the issue' : 'them'} to no code; older commits are not in the clone either. git fetch --unshallow gives the rest.`);
      // Lines of tracked files that name an issue: one tie per issue and file, the first line as the evidence.
      const named = mentions(root, head, projects);
      if (named === null) notes.push('Files were not read for issue keys: git could not be read here.');
      else {
        if (named.capped) notes.push(`Files were read for issue keys up to ${MaxLines} lines that name one; the rest are not tied.`);
        const inCode = new Map<string, Tie>();
        for (const m of named.list) {
          const p = issues.get(m.key);
          const dst = p ? target(m.file) : null;
          if (!p || !dst) continue;
          const k = `${p.doc}\u0000${dst}`;
          const had = inCode.get(k);
          if (had) { had.attrs.lines = (had.attrs.lines as number) + 1; had.attrs.how = `${m.file} names ${m.key} on line ${had.attrs.line as number} and ${(had.attrs.lines as number) - 1} more`; continue; }
          inCode.set(k, { src: p.doc, rel: 'links_to_code', dst, doc: p.doc, version: p.version, anchor: null, url: p.url,
            attrs: { rule: 'code.issue-key', how: `${m.file} names ${m.key} on line ${m.line}`, file: m.file, line: m.line, lines: 1 } });
        }
        ties.push(...inCode.values());
      }
    }
  }
  // A tie the document itself already holds is not made twice.
  const own = db.prepare('SELECT x.doc, x.src, x.rel, x.dst FROM k.k_edges x JOIN temp.kpick p ON p.doc = x.doc AND p.version = x.version').all() as { doc: string; src: string; rel: string; dst: string }[];
  const held = new Set(own.map(e => `${e.src}\u0000${e.dst}`));
  // One bare name that one thing in the code has is the same word, and not yet the same thing: a page of another team
  // can use the word for something of its own. The tie is certain only where the document points at that code another
  // way too: a path or a route in the same file, a name written with its type there, a commit or a line of code that
  // names the issue, a link the source itself holds. How the name is written (as code or as prose) says nothing of
  // whose code it is, and is not counted. Without that the tie is possible: shown, never followed.
  if (lone.length > 0) {
    for (const t of ties) if (t.rel === 'changed_in' || t.rel === 'links_to_code') pointed.add(at(t.doc, String(t.attrs.file)));
    const fileOf = db.prepare('SELECT file FROM entities WHERE id = ?');
    for (const e of own) { const f = (fileOf.get(e.dst) as { file: string | null } | undefined)?.file; if (f) pointed.add(at(e.doc, f)); }
    for (const l of lone) if (!l.file || !pointed.has(at(l.tie.doc, l.file))) {
      l.tie.attrs.possible = true;
      l.tie.attrs.how = `${String(l.tie.attrs.how)}; nothing else in the document points at that code, so it may be another thing of that name`;
    }
  }
  return { ties: ties.filter(t => !held.has(`${t.src}\u0000${t.dst}`)), missing, notes };
}

/**
 * The things the .NET reader names in full: a class is Shop.Orders.OrderService, a method Shop.Orders.OrderService.Place(int).
 * A document writes OrderService, or OrderService.Place: they are looked up by the last part of the name, without
 * its parameters, and fit when the name ends with what was written at a dot. Read once for a question.
 */
const dotnet = new WeakMap<Database, Map<string, { base: string; e: Code }[]>>();
function inDotnet(db: Database, ref: string): Code[] {
  let by = dotnet.get(db);
  if (!by) {
    by = new Map();
    for (const e of db.prepare("SELECT id, kind, name, file FROM entities WHERE id >= 'dotnet:' AND id < 'dotnet;'").all() as unknown as Code[]) {
      // A constructor carries its class's name: the class is the thing named.
      if (NotHere.has(e.kind) || e.kind === 'namespace' || e.kind === 'constructor') continue;
      const base = e.name.replace(/\(.*$/s, '').replace(/<[^<>]*>$/, '').replace(/`\d+$/, '');
      const last = base.slice(base.lastIndexOf('.') + 1);
      (by.get(last) ?? by.set(last, []).get(last)!).push({ base, e });
    }
    dotnet.set(db, by);
  }
  const last = ref.slice(ref.lastIndexOf('.') + 1);
  return (by.get(last) ?? []).filter(x => x.base === ref || x.base.endsWith(`.${ref}`)).map(x => x.e);
}

function find(db: Database, kind: string, ref: string): Code[] {
  const keep = (rows: Code[]) => rows.filter(r => !NotHere.has(r.kind) && !r.id.startsWith('jira:') && !r.id.startsWith('confluence:'));
  if (kind === 'route') return keep(db.prepare("SELECT id, kind, name, file FROM entities WHERE kind = 'http_route' AND name = ?").all(ref) as unknown as Code[]);
  if (kind === 'path') {
    const files = (db.prepare("SELECT path FROM files WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(ref, `%/${ref.replace(/[\\%_]/g, m => `\\${m}`)}`) as { path: string }[]).map(r => r.path);
    const exact = files.filter(f => f === ref);
    const which = exact.length > 0 ? exact : files;
    return which.flatMap(f => {
      const e = db.prepare("SELECT id, kind, name, file FROM entities WHERE file = ? ORDER BY (kind = 'module') DESC, line_start, id LIMIT 1").get(f) as Code | undefined;
      return e ? [e] : [];
    });
  }
  // A name: the last part, then, for a dotted name, the things whose id holds the rest before it.
  const parts = ref.split('.');
  const last = parts[parts.length - 1];
  let rows = keep(db.prepare('SELECT id, kind, name, file FROM entities WHERE name = ?').all(last) as unknown as Code[]);
  if (parts.length > 1) {
    const q = parts.slice(0, -1).map(esc).join('[.#:/]');
    const re = new RegExp(`(^|[.#:/])${q}[.#:/]${esc(last)}($|[.#(<:])`);
    rows = rows.filter(r => re.test(r.id));
    if (rows.length === 0) rows = keep(db.prepare('SELECT id, kind, name, file FROM entities WHERE name = ?').all(ref) as unknown as Code[]);
  }
  const more = inDotnet(db, ref);
  if (more.length === 0) return rows;
  const had = new Set(rows.map(r => r.id));
  return [...rows, ...more.filter(m => !had.has(m.id))];
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const MaxCommits = 2000;
/** The most commits kept by name on one tie of an issue to a file: what says which things in the file they changed. */
const MaxShas = 100;
interface Commit { sha: string; time: number; subject: string; keys: string[]; files: string[] }
const cache = new Map<string, { list: Commit[]; capped: boolean } | null>();

/** The commits reachable from head (or HEAD) whose message names a key of the projects, newest first, with the files each changed. */
export function commits(root: string, head: string | null, projects: string[]): { list: Commit[]; capped: boolean } | null {
  const tip = head ?? (run(root, ['rev-parse', 'HEAD'])?.trim() ?? null);
  if (!tip) return null;
  const k = `${root}\u0000${tip}\u0000${projects.join(',')}`;
  if (cache.has(k)) return cache.get(k)!;
  const greps = projects.flatMap(p => ['--grep', `(^|[^A-Za-z0-9_-])${p}-[1-9]`]);
  const out = run(root, ['log', '--no-merges', '-E', ...greps, '-n', String(MaxCommits + 1), '--relative', '--name-only', '--format=%x01%H %ct%x02%B%x03', tip, '--']);
  if (out === null) { cache.set(k, null); return null; }
  const re = new RegExp(`(?<![A-Za-z0-9_-])(${projects.map(esc).join('|')})-([1-9]\\d{0,6})(?!\\d)`, 'g');
  const list: Commit[] = [];
  for (const chunk of out.split('\x01').slice(1)) {
    const m = /^([0-9a-f]{40}) (\d+)\x02([\s\S]*?)\x03([\s\S]*)$/.exec(chunk);
    if (!m) continue;
    const keys = [...new Set([...m[3].matchAll(re)].map(x => `${x[1]}-${x[2]}`))];
    if (keys.length === 0) continue;
    list.push({ sha: m[1], time: Number(m[2]), subject: subjectOf(m[3].split('\n')[0]), keys, files: m[4].split('\n').map(s => s.trim()).filter(Boolean) });
  }
  const r = { list: list.slice(0, MaxCommits), capped: list.length > MaxCommits };
  cache.set(k, r);
  return r;
}

export const MaxLines = 5000;
const lineCache = new Map<string, { list: { key: string; file: string; line: number }[]; capped: boolean } | null>();

/**
 * The lines of files git tracks that name a key of the projects: at `head` when the code asked about is a kept
 * commit, else in the working tree as it is. Binary files are passed over. Read with git grep; nothing is run.
 */
export function mentions(root: string, head: string | null, projects: string[]): { list: { key: string; file: string; line: number }[]; capped: boolean } | null {
  const k = `${root}\u0000${head ?? ''}\u0000${projects.join(',')}`;
  if (head !== null && lineCache.has(k)) return lineCache.get(k)!;
  const r = spawnSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', 'grep', '-n', '-I', '-E', '--no-color', '-e', `(^|[^A-Za-z0-9_-])(${projects.map(esc).join('|')})-[1-9]`, ...(head ? [head] : []), '--', '.']),
    { cwd: root, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
  // git grep ends with 1 when no line matches: that is an answer, not a failure.
  if (r.status !== 0 && r.status !== 1) { lineCache.set(k, null); return null; }
  const re = new RegExp(`(?<![A-Za-z0-9_-])(${projects.map(esc).join('|')})-([1-9]\\d{0,6})(?![A-Za-z0-9_-])`, 'g');
  const list: { key: string; file: string; line: number }[] = [];
  // A line of a file with CR LF endings comes with its CR: it is the end of the line, not text of it.
  const lines = r.status === 1 ? [] : r.stdout.toString('utf8').split(/\r?\n/);
  for (const raw of lines.slice(0, MaxLines)) {
    const l = head && raw.startsWith(`${head}:`) ? raw.slice(head.length + 1) : raw;
    const m = /^([^:]+):(\d+):(.*)$/.exec(l);
    if (!m) continue;
    for (const key of new Set([...m[3].matchAll(re)].map(x => `${x[1]}-${x[2]}`))) list.push({ key, file: m[1], line: Number(m[2]) });
  }
  const out = { list, capped: lines.length > MaxLines };
  lineCache.set(k, out);
  return out;
}

function run(root: string, args: string[]): string | null {
  const r = spawnSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', ...args]), { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
  return r.status === 0 ? r.stdout.toString('utf8') : null;
}
