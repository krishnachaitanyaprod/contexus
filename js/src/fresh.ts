// Is .ctx/ still what the code says? The code is compared with what the last read saw, without reading it again:
// git names the files that may have changed since the commit that was read, and only those are fingerprinted.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileHash, plural } from './facts.js';
import { openReadOnly } from './sqlite.js';
import { walk, Workspace } from './workspace.js';
import { Meta, JsCovers, covered, coveredBy, label, partsOf, RestoreOutput, Absent } from './parts.js';
import { own as ownFingerprint, version as pkgVersion } from './fingerprint.js';
import * as gitSafe from './git.js';
import * as place from './place.js';

/** A last read that took less than this is done again before answering; a longer one is only reported. */
export const AutoSeconds = 5;

export interface Stale {
  /** Files that differ from the last read: changed, new or gone. */
  changed: string[];
  /** The version of Contexus that made the last read, when it is not this one. */
  version: string | null;
  readSeconds: number;
  /** A read of the code in the background: started by this question, or already going on. */
  reading?: 'started' | 'going';
  /** The readers whose files changed: only they need to read again. */
  engines?: string[];
  /** The last read was made without the build (.NET). */
  noBuild?: boolean;
}

const EnvFile = /(^|\/)\.env(\.[^/]+)?$/;

/** For the JavaScript reader at the time it reads: what a file is to it. The rule the store keeps (parts.ts). */
const kind = (path: string): 'source' | 'watched' | null => covered(JsCovers, path);

/** A file's fingerprint, null when it is not there. For a settings file only the names in it count, never the values. */
function fingerprint(root: string, path: string): string | null {
  const abs = join(root, path);
  try { if (!statSync(abs).isFile()) return null; } catch { return null; }
  try {
    if (!EnvFile.test(path)) return fileHash(abs);
  } catch { return 'unreadable'; }
  let text = '';
  try { text = readFileSync(abs, 'utf8'); } catch { return 'unreadable'; }
  const names = text.split('\n').map(l => /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=/.exec(l)?.[1] ?? '').filter(n => n.length > 0);
  return 'names:' + createHash('sha1').update(names.join('\n')).digest('hex');
}

/** At index time: the fingerprints of the watched files, and of code files left out (too large, minified). */
export function watched(root: string, ws: Workspace, read: Map<string, string>): Record<string, string> {
  const paths = new Set([...ws.all.filter(p => kind(p) === 'watched'), ...ws.envFiles.map(e => e.file), ...ws.sources.filter(s => !read.has(s))]);
  const out: Record<string, string> = {};
  for (const p of [...paths].sort()) {
    const f = fingerprint(root, p);
    if (f !== null) out[p] = f;
  }
  return out;
}

/**
 * At index time: the files that differed from the commit when they were read (edited, not in git). git stops naming
 * one once the edit is undone, so these are looked at again every time.
 */
export function uncommitted(root: string, commit: string): string[] {
  return commit.length === 0 ? [] : candidates(root, commit).filter(p => kind(p) !== null).sort();
}

/** The files that differ from the last read: those it took in that are not as they were, and those that are new to it. */
export interface Differences {
  /** Files the read took in that changed or are gone. */
  changed: string[];
  /** Files that were not there for the read and that a reader of this store would take in. */
  added: string[];
}

/**
 * What differs from the last read, from the store alone: its meta and the fingerprints of the files it read. The one
 * comparison behind `status`, a question on the command line and the tools: they give the same files for the same
 * folder. A file counts when the read took it in, or when a reader of the store says it covers it (parts.ts): one in
 * a folder the readers leave out (vendor, build output) is neither changed nor new, in git or not.
 */
export function differences(root: string, meta: Meta, stored: ReadonlyMap<string, string>): Differences {
  const parts = partsOf(meta);
  let watch: Record<string, string> = {};
  try { watch = JSON.parse(meta.watched ?? '{}') as Record<string, string>; } catch { /* an older store: code files only */ }
  const changed = new Set<string>(), added = new Set<string>();
  const seen = new Map<string, string | null>();
  const now = (p: string) => { if (!seen.has(p)) seen.set(p, fingerprint(root, p)); return seen.get(p)!; };
  // A settings file is compared by the names in it, whatever the reader kept for it.
  // A restore output that was not there at the read is kept as "absent": it differs once it is there.
  const kept = (p: string) => { const v = (EnvFile.test(p) ? undefined : stored.get(p)) ?? watch[p] ?? null; return v === Absent && RestoreOutput.test(p) ? null : v; };
  const differs = (p: string) => kept(p) !== now(p);
  for (const p of Object.keys(watch)) if (differs(p)) changed.add(p);
  for (const p of stored.keys()) if (!existsSync(join(root, p))) changed.add(p);
  let edited: string[] = [];
  try { edited = JSON.parse(meta.uncommitted ?? '[]') as string[]; } catch { /* none recorded */ }
  for (const p of [...candidates(root, meta.snapshot ?? ''), ...edited]) {
    if (changed.has(p) || added.has(p)) continue;
    const known = stored.has(p) || p in watch;
    if (!known && coveredBy(parts, p).length === 0) continue;
    if (differs(p)) (known ? changed : added).add(p);
  }
  return { changed: [...changed].sort(), added: [...added].sort() };
}

/**
 * What changed since the last read of this folder, or null when nothing did. Asked of the store alone: each reader
 * said, when it wrote its part, which files shape its facts, so this is the same check for every language.
 * `engines` are the readers whose files changed: only they need to read again.
 */
export function check(root: string, _version?: string): Stale | null {
  const path = join(root, '.ctx', 'store.db');
  if (!existsSync(path)) return null;
  let meta: Meta;
  let stored: Map<string, string>;
  const db = openReadOnly(path);
  try {
    meta = Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
    stored = new Map((db.prepare('SELECT path, hash FROM files').all() as { path: string; hash: string }[]).map(r => [r.path, r.hash]));
  } finally {
    db.close();
  }
  const parts = partsOf(meta);
  const d = differences(root, meta, stored);
  const changed = new Set([...d.changed, ...d.added]);
  // The build of this package that wrote its part, when it is not this one. Another reader's build is asked of that reader by `contexus index` and `contexus doctor`.
  const now = label('js', pkgVersion(), ownFingerprint());
  const wrote = (meta.pipeline_version ?? '').split(', ');
  const other = meta.schema_version !== '5' ? `${meta.pipeline_version ?? 'an older version'} (an older layout of the store)`
    : parts.js && !wrote.includes(now) ? (wrote.find(w => w.startsWith('js@')) ?? meta.pipeline_version ?? 'another build').replace(/^js@/, '') : null;
  if (changed.size === 0 && other === null) return null;
  const engines = new Set<string>();
  for (const p of changed) for (const e of coveredBy(parts, p)) engines.add(e);
  if (other !== null) for (const e of Object.keys(parts)) if (e === 'js' || meta.schema_version !== '5') engines.add(e);
  return { changed: [...changed].sort(), version: other, readSeconds: Number(meta.read_seconds ?? 'NaN'), engines: [...engines].sort(), noBuild: meta.reading !== 'build' };
}

/** True when no file the last read depends on changed since, and this build of the package wrote its part. */
export function upToDate(root: string, _version?: string): boolean {
  return existsSync(join(root, '.ctx', 'store.db')) && check(root) === null;
}

/** The files that may differ from the commit read last: changed since it, or not in git. Every file when git cannot say. */
function candidates(root: string, commit: string): string[] {
  const split = (s: string) => s.split('\0').filter(x => x.length > 0);
  if (commit.length > 0) {
    const diff = git(root, 'diff', '--name-only', '-z', '--no-renames', '--relative', commit);
    const untracked = diff === null ? null : git(root, 'ls-files', '-z', '--others', '--exclude-standard');
    if (diff !== null && untracked !== null) return [...split(diff), ...split(untracked)];
  }
  const listed = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
  return listed !== null ? split(listed) : walk(root);
}

function git(root: string, ...args: string[]): string | null {
  try {
    return execFileSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', ...args]), { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Reads the code again in the background, so the next question has it: a detached `contexus index --background`,
 * which reads only if no other read is going on. Nothing waits for it, and the store it writes replaces the old one
 * in one step. CONTEXUS_NO_BACKGROUND=1 turns it off.
 */
export function readInBackground(root: string): 'started' | 'going' | null {
  if (process.env.CONTEXUS_NO_BACKGROUND === '1') return null;
  if (reading(root)) return 'going';
  try {
    const bin = fileURLToPath(new URL('../bin/contexus.js', import.meta.url));
    spawn(process.execPath, [bin, 'index', root, '--background'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return 'started';
  } catch {
    return null;
  }
}

/** A read of this folder is going on: its lock is there and was not left over from one that was stopped. */
function reading(root: string): boolean {
  try { return Date.now() - statSync(join(root, '.ctx', 'reading.lock')).mtimeMs <= 600_000; } catch { return false; }
}

/** One line for a person: what changed, which of it is in this answer, and how to read it again. */
export function note(s: Stale, inAnswer: string[]): string {
  const took = Number.isFinite(s.readSeconds) ? ` (the last read took ${Math.max(1, Math.round(s.readSeconds))} s)` : '';
  const again = s.reading === 'started' ? `The code is being read again in the background${took}: ask again after that.`
    : s.reading === 'going' ? 'The code is being read again in the background: ask again after that.'
    : s.noBuild === false ? (process.env.CONTEXUS_NO_BACKGROUND === '1' ? 'Run `contexus index --build` to read the code again.' : 'The last read used the build, which is never run by itself: run `contexus index --build` to read the code again.')
    : 'Run `contexus index` to read the code again.';
  const version = s.version !== null ? `The last read was made by Contexus ${s.version}. ` : '';
  if (s.changed.length === 0) return `Note: ${version}${again}`;
  const shown = inAnswer.slice(0, 3).join(', ') + (inAnswer.length > 3 ? ` and ${inAnswer.length - 3} more` : '');
  const what = s.changed.length === 1 && inAnswer.length === 1 ? `${inAnswer[0]}, which this answer uses, changed since the last read.`
    : inAnswer.length > 0 ? `${plural(s.changed.length, 'file')} changed since the last read, ${inAnswer.length} of them in this answer (${shown}).`
    : `${plural(s.changed.length, 'file')} changed since the last read. None of them is in this answer, but anything new in them is missing from it too.`;
  return `Note: ${version}${what} ${again}`;
}

export function toJson(s: Stale, inAnswer: string[]): Record<string, unknown> {
  return { files: s.changed.length, in_this_answer: inAnswer, read_by_version: s.version ?? undefined, reading_again: s.reading ? 'in the background' : undefined, read_again_with: 'contexus index' };
}

/**
 * Only one reading at a time in a folder: another question asked meanwhile answers from the last read.
 * A lock older than ten minutes is left over from a reading that was stopped, and is taken over.
 */
export function lock(root: string): (() => void) | null {
  place.check(root, 'write');
  const file = join(root, '.ctx', 'reading.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => { try { if (owner(file) === process.pid) rmSync(file); } catch { /* already gone */ } };
    } catch (e) {
      // Not "it is there already": the folder cannot be written (read-only, no permission, a file where a folder should be).
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EISDIR') throw new LockError(code === 'ENOENT' || code === 'ENOTDIR'
        ? `${join(root, '.ctx')} is not a folder that can be written into`
        : `${join(root, '.ctx')} cannot be written into (${code ?? 'unknown error'}): it is read-only, or belongs to another user`);
      if (!recover(file)) return null;
    }
  }
  return null;
}

/** Whether the process is running. One of another user (EPERM) is. */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/**
 * Whether the lock is left behind: the process it names has ended, or it names none (empty, a folder, not a number)
 * and is older than three seconds; the command that makes one writes its process id at once. A lock whose process is
 * running is never left behind, however old: a long read is not taken over.
 */
function abandoned(file: string): boolean {
  let age: number;
  try { age = Date.now() - statSync(file).mtimeMs; } catch { return false; }
  const pid = owner(file);
  if (pid === null) return age > 3_000;
  if (pid < 0) return false;
  return pid !== process.pid && !alive(pid);
}

/**
 * Removes a lock that is left behind. Two commands that both find it must not both remove "it": the second would
 * remove the lock the first has just taken. So one at a time, under a lock of its own, and the lock is looked at
 * again there before it is removed. Returns whether it is gone.
 */
function recover(file: string): boolean {
  if (!abandoned(file)) return false;
  const turn = `${file}.recover`;
  let fd: number;
  try { fd = openSync(turn, 'wx'); }
  catch {
    // Another command is removing it now; one that ended in the middle of that left its turn behind.
    try { const pid = owner(turn); if (pid !== null && pid > 0 ? !alive(pid) : Date.now() - statSync(turn).mtimeMs > 30_000) rmSync(turn, { force: true }); } catch { /* gone */ }
    return false;
  }
  try {
    writeSync(fd, String(process.pid));
    if (!abandoned(file)) return false;
    rmSync(file, { recursive: true, force: true });
    return true;
  } catch { return false; }
  finally { closeSync(fd); try { rmSync(turn, { force: true }); } catch { /* gone */ } }
}

/** The lock could not be taken for a reason waiting will not change. */
export class LockError extends Error {}

/** The process a lock file names, or null when it names none. */
function owner(file: string): number | null {
  try {
    const pid = Number(readFileSync(file, 'utf8').trim() || 'x');
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (e) {
    // Read between its making and its writing, or gone meanwhile: not known yet. A folder or an unreadable file names nobody.
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? -1 : null;
  }
}

/** How long a read asked for by a person waits for another read before it says so and stops. */
const MaxWaitMs = Number(process.env.CONTEXUS_LOCK_WAIT_SECONDS ?? 1200) * 1000;

/**
 * The lock for a read a person asked for (`contexus index`): a read going on is waited for, then this one starts.
 * A lock whose command is no longer running was left over, and is taken over at once. The wait has an end: after
 * twenty minutes the command stops and says which process holds the lock.
 */
export async function lockWaiting(root: string, waiting: () => void): Promise<() => void> {
  const file = join(root, '.ctx', 'reading.lock');
  try { mkdirSync(join(root, '.ctx'), { recursive: true }); }
  catch (e) { throw new LockError(`${join(root, '.ctx')} could not be made (${(e as NodeJS.ErrnoException).code ?? 'unknown error'}): the folder is read-only, or something that is not a folder has that name`); }
  const started = Date.now();
  for (let said = false; ; ) {
    const release = lock(root);
    if (release !== null) return release;
    const pid = owner(file);
    if (Date.now() - started > MaxWaitMs)
      throw new LockError(`another command has been reading the code here for ${Math.round((Date.now() - started) / 60000)} minutes${pid !== null && pid > 0 ? ` (process ${pid})` : ''}. Stop it, or remove ${file} if it is left over, and run this again`);
    if (!said) { said = true; waiting(); }
    await new Promise(done => setTimeout(done, 250));
  }
}
