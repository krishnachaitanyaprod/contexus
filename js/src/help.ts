// Help: one short page with every command, and a page per command with its options and examples.

export const Main = `Contexus reads the code of a repository and writes what it finds to .ctx/: pages to read, and a
database the questions below answer from.

Usage: contexus <command> [options]

Commands:
  init      set up a repository: read it, and say how a coding agent is given the context
  index     read the code under a folder and write .ctx/
  status    what the context is of, and whether the code changed since: reads and writes nothing
  link      connect this repository to the services it calls and that call it
  find      find things from what they do: "place order", "invoice email"
  brief     what a route, a function or a table does and what depends on it: facts, each with its file and line
  flow      what happens when a route or a function runs
  callers   who calls a function, and from which routes and pages
  show      everything known about one thing
  code      the lines of one function or class
  diff      what changed between two commits, or since one, as facts
  doctor    which builds are installed, and whether a store was written by them
  compare   what differs between two commits, or a commit and the working folder, as facts
  revisions the states of the code whose facts are kept, and pinning and pruning them
  retrieve  the tools a coding agent has, from the command line: context, slice, impact, evidence and others
  mcp       serve those tools to a coding agent over MCP (the agent starts it; see \`contexus init\`)
  sql       a read-only query on .ctx/store.db

Every answer first checks the code against the last read. If files changed (after a pull, say) and that
read was quick, the code is read again before answering. Otherwise the answer comes from the last read,
with a note naming what changed, and the code is read again in the background for the next question
(CONTEXUS_NO_BACKGROUND=1 turns that off).

Run \`contexus help <command>\` or \`contexus <command> --help\` for its options and examples.
\`contexus --version\` prints the version.

Nothing leaves the machine: the tool sends no data anywhere and installs nothing; \`link\` fetches only from
the git addresses you give it. Values that look like secrets or personal data are masked before anything is
written, and settings files give only their names, never their values.`;

const Ask = `  --project <name>   only in this package, for a name that is in several
  --in <folder>      the repository to ask (default: this folder)
  --json             print the result as JSON`;

const Pages: Record<string, string> = {
  status: `Usage: contexus status [--in folder] [--json]

Says what the context here is of and whether the code moved since, and reads and writes nothing:
the commit and the tools the context was read by, the commit checked out now, the files that changed since
the read, what the next question will do (answer from the context, read the code again first, or answer from
the last read with a note), the revisions kept, and the services listed for \`contexus link\`.

Examples:
  # Before a session: is the context of the code as it is?
  contexus status

  # The same for a program
  contexus status --json`,
  compare: `Usage: contexus compare <from> [<to>] [key=value ...]

What differs between two states of the code, as facts: routes and members, tables, checks, calls and
messages, packages, projects and registrations, settings. <from> and <to> are commits, branches or tags; with
no <to>, the working folder. Both sides are read the same way, so a difference is in the code. A commit is read
the first time it is named (as long as one read of the repository) and kept (\`contexus revisions\`).

Examples:
  # What this branch changes
  contexus compare main

  # Between two commits, as JSON
  contexus compare v1.2.0 v1.3.0 format=json`,
  revisions: `Usage: contexus revisions [--in folder]
       contexus revisions read <commit>...
       contexus revisions pin <revision or commit> [note] | unpin <revision or commit>
       contexus revisions keep revisions=<n|none> megabytes=<n|none> days=<n|none>
       contexus revisions prune [--apply] [<revision>...]

The states of the code whose facts are kept in .ctx/versions.db: the working folder as a session found it,
and each commit that \`compare\` or \`revisions read\` read. Facts are stored once however many revisions hold
them, so a revision costs what differs in it.

Nothing is ever dropped by itself. \`prune\` lists what the settings would drop and drops nothing; \`prune
--apply\` drops it. \`keep\` sets what prune keeps (50 revisions unless set), least recently used dropped first.
A pinned revision and the one in use are never dropped. The file is ignored by git and can be deleted: a
commit is read again the first time it is asked about.

Examples:
  # What is kept, and what it costs
  contexus revisions

  # What prune would drop, then drop it
  contexus revisions prune
  contexus revisions prune --apply`,
  retrieve: `Usage: contexus retrieve <tool> key=value ...

The tools a coding agent has over MCP, from the command line, with the same replies: status, context, resolve,
neighbours, slice, impact, evidence, compare, revisions, memory. \`contexus retrieve\` lists them with what each takes;
\`contexus retrieve <tool> --help\` is one tool. format=json gives the reply as JSON, with \`outcome\`: answered,
ambiguous, not_found or nothing_found; a reply that could not be made is { outcome: not_read | wrong_use |
failed, error }. The exit code is 0 for a reply and 1 for one that could not be made.

Examples:
  # What depends on a method, for a change to it
  contexus retrieve impact entity=OrderService.place

  # The same as JSON
  contexus retrieve impact entity=OrderService.place format=json`,
  mcp: `Usage: contexus mcp [--in folder]

Serves the retrieval tools to a coding agent over MCP, on standard input and output. The agent starts it:
\`contexus init --agent claude-code\` or \`--agent codex\` adds the entry to that agent's file for the project,
and \`contexus init\` prints the entry for any other. It answers for the folder it is started in (or --in), from
the store \`contexus index\` wrote; with no store it says so and names the command. It sends nothing anywhere.

Examples:
  # What an agent's configuration runs
  contexus mcp`,
  init: `Usage: contexus init [folder] [--agent claude-code|codex]... [--global]

Makes a repository ready in one step. It reads the code as \`contexus index\` does (nothing the repository
defines is run, nothing is installed, nothing goes over the network), makes .ctx/services.txt for the other
services of the system when there is none, and says what is meant for git.

Without --agent, nothing outside .ctx/ is written: the MCP entry is printed, to paste into any agent that
takes MCP servers. With --agent, the entry is added to that agent's file for this project:

  claude-code   .mcp.json in the folder (meant for git; Claude Code asks each person before it starts it)
  codex         .codex/config.toml in the folder (read once Codex trusts the project)

Only the entry named contexus is added. Everything else in the file is kept, a file that cannot be read is
left as it is, and an entry named contexus that is already there is never changed. Run again, it gives the
same files. --global is for every project of this person: for codex it adds to ~/.codex/config.toml; for
claude-code it prints the command to run, and runs nothing.

Examples:
  # Read this repository and print the entry for an agent
  contexus init

  # Read it and add the server for Claude Code and for Codex
  contexus init --agent claude-code --agent codex`,
  index: `Usage: contexus index [folder] [--build [--no-restore]] [--pages full] [--force] [--json]

Reads the code under the folder (default: this one) and writes what it finds to <folder>/.ctx/: Markdown
pages you can commit, and store.db (ignored by git) for the questions. JavaScript and TypeScript are read
by the TypeScript compiler. C#, Visual Basic and their project files are read by the .NET reader (the
Contexus .NET tool), when it is installed; if it is not, that code is said to be not read. A repository
with both is read by both, each keeping its own facts. The code is never run: sources and project files
are read as text and compiled in memory, nothing is installed, and nothing goes over the network. Tables
come from the mappings and SQL in the code and from .sql files; a database is never connected to, and
database files are never opened.

With --build, MSBuild loads the .NET projects as \`dotnet build\` and IDEs do, which runs the build steps
and source generators their project files name and restores packages from the feeds they name: use it
only for a repository you trust.

Examples:
  # Read the repository you are in: nothing it defines is run
  contexus index

  # Read one folder of a bigger repository
  contexus index apps/web

  # A .NET repository you trust, read as its build sees it
  contexus index --build

Options:
  --build        load the .NET projects through MSBuild: runs the build steps and source generators they
                 define, restores packages (writes obj/ and empty bin/ folders). A store read so is
                 never read again by itself: run \`contexus index --build\` again after a change
  --no-restore   with --build: do not run \`dotnet restore\` first
  --no-build     the default; still taken
  --pages full   also write a page per type; \`contexus show\` prints the same on request
  --force        read everything again, even when nothing changed since the last read
  --json         print the summary as JSON

Reading the result:
  The summary says what each reader read, how many facts were found and where they were written. "Not
  read" names code that is there and was not read, with why. "Masked" counts values left out because
  they looked like secrets or personal data. "Outside" lists the calls nothing in this repository
  answers: \`contexus link\` finds the services behind them. Run it again after the code changes; when
  nothing changed it says so and reads nothing, and only the reader whose files changed reads again.`,

  link: `Usage: contexus link [address or folder ...] [--open] [--external place ...] [--no-ask] [--in folder] [--json]

Finds how this repository connects to the other services of the system, in JavaScript, TypeScript or
.NET, and writes .ctx/neighbours.md: what this repository calls, who calls it, what each offers.
Each service is given once, as a git address or a folder, and kept in .ctx/services.txt.

Examples:
  # Asks, one call at a time, where the service that answers it is
  contexus link

  # A front end and its API in another folder
  contexus link ../shop-api

  # A payment provider is outside the system: do not ask about it again
  contexus link --external api.stripe.com

Options:
  --open               list the calls nothing answers yet, without asking (for an AI agent to ask its user)
  --external <place>   mark hosts, services, messages or queues as outside the system
  --no-ask             do not ask at the terminal
  --in <folder>        the repository to link from (default: this folder)
  --json               print the result as JSON

Reading the result:
  "Found" counts the connections out of this repository and into it, and the calls with no match.
  In neighbours.md a match marked "possible" agrees only at the end of the path or by its short name.
  From a git address only its committed .ctx/boundary.json is fetched, never its code; a folder with
  no .ctx/ of its own is read here, and nothing is written into it.`,

  find: `Usage: contexus find <words> [--kind kind] [--limit n] [--project name] [--in folder] [--json]

Finds things from what they do or what they are called. Looks at names, comments, routes, settings,
calls and folders. Ways into the code (routes, pages) come first.

Examples:
  # Where orders are placed
  contexus find place order

  # Only routes
  contexus find invoice --kind route

Options:
  --kind <kind>      only one kind: route, setting, file, component, function, class, package
  --limit <n>        how many to show (default: the closest 15)
${Ask}

Reading the result:
  Each line is a kind and a name, and under it what the thing is or where it is. Give the name (or the
  id, when a name fits several things) to flow, callers, show or code to go further.`,

  flow: `Usage: contexus flow <route, name or id> [--steps] [--project name] [--in folder] [--json]

What happens when a route or a function runs: the functions it calls, the calls to other services and
what in the repository answers them, the settings it reads, the packages it uses.

Examples:
  # What happens when an order is deleted
  contexus flow "DELETE /api/orders/{}"

  # Every function on the way, one per line
  contexus flow deleteOrder --steps

Options:
  --steps            list every function on the path
${Ask}

Reading the result:
  The first line is the route or function and the code that handles it, with file and line. The last
  line says how many functions were followed. Calls made through values the reader could not resolve
  (callbacks, untyped objects) are not on the path: .ctx/gaps.md lists them.`,

  brief: `Usage: contexus brief [<a route, a method, a table or another name>] [--kind <kind>] [--history] [--rev <commit>] [--budget <tokens>] [--in <folder>] [--json]

One thing, for a person to read, made of the same facts \`contexus retrieve\` gives an agent: what it does
(\`slice\`, or what is one step from a table, a setting or a message, which do nothing themselves) and what
depends on it (\`impact\`). Each line is a fact with its file, its line, the line of source it was read from
and an id \`contexus retrieve evidence\` takes. Nothing is put into sentences, summed up or judged: a fact
worked out by a rule says so, a fact under a condition or in code the reader's analysis says does not run is
marked, and what the reader could not work out is listed as unresolved. With no name: the repository's page,
.ctx/README.md.

Examples:
  # What deleting an order does, and what depends on the route
  contexus brief "DELETE /api/orders/{}"

  # The same for a function
  contexus brief deleteOrder

  # What is one step from the orders table: what writes it, reads it and relates to it
  contexus brief orders

  # With the last commits that changed it (commit, day and subject, never who made it)
  contexus brief deleteOrder --history

Options:
  --kind <kind>      only things of this kind (http_route, method, db_table, ...)
  --history          add the last commits that changed it; without it no history is given
  --rev <commit>     answer from the facts kept for that commit
  --budget <tokens>  about how much to give (2000)
  --in <folder>      the repository (the current folder)
  --json             the replies of the tools as JSON: about, does or one_step_from_it, depends_on_it, from

Reading the result:
  The first line names the thing; the next say which revision the facts are about and what changed since
  the read (a quick read is made again first). Each section's header names the retrieve tool that gives it.

  A name that fits more than one thing is not guessed: brief lists the candidates and exits with 1.
  Ask again with the full name, --kind or the handle (e:...).`,

  callers: `Usage: contexus callers <name or id> [--up [--steps]] [--limit n] [--page n] [--project name] [--in folder] [--json]

Who calls a function, grouped by package and folder, and which tests call it.

Examples:
  # Who calls deleteOrder
  contexus callers deleteOrder

  # Follow the callers up to the routes and pages they are reached from
  contexus callers deleteOrder --up

Options:
  --up               follow the callers up to the routes and pages
  --steps            with --up, every step of each way in (default: a long one by its first two and last two)
  --limit <n>        how many of each list a page holds (default: 25; 0 for all on one page)
  --page <n>         which page (default: 1)
${Ask}

Reading the result:
  A long list comes in pages. Each page gives the totals, the calls by package, and the command for the next.
  With --up, "Reached from" gives each way in as a chain: route → handler → … → the function.
  A call made through a value the reader could not resolve is not counted: .ctx/gaps.md lists them.`,

  show: `Usage: contexus show <name or id> [--only "part, part"] [--kind kind] [--project name] [--in folder] [--json]

Everything known about one thing: where it is, what it calls, who calls it, the routes it serves, the
settings it reads, the gaps around it.

Examples:
  contexus show OrderService

  # Only who calls it
  contexus show deleteOrder --only "called by"

Options:
  --only "part, part"  print only the parts whose heading has one of these words
  --kind <kind>        when the name fits several kinds of thing
${Ask}

Reading the result:
  One heading per part. When a name fits several things, they are listed with their ids: give the id.`,

  code: `Usage: contexus code <name or id> [--lines from-to] [--about words] [--at commit [--vs commit|now]] [--limit lines] [--project name] [--in folder] [--json]

The lines of one function or class, as the file is now, or as a commit has it. Values that look like
secrets are masked.

Examples:
  contexus code deleteOrder

  # Only the lines about the cache
  contexus code deleteOrder --about "cache"

  # As it was two commits ago, and what changed in it since
  contexus code deleteOrder --at HEAD~2
  contexus code deleteOrder --at HEAD~2 --vs now

Options:
  --lines <from-to>  only these lines of the file
  --about "words"    only the lines that have these words
  --at <commit>      as that commit has it: looked up in the facts kept of the commit (read once, from its
                     files alone), with the lines from git
  --vs <commit|now>  with --at: the lines that went (-) and came (+) between that commit and this one
  --limit <lines>    at most this many lines (default: 150)
${Ask}

Reading the result:
  The first line names the function, its file and its lines; then the lines, numbered as in the file.`,

  diff: `Usage: contexus diff <from> [<to>] [--about <folder or name>] [--all] [--json] [--in folder]

What differs between two states of the code, as facts: routes and members (contracts), tables, checks,
calls and messages (flows), packages and outside calls, projects, types and registrations, settings.
<from> and <to> are commits, branches or tags; without <to>, the working folder with its uncommitted
edits. Each commit is read once, from its files alone, and kept in .ctx/versions.db; asked again,
nothing is read. A difference that may come from how completely one side was read is marked as that.
Only facts the reader records are compared: a change inside a method that alters none of them is named
as "other text and the same recorded facts" and left to \`git diff\`.

Examples:
  # What changed since the last commit, with the edits not committed yet
  contexus diff HEAD

  # Between two commits, only what names the orders code
  contexus diff v1.4 v1.5 --about Orders

Options:
  --about <folder or name>   only differences in files under this folder, or that name this
  --all                      also list minor differences (members of a type that is itself new, imports)
  --json                     the same as JSON
  --in <folder>              the repository (default: this folder)

Reading the result:
  + added, - removed, ~ changed, each with file and line on the side it is on and the id of the fact.
  \`contexus retrieve evidence id=<f:…> rev=<commit>\` gives the lines a fact was read from on that side.
  \`contexus compare\` is the same with key=value options (groups=, rels=, budget=).`,

  doctor: `Usage: contexus doctor [--in folder] [--source <checkout>] [--json]

Which builds of the tool are on this machine (the core with the JavaScript reader, and the .NET reader),
and whether the store in a folder and its kept revisions were written by them. With --source, also
whether each build is the build of that checkout's source. Exit code 1 when something would make
results unreliable: a build older than its source, a store written by another build.

Examples:
  # Before trusting a comparison or a benchmark
  contexus doctor --source ~/src/contexus

  # Was this repository's context written by the tools installed now?
  contexus doctor --in .

Options:
  --in <folder>         the repository whose store to check (default: this folder, when it has one)
  --source <checkout>   a checkout of Contexus to compare the builds with
  --json                the same as JSON`,

  sql: `Usage: contexus sql "<select ...>" [--in folder] [--json]

A read-only query on .ctx/store.db, for anything the other commands do not answer.

Examples:
  # How many things of each kind
  contexus sql "select kind, count(*) from entities group by kind"

  # Every route and the code that serves it
  contexus sql "select d.name as route, s.file, s.line_start as line from edges e join entities s on s.id = e.src join entities d on d.id = e.dst where e.rel = 'serves_http'"

Options:
  --in <folder>      the repository to ask (default: this folder)
  --json             print the rows as JSON

Reading the result:
  The tables: entities (id, kind, name, file, line_start), edges (src, rel, dst: calls, imports,
  serves_http, calls_http, reads_config, …), gaps (what could not be resolved), files and meta.`,
};

export const page = (command: string): string | null => (Object.hasOwn(Pages, command) ? Pages[command] : null);
export const hint = (command: string): string => `Run \`contexus help ${command}\` for its options and examples.`;

/** Prints the help asked for and returns the exit code, or null when the arguments ask for something else. */
export function run(argv: string[], out: (s: string) => void, err: (s: string) => void): number | null {
  if (argv.length === 0) { out(Main); return 1; }
  if (argv[0] === '-h' || argv[0] === '--help' || (argv[0] === 'help' && argv.length === 1)) { out(Main); return 0; }
  if (argv[0] === 'help') {
    const p = page(argv[1]);
    if (p === null) { err(`contexus: there is no command ${argv[1]}\n\n${Main}`); return 1; }
    out(p);
    return 0;
  }
  const p = page(argv[0]);
  // `retrieve <tool> --help` is that tool's own help, given by retrieve.
  if (argv[0] === 'retrieve' && argv.length > 1 && argv[1] !== '--help' && argv[1] !== '-h') return null;
  if (p !== null && argv.slice(1).some(a => a === '--help' || a === '-h')) { out(p); return 0; }
  return null;
}
