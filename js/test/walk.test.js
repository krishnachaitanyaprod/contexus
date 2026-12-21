// One way of walking for every reply (src/walk.ts): what runs when an object is made, which of several classes a
// call can mean, what a container was told to hand out, and calls the reader could not tie to code, said as that.
// slice, impact, flow, callers and show are asked the same things and have to say the same.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' };
const run = (...args) => { const r = spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env }); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };
let dir, db;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-walk-'));
  cpSync(join(here, 'fixtures', 'walk'), dir, { recursive: true });
  run('index', '.');
  db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
});
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const slice = entity => JSON.parse(run('retrieve', 'slice', `entity=${entity}`, 'format=json')).items;
const impact = entity => JSON.parse(run('retrieve', 'impact', `entity=${entity}`, 'format=json')).items;
const edges = (where, ...p) => db.prepare(`SELECT s.name AS src, e.rel, d.name AS dst, e.provenance, e.attrs FROM edges e JOIN entities s ON s.id = e.src JOIN entities d ON d.id = e.dst WHERE ${where}`).all(...p).map(r => ({ ...r, attrs: JSON.parse(r.attrs ?? '{}') }));

test('making an object runs its field initialisers, the base constructor named by super(), and its static block only once', () => {
  const steps = slice('GET /orders/{}').filter(i => i.section === 'steps');
  const by = name => steps.find(s => s.dst.endsWith(name));
  assert.equal(by('OrderService.defaults').rule, 'ctor.field-initialiser');
  assert.equal(by('OrderService.<static>').rule, 'ctor.static');
  assert.equal(by('OrderService.<static>').conditional, true, 'a static block does not run with every object');
  assert.ok(by('BaseService.constructor'), 'super(conn) leads to the base constructor');
  // The same steps from the older command.
  const flow = run('flow', 'GET /orders/:id', '--steps');
  assert.match(flow, /OrderService\.defaults \(src\/services\.ts:7\) \[worked out \(ctor\.field-initialiser\)/);
  assert.match(flow, /OrderService\.<static> \(src\/services\.ts:8\) \[[^\]]*ctor\.static[^\]]*under a condition/);
  assert.match(flow, /BaseService\.constructor \(src\/services\.ts:4\)/);
  // And upwards: the base constructor is reached from the route, through the constructor that calls it.
  assert.match(run('callers', 'BaseService.constructor', '--up'), /GET \/orders\/:id → app\.get\('\/orders\/:id'\) → OrderService\.constructor → BaseService\.constructor/);
  assert.ok(impact('BaseService.constructor').some(i => i.section === 'entry points' && i.dst === 'GET /orders/{}'));
});

test('reading a property with a getter runs the getter', () => {
  const items = slice('GET /orders/{}');
  assert.ok(items.some(i => i.section === 'effects' && i.rel === 'reads_table' && i.dst === 'totals'));
  assert.match(run('flow', 'GET /orders/:id', '--steps'), /OrderService\.total \(src\/services\.ts:10\)/);
});

test('several classes implement what is called and nothing says which: each is possible, none is said to run', () => {
  const sends = edges("s.name = 'notifyAll' AND e.rel = 'calls'");
  assert.deepEqual(sends.map(e => e.dst.split('.').slice(-2).join('.')).sort(), ['EmailNotifier.send', 'SmsNotifier.send']);
  assert.ok(sends.every(e => e.provenance === 'inferred' && e.attrs.possible === true));
  const steps = slice('POST /notify').filter(i => i.section === 'steps' && /Notifier\.send$/.test(i.dst));
  assert.equal(steps.length, 2);
  assert.ok(steps.every(s => s.possible === true && s.basis === 'inferred'));
  assert.match(run('flow', 'POST /notify', '--steps'), /EmailNotifier\.send \([^)]*\) \[[^\]]*possible: which code runs for this call is not known/);
  assert.match(run('callers', 'SmsNotifier.send'), /notifyAll\s+\(src\/services\.ts:16\)\s+\[[^\]]*possible/);
});

test('a class registered for a token is the one an injected call runs; the other is not listed', () => {
  const charges = edges("s.name LIKE '%Checkout.pay' AND e.rel = 'calls'");
  assert.deepEqual(charges.map(e => e.dst.split('.').slice(-2).join('.')), ['StripeGateway.charge']);
  assert.equal(charges[0].attrs.rule, 'di.registration');
  assert.equal(charges[0].attrs.possible, undefined);
  assert.match(charges[0].attrs.via, /registered for GATEWAY \(useClass\) at src\/services\.ts:26/);
  const items = slice('POST /pay');
  assert.ok(items.some(i => i.rel === 'writes_table' && i.dst === 'stripe_charges'));
  assert.ok(!items.some(i => i.dst === 'paypal_charges'));
});

test('a call the reader cannot tie to code is kept as unresolved; a class asked of a container by name is followed as inferred', () => {
  const gaps = db.prepare('SELECT reason, file, line, attrs FROM gaps').all();
  const g = gaps.find(x => /value whose type the reader does not know/.test(x.reason));
  assert.ok(g, 'the untyped call leaves a gap');
  assert.equal(g.file, 'src/app.ts');
  assert.deepEqual(JSON.parse(g.attrs).lines, [13]);
  assert.match(JSON.parse(g.attrs).detail, /deps\.orders\.find/);
  assert.ok(slice('GET /untyped').some(i => i.id.startsWith('g:')), 'and the slice of the route that makes it says so');
  const go = edges("d.name LIKE '%Welcome.go' AND e.rel = 'calls'");
  assert.equal(go.length, 1);
  assert.equal(go[0].provenance, 'inferred');
  assert.equal(go[0].attrs.rule, 'di.container-resolve');
});

test('a handler given to .catch runs only on failure; Date.now() is not a call of a class of the repository', () => {
  const ref = edges("d.name = 'onFail' AND e.rel = 'references'");
  assert.equal(ref[0].attrs.cond, true);
  assert.equal(ref[0].attrs.on_failure, true);
  assert.deepEqual(edges("s.name LIKE '%SystemTimer.now' AND e.rel = 'calls'"), []);
});

test('a listener written in place at the top of a file is code of its own, and the event leads to it', () => {
  const handler = edges("e.rel = 'handles_event'");
  assert.deepEqual(handler.map(e => e.src), ["bus.on('order.shipped')"]);
  assert.ok(impact('mark').some(i => i.section === 'entry points' && i.dst === 'POST /ship'));
});

test('tables through a Knex instance that is a file\'s whole export: module.exports = knex(…) and import of it', () => {
  const tables = db.prepare("SELECT name FROM entities WHERE kind = 'db_table' ORDER BY name").all().map(r => r.name);
  for (const t of ['stock', 'orders', 'marks', 'emails']) assert.ok(tables.includes(t), `${t} in ${tables.join(', ')}`);
});

test('show and evidence give the same marks as the walk: the rule, and one of several', () => {
  const show = JSON.parse(run('show', 'notifyAll', '--json'));
  const calls = show.facts.find(f => f.relation === 'calls' && f.direction === 'out').items;
  assert.ok(calls.every(c => c.rule === 'call.implementation-of-interface' && c.possible === true));
  const step = slice('POST /notify').find(i => i.section === 'steps' && /EmailNotifier\.send$/.test(i.dst));
  const ev = JSON.parse(run('retrieve', 'evidence', `id=${step.id}`, 'format=json'));
  assert.equal(ev.rule, 'call.implementation-of-interface');
  assert.equal(ev.possible, true);
});

// Last, because it changes a file of the fixture after the read.
test('a file changed since the read: every reply says so of what it cites from it, and of nothing else', () => {
  db.close();
  // As after a long read: the question is answered from the last read, not from a new one.
  const w = new DatabaseSync(join(dir, '.ctx', 'store.db'));
  w.prepare("UPDATE meta SET value = '99' WHERE key = 'read_seconds'").run();
  w.close();
  db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  appendFileSync(join(dir, 'src', 'services.ts'), '\n// changed after the read\n');
  const ask = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env });
  // The retrieval replies: left out and counted by default, given and marked when asked for.
  for (const [tool, entity] of [['slice', 'POST /notify'], ['impact', 'EmailNotifier.send'], ['context', 'notifyAll'], ['neighbours', 'notifyAll']]) {
    const plain = JSON.parse(run('retrieve', tool, `entity=${entity}`, 'format=json'));
    assert.equal(plain.revision.state, 'stale', tool);
    assert.deepEqual(plain.revision.changed_since_read, ['src/services.ts'], tool);
    assert.ok(!plain.items.some(i => i.file === 'src/services.ts' && i.id.startsWith('f:')), `${tool} gives no fact of the changed file unless asked`);
    const all = JSON.parse(run('retrieve', tool, `entity=${entity}`, 'include_stale=true', 'format=json')).items.filter(i => i.id.startsWith('f:') && i.file !== null);
    assert.ok(all.some(i => i.file === 'src/services.ts'), tool);
    for (const i of all) assert.equal(i.state === 'stale', i.file === 'src/services.ts', `${tool}: ${i.src} ${i.rel} ${i.dst} at ${i.file} is ${i.state}`);
    assert.match(run('retrieve', tool, `entity=${entity}`, 'include_stale=true'), /STALE\]/, tool);
  }
  const step = JSON.parse(run('retrieve', 'slice', 'entity=POST /notify', 'include_stale=true', 'format=json')).items.find(i => /EmailNotifier\.send$/.test(i.dst));
  assert.equal(JSON.parse(run('retrieve', 'evidence', `id=${step.id}`, 'format=json')).state, 'stale');
  assert.match(run('brief', 'POST /notify'), /THE CODE CHANGED SINCE THE READ/);
  // The commands that answer in sentences: each line that cites the changed file, and no line that cites only another.
  for (const args of [['flow', 'POST /notify', '--steps'], ['callers', 'EmailNotifier.send'], ['show', 'notifyAll']]) {
    const r = ask(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /src\/services\.ts, which this answer uses, changed since the last read/, args[0]);
    const lines = r.stdout.split('\n').filter(l => /src\/(services\.ts|app\.ts|db\.js)/.test(l));
    assert.ok(lines.some(l => l.includes('src/services.ts')), args[0]);
    for (const l of lines) assert.equal(l.endsWith('[STALE]'), l.includes('src/services.ts'), `${args[0]}: ${l}`);
    const json = JSON.parse(ask(...args, '--json').stdout);
    assert.deepEqual(json.changed_since_read.in_this_answer ?? json.changed_since_read.files ?? [], ['src/services.ts'], args[0]);
    assert.match(JSON.stringify(json), /"stale":true/, args[0]);
  }
});
