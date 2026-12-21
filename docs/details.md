# Contexus in detail

The short version is in the [README](../README.md). This page has the rest.

## Commands

```sh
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
```

Every question takes `--json`, for tools, and `--project <name, folder or project file>` when the same name is in several projects.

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

Nothing the repository defines is run, and nothing goes over the network: project files and sources are read as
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
its code, and with your own git access), and matches its routes and messages with this repository's. A folder on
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

Not yet: F#, an MCP server, the plugin. Checked with an answer key: see [bench/](../bench/).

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
