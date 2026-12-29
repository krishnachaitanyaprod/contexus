// History is part of a reply when it is asked for, or when the task's own words are about change over time; never otherwise.
// With it: the commits that changed the code named (commit, day, subject, never who), and, when the newest of them and
// the commit before it are both kept, what it changed in routes and members first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=Planted Person', '-c', 'user.email=planted@example.com', ...a], { encoding: 'utf8' });
let work, shop;
const put = (file, body) => { mkdirSync(dirname(join(shop, file)), { recursive: true }); writeFileSync(join(shop, file), body); };
const commit = (message) => { git(shop, 'add', '-A'); const r = git(shop, 'commit', '-q', '-m', message); assert.equal(r.status, 0, r.stderr); return git(shop, 'rev-parse', 'HEAD').stdout.trim(); };
const ask = (tool, ...args) => { const r = run(shop, 'retrieve', tool, ...args); return r.stdout + r.stderr; };
let first, second;

before(() => {
  work = mkdtempSync(join(tmpdir(), 'ctx-hist-'));
  shop = join(work, 'shop');
  mkdirSync(shop);
  git(shop, 'init', '-q', '-b', 'main');
  put('package.json', JSON.stringify({ name: 'shop', dependencies: { express: '4.0.0' } }));
  put('.gitignore', '.ctx/\n');
  put('src/app.ts', `import express from 'express';\nconst app = express();\nexport function total(n: number) { return n; }\napp.get('/orders/:id', (req, res) => { res.json({ id: req.params.id, total: total(1) }); });\n`);
  first = commit('Orders can be read');
  put('src/app.ts', `import express from 'express';\nconst app = express();\nexport function total(n: number) { return n * 2; }\napp.get('/orders/:id', (req, res) => { res.json({ id: req.params.id, total: total(1) }); });\napp.delete('/orders/:id', (req, res) => { res.json({ gone: total(0) }); });\n`);
  second = commit('Double the total for jane.planted@example.com');
  const r = run(shop, 'index');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
after(() => rmSync(work, { recursive: true, force: true }));

test('no history unless asked for or the task is about change over time', () => {
  const plain = ask('context', 'symbols=total');
  assert.doesNotMatch(plain, /changed lately|Double the total/);
  const impact = ask('impact', 'entity=total');
  assert.doesNotMatch(impact, /changed lately|Double the total/);
  const asked = ask('context', 'symbols=total', 'history=true');
  assert.match(asked, new RegExp(`changed lately \\(2\\)\\n  commit ${second.slice(0, 7)} \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:Z|[+-]\\d\\d:\\d\\d) "Double the total for \\[masked\\]" \\(changed total\\)  src/app.ts:3`));
  assert.match(asked, new RegExp(`commit ${first.slice(0, 7)} `));
  assert.doesNotMatch(asked, /planted/i);
  const byWords = ask('context', 'task=total is wrong since the last release', 'symbols=total');
  assert.match(byWords, /changed lately/);
  assert.match(byWords, /because the task's words are about change over time: history=false leaves them out/);
  assert.doesNotMatch(ask('context', 'task=total is wrong since the last release', 'symbols=total', 'history=false'), /changed lately/);
  assert.match(ask('impact', 'entity=total', 'history=true'), /changed lately/);
});

test('what the newest commit changed in routes comes first when both commits are kept, and is pointed to when they are not', () => {
  const before = ask('impact', 'entity=total', 'history=true');
  assert.match(before, new RegExp(`contexus diff ${second.slice(0, 7)}\\^ ${second.slice(0, 7)}`));
  const read = run(shop, 'revisions', 'read', first, second);
  assert.equal(read.status, 0, read.stderr + read.stdout);
  const kept = ask('impact', 'entity=total', 'history=true');
  assert.match(kept, /what that changed in routes, messages and members \(\d\)\n  added .*DELETE \/orders\/\{\}/);
  assert.ok(kept.indexOf('what that changed in routes') < kept.indexOf('changed lately'));
});

test('lines not committed yet are said', () => {
  put('src/app.ts', `import express from 'express';\nconst app = express();\nexport function total(n: number) { return n * 3; }\napp.get('/orders/:id', (req, res) => { res.json({ id: req.params.id, total: total(1) }); });\napp.delete('/orders/:id', (req, res) => { res.json({ gone: total(0) }); });\n`);
  assert.match(ask('impact', 'entity=total', 'history=true'), /not committed yet total/);
});
