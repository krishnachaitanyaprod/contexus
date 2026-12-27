// `contexus status`: what the context of a repository is of, and whether the code moved since. It reads and writes
// nothing: the store's own record, git, the files as they are, the kept revisions and the list of services.
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as fresh from './fresh.js';
import * as harvest from './harvest.js';
import * as linker from './linker.js';
import * as outside from './outside.js';
import * as history from './versions/history.js';
import * as versions from './versions/db.js';
import * as overlay from './knowledge/overlay.js';
import * as home from './knowledge/home.js';
import { due, lastSyncs } from './knowledge/sync.js';

export type Next = 'from the store' | 'reads again first' | 'from the store, with a note' | 'from documents alone' | 'cannot answer';
export interface Status {
  root: string;
  /** Null when nothing was read here yet. */
  store: { commit: string | null; branch: string | null; written_by: string; reading: string; read_seconds: number | null; megabytes: number;
           not_read: { engine: string; why: string }[] } | null;
  now: { commit: string | null; uncommitted: number | null };
  /** The code store: read (store is set), not read (no .ctx/store.db), or there and not readable. */
  code: 'read' | 'not read' | 'store not readable';
  /** Only where .ctx/sources.json is there. answered: a question gets what they say. current: synced within the freshness set;
   *  what a scope that is not current says is left out of replies unless asked for. */
  documents?: { site: string | null; answered: boolean; problem: string | null; freshness_minutes: number | null;
                scopes: { scope: string; synced_at: string | null; outcome: string | null; current: boolean }[] };
  /** Files that differ from the last read: changed, new or gone. */
  changed: { files: number; first: string[] };
  /** The tools on this machine are another build than the one that wrote the store: `contexus index` reads again. */
  other_build: string | null;
  reading_now: boolean;
  next_answer: Next;
  what_to_run: string | null;
  revisions: { kept: number; megabytes: number; prune_keeps: versions.Settings; over: number } | null;
  /**
   * Set when the tools (MCP, `contexus retrieve`) do not answer from the store described above: it is of another commit,
   * the commit checked out now was read before and kept, and nothing is uncommitted. They answer from that kept revision
   * and read nothing; `changed` and `next_answer` are about the store, which a question on the command line uses.
   */
  tools_answer_from?: { revision: string; commit: string };
  /** not_read: the services listed that the last `link` could not read, each with why. */
  services: { listed: number; linked: boolean; link_again: boolean; not_read: { source: string; why: string }[] };
}

const parse = <T>(s: string | undefined, or: T): T => { try { return s ? JSON.parse(s) as T : or; } catch { return or; } };

export function read(folder: string): Status {
  const root = resolve(folder);
  const path = join(root, '.ctx', 'store.db');
  const head = history.head(root);
  const edited = history.uncommitted(root);
  const listed = linker.listed(root);
  const linked = existsSync(join(root, '.ctx', linker.LinksName));
  const s: Status = { root, store: null, code: 'not read', now: { commit: head, uncommitted: edited === null ? null : edited.length }, changed: { files: 0, first: [] }, other_build: null,
    reading_now: lockHeld(root), next_answer: 'cannot answer', what_to_run: 'contexus init', revisions: null,
    services: { listed, linked, link_again: listed > 0 && outside.unmatched(root), not_read: unread(root) } };
  const db = versions.openForReading(root);
  if (db) {
    try {
      const kept = versions.revisions(db).length, keeps = versions.settings(db);
      s.revisions = { kept, megabytes: Math.round(statSync(versions.pathOf(root)).size / 104_857.6) / 10, prune_keeps: keeps, over: keeps.keep_revisions === null ? 0 : Math.max(0, kept - keeps.keep_revisions) };
    } catch { /* a versioned store of another format: said by `contexus revisions` */ } finally { db.close(); }
  }
  const docs = documents(root);
  if (docs) s.documents = docs;
  if (!existsSync(path)) {
    // The same test a question makes (serve/store.ts): no code store at all, and documents chosen and held.
    if (docs?.answered && docs.scopes.length > 0 && missing(path)) s.next_answer = 'from documents alone';
    return s;
  }
  let meta: harvest.Meta;
  try { meta = harvest.metaOf(path); } catch { s.code = 'store not readable'; s.what_to_run = 'contexus index --force'; return s; }
  s.code = 'read';
  s.store = { commit: meta.snapshot || null, branch: meta.branch || null, written_by: meta.pipeline_version ?? 'not recorded', reading: meta.reading ?? 'source',
    read_seconds: Number.isFinite(Number(meta.read_seconds)) ? Number(meta.read_seconds) : null, megabytes: Math.round(statSync(path).size / 104_857.6) / 10,
    not_read: parse<{ engine: string; why: string }[]>(meta.not_read, []) };
  let stale: fresh.Stale | null = null;
  try { stale = fresh.check(root); } catch { /* a check that cannot be made says nothing */ }
  const now = harvest.pipelineNow((meta.engine ?? '').split('+').filter(e => e.length > 0));
  if (meta.pipeline_version && meta.pipeline_version !== now) s.other_build = now;
  if (stale !== null) s.changed = { files: stale.changed.length, first: stale.changed.slice(0, 10) };
  // The same test the tools make before an answer (serve/tools.ts open).
  if (head !== null && meta.snapshot && meta.snapshot !== head) {
    try {
      const vdb = versions.openForReading(root);
      if (vdb) try { const k = history.keptForNow(root, vdb, meta.engine ?? ''); if (k) s.tools_answer_from = { revision: k.row.id, commit: k.commit }; } finally { vdb.close(); }
    } catch { /* said by `contexus revisions` */ }
  }
  const built = meta.reading === 'build';
  if (stale === null) { s.next_answer = 'from the store'; s.what_to_run = s.other_build !== null ? 'contexus index' : null; }
  else if (!built && stale.readSeconds <= fresh.AutoSeconds) { s.next_answer = 'reads again first'; s.what_to_run = null; }
  else { s.next_answer = 'from the store, with a note'; s.what_to_run = built ? 'contexus index --build' : 'contexus index'; }
  return s;
}

const missing = (path: string): boolean => { try { lstatSync(path); return false; } catch (e) { return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? ''); } };

/** What .ctx/sources.json chooses and when each scope was last synced, from the records `contexus sources status` reads. Null when there is no such file. */
function documents(root: string): Status['documents'] | null {
  if (!existsSync(join(root, '.ctx', overlay.ConfigName))) return null;
  const none = (problem: string, site: string | null = null, minutes: number | null = null, scopes: string[] = []) =>
    ({ site, answered: false, problem, freshness_minutes: minutes, scopes: scopes.map(scope => ({ scope, synced_at: null, outcome: null, current: false })) });
  let c: overlay.Config | null;
  try { c = overlay.config(root); } catch (e) { return none((e as Error).message); }
  if (!c) return none(`.ctx/${overlay.ConfigName} names no Atlassian site`);
  const m = c.sync.freshness_minutes;
  if (c.scopes.length === 0) return none(`.ctx/${overlay.ConfigName} chooses no project, issue, space or page`, c.site, m);
  const identity = home.identityOf(c.tenant);
  if (identity === null) return none(`no identity is signed in for ${c.tenant} on this machine (contexus sources sign-in)`, c.site, m, c.scopes);
  if (!existsSync(home.storePath(c.tenant, identity))) return none(`nothing has been synced for ${c.tenant} by this identity yet (contexus sources sync)`, c.site, m, c.scopes);
  try {
    const old = new Set(due(root));
    return { site: c.site, answered: true, problem: null, freshness_minutes: m,
      scopes: (lastSyncs(root) ?? []).map(x => ({ scope: x.scope, synced_at: x.at, outcome: x.outcome, current: !old.has(x.scope) })) };
  } catch (e) { return none(`the document store could not be read (${(e as Error).message})`, c.site, m, c.scopes); }
}

/** The lines about documents: whether a question gets them, and whether each scope is confirmed current. */
function documentLines(s: Status, command: string): string[] {
  const d = s.documents!;
  if (!d.answered) return [`Documents: not answered: ${d.problem}.`];
  const out = [`Documents: ${d.site}, ${plural(d.scopes.length, 'scope')} chosen in .ctx/${overlay.ConfigName}; a question gets what they say${s.code === 'read' ? ' beside the code' : ''}.`];
  const old = d.scopes.filter(x => !x.current);
  out.push(old.length === 0 ? `Freshness: every scope was synced within the ${d.freshness_minutes} minutes set.`
    : `Freshness: ${old.length} of ${plural(d.scopes.length, 'scope')} not confirmed current (${old.slice(0, 5).map(x => `${x.scope.replace(/^[a-z]+:/, '')} ${x.synced_at ? `last synced ${x.synced_at}` : 'never synced'}`).join('; ')}${old.length > 5 ? '; …' : ''}): what they say is left out of a reply unless asked for. \`${command} sources sync\` reads them again.`);
  return out;
}

function unread(root: string): { source: string; why: string }[] {
  try {
    const doc = JSON.parse(readFileSync(join(root, '.ctx', linker.LinksName), 'utf8')) as { services?: { source?: string; name?: string; problem?: string }[] };
    return (doc.services ?? []).filter(x => typeof x.problem === 'string').map(x => ({ source: x.source ?? x.name ?? '', why: x.problem! }));
  } catch { return []; }
}

function lockHeld(root: string): boolean {
  try { return Date.now() - statSync(join(root, '.ctx', 'reading.lock')).mtimeMs <= 600_000; } catch { return false; }
}

const short = (c: string | null) => (c ? c.slice(0, 10) : 'no commit');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** For a person: a few lines, each one thing. `command` is the command this was run as. */
export function text(s: Status, command = 'contexus'): string {
  const run = (c: string | null) => (c === null ? '' : c.replace(/^contexus\b/, command));
  if (s.store === null && s.documents)
    return [s.code === 'not read' ? `Code:      not read in ${s.root} (.ctx/store.db is not there): a reply holds no code facts. \`${run(s.what_to_run)}\` reads the code; the documents are then answered beside it.`
        : `Code:      the store under .ctx could not be read: no question is answered until \`${run(s.what_to_run)}\` reads the code again.`,
      ...documentLines(s, command),
      `Next:      ${s.next_answer === 'from documents alone' ? 'a question is answered from the documents alone, and says the code was not read.' : 'a question cannot be answered.'}`,
      ...(s.revisions ? [`Kept revisions: ${s.revisions.kept}, ${s.revisions.megabytes} MB.`] : [])].join('\n');
  if (s.store === null)
    return [`Nothing has been read in ${s.root} yet. Run \`${run(s.what_to_run)}\` here.`,
      ...(s.revisions ? [`Kept revisions: ${s.revisions.kept}, ${s.revisions.megabytes} MB.`] : [])].join('\n');
  const st = s.store, out: string[] = [];
  out.push(`Context:   of ${st.commit ? `commit ${short(st.commit)}${st.branch && st.branch !== 'HEAD' ? ` (${st.branch})` : ''}` : 'a folder with no commit'}, read ${st.reading === 'build' ? 'with the build' : 'without the build'} by ${st.written_by}${st.read_seconds !== null ? ` in ${st.read_seconds} s` : ''}; ${st.megabytes} MB.`);
  for (const n of st.not_read) out.push(`Not read:  the ${n.engine === 'dotnet' ? 'C# and Visual Basic' : n.engine} code here, because ${n.why}.`);
  const moved = s.now.commit !== null && st.commit !== null && s.now.commit !== st.commit;
  out.push(`Code now:  ${s.now.commit === null ? 'not a git repository, or no commit yet' : `commit ${short(s.now.commit)}${moved ? ', another commit than the one read' : ', the commit read'}`}${s.now.uncommitted ? `, ${plural(s.now.uncommitted, 'uncommitted file')}` : ''}.`);
  out.push(s.changed.files === 0 ? 'Changed:   no file the context depends on changed since the read.'
    : `Changed:   ${plural(s.changed.files, 'file')} since the read: ${s.changed.first.join(', ')}${s.changed.files > s.changed.first.length ? ` and ${s.changed.files - s.changed.first.length} more` : ''}.`);
  if (s.other_build !== null) out.push(`Tools:     the tools here are ${s.other_build}, not the build that wrote the context: \`${command} index\` reads again.`);
  if (s.documents) out.push(...documentLines(s, command));
  if (s.reading_now) out.push('Reading:   a read of this folder is going on now.');
  out.push(`Next:      ${s.next_answer === 'from the store' ? 'a question is answered from the context as it is.'
    : s.next_answer === 'reads again first' ? `a question reads the code again first (the last read took ${st.read_seconds} s, under ${fresh.AutoSeconds} s).`
    : `a question is answered from the last read, with a note naming what changed, and facts from changed files marked stale. To read again: \`${run(s.what_to_run)}\`.`}`);
  if (s.tools_answer_from) out.push(`Tools:     the tools (MCP, \`${command} retrieve\`) answer from the revision kept for commit ${short(s.tools_answer_from.commit)}, the commit checked out now with nothing uncommitted: their facts are current and they read nothing again. The lines above are about the context in .ctx/store.db, which a question on the command line uses.`);
  if (s.revisions) out.push(`Revisions: ${s.revisions.kept} kept, ${s.revisions.megabytes} MB. Nothing is dropped by itself${s.revisions.over > 0 ? `; ${s.revisions.over} more than the ${s.revisions.prune_keeps.keep_revisions} that prune keeps: \`${command} revisions prune\` lists them, \`--apply\` drops them` : ''}.`);
  else out.push('Revisions: none kept yet.');
  const missed = s.services.not_read.length > 0 ? ` Not read at the last link: ${s.services.not_read.map(n => `${n.source} (${n.why})`).join('; ')}.` : '';
  out.push(`Services:  ${s.services.listed === 0 ? 'none listed in .ctx/services.txt.' : `${s.services.listed} listed${!s.services.linked ? `, not linked yet: run \`${command} link\`` : s.services.link_again ? `; the code was read since they were linked: run \`${command} link\` again` : ', linked'}.${missed}`}`);
  return out.join('\n');
}
