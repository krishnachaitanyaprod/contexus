# Preview.4: compliance questions to settle before public release

Development goes ahead without Atlassian's written answer (decision of 2026-12-23). Each question below must be settled, or knowingly accepted, before preview.4 is published to npm or NuGet. "Built" says what the code does today, so a reviewer can tell what would change.

**Reviewed on 2026-12-24** against Atlassian's published terms and MCP documentation: [preview-4-compliance-review.md](preview-4-compliance-review.md). No text read requires Atlassian's written approval, a listing or a certification, and no release-blocking deficiency was found. The outcome is marked under each question as **Review:**. Six points stay unresolved by the texts (review, section 4). On 2026-12-24 the owner accepted the first three as documented uncertainties for the preview, not as confirmed compliance; all six are to be reviewed before public distribution. Atlassian has not reviewed or approved Contexus.

The question sent to Atlassian is in [spike/atlassian-mcp/RETENTION-QUESTION.md](../spike/atlassian-mcp/RETENTION-QUESTION.md). The sources are listed in [preview-4-plan.md §4a](preview-4-plan.md).

## Held by design (no question open)

| Commitment | How it is held | Test |
|---|---|---|
| Explicit user authorization | No access without the person approving it in their own browser (OAuth 2.1, PKCE). Nothing is read before `contexus sources sign-in`. | `connect.test.js` sign-in |
| Read-only | Only the `read:` and `search:` scopes for Jira and Confluence are asked for. A token granting more is refused and not kept. The MCP client can call only the read tools on its list, so a write, delete or credit-using tool is refused before any request is sent. | MCP client test, "more than reading" test |
| No secret shipped, no backend | Public client by dynamic registration. A secret the server sends anyway is discarded. | sign-in test; live registration in the spike |
| Local storage outside Git | A store per site and identity in the user's data folder. It is refused inside any git working tree. Nothing is written to `.ctx`. | `documents.test.js`, sign-in test |
| Identity isolation | The identity is a hash of the account id in the token, never a name or email. Each identity has its own store and tokens. Signing in as someone else stops the earlier store being answered. | isolation tests |
| Revocation | Atlassian refusing a renewal signs the identity out at once, and nothing more is answered for it. A document Atlassian says can't be read (not found or not allowed) is removed with all its history, and the file is rewritten. A scope that can't be read has all its documents removed. A failed request removes nothing. | `connect.test.js` sync tests |
| No AI summaries as facts | Only plain read tools are allowed; none of them is marked Enriched. The spike checks the text word for word (RESULTS.md, checks 6 and 7). | spike |

## Questions, decided and open

Questions 3, 5, 7 and 8 were decided on 2026-12-23; what is left of them is marked open. The rest are open.

1. **Is keeping a local copy permitted, and for how long?** Atlassian's documentation says nothing either way for a client run by the customer. The Marketplace pages ask for a retention schedule and erasure when consent is withdrawn.
   - **Built:** documents are kept until they go out of scope, can no longer be read, or the user signs out.
   - **Open:** whether a maximum age or a re-check interval is needed.
   - **Review:** no text read asks for either. Erasing when consent is revoked is a "should", and it is done at the next sync. That a kept copy is an accepted use of the MCP server is unresolved: the texts are silent.
2. **Do the Developer Terms (section 9) and the app security requirements apply to Contexus?** They are written for Marketplace apps, but "End User Data" is defined broadly.
   - If they apply, preview.4 needs an end-user privacy notice that says where data is stored (section 9.5).
   - It also needs a way to report security incidents within 48 hours (section 9.7).
   - **Review:** whether the Terms bind a project that never registered is unresolved by their text, so their duties were checked as if they do (review, section 3a). The privacy notice lacked who answers for the copy and where it is stored; both are now in [privacy.md](privacy.md). Section 9.7 is the developer telling Atlassian, and is a standing duty in the release checklist. The security requirements are written for Marketplace cloud apps (Connect, Forge, Trello).
3. **Encryption at rest.** The security requirements ask for full-disk encryption wherever data is stored outside Atlassian.
   - **Decided (2026-12-23): warn, don't encrypt.** The store stays a plain SQLite file. Sign-in warns when the disk is not encrypted and says when it can't tell; `status` shows it. Checked with `fdesetup isactive` (macOS), the volume's BitLocker property, readable without admin rights (Windows), and dm-crypt under the folder's device (Linux).
   - **Open:** whether a warning is enough for Atlassian, or the store itself must be encrypted (a key in the OS keychain, probably a native module).
   - **Review:** the rule is a "must" for Marketplace cloud apps and speaks of the vendor's server; a file on the user's own disk is not spoken of. Not a blocker. Whether the rule reaches this tool is unresolved.
4. **Where tokens are kept.**
   - **Built:** a file readable only by the user (mode 0600) under the data folder. On Windows the mode isn't enforced; the folder's profile permissions apply.
   - **Option:** the OS keychain, via `security`, `cmdkey` or `secret-tool`, or a native module.
   - **Review:** "not in easily accessible places" (source, URLs, logs) is met. "Stored encrypted" is asked of 3LO apps made in the developer console, which Contexus is not; it is not met to the letter. Not a blocker; the keychain stays the better place, later.
5. **Personal data inside text.**
   - **Built:** name, email and avatar fields are refused, and email addresses in text become `[email]`. The identity is a hash.
   - **Decided (2026-12-23): mentions become `[person]`.** Every stored text has Jira wiki mentions, Confluence user links and Atlassian account ids replaced, and the readers will replace the mention nodes they parse.
   - **Left:** a name written as plain words ("ask Dana") is not recognised; recognising it would need a name model. Whether the reply's mention format is caught is spike check 6.
   - **Open:** whether Contexus must use the personal data reporting API. Atlassian describes it for 3LO apps with an owning account, which a dynamically registered client doesn't have.
   - **Review:** the API is for apps that store personal data, and exists for Connect and console-made 3LO apps only. Atlassian recommends storing none. Identifiers are not kept, so nothing can be reported by account id; but the text of documents is kept as written and can hold personal information. Whether that makes Contexus an app "storing personal data" is unresolved (review, section 4, point 4). No blocker found.
9. **How soon must a removal of access take effect?** Seen on the test site on 2026-12-24: after the app is removed, the access token already issued keeps reading (it had eight hours left), and only the renewal is refused.
   - **Built:** every sync renews first, so the next sync signs out and deletes everything kept. Between syncs nothing asks Atlassian; replies mark documents NOT CONFIRMED once the last sync is older than `freshness_minutes`.
   - **Decided (2026-12-24): sync by freshness is kept.** No renewal before every answer. The time until a removal takes effect is written down as it is in [privacy.md](privacy.md), "How soon a removal of access is noticed": given as confirmed for at most `freshness_minutes` after the last finished sync; kept on the machine until the next sync, which with sync by hand may never come.
   - **Review:** no text read gives a time. Nothing more is asked than what is built and documented.
6. **Deleted accounts.** Atlassian expects stored personal data to be checked at least every 7 days. If question 5 leaves no names or account ids in the store, this may not apply. That needs confirming.
   - **Review:** as question 5: no account id or name field is kept, so there is nothing to check by account. A deleted person's name written as plain words in a text stays until the document changes, goes out of scope, or the user signs out.
7. **Content kept after sign-in is lost.**
   - **Decided (2026-12-23): deleted at once.** A renewal refused, or renewed for another account or for more than reading, signs the identity out and deletes its tokens and store with all history; signing in again starts from nothing. Signing in as another account signs the earlier one out the same way, so no store is left whose access is never checked again.
   - **Cost:** a refresh token that expires from disuse also means syncing again from the start.
8. **Trashed pages.**
   - **Decided (2026-12-23): removed at once, history included,** as if deleted. A page restored from the trash is read again with the versions Atlassian still has.
9. **Automatic sync and Developer Terms section 6(d)**, which bars calls "not driven by a request from an end user". Automatic sync only runs when the user turns it on and asks a question. That is user-driven, but not stated as acceptable.
   - **Review: settled.** The clause in force (terms of 2025-12-01) reads "not driven by a request from an end user or the Marketplace App itself": calls the app makes itself are allowed.
10. **Use of the Rovo MCP server for syncing.** Its scopes are named "agent-interface". Whether Atlassian accepts it for a sync, rather than an agent acting live, is question 6 to Atlassian. If not, the fallback is a Forge app (plan §4a, option F).
   - **Review:** Atlassian's pages allow "any app with MCP support", name custom local clients, and allow localhost by default. They say nothing on syncing or keeping, for or against. Unresolved, not forbidden by anything read.
11. **Admin setup.** On the test site (Free plan, the admin signing in) nothing had to be set up: two sign-ins went through with the defaults, the second on 2026-12-24 after the app's access had been removed. Whether a site whose admin has restricted the Rovo MCP server's domains needs the localhost redirect added is not known: the test site has no such restriction.
   - **Review: settled.** Atlassian lists `localhost` and `127.0.0.1` as allowed by default, and an admin can remove them or turn off user-installed OAuth apps. On such a site Contexus cannot sign in; that is the admin's decision and a known limit.
12. **Rovo credits and rate limits.** By design, Contexus calls only tools not marked Enriched. The meter read 0 of 50 after the first rounds. After the second sign-in of 2026-12-24 (about ten syncs and three direct calls of read tools) it was to be read again by the site admin: **0 of 50, confirmed by the site admin on 2026-12-24.** Rate limits aren't published; the client waits on 429 and Retry-After, and none was met.
   - **Review:** Atlassian says only tools marked Enriched use credits, and the Enriched `search` tool needs a scope Contexus never asks for. Since 2026-12-03 credits past the allowance are billed by default, so the meter was read: checklist B3, passed.
13. **What sync records hold.** Sync records keep document ids, counts and the first 20 problem lines. Those can include short error texts from Atlassian. They should be checked for content or personal data once real replies are seen.
14. **Two tools never seen on a real site.** `children` (pages under a page) calls `getConfluenceContentDescendants` and `web_links` calls `listJiraIssueRemoteIssueLinks`. Both are on Atlassian's list as read-only and not Enriched (tool list read from the test site on 2026-12-24), and both are called only when `sources.json` asks for them. Seen on the real site on 2026-12-24: the pages under a page came in the form expected (5 pages read), and the web links of an issue with none came as `{ data: [] }`. Not seen: the reply for an issue that has a link; a link in a form not expected gives no section and removes nothing.
15. **JQL is sent as the person wrote it,** in brackets, with an order added. It is a read; it can name anything the signed-in person can see in Jira, across projects. That is what was asked for, and it is said in `docs/knowledge-store.md`. Whether a filter that wide needs a warning at `sources status` is open.
16. **Issue keys read from the code.** `code.issue-key` looks in tracked lines of the repository for keys of the chosen projects, on the machine (`git grep`); nothing of it is sent. Listed so the review knows the code is searched for them.
