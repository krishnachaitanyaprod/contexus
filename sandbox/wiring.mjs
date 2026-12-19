#!/usr/bin/env node
// How the parts of each indexed project are wired: through symbols a compiler or "find references" follows,
// or through strings that only meet when their text is equal (HTTP addresses, setting names, queue names).
//   node sandbox/wiring.mjs [--label local-full]
// Reads the stores a sandbox run left in the clones; writes results/<label>/wiring.md and wiring.json.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const home = resolve(process.env.CONTEXUS_SANDBOX ?? join(homedir(), 'Downloads', 'contexus-sandbox'));
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const label = opt('label', 'local-full');
const resultsDir = join(home, 'results', label);

const warn = process.emitWarning; process.emitWarning = () => {};
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
process.emitWarning = warn;

const SYMBOL = new Set(['calls', 'imports', 'uses', 'uses_type', 'creates', 'references', 'renders', 'inherits', 'implements',
  'overrides', 'catches', 'throws', 'injects', 'annotated_with']);
const STRING = { calls_http: 'http', serves_http: 'http', reads_config: 'settings', binds_config: 'settings', publishes: 'queues', consumes: 'queues' };
// Also joined by name, but left out of the share: an ORM or the view engine checks part of them.
const BY_NAME = { reads_table: 'tables', writes_table: 'tables', maps_to: 'tables', migrates: 'tables', includes: 'views', links_to: 'views' };
// A message sent as a type is found by "find references" on that type.
const TYPED = new Set(['record', 'class', 'interface', 'struct']);

function measure(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const folders = db.prepare(`SELECT file, attrs FROM entities WHERE kind = 'project' AND file IS NOT NULL`).all()
    .map(r => { const f = JSON.parse(r.attrs ?? '{}').folder ?? dirname(r.file); return f === '.' ? '' : f; })
    .sort((a, b) => b.length - a.length);
  const partOfFile = new Map();
  const part = file => {
    if (!file) return null;
    if (!partOfFile.has(file)) partOfFile.set(file, folders.find(f => f === '' || file.startsWith(f + '/')) ?? null);
    return partOfFile.get(file);
  };
  const fileOf = new Map();
  for (const r of db.prepare('SELECT id, file FROM entities WHERE file IS NOT NULL').iterate()) fileOf.set(r.id, r.file);

  const symbol = { inside: 0, across: 0 };
  const rels = [...SYMBOL].map(r => `'${r}'`).join(',');
  for (const e of db.prepare(`SELECT src, dst FROM edges WHERE rel IN (${rels})`).iterate()) {
    const a = part(fileOf.get(e.src)), b = part(fileOf.get(e.dst));
    if (a === null || b === null) continue;
    if (a === b) symbol.inside++; else symbol.across++;
  }

  const string = { http: 0, settings: 0, queues: 0 }, byName = { tables: 0, views: 0 };
  for (const r of db.prepare(`SELECT g.rel, d.kind, count(*) n FROM edges g LEFT JOIN entities d ON d.id = g.dst
      WHERE g.rel IN (${[...Object.keys(STRING), ...Object.keys(BY_NAME)].map(r => `'${r}'`).join(',')}) GROUP BY g.rel, d.kind`).all()) {
    if ((r.rel === 'publishes' || r.rel === 'consumes') && TYPED.has(r.kind)) symbol.across += r.n;
    else if (STRING[r.rel]) string[STRING[r.rel]] += r.n;
    else byName[BY_NAME[r.rel]] += r.n;
  }

  // Both ends of an address or queue name found in this repository, or only one.
  const ends = (out, inn, kinds) => db.prepare(`SELECT
      sum(o AND i) both, sum(o AND NOT i) outOnly, sum(i AND NOT o) inOnly FROM (
      SELECT g.dst, max(g.rel = '${out}') o, max(g.rel = '${inn}') i FROM edges g JOIN entities d ON d.id = g.dst
      WHERE g.rel IN ('${out}', '${inn}') AND d.kind IN (${kinds}) GROUP BY g.dst)`).get();
  const http = ends('calls_http', 'serves_http', `'http_route'`);
  const queues = ends('publishes', 'consumes', `'queue'`);
  db.close();
  const strings = string.http + string.settings + string.queues;
  return { parts: folders.length, symbol, string, byName, strings, share: strings + symbol.across ? strings / (strings + symbol.across) : null,
    ends: { http: clean(http), queues: clean(queues) } };
}

const clean = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v ?? 0]));
const pct = x => x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`;
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

if (!existsSync(resultsDir)) { console.log(`No results in ${resultsDir}`); process.exit(1); }
const results = readdirSync(resultsDir).filter(f => f.endsWith('.json') && !['tools.json', 'wiring.json'].includes(f))
  .map(f => JSON.parse(readFileSync(join(resultsDir, f), 'utf8')));
const rows = [];
for (const r of results.filter(r => r.project && !r.guard && r.exit === 0).sort((a, b) => a.project.localeCompare(b.project))) {
  const store = join(home, 'repos', r.project, r.dir, '.ctx', 'store.db');
  if (!existsSync(store)) continue;
  const started = Date.now();
  try {
    rows.push({ name: r.dir === '.' ? r.project : `${r.project}/${r.dir}`, engine: r.engine, tier: r.tier, ...measure(store) });
    process.stderr.write(`${rows.at(-1).name} (${r.engine}) ${Date.now() - started} ms\n`);
  } catch (e) { process.stderr.write(`${r.project}: ${e.message}\n`); }
}
const links = results.filter(r => r.link && r.exit === 0).map(r => ({
  link: r.link, out: r.summary?.connections?.out_of_this_repository ?? 0, noMatch: r.summary?.connections?.calls_with_no_match ?? 0,
  outside: r.summary?.connections?.of_them_outside_the_system ?? 0, possible: r.possible ?? 0,
}));

const multi = rows.filter(r => r.parts >= 2 && r.share !== null);
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
const pooled = xs => { const s = sum(xs, r => r.strings), a = sum(xs, r => r.symbol.across); return s + a ? s / (s + a) : null; };
const summary = {
  label, projects: rows.length, withTwoOrMoreParts: multi.length,
  medianShare: median(multi.map(r => r.share)), pooledShare: pooled(multi),
  byEngine: Object.fromEntries(['js', 'dotnet'].map(e => [e, { projects: multi.filter(r => r.engine === e).length, medianShare: median(multi.filter(r => r.engine === e).map(r => r.share)) }])),
  stringLinks: { http: sum(rows, r => r.string.http), settings: sum(rows, r => r.string.settings), queues: sum(rows, r => r.string.queues) },
  httpEnds: { both: sum(rows, r => r.ends.http.both), callerOnly: sum(rows, r => r.ends.http.outOnly), serverOnly: sum(rows, r => r.ends.http.inOnly) },
  acrossRepositories: { calls: sum(links, l => l.out), noMatch: sum(links, l => l.noMatch), outside: sum(links, l => l.outside), possible: sum(links, l => l.possible) },
};
writeFileSync(join(resultsDir, 'wiring.json'), JSON.stringify({ summary, rows, links }, null, 2));

const L = [`# Wiring: ${label}`, '',
  'A link counts as **by string** when its two ends only meet if two pieces of text are equal: an HTTP address and the route that serves it, a setting name, a queue name. Nothing checks those before run time, and "go to definition", "find references" and symbol graphs do not follow them.',
  'A link counts as **by symbol** when a compiler or "find references" follows it (calls, imports, types, inheritance, messages sent as a type), and only when it crosses from one project or package to another.', '',
  `Projects read: ${summary.projects}; with two or more parts: ${summary.withTwoOrMoreParts}.`, '',
  `**Share of the links between parts that go by string:** median ${pct(summary.medianShare)} (JavaScript ${pct(summary.byEngine.js.medianShare)}, .NET ${pct(summary.byEngine.dotnet.medianShare)}); all links together ${pct(summary.pooledShare)}.`, '',
  `By string in all projects: ${summary.stringLinks.http} HTTP, ${summary.stringLinks.settings} settings, ${summary.stringLinks.queues} queues.`,
  `HTTP addresses with both ends in the same repository: ${summary.httpEnds.both}; called but not served there: ${summary.httpEnds.callerOnly}; served but not called there: ${summary.httpEnds.serverOnly}.`,
  `Across repositories (link): ${summary.acrossRepositories.calls} calls, ${summary.acrossRepositories.noMatch} with no match, ${summary.acrossRepositories.outside} of them outside the system, ${summary.acrossRepositories.possible} possible.`, '',
  'Tables and views are also joined by name, but an ORM or the view engine checks part of them, so they are listed apart and left out of the share.', '',
  '| Project | Engine | Parts | By symbol, across parts | HTTP | Settings | Queues | Share by string | Tables | Views | HTTP: both ends / caller only / server only |',
  '|---|---|--:|--:|--:|--:|--:|--:|--:|--:|---|'];
for (const r of rows) L.push(`| ${r.name} | ${r.engine} | ${r.parts} | ${r.symbol.across} | ${r.string.http} | ${r.string.settings} | ${r.string.queues} | ${r.parts >= 2 ? pct(r.share) : '–'} | ${r.byName.tables} | ${r.byName.views} | ${r.ends.http.both} / ${r.ends.http.outOnly} / ${r.ends.http.inOnly} |`);
if (links.length) {
  L.push('', '| Link | Calls | No match | Outside the system | Possible |', '|---|--:|--:|--:|--:|');
  for (const l of links) L.push(`| ${l.link} | ${l.out} | ${l.noMatch} | ${l.outside} | ${l.possible} |`);
}
writeFileSync(join(resultsDir, 'wiring.md'), L.join('\n') + '\n');
console.log(L.slice(0, 12).join('\n'));
console.log(`\nWrote ${join(resultsDir, 'wiring.md')}`);
