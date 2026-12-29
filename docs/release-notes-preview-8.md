# Contexus 1.0.0-preview.8

Released on 2026-12-28. Both packages (`contexus` on npm, `Contexus` on NuGet)
are 1.0.0-preview.8 and are released as a pair. It supersedes 1.0.0-preview.7.

Six groups of corrections since preview.7: answers that hold when the folder or the history is unusual, replies an
agent can use with fewer calls, .NET facts that were wrong or missing, a short answer to "where is this message
consumed?", two answers that were wrong in a checkout git wrote with CR LF line endings, and a question that was slow where
one piece of code makes very many calls. No new tool, command, language or integration. No tool, parameter, command or flag was removed.

## Upgrade if you use preview.7

Nothing has to be done for answers to keep working: a store, a `boundary.json` and a `links.json` written by
preview.7 are read as they are, and every reply from such a store says it was written by another build.

To get what is new, read again and link again:

1. **`contexus index` in every repository.** The first `index` after the upgrade reads the code again and says
   why. Until then a store holds what preview.7 read: `~` where a home folder is now `[home folder]`, no
   registrations, no table schemas from migrations, no columns from the model configuration.
2. **`contexus link` in every repository that lists services, after the services it lists were indexed.** Links
   are copied from the other repositories' `boundary.json` when `link` runs. Until both steps are done:
   - where a handler is registered reads "not recorded";
   - the comparison of a request's fields with what a .NET route takes is left out for that route, with no
     notice. It is not wrong, it is absent.
3. **If `.ctx` is committed**, commit it again after the two steps, so that others get the new files.

A machine with the .NET reader installed needs both packages upgraded: a reader and a core of different versions
are not run together.

## Security and privacy

1. **What a document says is given as data in every reply.** Text of a Jira issue or a Confluence page could put a
   line into a reply that read as a note of the reply itself, or hide and reorder what was shown (carriage returns,
   escape sequences, marks of direction). Every line of a document is now after a bar, names a document gives are in
   quotes, and control characters are taken out, in text and in JSON.
2. **A site's folder and the file that names its account are for this user only** (0700 and 0600 on macOS and
   Linux). An existing install is corrected by its next command. Windows is unchanged.
3. **A person's home folder in a path is shown as `[home folder]`**, not `~`, and the reply says the mark is not
   the code's text. Agents took `~` for what the code writes.
4. **The id of an Entity Framework migration is not masked as a card number.** Only fourteen digits that are a
   date and time, straight before `_` and a letter, are kept; a token written after such an id is still masked.

## Answers that hold in unusual folders and histories

5. **A folder with documents configured and no code read is answered from its documents alone**, and says the code
   was not read.
6. **`documents=false` does nothing with the documents for that question**, including the sync. With 20,000
   documents such a question took as long as one with documents.
7. **An issue is given beside a function only when a commit that names it changed that function's lines.** Before,
   every function of the file got it. In a shallow clone the commit the clone stops at ties nothing; commits listed
   in `.git-blame-ignore-revs` are passed over; where git cannot say, the tie is given as possible, with why.
8. **A name in a document that fits one thing in the code is a possible tie**, unless the document points at the
   same code another way.
9. **What is read, what `status` calls changed and what the tools call changed are one rule.** Vendor and build
   folders no longer count as changes; project and settings files do.
10. **A store read with `--build` is never replaced by a read in the background.** The reply says to run
    `contexus index --build`.
11. **`contexus index` no longer reads again on every run when code was left unread because its reader is not
    installed.** It reads once the reader is there.
12. **`status` says when the tools answer from a kept revision** and not from the store it describes.

## Replies an agent can use with fewer calls

13. **`evidence id=<file>:<line>` gives the lines asked for.** It gave the top of the declaration that holds the
    line. A declaration is given 60 lines at a time; a range of lines is given as asked.
14. **History of a file is taken from git, with each commit's own date and offset.** In JSON a commit's statement
    keeps the UTC day it had, and the commit's own date is a new field, `when`.
15. **Compare with the working folder reads the folder once for each state of it** (27 s a call before, on a
    repository of 1,100 files).
16. **Many facts of one relation at one thing are given as names with their lines**, with the count: a file that
    imports 282 others, a helper called from 945 places.
17. **What a file imports is given beside a call the reader could not follow**; a long list by its first 40.
18. **A session is told the revision and the standing caution in full once, and in a line after.** Nothing a reply
    warns of is shortened.
19. **The server's instructions say which questions are for its facts and which for the agent's own tools.**

## .NET code that was read wrongly or not at all

20. **A route asked by its verb and path is the route of exactly that key**, before a route whose name only holds
    what was typed.
21. **A request to the root of a host** (`GetAsync("https://status.internal/")`) is no longer a gap that says the
    address is not in the code. Both readers.
22. **Fields of a request are compared with the class its body is read into**, and not with every class the
    handler uses.
23. **A table has the schema its migration or its context gives it.**
24. **`FindAsync<T>(id)` and `Find<T>(id)` on a context are a read of the table of T.**
25. **A MediatR pipeline behaviour registered by `AddOpenBehavior`, `AddBehavior` or through the service
    collection is in the wiring**, with its order only where the code settles it.
26. **A column named by `Property(...)` in the model configuration is a column of the table**, with
    `HasColumnName`, `HasMaxLength` and `IsRequired`.

## Where a message is consumed

27. **Where a handler is registered for a message is a fact of its own, at the line of the call**, also inside a
    chain of registrations: `AddSubscription<Event, Handler>()`, `Subscribe`, and MassTransit's `AddConsumer`,
    `Consumer` and `ConfigureConsumer` with type arguments. A line that only names the two classes is not a
    registration.
28. **`contexus link` carries the registration into the repository that sends the message.**
29. **`neighbours entity=<message> relations=consumes direction=in` answers "where is this consumed?"** from the
    sending repository's own files: each consumer with its handler, where it is registered and what its context
    is of, and once how sure the match is. About 475 tokens for an event with three consumers, where `impact`
    gives 1,800. `impact` is whole, as before, with the registration beside each handler.

## Checkouts with CR LF line endings

Git for Windows writes files with CR LF endings by default (`core.autocrlf=true`), and a `.gitattributes` can ask
for them anywhere. Both of these were wrong in 1.0.0-preview.7 too; CI on Windows found them.

30. **A line of code that names an issue is found in a file with CR LF endings.** Such a line was dropped, so an
    issue named in a comment was not tied to the code there.
31. **Back on a branch that was read before, the kept revision is current.** Its files were compared with the
    commit's as git stores them (LF) and were called changed in a checkout with CR LF endings, so the reply said
    stale and showed no source. A file is now compared also as git writes it out, by `core.autocrlf`, `core.eol`
    and the `text` and `eol` attributes of the file; no filter is run. A file that really differs is still said to
    differ. Nothing stored changes: stores and kept revisions written before are used as they are.

## Speed

32. **Asked who uses a function, the store is asked once for what each caller does.** It was asked once for each
    call, with the statement made anew each time: with 210,000 connections from one module into one function,
    210,001 times for the same answer. On that store the first question went from 14.0 s to 6.1 s on a Mac and a
    second one from 12.6 s to 4.7 s, with less memory (1,450 MB to 1,320 MB at the peak). Replies are the same,
    byte for byte: 1,248 questions to the stores of ten services and two fixtures, asked of the build before and
    this one. In preview.7 too; CI on Windows ran into the test's limit of 60 s with it.

## Changes to notice

- `neighbours` with no relations named now also lists consumers in other repositories.
- `evidence id=<file>:<line>` gives other lines than before (13).
- Text replies after the first of a session start and end with a line each (18).
- JSON gains fields and loses none: `when`, `document_names`, `revision.code`, and in `other_repository`
  `registered`, `registered_more`, `registrations_recorded`, `inferred`. `status` JSON gains `code`, `documents`,
  `tools_answer_from`.
- `boundary.json` and `links.json` stay format 1 and gain fields; the store's schema is unchanged.

## Known limits

- Registrations are read in .NET code only. One written with `typeof(...)`, or handlers found by scanning an
  assembly, are not read and show as "none seen there". The MassTransit forms are tested against a stand-in, not
  the package.
- A consumer in another repository is matched by the name of the message class and is given as a possible match
  when each repository has its own copy of the class.
- Assembly-scanned validators are not read.
- `history=true` is slow on a large repository (about 10 s warm).
- A thing with very many connections is still read whole: with 210,000 connections into one function the first
  question takes 6 s on a Mac (32), and about 1.3 GB of memory, as before.
- A file whose endings are made by a filter of its own (not by `core.autocrlf`, `core.eol`, `text` or `eol`) is
  compared as the commit has it: back on a branch read before, such a file can be called changed.

## Checked

The implementation was validated at commit 6be223c (1b18950 since the history was rewritten to take a key-shaped
test value out, which changed two lines of tests). After it: the version, the READMEs, the CI upgrade check and
these documents (a4c372d); the two corrections for CR LF endings with their tests (8aa982e to ec51e2b), on which
CI was green; and the correction for speed with its test (f636fc8, fcb279a). The commit after those changes this
file and the checklist only (a97daab, the commit of the release); CI on it was green on all eight jobs.

| Check | Result |
|---|---|
| CI on Linux and Windows, run 52424428088 on ec51e2b: .NET 8 and 10, Node.js 22 and 24, install check with the upgrade of each package from 1.0.0-preview.7, security scenarios | all eight jobs green |
| CI, run 52435980228 on main at 3344612 (documents only after ec51e2b) | seven of eight green; Node.js 22 on Windows ran into the 60 s of the large store's first question (32), which Node.js 24 on Windows passed at 55 s |
| CI, run 52443513784 on main at a97daab, the commit of the release (with the correction for speed, 32) | all eight jobs green: .NET 8 and 10 on Linux and Windows, Node.js 22 and 24 on Linux and Windows, install check on Linux and Windows |
| Core and JavaScript reader, macOS, Node.js 24, with the reader built, on fcb279a | 402 passed, 1 skipped by design; the large store's test 8.8 s |
| .NET reader, macOS, on fcb279a | 283 of 283 for the .NET 8 build and for the .NET 10 build |
| Install check, both packages, upgrade of each from the published 1.0.0-preview.7, on fcb279a | passed |
| Security scenarios on the installed programs, on fcb279a | 54 of 54 |
| The same replies from the build before the correction for speed and after it | 1,248 of 1,248 questions |
| A code store and a document store written by 1.0.0-preview.7, asked by this build before and after a read, and by preview.7 again; the MCP tools and their parameters of both (at 3344612) | 21 of 21: the same rows and schema in the document store throughout, the same ten tools, no parameter removed, retyped, newly required or added |
| The suite in a checkout git wrote with CR LF endings (`core.autocrlf=true`), and with `TZ=UTC`, on ec51e2b | 395 passed, 6 skipped by design; 400 passed, 1 skipped by design |
| Core and JavaScript reader, macOS, Node.js 22.13.0, clean copy of 6be223c | 394 passed, 1 skipped by design |
| Linux arm64 container, .NET 8 and .NET 10 and Node.js 24, clean copy of a4c372d, core built first | 283 of 283 on each; 392 passed, 3 skipped by design |
| Machines with one runtime (`node:24`, `node:22`, `sdk:10.0`), no network after the install, on a4c372d | passed |
| `npm audit --omit=dev`, `dotnet list package --vulnerable` (at 3344612; no dependency changed since preview.7) | no known advisory |
| Package sizes | npm 393 kB (73 files), NuGet 39.1 MB (324 files) |

macOS is checked on one Mac (Apple silicon), not in CI. More in [release-checklist.md](release-checklist.md).
