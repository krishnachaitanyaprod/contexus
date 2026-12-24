# Spike results: option A (Atlassian Rovo MCP server, public OAuth client)

Status: **in progress.** Rounds are in [SEED.md](SEED.md); the tool is [spike.mjs](spike.mjs). Content read during the spike is kept only in a temporary folder outside every repository and is deleted at the end.

| # | Check | How it is decided | Result |
|---|---|---|---|
| 1 | Register with no secret | Dynamic registration with `token_endpoint_auth_method: none`, localhost redirect | **Pass** (2026-12-23). The server also issued a secret anyway; it is not used. Profile `ai.dcr3p`. |
| 2 | Browser sign-in as a non-admin user | Round 1 sign-in as Robin Tester; consent page lists only read and search | pending |
| 3 | Admin requirements | Round 0 notes. Does localhost need adding on the Domains tab? | pending |
| 4 | Read-only | Granted `scope` in the token reply; write tools absent from or refused by `tools/list`. No write call is ever made | pending |
| 5 | Renewal | Token lifetime; refresh works; refresh token rotates; old token reused within and after the window; renewal after the user revokes consent fails cleanly (round 3, step 6) | pending |
| 6 | Complete content | Every check word comes back. The long texts are checked paragraph by paragraph (`seed/make-long-texts.mjs check`). Format (ADF, storage, Markdown) is recorded. No `MUST-NOT-APPEAR` word in any page or issue body | pending |
| 7 | Not AI summaries | The returned text matches the typed text word for word; no tool used is marked Enriched | pending |
| 8 | Versions and history | Pricing rules v1–v3 each readable with their own check word; SHOP-1 change log; comment edits | pending |
| 9 | Pagination | Searches and lists with small page sizes reach every item exactly once | pending |
| 10 | Change detection | After round 2, a query for "changed since" finds each change and nothing else, including a renamed page and a moved issue (new key, same id) | pending |
| 11 | Deleted vs lost access | Round 3: does a deleted, trashed, purged, restricted or revoked item look different? If not, all are treated as inaccessible and removed | pending |
| 12 | Credits | Meter before round 1 and the day after round 3; every tool used is checked against the Enriched list | pending |
| 13 | Rate limits | Headers and 429s recorded in `log.jsonl` | pending |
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
