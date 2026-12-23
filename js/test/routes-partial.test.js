// A request whose route cannot be told for sure: routes read without the prefix they are served under (a plugin or
// router mounted where the reader could not see) are given back as candidates, said to fit only in part, and no
// code is walked. Found on Wiki.js (held-out keys, 2026-12-22): DELETE /_api/users/{} was answered with the walk of
// DELETE /:groupId/users/:userId, a group's member removal, because `{}` stood in for `_api`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const routes = await import(pathToFileURL(join(here, '..', 'dist', 'routes.js')).href);
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });

let work, app;

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-partial-'));
  app = join(work, 'app');
  mkdirSync(join(app, 'src', 'api'), { recursive: true });
  writeFileSync(join(app, 'package.json'), '{ "name": "app", "dependencies": { "fastify": "^5.0.0" } }\n');
  // Two plugins nothing in the repository registers: their routes are read with no prefix.
  writeFileSync(join(app, 'src', 'api', 'users.ts'), [
    "import type { FastifyInstance } from 'fastify';",
    '',
    'export default async function users(app: FastifyInstance) {',
    "  app.delete('/:userId', async () => removeUser());",
    '}',
    '',
    'export function removeUser() {',
    '  return 1;',
    '}',
    ''].join('\n'));
  writeFileSync(join(app, 'src', 'api', 'groups.ts'), [
    "import type { FastifyInstance } from 'fastify';",
    '',
    'export default async function groups(app: FastifyInstance) {',
    "  app.delete('/:groupId/users/:userId', async () => unassignUser());",
    "  app.delete('/cache', async () => 0);",
    "  app.put('/:groupId/name', async () => renameGroup());",
    '}',
    '',
    'export function unassignUser() {',
    '  return 2;',
    '}',
    '',
    'export function renameGroup() {',
    '  return 4;',
    '}',
    ''].join('\n'));
  // A plugin registered with its prefix where the reader sees it: its route has the whole path.
  writeFileSync(join(app, 'src', 'items.ts'), [
    "import type { FastifyInstance } from 'fastify';",
    '',
    'export default async function items(app: FastifyInstance) {',
    "  app.delete('/:id', async () => removeItem());",
    '}',
    '',
    'export function removeItem() {',
    '  return 3;',
    '}',
    ''].join('\n'));
  writeFileSync(join(app, 'src', 'server.ts'), [
    "import Fastify from 'fastify';",
    "import items from './items';",
    '',
    'const server = Fastify();',
    "server.register(items, { prefix: '/api/items' });",
    'server.listen({ port: 3000 });',
    ''].join('\n'));
  git(app, 'init', '-q'); git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'start');
  const r = run(app, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

after(() => rmSync(work, { recursive: true, force: true }));

test('brief: a request no route is known by in whole is given candidates that fit in part, said so, and nothing is walked', () => {
  const r = run(app, 'brief', 'DELETE /_api/users/{}');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /candidates \(2\)/, r.stdout);
  assert.match(r.stdout, /DELETE \/\{\}\/users\/\{\}/, r.stdout);          // the group's member removal: `{}` would stand for `_api`
  assert.match(r.stdout, /http_route DELETE \/\{\}\s/, r.stdout);           // the user removal, read without its prefix
  assert.match(r.stdout, /fits? it only in part/, r.stdout);
  assert.match(r.stdout, /not known/, r.stdout);
  assert.doesNotMatch(r.stdout, /DELETE \/cache/, r.stdout);                // a fixed part of the route the request does not name
  assert.doesNotMatch(r.stdout, /WHAT IT DOES/, r.stdout);
  assert.doesNotMatch(r.stdout, /unassignUser|removeUser/, r.stdout);       // no code of either route is walked
});

test('slice and impact give the same candidates and the same note, with no items', () => {
  for (const tool of ['slice', 'impact']) {
    const r = run(app, 'retrieve', tool, 'format=json', 'entity=DELETE /_api/users/{}');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const j = JSON.parse(r.stdout);
    assert.equal(j.items.length, 0, tool);
    assert.equal(j.candidates?.[0]?.of?.length, 2, `${tool}: ${r.stdout}`);
    assert.ok(j.notes.some(n => /only in part/.test(n) && /not known/.test(n)), `${tool}: ${j.notes.join(' | ')}`);
  }
});

test('one route that fits only in part is a candidate too, not an answer', () => {
  const r = run(app, 'brief', 'PUT /_api/groups/{}/name');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /candidates \(1\)/, r.stdout);
  assert.match(r.stdout, /PUT \/\{\}\/name/, r.stdout);
  assert.match(r.stdout, /The route below fits it only in part/, r.stdout);
  assert.doesNotMatch(r.stdout, /WHAT IT DOES|renameGroup/, r.stdout);
});

test('a number or a UUID filling a variable of a route read without its prefix is answered, and marked as a partial match, not a confirmed one', () => {
  for (const value of ['42', '3f2b8c1e-0a4d-4c6e-9b1a-2d3e4f5a6b7c']) {
    const asked = `DELETE /${value}`;
    const r = run(app, 'brief', asked);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.split('\n');
    assert.match(lines[0], /^http_route DELETE \/\{\}$/, r.stdout);
    assert.match(lines[1], /^PARTIAL MATCH: .*only in part.*not confirmed/, r.stdout);
    assert.match(r.stdout, /removeUser/, r.stdout);
    const j = JSON.parse(run(app, 'brief', asked, '--json').stdout);
    assert.equal(j.about.fit, 'partial', JSON.stringify(j.about));
    assert.match(j.about.note, /not confirmed/);
    const found = JSON.parse(run(app, 'retrieve', 'resolve', 'format=json', `entity=${asked}`).stdout);
    assert.equal(found.items.find(i => i.section === 'match')?.fit, 'partial', JSON.stringify(found.items));
    for (const tool of ['slice', 'impact']) {
      const t = JSON.parse(run(app, 'retrieve', tool, 'format=json', `entity=${asked}`).stdout);
      assert.ok(t.items.length > 0, tool);
      assert.ok(t.notes.some(n => /only in part/.test(n) && /not confirmed/.test(n)), `${tool}: ${t.notes.join(' | ')}`);
    }
  }
});

test('a route asked as it was read is answered, as is a request to a route whose whole path is known', () => {
  const asRead = run(app, 'brief', 'DELETE /{}/users/{}');
  assert.equal(asRead.status, 0, asRead.stdout + asRead.stderr);
  assert.match(asRead.stdout, /WHAT IT DOES/, asRead.stdout);
  assert.match(asRead.stdout, /unassignUser/, asRead.stdout);
  const sent = run(app, 'brief', 'DELETE /api/items/3');                    // a value in the request, for the route's {}
  assert.equal(sent.status, 0, sent.stdout + sent.stderr);
  assert.match(sent.stdout, /http_route DELETE \/api\/items\/\{\}/, sent.stdout);
  assert.match(sent.stdout, /removeItem/, sent.stdout);
  assert.doesNotMatch(sent.stdout, /PARTIAL MATCH|only in part/, sent.stdout);   // its whole path is known
  assert.equal(JSON.parse(run(app, 'brief', 'DELETE /api/items/3', '--json').stdout).about.fit, undefined);
});

test('route parts: what a route takes for a value, and what a request leaves open', () => {
  assert.equal(routes.guessed('DELETE /_api/users/{}', 'DELETE /{}/users/{}', false), 1);
  assert.equal(routes.guessed('DELETE /api/items/3', 'DELETE /api/items/{}', false), 0);   // a value, not a word
  assert.equal(routes.guessed('GET /orders/3f2b8c1e-0a4d-4c6e-9b1a-2d3e4f5a6b7c', 'GET /orders/{}', false), 0);
  assert.equal(routes.guessed('GET /users/me', 'GET /users/{}', false), 1);
  assert.equal(routes.guessed('DELETE /{}/users/{}', 'DELETE /{}/users/{}', false), 0);
  assert.equal(routes.guessed('POST /_api/sites/{}/pages', 'POST /sites/{}/pages', true), 0);
  assert.equal(routes.unnamed('DELETE /_api/users/{}', 'DELETE /cache', true), 1);
  assert.equal(routes.unnamed('DELETE /_api/users/{}', 'DELETE /{}', true), 0);
});
