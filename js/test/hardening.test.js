// Regression tests from the preview.6 hardening phase (2026-12-25): each case is a defect found by testing the
// published packages on repositories and input they had not seen, reduced to the smallest code that showed it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', GIT_TERMINAL_PROMPT: '0' };
let work;
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env, timeout: 60000 });
const repo = (name, files = {}) => {
  const d = join(work, name);
  mkdirSync(d, { recursive: true });
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text); }
  return d;
};
const indexed = (name, files) => { const d = repo(name, files); const r = run(d, 'index', '.'); assert.equal(r.status, 0, r.stderr + r.stdout); return d; };
const boundary = d => JSON.parse(run(d, 'sql', "select 1").status === 0 ? spawnSync('cat', [join(d, '.ctx', 'boundary.json')], { encoding: 'utf8' }).stdout : '{}');
const routesOf = d => boundary(d).serves.filter(s => s.kind === 'http').map(s => `${s.key} ${s.file}:${s.line}`).sort();
const express = JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { express: '^4.18.0' } });

before(() => { work = mkdtempSync(join(tmpdir(), 'contexus-hardening-')); });
after(() => { rmSync(work, { recursive: true, force: true }); });

test('a private key written over several lines is left out whole from the lines an answer shows', () => {
  const d = indexed('pem', {
    'package.json': express,
    'app.js': [
      "const express = require('express');", 'const app = express();',
      'const PEM = `-----BEGIN RSA PRIVATE KEY-----', 'MIIEpAIBAAKCAQEA7bq3XoKEYBODYLINEONE0123456789abcdefghij', 'KEYBODYLINETWO0123456789abcdefghijklmnopqrstuvwxyzABCD',
      '-----END RSA PRIVATE KEY-----`;', "app.get('/k', (req, res) => res.send('ok'));", 'app.listen(3000);', ''].join('\n'),
  });
  const code = run(d, 'code', 'app.js');
  const evidence = run(d, 'retrieve', 'evidence', 'id=app.js:4', 'around=3');
  const shown = code.stdout + evidence.stdout;
  for (const secret of ['KEYBODYLINEONE', 'KEYBODYLINETWO', 'MIIEpAIBAAKCAQEA']) assert.ok(!shown.includes(secret), `${secret} is shown:\n${shown}`);
  // The code after the key is still shown: only the key is taken out.
  assert.match(evidence.stdout, /app\.get\('\/k'/);
  assert.match(shown, /\[masked\]/);
});

test('link reads no folder that is not one service: the disk, a folder above the repository, a folder that is no project', () => {
  const d = indexed('linked/svc', { 'package.json': express, 'app.js': "const app = require('express')();\napp.get('/a', (q, s) => s.send('a'));\n" });
  const loose = repo('loose-files', { 'notes/x.ts': 'export const secretThing = 1;\n' });
  const other = repo('other-svc', { 'package.json': express, 'app.js': "const app = require('express')();\napp.get('/other', (q, s) => s.send('o'));\n" });
  writeFileSync(join(d, '.ctx', 'services.txt'), ['/', '..', '../..', loose, other].join('\n') + '\n');
  const started = Date.now();
  const r = run(d, 'link');
  assert.ok(Date.now() - started < 30000, 'link took too long: it walked a folder it should have refused');
  const out = r.stdout + r.stderr;
  assert.equal((out.match(/holds this repository, not one service/g) ?? []).length, 3, out);
  assert.match(out, /is not a project folder/);
  // A project folder with no context of its own is still read as before.
  assert.match(out, /Services: 5 listed, 1 read/);
});

test('routes registered on an app handed to a function, with handlers exported through a wrapper, are read with their handlers', () => {
  const d = indexed('handed', {
    'package.json': express,
    'server.js': "const express = require('express');\nconst app = express();\nrequire('./config/routes')(app, null);\napp.listen(3000);\n",
    'config/routes.js': [
      "const articles = require('../controllers/articles');", "const users = require('../controllers/users');", '',
      'module.exports = function (app, passport) {', "  app.get('/login', users.login);", "  app.get('/articles', articles.index);",
      "  app.post('/articles', users.requiresLogin, articles.create);", '};', ''].join('\n'),
    'controllers/users.js': "exports.login = function (req, res) { res.render('login'); };\nexports.requiresLogin = function (req, res, next) { next(); };\n",
    'controllers/articles.js': [
      "const { wrap } = require('co');", "const store = require('../store');",
      'exports.index = wrap(function* (req, res) { res.json(yield store.list()); });',
      'exports.create = wrap(function* (req, res) { res.json(yield store.add(req.body)); });', ''].join('\n'),
    'store.js': 'exports.list = function () { return []; };\nexports.add = function (a) { return a; };\n',
  });
  assert.deepEqual(routesOf(d), ['GET /articles config/routes.js:6', 'GET /login config/routes.js:5', 'POST /articles config/routes.js:7']);
  const flow = run(d, 'flow', 'GET /articles').stdout;
  assert.match(flow, /handled by index/);
  assert.match(flow, /calls list/);
  // The function that registers the routes is not the handler of any of them: its other routes are not this route's calls.
  assert.doesNotMatch(flow, /login|create/);
});

test('flow says a handler it could not follow, and does not give the registering code as what the route does', () => {
  const d = indexed('unfollowed', {
    'package.json': express,
    'app.js': [
      "const express = require('express');", 'const app = express();', 'function audit() { return 1; }', 'function setup(handlers, name) {', '  audit();',
      "  app.get('/dynamic', handlers[name]);", '}', 'module.exports = setup;', ''].join('\n'),
  });
  const flow = run(d, 'flow', 'GET /dynamic').stdout;
  assert.match(flow, /registered in setup/);
  assert.match(flow, /its handler is written as handlers\[name\], which the reader could not follow/);
  assert.doesNotMatch(flow, /calls audit/);
  const j = JSON.parse(run(d, 'flow', 'GET /dynamic', '--json').stdout);
  assert.equal(j.flows[0].handler_not_followed, 'handlers[name]');
});

test('React Router routes in nested folders (react-router-auto-routes) are read; a routes file set another way is a gap', () => {
  const pkg = JSON.stringify({ name: 'rr', version: '1.0.0', dependencies: { 'react-router': '^7.0.0', '@react-router/dev': '^7.0.0', 'react-router-auto-routes': '^0.1.0' } });
  const mod = 'export async function loader() { return null }\nexport async function action() { return null }\nexport default function C() { return null }\n';
  const d = indexed('auto', {
    'package.json': pkg,
    'app/routes.ts': "import { autoRoutes } from 'react-router-auto-routes'\nexport default autoRoutes({})\n",
    'app/routes/_auth/login.tsx': mod,
    'app/routes/_auth/login.server.ts': 'export function helper() { return 1 }\n',
    'app/routes/users/$username/index.tsx': mod,
    'app/routes/users/$username/notes/$noteId_.edit.tsx': mod,
    'app/routes/users/$username/notes/+shared/note-editor.tsx': mod,
    'app/routes/resources/healthcheck.tsx': 'export async function loader() { return new Response("OK") }\n',
  });
  const got = routesOf(d).map(r => r.replace(/:\d+$/, ''));
  for (const want of ['GET /login app/routes/_auth/login.tsx', 'POST /login app/routes/_auth/login.tsx', 'GET /users/{} app/routes/users/$username/index.tsx',
    'GET /users/{}/notes/{}/edit app/routes/users/$username/notes/$noteId_.edit.tsx', 'GET /resources/healthcheck app/routes/resources/healthcheck.tsx'])
    assert.ok(got.includes(want), `${want} is missing from:\n${got.join('\n')}`);
  assert.ok(!got.some(r => /shared|login\.server/.test(r)), `a module kept beside the routes was read as a route:\n${got.join('\n')}`);

  const e = indexed('configured', {
    'package.json': pkg,
    'app/routes.ts': "import { route, index } from '@react-router/dev/routes'\nexport default [index('./home.tsx'), route('about-us', './pages/about.tsx')]\n",
    'app/routes/about.tsx': mod,
  });
  assert.match(run(e, 'sql', 'select reason from gaps').stdout, /routes set in app\/routes by code the reader does not follow/);
});

test('a damaged history store and a store missing a table are said in a sentence with what to do', () => {
  const d = indexed('damaged', { 'package.json': express, 'app.js': "const app = require('express')();\nfunction a(q, s) { s.send('a'); }\napp.get('/a', a);\n" });
  writeFileSync(join(d, '.ctx', 'versions.db'), 'this is not a database');
  const rev = run(d, 'retrieve', 'revisions');
  assert.equal(rev.status, 1);
  assert.match(rev.stdout + rev.stderr, /versions\.db is damaged .*Move the file away or delete it, then run `contexus index --force`/s);
  assert.doesNotMatch(rev.stdout + rev.stderr, /^revisions could not be answered: file is not a database$/m);
  // The facts of the code as it is now are still answered.
  assert.match(run(d, 'retrieve', 'impact', 'entity=a').stdout, /GET \/a/);

  rmSync(join(d, '.ctx', 'versions.db'));
  const db = new DatabaseSync(join(d, '.ctx', 'store.db'));
  db.exec('DROP TABLE edges');
  db.close();
  const r = run(d, 'retrieve', 'impact', 'entity=a');
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /The store under \.ctx is damaged or incomplete .*contexus index --force/s);

  const long = run(indexed('long', { 'package.json': express, 'app.js': 'function a() {}\n' }), 'retrieve', 'impact', `entity=${'A'.repeat(200000)}`);
  assert.doesNotMatch(long.stdout + long.stderr, /LIKE or GLOB pattern too complex/);
});

test('a reply made from a store that another build wrote says so, as status does', () => {
  const d = indexed('upgraded', { 'package.json': express, 'app.js': "const app = require('express')();\nfunction a(q, s) { s.send('a'); }\napp.get('/a', a);\n" });
  assert.doesNotMatch(run(d, 'retrieve', 'impact', 'entity=a').stdout, /written by another build/);
  const db = new DatabaseSync(join(d, '.ctx', 'store.db'));
  // A part of another reader whose build is not the one here: what an upgraded .NET tool finds. The JavaScript part
  // is read again by the question itself when the read is quick, so the note is checked on the part that is not.
  const row = db.prepare("SELECT value FROM meta WHERE key = 'pipeline_version'").get();
  db.prepare("UPDATE meta SET value = ? WHERE key = 'pipeline_version'").run(String(row.value).replace(/\+[0-9a-f]+/, '+0000000000000000'));
  db.close();
  const mcp = spawnSync(process.execPath, [bin, 'mcp'], { cwd: d, encoding: 'utf8', env,
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'impact', arguments: { entity: 'a' } } }) + '\n' });
  assert.match(JSON.parse(mcp.stdout.trim().split('\n').pop()).result.content[0].text, /written by another build \(js@[^)]*\+0000000000000000\) than the tools here/);
});

test('the folder and store kept for an account are for this user only', { skip: process.platform === 'win32' }, async () => {
  const homeDir = join(work, 'khome');
  process.env.CONTEXUS_HOME = homeDir;
  const k = await import('../dist/knowledge/db.js');
  const path = join(homeDir, 'knowledge', 'example.atlassian.net', 'acct-1', 'knowledge.db');
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });   // as an earlier version made it
  k.open(path, 'example.atlassian.net', 'acct-1').close();
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('a restore output that appears after the read is a change for the reader that reads it, and for no other', async () => {
  const parts = await import('../dist/parts.js');
  const net = { version: '1', fingerprint: 'f', records: [], reading: 'source', read_seconds: 1, summary: null,
    covers: { source: '\\.cs$', watched: '\\.csproj$', skip: ['bin', 'obj'], restore: true } };
  const js = { ...net, covers: parts.JsCovers };
  assert.deepEqual(parts.coveredBy({ dotnet: net, js }, 'src/Api/obj/project.assets.json'), ['dotnet']);
  assert.deepEqual(parts.coveredBy({ dotnet: net, js }, 'src/Api/obj/Debug/x.cs'), []);
  assert.deepEqual(parts.coveredBy({ dotnet: { ...net, covers: { ...net.covers, restore: undefined } } }, 'src/Api/obj/project.assets.json'), []);
});

test('a question about a very large store is given the memory a read is given', () => {
  // The first question about a 2.6 GB store (n8n: 2.5 million connections) was aborted at Node's default limit.
  const limit = getHeapStatistics().heap_size_limit / 1048576;
  const want = Math.min(Math.floor((totalmem() / 1048576) * 0.75), 32768);
  if (want <= limit + 512) return;   // a machine too small for more room: nothing to give
  const d = repo('large-store', { '.ctx/store.db': '' });
  truncateSync(join(d, '.ctx', 'store.db'), 600 * 1048576);   // sparse: takes no room on disk
  const seen = join(work, 'heap-seen.txt');
  const probe = join(work, 'probe.cjs');
  writeFileSync(probe, "require('node:fs').appendFileSync(process.env.HEAP_SEEN, Math.round(require('node:v8').getHeapStatistics().heap_size_limit / 1048576) + '\\n');\n");
  const heaps = cwd => {
    rmSync(seen, { force: true });
    spawnSync(process.execPath, [bin, 'help'], { cwd, encoding: 'utf8', env: { ...env, NODE_OPTIONS: `--require ${probe}`, HEAP_SEEN: seen, CONTEXUS_HEAP: '' }, timeout: 60000 });
    return readFileSync(seen, 'utf8').trim().split('\n').map(Number);
  };
  assert.ok(Math.max(...heaps(d)) > limit + 512, 'the command ran with the default limit');
  // A store of ordinary size is answered in the one process, as before.
  assert.equal(heaps(repo('small-store', { '.ctx/store.db': 'x' })).length, 1);
});
