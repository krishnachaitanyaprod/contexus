// One fresh agent session of the product validation: node run.mjs <task> <with|without> <n>
// Each session gets its own clone. The "with" arm gets the published Contexus (dnx) set up as the README says.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const [task, arm, n] = process.argv.slice(2);
const HERE = import.meta.dirname, W = process.env.P4_WORK || path.join(os.homedir(), 'Downloads/contexus-m1/p4-product');
const SRC = path.join(W, 'repos/eshop'), out = path.join(W, 'runs', `${task}-${arm}-${n}`), repo = path.join(out, 'repo');
const BR = 'feature/ESHOP-6-express-shipping', DNX = ['Contexus@1.0.0-preview.4', '-y', '--'];
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
sh('git', ['clone', '-q', SRC, repo]); sh('git', ['branch', '-q', BR, 'origin/' + BR], repo); sh('git', ['remote', 'remove', 'origin'], repo);
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '.ctx/\n');
const meta = { task, arm, n, started: new Date().toISOString() };
let mcp = { mcpServers: {} };
if (arm === 'with') {
  const t0 = Date.now(); sh('dnx', [...DNX, 'init'], repo); meta.init_ms = Date.now() - t0;
  fs.copyFileSync(path.join(SRC, '.ctx/sources.json'), path.join(repo, '.ctx/sources.json'));
  mcp = { mcpServers: { contexus: { command: 'dnx', args: [...DNX, 'mcp'] } } };
  meta.sources_status = sh('dnx', [...DNX, 'sources', 'status'], repo);
}
fs.writeFileSync(path.join(out, 'mcp.json'), JSON.stringify(mcp));
const prompt = fs.readFileSync(path.join(HERE, 'tasks/common.txt'), 'utf8') + '\n' + fs.readFileSync(path.join(HERE, `tasks/${task}.txt`), 'utf8');
const tools = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'].concat(arm === 'with' ? ['mcp__contexus'] : []);
const args = ['-p', prompt, '--model', 'sonnet', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', path.join(out, 'mcp.json'),
  '--setting-sources', 'project', '--no-session-persistence', '--allowedTools', tools.join(',')];
const t0 = Date.now(), stream = fs.createWriteStream(path.join(out, 'stream.jsonl'));
const c = spawn('claude', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
c.stdout.pipe(stream); let err = ''; c.stderr.on('data', d => err += d);
const killer = setTimeout(() => { meta.timed_out = true; c.kill('SIGTERM'); }, 25 * 60 * 1000);
c.on('close', code => {
  clearTimeout(killer); meta.exit = code; meta.wall_ms = Date.now() - t0; meta.stderr = err.slice(0, 2000);
  if (task === 'T2') {
    fs.writeFileSync(path.join(out, 'change.diff'), sh('git', ['diff'], repo)); meta.status = sh('git', ['status', '--short'], repo);
    const test = () => { try { return sh('dotnet', ['test', 'tests/UnitTests/UnitTests.csproj', '--nologo', '-v', 'q'], repo); } catch (e) { return (e.stdout || '') + (e.stderr || ''); } };
    process.env.DOTNET_ROLL_FORWARD = 'Major';
    const keep = t => t.split('\n').filter(l => /error|Passed!|Failed!|\[FAIL\]/.test(l)).slice(0, 30).join('\n');
    meta.own_tests = keep(test());
    fs.mkdirSync(path.join(repo, 'tests/UnitTests/Hidden'), { recursive: true });
    fs.copyFileSync(path.join(HERE, 'hidden/Eshop5Hidden.cs'), path.join(repo, 'tests/UnitTests/Hidden/Eshop5Hidden.cs'));
    meta.hidden_tests = keep(test());
  }
  fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify(meta, null, 2));
  console.log(`${task}-${arm}-${n} exit ${code} ${Math.round(meta.wall_ms / 1000)}s`);
});
