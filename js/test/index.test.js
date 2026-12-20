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
// Reads in the background are turned off, so a test sees the store it made; one test turns them on.
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' } });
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
  // The store is put together from the readers' own files (here one: the JavaScript reader's), and says which reader each row came from.
  assert.match(r.stdout, /\n5\n?$/);
  assert.ok(existsSync(ctx('parts', 'js.db')), "the reader's own file is kept");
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
  // The update runs only when KEEP_DELETED is set: said as a change it can make.
  assert.match(said, /It deletes rows from ReviewVote and review\. Depending on conditions in the code \(an if, \?: or \?\. on the way\), it can also change rows in the table review\./);
  assert.match(said, /deleteReview also reads the setting KEEP_DELETED\./);
  assert.match(said, /deleteReview is also called by closeShop\./);
  // Each table on its own line, at the line of this work that changes it (`brief <table>` gives where it is declared).
  assert.match(r.stdout, /\n  table +ReviewVote: deletes +apps\/reviews\/lib\/reviews\.ts:9\n/);
  assert.match(r.stdout, /\n  table +review: changes, deletes +apps\/reviews\/lib\/reviews\.ts:10\n/);
  assert.match(r.stdout, /\n  page +ReviewDeleteButton \(likely\) /);
  const j = JSON.parse(run(shop, 'brief', 'deleteReview', '--json').stdout);
  assert.ok(j.items.some(i => i.what === 'from' && i.name === 'DELETE /api/reviews/[reviewId]'));
  assert.equal(run(shop, 'brief', 'KEEP_DELETED').status, 1);
  // A page: what people can send from it.
  r = run(shop, 'brief', 'GET /reviews/{}');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.replace(/\s+/g, ' '), /A page people open in the browser\. getApiUrl also reads the setting NEXT_PUBLIC_API_URL\. From it people can send DELETE \/api\/reviews\/\{\} \(all likely: matched by the end of the address/);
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

  const r = run(shop, 'link', '../payments', '../billing', '--no-ask');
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

test('C# code with no .NET reader on the machine is said to be unread, and the rest is read', () => {
  const dir = mixedRepo('mixed-no-reader');
  const r = withReader(dir, 'none', 'index', '.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Not read: the C# and Visual Basic code here, because the \.NET reader was not found on this machine/);
  assert.match(r.stdout, /What is in \.ctx\/ is the rest of the repository only/);
  const meta = k => withReader(dir, 'none', 'sql', `select value from meta where key = '${k}'`).stdout;
  assert.match(meta('engine'), /\njs\n?$/);
  assert.match(meta('not_read'), /"engine":"dotnet"/);
  assert.deepEqual(readdirSync(join(dir, '.ctx', 'parts')), ['js.db']);
  // Said again by every index until the code is read: never "up to date" with code left unread.
  assert.doesNotMatch(withReader(dir, 'none', 'index', '.').stdout, /^Nothing changed/);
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
  assert.deepEqual(readdirSync(join(dir, '.ctx', 'parts')).sort(), ['dotnet.db', 'js.db']);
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
  const dotnetPart = () => readFileSync(join(dir, '.ctx', 'parts', 'dotnet.db'));
  const before = dotnetPart(), beforeTime = statSync(join(dir, '.ctx', 'parts', 'dotnet.db')).mtimeMs;
  appendFileSync(join(dir, 'web', 'src', 'client.ts'), 'export const more = () => fetch("http://desk.internal/api/reports/all");\n');
  const again = withReader(dir, dotnetReader, 'index', '.');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stdout, /Reading the \.NET code/);
  assert.deepEqual(dotnetPart(), before);
  assert.equal(statSync(join(dir, '.ctx', 'parts', 'dotnet.db')).mtimeMs, beforeTime);
  assert.match(sql("select count(*) from entities where engine like '%dotnet%' and name = 'ProjectsClient'"), /\n1\n?$/);
  assert.match(sql("select name from entities where name = 'more'"), /more/);
  // And a change to C# alone reads only the .NET code again.
  const jsBefore = statSync(join(dir, '.ctx', 'parts', 'js.db')).mtimeMs;
  appendFileSync(join(dir, 'services', 'desk', 'Program.cs'), 'public class Added { }\n');
  const third = withReader(dir, dotnetReader, 'index', '.');
  assert.match(third.stdout, /Reading the \.NET code/);
  assert.equal(statSync(join(dir, '.ctx', 'parts', 'js.db')).mtimeMs, jsBefore);
  assert.match(sql("select name from entities where name = 'Added'"), /Added/);
  assert.match(sql("select name from entities where name = 'more'"), /more/);
  assert.match(withReader(dir, dotnetReader, 'index', '.').stdout, /^Nothing changed since the last read/);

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
const briefOf = (...q) => {
  const r = run(apis(), 'brief', ...q, '--json');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const j = JSON.parse(r.stdout);
  return { ...j, has: (what, name) => j.items.some(i => i.what === what && (name instanceof RegExp ? name.test(i.name) : i.name === name)) };
};

test('Koa: routes with no leading slash, mounted under a prefix, with their own handler and middleware', () => {
  const b = briefOf('POST /api/documents.delete');
  assert.equal(b.title, 'Deleting a document');
  assert.match(b.text, /Before it runs, auth checks the request\./);
  assert.ok(b.has('check', 'auth()') && b.has('before', 'transaction()'));
  assert.ok(b.has('refuses', '"The confirmation code was incorrect" when code !== ctx.state.user.deleteCode'));
  // The handler is the route's own function, not the whole file: the other route's work is not in it.
  assert.ok(b.has('does', 'removeDocument') && !b.has('does', 'listDocuments'));
  // config.get('a:b') from the repository's config module is a setting.
  assert.ok(b.has('setting', 'documents:keepDeleted'), JSON.stringify(b.items));
  // A base store's `/${this.apiEndpoint}.delete`, read for each store that extends it: pluralize(lowerFirst(Document.modelName)).
  assert.match(b.text, /^Store\.delete for DocumentsStore sends this request\. DocumentsStore\.remove calls it\./);
  // A store whose actions leave delete out sends nothing from there, and a guess nothing here answers is not kept.
  const store = briefOf('Store.delete');
  assert.ok(!/revisions/.test(store.text + JSON.stringify(store.items)), store.text);
});

test('Express: apps made by a wrapper of the repository, mounted lazily under a path kept in another module', () => {
  const del = briefOf('DELETE /blog/api/admin/posts/{}');
  assert.equal(del.title, 'Deleting a post');
  assert.ok(del.has('route', 'DELETE /blog/api/admin/posts/:id') && del.has('check', 'authAdmin'));
  // The handler is an object a pipeline runs: said as unknown, not filled with what the file that maps routes calls.
  assert.match(del.text, /Its handler, http\(api\.posts\.destroy\), is not code the reader could follow/);
  assert.doesNotMatch(del.text, /found no table/);
  // The client's wrapper sets area: 'admin' over the default its helper reads with const { area = 'content' } = options.
  assert.ok(del.items.some(i => /deletePost/.test(i.name)), JSON.stringify(del.items));
  const up = briefOf('POST /blog/api/admin/uploads');
  assert.equal(up.title, 'Creating an upload');
  // buffer.toString('utf8') is not a table.
  assert.ok(!up.items.some(i => /utf8/.test(i.name)));
});

test('NestJS: guards on the controller and middleware a module applies, with what they refuse', () => {
  const del = briefOf('DELETE /api/notes/{}');
  assert.match(del.text, /Before it runs, AuthMiddleware, ApiKeyGuard, TokenGuard and AdminGuard check the request\. It refuses the request with NOTE_LOCKED, "admins only", TOKEN_MISSING and 1 more\./);
  // An event it emits, and the listener @OnEvent names.
  assert.match(del.text, /It emits the event note\.removed, which NoteAuditListener\.record handles\./);
  assert.ok(del.has('handled', 'NoteAuditListener.record: on note.removed'), JSON.stringify(del.items));
  // A Nest config key, with the environment variable registerAs reads it from.
  assert.ok(del.has('setting', 'auth.secret (AUTH_JWT_SECRET)'), JSON.stringify(del.items));
  assert.ok(del.items.some(i => i.what === 'check' && i.name === 'TokenGuard' && i.file === 'apps/nest/src/token.guard.ts'));
  assert.ok(del.has('refuses', "NOTE_LOCKED when id === 'locked'"));
  // @RequireAdmin() is the repository's own decorator: applyDecorators(UseGuards(AdminGuard)).
  assert.ok(del.items.some(i => i.what === 'check' && i.name === 'AdminGuard' && i.file === 'apps/nest/src/admin.guard.ts'));
  // The module applies its middleware to DELETE notes/:id only, and the method its own guard.
  const get = briefOf('GET /api/notes/{}');
  assert.ok(get.has('check', 'TokenGuard') && !get.has('check', 'AuthMiddleware') && !get.has('check', 'AdminGuard'));
  // The global ValidationPipe checks the body against its class's rules (not @IsOptional).
  const add = briefOf('POST /api/notes');
  assert.match(add.text, /The ValidationPipe checks the body against CreateNoteDto \(title: IsNotEmpty\(\), MaxLength\(200\)\) first\./);
  assert.ok(add.items.some(i => i.what === 'check' && i.name === 'CreateNoteDto: title: IsNotEmpty(), MaxLength(200)' && i.file === 'apps/nest/src/create-note.dto.ts'), JSON.stringify(add.items));
  // A mail client a constructor makes: said as what it does.
  assert.match(add.text, /It sends email with nodemailer \(MailService\.noteAdded\)\./);
  // Sent in a helper other mails use too: named with the function of this work that calls it.
  assert.ok(add.items.some(i => i.what === 'mail' && i.name === 'transporter.sendMail in MailService.send, from MailService.noteAdded' && i.file === 'apps/nest/src/mail.service.ts'), JSON.stringify(add.items));
  // A job it queues on a queue @InjectQueue names, and the @Processor method that runs it.
  assert.match(add.text, /It queues the job mail: welcome to run later, which MailProcessor\.welcome runs\./);
  assert.ok(add.has('runs', 'MailProcessor.welcome: runs mail: welcome'), JSON.stringify(add.items));
  // Middleware with a plain name that answers a request it cannot read is a check; one that answers a preflight is not. 'stickers/*path' covers stickers/:id.
  const tag = briefOf('DELETE /api/stickers/{}');
  assert.ok(tag.has('check', 'RequestContextMiddleware') && tag.has('before', 'PreflightMiddleware'), JSON.stringify(tag.items));
  // The application's own settings service: get('STICKER_ARCHIVE_BUCKET') is a setting, not the work.
  assert.ok(tag.has('setting', 'STICKER_ARCHIVE_BUCKET') && !tag.has('does', 'AppConfigService.get'), JSON.stringify(tag.items));
});

test('NestJS: a method no route reaches, run by a GraphQL mutation with its guards and by a @Cron job', () => {
  const b = briefOf('NotesService.purgeOld');
  assert.match(b.text, /It runs when the GraphQL mutation purgeNotes \(NotesResolver\.purge\) is called\./);
  assert.match(b.text, /It runs on a schedule: NotesService\.nightly \(@Cron\('0 3 \* \* \*'\)\)\./);
  // The class's guards run before the method's own.
  assert.match(b.text, /On the GraphQL mutation purgeNotes, TokenGuard and AdminGuard check the request first\./);
  assert.ok(b.items.some(i => i.what === 'entry' && i.name === 'the GraphQL mutation purgeNotes (NotesResolver.purge)' && i.file === 'apps/nest/src/notes.resolver.ts'), JSON.stringify(b.items));
  assert.ok(b.has('entry', /^NotesService\.nightly, on a schedule/), JSON.stringify(b.items));
  // The front end that sends that mutation: a gql`` document with an alias, and a generated JSON one behind a generated hook.
  assert.match(b.text, /In this repository, AdminPanel and PurgeButton send the mutation purgeNotes\./);
  assert.ok(b.items.some(i => i.what === 'sender' && i.name === 'PurgeButton: mutation purgeNotes' && i.file === 'apps/notes-web/src/components/PurgeButton.tsx'), JSON.stringify(b.items));
});

test("NestJS: AuthGuard('name') runs the Passport strategy of that name, also through a guard that extends it", () => {
  const refresh = briefOf('POST /api/sessions/refresh');
  assert.ok(refresh.items.some(i => i.what === 'check' && i.name === "AuthGuard('jwt-refresh'): JwtRefreshStrategy.validate" && i.file === 'apps/nest/src/jwt.strategy.ts'), JSON.stringify(refresh.items));
  assert.match(refresh.text, /It also reads the settings auth\.refreshSecret \(AUTH_REFRESH_SECRET\) and API_KEY_REQUIRED\./);
  assert.doesNotMatch(refresh.text, /also runs from/, 'guards that run before every route are not shared work');
  assert.match(refresh.text, /It refuses the request with UnauthorizedException\./);
  // A guard and an interceptor set for the whole application (APP_GUARD, APP_INTERCEPTOR), and a decorator a guard reads.
  assert.ok(refresh.items.some(i => i.what === 'check' && i.name === 'ApiKeyGuard' && i.file === 'apps/nest/src/api-key.guard.ts'), JSON.stringify(refresh.items));
  assert.ok(refresh.has('before', 'AuditInterceptor') && refresh.has('setting', 'API_KEY_REQUIRED'), JSON.stringify(refresh.items));
  assert.match(refresh.text, /It is marked with RequirePermissions\('session:refresh'\)\./);
  assert.ok(refresh.has('marked', "RequirePermissions('session:refresh')"));
  const out = briefOf('DELETE /api/sessions/current');
  assert.match(out.text, /auth\.refreshSecret \(AUTH_REFRESH_SECRET\)/);
  // Steps a reader looks for: a token made, a password checked in a package.
  assert.match(refresh.text, /Along the way it makes or revokes a token \(generateAuthTokens\)\./);
  assert.match(out.text, /Along the way it hashes or checks a password \(bcryptjs\.compare\)\./);
  assert.ok(out.has('password', 'bcryptjs.compare in SessionsController.signOut'), JSON.stringify(out.items));
});

test('Express: middleware runs its code, passport.authenticate runs the strategy, and Joi or express-validator rules are said', () => {
  const create = briefOf('POST /v1/users');
  assert.match(create.text, /Before it runs, auth and validate check the request\./);
  assert.match(create.text, /validate checks the body against userValidation\.createUser \(email: string, required, email; password: string, required, min\(8\); role: string, required, valid\('user', 'admin'\)\) first\./);
  assert.ok(create.items.some(i => i.what === 'check' && i.name === "auth('manageUsers')" && i.file === 'apps/expressauth/src/middlewares/auth.js'), JSON.stringify(create.items));
  // auth() calls passport.authenticate('jwt'): the strategy's verify function refuses, and its options read the secret.
  assert.ok(create.has('refuses', '"Invalid token type" when payload.type !== \'access\''), JSON.stringify(create.items));
  assert.ok(create.has('setting', 'JWT_SECRET') && create.has('setting', 'JWT_ROTATION'), JSON.stringify(create.items));
  const remove = briefOf('DELETE /v1/users/{}');
  assert.match(remove.text, /validate checks the path against userValidation\.deleteUser \(userId: string, required\) first\./);
  // deleteUserById only hands the work on, and ensureNotAdmin is the module's own helper: three calls in, still the route's.
  assert.match(remove.text, /It runs the check ensureNotAdmin\. It refuses the request with "Admins cannot be deleted" \(403\)/);
  assert.ok(remove.has('refuses', '"Admins cannot be deleted" (403) when userId === \'admin\''), JSON.stringify(remove.items));
  // Server templates send it: a Pug form through method-override (?_method=DELETE), named with the route that renders it,
  // and an EJS form with a hidden _method input. A GET form counts when it names where it goes.
  assert.match(remove.text, /^2 places send this request: apps\/expressauth\/src\/views\/account\.pug \(shown by GET \/v1\/users\/account\) and apps\/expressauth\/src\/views\/partials\/signup\.ejs\./);
  assert.match(create.text, /^apps\/expressauth\/src\/views\/partials\/signup\.ejs sends it when its form is submitted\./);
  assert.match(remove.text, /Along the way it pushes a notification to devices \(web-push\.sendNotification\) and clears cached data \(invalidateUserCache\)\./);
  assert.ok(run(apis(), 'callers', 'GET /v1/users/search').stdout.includes('apps/expressauth/src/views/account.pug'));
  const login = briefOf('POST /v1/users/login');
  assert.ok(login.items.some(i => i.what === 'check' && i.name === "passport.authenticate('local', { session: false }): checkPassword" && i.file === 'apps/expressauth/src/app.js'), JSON.stringify(login.items));
  assert.match(login.text, /express-validator checks the body \(email: isEmail, normalizeEmail; password: isLength\) first\./);
  assert.ok(!login.items.some(i => i.what === 'before'), 'the express-validator chains are rules, not middleware: ' + JSON.stringify(login.items));
  // A handler that stops before its work: a redirect returned under an if; one not returned goes on, and is not a stop.
  const account = briefOf('GET /v1/users/account');
  assert.match(account.text, /It can stop before its work, with a redirect to \/login\./);
  assert.ok(account.has('stops', "a redirect to /login: res.redirect('/login') when !req.user"), JSON.stringify(account.items));
  assert.ok(!account.items.some(i => i.name.includes('/account/edit')), JSON.stringify(account.items));
});

test('Express app-wide checks, template forms and links, validation calls, named model hooks and Passport sign-in', () => {
  const join = briefOf('POST /join');
  // A form with no action posts to the page it is on.
  assert.match(join.text, /^apps\/join\/src\/views\/account\/join\.pug \(shown by GET \/join\) sends it when its form is submitted\./);
  // app.use(limiter) and an inline function calling lusca.csrf() run before every route registered after them; xssProtection only sets a header.
  assert.match(join.text, /Before it runs, limiter and lusca\.csrf check the request\./);
  assert.ok(join.has('check', 'limiter (rateLimit)') && join.items.some(i => i.name === 'limiter (rateLimit)' && i.line === 10), JSON.stringify(join.items));
  assert.ok(join.has('check', 'lusca.csrf() (not on every path)'), JSON.stringify(join.items));
  assert.ok(!briefOf('GET /health').items.some(i => i.what === 'check'), 'a route registered before app.use(limiter) does not go through it');
  // A validation call is said with what its result does, as read: here a later test of the errors it records returns.
  assert.ok(join.has('check', 'validator.isEmail(req.body.email) in POST /join, can stop at line 25') && join.has('check', 'mailChecker.isValid(req.body.email) in POST /join, can stop at line 30'), JSON.stringify(join.items));
  assert.match(join.text, /It checks values with mailChecker\.isValid, validator\.isEmail and validator\.isLength, and the request can stop on the result\./);
  // A stop inside the try around the handler's body.
  assert.ok(join.has('stops', "a redirect to /join: res.redirect('/join') when !mailChecker.isValid(req.body.email)"), JSON.stringify(join.items));
  // module.exports = mongoose.model(...): the module is the model; its pre('save') hooks by their function names.
  assert.match(join.text, /It changes rows in the table joiners\./);
  assert.match(join.text, /The model also runs the hooks (updateGravatar and hashPassword|hashPassword and updateGravatar) on the table joiners\./);
  // Every function of this work that sends mail; the mail senders are not said again as other work.
  assert.match(join.text, /It sends email with nodemailer \(sendLoginLink and sendWelcome\)\./);
  // settings.mail.from, which the config module sets from process.env.MAIL_FROM.
  assert.ok(join.has('setting', 'MAIL_FROM'), JSON.stringify(join.items));
  assert.doesNotMatch(join.text, /hands work to/);
  assert.ok(join.has('sign-in', 'req.logIn in postJoin'), JSON.stringify(join.items));
  // A link to /profile/unlink/github goes to GET /profile/unlink/{}; a stylesheet is not a link.
  const unlink = briefOf('GET /profile/unlink/{}');
  assert.match(unlink.text, /^apps\/join\/src\/views\/account\/profile\.pug \(shown by GET \/profile\) sends it when its link is followed\./);
  // invariant(req.user, '…') stops the work when the condition does not hold.
  assert.ok(unlink.has('check', "invariant(req.user, 'Sign in first.') in GET /profile/unlink/:provider, can stop at line 51"), JSON.stringify(unlink.items));
  // this.mailer = getMailer() in the constructor: the client getMailer returns, and the setting it reads when the class is made.
  const notify = briefOf('POST /notify');
  assert.match(notify.text, /It sends email with nodemailer \(Notifier\.send\)\./);
  assert.ok(notify.has('setting', 'NOTIFY_SMTP_PORT'), JSON.stringify(notify.items));
  const remove = briefOf('POST /profile/delete');
  assert.match(remove.text, /It deletes rows from the table joiners\. Beside that it hands work to purgeJoinerHistory\./);
  assert.match(remove.text, /Along the way it signs the user in or out \(req\.logout and req\.session\.destroy\)\./);
});

test('An oazapfts client sends requests; events and jobs of decorators the project writes itself', () => {
  const remove = briefOf('DELETE /api/photos');
  // fetchText('/photos', json({ method: 'DELETE' })) on the base /api, and the code that hands the client function on as a value.
  assert.match(remove.text, /^deletePhotos sends this request\. deletePhotosMutation calls it, from handleTrash\./);
  assert.ok(run(apis(), 'callers', 'GET /api/photos/{}').stdout.includes('getPhoto'));
  // emit(force ? 'PhotoDeleteAll' : 'PhotoTrashAll'): either event; @OnEvent({ name }) listens, @OnJob({ name }) runs what queue({ name }) queues.
  assert.match(remove.text, /It emits the events PhotoDeleteAll and PhotoTrashAll, which TrashService\.onPhotosDelete handles\. On PhotoDeleteAll, TrashService\.onPhotosDelete queues the job PhotoEmptyTrash, which TrashService\.handleEmptyTrash runs later\./);
  // A job nothing here runs is not said as one.
  assert.doesNotMatch(remove.text, /PhotoOrphan/);
  const deletion = briefOf('PhotoService.handlePhotoDeletion');
  assert.match(deletion.text, /^It runs the job PhotoDelete, which TrashService\.handleEmptyTrash queues\./);
  // env.PHOTO_BUCKET of createEnv: the setting, where it is used.
  assert.ok(deletion.has('setting', 'PHOTO_BUCKET'), JSON.stringify(deletion.items));
  assert.match(briefOf('TrashService.onPhotosDelete').text, /^It runs on the event PhotoDeleteAll, which PhotoService\.deleteAll emits\./);
});

test('Express with a base service: the inline handler before a shared responder, overrides of this.x(), and a table named when it runs', () => {
  // router.delete('/users/:pk', asyncHandler(async (req, res, next) => {...; next(); }), respond): the inline code is the handler.
  const users = briefOf('DELETE /api/users/{}');
  assert.match(users.text, /It runs the check validateRemainingAdmins\. It refuses the request with "Cannot remove the last admin user"\. The work runs through UsersService\.deleteMany\./);
  assert.match(users.text, /It deletes rows from the table app_sessions\. It also deletes rows from a table named only when it runs \(trx\(this\.collection\) in ItemsService\.deleteMany\)\./);
  assert.ok(!users.items.some(i => /exportToFile|Nothing to export|respond/.test(i.name)), JSON.stringify(users.items));
  // An override that does not call super replaces the base method: its table is said, the base one is not.
  const memos = briefOf('DELETE /api/memos/{}');
  assert.ok(memos.has('table', 'app_notes: changes'), JSON.stringify(memos.items));
  assert.doesNotMatch(memos.text, /named only when it runs/);
});

test('tRPC: procedures under their router path, the client call that sends one, and rows deleted with a row', () => {
  const b = briefOf('POST /api/trpc/team.delete');
  assert.match(b.text, /^DeleteTeam sends this request\. Before it runs, authedProcedure checks the request\./);
  assert.ok(b.has('refuses', '"Invalid team ID" (BAD_REQUEST) when !input.teamId'));
  assert.ok(b.has('table', 'Team: deletes') && b.has('cascade', 'Member: deleted with Team') && b.has('set null', 'Invite.team: emptied when deleting Team'));
  assert.match(b.text, /the database also deletes the rows that belong to it in the table Member, and empties the link to it in Invite\./);
  assert.doesNotMatch(b.text, /also called by/, 'the router that lists it does not call it');
  const list = run(apis(), 'find', 'GET /api/trpc/team.member.list');
  assert.match(list.stdout, /GET \/api\/trpc\/team\.member\.list/);
});

test('a request sent through helpers that take their options apart, to a base address only known when it runs', () => {
  const b = briefOf('DELETE /rest/workflows/{}');
  // makeRestApiRequest -> request -> requestResponse: const { method, endpoint } = config, then axios.request({ url: endpoint }).
  assert.match(b.text, /^deleteWorkflow in useWorkflowsStore likely sends this request: matched by the end of the address/);
  assert.ok(b.items.some(i => i.what === 'from' && i.name === 'deleteWorkflow in useWorkflowsStore (likely)' && i.file === 'apps/editor/src/stores/workflows.ts'), JSON.stringify(b.items));
});

test("the repository's own API client, and requests written as objects for a helper to send", () => {
  // client.post('/projects.archive'): ApiClient sends what it is given, through fetch wrapped twice.
  const archive = briefOf('POST /api/v2/projects.archive');
  assert.match(archive.text, /^archiveProject likely sends this request: matched by the end of the address/);
  // createMutation({ method: 'DELETE', path: id => `/tags/${id}/` }), and the page that uses the hook.
  const del = briefOf('DELETE /api/v2/tags/{}');
  assert.match(del.text, /^useDeleteTag likely sends this request: matched by the end of the address, as its start is only known when it runs\. TagRow calls it\./);
  // Two routes end with /tags: the one under the start the client's other calls have.
  const add = briefOf('POST /api/v2/tags');
  assert.ok(add.has('from', 'useAddTag (likely)'), JSON.stringify(add.items));
  assert.ok(!briefOf('POST /members/api/tags').items.some(i => i.what === 'from'));
  assert.ok(briefOf('GET /api/v2/tags').has('from', 'useBrowseTags (likely)'));
});

test('ts-rest: the contract gives the address, the implementation the handler and its wrapper', () => {
  const b = briefOf('DELETE /api/v1/documents/{}');
  assert.ok(b.has('route', 'DELETE /api/v1/documents/:id') && b.has('check', 'withApiToken'));
  assert.ok(b.has('refuses', '"Document not found" when !params.id'));
});

test('SvelteKit: $lib imports, an API helper that takes the address, and a form action', () => {
  const b = briefOf('POST /login');
  assert.match(b.text, /^The page \/login sends it when its form is submitted\./);
  assert.ok(b.has('calls', 'POST https://api.example.com/api/users/login') && b.has('refuses', 'fail(401) when body.errors'));
  assert.doesNotMatch(b.text, /Tables are read only/, 'its data goes to the outside API');
});

test('SvelteKit: each named action on its own, the forms that send it, and the loads that get a page its data', () => {
  const del = briefOf('deleteArticle');
  assert.equal(del.title, 'Deleting an article');
  assert.match(del.text, /^ArticleMeta\.svelte, on the page \/article\/\[slug\], sends it when its form is submitted\. It refuses the request with error\(401\)\./);
  assert.ok(del.has('route', 'POST /article/[slug]?/deleteArticle') && del.has('calls', 'DELETE https://api.example.com/api/articles/{}'));
  assert.ok(!del.has('calls', 'POST https://api.example.com/api/articles/{}/comments'), 'only the action asked about');
  const all = briefOf('POST /article/{}');
  assert.ok(all.has('route', 'POST /article/[slug]?/createComment') && all.has('route', 'POST /article/[slug]?/deleteArticle'));
  const follow = briefOf('POST /profile/@{}');
  assert.ok(follow.has('page', '+layout.svelte'), 'a form whose use:enhance={() => ...} holds a >');
  const page = briefOf('GET /profile/@{}');
  assert.match(page.text, /^A page people open in the browser\. When it opens, the load functions of 2 layouts and the page get its data\./);
  assert.ok(page.has('calls', 'GET https://api.example.com/api/profiles/{}') && page.has('calls', 'GET https://api.example.com/api/articles?author={}'));
});

test('error answers are refusals, but not the one a catch gives; a function tells the checks on the routes that run it', () => {
  const hook = briefOf('webhook');
  assert.ok(hook.has('refuses', '"Method not allowed" (405) when req.method !== \'POST\''));
  assert.ok(hook.has('refuses', '"Billing is disabled" (500) when !IS_BILLING_ENABLED()') && hook.has('refuses', '"No signature found" (400) when !signature'));
  assert.ok(!hook.has('refuses', '"Webhook failed"'), 'a failure in a catch is not a refusal');
  assert.ok(hook.has('setting', 'FEATURE_BILLING_ENABLED'));
  const billing = briefOf('DELETE /api/billing');
  assert.ok(billing.has('refuses', '"Unauthorized" (401) when !req.headers.get(\'authorization\')'));
  assert.ok(!billing.items.some(i => i.what === 'refuses' && /204/.test(i.name)));
  const list = briefOf('POST /api/documents.list');
  assert.ok(list.has('refuses', '"Only admins can list documents" (403) when !ctx.state.user.isAdmin'));
  const remove = briefOf('removeDocument');
  assert.match(remove.text, /Before it runs, auth checks the request\./);
  assert.ok(remove.has('check', 'auth()'));
  // A helper that only returns an error answer (badRequest) refuses where it is called, with what that call says.
  const member = briefOf('DELETE /api/members/{}');
  assert.ok(member.has('refuses', '"You cannot remove yourself." (400) when params.memberId === auth.userId'), JSON.stringify(member.items));
  assert.ok(member.has('refuses', '"Unauthorized" (401) when !auth'), JSON.stringify(member.items));
  assert.ok(!member.items.some(i => i.what === 'refuses' && /Bad request/.test(i.name)), 'the helper itself refuses nothing');
  // The action a permission check asks, from a helper given a word; a function that only records the asking is no check.
  assert.ok(member.has('check', "can({ type: 'user', id: auth.userId }, actionForMethod('DELETE'), { type: 'team', id: auth.teamId })"), JSON.stringify(member.items));
  assert.ok(!member.items.some(i => i.what === 'check' && /recordAuthorizationAsked/.test(i.name)), JSON.stringify(member.items));
  // A schema handed to the helper that checks it; a check that helper runs, though every handler calls it.
  const adding = briefOf('POST /api/members');
  assert.match(adding.text, /parseRequest checks the body against createMemberSchema \(email: string, email; role: enum\) first\./);
  assert.ok(adding.has('check', 'checkAuth, in parseRequest'), JSON.stringify(adding.items));
  // A server action runs on the server when the page calls it; ensure… that makes a row is work, not a check.
  const leave = briefOf('leaveTeam');
  assert.match(leave.text, /^It is a server action: it runs on the server when LeaveTeam calls it\. It runs the check requireSession\./);
  // ensureInviteLink adds an invite only when none is found (found ?? create).
  assert.match(leave.text, /It deletes rows from the table Member\. Depending on conditions in the code \(an if, \?: or \?\. on the way\), it can also add rows to the table Invite\./);
  assert.ok(!leave.items.some(i => i.what === 'check' && /ensureInviteLink/.test(i.name)), JSON.stringify(leave.items));
  assert.match(briefOf('removeMember').text, /^It runs when the server action leaveTeam is called\./);
});

test('a route handler given to a wrapper: the wrapper runs first, and its options say whether it checks', () => {
  const post = briefOf('POST /api/billing');
  assert.match(post.text, /Before it runs, withApiWrapper checks the request\./);
  assert.ok(post.has('before', 'withMetrics') && post.has('check', "withApiWrapper({ auth: 'session', rateLimit: true })"));
  assert.ok(!post.has('does', 'withMetrics') && !post.has('does', 'withApiWrapper'), 'a wrapper is not the work');
  const get = briefOf('GET /api/billing');
  assert.doesNotMatch(get.text, /checks the request/);
  assert.ok(get.has('before', "withApiWrapper({ auth: 'none' })"));
});

test('settings read through a helper and outside services called through their client', () => {
  const b = briefOf('handleWebhook');
  assert.match(b.text, /It also reads the setting STRIPE_WEBHOOK_SECRET\. It calls the outside service stripe\./);
  assert.ok(b.items.some(i => i.what === 'service' && i.name.startsWith('stripe.webhooks.constructEvent in ')) && b.items.some(i => i.what === 'service' && i.name.startsWith('stripe.subscriptions.list in ')), JSON.stringify(b.items));
});

test('a comparison in code is not taken for a secret, unless it compares with one; a closed pipe ends the command quietly', () => {
  const b = briefOf('DELETE /api/notes/{}');
  assert.ok(b.has('refuses', 'TOKEN_MISSING when token === undefined'));
  assert.ok(b.has('refuses', "TOKEN_REVOKED when token === '[masked]'"));
  assert.doesNotMatch(run(apis(), 'sql', 'select * from edges').stdout, /revoked-by-admin/);
  const piped = spawnSync('sh', ['-c', `"${process.execPath}" "${bin}" sql "select * from edges" | head -1`], { cwd: apis(), encoding: 'utf8' });
  assert.equal(piped.stderr, '');
});

// A third workspace: one small app for each database library, read without installing any of them.
let dbDir = null;
const dbBrief = (...q) => {
  if (!dbDir) {
    dbDir = join(work, 'db');
    cpSync(join(here, 'fixtures', 'db'), dbDir, { recursive: true });
    const r = run(dbDir, 'index', '.');
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const r = run(dbDir, 'brief', ...q, '--json');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const j = JSON.parse(r.stdout);
  return { ...j, has: (what, name) => j.items.some(i => i.what === what && (name instanceof RegExp ? name.test(i.name) : i.name === name)) };
};

test('a home folder is masked, a route that starts the same way is not', async () => {
  const { text } = await import('../dist/redact.js');
  for (const [input, expected] of [
    ['built in /Users/jane/src/app and /home/ci/work', 'built in ~/src/app and ~/work'],
    ['C:\\Users\\jane\\src', '~\\src'],
    ['route    POST /Users/Password', 'route    POST /Users/Password'],
    ['GET /home/index and https://media.example/Users/Login', 'GET /home/index and https://media.example/Users/Login'],
    ['the routes /Users/{}/Items and /Users/{userId}', 'the routes /Users/{}/Items and /Users/{userId}'],
  ]) {
    assert.equal(text(input), expected);
    assert.equal(text(text(input)), expected);
  }
});

test('a switch on a parameter is followed only into the case the way in gives it, a check under a condition says it, and only shared steps that do something are other ways in', () => {
  // requireAccess({ permission: Permission.AlbumShare }) passes the permission on, taken apart and put back together,
  // to a switch three calls down: only its case runs. A permission from the request leaves every case possible.
  const dir = join(work, 'cases');
  cpSync(join(here, 'fixtures', 'cases'), dir, { recursive: true });
  assert.equal(run(dir, 'index', '.').status, 0);
  const brief = q => { const r = run(dir, 'brief', q, '--json'); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  const tablesOf = q => brief(q).items.filter(i => i.what === 'table').map(i => i.name.split(':')[0]).sort();
  assert.deepEqual(tablesOf('POST /albums/{}/share'), ['albums']);
  assert.deepEqual(tablesOf('DELETE /assets/{}'), ['partners']);
  assert.deepEqual(tablesOf('POST /check'), ['albums', 'partners', 'shared_links']);
  // A check called only under a condition is said with it.
  const add = brief('POST /users');
  assert.match(add.text, /It runs the checks checkEmail, and checkPassword only when 'password' in req\.body\./);
  assert.ok(add.items.some(i => i.what === 'check' && i.name === "checkPassword when 'password' in req.body"), JSON.stringify(add.items));
  // Another route that runs a step of this work is said when the step does something (reads a setting), not when it only builds an error.
  const also = brief('POST /sign-in').items.filter(i => i.what === 'also').map(i => i.name);
  assert.deepEqual(also, ['POST /sign-up: runs setCookie'], JSON.stringify(also));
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

test('a change made only under a condition is said as one it can make, and work let go is said apart', () => {
  const dir = join(work, 'cases');
  if (!existsSync(join(dir, '.ctx'))) { cpSync(join(here, 'fixtures', 'cases'), dir, { recursive: true }); assert.equal(run(dir, 'index', '.').status, 0); }
  const r = JSON.parse(run(dir, 'brief', 'GET /genres/{}', '--json').stdout);
  assert.match(r.text, /It adds rows to the table visits\. Depending on conditions in the code \(an if, \?: or \?\. on the way\), it can also add rows to the table genres\./);
  assert.match(r.text, /Some work runs in the background, and nothing here waits for it: GET \/genres\/:name starts refreshGenres \(setTimeout\)\./);
  assert.doesNotMatch(r.text, /stale_genres/);
  assert.ok(r.items.some(i => i.what === 'later' && i.name === 'refreshGenres, started by GET /genres/:name (setTimeout)'), JSON.stringify(r.items));
});

test('a name that fits more than one thing is given back with its candidates, and a function a wrapper made by a call is code', () => {
  const dir = join(work, 'cases');
  if (!existsSync(join(dir, '.ctx'))) { cpSync(join(here, 'fixtures', 'cases'), dir, { recursive: true }); assert.equal(run(dir, 'index', '.').status, 0); }
  // updatePage is an object exactly and Pages.updatePage by its last part: which one was meant is not known.
  const r = run(dir, 'brief', 'updatePage', '--json');
  assert.equal(r.status, 2, r.stderr);
  const asked = JSON.parse(r.stdout);
  assert.equal(asked.answer, null);
  assert.deepEqual(asked.candidates.map(x => x.name).sort(), ['Pages.updatePage', 'updatePage']);
  assert.match(run(dir, 'brief', 'updatePage').stderr, /fits more than one thing/);
  // A validation call whose result nothing takes, and one whose result is kept and not followed: said as such.
  const subscribe = JSON.parse(run(dir, 'brief', 'POST /subscribe', '--json').stdout);
  const bad = readFileSync(join(here, 'fixtures', 'cases', 'src', 'app.ts'), 'utf8').split('\n').findIndex(l => l.includes("status(400).send('bad email')")) + 1;
  assert.ok(subscribe.items.some(i => i.name.startsWith('validator.isEmail') && i.name.endsWith(`, can stop at line ${bad}`)), JSON.stringify(subscribe.items));
  const invite = JSON.parse(run(dir, 'brief', 'POST /invites', '--json').stdout);
  assert.match(invite.text, /It calls validator\.isUUID on values; what happens when the check fails was not worked out\. It calls validator\.isEmail, but does not use the result\./);
  // What the code does not say (where a call goes) is said as left open, with where it is.
  assert.match(invite.text, /Left open on this path: HTTP call whose address is not in the code\. What it leads to is not in this answer\./);
  assert.ok(invite.items.some(i => i.what === 'unknown' && i.name.startsWith('HTTP call whose address is not in the code, in POST /invites') && i.file === 'src/app.ts'), JSON.stringify(invite.items));
  // Effect.fn('poll.schedule')(function* ...): the route that calls it adds its rows.
  const b = run(dir, 'brief', 'POST /polls/{}/schedule', '--json');
  assert.equal(b.status, 0, b.stderr);
  assert.ok(JSON.parse(b.stdout).items.some(i => i.what === 'table' && i.name.startsWith('events')), b.stdout);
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
  assert.match(b.text, /It deletes rows from the table projects\. With each deleted row, the database also deletes the rows that belong to it in labels and tasks\./);
  assert.match(b.text, /The database also runs the trigger labels_audit on the table labels, which changes the table audit_log\./);
  assert.ok(b.items.some(i => i.what === 'table' && i.name === 'projects: deletes' && i.file === 'apps/knex/src/app.ts' && i.line === 11), JSON.stringify(b.items));
  assert.ok(b.has('cascade', 'labels: deleted with tasks'));
  assert.ok(dbBrief('DELETE /labels/{}').has('table', 'labels: deletes'));
  // A base service runs Knex on this.collection; the subclass names the table: super('tasks', options).
  const add = dbBrief('POST /tasks');
  // The base service's code names no table: createOne's name is what says it adds to tasks.
  assert.ok(add.has('table', 'tasks (through TasksService): adds (by name)'), JSON.stringify(add.items));
  assert.match(dbBrief('DELETE /tasks/{}').text, /It deletes rows from the table tasks\. That change is worked out from the name of the repository method it calls \(deleteOne\)\. With each deleted row, the database also deletes the rows that belong to it in the table labels\./);
});

test('a soft delete written as an update, a check that writes, and another app\'s table of the same name', () => {
  const archive = dbBrief('POST /projects/{}/archive');
  assert.match(archive.text, /It marks rows as deleted in the table projects\./);
  assert.match(archive.text, /The rows stay in the table projects: a delete only marks them as deleted \(sets deleted_at\)\./);
  // The check before the route writes: told as part of checking the request, not as the route's work.
  assert.match(archive.text, /While checking the request, it changes rows in the table sessions \(auth\)\./);
  // The Mongoose app's sessions collection is not this app's table: cited where this code writes it.
  assert.ok(archive.items.some(i => i.what === 'table' && i.name === 'sessions: changes while checking' && i.file === 'apps/knex/src/app.ts'), JSON.stringify(archive.items));
  // deleted_at set back to null, or to a value that depends on the request, is a change.
  for (const q of ['POST /projects/{}/restore', 'POST /projects/{}/toggle']) {
    const b = dbBrief(q);
    assert.ok(b.has('table', 'projects: changes'), JSON.stringify(b.items));
    assert.doesNotMatch(b.text, /deleted/);
  }
  const s = dbBrief('sessions');
  assert.match(s.text, /Code in apps\/knex also uses a collection named sessions, but its project does not use this declaration, so it may be another database's collection \(auth\)\./);
  assert.ok(!s.has('changes', /^auth/) && s.items.some(i => i.what === 'same name' && i.file === 'apps/knex/src/app.ts'), JSON.stringify(s.items));
});

test('brief on a table: the routes that change it, rows deleted with it, its triggers and hooks; a model class is its table', () => {
  const p = dbBrief('projects');
  assert.equal(p.title, 'The table projects');
  assert.match(p.text, /With each deleted row, the database also deletes the rows that belong to it in labels and tasks\. Rows are changed by POST \/projects\/:id\/restore and POST \/projects\/:id\/toggle\. Rows are marked as deleted by POST \/projects\/:id\/archive\. Rows are deleted by DELETE \/projects\/:id\./);
  const l = dbBrief('labels');
  assert.match(l.text, /The database deletes a row when the row it points to in tasks is deleted\./);
  assert.match(l.text, /The database runs the trigger labels_audit \(on delete\) on it, which changes the table audit_log\./);
  const u = dbBrief('User');
  assert.equal(u.title, 'The table accounts (the model User)');
  assert.match(u.text, /Rows are deleted by DELETE \/users\/:id\./);
  assert.ok(u.has('deletes', 'UsersService.remove, from DELETE /users/:id') && u.has('hook', 'User.logRemoval'), JSON.stringify(u.items));
});

test('brief with no name: the repository, its projects, its database, the main parts it serves and its settings', () => {
  const b = dbBrief();
  assert.equal(b.title, 'The repository dbs');
  assert.match(b.text, /^It holds 8 projects; the main ones are knex-app \(Express\)/);
  assert.match(b.text, /It keeps its data through TypeORM, Sequelize, Mongoose, Drizzle, Knex, Kysely and Bookshelf in PostgreSQL and MongoDB, in 23 tables/);
  assert.match(b.text, /Its one setting is DATABASE_URL\.$/);
  assert.ok(b.has('database', 'Knex (knex)') && b.has('area', '/tasks: 3 routes'), JSON.stringify(b.items));
});

test('TypeORM: entities, a repository injected or asked for, a relation set to cascade, SQL in a migration and an entity hook', () => {
  const b = dbBrief('DELETE /users/{}');
  // The table's own name, then the class the code names it by.
  assert.ok(b.has('table', 'accounts (User): deletes') && b.has('table', 'blog_post: deletes'), JSON.stringify(b.items));
  assert.ok(b.has('cascade', 'comment: deleted with blog_post'));
  assert.ok(b.has('hook', 'User.logRemoval: runs with changes to accounts'));
  assert.match(b.text, /The model also runs the hook User\.logRemoval on the table accounts\./);
  // A repository class of the application's own: insertAndReturnOne adds. A delete in a catch, and what a helper the catch calls changes, undo a failed step and are said apart.
  const add = dbBrief('POST /posts');
  // Its method's name is all that says it adds: said as worked out, and marked on the table's line.
  assert.match(add.text, /It adds rows to the table blog_post\. That change is worked out from the name of the repository method it calls \(insertAndReturnOne\)\. If a step fails, it deletes rows from the table blog_post and changes rows in the table accounts\./);
  assert.ok(add.has('table', 'blog_post (through ScopedRepository): adds (by name), deletes if a step fails') && add.has('table', 'accounts (User): changes if a step fails'), JSON.stringify(add.items));
  // An ORM of the application's own, with plain entity classes: the table is the name the repository is asked for by.
  const own = dbBrief('DELETE /members/{}');
  assert.match(own.text, /It deletes rows from the table workspaceMember\./);
  assert.ok(own.has('table', 'workspaceMember (MemberEntity): deletes'), JSON.stringify(own.items));
  // The comment written in the migration's INSERT is not kept.
  assert.ok(!readFileSync(join(dbDir, '.ctx', 'store.db')).toString('latin1').includes('planted@example.org'));
});

test('Mongoose, Sequelize and Drizzle: models, collections, a row deleted through its model, hooks, and raw SQL in a handler', () => {
  const m = dbBrief('POST /account/delete');
  assert.equal(m.title, 'Deleting an account');
  assert.ok(m.has('table', 'users: deletes') && m.has('hook', "userSchema.pre('deleteOne'): runs with changes to users, deletes sessions"));
  // The users table of the Sequelize app in the same repository is another database: its relations do not count here.
  assert.ok(!m.items.some(i => /documents/.test(i.name)));
  const s = dbBrief('POST /documents.delete');
  assert.ok(s.has('table', 'documents: deletes') && s.has('table', 'search_index: deletes'));
  assert.ok(s.has('hook', 'Document.removeRevisions: runs with changes to documents, deletes revisions'));
  // The model gives the relation, a dump of the schema what a delete does: the rule is said where the SQL writes it.
  assert.ok(s.items.some(i => i.what === 'cascade' && i.name === 'revisions: deleted with documents' && i.file === 'apps/sequelize/migrations/baseline.sql' && i.line === 8), JSON.stringify(s.items));
  const d = dbBrief('DELETE /teams/{}');
  assert.ok(d.has('cascade', 'app_members: deleted with teams'));
  assert.ok(dbBrief('GET /teams').has('table', 'teams: reads'));
  // A repository class holds its model, given to super(): its methods read and change that collection.
  const r = dbBrief('DELETE /categories/{}');
  assert.ok(r.has('table', 'categories (through CategoryRepository): deletes (by name)'), JSON.stringify(r.items));
  assert.match(r.text, /It deletes rows from the table categories\. That change is worked out from the name of the repository method it calls \(\w+\)\./);
  // Buffer's toString('base64') is a method every object has, not a query.
  assert.ok(!r.items.some(i => /base64/.test(i.name)));
});

test('route titles say what a person does, in the same words as the .NET version', async () => {
  const { titleOf } = await import('../dist/brief.js');
  const cases = {
    'POST /Admin/Customer/Delete/{}': 'Deleting a customer',
    'GET /Admin/Customer/Edit/{}': 'The form to change a customer',
    'POST /Admin/Customer/List': 'Listing the customers',
    'GET /Basket/Index': 'The basket page',
    'POST /api/v1/identity/token/issue': 'Issuing a token',
    'POST /api/v1/auth/forgot/password': 'Asking for a password reset',
    'PATCH /api/v1/auth/me': 'Changing the signed-in user',
    'POST /api/users/login': 'Signing in',
    'POST /devices/register': 'Registering a device',
    'POST /api/book/event': 'Booking an event',
    'DELETE /api/profiles/{}/follow': 'Unfollowing a profile',
    'DELETE /api/Series/{}': 'Deleting a series',
    'DELETE /admin/refund-reasons/{}': 'Deleting a refund reason',
    'POST /api/trpc/admin.organisationMember.updateRole': 'Changing the role of an organisation member',
    'POST /api/trpc/envelope.redistribute': 'Redistributing an envelope',
    'POST /api/documents.deleted': 'Listing the deleted documents',
    'POST /Checkout/GetAddressById': 'Getting the address by id',
    'POST /api/v3/Movie': 'Creating a movie',
    'DELETE /api/v3/DownloadClient/{}': 'Deleting a download client',
    'POST /Basket': 'Basket',
  };
  for (const [key, title] of Object.entries(cases)) assert.equal(titleOf(key), title, key);
});

test('Medusa: a workflow runs its steps (not what undoes them), generated service methods name their model, and middleware lists check the request', () => {
  const b = dbBrief('DELETE /admin/products/prod_1');
  assert.equal(b.title, 'Deleting a product');
  assert.ok(b.has('table', 'product: marks deleted'), JSON.stringify(b.items));
  assert.match(b.text, /a delete only marks them as deleted \(softDeleteProducts\)/);
  // archive() is called on the interface the container hands out: the class that implements it adds the log row.
  assert.ok(b.has('table', 'archive_log: adds'), JSON.stringify(b.items));
  assert.ok(!b.items.some(i => /restore/i.test(i.name)), 'the step that undoes the work runs only when a later step fails');
  // The main line of the work, which ends where the work splits.
  assert.match(b.text, /The work runs through deleteProductsWorkflow, then deleteProductsStep\. It marks rows/);
  assert.ok(b.has('through', 'deleteProductsWorkflow') && b.has('through', 'deleteProductsStep'), JSON.stringify(b.items));
  assert.ok(b.has('check', "authenticate('user', ['session', 'bearer', 'api-key'])"));
  assert.ok(b.items.some(i => /requireRole\("admin"\)/.test(i.name)), JSON.stringify(b.items));
  assert.ok(!b.items.some(i => /clerk/.test(i.name)), 'the orders list does not reach products');
  // The client method that sends it, and the screen that uses it.
  assert.ok(b.has('from', 'Products.delete') || b.items.some(i => i.what === 'from' && /Products\.delete/.test(i.name)), JSON.stringify(b.items));
  assert.ok(b.items.some(i => i.what === 'from' && /ProductPage/.test(i.name)), JSON.stringify(b.items));
  // The workflow emits product.deleted; the subscriber's config names the event it handles.
  assert.match(b.text, /It emits the event product\.deleted, which productDeletedHandler handles\./);
  // A route that exports AUTHENTICATE = false is open.
  assert.ok(!dbBrief('GET /admin/ping').items.some(i => /authenticate/.test(i.name)));
});

test('Sequelize hooks of a base model and in static properties, models by name, and a row an awaited call returns', () => {
  const b = dbBrief('POST /collections.delete');
  // await Collection.findByPkWithCtx(id) has a type, so collection.destroyWithCtx() is found.
  assert.ok(b.has('table', 'collections: deletes'), JSON.stringify(b.items));
  assert.ok(b.has('hook', 'BaseModel.recordDelete: runs with changes to collections, adds events'), JSON.stringify(b.items));
  assert.ok(b.has('hook', 'Collection.clearName: runs with changes to collections, changes collections'), JSON.stringify(b.items));
  assert.match(b.text, /The model also runs the hooks .*BaseModel\.recordDelete.* on the table collections, which change the table events\./s);
});

test('an event a base model hook names after the table, only for a change that asks for it, and the processors that take it', () => {
  const b = dbBrief('POST /collections.delete');
  // destroyWithCtx turns event.publish on; insertEvent records `${this.eventNamespace ?? this.tableName}.delete`.
  assert.match(b.text, /It emits the event collections\.delete, which CollectionProcessor\.perform and WebhookProcessor\.perform handle\./);
  assert.ok(b.has('emits', 'collections.delete'), JSON.stringify(b.items));
  // Only the code under the event's case in the processor's switch: stars, not revisions.
  assert.match(b.text, /On collections\.delete, CollectionProcessor\.perform marks rows as deleted in the table stars\./);
  assert.ok(b.has('then', 'CollectionProcessor.perform: marks stars'), JSON.stringify(b.items));
  assert.ok(!b.items.some(i => i.what === 'then' && /revisions/.test(i.name)), JSON.stringify(b.items));
  // applicableEvents = ['*']: named once, not followed.
  assert.ok(b.has('handled', 'WebhookProcessor.perform: on every event'), JSON.stringify(b.items));
  // saveWithCtx(ctx, { name: 'archive' }) names the event; a case with nothing under it falls through to the next.
  const a = dbBrief('POST /collections.archive');
  assert.ok(a.has('emits', 'collections.archive') && !a.items.some(i => i.what === 'emits' && /collections\.(update|rename)/.test(i.name)), JSON.stringify(a.items));
  assert.ok(a.has('then', 'CollectionProcessor.perform: deletes revisions'), JSON.stringify(a.items));
  // A plain save asks for no event.
  assert.ok(!dbBrief('POST /collections.touch').items.some(i => i.what === 'emits'));
});

test('Bookshelf models, a controller object reached through a package wrapper, and model hooks only for changes made through the model', () => {
  const b = dbBrief('DELETE /api/notes/{}');
  // http(api.notes.destroy): the getter hands require('./notes') to a package that is not installed; its query runs.
  assert.match(b.text, /It deletes rows from the table notes, and changes rows in the table comments\./);
  assert.ok(b.has('table', 'notes: deletes') && b.has('table', 'comments: changes'), JSON.stringify(b.items));
  assert.ok(b.has('hook', 'Note.onDestroying: runs with changes to notes'), JSON.stringify(b.items));
  assert.ok(!b.items.some(i => /Comment\.onSaving/.test(i.name)), 'knex(...).update() does not run the model hooks: ' + JSON.stringify(b.items));
  // this.models.Note, with the models handed to the constructor.
  const s = dbBrief('NotesService.removeAll');
  assert.ok(s.has('table', 'notes: deletes'), JSON.stringify(s.items));
});

test('a paranoid Sequelize model only marks rows as deleted', () => {
  const s = dbBrief('POST /stars.delete');
  assert.ok(s.has('table', 'stars: marks deleted'), JSON.stringify(s.items));
  assert.match(s.text, /a delete only marks them as deleted \(a paranoid Sequelize model\)/);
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
  assert.equal(run(dir, 'brief', 'deleteReview').status, 0);
  assert.equal(run(dir, 'index', '.').status, 0);
  assert.equal(run(dir, 'brief', 'deleteReview').status, 0);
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
  const r = run(dir, 'brief', 'deleteReview', '--json');
  assert.equal(r.status, 0, r.stderr);
  const b = JSON.parse(r.stdout);
  assert.match(b.text, new RegExp(`last changed on \\d{4}-\\d\\d-\\d\\d, in commit ${sha} \\("Keep votes for \\[masked\\], thanks @\\[masked\\]"\\), which changed deleteReview\\.`));
  assert.ok(b.items.some(i => i.what === 'changed' && /^\d{4}-\d\d-\d\d [0-9a-f]{7} Merge pull request #12$/.test(i.name) && i.file === 'lib/reviews.ts'), JSON.stringify(b.items));
  assert.doesNotMatch(r.stdout, /planted|Planted/);

  // A commit that only takes a line out is a change too; so is one found under the name the file had before a move.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\n  if \(process\.env\.KEEP_DELETED\)[^\n]*/, ''));
  as('t', 't@example.com')('commit', '-q', '-am', 'Drop the keep switch (REV-42)');
  const dropped = as('t', 't@example.com')('rev-parse', '--short=7', 'HEAD').stdout.trim();
  as('t', 't@example.com')('mv', 'lib/reviews.ts', 'lib/review-store.ts');
  as('t', 't@example.com')('commit', '-q', '-m', 'Move the review store');
  const moved = JSON.parse(run(dir, 'brief', 'deleteReview', '--json').stdout);
  assert.match(moved.text, new RegExp(`in commit ${dropped} \\("Drop the keep switch \\(REV-42\\)"\\), which changed deleteReview\\.`), moved.text);
  assert.ok(moved.items.some(i => i.what === 'changed' && i.file === 'lib/review-store.ts'), JSON.stringify(moved.items));
  const file2 = join(dir, 'lib', 'review-store.ts');

  // Not committed yet: said, and nothing about the person.
  writeFileSync(file2, readFileSync(file2, 'utf8').replace('// votes go first', '// votes go first, always'));
  assert.match(JSON.parse(run(dir, 'brief', 'deleteReview', '--json').stdout).text, /deleteReview has changes not committed yet\./);

  // A clone with one commit has no history to read: nothing is said.
  const shallow = join(work, 'history-shallow');
  spawnSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, shallow]);
  assert.equal(run(shallow, 'index', '.').status, 0);
  assert.doesNotMatch(JSON.parse(run(shallow, 'brief', 'deleteReview', '--json').stdout).text, /last changed/);
});
