// For a sample of facts of an older commit: is the source `evidence` shows the commit's own, line for line? And how
// often would the working folder's file have shown something else at that line? Usage: node evidence-check.mjs <repo> <ref> [n]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const J = new URL('../../js/dist/', import.meta.url).pathname;
const V = await import(J + 'versions/db.js'), H = await import(J + 'versions/history.js'), T = await import(J + 'serve/tools.js');
const [repo, ref, nStr] = process.argv.slice(2);
const n = Number(nStr ?? 200);
const commit = H.commitOf(repo, ref);
const db = V.open(repo);
let rev;
try { rev = H.ofCommit(repo, db, commit, true).rev; V.views(db, rev, commit); } catch (e) { console.log(String(e)); process.exit(1); }
// Every k-th fact by id: the same sample each run.
const all = db.prepare('select id, evidence_file f, evidence_line l from edges where evidence_file is not null and evidence_line is not null order by id').all();
db.close();
const step = Math.max(1, Math.floor(all.length / n));
const sample = all.filter((_, i) => i % step === 0).slice(0, n);
const blobs = new Map();
const at = f => { if (!blobs.has(f)) { try { blobs.set(f, execFileSync('git', ['-C', repo, 'show', `${commit}:${f}`], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)); } catch { blobs.set(f, null); } } return blobs.get(f); };
let shown = 0, exact = 0, wrong = 0, refused = 0, workingDiffers = 0, fileChanged = 0;
const bad = [];
for (const s of sample) {
  const r = T.call('evidence', { id: 'f:' + s.id, rev: commit, format: 'json', repo }, repo);
  const e = JSON.parse(r.text);
  if (e.lines.length === 0) { refused++; continue; }
  shown++;
  const old = at(e.file);
  const ok = old !== null && e.line === s.l && e.lines.every(l => (old[l.n - 1] ?? '').slice(0, 240) === l.text);
  ok ? exact++ : (wrong++, bad.push(s.id));
  let now = null;
  try { now = readFileSync(repo + '/' + e.file, 'utf8').split(/\r?\n/); } catch { /* gone */ }
  if (now === null || now.join('\n') !== old?.join('\n')) fileChanged++;
  if (now === null || (now[e.line - 1] ?? '') !== (old?.[e.line - 1] ?? '')) workingDiffers++;
}
console.log(JSON.stringify({ repo: repo.split('/').pop(), commit: commit.slice(0, 10), facts_with_a_line: all.length, sampled: sample.length, shown, exactly_the_commits_lines: exact, wrong, refused, in_a_file_that_differs_now: fileChanged, cited_line_differs_in_working_folder: workingDiffers, bad: bad.slice(0, 3) }));
