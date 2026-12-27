// A request to the root of a host (fetch("http://localhost:3000")) has its address in the code. It is said as a call to
// the root of that host, with the host: not as a call whose address is not in the code, which is kept for an address
// that is not written or is known only when the program runs. No route is made for it, so it is matched to nothing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import * as routes from '../dist/routes.js';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' };
const Root = 'HTTP call to the root of a host: it has no path to match a route by';
const None = 'HTTP call whose address is not in the code';

let dir, gaps, edges;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-root-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), '{ "name": "pings", "type": "module" }\n');
  writeFileSync(join(dir, 'src', 'pings.ts'), [
    'export async function studio() { await fetch("http://localhost:3000"); }',
    'export async function slash() { await fetch("https://api.example.com/?probe=1"); }',
    'export async function health() { await fetch("http://localhost:3000/health"); }',
    'export async function given(url: string) { await fetch(url); }',
    'export async function port(p: number) { await fetch(`http://127.0.0.1:${p}`); }',
    'export async function own() { await fetch("/"); }',
    ''].join('\n'));
  const r = spawnSync(process.execPath, [bin, 'index', '.'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'), { readOnly: true });
  gaps = db.prepare('SELECT reason, line, attrs FROM gaps ORDER BY line').all().map(g => ({ reason: g.reason, line: g.line, detail: JSON.parse(g.attrs ?? '{}').detail ?? null }));
  edges = db.prepare("SELECT dst, evidence_line AS line FROM edges WHERE rel = 'calls_http' ORDER BY evidence_line").all();
  db.close();
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('which addresses are the root of a written host', () => {
  for (const [raw, host] of [['http://localhost:3000', 'localhost:3000'], ['http://localhost:3000/', 'localhost:3000'], ['https://api.example.com/?probe=1', 'api.example.com'],
    ['https://user:secret@api.example.com', 'api.example.com'],
    ['http://localhost:3000/health', null], ['http://{}', null], ['http://127.0.0.1:{}', null], ['{}', null], ['/', null], ['', null], ['http://host/{}', null]])
    assert.equal(routes.rootHost(raw), host, raw);
});

test('a request to the root of a host is said with its host, and not as an address that is not in the code', () => {
  assert.deepEqual(gaps.filter(g => g.line === 1), [{ reason: Root, line: 1, detail: 'fetch, to localhost:3000' }]);
  assert.deepEqual(gaps.filter(g => g.line === 2), [{ reason: Root, line: 2, detail: 'fetch, to api.example.com' }]);
  const page = readFileSync(join(dir, '.ctx', 'gaps.md'), 'utf8');
  assert.match(page, /root of a host/);
  assert.match(page, /`src\/pings\.ts:1`: fetch, to localhost:3000/);
});

test('an address with a path is a call, and an address given by a caller or built from a value is not said to be a root', () => {
  assert.deepEqual(edges.map(e => [e.dst, e.line]), [['http:route:GET /health', 3]]);
  assert.deepEqual(gaps.filter(g => g.line === 3), []);
  // A path with no host in front of it is not the root of a written host: as before.
  assert.deepEqual(gaps.filter(g => g.line === 6).map(g => g.reason), [None]);
  assert.deepEqual(gaps.filter(g => g.reason === Root).map(g => g.line), [1, 2]);
});
