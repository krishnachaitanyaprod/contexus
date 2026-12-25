# Contexus 1.0.0-preview.4: product validation report

2026-12-24. Run with the published packages only (npm `contexus@1.0.0-preview.4`, NuGet `Contexus` 1.0.0-preview.4,
started with `npx` and `dnx` as the README says), on macOS, in clean Linux containers, and against the Atlassian
test site. Nothing in the packages or the product's code was changed, nothing was pushed or published, and no CI ran.

Beside this report: [usability findings](usability.md), [demonstration script](demo.md),
[recommendations for preview.5](recommendations.md). The criteria written before the runs are in
[eval/p4/protocol.md](../../eval/p4/protocol.md).

## In short

- **It installs and works from the public registries as documented.** First read: 2 s for a small JavaScript
  repository, 13 s for eShopOnWeb (358 files, 10 projects). Sign-in, sync and the MCP server all worked from a
  machine that had never held a Contexus identity.
- **It helps where the answer is in Jira or Confluence.** In four of seven tasks the agent with Contexus was more
  correct in both runs: it implemented a merge rule that exists only on a Confluence page (5 of 5 hidden tests
  against 4 of 5), found all three planted faults in a review (against one), and gave the date, reason and
  earlier versions of two business rules (7 of 7 against 3 of 7).
- **It does not help on code-only questions.** Two tasks: same correctness within one item, same time, same or
  higher cost.
- **It costs more.** Over the 14 task runs of each arm: $2.93 against $1.52, 4.7 million input tokens against
  2.5 million, 381 s against 282 s. On the document tasks a session cost two to three times as much.
- **It gave a stale requirement with confidence.** A page changed three minutes before the question and one minute
  after the last sync. Both runs answered the old price as "fairly confident". This is the documented freshness
  window, but nothing in the reply says the source may have moved since the sync.
- **Three defects were found, one of them a loss of data:** a second repository that syncs the same site deletes
  the first repository's documents and their history; `evidence` cuts every document paragraph at 240 characters
  without saying so; a sign-in that is granted "read" without "search" reports success and Jira then reads nothing.
- **Retrieval of a document is not reliable.** In the benchmark the agent found the page it needed in every run.
  In the rehearsal of the demonstration, with a shorter prompt, it filtered for "intent", did not get the page,
  and reported that the page "isn't in the index". One of three rehearsal prompts failed this way and one missed
  a decision log entry.

The comparison is "Contexus or nothing". An agent given Atlassian's own MCP server was not run (a new
integration, and it may use Rovo credits). The gain on document tasks is therefore the gain of having the
documents at all, tied to code and versions; it is not shown to be a gain over another way of reaching them.

## 1. Customer experience

Checked from a machine state with no Contexus identity, no cached package and no installed command.

| Step | Result |
|---|---|
| `npx -y contexus@1.0.0-preview.4 init`, JavaScript repository | Worked. 1.9 s, 238 facts from 38 files |
| `dnx Contexus@1.0.0-preview.4 -y -- init`, eShopOnWeb | Worked. 12.9 s, 1,920 facts from 355 files, 43 gaps listed, 8 secrets masked |
| `claude mcp add --scope project contexus -- CMD mcp` | Worked for both. A fresh Claude Code session saw the ten tools and called them |
| Language detection | `npx` in a .NET or mixed repository reads the JavaScript and says the C# was not read and why. `dnx` reads both in one run. `dnx` in a JavaScript-only repository works |
| Clean Linux containers | Node 22 only: worked. Node 20: refused with the version needed. .NET 10 SDK without Node: refused, saying Node is needed. .NET 8 SDK: `dnx` is absent, `dotnet tool install -g Contexus --prerelease` worked |
| Install as a command | `dotnet tool install … --prerelease` and `npm install -g contexus@next` worked (into a private folder, not the account). `init --agent claude-code` wrote `.mcp.json` |
| `sources status` before sign-in | Clear: no one signed in, scopes never synced |
| `sources sign-in` | Worked through the browser. Consent shows "Read" and "Search" only. **The first sign-in was granted read without search; see defect 3.** The second was granted all five scopes |
| `sources sync` | First sync 5 to 6 s for 7 issues and 6 pages. A sync with nothing changed reads nothing |
| Source selection | Project and space; single issue, JQL filter and single page also read exactly what they name |
| Retrieval from a terminal | `retrieve memory about=ESHOP-2` gave the issue, the code it names, the commit that names it and the versions, in 1.7 s |
| Error paths | Broken JSON: clear error, exit 1. Sync with no identity: clear, exit 3. A misspelt key (`project` for `projects`): accepted silently, no scope, exit 0 |

Atlassian sign-in was done by me in the owner's browser session on the test site. It was not checked as a
non-admin user, on Windows, or with Codex (not installed).

## 2. Lifecycle scenarios

The scenario: eShopOnWeb with five added commits and a feature branch; Jira project ESHOP (7 issues) and
Confluence space ESHOP (5 pages, three with 3 to 5 versions), all fictional, seeded in three rounds with a sync
between them.

| Scenario | What was seen | Verdict |
|---|---|---|
| Business requirements and implementation | T1: with Contexus 7 and 8 of 9 key items; the rules, where each is implemented, and that express is required but not on main | Works |
| Starting from a Jira story | T2: both runs read the page the story points to and implemented its rule. In the rehearsal, with only "Implement ESHOP-5", the story was read and the page was not found | Works, not reliably |
| Affected components, dependencies, tests | T3: 8 of 8 in both runs, against 7 of 8 without; the runs without it missed or denied the functional tests | Works; small gain |
| Review against business intent | T4: all three planted faults in both runs, against one confirmed and two "could not check" | Works |
| Update after code changes | `status` names the changed files; a question marks facts from them `[STALE]` and leaves them out; `index` took 9.9 s | Works |
| Update after Jira and Confluence changes | The second sync read 5 new issues, 3 changed pages and 2 earlier versions; a repeat read nothing | Works |
| Historical requirements and implementation | T6: 7 of 7 in both runs. Confluence versions 1 to 4 were held, two of them recovered from Confluence's own history; `at=` gave the version in force at a moment | Works |
| Persistent context across fresh sessions | One sign-in and one document store served all 16 sessions with Contexus and the 3 rehearsal sessions; each clone needed its own 9 to 10 s read of the code | Works |
| Documents older than the freshness window | Left out and named, with the command to run; with `auto: true` the question synced first | Works as documented |
| Two repositories choosing different documents of one site | The second repository's sync removed 10 of the first's 13 documents; see defect 1 | **Fails** |

## 3. Measured value

28 fresh sessions of Claude Code with `sonnet`: 7 tasks, 2 arms, 2 runs. Same task text in both arms, which
does not name Contexus. Graded against the keys by a separate grader that was not told the arm. Figures are
run 1; run 2.

| Task | Needs | Correct, with | Correct, without | Cost with / without | Time with / without | Reading |
|---|---|---|---|---|---|---|
| T1 shipping rules and where they are | documents + code | 7; 8 of 9 | 2; 2 of 9 (4 and 5 more in part) | $0.25 / $0.08 | 29 s / 14 s | helps |
| T2 implement ESHOP-5 | story + page + code | 5; 5 of 5 hidden tests | 4; 4 of 5 | $0.21 / $0.13 | 31 s / 31 s | helps |
| T3 impact of changing a method | code | 8; 8 of 8 | 7; 7 of 8 | $0.15 / $0.16 | 24 s / 27 s | no improvement |
| T4 review a branch against the story | story + page + code | 3; 3 of 3 | 1; 1 of 3 (2 more in part) | $0.21 / $0.10 | 35 s / 19 s | helps |
| T5 current price, asked before the next sync | freshness | old price, "fairly confident" | "cannot know from here" | $0.18 / $0.08 | 19 s / 11 s | worse |
| T6 history of two rules | document history + git | 7; 7 of 7 | 3; 3 of 7 | $0.28 / $0.08 | 24 s / 13 s | helps |
| T7 what happens at checkout | code | 10; 10 of 10 | 10; 9 of 10 | $0.18 / $0.13 | 30 s / 28 s | no improvement |

- **Business requirement understanding.** Every key item that exists only in a document was missed without
  Contexus and stated with it. Without it the agent never invented one: it said each time that it had no access.
- **Missing or incorrect information.** Incorrect statements: with Contexus 7 across 14 runs, without 4. Four of
  the 7 are the two T5 runs (the old price as current; "no code implements express", true of main only). No run
  in either arm stated a guessed business fact as known.
- **Tokens.** With: 97 requests, 4.74 million input tokens, 46,000 output. Without: 63, 2.52 million, 34,700.
  About 37,000 tokens of every request are Claude Code's own fixed part. Contexus replies were 8,500 to 75,800
  characters a session; the agent made 116 calls, 71 of them `evidence`, because a reply lists handles and each
  section's text needs a call of its own.
- **Time.** With: 381 s in all. Without: 282 s. One-off for the arm with Contexus: 9 to 10 s to read each clone,
  5 to 6 s for a first sync, about a minute of a person's time for the sign-in.
- **Evidence accuracy.** Of 104 citations in the answers with Contexus (file and line, document version, commit),
  100 were right, 1 wrong (a test "around line 172" in a file of 42 lines) and 3 could not be checked.
- **Freshness.** In 14 of 16 sessions with Contexus the code and documents were current. In the two T5 sessions
  the store held version 4 of a page that was at version 5.

By the rule set before the runs: Contexus helps on T1, T2, T4 and T6, makes no difference on T3 and T7, and is
worse on T5 (same correctness, more incorrect statements, both runs).

Limits of these numbers: two runs a cell; one model; one repository of 358 files; documents written for the
test, which name code exactly (the only way Contexus ties a document to code); sessions of 10 to 46 seconds,
so time differences are a few seconds. Four sessions of T5 were started with a malformed argument; two ran
exactly as the arm without Contexus and were kept as that, two were discarded and run again.

## 4. Defects

Recorded, not corrected.

1. **A second repository's sync deletes the first's documents (data loss).** The store is one per site and
   account, and a sync removes every document whose scope is not in the `sources.json` it was started from. Repository
   B chose one issue, a filter and one page of the same site: its sync printed "Removed 10 documents whose scope
   is no longer configured". Repository A then showed "0 documents; last synced" three minutes earlier and
   answered "nothing found … none is assumed", with no word that its documents had been removed. A's next sync
   read everything again and emptied B. The earlier observed version of ESHOP-5 was gone for good, since Jira
   keeps no earlier text. Log: `logs/two-repos.log`.
2. **`evidence` cuts document text at 240 characters a paragraph, with no mark.** The store holds the whole
   section (350 characters in the case seen); the reply ended "The amount the buyer ". Eleven of this store's
   current sections are longer than 240. Agents noticed it in 8 of the 14 benchmark sessions with Contexus and said part of a rule was unread;
   it is the only way to get a document's text.
3. **A sign-in granted less than was asked reports success.** The first sign-in was granted
   `read:jira`, `read:confluence` and `offline_access`, without the two search scopes. `sign-in` said "Signed
   in … to read only" and exited 0. The sync then read Confluence and reported Jira as "partial … 
   searchJiraIssuesUsingJql is not offered by the server; not called": nothing about the cause or what to do.
   Signing in again gave all five scopes. Why the first grant was short is not established; Atlassian's consent
   page has a tick box for each of "Read" and "Search".
4. **The advice printed when C# was not read fails as written.** It says `dotnet tool install -g Contexus`;
   without `--prerelease` NuGet answers "contexus is not found".
5. **A misspelt key in `sources.json` is accepted silently** (`"project"` for `"projects"`): no scope, no error.
6. **`contexus help retrieve` leaves `memory` out of its list of tools.**

Where the logs are: `~/Downloads/contexus-m1/p4-product/` (`logs/`, `runs/` with every session's record,
`grading/`, `seed/`, `scenario/eshop-scenario.bundle`, `demo-rehearsal/`).

## 5. What was not validated

- Windows, Codex, a non-admin Atlassian user, restricted content, a site of real size.
- A comparison with an agent that reaches Jira and Confluence another way.
- Documents that describe code in business words only. Two were seeded (a returns policy, a story with no code
  name); nothing ties them to code, by design, and no task depended on them.
- `link` across repositories, and the JavaScript reader beyond install and first read.

## 6. State left behind

- The test site holds a new Jira project `ESHOP` and Confluence space `ESHOP`, both fictional. KAN and BSHOP were
  not touched.
- This machine is signed in to the test site under `~/Library/Application Support/contexus` (read-only scopes),
  so the demonstration can be replayed. `dnx Contexus@1.0.0-preview.4 -y -- sources sign-out` from the scenario
  repository ends it and deletes the store.
- The NuGet and npx caches now hold the published preview.4.
- In this repository: `docs/product-validation-preview-4/` and `eval/p4/`, not committed.
