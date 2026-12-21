// What a test has to do with code: direct (its own code calls or requests it), indirect (it does that to code that
// reaches it) or inferred (only a name says so). Read from the text; never said to be coverage.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-tests-'));
  cpSync(join(here, 'fixtures', 'tests'), dir, { recursive: true });
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));
const impact = entity => { const r = run(dir, 'retrieve', 'impact', `entity=${entity}`, 'format=json'); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const tests = reply => reply.items.filter(i => i.section === 'tests');

test('a test case is a thing of its own, named with the blocks it is in, and what it calls is said of it', () => {
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  const cases = db.prepare("SELECT name, attrs FROM entities WHERE attrs LIKE '%test_case%' ORDER BY name").all().map(r => [r.name, JSON.parse(r.attrs)]);
  assert.deepEqual(cases.map(c => c[0]), ["test('cart > adds one')", "test('cart > posts to the route')", "test('price > discounts over a hundred')"]);
  assert.equal(cases[0][1].framework, 'vitest');
  assert.deepEqual(cases[0][1].suite, ['cart']);
  assert.equal(cases[2][1].todo, true);
  // The stored facts: who wrote them, how they were arrived at, and where.
  const stored = db.prepare("SELECT s.name AS src, d.name AS dst, e.provenance, e.origin, e.engine, e.attrs, e.evidence_file AS file, e.evidence_line AS line FROM edges e JOIN entities s ON s.id = e.src JOIN entities d ON d.id = e.dst WHERE e.rel = 'tests' ORDER BY s.name, d.name").all();
  db.close();
  assert.deepEqual(stored.map(r => [r.src, r.dst, r.provenance, JSON.parse(r.attrs).relationship, r.file, r.line]), [
    ["test('cart > adds one')", 'addToCart', 'parsed', 'direct', 'web/src/cart.test.ts', 6],
    ["test('cart > posts to the route')", 'POST /cart', 'parsed', 'direct', 'web/src/cart.test.ts', 7],
    ['web/src/price.test.ts', 'web/src/price.ts', 'inferred', 'inferred', 'web/src/price.test.ts', 1],
  ]);
  assert.ok(stored.every(r => r.origin === 'derived' && r.engine === 'core'));
  assert.equal(JSON.parse(stored[2].attrs).rule, 'test.file-name');
  assert.equal(JSON.parse(stored[1].attrs).by, 'a request it sends');
});

test('direct, indirect and by name only are told apart, with how far and through what', () => {
  const direct = tests(impact('addToCart'));
  assert.deepEqual(direct.map(i => [i.src, i.relationship, i.basis]).sort(), [["test('cart > adds one')", 'direct', 'resolved'], ["test('cart > posts to the route')", 'indirect', 'resolved']]);
  // The request reaches it through the route's handler.
  const viaRoute = direct.find(i => i.relationship === 'indirect');
  assert.equal(viaRoute.dst, 'POST /cart');
  assert.ok(viaRoute.depth >= 2 && viaRoute.through.includes('POST /cart'), JSON.stringify(viaRoute));

  // total is called by cartTotal, which addToCart calls: the test of addToCart is two calls away, and no test is direct.
  const far = tests(impact('total'));
  const one = far.find(i => i.src === "test('cart > adds one')");
  assert.equal(one.relationship, 'indirect');
  assert.equal(one.depth, 2);
  assert.ok(!far.some(i => i.relationship === 'direct'));
  // price.test.ts has no call of anything in price.ts: its name is all there is, and it is said to be inferred, with the rule.
  const named = far.find(i => i.src === 'web/src/price.test.ts');
  assert.deepEqual([named.relationship, named.basis, named.rule], ['inferred', 'inferred', 'test.file-name']);

  // discount: nothing but the file's name.
  assert.deepEqual(tests(impact('discount')).map(i => [i.src, i.relationship]), [['web/src/price.test.ts', 'inferred']]);
});

test('the reply never calls it coverage, and says so when no test is found', () => {
  const with_ = impact('addToCart');
  assert.ok(with_.notes.some(n => /Nothing was run: a related test is one to look at or run, not one that is known to fail when this code changes, and this is not coverage/.test(n)), JSON.stringify(with_.notes));
  // DELETE /cart/{} has no test: said, with what that does and does not mean.
  const none = impact('DELETE /cart/{}');
  assert.equal(tests(none).length, 0);
  assert.ok(none.notes.some(n => /^No relationship was found between DELETE \/cart\/\{\} and the 3 test cases in the store/.test(n) && /nothing was run/.test(n)), JSON.stringify(none.notes));
  // A request a test sends is not a way out of the application.
  const b = JSON.stringify(JSON.parse(run(dir, 'retrieve', 'slice', 'entity=POST /cart', 'format=json').stdout).items);
  assert.ok(!/supertest/.test(b));
});

test('a package version is said for what it is: declared, resolved from the lock file, deployed only from a record', () => {
  const packages = () => { const r = run(dir, 'retrieve', 'neighbours', 'entity=web', 'relations=references_package', 'format=json'); assert.equal(r.status, 0, r.stderr + r.stdout); return new Map(JSON.parse(r.stdout).items.map(i => [i.dst, i.detail])); };
  let p = packages();
  assert.match(p.get('express'), /^declared \^4\.19\.0; resolved 4\.19\.2 \(web\/package-lock\.json\); deployed: not recorded$/);
  // The lock file does not name supertest: nothing is said to be resolved, and the declared range is not given in its place.
  assert.match(p.get('supertest'), /^declared \^7\.0\.0; resolved: not recorded \(no lock file or restore names it\); deployed: not recorded; dev$/);
  // A record of a deployment, written by whoever deploys: said with where it comes from. It survives a new read.
  writeFileSync(join(dir, '.ctx', 'deployed.json'), JSON.stringify({ production: { commit: 'abcdef1234', recorded_at: '2026-12-20', source: 'release pipeline', packages: { express: '4.18.3' } } }));
  assert.equal(run(dir, 'index', '.').status, 0);
  p = packages();
  assert.match(p.get('express'), /resolved 4\.19\.2 \(web\/package-lock\.json\); deployed 4\.18\.3 in production \(recorded 2026-12-20 by release pipeline in \.ctx\/deployed\.json\)$/);
  assert.match(p.get('vitest'), /deployed: not recorded/);
  // The lock file is watched: a change to it is a change since the read.
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  const watched = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'watched'").get().value);
  db.close();
  assert.ok(Object.hasOwn(watched, 'web/package-lock.json'), JSON.stringify(Object.keys(watched)));
});

test('for a review: compare gives the changes as facts, and context gives the tests and users of what changed', () => {
  const repo = mkdtempSync(join(tmpdir(), 'ctx-review-'));
  try {
    cpSync(join(here, 'fixtures', 'tests'), repo, { recursive: true });
    const git = (...a) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'first');
    // The change under review: an answer's field renamed, a new function no test knows, a package asked for in a newer range.
    const edit = (f, from, to) => { const p = join(repo, f); const t = readFileSync(p, 'utf8'); assert.ok(t.includes(from), f); writeFileSync(p, t.replace(from, to)); };
    edit('web/src/app.ts', 'res.json({ total: addToCart([], req.body.sku) });', 'res.json({ sum: addToCart([], req.body.sku) });');
    edit('web/src/price.ts', 'export function discount', 'export function rounded(t: number) { return Math.round(t); }\nexport function discount');
    edit('web/package.json', '"express": "^4.19.0"', '"express": "^5.0.0"');
    assert.equal(run(repo, 'index', '.').status, 0);

    const c = run(repo, 'retrieve', 'compare', 'from=HEAD');
    assert.equal(c.status, 0, c.stderr + c.stdout);
    // The contract: which field went and which came, with the line on each side.
    assert.match(c.stdout, /~ app\.post\('\/cart'\) serves_http POST \/cart — answers: no longer "total", now "sum" was web\/src\/app\.ts:4 .* now web\/src\/app\.ts:4/);
    assert.match(c.stdout, /\+ function rounded .*now web\/src\/price\.ts:2/);
    // The package: what is asked for changed; the lock file still says what was picked before, and that is not touched.
    assert.match(c.stdout, /~ web references_package express — declared: \^4\.19\.0 -> \^5\.0\.0/);
    assert.doesNotMatch(c.stdout, /resolved: 4\.19\.2 ->/);
    assert.match(c.stdout, /which tests the store relates to it: `context diff=/);
    // No judgement of the change anywhere.
    assert.doesNotMatch(c.stdout, /\b(breaking|risky|safe|should|must fix|looks good)\b/i);

    const r = run(repo, 'retrieve', 'context', 'diff=HEAD', 'format=json', 'budget=8000');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const ctx = JSON.parse(r.stdout);
    const seeds = ctx.items.filter(i => i.section === 'seeds').map(i => i.dst);
    assert.ok(seeds.includes("app.post('/cart')") && seeds.includes('rounded'), JSON.stringify(seeds));
    // The test that sends the request to the changed route, as what it is.
    const t = ctx.items.filter(i => i.section === 'tests');
    assert.ok(t.some(i => i.src === "test('cart > posts to the route')" && i.dst === 'POST /cart' && i.relationship === 'indirect' && /which reaches app\.post/.test(i.detail)), JSON.stringify(t));
    // The new function: only the file's name relates a test to it, and the reply says that is all.
    assert.ok(t.some(i => i.src === 'web/src/price.test.ts' && i.relationship === 'inferred' && /which holds rounded/.test(i.detail)), JSON.stringify(t));
    assert.ok(!t.some(i => i.relationship === 'direct' && /rounded/.test(i.dst)));
    assert.ok(ctx.notes.some(n => /Nothing was run: a related test is one to look at or run, not one that is known to fail when this code changes, and this is not coverage/.test(n)));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
