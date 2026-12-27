// Many facts of one relation at one thing (a registry that imports hundreds of files, a helper called from
// everywhere) are given as names with their lines, not a line each, so they fit in one reply. What is counted is
// said by name: relationships, distinct things, lines. None of them is the number of entries in the code.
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
const git = (...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
const text = (tool, ...args) => { const r = run(dir, 'retrieve', tool, ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };
const json = (tool, ...args) => JSON.parse(text(tool, 'format=json', ...args));
const put = (file, body) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), body); };

let dir;
const Scenes = Array.from({ length: 20 }, (_, k) => `Scene${String(k + 1).padStart(2, '0')}`);
// 24 entries: the 20 scenes, and four more that load a scene already in the list under another id.
const entries = [...Scenes.map(s => [s, s]), ['Scene01Long', 'Scene01'], ['Scene02Long', 'Scene02'], ['Scene03Long', 'Scene03'], ['Scene04Long', 'Scene04']];
const Registry = `import { format } from './util/format';\nimport path from 'node:path';\n\nexport const registry = [\n${entries.map(([id, s]) => `  { id: "${id}", load: () => import("./scenes/${s}") },`).join('\n')}\n];\nexport const title = format(path.basename('x'));\n`;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-fan-'));
  put('package.json', '{ "name": "reels" }\n');
  put('.gitignore', '.ctx\n');
  put('src/util/format.ts', 'export function format(s: string): string { return s.trim(); }\n');
  for (const s of Scenes) put(`src/scenes/${s}.ts`, `import { format } from '../util/format';\nexport function Card(): string { return format('${s}'); }\nexport function Title(): string { return format('a') + format('b'); }\n`);
  put('src/registry.ts', Registry);
  put('src/few.ts', "import { format } from './util/format';\nimport { registry } from './registry';\nexport const few = format(String(registry.length));\n");
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'start');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('a file that imports many: one line of names with their lines, and each count said for what it is', () => {
  const t = text('neighbours', 'entity=src/registry.ts', 'relations=imports', 'direction=out');
  assert.match(t, /\nout: imports \(22\)\n  src\/registry\.ts imports: 22 relationships to 22 distinct things \(21 files, 1 package\), stated at 22 lines of src\/registry\.ts\.\n/);
  // 24 entries in the code, 22 relationships: the reply says that the one is not the other.
  assert.match(t, /These counts are of different things\. A relationship is one stored fact: something named on several lines can be one relationship, given at the first of them\. None of them counts the statements, calls or entries of a list in the code: count those in the file\./);
  assert.match(t, /One fact whole, with its source: `evidence id=<file>:<line>`\. A name's handle: `resolve`\. Every fact on a line of its own, with its id: format=json\./);
  // Every file is there with its line; what import() loads when the code runs is told apart from what the file's top names.
  assert.match(t, /\n    src\/util\/: format\.ts :1\n/);
  assert.match(t, /\n    packages: node:path :2\n/);
  assert.match(t, new RegExp(`\\n    loaded by import\\(\\) when the code runs, src/scenes/: ${Scenes.map((s, k) => `${s}\\.ts :${k + 5}`).join(', ')}\\n`));
  // No fact is on a line of its own, and none is left out.
  assert.doesNotMatch(t, /  f:[0-9a-f]{16}/);
  assert.doesNotMatch(t, /Not shown/);
});

test('each name leads to its fact: the line with evidence, every fact with its id as JSON', () => {
  const e = json('evidence', 'id=src/registry.ts:9');
  assert.equal(e.line, 9);
  assert.match(e.lines.find(l => l.n === 9).text, /id: "Scene05", load: \(\) => import\("\.\/scenes\/Scene05"\)/);
  const j = json('neighbours', 'entity=src/registry.ts', 'relations=imports', 'direction=out');
  assert.equal(j.items.length, 22);
  assert.ok(j.items.every(i => /^f:[0-9a-f]{16}$/.test(i.id) && i.rel === 'imports' && i.file === 'src/registry.ts' && typeof i.line === 'number'));
});

test('many facts into one thing: the callers under the file each is in, two of one name in two files counted as two', () => {
  const t = text('neighbours', 'entity=format', 'relations=calls', 'direction=in');
  // 20 files with a Card that calls once and a Title that calls twice on one line; registry.ts and few.ts once each. The
  // code has 62 calls; 42 relationships are stored (two calls on a line of one function are one), of 42 things.
  assert.match(t, /\nin: calls \(42\)\n  calls format: 42 relationships from 42 distinct things \(42 symbols\), stated at 42 lines of 22 files\.\n/);
  assert.match(t, /\n    in src\/scenes\/Scene07\.ts: Card :2, Title :3\n/);
  assert.match(t, /Each name is followed by the line it is stated at, in the file named with it or above it\./);
});

test('a few facts are given a line each, as before, and what the budget leaves out is said in the summary', () => {
  const few = text('neighbours', 'entity=src/few.ts', 'relations=imports', 'direction=out');
  assert.match(few, /\nout: imports \(2\)\n  src\/few\.ts imports src\/util\/format\.ts  src\/few\.ts:1  \| import \{ format \} from '\.\/util\/format';  f:[0-9a-f]{16}\n/);
  assert.doesNotMatch(few, /relationships/);
  const cut = text('neighbours', 'entity=format', 'relations=calls', 'direction=in', 'budget=300');
  const m = /\nin: calls \((\d+) of 42\)\n  calls format: (\d+) of 42 relationships are given here \(the budget left out the rest; what follows counts those given\), from (\d+) distinct things/.exec(cut);
  assert.ok(m && m[1] === m[2] && Number(m[1]) < 42 && Number(m[3]) <= Number(m[1]), cut);
  assert.match(cut, new RegExp(`Not shown, to stay within 300 tokens: in: calls ${42 - Number(m[1])}\\.`));
});
