# What the readers do not read yet

Known gaps of the two readers and of retrieval, as of 1.0.0-preview.7 (2026-12-25). A gap here means the fact is
absent from the store, not that it is wrong. Where a reader sees that something is there and cannot name it, it says
so in the store (an `_open` flag, an `unresolved` gap, `possible`), and that is listed under "said as open" and is
not a gap in this sense.

This list is what is known, not all there is. The reader follows the ways of writing code that it knows; another
way leaves no fact and often no gap. For that reason every `slice`, `impact` and `context` reply, and `show` on the
command line, says that it is what the reader found and not everything the code does, also when it lists nothing
unresolved. How much was found on real repositories is in "Measured accuracy and tested limits" in
[details.md](details.md).

For the release of preview.7 the lines of the sections "What a connection carries" (JavaScript), "One walk for every
reply" and "Not read, found by the hardening phase" were each run again on a small project, and the lines that no
longer held were corrected. The sections on tests, package versions, review and paths were not run again.

## How a fact says whether its code runs

| In the store | Meaning | Who decides |
|---|---|---|
| no mark | The code is on the way: it runs when the code around it runs. | |
| `cond: true` | Under a condition (an `if`, `?:`, `?.`, a `switch` case). | The reader, from the syntax. |
| `unreachable: "<reason>"` | The reader's analysis says it does not run, and the reason says what that rests on. Today only: a block that checks for null what a method of the repository returns, when no return of that method, nor of anything that implements or overrides it, gives null by the compiler's nullable analysis. The fact is kept. Retrieval shows it apart ("in code that does not run, by the reader's analysis") and does not follow it. | The .NET reader, `NullChecks.cs`. |
| `possible: true`, or a row in `gaps` | Not resolved: the reader could not tell which code runs (a call through an interface with several implementations, reflection, a name built at run time, code that does not compile). | Nobody: it is said as unknown. |

Nothing is taken out of the store because of an analysis. Code without nullable annotations (an older library, a
project with `<Nullable>disable`) gives no `unreachable` mark.

## What a connection carries (`sends`, `takes`, `answers`, `reads`)

### .NET reader

Not read:

- Queued jobs: the reader has no `enqueues` edge, so there is nothing to put fields on.
- Messages sent by name to Service Bus, RabbitMQ or Kafka, where the body is bytes or a message object built elsewhere.
- A `publishes` edge inferred from "message created, send not followed": it has no site to read fields from.
- RestSharp `AddJsonBody`, `ObjectContent<T>`.
- A response read as text and then deserialised (`JsonSerializer.Deserialize<T>(await ReadAsStringAsync())`).
- FastEndpoints answers (sent with `SendAsync`, not returned).
- Error answers (`BadRequest(x)`, `NotFound(x)`, `StatusCode(…)`), views, files, redirects: `answers` is the success answer only.
- Visual Basic: bodies and the attribute fallback are C# only.
- The wire name of a member when a naming policy of the serialiser sets it (camelCase by default in ASP.NET Core).
  The reader records the declared name and `named: declared`; the core then compares names loosely and says so.

Said as open: a dictionary, `object`, a type parameter, a package type or `HttpContent` given as a body; an
abstract class, interface or package base class sent; several success returns of different shapes.

A list body or answer (`List<Item>`, `Item[]`) is recorded with the fields of the item, and `_type` names the list.

### JavaScript and TypeScript reader

Not read:

- Calls made with Node's own `http`/`https` clients: they are not recognised as call sites at all.
- What is read from a response that came through the repository's own helper (`api.get('/x')` then `data.foo`).
- Bodies of jQuery `data`, RTK Query, generated OpenAPI clients, the repository's own client classes, HTML form sends, `formData()`.
- Responses of Angular observables, Nuxt `useFetch`, undici `request`, oazapfts.
- A body followed into other functions or into a schema (zod, a DTO class): recorded as `takes_open`.
- A listener that switches on the event name; the fields of `publish(new OrderCreated(...))` (a class instance: the
  event is recorded, what it carries is not).
- ts-rest answers; pages and loaders.
- A worker's `takes` (`job.data.x`) is written on the `runs_job` edge. The boundary file has no way in for
  `runs_job` yet, so these fields are in the store and are not compared across repositories.

Said as open: a body or request passed whole to a function; a spread that is not a literal; a variable of unknown
shape; a response that is returned, stored, spread, iterated or passed on. Handing the whole request to a
function marks `takes_open`, which is conservative and common, also on GET handlers.

## Across repositories

- A neighbour that is not a folder on this machine (a git address) is not read for a question about the past.
- The revision of a neighbour at a past commit is established only when links were kept at that commit, or when
  that commit pins the neighbour as a submodule. Otherwise it is a candidate by commit time and is said to be one.
  Lock files, package versions, image tags and deployment records are not read as evidence of which revision
  was in use.
- Two repositories that are both submodules of a third are not placed through the third's pins.

## What retrieval gives, and where it stops

`brief` is the same rendering for every store since Milestone 3; the earlier brief of JavaScript-only stores, with
its titles and sentences, is removed. Its tests now check the facts, their file and line, how each was arrived at
(resolved, or inferred and by which rule) and what must be absent.

A route read without the prefix it is served under (`partial`: its router or plugin is mounted where the reader could
not see) fits a request only where it takes no word of the request for one of its own values. A value in the request
(a number, a UUID, a long hexadecimal id) may fill one: the route is then answered, marked as a partial match and not
a confirmed one (`PARTIAL MATCH:` first in `brief`, `fit: partial` on the match, the note in `resolve`, `slice`,
`impact` and `neighbours`). A request no route fits otherwise gets the routes that fit it in
part, as candidates. The note says their prefix was not read and that which one answers is not known, and nothing is
walked (2026-12-22: Wiki.js `DELETE /_api/users/{}` was answered with the steps of a group's `DELETE /{}/users/{}`).

What the tests showed is not served yet:

- A `switch` on what the caller gives: the call says "in the case permission is ...", and the caller's call says
  "gives permission = ...". The walk does not narrow to that case: every case is shown, each under a condition.
  The same holds for a listener that switches on an event's name.
- An override: a base method's call of its own method (`this.deleteMany()`) is shown to the base method, beside
  the override that runs for a subclass. The base method is not taken off the way.
- A constructor is not walked from a route that uses the class: a setting read in a constructor is reached with
  `slice <Class>.constructor`.
- Two tables of one name in one repository: a relation, trigger or hook declared in a project apart from the
  writing code's project (neither names the other as a package or imports from it) is shown apart, as maybe of
  another database, and not followed. The table's own reply gives all writers as writers of one table, told apart
  by library and file only.
- A model class asked about by name is not answered as its table; the table's line names its model.
- A model hook is listed with a route only when a write there is made through the hook's library; the reply
  says how many were not listed. Triggers are always listed. Hooks and triggers are listed and not walked.
- Middleware a route names, with no call the reader made for it, is found by a class or function of exactly
  that name, and said to be "found by the name the route gives" (inferred).
- A route whose handler is an expression the reader could not follow: only the route's own line is walked, and
  the reply says so.
- `brief` with no name prints `.ctx/README.md`; nothing sums up the databases or the areas of routes.
- The `unreachable` mark is shown by the retrieval tools, `flow`, `callers`, `show` and the boundary file. The
  Markdown pages do not show it yet.

## Tests (Milestone 4)

A `tests` fact is a relationship read from the text. It is never coverage: nothing is run, and a reply with tests
says so.

- A test case is known by an attribute of xunit, NUnit or MSTest, or by an `it`/`test`/`specify` call in a file
  the JavaScript reader takes for a test file. Test cases made another way are not known as such: a custom
  attribute that derives from `FactAttribute`, SpecFlow and Reqnroll steps, a table of cases built at run time,
  a `test()` call through a wrapper of the repository's own.
- What a test touches is what its own code, a helper written with the tests up to three calls in, or the
  set-up that runs before it, calls, creates or requests. Not seen: code reached through a container
  (`services.GetRequiredService<T>()`) or through reflection.
- Set-up (package A, 2026-12-21). .NET: the constructors and fields of the test class and of the test classes
  it derives from, methods with `[SetUp]`, `[OneTimeSetUp]`, `[TestInitialize]`, `[ClassInitialize]`,
  `InitializeAsync`, and for a class the constructor is given (a fixture written with the tests) its
  constructors, `InitializeAsync` and overrides. JavaScript: `beforeEach`, `beforeAll`, `before`, `setup` of
  the describe blocks a case is in (each is code of its own, `test_hook`), and what the file does as it is
  loaded. The fact says which (`setup`). Not seen: `IClassFixture<T>` with no constructor parameter, a set-up
  file named in the test runner's configuration (`setupFilesAfterEach`, `globalSetup`), `afterEach`.
- A request sent through a mediator by a test reaches the application's handler and its pipeline behaviours
  (`mediator.handler`, inferred), whether the request is created in the call or held in a variable. Not when
  the test class, a class it derives from or one it is nested in makes a stand-in for the mediator.
- Stand-ins: a `mocks` fact says what code puts a stand-in in place of. .NET: `Substitute.For<T>()`,
  `new Mock<T>()`, `Mock.Of<T>()`, `A.Fake<T>()`, of an interface or an abstract class, when the library's
  package resolved. Of a concrete class none is said (its members that are not virtual still run; the virtual
  ones that do not are then related though they are replaced), nor of `Substitute.ForPartsOf<T>()`. JavaScript:
  `jest.mock`/`vi.mock` of a file of the repository, `{ provide: X, useValue | useFactory }` and
  `overrideProvider(X)` in a test file, `jest.spyOn(x, 'm')` given another implementation, and a value that is
  not an instance of the class handed to a constructor whose parameter is typed with that class. In both: a
  class written with the tests that implements an interface of the application, when the test or its set-up
  makes one (a hand-written fake). The core says them of each test case they hold for (`origin: derived`). A test case is not related to what it calls on a
  stand-in, nor to code it reaches only through one; the reply counts such cases in a note. Not seen: a fake made by a
  container registration in the test's host (`services.AddScoped<IMailer, FakeMailer>()` inside a
  `WebApplicationFactory`: the real implementations stay `possible`), `jest.mock` of a package, automatic mocks from a `__mocks__` folder, a mock made by a helper more than three calls in.
- A test class given a fixture that derives from `WebApplicationFactory<T>` starts the application `T` is in:
  each of its cases is related to that application's entry point (`test.starts-application`, inferred), and so
  to what the entry point calls as it starts. Not to what a route written in the entry point does when it is
  asked. What start-up reaches by reflection (`ApplyConfigurationsFromAssembly`) is not reached.
  The rule needs the fixture's base class to be read: where the test project's packages are not on the
  machine (`Microsoft.AspNetCore.Mvc.Testing` unresolved) the fixture has no `inherits` fact and no case is
  said to start the application (seen on eShopOnWeb's functional tests, all 43 packages missing).
- A class whose method has a type in its signature that did not resolve gets no `implements` fact for that
  method, so a walk through the interface stops there (seen on clean-architecture read without `ErrorOr`).
- How sure (`certainty` on the fact and on the reply's item): `observed` when every step from the test to the
  code was read as written, `inferred` when a step was worked out by a rule, `possible` when a step is one of
  several things that may run. Where a walk keeps one way to a piece of code, the certainty is of that way.
- A reply with no related test says which it is: no test cases in what was read, or test cases there and no
  relationship found. A related test is one to look at or run: it is not said to fail when the code changes.
- A test that starts the program as another process (`execa('node', [cli])`, a spawned command-line tool) is
  not related to what the program runs, and code a test reaches through a table it is looked up in by name (a
  map of rules) is related only as far as the table is read (seen on commitlint, 2026-12-21).
- Requests: `HttpClient` calls in .NET test code, and `supertest` in JavaScript when the verb is called on
  `request(app)` itself. An agent kept in a variable (`const agent = request.agent(app)`), Playwright and Cypress
  page visits, and `fetch` against a server the test starts are not tied to a route.
- A request written with its values (`DELETE /orders/3`) is tied to the one served route whose shape fits best,
  and said as inferred (`route.shape`). When two fit equally it stays tied to the address as written.
- Indirect is by the calls the store has: what the walk up cannot follow (an interface with no implementation
  found, a callback, a message between services) ends it. A test in another repository is not related.
- By name only: `XTests`, `XTest`, `XSpec`, `XShould`, `XFixture` and one type named `X`; `x.test.ts`, `x.spec.ts`
  or `__tests__/x.ts` and the file `x` beside it or one folder up. More than one candidate gives no fact.
- A kept revision written before this milestone has no `tests` facts; for it, tests are told by their files as
  before, with no relationship named.

## Package versions (Milestone 4)

- Resolved versions are read from `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`,
  `packages.lock.json` and `obj/project.assets.json`. Not read: `bun.lock`, Paket, `Directory.Build.props`
  conditions, a version set by an MSBuild property (`$(AspNetVersion)` is given as written).
- Only packages a project declares are given: what they bring in with them (transitive) is not in the store.
- A yarn lock is matched by the name and the range the manifest writes; a range written differently in the two
  files gives "not recorded".
- Deployed is only what `.ctx/deployed.json` says. Image tags in Dockerfiles, compose files and Kubernetes
  manifests are not read, and would say what is asked to be deployed, not what runs. Linking to another
  repository does not use the record: a neighbour's revision is still recorded, pinned or a candidate by time.

## Review (Milestone 4)

No new tool. `compare from=<base>` gives what changed as facts (routes and their fields, tables, checks, calls,
packages with declared and resolved versions, tests facts, unresolved); `context diff=<base>` gives, for the
changed code, what it does, what uses it, the ways in, other repositories, and the tests related to it with
their relationship, and names a changed thing no test is related to. Neither says whether a change is right.

- `context diff=` is about the working folder: for two commits neither of which is checked out, `compare` gives
  the changes and `context` cannot be asked.
- A change inside a method that alters no recorded fact (a constant, a calculation) is in neither; `compare`
  says how many members have other text and the same facts.

## One walk for every reply (package B, 2026-12-21)

`slice`, `impact`, `context`, `brief`, `flow` and `callers` take their steps from one module (`js/src/walk.ts`).
A step the stored facts settle is given as it is. A step that rests on a rule names the rule. Where several
pieces of code could run and the facts do not say which, each is `possible`: never one picked, never all given
as if all ran.

Rules of the walk: `ctor.field-initialiser`, `ctor.static` (once for the type, so under a condition),
`ctor.implicit-base`, `di.constructs` (the container makes the object this code is given),
`dispatch.receiver-type` (the override of the class the object is), `dispatch.override` (possible),
`dispatch.implementation`, `di.wrapped-service` (a decorator calls the service it wraps; possible).
Rules the readers write: `di.registration` (.NET: the last unkeyed registration, or the one with the key asked
for; JavaScript: `useClass`, `useExisting`, `useFactory` for the token of an `@Inject`), `di.container-resolve`
(JavaScript: `container.resolve(Class).method()`), `call.implementation-of-interface`.

The same marks on every reply: the rule, `possible`, under a condition, does not run (with the reason), test,
stale. `show`, `evidence`, `compare` and `neighbours` carry them too; a CLI answer marks each line that cites a
file changed since the read with `[STALE]`.

Left as they are, and known:

- A step worked out by the walk has an id `f:<stored fact>~<step>`. `evidence` shows the stored fact it rests
  on, and says so; the rule is on the step, not on the stored fact.
- .NET: an auto-property with an initialiser is not told apart from a property with accessors, so its
  initialiser is not a step of making the object. Operators and implicit conversions leave no fact and no gap.
- .NET: reflection (`Activator.CreateInstance`, `Invoke`, `GetService(Type)`) is a gap at the call, on the
  method; what it creates is not followed.
- JavaScript: a class that implements an interface is not stored with an `implements` fact for its members, so
  the reader writes the possible calls itself (at most 4 classes; more leave none, and no gap yet).
- JavaScript: an inline listener inside a function stays with that function (only its lines handle the event);
  only a listener at the top of a file is code of its own.
- JavaScript: a call on a value with no type leaves one gap for the function it is in, only when the name
  called is a method somewhere in the repository.
- JavaScript: `cond` is on calls, creations and writes; a table read, an HTTP call or a setting inside the same
  `if` is not marked.
- JavaScript: prototype methods (`F.prototype.m =`) and `F.call(this)` (the method is not a thing of its own; what
  it calls is given to the file), ``test.each`…` ``, and `axios.create({ baseURL: process.env.X })` tied to its
  setting (a `baseURL` written as text is tied). `exports.a = helper` is read, as a route's handler and as a called
  function.
- JavaScript: a call through an object of functions by a name chosen when the program runs (`table[name](x)`) is
  followed to every member as `possible` (`call.member-by-name`). A `Map` of functions (`m.get(name)(x)`) is not
  followed, and nothing says so.
- Middleware at a mount (`app.use('/x', auth, router)`), Nest pipes and class interceptors, and ASP.NET middleware
  (`app.Use`, `UseMiddleware<T>`) are not steps of a route. An ASP.NET endpoint filter is named on the route as a
  check; what its code does is not a step.
- A hosted service is not a way in: its registration is recorded, `impact` lists `ExecuteAsync` as a user of what it
  calls, and it is not listed with the routes and jobs.
- Packages: the version asked for is the one read (the version a restore names, or the one the project file
  declares; the lowest version of a range such as `[1.0.0, )`). With restore output whose folders are not on
  this machine, it is read from this machine's NuGet cache. Only when that version is not there, the nearest
  later version of the same major version is read in its place, and that is never silent: the project has a
  gap `package read in a version other than the one asked for (degraded)` naming each (`Fake.Later 3.1.0, read
  in place of the 3.0.0 asked for`), the project carries `degraded`, and every fact resolved through such a
  package carries `degraded` with the same words, which `brief`, `slice`, `impact`, `context` and `neighbours`
  print. Another major version is not used: the package is said to be missing. Nothing is downloaded and
  nothing of the project runs. The same rule holds for the packages a package depends on, and with no restore
  output at all. `flow`, `callers` and `show` do not print `degraded` on a line (the gap is in `gaps.md`).
- Code that does not run (a block behind a check for null that is never null) is decided by where the call is
  written in the file, not by its line: a call after the block on the same line runs. Two calls of the same
  method on one line, one inside the block and one after, are one fact, and it is not marked.
- A test method whose framework package did not resolve is a test case by the name of its attribute
  (`Fact`, `Theory`, `Test`, `TestCase`, `TestMethod`…), and every `tests` fact from it says so (`case_by`).

### Checked the same in every reply

`test/Ctx.Tests/WalkTests.cs` asks `slice`, `impact`, `context`, `neighbours` and `evidence` for the same fact
and compares basis, rule, `possible`, condition and does-not-run, and checks the sentences of `brief`, `flow`,
`callers` and `show` against them. `js/test/walk.test.js` does it for a file changed since the read: every
reply marks what it cites from that file, and nothing else. Two disagreements came out of writing these and
are corrected: `show` listed a caller of an interface's member for a class that the key or the registration
rules out, and `impact` gave that caller's route as a way in.

### Cases of the audit that are not reproduced

The audit's probe fixtures were in a scratch folder that was cleared before package B. Smaller ones were
written again and are kept in the repository: `js/test/fixtures/walk/` with `js/test/walk.test.js`, and the
fixtures inside `test/Ctx.Tests/WalkTests.cs` and `PackageCacheTests.cs`.

- Audit 2.1 item 3, second half: `flow` of a minimal-API route walking all of `Program`. On the new fixture a
  route's flow has only the lines of its own lambda; the case that showed it is lost. `WalkTests` checks that
  one route's steps and unresolved items are not said of another.
- Audit 2.2, the table of disagreements between replies: not run again row by row. The rows that package B
  changed are covered by the tests above; the others are not checked again.
- Audit 2.4, the note on `sql` and files changed since the read: not checked again.
- The real repository of audit 2.1 item 2 (clean-architecture, restore made in a container) was read again
  before the package rule became exact-version-first (88 test cases, 3,110 facts between things, against 0
  and about 2,200). It was not read again after that change.

## Other

- SCIP indexes are not read (docs/scip-assessment.md).

## Paths and line ends (release validation, 2026-12-21)

Checked by `js/test/paths.test.js` on every system CI runs.

- Lines that end CR LF give the same facts at the same lines as LF. The `code_hash` of a C# method is of its text
  as written, line ends included: the same code checked out with CR LF on one machine and LF on another is
  compared as changed. A store is compared only with revisions written on the same machine, so this shows only when
  a `.ctx` folder is copied between machines with different line-end settings.
- An import written in another case than its file (`'./Load'` for `load.ts`) is not followed, also on disks that
  take the two for one. It is recorded as a gap at its line ("import of a file the reader did not find"); TypeScript
  refuses such an import by default (`forceConsistentCasingInFileNames`) and it fails on Linux.
- Repositories named with forward slashes, backslashes or a relative path are read and answered from. Folders
  deeper than 260 characters are read on macOS and Linux. **On Windows they are not**: SQLite opens no store at a
  path that long, and Windows starts no program inside such a folder. Read the repository from a shorter path.
- With git's `core.autocrlf` (the Windows default), a commit is read from its files as git keeps them, not converted
  to CR LF, so its facts match the lines read from git at that commit. The working folder is read as checked out:
  a revision read there and the export of the same commit can be two revisions when the line ends differ.

## Not read, found by the hardening phase (2026-12-25)

Found by reading public repositories the readers had not seen, against answer keys written from the source alone
(docs/hardening-preview-6.md). "Said" means a gap is recorded or the reply says it; "not said" means the fact is
simply absent.

Routes:

- A route prefix that comes from a package that is not on the machine (a base class or extension method of a
  submodule or an unrestored package) is read as `/{}`: the route is there with its file and line, its full path
  is not. Said (the route is marked as having an unknown prefix).
- Express: routes registered in a loop over a table of names (`app.get(`/api/${name}`, …)`) are read once with
  `{}` in place of the name, not once per name. Routes registered from a table whose handler is a field
  (`app[route.method](route.path, (req, res) => route.action(req, res))`) are read with their path; the handler is
  not followed. Said: `flow` and `slice` say the handler could not be followed.
- Express: a router handed to `app.use()` as the result of a call the reader cannot follow is not mounted, and its
  routes keep the path they were registered with. Said ("router mounted nowhere the reader could see"). A route
  whose path is a regular expression is a gap, not a route.
- Express: an app handed to a function as an untyped parameter is read when the parameter is named `app` or
  `router`, or under any name when a handler of two or more parameters is written there
  (`server.get('/x', (req, res) => …)`); under another name the routes are marked as maybe having a prefix. With
  handlers given only by name under another parameter name it is not read. Not said.
- Express `app.param('id', fn)`: what `fn` reads or checks is not added to the routes with `:id`. Said (a gap at
  the call).
- Passport: what a strategy's verify function reads or writes is laid on the callback route in one repository
  tried and only on the function itself in another. Not said where it is missing.
- Routes a framework generates from one call (`MapIdentityApi<TUser>()`) are absent. Not said.
- ASP.NET: a prefix written as text with a value in it (`app.MapGroup($"/api/{type.Name}")`, `"/k/" + name`) is
  kept, with `{}` for the value (`GET /api/{}/list`). A prefix that a method gives back, or a group handed to
  another method that maps the routes (as when groups are made by reflection over the types of an assembly), is not
  known: the routes are read without it and marked as having a prefix that is not known.
- React Router: the file-name conventions (flat routes, `@react-router/fs-routes`, `remix-flat-routes`, nested
  folders with `react-router-auto-routes`) are read. `app/routes.ts` that lists routes by hand is a gap when there is
  an `app/routes` folder, whose files are then read by their names. With the route files elsewhere no route is read
  and nothing says so. The root layout's `loader` is not a route, and what it reads is not added to the routes
  under it.

Tables:

- Prisma: tables reached through `include`, `select` and nested writes in `data` are recorded. A relation named
  only in `where` is not a read of the other table. `connect`, `disconnect` and `set` are a write of the other
  table only when its rows hold the key. An `include` or `select` that is not written in the code is a gap. An
  implicit many-to-many join table (`_RoleToUser`) is not a table in the store. Rows the database deletes by a
  cascade are not writes of the route (the relation carries `on_delete`).
- Mongoose: models re-exported by an index file, schema statics and methods, rows a helper gives back and models
  asked for by name, and models made by a function the index file calls are read. A static with no code in the
  repository (a plugin's, `User.paginate`) is a gap. `.populate('author')` is not a read of the other collection,
  and a row that comes from the request (`req.user.save()`) is not tied to its model. Not said.
- TypeORM: an eager relation, relations loaded with `relations: [...]`, and a join made with
  `createQueryBuilder(...).leftJoinAndSelect(...)` are not reads of the other table. Not said.
- EF Core: `Include` is a read of the other table. A row changed and saved in one method, or in one route's lambda,
  is a write (`ef.changed-then-saved`). A child collection changed through its parent and saved with `SaveChanges`
  alone (`order.AddLine(...)`, `order.Lines.Add(...)`, `user.Subscription.AddReminder(...)`) is a write of no table.
  Not said. When the parent is written with `Update` or `Add`, the parent's table is a write and each child
  collection's table a `possible` one (`ef.saved-with-parent`). ASP.NET Identity's own tables are recorded for the
  `UserManager` calls the reader knows; others are not.
- MediatR: a notification's handler is added to the route that publishes it, also through another handler
  (`mediator.handler`, inferred). A domain event is tied to its handler where the event is created, whether or not
  its publishing is found. Not followed: a handler found only at run time (a pipeline built by reflection), and
  everything behind MediatR when its package did not resolve.
- .NET, a clone that was never restored: when its packages are not in this machine's NuGet cache either, calls into
  them (MediatR, EF Core) are unresolved and what a route reads may be missing. Said by the read ("Packages: for N
  projects none of the packages could be found…"). When they are in the cache they are read from there, and a
  version other than the one asked for is a gap. A `dotnet restore` made afterwards is seen as a change by the next
  read.
- A git submodule that is not there and holds shared code: the projects that reference it do not compile cleanly,
  the gaps name the reference in each project, and routes lose their prefix and what they read. Not said on each
  route.
- `boundary.json` holds a summary of what each route does, to three calls from the handler and at most 24 lines
  (`does_more` counts the rest). The whole of it is what `slice` and `flow` answer.

Callers:

- A function that is only handed on as a value (a callback) has no `calls`; the places are `references`, shown as
  "hands it on" and counted in "N places call". A middleware named in a route is a caller of that route
  (`express.route-middleware`); the same line is listed again for the file, as a reference.
- Calls through an object of functions by a computed name are followed as `possible`; through a `Map` they are not
  (see "One walk for every reply").
- A listener (`bus.on('x', …)`) is tied to an event only when something in the repository emits `x`.

Size:

- The largest repository read was 31,302 files (n8n): the read took minutes and several GB of memory, and the first
  question after it keeps the store as a revision, which takes over a minute more (numbers in docs/details.md).
  Nothing is printed while either runs.
