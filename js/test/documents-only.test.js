// A folder that configures documents and has no code store: questions are answered from the documents alone, through
// the same store, overlay and tools, over the tables of a code store made empty in memory. The reply says the code was
// not read; nothing is written under .ctx; a store that is there and cannot be read is an error as before; and once
// the code is read the same documents are answered beside it. Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
let dir, homeDir, k, text, kh, home, kpath;
const Site = 'https://acme.atlassian.net', Tenant = 'acme.atlassian.net';
const env = (more = {}) => ({ ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: 'http://127.0.0.1:9/v2/mcp', ...more });
const runIn = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: env() });
const run = (...args) => runIn(dir, ...args);
const ask = (tool, ...args) => { const r = run('retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const said = (tool, ...args) => { const r = run('retrieve', tool, ...args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const git = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const write = (p, s) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };
const ctx = (...p) => join(dir, '.ctx', ...p);
const sources = (o = { atlassian: { site: Site, jira: { projects: ['KAN'] }, confluence: { spaces: ['ENG', 'OLD'] } } }) => writeFileSync(ctx('sources.json'), typeof o === 'string' ? o : JSON.stringify(o));
const under = () => readdirSync(ctx()).sort();
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const Unavailable = /^revision: none\. CODE CONTEXT IS UNAVAILABLE: the code in this folder has not been read \(\.ctx\/store\.db is not there\), so this reply is from documents alone\.\n! Nothing was looked for in code\./;
const NotThere = /store\.db is not there: run `contexus index` in .* first/;

function issue(n, key, summary, md, version, time) {
  const id = `jira:${n}`;
  return k.putVersion(kh, { id, source: 'jira', scope: 'jira:project:KAN', key, title: summary, url: `${Site}/browse/${key}` }, { number: version, source_time: time, how: 'observed' },
    text.sections(md, 'description', 'Description', 'description-').flatMap(text.split), [{ id, kind: 'jira:issue', name: summary, attrs: { key, project: 'KAN' } }], []);
}
function page(n, space, title, md, version, time) {
  const id = `confluence:${n}`;
  return k.putVersion(kh, { id, source: 'confluence', scope: `confluence:space:${space}`, key: null, title, url: `${Site}/wiki/pages/viewpage.action?pageId=${n}` }, { number: version, source_time: time, how: 'observed' },
    text.sections(md, 'page', title, ''), [{ id, kind: 'confluence:page', name: title }], []);
}
const synced = (scope, at, outcome = 'complete') => kh.prepare('INSERT OR REPLACE INTO syncs(source, scope, started_at, finished_at, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)').run(scope.split(':')[0], scope, at, at, outcome, '');

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-docsonly-'));
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-docsonly-home-'));
  git('init', '-q');
  mkdirSync(ctx(), { recursive: true });
  sources();
  process.env.CONTEXUS_HOME = homeDir;
  k = await import('../dist/knowledge/db.js');
  text = await import('../dist/knowledge/text.js');
  home = await import('../dist/knowledge/home.js');
  mkdirSync(home.tenantDir(Tenant), { recursive: true });
  writeFileSync(join(home.tenantDir(Tenant), 'identity'), 'acct-1\n');
  kpath = home.storePath(Tenant, 'acct-1');
  kh = k.open(kpath, Tenant, 'acct-1');
  issue(10001, 'KAN-1', 'Free shipping threshold', 'Orders over the free shipping threshold ship free. `cartTotal` decides it, in src/cart.ts.', 1, '2026-03-01T09:00:00Z');
  page(700, 'ENG', 'Standards for a new service', '# Goals\n\nEvery new service uses stateless bearer tokens.\n\n# Logging\n\nStructured logs only.', 1, '2026-01-10T09:00:00Z');
  page(700, 'ENG', 'Standards for a new service', '# Goals\n\nEvery new service uses stateless bearer tokens and the central identity platform.\n\n# Logging\n\nStructured logs only.', 2, '2026-06-10T09:00:00Z');
  page(800, 'OLD', 'Quarterly plan', 'The WOMBATPLAN is to enter two new regions.', 1, '2026-02-01T09:00:00Z');
  page(900, 'SEC', 'Incident review', 'The NUMBATSECRET customer was affected.', 1, '2026-02-01T09:00:00Z');
  const fresh = new Date().toISOString();
  synced('jira:project:KAN', fresh); synced('confluence:space:ENG', fresh); synced('confluence:space:SEC', fresh);
  synced('confluence:space:OLD', new Date(Date.now() - 3 * 86400_000).toISOString());
  kh.close(); kh = null;
});
after(() => { kh?.close(); rmSync(dir, { recursive: true, force: true }); rmSync(homeDir, { recursive: true, force: true }); });

test('an empty repository with documents configured answers from them, and says the code was not read', () => {
  const before = sha(kpath);
  const t = said('context', 'task=standards for a new service bearer tokens');
  assert.match(t, Unavailable);
  assert.match(t, /Standards for a new service/);
  assert.doesNotMatch(t, /read at|by the .* reader|files it read are unchanged/);
  const r = ask('context', 'task=standards for a new service bearer tokens');
  assert.equal(r.revision.code, 'unavailable');
  assert.equal(r.revision.engine, 'none');
  assert.equal(r.revision.read_at_commit, null);
  assert.equal(r.revision.read_at_branch, null);
  assert.equal(r.outcome, 'answered');
  assert.equal(r.knowledge.documents, 3);
  assert.ok(r.items.length > 0 && r.items.every(i => i.source), 'every item is from a document');
  // Nothing made under .ctx: no code store, no kept revision. The document store is as it was, byte for byte.
  assert.deepEqual(under(), ['sources.json']);
  assert.equal(sha(kpath), before);
});

test('code that was not looked at is told apart from nothing found, in text and in JSON', () => {
  const r = ask('resolve', 'entity=NoSuchThingAnywhere');
  assert.equal(r.outcome, 'nothing_found');
  assert.equal(r.revision.code, 'unavailable');
  assert.match(said('impact', 'entity=cartTotal'), Unavailable);
});

test('documents=false where the code was not read says nothing was looked for anywhere', () => {
  const r = ask('memory', 'about=KAN-2', 'documents=false');
  assert.equal(r.items.length, 0);
  assert.equal(r.knowledge, undefined);
  assert.match(r.notes[0], /^documents=false was given and the code in this folder has not been read: nothing was looked for/);
  assert.match(said('memory', 'about=KAN-2', 'documents=false'), /note: documents=false was given/);
  assert.deepEqual(under(), ['sources.json']);
});

test('evidence, history and freshness hold as with a code store', () => {
  const now = ask('context', 'task=central identity platform bearer tokens');
  const goal = now.items.find(i => /central identity platform/.test(JSON.stringify(i)));
  assert.ok(goal, 'the version in force now is answered');
  const ev = said('evidence', `id=${goal.id}`);
  assert.match(ev, Unavailable);
  assert.match(ev, /central identity platform/);
  assert.match(ev, /version 2/);
  // As of a time between the two versions: the first one's text, and not the second's.
  const then = said('context', 'task=bearer tokens identity platform standards', 'at=2026-03-01');
  assert.match(then, /stateless bearer tokens/);
  assert.doesNotMatch(then, /central identity platform/);
  // Before anything existed.
  assert.equal(ask('context', 'task=bearer tokens', 'at=2025-01-01').knowledge.documents, 0);
  // A scope synced longer ago than the freshness set: left out and counted, given only when asked for, marked.
  const stale = ask('context', 'task=WOMBATPLAN regions');
  assert.equal(stale.items.filter(i => /WOMBATPLAN/.test(JSON.stringify(i))).length, 0);
  assert.ok(stale.unconfirmed_left_out.statements > 0);
  assert.match(said('context', 'task=WOMBATPLAN regions', 'include_unconfirmed=true'), /NOT CONFIRMED/);
  assert.match(said('memory', 'about=Free shipping threshold'), /INTENT|KNOWLEDGE/);
});

test('only the scopes this folder chooses are answered, and only for the identity signed in', () => {
  assert.doesNotMatch(run('retrieve', 'context', 'task=NUMBATSECRET incident review customer').stdout, /NUMBATSECRET/);
  const idFile = join(home.tenantDir(Tenant), 'identity');
  writeFileSync(idFile, 'acct-2\n');
  try {
    const r = ask('context', 'task=standards for a new service');
    assert.equal(r.revision.code, 'unavailable');
    assert.equal(r.knowledge.documents, 0);
    assert.match(r.knowledge.problem, /nothing has been synced .* by this identity/);
    assert.equal(r.items.length, 0);
  } finally { writeFileSync(idFile, 'acct-1\n'); }
});

test('documents that cannot be answered are said so, beside the code not being read', () => {
  const idFile = join(home.tenantDir(Tenant), 'identity');
  renameSync(idFile, idFile + '.away');
  try {
    const r = ask('context', 'task=standards for a new service');
    assert.equal(r.revision.code, 'unavailable');
    assert.match(r.knowledge.problem, /no identity is signed in/);
    assert.equal(r.items.length, 0);
    assert.match(said('context', 'task=standards for a new service'), Unavailable);
  } finally { renameSync(idFile + '.away', idFile); }
  assert.deepEqual(under(), ['sources.json']);
});

test('without document sources, or with ones that are not valid or choose nothing, the reply is the error it always was', () => {
  const keep = readFileSync(ctx('sources.json'), 'utf8');
  try {
    for (const s of [null, '{ not json', { atlassian: { site: Site } }, { atlassian: { site: 'http://example.com', jira: { projects: ['KAN'] } } }, {}]) {
      if (s === null) rmSync(ctx('sources.json')); else sources(s);
      const r = run('retrieve', 'context', 'task=standards');
      assert.equal(r.status, 1, JSON.stringify(s));
      assert.match(r.stderr, NotThere, JSON.stringify(s));
      const j = run('retrieve', 'context', 'task=standards', 'format=json');
      assert.equal(j.status, 1);
      assert.equal(JSON.parse(j.stdout).outcome, 'not_read');
    }
  } finally { writeFileSync(ctx('sources.json'), keep); }
});

test('a code store that is there and cannot be read is an error, never answered from documents alone', () => {
  const posix = process.platform !== 'win32';
  const store = ctx('store.db');
  const failed = (what, like, outcome = 'not_read') => {
    const r = run('retrieve', 'context', 'task=standards for a new service');
    assert.equal(r.status, 1, what);
    assert.doesNotMatch(r.stdout + r.stderr, /Standards for a new service|CODE CONTEXT IS UNAVAILABLE/, what);
    assert.match(r.stderr, like, what);
    assert.equal(JSON.parse(run('retrieve', 'context', 'task=standards', 'format=json').stdout).outcome, outcome, what);
  };
  try {
    writeFileSync(store, 'this is not a database, it is a sentence that is long enough to be read as a header');
    failed('not a database', /damaged or incomplete|could not be opened/);
    writeFileSync(store, '');
    failed('empty file', /damaged or incomplete/);
    rmSync(store);
    // A store of a layout this version does not read.
    const made = spawnSync(process.execPath, ['-e', `const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(${JSON.stringify(store)}); d.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO meta VALUES ('schema_version', '2')"); d.close();`], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    failed('another layout', /has schema 2/);
    if (posix && process.getuid?.() !== 0) {
      chmodSync(store, 0o000);
      failed('not readable', /could not be opened|unable to open/);
      chmodSync(store, 0o644);
    }
    rmSync(store);
    if (posix) {
      symlinkSync(join(dir, 'nowhere.db'), store);
      failed('a link that leads nowhere', /link/, 'failed');
    }
  } finally { rmSync(store, { force: true }); for (const f of under()) if (f !== 'sources.json') rmSync(ctx(f), { force: true }); }
});

test('rev= has no revision to answer from, and reads and keeps nothing', () => {
  write('README.md', 'A plan.\n');
  git('add', 'README.md'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'A plan');
  const r = run('retrieve', 'context', 'task=standards', 'rev=HEAD');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has not been read .* no revision of it to answer rev=HEAD from/);
  assert.deepEqual(under(), ['sources.json']);
});

test('status says apart whether the code was read, whether documents are answered, and whether they are confirmed current', () => {
  const t = said('status');
  assert.match(t, /^Code:      not read in .* \(\.ctx\/store\.db is not there\): a reply holds no code facts\./);
  assert.match(t, /Documents: https:\/\/acme\.atlassian\.net, 3 scopes chosen in \.ctx\/sources\.json; a question gets what they say\./);
  assert.match(t, /Freshness: 1 of 3 scopes not confirmed current \(space:OLD last synced [^)]+\): what they say is left out of a reply unless asked for\./);
  assert.match(t, /Next:      a question is answered from the documents alone, and says the code was not read\./);
  const j = JSON.parse(run('status', '--json').stdout);
  assert.equal(j.code, 'not read');
  assert.equal(j.store, null);
  assert.equal(j.next_answer, 'from documents alone');
  assert.equal(j.documents.answered, true);
  assert.deepEqual(j.documents.scopes.map(s => [s.scope, s.current]), [['jira:project:KAN', true], ['confluence:space:ENG', true], ['confluence:space:OLD', false]]);
  // No one signed in: the documents are not answered, and neither is a question.
  const idFile = join(home.tenantDir(Tenant), 'identity');
  renameSync(idFile, idFile + '.away');
  try {
    const out = said('status');
    assert.match(out, /Documents: not answered: no identity is signed in/);
    assert.match(out, /Next:      a question cannot be answered\./);
    assert.equal(JSON.parse(run('status', '--json').stdout).next_answer, 'cannot answer');
  } finally { renameSync(idFile + '.away', idFile); }
  // A code store that is there and not readable is said as that, not as code that was never read.
  writeFileSync(ctx('store.db'), '');
  try {
    assert.match(said('status'), /^Code:      the store under \.ctx could not be read/);
    assert.equal(JSON.parse(run('status', '--json').stdout).code, 'store not readable');
  } finally { rmSync(ctx('store.db')); }
  // Sources that are not valid.
  const keep = readFileSync(ctx('sources.json'), 'utf8');
  sources('{ not json');
  try { assert.match(said('status'), /Documents: not answered: \.ctx\/sources\.json is not JSON/); } finally { writeFileSync(ctx('sources.json'), keep); }
  assert.deepEqual(under(), ['sources.json']);
});

test('compare of commits that hold no code says so and leaves nothing behind; rev= answers the same before and after it', () => {
  const refused = () => { const r = run('retrieve', 'context', 'task=standards', 'rev=HEAD'); assert.equal(r.status, 1); return r.stderr.trim(); };
  const first = refused();
  for (const args of [['retrieve', 'compare', 'from=HEAD'], ['compare', 'HEAD']]) {
    const c = run(...args);
    assert.equal(c.status, 1, c.stdout);
    assert.match(c.stderr, /commit [0-9a-f]{10} holds no code that Contexus reads/);
    assert.doesNotMatch(c.stderr, /contexus-rev-|\/tree/);
    assert.deepEqual(under(), ['sources.json']);
  }
  assert.equal(refused(), first);
  assert.match(first, /is not kept, so there is no revision of it to answer rev=HEAD from/);
  // The same in a folder with nothing of Contexus in it: no .ctx is left.
  const bare = mkdtempSync(join(tmpdir(), 'ctx-docsonly-bare-'));
  try {
    for (const a of [['init', '-q'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'nothing']]) assert.equal(spawnSync('git', a, { cwd: bare }).status, 0);
    assert.equal(runIn(bare, 'retrieve', 'compare', 'from=HEAD').status, 1);
    assert.ok(!existsSync(join(bare, '.ctx')));
  } finally { rmSync(bare, { recursive: true, force: true }); }
});

test('the server an agent talks to, the NuGet command and a folder inside the repository answer the same way', () => {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'context', arguments: { task: 'standards for a new service' } } };
  const m = spawnSync(process.execPath, [bin, 'mcp'], { cwd: dir, encoding: 'utf8', env: env(), input: JSON.stringify(call) + '\n' });
  const res = JSON.parse(m.stdout.trim().split('\n').pop()).result;
  assert.equal(res.isError, false);
  assert.match(res.content[0].text, Unavailable);
  assert.match(res.content[0].text, /Standards for a new service/);
  // The NuGet command starts this same program, naming itself (src/Ctx/Core.cs).
  const n = spawnSync(process.execPath, [bin, 'retrieve', 'context', 'task=standards for a new service'], { cwd: dir, encoding: 'utf8', env: env({ CONTEXUS_COMMAND: 'contexus-dotnet' }) });
  assert.equal(n.status, 0, n.stderr);
  assert.match(n.stdout, Unavailable);
  mkdirSync(join(dir, 'notes', 'deep'), { recursive: true });
  const inside = runIn(join(dir, 'notes', 'deep'), 'retrieve', 'context', 'task=standards for a new service');
  assert.equal(inside.status, 0, inside.stderr);
  assert.match(inside.stdout, /Standards for a new service/);
  assert.deepEqual(under(), ['sources.json']);
});

test('a repository with code that was never read: documents answer, the code is not scanned or read, and nothing is started', () => {
  write('package.json', JSON.stringify({ name: 'shop' }));
  write('src/cart.ts', 'export function cartTotal(items: number[]): number {\n  return items.reduce((a, b) => a + b, 0);\n}\n');
  // Without the switch that stops background reads: none may start by itself.
  const e = env(); delete e.CONTEXUS_NO_BACKGROUND;
  const r = spawnSync(process.execPath, [bin, 'retrieve', 'context', 'task=free shipping threshold cartTotal', 'format=json'], { cwd: dir, encoding: 'utf8', env: e });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.revision.code, 'unavailable');
  assert.deepEqual(j.revision.new_since_read, []);
  assert.ok(j.items.some(i => i.source?.key === 'KAN-1'));
  assert.ok(j.items.every(i => i.source), 'no code fact, and no tie to code that was not read');
  assert.deepEqual(under(), ['sources.json']);
});

test('once the code is read the same documents are answered beside it, tied to it, with nothing set up or synced again', () => {
  const before = sha(kpath);
  assert.equal(run('index', '.').status, 0);
  assert.ok(existsSync(ctx('store.db')));
  const t = said('context', 'task=free shipping threshold cartTotal');
  assert.match(t, /^revision: read at /);
  assert.doesNotMatch(t, /CODE CONTEXT IS UNAVAILABLE/);
  const r = ask('impact', 'entity=cartTotal');
  assert.equal(r.revision.code, undefined);
  assert.equal(r.revision.engine, 'js');
  assert.equal(r.knowledge.documents, 3);
  assert.ok(r.knowledge.ties > 0, 'the issue that names cartTotal is tied to it');
  assert.ok(r.items.some(i => i.source?.key === 'KAN-1' && i.rule), JSON.stringify(r.items.map(i => i.id)));
  assert.equal(sha(kpath), before);
  // And back: with the code store gone the documents answer alone again, and say so.
  rmSync(ctx('store.db'));
  assert.equal(ask('context', 'task=free shipping threshold').revision.code, 'unavailable');
});

test('with code committed and never indexed: compare reads and keeps the commits as it always did, and rev= then answers a kept commit and no other', () => {
  for (const f of under()) if (f !== 'sources.json') rmSync(ctx(f), { recursive: true, force: true });
  const commit = (m) => { git('add', '-A', ':!.ctx'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', m); return git('rev-parse', 'HEAD'); };
  const plan = git('rev-parse', 'HEAD');
  const one = commit('Cart');
  write('src/cart.ts', readFileSync(join(dir, 'src/cart.ts'), 'utf8') + 'export function shipping(total: number): number { return total > 50 ? 0 : 5; }\n');
  const two = commit('Shipping');
  const c = run('retrieve', 'compare', `from=${one}`, `to=${two}`);
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /shipping/);
  assert.ok(existsSync(ctx('versions.db')) && !existsSync(ctx('store.db')));
  // A commit that was read and kept answers, with the documents as of its date; the working folder is still documents alone.
  const kept = ask('impact', 'entity=cartTotal', `rev=${two}`);
  assert.equal(kept.revision.code, undefined);
  assert.equal(kept.revision.read_at_commit, two);
  assert.ok(kept.items.some(i => i.file === 'src/cart.ts'));
  assert.equal(ask('context', 'task=free shipping threshold').revision.code, 'unavailable');
  // A commit that is not kept is refused as before any compare, and nothing is read for it.
  const r = run('retrieve', 'context', 'task=standards', `rev=${plan}`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is not kept, so there is no revision of it to answer rev=/);
});
