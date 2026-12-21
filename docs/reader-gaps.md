# What the readers do not read yet

Known gaps of the two readers and of retrieval, as of Milestone 4. A gap here means the fact is absent from the store, not that it
is wrong. Where a reader sees that something is there and cannot name it, it says so in the store (an `_open`
flag, an `unresolved` gap, `possible`), and that is listed under "said as open" and is not a gap in this sense.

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
- A listener that switches on the event name; `publish(new OrderCreated(...))` (a class instance).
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
(resolved, or inferred and by which rule) and what must be absent. What that showed is not served yet:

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
- What a test touches is what its own code, or a helper written with the tests up to three calls in, calls,
  creates or requests. Not seen: code reached through a mock or a container (`services.GetRequiredService<T>()`),
  through reflection, through a base test class's set-up method, or through `beforeEach`.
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

## Other

- SCIP indexes are not read (docs/scip-assessment.md).
