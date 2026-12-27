import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { value } from './redact.js';
import * as gitSafe from './git.js';

// When the code an answer names last changed, read from git when asked, never stored. The commit, its date and its
// subject are read out, the subject masked like a value in code; never who made it.

export interface Range { file: string; start: number; end: number; name: string }
/** Where a commit changed a range: the first changed line in it as the lines are now, and the range's name. */
export interface Place { file: string; line: number; name: string }
/** `when` is the commit's own date as the commit records it, with its offset from UTC (2026-12-03T22:14:05-06:00): the day there, not the day in UTC. */
export interface Change { sha: string; time: number; when: string; subject: string; places: Place[] }
export interface History { changes: Change[]; uncommitted: string[] }

interface Hunk { oldStart: number; oldCount: number; newStart: number; newCount: number }

/**
 * One `git log -L` over every range (it follows each range back through the commits, and sees lines taken out as
 * well as lines put in), then the diff of each of the newest commits laid over the lines as they are now, to say
 * which ranges it changed. Merges are left out: the commit under one is the change.
 */
export function history(root: string, ranges: Range[], newest = 3): History | null {
  if (ranges.length === 0 || git(root, ['rev-parse', '--is-inside-work-tree'])?.trim() !== 'true') return null;
  const files = [...new Set(ranges.map(r => r.file))];
  const inHead = new Set((git(root, ['ls-tree', '-r', '--name-only', 'HEAD', '--', ...files]) ?? '').split('\n').filter(x => x));
  // Lines not committed yet: the ranges they fall in, and where the rest of each range was at HEAD.
  const now = hunks(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--relative', 'HEAD', '--', ...files]) ?? '');
  const uncommitted = ranges.filter(r => !inHead.has(r.file) || (now.get(r.file) ?? []).some(h => touches(h, r))).map(r => r.name);
  const tracked = ranges.filter(r => inHead.has(r.file)).map(r => {
    const hs = now.get(r.file) ?? [];
    const start = back(r.start, hs);
    return { ...r, start, end: Math.max(start, back(r.end, hs)) };
  });
  if (tracked.length === 0) return { changes: [], uncommitted: dedupe(uncommitted) };
  const skip = new Set([...shallowBoundary(root), ...ignoredRevs(root)]);
  const log = git(root, ['log', '-n', String(newest + Math.min(skip.size, 20)), '--no-merges', '--no-patch', '--format=%x01%H %ct %cI %s',
    ...tracked.map(r => `-L${r.start},${r.end}:${r.file}`)], 8000);
  if (log === null) return null;
  const changes: Change[] = [];
  for (const l of log.split('\n')) {
    const m = /^\x01([0-9a-f]{40}) (\d+) (\S+) (.*)$/.exec(l);
    if (!m || skip.has(m[1]) || changes.length >= newest) continue;
    changes.push({ sha: m[1], time: Number(m[2]), when: m[3], subject: subjectOf(m[4]), places: changedBy(root, m[1], ranges) });
  }
  return { changes, uncommitted: dedupe(uncommitted) };
}

/**
 * The commits whose changes fall in any of the ranges, through all of the history: one `git log -L` as above, with no
 * limit. The lines are as they are now, or as commit `at` has them. Left out, as history() leaves them out: the commit
 * a shallow clone stops at (git takes it for the change that made every line) and the commits the repository says to
 * look past. Null where git cannot say.
 */
export function changing(root: string, ranges: Range[], at: string | null = null): Set<string> | null {
  if (ranges.length === 0) return new Set();
  const files = [...new Set(ranges.map(r => r.file))];
  const tip = at ?? 'HEAD';
  const listed = git(root, ['ls-tree', '-r', '--name-only', tip, '--', ...files]);
  if (listed === null) return null;
  const inTip = new Set(listed.split('\n').filter(x => x));
  const now = at ? new Map<string, Hunk[]>() : hunks(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--relative', 'HEAD', '--', ...files]) ?? '');
  const tracked = ranges.filter(r => inTip.has(r.file)).map(r => {
    const hs = now.get(r.file) ?? [];
    const start = back(r.start, hs);
    return { ...r, start, end: Math.max(start, back(r.end, hs)) };
  });
  if (tracked.length === 0) return new Set();
  const log = git(root, ['log', '--no-merges', '--no-patch', '--format=%x01%H', ...tracked.map(r => `-L${r.start},${r.end}:${r.file}`), tip], 8000);
  if (log === null) return null;
  const skip = new Set([...shallowBoundary(root), ...ignoredRevs(root)]);
  return new Set(log.split('\n').filter(l => l.startsWith('\x01')).map(l => l.slice(1).trim()).filter(s => !skip.has(s)));
}

/** The ranges (as the lines are now) a commit's own changes fall in; the innermost when one holds another. */
function changedBy(root: string, sha: string, ranges: Range[]): Place[] {
  const files = [...new Set(ranges.map(r => r.file))];
  const own = hunks(git(root, ['show', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--relative', '--format=', sha, '--', ...files]) ?? '');
  const since = hunks(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--relative', sha, '--', ...files]) ?? '');
  // A file moved since the commit: its changes are under the name it had then, laid over the lines now across the move.
  const there = new Set((git(root, ['ls-tree', '-r', '--name-only', sha, '--', ...files]) ?? '').split('\n'));
  for (const f of files.filter(f => !own.has(f) && !there.has(f))) {
    const old = pathAt(root, sha, f);
    if (old === null || old === f) continue;
    const then = hunks(git(root, ['show', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--relative', '--format=', sha, '--', old]) ?? '').get(old);
    if (!then) continue;
    own.set(f, then);
    since.set(f, hunks(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '-M', '--relative', sha, '--', old, f]) ?? '').get(f) ?? []);
  }
  const at = new Map<Range, number>();
  for (const r of ranges) {
    const h = (own.get(r.file) ?? []).map(h => ({ ...h, newStart: ahead(h.newStart, since.get(r.file) ?? []) })).find(h => touches(h, r));
    if (h) at.set(r, Math.min(Math.max(h.newStart, r.start), r.end));
  }
  const hit = [...at.keys()];
  return hit.filter(r => !hit.some(o => o !== r && o.file === r.file && o.start >= r.start && o.end <= r.end && (o.start > r.start || o.end < r.end)))
    .map(r => ({ file: r.file, line: at.get(r)!, name: r.name }));
}

/** The name a file had at a commit, following it back through moves. */
function pathAt(root: string, sha: string, file: string): string | null {
  const out = git(root, ['log', '--follow', '--relative', '--name-only', '--format=%x01%H', 'HEAD', `^${sha}^@`, '--', file]);
  if (out === null) return null;
  const parts = out.split('\x01').map(x => x.trim().split('\n')).find(x => x[0] === sha);
  return parts?.find((x, i) => i > 0 && x.trim().length > 0)?.trim() ?? null;
}

/** A change touches a range when lines it put in fall inside it, or lines it took out were inside it. */
function touches(h: Hunk, r: Range): boolean {
  if (h.newCount > 0) return h.newStart <= r.end && h.newStart + h.newCount - 1 >= r.start;
  return h.newStart >= r.start && h.newStart < r.end;
}

/** A line as it is now, where it was in the older version the hunks start from. */
function back(line: number, hs: Hunk[]): number {
  let shift = 0;
  for (const h of hs) {
    const end = h.newStart + h.newCount - 1;
    if (h.newCount > 0 && line >= h.newStart && line <= end) return Math.max(1, h.oldStart);
    if (line > (h.newCount > 0 ? end : h.newStart)) shift += h.newCount - h.oldCount;
  }
  return Math.max(1, line - shift);
}

/** A line of an older version, where it is now. */
function ahead(line: number, hs: Hunk[]): number {
  let shift = 0;
  for (const h of hs) {
    const end = h.oldStart + h.oldCount - 1;
    if (h.oldCount > 0 && line >= h.oldStart && line <= end) return h.newStart;
    if (line > (h.oldCount > 0 ? end : h.oldStart)) shift += h.newCount - h.oldCount;
  }
  return line + shift;
}

function hunks(diff: string): Map<string, Hunk[]> {
  const out = new Map<string, Hunk[]>();
  let file: string | null = null;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { file = null; continue; }
    if (l.startsWith('+++ ')) { file = l === '+++ /dev/null' ? null : l.slice(6); continue; }
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (m && file !== null) {
      const h = { oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) };
      out.set(file, [...(out.get(file) ?? []), h]);
    }
  }
  return out;
}

/** The commits a shallow clone stops at: git log would take them for the change that made every line. */
export function shallowBoundary(root: string): string[] {
  const path = git(root, ['rev-parse', '--git-path', 'shallow'])?.trim();
  const file = path ? resolve(root, path) : null;
  return file && existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(x => /^[0-9a-f]{40}$/.test(x)) : [];
}

/** Commits the repository says to look past (reformatting, mass renames): `.git-blame-ignore-revs`. */
function ignoredRevs(root: string): string[] {
  const file = join(root, '.git-blame-ignore-revs');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').map(x => x.trim()).filter(x => /^[0-9a-f]{40}$/.test(x)) : [];
}

export interface FileChange { sha: string; time: number; when: string; subject: string; lines: string }
export interface FileHistory { changes: FileChange[]; more: number; uncommitted: string | null; shallow: boolean }

/**
 * The commits that changed one file, newest first, each with the lines it added and took out: one `git log` that
 * follows the file through moves. No commit is read for it and no range of lines is followed, so it costs the same
 * for a file of ten lines and of ten thousand. Merges are left out, as above; so is the commit a shallow clone stops
 * at, and `shallow` says that it was. Null where git cannot say.
 */
export function ofFile(root: string, file: string, newest = 20): FileHistory | null {
  if (git(root, ['rev-parse', '--is-inside-work-tree'])?.trim() !== 'true') return null;
  const log = git(root, ['log', '--no-merges', '--follow', '--numstat', '--relative', '--format=%x01%H %ct %cI %s', '--', file]);
  if (log === null) return null;
  const lines = (rows: string[]) => { const m = rows.map(l => /^(\d+|-)\t(\d+|-)\t/.exec(l)).find(x => x); return !m ? 'changed' : m[1] === '-' ? 'not text' : `+${m[1]} -${m[2]} lines`; };
  const boundary = new Set(shallowBoundary(root));
  let shallow = false;
  const all: FileChange[] = [];
  for (const block of log.split('\x01').slice(1)) {
    const rows = block.split('\n'), m = /^([0-9a-f]{40}) (\d+) (\S+) (.*)$/.exec(rows[0]);
    if (!m) continue;
    if (boundary.has(m[1])) { shallow = true; continue; }
    all.push({ sha: m[1], time: Number(m[2]), when: m[3], subject: subjectOf(m[4]), lines: lines(rows.slice(1)) });
  }
  const tracked = (git(root, ['ls-files', '--', file]) ?? '').trim().length > 0;
  const now = (git(root, ['diff', '--numstat', '--relative', 'HEAD', '--', file]) ?? '').split('\n').filter(l => l.trim().length > 0);
  return { changes: all.slice(0, newest), more: Math.max(0, all.length - newest), uncommitted: !tracked ? 'not in git yet' : now.length > 0 ? lines(now) : null, shallow };
}

const dedupe = (xs: string[]) => [...new Set(xs)];

/** A subject without the people it names that can be found: a pull request's branch owner, @names, addresses, numbers and keys. */
export function subjectOf(s: string): string {
  s = s.replace(/^(Merge pull request #\d+|Merge branch '[^']*') (?:from|of) \S+/, '$1').replace(/"/g, "'");
  s = value(s).replace(/(^|[\s(])@[A-Za-z0-9][\w-]*(?:\/[\w.-]+)?/g, '$1@[masked]');
  return s.length > 90 ? s.slice(0, 87).trimEnd() + '...' : s;
}

/** The day of a commit in UTC, as JSON has always given it in a commit's statement; `when` is the commit's own date with its offset. */
export function day(time: number): string {
  return new Date(time * 1000).toISOString().slice(0, 10);
}

function git(root: string, args: string[], timeout = 10_000): string | null {
  const r = spawnSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', ...args]), { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], timeout });
  return r.status === 0 ? r.stdout.toString('utf8') : null;
}
