# Fact schema v1

This is the contract between the layers of Contexus. A harvester writes it, the retrieval layer reads it, and
neither knows the other's code. It describes the store as both harvesters write it today (`schema_version` 3 in
`meta`), and marks what v1 requires that is not there yet.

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
| inferred | Worked out by a rule of the harvester (a naming convention, a registration followed, a value from settings) | `provenance = 'inferred'`, the rule in words in `attrs.via` |
| unresolved | Seen, not worked out | a row in `gaps` |

Required by v1 and **not there yet**:

- `attrs.rule`: a stable id for the rule behind every inferred fact (`ef.repository-method`, `di.registration`, …).
  Today only the wording in `attrs.via` says which rule it was.
- No attribute of a resolved fact may come from a naming rule. Known cases today: `op: "soft delete"` (from a
  column named `deletedAt`), `result` on calls whose name looks like a check, test detection by path.
- `guards`, `refuses`, `validates` are recorded as read; whether a guard is enforced is not a fact the store
  holds, and retrieval does not say it.

## Relations retrieval gives meaning to

Retrieval treats relations in four groups and nothing more:

| Group | Relations | Used for |
|---|---|---|
| Walk | `calls`, `creates`, `resolves_to`, `references`, `renders`, `includes` | Following code to the code it runs |
| Triggers | `serves_http`, `serves_grpc`, `serves_wcf`, `runs_job`, `handles_event`, `consumes` | What starts a piece of code |
| Effects | `writes_table`, `reads_table`, `calls_http`, `calls_grpc`, `publishes`, `enqueues`, `reads_config`, `guards`, `refuses`, `validates`, `throws`, cache and procedure relations | What code does besides calling its own code |
| Uses | Walk plus `uses_type`, `inherits`, `implements`, `overrides`, `injects`, `registered_as` | Impact |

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

Open: `at` for a folder on this machine carries no commit; only the JS `link` writes this file so far, and it
works on a store either harvester wrote.
