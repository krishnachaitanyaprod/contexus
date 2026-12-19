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

test('finds Koa, Hono and Fastify routes with their prefixes', () => {
  const serves = boundary().serves;
  const by = k => serves.find(d => d.key === k);
  const expect = {
    'GET /api/products': ['koa', 'products.get(\'/\')'],                 // koa-router prefix inside another router's prefix
    'GET /api/products/{}': ['koa', 'products.get(\'/:id\')'],           // a named route
    'DELETE /api/products/{}': ['koa', 'products.del(\'/:id\')'],
    'GET /v1/books': ['hono', 'books.get(\'/\')'],                       // a chain mounted with route(), under basePath
    'POST /v1/books': ['hono', 'books.post(\'/\')'],
    'PURGE /v1/cache': ['hono', 'app.on(\'/cache\')'],
    'GET /invoices': ['fastify', 'fastify.get(\'/\')'],                  // a plugin registered with a prefix
    'PUT /invoices/{}': ['fastify', 'updateInvoice'],                     // fastify.route({ method: [...], url, handler })
    'PATCH /invoices/{}': ['fastify', 'updateInvoice'],
    'GET /internal/status': ['fastify', 'api.get(\'/status\')'],          // a plugin written in place
    'GET /jobs': ['fastify', 'fastify.get(\'/jobs\')'],
    'POST /v2/refunds': ['fastify', 'fastify.post(\'/\')'],              // @fastify/autoload: the folder is the prefix
    'GET /v1/authors/{}': ['hono', 'authors.openapi(\'/authors/{id}\')'],  // createRoute + openapi(), made by a factory, mounted in a loop
  };
  for (const [k, [via, member]] of Object.entries(expect)) {
    const d = by(k);
    assert.ok(d, `serves ${k}`);
    assert.equal(d.via, via, k);
    assert.equal(d.member, member, k);
    assert.ok(!d.partial, `${k} has its whole path`);
  }
  assert.equal(by('POST /v1/books').line, 5);
  assert.ok(!by('GET /invoices').middleware, 'route options are not middleware');
});

test('finds the routes files serve by where they are: SvelteKit, Nuxt, Remix and Medusa', () => {
  const serves = boundary().serves;
  const by = k => serves.find(d => d.key === k);
  const expect = {
    'GET /api/items/{}': ['sveltekit endpoint', 'GET'],
    'DELETE /api/items/{}': ['sveltekit endpoint', 'DELETE'],
    'POST /items': ['sveltekit form action', 'actions'],               // (app) adds nothing to the path
    'GET /items': ['sveltekit page', 'apps/kit/src/routes/(app)/items/+page.svelte'],
    'GET /api/cart/{}': ['nuxt server route', 'apps/nuxt-store/server/api/cart/[id].get.ts'],
    'POST /api/cart': ['nuxt server route', 'apps/nuxt-store/server/api/cart/index.post.ts'],
    'GET /cart': ['nuxt page', 'apps/nuxt-store/pages/cart.vue'],
    'GET /notes/{}': ['remix loader', 'loader'],
    'POST /notes/{}': ['remix action', 'action'],
    'GET /api/health': ['remix loader', 'loader'],                    // a remix-flat-routes folder: api+/health.ts
    'GET /store/wishlist/{}': ['medusa api route', 'GET'],
    'POST /store/wishlist/{}': ['medusa api route', 'POST'],
  };
  for (const [k, [via, member]] of Object.entries(expect)) {
    const d = serves.find(x => x.key === k && x.via === via);
    assert.ok(d, `serves ${k} via ${via}; got ${(by(k) ?? {}).via}`);
    assert.equal(d.member, member, k);
  }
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

test('follows addresses through helpers, generated clients and client packages', () => {
  const calls = boundary().calls;
  const by = k => calls.find(d => d.key === k);
  assert.equal(by('GET /api/invoices/{}')?.via, 'HttpClient');      // NSwag Angular: let url_, then url_.replace(...)
  assert.equal(by('GET /api/invoices')?.member, 'InvoicesClient.search');
  assert.equal(by('POST /api/tickets/{}/close')?.via, 'fetch');     // NSwag fetch client: this.http.fetch(url_, options_)
  assert.equal(by('PUT /me')?.member, 'saveProfile');               // api(path, init) helper
  assert.equal(by('GET /me')?.host, 'api.example.com');
  assert.equal(by('DELETE /shipments/{}')?.member, 'Shipments.cancel'); // this.request({ path, method })
  assert.ok(by('GET /shipments/{}/track'));
  assert.equal(by('POST /api/ping')?.via, 'ky');
  assert.equal(by('GET /api/stock/{}')?.via, 'superagent');
  assert.equal(by('GET /api/user-management/{}')?.member, 'UsersApi.get'); // this.apiUrl.buildUrl(path): a method that returns a string
  assert.ok(by('PUT /api/user-management/{}/lock'));
  const gaps = readFileSync(ctx('gaps.md'), 'utf8');
  assert.doesNotMatch(gaps, /lib\/api\.ts/);                       // the fetch inside the helper is not a gap
});

test('reads jQuery calls, also through a helper that copies its options', () => {
  const calls = boundary().calls.filter(d => d.file === 'apps/backoffice/src/stock.js');
  const by = k => calls.find(d => d.key === k);
  assert.equal(by('GET /stock/levels')?.via, 'jQuery');
  assert.equal(by('DELETE /stock/{}')?.via, 'jQuery');
  // request() copies the options and hands them to addRoot first: the start of the address is not known.
  const reserve = calls.find(d => d.text === 'POST {}/stock/{}/reserve');
  assert.ok(reserve, `reserve through request(); got ${calls.map(d => d.text).join(', ')}`);
  assert.equal(reserve.member, 'reserve');
});

test('reads calls made by generated OpenAPI clients', () => {
  const calls = boundary().calls.filter(d => d.file.startsWith('apps/console/'));
  const by = (k, via) => calls.find(d => d.key === k && d.via === via);
  assert.equal(by('GET /api/tenants/{}', 'openapi client')?.member, 'TenantService.getTenantById');
  assert.equal(by('DELETE /api/tenants/{}', 'openapi client')?.member, 'TenantService.deleteTenantById');
  assert.equal(by('GET /audit/{}/events', 'openapi-fetch')?.member, 'auditTrail');
  assert.equal(by('GET /audit/{}/events', 'openapi-fetch')?.host, 'audit.internal');
});

test('matches calls to routes inside the repository', () => {
  const text = readFileSync(ctx('connections.md'), 'utf8');
  assert.match(text, /OrdersApi\.list/);
  assert.match(text, /OrderView/);
});

test('brief: plain sentences from the facts, and where each part is', () => {
  // The page's call goes through const { del } = useApi() and an address builder the reader cannot follow.
  let r = run(shop, 'callers', 'DELETE /api/reviews/{}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ReviewDeleteButton/);
  r = run(shop, 'brief', 'DELETE /api/reviews/{}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Deleting a review\n/);
  const said = r.stdout.split('\n\nWhere it happens')[0].replace(/\s+/g, ' ');
  // Matched only by the end of its address, so it is said as likely, not as certain.
  assert.match(said, /ReviewDeleteButton, on the page \/reviews\/\[reviewId\], likely sends this request: matched by the end of the address/);
  assert.match(said, /It runs the check canDeleteReview\./);
  assert.match(said, /It deletes rows from ReviewVote and review, and changes rows in the table review\./);
  assert.match(said, /deleteReview also reads the setting KEEP_DELETED\./);
  assert.match(said, /deleteReview is also called by closeShop\./);
  // Each table on its own line, at the line the schema declares it.
  assert.match(r.stdout, /\n  table +ReviewVote: deletes +apps\/reviews\/prisma\/schema\.prisma:\d+\n/);
  assert.match(r.stdout, /\n  table +review: changes, deletes +apps\/reviews\/prisma\/schema\.prisma:\d+\n/);
  assert.match(r.stdout, /\n  page +ReviewDeleteButton \(likely\) /);
  const j = JSON.parse(run(shop, 'brief', 'deleteReview', '--json').stdout);
  assert.ok(j.items.some(i => i.what === 'from' && i.name === 'DELETE /api/reviews/[reviewId]'));
  assert.equal(run(shop, 'brief', 'KEEP_DELETED').status, 1);
  // A page: what people can send from it.
  r = run(shop, 'brief', 'GET /reviews/{}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.replace(/\s+/g, ' '), /A page people open in the browser\. From it people can send DELETE \/api\/reviews\/\{\} \(all likely: matched by the end of the address/);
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

test('help: one short page, and a page per command with examples', () => {
  const all = run(shop, '--help');
  assert.equal(all.status, 0);
  assert.match(all.stdout, /contexus help <command>/);
  for (const c of ['index', 'link', 'find', 'brief', 'flow', 'callers', 'show', 'code', 'sql']) {
    const a = run(shop, 'help', c), b = run(shop, c, '--help');
    assert.equal(a.status, 0, a.stderr);
    assert.match(a.stdout, new RegExp(`^Usage: contexus ${c} `));
    assert.match(a.stdout, /\nExamples:\n/);
    assert.equal(b.stdout, a.stdout);
  }
  assert.equal(run(shop, 'help', 'nope').status, 1);
  assert.match(run(shop, 'flow', 'x', '--bogus').stderr, /contexus help flow/);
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

// A project to change after it was read: the reviews app on its own, in git.
function project(name, withGit = true) {
  const dir = join(work, name);
  cpSync(join(here, 'fixtures', 'shop', 'apps', 'reviews'), dir, { recursive: true });
  if (withGit) {
    const git = (...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
    git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'start');
  }
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return dir;
}

function setMeta(dir, key, value) {
  const r = spawnSync(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(process.argv[3], process.argv[2]);
    db.close();`, join(dir, '.ctx', 'store.db'), key, value], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

const added = '\nexport function archiveReview(id: string) {\n  return prisma.review.update({ where: { id }, data: { deleted: true } });\n}\n';

for (const withGit of [true, false]) {
  test(`answers follow the code after it changes (${withGit ? 'in git' : 'without git'})`, () => {
    const dir = project(withGit ? 'fresh-git' : 'fresh-plain', withGit);
    const file = join(dir, 'lib', 'reviews.ts');
    const original = readFileSync(file, 'utf8');
    let r = run(dir, 'find', 'deleteReview');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '', 'nothing changed: no note');
    // A quick read is done again before answering.
    appendFileSync(file, added);
    r = run(dir, 'find', 'archiveReview');
    assert.match(r.stderr, /1 file changed since the last read; reading the code again first/);
    assert.match(r.stdout, /archiveReview \(lib\/reviews\.ts:\d+\)/);
    r = run(dir, 'find', 'archiveReview');
    assert.equal(r.stderr, '', 'read again once, not on every question');
    // Undoing the edit is a change too.
    writeFileSync(file, original);
    r = run(dir, 'find', 'archiveReview');
    assert.match(r.stderr, /reading the code again first/);
    assert.doesNotMatch(r.stdout, /archiveReview \(/);
    // A new file, then gone again.
    writeFileSync(join(dir, 'lib', 'sweep.ts'), 'export function sweepReviews() { return 1; }\n');
    assert.match(run(dir, 'find', 'sweepReviews').stdout, /sweepReviews \(lib\/sweep\.ts:1\)/);
    rmSync(join(dir, 'lib', 'sweep.ts'));
    assert.doesNotMatch(run(dir, 'find', 'sweepReviews').stdout, /sweepReviews \(/);
    // Only the names in a settings file count, never its values.
    writeFileSync(join(dir, '.env'), 'REVIEWS_URL=one\n');
    run(dir, 'find', 'deleteReview');
    writeFileSync(join(dir, '.env'), 'REVIEWS_URL=two\n');
    assert.equal(run(dir, 'find', 'deleteReview').stderr, '', 'a changed value is not a change');
  });
}

test('a long read is not done again: the answer says what changed and which of it it uses', () => {
  const dir = project('fresh-long');
  setMeta(dir, 'read_seconds', '60.0');
  appendFileSync(join(dir, 'lib', 'reviews.ts'), '\n// edited\n');
  let r = run(dir, 'brief', 'deleteReview');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^Note: lib\/reviews\.ts, which this answer uses, changed since the last read\. Run `contexus index` to read the code again\./);
  assert.match(r.stdout, /^deleteReview \(function\)/);
  const j = JSON.parse(run(dir, 'brief', 'deleteReview', '--json').stdout);
  assert.deepEqual(j.changed_since_read, { files: 1, in_this_answer: ['lib/reviews.ts'], read_again_with: 'contexus index' });
  // A change elsewhere: not in this answer, but new code there is missing from it.
  appendFileSync(join(dir, 'lib', 'url.ts'), '\n// edited\n');
  r = run(dir, 'find', 'getApiUrl');
  assert.match(r.stderr, /2 files changed since the last read, 1 of them in this answer \(lib\/url\.ts\)/);
  r = run(dir, 'find', 'request');
  assert.match(r.stderr, /None of them is in this answer, but anything new in them is missing from it too/);
  // Read by another version of the tool.
  setMeta(dir, 'pipeline_version', '0.0.1');
  assert.match(run(dir, 'find', 'request').stderr, /The last read was made by Contexus 0\.0\.1\./);
});

test('a pull, a branch switch, and a read whose commit is gone', () => {
  const dir = project('fresh-pull');
  const git = (...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  git('branch', 'start');
  // New commits arrive, as with a pull.
  git('checkout', '-q', '-b', 'other');
  appendFileSync(join(dir, 'lib', 'reviews.ts'), added);
  git('commit', '-q', '-am', 'archive');
  let r = run(dir, 'find', 'archiveReview');
  assert.match(r.stderr, /1 file changed since the last read; reading the code again first/);
  assert.match(r.stdout, /archiveReview \(lib\/reviews\.ts:\d+\)/);
  // Back to the first branch.
  git('checkout', '-q', 'start');
  r = run(dir, 'find', 'archiveReview');
  assert.match(r.stderr, /reading the code again first/);
  assert.doesNotMatch(r.stdout, /archiveReview \(/);
  // The commit read last was rebased away: every file is compared instead.
  setMeta(dir, 'snapshot', '0'.repeat(40));
  setMeta(dir, 'read_seconds', '60.0');
  assert.equal(run(dir, 'find', 'deleteReview').stderr, '');
  appendFileSync(join(dir, 'lib', 'reviews.ts'), '\n// edited\n');
  assert.match(run(dir, 'find', 'deleteReview').stderr, /^Note: lib\/reviews\.ts, which this answer uses/);
});

test('one reading at a time: a question asked meanwhile answers from the last read', async () => {
  const dir = project('fresh-lock');
  writeFileSync(join(dir, '.ctx', 'reading.lock'), '1');
  appendFileSync(join(dir, 'lib', 'reviews.ts'), added);
  let r = run(dir, 'find', 'archiveReview');
  assert.match(r.stderr, /^Note: lib\/reviews\.ts/);
  rmSync(join(dir, '.ctx', 'reading.lock'));
  // Questions asked while the store is being written always get a whole store, old or new.
  const { spawn } = await import('node:child_process');
  const indexing = spawn(process.execPath, [bin, 'index', '.'], { cwd: dir, stdio: 'ignore' });
  const done = new Promise(res => indexing.on('exit', res));
  let asked = 0, finished = false;
  done.then(() => { finished = true; });
  while (!finished || asked < 3) {
    r = run(dir, 'sql', 'select count(*) from entities');
    assert.equal(r.status, 0, r.stderr);
    asked++;
    await new Promise(res => setTimeout(res, 20));
  }
  assert.equal(await done, 0);
  assert.ok(!readdirSync(join(dir, '.ctx')).some(f => f.startsWith('store.db.tmp')), 'no half-written store left behind');
});

test('a file left half way through a merge is read, and listed in the gaps', () => {
  const dir = project('conflict');
  appendFileSync(join(dir, 'lib', 'url.ts'), '\n<<<<<<< HEAD\nexport const mine = 1;\n=======\nexport const theirs = 2;\n>>>>>>> other\n');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(readFileSync(join(dir, '.ctx', 'gaps.md'), 'utf8'), /merge conflict markers/);
  assert.match(run(dir, 'find', 'getApiUrl').stdout, /getApiUrl \(lib\/url\.ts:\d+\)/);
});
