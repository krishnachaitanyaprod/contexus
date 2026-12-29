// End-to-end tests: index a copy of test/fixtures/shop with the built command, then read what it wrote.
// Run with: npm test (builds first).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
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
// Reads in the background are turned off, so a test sees the store it made; one test turns them on.
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' } });
const ctx = (...p) => join(shop, '.ctx', ...p);
const boundary = () => JSON.parse(readFileSync(ctx('boundary.json'), 'utf8'));
const keys = list => list.map(d => d.key).sort();

// What `brief` or a retrieval tool answered, as facts. A fact is one item: who (src), what (rel), to what (dst), with its
// detail and how it was found. `has(rel, text, where)` says whether one fits: text is looked for in
// "src rel dst (detail) [how]" (a string must be part of it, a RegExp must match), and `where` names other fields
// (section, file, line, basis, rule, conditional, background) with the value each must have, or a RegExp to match.
const said = i => `${i.src ?? ''} ${i.rel} ${i.dst ?? ''} (${i.detail ?? ''}) [${i.how ?? ''}]`;
function facts(items) {
  const pick = (rel, text = '', where = {}) => items.filter(i => i.rel === rel
    && (text instanceof RegExp ? text.test(said(i)) : said(i).includes(text))
    && Object.entries(where).every(([k, v]) => v instanceof RegExp ? v.test(String(i[k] ?? '')) : (i[k] ?? false) === v));
  return { items, pick, has: (...a) => pick(...a).length > 0, show: () => '\n' + items.map(i => `[${i.section}] ${said(i)} ${i.file}:${i.line}`).join('\n') };
}
// `contexus brief <name> --json`: `does` is what it does (for a table, a setting or a message: what is one step from it),
// `users` what depends on it, and has/pick/show look in both.
function briefIn(dir, ...q) {
  const r = run(dir, 'brief', ...q, '--json', '--budget', '100000');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const j = JSON.parse(r.stdout);
  const does = facts((j.does ?? j.one_step_from_it).items), users = facts(j.depends_on_it.items);
  return { about: j.about, json: j, does, users, ...facts([...does.items, ...users.items]) };
}
// One retrieval tool asked directly, for a fact brief leaves to it (a hook on a table, a call into a package, a caller further up).
function ask(dir, tool, entity, ...more) {
  const r = run(dir, 'retrieve', tool, `entity=${entity}`, 'format=json', 'budget=100000', ...more);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return facts(JSON.parse(r.stdout).items);
}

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
  // The store is put together from the readers' own files (here one: the JavaScript reader's), and says which reader each row came from.
  assert.match(r.stdout, /\n5\n?$/);
  assert.ok(existsSync(ctx('parts', 'js.db.gz')), "the reader's own file is kept, packed");
  assert.match(run(shop, 'sql', "select value from meta where key = 'pipeline_version'").stdout, /js@\d[^\s+]*\+[0-9a-f]{16}/);
  assert.match(run(shop, 'sql', 'select distinct engine from entities').stdout, /\njs\n?$/);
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
    'POST /items': ['sveltekit form action', 'actions.default'],       // (app) adds nothing to the path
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

test('brief: what a name does and what depends on it, as facts with where each was read', () => {
  // The page's call goes through const { del } = useApi() and an address builder the reader cannot follow.
  let r = run(shop, 'callers', 'DELETE /api/reviews/{}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ReviewDeleteButton/);
  // For a person to read: the kind and the name first, then the two parts with the tool each is from; a fact line has
  // its file and line, the line of code it was read from after |, and an id `evidence` takes.
  r = run(shop, 'brief', 'DELETE /api/reviews/{}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^http_route DELETE \/api\/reviews\/\{\}\n/);
  assert.match(r.stdout, /\nWHAT IT DOES  \(contexus retrieve slice entity=e:[0-9a-f]+\)\n/);
  assert.match(r.stdout, /\nWHAT DEPENDS ON IT  \(contexus retrieve impact entity=e:[0-9a-f]+\)\n/);
  assert.match(r.stdout, /\n  deleteReview  apps\/reviews\/lib\/reviews\.ts  .*\n    :9 writes_table ReviewVote \(deleteMany\)  \[via Prisma\]  \| await prisma\.reviewVote\.deleteMany\(\{ where: \{ reviewId \} \}\);  f:[0-9a-f]{16}\n/);
  assert.match(r.stdout, /\n  ReviewDeleteButton calls_http DELETE \/api\/reviews\/\{\} \(.*\)  apps\/reviews\/app\/reviews\/\[reviewId\]\/ReviewDeleteButton\.tsx:5  \[.*inferred by joining by the end of its address: fetch\]  \| .*del\(`\/reviews\/\$\{reviewId\}`\).*  f:[0-9a-f]{16}\n/);
  const b = briefIn(shop, 'DELETE /api/reviews/{}');
  assert.deepEqual(b.about, { name: 'DELETE /api/reviews/{}', kind: 'http_route', handle: b.about.handle });
  // Matched only by the end of its address: the fact says so, as inferred and by which rule. The page that shows the button is a way in.
  assert.ok(b.users.has('calls_http', 'ReviewDeleteButton calls_http DELETE /api/reviews/{} (DELETE {}/reviews/{}; joined by the end of its address', { section: 'direct users', basis: 'inferred', rule: 'joining by the end of its address', file: 'apps/reviews/app/reviews/[reviewId]/ReviewDeleteButton.tsx', line: 5 }), b.show());
  assert.ok(b.users.has('serves_http', 'ReviewPage serves_http GET /reviews/{} (GET /reviews/[reviewId])', { section: 'entry points' }), b.show());
  // The check it calls, and the refusal on its result.
  assert.ok(b.does.has('calls', 'DELETE calls canDeleteReview', { section: 'steps', line: 4 }), b.show());
  assert.ok(b.does.has('refuses', 'DELETE refuses 403 (when !(await canDeleteReview(params.reviewId))', { line: 4 }), b.show());
  // Each change to a table at the line of this work that makes it. The update runs only when KEEP_DELETED is set: marked as under a condition.
  assert.ok(b.does.has('writes_table', 'deleteReview writes_table ReviewVote (deleteMany)', { file: 'apps/reviews/lib/reviews.ts', line: 9, conditional: false }), b.show());
  assert.ok(b.does.has('writes_table', 'deleteReview writes_table review (update)', { file: 'apps/reviews/lib/reviews.ts', line: 10, conditional: true }), b.show());
  assert.ok(b.does.has('writes_table', 'deleteReview writes_table review (delete)', { file: 'apps/reviews/lib/reviews.ts', line: 11, conditional: false }), b.show());
  assert.ok(b.does.has('reads_config', 'deleteReview reads_config KEEP_DELETED', { line: 10 }), b.show());
  // A function: who calls it, and the route that reaches it.
  const f = briefIn(shop, 'deleteReview');
  assert.ok(f.users.has('calls', 'closeShop calls deleteReview', { section: 'direct users' }) && f.users.has('calls', 'DELETE calls deleteReview', { section: 'direct users' }), f.show());
  assert.ok(f.users.has('serves_http', 'DELETE serves_http DELETE /api/reviews/{} (DELETE /api/reviews/[reviewId]', { section: 'entry points' }), f.show());
  // A setting does nothing itself: what is one step from it is given in the place of what it does.
  // (The old brief answered a setting with status 1; the retrieval-backed one answers it.)
  r = run(shop, 'brief', 'KEEP_DELETED');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^config_key KEEP_DELETED\n/);
  assert.match(r.stdout, /\nONE STEP FROM IT  \(contexus retrieve neighbours entity=e:[0-9a-f]+\)\n/);
  const k = briefIn(shop, 'KEEP_DELETED');
  assert.ok(k.json.one_step_from_it && k.does.has('reads_config', 'deleteReview reads_config KEEP_DELETED', { section: 'in: reads_config' }), k.show());
  assert.ok(k.users.has('serves_http', 'DELETE /api/reviews/{}', { section: 'entry points' }), k.show());
  // A page: the setting read on the way, and what people can send from it.
  const page = briefIn(shop, 'GET /reviews/{}');
  assert.ok(page.does.has('serves_http', 'ReviewPage serves_http GET /reviews/{}', { section: 'handlers', how: 'next page' }), page.show());
  assert.ok(page.does.has('reads_config', 'getApiUrl reads_config NEXT_PUBLIC_API_URL'), page.show());
  assert.ok(page.does.has('calls_http', 'ReviewDeleteButton calls_http DELETE /api/reviews/{} (DELETE {}/reviews/{}; joined by the end of its address'), page.show());
  // A name nothing has: said, with status 1.
  r = run(shop, 'brief', 'nothingNamedLikeThis');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Nothing in the store is named or described like "nothingNamedLikeThis"/);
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
  assert.match(r.stdout, /GET \{\}\/payments\/\{\}/);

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

  // Whatever .NET reader this machine has installed is left out: the line asserted below is the one said without it.
  const r = withReader(shop, 'none', 'link', '../payments', '../billing', '--no-ask');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(!existsSync(join(payments, '.ctx')), 'nothing is written into the other folder');
  const text = readFileSync(ctx('neighbours.md'), 'utf8');
  // The base address is a setting (PAYMENTS_URL), so the start of the call is only known when it runs.
  assert.match(text, /GET \{\}\/payments\/\{\}.*OrderService\.find.*app\.get\('\/payments\/:id'\)/s);
  assert.match(text, /holds \.NET code, and the \.NET reader was not found on this machine/);

  const ext = run(shop, 'link', '--external', 'api.stripe.com', '--no-ask');
  assert.equal(ext.status, 0, ext.stderr);
  assert.match(readFileSync(ctx('services.txt'), 'utf8'), /api\.stripe\.com/);
});

// A repository with C# and TypeScript in it: a C# service that calls a TypeScript one, and the other way round.
function mixedRepo(name) {
  const dir = join(work, name);
  mkdirSync(join(dir, 'services', 'desk'), { recursive: true });
  mkdirSync(join(dir, 'services', 'api', 'src'), { recursive: true });
  mkdirSync(join(dir, 'web', 'src'), { recursive: true });
  writeFileSync(join(dir, 'services', 'desk', 'Desk.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n</Project>\n');
  writeFileSync(join(dir, 'services', 'desk', 'Program.cs'), `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddHttpClient<ProjectsClient>(c => c.BaseAddress = new Uri("http://api.internal"));
var app = builder.Build();
app.MapGet("/api/reports/{id}", (string id) => Results.Ok(new { id }));
app.MapDelete("/api/desk/projects/{id}", async (string id, ProjectsClient projects) => { await projects.RemoveAsync(id); return Results.NoContent(); });
app.Run();

public class ProjectsClient(HttpClient http)
{
    public Task RemoveAsync(string id) => http.DeleteAsync($"/projects/{id}");
}
`);
  writeFileSync(join(dir, 'services', 'api', 'package.json'), '{ "name": "api", "dependencies": { "express": "4.19.2" } }\n');
  writeFileSync(join(dir, 'services', 'api', 'src', 'app.ts'), `import express from 'express';
const app = express();
app.delete('/projects/:id', async (req, res) => { res.sendStatus(204); });
app.listen(3000);
`);
  writeFileSync(join(dir, 'web', 'package.json'), '{ "name": "web" }\n');
  writeFileSync(join(dir, 'web', 'src', 'client.ts'), 'export async function report(id: string) {\n  return fetch(`http://desk.internal/api/reports/${id}`);\n}\n');
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '.'); git('add', '-A'); git('commit', '-qm', 'first');
  return dir;
}
// The .NET reader, when it was built here (dotnet build src/Ctx -c Release): the tests that need it are skipped without it.
const dotnetReader = [join(here, '..', '..', 'src', 'Ctx', 'bin', 'Release', 'net10.0', 'Ctx.dll'), join(here, '..', '..', 'src', 'Ctx', 'bin', 'Release', 'net8.0', 'Ctx.dll')].find(existsSync);
const withReader = (cwd, reader, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: reader } });

test('a .NET reader of another version is not run: the C# code is said to be unread, with both versions and the fix', { skip: process.platform === 'win32' ? 'the stand-in reader is a script' : false }, () => {
  const dir = mixedRepo('mixed-other-version');
  // A stand-in for the reader that answers `fingerprint --json` as an older version would.
  const fake = join(work, 'older-reader');
  writeFileSync(fake, '#!/bin/sh\necho \'{"version":"0.9.0","fingerprint":"0000000000000000"}\'\n');
  chmodSync(fake, 0o755);
  const r = withReader(dir, fake, 'index', '.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Not read: the C# and Visual Basic code here, because the \.NET reader on this machine is version 0\.9\.0 and this is version \d[^ ]*, and the two are not run together: bring both to the same version/);
  assert.match(withReader(dir, fake, 'sql', "select value from meta where key = 'engine'").stdout, /\njs\n?$/);
});

test('C# code with no .NET reader on the machine is said to be unread, and the rest is read', () => {
  const dir = mixedRepo('mixed-no-reader');
  const r = withReader(dir, 'none', 'index', '.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Not read: the C# and Visual Basic code here, because the \.NET reader was not found on this machine/);
  assert.match(r.stdout, /What is in \.ctx\/ is the rest of the repository only/);
  const meta = k => withReader(dir, 'none', 'sql', `select value from meta where key = '${k}'`).stdout;
  assert.match(meta('engine'), /\njs\n?$/);
  assert.match(meta('not_read'), /"engine":"dotnet"/);
  assert.deepEqual(readdirSync(join(dir, '.ctx', 'parts')), ['js.db.gz']);
  // Said again by every index until the code is read: never "up to date" with code left unread. Nothing is read
  // again for it while the reader is still not here (freshness.test.js).
  const again = withReader(dir, 'none', 'index', '.').stdout;
  assert.doesNotMatch(again, /up to date/);
  assert.match(again, /Not read: the C# and Visual Basic code here, because the \.NET reader was not found on this machine/);
  const j = JSON.parse(withReader(dir, 'none', 'index', '.', '--json').stdout);
  assert.equal(j.not_read[0].engine, 'dotnet');
});

test('a repository with C# and TypeScript is read by both readers into one store, and neither overwrites the other', { skip: dotnetReader ? false : 'the .NET reader is not built' }, () => {
  const dir = mixedRepo('mixed');
  const r = withReader(dir, dotnetReader, 'index', '.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\.NET: +1 project read/);
  assert.match(r.stdout, /JS\/TS: +2 packages/);
  const sql = q => withReader(dir, dotnetReader, 'sql', q).stdout;
  assert.match(sql("select value from meta where key = 'engine'"), /\ndotnet\+js\n?$/);
  assert.match(sql("select value from meta where key = 'pipeline_version'"), /dotnet@\S+\+[0-9a-f]{16}, js@\S+\+[0-9a-f]{16}/);
  assert.deepEqual(readdirSync(join(dir, '.ctx', 'parts')).sort(), ['dotnet.db.gz', 'js.db.gz']);
  // Each reader's facts are there under its own name; a route one serves and the other calls is one thing that says both, with each reader's own row kept.
  const engines = sql('select engine, count(*) from entities group by engine order by engine');
  assert.match(engines, /dotnet\s+\d+/); assert.match(engines, /\njs\s+\d+/); assert.match(engines, /dotnet,js\s+2/);
  assert.match(sql("select engine from entity_parts where id = 'http:route:DELETE /projects/{}' order by engine"), /dotnet\s+js/);
  // The call from C# to the TypeScript service, and from TypeScript to the C# one, are connections inside the repository.
  const conn = readFileSync(join(dir, '.ctx', 'connections.md'), 'utf8');
  assert.match(conn, /### Desk → api\n\n- `DELETE http:\/\/api\.internal\/projects\/\{\}` from `ProjectsClient\.RemoveAsync` \(`services\/desk\/Program\.cs:10`\) → handled by `app\.delete\('\/projects\/:id'\)` \(`services\/api\/src\/app\.ts:3`\)/);
  assert.match(conn, /### web → Desk\n\n- `GET http:\/\/desk\.internal\/api\/reports\/\{\}` from `report` \(`web\/src\/client\.ts:2`\)/);
  assert.match(r.stdout, /Inside: +2 connections/);
  const impact = withReader(dir, dotnetReader, 'retrieve', 'impact', 'DELETE /projects/{}');
  assert.match(impact.stdout, /by the dotnet\+js reader/);
  assert.match(impact.stdout, /app\.delete\('\/projects\/:id'\) serves_http/);
  assert.match(impact.stdout, /ProjectsClient\.RemoveAsync calls_http DELETE \/projects\/\{\}/);

  // A change to TypeScript alone: only the JavaScript reader reads again, and the .NET facts are as they were.
  const dotnetPart = () => readFileSync(join(dir, '.ctx', 'parts', 'dotnet.db.gz'));
  const before = dotnetPart(), beforeTime = statSync(join(dir, '.ctx', 'parts', 'dotnet.db.gz')).mtimeMs;
  appendFileSync(join(dir, 'web', 'src', 'client.ts'), 'export const more = () => fetch("http://desk.internal/api/reports/all");\n');
  const again = withReader(dir, dotnetReader, 'index', '.');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stdout, /Reading the \.NET code/);
  assert.deepEqual(dotnetPart(), before);
  assert.equal(statSync(join(dir, '.ctx', 'parts', 'dotnet.db.gz')).mtimeMs, beforeTime);
  assert.match(sql("select count(*) from entities where engine like '%dotnet%' and name = 'ProjectsClient'"), /\n1\n?$/);
  assert.match(sql("select name from entities where name = 'more'"), /more/);
  // And a change to C# alone reads only the .NET code again.
  const jsBefore = statSync(join(dir, '.ctx', 'parts', 'js.db.gz')).mtimeMs;
  appendFileSync(join(dir, 'services', 'desk', 'Program.cs'), 'public class Added { }\n');
  const third = withReader(dir, dotnetReader, 'index', '.');
  assert.match(third.stdout, /Reading the \.NET code/);
  assert.equal(statSync(join(dir, '.ctx', 'parts', 'js.db.gz')).mtimeMs, jsBefore);
  assert.match(sql("select name from entities where name = 'Added'"), /Added/);
  assert.match(sql("select name from entities where name = 'more'"), /more/);
  assert.match(withReader(dir, dotnetReader, 'index', '.').stdout, /^Nothing changed since the last read/);
  // The parts stay packed: one unpacked to put the store together is removed again.
  assert.deepEqual(readdirSync(join(dir, '.ctx', 'parts')).sort(), ['dotnet.db.gz', 'js.db.gz']);

  // The .NET reader is gone from the machine: what it found is kept and said to be from an earlier read, never dropped.
  appendFileSync(join(dir, 'web', 'src', 'client.ts'), 'export const third = 1;\n');
  const without = withReader(dir, 'none', 'index', '.');
  assert.equal(without.status, 0, without.stdout + without.stderr);
  assert.match(without.stdout, /Not read: the C# and Visual Basic code here, because .*what it found at its last read is kept and may be out of date/);
  assert.match(sql("select value from meta where key = 'engine'"), /\ndotnet\+js\n?$/);
  assert.match(sql("select name from entities where name = 'ProjectsClient'"), /ProjectsClient/);
  assert.match(sql("select name from entities where name = 'third'"), /third/);
});

test('a store the .NET reader wrote is left as it is when that reader is not on the machine', { skip: dotnetReader ? false : 'the .NET reader is not built' }, () => {
  const dir = mixedRepo('dotnet-only');
  rmSync(join(dir, 'services', 'api'), { recursive: true }); rmSync(join(dir, 'web'), { recursive: true });
  assert.equal(withReader(dir, dotnetReader, 'index', '.').status, 0);
  rmSync(join(dir, '.ctx', 'parts'), { recursive: true });   // as a store from before the readers kept their own files
  const before = readFileSync(join(dir, '.ctx', 'store.db'));
  const r = withReader(dir, 'none', 'index', '.', '--force');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /holds what the \.NET reader found, and it cannot be read again here .* It was left as it is\./);
  assert.deepEqual(readFileSync(join(dir, '.ctx', 'store.db')), before);
  // A question is still answered from it.
  const f = withReader(dir, 'none', 'find', 'ProjectsClient');
  assert.equal(f.status, 0, f.stderr);
  assert.match(f.stdout, /ProjectsClient/);
});

test('indexing twice gives the same boundary', () => {
  const first = readFileSync(ctx('boundary.json'), 'utf8');
  const r = run(shop, 'index', '.', '--force');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(ctx('boundary.json'), 'utf8'), first);
  // Nothing changed since: the next index says so and reads nothing.
  const again = run(shop, 'index', '.');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^Nothing changed since the last read/);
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
  // brief answers from the last read: it says the code changed since, names the file, and leaves out (or, when asked
  // for, marks) the facts read from it instead of giving them as the code as it is.
  let r = run(dir, 'brief', 'deleteReview');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^function deleteReview\nrevision: .*THE CODE CHANGED SINCE THE READ\n/);
  assert.match(r.stdout, /1 files changed after the read: lib\/reviews\.ts\. .*run `contexus index`/);
  assert.match(r.stdout, /\n4 facts were left out because their files changed after the read \(lib\/reviews\.ts\)/);
  const j = JSON.parse(run(dir, 'brief', 'deleteReview', '--json').stdout);
  assert.equal(j.does.revision.state, 'stale');
  assert.deepEqual(j.does.revision.changed_since_read, ['lib/reviews.ts']);
  assert.deepEqual(j.does.stale_left_out, { facts: 4, files: ['lib/reviews.ts'] });
  assert.ok(!j.does.items.some(i => i.rel === 'writes_table'), 'facts read from the changed file are not given as current');
  // What does not come from the changed file is still given: the route that calls it.
  assert.ok(facts(j.depends_on_it.items).has('calls', 'DELETE calls deleteReview', { file: 'app/api/reviews/[reviewId]/route.ts' }));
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

test('the first index after an upgrade that keeps the store layout reads again and says which version wrote the context', () => {
  const dir = project('upgraded');
  assert.match(run(dir, 'index', '.').stdout, /^Nothing changed since the last read/);
  setMeta(dir, 'pipeline_version', 'js@1.0.0-preview.3+0000000000000000');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Reading again: the context here was written by js@1\.0\.0-preview\.3\+0000000000000000, and this is js@/m);
  assert.match(run(dir, 'index', '.').stdout, /^Nothing changed since the last read/);
});

test('a long read goes on in the background, and the next question has what changed', async () => {
  const dir = project('fresh-background');
  setMeta(dir, 'read_seconds', '60.0');
  appendFileSync(join(dir, 'lib', 'reviews.ts'), added);
  const store = join(dir, '.ctx', 'store.db');
  const before = statSync(store).mtimeMs;
  const ask = (...a) => spawnSync(process.execPath, [bin, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  let r = ask('find', 'archiveReview');
  assert.match(r.stderr, /^Note: .*The code is being read again in the background \(the last read took 60 s\): ask again after that\./s);
  assert.doesNotMatch(r.stdout, /archiveReview \(/);
  // Nothing waited for it: the read ends on its own, and writes the store in one step.
  for (let i = 0; i < 150 && (statSync(store).mtimeMs === before || existsSync(join(dir, '.ctx', 'reading.lock'))); i++) await new Promise(done => setTimeout(done, 200));
  r = ask('find', 'archiveReview');
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /archiveReview \(lib\/reviews\.ts:\d+\)/);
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
  // Held by a process that is running (this one): a lock that names a process that has ended is taken over.
  writeFileSync(join(dir, '.ctx', 'reading.lock'), String(process.pid));
  appendFileSync(join(dir, 'lib', 'reviews.ts'), added);
  let r = run(dir, 'find', 'archiveReview');
  assert.match(r.stderr, /^Note: lib\/reviews\.ts/);
  rmSync(join(dir, '.ctx', 'reading.lock'));
  // Questions asked while the store is being written always get a whole store, old or new.
  const { spawn } = await import('node:child_process');
  const indexing = spawn(process.execPath, [bin, 'index', '.'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  indexing.stderr.on('data', d => { said += d; });
  const done = new Promise(res => indexing.on('close', res));
  let asked = 0, finished = false;
  done.then(() => { finished = true; });
  while (!finished || asked < 3) {
    r = run(dir, 'sql', 'select count(*) from entities');
    assert.equal(r.status, 0, r.stderr);
    asked++;
    await new Promise(res => setTimeout(res, 20));
  }
  assert.equal(await done, 0, said);
  assert.ok(!existsSync(join(dir, '.ctx', 'reading.lock')), 'the lock is given back');
  assert.ok(!readdirSync(join(dir, '.ctx')).some(f => f.startsWith('store.db.tmp')), 'no half-written store left behind');
});

test('index waits for a read that is going on, and takes over a lock whose command is gone', async () => {
  const dir = project('index-lock');
  const { spawn } = await import('node:child_process');
  const lock = join(dir, '.ctx', 'reading.lock');
  // Left over by a command that was stopped: no waiting.
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(lock, String(gone));
  let r = run(dir, 'index', '.', '--force');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /waiting/);
  assert.ok(!existsSync(lock));
  // Held by a command that runs (this one): waited for, then read.
  writeFileSync(lock, String(process.pid));
  const indexing = spawn(process.execPath, [bin, 'index', '.', '--force'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '', ended = false;
  indexing.stderr.on('data', d => { said += d; });
  const done = new Promise(res => indexing.on('close', c => { ended = true; res(c); }));
  for (let i = 0; i < 300 && !/waiting/.test(said) && !ended; i++) await new Promise(res => setTimeout(res, 100));
  assert.match(said, /being read by another command; waiting/);
  assert.ok(!ended, 'index did not read while the lock was held');
  rmSync(lock);
  assert.equal(await done, 0, said);
  assert.ok(!existsSync(lock));
});

test('a file left half way through a merge is read, and listed in the gaps', () => {
  const dir = project('conflict');
  appendFileSync(join(dir, 'lib', 'url.ts'), '\n<<<<<<< HEAD\nexport const mine = 1;\n=======\nexport const theirs = 2;\n>>>>>>> other\n');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(readFileSync(join(dir, '.ctx', 'gaps.md'), 'utf8'), /merge conflict markers/);
  assert.match(run(dir, 'find', 'getApiUrl').stdout, /getApiUrl \(lib\/url\.ts:\d+\)/);
});

// A second workspace: one small app for each kind of API brief has to read.
let apisDir = null;
function apis() {
  if (apisDir) return apisDir;
  apisDir = join(work, 'apis');
  cpSync(join(here, 'fixtures', 'apis'), apisDir, { recursive: true });
  const r = run(apisDir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return apisDir;
}
const briefOf = (...q) => briefIn(apis(), ...q);
const askApis = (tool, entity, ...more) => ask(apis(), tool, entity, ...more);
// The middleware a route names, as the handler's fact gives them, in the order they run.
const middlewareOf = b => (b.does.pick('serves_http')[0]?.detail ?? '').match(/(?:^|; )middleware (.*?)(?:; |$)/)?.[1] ?? '';
// A step the framework runs before the handler: a call the handler does not make itself, said with the rule that gives it.
const runsFirst = (b, name, rule, where = {}) => b.does.has('calls', ` calls ${name} (`, { section: 'steps', basis: 'inferred', rule, how: /the framework runs it before the handler/, ...where });
// Middleware the route only names, found by that name: said as such, and followed.
const byName = 'runs before the handler, found by the name the route gives';
const namedFirst = (b, kind, name, where = {}) => b.does.has(kind, ` ${kind} ${name} (`, { section: byName, basis: 'inferred', rule: 'its name', ...where });

test('Koa: routes with no leading slash, mounted under a prefix, with their own handler and middleware', () => {
  const b = briefOf('POST /api/documents.delete');
  assert.ok(b.does.has('serves_http', "router.post('documents.delete') serves_http POST /api/documents.delete (takes code, id;", { section: 'handlers', file: 'apps/koa/src/api/documents.ts', line: 8, how: 'koa' }), b.show());
  // Its middleware run before it, by the framework's rule; what auth refuses is on the way.
  assert.equal(middlewareOf(b), 'auth(), transaction()');
  assert.ok(runsFirst(b, 'auth', 'express.route-middleware') && runsFirst(b, 'transaction', 'express.route-middleware'), b.show());
  assert.ok(b.does.has('refuses', 'auth refuses 401 (when !ctx.state.user', { file: 'apps/koa/src/middlewares/auth.ts' }), b.show());
  assert.ok(b.does.has('refuses', 'refuses ValidationError (when code !== ctx.state.user.deleteCode; ValidationError; "The confirmation code was incorrect")', { line: 11 }), b.show());
  // The handler is the route's own function, not the whole file: the other route's work is not in it.
  assert.ok(b.does.has('calls', "router.post('documents.delete') calls removeDocument") && !b.does.items.some(i => /listDocuments/.test(said(i))), b.show());
  // config.get('a:b') from the repository's config module is a setting.
  assert.ok(b.does.has('reads_config', 'removeDocument reads_config documents:keepDeleted', { file: 'apps/koa/src/api/documents.ts', line: 21 }), b.show());
  // A base store's `/${this.apiEndpoint}.delete`, read for each store that extends it: pluralize(lowerFirst(Document.modelName)).
  assert.ok(b.users.has('calls_http', 'Store.delete calls_http POST /api/documents.delete (sends id; for DocumentsStore;', { section: 'direct users', file: 'apps/koa/app/stores/base/Store.ts', line: 19 }), b.show());
  const store = briefOf('Store.delete');
  assert.ok(store.users.has('calls', 'DocumentsStore.remove calls Store.delete', { section: 'direct users', file: 'apps/koa/app/stores/DocumentsStore.ts' }), store.show());
  // A store whose actions leave delete out sends nothing from there, and a guess nothing here answers is not kept.
  assert.ok(!/revisions/.test(JSON.stringify(store.json)), store.show());
});

test('Express: apps made by a wrapper of the repository, mounted lazily under a path kept in another module', () => {
  const del = briefOf('DELETE /blog/api/admin/posts/{}');
  // The handler is an object a pipeline runs: its text is given as written, and said as not followed.
  assert.ok(del.does.has('serves_http', 'serves_http DELETE /blog/api/admin/posts/{} (DELETE /blog/api/admin/posts/:id; handler text http(api.posts.destroy); middleware authAdmin', { section: 'handlers', file: 'apps/lazy/src/web/api/admin/routes.js', line: 8 }), del.show());
  assert.ok(del.json.does.notes.some(n => /The handler of DELETE \/blog\/api\/admin\/posts\/\{\} is written as http\(api\.posts\.destroy\), which the reader could not follow: what it does is not here/.test(n)), JSON.stringify(del.json.does.notes));
  // It is not filled with what the file that maps the routes calls.
  assert.ok(!del.does.items.some(i => /saveUpload|Router/.test(said(i))), del.show());
  assert.ok(!del.does.has('reads_table') && !del.does.has('writes_table'), del.show());
  assert.ok(namedFirst(del, 'function', 'authAdmin', { file: 'apps/lazy/src/endpoints/framework.js' }) && del.does.has('refuses', 'authAdmin refuses 401 (when not (req.user)'), del.show());
  // The client's wrapper sets area: 'admin' over the default its helper reads with const { area = 'content' } = options.
  assert.ok(del.users.has('calls_http', 'deletePost calls_http DELETE /blog/api/admin/posts/{} (DELETE {}/blog/api/admin/posts/{}; through delAdmin)', { section: 'direct users', file: 'apps/lazy/src/client/api.js' }), del.show());
  const up = briefOf('POST /blog/api/admin/uploads');
  assert.ok(up.does.has('serves_http', 'saveUpload serves_http POST /blog/api/admin/uploads', { line: 9 }), up.show());
  // buffer.toString('utf8') is not a table.
  assert.ok(!up.items.some(i => /utf8/.test(said(i))), up.show());
});

test('NestJS: guards on the controller and middleware a module applies, with what they refuse', () => {
  const del = briefOf('DELETE /api/notes/{}');
  // What runs before the handler, in order: the module's middleware, the application's guard, the controller's, the method's.
  assert.equal(middlewareOf(del), 'AuthMiddleware, ApiKeyGuard, TokenGuard, AdminGuard, AuditInterceptor');
  assert.ok(namedFirst(del, 'class', 'AuthMiddleware', { file: 'apps/nest/src/auth.middleware.ts' }), del.show());
  // Each guard is a step by its rule, cited where it is put on; what it refuses is cited in its own file.
  assert.ok(runsFirst(del, 'TokenGuard.canActivate', 'nest.guard', { file: 'apps/nest/src/notes.controller.ts' }), del.show());
  // @RequireAdmin() is the repository's own decorator: applyDecorators(UseGuards(AdminGuard)).
  assert.ok(runsFirst(del, 'AdminGuard.canActivate', 'nest.guard', { file: 'apps/nest/src/require-admin.decorator.ts' }), del.show());
  assert.ok(del.does.has('refuses', "NotesController.removeNote refuses NOTE_LOCKED (when id === 'locked')", { line: 29 }), del.show());
  assert.ok(del.does.has('refuses', 'AdminGuard.canActivate refuses ForbiddenException (when context.switchToHttp().getRequest().user?.role !== \'admin\'; ForbiddenException; "admins only")', { file: 'apps/nest/src/admin.guard.ts' }), del.show());
  assert.ok(del.does.has('refuses', 'TokenGuard.canActivate refuses TOKEN_MISSING', { file: 'apps/nest/src/token.guard.ts' }) && del.does.has('refuses', 'TokenGuard.canActivate refuses TOKEN_REVOKED'), del.show());
  assert.equal(del.does.pick('refuses').length, 4, del.show());
  // An event it emits, and the listener @OnEvent names: its work is not waited for.
  assert.ok(del.does.has('publishes', 'NotesController.removeNote publishes note.removed (sends id)', { line: 30 }), del.show());
  assert.ok(del.does.has('handles_event', 'NoteAuditListener.record handles_event note.removed', { file: 'apps/nest/src/note-audit.listener.ts', line: 6, background: true }), del.show());
  // A Nest config key, with the environment variable registerAs reads it from on the key's own line.
  assert.ok(del.does.has('reads_config', 'TokenGuard.canActivate reads_config auth.secret', { file: 'apps/nest/src/token.guard.ts', line: 12 }), del.show());
  assert.ok(briefOf('auth.secret').users.has('config_key', 'config_key auth.secret (env AUTH_JWT_SECRET)', { section: 'changed' }));
  // The module applies its middleware to DELETE notes/:id only, and the method its own guard.
  const get = briefOf('GET /api/notes/{}');
  assert.equal(middlewareOf(get), 'ApiKeyGuard, TokenGuard, AuditInterceptor');
  assert.ok(runsFirst(get, 'TokenGuard.canActivate', 'nest.guard') && !get.does.has('calls', 'AdminGuard') && !get.items.some(i => /AuthMiddleware/.test(said(i))), get.show());
  // The global ValidationPipe checks the body against its class's rules (not @IsOptional), cited where the class is.
  const add = briefOf('POST /api/notes');
  assert.ok(add.does.has('serves_http', 'validates body by CreateNoteDto (title: IsNotEmpty(), MaxLength(200)) apps/nest/src/create-note.dto.ts:3', { section: 'handlers' }), add.show());
  // A mail client a constructor makes, sent in a helper other mails use too: the calls down to it, and the call into the package.
  assert.ok(add.does.has('calls', 'NotesController.addNote calls MailService.noteAdded') && add.does.has('calls', 'MailService.noteAdded calls MailService.send'), add.show());
  assert.ok(askApis('neighbours', 'MailService.send', 'direction=out').has('calls', 'MailService.send calls transporter.sendMail', { file: 'apps/nest/src/mail.service.ts', line: 23 }));
  // A job it queues on a queue @InjectQueue names, and the @Processor method that runs it.
  assert.ok(add.does.has('enqueues', 'MailService.welcomeLater enqueues mail: welcome (sends to)', { file: 'apps/nest/src/mail.service.ts', line: 27 }), add.show());
  assert.ok(add.does.has('runs_job', 'MailProcessor.welcome runs_job mail: welcome', { file: 'apps/nest/src/mail.processor.ts', background: true }), add.show());
  // Middleware with a plain name, on 'stickers/*path', which covers stickers/:id. One answers a request it cannot read:
  // its refusal is on the way. The other answers only a preflight, and refuses nothing.
  const tag = briefOf('DELETE /api/stickers/{}');
  assert.equal(middlewareOf(tag), 'RequestContextMiddleware, PreflightMiddleware, ApiKeyGuard, AuditInterceptor');
  assert.ok(namedFirst(tag, 'class', 'RequestContextMiddleware') && namedFirst(tag, 'class', 'PreflightMiddleware'), tag.show());
  assert.ok(tag.does.has('refuses', 'RequestContextMiddleware.hydrate refuses Error (when !req.headers[\'x-caller\']; Error; "no caller")', { file: 'apps/nest/src/request-context.middleware.ts', line: 22 }), tag.show());
  assert.ok(!tag.does.has('refuses', 'PreflightMiddleware'), tag.show());
  // The application's own settings service: get('STICKER_ARCHIVE_BUCKET') is a setting, read where the handler asks for it.
  assert.ok(tag.does.has('reads_config', 'StickersController.remove reads_config STICKER_ARCHIVE_BUCKET', { file: 'apps/nest/src/stickers.controller.ts', line: 10 }), tag.show());
});

test('NestJS: a method no route reaches, run by a GraphQL mutation with its guard and by a @Cron job', () => {
  const b = briefOf('NotesService.purgeOld');
  // Each caller with the decorators that say how it is started: the mutation's name and its own guard, the schedule.
  assert.ok(b.users.has('calls', "NotesResolver.purge calls NotesService.purgeOld (NotesResolver.purge has decorators Mutation(() => Boolean, { name: 'purgeNotes' }), UseGuards(AdminGuard))", { section: 'direct users', file: 'apps/nest/src/notes.resolver.ts', line: 15 }), b.show());
  assert.ok(b.users.has('calls', "NotesService.nightly calls NotesService.purgeOld (self; NotesService.nightly has decorators Cron('0 3 * * *'))", { section: 'direct users', file: 'apps/nest/src/notes.service.ts', line: 15 }), b.show());
  // NOT SERVED: the mutation and the schedule as entry points of impact (they are decorators on the callers' lines
  // only), and the guard of the resolver's class, which runs before the method's own (TokenGuard, then AdminGuard): the
  // store holds UseGuards(TokenGuard) in entities.attrs.decorators of the class NotesResolver, and no guard step for a resolver.
  // The front end that sends that mutation: a gql`` document with an alias, and a generated JSON one behind a generated hook.
  const senders = askApis('neighbours', 'NotesResolver.purge');
  assert.ok(senders.has('sends_graphql', 'AdminPanel sends_graphql NotesResolver.purge (mutation purgeNotes;', { file: 'apps/notes-web/src/components/AdminPanel.tsx', line: 5 }), senders.show());
  assert.ok(senders.has('sends_graphql', 'usePurgeNotesMutation sends_graphql NotesResolver.purge (mutation purgeNotes; operation PurgeNotes)', { file: 'apps/notes-web/src/generated/graphql.ts' }), senders.show());
  assert.ok(askApis('impact', 'usePurgeNotesMutation').has('calls', 'PurgeButton calls usePurgeNotesMutation', { file: 'apps/notes-web/src/components/PurgeButton.tsx' }));
});

test("NestJS: AuthGuard('name') runs the Passport strategy of that name, also through a guard that extends it", () => {
  const refresh = briefOf('POST /api/sessions/refresh');
  assert.equal(middlewareOf(refresh), "ApiKeyGuard, AuthGuard('jwt-refresh'), AuditInterceptor");
  assert.ok(runsFirst(refresh, 'JwtRefreshStrategy.validate', 'nest.guard', { file: 'apps/nest/src/sessions.controller.ts', line: 16 }), refresh.show());
  assert.ok(refresh.does.has('reads_config', 'JwtRefreshStrategy.constructor reads_config auth.refreshSecret', { file: 'apps/nest/src/jwt.strategy.ts', line: 9 }), refresh.show());
  assert.ok(briefOf('auth.refreshSecret').users.has('config_key', 'config_key auth.refreshSecret (env AUTH_REFRESH_SECRET)', { section: 'changed' }));
  assert.ok(refresh.does.has('refuses', 'JwtRefreshStrategy.validate refuses UnauthorizedException (when !payload.sessionId', { file: 'apps/nest/src/jwt.strategy.ts', line: 13 }), refresh.show());
  // A guard and an interceptor set for the whole application (APP_GUARD, APP_INTERCEPTOR), cited where they are set, and a decorator a guard reads.
  assert.ok(runsFirst(refresh, 'ApiKeyGuard.canActivate', 'nest.global-guard', { file: 'apps/nest/src/app.module.ts' }) && runsFirst(refresh, 'AuditInterceptor.intercept', 'nest.global-interceptor', { file: 'apps/nest/src/app.module.ts' }), refresh.show());
  assert.ok(refresh.does.has('reads_config', 'ApiKeyGuard.canActivate reads_config API_KEY_REQUIRED', { file: 'apps/nest/src/api-key.guard.ts' }), refresh.show());
  assert.ok(refresh.does.has('serves_http', "marks RequirePermissions('session:refresh')", { file: 'apps/nest/src/sessions.controller.ts', line: 15 }), refresh.show());
  const out = briefOf('DELETE /api/sessions/current');
  assert.equal(middlewareOf(out), 'ApiKeyGuard, RefreshGuard, AuditInterceptor');
  assert.ok(runsFirst(out, 'JwtRefreshStrategy.validate', 'nest.guard', { line: 21 }) && out.does.has('reads_config', 'reads_config auth.refreshSecret'), out.show());
  // Steps a reader looks for: a token made, a password checked in a package.
  assert.ok(refresh.does.has('calls', 'SessionsController.refresh calls generateAuthTokens', { line: 18 }), refresh.show());
  assert.ok(askApis('neighbours', 'SessionsController.signOut', 'direction=out').has('calls', 'SessionsController.signOut calls bcryptjs.compare', { file: 'apps/nest/src/sessions.controller.ts', line: 23 }));
});

test('Express: middleware runs its code, passport.authenticate runs the strategy, and Joi or express-validator rules are given', () => {
  const create = briefOf('POST /v1/users');
  assert.equal(middlewareOf(create), "auth('manageUsers'), validate(userValidation.createUser)");
  assert.ok(create.does.has('calls', "createUser calls auth (from auth('manageUsers');", { rule: 'express.route-middleware', file: 'apps/expressauth/src/routes/user.route.js', line: 11 }), create.show());
  assert.ok(create.does.has('calls', 'createUser calls validate (from validate(userValidation.createUser);', { rule: 'express.route-middleware' }), create.show());
  // The rules validate() is given, with the part of the request they are for and where they are written.
  assert.ok(create.does.has('serves_http', /validates body by \S* ?userValidation\.createUser \(email: string, required, email; password: string, required, min\(8\); role: string, required, valid\('user', 'admin'\)\) apps\/expressauth\/src\/validations\/user\.validation\.js:4/, { section: 'handlers' }), create.show());
  // auth() calls passport.authenticate('jwt'): the strategy's verify function refuses, and its options read the secret.
  assert.ok(create.does.has('calls', 'auth calls jwtVerify', { how: 'passport', file: 'apps/expressauth/src/middlewares/auth.js' }), create.show());
  assert.ok(create.does.has('refuses', 'jwtVerify refuses Error (when payload.type !== \'access\'; Error; "Invalid token type")', { file: 'apps/expressauth/src/config/passport.js', line: 5 }), create.show());
  assert.ok(create.does.has('reads_config', 'jwtVerify reads_config JWT_SECRET') && create.does.has('reads_config', 'jwtVerify reads_config JWT_ROTATION'), create.show());
  const remove = briefOf('DELETE /v1/users/{}');
  assert.equal(middlewareOf(remove), "auth('manageUsers'), validate(userValidation.deleteUser)");
  assert.ok(remove.does.has('serves_http', /validates path by \S* ?userValidation\.deleteUser \(userId: string, required\) apps\/expressauth\/src\/validations\/user\.validation\.js:12/, { section: 'handlers' }), remove.show());
  // deleteUserById only hands the work on, and ensureNotAdmin is the module's own helper: three calls in, still the route's.
  assert.ok(remove.does.has('calls', 'deleteUser calls deleteUserById', { depth: 1 }) && remove.does.has('calls', 'deleteUserById calls removeUser', { depth: 2 }) && remove.does.has('calls', 'removeUser calls ensureNotAdmin', { depth: 3 }), remove.show());
  assert.ok(remove.does.has('refuses', 'ensureNotAdmin refuses 403 (when userId === \'admin\'; ApiError; "Admins cannot be deleted")', { file: 'apps/expressauth/src/services/user.service.js', line: 11 }), remove.show());
  // Server templates send it: a Pug form through method-override (?_method=DELETE), with the route that renders it as a
  // way in, and an EJS form with a hidden _method input.
  assert.ok(remove.users.has('calls_http', 'apps/expressauth/src/views/account.pug calls_http DELETE /v1/users/{}', { section: 'direct users', how: 'form', line: 5 }), remove.show());
  assert.ok(remove.users.has('calls_http', 'apps/expressauth/src/views/partials/signup.ejs calls_http DELETE /v1/users/{}', { section: 'direct users', how: 'form', line: 6 }), remove.show());
  assert.ok(remove.users.has('serves_http', 'account serves_http GET /v1/users/account', { section: 'entry points' }), remove.show());
  assert.ok(create.users.has('calls_http', 'apps/expressauth/src/views/partials/signup.ejs calls_http POST /v1/users', { section: 'direct users', how: 'form', line: 2 }), create.show());
  // What it does in packages on the way: a push to devices, and the cache it clears.
  const inRemove = askApis('neighbours', 'removeUser', 'direction=out');
  assert.ok(inRemove.has('calls', 'removeUser calls web-push.sendNotification', { line: 19 }) && inRemove.has('calls', 'removeUser calls invalidateUserCache', { line: 20 }), inRemove.show());
  assert.ok(run(apis(), 'callers', 'GET /v1/users/search').stdout.includes('apps/expressauth/src/views/account.pug'));
  const login = briefOf('POST /v1/users/login');
  assert.ok(login.does.has('calls', "login calls checkPassword (from passport.authenticate('local', { session: false });", { rule: 'express.route-middleware', file: 'apps/expressauth/src/routes/user.route.js', line: 14 }), login.show());
  assert.ok(login.does.has('serves_http', 'validates body by express-validator (email: isEmail, normalizeEmail; password: isLength) apps/expressauth/src/routes/user.route.js:14', { section: 'handlers' }), login.show());
  // The express-validator chains are rules, not middleware.
  assert.equal(middlewareOf(login), "passport.authenticate('local', { session: false })");
  assert.equal(login.does.pick('calls', '', { rule: 'express.route-middleware' }).length, 1, login.show());
  // A handler that stops before its work: a redirect returned under an if; one not returned goes on, and is not a stop.
  const account = briefOf('GET /v1/users/account');
  assert.ok(account.does.has('exits', "account exits account (res.redirect('/login'); when !req.user; what a redirect to /login)", { file: 'apps/expressauth/src/controllers/user.controller.js', line: 19 }), account.show());
  assert.ok(!account.items.some(i => said(i).includes('/account/edit')), account.show());
});

test('Express app-wide middleware, template forms and links, validation calls, named model hooks and Passport sign-in', () => {
  const join = briefOf('POST /join');
  // A form with no action posts to the page it is on; the route that shows the page is a way in.
  assert.ok(join.users.has('calls_http', 'apps/join/src/views/account/join.pug calls_http POST /join (POST /join (the page it is on))', { section: 'direct users', how: 'form', line: 4 }), join.show());
  assert.ok(join.users.has('serves_http', 'getJoin serves_http GET /join', { section: 'entry points' }), join.show());
  // app.use(limiter) and an inline function calling lusca.csrf() run before every route registered after them, each
  // with where it is put on the application; xssProtection only sets a header.
  assert.equal(middlewareOf(join), 'limiter (rateLimit), lusca.csrf() (not on every path)');
  assert.ok(join.does.has('serves_http', 'middleware at limiter (rateLimit) apps/join/src/app.js:10, lusca.csrf() (not on every path) apps/join/src/app.js:11', { section: 'handlers' }), join.show());
  assert.equal(middlewareOf(briefOf('GET /health')), '', 'a route registered before app.use(limiter) does not go through it');
  // A validation call is said with what its result does, as read: here a later test of the errors it records returns.
  assert.ok(join.does.has('guards', 'postJoin guards postJoin (validator.isEmail(req.body.email); stops 25)', { line: 21 }), join.show());
  assert.ok(join.does.has('guards', 'postJoin guards postJoin (validator.isLength(req.body.password, { min: 8 }); stops 25)', { line: 22 }), join.show());
  assert.ok(join.does.has('guards', 'postJoin guards postJoin (mailChecker.isValid(req.body.email); stops 30)', { line: 29 }), join.show());
  // A stop inside the try around the handler's body.
  assert.ok(join.does.has('exits', "postJoin exits postJoin (res.redirect('/join'); when !mailChecker.isValid(req.body.email); what a redirect to /join)", { line: 30 }), join.show());
  // module.exports = mongoose.model(...): the module is the model.
  assert.ok(join.does.has('writes_table', 'postJoin writes_table joiners (save)', { how: 'Mongoose', line: 37 }), join.show());
  // Its pre('save') hooks by their function names: brief leaves them to the table.
  const joiners = askApis('neighbours', 'joiners');
  for (const hook of ['hashPassword', 'updateGravatar'])
    assert.ok(joiners.has('watches_table', new RegExp(`Joiner\\.js watches_table joiners \\(events insert, update; hook; name ${hook}\\)`), { file: 'apps/join/src/models/Joiner.js' }), joiners.show());
  // Every function of this work that sends mail, and the call into the package they share.
  assert.ok(join.does.has('calls', 'postJoin calls sendLoginLink (when existing)', { conditional: true }) && join.does.has('calls', 'postJoin calls sendWelcome', { conditional: false }) && join.does.has('calls', 'sendLoginLink calls sendMail'), join.show());
  assert.ok(askApis('neighbours', 'sendMail', 'direction=out').has('calls', 'sendMail calls transporter.sendMail', { file: 'apps/join/src/config/mail.js', line: 5 }));
  // settings.mail.from, which the config module sets from process.env.MAIL_FROM.
  assert.ok(join.does.has('reads_config', 'sendWelcome reads_config MAIL_FROM', { line: 10 }), join.show());
  assert.ok(askApis('neighbours', 'postJoin', 'direction=out').has('calls', 'postJoin calls req.logIn', { file: 'apps/join/src/controllers/user.js', line: 39 }));
  // A link to /profile/unlink/github goes to GET /profile/unlink/{}; a stylesheet is not a link.
  const unlink = briefOf('GET /profile/unlink/{}');
  assert.deepEqual(unlink.users.pick('calls_http').map(i => [i.src, i.detail, i.how, i.line]), [['apps/join/src/views/account/profile.pug', 'GET /profile/unlink/github', 'link', 5]]);
  assert.ok(unlink.users.has('serves_http', 'getProfile serves_http GET /profile', { section: 'entry points' }), unlink.show());
  // invariant(req.user, '…') stops the work when the condition does not hold.
  assert.ok(unlink.does.has('guards', "getUnlink guards getUnlink (invariant(req.user, 'Sign in first.'); stops 51)", { line: 51 }), unlink.show());
  // this.mailer = getMailer() in the constructor: the client getMailer returns, and the setting it reads when the class is made.
  const notify = briefOf('POST /notify');
  assert.ok(notify.does.has('calls', "app.post('/notify') calls Notifier.send"), notify.show());
  assert.ok(askApis('neighbours', 'Notifier.send', 'direction=out').has('calls', 'Notifier.send calls mailer.sendMail', { line: 13 }));
  // The route's own brief does not go into the constructor (the old one did): the setting is in the constructor's slice.
  assert.ok(askApis('slice', 'Notifier.constructor').has('reads_config', 'getMailer reads_config NOTIFY_SMTP_PORT', { file: 'apps/join/src/services/notifier.js', line: 4 }));
  const remove = briefOf('POST /profile/delete');
  assert.ok(remove.does.has('writes_table', 'postDeleteProfile writes_table joiners (delete)', { line: 61 }) && remove.does.has('calls', 'postDeleteProfile calls purgeJoinerHistory', { line: 60 }), remove.show());
  const inRemove = askApis('neighbours', 'postDeleteProfile', 'direction=out');
  assert.ok(inRemove.has('calls', 'postDeleteProfile calls req.logout', { line: 62 }) && inRemove.has('calls', 'postDeleteProfile calls req.session.destroy', { line: 63 }), inRemove.show());
});

test('An oazapfts client sends requests; events and jobs of decorators the project writes itself', () => {
  const remove = briefOf('DELETE /api/photos');
  // fetchText('/photos', json({ method: 'DELETE' })) on the base /api, and the code that hands the client function on as a value.
  assert.ok(remove.users.has('calls_http', 'deletePhotos calls_http DELETE /api/photos', { section: 'direct users', how: 'oazapfts', file: 'apps/photos/sdk/client.ts', line: 11 }), remove.show());
  assert.ok(askApis('impact', 'deletePhotos').has('references', 'deletePhotosMutation references deletePhotos', { file: 'apps/photos/web/queries.ts' }));
  assert.ok(askApis('impact', 'deletePhotosMutation').has('references', 'handleTrash references deletePhotosMutation', { file: 'apps/photos/web/actions.ts' }));
  assert.ok(run(apis(), 'callers', 'GET /api/photos/{}').stdout.includes('getPhoto'));
  // emit(force ? 'PhotoDeleteAll' : 'PhotoTrashAll'): either event; @OnEvent({ name }) listens, @OnJob({ name }) runs what queue({ name }) queues.
  for (const event of ['PhotoDeleteAll', 'PhotoTrashAll'])
    assert.ok(remove.does.has('publishes', `PhotoService.deleteAll publishes ${event} (sends ids)`, { file: 'apps/photos/server/photo.service.ts', line: 9 }), remove.show());
  assert.ok(remove.does.has('handles_event', 'TrashService.onPhotosDelete handles_event PhotoDeleteAll', { background: true }) && !remove.does.has('handles_event', 'PhotoTrashAll'), remove.show());
  assert.ok(remove.does.has('enqueues', 'TrashService.onPhotosDelete enqueues PhotoEmptyTrash', { background: true, line: 9 }), remove.show());
  assert.ok(remove.does.has('runs_job', 'TrashService.handleEmptyTrash runs_job PhotoEmptyTrash', { background: true, line: 12 }), remove.show());
  // A job nothing here runs is not said as one.
  assert.ok(!remove.items.some(i => /PhotoOrphan/.test(said(i))), remove.show());
  const deletion = briefOf('PhotoService.handlePhotoDeletion');
  assert.ok(deletion.users.has('runs_job', 'PhotoService.handlePhotoDeletion runs_job PhotoDelete', { section: 'entry points' }), deletion.show());
  assert.ok(askApis('neighbours', 'PhotoDelete').has('enqueues', 'TrashService.handleEmptyTrash enqueues PhotoDelete', { file: 'apps/photos/server/trash.service.ts', line: 14 }));
  // env.PHOTO_BUCKET of createEnv: the setting, where it is used.
  assert.ok(deletion.does.has('reads_config', 'PhotoService.handlePhotoDeletion reads_config PHOTO_BUCKET', { line: 15 }), deletion.show());
  const onDelete = briefOf('TrashService.onPhotosDelete');
  assert.ok(onDelete.users.has('handles_event', 'TrashService.onPhotosDelete handles_event PhotoDeleteAll', { section: 'entry points' }), onDelete.show());
  assert.ok(onDelete.users.has('serves_http', 'serves_http DELETE /api/photos', { section: 'entry points', background: true }), onDelete.show());
  assert.ok(askApis('neighbours', 'PhotoDeleteAll').has('publishes', 'PhotoService.deleteAll publishes PhotoDeleteAll'));
});

test('Express with a base service: the inline handler before a shared responder, overrides of this.x(), and a table named when it runs', () => {
  // router.delete('/users/:pk', asyncHandler(async (req, res, next) => {...; next(); }), respond): the inline code is the handler.
  const users = briefOf('DELETE /api/users/{}');
  assert.ok(users.does.has('calls', "router.delete('/users/:pk') calls UsersService.deleteMany", { how: 'override' }) && users.does.has('calls', 'UsersService.deleteMany calls validateRemainingAdmins'), users.show());
  assert.ok(users.does.has('refuses', 'validateRemainingAdmins refuses Error (when !left; Error; "Cannot remove the last admin user")', { file: 'apps/items/src/services/users.ts', line: 6 }), users.show());
  assert.ok(users.does.has('writes_table', 'UsersService.deleteMany writes_table app_sessions (delete)', { line: 16 }), users.show());
  // The override calls the base method, which deletes from a table named only when it runs: brief gives the call, and
  // the base method's own facts give the table as the code writes it.
  assert.ok(users.does.has('calls', 'UsersService.deleteMany calls ItemsService.deleteMany (self)'), users.show());
  assert.ok(askApis('neighbours', 'ItemsService.deleteMany', 'direction=out').has('writes_runtime_table', '(delete; trx(this.collection))', { file: 'apps/items/src/services/items.ts', line: 19 }));
  assert.ok(!users.items.some(i => /exportToFile|Nothing to export|respond/.test(said(i))), users.show());
  // An override that does not call super replaces the base method: its table is said.
  const memos = briefOf('DELETE /api/memos/{}');
  assert.ok(memos.does.has('calls', "router.delete('/memos/:pk') calls NotesService.deleteMany", { how: 'override' }), memos.show());
  assert.ok(memos.does.has('writes_table', 'NotesService.deleteMany writes_table app_notes (update)', { line: 27 }), memos.show());
  // NOT SERVED (a limit, in docs/reader-gaps.md): the base method the override replaces is not on the way. The slice has the step
  // "ItemsService.deleteOne calls ItemsService.deleteMany (self)" beside the override, so the base method (which
  // deletes from a table named only when it runs) is given as reached from DELETE /api/memos/{}.
  // assert.ok(!memos.does.has('calls', 'calls ItemsService.deleteMany'), memos.show());
});

test('tRPC: procedures under their router path, the client call that sends one, and rows deleted with a row', () => {
  const b = briefOf('POST /api/trpc/team.delete');
  assert.ok(b.does.has('serves_http', 'deleteTeamRoute serves_http POST /api/trpc/team.delete', { how: 'trpc', file: 'apps/trpc/src/server/routers/team.ts', line: 5 }), b.show());
  assert.equal(middlewareOf(b), 'authedProcedure');
  assert.ok(b.does.has('refuses', 'deleteTeamRoute refuses BAD_REQUEST (when !input.teamId; TRPCError; "Invalid team ID")', { line: 6 }), b.show());
  assert.ok(b.does.has('writes_table', 'deleteTeamRoute writes_table Team (delete)', { how: 'Prisma', line: 7 }), b.show());
  // What the database does with a deleted row, cited where the schema says it.
  const withRow = 'with a deleted row, by the database';
  assert.ok(b.does.has('relates_to', 'Member relates_to Team (kind one; on delete Cascade; property team)', { section: withRow, file: 'apps/trpc/prisma/schema.prisma', line: 10 }), b.show());
  assert.ok(b.does.has('relates_to', 'Invite relates_to Team (kind one; on delete SetNull; property team)', { section: withRow, file: 'apps/trpc/prisma/schema.prisma', line: 16 }), b.show());
  // The component that sends it is its one user: the router that lists it does not call it.
  assert.deepEqual(b.users.items.filter(i => i.section === 'direct users').map(i => [i.src, i.rel, i.how, i.file]), [['DeleteTeam', 'calls_http', 'trpc', 'apps/trpc/src/components/DeleteTeam.tsx']]);
  const list = run(apis(), 'find', 'GET /api/trpc/team.member.list');
  assert.match(list.stdout, /GET \/api\/trpc\/team\.member\.list/);
});

// A call matched to a route only by the end of its address, as its start is only known when it runs: inferred, by that rule.
const byEnd = { section: 'direct users', basis: 'inferred', rule: 'joining by the end of its address' };

test('a request sent through helpers that take their options apart, to a base address only known when it runs', () => {
  const b = briefOf('DELETE /rest/workflows/{}');
  // makeRestApiRequest -> request -> requestResponse: const { method, endpoint } = config, then axios.request({ url: endpoint }).
  assert.ok(b.users.has('calls_http', 'useWorkflowsStore calls_http DELETE /rest/workflows/{} (DELETE {}/workflows/{}; joined by the end of its address; through makeRestApiRequest; within deleteWorkflow)',
    { ...byEnd, how: 'axios', file: 'apps/editor/src/stores/workflows.ts', line: 9 }), b.show());
});

test("the repository's own API client, and requests written as objects for a helper to send", () => {
  // client.post('/projects.archive'): ApiClient sends what it is given, through fetch wrapped twice.
  const archive = briefOf('POST /api/v2/projects.archive');
  assert.ok(archive.users.has('calls_http', 'archiveProject calls_http POST /api/v2/projects.archive (POST {}/projects.archive; joined by the end of its address)', { ...byEnd, file: 'apps/editor/src/stores/projects.ts' }), archive.show());
  // createMutation({ method: 'DELETE', path: id => `/tags/${id}/` }), and the page that uses the hook.
  const del = briefOf('DELETE /api/v2/tags/{}');
  assert.ok(del.users.has('calls_http', 'useDeleteTag calls_http DELETE /api/v2/tags/{} (DELETE {}/tags/{}/; joined by the end of its address)', { ...byEnd, how: 'createMutation', file: 'apps/editor/src/rest/tags.ts' }), del.show());
  assert.ok(askApis('impact', 'useDeleteTag').has('calls', 'TagRow calls useDeleteTag', { file: 'apps/editor/src/pages/TagRow.ts' }));
  // Two routes end with /tags: the one under the start the client's other calls have.
  const add = briefOf('POST /api/v2/tags');
  assert.ok(add.users.has('calls_http', "useAddTag calls_http POST /api/v2/tags (POST {}/tags/; joined by the end of its address and the start its client's other calls have)", { section: 'direct users', basis: 'inferred' }), add.show());
  assert.ok(!briefOf('POST /members/api/tags').users.has('calls_http'));
  assert.ok(briefOf('GET /api/v2/tags').users.has('calls_http', 'useBrowseTags calls_http GET /api/v2/tags (GET {}/tags/; joined by the end of its address)', byEnd));
});

test('ts-rest: the contract gives the address, the implementation the handler and its wrapper', () => {
  const b = briefOf('DELETE /api/v1/documents/{}');
  assert.ok(b.does.has('serves_http', 'implementation.deleteDocument serves_http DELETE /api/v1/documents/{} (DELETE /api/v1/documents/:id;', { how: 'ts-rest', file: 'apps/tsrest/src/impl.ts', line: 7 }), b.show());
  assert.equal(middlewareOf(b), 'withApiToken');
  assert.ok(b.does.has('refuses', 'implementation.deleteDocument refuses Error (when !params.id; Error; "Document not found")', { line: 8 }), b.show());
});

test('SvelteKit: $lib imports, an API helper that takes the address, and a form action', () => {
  const b = briefOf('POST /login');
  assert.ok(b.does.has('serves_http', 'actions.default serves_http POST /login', { how: 'sveltekit form action' }), b.show());
  assert.ok(b.users.has('calls_http', 'apps/svelte/src/routes/login/+page.svelte calls_http POST /login', { section: 'direct users', how: 'form' }), b.show());
  assert.ok(b.does.has('calls_http', 'actions.default calls_http POST /api/users/login (POST https://api.example.com/api/users/login; host api.example.com; through post)', { line: 7 }), b.show());
  assert.ok(b.does.has('refuses', 'actions.default refuses 401 (when body.errors; fail)', { line: 8 }), b.show());
  assert.ok(!b.does.has('reads_table') && !b.does.has('writes_table'), 'its data goes to the outside API');
});

test('SvelteKit: each named action on its own, the forms that send it, and the loads that get a page its data', () => {
  const del = briefOf('deleteArticle');
  assert.equal(del.about.name, 'actions.deleteArticle');
  assert.ok(del.users.has('serves_http', 'actions.deleteArticle serves_http POST /article/{} (POST /article/[slug]?/deleteArticle; action deleteArticle)', { section: 'entry points', how: 'sveltekit form action' }), del.show());
  assert.ok(del.does.has('refuses', 'actions.deleteArticle refuses 401 (when !locals.user; error)', { line: 10 }), del.show());
  assert.ok(del.does.has('calls_http', '(DELETE https://api.example.com/api/articles/{};'), del.show());
  assert.ok(!del.does.has('calls_http', '/comments'), 'only the action asked about');
  const all = briefOf('POST /article/{}');
  assert.deepEqual(all.does.pick('serves_http').map(i => i.detail.split(';')[0]).sort(), ['POST /article/[slug]?/createComment', 'POST /article/[slug]?/deleteArticle']);
  // Each form with the action it sends.
  assert.ok(all.users.has('calls_http', 'ArticleMeta.svelte calls_http POST /article/{} (POST ?/deleteArticle; action deleteArticle)', { how: 'form' }), all.show());
  assert.ok(all.users.has('calls_http', '+page.svelte calls_http POST /article/{} (POST ?/createComment; action createComment)', { how: 'form' }), all.show());
  const follow = briefOf('POST /profile/@{}');
  assert.ok(follow.users.has('calls_http', 'apps/svelte/src/routes/profile/@[user]/+layout.svelte calls_http POST /profile/{}', { how: 'form' }), 'a form whose use:enhance={() => ...} holds a >');
  // A page: the load functions of 2 layouts and of the page get its data.
  const page = briefOf('GET /profile/@{}');
  assert.deepEqual(page.does.pick('serves_http').map(i => i.how).sort(), ['sveltekit layout load', 'sveltekit layout load', 'sveltekit load', 'sveltekit page']);
  assert.ok(page.does.has('calls_http', '(GET https://api.example.com/api/profiles/{};') && page.does.has('calls_http', '(GET https://api.example.com/api/articles?author={};'), page.show());
});

test('error answers are refusals, but not the one a catch gives; a function has the routes that run it with their middleware', () => {
  const hook = briefOf('webhook');
  assert.ok(hook.does.has('refuses', 'webhook refuses 405 (when req.method !== \'POST\'; status; "Method not allowed")'), hook.show());
  assert.ok(hook.does.has('refuses', 'webhook refuses 500 (when !IS_BILLING_ENABLED(); status; "Billing is disabled")') && hook.does.has('refuses', 'webhook refuses 400 (when !signature; status; "No signature found")'), hook.show());
  assert.ok(!hook.items.some(i => /Webhook failed/.test(said(i))), 'a failure in a catch is not a refusal');
  assert.ok(hook.does.has('reads_config', 'IS_BILLING_ENABLED reads_config FEATURE_BILLING_ENABLED'), hook.show());
  const billing = briefOf('DELETE /api/billing');
  assert.ok(billing.does.has('refuses', 'DELETE refuses 401 (when !req.headers.get(\'authorization\'); status; "Unauthorized")'), billing.show());
  assert.ok(!billing.does.has('refuses', '204'), billing.show());
  const list = briefOf('POST /api/documents.list');
  assert.ok(list.does.has('refuses', 'refuses 403 (when !ctx.state.user.isAdmin; status; "Only admins can list documents")'), list.show());
  // A function: the route that runs it, with the middleware that route goes through.
  const remove = briefOf('removeDocument');
  assert.ok(remove.users.has('serves_http', 'serves_http POST /api/documents.delete (takes code, id; middleware auth(), transaction())', { section: 'entry points' }), remove.show());
  // A helper that only returns an error answer (badRequest) refuses where it is called, with what that call says.
  const member = briefOf('DELETE /api/members/{}');
  assert.ok(member.does.has('refuses', 'DELETE refuses 400 (when params.memberId === auth.userId; status; "You cannot remove yourself.")', { line: 11 }), member.show());
  assert.ok(member.does.has('refuses', 'DELETE refuses 401 (when !auth; status; "Unauthorized")', { line: 8 }), member.show());
  assert.ok(!member.does.has('refuses', 'Bad request'), 'the helper itself refuses nothing');
  // The action a permission check asks, from a helper given a word.
  assert.ok(member.does.has('calls', "DELETE calls can (can({ type: 'user', id: auth.userId }, actionForMethod('DELETE'), { type: 'team', id: auth.teamId }))", { line: 9 }), member.show());
  // A schema handed to the helper that checks it; a check that helper runs, though every handler calls it.
  const adding = briefOf('POST /api/members');
  assert.ok(adding.does.has('serves_http', 'validates body by parseRequest createMemberSchema (email: string, email; role: enum) apps/trpc/src/app/api/members/schema.ts:3', { section: 'handlers' }), adding.show());
  assert.ok(adding.does.has('calls', 'POST calls parseRequest') && adding.does.has('calls', 'parseRequest calls checkAuth', { file: 'apps/trpc/src/lib/request.ts', line: 8 }), adding.show());
  // A server action runs on the server when the page calls it. The component LeaveTeam differs from it only in its capital: the name as written wins.
  const leave = briefOf('leaveTeam');
  assert.ok(leave.does.has('function', 'function leaveTeam (leaveTeam(teamId: string); server action)', { section: 'start', file: 'apps/trpc/src/app/teams/actions.ts', line: 6 }), leave.show());
  assert.ok(leave.users.has('calls', 'LeaveTeam calls leaveTeam', { section: 'direct users', file: 'apps/trpc/src/components/LeaveTeam.tsx' }), leave.show());
  assert.ok(leave.does.has('calls', 'leaveTeam calls requireSession') && leave.does.has('refuses', 'requireSession refuses Error (when !id; Error; "Not signed in")'), leave.show());
  // ensureInviteLink adds an invite only when none is found (found ?? create).
  assert.ok(leave.does.has('writes_table', 'removeMember writes_table Member (deleteMany)', { conditional: false }), leave.show());
  assert.ok(leave.does.has('writes_table', 'ensureInviteLink writes_table Invite (create)', { conditional: true }), leave.show());
  assert.ok(briefOf('removeMember').users.has('calls', 'leaveTeam calls removeMember', { section: 'direct users' }));
});

test('a route handler given to a wrapper: the wrappers run first, named with their options', () => {
  const post = briefOf('POST /api/billing');
  assert.equal(middlewareOf(post), "withMetrics, withApiWrapper({ auth: 'session', rateLimit: true })");
  assert.ok(post.does.has('serves_http', 'POST serves_http POST /api/billing', { file: 'apps/trpc/src/app/api/billing/route.ts', line: 8 }), post.show());
  assert.ok(namedFirst(post, 'function', 'withMetrics') && namedFirst(post, 'function', 'withApiWrapper'), post.show());
  // A wrapper is not the work: the handler does not call it.
  assert.ok(!post.does.has('calls', 'withMetrics') && !post.does.has('calls', 'withApiWrapper'), post.show());
  const get = briefOf('GET /api/billing');
  assert.equal(middlewareOf(get), "withApiWrapper({ auth: 'none' })");
});

test('settings read through a helper and outside services called through their client', () => {
  const b = briefOf('handleWebhook');
  assert.ok(b.does.has('reads_config', 'handleWebhook reads_config STRIPE_WEBHOOK_SECRET', { file: 'apps/trpc/src/billing/stripe.ts', line: 7 }), b.show());
  const calls = askApis('neighbours', 'handleWebhook', 'direction=out');
  assert.ok(calls.has('calls', 'handleWebhook calls stripe.webhooks.constructEvent', { line: 9 }) && calls.has('calls', 'handleWebhook calls stripe.subscriptions.list', { line: 10 }), calls.show());
});

test('a comparison in code is not taken for a secret, unless it compares with one; a closed pipe ends the command quietly', () => {
  const b = briefOf('DELETE /api/notes/{}');
  assert.ok(b.does.has('refuses', 'TokenGuard.canActivate refuses TOKEN_MISSING (when token === undefined;'), b.show());
  assert.ok(b.does.has('refuses', "TokenGuard.canActivate refuses TOKEN_REVOKED (when token === '[masked]';"), b.show());
  assert.doesNotMatch(run(apis(), 'sql', 'select * from edges').stdout, /revoked-by-admin/);
  const piped = spawnSync('sh', ['-c', `"${process.execPath}" "${bin}" sql "select * from edges" | head -1`], { cwd: apis(), encoding: 'utf8' });
  assert.equal(piped.stderr, '');
});

// A third workspace: one small app for each database library, read without installing any of them.
let dbDir = null;
function dbs() {
  if (!dbDir) {
    dbDir = join(work, 'db');
    cpSync(join(here, 'fixtures', 'db'), dbDir, { recursive: true });
    const r = run(dbDir, 'index', '.');
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  return dbDir;
}
const dbBrief = (...q) => briefIn(dbs(), ...q);
const askDb = (tool, entity, ...more) => ask(dbs(), tool, entity, ...more);
// What the database does with the rows that point to a deleted row: the relation, cited where its rule is written.
const withRow = 'with a deleted row, by the database';
// A fourth workspace: small cases of what a walk has to say about conditions, background work and names.
function casesDir() {
  const dir = join(work, 'cases');
  if (!existsSync(join(dir, '.ctx'))) { cpSync(join(here, 'fixtures', 'cases'), dir, { recursive: true }); assert.equal(run(dir, 'index', '.').status, 0); }
  return dir;
}

test('a home folder is masked, a route that starts the same way is not', async () => {
  const { text } = await import('../dist/redact.js');
  for (const [input, expected] of [
    ['built in /Users/jane/src/app and /home/ci/work', 'built in [home folder]/src/app and [home folder]/work'],
    ['C:\\Users\\jane\\src', '[home folder]\\src'],
    ['route    POST /Users/Password', 'route    POST /Users/Password'],
    ['GET /home/index and https://media.example/Users/Login', 'GET /home/index and https://media.example/Users/Login'],
    ['the routes /Users/{}/Items and /Users/{userId}', 'the routes /Users/{}/Items and /Users/{userId}'],
  ]) {
    assert.equal(text(input), expected);
    assert.equal(text(text(input)), expected);
  }
});

test('a switch on a parameter says its cases and what each way in gives it, a check under a condition says it, and a shared step has its other ways in', () => {
  // requireAccess({ permission: Permission.AlbumShare }) passes the permission on, taken apart and put back together,
  // to a switch three calls down. The way in says what it gives, and each call in the switch says the case it is in.
  const dir = casesDir();
  const share = briefIn(dir, 'POST /albums/{}/share'), asset = briefIn(dir, 'DELETE /assets/{}'), check = briefIn(dir, 'POST /check');
  assert.ok(share.does.has('calls', `app.post('/albums/:id/share') calls requireAccess (gives permission = "album.share")`), share.show());
  assert.ok(asset.does.has('calls', `app.delete('/assets/:id') calls requireAccess (gives permission = "asset.delete")`), asset.show());
  // A permission from the request leaves every case possible: said as a value the reader could not work out.
  assert.ok(check.does.has('calls', "app.post('/check') calls requireAccess (gives permission = a value the reader could not work out)"), check.show());
  for (const b of [share, asset, check]) {
    assert.ok(b.does.has('calls', 'checkOther calls ownedAlbums (in the case permission is "album.share", "album.read")', { conditional: true, file: 'src/access.ts' }), b.show());
    assert.ok(b.does.has('calls', 'checkOther calls partnerAssets (in the case permission is "asset.delete")', { conditional: true }), b.show());
    assert.ok(b.does.has('calls', 'checkOther calls publicLinks (in the case permission is none of "album.read", "album.share", "asset.delete")', { conditional: true }), b.show());
    // Every table under the switch is read under a condition.
    assert.deepEqual(b.does.pick('reads_table').map(i => [i.dst, i.conditional]), [['albums', true], ['partners', true], ['shared_links', true]], b.show());
  }
  // NOT SERVED: the walk narrowed to the one case the way in gives (albums only for POST /albums/{}/share, partners
  // only for DELETE /assets/{}). The facts to work it out are given above ("gives permission = …", "in the case
  // permission is …"); the walk itself shows every case as conditional. A documented limit.
  // A check called only under a condition is said with it, and so is what it refuses.
  const add = briefIn(dir, 'POST /users');
  assert.ok(add.does.has('calls', "app.post('/users') calls checkEmail", { conditional: false }), add.show());
  assert.ok(add.does.has('calls', "app.post('/users') calls checkPassword (when 'password' in req.body)", { conditional: true }), add.show());
  assert.ok(add.does.has('refuses', 'checkEmail refuses Error (when !email.includes(\'@\'); Error; "not an email")', { conditional: false }) && add.does.has('refuses', 'checkPassword refuses Error (when password.length < 8; Error; "too short")', { conditional: true }), add.show());
  // A step of this work that reads a setting, and the other route that runs it.
  const signIn = briefIn(dir, 'POST /sign-in');
  assert.ok(signIn.does.has('calls', "app.post('/sign-in') calls setCookie") && signIn.does.has('reads_config', 'setCookie reads_config SECURE_COOKIES'), signIn.show());
  assert.deepEqual(ask(dir, 'impact', 'setCookie').pick('serves_http', '', { section: 'entry points' }).map(i => i.dst).sort(), ['POST /sign-in', 'POST /sign-up']);
});

test('a long list of callers comes in pages that say what is left', () => {
  const dir = join(work, 'cases');
  if (!existsSync(join(dir, '.ctx'))) { cpSync(join(here, 'fixtures', 'cases'), dir, { recursive: true }); assert.equal(run(dir, 'index', '.').status, 0); }
  // One a page: each page says where it is and how to get the next, and --limit 0 gives all of it.
  const first = run(dir, 'callers', 'setCookie', '--up', '--limit', '1').stdout, second = run(dir, 'callers', 'setCookie', '--up', '--limit', '1', '--page', '2').stdout;
  assert.ok(first.includes('Page 1 of 2: calls 1 to 1 of 2, ways in 1 to 1 of 2. Next: contexus callers "js:function:src/app.ts#setCookie" --up --limit 1 --page 2 (--limit 0 for all).'), first);
  assert.ok(first.includes('By project: casefx 2.'), first);
  assert.ok(second.includes('Page 2 of 2: calls 2 to 2 of 2, ways in 2 to 2 of 2.') && !second.includes('Next:'), second);
  for (const way of ['POST /sign-in → ', 'POST /sign-up → ']) assert.ok(first.includes(way) !== second.includes(way), way);
  const page = JSON.parse(run(dir, 'callers', 'setCookie', '--up', '--limit', '1', '--json').stdout);
  assert.deepEqual([page.pages, page.callers_total, page.callers.length, page.ways_in_total, page.ways_in.length, page.by_project.casefx], [2, 2, 1, 2, 1, 2]);
  assert.ok(page.next.endsWith('--page 2 --json'), page.next);
  const all = JSON.parse(run(dir, 'callers', 'setCookie', '--up', '--limit', '0', '--json').stdout);
  assert.deepEqual([all.callers.length, all.ways_in.length, all.next], [2, 2, undefined]);
  assert.equal(run(dir, 'callers', 'setCookie', '--page', '0').status, 1);
  assert.equal(run(dir, 'find', 'setCookie', '--page', '2').status, 1);
});

test('a change made only under a condition is marked as such, and work let go is marked apart', () => {
  const r = briefIn(casesDir(), 'GET /genres/{}');
  assert.ok(r.does.has('writes_table', 'countVisit writes_table visits (insert)', { conditional: false, background: false }), r.show());
  assert.ok(r.does.has('writes_table', 'createGenre writes_table genres (insert)', { conditional: true, background: false }), r.show());
  assert.ok(r.does.has('calls', "app.get('/genres/:name') calls createGenre (when !found)", { conditional: true }), r.show());
  // Work nothing here waits for: the call that starts it and what it changes are both marked as in the background.
  assert.ok(r.does.has('calls', "app.get('/genres/:name') calls refreshGenres", { background: true, line: 75 }), r.show());
  assert.deepEqual(r.does.pick('writes_table', 'stale_genres').map(i => [i.src, i.background]), [['refreshGenres', true]], r.show());
  // How it is let go is said with it.
  assert.deepEqual(r.does.pick('writes_table', 'stale_genres').map(i => i.background_how), ['setTimeout'], r.show());
});

test('a name that fits more than one thing is given back with its candidates, and a function a wrapper made by a call is code', () => {
  const dir = casesDir();
  // updatePage is an object exactly and Pages.updatePage by its last part: which one was meant is not known.
  const r = run(dir, 'brief', 'updatePage', '--json');
  assert.equal(r.status, 1, r.stderr);
  const asked = JSON.parse(r.stdout);
  assert.ok(!asked.about && !asked.does, 'no answer is given for one of them');
  assert.deepEqual(asked.items.map(x => [x.section, x.dst, x.file]).sort(), [['candidates', 'Pages.updatePage', 'src/app.ts'], ['candidates', 'updatePage', 'src/app.ts']]);
  const text = run(dir, 'brief', 'updatePage');
  assert.equal(text.status, 1);
  assert.match(text.stdout, /\ncandidates \(2\)\n  variable updatePage  src\/app\.ts:\d+  e:[0-9a-f]+\n  method Pages\.updatePage \(updatePage\(id: string\)\)  src\/app\.ts:\d+  e:[0-9a-f]+\n/);
  // One of them, asked for by its handle, is answered.
  assert.equal(briefIn(dir, asked.items.find(x => x.dst === 'Pages.updatePage').dst_ref).about.name, 'Pages.updatePage');
  // A validation call with the line the work can stop at on its result; one whose result nothing takes, and one whose
  // result is kept and not followed: each said as read.
  const subscribe = briefIn(dir, 'POST /subscribe');
  const bad = readFileSync(join(here, 'fixtures', 'cases', 'src', 'app.ts'), 'utf8').split('\n').findIndex(l => l.includes("status(400).send('bad email')")) + 1;
  assert.ok(subscribe.does.has('guards', `(validator.isEmail(req.body.email); stops ${bad})`), subscribe.show());
  const invite = briefIn(dir, 'POST /invites');
  assert.ok(invite.does.has('guards', '(validator.isEmail(req.body.email); unused)'), invite.show());
  assert.ok(invite.does.has('guards', '(validator.isUUID(req.body.team))'), invite.show());
  // What the code does not say (where a call goes) is given as unresolved, with where it is.
  assert.ok(invite.does.has('unresolved', "app.post('/invites') unresolved HTTP call whose address is not in the code", { section: 'unresolved', basis: 'unresolved', file: 'src/app.ts' }), invite.show());
  // Effect.fn('poll.schedule')(function* ...): the route that calls it adds its rows.
  const poll = briefIn(dir, 'POST /polls/{}/schedule');
  assert.ok(poll.does.has('writes_table', 'schedulePoll writes_table events (insert)'), poll.show());
});

test('A Postgres migration whose comment names a `table` is not read as MySQL: its quoted names stay', () => {
  const dir = join(work, 'pgquote');
  mkdirSync(join(dir, 'prisma', 'migrations', '04_team'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"name":"pgquote","dependencies":{"prisma":"5"}}');
  writeFileSync(join(dir, 'index.js'), 'module.exports = {};\n');
  writeFileSync(join(dir, 'prisma', 'migrations', '04_team', 'migration.sql'), '/*\n  Warnings:\n  - You are about to drop the `team_website` table.\n*/\n-- AlterTable\nALTER TABLE "team" ADD COLUMN     "deleted_at" TIMESTAMPTZ(6);\n');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const q = run(dir, 'sql', "SELECT name, attrs FROM entities WHERE kind = 'db_table'");
  assert.match(q.stdout, /\bteam\b/, q.stdout);
  assert.match(q.stdout, /deleted_at TIMESTAMPTZ/, q.stdout);
});

test('Knex and Kysely: tables from migrations in order (not the down step), cascades two levels down, and a trigger in SQL', () => {
  const b = dbBrief('DELETE /projects/{}');
  assert.ok(b.does.has('writes_table', "app.delete('/projects/:id') writes_table projects (delete)", { how: 'Knex', file: 'apps/knex/src/app.ts', line: 11 }), b.show());
  // With each deleted row the database deletes the tasks that point to it, and with those their labels.
  assert.ok(b.does.has('relates_to', 'tasks relates_to projects (kind one; on delete Cascade; property project_id)', { section: withRow, file: 'apps/knex/migrations/20240101_init.js', line: 6 }), b.show());
  assert.ok(b.does.has('relates_to', 'labels relates_to tasks (kind one; on delete Cascade; property task_id)', { section: withRow, file: 'apps/knex/migrations/20240201_labels.ts', line: 4 }), b.show());
  // The trigger on labels and what it changes: brief leaves them to the table, the trigger and the function it runs.
  assert.ok(askDb('neighbours', 'labels').has('watches_table', 'labels_audit watches_table labels (events delete)', { how: 'SQL', file: 'apps/knex/migrations/20240201_labels.ts', line: 8 }));
  assert.ok(askDb('neighbours', 'labels_audit').has('calls_procedure', 'labels_audit calls_procedure audit_label'));
  assert.ok(askDb('neighbours', 'audit_log').has('writes_table', 'audit_label writes_table audit_log (insert)', { how: 'SQL' }));
  assert.ok(dbBrief('DELETE /labels/{}').does.has('writes_table', "app.delete('/labels/:id') writes_table labels (delete)", { how: 'Kysely' }));
  // A base service runs Knex on this.collection; the subclass names the table: super('tasks', options).
  // The base service's code names no table: createOne's name is what says it adds to tasks, and the fact says so.
  const byName = { basis: 'inferred', rule: 'orm.operation-by-method-name', how: 'Knex, through a repository' };
  const add = dbBrief('POST /tasks');
  assert.ok(add.does.has('writes_table', "app.post('/tasks') writes_table tasks (insert; by name createOne; repository TasksService)", { ...byName, line: 21 }), add.show());
  const del = dbBrief('DELETE /tasks/{}');
  assert.ok(del.does.has('writes_table', "app.delete('/tasks/:id') writes_table tasks (delete; by name deleteOne; repository TasksService)", byName), del.show());
  assert.ok(del.does.has('relates_to', 'labels relates_to tasks (kind one; on delete Cascade;', { section: withRow }), del.show());
});

test('a soft delete written as an update, a check that writes, and another app\'s table of the same name', () => {
  const archive = dbBrief('POST /projects/{}/archive');
  // The rows stay in the table: the write only marks them, and says what it sets.
  assert.ok(archive.does.has('writes_table', "app.post('/projects/:id/archive') writes_table projects (soft delete; soft sets deleted_at)", { how: 'Kysely', line: 34 }), archive.show());
  // The middleware before the route writes: the write is the middleware's, one call in, not the handler's.
  assert.ok(archive.does.has('calls', "app.post('/projects/:id/archive') calls auth (from auth;", { rule: 'express.route-middleware', basis: 'inferred' }), archive.show());
  assert.ok(archive.does.has('writes_table', 'auth writes_table sessions (update)', { how: 'Knex', file: 'apps/knex/src/app.ts', line: 29, depth: 1 }), archive.show());
  assert.ok(archive.does.has('refuses', 'auth refuses 401 (when !n; status)', { line: 30 }), archive.show());
  // deleted_at set back to null, or to a value that depends on the request, is a change.
  for (const q of ['POST /projects/{}/restore', 'POST /projects/{}/toggle']) {
    const b = dbBrief(q);
    assert.deepEqual(b.does.pick('writes_table').map(i => [i.dst, i.detail]), [['projects', 'update']], b.show());
  }
  // The Mongoose app's sessions collection and the table the Knex app writes have one name: each writer is given with
  // the library it writes through and its own file.
  const s = dbBrief('sessions');
  assert.ok(s.does.has('writes_table', 'auth writes_table sessions (update)', { how: 'Knex', file: 'apps/knex/src/app.ts' }), s.show());
  assert.ok(s.does.has('writes_table', 'apps/mongoose/models/User.js writes_table sessions (delete)', { how: 'Mongoose', file: 'apps/mongoose/models/User.js' }), s.show());
  // NOT SERVED: that the two may be different databases (the collection is declared by the Mongoose project, and the
  // project of apps/knex does not use that declaration). The route's brief says it for relations (see POST
  // /account/delete below); the table's own brief gives both writers as writers of one table, told apart only by `how` and file.
});

test('brief on a table: what changes it and from which routes, rows deleted with it, its triggers and hooks; a model class is its table', () => {
  const p = dbBrief('projects');
  assert.deepEqual([p.about.name, p.about.kind], ['projects', 'db_table']);
  assert.ok(p.json.one_step_from_it, 'a table does nothing itself: what is one step from it is given');
  assert.ok(p.does.has('relates_to', 'tasks relates_to projects (kind one; on delete Cascade; property project_id)', { section: 'in: relates_to' }), p.show());
  assert.ok(askDb('neighbours', 'tasks').has('relates_to', 'labels relates_to tasks (kind one; on delete Cascade;'));
  // Each change with the code that makes it, and the routes that code is reached from.
  assert.deepEqual(p.does.pick('writes_table').map(i => [i.src, i.detail]).sort(), [
    ["app.delete('/projects/:id')", 'delete'], ["app.post('/projects/:id/archive')", 'soft delete; soft sets deleted_at'],
    ["app.post('/projects/:id/restore')", 'update'], ["app.post('/projects/:id/toggle')", 'update']], p.show());
  assert.deepEqual(p.users.pick('serves_http', '', { section: 'entry points' }).map(i => i.dst).sort(), ['DELETE /projects/{}', 'POST /projects/{}/archive', 'POST /projects/{}/restore', 'POST /projects/{}/toggle']);
  const l = dbBrief('labels');
  assert.ok(l.does.has('relates_to', 'labels relates_to tasks (kind one; on delete Cascade; property task_id)', { section: 'out: relates_to' }), l.show());
  assert.ok(l.does.has('watches_table', 'labels_audit watches_table labels (events delete)', { section: 'in: watches_table', how: 'SQL' }), l.show());
  assert.ok(l.users.has('serves_http', 'DELETE /labels/{}', { section: 'entry points' }), l.show());
  // The table's own line names the class that is its model; the class name alone fits two apps' models, and is answered with both.
  const u = dbBrief('accounts');
  assert.ok(u.users.has('db_table', 'db_table accounts (columns id number primary key, email string unique; model User)', { section: 'changed', file: 'apps/typeorm/src/user.entity.ts', line: 4 }), u.show());
  assert.ok(u.does.has('writes_table', 'UsersService.remove writes_table accounts (delete)', { how: 'TypeORM' }) && u.users.has('serves_http', 'DELETE /users/{}', { section: 'entry points' }), u.show());
  assert.ok(u.does.has('watches_table', 'User.logRemoval watches_table accounts (events delete; hook)', { file: 'apps/typeorm/src/user.entity.ts', line: 10 }), u.show());
  const both = run(dbs(), 'brief', 'User', '--json');
  assert.equal(both.status, 1);
  assert.deepEqual(JSON.parse(both.stdout).items.map(x => [x.section, x.rel, x.dst, x.file]).sort(), [['candidates', 'class', 'User', 'apps/sequelize/src/models/User.ts'], ['candidates', 'class', 'User', 'apps/typeorm/src/user.entity.ts']]);
  // NOT SERVED: the model class answered as its table (`brief User` gave the table accounts). Asked for by its handle,
  // the class has no fact that leads to the table; the table's own line names the class (above).
});

test('brief with no name: the page about the repository, with its projects and where the rest is', () => {
  const r = run(dbs(), 'brief');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^# Code context\n/);
  // Its projects, each with its frameworks.
  assert.equal(r.stdout.match(/^\| \[[\w-]+\]\(specs\/projects\/[\w-]+\.md\) \|/gm).length, 8);
  assert.match(r.stdout, /\| \[knex-app\]\(specs\/projects\/knex-app\.md\) \| `apps\/knex\/package\.json` \| express \|/);
  assert.match(r.stdout, /\| `config\.md` \| Settings: /);
  assert.match(r.stdout, /\nFor one route, method, table or other name: contexus brief </);
  const j = JSON.parse(run(dbs(), 'brief', '--json').stdout);
  assert.deepEqual([j.about, j.page], ['the repository', '.ctx/README.md']);
  assert.ok(j.text.includes('[knex-app](specs/projects/knex-app.md)'));
  // The settings are on the page it points to.
  assert.ok(readFileSync(join(dbs(), '.ctx', 'config.md'), 'utf8').includes('`DATABASE_URL`'));
  // NOT SERVED: the repository's database in one place (it keeps its data through TypeORM, Sequelize, Mongoose,
  // Drizzle, Knex, Kysely and Bookshelf, in 23 tables) and the main parts it serves (/tasks: 3 routes). The store holds
  // the tables (entities of kind db_table) and the routes; the page brief prints does not sum them up, and no
  // retrieval tool answers for the repository as a whole.
});

test('TypeORM: entities, a repository injected or asked for, a relation set to cascade, SQL in a migration and an entity hook', () => {
  const b = dbBrief('DELETE /users/{}');
  assert.ok(b.does.has('calls', 'UsersController.remove calls UsersService.remove'), b.show());
  assert.ok(b.does.has('writes_table', 'UsersService.remove writes_table accounts (delete)', { how: 'TypeORM', file: 'apps/typeorm/src/users.service.ts', line: 14 }) && b.does.has('writes_table', 'UsersService.remove writes_table blog_post (delete)', { line: 13 }), b.show());
  assert.ok(b.does.has('relates_to', 'comment relates_to blog_post (kind one; on delete Cascade; property postId)', { section: withRow, how: 'SQL', file: 'apps/typeorm/src/migrations/1700000000000-Comments.ts' }), b.show());
  // The entity's hook runs with a delete: brief leaves it to the table.
  assert.ok(askDb('neighbours', 'accounts').has('watches_table', 'User.logRemoval watches_table accounts (events delete; hook)', { how: 'TypeORM' }));
  // A repository class of the application's own: insertAndReturnOne adds, and its name is all that says so. A delete
  // in a catch, and what a helper the catch calls changes, undo a failed step: marked as on failure, under a condition.
  const add = dbBrief('POST /posts');
  assert.ok(add.does.has('writes_table', 'PostsService.create writes_table blog_post (insert; by name insertAndReturnOne; repository ScopedRepository)', { basis: 'inferred', rule: 'orm.operation-by-method-name', conditional: false, line: 21 }), add.show());
  assert.ok(add.does.has('writes_table', 'PostsService.create writes_table blog_post (delete; on failure)', { conditional: true, line: 26 }), add.show());
  assert.ok(add.does.has('calls', 'PostsService.create calls PostsService.releaseQuota (on failure; self)', { conditional: true }) && add.does.has('writes_table', 'PostsService.releaseQuota writes_table accounts (update)', { conditional: true, line: 34 }), add.show());
  // An ORM of the application's own, with plain entity classes: the table is the name the repository is asked for by.
  const own = dbBrief('DELETE /members/{}');
  assert.ok(own.does.has('writes_table', 'MembersController.remove writes_table workspaceMember (delete)', { how: "the project's own ORM", line: 11 }), own.show());
  assert.ok(dbBrief('workspaceMember').users.has('db_table', /db_table workspaceMember \(.*model MemberEntity/, { section: 'changed' }));
  // The comment written in the migration's INSERT is not kept.
  assert.ok(!readFileSync(join(dbs(), '.ctx', 'store.db')).toString('latin1').includes('planted@example.org'));
});

test('Mongoose, Sequelize and Drizzle: models, collections, a row deleted through its model, hooks, and raw SQL in a handler', () => {
  const m = dbBrief('POST /account/delete');
  assert.ok(m.does.has('writes_table', "app.post('/account/delete') writes_table users (delete)", { how: 'Mongoose', line: 11 }), m.show());
  // The schema's hook on a delete, and the collection it deletes from.
  const users = askDb('neighbours', 'users');
  assert.ok(users.has('watches_table', "apps/mongoose/models/User.js watches_table users (events delete; hook; name userSchema.pre('deleteOne'))", { how: 'Mongoose middleware', line: 8 }), users.show());
  assert.ok(askDb('neighbours', 'sessions').has('writes_table', 'apps/mongoose/models/User.js writes_table sessions (delete)', { line: 9 }));
  // The users table of the Sequelize app in the same repository is another database: its relation is given apart, as
  // maybe another database, and what would be deleted with it there is not followed.
  const apart = 'relations a project apart from the writing code declares for a table of this name: maybe another database, not followed';
  assert.ok(m.does.has('relates_to', 'documents relates_to users', { section: apart, how: 'Sequelize' }), m.show());
  assert.ok(!m.does.has('relates_to', '', { section: withRow }) && !m.items.some(i => /revisions/.test(said(i))), m.show());
  const s = dbBrief('POST /documents.delete');
  assert.ok(s.does.has('writes_table', 'remove writes_table documents (delete)', { how: 'Sequelize', line: 44 }) && s.does.has('writes_table', "router.post('/documents.delete') writes_table search_index (delete)", { how: 'SQL in code', line: 13 }), s.show());
  // The model gives the relation, a dump of the schema what a delete does: the rule is said with where the SQL writes it.
  assert.ok(s.does.has('relates_to', 'revisions relates_to documents (kind one; on delete Cascade; on delete at apps/sequelize/migrations/baseline.sql:8; property documentId)', { section: withRow }), s.show());
  assert.ok(askDb('neighbours', 'documents').has('watches_table', 'Document.removeRevisions watches_table documents (events delete; hook)', { how: 'Sequelize', line: 11 }));
  assert.ok(askDb('slice', 'Document.removeRevisions').has('writes_table', 'Document.removeRevisions writes_table revisions (delete)'));
  const d = dbBrief('DELETE /teams/{}');
  assert.ok(d.does.has('writes_table', 'writes_table teams (delete)', { how: 'Drizzle' }) && d.does.has('relates_to', 'app_members relates_to teams (kind one; on delete Cascade; property team_id)', { section: withRow, file: 'apps/drizzle/src/schema.ts' }), d.show());
  assert.ok(dbBrief('GET /teams').does.has('reads_table', "router.get('/teams') reads_table teams", { how: 'Drizzle' }));
  // A repository class holds its model, given to super(): its methods read and change that collection, by their names.
  const r = dbBrief('DELETE /categories/{}');
  assert.ok(r.does.has('writes_table', "app.delete('/categories/:name') writes_table categories (delete; by name delete; repository CategoryRepository)", { basis: 'inferred', rule: 'orm.operation-by-method-name', how: 'Mongoose, through a repository' }), r.show());
  // Buffer's toString('base64') is a method every object has, not a query.
  assert.ok(!r.items.some(i => /base64/.test(said(i))), r.show());
});

test('Medusa: a workflow runs its steps (not what undoes them), generated service methods name their model, and middleware lists run before the route', () => {
  const b = dbBrief('DELETE /admin/products/prod_1');
  assert.equal(b.about.name, 'DELETE /admin/products/{}');
  // The rows stay: the generated method only marks them, and the fact names it.
  assert.ok(b.does.has('writes_table', 'deleteProductsStep writes_table product (soft delete; soft softDeleteProducts)', { how: 'Medusa, a service method made from the model' }), b.show());
  // archive() is called on the interface the container hands out: the class that implements it adds the log row.
  assert.ok(b.does.has('calls', 'deleteProductsStep calls ProductModuleService.archive', { basis: 'inferred', rule: 'call.implementation-of-interface' }), b.show());
  assert.ok(b.does.has('writes_table', 'ProductModuleService.archive writes_table archive_log (insert)'), b.show());
  assert.ok(!b.items.some(i => /restore/i.test(said(i))), 'the step that undoes the work runs only when a later step fails');
  // The main line of the work.
  assert.ok(b.does.has('calls', 'DELETE calls deleteProductsWorkflow', { depth: 1 }) && b.does.has('calls', 'deleteProductsWorkflow calls deleteProductsStep', { depth: 2 }), b.show());
  assert.equal(middlewareOf(b), `authenticate('user', ['session', 'bearer', 'api-key']), requireRole("admin")`);
  assert.ok(!b.items.some(i => /clerk/.test(said(i))), 'the orders list does not reach products');
  // The client method that sends it, and the screen that uses it.
  assert.ok(b.users.has('calls_http', 'Products.delete calls_http DELETE /admin/products/{}', { section: 'direct users', file: 'apps/medusa/src/admin/sdk.ts' }), b.show());
  assert.ok(askDb('impact', 'Products.delete').has('calls', 'useDeleteProduct calls Products.delete') && askDb('impact', 'useDeleteProduct').has('calls', 'ProductPage calls useDeleteProduct'));
  // The workflow emits product.deleted; the subscriber's config names the event it handles.
  assert.ok(b.does.has('publishes', 'deleteProductsWorkflow publishes product.deleted', { how: 'emitEventStep' }), b.show());
  assert.ok(b.does.has('handles_event', 'productDeletedHandler handles_event product.deleted', { background: true, file: 'apps/medusa/src/subscribers/product-deleted.ts' }), b.show());
  // A route that exports AUTHENTICATE = false is open.
  const ping = dbBrief('GET /admin/ping');
  assert.ok(middlewareOf(ping) === '' && !ping.items.some(i => /authenticate/.test(said(i))), ping.show());
});

test('Sequelize hooks of a base model and in static properties, models by name, and a row an awaited call returns', () => {
  const b = dbBrief('POST /collections.delete');
  // await Collection.findByPkWithCtx(id) has a type, so collection.destroyWithCtx() is found.
  assert.ok(b.does.has('writes_table', "router.post('/collections.delete') writes_table collections (delete; model Collection; sets publish)", { how: 'Sequelize, through destroyWithCtx', line: 25 }), b.show());
  // The hooks that run with a delete of the model, its own and the base model's: brief leaves them to the table.
  const hooks = askDb('neighbours', 'collections');
  assert.ok(hooks.has('watches_table', 'BaseModel.recordDelete watches_table collections (events delete; hook; inherited)', { file: 'apps/sequelize/src/models/base/BaseModel.ts', line: 10 }), hooks.show());
  assert.ok(hooks.has('watches_table', 'Collection.clearName watches_table collections (events delete; hook)', { file: 'apps/sequelize/src/models/Collection.ts', line: 8 }), hooks.show());
  // What each changes.
  assert.ok(hooks.has('writes_table', 'Collection.clearName writes_table collections (save)'), hooks.show());
  assert.ok(askDb('slice', 'BaseModel.recordDelete').has('writes_table', 'BaseModel.insertEvent writes_table events (insert)'));
});

test('an event a base model hook names after the table, only for a change that asks for it, and the processors that take it', () => {
  // destroyWithCtx turns event.publish on: the write says so. insertEvent records `${this.eventNamespace ?? this.tableName}.delete`:
  // the hook publishes it only for a change that asks for it.
  const b = dbBrief('POST /collections.delete');
  assert.ok(b.does.has('writes_table', 'writes_table collections (delete; model Collection; sets publish)'), b.show());
  const hook = askDb('slice', 'BaseModel.recordDelete');
  assert.ok(hook.has('publishes', 'BaseModel.recordDelete publishes collections.delete (models Collection; named; only publish;', { how: 'a model hook', file: 'apps/sequelize/src/models/base/BaseModel.ts', line: 25 }), hook.show());
  // The processors that take it: one by the lines of its case in the switch, one for every event (applicableEvents = ['*']).
  const taken = askDb('neighbours', 'collections.delete');
  assert.ok(taken.has('handles_event', 'CollectionProcessor.perform handles_event collections.delete (lines 10, 12)', { file: 'apps/sequelize/src/processors/CollectionProcessor.ts' }), taken.show());
  assert.ok(taken.has('handles_event', /WebhookProcessor\.perform handles_event collections\.delete \(.*every\)/), taken.show());
  // The code under that case marks stars (line 11); revisions are deleted under the case of another event (line 15).
  const perform = askDb('slice', 'CollectionProcessor.perform');
  assert.ok(perform.has('writes_table', 'CollectionProcessor.perform writes_table stars (soft delete;', { line: 11, conditional: true }) && perform.has('writes_table', 'CollectionProcessor.perform writes_table revisions (delete)', { line: 15, conditional: true }), perform.show());
  // NOT SERVED: the walk from the event narrowed to its own case (stars, not revisions, for collections.delete). The
  // lines of the case are given; what is under them has to be read off the line numbers. The same documented limit as a switch.
  // NOT SERVED: the event and its processors in the route's own brief: `brief 'POST /collections.delete'` stops at the
  // write, and the hooks that run with it (and so the event) are reached through the table.
  // saveWithCtx(ctx, { name: 'archive' }) names the event; a case with nothing under it falls through to the next.
  const a = dbBrief('POST /collections.archive');
  assert.deepEqual(a.does.pick('writes_table').map(i => i.detail), ['save; event archive; model Collection; sets publish'], a.show());
  assert.ok(askDb('neighbours', 'collections.archive').has('handles_event', 'CollectionProcessor.perform handles_event collections.archive (lines 13, 16)'));
  // A plain save asks for no event.
  assert.deepEqual(dbBrief('POST /collections.touch').does.pick('writes_table').map(i => i.detail), ['save']);
});

test('Bookshelf models, a controller object reached through a package wrapper, and model hooks only for changes made through the model', () => {
  const b = dbBrief('DELETE /api/notes/{}');
  // http(api.notes.destroy): the getter hands require('./notes') to a package that is not installed; its query runs.
  assert.ok(b.does.has('writes_table', 'notes.destroy.query writes_table notes (delete)', { how: 'Bookshelf', file: 'apps/bookshelf/src/api/notes.js', line: 9 }), b.show());
  assert.ok(b.does.has('writes_table', 'Note.destroy writes_table comments (update)', { how: 'Knex', file: 'apps/bookshelf/src/models/note.js', line: 14 }), b.show());
  // The model's hook on a delete; knex(...).update() does not go through the model of comments, whose hook is for a save made through it.
  assert.ok(askDb('neighbours', 'Note.onDestroying').has('watches_table', 'Note.onDestroying watches_table notes (events delete; hook)', { how: 'Bookshelf', line: 7 }));
  assert.ok(askDb('neighbours', 'Comment.onSaving').has('watches_table', 'Comment.onSaving watches_table comments (events insert, update; hook)', { how: 'Bookshelf' }));
  assert.ok(!b.items.some(i => /Comment\.onSaving/.test(said(i))), b.show());
  // this.models.Note, with the models handed to the constructor.
  const s = dbBrief('NotesService.removeAll');
  assert.ok(s.does.has('writes_table', 'NotesService.removeAll writes_table notes (delete)', { how: 'Bookshelf' }), s.show());
});

test('a paranoid Sequelize model only marks rows as deleted', () => {
  const s = dbBrief('POST /stars.delete');
  assert.deepEqual(s.does.pick('writes_table').map(i => [i.dst, i.detail, i.how]), [['stars', 'soft delete; soft a paranoid Sequelize model', 'Sequelize']], s.show());
});

test('commands a repository names in its own .git/config or hooks never run: fsmonitor, filters, diff drivers, hooks', () => {
  const dir = project('git-config');
  const marker = join(work, 'git-config-ran.txt');
  const git = (...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  const plant = what => `sh -c 'echo ${what} >> "${marker.replace(/\\/g, '/')}"; cat'`;
  git('config', 'core.fsmonitor', plant('fsmonitor'));
  git('config', 'diff.external', plant('external-diff'));
  git('config', 'diff.planted.textconv', plant('textconv'));
  git('config', 'filter.planted.clean', plant('clean'));
  git('config', 'filter.planted.smudge', plant('smudge'));
  writeFileSync(join(dir, '.gitattributes'), '*.ts diff=planted filter=planted\n');
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(dir, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\necho hook >> "${marker.replace(/\\/g, '/')}"\n`, { mode: 0o755 });
  // Set up with the planted commands off, so only the tool's own git calls count.
  spawnSync('git', ['-C', dir, '-c', 'core.fsmonitor=false', '-c', 'filter.planted.clean=', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'more'], { encoding: 'utf8' });
  spawnSync('git', ['-C', dir, '-c', 'core.fsmonitor=false', '-c', 'filter.planted.clean=', 'add', '.gitattributes'], { encoding: 'utf8' });
  spawnSync('git', ['-C', dir, '-c', 'core.fsmonitor=false', '-c', 'filter.planted.clean=', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'attributes'], { encoding: 'utf8' });
  rmSync(marker, { force: true });
  // Read, change a file, and ask: the freshness check, the history and a second read all run git.
  assert.equal(run(dir, 'index', '.', '--force').status, 0);
  appendFileSync(join(dir, 'lib', 'reviews.ts'), '\nexport const planted = 1;\n');
  assert.equal(run(dir, 'brief', 'deleteReview', '--history').status, 0);
  assert.equal(run(dir, 'index', '.').status, 0);
  assert.equal(run(dir, 'brief', 'deleteReview', '--history').status, 0);
  assert.ok(!existsSync(marker), existsSync(marker) ? readFileSync(marker, 'utf8') : '');
});

test('brief says when the code it names last changed: the commit and its subject with people masked, never who made it', () => {
  const dir = project('history');
  const as = (name, mail) => (...a) => spawnSync('git', ['-C', dir, '-c', `user.name=${name}`, '-c', `user.email=${mail}`, ...a], { encoding: 'utf8' });
  const file = join(dir, 'lib', 'reviews.ts');
  writeFileSync(file, readFileSync(file, 'utf8').replace('return prisma.review.delete(', 'return await prisma.review.delete('));
  as('Planted Person', 'planted.person@example.com')('commit', '-q', '-am', 'Merge pull request #12 from plantedlogin/fix-delete');
  writeFileSync(file, readFileSync(file, 'utf8').replace('deleteMany({ where: { reviewId } });', 'deleteMany({ where: { reviewId } }); // votes go first'));
  as('Planted Person', 'planted.person@example.com')('commit', '-q', '-am', 'Keep votes for jane.planted@example.com, thanks @plantedhandle');
  const sha = as('t', 't@example.com')('rev-parse', '--short=7', 'HEAD').stdout.trim();
  // The last commits that changed it are given when asked for (--history), newest first: each with its short id, its
  // date, its subject with people masked, and the file as it is named now.
  const lately = d => {
    const r = run(d, 'brief', 'deleteReview', '--history', '--json');
    assert.equal(r.status, 0, r.stderr);
    const part = JSON.parse(r.stdout).depends_on_it;
    return { out: r.stdout, notes: part.notes, items: part.items.filter(i => i.section === 'changed lately').map(i => [i.rel, i.dst, i.detail, i.file, i.when]) };
  };
  let h = lately(dir);
  assert.equal(h.items.length, 3, JSON.stringify(h.items));
  assert.deepEqual([h.items[0][0], h.items[0][2], h.items[0][3]], ['commit', 'changed deleteReview', 'lib/reviews.ts']);
  assert.match(h.items[0][1], new RegExp(`^${sha} \\d{4}-\\d\\d-\\d\\d "Keep votes for \\[masked\\], thanks @\\[masked\\]"$`));
  assert.match(h.items[0][4], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/, 'the commit\'s own date and offset, beside the statement');
  assert.match(h.items[1][1], /^[0-9a-f]{7} \d{4}-\d\d-\d\d "Merge pull request #12"$/);
  assert.doesNotMatch(h.out, /planted|Planted/);
  const text = run(dir, 'brief', 'deleteReview', '--history').stdout;
  assert.match(text, new RegExp(`\\nchanged lately \\(3\\)\\n  commit ${sha} \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:Z|[+-]\\d\\d:\\d\\d) "Keep votes for \\[masked\\], thanks @\\[masked\\]" \\(changed deleteReview\\)  lib/reviews\\.ts:\\d+`), text);
  assert.doesNotMatch(text, /planted|Planted/);
  // Not asked for: not given.
  assert.ok(!JSON.parse(run(dir, 'brief', 'deleteReview', '--json').stdout).depends_on_it.items.some(i => i.section === 'changed lately'));

  // A commit that only takes a line out is a change too; so is one found under the name the file had before a move.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\n  if \(process\.env\.KEEP_DELETED\)[^\n]*/, ''));
  as('t', 't@example.com')('commit', '-q', '-am', 'Drop the keep switch (REV-42)');
  const dropped = as('t', 't@example.com')('rev-parse', '--short=7', 'HEAD').stdout.trim();
  as('t', 't@example.com')('mv', 'lib/reviews.ts', 'lib/review-store.ts');
  as('t', 't@example.com')('commit', '-q', '-m', 'Move the review store');
  h = lately(dir);
  assert.match(h.items[0][1], new RegExp(`^${dropped} \\d{4}-\\d\\d-\\d\\d "Drop the keep switch \\(REV-42\\)"$`), JSON.stringify(h.items));
  assert.ok(h.items.every(i => i[3] === 'lib/review-store.ts') && h.items.some(i => i[1].startsWith(sha)), JSON.stringify(h.items));
  const file2 = join(dir, 'lib', 'review-store.ts');

  // Not committed yet: said first, and nothing about the person.
  writeFileSync(file2, readFileSync(file2, 'utf8').replace('// votes go first', '// votes go first, always'));
  h = lately(dir);
  assert.deepEqual(h.items[0].slice(0, 4), ['not committed yet', 'deleteReview', undefined, 'lib/review-store.ts'], JSON.stringify(h.items));
  assert.doesNotMatch(h.out, /planted|Planted/);

  // A clone with one commit has no history to read: no commit is given, and that is said.
  const shallow = join(work, 'history-shallow');
  spawnSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, shallow]);
  assert.equal(run(shallow, 'index', '.').status, 0);
  h = lately(shallow);
  assert.deepEqual(h.items, []);
  assert.ok(h.notes.includes('git has no commit that changed these lines.'), JSON.stringify(h.notes));
});
