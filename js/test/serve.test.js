// The retrieval layer: typed queries over the store, the revision every reply is about, links to another
// repository, and the MCP server. Two small repositories are made here: an API and a client that calls it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });

let work, api, web;

function ask(dir, tool, args = {}) {
  const r = run(dir, 'retrieve', tool, 'format=json', ...Object.entries(args).map(([k, v]) => `${k}=${v}`));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}
const text = (dir, tool, args = {}) => run(dir, 'retrieve', tool, ...Object.entries(args).map(([k, v]) => `${k}=${v}`)).stdout;

function repo(name, fill) {
  const dir = join(work, name);
  fill(dir);
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return dir;
}

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-serve-'));
  api = repo('api', dir => cpSync(join(here, 'fixtures', 'db', 'apps', 'knex'), dir, { recursive: true }));
  web = repo('web', dir => {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{ "name": "web" }\n');
    writeFileSync(join(dir, 'src', 'client.ts'),
      "export async function removeProject(id: string) {\n  return fetch(`http://api.internal/projects/${id}`, { method: 'DELETE' });\n}\n");
  });
  const r = run(api, 'link', '../web');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

after(() => rmSync(work, { recursive: true, force: true }));

test('slice: what a route does, each fact with its line, how it was established and its revision', () => {
  const r = ask(api, 'slice', { entry: 'DELETE /projects/{}' });
  assert.equal(r.revision.state, 'current');
  assert.equal(r.revision.head_is_read_commit, true);
  const write = r.items.find(i => i.rel === 'writes_table' && i.dst === 'projects');
  assert.ok(write, JSON.stringify(r.items.map(i => `${i.rel} ${i.dst}`)));
  assert.equal(write.file, 'src/app.ts');
  assert.equal(write.state, 'committed');
  assert.match(write.basis, /resolved|inferred/);
  assert.match(write.id, /^f:[0-9a-f]{16}$/);
  // The cited line is where the code changes the table.
  const e = ask(api, 'evidence', { id: write.id });
  assert.match(e.lines.find(l => l.n === e.line).text, /projects/);
});

test('impact: a route another repository calls names that repository, its code and the revision of its context', () => {
  const links = JSON.parse(readFileSync(join(api, '.ctx', 'links.json'), 'utf8'));
  assert.ok(links.links.some(l => l.dir === 'in' && l.there.service === 'web'), JSON.stringify(links));
  const r = ask(api, 'impact', { entity: 'DELETE /projects/{}' });
  const other = r.items.find(i => i.section === 'other repositories');
  assert.ok(other, JSON.stringify(r.items.map(i => i.section)));
  assert.equal(other.other_repository.service, 'web');
  assert.equal(other.other_repository.file, 'src/client.ts');
  assert.equal(other.other_repository.line, 2);
  assert.ok(other.other_repository.context_at);
  // And from the table: the route that reaches it, and through the route the other repository.
  const t = ask(api, 'impact', { entity: 'projects', budget: 4000 });
  assert.ok(t.items.some(i => i.section === 'entry points' && i.dst === 'DELETE /projects/{}'), JSON.stringify(t.items.map(i => `${i.section} ${i.dst}`)));
  assert.ok(t.items.some(i => i.section === 'other repositories' && i.other_repository.service === 'web'));
});

test('a connection to another repository is left out once that repository has changed its doors since the link, and the reply says so', () => {
  const dir = join(work, 'moved-api'), other = web;
  cpSync(api, dir, { recursive: true });
  const before = ask(dir, 'impact', { entity: 'DELETE /projects/{}' });
  const linked = before.items.find(i => i.section === 'other repositories');
  assert.equal(linked.other_repository.moved, false, 'the other side is a folder here and its doors are as linked');
  const doors = join(other, '.ctx', 'boundary.json');
  const was = readFileSync(doors, 'utf8');
  try {
    writeFileSync(doors, was.replace(/\n$/, '') + '\n ');
    const after = ask(dir, 'impact', { entity: 'DELETE /projects/{}' });
    assert.ok(!after.items.some(i => i.section === 'other repositories'), 'left out by default');
    assert.ok(after.stale_left_out.facts > 0);
    assert.match(after.notes.join(' '), /made from doors that have changed since \(web\).*contexus link/);
    const asked = ask(dir, 'impact', { entity: 'DELETE /projects/{}', include_stale: 'true' });
    assert.equal(asked.items.find(i => i.section === 'other repositories').state, 'stale');
  } finally { writeFileSync(doors, was); }
  // The other repository is not on this machine at all: whether its doors changed is not known, and that is not "changed".
  const alone = join(work, 'alone', 'api');
  cpSync(api, alone, { recursive: true });
  const far = ask(alone, 'impact', { entity: 'DELETE /projects/{}' });
  assert.equal(far.items.find(i => i.section === 'other repositories').other_repository.moved, null);
  assert.equal(far.revision.state, 'current');
});

test('a connection out says what the other repository does with it, as the context of that repository gave it', () => {
  const theirs = JSON.parse(readFileSync(join(api, '.ctx', 'boundary.json'), 'utf8')).serves.filter(d => d.does);
  assert.ok(theirs.length > 0, 'ways in of the API carry what their code does');
  for (const d of theirs) for (const a of d.does) assert.ok(['reads', 'writes', 'publishes', 'enqueues', 'calls', 'uses'].includes(a.what) && a.name && a.file && a.line > 0, JSON.stringify(a));
  const caller = join(work, 'web-out');
  cpSync(web, caller, { recursive: true });
  const linked = run(caller, 'link', '../api');
  assert.equal(linked.status, 0, linked.stderr + linked.stdout);
  const links = JSON.parse(readFileSync(join(caller, '.ctx', 'links.json'), 'utf8')).links.filter(l => l.dir === 'out' && l.there.does);
  assert.ok(links.length > 0, 'the link carries it');
  const from = links[0];
  assert.deepEqual(from.there.does, theirs.find(d => d.key === from.there.key && d.member === from.there.member).does);
  const r = ask(caller, 'context', { files: from.here.file, budget: 6000 });
  const out = r.items.find(i => i.other_repository?.dir === 'out' && i.other_repository.does);
  assert.ok(out, JSON.stringify(r.items.map(i => `${i.section} ${i.rel} ${i.dst}`)));
  const said = text(caller, 'context', { files: from.here.file, budget: 6000 });
  assert.match(said, /there, by its own context: [\s\S]*writes projects/);
  // The API's context was written by the JavaScript reader, which does not record which members a handler reads: said, not left blank.
  assert.equal(out.other_repository.reads_recorded, false);
  assert.match(said, /members read there: NOT RECORDED/);
  assert.equal(out.other_repository.role, 'callee');
  assert.match(said, /answered by api:/);
});

test('code in another repository is named by what it is to this code: only a caller or a receiver depends on it', async () => {
  const { roleOf, StartedElsewhere } = await import('../dist/serve/retrieve.js');
  assert.equal(roleOf('in', 'serves_http', 'http_route'), 'caller');
  assert.equal(roleOf('in', 'consumes', 'record'), 'sender', 'who sends a message handled here is upstream of it');
  assert.equal(roleOf('in', 'record', 'record'), 'sender');
  assert.equal(roleOf('out', 'publishes', 'record'), 'receiver');
  assert.equal(roleOf('out', 'calls_http', 'http_route'), 'callee');
  assert.notEqual(StartedElsewhere, 'other repositories');
  const r = ask(api, 'impact', { entity: 'DELETE /projects/{}' });
  const web = r.items.find(i => i.other_repository?.service === 'web');
  assert.equal(web.other_repository.role, 'caller');
  assert.equal(web.section, 'other repositories');
  assert.match(text(api, 'impact', { entity: 'DELETE /projects/{}' }), /called by web:/);
});

test('a tool takes the names callers reach for, and says what it takes when given something else', () => {
  const want = ask(api, 'impact', { entity: 'DELETE /projects/{}' }).items.length;
  for (const k of ['symbols', 'symbol', 'name', 'entry', 'target']) assert.equal(ask(api, 'impact', { [k]: 'DELETE /projects/{}' }).items.length, want, k);
  assert.equal(JSON.parse(run(api, 'retrieve', 'impact', 'DELETE /projects/{}', 'format=json').stdout).items.length, want, 'the first word alone');
  assert.ok(ask(api, 'slice', { entity: 'DELETE /projects/{}' }).items.length > 0);
  assert.ok(ask(api, 'resolve', { entity: 'DELETE /projects/{}' }).items.length > 0);
  assert.ok(ask(api, 'context', { file: 'src/app.ts', symbol: 'DELETE /projects/{}' }).items.length > 0);
  const bad = run(api, 'retrieve', 'impact', 'entity=x', 'colour=red');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /impact does not take "colour"[\s\S]*entity=… \(required\)[\s\S]*example: contexus retrieve impact entity=/);
  const none = run(api, 'retrieve', 'impact');
  assert.match(none.stderr, /impact needs entity=…[\s\S]*example:/);
  const two = run(api, 'retrieve', 'impact', 'symbols=a,b');
  assert.match(two.stderr, /about one thing and was given 2/);
  const listing = run(api, 'retrieve');
  for (const t of ['context', 'memory', 'resolve', 'neighbours', 'slice', 'impact', 'evidence', 'compare', 'revisions']) assert.match(listing.stdout, new RegExp(`${t} .*\\n    example: contexus retrieve ${t}`), t);
  assert.match(run(api, 'retrieve', 'compare', '--help').stdout, /from \(required\)/);
});

test('asked from a folder inside the repository, the store at its top answers and says so', () => {
  const inside = join(api, 'src');
  const t = run(inside, 'retrieve', 'slice', 'DELETE /projects/{}');
  assert.equal(t.status, 0, t.stderr);
  assert.match(t.stdout, /^repository: .*api \(asked from src; /);
  assert.ok(JSON.parse(run(inside, 'retrieve', 'slice', 'DELETE /projects/{}', 'format=json').stdout).items.length > 0);
  // A file named from where the question was asked is the repository's file.
  assert.ok(JSON.parse(run(inside, 'retrieve', 'context', 'files=app.ts', 'format=json').stdout).items.some(i => i.file === 'src/app.ts'));
  // The MCP server started in a subfolder answers from the same store.
  const mcp = spawnSync(process.execPath, [bin, 'mcp'], { cwd: inside, encoding: 'utf8', env,
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slice', arguments: { entity: 'DELETE /projects/{}' } } }) + '\n' });
  assert.equal(JSON.parse(mcp.stdout).result.isError, false, mcp.stdout);
  // Above the top of the work tree is somebody else's: a repository with no store is not answered from its parent's.
  const bare = join(api, 'nested'); mkdirSync(bare); git(bare, 'init', '-q');
  const no = run(bare, 'retrieve', 'slice', 'DELETE /projects/{}');
  assert.equal(no.status, 1);
  rmSync(bare, { recursive: true, force: true });
  const lost = mkdtempSync(join(tmpdir(), 'contexus-none-'));
  git(lost, 'init', '-q'); mkdirSync(join(lost, 'a', 'b'), { recursive: true });
  assert.match(run(join(lost, 'a', 'b'), 'retrieve', 'slice', 'x').stderr, /There is no Contexus store in .* or in any folder above it up to .*Run `contexus index` at the top/);
  rmSync(lost, { recursive: true, force: true });
});

test('context: facts for a task from symbols, files and a diff, cut to a budget that says what it left out', () => {
  const r = ask(api, 'context', { symbols: 'ItemsService.createOne', budget: 4000 });
  assert.ok(r.items.some(i => i.section === 'seeds' && /createOne/.test(i.dst)));
  assert.ok(r.items.some(i => i.section === 'entry points' && i.dst === 'POST /tasks'), JSON.stringify(r.items.map(i => `${i.section} ${i.rel} ${i.dst}`)));
  assert.ok(r.items.some(i => i.rel === 'writes_table'));
  const small = ask(api, 'context', { files: 'src/app.ts', budget: 200 });
  assert.ok(Object.keys(small.not_shown).length > 0);
  assert.ok(small.items.length < Object.values(small.totals).reduce((a, b) => a + b, 0));
});

test('a name that fits several things is given back with its candidates, and one that fits nothing is said so', () => {
  const r = ask(api, 'slice', { entry: 'deleteOne' });
  if (r.candidates) assert.equal(r.items.length, 0); else assert.ok(r.items.length > 0);
  const none = ask(api, 'impact', { entity: 'NoSuchThingAnywhere' });
  assert.deepEqual(none.not_found, ['NoSuchThingAnywhere']);
  assert.equal(none.items.length, 0);
});

test('a file changed after the read: its facts are marked stale, the reply says so, and they can be left out', () => {
  const dir = join(work, 'stale');
  cpSync(api, dir, { recursive: true });
  const file = join(dir, 'src', 'app.ts');
  writeFileSync(file, '// moved down\n' + readFileSync(file, 'utf8'));
  writeFileSync(join(dir, 'src', 'added.ts'), 'export const x = 1;\n');
  // By default the facts of a changed file are left out: the reply counts them, names the file and says how to get them.
  const safe = ask(dir, 'slice', { entry: 'DELETE /projects/{}' });
  assert.equal(safe.revision.state, 'stale');
  assert.deepEqual(safe.revision.changed_since_read, ['src/app.ts']);
  assert.deepEqual(safe.revision.new_since_read, ['src/added.ts']);
  assert.ok(safe.items.every(i => i.state !== 'stale'));
  assert.ok(safe.stale_left_out.facts > 0);
  assert.deepEqual(safe.stale_left_out.files, ['src/app.ts']);
  const said = text(dir, 'slice', { entry: 'DELETE /projects/{}' });
  assert.match(said, /THE CODE CHANGED SINCE THE READ/);
  assert.match(said, /facts were left out because their files changed after the read \(src\/app\.ts\)/);
  assert.match(said, /include_stale=true/);
  // Asked for, they come marked.
  const r = ask(dir, 'slice', { entry: 'DELETE /projects/{}', include_stale: 'true' });
  assert.ok(r.items.length > safe.items.length && r.items.filter(i => i.file === 'src/app.ts').every(i => i.state === 'stale'));
  assert.ok(r.items.every(i => i.state !== 'stale' || i.code === undefined), 'a stale fact carries no line of source');
  assert.match(text(dir, 'slice', { entry: 'DELETE /projects/{}', include_stale: 'true' }), /STALE/);
  // The lines given as evidence are the file as it is now, and the reply says the number may be off.
  const e = ask(dir, 'evidence', { id: r.items.find(i => i.rel === 'writes_table').id });
  assert.equal(e.state, 'stale');
  assert.match(e.notes.join(' '), /changed after it was read/);
  // A change in a stale file is still placed, from the side of the diff that is what the store read.
  const svc = join(dir, 'src', 'services', 'items.ts');
  const body = readFileSync(svc, 'utf8');
  const at = body.indexOf('createOne');
  const brace = body.indexOf('{', at);
  writeFileSync(svc, body.slice(0, brace + 1) + '\n    void 0;' + body.slice(brace + 1));
  const d = ask(dir, 'context', { diff: 'working', budget: 4000 });
  assert.ok(d.items.some(i => i.section === 'seeds' && /createOne/.test(i.dst)), JSON.stringify(d.items.filter(i => i.section === 'seeds').map(i => i.dst)) + JSON.stringify(d.notes));
});

test('facts read from uncommitted edits are marked uncommitted; a new commit that leaves the files alone changes nothing', () => {
  const dir = join(work, 'edited');
  cpSync(join(here, 'fixtures', 'db', 'apps', 'knex'), dir, { recursive: true });
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  const file = join(dir, 'src', 'app.ts');
  writeFileSync(file, readFileSync(file, 'utf8') + "\napp.delete('/drafts/:id', async (req, res) => { await db('drafts').where({ id: req.params.id }).del(); res.sendStatus(204); });\n");
  assert.equal(run(dir, 'index', '.').status, 0);
  const r = ask(dir, 'slice', { entry: 'DELETE /drafts/{}' });
  assert.equal(r.revision.read_with_uncommitted, 1);
  assert.equal(r.revision.state, 'current');
  assert.ok(r.items.length > 0 && r.items.filter(i => i.file === 'src/app.ts').every(i => i.state === 'uncommitted'));
  assert.match(text(dir, 'slice', { entry: 'DELETE /drafts/{}' }), /uncommitted/);
  writeFileSync(join(dir, 'NOTES.txt'), 'x\n');
  git(dir, 'add', 'NOTES.txt'); git(dir, 'commit', '-q', '-m', 'notes');
  const later = ask(dir, 'slice', { entry: 'DELETE /projects/{}' });
  assert.equal(later.revision.head_is_read_commit, false);
  assert.equal(later.revision.state, 'current');
});

test('the MCP server lists the tools and answers a call with text', () => {
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'impact', arguments: { entity: 'projects' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n';
  const r = spawnSync(process.execPath, [bin, 'mcp', '--in', api], { input: lines, encoding: 'utf8', env });
  const out = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(out.length, 4, r.stdout + r.stderr);
  assert.equal(out[0].result.protocolVersion, '2025-06-18');
  assert.match(out[0].result.instructions, /STALE/);
  assert.deepEqual(out[1].result.tools.map(t => t.name), ['context', 'memory', 'resolve', 'neighbours', 'slice', 'impact', 'evidence', 'compare', 'status', 'revisions']);
  assert.match(out[2].result.content[0].text, /^revision: read at /);
  assert.match(out[2].result.content[0].text, /writes_table projects/);
  assert.equal(out[2].result.structuredContent, undefined);
  assert.equal(out[3].result.isError, true);
});

test('a folder with no store says how to make one', () => {
  const r = run(work, 'retrieve', 'slice', 'entry=x');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /contexus index/);
  assert.ok(!existsSync(join(work, '.ctx')));
});
