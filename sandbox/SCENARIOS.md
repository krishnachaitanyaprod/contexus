# What Contexus has to handle

Every case a real project can throw at the tool, how the sandbox checks it, and when it gets built.
A case counts as handled only when a sandbox run shows it on real projects.

**Status:** ok = the sandbox shows it works · gap = the sandbox shows it fails · not checked = no sandbox check yet

## Where we are

| Group | What | State |
|---|---|---|
| 1 | Close out what is built: help, reader fixes, `brief`, Prisma tables | committed |
| 2 | Out-of-date answers, answer keys, and the sandbox checks that go with them | committed; sandbox clean (85 runs), change-then-ask 83/83 |
| 3 | `brief` finds what a right answer has, measured by the answer keys | built; sandbox clean (g22: 88 runs, 0 failed, 0 privacy hits); keys g22: tuning 80%, held-out 67% |
| 4 | Privacy checks, then databases | built; sandbox clean (85 runs, 0 privacy hits, 0 of 325 planted values); fixes from that run need one more run |
| 5 | Re-read only what changed | after 6 |
| 6 | `brief` for .NET | built; answer keys written for 6 .NET projects |
| 7 | Smaller reader gaps | built from the answer-key misses: helper chains, events, settings, NestJS versions, `brief` on a class |
| 8 | What the keys and sandbox runs still missed | built: changes made to undo a failed step, a project's own repositories and ORM, middleware that refuses, server actions, GraphQL senders, base-class API clients, solution-relative .NET references, app-wide middleware, template forms and links, value checks, own events and jobs; keys g22: tuning 80%, held-out 67% |
| 9 | Scenario round: questions asked from a table, from a change and about the whole repository; when the code last changed | built; keys g24 (below); history checked on four full histories |

Each group ends with a sandbox run and a commit. A problem a run finds is fixed inside the group that caused it.
Group 6 came before 5: it needs no new reading, so it could be built while the group 4 run went on.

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

**3. `brief` finds what a right answer has** (built): measured by the answer keys.
- Routes: tRPC procedures with their checks (`authedProcedure`, `.use(...)`) and the client calls that send them; ts-rest contracts and their handlers; Koa routers mounted with `koa-mount` and paths written with no leading slash; each SvelteKit form action on its own (`POST /article/[slug]?/deleteArticle`).
- Checks: NestJS `@UseGuards` (shown at the guard's `canActivate`) and middleware set in a module with `forRoutes`; middleware written as a call or a property; a wrapper around a handler, a check when its name or its options say so (`withApiWrapper({ auth: "session" })`, but not `auth: "none"`). A function asked about by name tells the checks on the routes that run it.
- Refusals: what the request is refused with and when: a throw with a code or message, fp-ts `left`, SvelteKit `error`/`fail`, and an error answer (`Response.json(..., { status: 403 })`, `res.status(404).json(...)`, `ctx.throw(403, ...)`). One inside a `catch` is a failure, not a refusal, and is left out.
- Tables: every Prisma model, and the rows the database deletes or empties with a deleted row (`onDelete: Cascade` / `SetNull`), followed down three levels.
- Senders: forms in Svelte and Vue templates and in JSX (Remix `<Form>` posts to its own route); a SvelteKit page's data comes from its `load` and its layouts' `load`.
- Settings read through a helper (`env('X')`), also inside shared code when it reads one or two (a switch like `IS_BILLING_ENABLED()`); outside services called through their client (`stripe.subscriptions.list`).
- The "Where it happens" list is whole; only a long list of tables or cascades ends with "+ N more".
- Then new keys from other projects, written before any fix, to show the gain holds on code the fixes never saw.
- Result: on the tuning projects 214 of 294 facts are found (73%, was 34%), with 0 wrong claims. On the held-out projects only 45 of 307 (15%). The fixes fit the projects they were made on more than they fit projects in general; the held-out misses are the work list for the next groups.
- The held-out misses, read after group 4: ghost and novu (3 and 4 facts of about 85 each) failed for reasons that are common in other projects too. Fixing them made them tuning projects, so new held-out keys were written for four projects never looked at (node-express-boilerplate, nestjs-boilerplate, medusa, n8n).
  - Apps made by the repository's own wrapper of Express, mounted with a method of its own (`app.lazyUse('/admin/', require('./admin/app'))`), under a path kept in another module, through an index that re-exports: each call of the wrapper is an app of its own. ghost: 294 of 410 routes now carry their full path (none did).
  - A handler the reader cannot follow (`http(api.posts.destroy)`, run by a pipeline) is said to be unknown, instead of telling what the file that maps the routes calls.
  - A repository class that hands its model to `super(Model)`: its methods read or change that model's table, as their names say. novu: 277 table reads and writes became 4410; the subscriber delete names all six collections.
  - NestJS decorators of the repository that put guards on (`applyDecorators(UseGuards(AuthGuard))`).
  - An HTTP helper that reads its options with defaults (`const { version = 'v1' } = options`): novu's dashboard calls now meet their routes (145 matched became 230).
  - A bug the sandbox showed: a method every JavaScript object has (`toString('utf8')`, `hasOwnProperty('id')`, `toLocaleString('en-US')`) was read as a query, giving tables named utf8, base64, hex, id. Fixed in every table lookup.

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

**6. `brief` for .NET** (built): the same sentences and the same list as the JS tool.
- Who may send it: `[Authorize]` with roles and policies on the method, its class and base classes; `[AllowAnonymous]`; `RequireAuthorization("Policy")` and other endpoint filters on a route, on a group, or on what a mapping helper returns (`app.MapOrders().RequireAuthorization()`). With none, it says so, and that a policy set for the whole application is not read.
- What it refuses with (throws near the route, with the status an exception filter gives), the tables it reads, adds, changes or deletes (Entity Framework, SQL in the code, stored procedures followed into their `.sql` files), rows deleted with them (`ON DELETE CASCADE`), triggers, settings, messages it publishes with the handlers that take them, calls to other services, and the other code that runs the same work.
- A row removed with Entity Framework no longer counts its child collections as written: they change only by cascade.
- Checked with answer keys written from the source: eshop and bitwarden-server (tuning: the brief was shaped on them), aspnetcore-realworld, fullstackhero, jellyfin and nopcommerce (held-out).
- A generic repository whose SQL is named after its type (`$"[{Schema}].[{Table}_DeleteById]"`, `Table = typeof(T).Name`): a call through `IRepository<Cipher, Guid>` runs `Cipher_DeleteById`. A procedure with no `.sql` file is not made up. bitwarden-server: 4291 calls now reach their procedure, and "Deleting a cipher" names the tables it changes and the rows the database deletes with it.
- `RequireAuthorization("Staff")` keeps its policy name (it was dropped: the names come as `params string[]`).
- A row removed with Entity Framework no longer counts its child collections as written: they change only by cascade.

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
| `index` run again with nothing changed | the tests, both tools | ok: it says the context is up to date and reads nothing; `--force` reads anyway | 5 |
| Re-reading only what changed gives exactly what a full read gives | replay the last 50 commits of 10 projects | not built: timing on novu shows building the program and the store take about 15 of the 30 s whatever changed, so a partial read saves half at best | 5 |
| A huge change (an old release, a package upgrade) | same replay, falls back to a full read | not built | 5 |
| When the code an answer names last changed, and in which commit | full-history clones of umami, eShopOnWeb, Ghost and nopCommerce (825 to 57,668 commits), the asks of their keys, against `git log -L` run range by range | ok (both): 31 of 31 the same commit and the same functions, in 0.2 to 0.8 s (2.5 s once, for a file moved since). `git blame` came first and was dropped: 2.5 to 7.6 s on the large histories, wrong when cut short, and blind to lines taken out | 9 |
| Lines taken out, merges (the commit under the merge is named), files moved since, commits made in the same second, shallow clones (nothing said), changes not committed yet | the tests | ok (both) | 9 |
| A pull brings many commits: the next question should not wait for a whole read, and the one after should have them | full-history clones of umami, Ghost, eShopOnWeb and nopCommerce set 20 commits back and read, then moved to the read commit: ask, wait, ask again | ok (both): first answers in 0.9 to 4.9 s (umami, whose whole read takes 5 s, reads again first); the other three read again in the background and caught up in 11 to 82 s, and the next answer had no note. `CONTEXUS_NO_BACKGROUND=1` turns it off | 9 |

## Databases

Of the 70 sandbox projects, 53 use a database.

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Prisma: tables and the code that reads and changes them | table counts | ok: 10 projects | 1 |
| Prisma: columns, keys, relations, rows deleted with their parent | answer keys | ok: columns and `onDelete` cascades | 3 |
| A change to a table known only from a repository method's name (`subscriberRepository.delete`, `IRepository<Basket>.DeleteAsync`) | novu and eShopOnWeb briefs | ok (both): kept as worked out, not as read (the JS tool stored novu's 4,261 such uses as read before); `brief` says "worked out from the name of the repository method it calls (delete)" and marks the table's line "(by name)" | 9 |
| Entity Framework: tables, columns, relations, migrations | table counts | ok: 19 projects | 1 |
| Mongoose (7 projects), TypeORM, Knex, Drizzle (4 each), Kysely, Sequelize, MikroORM (5 in all) | coverage check: what the project uses vs tables found | ok: every project that stores data has tables (directus 63, ghost 128, immich 135, n8n 160, twenty 189, payload 295; none before) | 4 |
| A method every JavaScript object has (`toString('utf8')`, `hasOwnProperty('id')`) taken for a query | the coverage check: tables in projects with no database library | fixed after the group 4 run (it showed utf8, base64, hex, id as tables in 10 projects); the next run must show none | 4 |
| A repository class bound to its model (`super(Subscriber)`, `Repository<Cipher, Guid>` with SQL named after the type) | answer keys (novu, bitwarden-server) | built in both tools; next run | 4, 6 |
| LinqToDB (.NET) | same | better: a repository's entity with no table mapping gets a table named after its class, placed at the class and said to be inferred (nopcommerce: `Customer` was placed at an `ALTER` in an upgrade script) | 4 |
| A library published under another name (`@n8n/typeorm`) | coverage check | ok: n8n 285 tables, 14,561 reads and writes (none before) | 4 |
| Soft deletes: TypeORM `softDelete`/`softRemove`, Sequelize `paranoid: true`, Medusa `softDelete…`, a .NET check for `ISoftDeleted…` (also as a `switch` case) | the tests; nopcommerce, medusa | ok: "marks rows as deleted in", and the rows stay, with the reason | 4 |
| Medusa: `model.define` data models, `addSql` in migrations, service methods made from a model (`softDeleteProducts`), a base class made by a factory (`MedusaInternalService(Order)`) | the tests; medusa | ok: product delete names product, product_option, inventory_item | 4 |
| SQL written inside the code (pg, postgres.js, Dapper) | same | .NET partly; JS not checked | 4 |
| Schema scripts and migrations in `.sql` files (21 projects) | coverage check | built in both tools: tables, columns, keys, relations, `ALTER`, migrations in order, down scripts skipped; sandbox run in progress | 4 |
| Stored procedures, views and triggers in `.sql` (bitwarden has hundreds) | same | ok on bitwarden-server: 166 tables (was 93), 720 procedures, 73 views; 357 of the 360 procedures called from C# found in their `.sql` file | 4 |
| A view read as if it were a table | the tests | ok: what reads it points at the view | 4 |
| Aliases, `OUTPUT … INTO @x`, temp tables, `INFORMATION_SCHEMA` (bitwarden showed `@Groups`, `#TempIds`, `C`, `COLUMNS` as tables) | the tests, bitwarden | ok | 4 |
| Scripts that insert data (12 projects) | only "fills table X" may come out, never a value | built; privacy check: no planted value | 4 |
| A data dump in `.sql` (`COPY … FROM stdin`, or a file over 16 MB) | plant them in the privacy project | ok: "fills table X"; a file too large is left out and listed in `gaps.md` | 4 |
| Database files committed in the repo (`.sqlite`, `.db`: 2 projects) | never opened; listed in `gaps.md` | built; privacy check: not opened | 4 |
| Mongo collections, Redis keys | coverage check | .NET has cache keys; JS not checked | 4 |
| The schema lives only in the database (database-first apps, older company apps, Directus content) | a test project whose schema is only in a database; the open-source projects all keep theirs in the repo, so the sandbox cannot see this case today | **gap** | 4: a schema file you export; a live connection only if that is not enough |

## Privacy

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Secrets and personal data in code and settings are masked | scan of every `.ctx` | ok: 0 hits in 145 runs | 1 |
| A comparison in code (`token === null`) stays readable; a comparison with a written-out value (`password === 'hunter2'`) is masked | the tests, both tools | ok | 3 |
| Planted fake patient data and secrets (in `.env`, settings, `.sql` inserts and dumps, a `.db` file, JSON and CSV fixtures, comments, constants in code) never reach `.ctx` or an answer | plant marked values, search for them | ok: 0 of 325 values in the group 4 run. The runs and tests found real leaks in the .NET tool, now fixed: it kept a setting's value, a phone or ID number written only in digits, and the value of a constant in code | 4 |
| Nothing goes over the network while indexing or answering | every privacy-run command runs with the network blocked (a try ends the process) | ok: 0 of 91 commands tried | 4 |
| A link in the repository that points outside it (to `~/.ssh`, say), a very large file, a file named like a secrets file | plant them in the privacy project | built. The run found the .NET tool following a linked file out of the repository and keeping a value from it; now neither tool follows a link that leaves the repository, and `gaps.md` says so. Re-run pending | 4 |
| A repository you do not trust: reading it must run nothing it defines | a project file with a build target that writes a file | .NET: the target ran while indexing, with or without a restore, because MSBuild runs the build steps project files define. `index --no-build` reads project files and sources as text and runs nothing (checked by hand and in the tests); a question about a store read so keeps reading so. The JS tool runs only git and itself | 9 |
| Who made a commit, and personal data in its subject, in `brief`'s "last changed" sentence | the privacy project gets commits made by a planted person, with planted addresses, phone and social security numbers and keys in the subjects; both tools are asked `brief` on every route and function, and with no name, with the network blocked | ok: 0 planted values found in 100 commands; the subjects show with those values masked, the author never. A name typed in a subject shows as written, as names in code do in `code` | 9 |

## Answers people read (`brief`)

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| A route: the page that sends it, its checks, tables, settings | read by hand on umami, taxonomy, remix, cal.com | ok | 1 |
| Answers have the facts a right answer needs, and claim nothing the code does not show | answer keys written from the source | better: 80% of facts found in the g22 run (876 of 1091; was 34%), every question answered, 7 wrong claims | 3, 8 |
| The same on projects the fixes never saw | held-out keys (8 projects) | **gap**: 67% of facts found in the g22 run (179 of 267, the same as g21; was 15%), 2 wrong claims. The held-out set changed after g20 (row below), so g20's 56% is not the same set | 3, 7, 8 |
| The held-out misses, each traced to its cause; a request whose route is known only in part is not answered with another route | `sandbox/evaluations/2026-12-22-heldout-misses` (the 88 g22 misses, against the g34 stores); `js/test/routes-partial.test.js` | traced: 33 answered by today's build, 29 harvesting, 12 retrieval, 9 correlation, 4 unsupported, 1 not in the source; the wrong-route answer on Wiki.js fixed (candidates, said to fit only in part); the rest left for preview.4 | 8 |
| A fact the reader inferred (a call matched only by the end of its address) reads as a guess, not as a certainty | the tests; answer keys | ok: "likely sends this request", with the reason | 2 |
| A list that is cut says how many there are in all ("15 of 40") | the tests | ok: the sentence names a few and says how many more; the list is whole, except tables and cascades past 12 | 3 |
| A function, an ambiguous name, a name that is not there | same | ok, ok, not checked | 2 |
| Background jobs, queues, scheduled jobs, incoming webhooks | answer keys (immich, novu, bitwarden, nopcommerce); the tests | ok, see the rows on queued jobs, schedules, hosted services and listeners of every event below; a function a scheduler package runs is still a gap (JS); an incoming webhook is a route like any other, with no check of its own | 7, 8 |
| tRPC and ts-rest routes | answer keys | ok: all 3 answered, with their checks and senders | 3 |
| What a request is refused with, and when | answer keys | ok: throws, fp-ts `left`, SvelteKit `error`/`fail`, error answers; checks 70% (was 9%) | 3 |
| Rows the database deletes with a deleted row | answer keys | ok for Prisma; other libraries in group 4 | 3 |
| SvelteKit: named form actions, `load` and layout `load`, forms in `.svelte` files | answer keys, the tests | ok | 3 |
| Global NestJS guards (`APP_GUARD`, `useGlobalGuards`) | answer keys | ok (JS): see "NestJS guards and interceptors for every route" below | 7 |
| Sequelize hooks, event processors, CanCan-style `authorize(user, "delete", doc)` (outline) | answer keys | ok (JS): `authorize(...)` checks and processors (rows below); Sequelize hooks on outline's "Deleting a collection": "The model also runs the hooks Collection.deleteDocuments, Collection.checkLastCollection, ParanoidModel.setDeletedBy and 1 more on the table collections" | 4, 7 |
| A request sent through a store whose address is built in steps (outline) | answer keys | **gap** | 7 |
| Next.js server actions, GraphQL | commerce, novu, hoppscotch, twenty | ok (JS), see the server action and GraphQL rows below | 7, 8 |
| Forms in Pug, EJS or Handlebars templates | same | ok (JS): see "Forms in server templates send requests" below | 7 |
| A route with no noun in its path ("Cancel") | same | better: `POST /orders/{id}/cancel` is "Cancelling an order"; `POST /api/cancel` still a bare title | 7 |
| A title in plain words for every route ("Deleting a customer", "Signing in", "Unfollowing a profile", "The home page") | the tests; 17,132 route addresses from the sandbox through both tools | ok: both tools give the same title for all 17,132 | 3, 6 |
| Who calls the code that sends a request, two steps up ("useDeleteProduct calls it, from ProductActions") | the tests; medusa | ok in both tools | 3, 6 |
| Medusa: file routes, workflows and their steps (`createStep(id, work, undo)`, `X.runAsStep`), middlewares matched by path, the sign-in the framework adds to `/admin`, `AUTHENTICATE = false` | the tests; medusa | ok | 7 |
| A service taken from a container by its type (`container.resolve<IOrderModuleService>(…)`) when packages are not installed | medusa | ok: `service.cancel` reaches the module's `cancel` | 7 |
| A request asked for by its exact address, when a call has the same address | the tests | ok: the route that serves it comes first | 3 |
| .NET routes written with constants (`$"{Prefix}/ping"`), areas, a convention class named with its namespace (`new Shelf.GlobalPrefix("v2")`) | the tests | ok | 6 |
| A .NET cache key made only of parameters (`"{0}"`) | nopcommerce | ok: left out, no longer "keeps the cache key {}" | 6 |
| A request sent through helpers that take their options apart in the body (`const { method, endpoint } = config`), to a base address only known when it runs (n8n's `makeRestApiRequest` → `request` → `axios.request`) | the tests; n8n | ok: n8n's editor calls 38 → 1,935; the workflow delete names the editor's store first | 7 |
| An address built from what an awaited call returned (`created._id`) | novu | ok: not taken for an address helper (it put a hook's callers down as senders) | 7 |
| The function a call is written in, inside the one that holds it (a setup store, a component's handler) | the tests; n8n, novu | ok: "deleteWorkflow in useWorkflowsStore", "mutationFn in useDeleteSubscriber" | 7 |
| Senders on a page first; scripts, benchmarks, evals and examples last | n8n | ok in both tools | 7 |
| "Part of this work also runs from …": only functions few places call, each with the function shared | answer keys (nopcommerce had 50 entries) | ok in both tools: 8–15 entries, each "X: runs Y" | 7 |
| NestJS `enableVersioning` with `defaultVersion` and a `prefix` (`${CONTEXT_PATH}v`), `VERSION_NEUTRAL`, decorators imported from `@nestjs/common/decorators` | novu | ok: `POST /v1/events/trigger`, `DELETE /v1/integrations/{}`, `DELETE /v2/workflows/{}` found (none were) | 7 |
| `brief` on a class: a use case or a handler with one `execute`/`Handle` | the tests, both tools; novu | ok: answered through that method | 7 |
| Events emitted and who listens: `emitter.emit('x')`, `eventBus.emit([{ name }])`, Medusa `emitEventStep` and subscribers, `@OnEvent`, `@EventsHandler`, `.on('x')` for events the repository emits | the tests; medusa, n8n | ok (JS): "It emits the event product.deleted, which productDeletedHandler handles" | 7 |
| A .NET project's own event publisher (`IEventPublisher.PublishAsync`, `IConsumer<T>`) | nopcommerce | ok: login publishes CustomerLoggedinEvent; events sent by shared code (the generic repository) are left out | 7 |
| Settings behind config keys: NestJS `registerAs('auth', () => ({ secret: process.env.AUTH_JWT_SECRET }))`, `config.get('mail:transport')` from a config module or nconf | the tests | ok: "auth.secret (AUTH_JWT_SECRET)" | 7 |
| `brief` in the .NET tool | answer keys on 6 .NET projects (2 tuning, 4 held-out) | built; keys being written | 6 |
| Who may send a .NET route: `[Authorize]` roles and policies, `[AllowAnonymous]`, `RequireAuthorization` on a group or on what a mapping helper returns | the tests; eshop | ok in the tests; eshop: 10 routes show their check | 6 |
| Tables changed through a generic repository or Dapper with a built procedure name (bitwarden) | answer keys | ok (.NET): calls through `IRepository<Cipher, Guid>` reach `Cipher_DeleteById` (see "How each group is built", 6); Radarr's generic repository below | 7 |
| Permission checks asked by name: `authorize(user, "delete", document)` (CanCan-style policies) | outline | ok (JS): "It runs the checks authorize(user, "permanentDelete", document) and authorize(user, "delete", document)" | 7 |
| A model's own methods reached through `this` (`this.destroy()` in a model method, `user.destroyWithCtx()` inherited) | outline | ok (JS): users.delete "deletes rows from the table users", with the hooks checkLastUser and checkLastAdmin | 7 |
| A call on a value whose type is lost in a library that is not installed (`pipe(handlers, A.map(h => h.onUserDelete(user)))`) | hoppscotch | ok (JS): the one interface with that member, when no other class has a method of that name; the user delete now names Shortcode and TeamMember | 7 |
| EF Core cascades: `OnDelete(DeleteBehavior.Cascade / SetNull)` in the model snapshot and in the configuration | the tests; aspnetcore-realworld, eshop | ok (.NET): "the database also deletes the rows that belong to it in ArticleFavorites, ArticleTags and Comments" | 7 |
| EF Core cascades by convention (a required relationship with no `OnDelete` and no snapshot in the repository) | none yet | **gap** | later |
| ASP.NET Identity: `UserManager<T>.FindByEmailAsync / UpdateAsync / CreateAsync / DeleteAsync`, `SignInManager<T>.PasswordSignInAsync`, `RoleManager<T>` | the tests; fullstackhero | ok (.NET): the table the model names (fullstackhero's Users), else AspNetUsers / AspNetRoles placed at the class | 7 |
| Request validation (JS): a NestJS DTO with class-validator rules given to `@Body()` / `@Query()`, checked by a `ValidationPipe` the application makes (or `@UsePipes`) | the tests; nestjs-boilerplate | ok: "The ValidationPipe checks the body against AuthForgotPasswordDto (email: IsEmail()) first" | 7 |
| Request validation (.NET): FluentValidation `RuleFor(x => x.Email).NotEmpty().EmailAddress()` for a type the route takes or sends, and validators handed on with `SetValidator` | the tests; aspnetcore-realworld | ok: "Its request has validation rules in CommandValidator (…) and ArticleDataValidator (Title: NotEmpty; …)" | 7 |
| Request validation (.NET): DataAnnotations (`[Required]`, `[MaxLength(200)]`) on the request class of a controller action, one level into its properties and on a record's parameters | the tests; bitwarden-server | ok: "Its request has validation rules in NewNote (Title: Required, MaxLength(200); Tags.Name: Required, StringLength(20))"; entity classes not taken by an action are left out | g11 |
| The repository's own API client: `client.post('/users.delete')` on a class whose code calls fetch, however deeply it wraps it | outline | ok (JS): joined by the end of the address ("AuthStore.deleteUser likely sends this request"); plugin routes the reader does not serve stay unjoined | g11 |
| A request written as an object for a helper: `createMutation({ method: 'DELETE', path: id => `/posts/${id}/` })`, `createQuery({ path })`, RTK Query `query: id => ({ url, method })` | ghost; the tests | ok (JS): "useDeletePost likely sends this request. DeleteSection and PostAnalyticsHeader call it" | g11 |
| Two routes end with the same address (`/ghost/api/admin/offers`, `/members/api/member/offers`) | ghost; the tests | ok (JS): the one under the start that the client's other calls have (at least 3 of them, 80%), else none | g11 |
| NestJS `AuthGuard('jwt')`, or a guard that extends it: the Passport strategy of that name does the check, and its constructor reads the secret | nestjs-boilerplate; the tests | ok (JS): `AuthGuard('jwt'): JwtStrategy.validate`, "JwtStrategy also reads the setting auth.secret (AUTH_JWT_SECRET)"; `AuthGuard()` with no name (the module's default strategy) is not followed | g11 |
| Steps a reader looks for: sign-in, tokens made or revoked, passwords hashed or checked, the audit trail, transactions (repository code up to 4 calls in, 6 in code at most 2 places call; or a library call in it) | the tests; aspnetcore-realworld, eshop, fullstackhero, bitwarden, nopcommerce, nestjs-boilerplate, hoppscotch, outline, n8n, medusa, novu | ok: "Along the way it makes or revokes a token (JwtTokenGenerator.CreateToken), hashes or checks a password (PasswordHasher.Hash)"; cookies only when named for sign-in (not SetLanguageCookie); domain events are not audit; the handler and checks are not named again | g12 |
| A table named differently from the class or repository the code uses (`messages` for Message through MessageRepository; `AspNetUsers` for ApplicationUser) | novu, eshop; the tests | ok: "messages (Message, through MessageRepository): deletes", "AspNetUsers (ApplicationUser): reads"; left out when the names are the same word (Articles, Article) | g12 |
| NestJS guards and interceptors for every route (`{ provide: APP_GUARD, useClass: X }`, `APP_INTERCEPTOR`, `app.useGlobalGuards(new X())`) | novu; the tests | ok (JS): said before the route's own guards, interceptors after; what they read is part of the route; not counted as shared work | g12 |
| NestJS decorators of the repository that mark a route for a guard (`@RequirePermissions(...)`, `@Public()`, `@ExternalApiAccessible()`, `@Throttle()`) | novu; the tests | ok (JS): "It is marked with RequirePermissions('session:refresh')"; one that puts a guard on is said as that guard | g12 |
| A library reached on two branches, only one of which this route takes (`cancelImmediately ? CancelNow() : CancelAtPeriodEnd()`) | bitwarden-server (a wrong claim in g11) | ok (.NET): the item names the library call nearest the handler; branches are not told apart, so deeper calls can still be reached | g12 |
| An exception caught on the way out (in the method that called the thrower) | bitwarden-server; the tests | ok (.NET): left out of "It refuses the request with", listed as "caught in X" | g12 |
| Several exceptions turned into responses by the same filter | bitwarden-server | ok (.NET): "NotFoundException (404), BadRequestException (400) …, each turned into a response by ExceptionHandlerFilterAttribute.OnException (exception filter)" | g12 |
| Express middleware on a route: a factory of the repository (`auth('manageUsers')`, `validate(schema)`), `passport.authenticate('jwt')` in it or on the route, a strategy registered with `passport.use([name,] new XStrategy(opts, verify))` (a named function, a variable, or written in place) | the tests | ok (JS): the middleware's code is part of the route; "passport.authenticate('local', …): checkPassword" placed at the verify function; the settings the strategy is made with (`secretOrKey: process.env.JWT_SECRET`) are read for it | g13 |
| Request rules handed to Express middleware: Joi, zod or yup schemas (`validate(userValidation.createUser)` with `{ body: Joi.object().keys({...}) }`), celebrate's `Segments`, express-validator chains (`[body('email').isEmail()]`) | the tests | ok (JS): "validate checks the body against userValidation.createUser (email: string, required, email; …) first", "express-validator checks the body (email: isEmail, normalizeEmail; …) first"; the chains are not listed again as middleware | g13 |
| `if (result is null) { audit; throw }` right after a method that never returns null (it throws instead) | fullstackhero (a wrong claim in g12); the tests | ok (.NET): the block is left out when every return of the method, and of each one behind an interface, is a value Roslyn's nullable analysis shows is not null and that comes from annotated code or is made in place; a value of code without nullable annotations keeps the check. JS: not done | g13 |
| An awaited value: `const c = await Collection.findByPkWithCtx(id); await c.destroyWithCtx(ctx)` (the reader leaves out the standard library for speed, so `Promise` had no type and every awaited value was `any`) | outline; the tests | ok (JS): a small Promise declaration is part of every read; outline's collections.delete went from "no table" to its table, hooks and the tables they change; no new noise on n8n, medusa, novu, hoppscotch, nestjs-boilerplate | g14 |
| Model hooks on a base class every model extends (`class Model { @AfterDestroy static afterDestroyEvent() }`), and hooks kept in static properties (`@BeforeDestroy static removeInfo = async (model) => …`) | outline; the tests | ok (JS): "Model.afterDestroyEvent: runs with changes to users, adds events", after the model's own hooks; what a hook writes is followed two calls in | g14 |
| Models by name: `this.sequelize.models.event`, `models.Post` / `db.User` / `this.models.User` from a models folder loaded at runtime or handed to a constructor | outline, ghost; the tests | ok (JS) | g14 |
| Bookshelf: `Post = bookshelf.Model.extend({ tableName: 'posts', onDestroying() {} }, { destroy() {} })`, `bookshelf.model('Post', Post)`, `Post.forge()`, `bookshelf.knex('comments')` | ghost; the tests | ok (JS): tables, the model's own statics (Ghost's Post.destroy), its on… events as hooks | g14 |
| A model hook said for a change that does not go through the model (`knex('comments').update(...)`, SQL, rows the database deletes) | ghost (a wrong claim seen while building) | ok (JS): hooks are said only for changes made through the model; database triggers still fire for any change | g14 |
| A handler that is a controller object reached through a package that is not installed: `http(api.posts.destroy)`, `get posts() { return pipeline(require('./posts')) }`, `{ destroy: { permissions, query(frame) {} } }` (Ghost's API framework) | ghost; the tests | ok (JS): the query function is the handler; the permissions step of the framework is not read | g14 |
| Ghost services made by `defineService(...)` and models handed in as arguments (`invites.service.add({ InviteModel: models.Invite })`) | ghost | **gap** | later |
| A client path built from a model name at runtime (Outline's base Store: `` `/${this.apiEndpoint}.delete` ``, from `pluralize(modelName)`) | outline; JS apis fixture | ok (JS): read once for each store that extends it (a field it sets, or what its constructor hands to `super(...)`, a class's static field, lodash/es-toolkit/pluralize helpers): 56 calls on outline, "Store.delete for CollectionsStore likely sends this request". A store whose `actions` list leaves the call out, one that overrides the method without `super`, and an address nothing here answers are left out | 8 |
| Mail, background work and other services reached through a library: said as what they do ("It sends email with nodemailer", "queues work with Hangfire", "calls the outside service Stripe"), with the call that acts | the tests, both tools; nestjs-boilerplate, fullstackhero | ok: "It sends email with SendGrid and queues work with Hangfire" (fullstackhero's password reset) | 7 |
| A client kept in a field the constructor sets (`this.transporter = nodemailer.createTransport(...)`) or typed by its package (`nodemailer.Transporter`) | nestjs-boilerplate | ok (JS): `transporter.sendMail in MailerService.sendMail` | 7 |
| A queued job linked to the worker that runs it (BullMQ `queue.add('name')` → `@Process('name')`, Hangfire `Enqueue(() => x.Run())`) | JS apis fixture (Nest `@InjectQueue` → `@Processor`/`@Process`, `new Queue`/`new Worker`) | ok for JS BullMQ/Bull: "It queues the job mail: welcome to run later, which MailProcessor.welcome runs"; .NET Hangfire: the lambda's call is followed, so the work shows, but it is not said to run later | g11 |
| The status an exception is thrown with: `new RestException(HttpStatusCode.NotFound, …)`, `StatusCodes.Status403Forbidden` | the tests; aspnetcore-realworld | ok (.NET): "RestException (404 Not Found or 403 Forbidden; …)" | 7 |
| An exception with a helper called on it before it is thrown (`throw new NotFoundException(…).Localized(…)`) | fullstackhero | ok (.NET) | 7 |
| The status an exception class gives itself (`ForbiddenException(string m) : base(m, [], HttpStatusCode.Forbidden)`, also from another project, or `StatusCode = 423` in its constructor) | fullstackhero; the tests | ok (.NET): "ForbiddenException: … (403 Forbidden)" | 8 |
| What a refusal says, as written: the exception's message (`"Only administrators can change user status."`), holes kept by name (`"User {id} is locked"`) and masked like any value | fullstackhero, bitwarden, eshop; the tests | ok (.NET: each throw line, and in the sentence when every throw of that exception says the same; JS: message with its status or code, `"Admins cannot be deleted" (403)`) | 8 |
| Checks and refusals several calls in, behind methods that only hand the work on (`DeleteAsync => ToggleStatusAsync`) and a service's own private helpers | fullstackhero-4, n8n, novu, hoppscotch; the tests | ok (both): those do not count as a call; deeper checks only when not shared by much else | 8 |
| An exception that is caught on the way, with a status (`UnauthorizedException (401; caught in …)`) | fullstackhero-2 | ok (.NET): not said as a refusal, listed once | 8 |
| Forms in server templates send requests: EJS, Pug (attributes over several lines, `'/x/' + id`), Handlebars, Nunjucks, HTML; method-override's `_method` (hidden input or `?_method=DELETE`); a GET form that names where it goes | express examples; JS apis fixture | ok (JS): "views/account.pug (shown by GET /account) sends it"; a form with no address (posts to its own page) is left out | 8 |
| The template a handler shows: `res.render('edit')`, `ctx.render`, `reply.view`, the one nearest the handler's file when several share the name | express examples (mvc: user/views/edit.hbs, pet/views/edit.ejs) | ok (JS) | 8 |
| A base service runs Knex on `this.collection` and each subclass names the table: `super('tasks', options)` | JS db fixture | ok (JS): "tasks (through TasksService): adds", cascades and triggers follow | 8 |
| An upgraded tool reads everything again: `index` compares the version that wrote `.ctx/` | scratch builds keep the version string, so they need `index --force` | ok (both) | 8 |
| A generic authorize attribute: `[Authorize<ManageUsersRequirement>]` (C# 11), on top of the class's policy | bitwarden-2, bitwarden-4; the tests | ok (.NET): "meeting the Application policy and the requirement ManageUsersRequirement"; the check line keeps the type | 8 |
| Push notifications to devices: `IPushNotificationService.PushLogOutAsync`, FirebaseMessaging, Notification Hubs, `web-push`, Expo | bitwarden-1, -3; the tests | ok (both): "pushes a notification to devices (…)" | 8 |
| A constructor whose class is named like a step (`PushUpdateRequestModel`, `AuditLog`) | bitwarden | ok (both): not a step | 8 |
| A processor class lists the events it takes in a static array (`static applicableEvents = ['users.delete']`) and handles them in `perform` | outline-1, -4; JS db fixture | ok (JS): "handled UserDeletedProcessor.perform: on users.delete" | 8 |
| A base model's hook records an event named after the table (`${this.eventNamespace ?? this.tableName}.${name}`), only for a change made with `event.publish` on (`destroyWithCtx`), and the change can name the event itself (`saveWithCtx(ctx, {}, { name: 'delete' })`) | outline-1, -2, -4; JS db fixture | ok (JS): users.delete from `user.destroyWithCtx`; nothing for a plain `save()`; a hook under an `if` is not said | 8 |
| What a listener changes in turn: its tables, through what it calls; only the case for the event in a switch on its name; only the lines of an arrow written in place (`init() { bus.on('x', async () => …) }`) | outline-1, -4 (UserDeletedProcessor: 10 tables), n8n-1; JS db fixture; .NET test | ok (both): "On users.delete, UserDeletedProcessor.perform deletes rows from …" and a `then` line per table | 8 |
| A listener of every event (`applicableEvents = ['*']`, webhooks) | outline (WebhookProcessor); JS db fixture | ok (JS): named once ("on every event"), not followed, and only for events of its own project | 8 |
| A row the checker cannot type because the packages are not installed (`const d = Document.build({...}); d.saveWithCtx(ctx)`, `d.publish(...)`) | outline documentCreator | ok (JS): the method is found by name on the model's classes; a save of a row just built adds it | 8 |
| A check shared by most of the code, two calls in: an access check (`requireAccess`) is kept, a length check (`EnsureMaximumLength`) is not, unless nothing nearer checks anything | held-out check losses in g15 (immich-1, -3, calcom-1; kind only, facts not seen); nop | ok (both); measure in g16 | 8 |
| A table it only reads, through a repository: which function reads it | nestjs-boilerplate-2; eshop-1 | ok (both): "user (UserEntity): reads in UsersRelationalRepository.findByEmail" | 8 |
| A long cascade list is cut: the rows of the table the action is about come first ("Deleting a team": Team's TeamGroup and Webhook before Envelope's) | documenso-2 | ok (both) | 8 |
| A handler that both adds and deletes rows of one table (an ACL sync) | nopcommerce-5 | ok (both): both said, one `then` line each | 8 |
| Clearing a cache: `InvalidateCacheService.invalidateByKey`, `cacheManager.del`, `invalidateUserCache` | novu-1; the tests | ok (both): "clears cached data (…)" | 8 |
| A method no route reaches, run by a GraphQL resolver (`@Mutation(() => X, { name })`): which mutation, and the guards on it, the class's before its own | hoppscotch-5; the tests | ok (JS): "It runs when the GraphQL mutation deleteCollection (…) is called. On the GraphQL mutation deleteCollection, GqlAuthGuard, … check the request first." .NET: no HotChocolate project in the sandbox yet | 8 |
| A method run on a schedule (`@Cron`, `@Interval`, `@Timeout`) | the tests | ok (JS): "It runs on a schedule: NotesService.nightly (@Cron('0 3 * * *'))." | 8 |
| A method a background job or hosted service runs: a Quartz `IJob` (through a base job class), an `IScheduleTask`, an `IBackgroundTask`, a `BackgroundService` | bitwarden (`DeleteSendsJob`), nopcommerce (`QueuedMessagesSendTask`, also run from the "run now" routes); the tests | ok (.NET): "It runs in the background, from the job DeleteSendsJob (IJob)." Not the base class that runs it, nor the other jobs of that base | 8 |
| A function a scheduler package runs: `cron.schedule('0 0 * * *', fn)`, `new CronJob(…)`, `scheduleJob(…)`, `agenda.define(…)` | none in the tuning projects outside framework internals (n8n, payload, strapi pass variables) | gap (JS): said only as the function that sets it up; parked until a project needs it | 8 |
| Where the work runs: the chain from the handler to the code that changes the tables (`DeleteUserCommandHandler.Handle` → `UserStatusService.DeleteAsync` → `ToggleStatusAsync`, a delete that is a deactivation) | fullstackhero-4, aspnetcore-realworld-2, eshop-1, nopcommerce-4, medusa-1, hoppscotch-4; the tests | ok (both): "The work runs through A, then B, then C." Said only where a table changes; each step must hold more than half of what changes, so it ends where the work splits; an interface's member is passed through; a handler nested in its feature's class is named with it (`Create.Handler.Handle`) | 8 |
| The condition an exception is thrown under: 403 unless the current user wrote the article | aspnetcore-realworld-1, -5; the tests | ok (.NET, as JS already did): `throws RestException: 403 "forbidden" when article.Author?.PersonId != currentUserAccessor.GetCurrentPersonId()`, masked like any value; none for one caught on the way, nor for `?? throw` (its status says it) | 8 |
| A settings class no binding fills: nopCommerce's `ISettings` classes (stored in its Setting table), a `GlobalSettings` bound by hand | nopcommerce-4 (`OrderSettings.DeactivateGiftCardsAfterDeletingOrder`), bitwarden-5; the tests | ok (.NET): read as the setting `OrderSettings.DeactivateGiftCardsAfterDeletingOrder`; not a class stored as rows (`maps_to`), not one with more methods than values, not where a value is set | 8 |
| Which mail it sends, when every mail goes through one helper (`MailerService.sendMail`, `HangfireService.Enqueue`) | nestjs-boilerplate-4 (`mailService.confirmNewEmail`), fullstackhero-3; the tests | ok (both): "It sends email with nodemailer (MailService.confirmNewEmail)."; the item says `transporter.sendMail in MailerService.sendMail, from MailService.confirmNewEmail`; the handler itself is not named again. A helper inherited from a base queue class (novu's `QueueBaseService.add` for `WorkflowQueueService`) is still named as the base | 8 |
| A library's own helper counted as reaching outside: `Quartz.Util.StringExtensions.IsNullOrWhiteSpace` said as "queues work with Quartz" | bitwarden-4 | fixed (.NET): helper types (`*Extensions`, `*Helper(s)`, `*Util(s)`, `.Util.`/`.Internal.` namespaces) of a mail, queue or service library are not its effects | 8 |
| Mail and webhook packages: Svix, Mailjet, MailerSend, Brevo | novu-4 (Svix) | ok (JS): known as outside services, the mail ones as mail | 8 |
| Who sends the request that reaches a function: a function asked about by name, reached from a route the front end or another service calls | novu-2 (`DeleteWorkflowUseCase`: `deleteWorkflow` in the dashboard and 6 more); the tests | ok (both): "In this repository, deleteWorkflow, executeSync, updateVercelIntegration and 4 more send those requests." with one `sender` item each; tests left out, guessed matches marked as likely | 8 |
| A method reached both from a route and from a message or event: the doors said in one sentence | eshop (`SetPaymentFailedStatus` behind `PUT /api/orders/cancel` and `OrderPaymentFailedIntegrationEvent`), nopcommerce | ok (.NET): "It runs when PUT /api/orders/cancel is called, and when the message OrderPaymentFailedIntegrationEvent arrives." (an event: "when the event E is raised") | 8 |
| ON DELETE that only a .sql file states, for a relation the model also declares: a pg_dump baseline (`schema.sql`) next to Sequelize models | outline-5 (`documentPermanentDeleter`: comments, notifications, shares, stars, revisions and more cascade from documents) | fixed (JS): the rule from the .sql file is put on the model's relation, and the cascade item points at the line in the .sql file | 8 |
| Test projects that get their test packages from `Directory.Build.props` (`NzbDrone.Core.Test`: NUnit added to every project named `*.Test`) | radarr (9 test projects) | fixed (.NET): a project whose build references NUnit, xUnit, MSTest or TUnit is tests; only from the build, as a project read without it borrows the reader's own references | 8 |
| Tables named by a map that is not EF Core: Radarr's `Mapper.Entity<Movie>("Movies")` (Dapper underneath); linq2db's `Entity<T>().HasTableName(...)` and Dapper.FluentMap's `ToTable(...)` are read the same way | radarr-1, -2, -3 (Movies, Tags, MovieFiles and 20 more) | ok (.NET); linq2db and Dapper.FluentMap not yet seen in a sandbox project | 8 |
| A repository of one row type behind an interface of its own: `IMovieRepository : IBasicRepository<Movie>`, `_movieRepository.Delete(id)` | radarr-1 (Movies: deletes) | fixed (.NET): the row type comes from the generic repository the method belongs to | 8 |
| A validator of a stored row shown on a request that only takes an id: `AddMovieValidator`, `MovieEditorValidator` (and a test's) on `DELETE /api/v3/movie/{id}` | radarr-1, radarr-2 | fixed (.NET): a validator of a row with a table counts only when the handler takes the row in, or when the row is handed on and the work calls that validator (`IAddMovieValidator.Validate`) | 8 |
| An event raised inside the application and its handlers: an event aggregator's `PublishEvent(new MoviesDeletedEvent(...))` to `IHandle<T>`/`IHandleAsync<T>`; MediatR notifications (eshop's domain events) | radarr-1 (17 handlers), radarr-3 (TagsUpdatedEvent), eshop-1, eshop-2 | ok (.NET): "It emits the event MoviesDeletedEvent, which AlternativeTitleService.HandleAsync, … and 13 more handle.", with `emits` and `handled` items; the tables the handlers change are part of the work | 8 |
| A check found inside the handler of an event the work emits (`Parser.ValidateBeforeParsing` under a MoviesDeletedEvent handler) | radarr-1 | fixed (.NET): code that runs because of an emitted event is not searched for checks; it runs after the request is taken | 8 |
| A command queued to run later: `IManageCommandQueue.Push(new RefreshMovieCommand(...))` run by `IExecute<RefreshMovieCommand>` | radarr-5 (`RefreshMovieService.Execute`) | ok (.NET): "It runs later, when MovieAddedHandler.Handle(MovieAddedEvent) queues the command RefreshMovieCommand."; the queuing side says "It queues the command …, which … runs later." (`job`, `runs`); what it runs is not counted as the work, and the routes behind the queuing are not its ways in. A command pushed as its base type (`POST /api/v3/command`) is not followed | 8 |
| The policy for the whole application: `options.FallbackPolicy = new AuthorizationPolicyBuilder("API").RequireAuthenticatedUser().Build()`, `SetFallbackPolicy`, an `AuthorizeFilter` added to every controller, `GetPolicy("name")` | radarr (every route), fullstackhero (named policy) | ok (.NET): said only for a route with nothing on it (no `[Authorize]`, `[AllowAnonymous]`, `RequireAuthorization()` or filter): "Only a signed-in user may send it: nothing on it says otherwise, so the application's fallback policy applies (RequireAuthenticatedUser, for the scheme API)." with the line that sets it; it covers the routes of its project and of the projects it references | 8 |
| A method that sets or fetches permissions taken for a check: `SetPermissions`, `GetPermissionRecordsByCustomerRoleIdAsync` | radarr-5, nopcommerce-2, bitwarden-4 | fixed (both): a name that starts with set, add, grant, get, list, load, save and the like is not a check | 8 |
| `POST /api/v3/Movie` (a controller's name, singular) titled "Movie" | radarr-2 | fixed (both): under `/api/`, a POST to a capitalised singular name is "Creating a movie"; a page's `POST /Basket` keeps its name | 8 |
| A refusal written through a helper: `return badRequest({ message: 'You cannot delete yourself.' })`, `unauthorized()`, where the helper only returns `Response.json(..., { status: 400 })` | umami-3 | fixed (JS): the refusal is where the helper is called, with what that call says and the condition it is under: `"You cannot delete yourself." (400) when userId === auth.user.id`; the helper itself refuses nothing. A route's own handler that only answers (export function GET) is not taken for a helper | 8 |
| A zod schema checked in the handler's body, or handed to a helper that checks it: `parseRequest(request, createWebsiteRequestSchema)`, `schema.safeParse(body)` | umami-2, umami-4 | ok (JS): "parseRequest checks the body against createWebsiteRequestSchema (name: string, trim, min(1), max(100); …) first."; for a schema handed to a helper, GET and DELETE check the query, other verbs the body | 8 |
| A check inside a helper every handler calls first: `parseRequest` runs `checkAuth` | umami-2 | ok (JS): "checkAuth (in parseRequest)" among the checks; the shared helper itself is still not followed | 8 |
| A change made in a catch block undoes a failed step: `insertAndReturnOne(apiKey)`, then in the catch `apiKeyRepository.delete(...)`; bitwarden's invite deletes the users it just added when sending fails | twenty-1, twenty-2, bitwarden-server-4 | ok (both): "It adds rows to the table apiKey. If a step fails, it deletes rows from the table apiKey." It used to say the route deletes apiKey rows. Code only a catch calls counts too, and is not on the main line ("runs through … createCoreWorkflowRun", not endWorkflowRun) | 8 |
| A repository class of the project's own around the library's, with methods named its own way: `WorkspaceScopedRepository.insertAndReturnOne` | twenty-1 | ok (JS): read by the method's name (insert…, delete…, find…), the table item says "through WorkspaceScopedRepository" | 8 |
| Middleware with a plain name that answers a request it cannot read and does not pass it on: `RestCoreMiddleware` writes the error response in its catch | twenty-1 | ok (JS): said as a check; middleware that answers below 400 (a preflight's 204) stays "before" | 8 |
| NestJS middleware applied by a wildcard path: `forRoutes({ path: 'rest/*path' })`, also `*`, `(.*)` and `{*name}` | twenty-1 | ok (JS) | 8 |
| Settings read through the project's own settings service: `twentyConfigService.get('BILLING_STRIPE_WEBHOOK_SECRET')` | twenty-3, twenty-4 | ok (JS): "reads the setting BILLING_STRIPE_WEBHOOK_SECRET", "IS_BILLING_ENABLED"; an UPPER_SNAKE key on a class named …ConfigService | 8 |
| Tables of an ORM of the project's own, made per workspace when the app runs: `workspaceOrmManager.getRepositoryWithoutPermissionChecks<WorkspaceMemberWorkspaceEntity>('workspaceMember')`, where the entity is a plain class with no ORM decorator | twenty-2, twenty-5 | ok (JS): the table is the name asked for ("adds rows to the table workflowRun", "deletes rows from … workspaceMember"), with the class beside it; only when no model is known for the name or the class | 8 |
| Shared queue code reached through a service of the project's own that extends it: `workflowQueueService.add`, where `WorkflowQueueService extends QueueBaseService` and the base class calls BullMQ | novu-2 | ok (JS): "It queues work with bullmq (WorkflowQueueService.add)", not QueueBaseService.addToBullMQ; up from the call, through one class and its subclasses, the topmost method is named | 8 |
| Projects written to be built from their solution: nopCommerce's 31 plugins reference `$(SolutionDir)\Presentation\Nop.Web\Nop.Web.csproj` | nopcommerce-4 | ok (.NET): read with $(SolutionDir) set to the folder of the solution that lists them (also for the tool's own restore); "referenced project not found" gone (33 to 0); the projects a reference brings along are added in memory when the restore left them out, so the Avalara plugin's EventConsumer is found handling EntityDeletedEvent<Order>. The sandbox copy keeps its older restore, so some plugin errors remain (Avalara 1,639 to 995) | 8 |
| A permission check asked with a helper's answer: `can(apiKey, getWorkspaceAuthorizationActionForMethod("DELETE"), workspace)` | formbricks-2 | ok (JS): the check is said with what it asks, each argument kept short; the helper alone is not called a check | 8 |
| Names that only record or report a check: `recordAuthorizationCheckIssued` | formbricks-2 | ok (both): record, log, track, audit, emit, notify, report, cache, invalidate, send and publish names are not checks | 8 |
| Next.js server actions (`'use server'` files, or a function that starts with it) | commerce (cart actions), novu (human-dashboard settings); JS trpc fixture | ok (JS): "It is a server action: it runs on the server when DeleteItemButton calls it"; code it calls "runs when the server actions removeItem and updateItemQuantity are called"; the pages that show the button are not said to run it | 8 |
| `ensure…` that makes what is missing (`ensureTelegramChannel` sends a POST, `ensureInviteLink` adds a row) taken for a check | novu (saveTelegramTokenAction); JS trpc fixture | ok (JS): an `ensure…` that sends a POST/PUT/PATCH or writes a table is work, not a check; the .NET tool has the same rule, and no .NET sandbox project has the case | 8 |
| Asked about client code (a store method, an API module): which requests it sends | outline (`Store.delete`, `CollectionsStore.move`) | ok (JS): "It sends the request POST /api/collections.move (moving a collection), which this repository answers", the address as the server writes it | 8 |
| A GraphQL operation the front end sends, joined to the resolver that answers it: `useMutation(DeleteWorkspaceDocument)` (codegen's JSON document), `gql` templates (aliases, directives, fragments), generated hooks | twenty-4, twenty-5; JS apis fixture | ok (JS): twenty-5 "In this repository, DeleteAccount and SettingsWorkspaceMember send the mutation deleteUserFromWorkspace"; twenty-4 names DeleteWorkspace; 645 sends joined on twenty. A generated hook is said as the code that calls it; a field two resolvers answer (syncMarketplaceCatalog) is not joined | 8 |
| What checks the authentication scheme a policy names: `AddScheme<ApiKeyAuthenticationOptions, ApiKeyAuthenticationHandler>(name, ...)` inside a helper called as `AddApiKey("API", o => o.HeaderName = "X-Api-Key")`; `AddJwtBearer`, `AddCookie` | radarr-1 to -4; the tests | ok (.NET): "the application's fallback policy applies (RequireAuthenticatedUser, for the scheme API, checked by ApiKeyAuthenticationHandler from the header X-Api-Key)" | 8 |
| Checks a controller runs before each action: `OnActionExecuting` in a base controller (Radarr's `RestController` runs `ValidateId` and, for POST and PUT, `ValidateResource`) | radarr-3, -4; the tests | ok (.NET): "Before it runs, RestController.OnActionExecuting runs the check ValidateId, under the condition in the list", each item with its `when`; a check under `Request.Method is "POST" or "PUT"` is left out of a DELETE | 8 |
| A Razor form or link that sends a page's request: `<form asp-page="Checkout" method="post">` in the page itself, `<form asp-page="/Basket/Index" method="post">` in a shared partial | eshoponweb-1, -2; the tests | ok (.NET): "The form in src/Web/Pages/Basket/Checkout.cshtml in Web sends it." (was "found no code that sends it"); a GET route counts links | 8 |
| `[Authorize(Roles = …)]` written on a minimal API lambda: `app.MapDelete("…", [Authorize(…)] async (…) => …)` | eshoponweb-3, -4; the tests | ok (.NET): "Only a signed-in user may send it, in the role Administrators." (was a wrong "found no [Authorize]") | 8 |
| An error status returned instead of thrown: `return NotFound()`, `Results.NotFound()`, `TypedResults.Forbid()`, `new BadRequestObjectResult(…)`, `StatusCode(409)`, `Problem(statusCode: 403)`, with its condition (an `if` or one side of `?:`); one in a catch is a failure, not a refusal | eshoponweb-3, -4; the tests | ok (.NET): "It refuses the request with 404 Not Found." and `refuses 404 Not Found: Results.NotFound() when itemToDelete is null`; the JS tool already read `res.status(404)` and the like | 8 |
| Rules written as guard clauses: Ardalis `Guard.Against.NullOrEmpty(…)`, `ArgumentOutOfRangeException.ThrowIfNegativeOrZero(…)`; a bare null check of a service handed in is left out | eshoponweb-4, -5; the tests | ok (.NET): "Guard clauses check its values in CatalogItem.UpdateDetails (NullOrEmpty(details.Name), …)"; JS: `invariant(req.user, '…')` (tiny-invariant, invariant, node:assert) is a check, said with the validation-package calls ("It checks values with …") | 8 |
| The methods of a changed row's class that set its values (`existingItem.UpdateDetails(details)`) | eshoponweb-4; the tests | ok (.NET): "The row's values are set by CatalogItem.UpdateDetails (Name, Description and Price), …" | 8 |
| A handler that stops before its work under a condition: `if (item == null) return RedirectToPage("/Index");`, `if (!ModelState.IsValid) return Page();`, `if (!req.user) return res.redirect('/login')`, Next.js `redirect()`, SvelteKit `throw redirect()`; a redirect not returned, or the one at the end, is not a stop | eshoponweb-2 (.NET); formbricks pages and routes (JS: 70 found, places worked out from template strings); the tests | ok (both): "It can stop before its work, with a redirect to /Index." with `stops` lines and their conditions | 8 |
| A key file without `"engine": "dotnet"` for a .NET project is read by the JavaScript tool and answers nothing | radarr, eshoponweb in g18 | fixed: `sandbox/keys/FORMAT.md` asks for it | 8 |
| A stop inside the `try` around a handler's whole body (`try { …; if (!user || !user.consumeToken(…)) return res.redirect('/forgot'); …`) | hackathon-starter-3; the tests | ok (both): kept as a stop; one in a nested `if` or a loop is still not one | 8 |
| An Express handler written inline before a shared responder (`router.delete('/:pk', asyncHandler(async (req, res, next) => {…; next(); }), respond)`), base-class methods a subclass overrides (`this.deleteMany()` reaching `UsersService.deleteMany`), and a table only named when it runs (`trx(this.collection).delete()`) | directus-1, -4; the tests | ok (JS): checks validateAccess and validateRemainingAdminUsers named; "It also deletes rows from a table named only when it runs (trx(this.collection) in ItemsService.deleteMany)" | 8 |
| `this.cache.clear()` in a service class bound to a table: the cache, not the table | directus-3 (it said "deletes rows from directus_users") | fixed (JS): only a field named model, entity or repository stands for the model | 8 |
| Middleware the whole app takes: `app.use(limiter)`, an inline function calling `lusca.csrf()` that skips some paths; only routes registered after it, and not header setters (helmet, `lusca.xssProtection`) | hackathon-starter-1, -2, -3; the tests | ok (JS): "Before it runs, limiter and lusca.csrf check the request." with `check limiter (rateLimit)` at the `app.use` line and `lusca.csrf() (not on every path)` | 8 |
| A server template's form with no `action` posts to the page it is on; `a(href='/account/unlink/github')` links send GET requests, matched to `GET /account/unlink/{}` | hackathon-starter-2, -4; the tests | ok (JS): "views/account/signup.pug (shown by GET /signup) sends it when its form is submitted", "…profile.pug (shown by GET /account) sends it when its link is followed" | 8 |
| Values checked with a validation package in the handler: `validator.isEmail(req.body.email)`, `mailChecker.isValid(…)` | hackathon-starter-2, -3; the tests | ok (JS): "It checks values with validator.isEmail, mailChecker.isValid and validator.isLength." | 8 |
| `module.exports = mongoose.model('User', schema)`; Mongoose `pre('save', function hashPassword() {…})` hooks named by their functions | hackathon-starter-2; the tests | ok (JS): the module is the model; "The model also runs the hooks hashPassword, updateGravatarOnEmailChange and clearExpiredTokens" | 8 |
| Passport and express-session on the request: `req.logIn(user)`, `req.logout()`, `req.session.destroy()` | hackathon-starter-1, -2; the tests | ok (JS): "Along the way it signs the user in or out (req.logout and req.session.destroy)." | 8 |
| Mail sent from several functions of one route (`sendPasswordlessLoginLinkIfUserExists`, `sendPasswordlessSignupLink`), and other work beside the tables (`deleteUserAIAgentData`) | hackathon-starter-1, -2; the tests | ok (JS): every function that sends mail is named; "Beside that it hands work to deleteUserAIAgentData." (not code said elsewhere: mail, tables, other services) | 8 |
| A client generated by oazapfts (`oazapfts.fetchJson('/shared-links', oazapfts.json({ ...opts, method: 'POST' }))` on `defaults.baseUrl`), and the code that hands its functions on as values (`asMutation(createSharedLink)`, `executeMutation(createSharedLinkMutation, …)`) | immich-1, -2, -3; the tests | ok (JS): "createSharedLink sends this request. createSharedLinkMutation calls it, from onSubmit." (302 SDK calls read in immich) | 8 |
| Events and jobs through decorators the project writes itself: `@OnEvent({ name: 'AlbumInvite' })`, `@OnJob({ name: JobName.X })` with `jobRepository.queue({ name: JobName.X })` and `queueAll(ids.map(…))`; `emit(force ? 'A' : 'B')` | immich-2, -3, -4; the tests | ok (JS): "On AlbumInvite, NotificationService.onAlbumInvite queues the job NotifyAlbumInvite, which NotificationService.handleAlbumInvite runs later and changes the table notification."; a worker's brief says who queues its job, a listener's who emits its event; a job nothing runs is not said | 8 |
| Projects looked at to fix them leave the held-out set: directus, immich and hackathon-starter after g20 (their `set` is now tuning, as are aspnetcore-realworld, fullstackhero, medusa, n8n, nestjs-boilerplate and nopcommerce, whose label was stale); new held-out keys for docmost, rallly and wikijs, written from source by agents that never ran Contexus | g20 per-project numbers | done; measured in g21 and g22: held-out 67% | 8 |
| Work done by generic code a controller closes: `DownloadClientController : ProviderControllerBase<…, DownloadClientDefinition>` runs `ProviderFactory<TProvider, TProviderDefinition>.Delete`, whose repository is of `TProviderDefinition` | radarr-4 | ok (.NET): "It deletes rows from the table DownloadClients." Each class that closes the generic class gives one table; a route keeps the one its controller binds, and other briefs say none of them | 8 |
| A resource whose name starts with a verb, with an id after it: `DELETE /api/v3/DownloadClient/{id}` | radarr-4 | ok (both): "Deleting a download client", not "Downloading a client"; `/users/{}/send-email` and `POST /Checkout/GetAddressById` still read the verb | 8 |
| A front end that builds every request through one helper with a base path set when it runs: Radarr's `createAjaxRequest({ url: '/movie/' + id, method: 'DELETE' })` | radarr-1 to -4 | gap (.NET): no sender is said; what the JavaScript tool reads of that front end is not checked yet | 8 |
| A route guard put on by the repository's own helper (`.RequirePermission(Permissions.Products.Delete)`, which only adds metadata) | fullstackhero | ok (.NET): `RequirePermission("Permissions.Catalog.Products.Delete")`, and the helper is not also listed as work | 7 |
| A message published by the handler of a domain event the work raises (eShop's OrderCancelledDomainEventHandler) | eshop | ok (.NET): code up to 4 calls deep counts when at most 2 places call it | 7 |
| A generic message from shared code (nopCommerce `EntityDeletedEvent<T>`, handled for 20 entity types) | nopcommerce | ok (.NET): said only with the handlers for the rows the work changes, else left out | 7 |
| The grader: text in brackets (`[Authorize(...)]`) was taken for a route parameter and erased | answer keys | fixed in the grader: only `/[id]` and `@[id]` are parameters; earlier runs undercount .NET attribute checks | 7 |
| The sandbox repositories have no dependencies installed (no `node_modules`), unlike a developer's checkout | every JS run | watch: types that come through a library are lost, so the sandbox undercounts what a real checkout gets | 7 |
| A table asked by name (`brief orders`, or its model class): what adds, changes and deletes its rows, from which routes and pages, what the database deletes with it, its triggers and hooks | table questions in the answer keys (12 projects, written from source) | better: tuning 80% of facts in g24 (51 of 64; 59% in g23, the first run: before it `brief` refused a table), held-out 41% (53 of 128; 34%), 1 wrong claim (held-out) | 9 |
| What changing a function touches: who calls it and from which routes, what it sends and writes | change questions in the answer keys | better: tuning 76% in g24 (45 of 59; 61% in g23), held-out 44% (54 of 122; 41%); held-out wrong claims went from 0 to 3, not looked at (held-out) | 9 |
| The repository as a whole (`brief` with no name): projects and frameworks, database, main areas, outside services, settings | overview questions in the answer keys | ok: tuning 100% in g24 (32 of 32; 88% in g23, which said novu keeps data in PostgreSQL from a test fixture's package), held-out 78% (50 of 64) | 9 |
| Questions left unanswered | the same keys | better: 9 in g24, all held-out (8 change, 1 table); 12 in g23 | 9 |
| A Postgres migration whose comment names a `backticked` table was read as MySQL, which blanked its "quoted" names | umami (`04_team_redesign`); the tests | fixed (both) | 9 |
| A trigger the key says the route does not run: formbricks' `survey_invite_delete_on_response_delete` deletes SurveyInvite rows when responses are deleted | formbricks-5 | disputed: the claim is true in the migration, the key's "must not say" is too broad; still counted as wrong | 9 |
| Ghost's own endpoint framework (controllers as objects with `query`), senders in another package of the same repository (novu's front-end client), a worker job named through a constant, EF change tracking deleting child rows (eShopOnWeb `RemoveEmptyItems`) | table and change keys | gap | 9 |

## Projects and setup

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| Monorepos with workspaces (cal.com, formbricks, n8n) | every run | ok | 1 |
| A repository with both .NET and JavaScript | the guard check | ok | 1 |
| Very big projects: memory and time | every run | watch: formbricks uses 3.1 GB; orchardcore (.NET) takes 9.5 min | 5 |
| A Node version too old for the store | the launcher run as Node 20 | ok: "needs Node.js 22.13 or newer" | 2 |
| Output piped into `head` that closes early | the tests | ok: the command ends quietly | 3 |
| Path aliases: SvelteKit's `$lib` (written by SvelteKit when it runs, so not in the repository) | the tests | ok; an alias the reader cannot resolve is listed in `gaps.md` | 3 |
| Windows paths | no Windows machine in the sandbox | not checked | later |
| Routes or calls a project is known to have but the tool missed | `expect` in projects.json | **gap**: express has no routes; squidex and umbraco (JS) have no calls | 7 |

## Teams and other repositories

| Case | Sandbox check | Status | Group |
|---|---|---|---|
| `link` matches calls to the services that answer them | link runs | ok | 1 |
| A linked repository changed since it was fetched | link twice across a change | not checked | 7 |
| Pages committed by a teammate | decision for later: they would have to be refreshed at commit time | open | later |

## Documents from Jira and Confluence (preview.4)

Phase 1 is the core's side only: a knowledge store written by hand as a connector will write it. Nothing reads from
Atlassian yet. Checked in `js/test/documents.test.js`; a sandbox check follows once a connector exists and a test
site is available.

| Scenario | How it is checked | Status |
|---|---|---|
| A repository with no documents configured answers exactly as preview.3 | every retrieval reply compared byte for byte | ok (test) |
| A document's sentence passes for code fact | basis `stated` on every path; text marks "stated by <key> version <n>" | ok (test) |
| A walk (`slice`, `impact`) follows a document as if it were a call | slice holds no document; document relations are a fixed list outside the walk lists | ok (test) |
| What a document says about code is lost in `impact`/`context` | their own section, each tie with its rule | ok (test) |
| A question about the past gets today's text | `at=` and `rev=` pick the version in force by the source's time; commit date said as "by date" | ok (test) |
| A version that exists but was never read is answered from its neighbour | listed as not held, document left out, note says no other version is given | ok (test) |
| Business text ends up in git (store, kept revisions, pages, links) | every file of the repository scanned for marker text after index, brief and every tool | ok (test) |
| The knowledge folder is inside a repository (CONTEXUS_HOME set there, or the home folder is itself a git repository) | refused when read and when written | ok (test); a home folder that is a dotfiles repository needs CONTEXUS_HOME set, said by the error |
| Another account signs in on the same machine | its own store; the other's never used; none signed in → nothing answered | ok (test) |
| Access to a page is lost | every version, section and tie deleted; not in any reply at any time; text not left in the file | ok (test) |
| A person's name or email reaches the store | fields that name a person refused at write | ok (test) |
| Automatic sync hangs or fails | separate process, stopped after the timeout; the answer comes anyway with a note | ok (test, without a connector) |
| A scope is removed from `sources.json` | its documents stay in the store and are no longer answered | ok (test) |
| An issue moves project (its key changes); a page moves space | not checked (connector phase) |
| Trashed then restored page; purged page; restricted page | not checked (connector phase) |
| Token expired, revoked, or refresh token reused | not checked (auth phase) |
| Rate limits, 5xx, a sync killed midway, clock skew at the source | not checked (connector phase) |
| A deleted Atlassian account (personal data reporting) | not checked (connector phase) |
| Two repositories configured for the same site share one store | not checked |

## Hardening of the published preview.6 (2026-12-25)

Run on the packages as published, in a home folder of their own, on fifteen repositories not used before, and
against a stand-in for Atlassian's server. Method, evidence and numbers: docs/hardening-preview-6.md. "fixed" means
fixed on the branch `hardening-p6` with a test in `js/test/hardening.test.js` or `test/Ctx.Tests/HardeningTests.cs`;
the published packages still have the defect.

| Scenario | What should happen | Result |
|---|---|---|
| A private key written over several lines in source | no line of it in any reply | **failed** in preview.6 (the lines between BEGIN and END were shown); fixed |
| `services.txt` names `/`, `..`, the home folder or a folder that is no project | refused in a sentence, nothing walked | **failed** (the disk was walked for minutes); fixed |
| First question about a store of 2.6 GB (31,302 files) | answered | **failed** (aborted, out of memory, every time); fixed: questions get the memory a read gets |
| Express app handed to `module.exports = function (app)`, handlers exported through a wrapper | routes with their handlers | **failed** (0 of 26 routes); fixed (26 of 26) |
| React Router with `react-router-auto-routes` (nested folders) | routes read, or a gap | **failed** (4 of 72, no gap); fixed (63 of 72, the rest listed in docs/reader-gaps.md) |
| A handler the reader cannot follow | said, not replaced by the registering function | **failed**; fixed |
| `dotnet restore` made after a read of a fresh clone | seen as a change and read again | **failed** (needed `--force`); fixed, and the read says when packages are missing |
| A .NET store written by preview.5, asked by preview.6 | the reply says another build wrote it | **failed** (only `status` said so); fixed |
| `versions.db` that is not a database; `store.db` missing a table | a sentence with what to do | **failed** (SQLite's own words); fixed |
| An entity name of 2 MB over MCP | a sentence | **failed** (SQLite's own words); fixed |
| Document store readable by other accounts of the machine | this user only | **failed** (0644/0755); fixed (0600/0700) |
| Lock left by a dead process, a garbage lock, a lock that is a folder | taken over | ok (within 4 s) |
| Lock held by a live unrelated process with a reused process id | waits, then says who holds it | ok; the wait cannot tell a reused id from the reader |
| Store truncated, pages overwritten, random bytes | a sentence; `index` repairs | ok |
| Read killed (-9, TERM, INT) early, midway and late, both packages | earlier store intact, next read works | ok |
| Six reads and 24 questions at once; 200 MCP requests during a read | all answered the same, store sound | ok |
| 45 malformed or hostile MCP requests | an error each, no crash | ok |
| MCP `repo` outside the repository; git options in `rev` / `from` | refused, nothing created | ok |
| 20 planted secrets, prompt-injection text in comments and documents, symlinks out of the repository | masked; quoted as data; not followed | ok (except the key above) |
| Install: npm -g, dotnet tool, npx, dnx; no Node, Node 18, no .NET reader; wrong command, option, agent | works, or a sentence and a non-zero exit | ok |
| Upgrade preview.4 → 6 and preview.5 → 6, both packages | said by `status` and `doctor`; `index` reads again | ok |
| `global.json` pins an SDK that is not installed | the read works all the same | ok (`dotnet restore` itself fails there) |
| Jira and Confluence against a stand-in: scope, new and closed stories, edits, `at=`, 250 issues paged | as the source has it, nothing outside the scope asked for | ok |
| Page deleted, issue deleted, one page 403, space hidden, access back | removed whole; said; read again | ok |
| Source answers 503, bad JQL, sync killed, second sync at once | nothing removed, said as partial; resumes; refused | ok |
| Sign-in expired; automatic sync within and past its window; eight questions at once | signed out and deleted, said; one sync | ok |
| Two repositories on one account with overlapping scopes | each answers its own scopes | ok; a deleted repository's claim on its documents stays until sign-out |
| An issue moves project | old key not readable, new key read | ok |
| MapHealthChecks, MapForwarder | a route | fixed in the second round (routes answered by a library) |
| Prisma `include`, `select`, nested writes | the related tables | **failed** (only the first table); fixed; not written in the code → a gap |
| Mongoose models through an index file or a factory, schema statics and methods, rows from a helper | the collection read or written | **failed** (1 of 16 reads in one repository); fixed; a plugin's static → a gap |
| Express app handed over under another parameter name, or only to mount a router; `app.param` | routes with their prefix; a gap | **failed** (1 of 8 routes); fixed; `app.param` → a gap |
| Tables scored from `boundary.json` | the same as the tools answer | the summary there stops at three calls and 24 lines: score from `slice` (scripts/score-tables.mjs) |
| First question on a 2.6 GB store | answered in reasonable time | 173 s after the first round, 99 s after the second, same kept revision |
| Jira and Confluence on the real test site, read-only | sign-in renewed, sync, history, evidence | ok (docs/hardening-preview-6.md) |
| Mongoose `populate`, TypeORM eager relations, `req.user.save()`, `MapIdentityApi`, a prefix built by reflection | a table or route, or a gap | **not read**; said only for the prefix (docs/reader-gaps.md) |
| An answer that lists nothing unresolved | still says it is not everything | **failed** (read as complete); fixed: `slice`, `impact`, `context`, `show` and `brief` say so |
| Minimal APIs: a row changed and saved in one route, `Update` of the same table in another route of the file | a write of the first route | **failed** (no write, nothing said); fixed: each lambda by itself |
| EF Core: a child collection changed through its parent, saved with `SaveChanges` alone | a write | **not read, not said** (docs/reader-gaps.md) |
| React Router: `app/routes.ts` by hand with the route files outside `app/routes` | routes or a gap | **not read, not said** |
| A `Map` of functions called by a name chosen at run time | possible calls or a gap | **not read, not said** (an object of functions is followed as possible) |
| A name of 60,000 characters asked for | a sentence | ok; 200,000 cannot be passed as one argument on Linux or Windows at all |
| The final preview.7 packages: install, upgrade from the published preview.6, clean machines, 18 security checks | pass | ok on macOS and Linux; Windows only in CI |
