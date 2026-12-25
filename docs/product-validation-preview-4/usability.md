# Usability findings, preview.4

From the customer-experience pass and from reading the 31 agent session records of the
[product validation](report.md). Ordered by how much each costs a new user. Defects are numbered in the report;
they are referred to here, not repeated.

## Getting started

1. **`npx contexus` with no version gives preview.1.** npm's `latest` still points there. It has no documents,
   no `memory` tool and no `sources`. A user who shortens the README's command gets a product two releases old
   and nothing says so.
2. **Started through `npx` or `dnx`, every hint names a command that is not installed.** `init` ends with
   "`contexus-dotnet status` says…", "`contexus init --agent claude-code`", and an MCP entry whose command is
   `contexus-dotnet`. `sources status` says "Run contexus sources sign-in". None of these exist for a user who
   followed the README's no-install path. (Known; `docs/preview-5-unified-install.md`.)
3. **`dnx` prints "Skipping NuGet package signature verification." before anything else.** It is NuGet's line,
   but it is the first thing a new user reads.
4. **In a .NET repository `npx … init` exits 0 and writes a store of 2 facts from 1 file.** The note that the C#
   was not read is correct and clear, but the result looks like success, and the command it suggests fails
   (defect 4).
5. **The first lines of `init` on a .NET repository read oddly:** "1 source files in 1 project" (the JavaScript
   part) before the .NET line.
6. **Setting up documents is five steps with a hand-written JSON file.** Nothing creates `sources.json` or lists
   the projects and spaces the signed-in account can see. A misspelt key is accepted (defect 5).
7. **Sign-in gives no sign that less was granted than asked** (defect 3), and "partial" in the sync line does
   not say that Jira read nothing.

## In daily use

8. **The freshness window is easy to trip and hard to see.** With the README's own example (`auto: false`, 60
   minutes), documents drop out of every reply an hour after the last sync until someone runs `sources sync`.
   Inside the hour, a reply calls what it holds "latest version of each" and gives the sync time, but does not
   say the source may have changed since. Both T5 sessions read that as current.
9. **A reply is hard to read for a person.** `memory about=ESHOP-2` is about 60 lines of full type names,
   handles and rule names before any sentence of the requirement appears, and the requirement's own text is not
   in it: that takes `evidence` on a handle. This is the opposite of "context a person can read".
10. **Document text costs one call a section.** 71 of the agents' 116 calls were `evidence`. A question about one
    page with four sections is one `memory` call and four or more `evidence` calls, each resending the session.
11. **`memory=intent` hides page sections not headed as requirements.** The merge rule sat under "Merging at
    sign-in", which is filed as knowledge. An agent that asked for intent only concluded the page "isn't in the
    index". Nothing in the reply said that other parts held matches.
12. **Timestamps are UTC with no word that they are.** Three sessions puzzled over documents "stamped 2026-12-25"
    on 24 December and lowered their confidence for it.
13. **A page that names a file ties to whatever the file declares first.** "ESHOP-2: Description mentions
    Orders" (the table) because the text names `Order.cs`. Correct by the rule, odd to read.
14. **In Claude Code the ten tools are deferred behind a tool search** when other tools are present. 8 of
    the 14 sessions with Contexus spent a request finding them. Not Contexus's doing, but it comes before the
    first answer.
15. **The space's own home page is harvested** ("Get started with the basics", Confluence's template). It is
    the largest section in the store and matches ordinary words.

## What worked well

- Every refusal says what is missing and what to install (Node too old, no Node, no .NET reader).
- `status` and the `[STALE]` marks: after two commits the reply named the changed files, left their facts out
  and gave the command to read again.
- `sources status`: who is signed in, where the store is, what each scope holds and when it last synced.
- Answers with Contexus cited the page and its version; 100 of 104 citations checked were right.
- Agents without Contexus were just as honest about what they could not know. Contexus did not make the agent
  more careful; it gave it more to be right about.
