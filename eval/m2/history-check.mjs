// For each of n commits: read it from history (export, kept as a revision), then check it out and read it in place
// in full, and compare the kept revision's rows with the full read's rows. Usage: node history-check.mjs <repo> <n> <index command...>
import { execFileSync, execSync } from 'node:child_process';
import { rmSync, existsSync } from 'node:fs';
import { rows, diff } from './rows.mjs';
const J = new URL('../../js/dist/', import.meta.url).pathname;
const V = await import(J + 'versions/db.js'), H = await import(J + 'versions/history.js');
const [repo, nStr, ...cmd] = process.argv.slice(2);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const shas = git('log', '--first-parent', '-n', nStr, '--format=%H').split('\n').reverse();
for (const f of ['', '-wal', '-shm']) if (existsSync(V.pathOf(repo) + f)) rmSync(V.pathOf(repo) + f);
execSync(cmd.join(' '), { cwd: repo, stdio: 'ignore' });   // a store must be there: it says which reader reads this repository
let ok = 0, bad = 0;
const db = V.open(repo);
try {
  // First all of history, from the newest checkout: nothing below has been checked out yet.
  const got = new Map();
  for (const s of shas) { const g = H.ofCommit(repo, db, s); got.set(s, g); }
  for (const s of shas) {
    git('checkout', '-q', '--detach', s);
    execSync(cmd.join(' '), { cwd: repo, stdio: 'ignore' });
    const full = rows(repo + '/.ctx/store.db');
    const g = got.get(s);
    for (const t of ['files', 'entities', 'edges', 'gaps', 'search']) db.exec(`DROP VIEW IF EXISTS temp.${t}`);
    for (const t of ['ru', 'meta']) db.exec(`DROP TABLE IF EXISTS temp.${t}`);
    V.views(db, g.rev, s);
    const d = diff(rows(db, ''), full);
    const same = d.onlyA.length === 0 && d.onlyB.length === 0;
    same ? ok++ : bad++;
    console.log(JSON.stringify({ sha: s.slice(0, 7), rev: g.rev, read_s: +g.seconds.toFixed(1), harvested: g.harvested, rows_kept: d.a, rows_full: d.b, same, onlyKept: d.onlyA.slice(0, 2), onlyFull: d.onlyB.slice(0, 2) }).slice(0, 700));
  }
} finally { db.close(); git('checkout', '-q', head); }
console.log(JSON.stringify({ commits: shas.length, identical: ok, different: bad }));
