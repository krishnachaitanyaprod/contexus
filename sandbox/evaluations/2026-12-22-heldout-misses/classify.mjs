// The facts the held-out route keys missed in run g22, each with the cause it was traced to (2026-12-22).
//
//   node sandbox/evaluations/2026-12-22-heldout-misses/classify.mjs [--ask]
//
// Reads the graded results of g22 and g34 from the sandbox folder (~/Downloads/contexus-sandbox or $CONTEXUS_SANDBOX).
// With --ask, every held-out question is asked again with this checkout's build (js/bin/contexus.js), against the
// stores the sandbox already holds, and a fact counts as found when one of its names is in the answer's text. That is
// a check of the answers, not a graded run: nothing is read again. Writes misses.json beside this file.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..');
const home = process.env.CONTEXUS_SANDBOX ?? join(homedir(), 'Downloads', 'contexus-sandbox');
const keysDir = join(repoRoot, 'sandbox', 'keys');

// The cause of each miss, by its place in the list (the order of g22's keys.json, then of each question's facts).
// Traced by reading the stores and the projects' source; see README.md.
const Causes = [
  [[61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84], 'harvesting',
    'Fastify register(import("./x.ts"), { prefix }): the prefix is not put on the plugin\'s routes, so the route is stored without /_api/<area> and the question does not reach it'],
  [[7, 9, 10], 'harvesting', 'a call made through fn.bind(this)(...) is not recorded'],
  [[12, 13], 'harvesting', 'a call of a function re-exported under another name from a workspace package is not recorded (cause less certain)'],
  [[33, 35], 'correlation', 'a setting reached through a configuration object (config.jwt.secret) is not tied to its environment variable'],
  [[37, 39], 'correlation', 'a Mongoose pre("save") hook is not tied to the save() that runs it'],
  [[0], 'correlation', 'an ASP.NET Core authorization handler registered for a policy through dependency injection'],
  [[11], 'correlation', 'a front end that sends through the repository\'s own HTTP helper'],
  [[58], 'correlation', 'an Effect service layer (yield* StripeClient)'],
  [[86], 'correlation', 'a task named by a string in a schedule table'],
  [[87], 'correlation', 'a global configuration object filled at run time (WIKI.config)'],
  [[45, 52, 53], 'unsupported', 'next-safe-action checks attached in a builder chain (.use(...), .inputSchema(...))'],
  [[55], 'unsupported', 'a schedule written in vercel.json'],
  [[32], 'unavailable', 'the rows are written inside a package (ASP.NET Core Identity AddToRoleAsync)'],
  [[1, 2, 3, 15, 17, 18, 23, 25, 28, 30, 56, 60], 'retrieval', 'in the store and reachable from what was asked, not shown in the answer'],
];
const cause = new Map(Causes.flatMap(([ids, c, why]) => ids.map(i => [i, { cause: c, why }])));

const keyOf = new Map();
for (const f of readdirSync(keysDir).filter(f => f.endsWith('.json') && !f.includes('scenarios'))) {
  const k = JSON.parse(readFileSync(join(keysDir, f), 'utf8'));
  for (const q of k.questions ?? []) keyOf.set(q.id, { project: k.project, set: k.set ?? 'tuning', ask: q.ask, must: q.must });
}

function missed(label) {
  const out = [];
  for (const e of JSON.parse(readFileSync(join(home, 'results', label, 'keys.json'), 'utf8'))) {
    if (e.set !== 'held-out' || (e.type ?? 'route') !== 'route') continue;
    const must = typeof e.must === 'string' ? JSON.parse(e.must) : e.must;
    for (const m of must) if (!m.found) out.push({ id: e.id, fact: m.fact, about: m.about });
  }
  return out;
}

const g22 = missed('g22-keys');
const g34 = new Set(missed('g34-keys').map(m => `${m.id}\n${m.fact}`));
const ask = process.argv.includes('--ask');
const answers = new Map();
const rows = g22.map((m, i) => {
  const q = keyOf.get(m.id);
  const key = q.must.find(x => x.fact === m.fact) ?? {};
  let foundNow;
  if (ask) {
    if (!answers.has(m.id)) {
      const r = spawnSync(process.execPath, [join(repoRoot, 'js', 'bin', 'contexus.js'), 'brief', q.ask], { cwd: join(home, 'repos', q.project), encoding: 'utf8', env: { ...process.env, CONTEXUS_NO_BACKGROUND: '1' }, timeout: 300_000 });
      answers.set(m.id, r.stdout ?? '');
    }
    // An answer that only gives candidates says nothing of what the request does: a name in a candidate's route is not a fact found.
    const said = answers.get(m.id);
    foundNow = /WHAT IT DOES|ONE STEP FROM IT/.test(said) && (key.names ?? []).some(n => said.includes(n));
  }
  const traced = cause.get(i);
  const c = foundNow ? { cause: 'answered now', why: 'one of its names is in the answer the current build gives from the same store' } : traced ?? { cause: 'answered now', why: 'found in the 2026-12-22 check of the answers' };
  return { n: i, id: m.id, project: q.project, ask: q.ask, about: m.about, fact: m.fact, names: key.names ?? [], file: key.file ?? null, line: key.line ?? null,
    missed_in_g34: g34.has(`${m.id}\n${m.fact}`), ...(ask ? { found_now: foundNow } : {}), cause: c.cause, why: c.why, ...(foundNow && traced ? { note: `traced as ${traced.cause} before; found now` } : {}) };
});

if (ask) writeFileSync(join(here, 'misses.json'), JSON.stringify(rows, null, 1) + '\n');
const count = {};
for (const r of rows) count[r.cause] = (count[r.cause] ?? 0) + 1;
console.log(`${rows.length} facts missed in g22 (${rows.filter(r => r.missed_in_g34).length} still missed in g34):`, count);
for (const r of rows.filter(r => r.note)) console.log(`  ${r.n} ${r.id} ${r.about}: ${r.note}`);
