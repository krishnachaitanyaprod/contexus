// What the read took in, what `status` calls changed and what the tools call changed are one thing. The read chooses
// its files by a rule (parts.ts covered); the checks before an answer ask the same rule of the store. These tests hold
// them to each other on a repository made of the shop fixture, in git and out of it: a folder that nobody edits is
// never called changed, by anyone, however often it is asked; a file the readers leave out is neither changed nor new;
// and every real change is named by status and by the tools alike, and is gone after one read.
// Run with: npm test (builds first).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { covered, coveredBy, partsOf, JsCovers, DotnetCovers } from '../dist/parts.js';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const dotnetReader = ['Release', 'Debug'].flatMap(c => ['net10.0', 'net8.0'].map(f => join(here, '..', '..', 'src', 'Ctx', 'bin', c, f, 'Ctx.dll'))).find(existsSync);
let work, home;
const env = (more = {}) => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_HOME: home, ...more });
const run = (dir, args, more) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: env(more) });
const git = (dir, ...a) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const put = (dir, path, text = `export function f${path.replace(/\W/g, '_')}() { return 1; }\n`) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };

function index(dir, more) {
  const r = run(dir, ['index', '.'], more);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}
/** What the store holds of the read: the files it read as code, and the files it took in besides. */
function taken(dir) {
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  try {
    const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map(r => [r.key, r.value]));
    return { files: db.prepare('SELECT path FROM files ORDER BY path').all().map(r => r.path), watched: Object.keys(JSON.parse(meta.watched ?? '{}')).sort(), meta,
      ok: db.prepare('PRAGMA integrity_check').get().integrity_check };
  } finally { db.close(); }
}
/** What status says changed. */
function status(dir, more) {
  const r = run(dir, ['status', '--json'], more);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const s = JSON.parse(r.stdout);
  return { changed: s.changed.first, count: s.changed.files, next: s.next_answer };
}
/** What a tool says changed. */
function tool(dir, more, ...args) {
  const r = run(dir, ['retrieve', 'context', 'task=checkout', 'format=json', ...args], more);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout).revision;
}
/** Status and the tools say the same files, and they are these. */
function same(dir, expected, more) {
  const s = status(dir, more), t = tool(dir, more);
  const said = [...t.changed_since_read, ...t.new_since_read].sort();
  assert.deepEqual(s.changed, said, 'status and the tools name different files');
  assert.deepEqual(said, [...expected].sort());
  assert.equal(t.state, expected.length > 0 ? 'stale' : 'current');
  assert.equal(s.next === 'from the store', expected.length === 0);
}
/** The shop fixture as a repository of its own, committed and read. */
function shop(name, { inGit = true, more } = {}) {
  const dir = join(work, name);
  cpSync(join(here, 'fixtures', 'shop'), dir, { recursive: true });
  if (inGit) { git(dir, 'init', '-q', '-b', 'main'); writeFileSync(join(dir, '.gitignore'), '.ctx/\nignored/\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start'); }
  index(dir, more);
  return dir;
}
/** Several tool calls to one MCP server, as an agent makes them: the text of each reply. */
function mcp(dir, calls, more) {
  const lines = [{ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...calls.map(([name, args], i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name, arguments: args } }))];
  const r = spawnSync(process.execPath, [bin, 'mcp', '--in', dir], { input: lines.map(l => JSON.stringify(l)).join('\n') + '\n', encoding: 'utf8', env: more, maxBuffer: 1 << 28 });
  const out = r.stdout.trim().split('\n').map(l => JSON.parse(l)).filter(o => o.id > 0);
  assert.equal(out.length, calls.length, r.stderr);
  return out.map(o => { assert.equal(o.result.isError, false, JSON.stringify(o).slice(0, 400)); return o.result.content[0].text; });
}
const identity = dir => { const s = statSync(join(dir, '.ctx', 'store.db')); return `${s.ino} ${s.mtimeMs} ${s.size}`; };

// Folders the JavaScript reader leaves out, at the top and below a package, and files it leaves out by their name.
const LeftOutDirs = ['vendor', 'dist', 'build', 'out', 'coverage', 'tmp', 'node_modules', '.next', '.nuxt', '.cache', '.turbo', '.yarn', 'bower_components', 'storybook-static'];
const LeftOut = [...LeftOutDirs.flatMap(d => [`${d}/lib.js`, `apps/web/${d}/deep/lib.ts`]), 'apps/web/src/types.d.ts', 'apps/web/src/bundle.min.js', 'vendor/schema.md', 'docs/notes.txt'];
// Files a reader takes in, in folders that only look like the ones above or that are hidden.
const TakenIn = ['generated/client.ts', 'third_party/lib.js', '.hidden/tool.ts', 'apps/web/src/vendors/x.ts', 'apps/web/src/Vendor/y.ts', 'apps/web/src/extra.ts'];
// Taken in without being code: a manifest or a schema, also below a folder whose code is left out.
const Shaping = ['vendor/package.json', 'apps/web/build/schema.sql'];

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-fresh-'));
  home = join(work, 'home');
  mkdirSync(home);
});
after(() => rmSync(work, { recursive: true, force: true }));

test('one rule says what a file is to a reader: code, a file that shapes the facts, or nothing', () => {
  for (const p of LeftOut) assert.equal(covered(JsCovers, p), null, p);
  for (const p of TakenIn) assert.equal(covered(JsCovers, p), 'source', p);
  for (const p of Shaping) assert.equal(covered(JsCovers, p), 'watched', p);
  // The .NET reader enters no bin, obj, packages, TestResults, .vs or .idea, in any case; vendor is code to it.
  for (const p of ['bin/a.cs', 'src/App/obj/a.cs', 'packages/Lib/a.cs', 'TestResults/a.cs', '.vs/a.cs', '.idea/a.cs', 'Bin/a.cs', 'src/OBJ/a.cs', 'testresults/x.csproj', 'packages/Lib/Lib.props', 'node_modules/x/a.cs'])
    assert.equal(covered(DotnetCovers, p), null, p);
  for (const p of ['vendor/a.cs', 'src/App/a.cs', 'build/a.cs', 'src/binary/a.cs']) assert.equal(covered(DotnetCovers, p), 'source', p);
  assert.equal(covered(DotnetCovers, 'src/App/App.csproj'), 'watched');
  // A store of both readers: each file is covered by the reader that reads it, and a restore output by the one that says so.
  const parts = partsOf({ parts: JSON.stringify({ js: { covers: JsCovers }, dotnet: { covers: { ...DotnetCovers, restore: true } } }) });
  assert.deepEqual(coveredBy(parts, 'vendor/a.cs'), ['dotnet']);
  assert.deepEqual(coveredBy(parts, 'vendor/a.ts'), []);
  assert.deepEqual(coveredBy(parts, 'packages/web/a.ts'), ['js']);
  assert.deepEqual(coveredBy(parts, 'src/App/obj/project.assets.json'), ['dotnet']);
  assert.deepEqual(coveredBy(parts, 'src/App/obj/other.json'), []);
});

for (const how of ['not in git, there before the read', 'committed', 'not in git, new after the read']) {
  test(`files the readers leave out are never read, changed or new (${how}); the others are read, and named when new`, () => {
    const dir = join(work, `rules-${how.length}`);
    cpSync(join(here, 'fixtures', 'shop'), dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, '.gitignore'), '.ctx/\nignored/\n');
    const all = () => { for (const p of [...LeftOut, ...TakenIn]) put(dir, p); put(dir, Shaping[0], '{ "name": "vendored" }\n'); put(dir, Shaping[1], 'CREATE TABLE vendored (id INT);\n'); put(dir, 'ignored/gen.ts'); };
    if (how !== 'not in git, new after the read') all();
    // Committed with -f: a repository that keeps its vendored code and build output in git, node_modules too.
    git(dir, 'add', '-A', ...(how === 'committed' ? ['-f', '--', '.', ':!ignored'] : ['--', 'package.json', 'turbo.json', 'apps', 'packages', '.gitignore', ...(how.startsWith('not in git, there') ? [':!apps/web'] : [])]));
    if (how.startsWith('not in git, there')) git(dir, 'add', '--', ...['apps/web'].flatMap(() => git(dir, 'ls-files', '-o', '--exclude-standard', '--', 'apps/web').split('\n').filter(p => ![...LeftOut, ...TakenIn, ...Shaping].includes(p))));
    git(dir, 'commit', '-q', '-m', 'start');
    index(dir);
    const before = taken(dir);
    if (how === 'not in git, new after the read') {
      all();
      // New files the readers take in are named by both, in the same words; the ones left out and the ignored one are not.
      same(dir, [...TakenIn, ...Shaping]);
      index(dir);
    }
    const t = taken(dir);
    // node_modules is left out whole, a manifest in it too.
    for (const p of LeftOut) assert.ok(!t.files.includes(p) && !t.watched.includes(p), `${p} was taken in`);
    for (const p of TakenIn) assert.ok(t.files.includes(p), `${p} was not read`);
    for (const p of Shaping) assert.ok(t.files.includes(p) || t.watched.includes(p), `${p} was not taken in`);
    assert.ok(!t.files.includes('ignored/gen.ts'));
    assert.ok(before.files.length > 20);
    // Read once: nothing is changed or new, for status, for the tools and for the read itself.
    same(dir, []);
    assert.match(index(dir), /Nothing changed since the last read/);
    // A change in a file that was left out is no change; one in a file that was taken in is.
    for (const p of LeftOut) put(dir, p, 'export const changed = 2;\n');
    put(dir, 'ignored/gen.ts', 'export const changed = 2;\n');
    same(dir, []);
    put(dir, 'generated/client.ts', 'export const changed = 2;\n');
    put(dir, 'vendor/package.json', '{ "name": "vendored", "version": "2.0.0" }\n');
    same(dir, ['generated/client.ts', 'vendor/package.json']);
  });
}

test('a repository nobody edits: 50 questions to the server start no read, with vendored and built files beside the code', async () => {
  const dir = shop('unchanged');
  for (const p of LeftOut) put(dir, p);
  put(dir, 'ignored/gen.ts');
  const was = identity(dir);
  // The read in the background is on here, as it is for a person: CONTEXUS_NO_BACKGROUND is not set.
  const live = env(); delete live.CONTEXUS_NO_BACKGROUND;
  const Tools = [['context', { task: 'checkout' }], ['resolve', { entity: 'price' }], ['impact', { entity: 'price' }], ['slice', { entity: 'checkout' }], ['neighbours', { entity: 'price' }], ['status', {}], ['memory', { entity: 'price' }]];
  const calls = Array.from({ length: 50 }, (_, i) => Tools[i % Tools.length]);
  const replies = mcp(dir, calls, live);
  for (const [i, text] of replies.entries()) {
    assert.doesNotMatch(text, /read again in the background|CHANGED SINCE THE READ|new since the read/, `${calls[i][0]} (call ${i + 1}): ${text.slice(0, 300)}`);
    if (calls[i][0] !== 'status') assert.match(text, /the files it read are unchanged/);
  }
  assert.equal(existsSync(join(dir, '.ctx', 'reading.lock')), false);
  assert.equal(identity(dir), was, 'the store was written again');
  // The same on the command line, where a quick read is done again before the answer: nothing is read.
  for (let i = 0; i < 5; i++) {
    const r = run(dir, ['find', 'price'], { CONTEXUS_NO_BACKGROUND: undefined });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /reading the code again|changed since the last read/);
  }
  assert.equal(identity(dir), was);
  // The test can see a read: a new code file starts exactly that, the reply says so, and the store is written again.
  put(dir, 'apps/web/src/brand-new.ts');
  const [said] = mcp(dir, [['context', { task: 'checkout' }]], live);
  assert.match(said, /new since the read and not in the store: apps\/web\/src\/brand-new\.ts/);
  assert.match(said, /being read again in the background/);
  for (let i = 0; i < 300 && (identity(dir) === was || existsSync(join(dir, '.ctx', 'reading.lock'))); i++) await new Promise(done => setTimeout(done, 100));
  assert.notEqual(identity(dir), was, 'the read in the background did not write the store');
  // And after that one read the folder is current again, for another 50 questions.
  const now = identity(dir);
  for (const text of mcp(dir, calls, live)) assert.doesNotMatch(text, /read again in the background|CHANGED SINCE THE READ|new since the read/);
  assert.equal(identity(dir), now);
  same(dir, []);
});

test('each change to the code is named by status and by the tools alike, and one read takes it in', () => {
  const dir = shop('changes');
  // This test writes files with LF endings and has git write one back: with git set to convert endings on the way out
  // (the default of Git for Windows) the file git writes has other bytes than the one that was read, which is a
  // change of the file and is said to be. The folder is held to no conversion; a checkout that converts has its own test below.
  git(dir, 'config', 'core.autocrlf', 'false');
  const a = 'apps/web/src/extra.ts', b = 'apps/web/src/moved.ts';
  // A file is made.
  put(dir, a);
  same(dir, [a]);
  index(dir); same(dir, []);
  // It is changed, read while not committed, and changed back: the read was of the edited file.
  put(dir, a, 'export const two = 2;\n');
  same(dir, [a]);
  index(dir); same(dir, []);
  assert.equal(tool(dir).read_with_uncommitted, 1);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'extra');
  // Committed as it was read: nothing changed, though the commit is another.
  same(dir, []);
  assert.equal(tool(dir).head_is_read_commit, false);
  index(dir); same(dir, []);
  // An edit that is not committed, and the same edit undone.
  put(dir, a, 'export const three = 3;\n');
  same(dir, [a]);
  git(dir, 'checkout', '-q', '--', a);
  same(dir, []);
  // Renamed: gone under one name, new under the other.
  renameSync(join(dir, a), join(dir, b));
  same(dir, [a, b]);
  index(dir); same(dir, []);
  // Removed.
  rmSync(join(dir, b));
  same(dir, [b]);
  index(dir); same(dir, []);
  assert.ok(!taken(dir).files.includes(b));
  // A file that shapes the facts without being code.
  put(dir, 'apps/web/schema.sql', 'CREATE TABLE extra (id INT);\n');
  same(dir, ['apps/web/schema.sql']);
  index(dir); same(dir, []);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'schema');
  index(dir);
  // Another branch with other code: the files that differ are named; back on the first branch nothing is.
  git(dir, 'checkout', '-q', '-b', 'feature');
  put(dir, a, 'export const onFeature = 1;\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'feature');
  git(dir, 'checkout', '-q', 'main');
  same(dir, []);
  git(dir, 'checkout', '-q', 'feature');
  same(dir, [a]);
  index(dir); same(dir, []);
  assert.equal(taken(dir).ok, 'ok');
});

test('out of git every file found is compared: the same files, the same agreement', () => {
  const dir = shop('no-git', { inGit: false });
  for (const p of LeftOut.filter(p => !p.includes('.'.concat('next')) && !/(^|\/)\.[a-z]/.test(p))) put(dir, p);
  same(dir, []);
  assert.match(index(dir), /Nothing changed since the last read/);
  put(dir, 'apps/web/src/extra.ts');
  put(dir, 'apps/web/src/cart.ts', 'export const rewritten = 1;\n');
  same(dir, ['apps/web/src/cart.ts', 'apps/web/src/extra.ts']);
  index(dir); same(dir, []);
});

test('questions and reads at the same time: one store, whole, and no read that nothing called for', async () => {
  const dir = shop('together');
  for (const p of LeftOut) put(dir, p);
  const was = identity(dir);
  const start = (args, more) => new Promise(done => {
    const c = spawn(process.execPath, [bin, ...args], { cwd: dir, env: env(more), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
    c.on('close', code => done({ code, out, err }));
  });
  const live = { CONTEXUS_NO_BACKGROUND: undefined };
  // Twelve questions at once on a folder nobody edits: all answered from the one store, which is not written.
  const asked = await Promise.all(Array.from({ length: 12 }, (_, i) => start(['retrieve', i % 2 ? 'context' : 'impact', i % 2 ? 'task=checkout' : 'entity=price'], live)));
  for (const r of asked) { assert.equal(r.code, 0, r.err); assert.match(r.out, /the files it read are unchanged/); }
  assert.equal(identity(dir), was);
  assert.equal(existsSync(join(dir, '.ctx', 'reading.lock')), false);
  // Four reads asked for at once with questions among them: each read waits its turn and finds nothing to do.
  const mixed = await Promise.all([...Array.from({ length: 4 }, () => start(['index', '.'])), ...Array.from({ length: 6 }, () => start(['retrieve', 'context', 'task=checkout', 'format=json']))]);
  for (const r of mixed) assert.equal(r.code, 0, r.err);
  for (const r of mixed.slice(0, 4)) assert.match(r.out, /Nothing changed since the last read/);
  for (const r of mixed.slice(4)) assert.equal(JSON.parse(r.out).revision.state, 'current');
  assert.equal(identity(dir), was);
  // A real change, then reads and questions at once: every command ends well, the store is whole and holds the change once.
  put(dir, 'apps/web/src/extra.ts');
  const after = await Promise.all([...Array.from({ length: 3 }, () => start(['index', '.'])), ...Array.from({ length: 6 }, () => start(['retrieve', 'context', 'task=checkout', 'format=json']))]);
  for (const r of after) assert.equal(r.code, 0, r.err);
  assert.equal(after.slice(0, 3).filter(r => /Wrote:/.test(r.out)).length, 1, 'the change was read more than once, or not at all');
  for (const r of after.slice(3)) assert.ok(['current', 'stale'].includes(JSON.parse(r.out).revision.state));
  const t = taken(dir);
  assert.equal(t.ok, 'ok');
  assert.equal(t.files.filter(p => p === 'apps/web/src/extra.ts').length, 1);
  same(dir, []);
});

test('a question about an earlier commit looks at that commit, not at the folder as it is now', () => {
  const dir = shop('earlier');
  const first = git(dir, 'rev-parse', 'HEAD');
  put(dir, 'apps/web/src/extra.ts');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'extra');
  index(dir);
  // The folder is edited and has new files; the earlier commit is asked about.
  put(dir, 'apps/web/src/unsaved.ts');
  put(dir, 'apps/web/src/cart.ts', 'export const rewritten = 1;\n');
  const was = identity(dir);
  const live = env(); delete live.CONTEXUS_NO_BACKGROUND;
  const r = tool(dir, undefined, `rev=${first}`);
  assert.equal(r.state, 'current');
  assert.equal(r.read_at_commit, first);
  assert.deepEqual([r.changed_since_read, r.new_since_read], [[], []]);
  for (const text of mcp(dir, Array.from({ length: 10 }, () => ['context', { task: 'checkout', rev: first }]), live)) {
    assert.match(text, new RegExp(`^revision: .*${first.slice(0, 10)}`));
    assert.doesNotMatch(text, /read again in the background|CHANGED SINCE THE READ|new since the read|unsaved\.ts/);
  }
  // Nothing of the folder as it is now was read: the store of the working folder is as it was, and no read is going on.
  assert.equal(identity(dir), was);
  assert.equal(existsSync(join(dir, '.ctx', 'reading.lock')), false);
  // Asked about the folder itself, the same server says what changed.
  same(dir, ['apps/web/src/cart.ts', 'apps/web/src/unsaved.ts']);
});

test('.NET: files in the folders its reader never enters are not new after the read, for status, the tools or the read', { skip: dotnetReader ? false : 'the .NET reader is not built here' }, () => {
  const dir = join(work, 'net');
  put(dir, 'App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n');
  put(dir, 'App/A.cs', 'namespace App; public class A { public int One() => 1; } public static class P { public static void Main() { new A().One(); } }\n');
  put(dir, '.gitignore', 'bin/\nobj/\n.ctx/\n');
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  const cs = p => put(dir, p, `namespace V; public class C${p.replace(/\W/g, '_')} { }\n`);
  const never = ['packages/Lib/x.cs', 'App/packages/y.cs', 'TestResults/x.cs', 'App/TestResults/y.cs', '.vs/x.cs', '.idea/x.cs', 'node_modules/x/x.cs'];
  const read = ['vendor/x.cs', 'App/generated/y.cs', 'loose/x.cs'];
  for (const p of [...never, ...read]) cs(p);
  put(dir, 'packages/Lib/Lib.props', '<Project></Project>\n');
  put(dir, 'TestResults/appsettings.json', '{}\n');
  const more = { CONTEXUS_DOTNET: dotnetReader };
  index(dir, more);
  const t = taken(dir);
  for (const p of [...never, 'packages/Lib/Lib.props', 'TestResults/appsettings.json']) assert.ok(!t.files.includes(p) && !t.watched.includes(p), `${p} was taken in`);
  for (const p of read) assert.ok(t.files.includes(p), `${p} was not read`);
  // The store says of its reader the folders that reader skips, so the check asks the same thing.
  assert.deepEqual(partsOf(t.meta).dotnet.covers.skip, DotnetCovers.skip);
  assert.equal(partsOf(t.meta).dotnet.covers.any_case, true);
  same(dir, [], more);
  assert.match(index(dir, more), /Nothing changed since the last read/);
  // A question on the command line does not read the code again first.
  const q = run(dir, ['find', 'One'], more);
  assert.equal(q.status, 0, q.stderr);
  assert.doesNotMatch(q.stderr, /reading the code again|changed since the last read/);
  // New files: only the ones the reader takes in are named.
  for (const p of ['packages/Lib/new.cs', 'TestResults/new.cs', 'App/New.cs', 'vendor/new.cs']) cs(p);
  same(dir, ['App/New.cs', 'vendor/new.cs'], more);
  index(dir, more);
  same(dir, [], more);
});

test('.NET: a store read with the build is not replaced by a read in the background, and no build is run', { skip: dotnetReader ? false : 'the .NET reader is not built here' }, () => {
  const dir = join(work, 'built');
  put(dir, 'App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n');
  put(dir, 'App/A.cs', 'namespace App; public class A { public int One() => 1; } public static class P { public static void Main() { new A().One(); } }\n');
  put(dir, '.gitignore', 'bin/\nobj/\n.ctx/\n');
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  const more = { CONTEXUS_DOTNET: dotnetReader };
  const r = run(dir, ['index', '.', '--build'], more);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(taken(dir).meta.reading, 'build');
  put(dir, 'App/B.cs', 'namespace App; public class B { public int Two() => 2; }\n');
  const was = identity(dir);
  // The read a question or a tool starts, run here to its end: it leaves the store as it is.
  const bg = run(dir, ['index', '.', '--background'], { ...more, CONTEXUS_NO_BACKGROUND: '' });
  assert.equal(bg.status, 0, bg.stderr);
  assert.equal(identity(dir), was);
  assert.equal(taken(dir).meta.reading, 'build');
  // The tools start none, and say what to run; so does a question on the command line.
  const t = run(dir, ['retrieve', 'resolve', 'entity=A'], { ...more, CONTEXUS_NO_BACKGROUND: '' });
  assert.equal(t.status, 0, t.stderr);
  assert.match(t.stdout, /THE CODE CHANGED SINCE THE READ/);
  assert.match(t.stdout, /The last read used the build, which is never run by itself: run `contexus index --build`/);
  assert.doesNotMatch(t.stdout, /being read again in the background/);
  assert.ok(!existsSync(join(dir, '.ctx', 'reading.lock')));
  const q = run(dir, ['find', 'One'], { ...more, CONTEXUS_NO_BACKGROUND: '' });
  assert.match(q.stdout + q.stderr, /never run by itself/);
  assert.equal(identity(dir), was);
  // Asked for, the build reads the new file.
  assert.equal(run(dir, ['index', '.', '--build'], more).status, 0);
  assert.equal(taken(dir).meta.reading, 'build');
  assert.ok(taken(dir).files.includes('App/B.cs'));
  same(dir, [], more);
});

test('code whose reader is not on this machine is not a reason to read again, until the reader is there', () => {
  const dir = shop('mixed');
  put(dir, 'tools/Report/Report.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n');
  put(dir, 'tools/Report/Report.cs', 'namespace Report; public class Totals { public int Sum(int a, int b) => a + b; }\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'a tool in C#');
  // No .NET reader: the JavaScript is read and the C# is said to be unread.
  assert.match(index(dir), /Not read: the C# and Visual Basic code here, because the \.NET reader was not found/);
  const was = identity(dir);
  for (let n = 0; n < 3; n++) {
    const out = index(dir);
    assert.match(out, /Nothing changed since the last read, and the code it left unread still cannot be read here: nothing was read again/);
    assert.doesNotMatch(out, /up to date/);
    assert.match(out, /Not read: the C# and Visual Basic code here/, 'what was left unread is still said');
    assert.equal(identity(dir), was, 'the store was written again');
  }
  const j = JSON.parse(run(dir, ['index', '.', '--json']).stdout);
  assert.equal(j.up_to_date, true);
  assert.equal(j.not_read[0].engine, 'dotnet');
  same(dir, []);
  // A change to the JavaScript is still read, with the C# still unread.
  put(dir, 'src/extra.ts', 'export function extra() { return 1; }\n');
  assert.match(index(dir), /Not read: the C# and Visual Basic code here/);
  assert.ok(taken(dir).files.includes('src/extra.ts'));
  assert.match(index(dir), /Nothing changed since the last read/);
  if (!dotnetReader) return;
  // The reader is installed: the next index that is asked for reads the C#, with nothing else changed.
  const more = { CONTEXUS_DOTNET: dotnetReader };
  const out = index(dir, more);
  assert.match(out, /Reading the \.NET code/);
  assert.doesNotMatch(out, /Not read:/);
  assert.ok(taken(dir).files.includes('tools/Report/Report.cs'));
  assert.equal(taken(dir).meta.not_read, undefined);
  assert.match(index(dir, more), /Nothing changed since the last read/);
  same(dir, [], more);
});

test('back on a branch that was read before: status says the tools answer from the revision kept for it', () => {
  const dir = shop('kept');
  const main = git(dir, 'rev-parse', 'HEAD');
  tool(dir);   // a question keeps the read of main as a revision
  git(dir, 'checkout', '-q', '-b', 'feature');
  put(dir, 'src/feature.ts');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'feature');
  index(dir);
  tool(dir);
  git(dir, 'checkout', '-q', 'main');
  const was = identity(dir);
  const full = () => JSON.parse(run(dir, ['status', '--json']).stdout);
  // The store is of the other branch, and status says so as before; the tools answer from the kept revision.
  const s = full();
  assert.deepEqual(s.changed.first, ['src/feature.ts']);
  assert.equal(s.next_answer, 'reads again first');
  assert.equal(s.tools_answer_from.commit, main);
  const text = run(dir, ['status']).stdout;
  assert.match(text, new RegExp(`Tools: +the tools \\(MCP, \`contexus retrieve\`\\) answer from the revision kept for commit ${main.slice(0, 10)}`));
  const r = tool(dir);
  // Said with a failure: what status and the tool each hold, the revisions kept, and what git says of the folder.
  const why = () => {
    const g = (...a) => { const x = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); return (x.stdout + x.stderr).trim(); };
    let kept = 'not read';
    try { const v = new DatabaseSync(join(dir, '.ctx', 'versions.db'), { readOnly: true }); try { kept = v.prepare('SELECT id, tree, how, complete, added_at, used_at FROM revisions').all(); } finally { v.close(); } } catch (e) { kept = String(e); }
    return '\n' + JSON.stringify({ expected: { commit: main, revision: s.tools_answer_from?.revision, state: 'current' }, tool_revision: r, status: s, status_now: full(), kept_revisions: kept,
      git: { head: g('rev-parse', 'HEAD'), branch: g('rev-parse', '--abbrev-ref', 'HEAD'), status: g('status', '--porcelain'), autocrlf: g('config', '--get', 'core.autocrlf'), eol: g('ls-files', '--eol'), version: g('--version') },
      store_identity: { before: was, after: identity(dir) }, platform: process.platform }, null, 1);
  };
  assert.equal(r.state, 'current', `the tool's state is ${r.state}, not current${why()}`);
  assert.equal(r.kept?.rev, s.tools_answer_from.revision, `the tool answers from another revision than status names${why()}`);
  assert.equal(r.read_at_commit, main, `the tool's revision is of another commit${why()}`);
  assert.equal(identity(dir), was, 'status or the tools read the code again');
  // With an edit not committed the kept revision is not the folder as it is: the tools use the store, and status says no such thing.
  put(dir, 'src/edit.ts');
  assert.equal(full().tools_answer_from, undefined);
  assert.doesNotMatch(run(dir, ['status']).stdout, /answer from the revision kept/);
  assert.equal(tool(dir).kept, undefined);
  rmSync(join(dir, 'src/edit.ts'));
  // Where the store is of the commit checked out, there is nothing to say.
  index(dir);
  assert.equal(full().tools_answer_from, undefined);
  same(dir, []);
});

// A folder as Git for Windows makes it by default: LF in the commits, CR LF in the files. Asked for here on every
// system, so that it is held on each: such a checkout is read as it is, is not called changed by anyone, and a file
// git writes back after an edit is the file that was read.
test('a checkout whose files git wrote with CR LF endings is read as unchanged, and stays so when git writes a file back', () => {
  const origin = shop('crlf-origin');
  const dir = join(work, 'crlf-checkout');
  const c = spawnSync('git', ['clone', '-q', '-c', 'core.autocrlf=true', `file://${origin}`, dir], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const a = 'apps/reviews/lib/reviews.ts';
  assert.ok(existsSync(join(dir, a)), 'the fixture has the file');
  const bytes = () => readFileSync(join(dir, a), 'utf8');
  assert.ok(bytes().includes('\r\n'), 'the checkout has CR LF endings');
  assert.equal(git(dir, 'status', '--porcelain'), '', 'git calls the checkout unchanged');
  index(dir);
  same(dir, []);
  assert.equal(tool(dir).read_with_uncommitted, 0);
  // Asked again and again, nothing is changed.
  for (let i = 0; i < 3; i++) same(dir, []);
  // An edit is a change; git writing the file back gives the file that was read.
  const was = bytes();
  writeFileSync(join(dir, a), was + 'export const more = 1;\r\n');
  same(dir, [a]);
  git(dir, 'checkout', '-q', '--', a);
  assert.equal(bytes(), was);
  same(dir, []);
  // The same facts as the folder with LF endings gives.
  const facts = d => { const db = new DatabaseSync(join(d, '.ctx', 'store.db'), { readOnly: true }); try { return db.prepare('SELECT rel, src, dst, evidence_file, evidence_line FROM edges ORDER BY 1, 2, 3, 4, 5').all(); } finally { db.close(); } };
  assert.deepEqual(facts(dir), facts(origin));
});

// A revision kept for a commit is compared with the files of that commit as git has them. Where git writes files with
// CR LF endings on the way out, the files that were read have CR LF and the commit has LF: the same files. These
// tests make such folders on every system (a clone with core.autocrlf=true; an attribute eol=crlf) and hold that going
// back to a branch read before is answered from its kept revision as current, with the source of what it cites; that
// a file git never converts is compared as it is; and that a file that really differs is still said to differ.
function crlfClone(name, { attributes, config = ['-c', 'core.autocrlf=true'] } = {}) {
  const origin = join(work, `${name}-origin`);
  cpSync(join(here, 'fixtures', 'shop'), origin, { recursive: true });
  // The commits hold LF whatever endings this checkout of the fixture has (on Windows git may have written it with CR LF).
  for (const f of readdirSync(origin, { recursive: true, withFileTypes: true })) if (f.isFile()) { const at = join(f.parentPath, f.name), b = readFileSync(at); if (b.includes('\r\n')) writeFileSync(at, b.toString('utf8').replace(/\r\n/g, '\n')); }
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(origin, '.gitignore'), '.ctx/\nignored/\n');
  if (attributes) writeFileSync(join(origin, '.gitattributes'), attributes);
  git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', 'start');
  const dir = join(work, name);
  const c = spawnSync('git', ['clone', '-q', ...config, `file://${origin}`, dir], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  return dir;
}
const Cited = ['apps/api/src/routes/orders.ts', 'apps/api/src/services/orderService.ts'];
const hasCrlf = (dir, f) => readFileSync(join(dir, f)).includes('\r\n');
/** Reads main, keeps it, reads a branch, and goes back: the tools then answer from the revision kept for main. */
function thereAndBack(dir) {
  const main = git(dir, 'rev-parse', 'HEAD');
  index(dir);
  tool(dir);
  git(dir, 'checkout', '-q', '-b', 'feature');
  put(dir, 'src/feature.ts');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'feature');
  index(dir);
  tool(dir);
  git(dir, 'checkout', '-q', 'main');
  assert.equal(git(dir, 'status', '--porcelain'), '', 'git calls the folder unchanged');
  return main;
}
const whole = (dir, ...args) => { const r = run(dir, ['retrieve', ...args, 'format=json']); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };

test('back on a branch read before, in a checkout with CR LF endings: the kept revision is current and its source is shown', () => {
  const dir = crlfClone('kept-crlf');
  for (const f of Cited) assert.ok(hasCrlf(dir, f), `${f} has CR LF endings in the folder`);
  assert.ok(!spawnSync('git', ['-C', dir, 'show', `HEAD:${Cited[0]}`], { encoding: 'utf8' }).stdout.includes('\r'), 'and LF in the commit');
  const main = thereAndBack(dir);
  const was = identity(dir);
  const r = tool(dir);
  assert.deepEqual(r.changed_since_read, []);
  assert.equal(r.state, 'current');
  assert.ok(r.kept, 'the tools answer from the kept revision');
  assert.equal(r.read_at_commit, main);
  assert.equal(JSON.parse(run(dir, ['status', '--json']).stdout).tools_answer_from.revision, r.kept.rev);
  // What the kept revision cites is shown from the commit, at the lines the fact has: the history is whole.
  const reply = whole(dir, 'context', 'task=checkout');
  const cited = reply.items.filter(i => Cited.includes(i.file) && /^f:/.test(i.id));
  assert.ok(cited.length > 0, 'the reply cites the files');
  assert.ok(cited.every(i => i.state !== 'stale'), 'and none of them as stale');
  const e = whole(dir, 'evidence', `id=${cited[0].id}`);
  assert.notEqual(e.state, 'stale');
  assert.ok(e.lines.length > 0, 'the source is shown');
  assert.ok(e.lines.every(l => !l.text.includes('\r')), 'without the line endings');
  assert.doesNotMatch(JSON.stringify(e.notes), /is not the file this revision was read from/);
  assert.equal(identity(dir), was, 'nothing read the code again');
  // The revision is the one kept when main was first read, and coming back made no other: its identity is not of the endings.
  const v = new DatabaseSync(join(dir, '.ctx', 'versions.db'), { readOnly: true });
  try {
    const rows = v.prepare('SELECT id FROM revisions ORDER BY added_at, rowid').all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].id, r.kept.rev);
  } finally { v.close(); }
});

test('a file that really differs is still said to differ, in a checkout with CR LF endings', () => {
  const dir = crlfClone('kept-crlf-changed');
  thereAndBack(dir);
  assert.equal(tool(dir).state, 'current');
  // An edit in the folder: the kept revision is not the folder as it is, and the file is named.
  const a = Cited[0], before = readFileSync(join(dir, a));
  writeFileSync(join(dir, a), Buffer.concat([before, Buffer.from('export const more = 1;\r\n')]));
  const edited = tool(dir);
  assert.equal(edited.kept, undefined);
  assert.equal(edited.state, 'stale');
  assert.ok(edited.changed_since_read.includes(a));
  // Undone by git, which writes CR LF again: the kept revision answers, and is current.
  git(dir, 'checkout', '-q', '--', a);
  assert.deepEqual(readFileSync(join(dir, a)), before);
  const back = tool(dir);
  assert.ok(back.kept);
  assert.equal(back.state, 'current');
  // A revision whose record of a file is of other bytes than the commit's, with either ending: said to be stale, as before.
  const v = new DatabaseSync(join(dir, '.ctx', 'versions.db'));
  const other = createHash('sha1').update(Buffer.concat([before, Buffer.from('// another file\r\n')])).digest('hex');
  let changed;
  try { changed = v.prepare('UPDATE units SET file_hash = ? WHERE path = ? AND file_hash IS NOT NULL').run(other, a).changes; } finally { v.close(); }
  assert.ok(changed > 0, 'the record was changed');
  const wrong = tool(dir);
  assert.ok(wrong.kept);
  assert.equal(wrong.state, 'stale');
  assert.deepEqual(wrong.changed_since_read, [a]);
});

test('the endings git writes are taken from the attributes of each file: eol=crlf without the setting, and -text with it', () => {
  // No core.autocrlf: .gitattributes alone makes the TypeScript files CR LF on the way out.
  const byAttr = crlfClone('kept-eol-attr', { attributes: '*.ts text eol=crlf\n', config: ['-c', 'core.autocrlf=false'] });
  assert.ok(hasCrlf(byAttr, Cited[0]));
  thereAndBack(byAttr);
  const r = tool(byAttr);
  assert.ok(r.kept);
  assert.deepEqual(r.changed_since_read, []);
  assert.equal(r.state, 'current');
  // core.autocrlf=true, and the files said not to be text: git leaves them as they are, LF, and they are compared as they are.
  const asIs = crlfClone('kept-no-text', { attributes: '*.ts -text\n' });
  assert.ok(!hasCrlf(asIs, Cited[0]));
  thereAndBack(asIs);
  const s = tool(asIs);
  assert.ok(s.kept);
  assert.deepEqual(s.changed_since_read, []);
  assert.equal(s.state, 'current');
});
