#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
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
if ((args[0] === 'index' || args[0] === 'link') && !process.env.CONTEXUS_HEAP && want > limit + 512) {
  const run = spawnSync(process.execPath, [...process.execArgv, `--max-old-space-size=${want}`, fileURLToPath(import.meta.url), ...args],
    { stdio: 'inherit', env: { ...process.env, CONTEXUS_HEAP: String(want) } });
  if (run.error) {
    console.error(`contexus: ${run.error.message}`);
    process.exit(2);
  }
  if (run.signal === 'SIGABRT' || run.status === 134)
    console.error(`contexus: the repository is too large to read in ${Math.round(want / 1024)} GB of memory. Index one part at a time: contexus index <folder>`);
  process.exit(run.status ?? (run.signal === 'SIGINT' ? 130 : 2));
}

const { main } = await import('../dist/cli.js');
process.exitCode = await main(args);
