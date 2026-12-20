#!/usr/bin/env node
// Runs Contexus (npm and NuGet) over the public repositories in projects.json and reports what went wrong.
//   node sandbox/run.mjs setup  [--tools published|local]
//   node sandbox/run.mjs clone  [--tier S,M] [--only a,b]
//   node sandbox/run.mjs run    [--tools published|local] [--tier S,M] [--only a,b] [--engine js|dotnet] [--label x] [--jobs n] [--twice]
//   node sandbox/run.mjs report [--label x] [--compare y]
//   node sandbox/run.mjs keys   [--tools published|local] [--label x] [--reindex] [--no-build] [--fresh] [--only a,b]   answer keys, asked with brief
//   node sandbox/run.mjs privacy [--tools published|local] [--label x]  planted personal data, network blocked (part of run)
// Repositories, tools and results live in $CONTEXUS_SANDBOX (default ~/Downloads/contexus-sandbox), never in this repository.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leaks, offline, writePlanted } from './privacy.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = resolve(process.env.CONTEXUS_SANDBOX ?? join(homedir(), 'Downloads', 'contexus-sandbox'));
const reposDir = join(home, 'repos');
const config = JSON.parse(readFileSync(join(repoRoot, 'sandbox', 'projects.json'), 'utf8'));

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const flag = name => argv.includes(`--${name}`);
const tools = opt('tools', 'published');
const label = opt('label', `${tools}-${new Date().toISOString().slice(0, 10)}`);
const resultsDir = join(home, 'results', label);
const quietEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', MSBUILDDISABLENODEREUSE: '1', NO_COLOR: '1' };

function selected() {
  const only = opt('only', null)?.split(',');
  const tiers = opt('tier', 'S,M').split(',');
  const engine = opt('engine', null);
  return config.projects.filter(p => only ? only.includes(p.name) : tiers.includes(p.tier))
    .filter(p => !engine || p.lang === engine || p.lang === 'mixed');
}

function sh(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: quietEnv, maxBuffer: 1 << 28, ...options });
  return { status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

// ------------------------------------------------------------------ tools

function engines() {
  const heap = ['--max-old-space-size=12288'];
  // The launcher would start a second process with more memory; it is started with the memory here instead, so
  // the size measured is the size of the process that does the work.
  // No reads in the background: a run asks of the store it graded, and a read it started would outlive it.
  const jsEnv = { CONTEXUS_HEAP: '12288', CONTEXUS_NO_BACKGROUND: '1' };
  if (tools === 'local') {
    const dll = ['contexus.dll', 'Ctx.dll'].map(f => join(repoRoot, 'src', 'Ctx', 'bin', 'Release', 'net10.0', f)).find(existsSync);
    return {
      js: { ...offline(process.execPath, [...heap, join(repoRoot, 'js', 'bin', 'contexus.js')]), env: jsEnv },
      dotnet: { cmd: 'dotnet', args: [dll ?? 'missing-run-setup-local'], env: { CONTEXUS_NO_BACKGROUND: '1' } },
    };
  }
  return {
    js: { ...offline(process.execPath, [...heap, join(home, 'tools', 'npm', 'lib', 'node_modules', 'contexus', 'bin', 'contexus.js')]), env: jsEnv },
    dotnet: { cmd: join(home, 'tools', 'nuget', 'contexus'), args: [], env: { CONTEXUS_NO_BACKGROUND: '1' } },
  };
}

function setup() {
  mkdirSync(home, { recursive: true });
  if (tools === 'local') {
    console.log('Building js/');
    const a = sh('npm', ['run', 'build'], { cwd: join(repoRoot, 'js'), stdio: 'inherit' });
    console.log('Building src/Ctx (net10.0, Release)');
    const b = sh('dotnet', ['build', join(repoRoot, 'src', 'Ctx', 'Ctx.csproj'), '-c', 'Release', '-f', 'net10.0', '-v', 'q', '-nologo'], { stdio: 'inherit' });
    if (a.status !== 0 || b.status !== 0) process.exit(1);
  } else {
    console.log('Installing contexus from npm');
    const a = sh('npm', ['install', '-g', 'contexus@latest', '--prefix', join(home, 'tools', 'npm'), '--prefer-online'], { stdio: 'inherit' });
    console.log('Installing Contexus from NuGet');
    const toolPath = join(home, 'tools', 'nuget');
    let b = sh('dotnet', ['tool', 'install', 'Contexus', '--prerelease', '--tool-path', toolPath]);
    if (b.status !== 0) b = sh('dotnet', ['tool', 'update', 'Contexus', '--prerelease', '--tool-path', toolPath]);
    console.log(b.out || b.err);
    if (a.status !== 0 || b.status !== 0) process.exit(1);
  }
  for (const [name, e] of Object.entries(engines())) {
    const v = sh(e.cmd, [...e.args, '--version'], { env: { ...quietEnv, ...e.env } });
    console.log(`${name}: ${v.out || v.err}`);
  }
}

// ------------------------------------------------------------------ clone

async function clone() {
  mkdirSync(reposDir, { recursive: true });
  const todo = selected().filter(p => !existsSync(join(reposDir, p.name, '.git')));
  await pool(todo, 4, async p => {
    const r = await runProcess('git', ['clone', '--depth', '1', '--single-branch', '--no-tags', '--quiet', p.url, join(reposDir, p.name)], { cwd: home, timeout: 1800 });
    console.log(`${r.exit === 0 ? 'cloned' : 'FAILED '} ${p.name}${r.exit === 0 ? '' : ': ' + r.err.slice(-300)}`);
  });
  for (const p of selected()) {
    const dir = join(reposDir, p.name);
    if (!existsSync(dir)) continue;
    const files = sh('git', ['ls-files'], { cwd: dir }).out.split('\n').length;
    console.log(`${p.name.padEnd(30)} ${sh('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir }).out}  ${files} files`);
  }
}

// ------------------------------------------------------------------ run

const JsExt = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|vue|svelte)$/i;
const NetExt = /\.(cs|vb|cshtml|razor|aspx|ascx|master|asmx|svc)$/i;

function targetsOf(p) {
  const dir = join(reposDir, p.name);
  if (p.lang === 'js') return [{ engine: 'js', dir: '.' }];
  if (p.lang === 'dotnet') return [{ engine: 'dotnet', dir: '.' }];
  const js = (p.jsDirs ?? jsFolders(dir)).map(d => ({ engine: 'js', dir: d }));
  return [...js, { engine: 'dotnet', dir: '.' }, { engine: 'js', dir: '.', guard: true }];
}

/** The top folders of the JavaScript packages in a repository: at most three, shortest first. */
function jsFolders(dir) {
  const pkgs = sh('git', ['ls-files', '*package.json'], { cwd: dir }).out.split('\n').filter(f => f.endsWith('package.json') && !f.includes('node_modules/'))
    .map(f => dirname(f)).sort((a, b) => a.length - b.length);
  const top = pkgs.filter((d, i) => !pkgs.slice(0, i).some(o => o === '.' || d.startsWith(o + '/')));
  if (top.includes('.')) return ['.'];
  const files = sh('git', ['ls-files'], { cwd: dir }).out.split('\n').filter(f => JsExt.test(f));
  const size = d => files.filter(f => f.startsWith(d + '/')).length;
  return top.map(d => [d, size(d)]).filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([d]) => d);
}

async function run() {
  const list = selected();
  const eng = engines();
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(join(resultsDir, 'tools.json'), JSON.stringify(Object.fromEntries(Object.entries(eng).map(([k, e]) =>
    [k, sh(e.cmd, [...e.args, '--version'], { env: { ...quietEnv, ...e.env } }).out])), null, 2));
  const missing = list.filter(p => !existsSync(join(reposDir, p.name)));
  if (missing.length) console.log(`Not cloned (run clone first): ${missing.map(p => p.name).join(', ')}`);
  const present = list.filter(p => existsSync(join(reposDir, p.name)));
  // Big repositories one at a time: each can take several GB.
  const small = present.filter(p => p.tier === 'S' || p.tier === 'M'), big = present.filter(p => !small.includes(p));
  const jobs = Number(opt('jobs', '2'));
  await pool(small, jobs, p => runProject(p, eng));
  await pool(big, 1, p => runProject(p, eng));
  for (const l of config.links) {
    const from = present.find(p => p.name === l.from), to = present.find(p => p.name === l.to);
    if (from && to) await runLink(from, to, eng);
  }
  if (!opt('only', null)) await privacy();
  report();
}

/**
 * A global.json that names an SDK this machine does not have stops MSBuild, and the .NET version then reads
 * source files only. Users with the right SDK get the full path, so the clones here use the installed SDK
 * (only in the sandbox copy; --keep-global-json leaves them as they are).
 */
function relaxGlobalJson(repo) {
  if (flag('keep-global-json')) return;
  for (const f of sh('git', ['ls-files', 'global.json', '*/global.json'], { cwd: repo }).out.split('\n').filter(Boolean)) {
    const path = join(repo, f);
    let j;
    try { j = JSON.parse(readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')); } catch { continue; }
    if (!j.sdk?.version && j.sdk?.rollForward === 'latestMajor') continue;
    j.sdk = { rollForward: 'latestMajor', allowPrerelease: true };
    writeFileSync(path, JSON.stringify(j, null, 2) + '\n');
    sh('git', ['update-index', '--assume-unchanged', f], { cwd: repo });
  }
}

async function runProject(p, eng) {
  const repo = join(reposDir, p.name);
  if (p.lang !== 'js') relaxGlobalJson(repo);
  const commit = sh('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo }).out;
  const tracked = sh('git', ['ls-files'], { cwd: repo }).out.split('\n');
  for (const t of targetsOf(p)) {
    if (opt('engine', null) && (t.engine !== opt('engine', null) || t.guard)) continue; // a guard needs the .NET run before it
    const e = eng[t.engine];
    const dir = resolve(repo, t.dir);
    const id = `${p.name}__${t.engine}__${t.dir === '.' ? 'root' : t.dir.replace(/[\\/]/g, '_')}${t.guard ? '__guard' : ''}`;
    const started = Date.now();
    if (!t.guard) clearCtx(dir);
    const timeout = p.tier === 'XL' ? 3600 : p.tier === 'L' ? 2400 : 1200;
    const r = await runProcess('/usr/bin/time', ['-l', e.cmd, ...e.args, 'index', '.', '--json'], { cwd: dir, timeout, env: e.env });
    const result = {
      project: p.name, tier: p.tier, lang: p.lang, engine: t.engine, dir: t.dir, guard: !!t.guard, commit, tools,
      exit: r.exit, timedOut: r.timedOut, seconds: Math.round((Date.now() - started) / 100) / 10,
      rssMB: rss(r.err), crash: crashOf(r.err + '\n' + r.out), stderrTail: tail(stripTime(r.err), 25), summary: json(r.out),
    };
    if (t.guard) {
      result.guardOk = r.exit === 1 && /written by the \.NET version/.test(r.err) || /no JavaScript or TypeScript code/.test(r.err);
    } else if (r.exit === 0 && existsSync(join(dir, '.ctx', 'store.db'))) {
      const inDir = tracked.filter(f => t.dir === '.' || f.startsWith(t.dir + '/'));
      result.sourceFiles = inDir.filter(f => (t.engine === 'js' ? JsExt : NetExt).test(f) && !/(^|\/)(node_modules|dist|build|vendor)\//.test(f)).length;
      Object.assign(result, storeStats(join(dir, '.ctx', 'store.db')));
      result.boundary = boundaryStats(join(dir, '.ctx', 'boundary.json'));
      result.db = dbCoverage(repo, inDir, t.engine, result);
      result.privacy = privacyScan(join(dir, '.ctx'), repo, inDir);
      result.queries = await queries(dir, e, join(dir, '.ctx', 'store.db'));
      if (flag('twice') || p.tier === 'S') result.deterministic = await deterministic(dir, e);
      result.fresh = await freshness(dir, e, join(dir, '.ctx', 'store.db'), t.engine);
      // In a mixed repository the routes are expected from the .NET side and the calls from the JavaScript side.
      const expected = (p.expect ?? []).filter(x => p.lang !== 'mixed' || (x === 'routes') === (t.engine === 'dotnet'));
      result.expectMissed = expected.filter(x => x === 'routes' ? result.routes.served === 0 : result.httpCalls.total === 0);
    }
    writeFileSync(join(resultsDir, `${id}.json`), JSON.stringify(result, null, 2));
    const status = r.timedOut ? 'TIMEOUT' : result.crash ? 'CRASH' : t.guard ? (result.guardOk ? 'guard ok' : 'GUARD?') : r.exit === 0 ? 'ok' : `exit ${r.exit}`;
    console.log(`${status.padEnd(8)} ${id.padEnd(60)} ${String(result.seconds).padStart(6)}s ${String(result.rssMB ?? '?').padStart(6)} MB` +
      (result.entities ? `  ${result.filesRead}/${result.sourceFiles} files, ${result.routes.served} routes, ${result.httpCalls.total} calls, ${result.gapsTotal} gaps` : ''));
  }
  if (p.lang === 'mixed' && !opt('engine', null))
    for (const t of targetsOf(p).filter(t => t.engine === 'js' && !t.guard && t.dir !== '.'))
      await linkDirs(`${p.name}/${t.dir} -> ${p.name} (.NET)`, join(repo, t.dir), repo, eng.js);
}

const freshDone = new Set();
function freshCheckout(cloned, project) {
  const dest = join(home, 'fresh', project);
  if (!freshDone.has(project)) {
    freshDone.add(project);
    if (existsSync(dest)) { sh('git', ['worktree', 'remove', '--force', dest], { cwd: cloned }); rmSync(dest, { recursive: true, force: true }); }
    sh('git', ['worktree', 'prune'], { cwd: cloned });
    mkdirSync(dirname(dest), { recursive: true });
    sh('git', ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', '-f', dest, 'HEAD'], { cwd: cloned });
    relaxGlobalJson(dest);
  }
  return dest;
}

function clearCtx(dir) {
  const ctx = join(dir, '.ctx');
  if (!ctx.startsWith(reposDir + sep) && !ctx.startsWith(join(home, 'fresh') + sep)) throw new Error(`refusing to delete ${ctx}`);
  rmSync(ctx, { recursive: true, force: true });
}

async function runLink(from, to, eng) {
  await linkDirs(`${from.name} -> ${to.name}`, join(reposDir, from.name), join(reposDir, to.name), eng[from.lang === 'dotnet' ? 'dotnet' : 'js']);
}

async function linkDirs(name, fromDir, toDir, e) {
  if (!existsSync(join(fromDir, '.ctx', 'boundary.json')) || !existsSync(join(toDir, '.ctx', 'boundary.json'))) return;
  const r = await runProcess(e.cmd, [...e.args, 'link', toDir, '--no-ask', '--json'], { cwd: fromDir, timeout: 600, env: e.env });
  const s = json(r.out);
  const page = join(fromDir, '.ctx', 'neighbours.md');
  const text = existsSync(page) ? readFileSync(page, 'utf8') : '';
  const result = {
    link: name, exit: r.exit, crash: crashOf(r.err), summary: s,
    possible: (text.match(/\*\*possible\*\*/g) ?? []).length, stderrTail: tail(r.err, 15),
  };
  writeFileSync(join(resultsDir, `link__${name.replace(/[^\w.-]+/g, '_')}.json`), JSON.stringify(result, null, 2));
  const c = s?.connections;
  console.log(`link     ${result.link.padEnd(60)} exit ${r.exit}${c ? `  ${c.out_of_this_repository} matched (${result.possible} possible), ${c.calls_with_no_match} unmatched` : ''}`);
}

// ------------------------------------------------------------------ what the index holds

/** Which version of Contexus wrote a store: 'js', 'dotnet', or null when there is none. */
function storeEngine(path) {
  if (!existsSync(path)) return null;
  const { DatabaseSync } = requireSqlite();
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(`SELECT value FROM meta WHERE key = 'engine'`).get()?.value ?? null; } catch { return null; } finally { db.close(); }
}

function storeStats(path) {
  const { DatabaseSync } = requireSqlite();
  const db = new DatabaseSync(path, { readOnly: true });
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => Object.values(db.prepare(sql).get(...a) ?? {})[0];
  const group = sql => Object.fromEntries(all(sql).map(r => [r.k, r.n]));
  const routeNames = all(`SELECT name FROM entities WHERE kind = 'http_route'`).map(r => r.name);
  const odd = routeNames.filter(n => /\$\{|\/(undefined|null|NaN)(\/|$)|\[object|\s{2,}|\/\/|[<>"'`\\]|\?/.test(n.replace(/^\S+ /, '')) || !/^[A-Z]+ \//.test(n));
  const files = all(`SELECT file FROM entities WHERE file IS NOT NULL GROUP BY file`).map(r => r.file);
  const stats = {
    engineMeta: one(`SELECT value FROM meta WHERE key = 'engine'`), version: one(`SELECT value FROM meta WHERE key = 'pipeline_version'`),
    filesRead: one('SELECT count(*) FROM files'),
    entities: group('SELECT kind k, count(*) n FROM entities GROUP BY kind ORDER BY n DESC'),
    edges: group('SELECT rel k, count(*) n FROM edges GROUP BY rel ORDER BY n DESC'),
    gapsTotal: one('SELECT count(*) FROM gaps'),
    gaps: group(`SELECT substr(reason, 1, 70) k, count(*) n FROM gaps GROUP BY k ORDER BY n DESC LIMIT 12`),
    routes: {
      total: routeNames.length,
      served: one(`SELECT count(DISTINCT dst) FROM edges WHERE rel = 'serves_http'`),
      byHandlerKind: group(`SELECT e.kind k, count(*) n FROM edges g JOIN entities e ON e.id = g.src WHERE g.rel = 'serves_http' GROUP BY e.kind`),
      byVia: group(`SELECT coalesce(json_extract(attrs, '$.via'), '?') k, count(*) n FROM edges WHERE rel = 'serves_http' GROUP BY k ORDER BY n DESC`),
      odd: odd.slice(0, 15), oddCount: odd.length,
    },
    httpCalls: {
      total: one(`SELECT count(*) FROM edges WHERE rel = 'calls_http'`),
      byVia: group(`SELECT coalesce(json_extract(attrs, '$.via'), '?') k, count(*) n FROM edges WHERE rel = 'calls_http' GROUP BY k ORDER BY n DESC`),
      answeredInside: one(`SELECT count(*) FROM edges c WHERE c.rel = 'calls_http' AND EXISTS (SELECT 1 FROM edges s WHERE s.rel = 'serves_http' AND s.dst = c.dst)`),
    },
    configKeys: one(`SELECT count(*) FROM entities WHERE kind = 'config_key'`),
    badPaths: files.filter(f => /^[\\/]|^[A-Za-z]:|(^|[\\/])\.\.([\\/]|$)|\\/.test(f)).slice(0, 10),
    unresolvedCallsShare: null,
  };
  const calls = one(`SELECT count(*) FROM edges WHERE rel = 'calls'`);
  const toExternal = one(`SELECT count(*) FROM edges g JOIN entities e ON e.id = g.dst WHERE g.rel = 'calls' AND e.kind = 'external'`);
  stats.callsTotal = calls;
  stats.callsIntoPackagesShare = calls ? Math.round(toExternal / calls * 100) : 0;
  db.close();
  return stats;
}

// What the project uses to store data (database libraries, .sql files) against the tables the tool found.
const JsDbLibs = ['prisma', '@prisma/client', 'typeorm', 'sequelize', 'sequelize-typescript', 'mongoose', '@nestjs/mongoose', 'drizzle-orm',
  '@mikro-orm/core', 'objection', 'knex', 'kysely', 'bookshelf', 'pg', 'mysql', 'mysql2', 'better-sqlite3', 'sqlite3', 'mongodb', 'postgres'];
const NetDbLibs = /^(Microsoft\.EntityFrameworkCore(\.\w+)?|Dapper|Npgsql|Microsoft\.Data\.SqlClient|System\.Data\.SqlClient|MongoDB\.Driver|LiteDB|linq2db|NHibernate|ServiceStack\.OrmLite|Microsoft\.Data\.Sqlite)$/;
function dbCoverage(repo, files, engine, stats) {
  const libs = new Set();
  const plain = files.filter(f => !/(^|\/)(node_modules|vendor|dist|build)\//.test(f));
  for (const f of plain) {
    let text;
    if (engine === 'js' && /(^|\/)package\.json$/.test(f)) {
      try { text = JSON.parse(readFileSync(join(repo, f), 'utf8')); } catch { continue; }
      for (const k of Object.keys({ ...text.dependencies, ...text.devDependencies, ...text.peerDependencies })) if (JsDbLibs.includes(k)) libs.add(k);
    } else if (engine === 'dotnet' && /\.(cs|fs|vb)proj$|(^|\/)Directory\.Packages\.props$/.test(f)) {
      try { text = readFileSync(join(repo, f), 'utf8'); } catch { continue; }
      for (const m of text.matchAll(/<Package(?:Reference|Version)\s+Include="([^"]+)"/g)) if (NetDbLibs.test(m[1])) libs.add(m[1].replace(/^Microsoft\.EntityFrameworkCore\..*/, 'Microsoft.EntityFrameworkCore'));
    }
  }
  const e = stats.entities ?? {}, g = stats.edges ?? {};
  return {
    libs: [...libs].sort(), sqlFiles: plain.filter(f => /\.sql$/i.test(f)).length,
    tables: e.db_table ?? 0, relations: g.relates_to ?? 0, uses: (g.reads_table ?? 0) + (g.writes_table ?? 0),
    routines: (e.db_procedure ?? 0) + (e.db_view ?? 0) + (e.db_trigger ?? 0), watchers: g.watches_table ?? 0,
  };
}

function boundaryStats(path) {
  if (!existsSync(path)) return { missing: true };
  try {
    const b = JSON.parse(readFileSync(path, 'utf8'));
    const kinds = list => Object.entries((list ?? []).reduce((m, d) => (m[d.kind] = (m[d.kind] ?? 0) + 1, m), {})).map(([k, n]) => `${k} ${n}`).join(', ');
    return { format: b.format, serves: b.serves?.length ?? 0, calls: b.calls?.length ?? 0, servesKinds: kinds(b.serves), callsKinds: kinds(b.calls) };
  } catch (e) { return { invalid: e.message }; }
}

let sqliteModule;
function requireSqlite() {
  if (!sqliteModule) {
    const warn = process.emitWarning; process.emitWarning = () => {};
    sqliteModule = process.getBuiltinModule('node:sqlite');
    process.emitWarning = warn;
  }
  return sqliteModule;
}

// ------------------------------------------------------------------ privacy

const Secrets = [
  ['aws key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['github token', /\bgh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/g],
  ['slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['stripe live key', /\b[sr]k_live_[A-Za-z0-9]{16,}/g],
  ['google key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['password in connection string', /\b(?:user id|uid|username|server|data source|host)=[^;"'\n]*;[^"'\n]*?\b(?:password|pwd)=(?!\[masked\]|[<$%{#])[^;"'\s]{3,}/gi],
  ['email', /\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g],
];

function privacyScan(ctx, repo, tracked) {
  const texts = [];
  const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(md|json|txt)$/.test(n)) texts.push([relative(ctx, p), readFileSync(p, 'utf8')]); } };
  walk(ctx);
  const { DatabaseSync } = requireSqlite();
  const db = new DatabaseSync(join(ctx, 'store.db'), { readOnly: true });
  const col = sql => db.prepare(sql).all().map(r => Object.values(r).join(' ')).join('\n');
  texts.push(['store.db', [col('SELECT name, attrs FROM entities'), col('SELECT attrs FROM edges'), col('SELECT words, context, line FROM search'), col('SELECT reason, attrs FROM gaps')].join('\n')]);
  db.close();
  const hits = [];
  const add = (kind, file, text, at, len) => hits.push({ kind, file, sample: text.slice(Math.max(0, at - 40), at + len + 40).replace(/\s+/g, ' ') });
  const me = homedir();
  for (const [file, text] of texts) {
    for (let at = text.indexOf(me); at >= 0 && hits.length < 200; at = text.indexOf(me, at + 1)) add('home folder', file, text, at, me.length);
    for (const [kind, re] of Secrets) for (const m of text.matchAll(re)) {
      if (kind === 'email' && /@(example|test|domain|email|localhost|mail)\.|noreply|no-reply|@[\w-]+\.(png|jpg|svg|js|ts)$/i.test(m[0])) continue;
      add(kind, file, text, m.index, m[0].length);
      if (hits.length > 200) break;
    }
  }
  // The value of a secret-sounding setting must never reach the context; nor any value from a .env file,
  // where secrets usually are (the rule both versions promise: names only).
  const values = [];
  const secretName = /password|passwd|pwd|secret|token|apikey|api_key|private|credential|connectionstring|dsn/i;
  for (const f of tracked.filter(f => /(^|\/)\.env[\w.-]*$|appsettings[\w.-]*\.json$/i.test(f))) {
    let text; try { text = readFileSync(join(repo, f), 'utf8'); } catch { continue; }
    if (f.endsWith('.json')) {
      for (const m of text.matchAll(/"([\w:.-]+)"\s*:\s*"([^"]{8,})"/g)) if (secretName.test(m[1])) values.push([f, m[1], m[2], 'secret setting value']);
    } else {
      for (const m of text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*['"]?([^'"\n#]{8,})/gm))
        values.push([f, m[1], m[2].trim(), secretName.test(m[1]) ? 'secret setting value' : '.env value']);
    }
  }
  // A value that is written in the code as well (http://localhost:3000, development) reaches the context from
  // the code, which is allowed: only a value found in settings files alone counts.
  const inCode = new Map();
  const writtenInCode = v => {
    if (!inCode.has(v)) {
      const r = spawnSync('git', ['-C', repo, 'grep', '-F', '-q', '-e', v, '--', '.', ':(exclude)**/.env*', ':(exclude).env*', ':(exclude)**/appsettings*.json', ':(exclude)appsettings*.json'], { encoding: 'utf8' });
      inCode.set(v, r.status === 0);
    }
    return inCode.get(v);
  };
  for (const [f, name, v, kind] of values) {
    if (/^(your|change|xxx|<|\$\{|placeholder|true|false|null|UseDevelopmentStorage=true)/i.test(v) || v.length < 8 || /^[\d.]+$/.test(v)) continue;
    for (const [file, text] of texts) {
      const at = text.indexOf(v);
      if (at < 0) continue;
      if (!writtenInCode(v)) add(`${kind}: ${name} (${f})`, file, text, at, v.length);
      break;
    }
  }
  return { hits: hits.slice(0, 100), count: hits.length, settingValuesChecked: values.length };
}

// ------------------------------------------------------------------ commands on the index

const CrashMarks = /stopped by an error in the tool itself|Unhandled exception|FATAL ERROR|out of memory|Maximum call stack|\n\s+at [^\n]+:\d+:\d+\)?|\n\s+at [\w.`<>+]+\.[\w<>`]+\(/;

async function queries(dir, e, storePath) {
  const { DatabaseSync } = requireSqlite();
  const db = new DatabaseSync(storePath, { readOnly: true });
  const get = sql => db.prepare(sql).get();
  const route = get(`SELECT e.name FROM entities e WHERE e.kind = 'http_route' AND e.id IN (SELECT dst FROM edges WHERE rel = 'serves_http') ORDER BY e.name LIMIT 1`);
  const busy = get(`SELECT dst FROM edges g JOIN entities e ON e.id = g.dst WHERE g.rel = 'calls' AND e.kind IN ('function', 'method') GROUP BY dst ORDER BY count(*) DESC LIMIT 1`);
  const cls = get(`SELECT src FROM edges WHERE rel = 'has_member' GROUP BY src ORDER BY count(*) DESC LIMIT 1`);
  db.close();
  const asks = [['find', 'user'], ['find', 'create order', '--json']];
  if (route) asks.push(['flow', route.name]);
  if (busy) asks.push(['callers', busy.dst, '--up']);
  if (cls) asks.push(['show', cls.src]);
  if (busy) asks.push(['code', busy.dst]);
  asks.push(['sql', 'SELECT count(*) FROM entities']);
  const out = [];
  for (const a of asks) {
    const t = Date.now();
    const r = await runProcess(e.cmd, [...e.args, ...a], { cwd: dir, timeout: 180, env: e.env });
    out.push({ ask: a.join(' ').slice(0, 160), exit: r.exit, ms: Date.now() - t, bytes: r.out.length, crash: crashOf(r.err + r.out), first: r.out.split('\n')[0].slice(0, 200), err: r.exit !== 0 ? tail(r.err, 5) : undefined });
  }
  return out;
}

/**
 * Change, then ask: a function added to a real file must be in the next answer (the code read again), or the answer
 * must say the file changed; once the edit is undone, the answers must be as before. The file is always put back.
 */
async function freshness(dir, e, storePath, engine) {
  const { DatabaseSync } = requireSqlite();
  const db = new DatabaseSync(storePath, { readOnly: true });
  const kinds = engine === 'js' ? "(file LIKE '%.ts' OR file LIKE '%.js')" : "file LIKE '%.cs'";
  const row = db.prepare(`SELECT file FROM entities WHERE kind IN ('function', 'method') AND file IS NOT NULL AND ${kinds}
    AND file NOT LIKE '%test%' AND file NOT LIKE '%spec%' AND file NOT LIKE '%.d.ts' ORDER BY file LIMIT 1`).get();
  const readSeconds = Number(db.prepare("SELECT value FROM meta WHERE key = 'read_seconds'").get()?.value);
  db.close();
  if (!row || !existsSync(join(dir, row.file))) return null;
  const file = join(dir, row.file), original = readFileSync(file);
  const name = `ContexusProbe${process.pid}`;
  const probe = engine === 'js' ? `\nexport function ${name}() { return 1; }\n` : `\npublic static class ${name} { public static int Run() => 1; }\n`;
  const ask = async () => { const t = Date.now(); const r = await runProcess(e.cmd, [...e.args, 'find', name], { cwd: dir, timeout: 900, env: e.env }); return { ...r, ms: Date.now() - t }; };
  const found = r => r.out.split('\n').some(l => l.includes(name) && l.includes(row.file));
  const result = { file: row.file, readSeconds };
  try {
    const quiet = await ask();
    result.checkMs = quiet.ms;
    result.quietNote = /^Note:|reading the code again/m.test(quiet.err);
    writeFileSync(file, Buffer.concat([original, Buffer.from(probe)]));
    const changed = await ask();
    result.reread = /reading the code again first/.test(changed.err);
    result.found = found(changed);
    result.noted = /^Note: .*changed since the last read/m.test(changed.err);
    writeFileSync(file, original);
    const undone = await ask();
    result.undoneFound = found(undone);
    result.undoneNote = /^Note:/m.test(undone.err);
    result.ok = !result.quietNote && (result.reread ? result.found && !result.undoneFound : result.noted && !result.undoneNote);
  } finally {
    writeFileSync(file, original);
  }
  return result;
}

async function deterministic(dir, e) {
  const before = hashCtx(join(dir, '.ctx'));
  const r = await runProcess(e.cmd, [...e.args, 'index', '.', '--force', '--json'], { cwd: dir, timeout: 1200, env: e.env });
  const after = hashCtx(join(dir, '.ctx'));
  const differ = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => before[k] !== after[k]);
  return { exit: r.exit, same: differ.length === 0, differ: differ.slice(0, 10) };
}

function hashCtx(ctx) {
  const out = {};
  const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (n === 'cache') continue; if (statSync(p).isDirectory()) walk(p); else if (/\.(md|json)$/.test(n)) out[relative(ctx, p)] = createHash('sha1').update(readFileSync(p)).digest('hex'); } };
  walk(ctx);
  return out;
}

// ------------------------------------------------------------------ report

function median(xs) {
  const v = xs.filter(x => typeof x === 'number').sort((a, b) => a - b);
  return v.length === 0 ? '?' : v[Math.floor(v.length / 2)];
}

// ------------------------------------------------------------------ answer keys

/**
 * Each question of sandbox/keys/*.json asked with `contexus brief --json`, graded without a model: a fact counts as
 * found when one of its names is in the answer, as cited when an item points at its file within a few lines, and a
 * wrong claim when a name the key rules out is in the answer.
 */
async function keys() {
  const all = engines();
  const reindexed = new Set();   // --reindex: each project read again once, with the tools being graded
  const dir = join(repoRoot, 'sandbox', 'keys');
  mkdirSync(resultsDir, { recursive: true });
  // A route parameter (:id, [id] after a slash, {id}) is {}; [Authorize] elsewhere stays.
  const norm = t => String(t).replace(/([\/@])\[\[?\.{0,3}[^\]/]*\]?\]/g, '$1{}').replace(/:[A-Za-z_]\w*|\{[^}/]*\}/g, '{}').replace(/@\{\}/g, '{}');
  const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = [];
  const only = opt('only', '').split(',').filter(x => x.length > 0);   // --only ghost,novu: just these keys
  for (const f of readdirSync(dir).filter(f => f.endsWith('.json') && (only.length === 0 || only.includes(f.slice(0, -5)))).sort()) {
    const key = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const cloned = join(reposDir, key.project);
    if (!existsSync(cloned)) { console.log(`not cloned: ${key.project}`); continue; }
    // A key says which version answers it; the store is made again when the other version wrote it.
    const engine = key.engine ?? 'js', e = all[engine];
    // --fresh: a .NET project read from a checkout with nothing a build or restore left (obj/), as a new clone is.
    const repo = flag('fresh') && engine === 'dotnet' ? freshCheckout(cloned, key.project) : cloned;
    if (flag('reindex') && !reindexed.has(key.project) || storeEngine(join(repo, '.ctx', 'store.db')) !== engine) {
      reindexed.add(key.project);
      if (engine === 'dotnet') relaxGlobalJson(repo);
      clearCtx(repo);
      // --no-build: .NET projects read as text, as for a repository nobody trusts (sets the store's mode for the questions too).
      await runProcess(e.cmd, [...e.args, 'index', '.', '--json', ...(engine === 'dotnet' && flag('no-build') ? ['--no-build'] : [])], { cwd: repo, timeout: 3600, env: e.env });
    }
    for (const q of key.questions) {
      const r = await runProcess(e.cmd, [...e.args, 'brief', ...(q.ask ? [q.ask] : []), '--json'], { cwd: repo, timeout: 600, env: e.env });
      let b = null;
      try { b = JSON.parse(r.out); } catch { /* not answered */ }
      // A name that fits more than one thing is asked back with its candidates: not an answer, but not a guess either.
      const candidates = b && typeof b.text !== 'string' && Array.isArray(b.candidates) ? b.candidates.map(x => x.name) : undefined;
      if (candidates) b = null;
      const said = b ? norm([b.title, b.text, ...b.items.map(i => i.name)].join('\n')) : '';
      // A table is found only outside the route itself: DELETE /Users/{} does not name the table Users.
      const saidBesides = b ? norm([(b.asked ?? q.ask) ? b.text.split(b.asked ?? q.ask).join(' ') : b.text, ...b.items.filter(i => !/^(route|page|from|load)$/.test(i.what)).map(i => i.name)].join('\n')) : '';
      const hasIn = (text, n) => new RegExp(`(^|[^A-Za-z0-9_$])${esc(norm(n))}($|[^A-Za-z0-9_$])`, 'i').test(text);
      const has = n => hasIn(said, n);
      // A name that is a file (src/routes/login/+page.svelte) is also said by an item at that file, near the fact's line.
      const atFile = (m, n) => /\/[^/\s]+\.\w+$/.test(n) && !!b && b.items.some(i => i.file && (i.file === n || i.file.endsWith('/' + n))
        && (m.line == null || i.line == null || Math.abs(i.line - m.line) <= 5));
      const at = m => !!b && !!m.file && b.items.some(i => i.file && (i.file === m.file || i.file.endsWith('/' + m.file) || m.file.endsWith('/' + i.file))
        && (m.line == null || i.line == null || Math.abs(i.line - m.line) <= 5));
      const must = q.must.map(m => ({ about: m.about, fact: m.fact, found: m.names.some(n => (m.about === 'table' ? hasIn(saidBesides, n) : has(n)) || atFile(m, n)), cited: at(m) }));
      const wrong = (q.mustNot ?? []).filter(m => m.names.some(has)).map(m => m.fact);
      // Named only where the answer says other code runs the same function ("also"): not a claim about this route.
      const besidesAlso = b ? norm([b.title, b.text.replace(/\b(is also called by|also runs from)\b.*?\.(\s|$)/g, ' '), ...b.items.filter(i => i.what !== 'also').map(i => i.name)].join('\n')) : '';
      const onlyAlso = (q.mustNot ?? []).filter(m => m.names.some(has) && !m.names.some(n => hasIn(besidesAlso, n))).map(m => m.fact);
      out.push({ project: key.project, engine, set: key.set ?? 'tuning', type: q.type ?? 'route', id: q.id, ask: q.ask, answered: !!b, candidates, error: b || candidates ? undefined : tail(r.err, 3), must, wrong, onlyAlso });
      console.log(`${(b ? 'ok' : candidates ? 'ASKED BACK' : 'NO ANSWER').padEnd(10)} ${q.id.padEnd(28)} ${must.filter(m => m.found).length}/${must.length} found, ${wrong.length} wrong`);
    }
  }
  writeFileSync(join(resultsDir, 'keys.json'), JSON.stringify(out, null, 2));
  const pct = (a, b) => (b === 0 ? '-' : `${Math.round((100 * a) / b)}%`);
  // Tuning keys are on the projects the fixes were made on; held-out keys on projects the fixes never saw. Never added up.
  // Each kind of question is counted by itself: route questions stay comparable from run to run.
  const types = ['route', 'table', 'change', 'overview'];
  const sets = ['tuning', 'held-out'].flatMap(s => types.map(t => `${s} ${t}`)).filter(g => out.some(q => `${q.set} ${q.type}` === g));
  const inSet = (q, g) => `${q.set} ${q.type}` === g;
  const named = { tuning: 'Tuning keys (projects the fixes were made on)', 'held-out': 'Held-out keys (projects the fixes never saw)' };
  const L = [`# Answer keys: ${label}`, ''];
  for (const s of sets) {
    const qs = out.filter(q => inSet(q, s)), facts = qs.flatMap(q => q.must);
    const [set, type] = s.split(' ');
    L.push(`${named[set]}${type === 'route' ? '' : `, ${type} questions`}: ${qs.length} questions, ${qs.filter(q => q.answered).length} answered. Facts found: ${facts.filter(m => m.found).length}/${facts.length} (${pct(facts.filter(m => m.found).length, facts.length)}), ` +
      `cited at the right place: ${facts.filter(m => m.cited).length}. Asked back with candidates: ${qs.filter(q => q.candidates).length}. Wrong claims: ${qs.reduce((n, q) => n + q.wrong.length, 0)}` +
      ` (named only as other code that runs the same function: ${qs.reduce((n, q) => n + (q.onlyAlso ?? []).length, 0)}).`, '');
  }
  L.push(`| part of the answer | ${sets.join(' | ')} |`, `|---|${sets.map(() => '--:').join('|')}|`);
  for (const about of [...new Set(out.flatMap(q => q.must).map(m => m.about))].sort()) {
    const cell = s => { const of = out.filter(q => inSet(q, s)).flatMap(q => q.must).filter(m => m.about === about); return of.length ? `${of.filter(m => m.found).length}/${of.length} (${pct(of.filter(m => m.found).length, of.length)})` : '-'; };
    L.push(`| ${about} | ${sets.map(cell).join(' | ')} |`);
  }
  for (const q of out) {
    L.push('', `## ${q.id}: \`brief${q.ask ? ' ' + q.ask : ''}\``, '');
    if (!q.answered) L.push(`Not answered: ${(q.error ?? '').split('\n')[0]}`, '');
    for (const m of q.must) L.push(`- ${m.found ? (m.cited ? 'found, cited' : 'found') : '**missing**'} (${m.about}): ${m.fact}`);
    for (const w of q.wrong) L.push(`- **wrong claim**${(q.onlyAlso ?? []).includes(w) ? ' (named only as other code that runs the same function)' : ''}: ${w}`);
  }
  writeFileSync(join(resultsDir, 'keys.md'), L.join('\n') + '\n');
  console.log(`\nReport: ${join(resultsDir, 'keys.md')}`);
}

function report() {
  const dir = resultsDir;
  if (!existsSync(dir)) { console.log(`No results in ${dir}`); return; }
  const load = d => readdirSync(d).filter(f => f.endsWith('.json') && f !== 'tools.json').map(f => JSON.parse(readFileSync(join(d, f), 'utf8')));
  const all = load(dir);
  const runs = all.filter(r => r.project && !r.guard), guards = all.filter(r => r.guard), links = all.filter(r => r.link);
  const cmp = opt('compare', null);
  const before = cmp && existsSync(join(home, 'results', cmp)) ? Object.fromEntries(load(join(home, 'results', cmp)).filter(r => r.project).map(r => [`${r.project}|${r.engine}|${r.dir}|${r.guard}`, r])) : {};
  const toolsUsed = existsSync(join(dir, 'tools.json')) ? JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8')) : {};
  const L = [];
  L.push(`# Sandbox run: ${label}`, '', `Tools: ${Object.entries(toolsUsed).map(([k, v]) => `${k} \`${v}\``).join(', ')}`, '');
  const bad = runs.filter(r => r.exit !== 0 || r.crash || r.timedOut);
  const leaks = runs.filter(r => r.privacy?.count > 0);
  const nondet = runs.filter(r => r.deterministic && !r.deterministic.same);
  const qfail = runs.flatMap(r => (r.queries ?? []).filter(q => q.crash || (q.exit !== 0 && q.exit !== 1)).map(q => ({ ...q, project: r.project, engine: r.engine })));
  const missed = runs.filter(r => r.expectMissed?.length);
  const noTables = runs.filter(r => r.db && (r.db.libs.length || r.db.sqlFiles) && r.db.tables === 0);
  const planted = existsSync(join(dir, 'privacy.json')) ? JSON.parse(readFileSync(join(dir, 'privacy.json'), 'utf8')) : null;
  L.push(`Runs: ${runs.length} (${runs.filter(r => r.engine === 'js').length} js, ${runs.filter(r => r.engine === 'dotnet').length} dotnet). ` +
    `Failed: ${bad.length}. With privacy hits: ${leaks.length}. Not deterministic: ${nondet.length}. Query failures: ${qfail.length}. ` +
    `Expected routes or calls missing: ${missed.length}. Store data but no tables found: ${noTables.length}. Guards: ${guards.filter(g => g.guardOk).length}/${guards.length} ok. ` +
    `Change, then ask: ${runs.filter(r => r.fresh?.ok).length}/${runs.filter(r => r.fresh).length} ok (check alone: median ${median(runs.filter(r => r.fresh).map(r => r.fresh.checkMs))} ms).`, '');
  if (planted) L.push(`Planted personal data: ${planted.hits.length} of ${planted.values} values found in .ctx or in ${planted.asks} answers; ` +
    `${planted.network.length} commands tried the network (${planted.blocked ? 'blocked' : 'not blocked on this system'}); ${planted.failed.length} failed.`, '');
  L.push('| project | engine | dir | result | s | MB | files read / source | entities | routes served | http calls (inside) | gaps | config | privacy | same twice | change, then ask |');
  L.push('|---|---|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|---|---|');
  for (const r of runs.sort((a, b) => a.project.localeCompare(b.project) || a.engine.localeCompare(b.engine))) {
    const b = before[`${r.project}|${r.engine}|${r.dir}|${r.guard}`];
    const d = (now, then) => then === undefined || now === then ? `${now ?? ''}` : `${now} (${now > then ? '+' : ''}${now - then})`;
    const ents = r.entities ? Object.values(r.entities).reduce((a, n) => a + n, 0) : '';
    const bEnts = b?.entities ? Object.values(b.entities).reduce((a, n) => a + n, 0) : undefined;
    const result = r.timedOut ? '**timeout**' : r.crash ? '**crash**' : r.exit === 0 ? 'ok' : `**exit ${r.exit}**`;
    L.push(`| ${r.project} | ${r.engine} | ${r.dir} | ${result} | ${r.seconds} | ${r.rssMB ?? ''} | ${r.filesRead ?? ''} / ${r.sourceFiles ?? ''} | ${d(ents, bEnts)} | ${d(r.routes?.served, b?.routes?.served)} | ${r.httpCalls ? `${d(r.httpCalls.total, b?.httpCalls?.total)} (${r.httpCalls.answeredInside})` : ''} | ${d(r.gapsTotal, b?.gapsTotal)} | ${r.configKeys ?? ''} | ${r.privacy?.count ?? ''} | ${r.deterministic ? (r.deterministic.same ? 'yes' : '**no**') : ''} | ${r.fresh ? (r.fresh.ok ? (r.fresh.reread ? 'read again' : 'noted') : '**no**') : ''} |`);
  }
  if (bad.length) {
    L.push('', '## Failed runs', '');
    for (const r of bad) L.push(`### ${r.project} (${r.engine}, ${r.dir})`, '', '```', (r.stderrTail ?? '').slice(-3000), '```', '');
  }
  if (leaks.length) {
    L.push('', '## Privacy hits', '');
    for (const r of leaks) { L.push(`### ${r.project} (${r.engine}): ${r.privacy.count}`, ''); for (const h of r.privacy.hits.slice(0, 12)) L.push(`- ${h.kind} in \`${h.file}\`: \`${h.sample.replace(/`/g, "'")}\``); L.push(''); }
  }
  if (planted && (planted.hits.length || planted.network.length || planted.failed.length)) {
    L.push('', '## Planted personal data', '');
    for (const h of planted.hits.slice(0, 40)) L.push(`- ${h.kind} from \`${h.where}\` in ${h.source}: \`${h.sample.replace(/`/g, "'")}\``);
    for (const r of planted.network) L.push(`- tried the network: ${r.engine} \`${r.ask}\``);
    for (const r of planted.failed) L.push(`- failed: ${r.engine} \`${r.ask}\` exit ${r.exit}`);
    L.push('');
  }
  if (missed.length) { L.push('', '## Expected but not found', ''); for (const r of missed) L.push(`- ${r.project} (${r.engine}): no ${r.expectMissed.join(', no ')}`); }
  const dbRuns = runs.filter(r => r.db && (r.db.libs.length || r.db.sqlFiles || r.db.tables));
  if (dbRuns.length) {
    L.push('', '## Databases: what the project uses, and what was found', '', '| project | engine | libraries | .sql files | tables | relations | reads and writes | views, procedures, triggers | watchers |', '|---|---|---|--:|--:|--:|--:|--:|--:|');
    for (const r of dbRuns) {
      const was = before[`${r.project}|${r.engine}|${r.dir}|${r.guard}`];
      const b = was?.db ?? (was?.entities ? dbCoverage(join(reposDir, r.project), [], r.engine, was) : undefined);
      const d = (k) => b === undefined || r.db[k] === b[k] ? `${r.db[k]}` : `${r.db[k]} (${r.db[k] > b[k] ? '+' : ''}${r.db[k] - b[k]})`;
      L.push(`| ${r.project}${r.dir === '.' ? '' : `/${r.dir}`} | ${r.engine} | ${r.db.libs.join(', ')} | ${r.db.sqlFiles} | ${r.db.tables === 0 ? '**0**' : d('tables')} | ${d('relations')} | ${d('uses')} | ${d('routines')} | ${d('watchers')} |`);
    }
  }
  const oddRuns = runs.filter(r => r.routes?.oddCount || r.badPaths?.length);
  if (oddRuns.length) {
    L.push('', '## Odd route keys and paths', '');
    for (const r of oddRuns) L.push(`- ${r.project} (${r.engine}): ${[...(r.routes?.odd ?? []).map(x => `\`${x}\``), ...(r.badPaths ?? []).map(x => `path \`${x}\``)].join(', ')}`);
  }
  if (nondet.length) { L.push('', '## Different on a second run', ''); for (const r of nondet) L.push(`- ${r.project} (${r.engine}): ${r.deterministic.differ.join(', ')}`); }
  if (qfail.length) { L.push('', '## Commands that failed', ''); for (const q of qfail) L.push(`- ${q.project} (${q.engine}) \`${q.ask}\`: exit ${q.exit}${q.crash ? ', crash' : ''}: ${(q.err ?? q.first ?? '').replace(/\n/g, ' ').slice(0, 300)}`); }
  if (guards.length) { L.push('', '## Mixed repositories: the JS version at the top after the .NET one', ''); for (const g of guards) L.push(`- ${g.project}: ${g.guardOk ? 'stopped as it should' : `**exit ${g.exit}**: ${(g.stderrTail ?? '').split('\n').slice(-3).join(' ')}`}`); }
  if (links.length) {
    L.push('', '## Links', '');
    for (const l of links) { const c = l.summary?.connections; L.push(`- ${l.link}: ${l.exit === 0 && c ? `${c.out_of_this_repository} matched (${l.possible} only possible), ${c.calls_with_no_match} with no match` : `**exit ${l.exit}** ${(l.stderrTail ?? '').split('\n').slice(-2).join(' ')}`}`); }
  }
  const gapTotals = {};
  for (const r of runs) for (const [k, n] of Object.entries(r.gaps ?? {})) gapTotals[`${r.engine}: ${k}`] = (gapTotals[`${r.engine}: ${k}`] ?? 0) + n;
  L.push('', '## Gaps across all runs', '');
  for (const [k, n] of Object.entries(gapTotals).sort((a, b) => b[1] - a[1]).slice(0, 25)) L.push(`- ${n} ${k}`);
  const slow = runs.flatMap(r => (r.queries ?? []).filter(q => q.ms > 5000).map(q => `${r.project} (${r.engine}) \`${q.ask}\` ${Math.round(q.ms / 100) / 10}s`));
  if (slow.length) { L.push('', '## Slow commands (over 5 s)', ''); for (const s of slow) L.push(`- ${s}`); }
  writeFileSync(join(dir, 'report.md'), L.join('\n') + '\n');
  console.log(`\nReport: ${join(dir, 'report.md')}`);
}

// ------------------------------------------------------------------ planted personal data

/**
 * A project with fake personal data and secrets planted in every kind of place: .env and settings files, SQL inserts,
 * database files, JSON and CSV fixtures, logs, docs, comments, literals and seed data. Both tools read it and are
 * asked about it with the network blocked; a planted value in .ctx/ or in an answer is a leak.
 */
async function privacy() {
  const repo = join(reposDir, 'privacy-planted');
  const eng = engines();
  mkdirSync(resultsDir, { recursive: true });
  const { plants, commits, author, writeDb } = writePlanted(repo);
  writeDb(requireSqlite().DatabaseSync);
  // .env files and logs stay on disk but out of git, as in most projects; the rest is committed.
  writeFileSync(join(repo, '.gitignore'), '.env\nlogs/\n');
  const git = (...a) => sh('git', ['-c', 'user.name=sandbox', '-c', 'user.email=sandbox@localhost', '-c', 'commit.gpgsign=false', ...a], { cwd: repo });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'planted');
  for (const c of commits) {
    writeFileSync(join(repo, c.file), readFileSync(join(repo, c.file), 'utf8').replace(c.from, c.to));
    sh('git', ['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', c.subject], { cwd: repo });
  }
  // A restore is the one download a user's own build makes too; it runs before the network is blocked.
  sh('dotnet', ['restore', join(repo, 'api'), '-v', 'q', '--nologo']);
  const dotnet = { ...offline(eng.dotnet.cmd, eng.dotnet.args), env: eng.dotnet.env };
  const texts = [], runs = [];
  const ask = async (e, engine, dir, args, isCode = false) => {
    const r = await runProcess(e.cmd, [...e.args, ...args], { cwd: join(repo, dir), timeout: 600, env: e.env });
    runs.push({ engine, ask: args.join(' ').slice(0, 120), exit: r.exit, network: r.exit === 137 && !r.timedOut, crash: crashOf(r.err + r.out) });
    let said = r.out + '\n' + r.err;
    for (const a of args.slice(1)) if (a.length >= 4) said = said.split(a).join(' ');
    texts.push([`${engine} ${args.join(' ').slice(0, 80)}`, said, isCode]);
    return r;
  };
  for (const [engine, e, dir] of [['js', eng.js, 'web'], ['dotnet', dotnet, 'api']]) {
    rmSync(join(repo, dir, '.ctx'), { recursive: true, force: true });
    await ask(e, engine, dir, ['index', '.', '--json']);
    const store = join(repo, dir, '.ctx', 'store.db');
    if (!existsSync(store)) continue;
    const db = new (requireSqlite().DatabaseSync)(store, { readOnly: true });
    const routes = db.prepare(`SELECT DISTINCT e.name FROM entities e JOIN edges g ON g.dst = e.id AND g.rel = 'serves_http' WHERE e.kind = 'http_route'`).all().map(r => r.name);
    const fns = db.prepare(`SELECT id FROM entities WHERE kind IN ('function', 'method')`).all().map(r => r.id);
    const types = db.prepare(`SELECT id FROM entities WHERE kind IN ('class', 'type', 'db_table') LIMIT 20`).all().map(r => r.id);
    db.close();
    for (const r of routes) { await ask(e, engine, dir, ['brief', r]); await ask(e, engine, dir, ['brief', r, '--json']); await ask(e, engine, dir, ['flow', r]); }
    for (const f of fns) { await ask(e, engine, dir, ['brief', f]); await ask(e, engine, dir, ['callers', f, '--up']); await ask(e, engine, dir, ['show', f]); await ask(e, engine, dir, ['code', f], true); }
    await ask(e, engine, dir, ['brief']);
    for (const t of types) await ask(e, engine, dir, ['show', t]);
    for (const w of ['patient', 'ssn', 'email', 'password', 'admin', ...plants.slice(0, 6).map(p => p.v.surname)]) await ask(e, engine, dir, ['find', w]);
    for (const q of ['SELECT * FROM entities', 'SELECT * FROM edges', 'SELECT * FROM gaps']) await ask(e, engine, dir, ['sql', q]);
    texts.push(...ctxTexts(join(repo, dir, '.ctx')).map(([f, t]) => [`${engine} ${f}`, t, false]));
  }
  const hits = leaks(plants, texts);
  const network = runs.filter(r => r.network), failed = runs.filter(r => r.crash || (r.exit !== 0 && r.exit !== 1 && !r.network));
  const result = { planted: plants.length, values: plants.length * Object.keys(plants[0].v).length, asks: runs.length, blocked: offline('x', []).blocked, hits, network, failed };
  writeFileSync(join(resultsDir, 'privacy.json'), JSON.stringify(result, null, 2));
  console.log(`privacy  ${plants.length} places, ${runs.length} commands, network ${result.blocked ? 'blocked' : 'NOT blocked on this system'}: ` +
    `${hits.length} planted values found, ${network.length} tried the network, ${failed.length} failed`);
  return result;
}

function ctxTexts(ctx) {
  const out = [];
  const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else out.push([`.ctx/${relative(ctx, p)}`, readFileSync(p).toString('latin1')]); } };
  if (existsSync(ctx)) walk(ctx);
  return out;
}

// ------------------------------------------------------------------ processes

function runProcess(cmd, args, { cwd, timeout, env = {} }) {
  return new Promise(res => {
    mkdirSync(join(home, 'tmp'), { recursive: true });
    const base = join(home, 'tmp', `${process.pid}-${Math.random().toString(36).slice(2)}`);
    const o = openSync(base + '.out', 'w'), e = openSync(base + '.err', 'w');
    const child = spawn(cmd, args, { cwd, env: { ...quietEnv, ...env }, stdio: ['ignore', o, e], detached: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeout * 1000);
    const done = code => {
      clearTimeout(timer); closeSync(o); closeSync(e);
      const read = f => { try { const s = readFileSync(f, 'utf8'); rmSync(f); return s.length > 4e6 ? s.slice(0, 2e6) + '\n…\n' + s.slice(-2e6) : s; } catch { return ''; } };
      res({ exit: code, timedOut, out: read(base + '.out'), err: read(base + '.err') });
    };
    child.on('error', err => { writeFileSync(base + '.err', String(err)); done(127); });
    child.on('exit', (code, signal) => done(code ?? (signal ? 128 : 1)));
  });
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, queue.length)) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

const rss = err => { const m = /(\d+)\s+maximum resident set size/.exec(err); return m ? Math.round(Number(m[1]) / 1048576) : null; };
const stripTime = err => err.replace(/\n\s+\d+\.\d+ real[\s\S]*$/, '');
const tail = (s, n) => s.trim().split('\n').slice(-n).join('\n');
const json = s => { try { return JSON.parse(s); } catch { return null; } };
const crashOf = s => { const m = CrashMarks.exec(s); return m ? s.slice(Math.max(0, m.index - 200), m.index + 400) : null; };

// ------------------------------------------------------------------

if (command === 'setup') setup();
else if (command === 'clone') await clone();
else if (command === 'run') await run();
else if (command === 'report') report();
else if (command === 'keys') await keys();
else if (command === 'privacy') { await privacy(); }
else { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 6).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(1); }
