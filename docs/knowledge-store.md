# The knowledge store: documents beside the code

Since preview.4. This page is the contract between a source's reader (Jira, Confluence) and the core. The code is
in `js/src/knowledge/`; the checks are in `js/test/` (`documents`, `connect`, `readers`, `scopes`, `correlate`,
`correlate-dotnet`, `memory`, `killed`), mapped to what they prove in [preview-4-validation.md](preview-4-validation.md).

## Where it is, and where it never is

- One SQLite file per tenant (an Atlassian Cloud site) and identity (the account that consented):
  `<home>/knowledge/<site>/<account id>/knowledge.db`. `<home>` is `CONTEXUS_HOME`, else
  `~/Library/Application Support/contexus` (macOS), `%LOCALAPPDATA%\contexus` (Windows),
  `$XDG_DATA_HOME/contexus` or `~/.local/share/contexus` (Linux).
- `<home>/knowledge/<site>/identity` names the account signed in for that site. With none, no document is answered.
  Another account has its own store, and one account's store is never read for another.
- It is refused, when read and when written, if it is inside the repository being answered or inside any git working
  tree. A home folder that is itself a git repository therefore needs `CONTEXUS_HOME`.
- Nothing from it is copied anywhere. `.ctx/store.db`, `.ctx/versions.db`, the kept revisions, the pages, `links.json`
  and `boundary.json` hold only code. Retrieval lays the documents over the code for one question (below), so a
  document taken out of this file is out of every reply.
- The repository holds only `.ctx/sources.json`: the site, what of it is chosen, and how to sync. No content and no
  secret. Whether to commit it is the team's choice.

```json
{ "atlassian": { "site": "https://acme.atlassian.net",
    "jira": { "projects": ["ORD"], "issues": ["OPS-12"], "jql": ["project = PAY AND labels = checkout"], "web_links": false },
    "confluence": { "spaces": ["ENG"],
      "pages": ["123456", "https://acme.atlassian.net/wiki/spaces/ENG/pages/234567/Pricing", { "id": "345678", "children": true }] },
    "sync": { "auto": true, "freshness_minutes": 60, "timeout_seconds": 120 } } }
```

### Every file, and where

| Path | What it is |
|---|---|
| `<repository>/.ctx/sources.json` | the choices above. The only file about documents inside a repository |
| `<home>/knowledge/<site>/client.json` | the registration of this machine with Atlassian's MCP server: a public client id, no secret |
| `<home>/knowledge/<site>/identity` | the folder name of the account signed in (`acct-` and a hash; not the account id, not a name) |
| `<home>/knowledge/<site>/signed-out` | when an identity lost its access: the time and the reason. Removed at the next sign-in |
| `<home>/knowledge/<site>/<acct-…>/tokens.json` | the access and refresh tokens, readable by the user only (0600); `tokens.json.lock` while one is renewed |
| `<home>/knowledge/<site>/<acct-…>/knowledge.db` | the store: every document, version, section, reference and sync record |
| `<home>/knowledge/<site>/<acct-…>/sync.lock` | while a sync runs: its process id |

Signing out, or losing the access, deletes the whole `<acct-…>` folder. Nothing else is written anywhere: no cache, no
log, no temporary file holds document text.

### One store for the account, many repositories

The store belongs to the account signed in, not to a repository. Two repositories on one machine that read the same
site share it, and a document both choose is kept once, with one history.

- **A repository owns its choices, not the documents.** Each sync records which scopes its repository chooses
  (`claims`: the repository's folder, the scope, when). Each document records every scope that lists it
  (`doc_scopes`). A question from a repository is answered only from documents its own `sources.json` chooses.
- **A sync removes nothing another repository still chooses.** A scope taken out of one repository's `sources.json`
  stops being answered there at once. Its documents are deleted only when no repository chooses a scope that holds
  them. (In preview.4 a sync deleted every document the syncing repository did not choose, with its history.)
- **A choice ends** when its repository's `sources.json` no longer names the scope, names another site, or is gone
  while the folder is still there. When the folder itself cannot be found (moved, deleted, a drive not mounted), the
  choice is kept for 30 days from that repository's last sync and then dropped. A store written by preview.4 does
  not know which repository chose what: its scopes are kept for 30 days, within which each repository's next sync
  records its own.
- **Deletion and lost access are for everyone.** A document deleted, put in the trash, or no longer readable by the
  account is removed with its history at the next sync of any repository whose scope held it, whoever else chooses
  it. So is everything on sign-out or when Atlassian refuses the account.
- **One sync at a time for the store.** A sync started while another runs, from any repository, leaves and says so.
- `contexus sources status` counts the documents of each scope the repository chooses, and says when another
  repository reads a scope too.

### What can be chosen

| In `sources.json` | Scope | Reads |
|---|---|---|
| `jira.projects: ["ORD"]` | `jira:project:ORD` | every issue of the project |
| `jira.issues: ["OPS-12"]` | `jira:issue:OPS-12` | that issue, asked for by its key. Moved to another project, it is no longer the issue chosen and is removed |
| `jira.jql: ["…"]` | `jira:jql:<the filter>` | what the filter finds: sent as written, in brackets, with only an order added. No `ORDER BY` of its own |
| `confluence.spaces: ["ENG"]` | `confluence:space:ENG` | every current page of the space |
| `confluence.pages: ["123456"]` or a page's full address | `confluence:page:123456` | that page. A short link (`/wiki/x/…`) holds no page id and is refused |
| `confluence.pages: [{ "id": "…", "children": true }]` | `confluence:tree:<id>` | the page and every page under it (10 levels); folders, whiteboards and databases under it are not read |
| `jira.web_links: true` | (no scope) | with each issue, what Jira lists under its "Web links", kept as a section of the issue |

- Nothing wider than what is written is read. An entry that is not one of these is an error naming it; nothing is guessed.
- The same choice twice is one scope. A document two scopes both hold (an issue chosen by key in a project also
  chosen) is kept once, under the first of them, and is not read twice.
- A choice taken out takes its documents with it at the next sync, with their history, except those a choice still
  there also holds: those move to it and keep their history. Until that sync they are already not answered.
- **Not yet checked on a real site:** `children` and `web_links` call two of Atlassian's read tools whose replies
  were never seen on the test site (access to it had ended). They are read in the form Atlassian's own interfaces
  give; a reply in another form fails that listing and removes nothing. Both are off unless asked for.

## What it holds

| Table | Row |
|---|---|
| `documents` | one issue or page: id (`jira:<issue id>`, `confluence:<page id>`; the store is of one site), scope, key, title, URL, state (`visible`, or `trashed` from a time) |
| `versions` | one version: its number and time at the source, how it was had (`observed`: read as the current version; `recovered`: read from the source's own history), `held` (1 when its text was read), the hash of its text |
| `sections` | the text of a held version, split at headings or fields, each with an anchor. A section over 6,000 characters (a page with no headings, a long comment) is cut into parts at paragraph breaks: `<anchor>`, `<anchor>-part-2`, … |
| `k_entities`, `k_edges`, `k_search` | the facts each version states, and its words for search. Every section has an entity of its own (`doc:section`), so a question finds and cites the part of a long page that holds its words, not the page |
| `k_refs` | what each section's text names by its shape alone: issue keys, file paths, routes with their method, names written as code, and addresses of Confluence pages. Nothing is matched here: the store is not about one repository |
| `checkpoints`, `sync_seen`, `sync_pending` | how far a sync got: the place in each scope's list, what it listed, and the documents whose earlier versions were still being read. Ids and version numbers only |
| `relations` | the relations a document may have: `mentions`, `specifies`, `changed_in`, `links_to_code` (beside code), `has_section`, `child_of`, `links_to`, `comments_on` (between documents) |
| `syncs` | each sync of a scope: when, and `complete`, `partial` or `failed` |
| `removed` | a hash of each document forgotten, with when and why |

Rules the writer enforces (`putVersion`): ids start with their source; an entity is `stated`; a tie is `stated` (the
source links it) or `inferred` with a rule; relations come from the list above, none of which the walk follows; a
field that would name a person (email, display name, avatar, …) is refused; a version held once cannot be held again
with other text.

## How it is answered

- `Store` attaches the file read-only and makes temporary views `entities`, `edges` and `search` that add, to the code's
  rows, the rows of each configured document's version in force at the time asked. Queries are unchanged.
- The time: `at=<time>`; else for `rev=<commit>` the commit's date (said as "by date, not by commit"); else each
  document's latest version. A document made after that time is not there; one trashed before it is left out.
- When the version in force then is known but not held, the document is left out and the reply says so. Another
  version is never given in its place.
- Facts show as `stated` ("stated by ORD-1 version 2"); ties as `inferred by <rule>`, "from ORD-1 version 2".
  `impact` and `context` list them in a section of their own, "stated in documents". `documents=false` leaves them out
  of any reply. Every reply with documents names the site, the time taken and when each scope last synced.
- **Ties to code are made when the question is asked** (correlate.ts), against the code of the repository asking, and
  are never stored. Each is exact or is not made:

  | Rule | Ties |
  |---|---|
  | `doc.exact-symbol` | a name written as code (in backticks or a code block, or camelCase, PascalCase of two words, snake_case, dotted, or followed by `(`) that one thing in the code has. Two to five fits are each given as "possible"; more give nothing. A plain word ("cart", "Order") is never a reference |
  | `doc.exact-path` | a file path, or a file name, that one file has |
  | `doc.exact-route` | a route with its method, the same as one the code serves (`{id}`, `:id` alike) |
  | `doc.issue-key` | an issue key that is one of the documents answered: a tie between the two documents |
  | `doc.page-link` | the address of a Confluence page that is one of the documents answered, written in a text or listed by Jira under an issue's web links: a tie between the two documents |
  | `code.issue-key` | a line of a file git tracks that names the key of an issue answered (a comment, a test name): the issue is tied to the file, the file and line being the evidence. Read with `git grep` each time; with `rev=` at that commit, else the working tree |
  | `git.issue-key` | a commit whose message names an issue key of a configured project: the issue is tied to the files that commit changed, the commit being the evidence. Read from git each time (the newest 2,000 such commits); with `rev=` only commits up to it |

  No similarity, no meaning of words, no model. A path or route a document names that the code does not have is listed
  under "unresolved" for that section. `context task=<words>` that finds a document also gives the code it is tied to.
  The projects whose keys are looked for in commits and lines are those configured and those of the issues answered.
- **C#:** the .NET reader names a class `Shop.Orders.OrderService` and a method `Shop.Orders.OrderService.Place`. A
  document that writes `OrderService` or `OrderService.Place` is tied to them: a name fits when the code's name ends
  with it at a dot. Overloads are several things of one name, so each is a possible tie. A constructor is not a second
  thing of its class's name. A tie to a C# file (which has no entity of its own) is held by the first thing in it and
  found from anything in it.
- **An issue key or a whole page title asked for is the document itself**, not a search for its words.
- **What a tie warns of:** several documents about one thing ("2 documents speak about it"), and a document version
  older than the last commit to the code it names ("written 2026-03-01, before the code's last change of …"). What
  each means is said once, in a note of the reply. Contexus never says which is right.
- **Last read is not the same as current.** A reply's first lines say how the documents stand: "compared with the
  source just now" only when every scope's last whole sync is under two minutes old (a sync by hand just before, or
  an automatic one that ran for this question); otherwise "AS LAST READ, not compared with the source since", with each scope's sync time and age,
  and that a document may have changed at the source. JSON carries `knowledge.verified` and, for each scope,
  `checked`. A document inside `freshness_minutes` is given; it is never called current on the strength of an older
  sync. (Preview.4 said "latest version of each" for both.)
- **What is not confirmed is left out, and said to be.** What a document says is not confirmed for the time asked
  when no sync of its scope ever finished, when the last one that finished is older than `freshness_minutes`, or when
  the time asked falls inside the minute Jira timed its version to. By default such statements are not given, are not
  followed into the code, and are counted: the reply names the scope, the reason and the documents, and JSON carries
  `unconfirmed_left_out`. `include_unconfirmed=true` gives them, each marked `NOT CONFIRMED` with the reason.
  The age is counted from the last sync that finished: a later attempt that failed (no network) is named but does not
  make what was read any older. With no identity signed in, documents are not answered at all and the reply says so.
  With automatic sync off and the default of 60 minutes, documents are therefore left out an hour after each sync by
  hand: raise `freshness_minutes`, or turn `auto` on, to suit how often the sources change.
- `evidence` of a document fact gives the section's text as that version holds it (checked against its hash), the
  URL, the version's time, whether it was observed or recovered, and whether a newer version is known. Every line
  is given whole. A section over 8,000 characters comes in parts: the reply says which lines it holds and how to
  ask for the next (`from=`), and `full=true` gives all of it. `ids=` takes several ids in one call. (Preview.4 cut
  every line at 240 characters and a section at 80 lines without saying so.)

## The memory: intent, knowledge, history

`contexus retrieve memory about=<…>` (and the MCP tool `memory`) is one request for what is held about a thing: an
issue by its key or address, a page by its title, id or address, a name or route in the code, a file, a proposed
change (`diff=working`), or a requirement in its own words. `at=` and `rev=` ask about the past. The reply has three
parts, each with its share of the budget:

| Part | What is in it | Decided by |
|---|---|---|
| intent | what is wanted | a Jira issue and its sections; a section or page headed as requirements, acceptance criteria, a user story, goals, objectives, scope or a definition of done |
| knowledge | how it is | the code as read; Confluence pages; a line of code that names an issue |
| history | how it came to be | commits; a version of a document that is no longer its newest; the changes Jira recorded; a commit that names an issue |

- Git, Jira and Confluence are where a fact comes from, never a part: each fact still says its source, its version,
  its address and whether it was stated, resolved or inferred (and by which rule).
- A fact may be in two parts (an issue tied to the commit that did it is intent and history). It is held once: the
  parts are worked out when the reply is made, from where the fact was written and under which heading. Nothing is
  stored for them, and nothing is decided from what a text means. `memory=intent,history` on any request gives only
  those parts; JSON carries `memory` on every item.
- A part with nothing found says so; for intent: "no issue or section of requirements names what was asked; none is
  assumed".
- To what `context` finds, `memory` adds, for the first six documents found: their sections by heading, each with the start of what it says (up to 700 characters, with how many follow;
  `evidence` gives the whole; for the document asked about the text is given first, for the others while the budget
  has room), the documents tied to them, every version known with its time and how it was had, and the
  changes the source recorded.

## Sync

- `contexus sources sign-in [--auto-sync | --no-auto-sync]`: the person approves read-only access in their browser,
  and says once whether documents are synced by themselves before a question (see Automatic, below). Contexus registers itself with
  Atlassian's MCP server as a public client: no secret, PKCE, a redirect to localhost. The tokens are kept in
  `<tenant>/<identity>/tokens.json` (readable by the user only) and renewed under a lock, because refresh tokens rotate.
  A token granting more than reading is refused. Atlassian refusing a renewal (or renewing for another account, or for
  more than reading) signs the identity out at once and deletes its tokens and store; signing in again starts from
  nothing. What counts as refused: `invalid_grant`; or `invalid_request`, `invalid_client` or `unauthorized_client`
  given twice, the renewal being asked again after a pause. No reply, 429, any 5xx, a page that is not an answer, or
  one refusal not repeated is a failed renewal: the sync stops, and nothing is removed. Signing in as another account signs the earlier one out the same way: one no longer answered would never be
  synced, so a loss of its access would never be seen. Sign-in warns when the disk is not encrypted (FileVault,
  BitLocker, LUKS) or when it cannot tell; `status` shows it too.
- `contexus sources sign-out`: takes the access back at Atlassian, and deletes the tokens and every document kept for
  the identity.
- `contexus sources sync`: by hand (engine.ts). **Each run renews the access first** and reads only with the token
  that gives: Atlassian keeps taking an access token after the app's access is removed (seen for a token with eight
  hours left), and answers the renewal with `invalid_request`, so the renewal is what finds a removal. A renewal that
  gets no answer stops the sync and removes nothing. Each run then lists every configured scope in full, saving its place after
  each page. It then reads only what is new or changed, and the earlier versions the source keeps (up to 25 a
  document; any others are recorded as known but not held). Last, it asks again about each document no longer listed:
  - one Atlassian says can't be read, or one in the trash, is removed (`forget`);
  - one readable but outside every scope any repository chooses is removed (see "One store for the account");
  - one with no clear answer is kept, and the sync is marked partial.

  A failed request removes nothing, and a stopped sync carries on from where it stopped: the list from its saved
  place, and the earlier versions of a document it was still reading. A list carried on from a sync that stopped is
  as old as that sync, so once it is finished the scope is listed again before the sync is called complete. One sync
  of a store runs at a time; a second one started meanwhile says so and leaves (a lock left by a killed sync is taken
  over). A question asked while a sync writes waits for it. Everything stored has email
  addresses replaced by `[email]`, and mentions and account ids by `[person]`; a name written as plain words is not
  recognised.
- The readers (jira.ts, confluence.ts), built from the replies recorded on a test site (spike/atlassian-mcp/RESULTS.md):
  - Both call Atlassian's MCP server tools by name (`?tools=all`), only those on the client's read list, and only when
    the server marks them `readOnlyHint`. Confluence text is always asked for in full (`detail: "full"`): Atlassian's
    summary and AI summary are refused by the client.
  - Jira, per project: listed by JQL in pages; each issue's type, status, priority, labels, components, fix versions,
    description, comments, and change log (each change with the value before and after; a change of who an issue is
    assigned to or reported by, or of any field whose values are accounts, says only that it changed). Jira gives no
    version number and its `updated` comes only to the minute: a version is one state read, numbered here in the order
    read and timed by `updated`; an issue is read again when `updated` differs or the last read was in that minute, and
    the same text read again is not a new version. Jira keeps no earlier text of a comment, so no earlier version of an
    issue is put together.
  - **Limit, Jira within one minute:** versions read within one minute all carry that minute's time, so a question
    about a moment inside it is answered from the latest of them, which may be later than the state at that moment.
    Edits made between two syncs are one version (the later one) for Jira; Confluence keeps its own versions, which are
    read back.
  - Confluence, per space or page: current pages, each as markdown split at its headings, and each earlier version
    Confluence keeps, read from Confluence. Comments and attachments are not read. Blog posts, whiteboards, databases
    and live docs are not read in this version.
  - Jira falls back to HTML when a body holds a mention or a panel; it is turned into markdown, mentions into `[person]`.
  - "Cannot be read" is taken only from Atlassian's own answer: 404 or 403, or JQL saying the project does not exist;
    any other error removes nothing. Through the MCP server a deleted issue and a trashed page both answer 404, so
    deletion, trash and lost access are treated alike: removed with all their history.
- Automatic, only with `"auto": true`: before a question through the CLI or MCP, scopes last synced longer ago than
  `freshness_minutes` are synced by `contexus sources sync --auto` in a separate process, stopped after
  `timeout_seconds`. A failed or stopped sync is said in the reply, which is answered from what was synced before.
  - **Who turns it on.** The person, at `contexus sources sign-in`. A `sources.json` that does not state `sync.auto`
    is asked about once, after the sign-in ("Sync these documents by themselves before a question…? Type y for yes or n for no"). Only a typed
    yes turns it on; Enter alone is no answer, and then nothing is turned on or written. A typed answer, yes or no,
    is written into the file; `--auto-sync` and `--no-auto-sync` say it with the command. Where
    nobody can be asked (no terminal) and no flag is given, nothing is turned on and the command says so.
  - **A file that states `auto` is never asked about and never changed**, and a file that does not state it is off
    until the person answers: a repository set up with an earlier version syncs as it did before the upgrade.
  - **Inside `freshness_minutes` Atlassian is not asked.** The reply then gives what was last read and says so; only
    a sync that ran for this question, or one under two minutes old, lets it say "compared with the source just now".
  - **One sync at a time.** Several questions at once start one sync: another that finds it running reads nothing
    (the reply says "another sync of these documents is running" and answers from what was synced before), and one
    that gets its turn after it finds nothing due and reads nothing. A failed try counts as a try: it is repeated
    after `freshness_minutes`, not before every question.
- `contexus sources status [--json]`: what is configured, whether an identity is signed in, where the store is, each
  scope's documents and last sync.

## Taking a document out

`forget(doc, why)`, on confirmed loss of access: deletes every version, section, fact, reference and search row of the document,
and every other document's tie to it, in one transaction; records only a hash of its id; then rewrites the file
(`secure_delete`, `VACUUM`) so the text is not left in free pages. What a file system or a backup kept is beyond the
file: Atlassian requires full-disk encryption for data kept outside its products.
