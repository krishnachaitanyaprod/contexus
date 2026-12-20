# SCIP as a source, an extra input or an export: assessment

Read on 2026-12-20 from documentation and indexer source on the web. Nothing was installed or run.

**Recommendation: do not adopt now.** Role 1 (replace the symbol layer of the two readers) should be ruled
out: both indexers need more from the repository than our default read allows, and give less than the readers
already get from the compiler. Role 3 (export) is feasible only for a small part of the store and has no
consumer asking for it. Role 2 (an extra input for languages we have no reader for) is the only one worth
keeping open, and only in one form: Contexus reads an `index.scip` that someone else produced, never runs an
indexer itself, and marks every fact from it as coming from an outside index. What would change this: a user
who needs a language we do not read; a trial (see "Not checked") showing that "which method refers to which"
can be derived from real indexes with few wrong edges; or a named consumer that wants SCIP out of the store.

## What SCIP carries, for all three roles

From the schema ([scip.proto](https://github.com/scip-code/scip/blob/main/scip.proto)):

- An index is metadata (tool name, version, arguments, project root), documents, and optional external
  symbols. A document has a relative path, a language, occurrences, symbols, and optionally its text.
- An occurrence is a range, a symbol string, a bitset of roles (`Definition`, `Import`, `WriteAccess`,
  `ReadAccess`, `Generated`, `Test`, `ForwardDefinition`), an optional enclosing range, and diagnostics.
- A symbol has documentation, `kind`, `display_name`, `enclosing_symbol`, and relationships: four booleans
  towards another symbol (`is_reference`, `is_implementation`, `is_type_definition`, `is_definition`).
- There is no role for a call, no other edge kind, and no place for a condition, a provenance, an unresolved
  item, a route, a table, a message or a setting. The stated goal is code navigation "at the fidelity of
  state-of-the-art IDEs" ([DESIGN.md](https://github.com/scip-code/scip/blob/main/docs/DESIGN.md)).
- The metadata has no commit and no file hashes: an index cannot say which bytes it was made from.

What the two indexers write is narrower (their source on `main`, read through a summarising fetch; to confirm):
- scip-typescript sets only `Definition`; every other occurrence has role 0. It sets an enclosing range on
  definitions. Relationships are `is_implementation` towards ancestors and same-named members. The only
  diagnostic is "deprecated". A call is an ordinary reference, except `new C()`, which points at the
  constructor ([FileIndexer.ts](https://github.com/sourcegraph/scip-typescript/blob/main/src/FileIndexer.ts)).
- scip-dotnet sets only `Definition`, sets no enclosing range, emits no diagnostics. Relationships are
  `is_implementation` for base types and interfaces, plus `is_reference` for overrides and interface members
  ([ScipDocumentIndexer.cs](https://github.com/sourcegraph/scip-dotnet/blob/main/ScipDotnet/ScipDocumentIndexer.cs)).

Project state: SCIP moved from Sourcegraph to independent governance on 25 March 2026 (steering committee from
Meta, Uber and Sourcegraph, which still pays for it: [announcement](https://sourcegraph.com/blog/the-future-of-scip),
[governance](https://scip-code.org/governance)). Schema, CLI and both indexers are Apache-2.0. The GitHub API
shows both indexer repositories not archived and pushed to in the week before this read; the first tags it
lists are `v0.2.16` (scip-dotnet) and `v0.6.2` (scip-typescript). No release dates were found.

## Role 1: replace the symbol and reference layer of the readers

**It breaks the default read.** Our default reads project files as text, compiles in memory, runs nothing the
repository defines and uses no network (docs/details.md). scip-dotnet starts `dotnet restore` and then opens
the solution or project through `MSBuildWorkspace`. `--skip-dotnet-restore` exists; an option to read without
MSBuild does not ([Program.cs](https://github.com/sourcegraph/scip-dotnet/blob/main/ScipDotnet/Program.cs),
[ScipProjectIndexer.cs](https://github.com/sourcegraph/scip-dotnet/blob/main/ScipDotnet/ScipProjectIndexer.cs)).
That is our `--build` mode, kept for a repository the user trusts. scip-typescript's instructions start with
`npm install` ([README](https://github.com/sourcegraph/scip-typescript)), which runs the install scripts of
the project and its packages unless `--ignore-scripts` is given
([npm docs](https://docs.npmjs.com/cli/v11/commands/npm-install)). The README does not say whether the
indexer itself runs anything of the project.

**It gives less than the compiler already gives us.** The readers need the syntax tree and the semantic model
at each call: the arguments (a route string, a table, a message type), the enclosing condition, whether the
call is awaited, what is thrown. SCIP has a symbol and a range. Every "Triggers" and "Effects" fact of
docs/schema-v1.md would still need a full pass with the compiler, so SCIP would be a weaker second copy.

**"Unresolved" disappears.** A name the indexer cannot bind gets no occurrence; our `gaps` table and the
`call.only-candidate` rule depend on seeing the call that did not bind.

**Coverage is narrower.** scip-dotnet indexes one target framework per project, its README asks for .NET 8 (we
support SDK 8, 9 and 10), and it finds a solution or project only at the top of the working directory unless
paths are passed ([IndexCommandHandler.cs](https://github.com/sourcegraph/scip-dotnet/blob/main/ScipDotnet/IndexCommandHandler.cs)).
Whether it sees Razor files and generated code was not found. scip-typescript's README warns of running out
of memory on large code and suggests a Node heap of 16 GB.

## Role 2: an extra input for languages without a reader

Feasible in a narrow form, and the only role with a real gain: Java, Kotlin, Scala, Rust, C and C++, Ruby,
Python, Dart and PHP have indexers ([list](https://github.com/scip-code/scip)); the page does not rate them.

**The form that keeps our posture.** Contexus takes an `index.scip` the user points at (made in their CI or a
container). It does not download or run an indexer. Almost every indexer needs the project's dependencies
resolved, and several need its build; that decision and its risk stay with whoever produced the file.

**What we could write from it.**

- Entities: one per symbol with a definition occurrence: kind, display name, file, start line. End line only
  where the indexer sets an enclosing range.
- `inherits`/`implements`/`overrides`: from `is_implementation`. SCIP does not tell the three apart; the kinds
  of the two symbols do, when `kind` is filled in (the schema prefers it; it does not say all indexers set it).
- `references`: each non-definition occurrence, from the definition whose enclosing range contains it.
- Not `calls`. A reference to a method inside another method is usually a call, but may be a method passed as
  a value or a `nameof`. If wanted, it is an inferred fact with its own rule id, never `parsed`.

**What is missing:** routes, tables, messages, settings, registrations, throws, guards, queued work, conditions
and gaps. Every reply over such code must say so, as `meta.not_read` is said today; otherwise an empty
"writes" list reads as "writes nothing".

**Marking and freshness.** An engine value `scip:<tool>@<version>` from the index metadata fits the `engine`
column and `meta.parts`. The index names no commit and no hashes: we can hash the files at import and notice
later edits, but cannot know the index was made from those bytes, unless documents carry `text` (not checked).

**Without enclosing ranges** (scip-dotnet; unknown for the other indexers) the definition that contains a
reference has to come from a syntax-only parse per language: the second pass this role was meant to avoid.
This decides the cost and has to be measured per indexer. The rest is a protobuf reader in the core
(TypeScript bindings are generated from the schema), a mapping, the rule and tests on real indexes.

## Role 3: an export format

Feasible for definitions, references and inheritance; not for what makes this store different.

- What fits: code entities as symbols, `references`/`calls` as occurrences, `implements`/`overrides` as
  relationships. A route or a table could get an invented symbol, but SCIP consumers are navigation tools and
  know nothing of "serves" or "writes". Provenance, rule ids, conditions and gaps have no field.
- What we lack: SCIP occurrences are character ranges; the store, as docs/schema-v1.md describes it, keeps
  lines. Symbol strings would have to follow each language's scheme to join other indexes.
- No consumer has asked. An export without the effects is a worse copy of what the official indexers give.
  `boundary.json` and the retrieval server remain the way other tools read what we know.

## Symbol identity across repositories and versions

A symbol is `<scheme> <manager> <package-name> <version> <descriptors>`, or `local <id>` inside one document.
Identity across repositories rests on the package name and version each indexer chooses:

- scip-typescript takes both from the nearest `package.json`; no `version` gives `HEAD`, no usable file an
  anonymous package ([Packages.ts](https://github.com/sourcegraph/scip-typescript/blob/main/src/Packages.ts)).
- scip-dotnet by default gives every symbol defined in source the placeholder package `. .`, visible only
  inside the index, to avoid exporting symbols "into the global scope". With
  `--allow-global-symbol-definitions` the package is the assembly name and assembly version.
- The version is part of the string: the same method in two versions is two symbols, and a consumer must map
  versions to follow a thing over time. Our kept revisions do this by name already.
- Services in our users' systems meet over HTTP routes and messages, not shared symbols. SCIP identity helps
  only with shared libraries, which `link` does not match today.

## Determinism and size

Neither the schema nor the design document promises that two runs give the same bytes; scip-dotnet sorts
external symbols before writing, and nothing else was found. The design document says indexes compress to
10–20% and gives no absolute sizes. Same-output-twice would have to be imposed on import by sorting.

## Not checked

A trial in an isolated container, with no network after dependencies are fetched, would have to measure:

1. Per indexer (start with scip-java and scip-python): are enclosing ranges, `kind` and document `text`
   filled in? This decides whether role 2 needs a parse of its own.
2. Wrong-edge rate of "reference to a callable inside a definition = call", on two real repositories per
   language, against a hand-checked sample.
3. What each indexer runs: processes, network hosts, files written into the repository. For scip-dotnet with
   `--skip-dotnet-restore`: what MSBuild still executes on project load.
4. Two runs on one commit: same bytes, or same after sorting? Do symbol strings hold across two commits?
5. Size, time and peak memory against our readers on the benchmark repositories; scip-dotnet on Razor,
   generated code, Visual Basic, multi-targeted projects, SDK 9 and 10.
6. Release dates and who maintains each indexer after the governance move: not found in what was read.
