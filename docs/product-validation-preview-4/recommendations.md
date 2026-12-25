# Recommendations for preview.5

From the [product validation of preview.4](report.md). Ordered by priority. None adds a language, a source or
an integration. Nothing here has been started.

## 1. Fix before anything else: what loses or hides a user's documents

| | Recommendation | Why |
|---|---|---|
| 1.1 | **Stop one repository's sync from removing another's documents.** Keep what each repository chose apart (for example, record scopes per repository and remove a document only when no repository chooses it), and answer a repository from every scope that covers a document | Defect 1. Two repositories on one machine is the normal case for the cross-repository product. The loss is silent and Jira's earlier observed versions cannot be read again |
| 1.2 | **Give the whole section in `evidence`,** or cut it at a stated limit with a mark and a way to get the rest | Defect 2. It is the only way to a document's text; 8 of 14 sessions hit it |
| 1.3 | **Check the granted scopes at sign-in.** Say which were not granted and what will not work; make the sync message name the cause and the remedy | Defect 3. A first sign-in can end with Jira silently empty |
| 1.4 | **Say when a store that was synced holds nothing,** instead of "nothing found … none is assumed" | Seen after defect 1; the reply read as "no requirement exists" |

## 2. Freshness that a reader cannot miss

| | Recommendation | Why |
|---|---|---|
| 2.1 | **State in every reply with documents that the source may have changed since the sync,** with the age in minutes, and drop "latest version of each" for "latest version held" | T5: both runs gave a stale price as "fairly confident" |
| 2.2 | **Reconsider the default.** With `auto: false` and 60 minutes, documents vanish from replies after an hour. Either make `auto: true` the documented example or check the scope's listing (ids and versions only) before an answer when the last sync is older than a few minutes | Usability finding 8 |
| 2.3 | **Mark times as UTC** | Three sessions lowered their confidence over the date |

## 3. Retrieval an agent cannot get wrong

| | Recommendation | Why |
|---|---|---|
| 3.1 | **When a filter (`memory=intent`) leaves matches out, say how many and where** | Rehearsal: the agent concluded a page "isn't in the index" |
| 3.2 | **Follow the references of a story.** When an issue names a page or a section by title, list that section under the issue | The story-points-to-page case is where Contexus earns its place; today it depends on the agent's second query |
| 3.3 | **Put the text of the few matching sections in the reply itself,** within the budget | 71 of 116 calls were `evidence`; each resends the session. This is most of the cost gap |
| 3.4 | **A plainer reply for people:** the requirement's sentences first, handles and rule names after or on request | Usability finding 9; the stated aim is context a person can read |

## 4. First ten minutes

| | Recommendation | Why |
|---|---|---|
| 4.1 | **Move npm's `latest` to the current preview,** or make preview.1 print that it is superseded. This is a registry step for the owner, not a code change | `npx contexus` gives preview.1 |
| 4.2 | **Print the command the user actually ran** in every hint and in the MCP entry (`npx …`, `dnx …`) | Already planned in `docs/preview-5-unified-install.md`; confirmed as the first thing a new user trips on |
| 4.3 | **Fix the install advice** (`--prerelease`), **reject unknown keys** in `sources.json`, **add `memory`** to `help retrieve` | Defects 4, 5, 6 |
| 4.4 | **`sources init`:** after sign-in, list the projects and spaces the account can read and write `sources.json` from the choice | Five manual steps today, one of them a hand-written file |
| 4.5 | **Leave a space's template home page out,** or let a page be excluded | Usability finding 15 |

## 5. Evidence still owed, before claims are made in public

- **A third arm:** the same tasks with an agent that reaches Jira and Confluence through Atlassian's own MCP
  server. Until then the measured gain is "documents against no documents". It needs the owner's decision
  (credits, a new set-up for the test only).
- **Documents as teams write them:** pages and stories that do not name code exactly. Every tie in this
  validation rested on exact names.
- **Windows, Codex, a non-admin user, restricted content, a larger site.**
- One consolidated run after the fixes of section 1, on the same scenario and keys, not a new benchmark.

## Not recommended

- **Positioning Contexus as a saver of tokens or time.** It was neither in any task here, and on code-only
  questions it changed nothing. What it showed is correctness on work that depends on requirements, with the
  source named.
- **More readers or sources before section 1 is done.**
