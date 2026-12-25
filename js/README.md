# Contexus

![Contexus](https://raw.githubusercontent.com/krishnachaitanyaprod/contexus/main/assets/contexus-icon-128.png)

A project memory bank for your AI coding agent, served over MCP.

Contexus reads your JavaScript or TypeScript repository with the TypeScript compiler and keeps what it finds as
facts: what each service offers and calls, what runs when a route is handled, which tables it touches, how services
connect across repositories. It can add what your Jira issues and Confluence pages say about that code. Your agent
asks through MCP and gets answers that name their file and line, or their document and version. Everything is kept
on your machine; no model, account or hosted service is needed.

## Set up with your agent

Nothing has to be installed first; it needs Node.js 22.13 or later. In the repository:

```sh
npx -y contexus@1.0.0-preview.4 init                                              # reads the code once and writes .ctx/
claude mcp add --scope project contexus -- npx -y contexus@1.0.0-preview.4 mcp    # Claude Code
codex mcp add contexus -- npx -y contexus@1.0.0-preview.4 mcp                     # Codex
```

Any other agent that takes MCP servers is given the same thing as an entry:

```json
{ "mcpServers": { "contexus": { "command": "npx", "args": ["-y", "contexus@1.0.0-preview.4", "mcp"] } } }
```

The agent starts the server in the repository's folder. It gets ten tools, among them `status` (what the memory is
of, and whether the code changed since), `context`, `impact`, `evidence` and `memory`. Before every answer
the code is checked against the last read, so a stale answer is said to be one. Your program is never run, and
reading code sends nothing anywhere.

### A repository that also holds C# or Visual Basic

This package reads JavaScript and TypeScript. .NET code is read by the NuGet package `Contexus`, which holds the same
server and reads both in one run: with the .NET 10 SDK, use `dnx Contexus@1.0.0-preview.4 -y --` in place of
`npx -y contexus@1.0.0-preview.4` above. Or install it (`dotnet tool install -g Contexus --prerelease`; its command is
`contexus-dotnet`) and this package finds it and reads the C# through it; the two must be the same version. Without
it, the .NET code is said to be not read. Contexus installs no runtime.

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

2. Sign in and read them, with the same command you set up with (`CMD` is `npx -y contexus@1.0.0-preview.4`, or `contexus` when installed):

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
npm install -g contexus@next     # the command is contexus
```

`contexus init --agent claude-code --agent codex` then reads the repository and adds the server to the agent's own
file for the project. The same questions can be asked from a terminal:

```sh
contexus index            # read the repository and write .ctx/
contexus link             # connect it to the other services of the system
contexus find <words>     # find code by what it does: "place order"
contexus brief <route>    # a route or function in a few plain sentences, and where each part is
contexus brief <table>    # what adds, changes and deletes its rows, and from which routes and pages
contexus flow <route>     # what happens when a route or function runs
contexus callers <name>   # who calls a function (--up: back to the routes)
contexus show <name>      # everything known about one thing
```

Every command takes `--json`. `contexus --help` lists them all. The first read after an upgrade reads the code again
and says so.

## What it understands

- TypeScript and JavaScript, ES modules and CommonJS, JSX, and the script blocks of Vue and Svelte files
- Routes served by Express, Koa (koa-router), Hono, Fastify, NestJS, Next.js, SvelteKit, Nuxt, Remix,
  React Router and Medusa
- HTTP calls made with fetch, axios, Angular's HttpClient, jQuery, ky, got, superagent and ofetch, also through
  your own helpers and generated API clients, and by forms and links in server templates, matched to the routes
  that answer them, in this repository and across repositories
- Tables read and changed through Prisma, TypeORM, Sequelize, Mongoose, Drizzle, MikroORM, Objection, Knex,
  Kysely and `.sql` files, with the rows the database deletes along with them
- What a route checks before its work (middleware, guards, validation rules) and where it stops early; the events
  and jobs it starts, and the mail and other outside services it uses
- Settings read from `process.env`, `import.meta.env`, NestJS `ConfigService` and config or env objects built from
  them, and set in `.env` files
- Monorepos: npm, yarn and pnpm workspaces, Nx, Turborepo and Lerna

It writes the same `.ctx/` as the .NET version, so `contexus link` connects JavaScript and .NET services
of one system.

## Safe by design

The code is read in memory and never run. Nothing is installed, no database is opened, and no data file is
read. Reading code sends nothing over the network; only `sources`, when you set it up, reads from Atlassian. Secrets and personal data are masked, and `.env` files give only the names of their settings, never the
values. What it cannot work out is listed in `.ctx/gaps.md`, so nobody has to guess.

## Licence

Apache 2.0, © 2026 Chaitanya Mutyala. See `LICENSE`.
