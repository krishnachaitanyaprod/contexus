// Reuse against a full read. (1) every commit is indexed once, walking forward; (2) each commit is checked out again with
// the store left about another commit: the kept revision a session would be given must equal a fresh full read;
// (3) uncommitted edits of several kinds: no kept revision may answer, and the working state read through history
// (commit's files + edited files) must equal a full read in place. Usage: node reuse-check.mjs <repo> <n> <edits.json> <index command...>
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { rows, diff } from './rows.mjs';
const J = new URL('../../js/dist/', import.meta.url).pathname;
const V = await import(J + 'versions/db.js'), H = await import(J + 'versions/history.js');
const [repo, nStr, editsFile, ...cmd] = process.argv.slice(2);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
const index = () => { const t = Date.now(); execSync(cmd.join(' '), { cwd: repo, stdio: 'ignore' }); return (Date.now() - t) / 1000; };
const head = git('rev-parse', 'HEAD');
const shas = git('log', '--first-parent', '-n', nStr, '--format=%H').split('\n').reverse();
for (const f of ['', '-wal', '-shm']) if (existsSync(V.pathOf(repo) + f)) rmSync(V.pathOf(repo) + f);
const served = (db, rev, commit) => { for (const t of ['files', 'entities', 'edges', 'gaps', 'search']) db.exec(`DROP VIEW IF EXISTS temp.${t}`); for (const t of ['ru', 'meta']) db.exec(`DROP TABLE IF EXISTS temp.${t}`); V.views(db, rev, commit); return rows(db, ''); };
const out = { forward: [], back: [], edits: [] };
try {
  for (const s of shas) { git('checkout', '-q', '--detach', s); const sec = index(); H.keepCurrent(repo); out.forward.push({ sha: s.slice(0, 7), index_s: +sec.toFixed(1) }); }
  const engine = H.engineOf(repo);
  for (const s of [...shas].reverse()) {
    git('checkout', '-q', '--detach', s);                 // the store is now about another commit
    const t = Date.now(); const db = V.open(repo);
    const found = H.keptForNow(repo, db, engine);
    const got = found ? served(db, found.row.id, s) : null; const ms = Date.now() - t; db.close();
    index(); const d = got ? diff(got, rows(repo + '/.ctx/store.db')) : null;
    out.back.push({ sha: s.slice(0, 7), kept: !!found, find_ms: ms, same: d ? d.onlyA.length + d.onlyB.length === 0 : null });
  }
  git('checkout', '-q', head); index(); H.keepCurrent(repo);
  for (const e of JSON.parse(readFileSync(editsFile, 'utf8'))) {
    for (const [f, body] of Object.entries(e.write ?? {})) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body === null ? '' : body); }
    for (const [f, [from, to]] of Object.entries(e.replace ?? {})) { const t = readFileSync(join(repo, f), 'utf8'); if (!t.includes(from)) throw new Error(`${e.name}: ${f} lacks ${from}`); writeFileSync(join(repo, f), t.split(from).join(to)); }
    for (const f of e.remove ?? []) rmSync(join(repo, f));
    for (const [a, b] of e.move ?? []) { mkdirSync(dirname(join(repo, b)), { recursive: true }); renameSync(join(repo, a), join(repo, b)); }
    const db = V.open(repo);
    const stale = H.keptForNow(repo, db, engine) !== null;
    const w = H.ofWorking(repo, db);
    const got = served(db, w.rev, head); db.close();
    index(); const d = diff(got, rows(repo + '/.ctx/store.db'));
    out.edits.push({ edit: e.name, kept_revision_answered: stale, same_revision_as_head: V.ofCommit(V.open(repo), head).some(r => r.id === w.rev), read_now: w.harvested, same_as_full: d.onlyA.length + d.onlyB.length === 0, onlyHistory: d.onlyA.length, onlyFull: d.onlyB.length, sample: [...d.onlyA.slice(0, 1), ...d.onlyB.slice(0, 1)].map(x => x.slice(0, 260)) });
    git('checkout', '-q', '--', '.'); git('clean', '-fdq', '-e', '.ctx');
  }
} finally { git('checkout', '-q', '-f', head); git('clean', '-fdq', '-e', '.ctx'); }
console.log(JSON.stringify(out, null, 1));
