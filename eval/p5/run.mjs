// One fresh agent session of the preview.5 comparison: node run.mjs <task> <standard|atlassian|contexus> [n]
// Each session gets its own clone (T8: the client, with the storefront beside it). See protocol.md.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const [task, arm, n = '1'] = process.argv.slice(2);
const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../..');
const W = process.env.P5_WORK || path.join(os.homedir(), 'Downloads/contexus-m1/p4-product');
const P = path.join(W, 'p5'), out = path.join(P, 'runs', `${task}-${arm}-${n}`), repo = path.join(out, 'repo');
const ESHOP = path.join(W, 'repos/eshop'), ADMIN = path.join(W, 'repos/eshop-admin');
const BR = 'feature/ESHOP-6-express-shipping', TENANT = process.env.P5_TENANT ?? '<the-test-site>.atlassian.net'; // the test site is not named in the repository: give it as P5_TENANT
const CX = [path.join(ROOT, 'js/bin/contexus.js')], DOTNET = path.join(ROOT, 'src/Ctx/bin/Release/net10.0/Ctx.dll');
const cross = task === 'T8', base = task.replace(/a$/, '');
const env = { ...process.env, CONTEXUS_DOTNET: DOTNET };
const sh = (cmd, args, cwd, e = env) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: e });
const cloneEshop = (to) => { sh('git', ['clone', '-q', ESHOP, to]); sh('git', ['branch', '-q', BR, 'origin/' + BR], to); sh('git', ['remote', 'remove', 'origin'], to); fs.appendFileSync(path.join(to, '.git/info/exclude'), '.ctx/\n'); };
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
if (cross) { sh('git', ['clone', '-q', ADMIN, repo]); sh('git', ['remote', 'remove', 'origin'], repo); fs.appendFileSync(path.join(repo, '.git/info/exclude'), '.ctx/\n'); cloneEshop(path.join(out, 'eshop')); }
else cloneEshop(repo);
const meta = { task, arm, n, started: new Date().toISOString() };
let mcp = { mcpServers: {} };
const sources = (auto) => JSON.stringify({ atlassian: { site: `https://${TENANT}`, jira: { projects: ['ESHOP'] }, confluence: { spaces: ['ESHOP'] }, sync: auto ? { auto: true, freshness_minutes: 5 } : { auto: false, freshness_minutes: 60 } } });
if (arm === 'contexus') {
  // The store: a copy with no tokens whose last sync is 10 minutes old. T5: it holds the page before its last change.
  // T5a: the machine's own store, made stale the same way, with automatic sync on.
  let home = path.join(out, 'home');
  const stale = base === 'T5';
  const age = (db) => sh('sqlite3', [db, `UPDATE syncs SET finished_at = '${new Date(Date.now() - 10 * 60_000).toISOString()}' WHERE outcome = 'complete'`
    + (stale ? "; DELETE FROM versions WHERE doc='confluence:229575' AND number=5; DELETE FROM sections WHERE doc='confluence:229575' AND version=5; DELETE FROM k_entities WHERE doc='confluence:229575' AND version=5; DELETE FROM k_edges WHERE doc='confluence:229575' AND version=5; DELETE FROM k_search WHERE doc='confluence:229575' AND version=5; DELETE FROM k_refs WHERE doc='confluence:229575' AND version=5" : '')]);
  const storeIn = (h) => path.join(h, 'knowledge', TENANT, fs.readFileSync(path.join(h, 'knowledge', TENANT, 'identity'), 'utf8').trim(), 'knowledge.db');
  if (task === 'T5a') { home = path.join(os.homedir(), 'Library/Application Support/contexus'); age(storeIn(home)); }
  else { fs.cpSync(path.join(P, 'homes/template'), home, { recursive: true }); age(storeIn(home)); env.CONTEXUS_HOME = home; }
  const t0 = Date.now();
  if (cross) sh('node', [...CX, 'init'], path.join(out, 'eshop'));
  sh('node', [...CX, 'init'], repo);
  fs.writeFileSync(path.join(repo, '.ctx/sources.json'), sources(task === 'T5a'));
  if (cross) { fs.writeFileSync(path.join(out, 'eshop/.ctx/sources.json'), sources(false)); meta.link = sh('node', [...CX, 'link', '../eshop', '--no-ask'], repo).slice(0, 1500); }
  meta.init_ms = Date.now() - t0;
  const e = { CONTEXUS_DOTNET: DOTNET, ...(env.CONTEXUS_HOME ? { CONTEXUS_HOME: env.CONTEXUS_HOME } : {}) };
  mcp = { mcpServers: { contexus: { command: 'node', args: [...CX, 'mcp'], env: e } } };
  meta.sources_status = sh('node', [...CX, 'sources', 'status'], repo);
}
if (arm === 'atlassian') mcp = { mcpServers: { atlassian: { command: 'node', args: [path.join(HERE, 'atlassian-arm.mjs')], env: { ARM_TENANT: TENANT } } } };
fs.writeFileSync(path.join(out, 'mcp.json'), JSON.stringify(mcp));
const prompt = fs.readFileSync(path.join(HERE, `tasks/${cross ? 'common-T8' : 'common'}.txt`), 'utf8') + '\n' + fs.readFileSync(path.join(HERE, `tasks/${base}.txt`), 'utf8');
const tools = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'].concat(arm === 'contexus' ? ['mcp__contexus'] : arm === 'atlassian' ? ['mcp__atlassian'] : []);
const args = ['-p', prompt, '--model', 'sonnet', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', path.join(out, 'mcp.json'),
  '--setting-sources', 'project', '--no-session-persistence', '--allowedTools', tools.join(',')];
if (cross) args.push('--add-dir', path.join(out, 'eshop'));
const t0 = Date.now(), stream = fs.createWriteStream(path.join(out, 'stream.jsonl'));
const c = spawn('claude', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
c.stdout.pipe(stream); let err = ''; c.stderr.on('data', d => err += d);
const killer = setTimeout(() => { meta.timed_out = true; c.kill('SIGTERM'); }, 25 * 60 * 1000);
c.on('close', code => {
  clearTimeout(killer); meta.exit = code; meta.wall_ms = Date.now() - t0; meta.stderr = err.slice(0, 2000);
  if (base === 'T2') {
    fs.writeFileSync(path.join(out, 'change.diff'), sh('git', ['diff'], repo)); meta.status = sh('git', ['status', '--short'], repo);
    const e = { ...process.env, DOTNET_ROLL_FORWARD: 'Major' };
    const test = () => { try { return sh('dotnet', ['test', 'tests/UnitTests/UnitTests.csproj', '--nologo', '-v', 'q'], repo, e); } catch (x) { return (x.stdout || '') + (x.stderr || ''); } };
    const keep = t => t.split('\n').filter(l => /error|Passed!|Failed!|\[FAIL\]/.test(l)).slice(0, 30).join('\n');
    meta.own_tests = keep(test());
    fs.mkdirSync(path.join(repo, 'tests/UnitTests/Hidden'), { recursive: true });
    fs.copyFileSync(path.join(HERE, 'hidden/Eshop5Hidden.cs'), path.join(repo, 'tests/UnitTests/Hidden/Eshop5Hidden.cs'));
    meta.hidden_tests = keep(test());
  }
  fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify(meta, null, 2));
  console.log(`${task}-${arm}-${n} exit ${code} ${Math.round(meta.wall_ms / 1000)}s`);
});
