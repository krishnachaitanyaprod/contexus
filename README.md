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

## What it does

- **Reads your code into facts.** Routes, calls between services, messages and jobs, the tables each route reads
  and changes, settings, and the checks a route makes before its work. C#, Visual Basic, JavaScript and
  TypeScript. Every fact names its file and line.
- **Answers the questions a change raises.** What runs when this route is called? What depends on this function?
  Which routes reach this table? Which tests relate to it? What is left unresolved?
- **Connects repositories.** The `link` command matches the calls one service makes to the routes and messages
  another serves, so a question does not stop at the edge of one repository.
- **Remembers earlier states of the code.** The facts of earlier commits are kept, and two states are compared as
  facts: which contracts, tables, flows, checks and settings changed.
- **Adds Jira and Confluence (optional).** What an issue asks for, what a page says and how both changed, tied to
  the code they name, each with its address and version.
- **Says what it does not know.** Before every answer the code is checked against the last read. A stale answer, a
  document not synced lately and anything it saw and could not work out are said to be so, never passed off as fact.
  It does not see everything: see "How complete it is" below.
- **Stays on your machine.** No model, no Contexus account, no hosted service. Your program is never run.

### The tools your agent gets

| Tool | What it answers |
|---|---|
| `status` | What the memory is of, and whether the code changed since it was read |
| `context` | The facts that matter for a task: the code named or changed, what starts it, what it does, who uses it, related tests |
| `impact` | What depends on one thing, for a change to it: users, routes, jobs, tests, other repositories |
| `slice` | Everything that happens from one way in (a route, job, event or method), step by step |
| `neighbours` | What one thing calls, reads, writes and serves, and what does that to it |
| `resolve` | What a name stands for; every candidate when it fits several |
| `evidence` | The source lines a fact was read from, and whether the file changed since |
| `compare` | What differs between two commits, or a commit and the files as they are, as facts |
| `revisions` | Which earlier states of the code are kept |
| `memory` | What is known about one thing: intent (issues), knowledge (code, pages) and history (commits, earlier versions) |

## Set up with your agent

Nothing has to be installed first. Pick the line for your repository:

| Your repository holds | The command (`CMD` below) | Needs |
|---|---|---|
| JavaScript or TypeScript | `npx -y contexus@1.0.0-preview.7` | Node.js 22.13 or later |
| C# or Visual Basic, with or without JavaScript | `dnx Contexus@1.0.0-preview.7 -y --` | the .NET 10 SDK, and Node.js 22.13 or later |

Then, in the repository:

```sh
CMD init                                              # reads the code once and writes .ctx/
claude mcp add --scope project contexus -- CMD mcp    # Claude Code
codex mcp add contexus -- CMD mcp                     # Codex
```

For example, for a TypeScript repository and Claude Code:

```sh
npx -y contexus@1.0.0-preview.7 init
claude mcp add --scope project contexus -- npx -y contexus@1.0.0-preview.7 mcp
```

Any other agent that takes MCP servers is given the same thing as an entry:

```json
{ "mcpServers": { "contexus": { "command": "npx", "args": ["-y", "contexus@1.0.0-preview.7", "mcp"] } } }
```

```json
{ "mcpServers": { "contexus": { "command": "dnx", "args": ["Contexus@1.0.0-preview.7", "-y", "--", "mcp"] } } }
```

The agent starts the server in the repository's folder and gets the ten tools above. Your program is never run, and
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
       "sync": { "freshness_minutes": 60 } } }
   ```

   Every list is optional: a project, single issues, a JQL filter, a space, a page, a page with the pages under it.

2. Sign in and read them, with the same command you set up with (`CMD` below):

   ```sh
   CMD sources sign-in      # opens your browser; approve read-only access. It then asks once whether
                            # documents are synced by themselves before a question (--auto-sync says yes)
   CMD sources sync         # reads what sources.json chooses
   CMD sources status       # who is signed in, what is held, when each choice last synced
   ```

3. Ask. Your agent now has the `memory` tool: the intent, knowledge and history of an issue, a page, a name, a file
   or a change, each line with its address, version and basis. From a terminal: `CMD retrieve memory about=SHOP-12`.

Documents are kept on this machine, outside every repository, once for the account: repositories that read the same
site share them, and a sync from one never removes what another chose. They are deleted when you sign out
(`CMD sources sign-out`) or when a sync finds the access taken away. A reply says when the documents were last read
and does not call them current unless a sync has just compared them with the source; documents not synced within
`freshness_minutes` are left out and said to be. With automatic sync on (your answer at sign-in, kept as
`"sync": { "auto": true }`), a question first syncs what is older than that; a file that does not say stays off. No model is used: a document is tied to code only by
exact names, paths, routes and issue keys.
[How it works](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/knowledge-store.md) · [privacy, and how soon a removal of access is noticed](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/privacy.md)

### Documents without code

*Not in 1.0.0-preview.7: from the next release.* A folder that has `.ctx/sources.json` and no code that was read (a
planning or architecture workspace, a repository before its first source file, one never indexed) is answered from
its documents alone. Steps 1 to 3 above are all it takes: there is nothing to index and no other setting.

- Every reply starts with `revision: none. CODE CONTEXT IS UNAVAILABLE` (in JSON, `revision.code` is
  `"unavailable"`). It holds no code fact and no tie to code, and that says nothing about the code: it was not
  looked at, even where the folder has some.
- `CMD status` says, each on its own line, whether the code was read, whether the documents are answered, and which
  choices are not confirmed current.
- Scopes, the signed-in account, freshness, `at=` and evidence work as they do beside code. `rev=` answers only a
  commit already read and kept; nothing is written under `.ctx`.
- It finds what the synced documents say by their words, as last synced. It is not a live search of your site.
- When there is code, `CMD index` reads it. From the next question the same documents are answered beside it and
  tied to it; nothing is configured or synced again. A code store that is damaged or unreadable is an error as
  before, never answered from documents alone.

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

In .NET code:

- C# and Visual Basic, from .NET Framework apps (Web Forms, WCF) to .NET 10
- Routes, HTTP calls, messages, queues, gRPC and WCF, matched across services and repositories
- Dependency injection, MediatR handlers, EF Core, EF6 and Dapper tables, settings, Docker, Kubernetes, Aspire
- What a route checks before its work: authorization, validators, guard clauses, the error statuses it returns
  and where it stops early

In JavaScript and TypeScript code:

- ES modules and CommonJS, JSX, the script blocks of Vue and Svelte files, and monorepos (npm, yarn and pnpm
  workspaces, Nx, Turborepo, Lerna)
- Routes served by Express, Koa, Hono, Fastify, NestJS, Next.js, SvelteKit, Nuxt, Remix, React Router and Medusa
- HTTP calls made with fetch, axios and other clients, matched to the routes that answer them
- Tables read and changed through Prisma, TypeORM, Sequelize, Mongoose, Drizzle, MikroORM, Objection, Knex, Kysely
  and `.sql` files
- Middleware, guards and validation rules, the events and jobs a route starts, and settings from `process.env`

Both write the same `.ctx/`, so the .NET and JavaScript services of one system are connected with each other.

## How complete it is

Contexus reads the ways of writing code that it knows. Code written another way is missing from its answers, and
not always with a gap that says so. An answer is what the reader found: it is not proof that nothing else reads a
table or calls a function. Every answer about what code does says this.

Measured in December 2026 against answer keys written from the source of 19 public repositories (10 used to find
and correct defects, 9 read only afterwards):

| | The 10 used for corrections | The 9 read afterwards |
|---|---|---|
| Routes found | 182 of 227 (80%) | 209 of 229 (91%) |
| Table reads found, per route | 145 of 215 (67%) | 168 of 186 (90%) |
| Table writes found, per route | 91 of 143 (64%) | 97 of 102 (95%) |

A route that was found cited the right file and line in 179 of 182 cases. The numbers differ much between
repositories: several are complete, and four of the first ten have almost no tables, because their handlers are
reached in a way the reader does not follow. Nineteen repositories are a sample, not a promise for yours.
[What is measured, the limits it was tested within, and what is not read](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/details.md#measured-accuracy-and-tested-limits).

## Safe by design

Your program is never run, and reading code sends nothing over the network (the one thing that does use the
network is `sources`, when you set it up: it reads from Atlassian and sends nothing of yours). No database is opened, no data file is read, and
secrets and personal data are masked: in the pages, in the store and in the lines of code an answer shows (the files
themselves are not changed). `.env` files give only the names of their settings. For .NET settings files
(`appsettings.json` and the like) a value is shown when it is not a secret, such as a retry count or a service address;
passwords, keys, tokens and the secret part of a connection string are shown as `[masked]`. The .NET version reads project files as text by default; `contexus-dotnet index --build` loads them
through MSBuild, as `dotnet build` and IDEs do, which runs the build steps they define and restores packages: use it
only for a repository you trust. What it sees and cannot work out is listed in `.ctx/gaps.md`; what it does not follow at all is not listed there (see "How complete it is").

More: [all commands and what it writes](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/details.md) ·
[benchmarks](https://github.com/krishnachaitanyaprod/contexus/tree/main/bench)

## Licence

Apache 2.0, © 2026 Chaitanya Mutyala. See `LICENSE`.
