# The versioned store

`.ctx/store.db` is the facts of one state of the code (docs/schema-v1.md). `.ctx/versions.db` keeps the states that
were read, so a question can be about a commit that is not checked out, two states can be compared fact by fact, and a
state read once is not read again. It is written by the retrieval layer (`js/src/versions`) from what either harvester
writes; the harvesters do not know it exists.

This page is the contract: what a revision is, how facts are stored once and shared, what is and is not the same
thing across revisions, where source evidence comes from, and what is deliberately not done.

## Three things kept apart

| | What it is | Where it lives |
|---|---|---|
| Logical identity | Which thing or fact this is, whatever lines it sits on | An entity's `id` (built from its names); an edge's source, relation, target and its order among those (`disc`) |
| Representation in a revision | What a revision says about it: file, lines, attributes | A row in `v_entities`, `v_edges`, `v_gaps`, in a file group of that revision |
| Source evidence | The text it was read from | Never stored. Read from git at the revision's commit, and shown only when it is the file that was read |

An edge's stored id is `sha1(src, rel, dst, disc, provenance)`, first 16 hex digits. `disc` is empty for a relation that
holds once per pair (`inherits`, `has_member`, …) and otherwise the fact's order (0, 1, 2 …) among the edges of the same
source, relation, target and provenance, by file and line. A line added above a call moves the call and leaves its id.
This is store schema 4; schema 3 ids held the line and cannot be kept as revisions.

Entity ids are the harvesters' own. A .NET id is built from project, namespace and signature and survives a file
move. A JavaScript id holds the file path, so a moved file gives new ids: see Lineage. A same-named local variable
declared twice in one file has its line in its id (3 of 16,333 entities in the largest store looked at); such a thing
shows as removed and added when lines above it change.

## What a revision is

A revision is the facts of one state of the code as one reader read it:

```
revision id = sha1(engine, reader version, reading mode, environment, tree, facts)   first 20 hex digits
tree        = sha1 over every file read with its hash, and every watched file with its fingerprint
environment = what was installed beside the code: node_modules@<dir>, assets@<dir>:<hash of obj/project.assets.json>,
              and what a .NET read took from the package folder the machine shares between projects:
              package@<id>/<version>, or package@<id>/- for one asked for and not there
facts       = sha1 over the hashes of the file groups the revision holds
```

- The facts themselves are part of the id, so two reads that differ in any row are never one revision, whatever the
  reason. A kept revision is reused for a commit only while its `package@` entries are still true of the machine.
- A fact never holds the folder the code was read in. (The compiler fills in the caller's file for some attributes,
  xunit's `[Fact]` among them; the reader leaves out what the compiler filled in. Found by the check of a history
  read against a full read on a large repository, where it made every test method differ.)

- The same files read by another reader version, in another mode (`source`, `build`), or with packages installed
  where before there were none, is another revision. The facts differ, so they are not mixed.
- The commit is not part of the id. `revision_states` lists the states a revision is the facts of: a commit, and
  `dirty` (empty, or a digest of the uncommitted files and their hashes). Two commits that differ only in files the
  reader does not read share one revision. Uncommitted work is a revision like any other, with a state whose `dirty`
  is set; it is never taken for the commit.
- `as_commit` on a state says the files read were exactly the commit's: an export, or a working folder that read only
  tracked, unedited files with nothing installed.
- `how` says where the files were when first read: `in place` (the working folder) or `export` (the commit's files
  alone in a temporary folder).
- `analysis` says how completely it was read: unresolved items, files with any, compile errors, projects not read.

## Storage: file groups, stored once

Every row belongs to a group named by a path: an entity to its file, an edge to the file it is cited in (else its
source's file), a gap to its file, a search row to its entity's. Rows that name no file (packages, settings keys) are
spread over 256 groups by id, so a new one rewrites one small group. Every file read has a group even when nothing
was read from it: the group carries the file's hash.

A group's name in the store is the hash of its path, its file's hash and its rows. A revision is a list of groups
(`revision_units`). A group two revisions have in common is stored once, whatever the order they were read in and
whichever branch they are on. Nothing depends on one revision being "before" another.

Measured on a 2,878-file TypeScript repository over eight consecutive commits: the first revision took 59.9 MB, each
later one 0.2 to 1.6 MB (0.6 MB on average), against 64 MB for a store of its own.

Identical ways in and out (`boundary.json`) are stored once in `boundary_docs`.

## Tables

```
info(key, value)                      format; keep_revisions, keep_megabytes, keep_days
revisions(id, engine, pipeline, reading, environment, tree, how, analysis, meta, facts, read_seconds,
          added_at, used_at, pinned, note, complete)
revision_states(rev, commit_sha, dirty, uncommitted, branch, seen_at, as_commit)
units(id, hash UNIQUE, path, file_hash, n, bytes)
revision_units(rev, unit)
v_entities(unit, id, kind, name, file, line_start, line_end, provenance, attrs)
v_edges(unit, id, src, rel, dst, disc, attrs, provenance, origin, evidence_file, evidence_line)
v_gaps(unit, id, entity, reason, file, line, attrs)
v_search(unit, id, words, context, role, line)
boundaries(rev, hash)   boundary_docs(hash, json)
link_sets(rev, made_from, json, kept_at)
link_sides(rev, service, source, other_boundary, other_commit, other_rev)
```

For one revision the store makes views named `meta`, `files`, `entities`, `edges`, `gaps`, `search` on its own
connection, with the columns of `.ctx/store.db`. Every query written for a store reads a kept revision unchanged.

`link_sets.json` is the links file as it was, with `kept_at_commit`: the commit the folder was at when they were
kept. Another commit with the same code is the same revision but does not take these links: for it, and for any
revision with none kept, each neighbour is taken at its own last commit before the asked one (docs/one-core.md).
The `v_` tables and the views carry the `engine` column of store schema 5; schema 4 and 5 stores are kept.

## Source evidence

A kept revision never shows the working folder's text.

- A line of source is read with `git cat-file blob <commit>:<path>`.
- It is shown only when the hash of those bytes is the hash the revision recorded for that file. Otherwise the reply
  says the file is not in that commit as git has it here (a shallow clone), or is not the file that was read, and
  shows nothing.
- Uncommitted text is not kept. A revision of uncommitted work can be compared; its source is in the working folder
  only as long as the files stay as they were.

## Reading a commit that is not checked out

`rev=<commit, branch or tag>` on any retrieval tool, `contexus compare`, `contexus revisions read`.

1. A kept revision with that commit as a state, read by the reader version in use, is used. Nothing is read.
2. Otherwise `git archive` writes the commit's files into a temporary folder, the harvester that reads this repository
   is run there as a program (`contexus snapshot <folder> --out <file>`), and the result is kept. The folder is removed.

The .NET reader is found through `CONTEXUS_DOTNET` (its dll or command) or where `dotnet tool install -g` puts it. It
is never taken from a file in the repository.

A commit read this way has nothing installed beside it, so less may resolve than in a working folder with packages
restored. That is part of the revision's id and is printed with every reply about it.

## Comparing two revisions

`compare from=<commit> [to=<commit> | working]`. Both sides are read from the commit's files alone by the same reader
version, so they are read alike. `working` with uncommitted edits is the commit's files with the edited files laid
over them, read the same way.

Only groups that one side has and the other has not are looked at: a shared group is the same rows.

- An entity is the same on both sides when its id is. It is **changed** when kind, name or attributes differ, and
  only **moved** when just its file or lines do.
- A fact is the same source, relation, target and provenance, in however many places. It is **added** or **removed**
  when one side has none, and **changed** when the number of places or what is said in them differs. Lines, and
  attribute values that are a file and line, are not part of the comparison.
- Each change is in one group by its relation (the table is `GroupOf` in `js/src/versions/compare.ts`):
  contracts, database, validation, flows, dependencies, architecture, settings, other, unresolved.
- Minor changes (members of a type that is itself new or gone, type uses, imports) are counted, and listed on request.
- Inside a group, facts that cross a boundary (a route served, a table read or written, a message, a package, a
  setting) are listed first, so a small budget is spent on them before attributes and calls. `rels=<relation,…>`
  lists only chosen relations; the totals still count everything.

### Lineage

A thing whose id changed may still be the same thing. Three cases, never merged silently:

| Case | Rule | Treated as |
|---|---|---|
| Its file was renamed according to git, and the id differs only by that path | `lineage.git-rename` | The same thing: its facts are compared across the rename |
| One thing of a kind and name is gone and one of that kind and name is new, with no rename | `lineage.same-name`, possible | Two things; the reply says they may be one |
| One is gone and several of that name are new (or the reverse) | `lineage.same-name`, ambiguous | Listed with every candidate; none is chosen |

- `lineage.same-member`: a member told apart by its parameters whose parameters changed. Paired, and compared as
  one member whose signature changed, only when its type has exactly one member of that name gone and one new, in
  the same file. The output says how many were paired this way.

### A change in the code, or in the reading

A difference is marked "may be the reading", with the reason, when:

- the two revisions were not read alike (reader, version, mode, what was installed beside the code, a package that
  the machine had for one side and not for the other, or one from a working folder that held more than the commit).
  `compare` never pairs such revisions itself; a caller that does gets every difference marked. A package only one
  side asked for is a change in the code, not in the reading;
- the fact's file is in a project one side did not read;
- one side lacks the fact and that side's reader left lines unresolved inside the same member, unless both sides
  left as many lines of that member unresolved (the reading was then as incomplete before as after);
- the same fact is resolved on one side and inferred on the other: reported once, as changed, with how it was
  established on each side.

What only describes the reading (compile error counts, how a project was loaded, hashes of a member's text) is not
compared. Members whose text changed with the same recorded facts are counted in a note, not listed as changes.
An attribute on a member is a contract change; a member using another member is a flow change.

Every comparison also states how many things each side left unresolved, and that a change inside a method that
alters no recorded fact is not in it.

## Other repositories, per revision

When a store is kept, the `boundary.json` beside it is kept with the revision. Links (`links.json`) are kept with the
revision whose ways in and out they were made from (`made_from`), with one `link_sides` row per neighbour: the hash of
the neighbour's ways in and out at that time and, when the neighbour keeps versions too, its commit and revision.

A question about a kept revision shows the links kept with that revision and no others. Following a link into the
neighbour's facts **as they were at that time** is not built: `link_sides` holds what that needs.

## Keeping, pinning, pruning

Nothing is dropped unless `contexus revisions prune --apply` is run.

- `contexus revisions keep revisions=<n|none> megabytes=<n|none> days=<n|none>` sets what prune keeps
  (default: 50 revisions).
- `contexus revisions pin <revision or commit> [note]` protects a revision; `unpin` lifts it.
- `prune` lists what would go, least recently used first. `prune <revision>...` names them.
- A pinned revision and the one the working store is are never dropped. Groups no revision holds any more are
  removed with it and the file is compacted.

## Migration and recovery

- `.ctx/store.db` stays what the harvesters write and what a question about the working folder reads. The versioned
  store is a second file made from it. Removing `versions.db` loses kept revisions and nothing else; they are read
  again when asked for.
- `versions.db` is made under a temporary name and renamed when whole. Keeping a revision is one transaction: it is
  there whole or not at all. A second process doing the same waits and finds it done.
- A schema 3 store still answers questions. It is not kept as a revision; `contexus index --force` writes schema 4.
  A harvester writes a new store beside the old one and swaps it in when complete, as before.
- A `versions.db` of another format is refused and left as it is.

## Reading again only what changed

What is reused today, and why not more:

| When | What happens |
|---|---|
| The state asked for is a kept revision (same files, reader, mode, environment) | Nothing is read |
| The store is about another commit than the one checked out, and that commit is kept, with nothing uncommitted | The kept revision answers; nothing is read |
| A commit differs from a kept one only in files the reader does not read | Read once more; it comes out as the same revision and adds one row |
| Anything the reader reads changed | The whole repository is read again |

Reading only the changed files and what depends on them is **not built**, because it cannot yet be made safe:

- Both readers collect from each file into state that later passes join across files, so the facts of an unchanged
  file cannot be put back without the reader's memory of it. In the .NET reader that state is six kinds of record
  holding compiler symbols and locations; in the TypeScript reader it is about fifty collections, many holding syntax
  nodes.
- A file's facts do not depend only on its own text and on the declarations it uses. TypeScript infers a function's
  return type from its body, so a body edit in one file can change what resolves in another. C# does not, but the
  .NET reader itself reads other methods' bodies in 19 places (to follow a helper, a handler, a constant), so there
  too a body edit can change facts read from an unchanged file.

Doing it safely means writing that intermediate state down per file, with every file it looked into, and checking
the result against a full read. That is a change to the core of both readers. Its ceiling was measured first:
compiling, which cannot be skipped, is 18 of 49 s on a 2,358-file .NET repository and about 5 of 12 s on a 2,878-file
TypeScript one, so the most a per-file reread could save is about half of a read.
