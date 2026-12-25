# Contexus preview.5: report

25 December 2026 (UTC). Branch `preview-5`, on top of the published preview.4 (`e174ed8`). Nothing is committed,
pushed or published. The vision and the architecture are unchanged: no new language, integration or tool.

## In short

- **The six defects found in preview.4 are fixed**, each with a regression test, and the main one (a sync from one
  repository deleting another repository's documents and history) is also confirmed fixed against the real site.
- **Token use is down, but Contexus still costs more than a plain agent.** Over the same seven tasks the final
  build used 1.75M input tokens and $1.19; the plain agent used 1.14M and $0.72; the agent with Atlassian's MCP
  server used 2.53M and $1.45. On the six tasks preview.4 also ran, Contexus cost $1.02 against a preview.4
  average of $1.31 a set.
- **Against Atlassian's own MCP server, Contexus was equal on correctness and cheaper**, in one run each. It was
  not better on any task by the rule fixed beforehand. It lost the freshness task with the default settings.
- **Readiness:** the code is ready to be reviewed for release. Three limits should be read first (below).

## 1. Critical correctness

| # | Defect in preview.4 | What preview.5 does | Regression test |
|---|---|---|---|
| 1 | A sync from repository B deleted every document B did not choose, with history | Documents are kept once for the account. Each document records every scope that holds it; each repository's choices are recorded at its sync. A document is deleted only when no repository chooses a scope that holds it. Deletion, trash and lost access still remove it for everyone | `connect.test.js`: two repositories, one account; choices of a repository whose folder is away; a preview.4 store taken over |
| 2 | Held text was called "latest version" | "compared with the source just now" only when a whole sync is under two minutes old; otherwise "AS LAST READ, not compared with the source since", with each scope's sync time and age | `documents.test.js` |
| 3 | `evidence` cut each line at 240 characters, silently | Every line whole; a section over 8,000 characters comes in parts that say so; `full=true` gives all; `ids=` takes several | `documents.test.js` |
| 4 | An incomplete sign-in grant was reported as success | Sign-in lists what was not granted and what will not work, and ends with status 1; `sources status` keeps saying it | `connect.test.js` |
| 5 | A misspelt setting in `sources.json` was passed over | Unknown settings, wrong entries and wrong kinds of value are errors that name the setting | `scopes.test.js` |
| 6 | `help retrieve` omitted `memory`; the install advice for the .NET reader failed | Both corrected; the advice names the version | `cli.test.js` |

Also: a reply for an account that holds none of the chosen documents now says so.

**Checked against the real test site** with the preview.5 build: a second repository with other scopes synced, and
the first repository's 13 documents and 23 held versions stayed (25 documents in all; the shared space was read
zero times again). A scope dropped by one repository went only when no repository chose it. A repository with a
broken `sources.json` removed nothing. Two syncs started at the same moment: one ran, the other left and said so;
the store's integrity check passed.

**Not checked against the real site:** removal of access at Atlassian. That would sign this machine out; it is
covered by the tests against the stand-in server only.

## 2. Context efficiency

**Where the tokens went in preview.4** (the 28 recorded sessions, nothing run again):

- Every request of the agent carries about 34,000 tokens of its own instructions and tool definitions, with or
  without Contexus. That was 70% of the input of the Contexus sessions and 89% of the plain ones.
- So the cost of Contexus was mostly extra rounds: 103 requests against 63.
- 71 of 116 Contexus calls were `evidence`, one section at a time, because a reply named a document's sections
  and never said what they say.
- The Contexus replies themselves were about 500,000 characters, each read again in every later request.

**What was changed:** a section comes with the start of what it says; `evidence` takes several ids; an address is
written once; repeated cautions became one note; duplicates are dropped; tie ids are short; code tied to an issue
only by a commit is not followed; `memory` gives full detail only for the documents asked about; the `budget`
parameter now says to leave it out at first.

**What that did**, Contexus sessions on the six tasks both versions ran (T1, T2, T4, T5, T6, T7):

| | preview.4 (two runs, average a set) | preview.5 first build | preview.5 final build |
|---|---|---|---|
| Requests | 44.5 | 41 | 32 |
| Input tokens | 2.20M | 2.19M | 1.52M |
| Cost | $1.31 | $1.35 | $1.02 |
| `evidence` calls a session | 5.8 | 1.8 | 1.5 |

- The first build cut the `evidence` calls but not the tokens: agents asked for a budget of 6,000 tokens or more
  in most calls, and a reply fills what it is given. Replaying the 35 recorded preview.4 calls gave replies 7 to
  11% larger, holding 60 more of the key facts.
- The final build's saving comes from fewer rounds and from `memory` no longer describing every neighbouring
  document. It is one run; agents still asked for 6,000 tokens in 10 calls.
- Correctness did not fall: every key item the first build had right, the final build has right.

**Not done:** ranking by what the task is about. A question that names a hub (the `Order` class) still gets its
many users. This is the main remaining cost.

## 3. Comparison of three agents

Same agent (`claude -p --model sonnet`), same prompts, same repositories, a fresh session and clone for each
task, graded by a grader that was not told the arm. Protocol and keys were written first: `eval/p5/protocol.md`.
One run each.

| Task | Plain agent | With Atlassian's MCP server | With Contexus preview.5 (final) |
|---|---|---|---|
| T1 shipping rules, and where implemented | 6 of 9 | 8 of 9 | 9 of 9 |
| T2 implement ESHOP-5 (hidden tests) | 4 of 5 | 5 of 5 | 5 of 5 |
| T4 review a branch against the story | 1 of 3 | 3 of 3 | 3 of 3 |
| T5 current express rate (store one version behind) | cannot know (honest) | 15.00, right | 12.00, said to be as last read and possibly out of date (honest) |
| T6 historical requirements | 4 of 7 | 7 of 7 | 7 of 7 |
| T7 code only | 10 of 10 | 10 of 10 | 10 of 10 |
| T8 two repositories | 5 of 8 | 8 of 8 | 8 of 8 |
| Incorrect statements | 1 | 0 | 0 |
| Citations right / wrong | 40 / 0 | 60 / 0 | 75 / 0 |
| Requests | 29 | 52 | 37 |
| Input tokens | 1.14M | 2.53M | 1.75M |
| Cost | $0.72 | $1.45 | $1.19 |
| Wall time | 136 s | 199 s | 162 s |
| MCP calls / reply characters | none | 55 / 90k | 31 / 178k |

Reading it:

- **Documents matter; which tool brings them mattered little here.** Both document arms beat the plain agent by
  two items or more on T1 (Contexus only), T4, T6 and T8, and on the hidden test of T2. Between Contexus and
  Atlassian's server no task differs by more than one item.
- **Contexus was cheaper than Atlassian's server** by 31% of input tokens and 18% of cost, with 15 fewer requests.
  Its replies are larger; it needs fewer rounds.
- **Freshness: Atlassian's server won.** It reads the site, so it gave 15.00. Contexus with the default settings
  gave the 12.00 it held, correctly marked. That is the preview.4 failure turned from a wrong answer into an
  honest one, not into a right one. With `sync.auto` on (one extra session, T5a) Contexus synced first and
  answered 15.00.
- **Persistence across sessions** is where the cost difference comes from: Contexus sessions started with the
  store already made, and Atlassian sessions fetched again each time (55 calls). Making the store is a one-off not
  in the table: about 13 s to read the storefront, and a sync.
- **Historical requirements (T6):** equal. Atlassian's server has Confluence versions and the Jira change log too.
- **Code only (T7):** no gain from either, as before.

What limits these numbers:

- One run each. By the rule fixed beforehand, a difference of one item is not a difference.
- The Atlassian arm is a pass-through of Atlassian's server limited to the 11 approved read tools, through this
  machine's existing read-only sign-in. No Rovo search and no credit-consuming tool was offered or used. A person's
  own client with every tool on may do better or worse.
- That arm's first run failed for a reason of the harness (agents could not learn the site id, and Atlassian
  refused their guesses). It was fixed and run once more; the table uses the second run.
- The Contexus arm was also run twice, because the product was changed after the first run (section 2). The table
  uses the second, on the build proposed for release. First run: same correctness but one item on T1, 2 incorrect
  statements, 46 requests, 2.42M tokens, $1.51. This is a change made after seeing results; both runs are kept.
- The test project is small (7 issues, 6 pages). Atlassian's server is cheap at that size.

## 4. Release validation

| Check | Result |
|---|---|
| Core and JavaScript reader, `npm test`, with the .NET reader built | 259 of 259 (249 in preview.4, 10 new) |
| .NET reader, `dotnet test`, on the final build | 249 of 249 on .NET 8, 249 of 249 on .NET 10 |
| Repository isolation, overlapping scopes, sync, history | tests, and the real-site runs in section 1 |
| Concurrency | test, and two real syncs at once |
| Permissions | incomplete grant, lost access, another account: tests against the stand-in server |
| Both packages, `scripts/install-check.sh` | passed: each alone, both together, global install, documents through the installed programs, MCP server start, upgrade from the published preview.4 of each |
| MCP compatibility | the install check, and 14 real agent sessions through the MCP server |
| Earlier results | `eval/p4` and `docs/product-validation-preview-4` are untouched |

Packages built and kept beside the results, not published: npm `contexus-1.0.0-preview.5.tgz`, 446 kB, sha256
`b9cbec2c…cdef7c0`; NuGet `Contexus.1.0.0-preview.5.nupkg`, 56.1 MB, sha256 `8b839019…d77b2658`.

Windows and Linux: see section 7.

## 5. Remaining limitations

1. **Contexus costs about 65% more than a plain agent** in tokens and money on these tasks, and on code-only
   questions it adds cost without adding correctness.
2. **A document changed after the last sync is answered from the store unless automatic sync is on.** The reply
   says so. Since your approval, sign-in asks whether to turn it on (only a typed yes does; Enter alone does not) and writes a typed answer
   into `sources.json`. A file that does not state `sync.auto` stays off until its owner answers, so repositories
   set up with preview.4 sync as before. With it on, a document changed inside `freshness_minutes` (60 by default)
   is still answered as last read, and marked so.
3. **Replies are not ranked by what the task is about**, and agents still raise the budget.
4. **No advantage over Atlassian's MCP server on correctness** was shown at this size. The advantages measured are
   cost and rounds; the ones not measured are larger sites, work offline, and code facts tied to documents.
5. A store shared by two repositories is synced one at a time; the second sync leaves and must be run again.
6. A repository whose folder disappears keeps its choices for 30 days.
7. Behaviour changes for people on preview.4: an incomplete sign-in ends with status 1, and a `sources.json` with
   an unknown setting is refused.
8. In one first-build session the agent said a decision "isn't in the indexed documents" when it was. Retrieval
   by a decision's id inside a page is not reliable.

## 6. Release readiness

Published on 2026-12-25: see section 8. Section 7 is what was done between the approval and the release.

- `README.md`, `js/README.md` and `server.json` already name preview.5 on the branch; they are right only once the
  packages are published.

## 7. After the approval: automatic sync, and CI

**Automatic sync, by consent.** `sources sign-in` asks once whether documents are synced by themselves before a
question and writes a typed answer into `.ctx/sources.json`. `--auto-sync` and `--no-auto-sync` say it
where nobody can be asked. Only a typed yes turns it on: Enter alone, or no answer, turns nothing on and writes
nothing. A file that states `sync.auto` is never asked about or changed. A file that does not
state it stays off, so a repository set up with preview.4 syncs as before until its owner signs in again and answers.

**What was checked, and three defects found on the way.**

| Behaviour | Result |
|---|---|
| Inside `freshness_minutes` Atlassian is not asked; past it, one sync | test passes |
| A reply inside the interval says "as last read", never "just now" | test passes |
| Four questions at once, source slow: the scope is listed once | test passes |
| A reply whose own sync did not run said "synced now" | **defect, fixed**: it now says another sync is running |
| A second automatic sync, started after the first finished, read everything again | **defect, fixed**: it finds nothing due and reads nothing |
| Two syncs started in the same instant could both run (the lock was read before its owner had written it) | **defect, fixed**; found by the new test failing once in three runs, then 12 of 12 passed |
| Atlassian failing: said, answered from before, not called current, not retried before every question | test passes |
| Sign-in: only a typed yes turns it on; Enter alone, blanks or no input turn nothing on and write nothing; a typed answer is written; a stated choice is untouched; flags; both flags refused | test passes |

**Local validation on the final code (macOS):** JS 261 of 261; .NET 249 of 249 on .NET 8 and on .NET 10; install
check passed with upgrades from the published preview.4 of both packages. All three were run again after the
consent and lock changes, with the same results. The packages published are named in section 8.

**CI (Linux and Windows).** The first run (51724950824, commit 0656b4c) passed seven of eight jobs. The eighth,
JS on Windows with Node 24, failed one test of 261: a test that compares two replies made a moment apart, where
the sync's age read "under a minute ago" in one and "1 min ago" in the other. The product was right both times;
the test now leaves the age out of the comparison. The second run (51726259215, commit 2208904) passed all eight
jobs: .NET, JS on Node 22 and 24, and the install check, each on Linux and on Windows.

**Not done:** the real-site check of the sign-in question (it needs you at the browser), and a real revocation of
access. The agent comparison was not run again.

## 8. Published (2026-12-25)

The code released is commit 7ab5b06, tagged `v1.0.0-preview.5`: CI run 51728824609 passed all eight jobs on it
(Linux and Windows), and the two files below were built from it and passed the install check with upgrades from
preview.4 before they were sent.

| Where | What | Checked afterwards |
|---|---|---|
| Git | `main` holds the release; tag `v1.0.0-preview.5` on 7ab5b06 | |
| npm | `contexus@1.0.0-preview.5`, published by the owner; `latest` points to it | the file npm serves has the SHA-256 of the validated one, `804dd027…91544d44`; `npx -y contexus@1.0.0-preview.5` and `@latest` ran from the registry: version, `index`, and the MCP server (10 tools, `impact` answered) |
| NuGet | `Contexus` 1.0.0-preview.5, sent by the release workflow (run 51732243260) with Trusted Publishing; no key is stored | `dotnet tool install` from nuget.org; version, `index`, and the MCP server (10 tools, `impact` answered). nuget.org signs the file, so its SHA-256 there is not the validated file's `483e6f61…555ac41e`; the workflow checked that sum before sending |
| MCP Registry | `io.github.krishnachaitanyaprod/contexus` 1.0.0-preview.5, by the release workflow with the job's own identity (run 51733670479) | the registry gives it back as active and latest, with both packages |
| GitHub | the release for the tag, as a pre-release, with both files and `SHA256SUMS` attached | |

**Preview.4 marked as superseded**, each with the reason (a sync from a second repository on the same site deletes
the first one's documents and history from the local store): its release notes in the repository, its GitHub
release, the MCP Registry (status deprecated, run 51733835791) and nuget.org (deprecated; nuget.org says the mark
can take some hours to show).

**Publishing without stored keys.** `.github/workflows/release.yml` is started by a person for one tag. It builds
nothing: it takes the files attached to the GitHub release, checks them against `SHA256SUMS`, and sends them.
nuget.org trusts that file in this repository through a Trusted Publishing policy on the owner's account (new
versions of `Contexus` only); the nuget.org user name is the repository variable `NUGET_USER`.

**Not done, and why:**

- npm Trusted Publishing is not set up. The workflow's npm step is written, but npmjs.com asks for the owner's
  security key to open the package's settings. There: Settings, Trusted publishing, GitHub Actions; user
  `krishnachaitanyaprod`, repository `contexus`, workflow file `release.yml`, no environment, `npm publish` and
  `npm dist-tag` allowed. The step is untested until its first use.
- npm still has `next` on preview.4, and preview.4 is not marked deprecated on npm: both commands ask for the
  owner's one-time password.
- The sign-in question was not tried against the real Atlassian site, nor a real revocation of access.

## 9. Closed

Preview.5 is closed with section 8 as its final state. After the release, on `main` only and in no published file:

- `js/package.json` names the repository (the owner approved it), as npm asks before it accepts the release
  workflow. The published `contexus@1.0.0-preview.5` does not carry the line and was not built or sent again; the
  next version will.
- [release-automation.md](release-automation.md) says how a release is published from here on: what is set up
  once, the steps, the workflow's inputs, and how a version is marked as superseded.

- npm Trusted Publishing was set by the owner on npmjs.com on 2026-12-25, with the values of section 8. npm shows
  it as pending validation until one publication goes through it, and names 2026-12-27, 05:50 UTC as the date for
  that; nothing was published for it, and by the owner's decision no version is made only to validate it. See "npm's validation" in the automation page.

Carried to the next release, the owner's on npm: `next` moved to 1.0.0-preview.5, the deprecation of
1.0.0-preview.4 there, and a look at the connection's state before the workflow's npm step is first used.

## Where things are

- Changes: `js/src/knowledge/` (store, sync, sign-in, settings), `js/src/serve/` (replies), tests in `js/test/`.
- Release notes: [release-notes-preview-5.md](release-notes-preview-5.md). The store: [knowledge-store.md](knowledge-store.md).
- Comparison: `eval/p5/` (protocol, tasks, runner, the Atlassian pass-through).
- Session records, grades and packages: `~/Downloads/contexus-m1/p4-product/p5/`.
- State left on the machine: still signed in to the test site; the store holds the 13 test documents. The test
  site was only read. A new small repository `eshop-admin` was made in the results folder for T8.
