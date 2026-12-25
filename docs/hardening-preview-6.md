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
read; Jira and Confluence checked once against a real site (this phase used a stand-in server, see below).

## Against the acceptance criteria

| Criterion | preview.6 as published | Branch `hardening-p6` |
|---|---|---|
| No known critical security or data-loss defects | not met (S1, S2) | met. No data loss was found in either |
| No known crashes or indefinite hangs in tested scenarios | not met (L1 crash; S2 ran for minutes) | met |
| Accurate evidence and honest uncertainty reporting | partly: what is cited is right, but two project shapes lost their routes silently | met for routes and citations; three patterns are still absent with no gap (below) |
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
| medium | Absent with no gap recorded: inline TypeORM `getRepository(Entity)`; ASP.NET `MapHealthChecks` and YARP `MapForwarder`; an Express app passed under a parameter name other than `app` or `router`. Documented, not fixed |
| low | `index --force` does not say that a damaged `versions.db` is still there (asking for revisions does) |
| low | `status` reports a store that is missing a table as fine (a question says it is damaged) |
| low | A repository deleted from disk keeps its claim on its documents until sign-out |
| low | `callers --json` has a different shape in the two packages |
| low | A middleware call site can be listed twice by `callers` |
| low | `brief` with nothing read prints JSON to a person; the help footer says settings files give only names, which is not so for .NET settings; `CONTEXUS_DOTNET` set to a program that is not the reader says "older version" |
| low | A lock held under a process id that the system gave to another program is waited for until the time limit |

## Limitations

- **Tables are a partial picture** (about 60% of reads and 45 to 75% of writes across fifteen repositories). The
  patterns are listed in docs/reader-gaps.md. Routes, citations and callers are much stronger.
- **Very large repositories** take minutes and several GB, and the first question after a read takes up to minutes.
- **Jira and Confluence were tested against a stand-in**, written for this phase, for Atlassian's sign-in and MCP
  server. It behaves as the product's client expects; it cannot prove what the real service does. One read-only
  check on a real site should come before the pilot uses documents.
- **One machine, macOS.** Windows and Linux were not run in this phase (CI was not used).
- **Fifteen repositories** are a sample. The held-out set scored well partly because its project shapes are common ones.

## Reproducing

The sandbox is `~/Downloads/contexus-m1/hardening-p6` on the machine the phase ran on:
`scripts/env.sh` (home folder and published packages), `repos/` and `held/` (clones, commits in `evidence/`),
`keys/` (answer keys), `scripts/score-routes.mjs` and `scripts/score-callers.mjs` (scorers),
`scripts/atl-standin.mjs` (the stand-in), `logs/` (every raw output), `FINDINGS.md` (working notes).
Two changes were made to the scorers after the keys were written, both to read the keys and neither to the scoring:
the held-out keys' field names, and an entity class `XEntity` counted as table `x`, as that key itself says.

Scenario list: sandbox/SCENARIOS.md, "Hardening of the published preview.6".
