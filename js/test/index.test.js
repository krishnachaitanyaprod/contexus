// End-to-end tests: index a copy of test/fixtures/shop with the built command, then read what it wrote.
// Run with: npm test (builds first).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
// Built at run time so no secret-looking string is ever committed.
const secret = 'sk_' + 'live_' + '4eC39HqLyjWDarjtT1zdp7dc';
const envValue = 'not-a-real-value-123';

let work, shop;
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
const ctx = (...p) => join(shop, '.ctx', ...p);
const boundary = () => JSON.parse(readFileSync(ctx('boundary.json'), 'utf8'));
const keys = list => list.map(d => d.key).sort();

function allFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...allFiles(p)); else out.push(p);
  }
  return out;
}

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-test-'));
  shop = join(work, 'shop');
  cpSync(join(here, 'fixtures', 'shop'), shop, { recursive: true });
  appendFileSync(join(shop, 'apps/api/src/services/orderService.ts'),
    `\nexport function charge() { return fetch('https://api.stripe.com/v1/charges?key=${secret}', { headers: { Authorization: 'Bearer ${secret}' } }); }\n`);
  const r = run(shop, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

after(() => rmSync(work, { recursive: true, force: true }));

test('writes the same .ctx layout as the .NET version', () => {
  for (const f of ['store.db', 'boundary.json', 'boundary.md', 'README.md', 'gaps.md', 'config.md', 'connections.md', '.gitignore'])
    assert.ok(existsSync(ctx(f)), `${f} is written`);
  assert.ok(existsSync(ctx('specs', 'projects', 'api.md')));
  const r = run(shop, 'sql', "select value from meta where key = 'schema_version'");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\n3\n?$/);
  assert.equal(boundary().format, 1);
});

test('finds the routes each framework serves', () => {
  const serves = keys(boundary().serves);
  for (const k of [
    'GET /api/orders', 'POST /api/orders', 'GET /api/orders/{}',   // Express router mounted at /api/orders
    'GET /api/health',                                              // CommonJS function returning a router, mounted at /api
    'GET /admin/users/{}', 'POST /admin/users',                     // NestJS with a global prefix
    'GET /api/cart', 'POST /api/cart',                              // Next.js route handlers
    'GET /orders/{}',                                               // Next.js app page
    'DELETE /api/legacy/{}',                                        // Next.js pages API route, method from req.method
  ]) assert.ok(serves.includes(k), `serves ${k}; got ${serves.join(', ')}`);
  const health = boundary().serves.find(d => d.key === 'GET /api/health');
  assert.equal(health.file, 'apps/api/src/routes/health.js');
});

test('follows Express routers mounted in a loop, chained, and handlers wrapped in a helper', () => {
  const serves = boundary().serves;
  const by = k => serves.find(d => d.key === k);
  assert.equal(by('POST /v1/users')?.member, 'createUser');      // const createUser = catchAsync(async (req, res) => ...)
  assert.equal(by('GET /v1/users')?.member, 'getUsers');
  assert.equal(by('GET /v1/users/{}')?.member, 'getUser');
  assert.ok(by('GET /v1/status'), 'module.exports = express.Router().get(...)');
  assert.ok(by('GET /robots.txt') && by('GET /sitemap.xml'), 'Next.js metadata routes');
  const gaps = run(shop, 'sql', "select reason, file from gaps where file like 'apps/legacy/%'");
  assert.doesNotMatch(gaps.stdout, /mounted nowhere|worked out when the program runs/);
});

test('reads an address that picks between written parts, and setting names listed in the code', () => {
  const keys = boundary().calls.filter(d => d.member === 'queryUsers').map(d => d.key).sort();
  assert.deepEqual(keys, ['GET /internal/users', 'GET /internal/users/all']);
  const text = readFileSync(ctx('config.md'), 'utf8');
  assert.ok(text.includes('`MONGODB_URL`') && text.includes('`SMTP_HOST`'));
});

test('finds the calls made over HTTP: fetch, axios and Angular HttpClient', () => {
  const calls = boundary().calls;
  const by = k => calls.find(d => d.key === k);
  assert.equal(by('GET /payments/{}')?.via, 'axios');
  assert.equal(by('GET /api/orders')?.via, 'HttpClient');
  assert.equal(by('GET /api/orders')?.host, 'localhost:3000');
  assert.equal(by('GET /api/cart')?.via, 'fetch');               // from the <script> block of a .vue file
  assert.equal(by('GET /api/orders/{}')?.member, 'OrderView');
  assert.equal(by('POST /v1/charges')?.host, 'api.stripe.com');
});

test('matches calls to routes inside the repository', () => {
  const text = readFileSync(ctx('connections.md'), 'utf8');
  assert.match(text, /OrdersApi\.list/);
  assert.match(text, /OrderView/);
});

test('never copies a secret or a .env value', () => {
  for (const f of allFiles(join(shop, '.ctx'))) {
    const bytes = readFileSync(f).toString('latin1');
    assert.ok(!bytes.includes(secret), `${f} holds the secret`);
    assert.ok(!bytes.includes(envValue), `${f} holds a .env value`);
  }
  const code = run(shop, 'code', 'charge');
  assert.equal(code.status, 0, code.stderr);
  assert.ok(!code.stdout.includes(secret));
  assert.match(code.stdout, /\[masked\]/);
  assert.match(readFileSync(ctx('gaps.md'), 'utf8'), /value left out/);
});

test('records setting names from .env files and the code', () => {
  const text = readFileSync(ctx('config.md'), 'utf8');
  for (const k of ['DATABASE_URL', 'STRIPE_KEY', 'PAYMENTS_URL', 'JWT_SECRET', 'PORT', 'USERS_DB', 'WORKER_PORT'])
    assert.ok(text.includes('`' + k + '`'), `config.md names ${k}`);
});

test('reads workspaces and reports frameworks it has no rules for', () => {
  const r = run(shop, 'sql', "select reason, file from gaps");
  assert.match(r.stdout, /not recorded as such yet\tapps\/worker\/package\.json/);
  assert.match(r.stdout, /only the <script> block is read/);
  const readme = readFileSync(ctx('README.md'), 'utf8');
  assert.match(readme, /turborepo/i);
});

test('find, show, callers and flow answer from the index', () => {
  let r = run(shop, 'find', 'order');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OrderService/);

  r = run(shop, 'show', 'UsersController.findOne');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /UsersService\.findOne/);
  assert.match(r.stdout, /GET \/admin\/users/);

  r = run(shop, 'callers', 'formatPrice', '--up');                // a call across workspace packages
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OrderService\.find/);
  assert.match(r.stdout, /GET \/api\/orders\/:id/);

  r = run(shop, 'flow', 'GET /api/orders/42');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OrderService\.find/);
  assert.match(r.stdout, /GET \/payments\/\{\}/);

  r = run(shop, 'find', 'order', '--json');
  assert.equal(r.status, 0, r.stderr);
  const found = JSON.parse(r.stdout);
  assert.equal(found.asked, 'order');
  assert.ok(found.shown.some(m => m.name === 'OrderService' && m.kind === 'class'));
});

test('sql is read-only', () => {
  const r = run(shop, 'sql', 'delete from entities');
  assert.notEqual(r.status, 0);
  const n = run(shop, 'sql', 'select count(*) from entities');
  assert.ok(Number(n.stdout.trim().split('\n').pop()) > 50);
});

test('link reads a folder without .ctx from its code and leaves it untouched', () => {
  const payments = join(work, 'payments');
  mkdirSync(join(payments, 'src'), { recursive: true });
  writeFileSync(join(payments, 'package.json'), '{ "name": "payments", "dependencies": { "express": "^4.19.0" } }\n');
  writeFileSync(join(payments, 'src', 'app.js'),
    "const express = require('express');\nconst app = express();\napp.get('/payments/:id', (req, res) => res.json({}));\napp.listen(4000);\n");
  const dotnet = join(work, 'billing');
  mkdirSync(dotnet);
  writeFileSync(join(dotnet, 'Billing.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>\n');

  const r = run(shop, 'link', '../payments', '../billing', '--no-ask');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(!existsSync(join(payments, '.ctx')), 'nothing is written into the other folder');
  const text = readFileSync(ctx('neighbours.md'), 'utf8');
  assert.match(text, /GET \/payments\/\{\}.*OrderService\.find.*app\.get\('\/payments\/:id'\)/s);
  assert.match(text, /run the \.NET version there first/);

  const ext = run(shop, 'link', '--external', 'api.stripe.com', '--no-ask');
  assert.equal(ext.status, 0, ext.stderr);
  assert.match(readFileSync(ctx('services.txt'), 'utf8'), /api\.stripe\.com/);
});

test('leaves a .ctx written by the .NET version alone and names the JavaScript folder to index instead', () => {
  const mixed = join(work, 'mixed');
  mkdirSync(join(mixed, 'Api'), { recursive: true });
  writeFileSync(join(mixed, 'Api', 'Api.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web" />\n');
  cpSync(join(here, 'fixtures', 'shop', 'apps', 'legacy'), join(mixed, 'ClientApp'), { recursive: true });
  mkdirSync(join(mixed, '.ctx'));
  const made = spawnSync(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO meta VALUES ('engine', 'dotnet')");
    db.close();`, join(mixed, '.ctx', 'store.db')], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const before = readFileSync(join(mixed, '.ctx', 'store.db'));

  const r = run(mixed, 'index', '.');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /written by the \.NET version/);
  assert.match(r.stderr, /contexus index ClientApp\b/);
  assert.deepEqual(readFileSync(join(mixed, '.ctx', 'store.db')), before);
  assert.deepEqual(readdirSync(join(mixed, '.ctx')), ['store.db']);

  const sub = run(mixed, 'index', 'ClientApp');
  assert.equal(sub.status, 0, sub.stdout + sub.stderr);
  assert.ok(existsSync(join(mixed, 'ClientApp', '.ctx', 'boundary.json')));
  assert.deepEqual(readFileSync(join(mixed, '.ctx', 'store.db')), before);
});

test('indexing twice gives the same boundary', () => {
  const first = readFileSync(ctx('boundary.json'), 'utf8');
  const r = run(shop, 'index', '.');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(ctx('boundary.json'), 'utf8'), first);
});
