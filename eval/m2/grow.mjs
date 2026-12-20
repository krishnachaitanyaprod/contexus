// Usage: node grow.mjs <repo> <n> <index command...>: reads n consecutive commits in place and keeps each as a revision.
import { execFileSync, execSync } from 'node:child_process';
import { statSync, rmSync, existsSync } from 'node:fs';
const V = await import(new URL('../../js/dist/versions/db.js', import.meta.url).pathname);
const [repo, nStr, ...cmd] = process.argv.slice(2);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const shas = git('log', '--first-parent', '-n', nStr, '--format=%H').split('\n').reverse();
for (const f of ['', '-wal', '-shm']) if (existsSync(V.pathOf(repo) + f)) rmSync(V.pathOf(repo) + f);
const db = V.open(repo);
try {
  for (const s of shas) {
    git('checkout', '-q', '--detach', s);
    execSync(cmd.join(' '), { cwd: repo, stdio: 'ignore' });
    const r = V.ingest(db, repo + '/.ctx/store.db', 'in place', repo + '/.ctx');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    console.log(JSON.stringify({ sha: s.slice(0, 7), ...r, versions_bytes: statSync(V.pathOf(repo)).size, store_bytes: statSync(repo + '/.ctx/store.db').size }));
  }
} finally { db.close(); git('checkout', '-q', head); }
