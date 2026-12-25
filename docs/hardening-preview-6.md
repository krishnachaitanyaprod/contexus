# Hardening of preview.6: report (2026-12-25)

The published 1.0.0-preview.6 packages (npm `contexus`, NuGet `Contexus`) were installed into an empty home folder
and tested on repositories and input they had not seen. Nothing was published, pushed or run in CI. The fixes are
on the local branch `hardening-p6`, uncommitted.

## Recommendation

**No-go for preview.6 as published. Go for a controlled pilot on a release made from `hardening-p6`**, with the
limits below told to the pilot developers up front.

Why not preview.6: it has two security defects (a multi-line private key is shown in answers; a committed
`services.txt` can make `link` walk the whole disk), one crash (every question about a very large store is aborted)
and two silent harvest failures on common project shapes (0 of 26 and 4 of 72 routes, with no gap saying so).

Why the branch is fit for a pilot: all eleven confirmed defects are fixed, each with a test that fails on the
unfixed code; both suites pass; every failed scenario was repeated and passes; five held-out repositories show no
regression and no sign of overfitting. What stays open is incomplete harvesting of tables in some frameworks, which
is a limit on usefulness, not on safety, and is now documented.

Conditions for the pilot: repositories under about 10,000 source files; .NET repositories restored before the first
read. Jira and Confluence were checked read-only against the real test site in the second round (below); changes
made on the site (new and closed stories, deletions, lost permission) were tested against the stand-in only.

A second correction round followed this report on the same day. It is described in "Second round" below; where a
number there differs from one in the sections above it, the second round is the later and better measurement.

## Against the acceptance criteria

| Criterion | preview.6 as published | Branch `hardening-p6` |
|---|---|---|
| No known critical security or data-loss defects | not met (S1, S2) | met. No data loss was found in either |
| No known crashes or indefinite hangs in tested scenarios | not met (L1 crash; S2 ran for minutes) | met |
| Accurate evidence and honest uncertainty reporting | partly: what is cited is right, but two project shapes lost their routes silently | met for routes and citations; the patterns still absent are listed with whether a gap says so (docs/reader-gaps.md) |
| Reliable installation, upgrades and synchronisation | met, except an upgraded .NET store did not say so in a reply (U1) | met |
| Unsupported capabilities explicitly documented | not met | met (docs/reader-gaps.md, "found by the hardening phase") |

## Defects found and fixed

All found with the published packages. "Test" is the regression test; each was confirmed to fail without the fix.

| Id | Severity | Defect | Root cause | Fix |
|---|---|---|---|---|
| S1 | high, security | A private key written over several lines: only its BEGIN line was masked in the code lines an answer shows | masking worked line by line | lines between BEGIN and END are masked as a block |
| S2 | high, security | `link` read any folder named in the committed `services.txt` as code: `/` or `..` walked the disk for minutes | a listed folder without a context of its own was read with no check | refused unless it is a project folder that neither is nor holds this repository or the home folder |
| L1 | high, crash | The first question about a 2.6 GB store (n8n) was aborted, out of memory, every time | reads were given more memory than Node's default, questions were not | questions about a store over 512 MB get the same room |
| H1 | high, harvest | Express app handed to a function (`module.exports = function (app) { app.get(…) }`): 0 of 26 routes, no gap | an untyped parameter was not known to be an app | read when named `app`/`router` in a project that depends on express; handlers exported through a wrapper are declared |
| H2 | high, harvest | React Router with nested route folders: 4 of 72 routes, no gap | only the flat file convention was known | nested folders are read; a routes file the reader cannot follow is a gap |
| A1 | medium | `dotnet restore` after a read was not seen: `index` said "nothing changed" though no package had been resolved | restore output was not watched | each project's restore output is watched; the read says when packages are missing |
| U1 | medium | A .NET store written by preview.5 was answered from by preview.6 without saying so | the check was made for the JS part only | every reply says it, as `status` did |
| C1 | medium | A damaged `versions.db` gave SQLite's own words | error not translated | a sentence saying what is and is not affected and what to do |
| C2 | low | A store missing a table gave SQLite's own words | same | same |
| M1 | low | A 2 MB name over MCP gave SQLite's own words | same | a sentence |
| K1 | low | The document store was readable by other accounts of the machine (0644/0755) | default file modes | 0600 for the store, 0700 for the account folder |

Also fixed in passing: `flow` named the function that registers a route as its handler when it could not follow the
real one; it now says the handler was not followed.

## Verification

| Check | Result |
|---|---|
| JavaScript suite, complete | 286 of 286 pass (276 before, 10 new) |
| .NET suite, complete, net8.0 and net10.0 | 252 of 252 pass on each (1 new) |
| New tests on the unfixed code | all fail, as they should |
| Every failed scenario repeated with the fixed build | all pass |
| `scripts/install-check.sh` (both packages packed from the branch and installed privately) | passes |
| Ten evaluation repositories re-scored | better on two, identical on eight |
| Five held-out repositories, published against fixed | identical facts on all five, except tables after a restore (better) |

## Accuracy

Answer keys were written by separate agents from the source alone, before Contexus was asked. Fifteen public
repositories: ten for evaluation, five held out until the fixes were finished.

| Measure | Ten evaluation repositories | Five held-out repositories |
|---|---|---|
| Routes found, preview.6 | 94 of 227 (41%) | 86 of 86 |
| Routes found, branch | 179 of 227 (79%) | 86 of 86 |
| Found routes cited at the right file and line (±1) | 176 of 179; the other 3 are cited at the line that registers them | 84 of 86; the other 2 are 2 to 3 lines above, on the same declaration |
| Routes claimed that do not exist | none found | none found |
| Tables read, of those the key names (branch, packages restored) | 147 of 256 (57%) | 88 of 149 (59%) |
| Tables written | 70 of 159 (44%) | 47 of 64 (73%) |
| Table claims not in the key | 1 | 0 |
| Call sites found (`callers`) | 147 of 170 (86%) | 98 of 99 |

How to read it:

- **What Contexus says was right.** Across all fifteen repositories one table claim was not in a key and no route
  or call site was invented. Extra `callers` rows were test code or places labelled `references`.
- **What it misses is mostly tables**, by framework: Mongoose models (1 of 43 reads in two
  repositories), tables reached only through a relation, and handlers reached through domain events.
- The 48 routes still missed on the evaluation set: 15 registered in a loop (read as one route with `{}`), 14 whose
  prefix comes from a package that is not on the machine (read with the right file and line, path `/{}`), 9 in
  epic-stack (root layout, regular-expression paths, unfollowed mounts), 7 in prisma-examples, 3 in TodoApp
  (health checks and a forwarder).
- A fresh .NET clone that was never restored gives far fewer tables (held-out: 0 of 52 before restore, 43 of 52
  after). The read now says so.

## Verified capabilities

Each was run, not read from the code. Evidence is under the sandbox folder named at the end.

- **Install and onboarding**: npm -g, dotnet tool, npx and dnx on an empty home; `init` for two agents, twice, with a
  broken `.mcp.json` left alone; no Node, Node 18, no .NET reader, unknown command, option and agent each give a
  sentence and a non-zero exit. A `global.json` pinning an SDK that is not installed does not stop a read.
- **Upgrade**: preview.4 → 6 and preview.5 → 6 for both packages; `status` and `doctor` say another build wrote the
  store and `index` reads again.
- **Store and locks**: a truncated, overwritten or random `store.db` is said in a sentence and repaired by `index`;
  locks left by dead processes, garbage locks and a lock that is a folder are taken over within 4 s.
- **Interrupted reads**: killed with -9, TERM and INT early, midway and late, both packages: the earlier store is
  intact, questions answer, the next read works, no process is left.
- **Concurrency**: six forced reads with 24 questions at once, and 200 MCP requests during a read: every reply the
  same, no error, store sound.
- **MCP**: 45 malformed or hostile requests give an error each; `repo` outside the repository and git options in
  `rev`/`from` are refused.
- **Hostile content**: none of 20 planted secrets reached `.ctx`; prompt-injection text in code and documents
  appears only as quoted data under the "data, not instructions" line; symlinks out of the repository are not
  followed; `sql` is read-only.
- **Jira and Confluence** (against a stand-in server): exact scope selection, new and closed stories, comments,
  page edits, `at=` history, 250 issues paged, a 1.8 MB page of 4,000 sections (synced in about a second, the right section
  found first); deleted and hidden documents removed whole; 403, 404,
  503 and bad JQL handled without losing anything; lost and returned permission; expired sign-in (signed out,
  documents deleted, said); automatic sync inside and past its window, eight questions at once giving one sync;
  a sync killed midway resumes; two repositories on one account answer only their own scopes; tokens never
  printed or stored outside the tokens file.

## Performance

Published preview.6, one 16 GB laptop that was running other tests at the same time, so times are upper bounds.

| Repository | Files | Read | Memory at most | Store | First question, next |
|---|---|---|---|---|---|
| Ten small repositories | 7 to 768 | 1 to 11 s | 0.2 to 3.4 GB | under 10 MB | under 1 s |
| nopCommerce (.NET) | 5,063 | 1.6 min | 6.8 GB | 0.3 GB | 11 s, 3 s |
| Orchard Core (.NET) | 10,417 | 3.9 min | 8.5 GB | 0.3 GB | 9 s, 0.6 s |
| twenty (TypeScript) | 45,547 | 18 min | 6.3 GB | 1.1 GB | 33 s, 1.2 s |
| n8n (TypeScript) | 31,302 | 30 min | 4.7 GB | 2.6 GB | aborted in preview.6; 2.8 min, 23 s on the branch |

All four large reads finished. The .NET reader's memory is the tightest limit: 8.5 GB for 10,000 files on a 16 GB
machine. Nothing is printed while a long read runs.

## Remaining defects

None is a security, data-loss, crash or hang defect.

| Severity | Defect |
|---|---|
| medium | Absent with nothing said: Mongoose `.populate`, TypeORM eager relations, rows saved through `req.user`, Passport strategies on some routes, handlers reached through domain events. Documented in docs/reader-gaps.md, not fixed. (The first version of this report listed inline TypeORM `getRepository` here: that was a wrong diagnosis. The tables are read; it is the handler of a route registered from a table that is not followed, and the reply says so.) |
| low | `index --force` does not say that a damaged `versions.db` is still there (asking for revisions does) |
| low | `status` reports a store that is missing a table as fine (a question says it is damaged) |
| low | A repository deleted from disk keeps its claim on its documents until sign-out |
| low | `callers --json` has a different shape in the two packages |
| low | A middleware call site can be listed twice by `callers` |
| low | `brief` with nothing read prints JSON to a person; the help footer says settings files give only names, which is not so for .NET settings; `CONTEXUS_DOTNET` set to a program that is not the reader says "older version" |
| low | A lock held under a process id that the system gave to another program is waited for until the time limit |

## Limitations

- **Tables are less complete than routes.** After the second round: 89% of reads and all writes on the first
  held-out set, about two thirds on the evaluation set, where three repositories account for most misses. The
  patterns are listed in docs/reader-gaps.md.
- **Very large repositories** take minutes and several GB, and the first question after a read takes up to minutes.
- **Changes on the Atlassian side were tested against a stand-in**, written for this phase, for Atlassian's sign-in
  and MCP server. It behaves as the product's client expects; it cannot prove what the real service does. Reading,
  renewal of the sign-in, incremental sync, history and answers were checked on the real test site.
- **One machine, macOS.** Windows and Linux were not run in this phase (CI was not used).
- **Nineteen repositories** are a sample. The held-out set scored well partly because its project shapes are common ones.

## Reproducing

The sandbox is `~/Downloads/contexus-m1/hardening-p6` on the machine the phase ran on:
`scripts/env.sh` (home folder and published packages), `repos/` and `held/` (clones, commits in `evidence/`),
`keys/` (answer keys), `scripts/score-routes.mjs` and `scripts/score-callers.mjs` (scorers),
`scripts/atl-standin.mjs` (the stand-in), `logs/` (every raw output), `FINDINGS.md` (working notes).
Two changes were made to the scorers after the keys were written, both to read the keys and neither to the scoring:
the held-out keys' field names, and an entity class `XEntity` counted as table `x`, as that key itself says.

Scenario list: sandbox/SCENARIOS.md, "Hardening of the published preview.6".

## Second round (2026-12-25, after the first report)

Asked for before a pilot: the missing table reads and writes, explicit gaps for what is not supported, the slow
first question on a large store, the real Atlassian test site, and fresh held-out repositories.

### A correction to the first measurement of tables

The first round scored tables from the summary each route has in `boundary.json`. That summary stops three calls
from the handler and at 24 lines; it is not what an agent is answered. For the same route the `slice` tool listed
every table the key named. Tables are now scored from the `slice` tool's reply (`scripts/score-tables.mjs`), and
the published packages were scored again the same way, so the comparison below is like for like. Two more
corrections to the scorer, both about reading the keys: a key row for a route module names loader and action
together and is compared with both; a route key served by several applications in one repository is asked for by
the handler in the key's own file.

### What was changed

| Area | Change | Kind |
|---|---|---|
| Prisma | Tables reached through `include`, `select`, `_count` and nested writes in `data` are recorded, to any depth; a relation only in `where` is not; `connect` is a write of the other table only when its rows hold the key | common pattern |
| Prisma | An `include` or `select` not written in the code is a gap | explicit gap |
| Mongoose | Models re-exported by an index file, models made by a function the index calls, schema statics and methods (`this.findOne()` in a static, `this.save()` in a method), rows a helper gives back, `mongoose.Schema(...)` without `new`, `mongoose.model('X', schema)` as a statement | common pattern |
| Mongoose | A static with no code in the repository (a plugin's) is a gap | explicit gap |
| Express | An app handed to a function under any parameter name is read when a `(req, res)` handler is written there, and when it is handed over only to mount a router | common pattern |
| Express | `app.param(...)` is a gap | explicit gap |
| ASP.NET | `MapHealthChecks` and YARP `MapForwarder` are routes | common pattern |
| Revision store | A larger page cache, and for the first revision of a large store the indexes are built once after the rows | speed; the kept revision has the same id, rows, indexes and passes the integrity check |

No change was made for one repository: each was reduced to a small project first and is covered by a test on that
project. The tests for behaviour fail on the code of the first round; the equivalence test for the revision store
passes on both, as it should.

### Results

Routes found, and tables in the product's answers. "Published" is preview.6 as on npm and NuGet; .NET copies were
restored for both.

| Set | Routes, published | Routes, now | Table reads, published | Table reads, now | Table writes, published | Table writes, now |
|---|---|---|---|---|---|---|
| Evaluation, 10 repositories | 94 of 227 | 182 of 227 | 55 of 104 asked | 145 of 215 | 44 of 82 asked | 91 of 143 |
| Held-out 1, 5 repositories | 86 of 86 | 86 of 86 | 96 of 149 | 133 of 149 | 50 of 64 | 64 of 64 |
| Held-out 2, 4 new repositories | 114 of 143 | 123 of 143 | 31 of 37 | 35 of 37 | 27 of 38 | 33 of 38 |

"Asked" in the published column: the published packages found fewer routes, so fewer could be asked about.

- **Wrong claims.** Evaluation set and held-out 1: one table claim not in a key (a page that runs a server action;
  the key leaves it out). Held-out 2: 18 not in the key. Sixteen are reads and writes of the user table in OAuth
  callback routes, which are real (the key left strategy callbacks out by its own rule); two are writes of a child
  table the reader marks `possible` (saved with its parent).
- **Evaluation set, where the misses are.** booking-microservices 0 of 33 (its shared library is a git submodule
  that is not there, so nothing behind MediatR resolves; the gaps name the missing project reference in each of the
  eight projects and the compile errors that follow, but not on each route); node-express-mongoose-demo
  5 of 38 (`app.param`, Passport and `populate`; the first is now a gap); express-example and
  typescript-express-example 0 of 22 (routes registered from a table, handler not followed, said in the reply);
  TodoApp 7 of 17 (ASP.NET Identity tables). The other five repositories: 224 of 248.
- **Held-out 2 is where the overfitting check bit.** It was read first with the code as it stood. Routes and
  tables were fine in three repositories and poor in one, node-express-mongodb: 1 of 8 routes and 0 of 7 tables,
  from two patterns no earlier repository had (an app handed over only to mount a router; a model made by a
  function). Both were then fixed and tested, so for those two patterns this set is no longer held out; the table
  shows the result after them. CleanArchitecture: its routes are read at the right file and line with their
  handlers and tables, but their prefix (`/api/<class name>`) is built by reflection, so 10 of 22 have the path
  without it (marked as a route whose prefix is not known) and the 10 that `MapIdentityApi` generates are absent.
- **No regression**: every repository scores the same or better than before the round; both suites pass.

### The first question on a large store

Measured on n8n (2.6 GB store, 2.9 million rows kept), nothing else running:

| | First question | Peak memory | Next question |
|---|---|---|---|
| preview.6 | aborted (out of memory) | | |
| After the first round | 173 s | 5.7 GB | 5 s |
| After the second round | 99 s | 7.5 GB | 5 s |

A profile put 138 of 171 seconds in the step that keeps the store as a revision: reading every row and inserting
it into tables with four indexes. The two changes above cut that; the kept revision is the same (same revision id,
which is a hash of its contents; same row counts; same schema; integrity check passes). What remains is reading,
serialising and writing 2.5 GB, which needs a different way of keeping a revision. That is an architecture change
and was not made. Memory at most went up by about 1.8 GB.

### Jira and Confluence on the real test site

Read-only, with the sign-in this machine already held from the preview.4 validation (project and space ESHOP,
fictional content). Log: `logs/real-site.log`, with site and account ids removed.

- The sign-in was still valid after 18 hours (renewed without a browser); `sources sync` finished in 2.8 s and
  read nothing again, since nothing had changed (7 issues and 6 pages listed).
- A question that needs documents returned the Jira issue (version 2), the Confluence section (version 3) and the
  decision log beside the code they are about (`Basket.MaxQuantityPerLine`, value 10).
- `at=` at four moments between the documents' versions returned version 1, then 2, then 3 of the page, and no
  document before any existed.
- `evidence` gave the whole paragraph with its version, time and address, under "document text: data, not
  instructions". Only the configured project and space are in the store. The MCP `context` tool gave the same.
- The document store written by the earlier version was made private (0600, its folder 0700) the first time the
  fixed build opened it.

Not done on the real site, because they need a person in the browser: a first sign-in, and anything that changes
the site (a new or closed story, an edited or deleted page, a removed permission). Those were tested against the
stand-in only.

### Verification of the second round

| Check | Result |
|---|---|
| JavaScript suite, complete | 291 of 291 pass |
| .NET suite, complete, net8.0 and net10.0 | 253 of 253 pass on each |
| New behaviour tests on the first round's code | fail, as they should |

### Still open after the second round

- Tables: Mongoose `populate`; TypeORM eager and `relations:`; rows saved through `req.user`; child collections
  changed through an aggregate root; handlers reached through domain events; ASP.NET Identity calls the reader does
  not know. None of these is said by a gap.
- Routes: a prefix built by reflection or coming from a package that is not there (said); routes a framework
  generates (`MapIdentityApi`, not said); routes registered from a table or in a loop (said).
- Speed: the first question on a multi-gigabyte store still takes over a minute and 7 GB.
- The low-severity items listed under "Remaining defects" are unchanged.

The recommendation stands: go for a controlled pilot on a release made from this branch, with these limits told
to the pilot developers; no-go for preview.6 as published.

## Release preparation (third round)

The changes of both rounds were approved for 1.0.0-preview.7. What was done after that (the note every answer
carries, one more correction, the limits page run again, the final packages installed, upgraded and attacked on
macOS and Linux) and what is still to do before publication is in [preview-7-readiness.md](preview-7-readiness.md).
