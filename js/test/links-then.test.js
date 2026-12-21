// A question about a commit of the past, across repositories: the other repository is taken as it was at its own last
// commit before that one, never as it is linked now. Two small repositories with commit times set here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, when, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a],
  { encoding: 'utf8', env: when ? { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : process.env });
const head = dir => git(dir, null, 'rev-parse', 'HEAD').stdout.trim();
function ask(dir, tool, args = {}) {
  const r = run(dir, 'retrieve', tool, 'format=json', ...Object.entries(args).map(([k, v]) => `${k}=${v}`));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}

const App = `import express from 'express';
const app = express();
app.delete('/orders/:id', async (req, res) => { res.sendStatus(204); });
app.get('/carts/:id', async (req, res) => { res.json({}); });
app.listen(3000);
`;
const client = path => `export async function send(id: string) {\n  return fetch(\`http://shop.internal/${path}/\${id}\`, { method: '${path === 'orders' ? 'DELETE' : 'GET'}' });\n}\n`;

let work, shop, web;
const at = {};

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-then-'));
  shop = join(work, 'shop'); web = join(work, 'web');
  mkdirSync(join(shop, 'src'), { recursive: true }); mkdirSync(join(web, 'src'), { recursive: true });
  // web, January: it calls DELETE /orders/{id}, and its context is committed with it.
  writeFileSync(join(web, 'package.json'), '{ "name": "web" }\n');
  writeFileSync(join(web, 'src', 'client.ts'), client('orders'));
  git(web, null, 'init', '-q');
  assert.equal(run(web, 'index', '.').status, 0);
  git(web, null, 'add', '-A'); git(web, null, 'add', '-f', '.ctx/boundary.json');
  assert.equal(git(web, '2026-01-10T12:00:00Z', 'commit', '-q', '-m', 'calls orders').status, 0);
  at.webThen = head(web);
  // shop, February and April.
  writeFileSync(join(shop, 'package.json'), '{ "name": "shop", "dependencies": { "express": "^4.19.0" } }\n');
  writeFileSync(join(shop, 'src', 'app.ts'), App);
  git(shop, null, 'init', '-q'); git(shop, null, 'add', '-A');
  assert.equal(git(shop, '2026-02-10T12:00:00Z', 'commit', '-q', '-m', 'routes').status, 0);
  at.shopThen = head(shop);
  writeFileSync(join(shop, 'README.md'), 'A shop.\n');
  git(shop, null, 'add', '-A');
  assert.equal(git(shop, '2026-04-10T12:00:00Z', 'commit', '-q', '-m', 'readme').status, 0);
  // web, March: it calls the carts route instead.
  writeFileSync(join(web, 'src', 'client.ts'), client('carts'));
  assert.equal(run(web, 'index', '.').status, 0);
  git(web, null, 'add', '-A');
  assert.equal(git(web, '2026-03-10T12:00:00Z', 'commit', '-q', '-m', 'calls carts').status, 0);
  assert.equal(run(shop, 'index', '.').status, 0);
  const l = run(shop, 'link', '../web');
  assert.equal(l.status, 0, l.stderr + l.stdout);
});
after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

const fromWeb = r => r.items.filter(i => i.other_repository?.service === 'web');

test('as linked now, the other repository calls the carts route and not the orders route', () => {
  assert.equal(fromWeb(ask(shop, 'impact', { entity: 'DELETE /orders/{}' })).length, 0);
  assert.ok(fromWeb(ask(shop, 'impact', { entity: 'GET /carts/{}' })).length > 0);
});

test('asked about an older commit, the other repository is taken at its last commit before that one', () => {
  const then = ask(shop, 'impact', { entity: 'DELETE /orders/{}', rev: at.shopThen });
  const items = fromWeb(then);
  assert.ok(items.length > 0, JSON.stringify(then.notes));
  assert.ok(items.every(i => i.other_repository.context_at.includes(at.webThen.slice(0, 12)) && /as committed there/.test(i.other_repository.context_at)), JSON.stringify(items.map(i => i.other_repository)));
  const note = then.notes.find(n => /worked out now/.test(n));
  assert.ok(note, JSON.stringify(then.notes));
  assert.ok(note.includes(at.webThen.slice(0, 10)) && /What is linked now was not used/.test(note));
  // Picked by commit time alone: said to be a candidate, never the revision that was in use.
  assert.ok(items.every(i => i.other_repository.revision_basis === 'candidate_by_time' && /a candidate by commit time, not a recorded dependency/.test(i.other_repository.context_at)));
  assert.match(note, /nothing recorded says that it was the revision deployed or in use then/);
  // Links made now are the recorded ones.
  assert.ok(fromWeb(ask(shop, 'impact', { entity: 'GET /carts/{}' })).every(i => i.other_repository.revision_basis === 'recorded'));
  // The route it calls now was not called then.
  assert.equal(fromWeb(ask(shop, 'impact', { entity: 'GET /carts/{}', rev: at.shopThen })).length, 0);
});

test('a neighbour with no commit that old is named as not placed, and nothing is shown for it', () => {
  const old = join(work, 'old');
  mkdirSync(join(old, 'src'), { recursive: true });
  writeFileSync(join(old, 'package.json'), '{ "name": "old", "dependencies": { "express": "^4.19.0" } }\n');
  writeFileSync(join(old, 'src', 'app.ts'), App);
  git(old, null, 'init', '-q'); git(old, null, 'add', '-A');
  assert.equal(git(old, '2025-12-01T12:00:00Z', 'commit', '-q', '-m', 'routes').status, 0);
  const first = head(old);
  writeFileSync(join(old, 'README.md'), 'Old.\n'); git(old, null, 'add', '-A');
  assert.equal(git(old, '2026-05-01T12:00:00Z', 'commit', '-q', '-m', 'readme').status, 0);
  assert.equal(run(old, 'index', '.').status, 0);
  assert.equal(run(old, 'link', '../web').status, 0);
  const then = ask(old, 'impact', { entity: 'DELETE /orders/{}', rev: first });
  assert.equal(fromWeb(then).length, 0);
  assert.ok(then.notes.some(n => /Not placed, so nothing is said about them: web \(it has no commit that old/.test(n)), JSON.stringify(then.notes));
});

test('a neighbour this commit pins as a submodule is taken at the pinned commit, and said to be pinned', () => {
  const hub = join(work, 'hub');
  mkdirSync(join(hub, 'src'), { recursive: true });
  writeFileSync(join(hub, 'package.json'), '{ "name": "hub", "dependencies": { "express": "^4.19.0" } }\n');
  writeFileSync(join(hub, 'src', 'app.ts'), App);
  git(hub, null, 'init', '-q');
  assert.equal(git(hub, null, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', web, 'web').status, 0);
  // Pinned at the January commit of web, in a commit of hub made in June: by time alone the March commit would be picked.
  assert.equal(git(join(hub, 'web'), null, 'checkout', '-q', at.webThen).status, 0);
  git(hub, null, 'add', '-A');
  assert.equal(git(hub, '2026-06-10T12:00:00Z', 'commit', '-q', '-m', 'pins web').status, 0);
  const pinned = head(hub);
  writeFileSync(join(hub, 'README.md'), 'Hub.\n'); git(hub, null, 'add', '-A');
  assert.equal(git(hub, '2026-07-10T12:00:00Z', 'commit', '-q', '-m', 'readme').status, 0);
  assert.equal(run(hub, 'index', '.').status, 0);
  const l = run(hub, 'link', './web');
  assert.equal(l.status, 0, l.stderr + l.stdout);
  const then = ask(hub, 'impact', { entity: 'DELETE /orders/{}', rev: pinned });
  const items = then.items.filter(i => i.other_repository?.revision_basis === 'pinned');
  assert.ok(items.length > 0, JSON.stringify([then.notes, then.items.map(i => i.other_repository)]));
  assert.ok(items.every(i => i.other_repository.context_at.includes(at.webThen.slice(0, 12)) && /pins as a submodule/.test(i.other_repository.context_at)));
});
