# Contexus for JavaScript and TypeScript

See how your whole JavaScript or TypeScript system fits together, and let your AI coding tool see it too.

Contexus reads your code with the TypeScript compiler and writes what it finds into a `.ctx/` folder in the
repository: what each service offers and calls, how the services connect across repositories, and what really
runs when a route is handled. Every fact names its file and line. Nothing leaves your machine.

## Install

```sh
npm install -g contexus
```

Needs Node.js 22.13 or later. Or run it once without installing: `npx contexus index`.

A repository that also holds C# or Visual Basic is read in the same run when the .NET tool is installed
(`dotnet tool install -g Contexus --prerelease`; its own command is `contexus-dotnet`, so the two never meet on
the path); without it, that code is said to be not read (docs/one-core.md). The two must be the same version:
upgrade both (`npm install -g contexus`, `dotnet tool update -g Contexus --prerelease`). The first read after an
upgrade reads the code again and says so.

## Use

```sh
contexus index            # read the repository and write .ctx/
contexus link             # connect it to the other services of the system
contexus find <words>     # find code by what it does: "place order"
contexus brief <route>    # a route or function in a few plain sentences, and where each part is
contexus brief <table>    # what adds, changes and deletes its rows, and from which routes and pages
contexus brief            # the whole repository: projects, database, main parts, services, settings
contexus flow <route>     # what happens when a route or function runs
contexus callers <name>   # who calls a function (--up: back to the routes)
contexus show <name>      # everything known about one thing
```

Every command takes `--json`, so AI tools can use it directly. `contexus --help` lists them all.

## Jira and Confluence beside the code (new in preview.4, optional)

Contexus can keep what your Jira issues and Confluence pages say next to what the code does, and answer with both:

```sh
contexus sources sign-in                    # approve read-only access in your browser (Atlassian Cloud)
contexus sources sync                       # read what .ctx/sources.json chooses
contexus retrieve memory about=SHOP-12      # intent, knowledge and history for an issue, a page, a name, a file or a change
```

`.ctx/sources.json` names the site and what to read: projects, single issues, JQL filters, spaces, pages. Documents
are read only through Atlassian's own read tools, kept on this machine outside every repository, and deleted when you
sign out or the access is taken away. What a document says is tied to code only by exact names, paths, routes and
issue keys, and is left out when it has not been synced lately. No model is used.
[How it works](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/knowledge-store.md) ·
[privacy](https://github.com/krishnachaitanyaprod/contexus/blob/main/docs/privacy.md)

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
