# Can the store hold knowledge that is not code?

Checked in Milestone 4, not built. The question: could requirements, business rules, architecture decisions and
documentation later be harvested into the same store as code, and be retrieved with it, without changing the
store's tables? No reader of such knowledge exists, and none is planned in this milestone.

How it was checked: `js/test/knowledge.test.js` writes a part by hand, as a third reader would (a requirement, a
decision, a business rule, with relations to a function, a route and each other), puts it together with the
JavaScript reader's part through the ordinary merge, and asks the retrieval tools. What holds and what does not
are both asserted there.

## What holds today, with no change

| Need | How the schema meets it |
|---|---|
| A kind of thing that is not code | `entities.kind` is free text. `requirement`, `decision`, `business_rule` are stored and returned like any kind. |
| A relation that is not a code relation | `edges.rel` is free text. `specifies`, `decides`, `supersedes`, `stated_in` are stored; `neighbours` returns them in both directions, and `compare` counts them under "other". |
| A tie between knowledge and code | An edge from the knowledge's id to the code's own id (`js:function:…`, `http:route:…`). The code's facts are untouched: each reader's rows keep its name in `engine`. |
| Several readers in one store | Parts are merged whatever their reader is called; the store says `js+docs`. |
| Where it was read from | `evidence_file` and `evidence_line`; `evidence` returns the document's lines. |
| How it was arrived at | `provenance` (`parsed` or `inferred`), `attrs.rule`, `attrs.how`: a tie made because a text names a symbol is said as inferred, with its rule. |
| Knowing it is out of date | The part lists its files with their hashes; a document changed after the read makes its facts stale, left out by default and marked when asked for. |
| Finding it by words | The `search` table is by id and words, not by kind. |

## What does not hold: limits of the design as it is

1. **Nothing runs a third reader.** The core knows two programs (`js`, `dotnet`). A part written by anything else
   is merged if it is handed to the merge, and dropped by the next `contexus index`; it is not read again when
   its files change, and not read for a past commit. Needed: a registry of readers (name, what files it covers,
   how to run it), in place of the two names in `harvest.ts`.
2. **The tools that walk know relations by lists in their code.** `slice`, `impact` and `context` follow the
   relations named in `retrieve.ts` (calls, writes, serves, …). A relation of another reader is returned by
   `neighbours` and by nothing else: a change to a function does not bring up the requirement that specifies it.
   Needed: each relation declared with what it is (it constrains, it documents, it decides; it is followed up, or
   down, or not), in the store or beside it, instead of in the code of one tool.
3. **Two bases are not enough.** A fact is `parsed` (resolved) or `inferred`. A sentence a person wrote in a
   document is neither: it is stated, and it may be wrong or old in ways code is not. Today such a fact shows as
   "resolved", the word used for what a compiler resolved. Needed: a third value (stated), with who or what
   states it, shown as such.
4. **Evidence is a file and a line in this repository.** Knowledge kept elsewhere (an issue tracker, a wiki, a
   design tool) has no file here: it has no evidence, and its state is "unknown" for ever. `attrs` can carry an
   address, but no tool shows it or checks it. Needed: a kind of evidence that is an address with the time it
   was read and a fingerprint of what was read.
5. **Time is the commits of this repository.** A kept revision is the facts of a commit. A decision that holds
   from a date, a requirement with versions of its own, or a document in another repository cannot be placed at
   "the state of things when commit X was made" except by being in the same repository at that commit.
6. **Identity across moves is the reader's business.** A code id survives a moved line; whether `REQ-12` is the
   same requirement after its file is split is for its reader to settle with ids that do not hold the path.
7. **Merging assumes code.** When two readers have the same thing, the one that has it "in its own code" leads.
   Two readers of documents that describe one requirement differently have no such rule: both rows are kept
   (`entity_parts`), and one leads by order.
8. **Text of a document is data from the repository.** Replies already treat cited lines as data and not as
   instructions; a reader of prose would put much more of it in replies, and the same rule has to hold there.

## Conclusion

The tables do not need to change to hold such knowledge and tie it to code, and provenance, evidence and
staleness carry over for knowledge kept as files in the repository. What would need work before a first
non-code reader is useful: the reader registry (1), relations declared rather than listed in tools (2), a third
basis (3), and for knowledge outside the repository, evidence by address (4) and a notion of time that is not a
commit (5). None of it is built now.
