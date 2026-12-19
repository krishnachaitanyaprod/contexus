# What Contexus has to handle

Every case a real project can throw at the tool, how the sandbox checks it, and when it gets built.
A case counts as handled only when a sandbox run shows it on real projects.

**Status:** ok = the sandbox shows it works · gap = the sandbox shows it fails · not checked = no sandbox check yet

## Where we are

| Group | What | State |
|---|---|---|
| 1 | Close out what is built: help, reader fixes, `brief`, Prisma tables | tests pass; sandbox clean (60 runs); commit waiting for a go |
| 2 | Out-of-date answers, and the sandbox checks that go with them | next |
| 3 | Privacy checks, then databases | after 2 |
| 4 | Re-read only what changed | after 3 |
| 5 | `brief` for .NET | after 4 |
| 6 | Smaller reader gaps | in between, when a run shows one matters |

Each group ends with a sandbox run and a commit. A problem a run finds is fixed inside the group that caused it.

## How each group is built

Every gap goes the same way: a sandbox check that fails first, then the fix, then a run that shows the check passing.

**2. Out-of-date answers**
- Every command first compares the code with the last read. It compares the commit, then git's own fingerprint of each file, so nothing is read. Without git, it compares file sizes and times.
- If something changed and the last full read took under about 5 s, the tool reads again, then answers.
- If the project is bigger, it answers with one line on top. That line says how many files changed and names any file in this answer that is among them.
- A new store is written beside the old one and swapped in one step. A question asked during a refresh gets the old store or the new one, never half of each. A lock keeps two refreshes from running at once.
- A store from another version of the tool is read again in full. A file with conflict markers is skipped and listed in `gaps.md`. A Node version that is too old gets a clear message.
- Sandbox: change-then-ask on every project.
- Answer keys. For about 20 questions, write down the facts a right answer must have, each with its `file:line`, and the things it must not claim (what is only known when the app runs must be said as unknown, never guessed).
  - Keys are written from the source code, never from the tool's output, so a mistake the tool makes cannot become the expected answer.
  - Most questions come from projects `brief` was not tuned on; umami, taxonomy, remix-indie-stack and cal.com were used for tuning.
  - A run reports each missing fact and each wrong claim.

**3. Privacy, then databases**
- First, a privacy project with planted fake values: patient numbers, e-mails and names in `.env`, settings, `.sql` inserts, a SQLite file, JSON and CSV fixtures, and comments. After indexing and every query, not one planted value may appear. Indexing and queries also run with the network blocked. Both checks stay in every run after that.
- `.sql` files: a reader for the text, with no database involved.
  - `CREATE TABLE` gives columns, types, keys, and relations, including rows deleted with their parent.
  - `ALTER` updates them, and migrations are applied in folder order.
  - Views and procedures give their name and the tables they read and change.
  - `INSERT` gives only "fills table X"; everything after `VALUES` is dropped.
  - It covers Postgres, MySQL, SQL Server and SQLite. What it cannot follow goes to `gaps.md`.
- Prisma: fields, keys and `@relation` give columns and relations. `onDelete: Cascade` lets `brief` say which rows go with a deleted one.
- Other libraries go in order of how many sandbox projects use them: Mongoose, TypeORM, Knex, Drizzle, then Kysely, Sequelize and MikroORM. Packages are never installed, so each library is known by its import and the shape of the call, for example `model('User', …)`, `@Entity('users')`, `knex('users')` or `pgTable('users', …)`. The method name says read or change.
- Database files are never opened. They are listed in `gaps.md` as holding data.
- A schema that is only in the database: you export the structure with the database's own tool, such as `pg_dump --schema-only`, `mysqldump --no-data`, `sqlite3 app.db .schema`, or SQL Server's schema-only script, and pass the file to `contexus index`. The same `.sql` reader takes it, and the tool never sees a password or a row. A live connection only if this proves not enough, and then only when asked: the address comes from an environment variable and is never saved, it reads the catalog in a read-only session, and it says what it will read before it reads.
- Sandbox: a coverage check per project compares the database libraries and `.sql` files it has with the tables found. A library used with no tables found shows up as a gap by itself.

**4. Re-read only what changed**
- Git names the changed files. The store's own facts name the files that depend on them, such as the callers of a changed function.
- Only those files are read. TypeScript loads them and what they import, not the whole project.
- Then the project-wide matching (calls to routes, pages, tables) is redone from the stored facts.
- .NET does the same by project: a changed project, plus the projects that use it when what it offers changed.
- Proven by replaying 50 commits of 10 projects: after every commit, the partial update must equal a full read.

**5. `brief` for .NET**: the same sentences and the same list. The facts are already there (`flow`, tables), so only the wording part is new. Checked with written-down answers on eshoponweb, kavita and bitwarden.

**6. Smaller gaps**
- tRPC procedures as routes.
- Next.js server actions called from forms.
- GraphQL resolvers.
- Forms in Pug and EJS: only the address and the method.
- Queues and scheduled jobs.
- A route with no noun takes it from its handler: `POST /api/cancel` runs `handleCancelBooking`, so its title is "Cancel a booking".

## Code that changes after it was read

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| A file is edited, then a question is asked | change a file in each project, ask about it | **gap**: answers come silently from the old read | 2 |
| New commits arrive by pull, or by switching branch, rebase or reset | move each project to another commit, ask | **gap** | 2 |
| The commit that was read no longer exists (rebased away) | compare git's per-file fingerprints instead | not checked | 2 |
| Files hold conflict markers after a failed merge | plant markers, index and ask | not checked | 2 |
| Two questions at once while one refreshes the store (an agent) | run a query during an index | not checked | 2 |
| The store was written by an older version of the tool | index with the published version, ask with the new one | not checked | 2 |
| The folder is not a git repository | copy a project without `.git` | not checked | 2 |
| A shallow clone | the sandbox clones are shallow | ok | 1 |
| Re-reading only what changed gives exactly what a full read gives | replay the last 50 commits of 10 projects | not built | 4 |
| A huge change (an old release, a package upgrade) | same replay, falls back to a full read | not built | 4 |

## Databases

Of the 70 sandbox projects, 53 use a database.

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Prisma: tables and the code that reads and changes them | table counts | ok: 10 projects | 1 |
| Prisma: columns, keys, relations, rows deleted with their parent | compare with the schema files | **gap** | 3 |
| Entity Framework: tables, columns, relations, migrations | table counts | ok: 19 projects | 1 |
| Mongoose (7 projects), TypeORM, Knex, Drizzle (4 each), Kysely, Sequelize, MikroORM (5 in all) | coverage check: what the project uses vs tables found | **gap**: no tables | 3 |
| LinqToDB (.NET) | same | **gap**: 1 table in nopcommerce | 3 |
| SQL written inside the code (pg, postgres.js, Dapper) | same | .NET partly; JS not checked | 3 |
| Schema scripts and migrations in `.sql` files (21 projects) | coverage check | **gap**: not one `.sql` file is read | 3 |
| Stored procedures and views in `.sql` (bitwarden has hundreds) | same | **gap** | 3 |
| Scripts that insert data (12 projects) | only "fills table X" may come out, never a value | not built | 3 |
| Database files committed in the repo (`.sqlite`, `.db`: 2 projects) | never opened; listed in `gaps.md` | not checked | 3 |
| Mongo collections, Redis keys | coverage check | .NET has cache keys; JS not checked | 3 |
| The schema lives only in the database (database-first apps, older company apps, Directus content) | a test project whose schema is only in a database; the open-source projects all keep theirs in the repo, so the sandbox cannot see this case today | **gap** | 3: a schema file you export; a live connection only if that is not enough |

## Privacy

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Secrets and personal data in code and settings are masked | scan of every `.ctx` | ok: 0 hits in 145 runs | 1 |
| Planted fake patient data and secrets (in `.env`, settings, `.sql` inserts, a `.db` file, JSON and CSV fixtures, comments) never reach `.ctx` or an answer | plant marked values, search for them | not built | 3, before any `.sql` is read |
| Nothing goes over the network while indexing or answering | run with the network blocked | not checked | 3 |
| A link in the repository that points outside it (to `~/.ssh`, say), a very large file, a file named like a secrets file | plant them in the privacy project | not checked | 3 |

## Answers people read (`brief`)

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| A route: the page that sends it, its checks, tables, settings | read by hand on umami, taxonomy, remix, cal.com | ok | 1 |
| Answers have the facts a right answer needs, and claim nothing the code does not show | answer keys written from the source, mostly on projects `brief` was not tuned on | not built | 2 |
| A fact the reader inferred (a call matched only by the end of its address) reads as a guess, not as a certainty | answer keys | **gap**: it reads as certain | 2 |
| A list that is cut says how many there are in all ("15 of 40") | check the output of every command | not checked | 2 |
| A function, an ambiguous name, a name that is not there | same | ok, ok, not checked | 2 |
| Background jobs, queues, scheduled jobs, incoming webhooks | same | not checked | 6 |
| Next.js server actions, tRPC, GraphQL | same | **gap**: tRPC is not read as a route | 6 |
| Forms in Pug, EJS or Handlebars templates | same | **gap** | 6 |
| A route with no noun in its path ("Cancel") | same | **gap**: a bare title | 6 |
| `brief` in the .NET tool | same answers, .NET projects | not built | 5 |

## Projects and setup

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Monorepos with workspaces (cal.com, formbricks, n8n) | every run | ok | 1 |
| A repository with both .NET and JavaScript | the guard check | ok | 1 |
| Very big projects: memory and time | every run | watch: formbricks uses 3.1 GB; orchardcore (.NET) takes 9.5 min | 4 |
| A Node version too old for the store | run with an older Node | not checked | 2 |
| Windows paths | no Windows machine in the sandbox | not checked | later |
| Routes or calls a project is known to have but the tool missed | `expect` in projects.json | **gap**: express has no routes; squidex and umbraco (JS) have no calls | 6 |

## Teams and other repositories

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| `link` matches calls to the services that answer them | link runs | ok | 1 |
| A linked repository changed since it was fetched | link twice across a change | not checked | 6 |
| Pages committed by a teammate | decision for later: they would have to be refreshed at commit time | open | later |
