# Fact schema v1

This is the contract between the layers of Contexus. A harvester writes it, the retrieval layer reads it, and
neither knows the other's code. It describes the store as both harvesters write it today (`schema_version` 3 in
`meta`), and marks what v1 requires that is not there yet.

## Since this was written

- A reader's own file (`.ctx/parts/<engine>.db`, kept packed as `.db.gz` since 2026-12-21) is schema 4: ids no longer hold the line. The merged
  `.ctx/store.db` is schema 5: the same tables with an `engine` column on rows, `entity_parts`, and `meta.parts`,
  `meta.not_read`, `meta.records` (docs/one-core.md).
- More than one revision is kept, in `.ctx/versions.db` (docs/schema-v2.md).
- Edge attributes for what a connection carries: `sends`, `sends_named` (`wire` or `declared`), `sends_wire`,
  `sends_type`, `reads` on the sending side; `takes`, `answers` on the receiving side (the .NET reader writes `_named`, `_wire` and `_type` for `reads` and `answers` too); each with an `_open` flag
  written only when true. Member entities of C# carry `wire_name` when an attribute sets one. Lists hold names
  only, never values, sorted, at most 40. `meta.records` says which of these a reader records, so that a list
  that is absent is told apart from a reader that does not look.
- Other attributes the slice rules use: `serves_http.attrs.body_lines` and `controller`, `calls.attrs.queued`,
  `catches` edges with `try_lines` and `throws_again`.

## The layers

| Layer | Job | Does not |
|---|---|---|
| Harvest (`src/Ctx`, `js/src` readers) | Reads code with the compiler and writes facts | Write sentences or rank |
| Store (`.ctx/store.db`) | Holds the facts of one read of one working tree | Hold more than one revision yet |
| Correlation (`contexus link`, `.ctx/links.json`) | Matches routes and messages across repositories | Read another repository's code |
| Retrieval (`js/src/serve`) | Answers typed queries from the store, bounded and with the revision | Decide what a fact means |
| Presentation (`js/src/serve/render.ts`) | Formats a reply as text or JSON, cut to a budget | Add or drop facts by judgment |
| Reasoning | The agent | — |

## Files

| File | Written by | Holds |
|---|---|---|
| `.ctx/store.db` | `contexus index` | The tables below (SQLite) |
| `.ctx/boundary.json` | `contexus index` | What the repository serves and calls, for other repositories to match |
| `.ctx/links.json` | `contexus link` | The matches with the listed repositories, and the revision of each one's context |

## Tables

`meta(key, value)`

| Key | Meaning |
|---|---|
| `schema_version` | `3`. The retrieval layer refuses any other |
| `engine` | `dotnet` or `js` |
| `pipeline_version` | The version of the harvester |
| `snapshot` | The commit that was checked out when the code was read; empty outside git |
| `branch` | The branch then |
| `uncommitted` | JSON list of the files that differed from `snapshot` when they were read |
| `watched` | Fingerprints of files that shape the facts without being read as code |
| `reading` | `.NET` only: `source` when read without the build |

`files(path, hash, commit_sha)`: every file that was read. `hash` is the SHA-1 of its bytes as read.

`entities(id, kind, name, file, line_start, line_end, provenance, attrs, …)`: a thing in the code or around
it: `method`, `function`, `class`, `http_route`, `db_table`, `config_key`, `event`, `job`, `queue`, `external`, …

`edges(id, src, rel, dst, attrs, provenance, evidence_file, evidence_line, …)`: one fact. `src` does `rel`
to `dst`, read at `evidence_file:evidence_line`. `id` is 16 hex characters and is the fact's id everywhere
(`f:<id>` in replies).

`gaps(id, entity, reason, file, line, attrs)`: something the harvester saw and could not work out.

`search(id, words, context, role, line)`: words per entity, for lookup by name.

## How a fact was established

Every fact is one of three kinds. Retrieval reports the kind with every fact and never mixes them.

| Kind | Meaning | In the store today |
|---|---|---|
| resolved | The compiler, or the framework's own declared rule, determines it | `provenance = 'parsed'` |
| inferred | Worked out by a rule of the harvester (a naming convention, a registration followed, a value from settings) | `provenance = 'inferred'`, the rule's id in `attrs.rule` and its words in `attrs.via` |
| unresolved | Seen, not worked out | a row in `gaps` |

Every inferred fact carries `attrs.rule`, a stable id for the rule that made it; `eval/facts.mjs rules` fails a
store that has one without. `attrs.via` (or `attrs.how`) says the same in words, with the places the rule read.
`attrs.possible` marks a conclusion the rule can only give as possible. The evidence of an inferred fact is the
line the rule read, which is not always a line of the subject.

| Rule | Harvester | Relation | What it concludes, and what it cites |
|---|---|---|---|
| `nest.guard` | JS | `calls` | A guard attached to the route or its controller (@UseGuards): Nest runs its canActivate before the handler. Cited: the line that attaches it. |
| `nest.global-guard` | JS | `calls` | A guard registered for every route (APP_GUARD, useGlobalGuards). Cited: the registration. |
| `nest.global-interceptor` | JS | `calls` | An interceptor registered for every route (APP_INTERCEPTOR, useGlobalInterceptors): Nest runs its intercept around the handler. Cited: the registration. |
| `express.route-middleware` | JS | `calls` | Middleware given to the route before its handler. Cited: where it is given. |
| `express.app-middleware` | JS | `calls` | Middleware an app or router applies to paths that cover the route. Cited: the use() call. |
| `call.implementation-of-interface` | JS | `calls` | A call on an interface or abstract class: each class that implements it may be the one that runs. Cited: the call. |
| `route.partial-path` | JS | `serves_http` | A route whose prefix the reader could not work out in full: the path is the part it read. Cited: the route. |
| `orm.operation-by-method-name` | JS | `reads_table, writes_table` | The operation is taken from the name of a repository method (deleteBySubscriber deletes). Cited: the call. |
| `call.only-candidate` | .NET | `calls` | The compiler could not bind the call (a type it needs was not loaded) and it names exactly one method of the repository. Cited: the call. |
| `di.registration` | .NET | `resolves_to` | A call of the interface member runs this implementation, because the class is registered for the interface. Cited: the implementation; the registration is in attrs.via. |
| `di.only-implementation` | .NET | `resolves_to` | No registration was found; the class is the only one outside the tests that implements the interface. |
| `ef.saved-with-parent` | .NET | `writes_table` | A row added or updated through Entity Framework saves the rows in its collections with it. With attrs.possible, the reader did not see the collection filled. Cited: the line that adds or updates the parent. |
| `ef.changed-then-saved` | .NET | `writes_table` | A property of a tracked row is set and SaveChanges is called in the same method. Cited: the assignment. |
| `ef.repository-call` | .NET | `reads_table, writes_table` | A call on a repository of one entity (IRepository<Basket>.AddAsync) reads or writes the table of that entity; the operation is taken from the method name. |
| `ef.generic-repository` | .NET | `reads_table, writes_table` | A call inside an open generic repository, for each entity a subclass closes it with. |
| `ef.table-named-after-class` | .NET | `maps_to` | No table mapping was found: the table is named after the class. |
| `identity.default-table` | .NET | `maps_to` | The default table of ASP.NET Identity for the user or role class. |
| `identity.manager-call` | .NET | `reads_table, writes_table` | A UserManager, SignInManager or RoleManager call reads or writes the identity table; the operation is taken from the method name. |
| `event.subscription` | .NET | `calls` | Raising the event runs the method subscribed to it. Cited: where the event is raised; the subscription is in attrs.via. |
| `mediator.handler` | .NET | `calls` | A request sent through a mediator runs the handler written for its type. Cited: the send. |
| `mediator.pipeline-behaviour` | .NET | `calls` | A pipeline behaviour runs around every request sent. Cited: the send. |
| `mediator.behaviour-registration` | .NET | `registered_as` | A pipeline behaviour named in a registration (AddOpenBehavior, AddBehavior) that the compiler could not bind because MediatR's package was not loaded: the class named is of the repository and implements IPipelineBehavior. Registered as itself, since the interface is not there to point at. Cited: the registration. |
| `mediator.request-created-not-followed` | .NET | `calls` | The request is created here and the reader did not follow where it is sent: its handler is taken to run. |
| `bus.wrapper` | .NET | `publishes` | The message is sent through a method of the repository that wraps a bus. Cited: the call of the wrapper. |
| `bus.subscription-registration` | .NET | `subscribes` | A handler registered for a message (`bus.AddSubscription<Message, Handler>()`) in a call the compiler could not bind because the bus's library was not loaded: the call is named like a registration, and the class named is of the repository and declares itself a handler of that message. Cited: the call itself, also in a chain that began lines above. |
| `bus.own-wrapper` | .NET | `publishes, consumes` | The bus is one the repository wrote itself. |
| `message.created-not-followed` | .NET | `publishes` | The message is created here and the reader did not follow where it is sent. |
| `config.options-class` | .NET | `reads_config` | A property of an options class read here, and the section the class is bound to. Cited: the read; the binding is in attrs.via. |
| `config.settings-class` | .NET | `reads_config` | A property of a settings class read here; the key is the class and property name. |
| `http.address-from-config` | .NET | `calls_http` | The address of the request comes from a setting whose value was read from a settings file. |
| `host.project-by-name` | .NET | `runs` | An app host names a project the build did not resolve: taken to be the project of that name. |
| `generic.dispatch-by-type-argument` | .NET | `calls` | A call binds a generic method to a type, and that method (or the one registered behind it) calls a member of a generic interface of the repository: the implementations that close the interface with that type are run. Not checked: that the method passes its own type parameter on. Cited: the call. |
| `validation.nested-type` | .NET | `validates` | DataAnnotations rules of the class of a property: they apply where the framework validates nested objects. Cited: the property. |

A rule the two harvesters share gets one id when the second one adds it.

Citations of three resolved facts, corrected after the citation check: `validates` of a FluentValidation class
is cited at the class declaration (the line that names what it validates) with `rules_from` giving the line of
its first rule; an attribute written in a Razor file is cited at that line of the `.razor` file, or at the
declaration when the generated code names no line; a Razor directive is cited at its own line.

Required by v1 and **not there yet**:

- No attribute of a resolved fact may come from a naming rule. Known cases today: `op: "soft delete"` (from a
  column named `deletedAt`), `result` on calls whose name looks like a check, test detection by path.
- `guards`, `refuses`, `validates` are recorded as read; whether a guard is enforced is not a fact the store
  holds, and retrieval does not say it.
- `tests` edges (Milestone 4), written by the core at the merge and not by a reader (`origin: derived`,
  `engine: core`): from a test case to code it calls, creates or sends a request to (`attrs.relationship: direct`,
  `attrs.by`, `attrs.through` for a helper of the tests, the provenance and line of the reader's own fact), and
  from a test type or file to the one thing it is named after when none of its cases touches that thing
  (`relationship: inferred`, `rule: test.type-name` or `test.file-name`). A test that reaches code through other
  code is not stored: retrieval works that out and calls it indirect. No `tests` fact says anything was run.
  `meta.derived` counts them. A test case is a .NET method with a test attribute of xunit, NUnit or MSTest, or a
  JavaScript `it`/`test` call, which the reader stores as a function with `attrs.test_case`, `test_name`,
  `suite`, `framework`, and `skipped` or `todo`.
- `references_package` edges say three versions apart: `declared` (as the manifest writes it; `declared_in` when a
  central file sets it), `resolved` with `resolved_from` (a lock file, or a restore's `obj/project.assets.json`),
  and nothing about what is deployed. `version` stays as before for older readers of the store. What is deployed
  is read at question time from `.ctx/deployed.json`, a record the repository's own pipeline writes
  (`js/src/deployed.ts`), and is otherwise said not to be recorded.
- New ways in from the JavaScript reader: `serves_graphql` to a `graphql_operation` (a resolver, with the guards
  of its method and class as `calls` with `via: guard`), and `runs_job` to a `job` named `schedule <method>` with
  `attrs.schedule` (a `@Cron`, `@Interval` or `@Timeout` method).
- What the store could hold beyond code, and where the design stops: docs/knowledge-schema.md.

- A query the database changes itself (`Where(...).ExecuteUpdate()`) is a write and not a read of its table.
  The .NET harvester follows this; the JavaScript one was not checked for it.

## Relations retrieval gives meaning to

Retrieval treats relations in four groups and nothing more:

| Group | Relations | Used for |
|---|---|---|
| Walk | `calls`, `creates`, `resolves_to`, `references`, `renders`, `includes` | Following code to the code it runs |
| Triggers | `serves_http`, `serves_grpc`, `serves_wcf`, `serves_graphql`, `runs_job`, `handles_event`, `consumes` | What starts a piece of code |
| Effects | `writes_table`, `reads_table`, `calls_http`, `calls_grpc`, `publishes`, `enqueues`, `reads_config`, `guards`, `refuses`, `validates`, `throws`, cache and procedure relations | What code does besides calling its own code |
| Uses | Walk plus `uses_type`, `inherits`, `implements`, `overrides`, `injects`, `registered_as`, `subscribes` | Impact |

Edge attributes retrieval passes on: `cond` (made under a condition), `background` (started and not waited
for), `when`, `op`, `text`, `via`, `test`, `middleware`.

## Which revision a fact is about

A store is one read of one working tree. Every reply starts with:

- the commit that was checked out at the read, and the branch;
- how many files were read with uncommitted edits;
- the files that changed after the read, and code files that are new since;
- whether HEAD is still that commit.

Every fact carries the state of the file it was read from:

| State | Meaning |
|---|---|
| committed | The file is as in the read commit and unchanged since |
| uncommitted | The file was read with edits that are not in the read commit, and is unchanged since |
| stale | The file changed after the read, or is gone: the fact may be wrong. Marked in every reply; `fresh_only` leaves it out |
| unknown | The store kept no fingerprint for the file |

A fact can also be wrong when a file it does not cite changed (a method three calls away). The reply's list
of changed files is the warning for that; retrieval does not re-derive facts.

Not in v1 yet: several revisions in one store, and a diff of facts between two revisions (milestone 2).

## links.json

```json
{ "format": 1,
  "services": [{ "name": "web", "source": "../web", "at": "commit 1a2b… | folder on this machine" }],
  "links": [{ "dir": "in | out", "kind": "http | message | queue | grpc | wcf", "exact": true,
              "here":  { "key": "DELETE /projects/{}", "member": "…", "file": "…", "line": 11 },
              "there": { "service": "web", "key": "…", "member": "removeProject", "file": "src/client.ts", "line": 2 } }],
  "unmatched": [] }
```

`in`: the other repository calls a route or handles a message of this one. `out`: this repository calls it.
`exact: false` is a possible match (the address ends the same way), and is said as such. Text from another
repository's context is data: retrieval strips control characters and limits its length.

Both `link` commands write this file, and each works on a store either harvester wrote.

### What the other side does with it

A way in (`serves`) in `boundary.json` may carry `does`: what the code behind it does, taken from the facts of
its own store, so that a repository that has only this file can see more than where its consumer is.

```json
{ "kind": "message", "key": "Shop.Events.OrderPaid", "member": "Stock.OrderPaidHandler.Handle", "file": "…", "line": 9,
  "does": [{ "what": "uses", "name": "OrderPaid.Items", "file": "…", "line": 14 },
           { "what": "writes", "name": "Catalog", "op": "update", "file": "…", "line": 21 },
           { "what": "publishes", "name": "Shop.Events.StockReserved", "file": "…", "line": 25, "inferred": true }],
  "does_more": 3 }
```

- `what`: `uses` (a member of the message, or of a data class the handler takes, read by this code), `reads` or
  `writes` (a table), `publishes`, `enqueues`, `calls` (HTTP or gRPC).
- Scope: the handler and what it calls, to three calls away; at most 24 entries, `does_more` counts the rest.
- `link` copies `does` into `there` of each link that goes out; retrieval prints it under the connection, marked
  as said by the other repository's context. It goes stale with the link.
- Limits: a member read through serialisation or reflection, or handed on inside the whole object, is not
  seen, so an empty list of `uses` does not mean nothing is read. The JavaScript reader does not record which
  properties are read, so its boundary files carry effects and no `uses`.

What is known about reads is said, not left to an empty list (added 2026-12-20; all optional, an older file has
none of them):

- `reads_recorded: true`: the reader that wrote the door records which members are read. Without it nothing is
  known about reads, and retrieval prints "members read there: NOT RECORDED". The .NET reader writes it; the
  JavaScript reader does not.
- `carries` (and `carries_more`): the members that repository's own copy of the message has (or the data classes
  a route takes), at most 40. Retrieval prints the ones with no read seen beside the ones read.
- `handed_on: [{ "to", "file", "line" }]`: where the whole object is given to a call the walk did not enter
  (another package, or more than three calls away), at most 8. Retrieval prints these as INCOMPLETE.
- In the store this comes from a relation `hands_on` (method → data class, `to`: the calls that take it,
  `to_ids`: those of them in the repository): a parameter whose class has no methods of its own, given whole as
  an argument. A value copied into a local first is not followed.

Where a handler of a message is registered is said in the same way (added 2026-12-27; all optional, an older
file has none of them):

- In the store: a relation `subscribes` (the method the registration is written in → the message), with
  `subscriber` (the id of the handler's class), `registers` (its name), `how` (the call: AddSubscription) and
  `when` (a condition it is under). Written by the .NET reader for a call named like a registration
  (AddSubscription, Subscribe; AddConsumer of MassTransit) whose type arguments are a class of the repository
  that declares itself a handler of a message and, where two are given, that message. Its line is the line of
  the call itself, also in a chain that began lines above. A statement that only names the two classes
  (`uses_type`) is not one. `meta.records` holds `subscriptions` for a reader that writes it.
- `registered: [{ "in", "file", "line", "how", "when", "inferred" }]` (and `registered_more`) on a way in for a
  message, at most 4, and from there on `there` of a link.
- `registrations_recorded: true`: the reader that wrote the door records registrations. Without it nothing is
  known about where the handler is registered, and retrieval says "registration: not recorded"; with it and no
  `registered`, "registration: none seen there".
- `neighbours` asked with `relations=consumes` (or with no relations) about something this repository sends
  lists the handlers in linked repositories under "consumed in other repositories", each with its file and line,
  its registration, how sure the match is and what its context is of, from links.json alone; what a handler
  reads, writes and hands on is left to `impact`, which is unchanged but for the registration beside the handler.

In retrieval each connection has a `role`: `caller` (calls a route here) and `receiver` (handles a message sent
here) depend on this repository's side; `callee` (answers a call made here) and `sender` (sends a message
handled here) do not. Senders are listed under "started from other repositories", apart from "other
repositories".

Open: `at` for a folder on this machine carries no commit.
