# Spike results: option A (Atlassian Rovo MCP server, public OAuth client)

Status: **in progress.** Rounds are in [SEED.md](SEED.md); the tool is [spike.mjs](spike.mjs). Content read during the spike is kept only in a temporary folder outside every repository and is deleted at the end.

| # | Check | How it is decided | Result |
|---|---|---|---|
| 1 | Register with no secret | Dynamic registration with `token_endpoint_auth_method: none`, localhost redirect | **Pass** (2026-12-23). The server also issued a secret anyway; it is not used. Profile `ai.dcr3p`. |
| 2 | Browser sign-in | `contexus sources sign-in` on the Free plan, as the site admin (Robin Tester waits for Standard) | **Pass as admin** (2026-12-24): consent in the browser, back on localhost, exit 0. Granted exactly the five read/search scopes. Tokens 0600, client 0600, no secret kept. Non-admin sign-in still to check on Standard |
| 3 | Admin requirements | Does localhost need adding on the Domains tab? | **None needed on Free** (2026-12-24): a fresh dynamic registration and sign-in worked with the site's default Rovo MCP settings |
| 4 | Read-only | Granted scopes; write tools | **Pass, with a note.** Only read/search scopes were granted. The default tool list still offers `executeWrite` and `executeDestructive`; Contexus's client refuses them before any request. `?tools=all` lists 64 tools, all `readOnlyHint: true`. `getAccessibleAtlassianResources` is refused for want of `read:me`; the site hostname works as `cloudId` |
| 5 | Renewal | Lifetime, refresh, rotation, revoked consent | **Refresh passes** (2026-12-24): forced renewal gave a new access token and a **rotated** refresh token, with the same scope and about 1 hour's life. Reuse of the old refresh token and renewal after revoked consent are still to test |
| 6 | Complete content | Every check word; long texts paragraph by paragraph; no `MUST-NOT-APPEAR` | **Pass** (2026-12-24): KAN-6 has 90/90 paragraphs unaltered plus the end marker (Markdown, `\[` escaped). Cart service design has 300/300 plus the end marker. Its table and code block are kept in Markdown, and so is the info panel's text (panel marked `lossyConversion`); HTML keeps the panel. `xml` format is refused ("Slides read … not enabled"). No comment or attachment word in any page reply |
| 7 | Not AI summaries | Word for word; no Enriched tool | **Pass**: the text matches as typed. `getConfluenceContent` has `detail: ai_summary` and `summary`; Contexus must always send `detail: full` |
| 8 | Versions and history | Pricing rules v1–v3; change log; comment edits | **Pass** for pages: three versions with their notes; v1 read back with PRICING-V1-ALDER. KAN-4's change log has 4 entries with from/to text, oldest first. A comment edit shows only `updated` on the comment; Jira keeps no earlier comment text |
| 9 | Pagination | Small pages reach every item once | **Pass**: JQL with maxResults 3 used `nextPageToken` over KAN-1..3, 4..6, 7 with `isLast`. Confluence pages with limit 2: the cursor sits in `_links.next`, 2+2+1 pages, then no next link |
| 10 | Change detection | After round 2, a query for "changed since" finds each change and nothing else, including a renamed page and a moved issue (new key, same id) | pending |
| 11 | Deleted vs lost access | Round 3: does a deleted, trashed, purged, restricted or revoked item look different? If not, all are treated as inaccessible and removed | pending |
| 12 | Credits | Meter before round 1 and the day after round 3; every tool used is checked against the Enriched list | pending |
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
