# Contexus

![Contexus](https://raw.githubusercontent.com/krishnachaitanyaprod/contexus/main/assets/contexus-icon-128.png)

<!-- mcp-name: io.github.krishnachaitanyaprod/contexus -->

A project memory bank for your AI coding agent, served over MCP.

Contexus reads your repository with the C# and TypeScript compilers and keeps what it finds as facts: what each
service offers and calls, what runs when a route is handled, which tables it touches, how services connect across
repositories. It can add what your Jira issues and Confluence pages say about that code. Your agent asks through
MCP and gets answers that name their file and line, or their document and version. Everything is kept on your
machine; no model, account or hosted service is needed.

It ships as two packages that hold the same server: **npm** (`contexus`) and **NuGet** (`Contexus`).

## Set up with your agent

Nothing has to be installed first. Pick the line for your repository:

| Your repository holds | The command (`CMD` below) | Needs |
|---|---|---|
| JavaScript or TypeScript | `npx -y contexus@1.0.0-preview.4` | Node.js 22.13 or later |
| C# or Visual Basic, with or without JavaScript | `dnx Contexus@1.0.0-preview.4 -y --` | the .NET 10 SDK, and Node.js 22.13 or later |

Then, in the repository:

```sh
CMD init                                              # reads the code once and writes .ctx/
claude mcp add --scope project contexus -- CMD mcp    # Claude Code
codex mcp add contexus -- CMD mcp                     # Codex
```

For example, for a TypeScript repository and Claude Code:

```sh
npx -y contexus@1.0.0-preview.4 init
claude mcp add --scope project contexus -- npx -y contexus@1.0.0-preview.4 mcp
```

Any other agent that takes MCP servers is given the same thing as an entry:

```json
{ "mcpServers": { "contexus": { "command": "npx", "args": ["-y", "contexus@1.0.0-preview.4", "mcp"] } } }
```

```json
{ "mcpServers": { "contexus": { "command": "dnx", "args": ["Contexus@1.0.0-preview.4", "-y", "--", "mcp"] } } }
```

The agent starts the server in the repository's folder. It gets ten tools, among them `status` (what the memory is
of, and whether the code changed since), `context`, `impact`, `evidence` and `memory`. Before every answer
the code is checked against the last read, so a stale answer is said to be one. Your program is never run, and
reading code sends nothing anywhere.

### What each package needs, and when you need both

- **npm alone** reads JavaScript and TypeScript. It needs only Node.js.
- **NuGet alone** reads C# and Visual Basic, and JavaScript and TypeScript in the same run. It needs the .NET SDK
  (8, 9 or 10) to read .NET code and Node.js to answer: the answering part is the same code as the npm package and
  runs on Node.js. `dnx` comes with the .NET 10 SDK; with .NET 8 or 9, install the tool (below).
- **Both** are needed only if you want the npm command (`contexus`, or `npx`) to read C# too: it then finds the .NET
  tool when that is installed with `dotnet tool install -g`. The two must be the same version.
- Contexus installs no runtime. When Node.js or the .NET reader is missing, it says so and what to install.

## Jira and Confluence beside the code (optional)

The memory can also hold what your Jira issues and Confluence pages say, tied to the code they name. Atlassian Cloud
only; access is read-only and you approve it in your own browser.

1. Say what to read, in `.ctx/sources.json` in the repository (it holds no content and no secret):

   ```json
   { "atlassian": { "site": "https://<your-site>.atlassian.net",
       "jira": { "projects": ["SHOP"], "issues": ["OPS-12"], "jql": ["project = PAY AND labels = checkout"] },
       "confluence": { "spaces": ["ENG"], "pages": ["123456", { "id": "345678", "children": true }] },
       "sync": { "auto": false, "freshness_minutes": 60 } } }
   ```

   Every list is optional: a project, single issues, a JQL filter, a space, a page, a page with the pages under it.

2. Sign in and read them, with the same command you set up with (`CMD` below):

   ```sh
   CMD sources sign-in      # opens your browser; approve read-only access
   CMD sources sync         # reads what sources.json chooses
   CMD sources status       # who is signed in, what is held, when each choice last synced
   ```

3. Ask. Your agent now has the `memory` tool: the intent, knowledge and history of an issue, a page, a name, a file
   or a change, each line with its address, version and basis. From a terminal: `CMD retrieve memory about=SHOP-12`.

Documents are kept on this machine, outside every repository, and deleted when you sign out (`CMD sources sign-out`)
or when a sync finds the access taken away. Documents not synced within `freshness_minutes` are left out of replies
and said to be; `"auto": true` syncs before a question instead. No model is used: a document is tied to code only by
exact names, paths, routes and issue keys.
[How it works](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/knowledge-store.md) · [privacy, and how soon a removal of access is noticed](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/privacy.md)

## Install as a command instead

```sh
dotnet tool install -g Contexus --prerelease     # the command is contexus-dotnet
npm install -g contexus@next                     # the command is contexus
```

With a command installed, `contexus-dotnet init --agent claude-code --agent codex` (or `contexus init …`) reads the
repository and adds the server to the agent's own file for the project. The same questions can be asked from a
terminal:

```sh
contexus-dotnet index            # read the repository and write .ctx/
contexus-dotnet link             # connect it to the other services of the system
contexus-dotnet find <words>     # find code by what it does: "place order"
contexus-dotnet brief <route>    # what a route or method does and what depends on it, each fact with file and line
contexus-dotnet brief <table>    # what reads and changes its rows, and from which routes
contexus-dotnet flow <route>     # what happens when a route, method or message runs
contexus-dotnet callers <name>   # who calls a method (--up: back to the routes)
contexus-dotnet diff <commit>    # what changed since a commit, as facts: contracts, flows, data, settings
contexus-dotnet doctor           # which builds are installed, and whether the store was written by them
```

Every command takes `--json`. `contexus-dotnet --help` lists them all; the npm command `contexus` has the same ones.
Upgrade with `dotnet tool update -g Contexus --prerelease` and `npm install -g contexus@next`; the first read after
an upgrade reads the code again and says so.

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
