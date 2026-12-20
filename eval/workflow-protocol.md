# Workflow benchmark: what is measured and what counts, written before the runs

Written 2026-12-19, after the Milestone 2 results (`pilot-2026-12-19-m2.md`) and before any run of this
benchmark. Earlier results stay as they were recorded. Nothing below changes them; sections 1 and 2 explain two
things about them.

## 1. What the 43,000 tokens in the earlier agent tables were

The number in every earlier agent table is the size of the session's **last request** (its input plus its
output), as the harness reports it for a finished agent. It is not what the session cost. A session sends its
whole context again on every request, so cost depends on how many requests there were, and the last-request
figure hides that.

Measured from the records of the 20 Milestone 2 sessions and two empty sessions (one trivial command, then
"OK"), with `node eval/m3/tokens.mjs`:

| Part | Tokens | Depends on |
|---|--:|---|
| Start of every session: system text, tool definitions, the list of skills and deferred tools, memory and repository status | about 30,700 | the machine's Claude Code set-up, not the task |
| Added by the harness on the second request (connector instructions, agent list) | about 5,700 | the same |
| **Fixed, in every request after the first** | **about 36,400** | |
| Task text | 200 to 500 | the task; the text for the Contexus arm was about 180 tokens longer |
| Tool replies and the model's own output, by the last request | 5,500 to 12,500 | the task and the arm |

So of "43,000", about 36,400 is fixed and was sent again with each request; 7,000 on average is the task.
The same sessions, counted over all requests:

| Task | Arm | Requests | Input over all requests | of it the task | Output | Tool replies (characters) |
|---|---|--:|--:|--:|--:|---|
| H1 | git only | 5; 4 | 196,000; 163,000 | 19,900; 23,100 | 2,059; 1,650 | git 11,700; 22,400 |
| | with Contexus | 5; 4 | 209,000; 158,000 | 32,200; 17,600 | 1,976; 1,766 | run 1 git 19,300 and search 1,700, no Contexus; run 2 Contexus 9,600, git 3,200 |
| H2 | git only | 6; 5 | 232,000; 196,000 | 20,000; 20,000 | 2,833; 2,707 | git 8,600; 10,600 |
| | with Contexus | 3; 3 | 116,000; 115,000 | 12,300; 11,100 | 2,348; 2,162 | Contexus 8,500 each; git 4,000; 1,300 |
| H3 | git only | 3; 3 | 111,000; 111,000 | 7,600; 7,900 | 1,156; 1,098 | git 13,100; 13,700 |
| | with Contexus | 3; 3 | 125,000; 123,000 | 21,200; 19,400 | 1,337; 1,430 | Contexus 18,000 each; git 5,000; 1,300 |
| S, first session | grep only | 5; 5 | 194,000; 192,000 | 17,800; 16,200 | 2,627; 2,556 | git 3,600 each; search 6,500; 6,300 |
| | with Contexus | 5; 6 | 200,000; 242,000 | 24,000; 29,600 | 2,008; 2,425 | Contexus 20,400; 21,800; search 4,200; 0 |
| S, after the checkout | grep only | 6; 4 | 231,000; 149,000 | 18,000; 9,400 | 2,868; 2,322 | git 2,700 each; search 6,000; 3,500; read 0; 900 |
| | with Contexus | 7; 6 | 275,000; 246,000 | 25,600; 32,900 | 2,337; 2,144 | Contexus 19,100; 18,800; search 3,300; 3,700 |

What this shows about those runs, without changing their verdict:

- No source file was opened with the read tool in 19 of the 20 sessions. The work was `git show`, `grep` and
  Contexus replies. These were lookup tasks; there was no implementation and nothing was executed.
- A Contexus reply was 8,500 to 21,800 characters per session against 8,600 to 22,400 of git output: the
  replies are not smaller than what they replace on these tasks.
- Between 85% and 93% of the input in every session was the fixed part sent again. The number of requests
  decided the cost more than anything the arms did differently. H2 with Contexus took 3 requests instead of
  5 or 6; the last-request figure did not show that.
- By the cost defined in section 3, applied to the same records: H1 79,400 and 78,900 against 84,800 and
  74,200; H2 85,700 and 81,900 against 73,700 and 71,200 (13% lower); H3 66,200 and 66,200 against 74,700 and
  72,900 (11% higher); S first session 81,300 and 80,400 against 85,200 and 90,200; S after the checkout 85,700
  and 73,500 against 93,500 and 89,500. Nowhere 20% lower. The recorded reading (gate holds, no win) stands.
- In one H1 run of the Contexus arm the agent never called Contexus. A run is only evidence about Contexus when
  it was used; that is now recorded per run (section 3).
- Which requests were served from the provider's cache differed with the order the runs were started in, so
  billed cost was not comparable between runs. The cost in section 3 is computed from sizes for that reason.

The fixed part comes from this machine's set-up (connectors, skills, tool lists). It is the same in both arms.
It is reported apart from now on.

## 2. The real-commit totals

The table in `pilot-2026-12-19-m2.md` section 4 is right as recorded. Its rows add up to:

- In-scope key items found: 23 + 7 + 0 + 36 + 8 + 20 = **94 of 100** (24 + 7 + 0 + 38 + 8 + 23).
- Lines checked and true: 30 + 11 + 1 + 38 + 86 + 48 = **214 of 226**. False: 1 + 2 + 0 + 2 + 0 + 7 = **12**.

The closing report of Milestone 2 said "212 of 226" and "twelve of the 14 false lines". Both were addition
errors in that report; the right figures are 214 and 12, and all 12 false lines were traced to the faults named
there (3 in docmost, 9 in jellyfin). The write-up itself says nine and three.

Three things the totals do not say, each already in the per-commit scoring but lost in a single line:

- "226" is lines **checked**, not lines listed. For jellyfin 9b8fcf3e 40 lines were checked out of about 220
  listed (26 routes and 14 others); the other 180 were looked over but not checked one by one. Fully checked
  lines are 186, of which 176 true.
- The keys held 130 items. 100 were in scope (something the tool claims to record), 29 out of scope (constants,
  conditions inside a body, parameter names, imports), and in 1 the key was wrong and the tool right.
- 3 of the 7 "found" items of docmost c3aacf4 were found in part. Counted strictly as their parts, three
  in-scope sub-facts were missed there.

The scores are from before the fixes they led to, and were not taken again.

## 3. Measures for the workflow benchmark

Every number below comes from the session record (`eval/m3/tokens.mjs`) or from the isolated test run, not from
the agent's own report.

**Outcome, per run**

| Measure | How |
|---|---|
| Resolved | In the isolated environment: the project builds or type-checks, the tests the real change added or changed pass, and the tests that passed before still pass. The agent never sees those tests. Yes or no. |
| Tests | Counts behind "resolved": hidden tests passed of total; earlier tests broken. |
| Key places | The files and members the real change touched, written down before the runs from the real diff. How many the agent changed, and how many it changed that the real change did not. |
| Plan | Before editing, the agent writes `PLAN.md`: the places it will change and what else is affected. Scored against the key places: named of total, and named but not in the key. |
| Own validation | How often the agent ran the provided check, and whether its last check passed. |
| Wrong claims | Statements in the final report that the code or the tests show to be false. Counted by a grader who does not know the arm. |
| Other repositories | For the cross-repository task: consumers in the key that the agent changed (when present) or named (when not), and whether every repository still builds. |

**Cost, per run**

| Measure | Definition |
|---|---|
| Requests | Requests to the model. |
| Input, all requests | Sum of every request's input (fresh and cached alike). |
| Fixed | 30,700 for the first request and 36,400 for each later one, as measured by the empty sessions of the day. |
| Task input | Input, all requests, less fixed. |
| Output | Sum of output tokens. |
| **Cost** | Each token written once at 1.25, read again by each later request at 0.1, output at 5, in units of one input token. Computed from request sizes, so it does not depend on what was cached. The ratios are the provider's usual ones for input, cache write, cache read and output; they are an assumption, stated here. |
| Cost, task only | The same with the fixed part taken out of every request. |
| Replies by kind | Count and size of tool replies: Contexus, git, search, source reads, checks, other. |
| Time | Wall time of the session; isolated check time inside it, apart. |
| Reading | Time to read each revision the Contexus arm was given, apart from the sessions, with the number of sessions it served. |
| Contexus used | Calls made; facts from them that the final change relies on; of those, wrong or stale. A run in the Contexus arm with no call is reported and marked. |

**Cost** is the figure the rule below uses. Task-only cost is shown beside it, because the fixed part is 45,000
units plus 3,600 per request on this machine and would be smaller on a plainer set-up.

## 4. What counts

The order is unchanged from `README.md` section 5: correctness first, cost second, a 20% threshold. What is new
is that "tokens" now means **Cost** as defined above, that spread is defined, and that a loss is defined.

Per task, 3 runs per arm:

1. **Gate.** The Contexus arm resolves at least as many runs as the other arm, and has no more wrong claims in
   total.
2. **Better outcome.** The Contexus arm resolves at least 2 more of its 3 runs.
3. **Lower cost.** The gate holds, the median Cost is at least 20% lower, and the ranges do not overlap (the
   most expensive Contexus run is cheaper than the cheapest run without).
4. **Loss.** The gate fails; or the median Cost is at least 20% higher with ranges that do not overlap.
5. Anything else is **no difference shown**.

Over all tasks:

- "Helps" is claimed only if no task is a loss, and either at least 3 more runs are resolved in total with
  Contexus, or at least half of the tasks show lower cost.
- "Does not help on tasks of this kind" is the reading if every task is "no difference shown" or a loss.
- Plan and key-place scores, time and request counts are reported for every task but decide nothing by
  themselves.
- Reading time is reported with each result. A cost result is stated together with how many sessions the
  reading served.

With 3 runs per arm on one model this can show a large effect or its absence. It cannot measure a small one, and
that will be said with the result.

## 5. Tasks

A task is a **real change from a project's history**. The agent starts at the commit before it, gets a task text
written from the change's title and description (what is wanted, not how it was done), and must plan, implement
and validate. The commit's own tests are held back and decide "resolved".

Three kinds, so that each kind of context is exercised by a task that needs it:

| Kind | Task | Context the Contexus arm has |
|---|---|---|
| Current | A feature or fix that touches several files. | The store of the starting commit. |
| Historical | A fix for something an earlier change in the history broke or left incomplete; the task text gives the symptom and that it worked before. | The same, and the kept revisions of the 8 commits before the start, as sessions on those commits would have left them. Both arms have the full git history. |
| Other repositories | A change to something one service offers and others consume, in a system held as separate repositories. Run twice: with only the changed repository on the machine, and with all of them. | The store, and the recorded connections to the other repositories. |

**How tasks are chosen** (fixed here, before looking at how either arm does):

- From histories already on the machine. Commits used to find or fix a fault in Milestone 2 are excluded
  (docmost 79a75aa, c3aacf4, fd72e10; jellyfin 9b8fcf3e, 4b64e3af, eaa16a53).
- Newest first, no merges, 2 to 14 code files changed, at least one test file added or changed.
- Kept only if, in the isolated environment, the tests pass at the commit and at least one of the commit's tests
  fails at the commit before it with the new test files put in. The first commits that pass this are taken.
- Historical tasks: as above, and at least one line the fix removes or changes was last written by a commit no
  more than 60 commits earlier.
- The cross-repository task has no history to draw on (the system was split into repositories for the earlier
  pilots). Its change is written by the evaluator with the key and the acceptance tests written first. It is
  marked as made up wherever it is reported.
- Target: 2 current (one .NET, one TypeScript), 2 historical, 1 cross-repository in two settings. If a kind
  yields fewer that pass the test condition, it is run with fewer and that is said.

The chosen commits, keys and task texts are added to this file before the first run.

## 6. Procedure

- Agent: the same model (Sonnet) and the same general agent for both arms, a fresh session per run, 3 runs per
  arm, arms started alternately.
- Task text is identical in both arms except for one paragraph that says the Contexus commands exist. Neither
  arm is told to use or not use anything else.
- The agent works in its own copy. It must not build or run the project. To validate it calls one provided
  command, which runs the project's existing tests on its copy inside the isolated environment (a separate
  virtual machine that mounts only the benchmark folder; no network during build and test) and returns the
  result. Every command of every session is checked afterwards; a session that ran project code on the host is
  discarded and reported.
- Hidden tests are run by the evaluator after the session, in the same isolated environment.
- Grading of key places, plans and claims is done from the diff and the report by a grader that is not told
  the arm.
- No change is made to a harvester, to retrieval or to replies during the benchmark. A fault found is written
  down and left for afterwards.
- Results go to a new file. If a run has to be repeated (harness failure, not a bad result), both are reported.

## 7. The tasks chosen (added 2026-12-20, before the first run)

Chosen by the rule in section 5, in order, with the test condition checked in the isolated environment.
Task texts: `eval/m3/tasks/`. Key places are the files of the real change.

| Task | Kind | Project and change | Start | Held-back tests | At the commit | Code before, tests of the commit |
|---|---|---|---|---|---|---|
| A | Current, .NET | clean-architecture 5cee598 "Add Delete Reminder", 11 code files | 5cee598~1 | the commit's `tests/` folder | 85 of 85 | does not compile |
| B | Current, TypeScript | docmost a15b57f "fix: recent changes editor", 7 client files | a15b57f~1 | `recent-changes.test.tsx` | 2 of 2 | 0 of 2 |
| C1 | Historical | docmost ea9e4b4 "keep anchor in view while images above it load"; replaces lines written 3 commits earlier | ea9e4b4~1 | `use-editor-scroll.test.tsx` | 11 of 11 | 10 of 11 |
| C2 | Historical | docmost 41c48b5 "base property defaults"; replaces lines written 26 commits earlier | 41c48b5~1 | `property-menu.test.tsx` | 8 of 8 | 6 of 8 |
| D1 | Other repositories, only Ordering on the machine | eShop split into 10 repositories; made up: the six order-status events drop `BuyerName` and rename `BuyerIdentityGuid` to `BuyerId` | as fetched | a contract test written first (`OrderStatusEventContractTests`), and Ordering's 42 unit tests | — | 42 of 43 |
| D2 | The same, all 10 repositories on the machine | | | the same, and the consumers build | — | |

Key for D, written before the runs: in Ordering, the 6 event records and the 6 handlers that create them. In
webapp, its 6 copies of the events and the 6 handlers that read `BuyerIdentityGuid` to notify the buyer; left
alone they still compile and silently stop notifying. In webhooks, its copy of the shipped event, which carries
`BuyerName`. Catalog's copies carry neither field and need no change.

What the choice turned out to be, said before the results: the rule took the newest qualifying commits, and in
docmost those are client-side changes. Contexus records routes, calls, tables, messages and checks; three of the
five tasks are changes to React components and a hook. The two historical tasks are fixes in the file an
earlier change wrote, where the history is one `git log` away. The tasks were not swapped for ones that suit
the tool.

Departures from section 6, forced by the projects:

- docmost: the whole client suite takes 322 s in isolation and 3 of its 3,844 tests fail as fetched; the type
  check is not clean without building a package first. So the check the agent calls runs the client tests in
  the folders it changed (or the paths it names), and "tests that passed before still pass" is judged on the
  whole suite once per final change, against those 3.
- .NET: the package vulnerability audit needs the network and is switched off inside the isolated environment.
  webhooks is checked by building its own project; its tests need containers.
- Contexus arm of C1 and C2: the 8 earlier commits are kept by asking for four comparisons before the session,
  107 s in all.
