// Lays the knowledge store over a code store's connection for one question, as temporary views with the same names
// and columns as the code store's tables, so every query of retrieval reads both without a change. Nothing is copied:
// the code store, its kept revisions and the pages written from it never hold a document.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Database } from '../sqlite.js';
import * as home from './home.js';
import { Format, infoOf, bodyHash } from './db.js';
import { correlate } from './correlate.js';

/** What .ctx/sources.json says: which tenant, and what of it this repository is about. Settings only, no content, no secret. */
export interface Config {
  tenant: string;
  site: string;
  scopes: string[];
  /** Whether what an issue links to under "Web links" is read with it (atlassian.jira.web_links). */
  webLinks?: boolean;
  sync: { auto: boolean; freshness_minutes: number; timeout_seconds: number };
}

export interface Knowledge {
  tenant: string;
  /** Opaque account id of the identity whose store answers; null when none is signed in. */
  identity: string | null;
  scopes: string[];
  /** The time documents are taken at: null for their latest held version. */
  as_of: string | null;
  by: 'latest' | 'date' | 'commit date';
  documents: number;
  /** Documents whose version in force at that time is known to exist but whose text was never read: left out, not filled in. */
  not_held: { key: string; version: number }[];
  /** Each scope's last sync, and `checked`: when a sync of it last finished whole, which is the last time its documents were compared with the source. */
  synced: { scope: string; at: string | null; outcome: string | null; checked?: string | null }[];
  /**
   * Whether what is given was compared with the source just now (every scope's last whole sync is younger than
   * VerifiedMs) or is what was last read: held text is never called current on the strength of an older sync.
   */
  verified?: boolean;
  sync: Config['sync'];
  /** Set when documents are configured and none can be answered: why. */
  problem?: string;
  /** Scopes whose documents are not confirmed current: never synced, last sync not complete, or older than the freshness set. */
  stale: { scope: string; why: string }[];
  /** Documents whose version at the time asked cannot be told, because the source gives times only to the minute. */
  ambiguous: { doc: string; key: string | null; version: number; why: string }[];
  /** Ties made to this repository's code for this question, and what limited them. */
  ties: number;
  notes: string[];
}

/** How precisely a source times its versions, where that is coarser than a second. */
export const PrecisionMs: Record<string, number> = { jira: 60_000 };

export class ConfigError extends Error {}

export const ConfigName = 'sources.json';
/** A whole sync younger than this counts as having just compared the documents with the source. */
export const VerifiedMs = 2 * 60_000;

export function config(root: string): Config | null {
  const p = join(root, '.ctx', ConfigName);
  if (!existsSync(p)) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch (e) { throw new ConfigError(`.ctx/${ConfigName} is not JSON: ${(e as Error).message}`); }
  const a = j.atlassian as Record<string, unknown> | undefined;
  if (!a) return null;
  if (typeof a.site !== 'string') throw new ConfigError(`.ctx/${ConfigName}: atlassian.site is not given`);
  let host: string;
  try { const u = new URL(a.site); if (u.protocol !== 'https:' || !/\.atlassian\.net$/i.test(u.hostname)) throw new Error('not an Atlassian Cloud site'); host = u.hostname.toLowerCase(); }
  catch (e) { throw new ConfigError(`.ctx/${ConfigName}: atlassian.site "${a.site}" is not an https://<name>.atlassian.net address (${(e as Error).message})`); }
  const bad = (what: string): never => { throw new ConfigError(`.ctx/${ConfigName}: ${what}`); };
  // A setting that is not known is an error, never passed over: a misspelt "projects" would otherwise read nothing and say nothing.
  const part = (x: unknown, name: string, known: string[]): Record<string, unknown> => {
    if (x === undefined) return {};
    if (x === null || typeof x !== 'object' || Array.isArray(x)) return bad(`${name} is not a group of settings ({ ... })`);
    for (const key of Object.keys(x)) if (!known.includes(key)) {
      const near = known.find(w => w.startsWith(key.toLowerCase().slice(0, 4)) || key.toLowerCase().startsWith(w.slice(0, 4)));
      bad(`${name}.${key} is not a setting${near ? ` (did you mean "${near}"?)` : ''}; ${name} takes: ${known.join(', ')}`);
    }
    return x as Record<string, unknown>;
  };
  part(a, 'atlassian', ['site', 'jira', 'confluence', 'sync']);
  const jira = part(a.jira, 'atlassian.jira', ['projects', 'issues', 'jql', 'web_links']), conf = part(a.confluence, 'atlassian.confluence', ['spaces', 'pages']);
  const strings = (x: unknown, name: string, shape: RegExp, eg: string): string[] => list(x, name).map(s => (typeof s === 'string' && shape.test(s.trim()) ? s.trim() : bad(`${name}: ${JSON.stringify(s)} is not ${eg}`)));
  // What is chosen is taken as written, and an entry that cannot be read as a choice is an error: nothing is guessed
  // at, and nothing wider than what is written is ever read.
  const list = (x: unknown, name: string): unknown[] => (x === undefined ? [] : Array.isArray(x) ? x : bad(`${name} is not a list`));
  const issues = list(jira.issues, 'atlassian.jira.issues').map(k => (typeof k === 'string' && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(k.trim()) ? `jira:issue:${k.trim().toUpperCase()}`
    : bad(`atlassian.jira.issues: ${JSON.stringify(k)} is not an issue key such as SHOP-12`)));
  const filters = list(jira.jql, 'atlassian.jira.jql').map(q => {
    if (typeof q !== 'string' || q.trim() === '') return bad(`atlassian.jira.jql: ${JSON.stringify(q)} is not a JQL filter`);
    if (/\border\s+by\b/i.test(q)) return bad(`atlassian.jira.jql: "${q}" has an ORDER BY; leave it out (the order does not change what is read)`);
    return `jira:jql:${q.trim().replace(/\s+/g, ' ')}`;
  });
  const pageId = (x: unknown): string => {
    if (typeof x === 'string' && /^\d+$/.test(x)) return x;
    if (typeof x === 'number' && Number.isSafeInteger(x) && x > 0) return String(x);
    if (typeof x === 'string' && /^https?:\/\//i.test(x)) {
      let u: URL;
      try { u = new URL(x); } catch { return bad(`atlassian.confluence.pages: "${x}" is not an address`); }
      if (u.hostname.toLowerCase() !== host) return bad(`atlassian.confluence.pages: "${x}" is not a page of ${host}`);
      const id = u.searchParams.get('pageId') ?? /\/pages\/(?:viewpage\.action\/)?(\d+)(?:\/|$)/.exec(u.pathname)?.[1];
      if (id && /^\d+$/.test(id)) return id;
      return bad(`atlassian.confluence.pages: "${x}" does not hold a page id (use the page's full address, with /pages/<number>/, not a short link)`);
    }
    return bad(`atlassian.confluence.pages: ${JSON.stringify(x)} is not a page id or a page's address`);
  };
  const pages = list(conf.pages, 'atlassian.confluence.pages').map(p => {
    if (p !== null && typeof p === 'object' && !Array.isArray(p)) {
      const o = p as Record<string, unknown>;
      if (o.children !== undefined && typeof o.children !== 'boolean') return bad('atlassian.confluence.pages: "children" is true or false');
      return `confluence:${o.children === true ? 'tree' : 'page'}:${pageId(o.id ?? o.url)}`;
    }
    return `confluence:page:${pageId(p)}`;
  });
  // The same choice written twice is one scope; a page also chosen with the pages under it is the wider choice only.
  const trees = new Set(pages.filter(s => s.startsWith('confluence:tree:')).map(s => s.slice('confluence:tree:'.length)));
  const scopes = [...new Set([...strings(jira.projects, 'atlassian.jira.projects', /^[A-Za-z][A-Za-z0-9_]*$/, 'a project key such as SHOP').map(k => `jira:project:${k.toUpperCase()}`), ...filters, ...issues,
    ...strings(conf.spaces, 'atlassian.confluence.spaces', /^~?[A-Za-z0-9_.-]+$/, 'a space key such as SHOP').map(k => `confluence:space:${k}`), ...pages.filter(s => !(s.startsWith('confluence:page:') && trees.has(s.slice('confluence:page:'.length))))])];
  if (jira.web_links !== undefined && typeof jira.web_links !== 'boolean') bad('atlassian.jira.web_links is true or false');
  const s = part(a.sync, 'atlassian.sync', ['auto', 'freshness_minutes', 'timeout_seconds']);
  if (s.auto !== undefined && typeof s.auto !== 'boolean') bad('atlassian.sync.auto is true or false');
  const positive = (x: unknown, name: string, or: number) => (x === undefined ? or : typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : bad(`${name}: ${JSON.stringify(x)} is not a number above 0`));
  const minutes = positive(s.freshness_minutes, 'atlassian.sync.freshness_minutes', 60);
  const timeout = positive(s.timeout_seconds, 'atlassian.sync.timeout_seconds', 120);
  return { tenant: host, site: `https://${host}`, scopes, webLinks: jira.web_links === true, sync: { auto: s.auto === true, freshness_minutes: minutes, timeout_seconds: timeout } };
}

/** An ISO time, or null when the text is not one. */
export function isoTime(s: string): string | null {
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

const ViewHead = /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?VIEW\s+\S+\s+AS\s+/i;

/** The columns of a table or temporary view of that name, and the SELECT that gives it as it is now. */
function base(db: Database, name: string): { cols: string[]; select: string } | null {
  const view = db.prepare("SELECT sql FROM sqlite_temp_master WHERE type = 'view' AND name = ?").get(name) as { sql: string } | undefined;
  const cols = (db.prepare(`PRAGMA ${view ? 'temp' : 'main'}.table_info(${name})`).all() as { name: string }[]).map(c => c.name);
  if (cols.length === 0) return null;
  return { cols, select: view ? view.sql.replace(ViewHead, '') : `SELECT ${cols.join(', ')} FROM main.${name}` };
}

function lay(db: Database, name: string, from: string, given: Record<string, string>): void {
  const b = base(db, name);
  if (!b) return;
  const own = b.cols.map(c => given[c] ?? 'NULL').join(', ');
  db.exec(`DROP VIEW IF EXISTS temp.${name}`);
  db.exec(`CREATE TEMP VIEW ${name} AS ${b.select} UNION ALL SELECT ${own} ${from}`);
}

/**
 * Attaches the store of the identity signed in for the configured tenant and lays it over `db`. Returns what was laid,
 * or null when the repository configures no documents. `at` is an ISO time; null means each document's latest version.
 */
export function attach(db: Database, root: string, at: string | null, by: Knowledge['by'], head: string | null = null): Knowledge | null {
  const c = config(root);
  if (!c) return null;
  const k: Knowledge = { tenant: c.tenant, identity: null, scopes: c.scopes, as_of: at, by, documents: 0, not_held: [], synced: [], sync: c.sync, stale: [], ambiguous: [], ties: 0, notes: [] };
  const identity = home.identityOf(c.tenant);
  if (identity === null) { k.problem = `no identity is signed in for ${c.tenant} on this machine: documents are not answered`; return k; }
  k.identity = identity;
  const path = home.storePath(c.tenant, identity);
  try { home.checkOutsideRepositories(path, root); } catch (e) { k.problem = (e as Error).message; return k; }
  if (!existsSync(path)) { k.problem = `nothing has been synced for ${c.tenant} by this identity yet`; return k; }
  // A sync may be writing the store now: wait for it instead of failing.
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec(`ATTACH DATABASE '${path.replace(/'/g, "''")}' AS k`);
  const info = infoOf(db, 'k.');
  if (info.format !== Format || info.tenant !== c.tenant || info.identity !== identity) {
    db.exec('DETACH DATABASE k');
    k.problem = `the knowledge store at ${path} is not this tenant's and identity's, or of another format: not used`;
    return k;
  }
  const scopes = c.scopes.length > 0 ? c.scopes : ['-'];
  const marks = scopes.map(() => '?').join(', ');
  // A document is held by every scope that lists it; a store not yet synced by this version keeps one scope a document.
  const shared = !!db.prepare("SELECT 1 FROM k.sqlite_master WHERE name = 'doc_scopes'").get();
  const held = shared ? `d.id IN (SELECT doc FROM k.doc_scopes WHERE scope IN (${marks}))` : `d.scope IN (${marks})`;
  db.exec('CREATE TEMP TABLE kpick (doc TEXT PRIMARY KEY, version INT, held INT); CREATE TEMP TABLE kat (t TEXT)');
  db.prepare('INSERT INTO temp.kat(t) VALUES (?)').run(at);
  // The version in force at the time asked: the latest whose time at the source is not after it. A document put aside
  // (trashed) is left out from the time it was, and one made after the time asked is not there yet.
  const T = '(SELECT t FROM temp.kat)';
  db.prepare(`INSERT INTO temp.kpick(doc, version, held)
    SELECT d.id, v.number, v.held FROM k.documents d JOIN k.versions v ON v.doc = d.id
    WHERE ${held} AND (d.state = 'visible' OR (${T} IS NOT NULL AND d.state_at > ${T}))
      AND v.number = (SELECT max(number) FROM k.versions w WHERE w.doc = d.id AND (${T} IS NULL OR w.source_time <= ${T}))`)
    .run(...scopes);
  k.not_held = (db.prepare('SELECT d.key, d.id, p.version FROM temp.kpick p JOIN k.documents d ON d.id = p.doc WHERE p.held = 0 ORDER BY d.key, d.id').all() as { key: string | null; id: string; version: number }[])
    .map(r => ({ key: r.key ?? r.id, version: r.version }));
  db.exec('DELETE FROM temp.kpick WHERE held = 0');
  k.documents = Number((db.prepare('SELECT count(*) AS n FROM temp.kpick').get() as { n: number }).n);
  k.synced = scopes.filter(s => s !== '-').map(scope => {
    const r = db.prepare("SELECT finished_at, outcome FROM k.syncs WHERE scope = ? ORDER BY started_at DESC LIMIT 1").get(scope) as { finished_at: string | null; outcome: string | null } | undefined;
    return { scope, at: r?.finished_at ?? null, outcome: r?.outcome ?? null };
  });
  // Not confirmed current: a scope no sync ever finished for, or whose last finished sync is older than the freshness
  // set. A later sync that failed or stopped part way (no network, a request refused) does not make what the last
  // finished one read any older: the age is counted from the finished one, and the failed attempt is named with it.
  const nowMs = Date.now();
  for (const s of k.synced) {
    const done = s.outcome === 'complete' ? s.at : (db.prepare("SELECT max(finished_at) AS t FROM k.syncs WHERE scope = ? AND outcome = 'complete'").get(s.scope) as { t: string | null }).t;
    const attempt = s.at && s.outcome !== 'complete' ? `; the last sync, ${s.at}, was ${s.outcome ?? 'not finished'}` : '';
    s.checked = done;
    if (!s.at) k.stale.push({ scope: s.scope, why: 'never synced' });
    else if (!done) k.stale.push({ scope: s.scope, why: `no sync of it ever finished${attempt}` });
    else if (at === null && nowMs - Date.parse(done) > c.sync.freshness_minutes * 60_000) k.stale.push({ scope: s.scope, why: `last synced ${done}, ${Math.round((nowMs - Date.parse(done)) / 60_000)} minutes ago, more than the ${c.sync.freshness_minutes} set${attempt}` });
  }
  k.verified = at === null && k.synced.length > 0 && k.synced.every(s => s.checked && s.outcome === 'complete' && nowMs - Date.parse(s.checked) <= VerifiedMs);
  // A time asked inside the minute a version is timed at: which version held then is not known.
  if (at !== null) {
    const t = Date.parse(at);
    for (const r of db.prepare('SELECT p.doc, p.version, d.key, d.source, v.source_time FROM temp.kpick p JOIN k.documents d ON d.id = p.doc JOIN k.versions v ON v.doc = p.doc AND v.number = p.version').all() as { doc: string; version: number; key: string | null; source: string; source_time: string }[]) {
      const step = PrecisionMs[r.source];
      if (!step) continue;
      const v = Date.parse(r.source_time);
      if (t >= v && t < v + step) {
        const prev = (db.prepare('SELECT max(number) AS n FROM k.versions WHERE doc = ? AND number < ?').get(r.doc, r.version) as { n: number | null }).n;
        k.ambiguous.push({ doc: r.doc, key: r.key, version: r.version, why: `${r.source} times its changes to the minute: version ${r.version} is timed ${r.source_time}, in the same minute as ${at}, so ${prev !== null ? `version ${prev} may still have held then` : 'the document may not have existed yet'}` });
      }
    }
  }
  const picked = 'JOIN temp.kpick p ON p.doc = x.doc AND p.version = x.version JOIN k.documents d ON d.id = x.doc';
  // Ties to this repository's code, made now (correlate.ts), laid beside the document's own facts.
  const projects = c.scopes.filter(s => s.startsWith('jira:project:')).map(s => s.slice('jira:project:'.length));
  const tied = correlate(db, root, head, projects);
  k.ties = tied.ties.length;
  k.notes.push(...tied.notes);
  db.exec(`CREATE TEMP TABLE kties (id TEXT PRIMARY KEY, src TEXT, rel TEXT, dst TEXT, attrs TEXT, source TEXT);
           CREATE TEMP TABLE kmiss (id TEXT PRIMARY KEY, entity TEXT, reason TEXT, attrs TEXT, source TEXT)`);
  db.exec('SAVEPOINT kties');
  const ti = db.prepare('INSERT OR IGNORE INTO temp.kties(id, src, rel, dst, attrs, source) VALUES (?, ?, ?, ?, ?, ?)');
  // A tie's id is short: it is printed at the end of every line that gives the tie, and the names it is made of are long.
  for (const t of tied.ties) ti.run(`t:${createHash('sha1').update(`${t.src}>${t.rel}>${t.dst}`).digest('hex').slice(0, 16)}`, t.src, t.rel, t.dst, JSON.stringify({ ...t.attrs, evidence: { kind: 'address', doc: t.doc, version: t.version, anchor: t.anchor, url: t.url } }), t.doc.split(':')[0]);
  const mi = db.prepare('INSERT OR IGNORE INTO temp.kmiss(id, entity, reason, attrs, source) VALUES (?, ?, ?, ?, ?)');
  for (const m of tied.missing) mi.run(`m:${m.entity}:${m.reason}`, m.entity, m.reason, JSON.stringify({ evidence: { kind: 'address', doc: m.doc, version: m.version, anchor: m.anchor } }), m.doc.split(':')[0]);
  db.exec('RELEASE kties; CREATE INDEX temp.kties_src ON kties(src, rel); CREATE INDEX temp.kties_dst ON kties(dst, rel); CREATE INDEX temp.kmiss_entity ON kmiss(entity)');
  lay(db, 'entities', `FROM k.k_entities x ${picked}`,
    { id: 'x.id', kind: 'x.kind', name: 'x.name', provenance: 'x.provenance', attrs: 'x.attrs', commit_sha: "''", stale: '0', engine: 'd.source' });
  // A tie to another document's entity holds only while that document is answered too.
  lay(db, 'edges', `FROM k.k_edges x ${picked} WHERE x.dst NOT IN (SELECT id FROM k.k_entities) OR x.dst IN (SELECT y.id FROM k.k_entities y JOIN temp.kpick q ON q.doc = y.doc AND q.version = y.version)`,
    { id: 'x.id', src: 'x.src', rel: 'x.rel', dst: 'x.dst', attrs: 'x.attrs', provenance: 'x.provenance', origin: "'document'", review: '0', commit_sha: "''", stale: '0', engine: 'd.source' });
  lay(db, 'edges', 'FROM temp.kties x', { id: 'x.id', src: 'x.src', rel: 'x.rel', dst: 'x.dst', attrs: 'x.attrs', provenance: "'inferred'", origin: "'document'", review: '0', commit_sha: "''", stale: '0', engine: 'x.source' });
  lay(db, 'gaps', 'FROM temp.kmiss x', { id: 'x.id', entity: 'x.entity', reason: 'x.reason', attrs: 'x.attrs', commit_sha: "''", stale: '0', engine: 'x.source' });
  lay(db, 'search', `FROM k.k_search x ${picked}`, { id: 'x.id', words: 'x.words', context: 'x.context', role: '2', line: 'x.line' });
  return k;
}

/** Whether `rel` is one a document states: listed beside what it is about, never walked. */
export function beside(db: Database): string[] {
  try { return (db.prepare("SELECT rel FROM k.relations WHERE role = 'beside' ORDER BY rel").all() as { rel: string }[]).map(r => r.rel); } catch { return []; }
}

export interface Held { title: string | null; text: string; url: string | null; key: string | null; version: number; source_time: string; how: string; observed_at: string | null; newer: number | null; hash_ok: boolean }

/** The text of a document's section as that version holds it, checked against the version's hash, with the newest version known. */
export function section(db: Database, doc: string, version: number, anchor: string | null): Held | null {
  try {
    const v = db.prepare('SELECT v.number, v.source_time, v.how, v.observed_at, v.held, v.body_hash, d.url, d.key FROM k.versions v JOIN k.documents d ON d.id = v.doc WHERE v.doc = ? AND v.number = ?').get(doc, version) as Record<string, unknown> | undefined;
    if (!v || v.held !== 1) return null;
    const all = db.prepare('SELECT anchor, title, text FROM k.sections WHERE doc = ? AND version = ? ORDER BY ord').all(doc, version) as { anchor: string; title: string | null; text: string }[];
    const one = anchor === null ? null : all.find(s => s.anchor === anchor) ?? null;
    const newest = (db.prepare('SELECT max(number) AS n FROM k.versions WHERE doc = ?').get(doc) as { n: number | null }).n;
    return {
      title: one?.title ?? null, text: one ? one.text : all.map(s => (s.title ? `${s.title}\n` : '') + s.text).join('\n\n'), url: v.url as string | null, key: v.key as string | null,
      version, source_time: v.source_time as string, how: v.how as string, observed_at: v.observed_at as string | null,
      newer: newest !== null && newest > version ? newest : null, hash_ok: bodyHash(all) === v.body_hash,
    };
  } catch { return null; }
}


/** What .ctx/sources.json itself states for "sync.auto": true or false, or undefined when the file leaves it out (it then counts as off). */
export function autoStated(root: string): boolean | undefined {
  try {
    const v = JSON.parse(readFileSync(join(root, '.ctx', ConfigName), 'utf8'))?.atlassian?.sync?.auto;
    return typeof v === 'boolean' ? v : undefined;
  } catch { return undefined; }
}

/** Writes the person's answer about automatic sync into .ctx/sources.json; every other setting stays as it is. */
export function setAuto(root: string, on: boolean): void {
  const path = join(root, '.ctx', ConfigName);
  const j = JSON.parse(readFileSync(path, 'utf8'));
  j.atlassian.sync = { ...(j.atlassian.sync ?? {}), auto: on };
  writeFileSync(path, `${JSON.stringify(j, null, 2)}\n`);
}
