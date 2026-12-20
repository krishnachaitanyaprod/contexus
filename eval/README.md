# Evaluation

Contexus is measured layer by layer, so a result says which layer is at fault. No layer is measured through
narrative answers. `eval/facts.mjs` holds the store checks; pilot inputs and results are kept outside the
repository, in `~/Downloads/contexus-m1/pilot`.

## 1. Evidence, mechanically

`node eval/facts.mjs citations <repo>`: every fact's file exists, is unchanged since the read, and the cited
line exists and is not blank. Target: 100%. It also prints how often the cited line names the target, as a
signal only.

## 2. Evidence supports the fact, and the fact is true

`node eval/facts.mjs sample <repo> --n 40 --seed 7` draws the same number of facts from every relation and kind
(resolved, inferred), by a seeded generator. A judge that never sees the tool or its store reads the source and
gives each fact one verdict:

| Verdict | Meaning |
|---|---|
| supported | True, and the cited line is where the code shows it |
| true_elsewhere | True, but the cited line does not show it |
| false | Not true of the code |
| unclear | Could not be determined |

`score-sample` totals them per relation and kind. Reported apart for resolved and inferred facts, never as one number.

## 3. Harvest completeness

`node eval/facts.mjs pick <repo> --files 6 --seed 7` chooses files from the code alone (text signs of routes and
of database writes; the store is not opened). An independent reader writes an inventory of those files: routes,
table reads and writes, outgoing HTTP calls, messages, each with its line. `score-inventory` matches the store
place by place (same file, same name, within two lines) and lists both differences. Each difference is then read
against the code, because inventories are wrong too.

## 4. Retrieval relevance

From the changes merged into real projects: given the state before the change and its title, does `context`
return the places the change touched, within its budget, and how much else? Compared with a plain word search
of the same size.

```
node eval/prs.mjs <copy of a repository with history> --n 20 --index "<command that reads it>"
```

It moves the checkout, so it runs on a copy. First results are in `pilot-2026-12-19-c.md`.

## 5. Agent outcome

The same agent and model, the same task text, with and without Contexus. Scenarios: a change in one repository,
a review of a diff, locating a failure, a contract change whose consumers are in repositories not on the machine.

**What counts as better.** Correctness comes first, cost second:

1. *Gate.* With Contexus, task success is not lower than without it (beyond the spread between repeated runs of
   the same arm), and wrong changes or wrong claims are not more.
2. Only when the gate holds are tokens, tool calls and time compared. Fewer tokens with the gate failed is
   reported as a loss.
3. A win is higher success beyond the spread, or the gate holding with at least 20% fewer tokens.
4. Reported with every run: which facts the agent took from Contexus, and which of them were wrong or stale;
   the cost of the first read, apart.

For runs after 2026-12-19, "tokens" in this rule is the cost defined in `workflow-protocol.md`, which also says
what the earlier token figures were and fixes spread and loss. Earlier results keep the figures they were
recorded with.

## 6. Revisions (the versioned store)

Scripts in `eval/m2`. Each moves the checkout, so each runs on a copy.

| Check | Command | Target |
|---|---|---|
| A commit read from history equals a full read of it checked out, row by row | `node eval/m2/history-check.mjs <copy> <n commits> <index command>` | identical |
| What a later session is given after a checkout equals a full read; uncommitted edits (inferred type, rename, deletion, move, configuration) are never answered from a kept revision and read the same as a full read | `node eval/m2/reuse-check.mjs <copy> <n> <edits.json> <index command>` | identical |
| Source shown for a fact of an old commit is that commit's text | `node eval/m2/evidence-check.mjs <copy> <commit> <n facts>` | 0 wrong; refused rather than wrong |
| Storage per kept commit | `node eval/m2/grow.mjs <copy> <n>` | far below one store per commit |
| A comparison against changes known beforehand | commits planted with a key written first; real commits with a key written by a reader of the diff who never sees the tool | every in-scope key item found; listed lines true |

Results: `eval/pilot-2026-12-19-m2.md`.

A full run needs at least 30 tasks, 3 runs per arm, two model tiers, a blind grader, and tasks from projects
that were never used to tune a harvester. The pilot below is smaller and only shows that the harness works.

## Pilot of 2026-12-19

Inputs, seeds and answers: `~/Downloads/contexus-m1/pilot`. Results: `eval/pilot-2026-12-19.md`.
