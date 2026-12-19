# What Contexus has to handle

Every case a real project can throw at the tool, how the sandbox checks it, and when it gets built.
A case counts as handled only when a sandbox run shows it on real projects.

**Status:** ok = the sandbox shows it works · gap = the sandbox shows it fails · not checked = no sandbox check yet

## Where we are

| Group | What | State |
|---|---|---|
| 1 | Close out what is built: help, reader fixes, `brief`, Prisma tables | committed |
| 2 | Out-of-date answers, answer keys, and the sandbox checks that go with them | committed; sandbox clean (85 runs), change-then-ask 83/83 |
| 3 | `brief` finds what a right answer has, measured by the answer keys | next |
| 4 | Privacy checks, then databases | after 3 |
| 5 | Re-read only what changed | after 4 |
| 6 | `brief` for .NET | after 5 |
| 7 | Smaller reader gaps | in between, when a run shows one matters |

Each group ends with a sandbox run and a commit. A problem a run finds is fixed inside the group that caused it.

## How each group is built

Every gap goes the same way: a sandbox check that fails first, then the fix, then a run that shows the check passing.

**2. Out-of-date answers** (built)
- Every answer first compares the code with the last read. Git names the files that may differ from the commit read: changed since it, not in git, or uncommitted when it was read. Only those are fingerprinted. Without git, or when that commit is gone, every file is fingerprinted. Project files and `.env` files count too; a `.env` file counts by its names only, never its values.
- If something changed and the last read took 5 s or less, the JS tool reads again, then answers. Otherwise, and always in the .NET tool (every .NET read in the sandbox takes over 6 s, and a read can restore packages), the answer comes with a note: how many files changed, and which of them this answer uses. `--json` gets the same as a `changed_since_read` field.
- Each read writes a store of its own beside the old one and swaps it in one step, so a question asked meanwhile gets the old store or the new one, never half of each. A lock keeps two reads from running at once.
- A store from another version of the tool is named in the note. A file with conflict markers is read, and listed in `gaps.md`. A Node version that is too old gets a clear message.
- Sandbox: change-then-ask on every project. A function is added to a file, the tool is asked for it, then the file is restored and the tool is asked again.
- Answer keys: 32 questions on 7 projects, each with the facts a right answer must have, each with its `file:line`, and the things it must not claim.
  - Keys are written from the source code by a separate agent, never from the tool's output, so a mistake the tool makes cannot become the expected answer. They are graded with no model: a fact is found when its name is in the answer.
  - The first result: 29 of 32 questions answered, 34% of facts found, 0 wrong claims. Checks are the weakest part (9%). That becomes group 3. The 7 projects become tuning projects, so the next keys come from projects not looked at while fixing.

**3. `brief` finds what a right answer has**: measured by the answer keys.
- Checks: NestJS `@UseGuards` and middleware set in a module, Express and Koa middleware written as a call (`auth()`, `rateLimiter(...)`) or a property (`auth.required`), wrappers around a handler (`withApiWrapper`), and more check names (authenticate, guard, throttle, policy). A check inside the handler (`if (!user) throw`) counts too.
- The page that sends a request when the address is built in steps (outline's stores), settings, and outside services.
- tRPC and ts-rest routes, which 3 of the 32 questions are about.
- Then new keys from other projects, written before any fix, to show the gain holds on code the fixes never saw.

**4. Privacy, then databases**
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

**5. Re-read only what changed**
- Git names the changed files. The store's own facts name the files that depend on them, such as the callers of a changed function.
- Only those files are read. TypeScript loads them and what they import, not the whole project.
- Then the project-wide matching (calls to routes, pages, tables) is redone from the stored facts.
- .NET does the same by project: a changed project, plus the projects that use it when what it offers changed.
- Proven by replaying 50 commits of 10 projects: after every commit, the partial update must equal a full read.

**6. `brief` for .NET**: the same sentences and the same list. The facts are already there (`flow`, tables), so only the wording part is new. Checked with written-down answers on eshoponweb, kavita and bitwarden.

**7. Smaller gaps**
- Next.js server actions called from forms.
- GraphQL resolvers.
- Forms in Pug and EJS: only the address and the method.
- Queues and scheduled jobs.
- A route with no noun takes it from its handler: `POST /api/cancel` runs `handleCancelBooking`, so its title is "Cancel a booking".

## Code that changes after it was read

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| A file is edited, then a question is asked | change a file in each project, ask about it, undo, ask again | ok: 83 of 83 runs; the check alone takes a median 292 ms | 2 |
| New commits arrive by pull, or by switching branch, rebase or reset | a test project: commit on a branch, ask, switch back, ask (the sandbox clones have one commit) | ok in the tests | 2 |
| The commit that was read no longer exists (rebased away) | a test project: every file is fingerprinted instead | ok in the tests | 2 |
| Files hold conflict markers after a failed merge | plant markers, index and ask | ok in the tests: read, and listed in `gaps.md` | 2 |
| Two questions at once while one refreshes the store (an agent) | run queries during an index | ok in the tests | 2 |
| The store was written by an older version of the tool | a store marked with another version | ok in the tests: the note names the version | 2 |
| The folder is not a git repository | the same tests without `.git` | ok in the tests | 2 |
| A shallow clone | the sandbox clones are shallow | ok | 1 |
| Re-reading only what changed gives exactly what a full read gives | replay the last 50 commits of 10 projects | not built | 5 |
| A huge change (an old release, a package upgrade) | same replay, falls back to a full read | not built | 5 |

## Databases

Of the 70 sandbox projects, 53 use a database.

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Prisma: tables and the code that reads and changes them | table counts | ok: 10 projects | 1 |
| Prisma: columns, keys, relations, rows deleted with their parent | compare with the schema files | **gap** | 4 |
| Entity Framework: tables, columns, relations, migrations | table counts | ok: 19 projects | 1 |
| Mongoose (7 projects), TypeORM, Knex, Drizzle (4 each), Kysely, Sequelize, MikroORM (5 in all) | coverage check: what the project uses vs tables found | **gap**: no tables | 4 |
| LinqToDB (.NET) | same | **gap**: 1 table in nopcommerce | 4 |
| SQL written inside the code (pg, postgres.js, Dapper) | same | .NET partly; JS not checked | 4 |
| Schema scripts and migrations in `.sql` files (21 projects) | coverage check | **gap**: not one `.sql` file is read | 4 |
| Stored procedures and views in `.sql` (bitwarden has hundreds) | same | **gap** | 4 |
| Scripts that insert data (12 projects) | only "fills table X" may come out, never a value | not built | 4 |
| Database files committed in the repo (`.sqlite`, `.db`: 2 projects) | never opened; listed in `gaps.md` | not checked | 4 |
| Mongo collections, Redis keys | coverage check | .NET has cache keys; JS not checked | 4 |
| The schema lives only in the database (database-first apps, older company apps, Directus content) | a test project whose schema is only in a database; the open-source projects all keep theirs in the repo, so the sandbox cannot see this case today | **gap** | 4: a schema file you export; a live connection only if that is not enough |

## Privacy

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Secrets and personal data in code and settings are masked | scan of every `.ctx` | ok: 0 hits in 145 runs | 1 |
| Planted fake patient data and secrets (in `.env`, settings, `.sql` inserts, a `.db` file, JSON and CSV fixtures, comments) never reach `.ctx` or an answer | plant marked values, search for them | not built | 4, before any `.sql` is read |
| Nothing goes over the network while indexing or answering | run with the network blocked | not checked | 4 |
| A link in the repository that points outside it (to `~/.ssh`, say), a very large file, a file named like a secrets file | plant them in the privacy project | not checked | 4 |

## Answers people read (`brief`)

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| A route: the page that sends it, its checks, tables, settings | read by hand on umami, taxonomy, remix, cal.com | ok | 1 |
| Answers have the facts a right answer needs, and claim nothing the code does not show | answer keys written from the source (32 questions, 7 projects) | **gap**: 34% of facts found; 0 wrong claims | 3 |
| A fact the reader inferred (a call matched only by the end of its address) reads as a guess, not as a certainty | the tests; answer keys | ok: "likely sends this request", with the reason | 2 |
| A list that is cut says how many there are in all ("15 of 40") | the tests | ok: "and N more" wherever a list is cut | 2 |
| A function, an ambiguous name, a name that is not there | same | ok, ok, not checked | 2 |
| Background jobs, queues, scheduled jobs, incoming webhooks | same | not checked | 7 |
| tRPC and ts-rest routes | answer keys | **gap**: 3 of 32 questions get no answer | 3 |
| Next.js server actions, GraphQL | same | not checked | 7 |
| Forms in Pug, EJS or Handlebars templates | same | **gap** | 7 |
| A route with no noun in its path ("Cancel") | same | **gap**: a bare title | 7 |
| `brief` in the .NET tool | same answers, .NET projects | not built | 6 |

## Projects and setup

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Monorepos with workspaces (cal.com, formbricks, n8n) | every run | ok | 1 |
| A repository with both .NET and JavaScript | the guard check | ok | 1 |
| Very big projects: memory and time | every run | watch: formbricks uses 3.1 GB; orchardcore (.NET) takes 9.5 min | 5 |
| A Node version too old for the store | the launcher run as Node 20 | ok: "needs Node.js 22.13 or newer" | 2 |
| Windows paths | no Windows machine in the sandbox | not checked | later |
| Routes or calls a project is known to have but the tool missed | `expect` in projects.json | **gap**: express has no routes; squidex and umbraco (JS) have no calls | 7 |

## Teams and other repositories

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| `link` matches calls to the services that answer them | link runs | ok | 1 |
| A linked repository changed since it was fetched | link twice across a change | not checked | 7 |
| Pages committed by a teammate | decision for later: they would have to be refreshed at commit time | open | later |
