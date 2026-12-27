// `compare` with the working folder reads the folder the way a commit is read, which takes as long as a read of the
// repository. Asked again with the folder as it was, the revision kept then answers and nothing is read; any file
// edited, added, taken away or renamed since is read again.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });

let dir;
const compare = () => { const r = run(dir, 'retrieve', 'compare', 'format=json', 'from=HEAD'); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const routes = c => c.changes.map(x => /^http_route (\S+ \/\S*)$/.exec(x.statement) ? `${x.change} ${/^http_route (.*)$/.exec(x.statement)[1]}` : null).filter(Boolean).sort();
const put = (file, body) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), body); };
const router = (name, ...paths) => `import { Router } from 'express';\nexport const ${name} = Router();\n${paths.map(p => `${name}.get('${p}', (_req, res) => res.json({ ok: true }));`).join('\n')}\n`;
const App = `import express from 'express';\nimport { orders } from './orders';\nimport { users } from './users';\nconst app = express();\napp.use(orders);\napp.use(users);\napp.listen(3000);\n`;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-working-'));
  put('package.json', '{ "name": "shop", "dependencies": { "express": "4.19.2" } }\n');
  put('.gitignore', '.ctx\nscratch/\n');
  put('src/app.ts', App);
  put('src/orders.ts', router('orders', '/orders'));
  put('src/users.ts', router('users', '/users'));
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'start');
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** Asked twice with the folder untouched between: the first reads it, the second does not, and both say the same. */
function readOnce(expected, what) {
  const first = compare();
  assert.equal(first.to.working, true, what);
  assert.equal(first.to.read_now, true, `${what}: the folder as it is now is read`);
  assert.deepEqual(routes(first), expected, what);
  const second = compare();
  assert.equal(second.to.read_now, false, `${what}: asked again with nothing changed, nothing is read`);
  assert.equal(second.to.revision, first.to.revision);
  assert.deepEqual(second.changes, first.changes);
}

test('the working folder is read once for each state of it: an edit, a new file, a file taken away and a renamed one are each read again', () => {
  put('src/orders.ts', router('orders', '/orders', '/orders/open'));
  readOnce(['added GET /orders/open'], 'a tracked file edited');

  // The same file edited again: the same list of uncommitted files, other bytes.
  put('src/orders.ts', router('orders', '/orders', '/orders/open', '/orders/late'));
  readOnce(['added GET /orders/late', 'added GET /orders/open'], 'the edited file edited again');

  // A file git does not track and does not ignore is part of the working folder.
  put('src/stock.ts', router('stock', '/stock'));
  readOnce(['added GET /orders/late', 'added GET /orders/open', 'added GET /stock'], 'a new file not in git');

  // One that git ignores is not read with the folder, so it changes nothing: the read is used again.
  put('scratch/notes.ts', router('notes', '/notes'));
  const ignored = compare();
  assert.equal(ignored.to.read_now, false, 'a file git ignores is not a change of what is read');
  assert.deepEqual(routes(ignored), ['added GET /orders/late', 'added GET /orders/open', 'added GET /stock']);

  rmSync(join(dir, 'src', 'users.ts'));
  readOnce(['added GET /orders/late', 'added GET /orders/open', 'added GET /stock', 'removed GET /users'], 'a tracked file taken away');

  renameSync(join(dir, 'src', 'stock.ts'), join(dir, 'src', 'warehouse.ts'));
  const renamed = compare();
  assert.equal(renamed.to.read_now, true, 'a renamed file is read again');
  assert.ok(renamed.changes.some(x => /src\/warehouse\.ts/.test(JSON.stringify(x))) && !renamed.changes.some(x => /src\/stock\.ts/.test(JSON.stringify(x))), JSON.stringify(renamed.changes.map(x => x.statement)));
  assert.equal(compare().to.read_now, false);

  // The same bytes written again are no change.
  writeFileSync(join(dir, 'src', 'orders.ts'), readFileSync(join(dir, 'src', 'orders.ts')));
  assert.equal(compare().to.read_now, false, 'a file written again with the same bytes is not read again');
});

test('a commit ends the reuse: the working folder is then the commit, and a later edit is read', () => {
  git(dir, 'add', '-A'); assert.equal(git(dir, 'commit', '-q', '-m', 'more').status, 0);
  const clean = compare();
  assert.equal(clean.to.working, false);
  assert.deepEqual(clean.changes, []);
  put('src/orders.ts', router('orders', '/orders'));
  const c = compare();
  assert.equal(c.to.read_now, true);
  assert.deepEqual(routes(c), ['removed GET /orders/late', 'removed GET /orders/open']);
});
