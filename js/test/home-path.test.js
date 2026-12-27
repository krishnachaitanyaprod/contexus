// A path in the code that names a person's home folder is not given as it is written, and what stands for the folder
// is a mark in brackets that the reply explains: never a ~, which an agent reads as the code's own text (and then
// reports that the path cannot be opened). A ~ the code itself writes is given as it is, with no note.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
const evidence = (...args) => { const r = run(dir, 'retrieve', 'evidence', 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const said = (...args) => { const r = run(dir, 'retrieve', 'evidence', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };

let dir, first;
const Note = "1 line holds a person's home folder in a path: it is shown as [home folder]. The file itself has it, written out: [home folder] is not text of the file, and does not stand for a ~ in it.";

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-home-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), '{ "name": "paths" }\n');
  writeFileSync(join(dir, 'src', 'paths.ts'), [
    'export const envFile = process.env.APP_ENV || "/Users/janeplanted/Desktop/app/.env";',
    'export const notes = "~/notes/todo.txt";',
    'export const plain = 1;', ''].join('\n'));
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  first = git(dir, 'rev-parse', 'HEAD').stdout.trim();
  writeFileSync(join(dir, 'src', 'other.ts'), 'export const other = 2;\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'another file');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('a home folder in a path is a mark in brackets with a note that says it is not the code\'s text; the account name is not given', () => {
  const e = evidence('id=src/paths.ts:1', 'around=0');
  assert.deepEqual(e.lines.map(l => l.text), ['export const envFile = process.env.APP_ENV || "[home folder]/Desktop/app/.env";']);
  assert.ok(e.notes.includes(Note), JSON.stringify(e.notes));
  const t = said('id=src/paths.ts:1', 'around=0');
  assert.match(t, /\|\| "\[home folder\]\/Desktop\/app\/\.env";/);
  assert.ok(t.includes(Note), t);
  assert.doesNotMatch(t, /janeplanted|"~\/Desktop/);
});

test('a ~ the code writes is given as written, with no note about it', () => {
  const e = evidence('id=src/paths.ts:2', 'around=0');
  assert.deepEqual(e.lines.map(l => l.text), ['export const notes = "~/notes/todo.txt";']);
  assert.deepEqual(e.notes.filter(n => /home folder|masked/.test(n)), []);
  // Both in one reply: the mark and the code's own ~ are told apart by the brackets and by the note.
  const both = evidence('id=src/paths.ts:1-2', 'around=0');
  assert.deepEqual(both.lines.map(l => /\[home folder\]/.test(l.text)), [true, false]);
  assert.ok(both.notes.includes(Note));
});

test('the file\'s lines at a commit that is not read are given the same way', () => {
  const t = said('id=src/paths.ts:1', `rev=${first}`, 'around=0');
  assert.match(t, /not read: these are the file's lines as git has them/);
  assert.match(t, /\|\| "\[home folder\]\/Desktop\/app\/\.env";/);
  assert.ok(t.includes(`note: ${Note}`), t);
  assert.doesNotMatch(t, /janeplanted/);
});

test('the server\'s instructions say what the two marks are', async () => {
  const { instructions } = await import('../dist/serve/tools.js');
  assert.match(instructions(false), /shown as \[masked\], and a person's home folder in a path as \[home folder\]: neither mark is text of the code\./);
});
