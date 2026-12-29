// Regression tests from the preview.6 hardening phase (2026-12-25): each case is a defect found by testing the
// published packages on repositories and input they had not seen, reduced to the smallest code that showed it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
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

  // A name longer than SQLite takes in a pattern (50,000). Linux takes no argument over 128 KB and Windows no command
  // line over 32,767 characters, so there this cannot be asked from the command line at all.
  if (process.platform !== 'win32') {
    const long = run(indexed('long', { 'package.json': express, 'app.js': 'function a() {}\n' }), 'retrieve', 'impact', `entity=${'A'.repeat(60000)}`);
    assert.equal(typeof long.stdout, 'string', String(long.error));
    assert.doesNotMatch(long.stdout + long.stderr, /LIKE or GLOB pattern too complex/);
    assert.match(long.stdout + long.stderr, /too long to look up|not found|Nothing in the store/i);
  }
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

test('a site folder and identity file an earlier version left open to read are closed by the next command, and the folders above are left alone', { skip: process.platform === 'win32' }, () => {
  const homeDir = join(work, 'khome-old'), site = join(homeDir, 'knowledge', 'old.atlassian.net');
  // As preview.7 left them: every folder 0755, the file that names the account 0644.
  mkdirSync(join(site, 'acct-1'), { recursive: true, mode: 0o755 });
  writeFileSync(join(site, 'identity'), 'acct-1\n', { mode: 0o644 });
  for (const p of [homeDir, join(homeDir, 'knowledge'), site]) assert.equal(statSync(p).mode & 0o777, 0o755);
  const d = indexed('old-install', { 'package.json': '{"name":"x"}', 'a.js': 'export function a() { return 1; }\n' });
  writeFileSync(join(d, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: 'https://old.atlassian.net', jira: { projects: ['SHIP'] } } }));
  const r = spawnSync(process.execPath, [bin, 'status'], { cwd: d, encoding: 'utf8', env: { ...env, CONTEXUS_HOME: homeDir } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statSync(site).mode & 0o777, 0o700);
  assert.equal(statSync(join(site, 'identity')).mode & 0o777, 0o600);
  // The folder the user named and the one under it are not Contexus's to change.
  assert.equal(statSync(homeDir).mode & 0o777, 0o755);
  assert.equal(statSync(join(homeDir, 'knowledge')).mode & 0o777, 0o755);
  // The account is still the one answered for.
  assert.match(r.stdout, /old\.atlassian\.net/);
});

// Windows has no modes: who may open a file is a list kept with it. The folder is made under C:\Users\Public, which
// every account of the machine may read and write, as a CONTEXUS_HOME outside the user's profile would be.
test('Windows: the folder kept for an account, its store with the history, the file SQLite writes beside it and the sign-in are for this user, the system and the administrators only', { skip: process.platform !== 'win32' }, async () => {
  // Windows PowerShell with its own modules, whatever shell started this; the lists are read through .NET, which needs no module.
  const ps = script => { const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: { ...process.env, PSModulePath: '' } }); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout.trim(); };
  const pub = mkdtempSync(join(process.env.PUBLIC ?? 'C:\\Users\\Public', 'contexus-store-check-'));
  try {
    const acct = join(pub, 'knowledge', 'example.atlassian.net', 'acct-w'), path = join(acct, 'knowledge.db');
    // Who may open each path: the SIDs of every entry that allows something.
    const allowed = p => ps(`[System.IO.${statSync(p).isDirectory() ? 'Directory' : 'File'}]::GetAccessControl('${p}').GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Value }`).split(/\r?\n/).filter(Boolean);
    const me = ps('[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
    const only = new Set([me, 'S-1-5-18', 'S-1-5-32-544']);
    const others = p => allowed(p).filter(sid => !only.has(sid));
    mkdirSync(acct, { recursive: true });                       // as an earlier version made it
    writeFileSync(join(acct, 'tokens.json'), '{"earlier":true}'); // and a file it left
    assert.notDeepEqual(others(acct), [], 'the check has something to find: a folder made here can be opened by other accounts before the store is opened');
    const k = await import('../dist/knowledge/db.js');
    process.env.CONTEXUS_HOME = pub;
    k.open(path, 'example.atlassian.net', 'acct-w').close();
    writeFileSync(join(acct, 'tokens.new.json'), '{"later":true}');   // a file written after, as a renewal writes one
    // History is rows of the store; while they are written SQLite keeps a second file beside it.
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
    db.prepare("INSERT INTO versions(doc, number, source_time, observed_at, how, held, body_hash) VALUES ('doc-1', 1, '2026-01-01T00:00:00Z', NULL, 'history', 1, 'h')").run();
    const beside = readdirSync(acct).filter(f => f.startsWith('knowledge.db-'));
    try {
      assert.ok(beside.length > 0, `SQLite wrote a file beside the store: ${readdirSync(acct).join(', ')}`);
      for (const f of [acct, path, join(acct, 'tokens.json'), join(acct, 'tokens.new.json'), ...beside.map(f => join(acct, f))]) {
        assert.ok(allowed(f).includes(me), `${f}: this user may open it`);
        assert.deepEqual(others(f), [], `${f} can be opened by another account`);
      }
    } finally { db.exec('ROLLBACK'); db.close(); }
    // The same asked of icacls, by name, for the groups every local account is in.
    for (const f of [acct, ...readdirSync(acct).map(f => join(acct, f))]) {
      const r = spawnSync('icacls.exe', [f], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /BUILTIN\\Users|Authenticated Users|Everyone|INTERACTIVE/i, `${f}: ${r.stdout}`);
    }
  } finally { delete process.env.CONTEXUS_HOME; rmSync(pub, { recursive: true, force: true }); }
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

// ---- second round (2026-12-25): table reads and writes that were missing, patterns that vanished without a gap,
// and the time the first question about a very large store took.

/** What the product answers for a route: the tables in the `slice` tool's reply, as "reads x" / "writes x". */
const tablesOf = (d, route) => {
  const r = run(d, 'retrieve', 'slice', `entity=${route}`, 'format=json', 'budget=100000');
  const j = JSON.parse(r.stdout);
  assert.equal(j.outcome, 'answered', r.stdout.slice(0, 300));
  return [...new Set(j.items.filter(i => /^(reads|writes)_table$/.test(i.rel)).map(i => `${i.rel.split('_')[0]} ${i.dst}`))].sort();
};
const gapsOf = d => run(d, 'sql', 'select reason from gaps').stdout;

test('Mongoose: models re-exported by an index file, schema statics and methods, and rows a helper gives back', () => {
  const d = indexed('mongoose', {
    'package.json': JSON.stringify({ name: 'm', version: '1.0.0', dependencies: { express: '^4', mongoose: '^8' } }),
    'models/user.model.js': [
      "const mongoose = require('mongoose');", 'const userSchema = mongoose.Schema({ name: String, email: String });',
      'userSchema.statics.isEmailTaken = async function (email) { const user = await this.findOne({ email }); return !!user; };',
      'userSchema.methods.rename = async function (name) { this.name = name; await this.save(); };',
      "const User = mongoose.model('User', userSchema);", 'module.exports = User;', ''].join('\n'),
    'models/article.js': [
      "const mongoose = require('mongoose');", 'const ArticleSchema = new mongoose.Schema({ title: String });',
      'ArticleSchema.statics = { load: function (_id) { return this.findOne({ _id }).exec(); } };',
      'ArticleSchema.methods = { uploadAndSave: function (image) { return this.save(); } };',
      "mongoose.model('Article', ArticleSchema);", ''].join('\n'),
    'models/index.js': "module.exports.User = require('./user.model');\n",
    'services/user.service.js': [
      "const { User } = require('../models');",
      "const createUser = async (body) => { if (await User.isEmailTaken(body.email)) throw new Error('taken'); return User.create(body); };",
      'const getUserById = async (id) => User.findById(id);',
      'const updateUserById = async (id, body) => { const user = await getUserById(id); Object.assign(user, body); await user.save(); return user; };',
      'const renameUser = async (id, n) => { const user = await User.findById(id); await user.rename(n); };',
      'const queryUsers = async (filter) => User.paginate(filter);',
      'module.exports = { createUser, getUserById, updateUserById, renameUser, queryUsers };', ''].join('\n'),
    'app.js': [
      "const express = require('express');", "const mongoose = require('mongoose');", "require('./models/article');",
      "const Article = mongoose.model('Article');", "const userService = require('./services/user.service');", 'const app = express();',
      "app.post('/users', async (req, res) => { res.send(await userService.createUser(req.body)); });",
      "app.get('/users/:id', async (req, res) => { res.send(await userService.getUserById(req.params.id)); });",
      "app.patch('/users/:id', async (req, res) => { res.send(await userService.updateUserById(req.params.id, req.body)); });",
      "app.put('/users/:id/name', async (req, res) => { res.send(await userService.renameUser(req.params.id, req.body.name)); });",
      "app.get('/users', async (req, res) => { res.send(await userService.queryUsers({})); });",
      "app.get('/articles/:id', async (req, res) => { res.send(await Article.load(req.params.id)); });",
      "app.post('/articles', async (req, res) => { const a = new Article(req.body); await a.uploadAndSave(req.file); res.send(a); });",
      'app.listen(3000);', ''].join('\n'),
  });
  assert.deepEqual(tablesOf(d, 'POST /users'), ['reads users', 'writes users']);
  assert.deepEqual(tablesOf(d, 'GET /users/{}'), ['reads users']);
  assert.deepEqual(tablesOf(d, 'PATCH /users/{}'), ['reads users', 'writes users']);
  assert.deepEqual(tablesOf(d, 'PUT /users/{}/name'), ['reads users', 'writes users']);
  assert.deepEqual(tablesOf(d, 'GET /articles/{}'), ['reads articles']);
  assert.deepEqual(tablesOf(d, 'POST /articles'), ['writes articles']);
  // A static no code was found for (a plugin's) is said, and nothing is guessed for it.
  assert.deepEqual(tablesOf(d, 'GET /users'), []);
  assert.match(gapsOf(d), /a call on a Mongoose model whose code the reader did not find/);
});

test('Prisma: the tables a query reaches through include, select and nested writes; one not written in the code is a gap', () => {
  const d = indexed('prisma-relations', {
    'package.json': JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { express: '^4', '@prisma/client': '^5' } }),
    'prisma/schema.prisma': [
      'datasource db { provider = "sqlite" url = "file:dev.db" }', '',
      'model User {', '  id Int @id', '  email String @unique', '  posts Post[]', '  profile Profile?', '}', '',
      'model Profile {', '  id Int @id', '  bio String', '  user User @relation(fields: [userId], references: [id])', '  userId Int @unique', '}', '',
      'model Post {', '  id Int @id', '  title String', '  author User @relation(fields: [authorId], references: [id])', '  authorId Int',
      '  tags Tag[]', '  comments Comment[]', '}', '',
      'model Comment {', '  id Int @id', '  body String', '  post Post @relation(fields: [postId], references: [id])', '  postId Int', '}', '',
      'model Tag {', '  id Int @id', '  name String @unique', '  posts Post[]', '}', ''].join('\n'),
    'app.ts': [
      "import express from 'express';", "import { PrismaClient } from '@prisma/client';", 'const prisma = new PrismaClient();', 'const app = express();',
      "app.get('/feed', async (req, res) => { res.json(await prisma.post.findMany({ where: { author: { email: 'a' } }, include: { author: { select: { profile: true } }, _count: { select: { comments: true } } } })); });",
      "app.get('/plain', async (req, res) => { res.json(await prisma.post.findMany({ where: { author: { email: 'a' } } })); });",
      "app.get('/titles', async (req, res) => { res.json(await prisma.user.findMany({ select: { email: true, posts: { select: { title: true, tags: true } } } })); });",
      "app.post('/signup', async (req, res) => { res.json(await prisma.user.create({ data: { email: req.body.email, posts: { create: [{ title: 't', tags: { connectOrCreate: req.body.tags } }] }, profile: { create: { bio: '' } } } })); });",
      "app.post('/post', async (req, res) => { res.json(await prisma.post.create({ data: { title: 't', author: { connect: { email: req.body.email } } } })); });",
      "app.put('/adopt', async (req, res) => { res.json(await prisma.user.update({ where: { id: 1 }, data: { posts: { connect: { id: 2 } } } })); });",
      "app.get('/built', async (req, res) => { res.json(await prisma.post.findMany({ include: shape(req) })); });",
      'function shape(req: any) { return req.query.full ? { author: true } : {}; }',
      'app.listen(3000);', ''].join('\n'),
  });
  assert.deepEqual(tablesOf(d, 'GET /feed'), ['reads Comment', 'reads Post', 'reads Profile', 'reads User']);
  // A relation named only in where narrows the rows: it is not a read of the other table.
  assert.deepEqual(tablesOf(d, 'GET /plain'), ['reads Post']);
  assert.deepEqual(tablesOf(d, 'GET /titles'), ['reads Post', 'reads Tag', 'reads User']);
  assert.deepEqual(tablesOf(d, 'POST /signup'), ['writes Post', 'writes Profile', 'writes Tag', 'writes User']);
  // connect sets the key that ties the rows: on the row being made it changes no other table; on a list it changes the rows that hold the key.
  assert.deepEqual(tablesOf(d, 'POST /post'), ['writes Post']);
  assert.deepEqual(tablesOf(d, 'PUT /adopt'), ['writes Post', 'writes User']);
  assert.deepEqual(tablesOf(d, 'GET /built'), ['reads Post']);
  assert.match(gapsOf(d), /Prisma include that is not written in the code \(a value built elsewhere\): the related tables this query reads are not known/);
});

test('Express: an app handed over under any parameter name is read when a request handler is written there; app.param is said', () => {
  const d = indexed('express-any-name', {
    'package.json': JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { express: '^4', axios: '^1' } }),
    'routes.js': [
      'module.exports = function (server) {', "  server.param('id', function (req, res, next, id) { req.item = id; next(); });",
      "  server.get('/items/:id', (req, res) => { res.json(req.item); });", "  server.post('/items', function (req, res) { res.json(req.body); });", '};', ''].join('\n'),
    // A client asked for a path takes no (req, res) function: it is not an app.
    'client.js': "module.exports = function (api) { return api.get('/users', { timeout: 1 }); };\n",
    'app.js': "const express = require('express'); const app = express(); require('./routes')(app); app.listen(3000);\n",
  });
  assert.deepEqual(routesOf(d).map(r => r.replace(/:\d+$/, '')), ['GET /items/{} routes.js', 'POST /items routes.js']);
  assert.match(gapsOf(d), /Express app\.param\('id', …\): runs before every route with :id in its path/);
});

/**
 * Where the time of a command goes: the command once more under Node's profiler (also in a process it starts), with
 * ten minutes to end in, and from each profile the functions that held the most time themselves. A diagnostic only:
 * nothing is asserted on it.
 */
function whereTheTimeWent(cwd, args) {
  try {
    const dir = join(cwd, 'cpu-prof');
    rmSync(dir, { recursive: true, force: true });
    const t = Date.now();
    const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --cpu-prof --cpu-prof-dir=cpu-prof`.trim() }, timeout: 600000, maxBuffer: 1 << 28 });
    const out = [`\n[timing] the same question under the profiler: ${Date.now() - t} ms, status ${r.status}, signal ${r.signal}`];
    for (const f of existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.cpuprofile')).sort() : []) {
      const p = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const self = new Map(), byId = new Map(p.nodes.map(n => [n.id, n]));
      let total = 0;
      p.samples.forEach((id, i) => { const d = p.timeDeltas[i] ?? 0; total += d; self.set(id, (self.get(id) ?? 0) + d); });
      const by = new Map();
      for (const [id, us] of self) {
        const c = byId.get(id).callFrame, name = `${c.functionName || '(anonymous)'} ${c.url ? `${c.url.split(/[\\/]/).slice(-2).join('/')}:${c.lineNumber + 1}` : ''}`.trim();
        by.set(name, (by.get(name) ?? 0) + us);
      }
      // For each function that held time itself, the product's function that called it: the nearest frame above it in dist/.
      const parent = new Map(); for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
      const under = new Map();
      for (const [id, us] of self) {
        let at = id, name = '(none of the product)';
        while (at !== undefined) { const c = byId.get(at).callFrame; if (/[\\/]dist[\\/]/.test(c.url ?? '')) { name = `${c.functionName || '(anonymous)'} ${c.url.split(/[\\/]/).slice(-2).join('/')}:${c.lineNumber + 1}`; break; } at = parent.get(at); }
        under.set(name, (under.get(name) ?? 0) + us);
      }
      const top = m => [...m].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, us]) => `    ${(us / 1000).toFixed(0).padStart(7)} ms  ${n}`).join('\n');
      out.push(`  ${f}: ${(total / 1000).toFixed(0)} ms sampled`, '   by the function that held the time itself:', top(by), "   by the product's function it was held under:", top(under));
    }
    if (out.length === 1) out.push(`  no profile was written: ${(r.stderr ?? '').slice(-300)}`);
    return out.join('\n');
  } catch (e) { return `\n[timing] the profile could not be made: ${e}`; }
}

test('the first revision of a large store is kept with the same rows and indexes as a small one', () => {
  const small = indexed('keep-small', { 'package.json': express, 'app.js': "const app = require('express')();\nfunction a(q, s) { s.send('a'); }\napp.get('/a', a);\n" });
  const large = indexed('keep-large', { 'package.json': express, 'app.js': "const app = require('express')();\nfunction a(q, s) { s.send('a'); }\napp.get('/a', a);\n" });
  // 210,000 more connections between things the store has, as a large repository would have: past the size from
  // which the indexes of the revision store are built once after the rows are in.
  const db = new DatabaseSync(join(large, '.ctx', 'store.db'));
  const one = db.prepare('SELECT * FROM edges LIMIT 1').get();
  db.exec('BEGIN');
  const cols = Object.keys(one).filter(c => c !== 'id');
  const add = db.prepare(`INSERT INTO edges(id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`);
  for (let i = 0; i < 210000; i++) add.run(`bulk:${i}`, ...cols.map(c => c === 'disc' ? `d${i}` : one[c]));
  db.exec('COMMIT');
  db.close();
  // Each question is timed, and one that fails or takes more than half its limit is asked once more under Node's
  // profiler, with a limit that lets it end: the failure then says which functions the time went to. The question
  // that is held, and its limit, are as they were.
  for (const d of [small, large]) {
    const t = Date.now();
    const r = run(d, 'retrieve', 'impact', 'entity=a');
    const ms = Date.now() - t;
    const slow = r.status !== 0 || ms > 30000;
    if (slow) console.log(`[timing] first question of ${d === large ? 'the large' : 'the small'} store: ${ms} ms, status ${r.status}, signal ${r.signal}${whereTheTimeWent(d, ['retrieve', 'impact', 'entity=a'])}`);
    assert.equal(r.status, 0, `the question ended with status ${r.status}, signal ${r.signal}, after ${ms} ms (limit 60000): ${(r.stderr ?? '').slice(-400)}`);
  }
  const schema = d => { const v = new DatabaseSync(join(d, '.ctx', 'versions.db')); try { return v.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all().map(r => `${r.name}: ${r.sql}`); } finally { v.close(); } };
  assert.deepEqual(schema(large), schema(small));
  const v = new DatabaseSync(join(large, '.ctx', 'versions.db'));
  // Each store opened here is closed again: Windows does not delete a file that is still open.
  const vs = new DatabaseSync(join(small, '.ctx', 'versions.db'));
  const inSmall = vs.prepare('SELECT COUNT(*) AS n FROM v_edges').get().n; vs.close();
  assert.equal(v.prepare('SELECT COUNT(*) AS n FROM v_edges').get().n, 210000 + inSmall);
  assert.equal(v.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(v.prepare('SELECT complete FROM revisions').get().complete, 1);
  // The index is there and used: a row is found by its id.
  assert.equal(v.prepare("SELECT COUNT(*) AS n FROM v_edges WHERE id = 'bulk:12345'").get().n, 1);
  v.close();
});

test('an app handed over only to mount a router on, and a Mongoose model made by a function the index file calls', () => {
  const d = indexed('mount-and-factory', {
    'package.json': JSON.stringify({ name: 'f', version: '1.0.0', dependencies: { express: '^4', mongoose: '^8' } }),
    'app/models/tutorial.model.js': [
      'module.exports = mongoose => {', '  var schema = mongoose.Schema({ title: String, published: Boolean }, { timestamps: true });',
      '  const Tutorial = mongoose.model("tutorial", schema);', '  return Tutorial;', '};', ''].join('\n'),
    'app/models/index.js': 'const mongoose = require("mongoose");\nconst db = {};\ndb.mongoose = mongoose;\ndb.tutorials = require("./tutorial.model.js")(mongoose);\nmodule.exports = db;\n',
    'app/controllers/tutorial.controller.js': [
      'const db = require("../models");', 'const Tutorial = db.tutorials;',
      'exports.create = (req, res) => { const tutorial = new Tutorial({ title: req.body.title }); tutorial.save(tutorial).then(data => res.send(data)); };',
      'exports.findAll = (req, res) => { Tutorial.find({}).then(data => res.send(data)); };',
      'exports.delete = (req, res) => { Tutorial.findByIdAndRemove(req.params.id).then(() => res.send({})); };', ''].join('\n'),
    'app/routes/tutorial.routes.js': [
      'module.exports = app => {', '  const tutorials = require("../controllers/tutorial.controller.js");', '  var router = require("express").Router();',
      '  router.post("/", tutorials.create);', '  router.get("/", tutorials.findAll);', '  router.delete("/:id", tutorials.delete);',
      '  app.use("/api/tutorials", router);', '};', ''].join('\n'),
    'server.js': 'const express = require("express");\nconst app = express();\nrequire("./app/routes/tutorial.routes")(app);\napp.listen(8080);\n',
  });
  assert.deepEqual(routesOf(d).map(r => r.replace(/ .*\//, ' ').replace(/:\d+$/, '')).sort(), ['DELETE tutorial.routes.js', 'GET tutorial.routes.js', 'POST tutorial.routes.js']);
  assert.deepEqual(tablesOf(d, 'POST /api/tutorials'), ['writes tutorials']);
  assert.deepEqual(tablesOf(d, 'GET /api/tutorials'), ['reads tutorials']);
  assert.deepEqual(tablesOf(d, 'DELETE /api/tutorials/{}'), ['writes tutorials']);
});

// Release preparation for preview.7: an answer with nothing unresolved read as "this is all of it". A pattern the
// reader does not know leaves no gap, so the answer itself says it is not the whole.
test('an answer about what code does says it is not everything, also when nothing unresolved is listed', () => {
  const d = indexed('notall', {
    'package.json': express,
    'server.js': 'const express = require("express");\nconst app = express();\nfunction list(req, res) { res.send([]); }\napp.get("/items", list);\napp.listen(3000);\n',
  });
  const said = /what the reader found, not everything the code does/;
  for (const tool of ['slice', 'impact']) {
    const text = run(d, 'retrieve', tool, 'entity=GET /items');
    assert.equal(text.status, 0, text.stderr);
    assert.doesNotMatch(text.stdout, /^unresolved/m, tool);
    assert.match(text.stdout, said, tool);
    const json = JSON.parse(run(d, 'retrieve', tool, 'entity=GET /items', 'format=json').stdout);
    assert.ok(json.notes.some(n => said.test(n)), `${tool} json`);
  }
  const ctx = run(d, 'retrieve', 'context', 'symbols=list');
  assert.match(ctx.stdout, said);
  assert.match(run(d, 'show', 'list').stdout, said);
});
