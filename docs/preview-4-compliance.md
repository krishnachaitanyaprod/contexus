# Preview.4: compliance questions to settle before public release

Development goes ahead without Atlassian's written answer (decision of 2026-12-23). Each question below must be settled, or knowingly accepted, before preview.4 is published to npm or NuGet. "Built" says what the code does today, so a reviewer can tell what would change.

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

## Open: decide before public release

1. **Is keeping a local copy permitted, and for how long?** Atlassian's documentation says nothing either way for a client run by the customer. The Marketplace pages ask for a retention schedule and erasure when consent is withdrawn.
   - **Built:** documents are kept until they go out of scope, can no longer be read, or the user signs out.
   - **Open:** whether a maximum age or a re-check interval is needed.
2. **Do the Developer Terms (section 9) and the app security requirements apply to Contexus?** They are written for Marketplace apps, but "End User Data" is defined broadly.
   - If they apply, preview.4 needs an end-user privacy notice that says where data is stored (section 9.5).
   - It also needs a way to report security incidents within 48 hours (section 9.7).
3. **Encryption at rest.** The security requirements ask for full-disk encryption wherever data is stored outside Atlassian.
   - **Built:** the store is a plain SQLite file in the user's data folder. Contexus neither checks for nor provides encryption.
   - **Options:**
     - (a) document that full-disk encryption is the user's responsibility;
     - (b) warn at sign-in when FileVault or BitLocker is off;
     - (c) encrypt the store, which needs a key in the OS keychain and probably a native module.
4. **Where tokens are kept.**
   - **Built:** a file readable only by the user (mode 0600) under the data folder. On Windows the mode isn't enforced; the folder's profile permissions apply.
   - **Option:** the OS keychain, via `security`, `cmdkey` or `secret-tool`, or a native module.
5. **Personal data inside text.**
   - **Built:** name, email and avatar fields are refused, and email addresses in text become `[email]`. The identity is a hash.
   - **Not done:** display names in issue or comment text, and @mentions, which may come back as names (spike check 6). Jira comments are in scope, so names in them will be stored unless the reader replaces mentions.
   - **Open:** replace mentions with a placeholder (recommended), and decide whether Contexus must use the personal data reporting API. Atlassian describes it for 3LO apps with an owning account, which a dynamically registered client doesn't have.
6. **Deleted accounts.** Atlassian expects stored personal data to be checked at least every 7 days. If question 5 leaves no names or account ids in the store, this may not apply. That needs confirming.
7. **Content kept after sign-in is lost.**
   - **Built:** when renewal is refused, documents stop being answered at once, but the store stays on disk until the same account signs in again (it comes back) or signs out (it is deleted). A store for an account that is never used again stays until it is deleted by hand.
   - **Options:** delete it at once, or delete it after a set time (for example 30 days).
8. **Trashed pages.**
   - **Built:** a page Atlassian still shows as trashed is no longer answered but keeps its history. A purged page is removed.
   - **Option:** remove trashed pages at once.
9. **Automatic sync and Developer Terms section 6(d)**, which bars calls "not driven by a request from an end user". Automatic sync only runs when the user turns it on and asks a question. That is user-driven, but not stated as acceptable.
10. **Use of the Rovo MCP server for syncing.** Its scopes are named "agent-interface". Whether Atlassian accepts it for a sync, rather than an agent acting live, is question 6 to Atlassian. If not, the fallback is a Forge app (plan §4a, option F).
11. **Admin setup.** Whether a site admin must add a localhost redirect on the Rovo MCP server's Domains tab is still unknown; the first live sign-in shows it. The release notes must say what an admin has to allow.
12. **Rovo credits and rate limits.** By design, Contexus calls only tools not marked Enriched. This is to be confirmed on the credit meter in the spike. Rate limits aren't published; the client waits on 429 and Retry-After.
13. **What sync records hold.** Sync records keep document ids, counts and the first 20 problem lines. Those can include short error texts from Atlassian. They should be checked for content or personal data once real replies are seen.
