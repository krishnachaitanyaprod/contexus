# Contexus 1.0.0-preview.5

Superseded by 1.0.0-preview.6 ([release-notes-preview-6.md](release-notes-preview-6.md)): in code written in unusual
ways and in broken files it gave wrong answers as facts, and a symbolic link at `.ctx` let it write outside the repository.

Released on 2026-12-25. Both packages (`contexus` on npm, `Contexus` on NuGet) are 1.0.0-preview.5 and are released
as a pair. It supersedes 1.0.0-preview.4, which should not be used with more than one repository on the same
Atlassian site (defect 1 below).

A corrective release: the defects the product validation of preview.4 found, and smaller replies. No new language,
integration or tool; the store's design is unchanged. The validation, the three-agent comparison and what is still
open are in [preview-5-report.md](preview-5-report.md).

## Fixed

1. **A sync from one repository deleted another repository's documents.** The documents are kept once for the
   account, and two repositories that read the same site share them. Preview.4 deleted, at each sync, every document
   the syncing repository's `sources.json` did not choose, with its history, including Jira states that cannot be
   read again. Now a repository owns its choices and not the documents: each document records every scope that
   holds it, each repository's choices are recorded at its sync, and a document is deleted only when no repository
   chooses a scope that holds it. Deletion at the source, the trash and lost access still remove a document for
   every repository. A store written by preview.4 is taken over as it is.
2. **Held text was called "latest version".** A reply now says "compared with the source just now" only when a
   whole sync is under two minutes old, and otherwise "AS LAST READ, not compared with the source since", with each
   scope's sync time and age, and that a document may have changed at the source.
3. **`evidence` cut document text without saying so** (each line at 240 characters, a section at 80 lines). Every
   line is given whole; a section over 8,000 characters comes in parts that say so, and `full=true` gives all of it.
4. **A sign-in granted fewer permissions than asked for was reported as a success.** Sign-in now lists what was not
   granted and what will not work, and ends with status 1; `sources status` keeps saying it; a sync that meets a
   tool Atlassian does not offer says why and what to do.
5. **A misspelt setting in `.ctx/sources.json` was passed over** (`"project"` for `"projects"`: nothing was read and
   nothing was said). An unknown setting, a list entry that is not a key, and a wrong kind of value are errors that
   name the setting and what was meant.
6. **Documentation of commands.** `help retrieve` names `memory`. The advice to install the .NET reader names the
   version (`dotnet tool install -g Contexus --version …`): without it NuGet finds no preview.
7. A reply for an account that holds no document of the chosen scopes says so, and that this is not a statement
   about the source.

## Smaller replies, fewer calls

Measured on the 28 recorded sessions of the preview.4 validation: 71 of 116 Contexus calls were `evidence`, asked
one section at a time, because a reply named a document's sections and never said what they say; and every request
of the agent carries about 34,000 tokens of its own instructions whatever tools it has, so each extra round costs
that again.

- A section of a document is given with the start of what it says (up to 700 characters, and how many follow). For
  the document asked about the text comes first; for the others it is given while the budget has room, and never in
  place of a fact.
- `evidence ids=a,b,c` gives several in one call.
- A document's address is written once in a reply; the cautions about several documents and about a document older
  than the code are a short mark on the line and one note; the same fact is not given twice; the id of a tie is 16
  characters (it was both full names).
- Code tied to an issue only because a commit naming the issue changed its file is given, and no longer followed
  into its users and tests.
- `memory` gives sections, versions and recorded changes for the documents asked about. Others that only speak
  about the same code get their ties and one note saying how to ask about them. A section of another document that
  links to the one asked about comes with what it says.
- The `budget` parameter and the server's instructions say to leave the budget out at first. In the recorded
  sessions agents asked for 6,000 tokens or more in most calls, and a reply fills what it is given.

## Automatic sync, when you say so

- `sources sign-in` asks once, after the sign-in, whether documents are synced by themselves before a question
  Only a typed yes turns it on: Enter alone turns nothing on and writes nothing. A typed answer is written into `.ctx/sources.json` as `"sync": { "auto": true }` or `false`.
  `--auto-sync` and `--no-auto-sync` say it with the command, for where nobody can be asked.
- A file that already states `sync.auto` is never asked about and never changed. A file that does not state it stays
  off until you answer: a repository set up with preview.4 syncs as it did.
- With it on, a question syncs only what is older than `freshness_minutes`. Inside that time Atlassian is not asked,
  and the reply says the documents are as last read.
- Several questions at once start one sync. The others read nothing and say that one is running. In preview.4 such
  a reply said "synced now" although its own sync had not run.
- A sync that failed is tried again after `freshness_minutes`, not before every question.
- Two syncs started in the same instant could both run: the second read the lock in the moment before the first
  had written its process id, took it for abandoned and took it over. It now waits that moment out.

## Changed behaviour to know about

- `sources sync --auto` ends with status 4 when another sync is running (it ended with 0).

- `sources sign-in` ends with status 1 when the grant is incomplete (the sign-in is kept).
- A `sources.json` that preview.4 accepted with an unknown or misspelt setting is now refused, with the reason.
- The ids of document ties (`f:t:…`) changed form. They were never stable between versions of the documents.
- The store's layout number is 3. Preview.4 opening a store that preview.5 has synced derives its own layout again
  and works; preview.5 then takes it over again. Running both versions against one store is not advised.
