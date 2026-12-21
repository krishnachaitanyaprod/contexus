// Package A of the audit of 2026-12-20: set-up that runs before a test case (beforeAll, beforeEach, the top of the
// file) is the case's too; what a test puts a stand-in in place of (jest.mock, a mocked spy, a fake handed to a
// constructor) does not run for it, so it is not related through it; and "no relationship found" is not "no tests".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' };
const run = (cwd, ...args) => { const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env }); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };
let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-setup-'));
  cpSync(join(here, 'fixtures', 'setup'), dir, { recursive: true });
  run(dir, 'index', '.');
});
after(() => rmSync(dir, { recursive: true, force: true }));
const impact = entity => JSON.parse(run(dir, 'retrieve', 'impact', `entity=${entity}`, 'format=json'));
const tests = reply => reply.items.filter(i => i.section === 'tests' && /^test\(/.test(i.src));
const names = reply => tests(reply).map(i => i.src).sort();

test('set-up is code of its own, and what it does is said of the cases it runs before, and of no other', () => {
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  const hooks = db.prepare("SELECT name, attrs FROM entities WHERE attrs LIKE '%test_hook%' ORDER BY name").all().map(r => [r.name, JSON.parse(r.attrs).test_hook, JSON.parse(r.attrs).suite]);
  db.close();
  assert.deepEqual(hooks, [['beforeAll()', 'beforeAll', []], ["beforeEach('OrderService > reading')", 'beforeEach', ['OrderService', 'reading']], ["beforeEach('OrderService')", 'beforeEach', ['OrderService']]]);
  // beforeAll at the top of the file: every case of the file, through seed.
  const warm = impact('warm');
  assert.deepEqual(names(warm), ["test('OrderService > places an order')", "test('OrderService > reading > reads an order')", "test('another block > does nothing with the service')"]);
  assert.ok(tests(warm).every(i => i.relationship === 'indirect' && i.certainty === 'observed' && /in beforeAll/.test(i.detail)), JSON.stringify(tests(warm)));
  // beforeEach of the inner block: its one case.
  const reset = impact('reset');
  assert.deepEqual(names(reset), ["test('OrderService > reading > reads an order')"]);
  assert.equal(tests(reset)[0].relationship, 'direct');
  assert.match(tests(reset)[0].detail, /in beforeEach of reading/);
  // The service made in beforeEach of the outer block: both of its cases, not the case of the other block.
  const service = impact('OrderService');
  assert.deepEqual(names(service), ["test('OrderService > places an order')", "test('OrderService > reading > reads an order')"]);
});

test('a test is not related to code it reaches only through what it put a stand-in in place of', () => {
  // The Mailer was replaced by an object written in place: what Mailer.send calls is not reached by the case.
  const format = impact('format');
  assert.deepEqual(names(format), []);
  assert.ok(format.notes.some(n => /^1 test case reaches format only through code it puts a stand-in in place of/.test(n)), format.notes.join('\n'));
  // The Repo is real: what Repo.save calls is reached, two calls away, every step read as written.
  const audit = tests(impact('audit'));
  const places = audit.find(i => i.src === "test('OrderService > places an order')");
  assert.equal(places.relationship, 'indirect');
  assert.equal(places.certainty, 'observed');
  // jest.mock of the file: the case that checks out does not run price, nor what price calls.
  assert.deepEqual(names(impact('tax')), ["test('OrderService > places an order')"]);
  assert.ok(impact('tax').notes.some(n => /^1 test case reaches tax only through code it puts a stand-in/.test(n)));
  // A spy given another implementation replaces the method; the method beside it still runs.
  assert.ok(!names(impact('rows')).includes("test('replaces find and leaves save')"));
  assert.ok(names(impact('audit')).includes("test('replaces find and leaves save')"));
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  const mocks = db.prepare("SELECT s.name AS src, d.name AS dst, e.origin, e.attrs FROM edges e JOIN entities s ON s.id = e.src JOIN entities d ON d.id = e.dst WHERE e.rel = 'mocks' ORDER BY e.origin DESC, s.name, d.name").all().map(r => [r.src, r.dst, r.origin, JSON.parse(r.attrs).via]);
  db.close();
  assert.deepEqual(mocks.filter(m => m[2] === 'source'), [
    ["beforeEach('OrderService')", 'Mailer', 'source', 'handed to the constructor of OrderService in its place'],
    ["test('replaces find and leaves save')", 'Repo.find', 'source', 'spyOn with mockReturnValue'],
    ['test/checkout.test.ts', 'src/price.ts', 'source', 'jest.mock'],
  ]);
});

test('no relationship found is said as that, with how many test cases there are; no test cases at all is said as that', () => {
  const lonely = impact('lonely');
  assert.deepEqual(tests(lonely), []);
  assert.ok(lonely.notes.some(n => /^No relationship was found between lonely and the 5 test cases in the store/.test(n) && /That is not the same as no test running it/.test(n)), lonely.notes.join('\n'));
  const text = run(dir, 'retrieve', 'impact', 'entity=audit');
  assert.match(text, /a related test is one to look at or run, not one that is known to fail when this code changes/);
  const bare = mkdtempSync(join(tmpdir(), 'ctx-notests-'));
  try {
    mkdirSync(join(bare, 'src'));
    writeFileSync(join(bare, 'package.json'), '{ "name": "bare", "version": "1.0.0" }');
    writeFileSync(join(bare, 'src', 'a.ts'), 'export function alone() { return 1; }\n');
    run(bare, 'index', '.');
    const reply = JSON.parse(run(bare, 'retrieve', 'impact', 'entity=alone', 'format=json'));
    assert.ok(reply.notes.some(n => /^No test cases were found in what was read/.test(n)), reply.notes.join('\n'));
  } finally { rmSync(bare, { recursive: true, force: true }); }
});
