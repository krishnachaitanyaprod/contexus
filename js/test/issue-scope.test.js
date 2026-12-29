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

// ---- where git cannot say: a clone that stops short, commits to look past, a git that fails, more commits than are kept

const others = [];
after(() => { for (const d of others) rmSync(d, { recursive: true, force: true }); });
/** A clone of the fixture (whole, or of its newest `depth` commits), read, with the same issues asked for. */
const cloneOf = (depth) => {
  const to = mkdtempSync(join(tmpdir(), 'ctx-issue-scope-clone-'));
  others.push(to);
  const r = spawnSync('git', ['clone', '-q', ...(depth ? ['--depth', String(depth)] : []), `file://${dir}`, to], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return to;
};
const runIn = (cwd, more, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...env(), ...more } });
const read = (cwd) => {
  assert.equal(runIn(cwd, {}, 'index', '.').status, 0);
  writeFileSync(join(cwd, '.ctx/sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['SHIP'] } } }));
};
const askIn = (cwd, more, tool, ...args) => { const r = runIn(cwd, more, 'retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const ties = (cwd, more, rule, ...q) => askIn(cwd, more, 'impact', ...q).items.filter(i => i.rule === rule);
const keysOf = (items) => [...new Set(items.map(i => i.source.key))].sort();
const gitIn = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const commitIn = (cwd, msg) => { gitIn(cwd, 'add', '-A'); gitIn(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return gitIn(cwd, 'rev-parse', 'HEAD'); };

test('the commit a shallow clone stops at ties its issue to no code, and the reply says why', () => {
  const one = cloneOf(1);
  read(one);
  // git shows that commit as the one that made every file and every line: nothing is concluded from it.
  for (const e of ['validatePostalCode', 'sessionAuth', 'Sep', 'Basket.clear', 'src/util.ts'])
    assert.deepEqual(keysOf(ties(one, {}, 'git.issue-key', `entity=${e}`)), [], e);
  const r = runIn(one, {}, 'retrieve', 'impact', 'entity=sessionAuth');
  assert.match(r.stdout, /This clone is shallow: the history stops at a commit that names SHIP-3 \(commit [0-9a-f]{12}\)\. Which files that commit changed is not known here/);
  // A line of code that names an issue needs no history.
  assert.deepEqual(keysOf(ties(one, {}, 'code.issue-key', 'entity=formatMoney')), ['SHIP-4']);
  assert.ok(askIn(one, {}, 'memory', 'about=SHIP-4').items.some(i => i.rule === 'code.issue-key' && i.dst === 'src/util.ts'));

  // With one more commit in the clone, the commit that is whole is tied as in the full repository.
  const two = cloneOf(2);
  read(two);
  const sep = ties(two, {}, 'git.issue-key', 'entity=Sep');
  assert.deepEqual(keysOf(sep), ['SHIP-3']);
  assert.ok(sep.every(i => i.possible !== true));
  assert.deepEqual(keysOf(ties(two, {}, 'git.issue-key', 'entity=sessionAuth')), []);
  assert.deepEqual(keysOf(ties(two, {}, 'git.issue-key', 'entity=Basket.clear')), []);
  assert.deepEqual(keysOf(ties(two, {}, 'git.issue-key', 'entity=src/util.ts')), ['SHIP-3']);
});

test('a commit the repository says to look past is not what changed a function', () => {
  const c = cloneOf(0);
  writeFileSync(join(c, 'src/util.ts'), readFileSync(join(c, 'src/util.ts'), 'utf8').split('\n').map(l => l.replace(/^  /, '    ')).join('\n'));
  const reformat = commitIn(c, 'SHIP-2: indent with four spaces');
  read(c);
  // Until the repository says so, it is a commit like any other: it changed these lines.
  assert.deepEqual(keysOf(ties(c, {}, 'git.issue-key', 'entity=sessionAuth')), ['SHIP-2']);
  writeFileSync(join(c, '.git-blame-ignore-revs'), `# reformatting\n${reformat}\n`);
  commitIn(c, 'Commits to look past');
  read(c);
  assert.deepEqual(keysOf(ties(c, {}, 'git.issue-key', 'entity=sessionAuth')), []);
  assert.deepEqual(keysOf(ties(c, {}, 'git.issue-key', 'entity=validatePostalCode')), ['SHIP-1']);
  // The commit that did change the method still ties it, and the file is still the issue's.
  const clear = ties(c, {}, 'git.issue-key', 'entity=Basket.clear');
  assert.deepEqual(keysOf(clear), ['SHIP-2']);
  assert.ok(clear.every(i => i.possible !== true));
  assert.deepEqual(keysOf(ties(c, {}, 'git.issue-key', 'entity=src/util.ts')), ['SHIP-1', 'SHIP-2', 'SHIP-3']);
  // The last changes of the function leave it out the same way.
  const last = (cwd) => runIn(cwd, {}, 'retrieve', 'impact', 'entity=sessionAuth', 'history=true').stdout;
  assert.match(last(c), /"Initial service" \(changed sessionAuth\)/);
  assert.doesNotMatch(last(c), /indent with four spaces/);
});

test('where git cannot say which lines a commit changed, the tie is given as possible, with why', { skip: process.platform === 'win32' }, () => {
  // A git that fails whenever it is asked to follow lines (git log -L), and is git otherwise.
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const fake = mkdtempSync(join(tmpdir(), 'ctx-issue-scope-git-'));
  others.push(fake);
  writeFileSync(join(fake, 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in -L*) exit 128;; esac; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const broken = { PATH: `${fake}:${process.env.PATH}` };
  const got = ties(dir, broken, 'git.issue-key', 'entity=sessionAuth');
  assert.deepEqual(keysOf(got), ['SHIP-1', 'SHIP-2', 'SHIP-3']);
  for (const i of got) {
    assert.equal(i.possible, true, i.source.key);
    assert.match(i.detail, /git could not say which lines of the file the commit changed: whether it changed sessionAuth is not known/);
  }
  const text = runIn(dir, broken, 'retrieve', 'impact', 'entity=sessionAuth').stdout;
  assert.match(text, /possible, inferred by git\.issue-key/);
  assert.match(text, /whether it changed sessionAuth is not known/);
  // Asked about the file, nothing is uncertain: the commits changed it.
  const whole = ties(dir, broken, 'git.issue-key', 'entity=src/util.ts');
  assert.deepEqual(keysOf(whole), ['SHIP-1', 'SHIP-2', 'SHIP-3']);
  assert.ok(whole.every(i => i.possible !== true));
  // A line of code that names an issue is as it was.
  const named = ties(dir, broken, 'code.issue-key', 'entity=sessionAuth');
  assert.deepEqual(keysOf(named), ['SHIP-4']);
  assert.ok(named.every(i => i.possible !== true));
  // With git as it is, the same question has no possible tie.
  assert.deepEqual(ties(dir, {}, 'git.issue-key', 'entity=sessionAuth'), []);
});

test('an issue with more commits than are kept is possible beside a thing none of the kept ones changed', () => {
  const c = cloneOf(0);
  for (let n = 1; n <= 100; n++) {
    writeFileSync(join(c, 'src/util.ts'), readFileSync(join(c, 'src/util.ts'), 'utf8').replace(/clear\(\): void \{.*\}/, `clear(): void { /* ${n} */ }`));
    commitIn(c, `SHIP-2: clearing, again ${n}`);
  }
  read(c);
  const beside = ties(c, {}, 'git.issue-key', 'entity=sessionAuth');
  assert.deepEqual(keysOf(beside), ['SHIP-2']);
  assert.equal(beside[0].possible, true);
  assert.match(beside[0].detail, /101 commits name the issue and changed the file; the 100 compared did not change sessionAuth, and the other 1 were not compared/);
  // Beside the method they did change, it is a plain tie.
  const clear = ties(c, {}, 'git.issue-key', 'entity=Basket.clear');
  assert.deepEqual(keysOf(clear), ['SHIP-2']);
  assert.ok(clear.every(i => i.possible !== true));
});

// Line endings. git grep gives a line of a file with CR LF endings with its CR, which is the end of the line and not
// text of it: a line that names an issue is found whichever ending the file has, in the folder and in a commit.
test('a line of code that names an issue is found in a file with LF endings and in one with CR LF endings', async () => {
  const { mentions } = await import('../dist/knowledge/correlate.js');
  const d = mkdtempSync(join(tmpdir(), 'ctx-issue-scope-endings-'));
  others.push(d);
  gitIn(d, 'init', '-q');
  // The files are kept as they are written here, on every system: no conversion on the way in or out.
  gitIn(d, 'config', 'core.autocrlf', 'false');
  mkdirSync(join(d, 'src'));
  writeFileSync(join(d, 'src/lf.ts'), ['export const a = 1;', '// SHIP-7: kept in cents', 'export const b = 2; // see SHIP-8', ''].join('\n'));
  writeFileSync(join(d, 'src/crlf.ts'), ['export const c = 1;', '// SHIP-7: kept in cents', 'export const e = 2; // see SHIP-9', ''].join('\r\n'));
  const head = commitIn(d, 'two files');
  assert.ok(readFileSync(join(d, 'src/crlf.ts'), 'utf8').includes('\r\n'), 'the file has CR LF endings in the folder');
  assert.ok(spawnSync('git', ['show', 'HEAD:src/crlf.ts'], { cwd: d, encoding: 'utf8' }).stdout.includes('\r\n'), 'and in the commit');
  const expected = [
    { key: 'SHIP-7', file: 'src/crlf.ts', line: 2 }, { key: 'SHIP-9', file: 'src/crlf.ts', line: 3 },
    { key: 'SHIP-7', file: 'src/lf.ts', line: 2 }, { key: 'SHIP-8', file: 'src/lf.ts', line: 3 }];
  const sorted = l => [...l].sort((x, y) => (x.file + x.line < y.file + y.line ? -1 : 1));
  // In the folder as it is, and in the commit.
  assert.deepEqual(sorted(mentions(d, null, ['SHIP']).list), expected);
  assert.deepEqual(sorted(mentions(d, head, ['SHIP']).list), expected);
});

test('a clone whose files git wrote with CR LF endings, as on Windows: the issue a line of code names is beside the code', () => {
  const to = mkdtempSync(join(tmpdir(), 'ctx-issue-scope-crlf-clone-'));
  others.push(to);
  // What Git for Windows does by default, asked for here on every system: LF in the commit, CR LF in the folder.
  const r = spawnSync('git', ['clone', '-q', '-c', 'core.autocrlf=true', `file://${dir}`, to], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(join(to, 'src/util.ts'), 'utf8').includes('\r\n'), 'the clone has CR LF endings');
  assert.equal(gitIn(to, 'status', '--porcelain'), '', 'and git calls it unchanged');
  read(to);
  assert.deepEqual(keysOf(ties(to, {}, 'code.issue-key', 'entity=formatMoney')), ['SHIP-4']);
  assert.ok(askIn(to, {}, 'memory', 'about=SHIP-4').items.some(i => i.rule === 'code.issue-key' && i.dst === 'src/util.ts'));
  // The commits are as in any clone.
  assert.deepEqual(keysOf(ties(to, {}, 'git.issue-key', 'entity=validatePostalCode')), ['SHIP-1']);
});
