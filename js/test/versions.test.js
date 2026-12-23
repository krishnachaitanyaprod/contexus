// The versioned store: revisions of the code kept side by side, questions about a commit that is not checked out,
// what differs between two revisions as facts, and keeping, pinning and pruning. One small repository with a history
// made here: each commit changes one kind of thing, so each comparison has a known answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync, renameSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
const versions = await import(pathToFileURL(join(here, '..', 'dist', 'versions', 'db.js')).href);
const history = await import(pathToFileURL(join(here, '..', 'dist', 'versions', 'history.js')).href);
const cmp = await import(pathToFileURL(join(here, '..', 'dist', 'versions', 'compare.js')).href);

let work, shop;
const at = {};

function ask(dir, tool, args = {}) {
  const r = run(dir, 'retrieve', tool, 'format=json', ...Object.entries(args).map(([k, v]) => `${k}=${v}`));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}
const text = (dir, tool, args = {}) => { const r = run(dir, 'retrieve', tool, ...Object.entries(args).map(([k, v]) => `${k}=${v}`)); return r.stdout + r.stderr; };
const put = (file, body) => { mkdirSync(dirname(join(shop, file)), { recursive: true }); writeFileSync(join(shop, file), body); };
const commit = (name, message) => { git(shop, 'add', '-A'); const r = git(shop, 'commit', '-q', '-m', message); assert.equal(r.status, 0, r.stderr); at[name] = git(shop, 'rev-parse', 'HEAD').stdout.trim(); };
const changes = (c, group) => c.changes.filter(x => x.group === group && !x.minor);
const has = (list, change, re) => list.some(x => x.change === change && re.test(x.statement));

const Pay = `export async function charge(orderId: string): Promise<boolean> {
  const r = await fetch('http://pay.internal/charge', { method: 'POST', body: JSON.stringify({ orderId }) });
  return r.ok;
}
`;
const App1 = `import express from 'express';
import knex from 'knex';

const db = knex({ client: 'pg' });
const app = express();

async function auth(req: any, res: any, next: any) {
  const n = await db('sessions').where({ token: req.headers.authorization }).first();
  if (!n) return res.sendStatus(401);
  next();
}

app.get('/orders', async (_req, res) => res.json(await db.select('*').from('orders')));
app.post('/orders', auth, async (req, res) => {
  const [id] = await db('orders').insert({ item: req.body.item });
  res.json({ id });
});
app.listen(3000);
`;
// The same code, four lines lower.
const App2 = '// Orders.\n// One file.\n// Nothing here changes what the code does.\n\n' + App1;
// One change of each kind: a table written, a route added, a check taken off a route, a call to other code, a setting read.
const App3 = App2
  .replace("import knex from 'knex';", "import knex from 'knex';\nimport { charge } from './lib/pay';")
  .replace("app.post('/orders', auth, async (req, res) => {\n  const [id] = await db('orders').insert({ item: req.body.item });",
           "app.post('/orders', async (req, res) => {\n  const [id] = await db('orders').insert({ item: req.body.item });\n  await db('audit').insert({ what: 'order', id });\n  if (process.env.PAY_URL) await charge(String(id));")
  .replace('app.listen(3000);', "app.delete('/orders/:id', auth, async (req, res) => {\n  await db('orders').where({ id: req.params.id }).del();\n  res.sendStatus(204);\n});\napp.listen(3000);");

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-versions-'));
  shop = join(work, 'shop');
  mkdirSync(join(shop, 'src', 'lib'), { recursive: true });
  put('package.json', '{ "name": "shop", "dependencies": { "express": "^4.19.0", "knex": "^3.0.0" } }\n');
  put('src/lib/pay.ts', Pay);
  put('src/app.ts', App1);
  put('src/util/a.ts', 'export function helper(n: number) { return n + 1; }\nexport function solo(n: number) { return n * 2; }\nexport function stays() { return 0; }\n');
  put('README.md', 'A shop.\n');
  git(shop, 'init', '-q');
  commit('base', 'base');
  put('src/app.ts', App2);
  commit('shifted', 'comments above the code');
  put('src/app.ts', App3);
  put('package.json', '{ "name": "shop", "dependencies": { "express": "^4.19.0", "knex": "^3.0.0", "zod": "^3.22.0" } }\n');
  commit('changed', 'audit, delete, charge, zod');
  mkdirSync(join(shop, 'src', 'billing'));
  git(shop, 'mv', 'src/lib/pay.ts', 'src/billing/pay.ts');
  put('src/app.ts', App3.replace("./lib/pay", "./billing/pay"));
  commit('renamed', 'pay moves to billing');
  // helper is gone from a.ts and two helpers are new elsewhere; solo is gone and one solo is new elsewhere. No file was renamed.
  put('src/util/a.ts', 'export function stays() { return 0; }\n');
  put('src/util/b.ts', 'export function helper(n: number) { return n + 1; }\n');
  put('src/util/c.ts', 'export function helper(s: string) { return s.trim(); }\n');
  put('src/util/d.ts', 'export function solo(n: number) { return n * 2; }\n');
  commit('split', 'helpers split up');
  put('README.md', 'A shop.\n\nWith orders.\n');
  commit('docs', 'readme only');
  const r = run(shop, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

after(() => rmSync(work, { recursive: true, force: true }));

test('a store is kept as a revision the first time it answers, and named by what was read, not by the commit', () => {
  assert.ok(!existsSync(join(shop, '.ctx', 'versions.db')), 'nothing is kept before a question');
  const r = ask(shop, 'slice', { entry: 'POST /orders' });
  assert.equal(r.revision.state, 'current');
  assert.equal(r.revision.kept, undefined, 'the working folder as last read answers from .ctx/store.db');
  const kept = ask(shop, 'revisions').revisions;
  assert.equal(kept.length, 1);
  assert.deepEqual(kept[0].states.map(s => [s.commit, s.dirty, s.as_commit]), [[at.docs, '', true]]);
  assert.equal(kept[0].how, 'in place');
  assert.deepEqual(kept[0].environment, []);
  // The commit before changed only a file the reader does not read: it is the same revision, read once.
  const before = ask(shop, 'resolve', { name: 'charge', rev: at.split });
  assert.equal(before.revision.kept.rev, kept[0].id);
  assert.equal(ask(shop, 'revisions').revisions.length, 1);
  assert.equal(ask(shop, 'revisions').revisions[0].states.length, 2);
});

test('a question about a commit that is not checked out: its facts, its files, its lines', () => {
  const now = ask(shop, 'slice', { entry: 'POST /orders' });
  assert.ok(now.items.some(i => i.rel === 'writes_table' && i.dst === 'audit'));
  const then = ask(shop, 'slice', { entry: 'POST /orders', rev: at.base });
  assert.equal(then.revision.read_at_commit, at.base);
  assert.equal(then.revision.head_is_read_commit, false);
  assert.equal(then.revision.kept.read_now, true, 'read the first time it is named');
  assert.ok(!then.items.some(i => i.dst === 'audit'), 'the audit table is not written in the first commit');
  const write = then.items.find(i => i.rel === 'writes_table' && i.dst === 'orders');
  assert.ok(write, JSON.stringify(then.items.map(i => `${i.rel} ${i.dst}`)));
  assert.equal(write.line, 15, 'the line it has in that commit, not the line it has now');
  assert.equal(write.state, 'committed');
  // The cited line as that commit has it. In the working folder line 15 is other code.
  assert.match(write.code ?? '', /db\('orders'\)\.insert/);
  assert.doesNotMatch(readFileSync(join(shop, 'src', 'app.ts'), 'utf8').split('\n')[14], /insert/);
  const again = ask(shop, 'slice', { entry: 'POST /orders', rev: at.base });
  assert.equal(again.revision.kept.read_now, false, 'kept: nothing is read the second time');
  assert.equal(again.revision.kept.rev, then.revision.kept.rev);
  assert.match(text(shop, 'slice', { entry: 'POST /orders', rev: at.base }), /Not the working folder.*source lines are read from git at that commit/);
});

test('evidence for a fact of an older commit is that commit\'s source, never the working folder\'s', () => {
  const then = ask(shop, 'slice', { entry: 'POST /orders', rev: at.base });
  const write = then.items.find(i => i.rel === 'writes_table' && i.dst === 'orders');
  const e = ask(shop, 'evidence', { id: write.id, rev: at.base });
  assert.equal(e.line, 15);
  assert.equal(e.state, 'committed');
  const cited = e.lines.find(l => l.n === 15);
  assert.match(cited.text, /db\('orders'\)\.insert/);
  // Line by line it is the file of that commit.
  const old = git(shop, 'show', `${at.base}:src/app.ts`).stdout.split('\n');
  for (const l of e.lines) assert.equal(l.text, old[l.n - 1]);
  assert.match(text(shop, 'evidence', { id: write.id, rev: at.base }), /as commit [0-9a-f]{10} has the file/);
  // The working file edited and not committed: a commit's evidence is still the commit's.
  const file = join(shop, 'src', 'app.ts'), saved = readFileSync(file, 'utf8');
  try {
    writeFileSync(file, saved.replace(/insert/g, 'upsert'));
    const head = ask(shop, 'slice', { entry: 'POST /orders', rev: 'HEAD' });
    const w = head.items.find(i => i.rel === 'writes_table' && i.dst === 'orders');
    const ev = ask(shop, 'evidence', { id: w.id, rev: 'HEAD' });
    assert.match(ev.lines.find(l => l.n === ev.line).text, /insert/);
    assert.ok(ev.lines.every(l => !/upsert/.test(l.text)));
  } finally { writeFileSync(file, saved); }
});

test('a commit that is not in the clone, or a name git does not know, is refused and nothing is guessed', () => {
  const r = run(shop, 'retrieve', 'slice', 'entry=POST /orders', 'rev=nosuchbranch');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git knows no commit named "nosuchbranch"/);
  assert.equal(run(shop, 'retrieve', 'slice', 'entry=POST /orders', 'rev=--upload-pack=x').status, 1);
});

test('compare: lines that only moved are not a change', () => {
  const c = ask(shop, 'compare', { from: at.base, to: at.shifted });
  assert.deepEqual(c.not_alike, []);
  assert.deepEqual(c.changes.filter(x => !x.minor), [], JSON.stringify(c.changes.slice(0, 3)));
  assert.ok(c.moved.facts >= 6, `facts that moved: ${c.moved.facts}`);
  assert.equal(c.files.changed, 1);
});

test('compare: each kind of change is found, in its group, with where each side read it', () => {
  const c = ask(shop, 'compare', { from: at.shifted, to: at.changed });
  assert.deepEqual(c.not_alike, []);
  const db = changes(c, 'database');
  assert.ok(has(db, 'added', /writes_table audit/), JSON.stringify(db));
  assert.ok(has(db, 'added', /db_table audit/));
  const contracts = changes(c, 'contracts');
  assert.ok(has(contracts, 'added', /serves_http DELETE \/orders\/\{\}/) || has(contracts, 'added', /DELETE \/orders/), JSON.stringify(contracts));
  // The check taken off POST /orders: the route no longer runs auth first.
  const post = c.changes.find(x => /serves_http POST \/orders/.test(x.statement) && x.change === 'changed');
  assert.ok(post, JSON.stringify(contracts));
  assert.match(post.detail, /middleware/);
  assert.ok(c.changes.some(x => x.change === 'removed' && /calls auth/.test(x.statement)), 'POST /orders no longer runs auth');
  const flows = changes(c, 'flows');
  assert.ok(has(flows, 'added', /calls charge/), JSON.stringify(flows));
  assert.ok(has(changes(c, 'dependencies'), 'added', /references_package zod/));
  assert.ok(has(changes(c, 'settings'), 'added', /reads_config PAY_URL/), JSON.stringify(changes(c, 'settings')));
  // Each side says where it read the fact, and the id to ask `evidence` with at that side's commit.
  const audit = db.find(x => /writes_table audit/.test(x.statement));
  assert.equal(audit.after.file, 'src/app.ts');
  assert.match(audit.after.id, /^f:[0-9a-f]{16}$/);
  assert.equal(audit.before, undefined);
  const e = ask(shop, 'evidence', { id: audit.after.id, rev: at.changed });
  assert.match(e.lines.find(l => l.n === e.line).text, /db\('audit'\)\.insert/);
  // What stayed is not listed: GET /orders still reads orders.
  assert.ok(!c.changes.some(x => /reads_table orders/.test(x.statement)));
  const t = text(shop, 'compare', { from: at.shifted, to: at.changed });
  assert.match(t, /database: \+\d+ -0/);
  assert.match(t, /\+ app\.post\('\/orders'\) writes_table audit/);
});

test('compare: a thing in a file git says was renamed is the same thing, and what uses it has not changed', () => {
  const c = ask(shop, 'compare', { from: at.changed, to: at.renamed });
  const moved = c.lineage.filter(l => l.how === 'moved');
  assert.ok(moved.some(l => l.name === 'charge' && l.rule === 'lineage.git-rename' && l.from_file === 'src/lib/pay.ts' && l.to_file[0] === 'src/billing/pay.ts'), JSON.stringify(c.lineage));
  assert.ok(!c.changes.some(x => !x.minor && /charge/.test(x.statement) && x.what === 'fact' && x.rel !== 'imports'), JSON.stringify(c.changes.filter(x => /charge/.test(x.statement))));
  assert.ok(!c.changes.some(x => x.what === 'entity' && x.dst === 'charge'), 'charge is neither removed nor added');
});

test('compare: the same name gone in one place and new in another is said to be possible; with several candidates none is chosen', () => {
  const c = ask(shop, 'compare', { from: at.renamed, to: at.split });
  const solo = c.lineage.find(l => l.name === 'solo');
  assert.equal(solo.how, 'possible');
  assert.equal(solo.rule, 'lineage.same-name');
  assert.deepEqual([solo.from_file, solo.to_file], ['src/util/a.ts', ['src/util/d.ts']]);
  const helper = c.lineage.find(l => l.name === 'helper');
  assert.equal(helper.how, 'ambiguous');
  assert.deepEqual(helper.to_file.slice().sort(), ['src/util/b.ts', 'src/util/c.ts']);
  // Neither is taken for the same thing: both sides are listed as they are.
  assert.ok(c.changes.some(x => x.what === 'entity' && x.change === 'removed' && x.dst === 'helper'));
  assert.equal(c.changes.filter(x => x.what === 'entity' && x.change === 'added' && x.dst === 'helper').length, 2);
  assert.ok(c.changes.some(x => x.what === 'entity' && x.change === 'removed' && x.dst === 'solo'));
  const t = text(shop, 'compare', { from: at.renamed, to: at.split });
  assert.match(t, /possible, inferred by lineage\.same-name: function solo/);
  assert.match(t, /not decided: function helper .* 2 of that name are new/);
});

test('compare with the working folder: uncommitted edits are read the way a commit is, and are not taken for the commit', () => {
  const file = join(shop, 'src', 'app.ts'), saved = readFileSync(file, 'utf8');
  try {
    writeFileSync(file, saved.replace('app.listen(3000);', "app.get('/health', (_req, res) => res.json({ ok: true }));\napp.listen(3000);"));
    const c = ask(shop, 'compare', { from: 'HEAD' });
    assert.equal(c.to.working, true);
    assert.deepEqual(c.not_alike, []);
    assert.ok(c.changes.some(x => x.change === 'added' && /GET \/health/.test(x.statement)), JSON.stringify(c.changes));
    assert.match(text(shop, 'compare', { from: 'HEAD' }), /-> the working folder \(on [0-9a-f]{10}, with uncommitted edits\)/);
    // The revision of the commit itself has no /health, and the edited state is kept as another revision of the same commit.
    assert.ok(!ask(shop, 'resolve', { name: 'GET /health', rev: 'HEAD' }).items.some(i => i.section === 'match'));
    const states = ask(shop, 'revisions').revisions.flatMap(r => r.states.filter(s => s.commit === at.docs).map(s => s.dirty !== ''));
    assert.ok(states.includes(true) && states.includes(false), JSON.stringify(states));
  } finally { writeFileSync(file, saved); }
  // With nothing uncommitted, the working folder is the commit: nothing differs and nothing is read.
  const same = ask(shop, 'compare', { from: 'HEAD' });
  assert.equal(same.to.working, false);
  assert.deepEqual(same.changes, []);
  assert.equal(same.to.read_now, false);
});

test('two revisions that were not read alike are said to be so, and every difference is marked', () => {
  // The same commit read in a working folder that has packages installed beside the code is another revision.
  mkdirSync(join(shop, 'node_modules', 'left-pad'), { recursive: true });
  writeFileSync(join(shop, 'node_modules', 'left-pad', 'package.json'), '{ "name": "left-pad", "version": "1.0.0" }\n');
  writeFileSync(join(shop, '.gitignore'), 'node_modules\n.ctx\n');
  try {
    assert.equal(run(shop, 'index', '--force', '.').status, 0);
    const now = history.keepCurrent(shop);
    const db = versions.open(shop);
    try {
      const rows = versions.revisions(db);
      const installed = rows.find(r => r.id === now.rev);
      assert.deepEqual(installed.environment, ['node_modules@']);
      assert.equal(installed.states.find(s => s.commit === at.docs).as_commit, false, 'not the commit\'s files alone');
      const alone = rows.find(r => r.states.some(s => s.commit === at.changed && s.as_commit));
      const info = (r, c) => cmp.sideInfo(r, c, false, false, 0);
      const c = cmp.compare(shop, db, { row: alone, commit: at.changed, info: info(alone, at.changed) }, { row: installed, commit: at.docs, info: info(installed, at.docs) });
      assert.ok(c.not_alike.some(n => /different things installed/.test(n)), JSON.stringify(c.not_alike));
      assert.ok(c.changes.length > 0 && c.changes.every(x => x.minor || /were read with different things installed/.test(x.unsure ?? '')), JSON.stringify(c.changes.find(x => !x.unsure)));
      assert.match(cmp.text(c), /THE TWO SIDES WERE NOT READ ALIKE/);
    } finally { db.close(); }
    // `compare` itself never pairs them: it reads each commit's files alone.
    assert.deepEqual(ask(shop, 'compare', { from: at.changed, to: at.docs }).not_alike, []);
  } finally {
    rmSync(join(shop, 'node_modules'), { recursive: true, force: true });
    rmSync(join(shop, '.gitignore'));
    assert.equal(run(shop, 'index', '--force', '.').status, 0);
  }
});

test('another branch checked out since the read: the kept revision of that commit answers, and nothing is read again', () => {
  ask(shop, 'resolve', { name: 'charge' });
  assert.equal(git(shop, 'checkout', '-q', '--detach', at.changed).status, 0);
  try {
    const r = ask(shop, 'slice', { entry: 'POST /orders' });
    assert.equal(r.revision.read_at_commit, at.changed, 'the commit checked out now, not the one the store was read at');
    assert.equal(r.revision.kept.read_now, false);
    assert.equal(r.revision.state, 'current');
    assert.equal(r.revision.head_is_read_commit, true);
    assert.ok(r.items.some(i => i.rel === 'calls' && i.dst === 'charge' && i.file === 'src/app.ts'));
    // With an uncommitted edit the folder is no longer that commit: the store as last read answers, and says it is stale.
    const file = join(shop, 'src', 'app.ts'), saved = readFileSync(file, 'utf8');
    try {
      writeFileSync(file, saved + '\n// edited\n');
      const edited = ask(shop, 'slice', { entry: 'POST /orders' });
      assert.equal(edited.revision.kept, undefined);
      assert.equal(edited.revision.state, 'stale');
    } finally { writeFileSync(file, saved); }
  } finally { git(shop, 'checkout', '-q', 'master'); git(shop, 'checkout', '-q', 'main'); }
});

test('a store of the older schema still answers, and is not kept as a revision', () => {
  const copy = join(work, 'old');
  mkdirSync(join(copy, '.ctx'), { recursive: true });
  copyFileSync(join(shop, '.ctx', 'store.db'), join(copy, '.ctx', 'store.db'));
  const db = new DatabaseSync(join(copy, '.ctx', 'store.db'));
  db.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'");
  db.close();
  assert.equal(history.keepCurrent(copy), null);
  assert.ok(!existsSync(join(copy, '.ctx', 'versions.db')));
  const v = versions.open(copy);
  try { assert.throws(() => versions.ingest(v, join(copy, '.ctx', 'store.db'), 'in place'), /only schema 4 and 5 can be kept/); } finally { v.close(); }
  assert.equal(versions.revisions(versions.openForReading(copy)).length, 0, 'a refused store leaves nothing half kept');
});

test('keeping a revision twice stores it once; a revision shares every file group it has in common with another', () => {
  const db = versions.open(shop);
  try {
    const before = statSync(versions.pathOf(shop)).size;
    const again = versions.ingest(db, join(shop, '.ctx', 'store.db'), 'in place', join(shop, '.ctx'));
    assert.equal(again.known, true);
    assert.equal(again.new_units, 0);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.equal(statSync(versions.pathOf(shop)).size, before);
    const rows = versions.revisions(db);
    const shifted = rows.find(r => r.states.some(s => s.commit === at.shifted)), base = rows.find(r => r.states.some(s => s.commit === at.base));
    const s = versions.sizeOf(db, shifted.id), b = versions.sizeOf(db, base.id);
    // Between them only src/app.ts differs: each has that one group to itself (and the groups of what moved with it), the rest is shared.
    assert.ok(s.own_units >= 1 && s.own_units <= 3, JSON.stringify(s));
    assert.ok(s.units - s.own_units >= 5, JSON.stringify(s));
    assert.ok(b.own_units <= 3, JSON.stringify(b));
  } finally { db.close(); }
});

test('revisions are dropped only when asked, by the settings or by name; never a pinned one, never the one in use', () => {
  const list = () => ask(shop, 'revisions').revisions;
  const all = list();
  assert.ok(all.length >= 6, `kept: ${all.length}`);
  const inUse = history.keepCurrent(shop).rev;
  const base = all.find(r => r.states.some(s => s.commit === at.base));
  assert.match(run(shop, 'revisions', 'pin', at.base, 'the first release').stdout, /is pinned/);
  assert.equal(list().find(r => r.id === base.id).pinned, true);
  assert.equal(run(shop, 'revisions', 'keep', 'revisions=2').status, 0);
  // Asking what would go removes nothing.
  const dry = run(shop, 'revisions', 'prune');
  assert.match(dry.stdout, /would drop/);
  assert.match(dry.stdout, /Nothing was removed: add --apply/);
  assert.equal(list().length, all.length);
  const size = statSync(versions.pathOf(shop)).size;
  const done = run(shop, 'revisions', 'prune', '--apply');
  assert.equal(done.status, 0, done.stderr);
  const left = list();
  assert.ok(left.some(r => r.id === base.id), 'the pinned revision is kept');
  assert.ok(left.some(r => r.id === inUse), 'the revision in use is kept');
  assert.ok(left.length < all.length && left.length <= 3, `left: ${left.length}`);
  assert.ok(statSync(versions.pathOf(shop)).size < size, 'the file is smaller');
  // What is left still answers, whole; what was dropped is read again when asked for.
  assert.ok(ask(shop, 'slice', { entry: 'POST /orders', rev: at.base }).items.some(i => i.rel === 'writes_table' && i.dst === 'orders'));
  assert.equal(ask(shop, 'slice', { entry: 'POST /orders', rev: at.base }).revision.kept.read_now, false);
  assert.equal(ask(shop, 'slice', { entry: 'POST /orders', rev: at.changed }).revision.kept.read_now, true);
  // By name: a pinned one is refused, an unpinned one goes.
  assert.match(run(shop, 'revisions', 'prune', '--apply', base.id).stdout, /Nothing to prune/);
  assert.equal(run(shop, 'revisions', 'unpin', base.id).status, 0);
  assert.match(run(shop, 'revisions', 'prune', '--apply', base.id).stdout, /1 revisions dropped/);
  assert.ok(!list().some(r => r.id === base.id));
  assert.equal(run(shop, 'revisions', 'keep', 'revisions=none').status, 0);
});

test('the links to another repository are kept with the revision they were made from', () => {
  const web = join(work, 'web');
  mkdirSync(join(web, 'src'), { recursive: true });
  writeFileSync(join(web, 'package.json'), '{ "name": "web" }\n');
  writeFileSync(join(web, 'src', 'client.ts'), "export async function removeOrder(id: string) {\n  return fetch(`http://shop.internal/orders/${id}`, { method: 'DELETE' });\n}\n");
  git(web, 'init', '-q'); git(web, 'add', '-A'); git(web, 'commit', '-q', '-m', 'start');
  assert.equal(run(web, 'index', '.').status, 0);
  ask(web, 'resolve', { name: 'removeOrder' });
  const l = run(shop, 'link', '../web');
  assert.equal(l.status, 0, l.stderr + l.stdout);
  const now = ask(shop, 'impact', { entity: 'DELETE /orders/{}' });
  assert.ok(now.items.some(i => i.other_repository?.service === 'web'), JSON.stringify(now.items.map(i => i.section)));
  const db = versions.openForReading(shop);
  try {
    const rev = history.keepCurrent(shop).rev;
    const side = db.prepare('SELECT * FROM link_sides WHERE rev = ?').all(rev);
    assert.equal(side.length, 1);
    assert.equal(side[0].service, 'web');
    assert.match(side[0].other_boundary, /^[0-9a-f]{64}$/);
    assert.match(side[0].other_rev ?? '', /^[0-9a-f]{20}$/, 'the other side\'s own kept revision, found by the ways in it had');
    assert.equal(db.prepare('SELECT made_from FROM link_sets WHERE rev = ?').get(rev).made_from, db.prepare('SELECT hash FROM boundaries WHERE rev = ?').get(rev).hash);
  } finally { db.close(); }
  // Asked as a kept revision of this commit: the links kept with it. Asked about an older commit: none were kept with that, and none are borrowed.
  const kept = ask(shop, 'impact', { entity: 'DELETE /orders/{}', rev: 'HEAD' });
  assert.ok(kept.items.some(i => i.other_repository?.service === 'web' && i.other_repository.moved === null));
  assert.ok(kept.notes.some(n => /the ones kept with this revision/.test(n)));
  const older = ask(shop, 'impact', { entity: 'DELETE /orders/{}', rev: at.changed });
  assert.ok(!older.items.some(i => i.other_repository));
  assert.ok(older.notes.some(n => /No connections to other repositories were kept with this revision/.test(n)));
});

test('SQL in a template whose tag is taken from a tag object is read like any SQL template', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-sqltag-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'tags', version: '1.0.0' }));
    writeFileSync(join(dir, 'src', 'repo.ts'), `declare const sql: any; declare const pool: any;
export async function purge(): Promise<void> { await pool.query(sql.unsafe\`DELETE FROM "users" WHERE role = 'guest'\`); }
export async function names(): Promise<unknown> { return pool.query(sql.type({})\`SELECT name FROM accounts\`); }
export function label(): string { return String.raw\`C:\\\\temp\`; }
`);
    const r = run(dir, 'index', '.');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
    const got = db.prepare("SELECT s.name || ' ' || e.rel || ' ' || d.name AS f FROM edges e JOIN entities s ON s.id = e.src JOIN entities d ON d.id = e.dst WHERE e.rel IN ('reads_table', 'writes_table')").all().map(x => x.f).sort();
    db.close();
    assert.deepEqual(got, ['names reads_table accounts', 'purge writes_table users']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a client declared first and made later is followed like one made where it is declared; a helper of a client package is not a call out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-client-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'clients', version: '1.0.0', dependencies: { ioredis: '5', axios: '1' } }));
    writeFileSync(join(dir, 'src', 'a.ts'), `import { Redis } from 'ioredis';
import { isAxiosError } from 'axios';
export async function one(url: string) { const redis = new Redis(url, {}); await redis.ping(); }
export async function two(url: string) {
  let redis: Redis | undefined;
  try { redis = new Redis(url, {}); await redis.ping(); }
  catch (e) { if (isAxiosError(e)) return; }
  finally { redis?.disconnect(); }
}
`);
    const r = run(dir, 'index', '.');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
    const calls = db.prepare("SELECT s.name || ' ' || d.name AS f FROM edges e JOIN entities s ON s.id = e.src JOIN entities d ON d.id = e.dst WHERE e.rel = 'calls' AND d.name LIKE 'redis.%'").all().map(x => x.f).sort();
    const gaps = db.prepare('SELECT reason FROM gaps').all();
    db.close();
    assert.deepEqual(calls, ['one redis.ping', 'two redis.disconnect', 'two redis.ping']);
    assert.deepEqual(gaps, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
