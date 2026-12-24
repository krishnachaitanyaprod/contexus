# Spike results: option A (Atlassian Rovo MCP server, public OAuth client)

Status: **in progress.** Rounds are in [SEED.md](SEED.md); the tool is [spike.mjs](spike.mjs). Content read during the spike is kept only in a temporary folder outside every repository and is deleted at the end.

| # | Check | How it is decided | Result |
|---|---|---|---|
| 1 | Register with no secret | Dynamic registration with `token_endpoint_auth_method: none`, localhost redirect | **Pass** (2026-12-23). The server also issued a secret anyway; it is not used. Profile `ai.dcr3p`. |
| 2 | Browser sign-in | `contexus sources sign-in` on the Free plan, as the site admin (Robin Tester waits for Standard) | **Pass as admin** (2026-12-24): consent in the browser, back on localhost, exit 0. Granted exactly the five read/search scopes. Tokens 0600, client 0600, no secret kept. Non-admin sign-in still to check on Standard |
| 3 | Admin requirements | Does localhost need adding on the Domains tab? | **None needed on Free** (2026-12-24): a fresh dynamic registration and sign-in worked with the site's default Rovo MCP settings |
| 4 | Read-only | Granted scopes; write tools | **Pass, with a note.** Only read/search scopes were granted. The default tool list still offers `executeWrite` and `executeDestructive`; Contexus's client refuses them before any request. `?tools=all` lists 64 tools, all `readOnlyHint: true`. `getAccessibleAtlassianResources` is refused for want of `read:me`; the site hostname works as `cloudId` |
| 5 | Renewal | Lifetime, refresh, rotation, revoked consent | **Refresh passes** (2026-12-24): forced renewal gave a new access token and a **rotated** refresh token, with the same scope and about 1 hour's life. Reuse of the old refresh token is still to test. **Renewal after the app's access was removed: Pass after a fix** (2026-12-24), see "Authorization removed" below |
| 6 | Complete content | Every check word; long texts paragraph by paragraph; no `MUST-NOT-APPEAR` | **Pass** (2026-12-24): KAN-6 has 90/90 paragraphs unaltered plus the end marker (Markdown, `\[` escaped). Cart service design has 300/300 plus the end marker. Its table and code block are kept in Markdown, and so is the info panel's text (panel marked `lossyConversion`); HTML keeps the panel. `xml` format is refused ("Slides read … not enabled"). No comment or attachment word in any page reply |
| 7 | Not AI summaries | Word for word; no Enriched tool | **Pass**: the text matches as typed. `getConfluenceContent` has `detail: ai_summary` and `summary`; Contexus must always send `detail: full` |
| 8 | Versions and history | Pricing rules v1–v3; change log; comment edits | **Pass** for pages: three versions with their notes; v1 read back with PRICING-V1-ALDER. KAN-4's change log has 4 entries with from/to text, oldest first. A comment edit shows only `updated` on the comment; Jira keeps no earlier comment text |
| 9 | Pagination | Small pages reach every item once | **Pass**: JQL with maxResults 3 used `nextPageToken` over KAN-1..3, 4..6, 7 with `isLast`. Confluence pages with limit 2: the cursor sits in `_links.next`, 2+2+1 pages, then no next link |
| 10 | Change detection | After round 2, a sync reads each change and nothing else, including a renamed page; edits within one minute; no duplicates | **Pass on Free** (2026-12-24), see "Round 2" below. The move to another project (new key, same id) waits for Standard |
| 11 | Deleted vs lost access | Round 3: does a deleted, trashed, purged, restricted or revoked item look different? If not, all are treated as inaccessible and removed | **Deleted, trashed and purged: Pass on Free** (2026-12-24), see "Round 3" below. Through the MCP server they look alike: a deleted issue and a trashed page both answer 404, so each is removed as inaccessible. Removing the connected app: **Pass after a fix**, see "Authorization removed" below. A restricted page or issue waits for Standard |
| 12 | Credits | Meter before round 1 and the day after round 3; every tool used is checked against the Enriched list | **0 of 50 used** after sign-in and the reply-format probes, before the first sync (Atlassian Administration usage page, read by the site admin on 2026-12-24). Every tool called is on the client's read list and marked `readOnlyHint` by the server; none is Enriched. **Still 0 of 50 after every synchronization test** (rounds 1 to 3 and the syncs around the removal of access), read again by the site admin on 2026-12-24 |
| 13 | Rate limits | Headers and 429s | **Headers seen**: `x-ratelimit-limit: 250`, `-remaining`, and `-reset` (an epoch about a minute ahead). No 429 in 30 calls |
| 14 | Local retention permitted | Not stated in Atlassian's docs. Written answer requested ([RETENTION-QUESTION.md](RETENTION-QUESTION.md)) | **open**. Not a prerequisite for development (decision of 2026-12-23); to be settled before public release ([docs/preview-4-compliance.md](../../docs/preview-4-compliance.md)) |

Round 1 signs in with the product's own `contexus sources sign-in`, so the spike also tests the built sign-in. `spike.mjs` is used only to list tools and record raw replies, and it refuses any tool that isn't a read tool or that uses credits.

## From Atlassian's documentation (2026-12-23)

- The plain Jira and Confluence read and search tools are not marked Enriched. Enriched tools (Teamwork Graph, `search`, `searchCode`, Confluence infographic and app tools) cost about 1–10 credits a call, even when AI is off. Admins can block them all with "Allow tools that use Rovo credits".
- In v2, a few primary tools are exposed directly and the rest are reached through `discover` and `executeRead`. `?tools=all` lists them all.
- No rule on clients caching content. The Marketplace-oriented pages ask for:
  - full-disk encryption at rest;
  - tokens stored securely;
  - no personal data in logs;
  - retention schedules and erasure when consent is revoked;
  - personal data reported every 7 days.

  They don't say whether a customer-run client is covered.
- Rate limits aren't published.

## Test site (Free plan, 2026-12-23)

Seeded by Claude from the admin's browser session with Jira's own REST API. That is separate from Contexus, which only reads. KAN is team-managed and already held KAN-1 to KAN-3, Atlassian's starter tasks, which Contexus will read too. KAN has no Bug type, so SHOP-2 is a Task.

| Seed | Key | Notes |
|---|---|---|
| SHOP-1 | KAN-4 | Story; 4 saved changes (summary, priority High, description, In Progress) |
| SHOP-2 | KAN-5 | 3 comments; comment 2 holds a mention node of the admin; comment 3 edited |
| SHOP-3 | KAN-6 | 92 description paragraphs (intro, J-0001..0090, end marker), 12,811 characters of long text, matching the file |
| SHOP-4 | KAN-7 | |

Confluence Free was added by the admin. Space BSHOP (id 229398) was seeded with Confluence's own REST API from the admin's browser:

| Page | Id | Version | Notes |
|---|---|---|---|
| Brightleaf Shop Home | 229509 | 1 | made with the space |
| Pricing rules | 98514 | 3 | v1, v2 "threshold raised", v3 "wholesale section"; inline comment on "Rounding" |
| Cart service design | 98544 | 1 | info panel, table, TypeScript code block, 300 paragraphs + end marker (42,654 characters, matching the file) |
| Cart API: remove item | 98567 | 1 | child of 98544; footer comment; attachment att98589 |
| Holiday promo 2026 | 65771 | 1 | |

The space also has Atlassian's onboarding space SD, which isn't configured. Uploading the attachment needed `X-Atlassian-Token: nocheck`; `no-check` got 403.

## Reply formats seen (2026-12-24), for the readers

- **Jira issue** (`getJiraIssue`, `responseContentFormat: markdown`): `data.{id,key,fields}`. The description is Markdown, or HTML when it holds mentions or panels (`appliedContentFormat` says which). `fields.updated` is to the **minute** only (`2026-12-23T21:41-0600`), even when asked for by name. There's no version number.
- **Jira comments** (`listJiraIssueComments`): `data.comments[{id, author.displayName, body, created, updated?}]`, paged with startAt and `isLast`. Markdown falls back to HTML when a mention is present. A mention is `<span data-type="mention" data-user-id="712020:…">@Name</span>`.
- **Jira change log**: `data.values[{id, created (ms), author{accountId, displayName}, items[{field, fromString, toString}]}]`, oldest first. The description's earlier text is in wiki markup (`{{code}}`).
- **Personal data in replies**: `displayName` and `accountId` for reporter, author and assignee. The readers must drop them.
- **Confluence list** (`listConfluenceContent`): `data.results[{id, title, status, spaceId, snapshotToken: "v:N"}]`, with the cursor in `_links.next`.
- **Confluence page** (`getConfluenceContent`, `detail: full`): `data.{id, title, status, spaceId, body{format, value, lossyConversion?, lostFeatures?}, metadata.version{number, createdAt, author, message}}`.
- **Confluence versions**: `data.results[{number, message, createdAt, authorId}]`, newest first. `getConfluenceContentVersion` returns `body.value` for one version.

## First syncs with the built readers (2026-12-24)

`contexus sources sync` from a scratch repository whose `.ctx/sources.json` names project KAN and space BSHOP, with the store in a scratch `CONTEXUS_HOME`.

| Run | Jira KAN | Confluence BSHOP | Time |
|---|---|---|---|
| 1, empty store | complete: 7 listed, 7 read | complete: 5 listed, 5 read, 2 earlier versions read | 7 s |
| 2, nothing changed | complete: 7 listed, 0 read | complete: 5 listed, 0 read | about 2 s |

What the store holds after run 1:

- **Every check word**, once each, as typed: SHOP1-BIRCH, SHOP2-HAZEL, the three SHOP2 comment words and the edited comment's " (confirmed with finance)", SHOP3-ROWAN, SHOP4-ASPEN, PRICING-V1-ALDER, PRICING-V2-BIRCH and PRICING-V3-CEDAR (each in its own version), CARTDESIGN-FIR, CARTAPI-ELM and PROMO-YEW. SHOP1-ALDER is there only as the earlier description in KAN-4's change log, which is where Jira keeps it.
- **Long texts**, checked by `seed/make-long-texts.mjs check` on the stored text: KAN-6 90/90 and Cart service design 300/300, none missing or altered, end marker present. Markdown escapes are taken out outside code.
- **No `MUST-NOT-APPEAR`**: no Confluence comment or attachment text.
- **No person**: the mention in SHOP-2's second comment is `[person]`; no display name, account id, `accountId` or `displayName` is in the file. The site's own address appears in each document's link.
- Pricing rules holds versions 1 and 2 as recovered and 3 as observed. Each Jira issue holds one observed version, with its change log as sections.

## Round 2 on Free (2026-12-24)

Made through the site's own REST APIs in the admin's browser session, separately from Contexus, at 04:11 UTC: Pricing rules version 4 (PRICING-V4-DOGWOOD, note "v4"); on KAN-5 (SHOP-2) a fourth comment (SHOP2-C4-TERN) and " on 22 December" added to comment 1; KAN-4 (SHOP-1) moved to Done; new issue KAN-8 (SHOP-6, SHOP6-WILLOW); new page *Cafe invoicing* (CAFE-MAPLE); *Cart API: remove item* renamed *Cart API: remove a line*. Step 7, the move to VEND, waits for Standard. Two edits were added to test changes within one minute: *Cafe invoicing* version 2 (CAFE-MAPLE-V2) published a second after version 1, and labels `same-minute-a` and `same-minute-b` added to KAN-4 at 04:13:01 and 04:13:14, with a sync between them.

Each sync was the product's own (`syncScopes` with the built readers), with the tools it called counted.

| Sync | When (UTC) | Read | Result |
|---|---|---|---|
| 3 | 04:12:03, after the round-2 edits | KAN-4, KAN-5, KAN-8; Pricing rules, Cafe invoicing (and its version 1), Cart API | new versions: KAN-4 v2, KAN-5 v2, KAN-8 v1; Pricing rules v4, Cafe v1 recovered and v2 observed, Cart API v2. Nothing else read |
| 4 | 04:13:08, after label a | KAN-4 | KAN-4 v3 (label a) |
| 5 | 04:13:20, after label b, same minute | KAN-4 | KAN-4 v4 (label b). Jira showed the same updated minute as v3; read again because sync 4 read in that minute |
| 6 | 04:14:02 | KAN-4, text unchanged | no new version |
| 7 | 04:14:04 | nothing (lists only) | no change |

The store after sync 7:

- **Only what changed was read.** The others were listed and not read: KAN-1..3, 6, 7, the home page, *Cart service design* and the promo page each still hold the single version from the first sync.
- **History kept.** Pricing rules v1–v4, each with its own check word (v4 does not hold PRICING-V3-CEDAR). KAN-5 v1 has three comments and no "on 22 December"; v2 has four, with comment 1 marked edited at 04:11. Cart API holds v1 titled "remove item" and v2 "remove a line": the same document, renamed. Cafe invoicing v1 holds CAFE-MAPLE without the v2 text.
- **Within one minute.** Confluence: two versions a second apart are both held, since each has its own number. Jira: the two label edits made in one minute are v3 and v4, both timed 04:13 by Jira's minute.
- **No duplicates.** 14 documents for 14 issues and pages; no section held twice; no version with the same text as the one before it; nothing removed.
- **Unchanged:** KAN-6 90/90 and Cart service design 300/300; no `MUST-NOT-APPEAR`; no display name or account id in the file.
- **Tools:** only the nine on the client's read list, each also marked `readOnlyHint` by the server; none is Enriched. Every request answered 200 (202 for the session notice). The credit meter is to be read again after round 3.

## Round 3 on Free (2026-12-24)

Made the same way as round 2, on the fictional test data only, each step checked before it was taken (the issue's id and summary, the page's id, title and status). After each step the product's sync ran, then a check of the store file and of retrieval (`contexus retrieve` over a code store indexed in the scratch repository).

| Step (UTC) | At Atlassian | Sync | Removed from the store |
|---|---|---|---|
| 04:16:49 delete KAN-7 (SHOP-4) | 204; then 404 | 7 listed; KAN-7 asked for again, 404 | KAN-7, "it cannot be read (not-readable)" |
| 04:17:16 trash *Holiday promo 2026* | 204; status trashed | 5 listed; the page asked for again, **404** (the MCP server does not show a trashed page as trashed) | the promo page, the same reason |
| 04:17:41 purge it | 204; then 404 even with status=trashed | 5 listed; nothing read | nothing more: already gone |

After each step, for each removed document:

- **The store:** no row in documents, versions, sections, entities, edges or search; only a hash of its id is kept, with the date and the reason. The check words (SHOP4-ASPEN, TEA-WINTER-01, PROMO-YEW, "gift tins") are not in the file's bytes, and no journal or WAL file is left.
- **Retrieval:** `resolve` by key and by title finds nothing, now and as of 04:00, before the removal. `evidence` for each id it answered before the removal gives nothing. The `.ctx` pages and code store never held document text.
- **Unrelated knowledge unchanged:** the other 12 documents have the same versions, text and entities as before round 3, checked by a hash of each. `resolve` still answers Pricing rules v4, KAN-6, Cafe invoicing v2 and KAN-8.

Only read tools were called: `searchJiraIssuesUsingJql`, `getJiraIssue`, `listConfluenceSpaces`, `listConfluenceContent` and `getConfluenceContent`, plus the tool list.

## Limit: Jira versions within one minute

Jira dates an issue's change only to the minute, and gives no version number. Contexus still keeps every different state it reads (round 2: the label edits at 04:13:01 and 04:13:14 are KAN-4 v3 and v4). But both versions carry the time 04:13:00, so a question about a moment within that minute cannot tell them apart and is answered from the later one. Asked as of 04:13:05, KAN-4 is answered at v4, although at that moment only the first label had been added. Asked as of 04:12:59 it is answered at v2, which is right. Confluence versions carry their own number and a time to the millisecond, so pages are not affected. Contexus also keeps nothing between two reads: two edits made between syncs are one version, the later one. That holds for Jira and Confluence alike, except that Confluence keeps its own versions, which are read back.

## Authorization removed (2026-12-24)

The site admin removed Contexus under their Atlassian account's connected apps, then the product's sync ran.

| When (UTC) | What ran | What Atlassian answered | What Contexus did |
|---|---|---|---|
| 04:22:51 | `sources sync`, as built then | the access token was taken, or renewed once; 7 and 5 documents listed | synced as usual, exit 0 |
| 04:23:05 and 04:24:44 | a forced renewal | **400 `invalid_request`** ("Incorrect request parameters"), not `invalid_grant` | nothing: `invalid_request` was not on the list of refusals |
| 04:23:31 | `sources sync` again | the access token it held **still read** Jira and Confluence; it was good until 12:22, eight hours | synced as usual, exit 0 |
| 04:29:50 | `sources sync`, after the fix | renewal refused, `invalid_request` | signed out, tokens and store deleted, exit 3 |

Two findings, both fixed in the product:

1. **Atlassian answers a renewal after removal with `invalid_request`.** A renewal refused with 400 or 401 and any of `invalid_grant`, `invalid_request`, `unauthorized_client` or `invalid_client` is now lost access. A renewal that gets no answer (network) is not.
2. **An access token outlives the removal.** The one Contexus held kept reading for as long as it was tried, and it had eight hours left. So every sync now renews first and reads only with the token that renewal gives. A removal is found at the next sync, not when the token runs out.

After the sync of 04:29:50: the identity's folder is gone (tokens and store); `sources status` says who was signed out, when and why; `resolve` for KAN-4, KAN-8, Pricing rules and Cafe invoicing answers nothing from documents and says "no identity is signed in … documents are not answered"; none of the 29 check words of SEED.md is in any file under the knowledge home or the repository's `.ctx`.

**Limit:** between two syncs nothing asks Atlassian, so after a removal the store keeps answering until the next sync. A reply marks documents NOT CONFIRMED once their last sync is older than `freshness_minutes` (60 unless set). The unanswered question for release is in docs/preview-4-compliance.md.

Not tested on the real site: correlation of the synced documents with code. It was built after the access was removed, and signing in again needs the admin's consent in the browser.

