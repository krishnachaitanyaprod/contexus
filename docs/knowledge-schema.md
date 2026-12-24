# Can the store hold knowledge that is not code?

Update, preview.4 Phase 1: limits 2 (relations declared), 3 (a third basis, `stated`), 4 (evidence by address) and
5 (time that is not a commit) are built for documents kept outside the repository, and limit 1 does not arise for
them: they are never a part of the code store. See docs/knowledge-store.md.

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

## Stated and resolved: how the two are kept apart (design, not built)

Written for the audit of 2026-12-20. Nothing here is implemented, and no reader of documents exists.

A fact about code and a sentence in a document are different kinds of claim, and the store must never let one
pass for the other:

- **Resolved**: the code is the fact. `OrderService.Place calls Pricing.Total` holds because the text of the
  code has the call and the compiler binds it. It can be out of date; it cannot be mistaken about what it read.
- **Inferred**: a rule of a harvester worked it out from code (a registration followed, a name matched). It
  names its rule.
- **Stated**: a source says so. "Orders above 500 need approval" in `docs/rules.md:14` is a fact about the
  document: it says that. Whether the code does it is another fact, which may or may not be in the store.

Today there are two values (`provenance = parsed | inferred`), and retrieval maps `parsed` to "resolved" and
everything else to "inferred" (`retrieve.ts`, `compare.ts`). A document reader therefore has only wrong
choices: `parsed` shows its sentences as resolved; anything else shows them as inferred by a rule. This is
limit 3 above.

### What a stated fact has to carry

| Field | Meaning | Where it fits today |
|---|---|---|
| basis `stated` | A third value of `provenance`, shown by every reply as "stated", never as resolved or inferred. | The column is text; the two mapping functions and the renderer's marks need the third value. |
| the source | What states it: the document (file and line, or address), its kind (requirement, decision record, comment, README), and the section or id it gives itself (`ADR-7`, `REQ-12`). | `evidence_file`, `evidence_line`, `attrs.source`. |
| when it was stated | The commit that last changed the cited lines, and its date. A statement is as old as its lines, not as the read. | `commit_sha` holds the read's commit today; the line's own commit is new (`attrs.stated_at`). |
| its standing, as the source gives it | `proposed`, `accepted`, `superseded by ADR-9`, a requirement's version: only when the document says so. | `attrs.standing`; `supersedes` is an edge. |
| how the tie to code was made | A statement names code in words. The tie (`specifies`, `decides`) is a second fact with its own basis: resolved when the document gives an exact symbol or path that exists, inferred with a rule when a name was matched. | An ordinary edge, already expressible. |

So a requirement tied to a function is two facts: "the document states R" (stated, evidence in the document)
and "R is about `Pricing.Total`" (inferred by `doc.symbol-mention`, or resolved for an exact link). The second
never lends its basis to the first.

### Rules that keep them apart

1. **No promotion.** A stated fact is never rewritten as resolved, whatever the code says. When the store also
   holds a resolved fact on the same subject, both rows are kept, each with its own evidence.
2. **Agreement is a third fact, and a plain one.** Where a statement is exact enough to check against the store
   ("`POST /orders` requires the `admin` role"; "service A does not call service B"), a derived fact can say:
   the statement, the resolved facts found on the same subject with their lines, or that none was found. It says
   what was found. It does not say which is right: the code may be wrong and the document right.
3. **Two ways of being out of date.** A resolved fact is stale when its file changed after the read. A stated
   fact is stale the same way, and has a second condition of its own: the code it is tied to changed after the
   statement was last written. That is said as dates and commits ("stated 2026-03-02; `Pricing.Total` last
   changed 2026-11-20"), not as a verdict that the statement is outdated.
4. **Merging never crosses the line.** The rule that the reader with a thing "in its own code" leads (limit 7)
   applies between code readers only. A stated row and a resolved row are never merged into one.
5. **Asked apart.** Replies show stated facts in their own section, and a caller can ask for resolved only.
   A walk (`slice`, `impact`) follows resolved and inferred relations; a stated relation is listed beside
   what it is about, and not followed as if it were a call.
6. **History.** A kept revision holds what the document said at that commit, so "what was stated when this was
   written" is answerable for documents in the repository, with the same caveat as limit 5 for anything else.

### What exists today that this must not break

- `tests` facts derived by the core (`origin: derived`) already show the pattern of a second fact that keeps
  the first's evidence: the same mechanism serves rule 2.
- `deployed` versions are already a stated fact in all but name: taken only from a record, shown with the record
  it came from, or as "not recorded", and never inferred. It would become `stated` with its source.
- `review` on an edge (a person confirmed or rejected a fact) is not a basis and stays separate: a confirmed
  inferred fact is still inferred.

### Smallest change that would be needed first

Before any non-code reader is written: the third `provenance` value, shown through every path (the audit found
the paths do not yet show the two existing values alike, see docs/audit-2026-12-20.md), and a guard in the two
mapping functions so that an unknown value is shown as itself and not as "inferred".
