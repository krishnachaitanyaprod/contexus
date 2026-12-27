// A route asked by its verb and path: the route of exactly that key answers, before a route whose name only holds
// what was typed. A small store written by hand, as the .NET reader writes one.
// Run with: npm test (builds first).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const run = (work, ...args) => spawnSync(process.execPath, [bin, ...args, '--in', work], { encoding: 'utf8', env: { ...process.env, CONTEXUS_NO_BACKGROUND: '1' } });
const made = [];

/** A store with one served method for each route given. */
function store(routes) {
  const work = mkdtempSync(join(tmpdir(), 'contexus-route-'));
  made.push(work);
  mkdirSync(join(work, '.ctx'));
  const db = new DatabaseSync(join(work, '.ctx', 'store.db'));
  db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE entities (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, file TEXT, line_start INT, line_end INT, provenance TEXT NOT NULL, attrs TEXT, engine TEXT);
    CREATE TABLE edges (id INTEGER PRIMARY KEY, src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, attrs TEXT, provenance TEXT NOT NULL, evidence_file TEXT, evidence_line INT, engine TEXT);
    CREATE TABLE gaps (id INTEGER PRIMARY KEY, entity TEXT, reason TEXT, file TEXT, line INT, attrs TEXT, engine TEXT);
    CREATE TABLE search (id TEXT PRIMARY KEY, words TEXT NOT NULL, context TEXT NOT NULL, role INT NOT NULL, line TEXT NOT NULL);
    INSERT INTO meta VALUES ('engine', 'dotnet'), ('schema_version', '5');`);
  const entity = db.prepare("INSERT INTO entities(id, kind, name, file, line_start, line_end, provenance, attrs, engine) VALUES (?, ?, ?, ?, ?, ?, 'parsed', NULL, 'dotnet')");
  const edge = db.prepare("INSERT INTO edges(src, rel, dst, attrs, provenance, evidence_file, evidence_line, engine) VALUES (?, ?, ?, NULL, 'parsed', ?, ?, 'dotnet')");
  entity.run('dotnet:project:Shop.Api', 'project', 'Shop.Api', 'src/Shop.Api/Shop.Api.csproj', null, null);
  entity.run('dotnet:class:Shop.Api/Shop.Api.OrdersApi', 'class', 'Shop.Api.OrdersApi', 'src/Shop.Api/OrdersApi.cs', 1, 90);
  edge.run('dotnet:project:Shop.Api', 'declares', 'dotnet:class:Shop.Api/Shop.Api.OrdersApi', null, null);
  let line = 10;
  for (const [key, method, serves] of routes) {
    const id = `dotnet:method:Shop.Api/Shop.Api.OrdersApi.${method}()`;
    entity.run(id, 'method', `Shop.Api.OrdersApi.${method}()`, 'src/Shop.Api/OrdersApi.cs', line, line + 5);
    edge.run('dotnet:class:Shop.Api/Shop.Api.OrdersApi', 'has_member', id, null, null);
    entity.run(`http:route:${key}`, 'http_route', key, null, null, null);
    edge.run(id, serves === false ? 'calls_http' : 'serves_http', `http:route:${key}`, 'src/Shop.Api/OrdersApi.cs', line);
    line += 10;
  }
  db.close();
  return work;
}

let both;
before(() => {
  both = store([['POST /api/orders/draft', 'Draft'], ['POST /api/orders', 'Create'], ['GET /api/orders/{}', 'Get'], ['GET /api/orders', 'List']]);
});
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const first = r => r.stdout.split('\n')[0];

test('a route typed with a slash at its end is that route, not a longer route that holds what was typed', () => {
  for (const typed of ['POST /api/orders/', 'POST /api/orders', 'post /API/Orders/', 'POST /api/orders/?page=2']) {
    const r = run(both, 'flow', typed);
    assert.equal(r.status, 0, r.stderr);
    assert.match(first(r), /^POST \/api\/orders is served by OrdersApi\.Create\b/, typed);
  }
  assert.match(first(run(both, 'flow', 'GET /api/orders/')), /^GET \/api\/orders is served by OrdersApi\.List\b/);
});

test('the longer route and the route with a variable part are still what their own names give', () => {
  assert.match(first(run(both, 'flow', 'POST /api/orders/draft')), /^POST \/api\/orders\/draft is served by OrdersApi\.Draft\b/);
  assert.match(first(run(both, 'flow', 'POST /api/orders/draft/')), /^POST \/api\/orders\/draft is served by OrdersApi\.Draft\b/);
  assert.match(first(run(both, 'flow', 'GET /api/orders/{id:int}')), /^GET \/api\/orders\/\{\} is served by OrdersApi\.Get\b/);
  assert.match(first(run(both, 'flow', 'GET /api/orders/5')), /^GET \/api\/orders\/\{\} is served by OrdersApi\.Get\b/);
});
