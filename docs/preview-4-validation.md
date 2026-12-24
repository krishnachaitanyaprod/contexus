# Preview.4 validation matrix

State on 2026-12-24, branch `preview-4`, not pushed. Every row names where it is checked. "Test" is a test in
`js/test` (stand-ins for Atlassian, made-up values). "Site" is the fictional test site on the Free plan
(spike/atlassian-mcp/RESULTS.md). "Packages" is `scripts/install-check.sh`, which packs and installs both packages
locally. Run on macOS only; no CI run was made.

Results are in four lists per area: **passed**, **failed**, **untested** (could be checked, was not) and
**unsupported** (not built, by decision or limit). Nothing is listed as passed on the strength of reading the code.

## Totals

| | Passed | Failed | Untested | Unsupported |
|---|---|---|---|---|
| 1 Authentication, permissions, isolation | 12 | 0 | 4 | 2 |
| 2 Scope, incremental sync, recovery | 13 | 0 | 3 | 3 |
| 3 Freshness, history, ambiguous times | 9 | 0 | 1 | 2 |
| 4 Large documents | 6 | 0 | 2 | 1 |
| 5 Sections, budgets, evidence | 6 | 0 | 1 | 1 |
| 6 Correlation and conflicts | 10 | 0 | 3 | 3 |
| 7 Security, encryption, personal data, credentials | 10 | 0 | 2 | 3 |
| 8 Zero-credit tool restrictions | 5 | 0 | 1 | 0 |
| 9 npm, NuGet, CLI, MCP | 9 | 0 | 3 | 1 |
| **All** | **80** | **0** | **20** | **16** |

Failed is empty now. One check failed when first run, the removal of the app's access, and was fixed; it is marked "after a fix" below.

## 1. Authentication, permissions and account isolation

**Passed**
- Sign-in as a public client: no secret kept, PKCE, read and search scopes only. Test `connect` "sign-in registers a public client…"; Site check 1, 2, 4.
- A grant of more than reading is refused and nothing kept. Test `connect` "more than reading granted".
- Renewal with a rotated refresh token; two processes renew once. Test `connect` "renewal…"; Site check 5.
- A renewal refused by Atlassian signs out and deletes the store. Test `connect` "renewal refused…".
- **After a fix:** the app's access removed while its token still works. The next sync renews first, is refused (`invalid_request`), signs out and deletes everything. Test `connect` "access removed while its token still works"; Site "Authorization removed".
- A renewal for another account is not kept. Test `connect`.
- Another account signing in signs the earlier one out. Test `connect`.
- Sign-out takes the access back and deletes everything. Test `connect`.
- One store per site and identity; another identity sees none of it. Test `documents` "the store is per identity".
- A store copied into another identity's folder is not opened and not answered. Test `correlate` "a store copied into another identity's folder…".
- No identity signed in: documents are not answered, and the reply says so. Test `connect`, Packages "documents".
- Atlassian unreachable at a sync: nothing read, nothing removed, not signed out. Test `documents` "sources status…".

**Untested**
- Sign-in as a user who is not the site admin (needs the Standard trial).
- A page or issue restricted to another user (needs Standard): expected to answer 404 or 403 and be removed.
- Reuse of an old, already rotated refresh token on the real site.
- Token file permissions on Windows (the mode is not enforced there; see compliance question 4).

**Unsupported**
- Data Center and Server. Cloud only, by decision.
- API tokens, service accounts, 3LO apps (plan section 4a).

## 2. Harvesting scope, incremental synchronization and recovery

**Passed**
- Only configured projects, spaces and pages are listed and read. Test `readers`, `connect` sync tests.
- A first sync reads everything; a second with no change reads nothing. Test `connect` "sync: lists everything…"; Site syncs 1, 2.
- One changed document is the only one read. Test `connect`; Site round 2 (sync 3).
- Paging reaches every item once, Jira by token and Confluence by cursor. Test `readers`; Site check 9.
- Confluence's own earlier versions are read back; one not readable is recorded as known, not held. Test `connect`, `readers`; Site check 8.
- A renamed page keeps its id and gets a version. Site round 2.
- A stopped listing carries on from its place. Test `connect` "a stopped list is carried on…".
- A failed request (500, no answer) removes nothing. Test `connect`, `readers` "a failure that is not a clear not there".
- Deleted issue, trashed page, purged page: removed with all history. Test `readers`, `connect`; Site round 3.
- Moved out of scope, moved between scopes, a whole scope refused. Test `connect`.
- A scope taken out of `sources.json` takes its documents with it. Test `connect`, `documents`.
- 429 is waited out; a 401 renews once. Test `connect` MCP client test.
- No duplicate sections or versions after repeated syncs. Site round 2.

**Untested**
- A sync killed at a random point, 20 times (plan criterion 7). Only a stopped listing is tested.
- A very large scope (thousands of issues) on the real site: rate limits over a long first sync.
- An issue moved to another project on the real site (new key, same id); the stand-in test passes.

**Unsupported**
- Confluence comments, attachments, blog posts, whiteboards, databases, live docs.
- Jira attachments, and a JQL filter within a project.
- Webhooks or any push from Atlassian.

## 3. Freshness, historical accuracy and ambiguous timestamps

**Passed**
- `at=<time>` gives each document's version in force then. Test `documents` "evidence…at=".
- `rev=<commit>` takes documents at the commit's date and says it is by date. Test `documents`.
- A version known to exist and never read is not filled in from another. Test `documents`.
- Jira: an edit inside the minute of the last read is read again; the same text is not a new version. Test `readers`; Site round 2 (syncs 4 to 7).
- **A time asked inside the minute Jira timed a version to: the version is given and marked NOT CONFIRMED,** with the earlier version named as possibly in force. Test `correlate` "a time asked inside the minute…".
- A scope last synced longer ago than `freshness_minutes`: its documents are marked NOT CONFIRMED. Test `correlate` "documents of a sync that is old…".
- A partial or failed last sync: the same mark. Test `correlate`.
- A scope synced fine is not marked because another is stale. Test `correlate`.
- Automatic sync only when turned on and due; a sync that does not finish in time is stopped and said. Test `documents` "automatic sync…".

**Untested**
- The NOT CONFIRMED marks on the real site (built after access was removed).

**Unsupported**
- Telling two Jira edits inside one minute apart in time. Jira gives minutes only; both versions are kept, but a question inside the minute cannot be confirmed.
- Jira edits made between two syncs: one version, the later one. Jira keeps no earlier text.

## 4. Large documents

**Passed**
- A text over 80,000 characters with no headings is cut into parts of at most 6,000 characters; every word is kept once, in order. Test `correlate` "cutting a long text loses nothing".
- One unbroken line of 20,000 characters is cut at the limit with nothing dropped. Same test.
- A code block that fits a part is not cut in two. Same test.
- An 80,000-character page in the store: a word near its end is found, and the hit cites the part that holds it. Test `correlate` "a page with no headings is cut into parts".
- A long Jira issue (90 paragraphs) and a long Confluence page (300 paragraphs) arrive whole from Atlassian. Site check 6.
- 2,000 documents with 84,000 references: questions answer in 0.8 to 2.3 s (0.07 s with no documents). Measured by hand, scratch script `perf.mjs`.

**Untested**
- An 80,000-character page read from the real site after the cut into parts was built (the 300-paragraph page was read before it).
- Stores beyond 2,000 documents. Ties are made per question, so time grows with what the documents name.

**Unsupported**
- A single document's oldest versions beyond 25: recorded as known, not held.

## 5. Section-level retrieval, token budgets and supporting evidence

**Passed**
- Every section has its own entity, found by its words and cited by its anchor. Test `correlate`, `documents`.
- `evidence` of a document fact gives only that section's text (at most one part), its version, URL, time, observed or recovered, and whether a newer version is known. Test `documents` "evidence…", `correlate`.
- Text changed in the store after it was read is not shown as evidence: it is checked against the version's hash. Test `correlate` "text changed in the store…".
- A reply's budget holds with a long page in the store: what does not fit is counted, not given. Test `correlate`.
- A reply lists sections and ties; document text comes only from `evidence`. Test `correlate`.
- Document text is marked as data, not instructions, in every reply. Test `documents`, `correlate` (MCP).

**Untested**
- A budget smaller than one part of evidence: `evidence` takes no budget; its size is bounded by the part (about 1,500 tokens).

**Unsupported**
- Ranking sections by meaning. Search is by words and names only.

## 6. Business-to-code correlation and conflicting information

**Passed**
- References are found by shape only; a plain word is never one. Test `correlate` "references are found by their shape only".
- A name written as code that one thing has is tied; two fits are each "possible", never a tie; a plain word ties to nothing. Test `correlate`.
- A file path and a route with its method are tied exactly. Test `correlate`, `documents`.
- An issue key written in a document ties it to that issue, and the tie goes when a later version drops the key. Test `correlate` "an issue key written in a document…".
- A commit naming an issue key ties the issue to the files it changed; `KAN-10` does not tie `KAN-1`, nor does `XKAN-2`. Test `correlate`.
- With `rev=`, only commits up to that commit tie. Test `correlate`.
- A question in business words finds the document and gives the code it is tied to; a possible tie is shown, not followed. Test `correlate`.
- Conflict: several documents about one thing are said not to be compared. Test `correlate`.
- Conflict: a document version older than the code's last commit says it may describe an earlier state. Test `correlate`.
- A path or route the code does not have is listed as unresolved for its section. Test `correlate`.

**Untested**
- Precision and recall on the real site by a hand-checked sample (plan criterion 9). Access was removed before correlation was built.
- C# names and routes: the rules are the same for both readers, but the tests use TypeScript.
- A repository whose code store is at a subfolder of the git repository, for commit ties.

**Unsupported**
- Deciding which of two conflicting statements is right, or noticing that two statements disagree in meaning. No model is used; both are shown with their versions and dates.
- Ties from business words that name no code ("the checkout discount rule").
- Issue keys written in code comments or strings (`code.issue-key`), and links Atlassian itself records between an issue and a page.

## 7. Security, encryption, personal information and credential protection

**Passed**
- Nothing imported or derived is written into the repository or `.ctx`. Test `documents`; Site (29 check words, none in `.ctx`).
- A knowledge folder inside any git working tree is refused. Test `documents`.
- No secret, token or name is kept by sign-in; tokens are in a file readable by the user only. Test `connect`; Site check 2.
- Lost access removes text, facts, references and ties, and the bytes are not left in the file. Test `documents`, `correlate` "lost access takes the references…"; Site round 3.
- After the app's access is removed: the identity's tokens and store are deleted, and no check word is left on disk. Site "Authorization removed".
- Fields that would name a person are refused by the store. Test `documents` "the store refuses…".
- Email addresses become `[email]`; mentions and account ids become `[person]`. Test `connect`, `readers`; Site (no display name or account id in the file).
- A change of assignee or reporter says only that it changed. Test `readers`.
- Sign-in warns when the disk is not encrypted or cannot be checked. Test `connect`.
- Neither package holds a site name, a token shape, or a file of a knowledge store. Packages "documents".

**Untested**
- Disk-encryption detection on Windows (BitLocker) and Linux (dm-crypt); checked on macOS only.
- A scan of every command's output for token values across a full real sync (the sign-in test checks its own output).

**Unsupported**
- Encrypting the store itself: decided 2026-12-23, warn only (compliance question 3).
- Recognising a person's name written as plain words.
- Knowing of a removal of access between two syncs (compliance question 9).

## 8. Zero-credit tool restrictions

**Passed**
- Only tools on the client's read list are called, by name. Test `connect` MCP client test.
- A tool the server does not mark read-only is refused. Same test.
- `ai_summary`, a missing `detail`, and any format but markdown or HTML are refused before a request is sent. Same test.
- Site: every tool called across all syncs is on the read list and marked `readOnlyHint`; none is Enriched. RESULTS.md check 12.
- **Site: 0 of 50 Rovo credits used** after sign-in, the probes, rounds 1 to 3 and the syncs around the removal, read by the site admin.

**Untested**
- The meter a day later (Atlassian may post usage late).

## 9. npm, NuGet, CLI and MCP compatibility

**Passed**
- JavaScript suite: 223 tests, all passing.
- .NET suite: 248 tests, all passing on net8.0 and on net10.0.
- Both packages pack, install alone, together and for the whole account. Packages.
- Both carry the readers and the correlation code. Packages "documents".
- `sources status` and `sources sync` through `contexus` and through `contexus-dotnet`. Packages.
- A reply through both tools says documents are not answered when no one is signed in, and still answers the code. Packages.
- The MCP server gives the same text as the command line, with ties, cautions and marks. Test `correlate` "the MCP server gives the same…".
- With no `sources.json`, every reply is byte for byte what it was before. Test `documents` "the code store is untouched".
- A store written before references existed gets them on opening. Test `correlate`.

**Untested**
- Windows and Linux: nothing was run there (no CI run; it needs your approval).
- A sync and a question with documents through the installed NuGet tool against a stand-in server (only status, the stopped sync and a reply are checked).
- Upgrade from the published preview.3 packages (`OLD_NUPKG`, `OLD_NPM`).

**Unsupported**
- Any language reader beyond those of preview.3.

## Not done, and why

- **Version numbers** are still `1.0.0-preview.3` in both packages on this branch. Changing them is a release step.
- **Real-site check of correlation and of the NOT CONFIRMED marks.** It needs sign-in again on the test site.
- **Standard-plan checks:** restricted content, a non-admin user, a move between projects.
- **CI on Windows and Linux.**
