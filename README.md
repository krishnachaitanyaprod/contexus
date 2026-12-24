# Contexus

See how your whole .NET system fits together, and let your AI coding tool see it too.

Contexus reads your code with the C# compiler and writes what it finds into a `.ctx/` folder in the repository:
what each service offers and calls, how the services connect across repositories, and what really runs when a
route or a message is handled. Every fact names its file and line. Nothing leaves your machine.

## Install

```sh
dotnet tool install -g Contexus --prerelease
```

The command it installs is `contexus-dotnet`. Needs the .NET 8, 9 or 10 SDK and Node.js 22.13 or later: the tool reads .NET code itself, and everything after
that (pages, links, answers, history) is one core shared with the JavaScript version, which runs on Node.js
(docs/one-core.md). A repository that also holds JavaScript or TypeScript is read in the same run.

## Use

```sh
contexus-dotnet index            # read the repository and write .ctx/
contexus-dotnet link             # connect it to the other services of the system
contexus-dotnet find <words>     # find code by what it does: "place order"
contexus-dotnet brief <route>    # what a route or method does and what depends on it, each fact with file and line
contexus-dotnet brief <table>    # what reads and changes its rows, and from which routes
contexus-dotnet brief            # the overview page of the repository
contexus-dotnet flow <route>     # what happens when a route, method or message runs
contexus-dotnet callers <name>   # who calls a method (--up: back to the routes)
contexus-dotnet diff <commit>    # what changed since a commit, as facts: contracts, flows, data, settings
contexus-dotnet doctor           # which builds are installed, and whether the store was written by them
```

Every command takes `--json`, so AI tools can use it directly. `contexus-dotnet --help` lists them all.

The same commands are in the npm package, as `contexus` (`npm install -g contexus`). The two can be installed
together: `contexus` then reads C# through this tool, and both must be the same version. Upgrade with
`dotnet tool update -g Contexus --prerelease`; the first read after an upgrade reads the code again and says so.

## Jira and Confluence beside the code (new in preview.4, optional)

Contexus can keep what your Jira issues and Confluence pages say next to what the code does, and answer with both:

```sh
contexus-dotnet sources sign-in                    # approve read-only access in your browser (Atlassian Cloud)
contexus-dotnet sources sync                       # read what .ctx/sources.json chooses
contexus-dotnet retrieve memory about=SHOP-12      # intent, knowledge and history for an issue, a page, a name, a file or a change
```

`.ctx/sources.json` names the site and what to read: projects, single issues, JQL filters, spaces, pages. Documents
are read only through Atlassian's own read tools, kept on this machine outside every repository, and deleted when you
sign out or the access is taken away. What a document says is tied to code only by exact names, paths, routes and
issue keys, and is left out when it has not been synced lately. No model is used.
[How it works](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/knowledge-store.md) ·
[privacy](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/privacy.md)

## What it understands

- Routes, HTTP calls, messages, queues, gRPC and WCF, matched across services and repositories
- Dependency injection, MediatR handlers, EF Core, EF6 and Dapper tables, settings, Docker, Kubernetes, Aspire
- What a route checks before its work: authorization, validators, guard clauses, the error statuses it returns
  and where it stops early
- C# and Visual Basic, from .NET Framework apps (Web Forms, WCF) to .NET 10

## Safe by design

Your program is never run, and reading code sends nothing over the network (the one thing that does use the
network is `sources`, when you set it up: it reads from Atlassian and sends nothing of yours). No database is opened, no data file is read, and
secrets are masked. The .NET version reads project files as text by default; `contexus-dotnet index --build` loads them
through MSBuild, as `dotnet build` and IDEs do, which runs the build steps they define and restores packages: use it
only for a repository you trust. What it cannot work out is listed in `.ctx/gaps.md`, so nobody has to guess.

More: [all commands and what it writes](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/details.md) ·
[benchmarks](https://github.com/krishnachaitanyaprod/contexus/tree/main/bench)

## Licence

Apache 2.0, © 2026 Chaitanya Mutyala. See `LICENSE`.
