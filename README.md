# Contexus

See how your whole .NET system fits together, and let your AI coding tool see it too.

Contexus reads your code with the C# compiler and writes what it finds into a `.ctx/` folder in the repository:
what each service offers and calls, how the services connect across repositories, and what really runs when a
route or a message is handled. Every fact names its file and line. Nothing leaves your machine.

## Install

```sh
dotnet tool install -g Contexus --prerelease
```

Needs the .NET 8, 9 or 10 SDK and Node.js 22.13 or later: the tool reads .NET code itself, and everything after
that (pages, links, answers, history) is one core shared with the JavaScript version, which runs on Node.js
(docs/one-core.md). A repository that also holds JavaScript or TypeScript is read in the same run.

## Use

```sh
contexus index            # read the repository and write .ctx/
contexus link             # connect it to the other services of the system
contexus find <words>     # find code by what it does: "place order"
contexus brief <route>    # what a route or method does and what depends on it, each fact with file and line
contexus brief <table>    # what reads and changes its rows, and from which routes
contexus brief            # the overview page of the repository
contexus flow <route>     # what happens when a route, method or message runs
contexus callers <name>   # who calls a method (--up: back to the routes)
contexus diff <commit>    # what changed since a commit, as facts: contracts, flows, data, settings
contexus doctor           # which builds are installed, and whether the store was written by them
```

Every command takes `--json`, so AI tools can use it directly. `contexus --help` lists them all.

## What it understands

- Routes, HTTP calls, messages, queues, gRPC and WCF, matched across services and repositories
- Dependency injection, MediatR handlers, EF Core, EF6 and Dapper tables, settings, Docker, Kubernetes, Aspire
- What a route checks before its work: authorization, validators, guard clauses, the error statuses it returns
  and where it stops early
- C# and Visual Basic, from .NET Framework apps (Web Forms, WCF) to .NET 10

## Safe by design

Your program is never run, and nothing goes over the network. No database is opened, no data file is read, and
secrets are masked. The .NET version reads project files as text by default; `contexus index --build` loads them
through MSBuild, as `dotnet build` and IDEs do, which runs the build steps they define and restores packages: use it
only for a repository you trust. What it cannot work out is listed in `.ctx/gaps.md`, so nobody has to guess.

More: [all commands and what it writes](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/details.md) ·
[benchmarks](https://github.com/krishnachaitanyaprod/contexus/tree/main/bench)

## Licence

Apache 2.0, © 2026 Chaitanya Mutyala. See `LICENSE`.
