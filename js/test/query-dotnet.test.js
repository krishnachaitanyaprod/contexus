// find, show, callers, flow and code on facts of .NET code: a small store written by hand, as the .NET reader writes
// one, so the answers can be checked where that reader is not installed. One JavaScript function is in the same
// store: each thing is answered about by the rules of the reader it came from.
// Run with: npm test (builds first).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
let work;
const run = (...args) => spawnSync(process.execPath, [bin, ...args, '--in', work], { encoding: 'utf8', env: { ...process.env, CONTEXUS_NO_BACKGROUND: '1' } });

const api = 'dotnet:method:Shop.Api/Shop.Api.OrdersApi.Create(System.Int32)';
const face = 'dotnet:method:Shop.Api/Shop.Orders.IOrderService.Place(System.Int32)';
const place = 'dotnet:method:Shop.Api/Shop.Orders.OrderService.Place(System.Int32)';
const check = 'dotnet:method:Shop.Tests/Shop.Tests.OrderTests.Places()';
const load = 'js:function:web/src/orders.ts#load';

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-dotnet-'));
  mkdirSync(join(work, '.ctx'));
  mkdirSync(join(work, 'src/Shop.Api'), { recursive: true });
  writeFileSync(join(work, 'src/Shop.Api/OrderService.cs'), '\uFEFFnamespace Shop.Orders;\npublic class OrderService : IOrderService\n{\n    public void Place(int id)\n    {\n        var note = "it\'s placed";\n    }\n}\n');
  const db = new DatabaseSync(join(work, '.ctx', 'store.db'));
  db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE entities (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, file TEXT, line_start INT, line_end INT, provenance TEXT NOT NULL, attrs TEXT, engine TEXT);
    CREATE TABLE edges (id INTEGER PRIMARY KEY, src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, attrs TEXT, provenance TEXT NOT NULL, evidence_file TEXT, evidence_line INT, engine TEXT);
    CREATE TABLE gaps (id INTEGER PRIMARY KEY, entity TEXT, reason TEXT, file TEXT, line INT, attrs TEXT, engine TEXT);
    CREATE TABLE search (id TEXT PRIMARY KEY, words TEXT NOT NULL, context TEXT NOT NULL, role INT NOT NULL, line TEXT NOT NULL);
    INSERT INTO meta VALUES ('engine', 'dotnet+js'), ('schema_version', '5');`);
  const entity = db.prepare('INSERT INTO entities(id, kind, name, file, line_start, line_end, provenance, attrs, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const e = (id, kind, name, file = null, from = null, to = null, attrs = null, engine = 'dotnet') => entity.run(id, kind, name, file, from, to, 'parsed', attrs, engine);
  e('dotnet:project:Shop.Api', 'project', 'Shop.Api', 'src/Shop.Api/Shop.Api.csproj');
  e('dotnet:project:Shop.Tests', 'project', 'Shop.Tests', 'tests/Shop.Tests/Shop.Tests.csproj', null, null, '{"tests":true}');
  e('dotnet:class:Shop.Api/Shop.Api.OrdersApi', 'class', 'Shop.Api.OrdersApi', 'src/Shop.Api/OrdersApi.cs', 3, 20);
  e('dotnet:interface:Shop.Api/Shop.Orders.IOrderService', 'interface', 'Shop.Orders.IOrderService', 'src/Shop.Api/IOrderService.cs', 2, 5);
  e('dotnet:class:Shop.Api/Shop.Orders.OrderService', 'class', 'Shop.Orders.OrderService', 'src/Shop.Api/OrderService.cs', 2, 8);
  e('dotnet:class:Shop.Tests/Shop.Tests.OrderTests', 'class', 'Shop.Tests.OrderTests', 'tests/Shop.Tests/OrderTests.cs', 4, 30);
  e(api, 'method', 'Shop.Api.OrdersApi.Create(int)', 'src/Shop.Api/OrdersApi.cs', 10, 14);
  e(face, 'method', 'Shop.Orders.IOrderService.Place(int)', 'src/Shop.Api/IOrderService.cs', 4, 4);
  e(place, 'method', 'Shop.Orders.OrderService.Place(int)', 'src/Shop.Api/OrderService.cs', 4, 7);
  e(check, 'method', 'Shop.Tests.OrderTests.Places()', 'tests/Shop.Tests/OrderTests.cs', 9, 15);
  e('http:route:POST /orders', 'http_route', 'POST /orders');
  e('db:table:orders', 'db_table', 'orders');
  e(load, 'function', 'load', 'web/src/orders.ts', 3, 6, null, 'js');
  const edge = db.prepare('INSERT INTO edges(src, rel, dst, attrs, provenance, evidence_file, evidence_line, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const l = (src, rel, dst, file = null, line = null, attrs = null, provenance = 'parsed', engine = 'dotnet') => edge.run(src, rel, dst, attrs, provenance, file, line, engine);
  l('dotnet:project:Shop.Api', 'declares', 'dotnet:class:Shop.Api/Shop.Api.OrdersApi');
  l('dotnet:project:Shop.Api', 'declares', 'dotnet:interface:Shop.Api/Shop.Orders.IOrderService');
  l('dotnet:project:Shop.Api', 'declares', 'dotnet:class:Shop.Api/Shop.Orders.OrderService');
  l('dotnet:project:Shop.Tests', 'declares', 'dotnet:class:Shop.Tests/Shop.Tests.OrderTests');
  l('dotnet:class:Shop.Api/Shop.Api.OrdersApi', 'has_member', api);
  l('dotnet:interface:Shop.Api/Shop.Orders.IOrderService', 'has_member', face);
  l('dotnet:class:Shop.Api/Shop.Orders.OrderService', 'has_member', place);
  l('dotnet:class:Shop.Tests/Shop.Tests.OrderTests', 'has_member', check);
  l('dotnet:class:Shop.Api/Shop.Orders.OrderService', 'implements', 'dotnet:interface:Shop.Api/Shop.Orders.IOrderService', 'src/Shop.Api/OrderService.cs', 2);
  l(place, 'implements', face);
  l(face, 'resolves_to', place, 'src/Shop.Api/Program.cs', 8, '{"via":"registered with AddScoped"}', 'inferred');
  l(api, 'serves_http', 'http:route:POST /orders', 'src/Shop.Api/OrdersApi.cs', 10, '{"api_version":"1.0"}');
  l(api, 'calls', face, 'src/Shop.Api/OrdersApi.cs', 12);
  l(place, 'writes_table', 'db:table:orders', 'src/Shop.Api/OrderService.cs', 6);
  l(check, 'calls', place, 'tests/Shop.Tests/OrderTests.cs', 11);
  l(load, 'calls_http', 'http:route:POST /orders', 'web/src/orders.ts', 4, '{"text":"POST /orders"}', 'parsed', 'js');
  db.prepare('INSERT INTO gaps(entity, reason, file, line) VALUES (?, ?, ?, ?)').run(null, 'code the compiler could not resolve', 'src/Shop.Api/OrderService.cs', 6);
  db.close();
});

after(() => rmSync(work, { recursive: true, force: true }));

test('callers of .NET code: short names, the project from the project facts, the interface member it is called through, tests apart', () => {
  const r = run('callers', 'OrderService.Place');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    '1 place calls OrderService.Place (src/Shop.Api/OrderService.cs:4), in Shop.Api:',
    '',
    'Shop.Api: src/Shop.Api/',
    '  OrdersApi.Create  (OrdersApi.cs:12)  [through IOrderService.Place]',
    '',
    'Tests that call it (1):',
    'Shop.Tests: tests/Shop.Tests/',
    '  OrderTests.Places  (OrderTests.cs:11)',
    '',
  ].join('\n'));
  const up = run('callers', 'OrderService.Place', '--up');
  // The route is the way in; the page code that sends the request is where it starts.
  assert.match(up.stdout, /\nReached from 1 way in:\n  POST \/orders → OrdersApi\.Create → OrderService\.Place\nAlso reached from code that nothing in the repository calls \(code a framework or a test runner calls, or that nothing uses\): load\n$/);
});

test('flow of a route of .NET code: who serves it, the class the registration chooses, the table, who sends the request, the gap', () => {
  const r = run('flow', 'POST', '/orders');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    'POST /orders (API version 1.0) is served by OrdersApi.Create in Shop.Api (src/Shop.Api/OrdersApi.cs:10)',
    '  writes the table orders: OrderService.Place (src/Shop.Api/OrderService.cs:6)',
    '',
    'Started by:',
    '  (no project): load (web/src/orders.ts:4)',
    '',
    'Followed 2 methods; 1 step was worked out rather than read as a direct call: --steps says how. Add --steps to list every method on the path.',
    'The reader could not resolve some code in 1 file on this path (src/Shop.Api/OrderService.cs; see gaps.md), so a step may be missing.',
    '',
  ].join('\n'));
  const steps = run('flow', 'POST', '/orders', '--steps');
  assert.match(steps.stdout, /  every method on the path:\n    OrderService\.Place \(src\/Shop\.Api\/OrderService\.cs:4\) \[worked out: registered with AddScoped\]\n/);
  const json = JSON.parse(run('flow', 'POST', '/orders', '--json').stdout);
  assert.deepEqual(json.flow[0].does, [{ Label: 'writes the table', What: 'orders', by: [{ By: 'OrderService.Place', File: 'src/Shop.Api/OrderService.cs', Line: 6 }] }]);
  assert.deepEqual(json.ids, { 'OrderService.Place': place });
  // A table does nothing by itself: said, with the exit code of a question that has no one answer.
  assert.equal(run('flow', 'orders', '--kind', 'table').status, 2);
});

test('show of .NET code: the relations in the words of the .NET tool, callers through the interface, the gaps of the file', () => {
  const method = run('show', place);
  assert.match(method.stdout, /^method Shop\.Orders\.OrderService\.Place\(int\) \(src\/Shop\.Api\/OrderService\.cs:4\)\n/);
  assert.match(method.stdout, /\ncalled by \(2\):\n  Shop\.Api\.OrdersApi\.Create\(int\)  \(src\/Shop\.Api\/OrdersApi\.cs:12\) \[through Shop\.Orders\.IOrderService\.Place\(int\)\]\n  Shop\.Tests\.OrderTests\.Places\(\)  \(tests\/Shop\.Tests\/OrderTests\.cs:11\) \[test\]\n/);
  assert.match(method.stdout, /\nruns when this interface member is called \(1\):\n  Shop\.Orders\.IOrderService\.Place\(int\)  \(src\/Shop\.Api\/Program\.cs:8\) \[worked out: registered with AddScoped\]\n/);
  const type = run('show', 'OrderService');
  assert.match(type.stdout, /\ngaps, where this may be incomplete \(1\):\n  code the compiler could not resolve  \(src\/Shop\.Api\/OrderService\.cs:6\)\n/);
  const api1 = run('show', 'OrdersApi');
  assert.match(api1.stdout, /\nits methods answer \(1\):\n  POST \/orders  \(src\/Shop\.Api\/OrdersApi\.cs:10\)  \[API version 1\.0\] \[by OrdersApi\.Create\]\n/);
});

test('code of .NET code: the short name in the heading, the mark at the start of the file left out, single quotes not read as text', () => {
  const r = run('code', 'OrderService.Place');
  assert.equal(r.stdout, [
    'method OrderService.Place (src/Shop.Api/OrderService.cs:4-7), as the file is now:',
    '    4      public void Place(int id)',
    '    5      {',
    '    6          var note = "it\'s placed";',
    '    7      }',
    '',
  ].join('\n'));
  const whole = run('code', 'OrderService', '--lines', '1-1');
  assert.equal(whole.status, 1); // the class starts at line 2
  assert.equal(JSON.parse(run('code', 'OrderService.Place', '--json').stdout).at_commit, null);
});

test('in a store with both, JavaScript code keeps its own answers and .NET code its own', () => {
  const js = run('show', 'load');
  assert.match(js.stdout, /^function load \(web\/src\/orders\.ts:3\)\n\ncalls over HTTP \(1\):\n  POST \/orders  \(web\/src\/orders\.ts:4\)  \[POST \/orders\]\n\n\(what the reader found, not everything the code does: [^\n]+\)\n$/);
  const calls = run('callers', 'load');
  assert.equal(calls.stdout, 'Nothing in the application calls load (web/src/orders.ts:3).\n');
  const found = run('find', 'place');
  assert.match(found.stdout, /^3 things match "place":\nmethod       Shop\.Orders\.OrderService\.Place\(int\) \(src\/Shop\.Api\/OrderService\.cs:4\)\nmethod       Shop\.Orders\.IOrderService\.Place\(int\) /);
  // An overload named with what it takes, and a name no thing has.
  assert.equal(run('show', 'OrdersApi.Create(int)').status, 0);
  assert.equal(run('show', 'Nothing.Here').status, 1);
});
