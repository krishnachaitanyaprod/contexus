import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { plural } from './facts.js';
import * as boundary from './boundary.js';
import * as indexer from './indexer.js';
import * as linker from './linker.js';
import * as outside from './outside.js';
import * as query from './query.js';
import * as redact from './redact.js';

const Usage = `usage: contexus index [folder] [--json]
       contexus link [address or folder ...] [--open] [--external place ...] [--no-ask] [--in folder] [--json]
       contexus find <words> [--kind kind] [--limit n]
       contexus flow <route, name or id> [--steps]
       contexus callers <name or id> [--up]
       contexus show <name or id> [--only "part, part"] [--kind kind]
       contexus code <name or id> [--lines from-to] [--about words] [--limit lines]
       contexus sql "<select ...>"
       (every question also takes --in folder and --json; find, flow, callers, show and code
        also take --project <package name or folder>, for a name that is in several packages)

  index   read every JavaScript and TypeScript package under the folder (default: the current one) and write
          the context to <folder>/.ctx/: Markdown pages you can commit, and store.db (ignored by git) for
          queries. The code is read by the TypeScript compiler in memory and never run; nothing is installed.
          Ends with the calls nothing in the repository answers; --json prints the summary as JSON.
  link    for a system of several repositories: find how this repository connects to the others, in
          JavaScript, TypeScript or .NET. Give the git address (https or ssh) or folder of each other service
          once; they are kept in .ctx/services.txt. From an address, only the .ctx/boundary.json it has
          committed is fetched, never its code. A folder with no context of its own is read here from its
          source files and kept in .ctx/cache/; nothing is written into it. Writes .ctx/neighbours.md.
          Given nothing at a terminal, it asks where the service behind each call that nothing here answers
          is, with suggestions from this machine. --open lists those calls without asking (for an agent to
          ask its user); --external <host, service, messages or queues> marks one as outside the system.
  find    find things from what they do or what they are called: "place order", "invoice email",
          OrderService. Looks at names, comments, routes, settings, calls and folders. Ways into the code
          (routes, pages) come first, and each line says what the thing is.
  flow    what happens when a route or a function runs: the functions it calls, the calls to other services
          and what in the repository answers them, the settings read, the packages used. --steps lists every
          function on the path.
  callers who calls a function, grouped by package and folder. --up follows the callers up to the routes and
          pages they are reached from.
  show    everything known about one thing: where it is, what it calls, who calls it, the routes it serves,
          the gaps around it. --only prints just the parts named by a word of their heading.
  code    the lines of one function or class, as the file is now. Values that look like secrets are masked.
          Part of a long one: --lines 30-60, or --about "words" for the lines that have those words.
  sql     run a query on .ctx/store.db (tables entities, edges, gaps, files, meta). Read-only.
  --version

Nothing leaves the machine: the tool sends no data anywhere and installs nothing; \`link\` fetches only from
the git addresses you give it. Values that look like secrets or personal data are masked before anything is
written, and settings files give only their names, never their values.`;

function version(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch { return '0.0.0'; }
}

const say = (s: string) => process.stdout.write(s + '\n');
const tell = (s: string) => process.stderr.write(s + '\n');

linker.useFolderReader(async (folder, log) => indexer.boundaryOf(folder, log));

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || ['-h', '--help', 'help'].includes(argv[0])) { say(Usage); return argv.length === 0 ? 1 : 0; }
  if (argv[0] === '-v' || argv[0] === '--version') { say(`contexus ${version()} (JavaScript and TypeScript)`); return 0; }
  const command = argv[0];
  const rest = argv.slice(1);
  if (['find', 'show', 'callers', 'flow', 'code', 'sql'].includes(command)) return query.run(command, rest, say, tell);
  if (command === 'link') return link(rest);
  if (command !== 'index') { tell(`contexus: unknown command ${command}\n\n${Usage}`); return 1; }
  return index(rest);
}

function take(args: string[], flag: string): boolean {
  const at = args.indexOf(flag);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

function index(args: string[]): number {
  const json = take(args, '--json');
  const unknown = args.find(a => a.startsWith('-'));
  if (unknown) { tell(`contexus: unknown option ${unknown}\n\n${Usage}`); return 1; }
  const root = resolve(args[0] ?? '.');
  if (!existsSync(root) || !statSync(root).isDirectory()) { tell(`contexus: ${root} is not a folder`); return 1; }
  const held = indexer.heldByDotnet(root);
  if (held !== null) {
    const here = (p: string) => { const r = relative(process.cwd(), p) || '.'; return /\s/.test(r) ? `"${r}"` : r; };
    tell(`contexus: ${here(join(root, '.ctx'))} was written by the .NET version of Contexus, and indexing this folder with the JavaScript version would replace what it found.`);
    if (held.length > 0) tell(`     Index the JavaScript code in its own folder instead: ${held.map(d => `contexus index ${here(join(root, d))}`).join(', or ')}`);
    tell(`     To replace the .NET results with the JavaScript ones, delete ${here(join(root, '.ctx'))} and run contexus index again.`);
    return 1;
  }
  const log = json ? tell : say;
  const started = Date.now();
  log(`Reading ${root}`);
  let result: indexer.IndexResult | null;
  try {
    result = indexer.run(root, version(), log);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') { tell(`contexus: could not write the context folder under ${root}: ${err.message}`); return 1; }
    if (process.env.CTX_TRACE === '1') throw e;
    tell(`contexus: stopped by an error in the tool itself: ${err.name}: ${redact.text(err.message, root)}`);
    tell('     Run it again with CTX_TRACE=1 to see where, and report it with that output.');
    return 2;
  }
  if (result === null) { tell('contexus: no JavaScript or TypeScript code found under this folder, so there is nothing to read'); return 1; }
  const f = result.facts;
  const open = outside.open(root);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (json) {
    say(JSON.stringify({
      projects: result.projects, workspaces: result.workspaces.map(w => ({ file: w.file, tools: w.tools, package_manager: w.packageManager, members: w.members.length })),
      facts: { entities: f.entities.size, edges: f.edges.size, gaps: f.gaps.size, files: f.files.size }, files_left_out: result.skipped,
      wrote: '.ctx', seconds, masked: result.masked, connections_inside: result.connections.inside, calls_nothing_here_answers: result.connections.outside,
      open: outside.toJson(open), how_to_answer: open.length > 0 ? outside.HowToAnswer : undefined,
      listed_services_not_matched: open.length > 0 && outside.unmatched(root) ? outside.RunLinkFirst : undefined,
    }, null, 2));
    return 0;
  }
  const ws = result.workspaces.map(w => `${w.tools.join(', ')}${w.packageManager ? ` with ${w.packageManager}` : ''}`);
  say(`Projects: ${result.projects} package${result.projects === 1 ? '' : 's'}${ws.length > 0 ? ` (workspace: ${ws.join('; ')})` : ''}`);
  say(`Facts:    ${f.entities.size} entities, ${f.edges.size} edges, ${f.gaps.size} gaps, from ${f.files.size} files${result.skipped > 0 ? ` (${result.skipped} left out: bundled or minified, see .ctx/gaps.md)` : ''}`);
  say(`Wrote:    ${result.outDir} (${result.pages} Markdown pages and store.db) in ${seconds.toFixed(1)}s`);
  if (result.masked > 0) say(`Masked:   ${result.masked} values that looked like secrets or personal data were left out (listed in .ctx/gaps.md)`);
  if (result.connections.inside > 0) say(`Inside:   ${result.connections.inside} connections between the packages of this repository (see .ctx/connections.md)`);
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
  if (bad) { tell(`contexus: unknown option ${bad}\n\n${Usage}`); return 1; }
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
