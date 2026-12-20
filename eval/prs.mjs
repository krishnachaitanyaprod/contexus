#!/usr/bin/env node
// Retrieval relevance against the repository's own history. See eval/README.md.
//   node eval/prs.mjs <repo> --n 20 --index "<command that reads the repository>" [--budget 2000]
//
// For each of the last changes on the main line (a merged pull request, or a commit pushed as one), the
// repository is put at the state before it, read, and asked `context task="<title of the change>"`.
// The files the reply cites are compared with the files the change touched. Beside it, the same title is
// given to a plain word search (files holding the most words of the title), cut to as many files as the
// reply cited, so the numbers have something to stand against.
// The checkout is moved while this runs and put back at the end: use a copy of the repository.
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rest = process.argv.slice(2);
const opt = (name, d) => { const i = rest.indexOf('--' + name); return i >= 0 ? rest.splice(i, 2)[1] : d; };
const n = Number(opt('n', 20)), budget = opt('budget', '2000'), index = opt('index', null);
const repo = resolve(rest[0] ?? '.');
if (!index) { console.error('give --index "<command>"'); process.exit(2); }
const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'js', 'bin', 'contexus.js');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
const Code = /\.(cs|ts|tsx|js|jsx|mjs|cjs)$/;
const Stop = new Set(['with', 'from', 'that', 'this', 'when', 'into', 'have', 'does', 'make', 'made', 'some', 'more', 'also', 'them', 'then', 'than', 'should', 'would', 'could',
  'merge', 'pull', 'request', 'branch', 'feat', 'chore', 'refactor', 'update', 'updated', 'remove', 'removed', 'added', 'adds', 'fixes', 'fixed', 'support', 'main', 'master']);

const start = git('rev-parse', 'HEAD').trim();
const rows = [];
try {
  const log = git('log', '--first-parent', '--format=%H%x00%P%x00%s%x00%b%x01', '-n', '400').split('\x01').map(x => x.trim()).filter(Boolean);
  for (const entry of log) {
    if (rows.length >= n) break;
    const [sha, parents, subject, body] = entry.split('\0');
    const parent = parents.split(' ')[0];
    if (!parent || spawnSync('git', ['-C', repo, 'cat-file', '-e', parent + '^{commit}']).status !== 0) continue;
    // A merge made by the host carries the pull request's title in its body.
    let title = /^Merge (pull request|branch)/.test(subject) ? (body ?? '').split('\n').map(l => l.trim()).find(l => l.length > 0) ?? '' : subject;
    title = title.replace(/\(#\d+\)\s*$/, '').replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '').replace(/[^\p{L}\p{N} _.\-/]/gu, ' ').trim();
    if (title.length === 0) continue;
    // Files that were there before the change and that it changed or removed: only those can be found beforehand.
    const touched = git('diff', '--name-status', '--no-renames', parent, sha).split('\n').filter(Boolean).map(l => l.split('\t'))
      .filter(([s, p]) => s !== 'A' && Code.test(p) && !/(^|\/)(node_modules|bin|obj|dist)\//.test(p)).map(([, p]) => p);
    if (touched.length === 0 || touched.length > 15) continue;
    git('checkout', '-q', '--detach', parent);
    const t0 = Date.now();
    const read = spawnSync('/bin/sh', ['-c', index], { cwd: repo, encoding: 'utf8' });
    const readSeconds = (Date.now() - t0) / 1000;
    if (read.status !== 0) { console.error(`read failed at ${parent.slice(0, 10)}: ${(read.stderr || read.stdout).slice(-200)}`); continue; }
    const t1 = Date.now();
    const asked = spawnSync(process.execPath, [bin, 'retrieve', 'context', `task=${title}`, `budget=${budget}`, 'format=json'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
    const askMs = Date.now() - t1;
    if (asked.status !== 0) { console.error(`ask failed at ${parent.slice(0, 10)}: ${asked.stderr.slice(-200)}`); continue; }
    const reply = JSON.parse(asked.stdout);
    const cited = [...new Set(reply.items.map(i => i.file).filter(Boolean))];
    const said = spawnSync(process.execPath, [bin, 'retrieve', 'context', `task=${title}`, `budget=${budget}`], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;

    // The same title as a plain word search over the code files, cut to as many files as the reply cited.
    const words = [...new Set(title.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(w => w.length >= 4 && !Stop.has(w)))];
    const score = new Map();
    for (const w of words) {
      const hit = spawnSync('git', ['-C', repo, 'grep', '-l', '-i', '-F', '-e', w, '--', '*.cs', '*.ts', '*.tsx', '*.js', '*.jsx'], { encoding: 'utf8', maxBuffer: 1 << 28 });
      for (const f of hit.stdout.split('\n').filter(Boolean)) score.set(f, (score.get(f) ?? 0) + 1);
    }
    const k = Math.max(cited.length, 1);
    const grep = [...score].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, k).map(([f]) => f);

    const found = list => touched.filter(f => list.includes(f)).length;
    rows.push({ sha: sha.slice(0, 10), title, touched: touched.length, cited: cited.length, found: found(cited), grep_found: found(grep),
      reply_tokens: Math.round(said.length / 4), read_seconds: readSeconds, ask_ms: askMs });
    console.error(`${sha.slice(0, 10)}  ${found(cited)}/${touched.length} (words: ${found(grep)}/${touched.length})  cited ${cited.length}  ${title.slice(0, 70)}`);
  }
} finally {
  git('checkout', '-q', '--detach', start);
}

const sum = f => rows.reduce((a, r) => a + f(r), 0);
const pct = (a, b) => (b ? `${(100 * a / b).toFixed(0)}%` : '-');
const med = l => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
console.log(JSON.stringify({
  repo, changes: rows.length, files_touched: sum(r => r.touched),
  contexus: { changes_with_a_touched_file: pct(rows.filter(r => r.found > 0).length, rows.length), touched_files_cited: pct(sum(r => r.found), sum(r => r.touched)), cited_files_that_were_touched: pct(sum(r => r.found), sum(r => r.cited)) },
  word_search_same_number_of_files: { changes_with_a_touched_file: pct(rows.filter(r => r.grep_found > 0).length, rows.length), touched_files_found: pct(sum(r => r.grep_found), sum(r => r.touched)) },
  no_seed: rows.filter(r => r.cited === 0).length,
  median_reply_tokens: med(rows.map(r => r.reply_tokens)), median_read_seconds: Number(med(rows.map(r => r.read_seconds)).toFixed(1)), median_ask_ms: med(rows.map(r => r.ask_ms)),
  rows,
}, null, 1));
