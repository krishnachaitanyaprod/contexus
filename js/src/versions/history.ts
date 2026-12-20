// Reading a state of the code that is not the working folder as last read: a commit, or the working folder read the
// way a commit is. The commit's files are written alone into a temporary folder and read there by the harvester that
// reads this repository, run as a program of its own; the result is kept as a revision (docs/schema-v2.md).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as gitSafe from '../git.js';
import { Database, openReadOnly } from '../sqlite.js';
import { beside, environment, machineStill } from '../environment.js';
import * as versions from './db.js';

export class HistoryError extends Error {}

function git(root: string, args: string[], buffer = false): string | Buffer | null {
  try {
    const out = execFileSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', ...args]), { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000 });
    return buffer ? out : out.toString('utf8');
  } catch { return null; }
}

/** The commit a name stands for (a sha, a branch, a tag, HEAD~3), or null when git knows none. */
export function commitOf(root: string, ref: string): string | null {
  if (!/^[\w./~^@{}-]+$/.test(ref) || ref.startsWith('-')) return null;
  const out = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) as string | null;
  const sha = out?.trim() ?? '';
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

export function head(root: string): string | null { return commitOf(root, 'HEAD'); }

/** The files that differ from HEAD (edited, added, removed, not in git and not ignored), or null when git cannot say. */
export function uncommitted(root: string): string[] | null {
  const split = (s: string) => s.split('\0').filter(x => x.length > 0);
  const diff = git(root, ['diff', '--name-only', '-z', '--no-renames', '--relative', 'HEAD']) as string | null;
  const untracked = diff === null ? null : git(root, ['ls-files', '-z', '--others', '--exclude-standard']) as string | null;
  if (diff === null || untracked === null) return null;
  return [...new Set([...split(diff), ...split(untracked)])].filter(p => !p.startsWith('.ctx/') && !/(^|\/)node_modules\//.test(p)).sort();
}

/** A file's bytes as a commit has them, or null (not in that commit, or the commit is not in this clone). */
export function blob(root: string, commit: string, file: string): Buffer | null {
  const prefix = ((git(root, ['rev-parse', '--show-prefix']) as string | null) ?? '').trim();
  return git(root, ['cat-file', 'blob', `${commit}:${prefix}${file}`], true) as Buffer | null;
}

// ---- the harvester, as a program

interface Harvester { engine: string; command: string; args: string[]; version: string }
const found = new Map<string, Harvester | null>();

/**
 * The program that reads a repository of this engine. The JavaScript reader is this package. The .NET reader is
 * looked for where the person put it (CONTEXUS_DOTNET: its dll or its command) or where `dotnet tool install -g`
 * puts it; never taken from a file in the repository, which could name any program.
 */
export function harvester(engine: string): Harvester | null {
  if (found.has(engine)) return found.get(engine)!;
  let h: Harvester | null = null;
  if (engine === 'js') {
    const bin = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'contexus.js');
    h = { engine, command: process.execPath, args: [bin], version: '' };
  } else if (engine === 'dotnet') {
    const named = process.env.CONTEXUS_DOTNET;
    const tool = join(homedir(), '.dotnet', 'tools', process.platform === 'win32' ? 'contexus.exe' : 'contexus');
    if (named && existsSync(named)) h = /\.dll$/i.test(named) ? { engine, command: 'dotnet', args: [resolve(named)], version: '' } : { engine, command: resolve(named), args: [], version: '' };
    else if (existsSync(tool)) h = { engine, command: tool, args: [], version: '' };
  }
  if (h) {
    const v = spawnSync(h.command, [...h.args, '--version'], { encoding: 'utf8', timeout: 60_000 });
    const m = /contexus (\S+)/.exec(v.stdout ?? '');
    if (v.status === 0 && m) h.version = m[1]; else h = null;
  }
  found.set(engine, h);
  return h;
}

function snapshot(h: Harvester, folder: string, out: string, commit: string): void {
  const r = spawnSync(h.command, [...h.args, 'snapshot', folder, '--out', out, '--commit', commit], { encoding: 'utf8', timeout: 3_600_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0 || !existsSync(out)) throw new HistoryError(`the ${h.engine} reader could not read the files of ${commit.slice(0, 10)}: ${(r.stderr || r.stdout || 'no output').trim().split('\n').slice(-2).join(' ')}`);
}

/** The engine that reads this repository: the one that wrote .ctx/store.db. */
export function engineOf(root: string): string | null {
  const path = join(root, '.ctx', 'store.db');
  if (!existsSync(path)) return null;
  try {
    const db = openReadOnly(path);
    try { return (db.prepare("SELECT value FROM meta WHERE key = 'engine'").get() as { value?: string } | undefined)?.value ?? null; } finally { db.close(); }
  } catch { return null; }
}

export interface Got { rev: string; commit: string; harvested: boolean; seconds: number; row: versions.RevisionRow }

/** A commit's files, alone in a new temporary folder. */
function exportTo(root: string, commit: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'contexus-rev-'));
  const tar = join(dir, 'tree.tar');
  const tree = join(dir, 'tree');
  mkdirSync(tree);
  try {
    execFileSync('git', gitSafe.args(root, ['archive', '--format=tar', '-o', tar, commit]), { stdio: ['ignore', 'ignore', 'pipe'], timeout: 600_000 });
    execFileSync('tar', ['-xf', tar, '-C', tree], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 600_000 });
    rmSync(tar);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw new HistoryError(`git could not give the files of ${commit.slice(0, 10)} (${((e as { stderr?: Buffer }).stderr?.toString() ?? (e as Error).message).trim().split('\n')[0]}). In a shallow clone, older commits are not there.`);
  }
  return dir;
}

/**
 * The revision that is the facts of a commit read from an export by the reader in use now. Kept already: returned.
 * Otherwise the commit is exported, read and kept. `inPlace` also accepts a revision read in the working folder when
 * that commit was checked out (more may have resolved there: what was installed is part of the revision).
 */
export function ofCommit(root: string, db: Database, commit: string, inPlace = false): Got {
  const started = Date.now();
  const engine = engineOf(root);
  if (engine === null) throw new HistoryError(`${join(root, '.ctx', 'store.db')} is not there: run \`contexus index\` in ${root} first`);
  const h = harvester(engine);
  const kept = versions.ofCommit(db, commit).filter(r => r.engine === engine);
  const alone = (r: versions.RevisionRow) => r.states.some(s => s.commit === commit && s.dirty === '' && s.as_commit) && machineStill(r.environment);
  const use = (inPlace ? kept.find(r => !alone(r) && (h === null || r.pipeline === h.version)) : undefined)
    ?? kept.find(r => alone(r) && (h === null || r.pipeline === h.version));
  if (use) { versions.touch(db, use.id); return { rev: use.id, commit, harvested: false, seconds: (Date.now() - started) / 1000, row: use }; }
  if (h === null) throw new HistoryError(engine === 'dotnet'
    ? 'Reading another commit needs the .NET reader as a program, and none was found: set CONTEXUS_DOTNET to its dll or command, or install it with `dotnet tool install -g Contexus`.'
    : `Reading another commit needs the ${engine} reader, which this tool cannot run.`);
  const dir = exportTo(root, commit);
  try {
    const out = join(dir, 'store.db');
    snapshot(h, join(dir, 'tree'), out, commit);
    const r = versions.ingest(db, out, 'export');
    return { rev: r.rev, commit, harvested: true, seconds: (Date.now() - started) / 1000, row: versions.revision(db, r.rev)! };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The working folder as it is now, read the way a commit is (its files alone, nothing installed beside them), so
 * it can be compared with a commit like with like. With nothing uncommitted this is the revision of HEAD.
 */
export function ofWorking(root: string, db: Database): Got {
  const started = Date.now();
  const at = head(root);
  if (at === null) throw new HistoryError('git knows no HEAD commit here');
  const edited = uncommitted(root);
  if (edited === null) throw new HistoryError('git could not say which files are uncommitted');
  if (edited.length === 0) return ofCommit(root, db, at);
  const engine = engineOf(root);
  const h = engine ? harvester(engine) : null;
  if (!h) throw new HistoryError('Reading the working folder for a comparison needs the reader as a program, and none was found.');
  const dir = exportTo(root, at);
  try {
    for (const p of edited) {
      const from = join(root, p), to = join(dir, 'tree', p);
      let isFile = false;
      try { isFile = statSync(from).isFile(); } catch { /* removed */ }
      if (isFile) { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); } else rmSync(to, { force: true });
    }
    const out = join(dir, 'store.db');
    snapshot(h, join(dir, 'tree'), out, at);
    const r = versions.ingest(db, out, 'export', null, edited);
    return { rev: r.rev, commit: at, harvested: true, seconds: (Date.now() - started) / 1000, row: versions.revision(db, r.rev)! };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Keeps .ctx/store.db as a revision when it is not kept yet. Cheap when it is: the store file is the one kept last
 * (same size and time of writing). Null when the store cannot be kept (an older schema) or the versioned store
 * cannot be written; never throws.
 */
export function keepCurrent(root: string): { rev: string; known: boolean; seconds: number } | null {
  const path = join(root, '.ctx', 'store.db');
  if (!existsSync(path)) return null;
  try {
    const st = statSync(path);
    const stamp = `${st.mtimeMs}:${st.size}`;
    const ro = versions.openForReading(root);
    if (ro) {
      // Kept already, with its ways in and out: nothing to write.
      try {
        const last = (ro.prepare("SELECT value FROM info WHERE key = 'kept_store'").get() as { value: string } | undefined)?.value ?? '';
        const id = last.startsWith(stamp + ':') ? last.slice(stamp.length + 1) : null;
        if (id !== null && ro.prepare('SELECT 1 FROM revisions WHERE id = ? AND complete = 1').get(id) !== undefined) {
          const boundary = !existsSync(join(root, '.ctx', 'boundary.json')) || ro.prepare('SELECT 1 FROM boundaries WHERE rev = ?').get(id) !== undefined;
          // Links made since they were last kept (`contexus link` ran) are kept again.
          const links = join(root, '.ctx', 'links.json');
          const linked = !existsSync(links) || ((ro.prepare('SELECT kept_at FROM link_sets WHERE rev = ?').get(id) as { kept_at: string } | undefined)?.kept_at ?? '') >= statSync(links).mtime.toISOString()
            || !madeFrom(links, (ro.prepare('SELECT hash FROM boundaries WHERE rev = ?').get(id) as { hash: string } | undefined)?.hash ?? null);
          if (boundary && linked) return { rev: id, known: true, seconds: 0 };
        }
      } finally { ro.close(); }
    }
    const src = openReadOnly(path);
    let commit: string;
    try {
      const meta = Object.fromEntries((src.prepare("SELECT key, value FROM meta WHERE key IN ('schema_version', 'snapshot')").all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
      if (meta.schema_version !== '4') return null;
      commit = meta.snapshot ?? '';
    } finally { src.close(); }
    const listed = commit ? git(root, ['ls-tree', '-r', '--name-only', '-z', commit]) as string | null : null;
    const tracked = listed === null ? null : new Set(listed.split('\0').filter(x => x.length > 0));
    const db = versions.open(root);
    try {
      const r = versions.ingest(db, path, 'in place', join(root, '.ctx'), null, tracked);
      db.prepare("INSERT INTO info(key, value) VALUES ('kept_store', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`${stamp}:${r.rev}`);
      return { rev: r.rev, known: r.known, seconds: r.seconds };
    } finally { db.close(); }
  } catch { return null; }
}

/** Whether a links file was made from the ways in and out with this hash: only then is it this revision's. */
function madeFrom(links: string, hash: string | null): boolean {
  try { return hash !== null && (JSON.parse(readFileSync(links, 'utf8')) as { made_from?: string }).made_from === hash; } catch { return false; }
}

/**
 * A kept revision that is the working folder as it is now, read in place: HEAD with nothing uncommitted, by this
 * engine, with the same things installed beside the code as now. For a session that finds the store stale (another
 * branch was checked out since): the facts are there already and nothing is read again.
 */
export function keptForNow(root: string, db: Database, engine: string): { row: versions.RevisionRow; commit: string } | null {
  const at = head(root);
  if (at === null) return null;
  const edited = uncommitted(root);
  if (edited === null || edited.length > 0) return null;
  for (const r of versions.ofCommit(db, at)) {
    if (r.engine !== engine) continue;
    const projects = (db.prepare("SELECT e.file FROM v_entities e JOIN revision_units ru ON ru.unit = e.unit AND ru.rev = ? WHERE e.kind = 'project' AND e.file IS NOT NULL").all(r.id) as { file: string }[]).map(p => p.file);
    if (JSON.stringify(environment(root, projects)) === JSON.stringify(beside(r.environment)) && machineStill(r.environment)) return { row: r, commit: at };
  }
  return null;
}
