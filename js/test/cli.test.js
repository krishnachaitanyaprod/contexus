// The command line and the MCP server as a person and a coding agent meet them: help for every command, what a
// retrieval came to as a field of the JSON reply, the same reply by both ways, and a session over a git repository.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', GIT_TERMINAL_PROMPT: '0' };
let work;
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const git = (cwd, ...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const repo = name => { const d = join(work, name); cpSync(join(here, 'fixtures', 'setup'), d, { recursive: true }); return d; };
const mcp = (cwd, ...messages) => {
  const r = spawnSync(process.execPath, [bin, 'mcp'], { cwd, encoding: 'utf8', env, input: messages.map(m => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n' });
  return r.stdout.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
};
before(() => { work = mkdtempSync(join(tmpdir(), 'contexus-cli-')); });
after(() => rmSync(work, { recursive: true, force: true }));

const Commands = ['init', 'index', 'status', 'link', 'find', 'brief', 'flow', 'callers', 'show', 'code', 'diff', 'doctor', 'compare', 'revisions', 'retrieve', 'mcp', 'sql'];

test('help retrieve names every tool the server has, and the advice to install the .NET reader names this version', async () => {
  const { Tools } = await import('../dist/serve/tools.js');
  const page = run(work, 'help', 'retrieve').stdout;
  for (const t of Tools) assert.match(page, new RegExp(`\\b${t.name}\\b`), `help retrieve names ${t.name}`);
  const { dotnetMissing } = await import('../dist/harvest.js');
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  // `dotnet tool install -g Contexus` alone finds no preview: NuGet answers that the package is not there.
  assert.ok(dotnetMissing().includes(`dotnet tool install -g Contexus --version ${version}`), dotnetMissing());
});

test('help lists every command, and every command has a page with its usage and an example', () => {
  const main = run(work, 'help');
  assert.equal(main.status, 0);
  for (const c of Commands) {
    assert.match(main.stdout, new RegExp(`^  ${c} +\\S`, 'm'), `${c} is in the list`);
    const page = run(work, 'help', c);
    assert.equal(page.status, 0, `help ${c}: ${page.stderr}`);
    assert.match(page.stdout, new RegExp(`^Usage: contexus ${c}\\b`), `help ${c} starts with its usage`);
    assert.match(page.stdout, /Examples?:/, `help ${c} has an example`);
    // The same page by `<command> --help`, and nothing is run to give it.
    assert.equal(run(work, c, '--help').stdout, page.stdout, `${c} --help is the page`);
  }
  // Nothing the list names is unknown to the program, and a name it does not have is said so.
  const none = run(work, 'nosuchcommand');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /unknown command nosuchcommand/);
  assert.equal(run(work, 'help', 'nosuchcommand').status, 1);
});

test('run as the .NET tool, help names the command a person types there', () => {
  const r = spawnSync(process.execPath, [bin, 'help'], { cwd: work, encoding: 'utf8', env: { ...env, CONTEXUS_COMMAND: 'contexus-dotnet' } });
  assert.match(r.stdout, /Usage: contexus-dotnet <command>/);
  assert.doesNotMatch(r.stdout, /Usage: contexus </);
});

test('what a retrieval came to is a field of the JSON reply; the exit code is 0 for a reply and 1 for none', () => {
  const d = repo('outcome');
  const ask = (...a) => { const r = run(d, 'retrieve', ...a, 'format=json'); return { status: r.status, doc: JSON.parse(r.stdout) }; };
  // Nothing read yet: no reply can be made, and the JSON says which way.
  let r = ask('impact', 'entity=price');
  assert.equal(r.status, 1); assert.equal(r.doc.outcome, 'not_read'); assert.match(r.doc.error, /run `contexus index`/);
  assert.equal(run(d, 'index', '.').status, 0);
  r = ask('impact', 'entity=price');
  assert.equal(r.status, 0); assert.equal(r.doc.outcome, 'answered'); assert.ok(r.doc.items.length > 0);
  r = ask('impact', 'entity=nosuchthing');
  assert.equal(r.status, 0); assert.equal(r.doc.outcome, 'not_found'); assert.deepEqual(r.doc.not_found, ['nosuchthing']);
  r = ask('impact');
  assert.equal(r.status, 1); assert.equal(r.doc.outcome, 'wrong_use'); assert.match(r.doc.error, /impact needs entity=/);
  // Without format=json a reply that cannot be made is a sentence on the error output, as it always was.
  const plain = run(d, 'retrieve', 'impact');
  assert.equal(plain.status, 1); assert.equal(plain.stdout, ''); assert.match(plain.stderr, /impact needs entity=/);
});

test('a tool gives the same reply over MCP and from the command line, and the server says when nothing was read', () => {
  const d = repo('both-ways');
  // No store: the server starts, lists its tools, and a call says what to run.
  let got = mcp(d, { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { id: 2, method: 'tools/list' }, { id: 3, method: 'tools/call', params: { name: 'impact', arguments: { entity: 'price' } } },
    { id: 4, method: 'tools/call', params: { name: 'status', arguments: {} } });
  assert.match(got[0].result.instructions, /Marks: inferred \(worked out by a named rule/);
  const names = got[1].result.tools.map(t => t.name);
  assert.deepEqual(names, ['context', 'memory', 'resolve', 'neighbours', 'slice', 'impact', 'evidence', 'compare', 'status', 'revisions']);
  assert.equal(got[2].result.isError, true);
  assert.match(got[2].result.content[0].text, /run `contexus index`/);
  assert.equal(got[3].result.isError, false);
  assert.match(got[3].result.content[0].text, /^Nothing has been read in /);
  assert.equal(run(d, 'index', '.').status, 0);
  for (const [name, args, cli] of [['impact', { entity: 'price' }, ['entity=price']], ['slice', { entity: 'checkout' }, ['entity=checkout']], ['status', {}, []], ['resolve', { entity: 'price', format: 'json' }, ['entity=price', 'format=json']]]) {
    got = mcp(d, { id: 1, method: 'tools/call', params: { name, arguments: args } });
    const line = run(d, 'retrieve', name, ...cli);
    assert.equal(line.status, 0, line.stderr);
    assert.equal(got[0].result.content[0].text.trim(), line.stdout.trim(), `${name} is the same by both ways`);
  }
});

test('status reads and writes nothing, and says what the next question will do', () => {
  const d = repo('status');
  let r = run(d, 'status');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^Nothing has been read in .* yet\. Run `contexus init` here\./);
  assert.ok(!existsSync(join(d, '.ctx')), 'status made no folder');
  assert.equal(run(d, 'index', '.').status, 0);
  const before = statSync(join(d, '.ctx', 'store.db')).mtimeMs;
  r = run(d, 'status');
  assert.match(r.stdout, /Changed:   no file the context depends on changed since the read\./);
  assert.match(r.stdout, /Next:      a question is answered from the context as it is\./);
  assert.match(r.stdout, /Revisions: none kept yet\./);
  assert.match(r.stdout, /Services:  none listed/);
  appendFileSync(join(d, 'src', 'price.ts'), 'export const more = 1;\n');
  const j = JSON.parse(run(d, 'status', '--json').stdout);
  assert.deepEqual(j.changed, { files: 1, first: ['src/price.ts'] });
  assert.equal(j.next_answer, 'reads again first');
  assert.equal(j.revisions, null);
  assert.equal(statSync(join(d, '.ctx', 'store.db')).mtimeMs, before);
  assert.ok(!existsSync(join(d, '.ctx', 'versions.db')), 'status kept no revision');
  assert.equal(run(d, 'status', '--nope').status, 1);
});

test('a session over a git repository: commit, branch, edit, and two commands at once', async () => {
  const d = repo('session');
  git(d, 'init', '-q', '-b', 'main'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'first');
  const first = git(d, 'rev-parse', 'HEAD');
  assert.equal(run(d, 'init').status, 0);
  let j = JSON.parse(run(d, 'status', '--json').stdout);
  assert.equal(j.store.commit, first); assert.equal(j.now.commit, first); assert.equal(j.store.branch, 'main');
  assert.equal(j.changed.files, 0); assert.equal(j.next_answer, 'from the store');
  assert.match(run(d, 'status').stdout, new RegExp(`Code now:  commit ${first.slice(0, 10)}, the commit read\\.`));

  // Another branch with a change: the context is of the other commit, and says so before anything is asked.
  git(d, 'checkout', '-q', '-b', 'feature');
  appendFileSync(join(d, 'src', 'price.ts'), 'export function surcharge(n: number) { return price(n) + 1; }\n');
  git(d, 'commit', '-q', '-am', 'surcharge');
  let s = run(d, 'status').stdout;
  assert.match(s, /another commit than the one read/);
  assert.match(s, /Changed:   1 file since the read: src\/price\.ts\./);
  // A question then reads again first (the read is quick), and has the new function.
  const asked = run(d, 'callers', 'price');
  assert.equal(asked.status, 0, asked.stderr);
  assert.match(asked.stderr, /reading the code again first/);
  assert.match(asked.stdout, /surcharge/);
  j = JSON.parse(run(d, 'status', '--json').stdout);
  assert.equal(j.store.commit, git(d, 'rev-parse', 'HEAD')); assert.equal(j.changed.files, 0);

  // Back on main: the code is the first commit's again, and the context follows at the next question.
  git(d, 'checkout', '-q', 'main');
  assert.match(run(d, 'status').stdout, /another commit than the one read/);
  const back = run(d, 'callers', 'price');
  assert.doesNotMatch(back.stdout, /surcharge/);

  // An uncommitted edit is counted, and named as changed.
  appendFileSync(join(d, 'src', 'price.ts'), 'export const draft = 1;\n');
  j = JSON.parse(run(d, 'status', '--json').stdout);
  assert.equal(j.now.uncommitted, 1); assert.deepEqual(j.changed.first, ['src/price.ts']);

  // A read and a question at the same time: both end well, and the store is whole after.
  const both = await Promise.all([['index', '.', '--force'], ['retrieve', 'impact', 'entity=price']].map(a => new Promise(done => {
    const p = spawn(process.execPath, [bin, ...a], { cwd: d, env }); let out = '', err = '';
    p.stdout.on('data', c => { out += c; }); p.stderr.on('data', c => { err += c; }); p.on('close', code => done({ code, out, err }));
  })));
  assert.deepEqual(both.map(b => b.code), [0, 0], both.map(b => b.err).join('\n---\n'));
  assert.match(both[1].out, /price/);
  assert.equal(JSON.parse(run(d, 'retrieve', 'impact', 'entity=price', 'format=json').stdout).outcome, 'answered');
});

test('two repositories on one machine: set up, linked by folder, asked across, and said when the link is behind', () => {
  const sys = join(work, 'system'), pay = join(sys, 'payments'), shop = join(sys, 'storefront');
  mkdirSync(join(pay, 'src'), { recursive: true }); mkdirSync(join(shop, 'src'), { recursive: true });
  writeFileSync(join(pay, 'package.json'), '{"name":"payments","dependencies":{"express":"4"}}');
  writeFileSync(join(pay, 'src', 'app.js'), "const express = require('express');\nconst app = express();\napp.post('/payments/charge', (req, res) => res.json(charge(req.body)));\nfunction charge(b) { return { ok: true }; }\n");
  writeFileSync(join(shop, 'package.json'), '{"name":"storefront"}');
  writeFileSync(join(shop, 'src', 'pay.ts'), "export async function pay(order: { id: string }) {\n  return fetch('http://payments.internal/payments/charge', { method: 'POST', body: JSON.stringify(order) });\n}\n");
  assert.equal(run(pay, 'init').status, 0); assert.equal(run(shop, 'init').status, 0);
  assert.match(run(shop, 'status').stdout, /Services:  none listed in \.ctx\/services\.txt\./);
  // The list is a file a person fills in: a folder that is there, and one that is not.
  appendFileSync(join(shop, '.ctx', 'services.txt'), '../payments\n../missing\n');
  appendFileSync(join(pay, '.ctx', 'services.txt'), '../storefront\n');
  assert.match(run(shop, 'status').stdout, /Services:  2 listed, not linked yet: run `contexus link`\./);
  const linked = run(shop, 'link');
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /\.\.\/missing\n +not read: it is neither a folder here nor an https or ssh git address/);
  assert.match(linked.stdout, /Services: 2 listed, 1 read/);
  assert.match(linked.stdout, /Found: +1 connections out of this repository/);
  assert.match(run(shop, 'status').stdout, /Services:  2 listed, linked\. Not read at the last link: \.\.\/missing \(it is neither a folder here/);
  // Asked in the service that is called: the caller in the other repository, with where its context came from.
  assert.equal(run(pay, 'link').status, 0);
  const impact = run(pay, 'retrieve', 'impact', 'entity=POST /payments/charge');
  assert.match(impact.stdout, /other repositories \(1\)\n.*called by storefront: pay src\/pay\.ts:2 \(.*their context: folder on this machine/);
  assert.equal(JSON.parse(run(pay, 'retrieve', 'impact', 'entity=POST /payments/charge', 'format=json').stdout).outcome, 'answered');
  // This side is read again: the link is behind, and status says so before anything is asked.
  appendFileSync(join(shop, 'src', 'pay.ts'), 'export const again = 1;\n');
  assert.equal(run(shop, 'index', '.').status, 0);
  assert.match(run(shop, 'status').stdout, /Services:  2 listed; the code was read since they were linked: run `contexus link` again\./);
});
