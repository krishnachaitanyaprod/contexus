# Answer-key check

Can questions about a repository be answered from its `.ctx` folder alone, and what does each answer cost?

## How it was done (2026-12-16 and 17, versions 0.5.0 to 0.7.1)

1. For each sample repository an AI agent read the source only (it was told never to open `.ctx`) and wrote
   questions with answers, each with file and line as evidence. The keys are AI-written from source, not
   hand-checked.
2. A second agent, which had not seen the answers, answered using only `dotnet ctx` commands. It was told
   never to open a source file. Every command and the size of its reply was logged.
3. A third agent compared each answer with the key, and with the source where the two disagreed.
   Full = everything asked is there and right. Part = right as far as it goes, something asked is missing.
   Missing = the context does not hold it. Wrong = states something false.

Three kinds of question, 108 in all:

| Kind | Example | Key files |
|---|---|---|
| Lookup (62) | "Which method handles PUT api/orders/ship?" | `key-<repository>.json` |
| Code (36): flow, intent, callers, impact | "What happens when a signed-in user presses Pay Now?", "Which methods call Order.Total()?", "If I change this method, which pages are affected?" | `key-code-<repository>.json` |
| History (10) | "Between these two commits, what changed on the CatalogItem entity?" | `key-history-eshoponweb.json` |

Tokens are the size of the tool's replies divided by four: an estimate, not a count by a model. Calls and
tokens are totals divided by the number of questions, because one reply often served several questions.

## Result

Version 0.7.1 (2026-12-17, the build in the package, frozen for the run), all 108 questions asked again
from scratch by fresh agents and graded as strictly as 0.7.0: for the code and history questions every
name in the key's `must_name` list had to be written out in the answer, and a doubt went to the lower grade.

| Kind | Questions | Full | Part | Missing | Wrong | Calls per question | Tokens per question |
|---|---|---|---|---|---|---|---|
| Lookup | 62 | 61 | 1 | 0 | 0 | 2.2 | 720 |
| Code | 36 | 32 | 4 | 0 | 0 | 4.0 | 1,520 |
| History | 10 | 10 | 0 | 0 | 0 | 4.2 | 3,280 |
| All | 108 | 103 (95%) | 5 | 0 | 0 | 3.0 | 1,260 |

Earlier versions, same questions and keys: 0.7.0 had 104 full (96%), 4 part, at 3.2 calls and 1,540
tokens per question, graded the same way; 0.6.0 had 103 full (95%), 5 part, at 2.1 calls and 1,120 tokens,
graded without the `must_name` rule; 0.5.0 had 73 full (68%) on its first pass and 81 after fixes. Their
files are in `0.7.0/`, `0.6.0/` and `0.5.0/`.

Read the 0.7.1 number with care:

- The fixes between versions were made knowing which questions had failed. The questions and the keys did
  not change, so this shows those gaps are closed, not how the tool does on a repository it has never seen.
- 0.7.1 does not answer better than 0.7.0 by this count. Two 0.7.0 part-answers are now full
  (eShopModernizing 111, eShopOnWeb 103) and three new ones came in; one of those comes from a fault 0.7.1
  brought in (eShop 2, below). One answer between runs is within what different graders give.
- The graders did not apply one rule the same way. The eShopModernizing grader lowered an answer for a
  false side remark (102); the eShopOnWeb grader kept three such answers full (102, 104, 106) and said a
  strict reading would make them wrong. Two of those three remarks were printed by the tool (see "What is
  still missing"). Read the same way as eShopModernizing 102, the count is 100 full, 8 part.
- This time the graders were asked to list every answer they held at full on a judgment call. They listed
  14: a class and its method named apart, not as one dotted name (eShop 103, eShopModernizing 101, 103,
  106, 108), an interface named for its class (eShop 105), a setting written as its options path (eShop
  104), a table without its schema and a save to the event log called a publish (eShop 101), a mock set-up
  counted as a test caller (eShop 107), overloads told apart by what they take, not GET and POST
  (eShopModernizing 107), the three side remarks above, and a framework change said to be "in every
  project" where it is set once for all of them (eShopOnWeb 201). All of them as part: 89 full, 19 part.
  The 0.7.0 graders named 11 without being asked, so the two lists cannot be compared one for one.
- Each answer cost less than in 0.7.0: 3.0 calls and about 1,260 tokens per question, against 3.2 and
  1,540. Lookups fell most (1,230 to 720 tokens), and raw `sql` calls fell from 49 to 13. Code questions
  took a few more calls (3.7 to 4.0).
- The history snapshots were made by the frozen build just before the run (see "The compare on real
  history" for how long that took); the answers read them from `.ctx/cache/`.

The five part-answers:

| Repository | Question | What was missing |
|---|---|---|
| eShop | 2 | `POST` and `DELETE /api/catalog/items` given as API version 2.0 only: their group declares 1.0 and 2.0, and the tool kept the last |
| eShop | 110 | the identified-command handler step and the name of the command (`CancelOrderCommand`), as in 0.7.0 |
| eShopModernizing | 102 | a false side remark: a mock class that is not on the path was said to do nothing |
| eShopModernizing | 110 | `Details`, `Edit(int?)` and `Delete(int?)` given as any verb (the tool's `ANY`), where a POST to `/Catalog/Edit` goes to `Edit(CatalogItem)` |
| eShopModernizing | 112 | the two conditions: `TempImageName` not empty, the `UseAzureStorage` setting, as in 0.7.0 |

## What is still missing

Found by the 0.7.1 run and checked against the source. Each made the tool state something false. The
first three were in what 0.7.1 added, and each took a fact further than it reaches. All seven are fixed in
0.7.2, each with a test and checked on the sample that showed it; 0.7.2 has not been measured with the
questions:

- A setting read through an options class was said to be filled from the first binding in the repository:
  the readers of `baseUrls:apiBase` in Web and BlazorAdmin pointed at `src/PublicApi/Program.cs:49`, though
  each of the three projects binds it in its own `Program.cs` (BlazorAdmin's binding was not recorded).
  Now: the binding of the reader's own project, else of the projects that use it.
- An exception was said to be turned into a response by the middleware of another application:
  `flow "POST /basket/checkout"` (Web) named PublicApi's `ExceptionMiddleware`, and did not see the
  `catch` in `CheckoutModel.OnPost`. Now: a `catch` around the call on the way wins (eShop's
  `IdentifiedCommandHandler` too); else only middleware of the flow's own project and what it references.
- A group mapped with `.HasApiVersion(1, 0).HasApiVersion(2, 0)` kept only 2.0 (eShop 2). Now both.
- Registrations of one class in several places were one line with one condition: `CatalogContext` at
  `Dependencies.cs:21` and `:32` and `Web/Program.cs:33` carried the condition of the last, though the
  first two depend on `UseOnlyInMemoryDatabase`. For the same reason `diff 0542c52 4da8212` did not list
  the two `AddDbContext` calls `Web/Program.cs` gained. Now one line per condition, and both are listed.
- `diff` did not list a changed type argument of an implemented interface (`GetOrderDetails`:
  `IRequest<OrderViewModel>` to `IRequest<OrderDetailViewModel>`). Now it does.
- A table saved with its parent was named even when the parent is new and empty
  (`CreateBasketForUser` "writes the table BasketItems"). Now not, for a row made in the method with
  nothing put in its collections.
- The help's example `show <class> --only "called by, tables"` failed: a class has neither part. Now the
  help gives one example for a method and one for a class.

Reported by the answering agents of the 0.7.1 run as costing extra calls, not yet checked:

- Names: `find --kind message` misses an event declared as a record; a method in a Razor component's
  `@code` is "external" to `flow` and `code`; `show` does not take the route as `find` folds it
  (`POST /catalog/delete[/{}]`); `callers` lists two overloads of one name without what they take; the
  ambiguity note asks for a project folder when both overloads are in one project.
- `--project` does not narrow Web Forms pages in `find --kind route`, nor the callers of a WCF contract
  two solutions share; `show` of an interface in a file compiled into four projects gives the implementers
  of one.
- `callers`: the unresolved lines it lists include unrelated methods of the same name (`GetAsync`,
  `SettingsService.cs:44`); `--up` printed 9 paths of which 4 differ, and stops at a layout or
  `_ViewStart` without naming the pages that use it.
- `flow`: one branch names the queue `eshop_event_bus` where the others name the event; `--steps` leaves
  out a call the second time it is made under another method (`ComposePicUri` in `CreateOrderAsync`); the
  HTTP call in `WebhooksSender` is a gap.
- `show`: no summary of a compose file (one call per service); not given: the name in
  `@inject BasketState Basket`, WebApp's gRPC client class, an Aspire resource's lines, the role in a
  Blazor page's `[Authorize]`; a migration "changes the tables (5)" and lists 3; `--only` with a part the
  thing does not have prints the header alone or everything.
- `code --about` splits a name into words (`addAvailabilityButton`) and matches each.
- `diff`: "its code changed (186 lines)" is the member's length, which reads like the size of the change;
  `--about` with many words keeps only the changes that match most of them.
- `find` ranks broad phrases poorly ("WebApp basket client", "enough stock order items").

Found by the cross-repository run of 0.7.2 (below), checked against the tool's source:

- What `link` finds is written only to `neighbours.md` and `services.txt`, not to the store, so `flow`,
  `show`, `callers` and `sql` never cross into another repository.
- A `.proto` file gives its services and calls, but not which project compiles it, as server or client,
  nor its fields.
- A WCF endpoint in `web.config` gives its contract and address, not its binding; a Dockerfile gives its
  base images, ports and start command, not what it copies where.

Reported by its answering agent, not yet checked: some of the webapp's HTTP calls to catalog are not edges.

Still open from 0.7.0: a Blazor `[Inject]` property written in code is not given as an injection; a WCF
client address is reached only through `sql`; convention routes stay `ANY`, as the code gives no verb
(eShopModernizing 110 above).

Fixed in 0.7.1, after the 0.7.0 run (the version measured above):

- A minimal-API route whose lambda hands over to one method is shown as served by that method
  (`HandleAsync`), with the mapping method named beside it, in `find`, `flow`, `show` and `boundary.md`.
- A message that several services each keep a copy of: `show <name>` says who publishes and who handles
  it across the copies; `flow <name>` follows it from the publisher to the handlers.
- One source file compiled into several projects is one thing in `find` and `show`, the projects named.
- A test class does not stand in front of the application's method of the same name; a name typed with
  its capitals wins over one that differs only in them.
- An interface's member and the members that implement it are asked about as one in `callers`.
- An overload is picked by what it takes (`code "Edit(CatalogItem)"`), is listed that way when a name is
  ambiguous, and is printed that way in `flow` and `callers` (this also ends the `Edit(Int32})` label).
- `find --project` keeps a route, a setting or a table only when something of that project uses it.
- A `--kind` nothing has, and a `show --only` part that is not there, are answered with the list of what
  there is; `--only registration`, `routes` and `attributes` are understood.
- `flow --steps` names every place an interface is registered, not only another application's, and leaves
  a registration made by a test project aside. The empty "every method on the path:" heading is gone.
- A message link in `connections.md` and `neighbours.md` says it was matched by the class name, each side
  having its own copy, in place of "possible".
- `code <name> --at <commit> --vs <commit or now>` prints the lines that went and came in one member.
- A long `show` reply ends with how to ask for one part of it.
- A row changed and saved is a write to its table in a project read without the build too (eShop:
  `RemoveStock` then `SaveChangesAsync`, the `IntegrationEventLog` row, the ordering command handlers).
- `show <class>` lists the routes its methods answer, with the member that answers each. A route says
  how its address is written (`{id:int}`) and its API version, from `HasApiVersion`, `MapToApiVersion`
  or `[ApiVersion]`; `flow` names the version when one address has several.
- A view with a generic model (`IEnumerable<X>`, `PaginatedList<X>`) is tied to `X`. `find` reads the
  words a view shows (captions, labels, placeholders), file paths, and the kinds of infrastructure
  ("docker compose service"); a pipeline keeps its step names and its .NET SDK version.
- A Blazor `@inject` is given with its property name. Code that reads a property of an options class is
  a reader of the setting it is filled from.
- In the Aspire app host a database is tied to its server (`hosted_by`), and `uses_resource` points at
  the `WithReference` line.
- `flow` shows the pipeline behaviours a MediatR request runs through, an exception thrown and the code
  that turns it into a response (with the status code), and a cache key written in one place and read
  in another.
- An event of a screen is one per project, so `flow` stays in one solution. `callers --up` gives start-up
  code and background services as ways in and leaves interface members out of the loose ends. A call
  inside the lambda of one route leads up to that route only, not to every route the method maps.
- Autofac lifetimes are given as the call written ("singleton (SingleInstance)").
- A WCF service and operation have the file and line of their contract.
- `--project` also takes a project file or folder, and says when a name fits projects in several places.
- `flow` takes a view file and follows its handlers and the page itself. Convention routes with and
  without their last part are one line in `find` (`ANY /shelf/pick[/{}]`).
- `flow` ends with the id of every name it printed that something else has too. `callers` lists lines
  the reader could not resolve that name the member, as places it may also be called from.
- `diff` groups nullability-only changes by class. With `--about` it says at which line it found the
  words inside a member, and gives its header and legend in one short line each. `code` takes `--lines from-to` and `--about <words>`.
- `sql` cuts a cell at 300 characters and says how to get it whole.

Checked, not changed:

- The `diff` item "a class removed when only a test still used its name": the class
  (`CustomerOrdersWithItemsSpecification`) is in both commits, so `diff` was right not to list it.
- A Web Forms page's master page and code-behind are in `show <page>`.
- Two solutions with the same WCF contract share one entity, by design: the entity is the contract, as
  a route is the address, and each side's code is tied to it.

Added in 0.7.2, not measured (none of the 108 questions crosses repositories): `index` ends with the calls
nothing in the repository answers, with suggestions of where each service is; `link` asks about each at a
terminal, `link --open` lists them for an agent, `link --external` marks a place outside the system, and a
linked folder with no context of its own is read in place and kept in this repository's cache. It was
tested on 16 questions across repositories (below).

Not started: an MCP server, the plugin wrapper.

1.0.0-preview.1 is 0.7.2 renamed Contexus (the command is now `contexus`, was `dotnet ctx`), with the licence and package details added; what it reads and writes did not change.

## Cross-repository questions (0.7.2, asked once)

16 questions in `key-cross-repo.json` (ids 301–316). Each is asked from one repository (`asked_from`) and
needs code in at least one other (`repos`).

The system is 12 folders side by side in `dotnet-bench/repos/`, one repository per service, made by
`split-repos.py`:

- `eshop/`: webapp, basket, catalog, ordering, order-processor, payment-processor, identity, webhooks,
  webhook-client and platform (the Aspire app host), from eShop at `f75cb1d`. Each copies the shared
  libraries it uses, webapp keeps its own copy of `basket.proto`, and the app host names the sibling folders.
- `ntier/`: catalog-wcf-service (with the compose files that publish it on port 5113) and
  catalog-winforms, from eShopModernizedNTier.

Only paths changed, no code.

| Kind | Questions | Example |
|---|---|---|
| Flow | 4 | "Once my GracePeriodManagerService publishes GracePeriodConfirmedIntegrationEvent, what happens to that order across the other services, including the different ways it can end?" |
| Callers | 4 | "Does any other repository read my ordering database directly?" |
| Lookup | 3 | "Program.Main creates the catalog service client with no arguments. Which address does it connect to, and what in the service's repository makes that address answer?" |
| Impact | 3 | "If I rename OrderStatusChangedToPaidIntegrationEvent, what in other repositories stops working, and would any fail to compile?" |
| Outside | 2 | "For each event my catalog service publishes, which repository handles it, and does anything go nowhere?" |

The keys were written the same way as the others: an agent read the source only and never ran the tool. All
341 `file:line` entries exist. About 40 of the claims were checked by hand against the code, and none
was wrong. Three rest on how gRPC, WCF and RabbitMQ behave in general rather than on this code: a renamed
rpc fails as Unimplemented and a renumbered field reads as 0 (304), a removed operation comes back as a SOAP
fault (315), and a message with no queue bound to its routing key is dropped (306).

Unlike the 108, these were written after the tool was packed (0.7.2), and nothing in the tool was changed
before they were asked, so this is a first test, not a retest. Each of the 12 folders indexes on its own
with 0.7.2, in 2 to 21 seconds; all projects are read from source, as eShop asks for the .NET 11 SDK.

### How they were asked (2026-12-17)

Each set (eshop, 12 questions; ntier, 4) went to two agents, without the keys:

- Tool only: ran the tool's commands (`find`, `flow`, `callers`, `show`, `code`, `sql`, `link`) in any of the
  12 indexed folders, through a wrapper that logged each call, and read no files.
- Source only: read a copy of the folders with no `.ctx`, `obj` or `bin`, and never ran the tool.

For each question the two answers were labelled A and B at random (the tool was A in 3 of 16). The graders
saw the question, the key and the two answers, checked them against the source, and were not told which was
which. Before grading, "which are not indexed" was taken out of two tool answers, as it named the method
(`blinding-edits.txt`).

### Result

| | Full | Part | Wrong |
|---|---|---|---|
| Tool only | 13 | 3 | 0 |
| Source only | 14 | 1 | 1 |

Flow (4), impact (3) and outside (2) were full on both sides. Where they differed:

- 302, tool part: the answer left the two `basket.proto` files "not established", so it missed that basket
  compiles its own copy as the server. The tool reads a `.proto` file for its services and calls, but does
  not keep which project compiles it, as server or client, or its fields.
- 313, tool part: the answer left the binding in `Web.config` "not established" and did not say that the
  Dockerfile's image runs IIS and serves from `/inetpub/wwwroot`. The tool keeps a WCF endpoint's contract
  and address but not its binding, and a Dockerfile's base images, ports and start command but not what it
  copies.
- 303, both part: neither says that the webapp's client is built from its own copy of `basket.proto`.
- 308, source wrong: all the key's points are there, but the answer adds that changing the order id to
  `bigint` makes `GetInt32` throw and stops order-processor. Npgsql reads a `bigint` as an `int` with a
  checked conversion, so it does not. That rests on Npgsql, which is not in the repositories; the grader took
  the lower of wrong and part.

No key was wrong. Two judgment calls moved grades: 308 as above, and 303, where the proto copy was counted
as a required point (without it, both answers are full). The others are in the grade files.

### Cost

| | Tokens | Tool uses | Time |
|---|---|---|---|
| Tool only | 366,162 | 161 | 17 min |
| Source only | 449,302 | 92 | 18 min |

Tokens are all that the two answering agents of each method used, as reported for each agent: about 22,900
a question against 28,100. The tool ran 364 times (a shell step could run it more than once): 23 calls and
about 7,700 tokens of replies a question, against 3.0 and 1,260 on the 108 (0.7.1). Of the 364, 155 were
`code`, 71 `sql`, 54 `find`, 44 `callers`, 20 `show`, 10 `link` and 8 `flow`.

### What it showed

- `link` finds the other repositories, but keeps what it finds only in `neighbours.md` and `services.txt`,
  not in the store, so `flow`, `show`, `callers` and `sql` do not use it. The agent matched the
  repositories itself, with `sql` over each one's publish, consume, HTTP and gRPC edges.
- With that missing, the tool was mostly a way to read source: more than 4 calls in 10 were `code`. It still
  used 18% fewer tokens than reading the source, with one fewer full answer and one fewer wrong one.
- The answering agent also reported some of the webapp's HTTP calls to catalog missing as edges; it found
  them with `code`.
- 16 questions, one run each, one grader per pair: a single grade either way changes the comparison.

## The compare on real history

eShopOnWeb, two ranges of 60 commits each (0.7.1):

| Range | Changes listed | Held back (tests, calls into packages) | Reply size |
|---|---|---|---|
| `HEAD~60` to `HEAD` | 169 | 186 | about 5,400 tokens |
| `HEAD~120` to `HEAD~60` (.NET 6 to 7 move) | 216 | 151 | about 8,400 tokens |

0.7.0 listed 167 and 214. A commit not yet in the cache took about 23 seconds to read (24 for the first
range, whose two commits were read together); from the cache the same reply took about 1 second.

## Files

`0.7.1/` holds the answers, the grades and the call logs of the run above; `0.7.0/`, `0.6.0/` and `0.5.0/`
those of the earlier ones. The questions were given to the answering agents without the keys, and each
call went through a wrapper that ran a frozen copy of the build (for 0.7.1, the one in the package) and
logged the question, the reply size and the command. `key-cross-repo.json` holds the cross-repository
questions, and `split-repos.py` rebuilds their 12 folders from the two samples. `0.7.2-cross-repo/` holds
their run: both methods' answers, the tool's call logs, the A/B inputs the graders saw, the grades, the
A/B map, each agent's usage (`usage.tsv`), and `results.txt`, the grades unblinded by `tabulate.py`.

## Machines

| Where | What ran | Result |
|---|---|---|
| macOS, .NET 10 SDK | test suite, both builds of the tool (0.7.0) | 131 of 131 pass on each |
| macOS, .NET 10 SDK | test suite, both builds of the tool | 0.7.1: 146 of 146 pass on each; 0.7.2: 153 of 153 |
| Linux container (arm64), .NET 10 SDK | test suite, .NET 10 build (0.4.0) | 100 of 100 pass |
| Linux container, only the .NET 8 SDK | packed tool installed, eShopOnWeb indexed and queried (0.4.0) | same facts as on macOS |
| Windows | nothing | not checked |

Linux was not checked again from 0.5.0 to 0.7.1.
