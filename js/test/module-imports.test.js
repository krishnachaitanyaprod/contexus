// What a file imports is a fact about the file. It is given beside a call the reader could not follow (the call may
// run something the file imports) and for a change to a file (who imports it), always as that and never as a call.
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
const Plugins = ['audit', 'billing', 'mail', 'search', 'stock'];
const Beside = 'imports of src/host.ts, the file an unresolved call above is in (facts about the file, not calls: no call was resolved to them, and the unresolved call may run one)';

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-imports-'));
  put('package.json', '{ "name": "host" }\n');
  put('.gitignore', '.ctx\n');
  put('src/log.ts', 'export function log(s: string): void { console.log(s); }\nexport function quiet(): void {}\n');
  for (const p of Plugins) put(`src/plugins/${p}.ts`, `import { log } from '../log';\nexport function start(): void { log('${p}'); }\n`);
  // runAll calls start() on a value of unknown type: the reader cannot say that it runs the plugins the file imports.
  put('src/host.ts', `${Plugins.map(p => `import * as ${p} from './plugins/${p}';`).join('\n')}\nimport { log } from './log';\n\nconst registry: any[] = [${Plugins.join(', ')}];\nexport function runAll(): void {\n  for (const p of registry) p.start();\n  log('done');\n}\nexport function plain(): void {\n  log('plain');\n}\n`);
  // A registry of 45 modules, started the same way.
  for (let k = 1; k <= 45; k++) put(`src/m/m${String(k).padStart(2, '0')}.ts`, `export function start(): void {}\n`);
  put('src/big.ts', `${Array.from({ length: 45 }, (_, k) => `import * as m${k + 1} from './m/m${String(k + 1).padStart(2, '0')}';`).join('\n')}\nconst all: any[] = [${Array.from({ length: 45 }, (_, k) => `m${k + 1}`).join(', ')}];\nexport function startAll(): void {\n  for (const m of all) m.start();\n}\n`);
  put('src/two.ts', "import { log } from './log';\nconst sinks: any[] = [];\nexport function relay(): void {\n  for (const s of sinks) s.start();\n  log('sent');\n}\n");
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'start');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('beside a call the reader could not follow: what the file imports, as facts about the file and not as calls', () => {
  const r = json('slice', 'entity=runAll');
  assert.ok(r.items.some(i => i.rel === 'unresolved' && /^calls on a value whose type the reader does not know/.test(i.dst)), JSON.stringify(r.items.map(i => `${i.section}: ${i.rel} ${i.dst}`)));
  const beside = r.items.filter(i => i.section === Beside);
  assert.deepEqual(beside.map(i => i.dst).sort(), ['src/log.ts', ...Plugins.map(p => `src/plugins/${p}.ts`)]);
  // Each is the file's import, with the line it is written on: the source is the file, never runAll, and the relation is never a call.
  assert.ok(beside.every(i => i.rel === 'imports' && i.src === 'src/host.ts' && i.file === 'src/host.ts' && typeof i.line === 'number'), JSON.stringify(beside));
  // No call of runAll to a plugin is made up: what it is known to run is log alone.
  const called = r.items.filter(i => i.section !== Beside && ['calls', 'references'].includes(i.rel)).map(i => i.dst);
  assert.ok(called.includes('log') && !called.some(d => /start|plugins/.test(String(d))), JSON.stringify(called));
  const t = text('slice', 'entity=runAll');
  assert.ok(t.indexOf('\nunresolved (') < t.indexOf(`\n${Beside} (6)`), t);
  assert.match(t, /\n  src\/host\.ts imports: 6 relationships to 6 distinct things \(6 files\), stated at 6 lines of src\/host\.ts\.\n/);
  assert.match(t, /\n    src\/plugins\/: audit\.ts :1, billing\.ts :2, mail\.ts :3, search\.ts :4, stock\.ts :5\n    src\/: log\.ts :6\n/);
  // The same beside the code a task names.
  assert.equal(json('context', 'symbols=runAll').items.filter(i => i.section === Beside).length, 6);
});

test('code with no such call gets no imports beside it; a file with a few gets a line each under the same heading', () => {
  assert.ok(!json('slice', 'entity=plain').items.some(i => /^imports of /.test(i.section)));
  assert.ok(!json('slice', 'entity=log').items.some(i => /^imports of /.test(i.section)));
  const t = text('slice', 'entity=relay');
  assert.match(t, /\nimports of src\/two\.ts, the file an unresolved call above is in \(facts about the file, not calls: no call was resolved to them, and the unresolved call may run one\) \(1\)\n  src\/two\.ts imports src\/log\.ts  src\/two\.ts:1 /);
});

test('a long list of imports beside an unresolved call: the first of them, how many there are, and how to list all', () => {
  const r = json('slice', 'entity=startAll');
  const beside = r.items.filter(i => /^imports of src\/big\.ts, /.test(i.section));
  assert.equal(beside.length, 40);
  assert.deepEqual(beside.map(i => i.line), Array.from({ length: 40 }, (_, k) => k + 1));
  assert.ok(beside.every(i => i.section.endsWith('; the first 40 of its 45 are given, and `neighbours entity=src/big.ts relations=imports direction=out` gives all)')), beside[0].section);
  // Asked for, all 45 are given.
  assert.equal(json('neighbours', 'entity=src/big.ts', 'relations=imports', 'direction=out').items.length, 45);
  assert.match(text('neighbours', 'entity=src/big.ts', 'relations=imports', 'direction=out'), /src\/big\.ts imports: 45 relationships to 45 distinct things \(45 files\)/);
});

test('a change to a file: the files that import it, apart from the uses of what is in it', () => {
  const r = json('impact', 'entity=src/log.ts');
  const by = r.items.filter(i => /^files that import src\/log\.ts \(a fact about each file, not a use of a member/.test(i.section));
  assert.deepEqual(by.map(i => i.src).sort(), ['src/host.ts', ...Plugins.map(p => `src/plugins/${p}.ts`), 'src/two.ts']);
  assert.ok(by.every(i => i.rel === 'imports' && i.dst === 'src/log.ts'));
  const t = text('impact', 'entity=src/log.ts');
  assert.match(t, /\n  imports src\/log\.ts: 7 relationships from 7 distinct things \(7 files\), stated at 7 lines of 7 files\.\n/);
  assert.match(t, /\n    src\/: host\.ts :6, two\.ts :1\n/);
  assert.ok(t.indexOf('\ndirect users (') < t.indexOf('\nfiles that import src/log.ts'), t);
  // Asked about one function of the file: its users are its callers; the importers are counted in a note, not listed as users.
  const one = json('impact', 'entity=quiet');
  assert.ok(!one.items.some(i => /^files that import/.test(i.section)));
  assert.ok(!one.items.some(i => i.section === 'direct users'), 'nothing uses quiet');
  assert.ok(one.notes.includes('7 files import src/log.ts, the file quiet is in. That is a fact about those files, not a use of quiet: its uses are the direct users above. `neighbours entity=src/log.ts relations=imports direction=in` lists them.'), JSON.stringify(one.notes));
});
