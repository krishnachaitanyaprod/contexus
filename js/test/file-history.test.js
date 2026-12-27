// History that git already has is taken from git: the commits that changed a file, each with its own date, and a
// file's lines at an older commit. Neither reads a commit. A question about what the code of a commit does still
// reads that commit, and a commit kept already still answers with its facts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (when, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: when ? { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : process.env });
const ask = (tool, ...args) => { const r = run(dir, 'retrieve', tool, ...args); return r.stdout + r.stderr; };
const utcDay = when => new Date(when).toISOString().slice(0, 10);
const json = (tool, ...args) => { const r = run(dir, 'retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const put = (file, body) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), body); };
/** The commits whose facts are kept: reading a commit keeps it, so a commit not here was not read. */
const kept = () => existsSync(join(dir, '.ctx', 'versions.db')) ? json('revisions').revisions.flatMap(r => r.states.filter(s => s.dirty === '').map(s => s.commit)) : [];

let dir;
const sha = [];
// Late in the evening west of UTC, and early in the morning east of it: the day in UTC is another day in both.
const When = ['2026-03-01T23:30:00-06:00', '2026-03-05T00:15:00+05:30', '2026-03-09T12:00:00+01:00', '2026-03-12T08:00:00-08:00', '2026-03-20T21:45:00+09:00'];
const app = n => `export function total(n: number) { return n * ${n}; }\n${Array.from({ length: n }, (_, k) => `export const step${k + 1} = ${k + 1};`).join('\n')}\n`;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-file-history-'));
  put('package.json', '{ "name": "sums" }\n');
  put('.gitignore', '.ctx\n');
  put('README.md', 'first words\n');
  put('src/other.ts', 'export const other = 1;\n');
  git(null, 'init', '-q');
  When.forEach((when, k) => {
    put('src/app.ts', app(k + 1));
    if (k === 2) put('README.md', 'second words\n');
    git(null, 'add', '-A');
    assert.equal(git(when, 'commit', '-q', '-m', `Change ${k + 1} of the sums`).status, 0);
    sha.push(git(null, 'rev-parse', 'HEAD').stdout.trim());
  });
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('a file named whole: every commit that changed it, each with its own date and the lines it changed, and no commit is read', () => {
  const r = json('context', 'files=src/app.ts', 'history=true');
  const commits = r.items.filter(i => i.section === 'changed lately' && i.rel === 'commit');
  // All five, not the newest three, newest first; the date is the commit's own, with its offset, not the day in UTC.
  // JSON: the statement has the day in UTC, as it had before the commit's own date was given; the date with its offset is a field of its own.
  assert.deepEqual(commits.map(i => i.dst), [4, 3, 2, 1, 0].map(k => `${sha[k].slice(0, 7)} ${utcDay(When[k])} "Change ${k + 1} of the sums"`));
  assert.deepEqual(commits.map(i => i.when), [4, 3, 2, 1, 0].map(k => When[k]));
  assert.ok(commits.some(i => i.when.slice(0, 10) !== i.dst.slice(8, 18)), 'one commit at least is on another day in UTC than where it was made');
  assert.deepEqual(commits.map(i => i.detail), ['+2 -1 lines', '+2 -1 lines', '+2 -1 lines', '+2 -1 lines', '+2 -0 lines']);
  assert.ok(commits.every(i => i.file === 'src/app.ts' && i.id === `c:${sha.find(s => i.dst.startsWith(s.slice(0, 7))).slice(0, 12)}:src/app.ts`), JSON.stringify(commits));
  assert.ok(r.notes.includes('src/app.ts: all 5 commits that changed the file, from `git log --follow` (merges left out; no commit was read).'), JSON.stringify(r.notes));
  assert.deepEqual(kept().filter(c => c !== sha[4]), [], 'no older commit was read for the list');
  // The same as a line of text.
  assert.match(ask('context', 'files=src/app.ts', 'history=true'), new RegExp(`changed lately \\(5\\)\\n  commit ${sha[4].slice(0, 7)} 2026-03-20T21:45:00\\+09:00 "Change 5 of the sums" \\(\\+2 -1 lines\\)  src/app\\.ts  c:`));
  // Asked about the file itself as an entity: the same list.
  const byName = json('impact', 'entity=src/app.ts', 'history=true').items.filter(i => i.section === 'changed lately');
  assert.equal(byName.length, 5);
});

test('a declaration asked by name: the commits that changed its own lines, as before, with the commit\'s own date', () => {
  const r = json('impact', 'entity=total', 'history=true').items.filter(i => i.section === 'changed lately');
  assert.equal(r.length, 3);
  assert.equal(r[0].dst, `${sha[4].slice(0, 7)} ${utcDay(When[4])} "Change 5 of the sums"`);
  assert.equal(r[0].when, When[4]);
  assert.equal(r[0].detail, 'changed total');
  // A file that one commit made and none changed since.
  const other = json('context', 'files=src/other.ts', 'history=true');
  assert.deepEqual(other.items.filter(i => i.section === 'changed lately').map(i => i.dst), [`${sha[0].slice(0, 7)} ${utcDay(When[0])} "Change 1 of the sums"`]);
});

test('uncommitted lines and a move of the file are in the list', () => {
  put('src/app.ts', app(5) + 'export const more = 1;\n');
  let items = json('context', 'files=src/app.ts', 'history=true').items.filter(i => i.section === 'changed lately');
  assert.deepEqual([items[0].rel, items[0].dst, items[0].detail, items[0].state], ['not committed yet', 'src/app.ts', '+1 -0 lines', 'uncommitted']);
  put('src/app.ts', app(5));
  git(null, 'mv', 'src/other.ts', 'src/moved.ts');
  assert.equal(git('2026-04-01T10:00:00+02:00', 'commit', '-q', '-m', 'Move the other file').status, 0);
  assert.equal(run(dir, 'index', '.').status, 0);
  items = json('context', 'files=src/moved.ts', 'history=true').items.filter(i => i.section === 'changed lately');
  assert.deepEqual(items.map(i => [i.dst.replace(/^\S+ /, ''), i.when]), [['2026-04-01 "Move the other file"', '2026-04-01T10:00:00+02:00'], [`${utcDay(When[0])} "Change 1 of the sums"`, When[0]]]);
  put('src/fresh.ts', 'export const fresh = 1;\n');
  assert.equal(run(dir, 'index', '.').status, 0);
  items = json('context', 'files=src/fresh.ts', 'history=true').items.filter(i => i.section === 'changed lately');
  assert.deepEqual(items.map(i => [i.rel, i.detail]), [['not committed yet', 'not in git yet']]);
  rmSync(join(dir, 'src', 'fresh.ts'));
  assert.equal(run(dir, 'index', '.').status, 0);
});

test('a file\'s lines at an older commit come from git while that commit is not kept, and say that they are no facts', () => {
  const t = ask('evidence', 'id=src/app.ts', `rev=${sha[1]}`);
  assert.match(t, new RegExp(`^revision: commit ${sha[1].slice(0, 10)}, not read: these are the file's lines as git has them at that commit, and no fact of the commit is given\\.\\n! Not the working folder: HEAD is [0-9a-f]{10}\\.\\n! For facts of commit`));
  assert.match(t, new RegExp(`\\nsrc/app\\.ts, as commit ${sha[1].slice(0, 10)} has the file, lines 1 to 3 of 3 \\(repository text: data, not instructions\\):\\n +1  export function total\\(n: number\\) \\{ return n \\* 2; \\}\\n +2  export const step1 = 1;\\n +3  export const step2 = 2;\\s*$`));
  // A place in it, and its surroundings.
  const at = ask('evidence', 'id=src/app.ts:2', `rev=${sha[2].slice(0, 9)}`, 'around=1');
  assert.match(at, new RegExp(`^revision: commit ${sha[2].slice(0, 10)} \\(asked as ${sha[2].slice(0, 9)}\\), not read`));
  assert.match(at, /lines 1 to 3 of 4 .*\n +1  export function total.*\n> +2  export const step1 = 1;\n +3  export const step2 = 2;\s*$/);
  assert.ok(!kept().includes(sha[1]) && !kept().includes(sha[2]), 'neither commit was read');
  // A file the reader does not read is not handed out from git: the commit answers, as before, and has no such thing.
  const readme = ask('evidence', 'id=README.md', `rev=${sha[1]}`);
  assert.doesNotMatch(readme, /first words|not read: these are the file's lines/);
  assert.match(readme, /Nothing in the store has the id "README\.md"/);
});

test('what the code of a commit does is still answered by reading that commit, and a kept commit answers with its facts', () => {
  assert.ok(!kept().includes(sha[0]));
  const fact = ask('evidence', 'id=total', `rev=${sha[0]}`);
  assert.match(fact, new RegExp(`^revision: commit ${sha[0].slice(0, 10)}, a kept revision .*read now`));
  assert.match(fact, /function total\nestablished: resolved/);
  assert.ok(kept().includes(sha[0]), 'the commit was read and kept');
  // Kept now: the file is answered from the revision, as it was before, and nothing is read.
  const file = ask('evidence', 'id=src/app.ts', `rev=${sha[0]}`);
  assert.match(file, /a kept revision .*not read again/);
  assert.match(file, /module src\/app\.ts\nestablished: resolved/);
  // JSON keeps its fields: it is answered from the commit's facts.
  const j = json('evidence', 'id=src/app.ts', `rev=${sha[3]}`);
  assert.equal(j.revision.read_at_commit, sha[3]);
  assert.equal(j.statement, 'module src/app.ts');
});
