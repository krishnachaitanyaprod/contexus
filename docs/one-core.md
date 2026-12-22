# One core, a reader per language

Since Milestone 3 there is one implementation of everything that happens after the code is read. A reader per
language reads code and writes facts. The core, written in TypeScript (`js/`), does the rest for every
language: it puts the readers' facts together, writes the pages, links repositories, answers questions, keeps
revisions and compares them.

| Part | Where | What it does |
|---|---|---|
| .NET reader | `src/Ctx` | Reads C# and Visual Basic with Roslyn. Commands of its own: `harvest`, `fingerprint`, `--version`. Every other command is handed to the core. |
| JavaScript reader | `js/src/jsread.ts`, `reader.ts` | Reads JavaScript and TypeScript with the TypeScript compiler. Loaded only when there is such code to read. |
| Core | the rest of `js/src` | `index`, `link`, `find`, `show`, `callers`, `flow`, `code`, `brief`, `diff`, `compare`, `retrieve`, `serve`, `revisions`, `doctor`, `sql`. Works from the store alone. |

## Parts and the store

Each reader writes one file with only its own facts: `.ctx/parts/dotnet.db` and `.ctx/parts/js.db`. A part has
the tables of docs/schema-v1.md (schema 4). Once the store is written a part is kept packed
(`.ctx/parts/js.db.gz`): it holds what the store holds, and is unpacked only to put a store together again when
another reader's code changed. A part left unpacked by an older version is used as it is and packed at the next
read. The core merges the parts into `.ctx/store.db`, schema 5:

- `files`, `entities`, `edges` and `gaps` have a column `engine`: `dotnet`, `js`, or `dotnet,js` for a row both
  readers wrote (a route one serves and the other calls, say).
- For an entity both readers have, there is one row. The reader that has it in its own code leads; the other
  reader's attributes are added. Table `entity_parts` keeps each reader's own row as it wrote it.
- `meta.engine` is `dotnet`, `js` or `dotnet+js`. `meta.parts` says for each reader its version, build
  fingerprint, how it read (`source` or `build`), how long it took, and which files it covers.
- `meta.not_read` lists code of a language that is present and was not read, with why (the .NET reader is not
  installed, say). It is said by `index` and kept in the store, never passed over.

A repository with both languages is read by both readers. Reading one language again never touches the other
reader's part: `index` asks only the readers whose files changed. If the .NET reader is not on the machine, its
part from an earlier read is kept and said to be from an earlier read, and a store it wrote alone is left as it is.

## Build fingerprints

Every build of each tool carries a fingerprint: a hash of the source files it was built from.

- .NET: the build embeds the hash of every compiled file (`StampSources` in `Ctx.csproj`).
  `contexus fingerprint [--source <folder with Ctx.csproj>] [--json]` prints it and says whether the build is
  the build of that source.
- Core and JavaScript reader: `npm run build` writes `dist/build.json` (always build with `npm run build`, not
  `tsc` alone).

The store records which builds wrote it (`meta.pipeline_version`, for example
`dotnet@1.0.0+3f2a…, js@1.0.0+9c1b…`), and so does each kept revision. A kept revision stands in for a read made
now only when the same builds of the same readers wrote it; otherwise the commit is read again.

`contexus doctor [--in <folder>] [--source <checkout>] [--json]` reports the tools on the machine, whether they
are the builds of a checkout, and whether a store and its kept revisions were written by them. It exits 1 when
something would make results unreliable. Run it with `--source` before any benchmark or comparison.

## What a person reads

- `brief <name>` is a rendering of the retrieval tools: what the thing does
  (`slice`, or `neighbours` for a table, a setting or a message) and what depends on it (`impact`). Each line is
  a fact with its file, line, cited source line and an id that `retrieve evidence` takes. It does not put facts
  into sentences and does not decide what they mean. A name that fits several things is answered with the
  candidates.
- `brief <name> --history` adds the last commits that changed the code named. `context` and `impact` add them
  only when asked (`history=true`) or, for `context`, when the task's words are about change over time;
  `history=false` always leaves them out. When the newest of those commits and its parent are both kept
  revisions, what it changed in routes, messages and members comes first.
- `diff <from> [<to>]` is `compare` with command-line options. It works in a repository that was never indexed.
- `brief` with no name prints `.ctx/README.md`.

## Across repositories and languages

- Both readers record what the two ends of a connection carry, as attributes of the edge: what a call, a publish
  or a queued job sends (`sends`), what a call reads of the answer (`reads`), what a route or a listener takes
  (`takes`) and answers with (`answers`). C# members carry their name on the wire (`wire_name`) when an
  attribute sets one. Each list has an `_open` flag: the reader saw that there may be more than it could name.
- The core carries these into `.ctx/boundary.json` and lays the two sides next to each other in `links.json`,
  the connections page and the replies of `impact` and `context`. Names are compared as written on the wire when
  both sides give wire names, otherwise loosely (case and separators aside), and the reply says which. A side
  that is open is said to be not compared. A difference is reported as a fact with both sides' evidence; the
  tool does not call it a fault.
- A question about an older commit (`rev=`) uses the links kept with that revision at that commit. When none
  were kept, each neighbour is taken at its own last commit before the asked commit: the revision its store keeps
  of it, else the `.ctx/boundary.json` committed there. The reply names each neighbour's commit and how it was
  taken, and names the neighbours that could not be placed. What is linked now is never used for the past.
- SCIP was assessed and is not adopted now: docs/scip-assessment.md.

## Runtime dependencies

| Installed as | Needs | Reads |
|---|---|---|
| `dotnet tool install -g Contexus` | .NET SDK 8, 9 or 10, and Node.js 22.13 or newer | .NET code; JavaScript and TypeScript too (the package carries the core and the TypeScript compiler) |
| `npm install -g contexus` | Node.js 22.13 or newer | JavaScript and TypeScript; .NET code when the .NET tool is installed too |

- The .NET tool needs Node.js for every command except `harvest`, `fingerprint` and `--version`. Without it, it
  says so and stops; it never falls back to an older copy of the logic.
- The npm package finds the .NET reader at `~/.dotnet/tools/contexus-dotnet` (`contexus` there, for a tool
  installed before 1.0.0-preview.3) or where `CONTEXUS_DOTNET` points (a dll or
  a command; `none` turns it off). It is never taken from a file of the repository being read.
- The .NET tool finds the core in `CONTEXUS_CORE`, then beside itself (`core/`, in the package), then, for a
  build inside a checkout, in the checkout's `js/`. Nothing is copied into `bin/`, so a checkout build always
  runs the checkout's core.
- `CONTEXUS_NODE` names the Node.js program to use, when it is not `node` on the path.
- SQLite is `node:sqlite` in the core and `Microsoft.Data.Sqlite` in the .NET reader. No native add-on is
  installed by npm.

## Packing (nothing is published by these steps)

```sh
cd js && npm ci && npm run build          # the core; writes dist/build.json
dotnet pack src/Ctx -c Release -o <dir>   # fails if the core is not built; carries it under tools/<tfm>/any/core
cd js && npm pack                         # the npm package
```

Both were installed into an empty folder and run on a repository with C# and TypeScript; `contexus doctor`
reported both builds and a store written by them.
