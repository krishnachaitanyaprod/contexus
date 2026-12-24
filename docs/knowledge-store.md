# The knowledge store: documents beside the code

Since preview.4 (Phase 1). This page is the contract between a source's reader (Jira, Confluence)
and the core. The code in `js/src/knowledge/`; the checks in `js/test/documents.test.js`.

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
- The repository holds only `.ctx/sources.json`: the site, the Jira projects, the Confluence spaces and pages, and
  how to sync. No content and no secret. Whether to commit it is the team's choice.

```json
{ "atlassian": { "site": "https://acme.atlassian.net",
    "jira": { "projects": ["ORD"] }, "confluence": { "spaces": ["ENG"], "pages": [{ "id": "123456", "children": true }] },
    "sync": { "auto": false, "freshness_minutes": 60, "timeout_seconds": 120 } } }
```

## What it holds

| Table | Row |
|---|---|
| `documents` | one issue or page: id (`jira:<site>:<issue id>`, `confluence:<site>:<page id>`), scope, key, title, URL, state (`visible`, or `trashed` from a time) |
| `versions` | one version: its number and time at the source, how it was had (`observed`: read as the current version; `recovered`: read from the source's own history), `held` (1 when its text was read), the hash of its text |
| `sections` | the text of a held version, split at headings or fields, each with an anchor. A section over 6,000 characters (a page with no headings, a long comment) is cut into parts at paragraph breaks: `<anchor>`, `<anchor>-part-2`, … |
| `k_entities`, `k_edges`, `k_search` | the facts each version states, and its words for search. Every section has an entity of its own (`doc:section`), so a question finds and cites the part of a long page that holds its words, not the page |
| `k_refs` | what each section's text names by its shape alone: issue keys, file paths, routes with their method, and names written as code. Nothing is matched here: the store is not about one repository |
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
  | `git.issue-key` | a commit whose message names an issue key of a configured project: the issue is tied to the files that commit changed, the commit being the evidence. Read from git each time (the newest 2,000 such commits); with `rev=` only commits up to it |

  No similarity, no meaning of words, no model. A path or route a document names that the code does not have is listed
  under "unresolved" for that section. `context task=<words>` that finds a document also gives the code it is tied to.
- **What a tie warns of:** several documents about one thing ("2 documents speak about X; what they say is not
  compared with each other or with the code"), and a document version older than the last commit to the code it names
  ("may describe an earlier state"). Contexus never says which is right.
- **Not confirmed is said, never hidden.** A document's facts are marked `NOT CONFIRMED`, with the reason, when its
  scope was never synced, when its last sync was partial or failed, or older than `freshness_minutes`; and when the
  time asked falls inside the minute Jira timed its version to. The reply's notes say the same per scope. With no
  identity signed in, documents are not answered at all and the reply says so.
- `evidence` of a document fact gives the section's text as that version holds it (checked against its hash), the
  URL, the version's time, whether it was observed or recovered, and whether a newer version is known.

## Sync

- `contexus sources sign-in`: the person approves read-only access in their browser. Contexus registers itself with
  Atlassian's MCP server as a public client: no secret, PKCE, a redirect to localhost. The tokens are kept in
  `<tenant>/<identity>/tokens.json` (readable by the user only) and renewed under a lock, because refresh tokens rotate.
  A token granting more than reading is refused. Atlassian refusing a renewal (or renewing for another account, or for
  more than reading) signs the identity out at once and deletes its tokens and store; signing in again starts from
  nothing. Signing in as another account signs the earlier one out the same way: one no longer answered would never be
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
  - one readable but outside every configured scope is removed;
  - one with no clear answer is kept, and the sync is marked partial.

  A failed request removes nothing, and a stopped sync carries on from where it stopped. Everything stored has email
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
- `contexus sources status [--json]`: what is configured, whether an identity is signed in, where the store is, each
  scope's documents and last sync.

## Taking a document out

`forget(doc, why)`, on confirmed loss of access: deletes every version, section, fact, reference and search row of the document,
and every other document's tie to it, in one transaction; records only a hash of its id; then rewrites the file
(`secure_delete`, `VACUUM`) so the text is not left in free pages. What a file system or a backup kept is beyond the
file: Atlassian requires full-disk encryption for data kept outside its products.
