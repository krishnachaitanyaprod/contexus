#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { totalmem } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);

// The store is node:sqlite, which Node.js has without a flag from 22.13.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`contexus: needs Node.js 22.13 or newer, and this is Node.js ${process.versions.node}. A newer one is at https://nodejs.org`);
  process.exit(1);
}

// Reading a repository holds the syntax of every file in memory at once, and Node's default limit (about 4 GB)
// is too small for a large monorepo. index and link run again with room up to three quarters of the memory.
const want = Math.min(Math.floor((totalmem() / 1048576) * 0.75), 32768);
const limit = getHeapStatistics().heap_size_limit / 1048576;
const reads = args[0] === 'index' || args[0] === 'link';
// A question about a very large store needs the room too: the first one keeps the store as a revision, which holds
// its facts in memory (2.5 million connections did not fit in the default limit, and the question was aborted).
const largeStore = () => { try { return statSync(join(process.cwd(), '.ctx', 'store.db')).size > 512 * 1048576; } catch { return false; } };
if ((reads || largeStore()) && !process.env.CONTEXUS_HEAP && want > limit + 512) {
  // The second process is stopped when this one is: a signal is handed on, and it watches for this one going away.
  const child = spawn(process.execPath, [...process.execArgv, `--max-old-space-size=${want}`, fileURLToPath(import.meta.url), ...args],
    { stdio: 'inherit', env: { ...process.env, CONTEXUS_HEAP: String(want), CONTEXUS_PARENT: String(process.pid) } });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { try { child.kill(signal); } catch { /* gone */ } });
  process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });
  const [status, signal] = await new Promise(done => {
    child.on('error', e => { console.error(`contexus: ${e.message}`); done([2, null]); });
    child.on('exit', (code, sig) => done([code, sig]));
  });
  if (signal === 'SIGABRT' || status === 134)
    console.error(reads
      ? `contexus: the repository is too large to read in ${Math.round(want / 1024)} GB of memory. Index one part at a time: contexus index <folder>`
      : `contexus: the context of this repository is too large to answer from in ${Math.round(want / 1024)} GB of memory. Index one part at a time: contexus index <folder>`);
  process.exit(status ?? (signal === 'SIGINT' ? 130 : 2));
}

// Started by the lines above: when that process is killed outright (kill -9 hands nothing on), this one stops too.
const parent = Number(process.env.CONTEXUS_PARENT);
if (Number.isInteger(parent) && parent > 1) {
  setInterval(() => { try { process.kill(parent, 0); } catch (e) { if (e.code === 'ESRCH') process.exit(143); } }, 1000).unref();
  delete process.env.CONTEXUS_PARENT;   // not handed on to anything this starts
}

const { main } = await import('../dist/cli.js');
process.exitCode = await main(args);
