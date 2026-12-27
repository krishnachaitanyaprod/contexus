// `evidence` asked by a place in a file (file:line, file:from-to) gives the lines asked for, not the top of the
// declaration they are in; a declaration longer than one reply says so and is continued with from=.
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
const said = (...args) => run(dir, 'retrieve', 'evidence', ...args).stdout;

let dir;
// long() is lines 4 to 154: each line of its body names its own line number.
const body = Array.from({ length: 148 }, (_, k) => `  total += ${k + 4}; // line ${k + 4}`);
const source = ['export const first = 1;', '', 'export function long(): number {', ...body, '  return total;', '}', '', 'export function short(): number {', '  return long();', '}', ''];

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-evidence-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), '{ "name": "places" }\n');
  writeFileSync(join(dir, 'src', 'sums.ts'), source.join('\n').replace('export function long(): number {', 'let total = 0;\nexport function long(): number {'));
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('file:line gives that line with its surroundings, and names the declaration it is in', () => {
  const e = evidence('id=src/sums.ts:120');
  assert.equal(e.line, 120);
  assert.deepEqual(e.lines.map(l => l.n), [117, 118, 119, 120, 121, 122, 123]);
  assert.match(e.lines.find(l => l.n === 120).text, /line 119$/);
  assert.match(e.statement, /^function long, whose lines are 4 to 154$/);
  // As text the line asked for is the one marked.
  assert.match(said('id=src/sums.ts:120'), /\n>  120  /);
});

test('file:from-to gives those lines; more than one reply holds is said with the id that gives the rest', () => {
  const e = evidence('id=src/sums.ts:100-110', 'around=0');
  assert.deepEqual(e.lines.map(l => l.n), [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110]);
  assert.deepEqual(e.notes, []);
  // The lines asked for are given, all of them, up to 400.
  const long = evidence('id=src/sums.ts:10-150', 'around=0');
  assert.deepEqual([long.lines[0].n, long.lines.at(-1).n, long.lines.length], [10, 150, 141]);
  assert.deepEqual(long.notes, []);
  // More than 400 lines are given in parts, and the reply says which id gives the next.
  writeFileSync(join(dir, 'src', 'many.ts'), Array.from({ length: 900 }, (_, k) => `export const v${k + 1} = ${k + 1};`).join('\n') + '\n');
  assert.equal(run(dir, 'index', '.').status, 0);
  const many = evidence('id=src/many.ts:1-2000', 'around=0');
  assert.deepEqual([many.lines[0].n, many.lines.at(-1).n], [1, 401]);
  assert.match(many.notes.join(' '), /^Lines 1 to 401 of the 1 to 900 asked for are shown\. `evidence id=src\/many\.ts:402-900` gives what follows\.$/);
  // A range that runs past the end of the file stops at its last line.
  const end = evidence('id=src/sums.ts:155-400', 'around=0');
  assert.equal(end.lines[0].n, 155);
  assert.ok(end.lines.at(-1).n <= 160, JSON.stringify(end.lines.at(-1)));
});

test('a declaration longer than one reply says where it ends, and from= continues it', () => {
  const top = evidence('id=long', 'around=0');
  assert.deepEqual([top.lines[0].n, top.lines.at(-1).n], [4, 64]);
  assert.match(top.notes.join(' '), /function long is lines 4 to 154: lines 4 to 64 are shown\. `evidence id=long from=65` gives what follows/);
  const next = evidence('id=long', 'from=65', 'around=0');
  assert.deepEqual([next.lines[0].n, next.lines.at(-1).n], [65, 125]);
  const last = evidence('id=long', 'from=126', 'around=0');
  assert.deepEqual([last.lines[0].n, last.lines.at(-1).n], [126, 154]);
  assert.match(last.notes.join(' '), /^function long is lines 4 to 154: lines 126 to 154 are shown\.$/);
  // full=true is about whole lines, as it was: it does not make the part longer.
  assert.deepEqual(evidence('id=long', 'full=true', 'around=0').lines.length, 61);
  // One that fits is given whole, with no note, as before.
  const small = evidence('id=short', 'around=0');
  assert.deepEqual(small.lines.map(l => l.n), [156, 157, 158]);
  assert.deepEqual(small.notes, []);
});

test('a line the file does not have is said, with how many lines it has', () => {
  const e = evidence('id=src/sums.ts:900');
  assert.equal(e.lines.length, 0);
  assert.match(e.notes.join(' '), /src\/sums\.ts has no line 900: it has 15[89] lines\./);
  assert.match(evidence('id=src/nothing.ts:3').notes.join(' '), /Nothing in the store has the id/);
});
