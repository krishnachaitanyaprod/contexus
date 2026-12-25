# Preview.4 plan: Git, Jira and Confluence in one store

Status: proposal for review, 2026-12-23. Nothing is built. The branch `preview-4` was made from aa42e12 (the head
of preview.3) and holds only this file, uncommitted.

## 1. Summary

The core (TypeScript, `js/src`) gets one new reader, `atlassian`, that reads chosen Jira projects and Confluence
spaces or pages over their REST APIs with a read-only token the user supplies. What it reads goes into a local
document store with every version it has seen. Its facts are merged into `.ctx/store.db` like a third reader's
part, marked **stated** (a document says it), and are tied to code facts by fixed, deterministic rules (issue keys
in commits, exact names and routes in text, links between pages and issues). The existing tools (`resolve`,
`neighbours`, `context`, `impact`, `evidence`, `status`, `compare`) answer over code and documents together. The
.NET tool already hands every command but `harvest` and `fingerprint` to the core (`src/Ctx/Program.cs:9`), so
both packages get the reader with no .NET change beyond the version number. There are no new runtime dependencies:
Node.js `fetch` and `node:sqlite`.

Most of the groundwork is already designed in docs/knowledge-schema.md (limits 1 to 8 and "Stated and resolved").
This plan builds those parts and the Atlassian reader on them.

## 2. Decisions needed before building

| # | Question | Recommendation |
|---|---|---|
| D1 | The preview.4 items already deferred from preview.3 (29 harvesting, 12 retrieval and 9 correlation misses in `sandbox/evaluations/2026-12-22-heldout-misses`): in preview.4 or later? | Out of preview.4. This plan is about 5 weeks on its own, and mixing it with code harvest fixes is the sliding between tracks we agreed to avoid. They become preview.5, or a separate small branch if you want them sooner. |
| D2 | Atlassian Cloud only, or Data Center/Server too? | Cloud first, fully tested. Data Center is the same reader with different endpoints and Bearer tokens (section 4); build it only if you have a Data Center instance to test on, else ship it marked "not validated" or leave it out. |
| D3 | Names and emails of people (assignee, reporter, author, commenter)? | Not stored. Keep the opaque Atlassian account id only, so "same author" still works. This matches what `redact.ts` does in `.ctx`. |
| D4 | When the token loses access to a page or issue, keep its text or remove it? | Remove the text of every version, keep a tombstone (id, key, title hash, the date access was lost). Keeping text the account can no longer see works against the source's permissions. |
| D5 | Jira comments and Confluence comments? | Jira comments in (decisions are often made there). Confluence comments and all attachments out of preview.4. |
| D6 | A real site for validation | A free Atlassian Cloud site (up to 10 users) with a test project and space that you create, and a scoped read-only token that you create. I never create accounts or tokens. |

## 3. What is built where

```
contexus sources ...            CLI only; the only commands that use the network
   │
   ▼
js/src/sources/                 new
   config.ts     .ctx/sources.json (committed, no secrets) + where the token comes from
   http.ts       read-only client: GET (and the two search POSTs) to an allowlist of paths; retries, 429, timeouts
   jira.ts       issues, comments, changelog, links
   confluence.ts spaces, pages, page versions, labels, links
   text.ts       storage format / ADF → plain text with section anchors; redact.ts applied
   docstore.ts   .ctx/sources/atlassian.db: documents, versions, visibility, checkpoints, failures
   part.ts       latest visible versions → a part (.ctx/parts/atlassian.db), schema 4 tables
   correlate.ts  rules that tie documents to code and to each other
   │
   ▼
harvest.ts      the reader registry (limit 1): js, dotnet, atlassian; merge as today
serve/          stated basis, declared relations, evidence by address, sources in status
```

### 3.1 Core changes needed first (from docs/knowledge-schema.md)

1. **Third basis `stated`** (limit 3). Every path that maps `provenance` (`retrieve.ts` lines 215, 254, 645, 889,
   915, 922, 1027; `versions/compare.ts`; `render.ts`) shows `stated` as "stated", and an unknown value as itself,
   never as "inferred". Stated rows are never merged with resolved rows (rule 4).
2. **Reader registry** (limit 1). The two names in `harvest.ts` become a list of readers with what each covers
   and how it is run. `index` keeps a part it did not ask for: the `atlassian` part is rebuilt only by
   `contexus sources sync` or when its document store changed, never dropped by a code read.
3. **Relations declared** (limit 2). A table beside the walk lists of `retrieve.ts`: per relation, whether it is
   walked (calls, writes) or listed beside (specifies, mentions, changed_in). `impact` and `context` list the
   documents tied to what they return; `slice` never walks through a document.
4. **Evidence by address** (limit 4). A document fact's evidence is `{source, url, doc id, version, section
   anchor, fetched_at, body hash}`. `evidence id=` returns the stored lines of that version, with the URL, version
   and fetch time, and says whether a newer version has been seen since.
5. **Time that is not a commit** (limit 5). Document versions are placed by date. `rev=<commit>` on a question
   that reaches documents gives each document as it was at the commit's date, and the reply says "by date, not by
   commit". `at=<date>` does the same without a commit.

These five are useful and testable before any network code exists, using the hand-written part of
`js/test/knowledge.test.js`.

## 4a. Authentication feasibility (2026-12-23, replaces the token design below)

The user's corrections of 2026-12-23: Cloud only; no customer API tokens; no embedded secret; no hosted backend
assumed; options before any authentication code. What Atlassian says, read on 2026-12-23:

- 3LO apps: "Apps that collect API tokens or instruct customers to create individual 3LO apps don't comply with
  our" security requirements; "Build a single, distributable 3LO app for your integration"
  (developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps). The 3LO token exchange and every refresh mark
  `client_secret` "(required)"; only the code grant is supported; PKCE is not mentioned.
- Security requirements FAQ: "we will no longer permit any new apps or new functionality that involve the
  collection of Atlassian user API tokens." Atlassian staff (Nov 2025): enforcement targets Marketplace apps, but
  the restriction "still applies" to a private single-customer app, and to service-account API tokens.
- Data kept outside Atlassian must be on full-disk-encrypted storage; logs exclude personal data and credentials;
  deleted accounts must be processed (polling at least every 7 days).
- Atlassian's Remote MCP server (now under "Atlassian AI Gateway", `https://mcp.atlassian.com/v2/mcp`, generally
  available): OAuth 2.1 by default. Its published metadata, fetched without credentials, lists
  `registration_endpoint` (dynamic client registration), `token_endpoint_auth_methods_supported: none` (a public
  client, no secret), `code_challenge_methods_supported: S256` (PKCE) and `refresh_token`; and separate scopes
  `read:jira:agent-interface`, `search:jira:agent-interface`, `read:confluence:agent-interface`,
  `search:confluence:agent-interface`, `offline_access`. The customer's admin controls which client domains and
  redirects may connect, and which tool groups (read, search, write, delete, manage) are allowed. Its read tools
  include Confluence version history (`listConfluenceContentVersions`, `getConfluenceContentVersion`), the Jira
  changelog (`listJiraIssueChangelogs`), Jira comments, JQL and CQL search, and the content of a space.

### Options

| | Option | Secret in package | Our backend | Compliant | Read-only enforced by | Verdict |
|---|---|---|---|---|---|---|
| A | Atlassian's Remote MCP server as the source: Contexus is an OAuth 2.1 public client (dynamic registration, PKCE, loopback redirect), asks only `read:` and `search:` scopes plus `offline_access` | none | none | the access path Atlassian publishes for local AI and developer tools | Atlassian (scopes asked, tool groups the admin allows) and our client (tool allowlist) | **Recommended**, after the spike below |
| B | A distributable 3LO app owned by the project, calling the REST APIs | needed at exchange and every refresh | needed to hold it | yes, if the secret is held server-side | scopes | **Not feasible** under the constraints: the secret must be either shipped (not secret) or held by a hosted service |
| C | Each customer registers their own 3LO app and gives Contexus its id and secret | none shipped | none | **no**: "instruct customers to create individual 3LO apps" is named as non-compliant | scopes | Excluded |
| D | User or service-account API tokens (scoped or classic) | none shipped | none | **no** for a distributed tool | scopes (scoped token) | Excluded |
| E | Service account with OAuth 2.0 client credentials, made by the customer's admin | none shipped | none | not addressed by Atlassian; staff applied the API-token rule to service accounts | scopes | Not recommended: unclear standing, and every person sees what the service account sees, which breaks isolation by authorized identity |
| F | A Forge app installed in the customer's site, serving a read-only web trigger the CLI calls | none (a per-install key is generated) | Atlassian runs it, but the project must build, deploy, list and maintain a Forge app | yes | the app | Feasible but heavy: a second product to ship and support; web triggers have no user, so per-identity isolation needs impersonation |

### What option A changes and what it costs

- The connectors call MCP tools instead of REST paths. The client is JSON-RPC over HTTP with `fetch`; no new
  dependency. The core already serves MCP; it gains a small client.
- Identity is the person who consented: tokens are per person and per site (resource-restricted), which gives
  tenant and identity isolation directly (site cloud id + account id).
- Refresh tokens rotate (the newest must be saved at every refresh; 90 days of inactivity ends them) and are kept
  in a per-user file outside the repository (owner-only permissions), or the OS keychain through its own command.
  Never in `.ctx`, a package, a log or a reply.
- Risks to settle in a spike, with a test site and your consent in the browser, before any connector code:
  1. dynamic registration and a loopback redirect (`http://127.0.0.1:<port>/callback`) work from a CLI, and what
     the admin must allowlist for it;
  2. the replies carry what evidence needs: stable ids, version numbers, timestamps, the body as stored (not a
     summary), and paging that lists every id in a scope (for deletions);
  3. plain read tools do not use Rovo credits (Atlassian says "enriched" tools do, even with AI off); rate limits;
  4. 404 or 403 against a removed page or issue, to tell "gone" from "not visible";
  5. the tool names and shapes are an Atlassian product surface that can change (v1 tools become v2 on
     2027-03-01): the client pins the tool names it uses and fails loudly on a changed shape.
- Conflict to decide: Atlassian's MCP server is the official way into Jira and Confluence, not another source,
  but it is a product surface beside the REST APIs. If "no additional integrations" excludes it, no compliant,
  secret-free, backend-free option remains for Cloud except F.
- Asking Atlassian developer support to confirm option A for an open-source local CLI is cheap and worth doing
  before release.

## 4. Authentication (first draft, superseded by 4a)

| Deployment | What the user supplies | Read-only how |
|---|---|---|
| Cloud (default) | site URL, account email, an API token **with scopes** (`read:jira-work`, `read:jira-user` for account ids, `read:confluence-content.all`, `read:confluence-space.summary`, page/space read scopes for v2) | Enforced by Atlassian through the scopes, and again by the client (method and path allowlist) |
| Cloud, legacy token | site URL, email, classic API token | Client allowlist only: the token itself can write anything the account can |
| Data Center / Server | base URL, personal access token (Bearer) | Client allowlist only; recommend a dedicated read-only account |

Where the token comes from, first found wins: `CONTEXUS_ATLASSIAN_TOKEN` (and `_EMAIL`); a file named in
`sources.json` that is outside the repository and readable only by its owner (refused otherwise, on Windows
checked by ACL owner); later, optionally, the OS keychain through its own command (`security`, `secret-tool`,
PowerShell `CredentialManager`) since there is no native add-on. A token is never written by Contexus, never in
`.ctx`, never in a package, never in a log or reply (`redact.ts` plus an exact-value mask for the token in use).
`contexus sources check` tests the token with one read call and prints the account id and the scopes or
permissions it reports, nothing else.

### Requirements that conflict with the constraints

1. **OAuth 2.0 (3LO) is not offered.** It needs an app registered in Atlassian's developer console and a client
   secret for the code exchange. A secret shipped in the npm or NuGet package is no secret, and a Contexus-owned
   app would be a hosted dependency. An organization could register its own app and give its own client id and
   secret; that is possible later, not in preview.4.
2. **Classic API tokens and Data Center tokens are not read-only.** They carry every permission of the account.
   Read-only then rests on our client and on the account the user chooses. The docs and `sources check` say so.
3. **Scoped tokens go through `api.atlassian.com/ex/{product}/{cloudId}`,** not the site URL. That is Atlassian's
   own gateway, not an extra service, but a firewall that allows only the site domain will block it.
4. **Organization policy can forbid tokens.** Atlassian Guard admins can block API tokens for managed accounts;
   then the reader cannot work without OAuth (point 1). It says so and stops.
5. **Corporate networks.** Node's `fetch` uses a proxy only with `NODE_USE_ENV_PROXY=1` (Node 24) or not at all
   on Node 22; inspected TLS needs `NODE_EXTRA_CA_CERTS`. Documented, and `sources check` names the cause when a
   connection fails this way.
6. **The local store holds what the token could see.** If a privileged account syncs, `.ctx/sources/` holds
   privileged text. It is ignored by git (`.ctx/.gitignore`), never in a package, and the docs say not to share it.

Details of points 1 and 3 (scope names, gateway URLs, whether 3LO now allows PKCE without a secret) are checked
against Atlassian's current documentation as the first step of phase 2, and this table is corrected if needed.

## 5. Selecting what is read

`.ctx/sources.json`, committed, no secrets:

```json
{
  "atlassian": {
    "site": "https://example.atlassian.net",
    "deployment": "cloud",
    "token": { "env": "CONTEXUS_ATLASSIAN_TOKEN", "email_env": "CONTEXUS_ATLASSIAN_EMAIL" },
    "jira": { "projects": ["ORD", "PAY"], "jql": "issuetype != Sub-task", "comments": true },
    "confluence": {
      "spaces": ["ENG"],
      "pages": [{ "id": "123456", "children": true }],
      "labels_exclude": ["draft"]
    },
    "history": { "backfill_versions": 10 }
  }
}
```

`contexus sources add jira ORD`, `add confluence space ENG`, `add confluence page <id|url> [--children]` and
`remove ...` edit the file. Jira's `jql` only narrows within the chosen projects; it can never widen them (the
reader wraps it as `project in (...) AND (<jql>)`).

## 6. Harvesting with provenance

Each issue or page becomes one document with versions. Each version holds its plain text split at headings (pages)
or fields (issue summary, description, acceptance criteria custom field when named, each comment), with a stable
anchor per section.

Facts written to the part (schema 4 tables, `engine = atlassian`, `provenance = stated` unless said):

| Entity kind | Id | From |
|---|---|---|
| `jira:issue` | `jira:<site hash>:<issue id>` (numeric id, survives a key change when an issue moves project) | key, type, status, summary, labels, components, fix versions, updated |
| `confluence:page` | `confluence:<site hash>:<page id>` | title, space, ancestors, labels, version |
| `doc:section` | the document id + anchor | the section's text |

Edges: `has_section`, `child_of`, `links_to` (issue links, page links, Jira macros in pages, remote links in
issues), all stated. Every entity and edge carries the evidence of section 3.1 point 4. Text goes through
`redact.ts`; replies show it as quoted data with the source named, never as instructions.

## 7. Incremental sync

`contexus sources sync [--full] [--jira|--confluence]`. One run per scope (a project, a space, a page tree), each
with its own checkpoint.

**Changes.** Jira: `/rest/api/3/search/jql` with `project = X AND updated >= <checkpoint − 2 minutes> ORDER BY
updated ASC, id ASC`, paged by `nextPageToken`. The overlap covers JQL's minute precision and clock skew; rows are
upserted by (id, version), so seeing one twice changes nothing. Confluence Cloud: v2 `/spaces/{id}/pages` sorted by
modified date, or CQL `lastmodified >= ...` for page trees; Data Center uses CQL. A document whose version number
(Confluence) or `updated` plus changelog (Jira) is new gets a new version row.

**Deletions and permissions.** Neither API reports deletions to a search. Each sync also lists every id in scope
(ids only, cheap) and compares with the store. An id that disappeared is fetched once:
- Confluence `trashed` → removed, as if deleted (decision of 2026-12-23); purged or 404 → `gone`;
- Jira 404 means "deleted, or you may not see it", and the API does not say which → state `not visible`, with the
  date. The reply says exactly that and does not claim deletion;
- 403 or a page restriction → `not visible`.
On `gone` or `not visible` the text is removed (D4). A document that becomes visible again is read again.
A sync with another account than the last one (different account id) forces a full reconcile.

**Failed requests.** 429 and 503 wait for `Retry-After` (or exponential backoff from 2 s, at most 5 tries, at most
60 s per wait); 5xx and network errors retry the same way; 401 stops the whole run (token); 400 on a JQL stops
that scope. A document that still fails is recorded in `failures` and retried first next run. The run's outcome
is `complete`, `partial` (with what failed) or `failed`, in the text and in `--json`, with exit codes as today.

**Checkpoints.** A scope's high-water mark moves only past documents whose rows are written, in the same
transaction. A run that is killed resumes from the last committed mark; paging cursors are not trusted across runs.
One sync at a time per store (the existing lock in `locks.ts`).

## 8. Historical versions

- From the first sync on, every version seen is kept (text compressed, stored once per body hash).
- Confluence keeps its own versions: `backfill_versions` (default 10, `all` allowed) are read on the first sync of
  a page through `/pages/{id}/versions`.
- Jira: the changelog gives earlier values of summary, description, status and other fields; the description's
  earlier text is rebuilt from it where the changelog holds it, and marked "from the changelog" where it does.
- `sources prune` follows the existing `revisions keep` limits; text of a document that lost visibility is
  removed regardless (D4).
- `compare` over documents: what changed between two dates (or two commits' dates) in status, sections and links.

## 9. Correlation, deterministic

Each tie is a separate fact with its own basis and rule; the document's statement never takes the tie's basis.

| Rule | What it matches | Basis |
|---|---|---|
| `git.issue-key` | an issue key of a configured project in a commit message or branch name (`git log` the core already reads in `history.ts`) → issue `changed_in` commit → the code facts of the files that commit changed | inferred, with the commit as evidence |
| `code.issue-key`, `code.page-url` | a key or a Confluence URL of the configured site in a code comment or string | inferred, with file:line |
| `doc.exact-route` | `GET /api/orders/{id}` written in a document, matched to a served route by the existing route matching (partial matches stay marked partial, as in 5cda7f6) | inferred |
| `doc.exact-symbol` | a qualified name (`OrderService.Place`), a file path, a table, a setting key or a message name found in the store | inferred; an unqualified name that fits several things gives candidates, not a tie |
| `doc.code-block` | the same matches inside code blocks, which are weighed as more exact | inferred |
| `atlassian.link` | an issue that links a page, a page that embeds an issue | stated |

No similarity search, no embeddings, no model. Where a statement is exact enough to check (a route, a role, a
table), the derived fact of knowledge-schema rule 2 lists what the code facts say beside it, without saying which
is right. Stated facts tied to code that changed after the statement was last edited are reported with both dates.

## 10. Retrieval through the existing CLI and MCP

No new MCP tool is needed; the existing ones gain document facts:

- `resolve ORD-142` or a page title → the document; `neighbours` → its ties.
- `context` and `impact` list the documents tied to what they return, in a section of their own, stated facts
  apart; `basis=resolved` leaves them out.
- `evidence` returns a document section's stored text, version, URL and fetch time.
- `status` adds, per scope: last sync, outcome, documents, failures waiting, and how old the newest data is.
- `compare` gains document changes when the dates are covered.

The MCP server never syncs: no network from an agent's request. It answers from what is stored and says how old
it is. Sync is a person's command (`contexus sources sync`), or a scheduled one they set up themselves.

## 11. Distribution

- Both packages at `1.0.0-preview.4`. The reader is in the core, so the npm package has it and the NuGet package
  carries it under `core/`. No new dependency in either.
- `install-check.sh` also fails when a package holds `sources.json`, `.ctx/sources/`, a test fixture that looks
  like a token, or a recorded response with a real site name.
- `init` writes `.ctx/.gitignore` lines for `sources/` and `parts/atlassian.db`.

## 12. Implementation sequence and effort

Estimates are working days of focused work, with my uncertainty. Each phase is reported before the next starts,
as with packages A, B and C.

| Phase | Work | Days |
|---|---|---|
| 0 | Decisions D1–D6 recorded; this plan corrected | 0.5 |
| 1 | Core groundwork: stated basis through every path, reader registry, declared relations, evidence by address, time by date; tests on hand-written parts | 4–5 |
| 2 | Check Atlassian's current auth docs; config, token sources, read-only client with allowlist, retries; a local fake Atlassian server in the tests (Node `http`, recorded response shapes, faults injected: 429, 5xx, cut connection, 401, 404) | 3–4 |
| 3 | Jira: issues, comments, changelog, links; doc store, versions, checkpoints, reconcile, visibility | 4–5 |
| 4 | Confluence: spaces, page trees, versions, backfill, storage/ADF to text; the same sync rules | 4–5 |
| 5 | Correlation rules; tests that each rule ties exactly and refuses near misses | 3–4 |
| 6 | Retrieval: `context`, `impact`, `evidence`, `status`, `compare` with documents; CLI `sources` commands; replies keep stated apart | 3 |
| 7 | Validation on the real Cloud site (D6) and on a sandbox repository whose commits name its issues; scenarios in sandbox/SCENARIOS.md; docs; install-check; one consolidated CI run after you approve it | 3 |
| | Total | 25–30 (about 5–6 weeks) |

Phase 1 alone is useful (the stated basis fixes a known gap of today's design), and the plan can stop after any
phase with what is built still coherent.

## 13. Acceptance criteria

Each is a test in the suite, a sandbox check, or a check on the real site, named in the phase report.

1. preview.3 unchanged: `milestone-1` has no commit from this work; preview.3's tests pass unchanged on `preview-4`
   with no `sources.json` present, and a store without the atlassian part answers byte-for-byte as before.
2. No credential in any package, store, log, `--json` output or reply: install-check, plus a test that greps every
   output of a full fake sync for the token.
3. Read-only: the client refuses any method or path off the allowlist (test), and a full sync against the fake
   server makes no other call (request log).
4. Selection: only configured projects, spaces and page trees are requested; a JQL in config cannot widen scope.
5. Provenance: every document fact has source, URL, document id, version, anchor, fetch time and body hash; every
   reply shows document facts as "stated", never as resolved or inferred.
6. Incremental: a second sync with no change makes only the listing calls and writes nothing; one edited issue
   adds one version; one deleted page becomes `gone`; one restricted page becomes `not visible` and its text is
   removed; a renamed or moved issue keeps its id.
7. Failures: with 429, 5xx and cut connections injected, the sync ends `partial` or `complete`, never loses or
   duplicates a version, and the next run retries the failures first. Killed mid-run at a random point (20 runs),
   the next run reaches the same store as an uninterrupted one.
8. History: a page's earlier version is returned with `at=<date>`; `rev=<commit>` gives documents as of that
   commit's date and says so.
9. Correlation: on the test repository every issue key in commits ties to the right files; names that fit several
   things give candidates; no tie comes from a partial word. Measured precision and recall reported on the real
   site, by hand-checked sample.
10. Retrieval: `impact` of a function tied to an issue lists the issue in its own section; `basis=resolved` drops
    it; `slice` never walks through a document; the MCP server makes no network call (test with network blocked).
11. Packages: install-check passes for both, alone and together; `contexus-dotnet sources status` works through
    the core; the clean-machine check runs `sources` against the fake server.

## 14. Limitations

- Only text: no attachments, images, diagrams, whiteboards, databases or Confluence comments; tables in pages are
  flattened to text rows.
- Jira cannot tell a deleted issue from one the account may no longer see; both are "not visible".
- Read-only is guaranteed by Atlassian only with scoped Cloud tokens; otherwise by our client and the account.
- History before the first sync is what Atlassian keeps (Confluence versions, Jira changelog), as far as backfill
  is asked to go; Jira's changelog may not hold full earlier descriptions.
- Documents are placed in time by date, not by commit; a document edited on the same day as a commit may fall on
  either side, and the reply says it is by date.
- Correlation finds what is written exactly (keys, names, routes, paths). Business language that names no code
  ("the checkout discount rule") is not tied to code; that is left to the agent reading both, by design.
- Freshness is as of the last sync; there are no webhooks, by your constraint.
- Atlassian rate limits make the first sync of a large space slow (thousands of pages with backfill can take
  tens of minutes); later syncs are small.
- The local store holds what the syncing account could see; it is the user's to protect.
- Data Center is untested unless an instance is available (D2).

## 15. Corrections of 2026-12-23 and Phase 1 results

The user approved the direction with corrections: preview.3 frozen and the code-harvest misses moved to preview.5;
Cloud only; authentication options before authentication code (section 4a); manual sync plus automatic sync on a
request only when turned on, with a freshness interval; no imported or derived content in git, isolation by tenant
and identity; on confirmed loss of access, removal from every retrieval path and from history; only versions observed
or recoverable from Atlassian, never reconstructed; Jira comments in, Confluence comments and attachments out, personal
information kept to a minimum. Sections 4, 7 (the MCP never syncs) and 2 (D2–D5) above are superseded where they differ.

Phase 1 (core extensibility), built on branch `preview-4`, not pushed:

| Built | Where |
|---|---|
| Knowledge store per tenant and identity, outside every repository; contract | `js/src/knowledge/home.ts`, `db.ts`; docs/knowledge-store.md |
| Documents laid over the code per question, no copy into `.ctx` | `js/src/knowledge/overlay.ts`, `serve/store.ts` |
| Basis `stated`; any other value shown as itself | `serve/retrieve.ts` (`basisOf`), `render.ts`, `versions/compare.ts` |
| Relations declared; documents beside code, never walked; `stated in documents` in `impact` and `context` | `knowledge/db.ts` (`Relations`), `retrieve.ts` (`documentsAbout`) |
| Evidence by address: the version's section, URL, time, observed or recovered, newer version known | `retrieve.ts` (`evidence`), `render.ts` |
| Time that is not a commit: `at=`, `rev=` by commit date, versions not held left out | `overlay.ts`, `tools.ts` |
| Automatic sync hook (off unless configured), `contexus sources status|sync` | `knowledge/sync.ts`, `knowledge/cli.ts` |
| Removal on loss of access, text not left in the file | `db.ts` (`forget`) |

Checks: `js/test/documents.test.js`, 15 tests, and the whole JavaScript suite (189 tests,
all passing on macOS). The .NET tool runs `sources` through the core with no .NET change. Not run: the .NET suite (no
.NET file changed), CI (not pushed), any network call (no connector).

Found and fixed during Phase 1: the check that refuses a knowledge folder inside a repository passed a store file that
already existed (it ran git on the file, not its folder) and missed `/var` against `/private/var` on macOS.

Not done in Phase 1, by design: any Atlassian call, authentication, connectors, correlation rules, document `compare`.

## 16. State on 2026-12-24

Built since Phase 1, on `preview-4`, not pushed: sign-in and renewal (phase 2), the Jira and Confluence readers over
Atlassian's MCP server (phases 3 and 4), correlation (phase 5) and retrieval over code and documents together (phase 6).
Where this plan and what was built differ, docs/knowledge-store.md is right:

- Ties to code are made when a question is asked and are not stored (section 9 had them written to a part).
- `code.issue-key`, `code.page-url` and `atlassian.link` of section 9 are not built.
- Jira's earlier descriptions are not rebuilt from the change log (section 8): only what was read is a version.
- Every sync renews the access first, after what the removal of the app's access showed on the test site.

What is checked, what is not, and what is not supported: docs/preview-4-validation.md. Questions for review before a
public release: docs/preview-4-compliance.md.

