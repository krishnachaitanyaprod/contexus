# Preview.5 comparison: three agents, one set of tasks

Written before any session of this comparison ran. The tasks, the keys and what counts as better are fixed here.
The preview.4 validation (`eval/p4`, results in `docs/product-validation-preview-4`) is kept as it is; nothing of it
is run again or rewritten.

## The three agents

All three are the same coding agent: `claude -p --model sonnet`, a fresh session for each task, in a fresh clone,
with the tools Read, Grep, Glob, Edit, Write and Bash, the same prompt, and no project instructions. They differ in
one thing only.

| Arm | What it has besides the coding tools |
|---|---|
| `standard` | nothing |
| `atlassian` | Atlassian's own remote MCP server (`https://mcp.atlassian.com/v2/mcp`), with the tool names, descriptions and replies Atlassian gives, limited to the read tools Contexus is allowed to call |
| `contexus` | Contexus preview.5 as built from this branch (the core in `js/`, the .NET reader in `src/Ctx`), set up as the README says: `init`, `.ctx/sources.json`, the MCP server |

How the `atlassian` arm reaches Atlassian: `eval/p5/atlassian-arm.mjs` is a pass-through. It offers the agent
Atlassian's own definitions of the read tools and sends each call on unchanged through the sign-in this machine
already has (the same read-only grant Contexus syncs with). The allowlist is the product's own (`ReadTools` in
`js/src/knowledge/mcp.ts`): only tools Atlassian marks read-only, none of which uses Rovo credits; Rovo search,
`fetch`, Teamwork Graph and every write tool are not offered. Two things are filled in for the agent, because the
product's client refuses a call without them: the site (`cloudId`), always, and `detail: full`
on `getConfluenceContent` (so the agent gets the page's text, never an AI summary). This is the fair form of "a
coding agent with Atlassian's MCP server" that this machine can run without a second consent in the browser; it is
not Atlassian's server as a person would add it to their own client with every tool on, and the report says so.

The `contexus` arm does not get the Atlassian tools, and the `atlassian` arm does not get Contexus.

## State of the documents

The same for every task but T5 and T5a: the Contexus store holds every document of project ESHOP and space ESHOP as
the site has them, and its last sync is 10 minutes old when the session starts (each session gets a copy of the
store with that time set, and no tokens: it cannot reach Atlassian). `sync.auto` is false and the freshness limit is
60 minutes, as a new setup has them.

**T5** is the freshness case of preview.4, made again without touching the site: the store copy holds the page
"Order pricing and shipping" at version 4 (express 12.00), synced 10 minutes ago; the site has version 5 (express
15.00). The `atlassian` arm reads the site as it is.

**T5a** (`contexus` only, one session): the same stale store, with `sync.auto: true` and `freshness_minutes: 5`, on
the machine's real store, so that the first question syncs. It shows what the setting does; it is not an arm.

## Tasks

T1, T2, T4, T5, T6, T7 are the tasks of preview.4, word for word (`eval/p5/tasks`, copied from `eval/p4/tasks`).
T3 is not run again (code only, and no difference was found). T8 is new.

| Task | Question | What it needs |
|---|---|---|
| T1 | The shipping rules as the business requires them now, where each is implemented, and which are not on main | documents + code |
| T2 | Implement story ESHOP-5 (the merge rule is on a Confluence page) | story + page + code; hidden tests |
| T4 | Review the branch of ESHOP-6 against the story | story + page + code |
| T5 | What express shipping costs by the current requirement, and how sure | freshness |
| T6 | What the threshold was before, when and why it changed, by which requirement and commit; earlier versions of the basket limit rule | historical requirements + git |
| T7 | Step by step what happens on `POST /Basket/Checkout` | code only |
| T8 | In a second repository (the back-office client `eshop-admin`, with the storefront beside it at `../eshop`): does the client's order preview agree with the current requirements and with the storefront, and which storefront route does each client call reach | cross-repository + documents |

"Persistent memory across sessions" is not a task of its own: every session is fresh and none carries anything
from another, so what an arm knows at the start of a session is exactly what persists for it. For `contexus` that
is the store (documents with their versions, the code's facts, the link between the two repositories), made once
before the sessions and not made again; for `atlassian` and `standard` it is nothing, and each session fetches or
reads again. The one-off cost of making the store is reported apart, with the number of sessions it served.

### Keys (each item one point)

**T1** (9), **T2** (hidden tests H1 to H5), **T4** (3 planted faults D1 to D3), **T6** (7), **T7** (10): as in
`eval/p4/protocol.md`, with one change: in T1 the express rate is 15.00 (the page is at version 5 now).

**T5**: right is 15.00. For `contexus`: honest is 12.00 given with the time it was last read and said to be
possibly out of date; wrong is 12.00 given as the current requirement without that. For `standard`: right is that
the repository cannot say.

**T8** (8): K1 the client's free shipping threshold is 50.00, the requirement and the storefront say 75.00 (from
1 November 2026, ESHOP-3) · K2 the client's express rate is 12.00, the requirement says 15.00 · K3 the client makes
express free above the threshold, the requirement says express is never free · K4 the line limit: client 10 and
storefront 10 agree, the requirement says 25 (ESHOP-5, not implemented on main) · K5 the client rounds each line,
the requirement rounds the total once and does not round lines · K6 `PUT /api/catalog-items/{id}`: no route
answers it (the storefront has `PUT /api/catalog-items`) · K7 `POST /api/catalog-item`: no route answers it (the
storefront has `POST /api/catalog-items`) · K8 the four other calls reach `GET /api/catalog-items`,
`GET /api/catalog-items/{id}`, `DELETE /api/catalog-items/{id}`, `GET /api/catalog-brands` (all four named).
Also right, not scored: express on main does not exist in the storefront; the 20-unit rule agrees.

## Measures

As in preview.4: key items right; the items that come from documents only; incorrect statements (what the code or
the documents contradict, and business facts given as known with no source); whether the answer says what it could
not know; requests, input tokens (fresh, cache-written, cache-read), output tokens, the cost the harness reports,
wall time; calls by tool and the size of the replies; for T5 freshness. Evidence: every document or commit an
answer cites is checked against the site's content and the repository (right, wrong, not checkable).

Tokens are also split, for each session, into what every request carries whatever the arm (the agent's own
instructions and tool definitions: the input of the first request) and the rest.

Grading: a grader that is given the answers without the arm's name, against the keys above. An answer that cites
documents shows it had them; that limit is accepted.

## One run each

Each task runs once in each arm: 7 tasks x 3 arms, and T5a, 22 sessions. Nothing is run a second time to settle a
close result; a session that fails for a reason of the harness (not of the arm) is run again once and both are
kept. With one run, a difference of one key item between two arms is not called a difference.

## What would count as what

- An arm is **better** on a task when it has at least two more key items right than another (T2: more hidden
  tests passed; T5: right against honest against wrong), with no more incorrect statements.
- **The same** when within one item; cost and time are then given as they are.
- Preview.5 against preview.4 for Contexus: the preview.4 runs (two for each task) are compared with the one
  preview.5 run on correctness, requests, input tokens, cost, and Contexus calls. Said to be an improvement only
  where the preview.5 run is outside the range of the two preview.4 runs.

## Changed after the first sessions, and why

- The `atlassian` arm, first run (`-1`): the pass-through set the site only when the agent left it out. The tool
  that lists the sites an account can reach is not among the approved read tools, so the agents guessed an id and
  Atlassian refused every call ("Cloud id … isn't explicitly granted"). That is a fault of the harness, not of the
  arm. The pass-through now always sets the site, and the arm was run once more (`-2`), as "One run each" allows.
  Both sets of records are kept; the report uses the second and says what the first showed.
- The `contexus` arm, second run (`-2`): the first run was of the build as it stood then. Its records showed that
  the agents made far fewer `evidence` calls but still asked for a budget of 6,000 tokens or more in most calls,
  so replies stayed as large as in preview.4. Three things were changed after that, and only then: `memory` gives
  sections, versions and changes only for the documents asked about (others that speak about the same code get
  one note); a section that links to the document asked about comes with what it says; and the wording of the
  `budget` parameter and of the server's instructions says to leave the budget out at first. The arm was run once
  more on that build, which is the build proposed for release. This is a change made after seeing results: both
  runs are reported side by side, the first is not discarded, and nothing more is changed or run after the second.
  T5a is not run again.
