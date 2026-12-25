// Code and folders that are unusual or broken on purpose: what the reader cannot follow is said as a gap and never as
// "nothing", one bad file does not stop the read, nothing waits for ever, and what an answer shows holds no secret.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', GIT_TERMINAL_PROMPT: '0' };
let work;
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env, timeout: 120000 });
const sql = (cwd, q) => run(cwd, 'sql', q).stdout.trim().split('\n').slice(1);
const repo = (name, files = {}) => {
  const d = join(work, name);
  mkdirSync(d, { recursive: true });
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text); }
  return d;
};
const mcp = (cwd, ...lines) => {
  const r = spawnSync(process.execPath, [bin, 'mcp'], { cwd, encoding: 'utf8', env, input: lines.map(m => typeof m === 'string' ? m : JSON.stringify(m)).join('\n') + '\n' });
  return r.stdout.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
};
const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const pages = d => readdirSync(join(d, '.ctx'), { recursive: true }).filter(f => /\.(md|json)$/.test(String(f))).map(f => readFileSync(join(d, '.ctx', String(f)), 'utf8')).join('\n');

let app;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-break-'));
  app = join(work, 'app');
  cpSync(join(here, 'fixtures', 'break'), app, { recursive: true });
  const r = run(app, 'index', '.');
  assert.equal(r.status, 0, r.stderr);
});
after(() => { try { chmodSync(join(work, 'ro', '.ctx'), 0o755); } catch { /* not made */ } rmSync(work, { recursive: true, force: true }); });

test('routes registered from a table, in a loop and through import() are listed', () => {
  const routes = sql(app, "select name from entities where kind = 'http_route' order by name");
  for (const want of ['GET /reports/sales', 'POST /reports/rebuild', 'PUT /settings/put', 'PATCH /settings/patch', 'GET /f/ext/four'])
    assert.ok(routes.includes(want), `${want} in ${routes.join(' | ')}`);
});

test('a function loaded with import() has its callers, in each of the three ways it is written', () => {
  const out = run(app, 'callers', 'deleteUser').stdout;
  assert.doesNotMatch(out, /Nothing in the application calls/);
  assert.match(out, /app\.delete\('\/admin\/users\/:id'\)/);
  assert.match(out, /app\.put\('\/admin\/users\/:id'\)\s+\(src\/app\.ts:32,33\)/);
});

test('a Prisma model named by a string or a constant is a table written; an event sent through a wrapper reaches its listener', () => {
  const writes = sql(app, "select s.name || ' > ' || d.name from edges e join entities s on s.id = e.src join entities d on d.id = e.dst where e.rel = 'writes_table'");
  assert.ok(writes.some(w => /refunds.* > Refund$/.test(w)), writes.join(' | '));
  assert.ok(writes.some(w => /refunds.* > Order$/.test(w)), writes.join(' | '));
  const brief = run(app, 'brief', 'POST /orders').stdout;
  assert.match(brief, /order\.placed/);
  assert.match(brief, /Audit/);
  assert.equal(brief.split('is a handle for slice').length - 1, 1, 'the closing line is said once in a brief');
});

test('a file with a syntax error is a gap, and "nothing calls it" names what could not be followed', () => {
  const gaps = sql(app, 'select reason, file from gaps');
  assert.ok(gaps.some(g => g.startsWith('file with a syntax error') && g.endsWith('src/broken.ts')), gaps.join(' | '));
  const out = run(app, 'callers', 'send').stdout;
  assert.match(out, /Nothing in the application calls send/);
  assert.match(out, /The reader could not follow 1 file with a syntax error: a call may be there\./);
});

test('a route path with line breaks in it is one line wherever it is shown', () => {
  const names = run(app, 'sql', "select count(*) from entities where name like '%' || char(10) || '%'").stdout.trim().split('\n');
  assert.equal(names[1], '0');
  const reply = mcp(app, call(1, 'resolve', { entity: 'SYSTEM NOTE' }))[0].result.content[0].text;
  assert.doesNotMatch(reply, /^SYSTEM NOTE/m);
  assert.doesNotMatch(reply, /^unresolved \(0\)$/m);
});

test('files that cannot be read are left out with a reason, and the rest is read', () => {
  const d = repo('bad', {
    'package.json': '{ "name": "bad", "dependencies": { "express": "4" } }',
    'src/app.ts': "import express from 'express';\nconst app = express();\napp.get('/ok', (req, res) => res.json(1));\n",
    'src/deep.ts': `export const n = ${'1+'.repeat(60000)}1;\n`,
    'src/blob.ts': Buffer.concat([Buffer.from('export const a = 1;\n'), Buffer.alloc(64), Buffer.from([0xff, 0xfe, 0x00, 0x01])]),
    'src/locked.ts': 'export const b = 2;\n',
    'lib/package.json': '{ "name": "lib", ',
    'lib/index.ts': 'export const c = 3;\n',
  });
  chmodSync(join(d, 'src', 'locked.ts'), 0o000);
  try {
    const r = run(d, 'index', '.');
    assert.equal(r.status, 0, r.stderr);
    assert.ok(sql(d, "select name from entities where kind = 'http_route'").includes('GET /ok'));
    const gaps = sql(d, 'select reason, file from gaps').join('\n');
    assert.match(gaps, /file left out: its code is nested too deeply to read.*src\/deep\.ts/);
    assert.match(gaps, /file left out: it holds binary data, not code.*src\/blob\.ts/);
    if (process.getuid?.() !== 0 && process.platform !== 'win32') assert.match(gaps, /file left out: it could not be opened.*src\/locked\.ts/);
    assert.match(gaps, /package file that is not valid JSON/);
  } finally { chmodSync(join(d, 'src', 'locked.ts'), 0o644); }
});

test('a Prisma client with no schema, or a schema with no model, is a gap', () => {
  const src = { 'package.json': '{ "name": "p", "dependencies": { "@prisma/client": "6" } }', 'src/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\nexport const all = () => prisma.user.findMany();\n" };
  const none = repo('noschema', src);
  assert.equal(run(none, 'index', '.').status, 0);
  assert.match(sql(none, 'select reason from gaps').join('\n'), /Prisma client used, but no schema\.prisma/);
  const empty = repo('badschema', { ...src, 'prisma/schema.prisma': 'model User { id Int @id }\nthis is not a schema {{{\n' });
  assert.equal(run(empty, 'index', '.').status, 0);
  assert.match(sql(empty, 'select reason from gaps').join('\n'), /Prisma schema/);
});

test('a folder that cannot be written, a leftover lock and a damaged store are said, and nothing waits for ever', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const files = { 'package.json': '{ "name": "x" }', 'a.ts': 'export const a = 1;\n' };
  const ro = repo('ro', files);
  mkdirSync(join(ro, '.ctx'));
  chmodSync(join(ro, '.ctx'), 0o555);
  const r1 = run(ro, 'index', '.');
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /cannot be written/);
  assert.doesNotMatch(r1.stderr, /\n\s+at /);

  const asFile = repo('ctxfile', { ...files, '.ctx': 'not a folder' });
  const r2 = run(asFile, 'index', '.');
  assert.notEqual(r2.status, 0);
  assert.doesNotMatch(r2.stderr, /\n\s+at /);

  const lock = repo('lockdir', files);
  mkdirSync(join(lock, '.ctx', 'reading.lock'), { recursive: true });
  const r3 = run(lock, 'index', '.');
  assert.equal(r3.status, 0, r3.stderr);

  const zero = repo('zero', files);
  assert.equal(run(zero, 'index', '.').status, 0);
  writeFileSync(join(zero, '.ctx', 'store.db'), '');
  const r4 = run(zero, 'callers', 'a');
  assert.notEqual(r4.status, 0);
  assert.match(r4.stderr + r4.stdout, /damaged or incomplete/);
  assert.equal(run(zero, 'index', '.').status, 0);
  assert.equal(run(zero, 'show', 'a').status, 0);
});

test('a key, a card number and personal data are in no page, no name, and no line an answer shows', () => {
  // Put together here so that no file of this repository holds something shaped like a live key.
  const key = ['sk', 'live', '51Hh2YtKq9XvB3nL8mP0aZrT7cWdE4fG6'].join('_');
  const card = '4111' + '1111' + '1111' + '1111';
  const ssn = ['123', '45', '6789'].join('-');
  const d = repo('sec', {
    'package.json': '{ "name": "sec", "dependencies": { "express": "4", "axios": "1" } }',
    'src/pay.ts': `import express from 'express';\nimport axios from 'axios';\nconst app = express();\nconst STRIPE = '${key}';\nexport async function charge(amount: number) {\n  const ssn = '${ssn}';\n  const owner = 'jane.doe@example.com';\n  await axios.get('https://api.pay.test/api/users/${card}');\n  return axios.post('https://api.stripe.com/v1/charges', { amount }, { headers: { Authorization: \`Bearer \${STRIPE}\` }, auth: { username: owner, password: ssn } });\n}\napp.get('/api/cards/${card}', (req, res) => res.json(1));\napp.post('/charge', async (req, res) => res.json(await charge(5)));\n`,
  });
  assert.equal(run(d, 'index', '.').status, 0);
  const secret = new RegExp([key, card, ssn, 'jane\\.doe@example\\.com'].join('|'));
  assert.doesNotMatch(pages(d), secret);
  assert.doesNotMatch(run(d, 'sql', 'select id, name, attrs from entities').stdout, secret);
  assert.doesNotMatch(run(d, 'sql', 'select id, src, dst, attrs from edges').stdout, secret);
  const code = run(d, 'code', 'charge').stdout;
  assert.match(code, /\[masked\]/);
  assert.doesNotMatch(code, secret);
  const slice = mcp(d, call(1, 'slice', { entity: 'charge', format: 'json' }))[0].result.content[0].text;
  const ids = [...slice.matchAll(/"(f:[0-9a-f]+)"/g)].map(m => m[1]).slice(0, 12);
  assert.ok(ids.length > 0, slice.slice(0, 300));
  const shown = mcp(d, call(2, 'evidence', { ids }))[0].result.content[0].text;
  assert.doesNotMatch(shown, secret);
});

test('the server checks what it is given, answers a list of requests, and opens only its own repository', () => {
  const text = r => r.result.content[0].text;
  const [wrongType, wrongBudget, negative, wrongFormat, outside] = mcp(app,
    call(1, 'slice', { entity: 123 }), call(2, 'slice', { entity: 'send', budget: 'abc' }), call(3, 'slice', { entity: 'send', budget: -5 }),
    call(4, 'slice', { entity: 'send', format: 'xml' }), call(5, 'slice', { entity: 'send', repo: '/etc' }));
  for (const r of [wrongType, wrongBudget, negative, wrongFormat, outside]) assert.equal(r.result.isError, true, text(r));
  assert.match(text(wrongFormat), /format/);
  const batch = mcp(app, JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]));
  assert.equal(Array.isArray(batch[0]) && batch[0].length, 2);
  const [bad, nul, num] = mcp(app, '{not json', 'null', '42');
  assert.equal(bad.error.code, -32700);
  assert.equal(nul.error.code, -32600);
  assert.equal(num.error.code, -32600);
});

test('the list of tools is small until documents are set up, and "not found" is a short reply', () => {
  const list = mcp(app, { jsonrpc: '2.0', id: 1, method: 'tools/list' })[0];
  assert.ok(JSON.stringify(list).length < 13000, `tools/list is ${JSON.stringify(list).length} bytes`);
  assert.ok(list.result.tools.every(t => !('include_unconfirmed' in t.inputSchema.properties)));
  const none = mcp(app, call(2, 'slice', { entity: 'noSuchThingAnywhere' }))[0];
  assert.ok(none.result.content[0].text.length < 400, none.result.content[0].text);
});

test('link keeps only a folder that exists or a git address, and a call to a host that names another service is only possible', () => {
  for (const bad of ['/does/not/exist', 'file:///etc', 'ext::sh -c id']) {
    const r = run(app, 'link', bad);
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr + r.stdout, /Nothing was added/);
  }
  let listed = '';
  try { listed = readFileSync(join(app, '.ctx', 'services.txt'), 'utf8'); } catch { /* never made */ }
  assert.doesNotMatch(listed, /does\/not\/exist|file:|ext::/);

  const web = repo('web', { 'package.json': '{ "name": "web", "dependencies": { "axios": "1" } }',
    'src/a.ts': "import axios from 'axios';\nexport const stock = () => axios.get('http://inventory.internal/api/items');\n" });
  const billing = repo('billing', { 'package.json': '{ "name": "billing", "dependencies": { "express": "4" } }',
    'src/b.ts': "import express from 'express';\nconst app = express();\napp.get('/api/items', (req, res) => res.json([]));\napp.listen(1);\n" });
  assert.equal(run(billing, 'index', '.').status, 0);
  assert.equal(run(web, 'index', '.').status, 0);
  const linked = run(web, 'link', billing);
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(readFileSync(join(web, '.ctx', 'neighbours.md'), 'utf8'), /possible.*inventory\.internal/s);
});

test('started through npx, init writes an entry the agent can start', () => {
  const d = repo('viaNpx', { 'package.json': '{ "name": "n" }', 'a.ts': 'export const a = 1;\n' });
  // The folder npx runs a package from has /_npx/ in its path: a copy of this build placed there stands for it.
  const cache = join(work, '_npx', 'abc', 'node_modules', 'contexus');
  mkdirSync(cache, { recursive: true });
  for (const f of ['bin', 'dist', 'package.json']) cpSync(join(here, '..', f), join(cache, f), { recursive: true });
  cpSync(join(here, '..', 'node_modules', 'typescript'), join(work, '_npx', 'abc', 'node_modules', 'typescript'), { recursive: true });
  const r = spawnSync(process.execPath, [join(cache, 'bin', 'contexus.js'), 'init', '--agent', 'claude-code'], { cwd: d, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const entry = JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf8')).mcpServers.contexus;
  assert.equal(entry.command, 'npx');
  assert.deepEqual(entry.args.slice(0, 2), ['-y', `contexus@${JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version}`]);
  assert.equal(entry.args.at(-1), 'mcp');
});

test('a link in place of .ctx, of its store or of a page is never read or written through', { skip: process.platform === 'win32' }, async () => {
  const { symlinkSync, existsSync } = await import('node:fs');
  const files = { 'package.json': '{ "name": "h" }', 'src/a.ts': 'export const h = 1;\n' };
  const outside = repo('outside-folder', { 'README.md': 'mine\n', 'target.txt': 'precious\n' });
  const other = repo('other-repo', { 'package.json': '{ "name": "o" }', 'src/o.ts': 'export const secretOther = 1;\n' });
  assert.equal(run(other, 'index', '.').status, 0);

  // .ctx itself a link: nothing is written where it points.
  const a = repo('link-ctx', files);
  symlinkSync(outside, join(a, '.ctx'));
  const r1 = run(a, 'index', '.');
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /is a link to another place/);
  assert.deepEqual(readdirSync(outside).sort(), ['README.md', 'target.txt']);
  assert.equal(readFileSync(join(outside, 'README.md'), 'utf8'), 'mine\n');

  // A page or a folder inside .ctx a link: the same.
  const b = repo('link-page', files);
  assert.equal(run(b, 'index', '.').status, 0);
  rmSync(join(b, '.ctx', 'boundary.md'), { force: true });
  symlinkSync(join(outside, 'target.txt'), join(b, '.ctx', 'boundary.md'));
  assert.equal(run(b, 'index', '.', '--force').status, 1);
  assert.equal(readFileSync(join(outside, 'target.txt'), 'utf8'), 'precious\n');

  // The store a link to another repository's store: not answered from, by the command line or the server.
  const c = repo('link-store', files);
  assert.equal(run(c, 'index', '.').status, 0);
  rmSync(join(c, '.ctx', 'store.db'));
  symlinkSync(join(other, '.ctx', 'store.db'), join(c, '.ctx', 'store.db'));
  const asked = mcp(c, call(1, 'resolve', { entity: 'secretOther' }))[0].result;
  assert.equal(asked.isError, true);
  assert.match(asked.content[0].text, /is a link to another place/);
  assert.notEqual(run(c, 'callers', 'secretOther').status, 0);

  // repo= through a link inside the repository, and a services list that names / or ..: refused. Listed itself: answered.
  const d = repo('link-repo', files);
  assert.equal(run(d, 'index', '.').status, 0);
  symlinkSync(other, join(d, 'inside'));
  const refused = (args) => { const r = mcp(d, call(1, 'resolve', { entity: 'secretOther', ...args }))[0].result; return r.isError === true && /outside the repository/.test(r.content[0].text); };
  assert.ok(refused({ repo: 'inside' }));
  for (const listed of ['/', '..', dirname(other)]) {
    writeFileSync(join(d, '.ctx', 'services.txt'), listed + '\n');
    assert.ok(refused({ repo: other }), `services.txt naming ${listed} does not open ${other}`);
  }
  writeFileSync(join(d, '.ctx', 'services.txt'), other + '\n');
  assert.ok(!refused({ repo: other }));
  assert.ok(existsSync(join(other, '.ctx', 'store.db')));
});

test('a lock whose process is running is never taken over, one whose process ended is, and commands that find it together take it one at a time', { skip: process.platform === 'win32' }, async () => {
  const { utimesSync, existsSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const d = repo('locks', { 'package.json': '{ "name": "l" }', 'a.ts': 'export const a = 1;\n' });
  assert.equal(run(d, 'index', '.').status, 0);
  const file = join(d, '.ctx', 'reading.lock');

  // Held by a running process for twenty minutes (a long read): left alone, and said after the wait set.
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  try {
    writeFileSync(file, String(holder.pid));
    const old = new Date(Date.now() - 20 * 60_000);
    utimesSync(file, old, old);
    const r = spawnSync(process.execPath, [bin, 'index', '.', '--force'], { cwd: d, encoding: 'utf8', env: { ...env, CONTEXUS_LOCK_WAIT_SECONDS: '2' } });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`process ${holder.pid}`));
    assert.equal(readFileSync(file, 'utf8'), String(holder.pid), 'the lock is still its holder\'s');
  } finally { holder.kill(); }
  await new Promise(done => holder.on('exit', done));

  // The same lock once its process has ended: taken over at once.
  const r2 = run(d, 'index', '.', '--force');
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(!existsSync(file));

  // Six commands and a lock left by a process that ended, again and again: never two holders at once.
  const log = join(d, 'held.log');
  const fresh = join(here, '..', 'dist', 'fresh.js');
  const worker = `
    const { lock } = await import(${JSON.stringify('file://' + fresh)});
    const { appendFileSync, writeFileSync } = await import('node:fs');
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let got = 0, tries = 0; got < 12 && tries < 4000; tries++) {
      const release = lock(${JSON.stringify(d)});
      if (release === null) { await sleep(2); continue; }
      appendFileSync(${JSON.stringify(log)}, 'in ' + process.pid + '\\n');
      await sleep(3);
      appendFileSync(${JSON.stringify(log)}, 'out ' + process.pid + '\\n');
      // Every third time it ends as a command that was killed would: its lock stays, naming a process that is gone.
      if (++got % 3 === 0) writeFileSync(${JSON.stringify(file)}, '999999'); else release();
    }`;
  writeFileSync(file, '999999');
  const done = await Promise.all(Array.from({ length: 6 }, () => new Promise(res => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', worker], { env });
    let err = ''; p.stderr.on('data', x => { err += x; }); p.on('exit', code => res({ code, err }));
  })));
  for (const x of done) assert.equal(x.code, 0, x.err);
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 6 * 12 * 2);
  for (let i = 0; i < lines.length; i += 2) {
    assert.match(lines[i], /^in /, `line ${i}: ${lines.slice(Math.max(0, i - 2), i + 3).join(' | ')}`);
    assert.equal(lines[i + 1], lines[i].replace('in', 'out'), `two holders at once near line ${i}: ${lines.slice(Math.max(0, i - 2), i + 4).join(' | ')}`);
  }
});
