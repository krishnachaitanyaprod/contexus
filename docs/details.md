# Contexus in detail

The short version is in the [README](../README.md). This page has the rest.

## Commands

```sh
contexus init             # once per repository: read it, make .ctx/services.txt, say how an agent is given it
contexus status           # what the context is of, whether the code changed since, what the next question does
contexus index            # in the repository; or: contexus index path/to/repo
contexus link [address]   # several repositories: how this one connects to the others (asks where each is)
contexus find <words>     # find code by what it does: "place order"; also show <name>, sql "<select>"
contexus brief <route>    # a route or method in a few plain sentences, then every part with its file and line
contexus brief <table>    # what adds, changes and deletes a table's rows, from which routes, and what goes with them
contexus brief            # the whole repository in a few sentences
contexus flow <route>     # what happens when a route, method or message runs
contexus callers <name>   # who calls a method; --up follows them to the routes and pages
contexus code <name>      # the lines of one method, secrets masked; --lines from-to or --about <words>: part of it; --at <commit>: as it was then; --vs: what changed in it
contexus diff <commit>    # what changed in the code since a commit (or between two)
contexus retrieve <tool>  # the same facts for a program or an agent: context, memory, resolve, neighbours, slice, impact, evidence, compare
contexus sources <what>   # Jira and Confluence beside the code: status, sign-in, sync, sign-out (docs/knowledge-store.md)
contexus mcp              # the retrieve tools as an MCP server, for a coding agent
```

Every question takes `--json`, for tools, and `--project <name, folder or project file>` when the same name is in several projects.

The commands are the same in both packages. The npm package's command is `contexus`; the .NET tool's is
`contexus-dotnet`, so both can be installed. `contexus help <command>` has the options and examples of each.

## Install, upgrade, remove

| | npm | NuGet |
|---|---|---|
| Install | `npm install -g contexus` | `dotnet tool install -g Contexus --prerelease` |
| Command | `contexus` | `contexus-dotnet` |
| Needs | Node.js 22.13 or newer | the .NET 8, 9 or 10 SDK and Node.js 22.13 or newer |
| Reads alone | JavaScript and TypeScript | C#, Visual Basic, JavaScript and TypeScript |
| Upgrade | `npm install -g contexus` | `dotnet tool update -g Contexus --prerelease` |
| Remove | `npm uninstall -g contexus` | `dotnet tool uninstall -g Contexus` |

- With both installed, `contexus` reads C# through the .NET tool. The two must be the same version: when they
  are not, the C# code is said to be not read, with both versions and the commands that bring them level. Each
  still works alone.
- The first `index` after an upgrade reads the code again and says why. A store written by an earlier version
  is never half used: it is read again whole. A store in a layout a version does not know is not answered
  from: the reply says so and names `contexus index`. Going back to an older version is not supported; delete
  `.ctx/store.db` and read again.
- What an install leaves on a machine besides the package: `.ctx/` in each repository, and the entry in an
  agent's file if `init --agent` was asked to write one. Removing the package removes neither.
- `scripts/install-check.sh` packs both from a checkout and installs each alone, both, and as an upgrade, into a
  folder of its own. CI runs it on Linux and Windows; on macOS it is run by hand (`docs/release-checklist.md`).

## Setting up a repository, and a coding agent

`contexus init` reads the repository as `index` does, makes `.ctx/services.txt` (empty, with what it is for) when
there is none, and prints the MCP entry. Nothing outside `.ctx/` is written unless an agent is named:

| | File | |
|---|---|---|
| `contexus init --agent claude-code` | `.mcp.json` in the repository | meant for git; Claude Code asks each person before it starts a project's server |
| `contexus init --agent codex` | `.codex/config.toml` in the repository | read once Codex trusts the project |
| `--global` with `codex` | `~/.codex/config.toml` | every project of this person |
| `--global` with `claude-code` | none | prints `claude mcp add --scope user contexus -- contexus mcp` and runs nothing |
| any other agent | none | paste the printed entry: `{ "command": "contexus", "args": ["mcp"] }` |

Only the entry named `contexus` is added. Everything else in the file is kept; a file that cannot be read, or an
entry named `contexus` set another way, is left as it is and said. Run again, the files are the same.

Where each setting lives (there is no other configuration):

| Setting | Where | Changed by |
|---|---|---|
| The other services of the system | `.ctx/services.txt`, one git address or folder per line; for git | by hand, or `contexus link <address>` |
| Places outside the system | the same file, under its second heading | `contexus link --external <host>` |
| What `revisions prune` keeps | inside `.ctx/versions.db` | `contexus revisions keep ...` |
| Which commit is deployed where | `.ctx/deployed.json`, when you write one | by hand |
| The .NET reader to use, or none | `CONTEXUS_DOTNET` (a dll, a command, or `none`) | the environment |
| The core the .NET tool uses | `CONTEXUS_CORE` | the environment |
| No read in the background | `CONTEXUS_NO_BACKGROUND=1` | the environment |

## For a program: JSON, outcomes and exit codes

- The questions (`find`, `brief`, `flow`, `callers`, `show`, `code`, `diff`, `status`, `doctor`, `index`) take
  `--json`. The agent tools (`contexus retrieve <tool> key=value`, and the same tools over MCP: `status`,
  `context`, `resolve`, `neighbours`, `slice`, `impact`, `evidence`, `compare`, `revisions`) take `format=json`.
  A tool gives the same reply by both ways.
- A retrieval's JSON has `outcome`: `answered` (there are items), `ambiguous` (the name fits several things,
  listed in `candidates`; nothing is guessed), `not_found` (nothing in the store is named so), `nothing_found`
  (the thing is known and the store holds nothing of what was asked). A reply that could not be made is
  `{ "outcome": "not_read" | "wrong_use" | "failed", "error": "..." }` on the output.
- Exit codes are as they always were: 0 for a reply, 1 for a wrong use or a reply that could not be made, 2
  for an error in the tool itself. `not_found` is a reply, so 0: read `outcome`.
- Marks on a fact: observed, inferred (with the rule), possible, stale (its file changed since the read),
  degraded (read through a package in another version than the one asked for), does not run.

## What it writes

It needs the .NET 8, 9 or 10 SDK. It finds every `.csproj` and `.vbproj` under the folder, loads each the way
the build does, and writes:

| Path | What it holds | Git |
|---|---|---|
| `.ctx/README.md` | What is there, how complete it is | yours to commit or ignore |
| `.ctx/specs/projects/` | One page per project: references, packages, types | same |
| `.ctx/specs/types/<project>/` | Only with `index --pages full`: one page per type (`show` prints the same) | same |
| `.ctx/boundary.md`, `boundary.json` | What the repository serves and calls: HTTP routes, messages, queues, gRPC, WCF | same |
| `.ctx/connections.md` | Which project calls which inside the repository, and the calls nothing in it answers | same |
| `.ctx/data.md`, `config.md`, `wiring.md`, `ui.md`, `infra.md` | Tables, settings, registrations, pages and views, deployment files | same |
| `.ctx/gaps.md` | What could not be resolved | same |
| `.ctx/store.db` | The same facts in SQLite: what the questions above read | ignored by default |
| `.ctx/cache/` | Kept on this machine: commits read by `diff`, services read by `link`, the calls still open | ignored |
| `.ctx/services.txt` | The other services of the system, one git address or folder per line, and the places outside it | commit |
| `.ctx/neighbours.md` | Written by `link`: what this repository calls, who calls it, what each service offers | ignored by default |

With documents configured (`.ctx/sources.json`), what is read from Jira and Confluence is kept outside the
repository, under the user's own data folder: every file and its place is listed in
[knowledge-store.md](knowledge-store.md#every-file-and-where). The repository gets nothing but `sources.json`.

Nothing the repository defines is run, and reading code sends nothing over the network (only `contexus sources
sign-in`, `sync` and `sign-out` use it, to reach Atlassian: [privacy.md](privacy.md)): project files and sources are read as
text and compiled in memory, against the running .NET and the package assemblies NuGet already put on disk
(`obj/project.assets.json`). git is run with the repository's own commands turned off: an fsmonitor, clean and
smudge filters, diff drivers and hooks named in its `.git/config` (a folder copied or unpacked keeps them).
`contexus index --build` is for a repository you trust: MSBuild then loads each project as `dotnet build` and IDEs
do, which runs the build steps and source generators its project file names, restores packages first from the
feeds it names (`--no-restore` skips that), and writes `obj/` and empty `bin/` folders. A store read with
`--build` is never read again by itself. Two runs over the same code write
the same files, so the Markdown diffs cleanly.

Nothing leaves the machine, no database is opened and no data file is read. Names and structure are written,
values are not: anything that looks like a secret or personal data is written as `[masked]` and listed in
`gaps.md`, and rows of test data are named, not copied.

Every answer first checks the code against the last read: git names the files that may have changed since the
commit that was read, and only those are compared. When something changed (a pull, a branch switch, an edit), the
JavaScript version reads again before answering if the last read took 5 seconds or less. Otherwise the answer comes
from the last read with a note naming what changed, and a read starts in the background (`index --background`, one
at a time, never with the build in .NET); its store replaces the old one in one step, so the next question has
it. `CONTEXUS_NO_BACKGROUND=1` turns that off.

`brief` ends with when the code it names last changed: the newest commit that touched those lines (lines taken
out count too; merges are passed over for the commit under them), with its date and subject. It is read from git
each time it is asked and never stored. The subject is masked like a value in code (addresses, phone and card
numbers, keys, `@names`, the branch owner of a merged pull request); who made the commit is never read out.

## Speed, size and kept revisions

A read is always a full read: every file is read again, whatever changed. That is what keeps an answer the same
as a first read would give, and two reads of the same files write the same store row for row. Its cost, measured
on a repository of 2,612 TypeScript files (docmost, December 2026, one laptop):

| | |
|---|---|
| A read, first or after any change | 16.5 s, 1.2 GB of memory at most |
| A read when nothing changed | 0.3 s |
| A question (`impact`, `context`, `find`) | 0.2 to 0.4 s |
| `.ctx/` after a read | 111 MB: the store (93 MB) and the reader's own file, packed (18 MB) |
| `.ctx/versions.db` once revisions are kept | 88 MB for the first, about 0.25 MB more for each later one that differs by a file |

Large repositories, read once each with the published preview.6 on a 16 GB laptop that was doing other work at the
same time (hardening phase, 2026-12-25; the times are upper bounds):

| Repository | Files | A read | Memory at most | Store | First question, then the next |
|---|---|---|---|---|---|
| nopCommerce (.NET) | 5,063 | 1.6 min | 6.8 GB | 0.3 GB | 11 s, 3 s |
| Orchard Core (.NET) | 10,417 | 3.9 min | 8.5 GB | 0.3 GB | 9 s, 0.6 s |
| twenty (TypeScript) | 45,547 | 18 min | 6.3 GB | 1.1 GB | 33 s, 1.2 s |
| n8n (TypeScript) | 31,302 | 30 min | 4.7 GB | 2.6 GB | 1.7 min, 5 s (on the hardening branch; aborted in preview.6) |

The first question after a read keeps the store as a revision, which is what takes the time. In preview.6 the first
question about the n8n store was aborted for lack of memory every time; from the next version a question about a
store over 512 MB runs with the memory a read is given (7.5 GB at most for n8n), and keeping the first revision of
a large store builds its indexes once. Nothing is printed while a long read or a first question runs.

These are one repository's numbers, not a promise for another. A read grows with the size of the repository;
there is no read of only the changed files, and none is planned until one can be shown to equal a full read.
The size is mostly the store's text keys; making it smaller is a change of the store's layout, put off.

**Kept revisions.** `.ctx/versions.db` keeps the facts of states of the code that were read: the working folder
when a session of the MCP server starts or `contexus revisions prune` is run, and each commit `compare` or
`revisions read` reads.
Facts are stored once per file however many revisions hold them, so a revision costs what differs in it.

- Nothing is ever dropped by itself. `contexus revisions prune` lists what the settings would drop and drops
  nothing; `contexus revisions prune --apply` drops it. Named revisions can be dropped the same way.
- The settings are what prune keeps, not a limit that is enforced: 50 revisions by default, least recently used
  dropped first; `contexus revisions keep revisions=<n|none> megabytes=<n|none> days=<n|none>` changes them.
- A pinned revision (`contexus revisions pin <revision or commit>`) and the revision in use are never dropped.
- `.ctx/versions.db` and `.ctx/store.db` are ignored by git and can be deleted: the next read writes the store
  again, and a commit is read again the first time it is asked about.

## Several repositories

`link` fetches only the `.ctx/boundary.json` each listed service has committed on its default branch (never
its code, and with your own git access: Contexus stores no credential and asks for none), and matches its
routes and messages with this repository's. Nothing but the addresses listed is contacted, and a service that
cannot be read is named with why, while the others are linked. `contexus status` says how many are listed,
which were not read at the last link, and when this repository was read since and should be linked again. A folder on
this machine with no context of its own is read here from its source files and kept in `.ctx/cache/`; nothing is
written into it.

`index` ends with the calls nothing in the repository answers, and where each service may be: a folder beside it
whose context serves the calls, one a compose file builds the service from, one named like the host. At a
terminal, `link` with nothing named asks about each one. `link --open [--json]` lists them for an agent to ask
its user, and `link --external <host>` marks one as outside the system (a payment provider), so it is not asked
about again. `index --json` gives the same list with the rest of the summary.

## What it reads today

The core layer, which every .NET project has: solutions, projects, target frameworks, project and package
references; types and members with inheritance, interface implementations and attributes; who calls, creates,
reads and writes what, as the compiler resolved it. C# and Visual Basic.

The boundary: routes served (ASP.NET controllers, minimal APIs, FastEndpoints, Azure Functions) and called (HttpClient, Refit,
RestSharp), messages (MassTransit, NServiceBus, Rebus, Wolverine, an event bus of your own), queues and topics
(Azure Service Bus, RabbitMQ, Kafka, CAP), gRPC, WCF. An address or name taken from settings is filled in from
the settings files; a message sent through a helper or an outbox is followed. What is still unknown is a gap.

Around the code: registrations (the built-in container, Autofac, Scrutor), tables (EF Core, EF6, Dapper and
SQL in code, migrations), settings (`appsettings*.json`, `web.config`, `.env`) and who reads them, Razor, Blazor
and Web Forms files, Dockerfiles, compose, Kubernetes, pipelines, Bicep, Terraform, Aspire.

C# written inside `.razor` and `.cshtml` files is read as done by that file. A call on an interface leads to
the class registered for it (`resolves_to`). A minimal-API route leads to the method it names, and a command or
event sent through a mediator (MediatR, or one of your own) leads to its handler. A repository of an entity
(`IRepository<Order>`) reads and writes that entity's table, and a table saved with its parent row (`OrderItems`
with `Orders`) is named with it. A gRPC call leads to the method that answers it, an event of a control to the
method it runs, a view component and a form in a shared view to the code behind them.

A project the build cannot load on this machine (an old .NET Framework project on macOS or Linux, an SDK
that is not installed) is read from its project file and source files, with its packages and framework
resolved separately, and marked with a gap. Source files that belong to no project are read together.

`diff` reads the older commit in a temporary folder (your files and branch are not touched) and compares what
the code is and does: types, members, attributes, routes, tables, settings, registrations, calls. It reads no
commit messages and no author names. A member whose own code changed is listed, and `code <name> --at <commit>`
prints what it was. `global.json` and `Directory.Packages.props` are compared too.

Not read: F#. Checked with an answer key: see [bench/](../bench/) and "Measured accuracy and tested limits" below.

## Measured accuracy and tested limits

Measured for 1.0.0-preview.7 (2026-12-25). The method, every number and what went wrong on the way are in
[hardening-preview-6.md](hardening-preview-6.md); what is known not to be read is in [reader-gaps.md](reader-gaps.md).

**How it was measured.** For 19 public repositories a key was written from the source alone, before the product
was asked: every route with its file and line, and for each route the tables it reads and writes. Ten repositories
were read first, and the defects they showed were corrected. Nine were read only afterwards (for two patterns of
one of them a correction was then made; the numbers are after it). Tables are scored from what the `slice` tool
answers for a route.

| | The 10 used for corrections | The 9 read afterwards |
|---|---|---|
| Routes found | 182 of 227 (80%) | 209 of 229 (91%) |
| Found routes with the right file and line | 179 of 182 | not counted apart |
| Table reads found, per route | 145 of 215 (67%) | 168 of 186 (90%) |
| Table writes found, per route | 91 of 143 (64%) | 97 of 102 (95%) |
| Table claims that are in no key | 1 | 18: 16 are true and left out of the key by its rule, 2 are marked `possible` |
| Callers of a named function (15 of the repositories) | 147 of 170 | 98 of 99 |

What these numbers do not say:

- They are a sample of small and middle-sized applications written with common frameworks (Express, NestJS, Remix
  and React Router, Next.js, Prisma, Mongoose, TypeORM; ASP.NET Core minimal APIs and controllers, EF Core,
  MediatR). Nothing was measured for Koa, Hono, Fastify, SvelteKit, Nuxt, Medusa, Sequelize, Drizzle, MikroORM,
  Objection, Knex, Kysely, Dapper, EF6, WCF, Web Forms, gRPC or message buses in this round: they are read, and
  tested by the suites on small projects, and how much of a real repository they give is not known.
- Per repository the result runs from nothing to everything. Four of the first ten gave almost no tables: a shared
  library that was a missing git submodule, routes registered from a table whose handler is not followed, and
  `app.param`, Passport and `populate` in one. In three of the four the reply or a gap says the code was not
  followed.
- A missing fact is not always said. An answer lists under "unresolved" what the reader saw and could not work
  out. What it does not follow at all leaves no line, so every `slice`, `impact` and `context` reply carries a
  note that it is what the reader found and not everything the code does.
- Messages, queues, HTTP calls between services, settings, checks and tests were not scored against a key here.

**Tested limits.** Inside these the product was run and behaved as described; outside them it was not run.

| | Tested |
|---|---|
| Systems | macOS 27 on Apple silicon, by hand; Linux and Windows in CI |
| Node.js | 22.13 and later for the npm package (22 and 24 in CI); an older Node.js is refused with a sentence |
| .NET | the SDK 8 or 10 for the installed tool; `dnx` needs the .NET 10 SDK |
| Size of a repository | up to 45,547 files. Under about 10,000 source files a read takes minutes and a 16 GB machine is enough. Above that a read took 18 to 30 minutes, and the first question after it over a minute and up to 7.5 GB |
| Memory | a read used up to 8.5 GB; a machine with 8 GB was not tried |
| .NET repositories | restored (`dotnet restore`) before the read. Without it the packages do not resolve, the read says so, and what routes read is mostly missing |
| Git submodules | present. A missing submodule that holds shared code leaves the routes without prefix and tables |
| Documents | Jira and Confluence Cloud only, one site per repository; about 4,000 sections in one page; reading, renewal of the sign-in, history and answers checked on a real site, changes on the site (new, closed, deleted, permission removed) on a stand-in server only |
| Several repositories | `link` between repositories on one machine |
| Paths | Windows: a folder deeper than 260 characters is not read |

## Build and test

```sh
dotnet test                                   # needs the .NET 10 SDK (the tool is built for 8 and 10)
dotnet pack src/Ctx -c Release -o ./nupkg
dotnet tool install -g Contexus --prerelease --add-source ./nupkg
```

## Source layout

| File | Job |
|---|---|
| `src/Ctx/Loader.cs` | Find projects, restore, load through MSBuild |
| `src/Ctx/SourceProject.cs` | Read a project MSBuild would not load: files, packages, framework |
| `src/Ctx/Env.cs` | Find the .NET the tool runs on |
| `src/Ctx/CoreReader.cs` | Turn symbols and operations into facts |
| `src/Ctx/Boundary.cs`, `Routes.cs`, `RouteTables.cs` | Routes, calls, messages and gRPC; routes in a form that can be compared; the application's own route table |
| `src/Ctx/Notes.cs`, `Finish.cs` | Registrations, tables, SQL, settings read; values filled in once every project is read |
| `src/Ctx/ConfigFiles.cs`, `Views.cs`, `Infra.cs` | Settings files, pages and views, deployment files |
| `src/Ctx/Redact.cs` | Masking of secrets and personal data |
| `src/Ctx/Dispatch.cs` | Mediator: who handles what is sent |
| `src/Ctx/Search.cs`, `Fresh.cs`, `Words.cs` | The search table's rows; the files and fingerprints the check before each answer compares; check names and masking of code text |
| `src/Ctx/NullChecks.cs`, `SqlFiles.cs` | Null checks a repository method makes needless; tables and seed data in `.sql` files (names only) |
| `src/Ctx/Facts.cs`, `Store.cs` | The facts in memory and in SQLite (same tables as the Rails engine) |
| `src/Ctx/Program.cs`, `Core.cs`, `Fingerprint.cs` | `harvest` and `fingerprint`; every other command handed to the shared core; the build's fingerprint |

The .NET tool reads code and writes one store file. Everything after that is the shared core in `js/src/`, for both languages (see `docs/one-core.md`):

| File | Job |
|---|---|
| `js/src/harvest.ts`, `parts.ts`, `indexer.ts` | Running the readers, merging their stores, one read of a folder |
| `js/src/boundary.ts`, `linker.ts`, `connections.ts`, `outside.ts` | `boundary.json`, and matching it across and inside repositories |
| `js/src/pages.ts`, `pages-dotnet.ts`, `pages-js.ts` | The Markdown pages |
| `js/src/query.ts`, `ask.ts`, `names.ts`, `search.ts` | `find`, `show`, `code`, `sql`; `callers`, `flow`; how names are said |
| `js/src/serve/`, `briefing.ts` | Retrieval (`resolve`, `slice`, `impact`, `context`, `evidence`, `compare`), its MCP server, and `brief` as a rendering of it |
| `js/src/versions/` | Kept revisions, reading a commit, `compare` and `diff` |
| `js/src/fresh.ts`, `doctor.ts`, `fingerprint.ts`, `help.ts` | The check before each answer; builds and stores checked against each other; the help pages |
