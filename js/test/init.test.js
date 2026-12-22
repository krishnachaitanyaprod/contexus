// `contexus init`: a repository made ready in one step, and a coding agent's file changed only when asked, only by
// its own entry, and the same when run again.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
let work;
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', HOME: join(work, 'home'), USERPROFILE: join(work, 'home') } });
const repo = name => { const d = join(work, name); cpSync(join(here, 'fixtures', 'setup'), d, { recursive: true }); return d; };
before(() => { work = mkdtempSync(join(tmpdir(), 'contexus-init-')); mkdirSync(join(work, 'home')); });
after(() => rmSync(work, { recursive: true, force: true }));

test('init reads the repository, makes the list of services, prints the entry, and writes nothing outside .ctx/', () => {
  const d = repo('plain');
  const r = run(d, 'init');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Facts: +\d+ entities/);
  assert.match(r.stdout, /Other services: \.ctx\/services\.txt was made, empty/);
  assert.match(r.stdout, /Coding agents:  nothing outside \.ctx\/ was written/);
  assert.match(r.stdout, /"mcpServers": \{\s+"contexus": \{\s+"command": "contexus",\s+"args": \[\s+"mcp"/);
  assert.ok(existsSync(join(d, '.ctx', 'store.db')) && existsSync(join(d, '.ctx', 'services.txt')));
  assert.ok(!existsSync(join(d, '.mcp.json')) && !existsSync(join(d, '.codex')));
  assert.match(readFileSync(join(d, '.ctx', 'services.txt'), 'utf8'), /^# The other services of the system/);
  // Again: nothing is read again, and a list a person filled in is kept.
  writeFileSync(join(d, '.ctx', 'services.txt'), readFileSync(join(d, '.ctx', 'services.txt'), 'utf8') + '../shipping\n');
  const again = run(d, 'init');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^Nothing changed since the last read/);
  assert.match(again.stdout, /services\.txt is kept as it is/);
  assert.match(readFileSync(join(d, '.ctx', 'services.txt'), 'utf8'), /\.\.\/shipping\n$/);
});

test('init --agent adds only its own entry, keeps what is there, and gives the same file when run again', () => {
  const d = repo('agents');
  writeFileSync(join(d, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other-server', args: ['--x'] } }, note: 'kept' }, null, 2) + '\n');
  mkdirSync(join(d, '.codex'));
  writeFileSync(join(d, '.codex', 'config.toml'), 'model = "x"\n\n[mcp_servers.other]\ncommand = "other-server"\n');
  const r = run(d, 'init', '--agent', 'claude-code', '--agent', 'codex');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\.mcp\.json: added the server contexus for Claude Code \(the other entries are as they were\)/);
  assert.match(r.stdout, /config\.toml: added the server contexus for Codex at the end/);
  const mcp = JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf8'));
  assert.deepEqual(mcp, { mcpServers: { other: { command: 'other-server', args: ['--x'] }, contexus: { command: 'contexus', args: ['mcp'] } }, note: 'kept' });
  const toml = readFileSync(join(d, '.codex', 'config.toml'), 'utf8');
  assert.equal(toml, 'model = "x"\n\n[mcp_servers.other]\ncommand = "other-server"\n\n[mcp_servers.contexus]\ncommand = "contexus"\nargs = ["mcp"]\n');
  // Again: the same files, byte for byte.
  const again = run(d, 'init', '--agent', 'claude-code', '--agent', 'codex');
  assert.match(again.stdout, /already starts Contexus for Claude Code/);
  assert.match(again.stdout, /already starts Contexus for Codex/);
  assert.equal(readFileSync(join(d, '.codex', 'config.toml'), 'utf8'), toml);
  assert.deepEqual(JSON.parse(readFileSync(join(d, '.mcp.json'), 'utf8')), mcp);
  // The entry written is one the server starts with: it answers the first message of the protocol.
  const e = mcp.mcpServers.contexus;
  assert.deepEqual(e.args, ['mcp']);
  const s = spawnSync(process.execPath, [bin, ...e.args], { cwd: d, encoding: 'utf8', input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n', env: { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' } });
  assert.match(s.stdout, /"serverInfo":\{"name":"contexus"/);
});

test('a file that cannot be added to, or an entry set another way, is left as it is and said', () => {
  const d = repo('left');
  writeFileSync(join(d, '.mcp.json'), '{ not json');
  mkdirSync(join(d, '.codex'));
  writeFileSync(join(d, '.codex', 'config.toml'), '[mcp_servers.contexus]\ncommand = "/somewhere/else"\n');
  const r = run(d, 'init', '--agent', 'claude-code', '--agent', 'codex');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\.mcp\.json is not JSON this can add to: it was left as it is/);
  assert.match(r.stdout, /config\.toml already has a server named contexus, set another way: it was left as it is/);
  assert.equal(readFileSync(join(d, '.mcp.json'), 'utf8'), '{ not json');
  assert.equal(readFileSync(join(d, '.codex', 'config.toml'), 'utf8'), '[mcp_servers.contexus]\ncommand = "/somewhere/else"\n');
});

test('--global: Codex gets the entry in the person\'s own file, Claude Code gets the command to run and nothing is run', () => {
  const d = repo('global');
  const r = run(d, 'init', '--agent', 'codex', '--agent', 'claude-code', '--global');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(work, 'home', '.codex', 'config.toml'), 'utf8'), /^\[mcp_servers\.contexus\]\ncommand = "contexus"\nargs = \["mcp"\]\n$/);
  assert.match(r.stdout, /run: claude mcp add --scope user contexus -- contexus mcp/);
  assert.ok(!existsSync(join(d, '.mcp.json')) && !existsSync(join(d, '.codex')));
  assert.equal(run(d, 'init', '--agent', 'cursor').status, 1);
  assert.equal(run(d, 'init', '--global').status, 1);
});
