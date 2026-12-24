# Preview.4: review of Atlassian's terms against what is built (2026-12-24)

This page answers the open questions of [preview-4-compliance.md](preview-4-compliance.md) from Atlassian's own
pages as they read on 2026-12-24. It is a reading of published texts by the project, not legal advice, and it does
not say Contexus "complies": it says what each text asks, of whom, and what the code and documents do about it.

**Result in short.** No text read requires Atlassian's written approval, a Marketplace listing, a registration in
the developer console or a certification before a tool like this is distributed. No release-blocking deficiency was
found in the code. Two things a privacy notice must say under the Developer Terms were missing from
[privacy.md](privacy.md) and are added with this review. Six points stay unresolved by the texts (section 4). The
owner accepted the first three as documented uncertainties for the preview on 2026-12-24; none is confirmed, and
all six are to be reviewed before public distribution.

## 1. What was read

| Short name | Page | Date on the page |
|---|---|---|
| TERMS | [Atlassian Developer Terms](https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/) | effective 2025-12-01 |
| SEC | [Security requirements for cloud apps](https://developer.atlassian.com/platform/marketplace/security-requirements/) | updated 2026-12-17 |
| FAQ | [Security requirements FAQ](https://developer.atlassian.com/platform/marketplace/security-requirements-faq/) | updated 2026-12-17 |
| PRIV | [User privacy guide for app developers](https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/) | updated 2026-12-22 |
| DPG | [Data privacy guidelines](https://developer.atlassian.com/platform/marketplace/data-privacy-guidelines/) | updated 2026-05-19 |
| 3LO | [OAuth 2.0 (3LO) apps](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) | updated 2026-12-22 |
| INC | [App security incident management guidelines](https://developer.atlassian.com/platform/marketplace/app-security-incident-management-guidelines/) | updated 2026-06-10 |
| AUP | [Acceptable Use Policy](https://www.atlassian.com/legal/acceptable-use-policy) | effective 2026-11-24 |
| MCP-GS | [Get started with the Atlassian remote MCP server](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/) | none shown |
| MCP-AUTH | [Authentication and authorization](https://support.atlassian.com/atlassian-ai-gateway/docs/authentication-and-authorization/), [Configure OAuth 2.1](https://support.atlassian.com/atlassian-ai-gateway/docs/configure-oauth-2-1/) | none shown |
| MCP-TOOLS | [Supported tools](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/) | none shown |
| MCP-DOM | [Available Atlassian MCP server domains](https://support.atlassian.com/security-and-access-policies/docs/available-atlassian-mcp-server-domains/) | none shown |
| MCP-CTRL | [Control Atlassian MCP server settings](https://support.atlassian.com/security-and-access-policies/docs/control-atlassian-mcp-server-settings/) | none shown |
| MCP-GH | [atlassian/atlassian-mcp-server, README](https://github.com/atlassian/atlassian-mcp-server) | main branch |
| ROVO | [Rovo usage limits](https://support.atlassian.com/rovo/docs/rovo-usage-limits/) | none shown |

Not read: the Marketplace Partner Agreement (it governs listing, which is not planned), the Atlassian Customer
Agreement (it binds the customer, not the tool), the MCP security white paper (behind a request form), the MCP
changelog. Section numbers of TERMS without a printed number are counted from the order of the headings.

## 2. The three findings that decide most questions

**a. Nothing asks for approval, listing or certification.** TERMS 2.4: "This Agreement does not govern the Atlassian
Marketplace. If you wish to list your Marketplace App in the Atlassian Marketplace for public distribution, you must
enter into the separate Atlassian Marketplace Partner Agreement". Listing is a choice. Review is at Atlassian's
option (2.3: "At Atlassian's request, you will comply with our review process"). Written authorization is asked for
only in narrow cases that do not arise here: showing elements of Atlassian's products (6e), a competing or
replicating product (6f), load testing (6j), marketing inside Atlassian's products (9.3), a breach notice that names
Atlassian (9.7).

**b. A local client on a loopback address is a case Atlassian provides for.** MCP-GS: "Atlassian MCP supports any app
with MCP support". MCP-GH: the server "supports any **local MCP-compatible client** that can run on `localhost`…
This enables custom or third-party integrations that follow the MCP specification." MCP-DOM lists `127.0.0.1` and
`localhost` among the domains allowed by default: "These entries enable local MCP clients to complete OAuth 2.1 flows
and use API token access from a localhost origin." The authorization server's own metadata offers dynamic
registration, a client with no secret and PKCE; the prose pages do not describe dynamic registration.

**c. Whether the Developer Terms bind the project is not settled by their text.** They are an agreement with "the
individual or entity registering as a developer on the Atlassian Platform", accepted "by using or accessing the
Atlassian Platform", which is "Atlassian's developer platform, including our APIs, API keys, CLIs, sample code,
access tokens, SDKs and other tools described at https://developer.atlassian.com/". The project registered nowhere,
and TERMS never mention MCP. But "Marketplace Apps" means any "applications, plugins or extensions that are designed
to interoperate with Atlassian Apps", listed or not, and "End User Data" is data processed "by you or your
Marketplace App". **This review therefore takes the careful reading: it treats sections 6 and 9 as if they bind the
project,** and checks each duty below. On that reading nothing found blocks a release.

## 3. Each open question

"Mandatory" means the text says must, required or will, and reaches a tool like this at least on the careful reading
of 2c. "Recommended" means should, recommend or best practice, or a must written for another kind of app.

| Question | What the texts ask (source) | Strength and reach | What is built | Finding |
|---|---|---|---|---|
| **1. Keeping a local copy, and for how long** | TERMS have no clause on storing, caching, retention or deletion. The MCP pages say nothing on what a client may keep; MCP-CTRL: "Information that external users' AI tools retrieved before you blocked them isn't removed from those tools." PRIV: "When an app is uninstalled, or user consent is revoked, the app should erase personal data that is no longer needed." DPG: "developing and enforcing reasonable data retention schedules" | No mandatory rule found. PRIV is a "should", about personal data. DPG is "best practices… when developing and offering your Marketplace app" | Kept until out of scope, unreadable, sign-out or a refused renewal; names, addresses, account ids and mentions are not kept. With sync by hand there is no maximum age | **Met as far as anything is asked.** Short of the recommendation in one case, already written in [privacy.md](privacy.md): a store never synced again is never deleted. Not a blocker |
| **2. Do the Developer Terms and security requirements apply** | See 2c. If they do: consent and no sale (9.2), terms for the end user (9.4), a privacy notice (9.5), "industry-standard security measures" and the Security Requirements "for Marketplace Apps" (9.6), notice of a security incident within 48 hours (9.7) | Mandatory if the Terms bind. Whether they bind: **unresolved** | Row by row in section 3a | **No blocker.** Two sentences were missing from the privacy notice; added with this review |
| **3. Encryption at rest** | SEC 2: End User Data "stored by an application outside of the Atlassian product or users' browser must ensure full disk encryption at-rest." FAQ: "These requirements currently apply to Connect apps, Forge apps, Forge apps that egress data, and Trello apps", and "we require you to enable full disk encryption (FDE) (disk level) on your server" | A must, written for Marketplace cloud apps and the vendor's server. A file on the user's own disk is not spoken of. Reach here: **unresolved** (through TERMS 9.6) | Not encrypted by Contexus. Sign-in and `sources status` say whether the disk is encrypted, or that it cannot be told | **Not a blocker.** Where the user's disk is encrypted the rule's own wording is met; where not, the user is told. Encrypting the store stays a possible later change, not something a text read requires of this tool |
| **4. Where tokens are kept** | SEC 5: "An application must securely store and manage secrets, which include OAuth tokens… They cannot be stored in places that are easily accessible", naming source code, URLs, referer headers and logs. SEC, 3LO table: OAuth secrets "must be stored encrypted". MCP-AUTH: "Use official OAuth flows—avoid custom or hardcoded tokens." | SEC 5: a must for Marketplace cloud apps. "Stored encrypted": a must for 3LO apps made in the developer console, which Contexus is not | A file only the user can read (0600), outside every repository, never in a log, a reply or a package. Windows: the profile folder's permissions | **SEC 5 met in substance. "Stored encrypted" not met to the letter,** if it reached this tool; on its face it does not. Not a blocker; the OS keychain stays the better place, later |
| **5 and 6. Personal data reporting, deleted accounts** | PRIV: "All apps storing personal data must report user personal data, using the Personal data reporting API", every 7 days; and "we recommend that your apps do not store any user personal data… If you choose this approach, you don't need to read the rest of this guide." The API exists for Connect apps and for "OAuth 2.0 authorization code grants (3LO) apps only", called with "the account that owns the app" | Mandatory for apps that store personal data by account id. Nothing is said for a client registered with the MCP server, which has no owning account | No name, address, avatar or account id is kept; mentions become `[person]`; the identity is a hash | **Nothing can be reported by account id, and no blocker was found.** But it is not true that no personal data is kept: the text of documents is kept as written and can hold personal information (a name in plain words, a phone number, a customer's details). Whether such text makes Contexus an app "storing personal data" under PRIV, with its duties to report and to erase on request, is **unresolved** (section 4, point 4) |
| **9. How soon a removal of access must take effect** | No text gives a time. PRIV: "should erase" when consent is revoked. MCP-GH: users "can revoke their own app authorizations from their profile settings"; no page says how fast that takes effect, and on the test site a token already given kept working | Recommended only | Every sync renews first; a refusal deletes everything. Replies stop giving content as confirmed after `freshness_minutes` | **Met as far as anything is asked;** the window is documented as it is |
| **9 (second). Automatic sync and TERMS 6(d)** | The clause now reads: no "calls to the Atlassian Platform that are not driven by a request from an end user **or the Marketplace App itself**" | Mandatory if the Terms bind | Automatic sync runs only when turned on, and only when a question is asked | **Settled.** The wording quoted in the earlier page was incomplete: calls made by the app itself are allowed |
| **10. Using the MCP server to sync** | The MCP pages allow "any app with MCP support" and say nothing on syncing or keeping. "Real-time access" describes the product and limits nothing. AUP bars "automated systems to send more request messages to our servers than a human could reasonably send in the same period of time by using a normal browser" and "going far beyond the use parameters for any given service as described in its corresponding documentation"; TERMS 4 lets Atlassian set limits | No prohibition and no express permission. AUP binds the user of the services | Read tools only, one request at a time, waiting on 429 and Retry-After; only what `sources.json` chooses; a sync only when asked for or when a question finds the store old | **No requirement found that is not met.** That a sync is an accepted use is **unresolved**: the texts are silent. A very large project read in one sync is the case nearest the AUP's wording |
| **11. Admin setup** | MCP-DOM: localhost is allowed by default; an admin "can keep these to support local tools, or remove them to further restrict access", and can turn off user-installed OAuth apps | A control of the customer's admin, not a duty of the tool | Sign-in fails with Atlassian's own message when the admin has closed it | **Settled** as a known limit: on such a site Contexus cannot sign in, and must not try another way |
| **12. Rovo credits** | MCP-TOOLS: "Only the tools marked Enriched are enriched", and the Enriched `search` tool needs the scope `search:rovo:agent-interface`. ROVO: "On December 3, 2026, pay-as-you-go billing takes effect for Rovo credits", on by default, at "$0.01 per Rovo credit" | A cost to the customer, not a term | Contexus never asks for that scope and calls only tools on its own list, none Enriched | **Met by design.** The meter on the test site read 0 of 50 after all syncs, confirmed by the site admin on 2026-12-24 (checklist B3); since billing now continues past the allowance, a mistake here would cost the user money |

Not changed by this review, and not about Atlassian's terms: questions 13 (what sync records hold), 14 (two reply
forms seen only in part), 15 (a wide JQL filter) and 16 (issue keys read from the code).

### 3a. The Developer Terms' duties, taken as if they bind

| Duty | Source | What Contexus has | Finding |
|---|---|---|---|
| Consent for access, storage and use | 9.2 | Atlassian's own consent screen in the user's browser; nothing read before `sources sign-in`; only what the user wrote into `sources.json` | Met |
| "You may not sell any End User Data" | 9.2 | The project never receives any; there is no backend and no telemetry | Met |
| Terms the end user agrees to | 9.4 | The licence shipped in both packages | Met if a licence counts as "a legally adequate agreement"; **unresolved**, minor |
| A "clear, complete, and conspicuous" privacy notice: that "you (and not Atlassian) are responsible"; what is accessed and processed; "with whom you share"; "in which country or countries the End User Data will be stored" | 9.5 | [privacy.md](privacy.md), linked from both package READMEs | **Was incomplete:** who answers for the copy, and where it is stored, were not said in those words. Added with this review. The READMEs link to the page on the `main` branch, so it must be there when the packages are published |
| "Industry-standard security measures" | 9.6 | Read-only scopes; a tool list; PKCE and no secret; tokens in a user-only file; isolation by site and account; secure deletion; no content in logs; the disk-encryption notice | Met as a matter of judgment; the text gives no test |
| Scopes by least privilege; no collecting of API tokens or passwords; no asking customers to make their own 3LO app | SEC 4, SEC 12, 3LO notice | Four read and search scopes and `offline_access`; no API token is ever asked for; no app is made by the customer | Met |
| Notify Atlassian "promptly (within 48 hours)" of a Security Incident | 9.7 | Nothing of the user's is ever in the project's hands, so the first part of the definition cannot happen. The second can: a "security vulnerability or compromise of your Marketplace App" | A standing duty, not a deficiency: if a vulnerability in Contexus that touches Atlassian data is found, Atlassian is told through the link in INC within 48 hours (INC itself says 24). Written into the release checklist |
| Registration and credentials | 2.1: "To use the Atlassian Platform, you must follow our registration and credentialing requirements… must not embed them in open-source projects" | Registered by the means the server itself offers, at each sign-in; no credential is in the code | Met if dynamic registration is that requirement for an MCP client; **unresolved** (2c) |
| No published performance figures of Atlassian's platform | 6(i) | The documents give no response times of Atlassian's services | Met. To keep: no such figures in later documents |
| No product that "substantially replicate[s] any features" of Atlassian's | 6(f) | A read-only copy for a coding agent's context | Met as a matter of judgment; the text gives no test |

## 4. What stays unresolved, and whether Atlassian must be asked

1. **Whether the Developer Terms bind a project that never registered** and reaches Atlassian only through the MCP
   server (2c). It changes little: the duties were checked as if they do.
2. **Whether the Security Requirements reach a tool that is not a Marketplace cloud app.** Only this decides whether
   an unencrypted store on an unencrypted disk, and tokens in a protected but unencrypted file, fall short of a
   mandatory rule (questions 3 and 4).
3. **Whether a sync that keeps a copy is a use of the MCP server Atlassian accepts** (questions 1 and 10). No text
   forbids it and none allows it in words.

4. **Whether personal information inside document text makes Contexus an app "storing personal data"** under the
   privacy guide (questions 5 and 6). Identifiers are removed; free text is not understood and is kept as written.
   The reporting API works by account id and is not offered to a client like this one, so the duty could not be
   carried out even if it applied. A person's request to erase can be met only at the source: by editing the
   document at Atlassian and syncing, or by signing out.
5. **Whether the licence in the packages is the "legally adequate agreement" with the end user** that TERMS 9.4
   asks for, and whether [privacy.md](privacy.md), a page in the repository linked from the package pages, is
   "conspicuous" enough for 9.5.
6. **How TERMS 9.7 works without a developer account:** it asks for a contact "in your developer account", and the
   project has none.

**Is a written answer from Atlassian necessary?** No text read makes one a condition of distributing the tool. An
answer would be needed only to turn these from "not forbidden by anything read" into "confirmed", and it could only
be had from Atlassian because the published texts stop short of the case. The worst outcome the texts name is that
Atlassian limits or ends the access (TERMS 4 and its termination clauses), or that a customer's admin closes it
(MCP-DOM). The question already drafted ([RETENTION-QUESTION.md](../spike/atlassian-mcp/RETENTION-QUESTION.md))
covers the first three.

### Decision of the owner (2026-12-24)

Points 1 to 3 are **accepted as documented uncertainties for the preview, not as confirmed compliance.** Atlassian
has not been asked to approve Contexus and has not approved it. Nothing in the packages, the documents or the
release notes may say or imply that Contexus is approved by Atlassian, certified, or compliant with its terms.

**To review before public distribution** (a release beyond a preview, or any listing): all six points above, with
whatever Atlassian's terms and MCP pages say by then, since they changed twice in the month before this review; and
whether to put the drafted question to Atlassian.

## 5. What this review changed

- [privacy.md](privacy.md): a short section saying who answers for the copy, that it is shared with no one, and
  where it is stored; and that the text of documents is kept as written and can hold personal information.
- [preview-4-compliance.md](preview-4-compliance.md): each question marked with the outcome above.
- [preview-4-release-checklist.md](preview-4-release-checklist.md): blocker B4 no longer waits on Atlassian's answer;
  the owner accepted section 4's first three points for the preview, as uncertainties. No code changed and no package was built again.
