import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { longPath } from './files.js';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { plural } from './facts.js';
import * as boundary from './boundary.js';
import * as doctor from './doctor.js';
import * as fresh from './fresh.js';
import * as place from './place.js';
import * as help from './help.js';
import * as harvest from './harvest.js';
import * as indexer from './indexer.js';
import * as setup from './init.js';
import * as status from './status.js';
import { partsOf } from './parts.js';
import * as linker from './linker.js';
import * as outside from './outside.js';
import * as query from './query.js';
import * as redact from './redact.js';
import * as mcp from './serve/mcp.js';
import * as briefing from './briefing.js';
import * as tools from './serve/tools.js';
import * as versions from './versions/db.js';
import * as history from './versions/history.js';

function version(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch { return '0.0.0'; }
}

const say = (s: string) => process.stdout.write(s + '\n');
// contexus sql ... | head: the reader closed the pipe, so there is no one left to write to.
process.stdout.on('error', e => { if ((e as NodeJS.ErrnoException).code === 'EPIPE') process.exit(0); throw e; });
const tell = (s: string) => process.stderr.write(s + '\n');

linker.useFolderReader(async (folder, log) => indexer.boundaryOf(folder, log, version()));

export async function main(argv: string[]): Promise<number> {
  try { return await run(argv); }
  catch (e) {
    // Whatever went wrong, a person gets a sentence and a status, never a stack of the tool's own files.
    if (process.env.CTX_TRACE === '1') throw e;
    const err = e as NodeJS.ErrnoException;
    if (e instanceof place.PlaceError) { tell(`contexus: ${err.message}`); return 1; }
    if (e instanceof fresh.LockError) { tell(`contexus: ${err.message}.`); return 1; }
    const at = typeof err.path === 'string' ? err.path : null;
    if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') { tell(`contexus: ${at ?? 'a file or folder'} cannot be ${/\.ctx([\\/]|$)/.test(at ?? '') || err.syscall === 'mkdir' ? 'written: the context folder (.ctx) is read-only or belongs to another user' : 'opened: no permission'}.`); return 1; }
    if (err.code === 'ENOTDIR' || err.code === 'EEXIST' || err.code === 'EISDIR') { tell(`contexus: ${at ?? 'a path'} is in the way: Contexus keeps its context in a folder named .ctx, and something else has that name or sits inside it. Move it away and run this again.`); return 1; }
    if (err.code === 'ENOSPC') { tell('contexus: the disk is full, so the context could not be written.'); return 1; }
    if (/^ERR_SQLITE/.test(err.code ?? '') || /no such table|database disk image is malformed|file is not a database/i.test(err.message ?? '')) {
      tell(`contexus: the store under .ctx is damaged or incomplete (${redact.text(err.message, process.cwd())}). Run \`contexus index --force\` to read the code again.`);
      return 2;
    }
    tell(`contexus: stopped by an error in the tool itself: ${err.name}: ${redact.text(err.message ?? '', process.cwd())}`);
    tell('     Run it again with CTX_TRACE=1 to see where, and report it with that output.');
    return 2;
  }
}

async function run(argv: string[]): Promise<number> {
  // Run as the .NET tool (contexus-dotnet): the help is the same, with the command a person types there.
  const as = process.env.CONTEXUS_COMMAND;
  const helpSay = (t: string) => say(as ? t.replace(/\bcontexus\b(?![-@./])/g, as) : t);
  const asked = help.run(argv, helpSay, tell);
  if (asked !== null) return asked;
  if (argv[0] === '-v' || argv[0] === '--version') { say(`contexus ${version()} (JavaScript and TypeScript)`); return 0; }
  const command = argv[0];
  const rest = argv.slice(1);
  if (['find', 'show', 'callers', 'flow', 'brief', 'code', 'sql'].includes(command)) return ask(command, rest);
  if (command === 'init') return init(rest);
  if (command === 'link') return link(rest);
  if (command === 'mcp') return mcp.serve(resolve(option(rest, '--in') ?? '.'), version());
  if (command === 'retrieve') return retrieve(rest);
  if (command === 'snapshot') return snapshot(rest);
  if (command === 'doctor') {
    const source = option(rest, '--source');
    if (source !== null && !existsSync(join(resolve(source), 'js', 'package.json'))) { tell('contexus doctor --source <a checkout of Contexus: the folder that holds js/ and src/>'); return 1; }
    const report = doctor.run(resolve(option(rest, '--in') ?? '.'), source === null ? null : resolve(source));
    say(rest.includes('--json') ? JSON.stringify(report, null, 2) : doctor.text(report));
    return report.ok ? 0 : 1;
  }
  if (command === 'revisions') return revisions(rest);
  if (command === 'sources') return (await import('./knowledge/cli.js')).run(rest, say, tell);
  if (command === 'status') {
    const unknown = rest.find((r, i) => r.startsWith('-') ? !['--in', '--json'].includes(r) : rest[i - 1] !== '--in');
    if (unknown) { tell(`contexus: status does not take ${unknown}. ${help.hint('status')}`); return 1; }
    const st = status.read(resolve(option(rest, '--in') ?? '.'));
    say(rest.includes('--json') ? JSON.stringify(st, null, 2) : status.text(st, process.env.CONTEXUS_COMMAND ?? 'contexus'));
    return 0;
  }
  if (command === 'compare') return compare(rest);
  if (command === 'diff' && !rest.includes('--help') && !rest.includes('-h')) return diff(rest);
  if (command !== 'index') { tell(`contexus: unknown command ${command}\n\n${help.Main}`); return 1; }
  return index(rest);
}

function option(args: string[], name: string): string | null {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : null;
}

const RevisionsHelp = `contexus revisions [--in <folder>]                 the states of the code whose facts are kept
contexus revisions read <commit>...               read a commit (its files alone) and keep it
contexus revisions pin <revision or commit> [note]   never prune it
contexus revisions unpin <revision or commit>
contexus revisions keep revisions=<n|none> megabytes=<n|none> days=<n|none>   what prune keeps
contexus revisions prune [<revision>...]          what would be dropped: the named ones, or what the settings say
contexus revisions prune --apply [<revision>...]  drop them. Pinned revisions and the one in use are never dropped.`;

/** `contexus revisions ...`: what is kept in .ctx/versions.db, and keeping, pinning and pruning it. Nothing is ever pruned unless asked for here. */
function revisions(args: string[]): number {
  const at = args.indexOf('--in');
  const root = longPath(at >= 0 && at + 1 < args.length ? args[at + 1] : '.');
  const rest = args.filter((a, i) => a !== '--in' && (at < 0 || i !== at + 1));
  const [sub, ...more] = rest;
  if (sub === undefined || sub === 'list') { const r = tools.call('revisions', { repo: root }, root); (r.failed ? tell : say)(r.text); return r.failed ? 1 : 0; }
  if (sub === 'help' || sub === '--help' || sub === '-h') { say(RevisionsHelp); return 0; }
  let db;
  try { db = versions.open(root); } catch (e) { tell(`contexus: ${(e as Error).message}`); return 1; }
  try {
    const named = (x: string): string | null => {
      const all = versions.revisions(db);
      const byId = all.filter(r => r.id.startsWith(x));
      if (byId.length === 1) return byId[0].id;
      const commit = history.commitOf(root, x);
      const of = commit ? all.filter(r => r.states.some(s => s.commit === commit)) : [];
      if (of.length === 1) return of[0].id;
      tell(of.length > 1 || byId.length > 1 ? `contexus: "${x}" fits ${Math.max(of.length, byId.length)} kept revisions: name one by its id (contexus revisions)` : `contexus: no kept revision is named "${x}"`);
      return null;
    };
    if (sub === 'read') {
      if (more.length === 0) { tell(RevisionsHelp); return 1; }
      for (const ref of more) {
        const commit = history.commitOf(root, ref);
        if (commit === null) { tell(`contexus: git knows no commit named "${ref}" here`); return 1; }
        const got = history.ofCommit(root, db, commit);
        say(`${commit.slice(0, 10)}: revision ${got.rev}, ${got.harvested ? `read in ${got.seconds.toFixed(1)} s` : 'kept already'}`);
      }
      return 0;
    }
    if (sub === 'pin' || sub === 'unpin') {
      if (more.length === 0) { tell(RevisionsHelp); return 1; }
      const id = named(more[0]);
      if (id === null) return 1;
      versions.pin(db, id, sub === 'pin', sub === 'pin' && more.length > 1 ? more.slice(1).join(' ') : null);
      say(`${id} is ${sub === 'pin' ? 'pinned: it is never pruned' : 'no longer pinned'}`);
      return 0;
    }
    if (sub === 'keep') {
      for (const m of more) {
        const r = /^(revisions|megabytes|days)=(\d+|none)$/.exec(m);
        if (!r) { tell(`contexus: ${m} is not revisions=<n|none>, megabytes=<n|none> or days=<n|none>`); return 1; }
        versions.set(db, `keep_${r[1]}` as keyof versions.Settings, r[2] === 'none' ? null : Number(r[2]));
      }
      const s = versions.settings(db);
      say(`prune keeps: ${s.keep_revisions ?? 'any number of'} revisions, ${s.keep_megabytes ?? 'any number of'} MB, used within ${s.keep_days ?? 'any number of'} days; pinned revisions and the one in use always.`);
      return 0;
    }
    if (sub === 'prune') {
      const apply = more.includes('--apply');
      const ids: string[] = [];
      for (const x of more.filter(m => m !== '--apply' && m !== '--dry-run')) { const id = named(x); if (id === null) return 1; ids.push(id); }
      const inUse = history.keepCurrent(root)?.rev;
      const r = versions.prune(db, versions.pathOf(root), inUse ? [inUse] : [], apply, ids.length > 0 ? ids : null);
      if (r.removed.length === 0) { say(`Nothing to prune: ${r.kept} revisions kept, ${(r.bytes_before / 1_048_576).toFixed(1)} MB.`); return 0; }
      for (const x of r.removed) say(`${apply ? 'dropped' : 'would drop'} ${x.id}  ${x.states.slice(0, 2).map(s => s.commit.slice(0, 10) + (s.dirty ? ' + edits' : '')).join(', ')}  last used ${x.used_at.slice(0, 10)}`);
      say(apply ? `${r.removed.length} revisions dropped, ${r.kept} kept: ${(r.bytes_before / 1_048_576).toFixed(1)} MB -> ${(r.bytes_after / 1_048_576).toFixed(1)} MB.`
        : `${r.removed.length} revisions would be dropped, ${r.kept} kept. Nothing was removed: add --apply to drop them.`);
      return 0;
    }
    tell(`contexus: revisions has no "${sub}"\n\n${RevisionsHelp}`);
    return 1;
  } catch (e) { tell(`contexus: ${(e as Error).message}`); return 1; }
  finally { db.close(); }
}

/** `contexus compare <from> [<to>] [key=value ...]`: the compare tool from a terminal. */
function compare(args: string[]): number {
  const refs = args.filter(a => !a.includes('='));
  if (refs.length === 0 || refs.length > 2) { tell('contexus compare <from> [<to, default: the working folder>] [scope=<folder or name>] [groups=<a,b>] [rels=<relation,relation>] [all=true] [budget=<tokens>] [repo=<folder>]'); return 1; }
  const a: Record<string, unknown> = { from: refs[0], ...(refs[1] ? { to: refs[1] } : {}) };
  for (const r of args.filter(x => x.includes('='))) a[r.slice(0, r.indexOf('='))] = r.slice(r.indexOf('=') + 1);
  const r = tools.call('compare', a, resolve('.'));
  // Asked for JSON, a reply that could not be made is JSON on the output too; the exit code is as it always was.
  (r.failed && !r.structured ? tell : say)(r.text);
  return r.failed ? 1 : 0;
}

/**
 * `contexus diff <from> [<to>] [--about <folder or name>] [--all] [--json] [--in <folder>]`: what differs between two
 * states of the code, for a person. The same reply as `compare`, with the options written as a command line's.
 */
function diff(args: string[]): number {
  const a: Record<string, unknown> = {};
  const rest = [...args];
  const option = (name: string) => { const at = rest.indexOf(name); if (at < 0) return null; const v = rest[at + 1]; rest.splice(at, v === undefined ? 1 : 2); return v ?? ''; };
  const folder = option('--in'), about = option('--about'), budget = option('--budget');
  if (take(rest, '--all')) a.all = 'true';
  if (take(rest, '--json')) a.format = 'json';
  if (about) a.scope = about;
  if (budget) a.budget = budget;
  const bad = rest.find(x => x.startsWith('--'));
  if (bad || rest.length === 0 || rest.length > 2) { tell(`contexus: ${bad ? `unknown option ${bad}. ` : ''}contexus diff <from> [<to, default: the working folder>] [--about <folder or name>] [--all] [--json] [--in <folder>]`); return 1; }
  a.from = rest[0];
  if (rest[1]) a.to = rest[1];
  const r = tools.call('compare', a, resolve(folder ?? '.'));
  // Asked for JSON, a reply that could not be made is JSON on the output too; the exit code is as it always was.
  (r.failed && !r.structured ? tell : say)(r.text);
  return r.failed ? 1 : 0;
}

/** `contexus snapshot <folder> --out <store> [--commit <sha>]`: the facts of a folder as one store file, by every reader that has code there; nothing written into the folder. Used to read a repository's history. */
async function snapshot(args: string[]): Promise<number> {
  const out = option(args, '--out');
  const folder = args[0];
  if (!folder || folder.startsWith('-') || !out) { tell('contexus snapshot <folder> --out <store file> [--commit <sha>]'); return 1; }
  const parts = resolve(out) + '.parts';
  try {
    const got = await indexer.snapshot(resolve(folder), resolve(out), parts, version(), option(args, '--commit') ?? '', () => {});
    if (got === null || got.engines.length === 0) { tell(`contexus: no code to read in ${resolve(folder)}${got ? `: ${got.not_read.map(n => n.why).join('; ')}` : ''}`); return 1; }
  } catch (e) {
    if (e instanceof harvest.HarvestError) { tell(`contexus: ${e.message}`); return 1; }
    throw e;
  } finally { rmSync(parts, { recursive: true, force: true }); }
  return 0;
}

/**
 * `contexus retrieve <tool> key=value ...`: the tools of the MCP server from a terminal. A value with commas is a
 * list for list arguments. A first word that is not key=value is what the tool is about (the task, for context).
 */
function retrieve(args: string[]): number {
  const [name, ...rest] = args;
  const all = () => `contexus retrieve <tool> key=value ...   (contexus retrieve <tool> --help for one tool)\n\n${tools.Tools.map(t => `  ${tools.usage(t)}\n    ${t.description.split('. ')[0]}.`).join('\n')}\n\nEvery tool also takes repo=<folder>; asked from a folder inside a repository, the store at its top answers.`;
  if (!name || name === '--help' || name === 'help') { say(all()); return name ? 0 : 1; }
  const tool = tools.find(name);
  if (tool && rest.some(r => r === '--help' || r === '-h' || r === 'help')) {
    say(`${tools.usage(tool)}\n\n${tool.description}\n\n${Object.entries(tool.properties).map(([k, v]) => `  ${k}${tool.required.includes(k) ? ' (required)' : ''}: ${(v as { description?: string; enum?: string[] }).description ?? ((v as { enum?: string[] }).enum ?? []).join(' or ')}`).join('\n')}`);
    return 0;
  }
  const a: Record<string, unknown> = {};
  const bare: string[] = [];
  for (const r of rest) {
    const eq = r.indexOf('=');
    if (eq <= 0 || /\s/.test(r.slice(0, eq))) bare.push(r); else a[r.slice(0, eq).replace(/^--/, '')] = r.slice(eq + 1);
  }
  if (bare.length > 0 && tool) {
    const first = tool.name === 'context' ? 'task' : tool.name === 'compare' ? 'from' : tool.required[0];
    if (!first || a[first] !== undefined || (bare.length > 1 && tool.name !== 'compare' && tool.name !== 'context') || (tool.name === 'compare' && bare.length > 2)) { tell(`contexus: ${bare[a[first ?? ''] !== undefined || !first ? 0 : 1]} is not key=value.\n  ${tools.usage(tool)}`); return 1; }
    if (tool.name === 'context') a[first] = bare.join(' ');
    else { a[first] = bare[0]; if (bare[1] !== undefined) { if (a.to !== undefined) { tell(`contexus: ${bare[1]} is not key=value.\n  ${tools.usage(tool)}`); return 1; } a.to = bare[1]; } }
  }
  const r = tools.call(name, a, resolve('.'));
  // Asked for JSON, a reply that could not be made is JSON on the output too; the exit code is as it always was.
  (r.failed && !r.structured ? tell : say)(r.text);
  return r.failed ? 1 : 0;
}

/**
 * A question, answered from the code as it is now: when files changed since the last read and that read was quick,
 * the code is read again first; otherwise the answer says what changed and which of it is in the answer.
 */
async function ask(command: string, args: string[]): Promise<number> {
  const at = args.indexOf('--in');
  const folder = resolve(at >= 0 && at + 1 < args.length ? args[at + 1] : '.');
  const stale = await freshen(folder, false);
  // brief is a rendering of the retrieval tools, which say themselves what changed since the read.
  if (command === 'brief') return briefing.run(args, say, tell);
  return query.run(command, args, say, tell, stale);
}

/**
 * Before an answer: when files changed since the last read and that read was quick, the code is read again first.
 * A longer read goes on in the background. What is still out of date is handed back, for the note on the answer.
 */
async function freshen(folder: string, quiet: boolean): Promise<fresh.Stale | null> {
  let stale: fresh.Stale | null = null;
  try { stale = fresh.check(folder, version()); } catch { /* a failed check never stops an answer */ }
  // A read with the build ran what the repository's project files define, because the person asked for it. It is
  // never run again by a question, and a read without it would put less exact facts in its place: the note says what to run.
  const built = stale !== null && stale.noBuild === false;
  if (stale !== null && !built && stale.readSeconds <= fresh.AutoSeconds) {
    const release = lockOrNone(folder);
    if (release !== null) {
      try {
        const what = stale.version !== null ? `the last read was made by Contexus ${stale.version}` : `${plural(stale.changed.length, 'file')} changed since the last read`;
        if (!quiet) tell(`contexus: ${what}; reading the code again first.`);
        if (await indexer.run(folder, version(), () => {}, { only: stale.engines }) !== null) stale = null;
      } catch { /* answered from the last read, with the note */ } finally {
        release();
      }
    }
  }
  // A longer read is not waited for: it goes on in the background, and this answer comes from the last read.
  if (stale !== null && !built) stale.reading = fresh.readInBackground(folder) ?? undefined;
  return stale;
}

/** The read lock for a read nobody asked for: when it cannot be had for any reason, the answer comes from the last read. */
function lockOrNone(folder: string): (() => void) | null {
  try { return fresh.lock(folder); } catch { return null; }
}

function take(args: string[], flag: string): boolean {
  const at = args.indexOf(flag);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

async function background(folder: string): Promise<number> {
  const root = longPath(folder);
  const release = lockOrNone(root);
  if (release === null) return 0;
  try {
    let only: string[] | undefined;
    try {
      const stale = fresh.check(root);
      // A read with the build is never put aside for one without it, and the build is never run unasked: whoever
      // started this (a question, a tool) is held to that here, the one place a read in the background is made.
      if (stale?.noBuild === false) return 0;
      only = stale?.engines;
    } catch { /* read everything */ }
    await indexer.run(root, version(), () => {}, { only });
  } catch { /* the next question says the context is out of date */ } finally { release(); }
  return 0;
}

/** `contexus init`: read the repository, make the list of other services, and say (or, asked with --agent, write) how a coding agent starts the server. */
async function init(args: string[]): Promise<number> {
  const agents: setup.Agent[] = [];
  for (let at = args.indexOf('--agent'); at >= 0; at = args.indexOf('--agent')) {
    const name = args[at + 1];
    if (!setup.Agents.includes(name as setup.Agent)) { tell(`contexus: --agent takes ${setup.Agents.join(' or ')}${name ? `, not ${name}` : ''}. For another agent, run \`contexus init\` and paste the entry it prints. ${help.hint('init')}`); return 1; }
    if (!agents.includes(name as setup.Agent)) agents.push(name as setup.Agent);
    args.splice(at, 2);
  }
  const global = take(args, '--global');
  const unknown = args.find(a => a.startsWith('-'));
  if (unknown) { tell(`contexus: unknown option ${unknown}. ${help.hint('init')}`); return 1; }
  if (global && agents.length === 0) { tell(`contexus: --global goes with --agent. ${help.hint('init')}`); return 1; }
  const folder = args[0] ?? '.';
  const code = await index([folder]);
  if (code !== 0) return code;
  const root = longPath(folder);
  const made = linker.ensureList(root);
  const here = fileURLToPath(import.meta.url);
  const how = setup.started(process.env.CONTEXUS_COMMAND ?? 'contexus', version(), here);
  const command = how.typed;
  const e = setup.entry(process.env.CONTEXUS_COMMAND ?? 'contexus', version(), here);
  say('');
  say(`Other services: .ctx/services.txt ${made ? 'was made, empty' : 'is kept as it is'}. List the git addresses or folders of the services this one calls or is called by, one per line, then run \`${command} link\`.`);
  say('For git:        the Markdown in .ctx/ and .ctx/services.txt are yours to commit; the databases are ignored by .ctx/.gitignore and are written again from the code.');
  if (agents.length === 0) {
    say(`Coding agents:  nothing outside .ctx/ was written. \`${command} init --agent claude-code\` or \`--agent codex\` adds the server to that agent's file for this project. For any other agent that takes MCP servers, this is the entry:`);
    say(setup.generic(e));
  } else for (const a of agents) say(`Coding agents:  ${setup.register(root, a, e, global).say}`);
  if (!how.installed) say(`Not installed:  this ran through ${how.command}, so there is no \`contexus\` command on this machine afterwards; the entry above starts the server the same way, at this version.`);
  say(`Next:           \`${command} status\` says what the context is of and whether the code changed since; \`${command} brief\` gives the overview; \`${command} help\` lists the questions.`);
  return 0;
}

async function index(args: string[]): Promise<number> {
  const json = take(args, '--json');
  const force = take(args, '--force');
  // Nothing the repository defines runs unless asked: project files and sources are read as text. --build loads the
  // .NET projects through MSBuild, as IDEs do, which runs the build steps and source generators they name, and a restore.
  const build = take(args, '--build'), noBuild = take(args, '--no-build'), noRestore = take(args, '--no-restore');
  // Started by a question (fresh.readInBackground): reads quietly, and only if no other read is going on.
  if (take(args, '--background')) return background(args.find(a => !a.startsWith('-')) ?? '.');
  if (build && noBuild) { tell(`contexus: --build and --no-build are opposites: give one. ${help.hint('index')}`); return 1; }
  let typePages = false;
  const pagesAt = args.indexOf('--pages');
  if (pagesAt >= 0) {
    if (args[pagesAt + 1] !== 'full' && args[pagesAt + 1] !== 'summary') { tell('contexus: --pages takes full or summary'); return 1; }
    typePages = args[pagesAt + 1] === 'full';
    args.splice(pagesAt, 2);
  }
  const unknown = args.find(a => a.startsWith('-'));
  if (unknown) { tell(`contexus: unknown option ${unknown}. ${help.hint('index')}`); return 1; }
  const root = longPath(args[0] ?? '.');
  if (!existsSync(root) || !statSync(root).isDirectory()) { tell(`contexus: ${root} is not a folder`); return 1; }
  // One reading at a time in a folder: a read a question started is waited for, and a question asked during this one
  // answers from the last read. Two readers at once write the same files, which Windows refuses.
  const release = await fresh.lockWaiting(root, () => tell('contexus: the code here is being read by another command; waiting for it to finish.'));
  try { return await read(root, { json, force, build, noRestore, typePages }); } finally { release(); }
}

async function read(root: string, o: { json: boolean; force: boolean; build: boolean; noRestore: boolean; typePages: boolean }): Promise<number> {
  const { json, force, build, noRestore, typePages } = o;
  // Nothing changed since the last read: reading again would give the same context. Only the readers whose files changed read again.
  let only: string[] | undefined;
  let again: string | null = null;
  // --build on a store read without it is a different read, never "nothing changed"; on a store read with it, it is the same one.
  const builtLast = () => { try { return harvest.metaOf(join(root, '.ctx', 'store.db')).reading === 'build'; } catch { return false; } };
  if (!force && !typePages && existsSync(join(root, '.ctx', 'store.db')) && (!build || builtLast())) {
    // A store in an earlier version's layout is read again whole; said, with the two versions.
    try {
      const k = harvest.metaOf(join(root, '.ctx', 'store.db'));
      if (k.schema_version !== harvest.MergedSchema) again = `Reading again: the context here was written by an earlier version of Contexus (${k.pipeline_version || 'version not recorded'}, store layout ${k.schema_version ?? 'unknown'}), and this is ${version()}.`;
    } catch { /* not a store that can be opened: read again */ }
    try {
      const stale = fresh.check(root);
      const kept = harvest.metaOf(join(root, '.ctx', 'store.db'));
      // The other readers are asked which build they are: a part written by another build is read again.
      const builds = (kept.engine ?? '').split('+').filter(e => kept.schema_version === harvest.MergedSchema && e.length > 0);
      const otherBuild = builds.filter(e => !kept.pipeline_version.split(', ').includes(harvest.pipelineNow([e])));
      // Code the last read left unread because its reader was not on this machine is tried again once that reader is
      // here; while it is not, reading again would give the same store, and the same is said without reading.
      let unread: { engine: string; why: string }[] = [];
      try { unread = JSON.parse(kept.not_read ?? '[]') as { engine: string; why: string }[]; } catch { /* none recorded */ }
      const here = (e: string) => !harvest.pipelineNow([e]).endsWith('@not installed');
      const more = unread.some(n => here(n.engine)) || (kept.not_read === undefined && !builds.includes('dotnet') && harvest.hasDotnet(root));
      if (stale === null && otherBuild.length === 0 && !more) {
        if (json) say(JSON.stringify({ up_to_date: true, wrote: null, ...(unread.length > 0 ? { not_read: unread } : {}) }));
        else {
          // Never "up to date" with code left unread.
          say(unread.length === 0 ? 'Nothing changed since the last read: the context is up to date. To read everything again anyway: contexus index --force'
            : 'Nothing changed since the last read, and the code it left unread still cannot be read here: nothing was read again. To read everything again anyway: contexus index --force');
          for (const n of unread) say(`Not read: ${n.engine === 'dotnet' ? 'the C# and Visual Basic code here' : `the ${n.engine} code here`}, because ${n.why}. What is in .ctx/ is the rest of the repository only.`);
        }
        return 0;
      }
      if (kept.schema_version === harvest.MergedSchema && !more) only = [...new Set([...(stale?.engines ?? []), ...otherBuild])];
      // After an upgrade: said, so that a read nobody asked for is not a surprise. The check above names the earlier
      // version itself when the JS/TS part was written by another build, so that is an upgrade too.
      const now = harvest.pipelineNow((kept.engine ?? '').split('+').filter(e => e.length > 0));
      if ((stale === null || stale.version !== null) && kept.pipeline_version && kept.pipeline_version !== now) again = `Reading again: the context here was written by ${kept.pipeline_version}, and this is ${now}.`;
    } catch { /* read again */ }
  }
  const log = json ? tell : say;
  const started = Date.now();
  if (again !== null) log(again);
  log(`Reading ${root}`);
  let result: indexer.IndexResult | null;
  try {
    result = await indexer.run(root, version(), log, { build, noRestore, only, typePages });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (e instanceof harvest.HarvestError) { tell(`contexus: ${err.message}`); return 2; }
    if (e instanceof fresh.LockError || e instanceof place.PlaceError || err.code !== undefined && !/^ERR_/.test(err.code)) throw e;   // said by main, with the path it is about
    if (process.env.CTX_TRACE === '1') throw e;
    tell(`contexus: stopped by an error in the tool itself: ${err.name}: ${redact.text(err.message, root)}`);
    tell('     Run it again with CTX_TRACE=1 to see where, and report it with that output.');
    return 2;
  }
  if (result === null) { tell('contexus: no code that Contexus reads (C#, Visual Basic, JavaScript, TypeScript) was found under this folder, so there is nothing to read'); return 1; }
  const h = result.harvest;
  if (h.engines.length === 0) { tell(`contexus: the code under this folder was not read: ${h.not_read.map(n => n.why).join('; ')}`); return 1; }
  const f = result.facts;
  const open = outside.open(root);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  // A reader that did not run this time (its files had not changed) is told from what it wrote last time.
  const parts = partsOf(h.meta);
  const dn = h.dotnet ?? (parts.dotnet?.summary as harvest.DotnetStats | null | undefined) ?? null;
  const js = h.js ?? (parts.js?.summary as harvest.JsStats | null | undefined) ?? null;
  const masked = (dn?.masked ?? 0) + (js?.masked ?? 0);
  const withoutBuild = dn !== null && parts.dotnet?.reading !== 'build';
  if (json) {
    const projects = dn && js ? { dotnet: { read: dn.projects_read, fully: dn.projects_full, not_read: dn.projects_not_read }, js: js.projects }
      : dn ? { read: dn.projects_read, fully: dn.projects_full, not_read: dn.projects_not_read } : js!.projects;
    say(JSON.stringify({
      engines: h.engines, projects, workspaces: js ? js.workspaces.map(w => ({ file: w.file, tools: w.tools, package_manager: w.packageManager, members: w.members.length })) : undefined,
      facts: { entities: f.entities.size, edges: f.edges.size, gaps: f.gaps.size, files: f.files.size }, files_left_out: js ? js.skipped : undefined,
      wrote: '.ctx', seconds, masked, connections_inside: result.connections.inside, calls_nothing_here_answers: result.connections.outside,
      not_read: h.not_read.length > 0 ? h.not_read : undefined,
      open: outside.toJson(open), how_to_answer: open.length > 0 ? outside.HowToAnswer : undefined,
      listed_services_not_matched: open.length > 0 && outside.unmatched(root) ? outside.RunLinkFirst : undefined,
      problems: dn && dn.projects_read > dn.projects_full && dn.problems.length > 0 ? dn.problems.slice(0, 10) : undefined,
    }, null, 2));
    return 0;
  }
  const both = dn !== null && js !== null;
  // Kept from an earlier read, when the reader is not here now: said as that, not as read.
  const earlier = h.not_read.some(n => n.engine === 'dotnet') ? 'kept from an earlier read: ' : '';
  if (dn) say(`${both ? '.NET:     ' : 'Projects: '}${earlier}${dn.projects_read} ${both ? `project${dn.projects_read === 1 ? '' : 's'} ` : ''}read (${dn.projects_full} fully, ${dn.projects_read - dn.projects_full} without the build), ${dn.projects_not_read} not read`);
  if (js) {
    const ws = js.workspaces.map(w => `${w.tools.join(', ')}${w.packageManager ? ` with ${w.packageManager}` : ''}`);
    say(`${both ? 'JS/TS:    ' : 'Projects: '}${js.projects} package${js.projects === 1 ? '' : 's'}${ws.length > 0 ? ` (workspace: ${ws.join('; ')})` : ''}`);
  }
  say(`Facts:    ${f.entities.size} entities, ${f.edges.size} edges, ${f.gaps.size} gaps, from ${f.files.size} files${js && js.skipped > 0 ? ` (${js.skipped} left out, each with its reason in .ctx/gaps.md)` : ''}`);
  say(`Wrote:    ${result.outDir} (${result.pages} Markdown pages and store.db) in ${seconds.toFixed(1)}s`);
  if (masked > 0) say(`Masked:   ${masked} values that looked like secrets or personal data were left out (listed in .ctx/gaps.md)`);
  for (const n of h.not_read) say(`Not read: ${n.engine === 'dotnet' ? 'the C# and Visual Basic code here' : `the ${n.engine} code here`}, because ${n.why}. What is in .ctx/ is the rest of the repository only.`);
  if (result.connections.inside > 0) say(`Inside:   ${result.connections.inside} connections between the ${dn ? 'projects' : 'packages'} of this repository (see .ctx/connections.md)`);
  if (result.connections.outside > 0) {
    say(`\nOutside:  ${result.connections.outside} calls that nothing in this repository answers (see .ctx/connections.md)`);
    if (open.length === 0) say('  Each is answered by a service listed in .ctx/services.txt or marked as outside the system (contexus link refreshes the match).');
    else {
      say(`  Still open, ${plural(open.length, 'place')}:`);
      outside.print(say, open);
      say('  ' + (outside.unmatched(root) ? outside.RunLinkFirst : outside.HowToAnswer));
      if (!outside.unmatched(root)) say('  At a terminal, contexus link with nothing after it asks about each one.');
    }
  }
  if (dn && withoutBuild)
    say('\nRead without the build: project files and sources were read as text, and nothing the repository defines was run.\n' +
        'For a repository you trust, `contexus index --build` loads the projects through MSBuild, as IDEs do: more exact, and it runs the build steps they define.');
  // Read before any restore: no package of these projects was there, so calls into them (a mediator, an ORM) are
  // unresolved and what a route does may be missing. Said here, not only in the gaps, because the cure is one command.
  const bare = [...f.gaps.values()].filter(g => /none of its \d+ packages could be resolved/.test(String(g.attrs.detail ?? ''))).length;
  if (dn && bare > 0)
    say(`\nPackages: for ${plural(bare, 'project')} none of the packages could be found on this machine (not restored yet, or restored elsewhere), so calls into them are unresolved and what a route does may be missing.\n` +
        `Run \`dotnet restore\` in the repository: the next question, or \`${process.env.CONTEXUS_COMMAND ?? 'contexus'} index\`, then reads the code again with them.`);
  if (dn && withoutBuild) { /* said above */ }
  else if (dn && dn.projects_read > dn.projects_full)
    say('\nSome projects could not be loaded by the build on this machine and were read from their project file and source files instead (see .ctx/gaps.md).');
  // A project that loaded fully can still produce build warnings (an outdated package, say): not our news to report.
  if (dn && dn.problems.length > 0 && dn.projects_read > dn.projects_full) {
    say('\nProblems reported while loading:');
    for (const p of dn.problems.slice(0, 10)) say(`  - ${p.length > 300 ? p.slice(0, 300) + '…' : p}`);
  }
  return 0;
}

async function link(args: string[]): Promise<number> {
  let folder = '.';
  const at = args.indexOf('--in');
  if (at >= 0) {
    if (at + 1 >= args.length) { tell('contexus: --in needs a folder'); return 1; }
    folder = args[at + 1];
    args.splice(at, 2);
  }
  const listOpen = take(args, '--open'), asJson = take(args, '--json'), noAsk = take(args, '--no-ask'), external = take(args, '--external');
  const bad = args.find(a => a.startsWith('-'));
  if (bad) { tell(`contexus: unknown option ${bad}. ${help.hint('link')}`); return 1; }
  folder = resolve(folder);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) { tell(`contexus: ${folder} is not a folder`); return 1; }
  try {
    if (external) {
      if (args.length === 0) { tell('contexus: --external takes the places that are outside the system: hosts, gRPC or WCF services, messages or queues'); return 1; }
      const marked = linker.markExternal(folder, args);
      if (!asJson) say(marked.length === 0 ? 'Already marked as outside the system.' : `Marked as outside the system (kept in .ctx/services.txt): ${marked.join(', ')}`);
      return openReport(folder, asJson);
    }
    const own = join(folder, '.ctx', boundary.Name);
    if (!existsSync(own)) { tell(`contexus: ${own} is not there: run \`contexus index\` in this repository first`); return 1; }
    if (listOpen) return openReport(folder, asJson);
    if (args.length === 0 && !noAsk && !asJson && process.stdin.isTTY && process.stdout.isTTY) {
      const questions = outside.open(folder);
      if (questions.length > 0) args.push(...(await askWhere(folder, questions)));
    }
    if (args.length === 0 && linker.listed(folder) === 0) {
      if (!asJson) say('No other services are listed in .ctx/services.txt yet.');
      openReport(folder, asJson);
      return outside.open(folder).length === 0 ? 0 : 1;
    }
    // Only what can be read is kept in the list: a folder that is here, or a git address over https or ssh.
    const wrong = args.filter(a => linker.gitAddress(a) === null && !(existsSync(resolve(folder, a)) && statSync(resolve(folder, a)).isDirectory()));
    if (wrong.length > 0) {
      tell(`contexus: ${wrong.map(w => JSON.stringify(w)).join(', ')} ${wrong.length === 1 ? 'is' : 'are'} neither a folder on this machine nor an https or ssh git address. Nothing was added to .ctx/services.txt.`);
      return 1;
    }
    const log = asJson ? tell : say;
    log(`Linking ${folder}`);
    const r = await linker.run(folder, args, log);
    const still = outside.open(folder);
    if (asJson) {
      say(JSON.stringify({
        services: { listed: r.listed, read: r.read, not_read: r.problems },
        connections: { out_of_this_repository: r.outgoing, into_it: r.incoming, calls_with_no_match: r.unmatched, of_them_outside_the_system: r.external },
        wrote: relative(folder, r.page).replace(/\\/g, '/'), open: outside.toJson(still), how_to_answer: still.length > 0 ? outside.HowToAnswer : undefined,
      }, null, 2));
      return r.read === 0 ? 1 : 0;
    }
    say(`Services: ${r.listed} listed, ${r.read} read`);
    say(`Found:    ${r.outgoing} connections out of this repository, ${r.incoming} into it, ${plural(r.unmatched, 'call')} with no match${r.external > 0 ? ` (${r.external} to places marked as outside the system)` : ''}`);
    say(`Wrote:    ${r.page}`);
    if (still.length > 0) {
      say(`\nOpen:     ${plural(still.length, 'place')} this repository calls that nothing here or in the listed services answers:`);
      outside.print(say, still);
      say('  ' + outside.HowToAnswer);
    }
    return r.read === 0 ? 1 : 0;
  } catch (e) {
    if (e instanceof linker.LinkError) { tell(`contexus: ${e.message}`); return 1; }
    const err = e as NodeJS.ErrnoException;
    if (err.code) { tell(`contexus: ${err.message}`); return 1; }
    throw e;
  }
}

function openReport(folder: string, asJson: boolean): number {
  const open = outside.open(folder);
  if (asJson) {
    say(JSON.stringify({ open: outside.toJson(open), how_to_answer: open.length > 0 ? outside.HowToAnswer : undefined,
      listed_services_not_matched: open.length > 0 && outside.unmatched(folder) ? outside.RunLinkFirst : undefined }, null, 2));
    return 0;
  }
  if (open.length === 0) { say('Nothing open: every call this repository makes is answered here, by a listed service, or is marked as outside the system.'); return 0; }
  say(`Open: ${plural(open.length, 'place')} this repository calls that nothing here or in the listed services answers:`);
  outside.print(say, open);
  say('  ' + (outside.unmatched(folder) ? outside.RunLinkFirst : outside.HowToAnswer));
  return 0;
}

async function askWhere(root: string, questions: outside.OpenTarget[]): Promise<string[]> {
  say(`${plural(questions.length, 'place')} this repository calls ${questions.length === 1 ? 'is' : 'are'} answered by nothing in it. Where is the service behind each one?`);
  say('Type its git address (https or ssh) or its folder on this machine (from this repository\'s folder), a number to take a');
  say('suggestion, e if it is outside the system (a payment provider, say), Enter to skip it for now, or q to stop asking.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const given: string[] = [];
  const outsideList: string[] = [];
  const answered: boundary.Door[] = [];
  try {
    for (const q of questions) {
      const left = q.calls.filter(c => !answered.some(s => s.kind === c.kind && linker.score(c, s) >= 0));
      if (left.length === 0) { say(`\n${q.label.replace(/`/g, '')}: answered by a service named above.`); continue; }
      say('');
      say(`${q.label.replace(/`/g, '')}: ${plural(left.length, 'call')}, such as ${outside.what(left[0])} from ${left[0].member} (${left[0].file}:${left[0].line})`);
      q.suggestions.forEach((s, i) => say(`  ${i + 1}) ${s.where}: ${s.why}`));
      while (true) {
        let answer = (await rl.question('> ')).trim();
        if (answer.toLowerCase() === 'q') return finish();
        if (answer.length === 0) break;
        if (answer.toLowerCase() === 'e' || answer.toLowerCase() === 'external') { outsideList.push(q.target); break; }
        const n = Number(answer);
        if (Number.isInteger(n) && n >= 1 && n <= q.suggestions.length) answer = q.suggestions[n - 1].where;
        else if (!existsSync(resolve(root, answer)) && linker.gitAddress(answer) === null) { say('  That is neither a folder here nor an https or ssh git address. Try again, or press Enter to skip.'); continue; }
        const r = await linker.serves(root, answer, say);
        if (r.serves === null) { say(`  Not read: ${r.problem}. Try another, or press Enter to skip.`); continue; }
        given.push(answer);
        answered.push(...r.serves);
        const hit = left.filter(c => r.serves!.some(s => s.kind === c.kind && linker.score(c, s) >= 0)).length;
        say(`  It serves ${hit === left.length ? (left.length === 1 ? 'this call' : `all ${left.length} of these calls`) : `${hit} of these ${left.length} calls`}.`);
        break;
      }
    }
  } finally {
    rl.close();
  }
  return finish();
  function finish(): string[] {
    if (outsideList.length > 0) linker.markExternal(root, outsideList);
    return [...new Set(given)];
  }
}
