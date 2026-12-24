# Preview.4 validation matrix

State on 2026-12-24 after the final validation, branch `preview-4`, version 1.0.0-preview.4, not pushed. Every row
names where it is checked. "Test" is a test in `js/test` (stand-ins for Atlassian, made-up values). "Site" is the
fictional test site on the Free plan (spike/atlassian-mcp/RESULTS.md); access to it ended on 2026-12-24 when the
removal of access was tested, so nothing built after that was run against it. "Packages" is
`scripts/install-check.sh`, which packs and installs both packages locally. Run on macOS only; no CI run was made.

Results are in four lists per area: **passed**, **failed**, **untested** (could be checked, was not) and
**unsupported** (not built, by decision or limit). Nothing is listed as passed on the strength of reading the code.

## Totals

| | Passed | Failed | Untested | Unsupported |
|---|---|---|---|---|
| 1 Authentication, permissions, isolation | 14 | 0 | 4 | 2 |
| 2 Scope, incremental sync, recovery | 19 | 0 | 3 | 3 |
| 3 Freshness, history, ambiguous times | 11 | 0 | 1 | 2 |
| 4 Large documents | 7 | 0 | 2 | 1 |
| 5 Sections, memory, budgets, evidence | 8 | 0 | 1 | 2 |
| 6 Correlation and conflicts | 16 | 0 | 1 | 3 |
| 7 Security, encryption, personal data, credentials | 12 | 0 | 2 | 3 |
| 8 Zero-credit tool restrictions | 5 | 0 | 1 | 0 |
| 9 npm, NuGet, CLI, MCP | 13 | 0 | 3 | 1 |
| **All** | **105** | **0** | **18** | **17** |

Before the last round of work the totals were 80, 0, 20 and 16. Rows moved to passed only where a test or a run now
checks them; rows that were built since are new rows. Nothing untested or unsupported was counted as passed.

Failed is empty now. Checks that failed when first run and were fixed are marked "after a fix" below: the removal of
the app's access, a sync killed part-way, a question asked during a sync, a store of 10,000 documents, a crafted
YAML file, and the first read after an upgrade.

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
- A renewal that fails for a while is not lost access: no reply, 429, 5xx, a page that is no answer, or a refusal other than `invalid_grant` that is not repeated when asked again. Nothing is removed. Test `connect` "a renewal that fails for a while…".
- Five syncs at once renew one after another; each rotated refresh token is used once and nobody is signed out. Test `connect` "several syncs at once…".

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
- **After a fix:** a sync killed at a random point, 20 times: the store is whole after each, and ends as one never stopped. Earlier versions left unread are read at the next sync, and a list carried on is listed again. Test `killed`.
- Jira issues named by key and JQL filters read exactly what they name. Test `scopes`.
- A Confluence page by id or address, and a page with the pages under it, read those pages and nothing else of the space. Test `scopes` (stand-in only: see untested).
- Overlapping choices hold a document once; a choice taken out keeps what another still holds, history included. Test `scopes`.
- An entry in `sources.json` that is not a choice is an error. Test `scopes`.
- One sync of a store at a time: a second is not started and says which process holds it; a lock left by a killed sync is taken over. Test `connect`.

**Untested**
- `children` and `web_links` on a real site: the replies of the two Atlassian tools they use (`getConfluenceContentDescendants`, `listJiraIssueRemoteIssueLinks`) were never seen. Both are marked read-only and not Enriched in the tool list read from the site. A reply in an unexpected form removes nothing (tested).
- A very large scope (thousands of issues) on the real site: rate limits over a long first sync.
- An issue moved to another project on the real site (new key, same id); the stand-in test passes.

**Unsupported**
- Confluence comments, attachments, blog posts, whiteboards, databases, live docs.
- Jira attachments and work logs.
- Webhooks or any push from Atlassian.

## 3. Freshness, historical accuracy and ambiguous timestamps

**Passed**
- `at=<time>` gives each document's version in force then. Test `documents` "evidence…at=".
- `rev=<commit>` takes documents at the commit's date and says it is by date. Test `documents`.
- A version known to exist and never read is not filled in from another. Test `documents`.
- Jira: an edit inside the minute of the last read is read again; the same text is not a new version. Test `readers`; Site round 2 (syncs 4 to 7).
- **What is not confirmed is left out by default and counted** (`unconfirmed_left_out`), and is not followed into the code. With `include_unconfirmed=true` it is given, marked NOT CONFIRMED. Test `correlate`, `memory`.
- A time asked inside the minute Jira timed a version to is not confirmed: the earlier version is named as possibly in force. Test `correlate` "a time asked inside the minute…".
- A scope last synced longer ago than `freshness_minutes` is not confirmed. Test `correlate` "documents of a sync that is old…".
- A scope that never finished a sync is not confirmed. Test `correlate`.
- Freshness is counted from the last sync that finished: a later failed attempt is named but does not age what was read. Test `correlate`.
- A scope synced fine is not left out because another is stale. Test `correlate`.
- Automatic sync only when turned on and due; a sync that does not finish in time is stopped and said. Test `documents` "automatic sync…".

**Untested**
- Leaving out and marking on the real site (built after access was removed).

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
- 2,000 documents with 76,000 ties: questions answer in 0.75 to 3.6 s (0.07 s with no documents). Measured by hand, scratch script.
- **After a fix:** 10,000 documents with 380,000 ties: 3.5 to 7 s a question. Before, a thing named by thousands of documents overflowed the stack; now its first 150 statements are given and the rest counted. Test `correlate` "a thing that hundreds of documents name…"; measured by hand.

**Untested**
- An 80,000-character page read from the real site after the cut into parts was built (the 300-paragraph page was read before it).
- Stores beyond 10,000 documents. Ties are made per question, so time grows with what the documents name.

**Unsupported**
- A single document's oldest versions beyond 25: recorded as known, not held.

## 5. Section-level retrieval, the memory view, token budgets and supporting evidence

**Passed**
- Every section has its own entity, found by its words and cited by its anchor. Test `correlate`, `documents`.
- `evidence` of a document fact gives only that section's text (at most one part), its version, URL, time, observed or recovered, and whether a newer version is known. Test `documents` "evidence…", `correlate`.
- Text changed in the store after it was read is not shown as evidence: it is checked against the version's hash. Test `correlate` "text changed in the store…".
- A reply's budget holds with a long page in the store: what does not fit is counted, not given. Test `correlate`.
- A reply lists sections and ties; document text comes only from `evidence`. Test `correlate`.
- Document text is marked as data, not instructions, in every reply. Test `documents`, `correlate` (MCP).
- `memory`: intent, knowledge and history together for an issue key, a page (title, id or address), a requirement in words, a name, a file, a proposed change, a past date, and code another repository depends on. Each fact keeps its source and basis. Test `memory`.
- Within the budget each of the three parts keeps its share and what is left out is counted; `memory=` gives only the parts asked for; a part with nothing says nothing was found and that none is assumed. Test `memory`.

**Untested**
- A budget smaller than one part of evidence: `evidence` takes no budget; its size is bounded by the part (about 1,500 tokens).

**Unsupported**
- Ranking sections by meaning. Search is by words and names only.
- Sorting statements into intent, knowledge and history by meaning. The part comes from the source and the heading alone: an issue is intent, a section headed as requirements or acceptance criteria is intent, other page sections are knowledge, earlier versions and recorded changes are history.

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
- C#: a name, a route and a path written in a document tie to what the .NET reader read; a document writes the last parts of a full name; overloads are possible ties. Test `correlate-dotnet`.
- A repository whose code is below the top folder of its git repository: commit ties and code ties use the right paths. Test `correlate`.
- An issue key written in a tracked line of code ties the issue to that file and line (`code.issue-key`); only keys of configured projects or answered issues. Test `correlate`.
- A page address written in a document ties it to that page (`doc.page-link`). Test `correlate`.
- Jira web links, when asked for (`web_links`), are kept as a section of the issue, so an address in one ties like any other. Test `scopes` (stand-in only).
- A thing that hundreds of documents name: 150 statements are given and the rest counted. Test `correlate`.

**Untested**
- Precision and recall on the real site by a hand-checked sample (plan criterion 9). Access was removed before correlation was built.

**Unsupported**
- Deciding which of two conflicting statements is right, or noticing that two statements disagree in meaning. No model is used; both are shown with their versions and dates.
- Ties from business words that name no code ("the checkout discount rule").
- Links Atlassian records between an issue and a page other than web links and written addresses: the development panel, and "mentioned in".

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
- No command of the sign-in, renewal, sync and sign-out tests printed a token, and no token is in any file but the identity's own. Test `connect` "no command printed a token…".
- **After a fix:** no known advisory in either package's dependencies (`npm audit --omit=dev`, `dotnet list package --vulnerable`). YamlDotNet 16.3.0 had one (GHSA-r5w3-c3gf-w53h): a crafted YAML file in a repository ended the .NET reader's process, in preview.3 too. Now 18.1.2. Test `SqlTests` "a YAML file whose key is a list holding itself…".

**Untested**
- Disk-encryption detection on Windows (BitLocker) and Linux (dm-crypt); checked on macOS only.
- A scan of every command's output for token values across a full real sync (the stand-in tests are scanned).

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
- JavaScript suite: 247 tests, all passing, with the .NET reader built so the two-reader tests run.
- .NET suite: 249 tests, all passing on net8.0 and on net10.0.
- Both packages pack, install alone, together and for the whole account. Packages.
- Both carry the readers and the correlation code. Packages "documents".
- `sources status` and `sources sync` through `contexus` and through `contexus-dotnet`. Packages.
- A reply through both tools says documents are not answered when no one is signed in, and still answers the code. Packages.
- The MCP server gives the same text as the command line, with ties, cautions and marks. Test `correlate` "the MCP server gives the same…".
- With no `sources.json`, every reply is byte for byte what it was before. Test `documents` "the code store is untouched".
- A store written before references existed gets them on opening. Test `correlate`.
- Sign-in, renewal, sync, lost access, sign-out and questions with documents through the installed npm command and the installed NuGet tool, against a stand-in. Packages "documents through the installed programs" (the `connect` and `memory` tests, 24, run through each).
- **After a fix:** upgrade from 1.0.0-preview.3 of each package, built from branch `milestone-1` (it was never published): the first read reads again and says which version wrote the context. Before, it read again without saying why. Packages; test `index` "the first index after an upgrade…".
- Claude Code 2.1.353 with the installed preview.4 server from `.mcp.json`: listed the tools, called `status`, `impact` and `memory`, quoted the route, and reported that no document was answered. By hand.
- Dry runs: `npm publish --dry-run --tag next` (71 files, 436.1 kB) and `dotnet pack` (56.0 MB, 519 files). Nothing sent.

**Untested**
- Windows and Linux: nothing was run there (no CI run; it needs your approval).
- Codex: not installed on this machine, so not run for preview.4 (it was for preview.3).
- `scripts/clean-machine-check.sh` (containers with one runtime each): not run for preview.4; the container runtime was not running.

**Unsupported**
- Any language reader beyond those of preview.3.

## Not done, and why

- **Real-site check of everything built after 2026-12-24:** ties, the memory view, what is left out as unconfirmed,
  `children`, `web_links`, issue keys and JQL. It needs sign-in again on the test site.
- **Standard-plan checks:** restricted content, a non-admin user, a move between projects.
- **CI on Windows and Linux,** and the clean-machine check. Paid minutes and a push need approval.
- **Codex.** Not installed here.
- **The credit meter a day later,** and reuse of an old refresh token: both need the site.
