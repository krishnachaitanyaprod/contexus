// An issue tied to a file by a commit that names it is given beside a thing in that file only when the commit changed
// that thing's own lines; a line of code that names an issue stays a tie of the whole file. Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
let dir, homeDir, kh, first, second;
const Site = 'https://acme.atlassian.net', Tenant = 'acme.atlassian.net';
const env = () => ({ ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: 'http://127.0.0.1:9/v2/mcp' });
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: env() });
const ask = (tool, ...args) => { const r = run('retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
let when = Date.parse('2026-03-01T10:00:00Z');
const git = (...a) => { when += 86400_000; const d = new Date(when).toISOString(); const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
const file = (p) => join(dir, p);
const edit = (p, from, to) => { const s = readFileSync(file(p), 'utf8'); assert.ok(s.includes(from), from); writeFileSync(file(p), s.replace(from, to)); };
/** The issues a reply gives beside what was asked, by the rule that tied them. */
const keys = (rule, tool, ...q) => [...new Set(ask(tool, ...q).items.filter(i => i.rule === rule).map(i => i.source.key))].sort();
const byCommit = (...q) => keys('git.issue-key', 'impact', ...q);

const Util = [
  'export function validatePostalCode(code: string): boolean {',
  '  return code.length > 0;',
  '}',
  '',
  'export function sessionAuth(token: string): boolean {',
  '  return token.length > 10;',
  '}',
  '',
  '// SHIP-4: amounts are in cents',
  'export function formatMoney(cents: number): string {',
  '  return (cents / 100).toFixed(2);',
  '}',
  '',
  'export class Basket {',
  '  add(n: number): number { return n; }',
  '  clear(): void {}',
  '}',
  ''].join('\n');

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-issue-scope-'));
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-issue-scope-home-'));
  git('init', '-q');
  mkdirSync(file('src'));
  writeFileSync(file('package.json'), JSON.stringify({ name: 'shop' }));
  writeFileSync(file('src/util.ts'), Util);
  first = commit('Initial service');
  edit('src/util.ts', 'return code.length > 0;', 'return /^\\d{5}$/.test(code);');
  second = commit('SHIP-1: reject ZIP codes that are not five digits');
  edit('src/util.ts', 'clear(): void {}', 'clear(): void { /* emptied */ }');
  commit('SHIP-2: clearing a basket');
  edit('src/util.ts', "export function sessionAuth", "import { join } from 'node:path';\nexport const Sep = join('a', 'b');\n\nexport function sessionAuth");
  commit('SHIP-3: a constant between the functions');
  assert.equal(run('index', '.').status, 0);
  process.env.CONTEXUS_HOME = homeDir;
  const k = await import('../dist/knowledge/db.js');
  const home = await import('../dist/knowledge/home.js');
  mkdirSync(home.tenantDir(Tenant), { recursive: true });
  writeFileSync(join(home.tenantDir(Tenant), 'identity'), 'acct-1\n');
  kh = k.open(home.storePath(Tenant, 'acct-1'), Tenant, 'acct-1');
  for (const [n, summary] of [[1, 'Validate ZIP codes at checkout'], [2, 'Clear the basket'], [3, 'Path separator'], [4, 'Amounts in cents']]) {
    const id = `jira:${10000 + n}`, key = `SHIP-${n}`;
    k.putVersion(kh, { id, source: 'jira', scope: 'jira:project:SHIP', key, title: summary, url: `${Site}/browse/${key}` }, { number: 1, source_time: '2026-03-01T09:00:00Z', how: 'observed' },
      [{ anchor: 'description', title: 'Description', text: `${summary}.` }], [{ id, kind: 'jira:issue', name: summary, attrs: { key, project: 'SHIP' } }], []);
  }
  const fresh = new Date().toISOString();
  kh.prepare('INSERT OR REPLACE INTO syncs(source, scope, started_at, finished_at, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)').run('jira', 'jira:project:SHIP', fresh, fresh, 'complete', '');
  writeFileSync(file('.ctx/sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['SHIP'] } } }));
});
after(() => { kh?.close(); rmSync(dir, { recursive: true, force: true }); rmSync(homeDir, { recursive: true, force: true }); });

test('an issue a commit names is given beside the thing that commit changed, and not beside the others in the file', () => {
  assert.deepEqual(byCommit('entity=validatePostalCode'), ['SHIP-1']);
  assert.deepEqual(byCommit('entity=sessionAuth'), []);
  assert.deepEqual(byCommit('entity=formatMoney'), []);
  // A method's commit is its class's too, and not the next method's.
  assert.deepEqual(byCommit('entity=Basket.clear'), ['SHIP-2']);
  assert.deepEqual(byCommit('entity=Basket'), ['SHIP-2']);
  assert.deepEqual(byCommit('entity=Basket.add'), []);
  assert.deepEqual(byCommit('entity=Sep'), ['SHIP-3']);
});

test('asked about the file, every issue whose commits changed it is given', () => {
  assert.deepEqual(byCommit('entity=src/util.ts'), ['SHIP-1', 'SHIP-2', 'SHIP-3']);
});

test('asked about the issue, the file its commit changed is still reached, and the commit is its history', () => {
  const r = ask('memory', 'about=SHIP-1');
  const tie = r.items.find(i => i.rule === 'git.issue-key');
  assert.equal(tie.dst, 'src/util.ts');
  assert.match(tie.how, new RegExp(`commit ${second.slice(0, 12)} .* names SHIP-1 and changed src/util\\.ts`));
  assert.ok(r.items.some(i => i.dst === 'src/util.ts' && !i.source), 'the file is given as code');
});

test('memory gives the issue as the intent of the thing its commit changed, and of no other thing in the file', () => {
  const of = (about) => ask('memory', `about=${about}`).items.filter(i => i.rule === 'git.issue-key').map(i => [i.source.key, i.memory]);
  assert.deepEqual(of('validatePostalCode'), [['SHIP-1', ['intent', 'history']]]);
  assert.deepEqual(of('sessionAuth'), []);
});

test('a line of code that names an issue ties it to everything in the file, as before', () => {
  for (const e of ['formatMoney', 'validatePostalCode', 'Basket.add', 'src/util.ts'])
    assert.deepEqual(keys('code.issue-key', 'impact', `entity=${e}`), ['SHIP-4'], e);
});

test('the same holds at a kept revision, by the lines that commit has', () => {
  assert.deepEqual(byCommit('entity=validatePostalCode', `rev=${second}`), ['SHIP-1']);
  assert.deepEqual(byCommit('entity=sessionAuth', `rev=${second}`), []);
  assert.deepEqual(byCommit('entity=src/util.ts', `rev=${second}`), ['SHIP-1']);
  assert.deepEqual(byCommit('entity=validatePostalCode', `rev=${first}`), []);
});

test('lines edited and not committed do not move the answer', () => {
  const was = readFileSync(file('src/util.ts'), 'utf8');
  try {
    writeFileSync(file('src/util.ts'), `// one\n// two\n// three\n${was}`);
    assert.equal(run('index', '.').status, 0);
    assert.deepEqual(byCommit('entity=validatePostalCode'), ['SHIP-1']);
    assert.deepEqual(byCommit('entity=sessionAuth'), []);
    assert.deepEqual(byCommit('entity=Basket.clear'), ['SHIP-2']);
  } finally { writeFileSync(file('src/util.ts'), was); assert.equal(run('index', '.').status, 0); }
});
