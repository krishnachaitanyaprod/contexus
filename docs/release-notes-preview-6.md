# Contexus 1.0.0-preview.6

Superseded by 1.0.0-preview.7 ([release-notes-preview-7.md](release-notes-preview-7.md)) for its security defects: a
private key written over several lines was shown in answers, `link` read any folder named in `.ctx/services.txt`,
and the store of Jira and Confluence documents could be read by other accounts of the machine.

Released on 2026-12-25. Both packages (`contexus` on npm, `Contexus` on NuGet)
are 1.0.0-preview.6 and are released as a pair. It supersedes 1.0.0-preview.5.

A corrective release from a break test of preview.5: code written in unusual ways, broken files, folders that cannot
be written, and input a coding agent should not send. Preview.5 gave wrong answers as facts in several of these
cases. The rule this release restores: what the reader cannot follow is said as a gap, never as "nothing". No new
language, integration or tool.

## Wrong answers that are now right, or said as a gap

1. **A function loaded with `import()` had no callers.** `const { f } = await import('./x')`,
   `const m = await import('./x'); m.f()` and `import('./x').then(m => m.f())` are followed, as `require` was.
2. **Routes registered from a table or in a loop were missing** (`for (const t of table) app[t.method](t.path, t.h)`).
   Each row is a route. When the method or the path is worked out only when the program runs, a gap says so.
3. **A Fastify plugin registered with `register(import('./plugin'), { prefix })` had no routes.** It has, with the prefix.
4. **A Prisma model named by a string or a constant wrote no table** (`prisma['refund'].create`, `prisma[tbl].update`).
   The table is recorded; a name known only when the program runs is a gap.
5. **An event sent through a small wrapper stopped the flow** (`emit('order.placed')` where `emit` calls
   `bus.emit(name)`). The wrapper is seen for what it is, and the listener is reached.
6. **A file with a syntax error lost what came after the error, with "0 gaps".** The file is a gap that names the line.
   What comes after the error may still be missing: the gap says so.
7. **A missing or unreadable `schema.prisma`, a `package.json` that is not JSON, and binary data in a `.ts` file were
   passed over in silence.** Each is a gap.
8. **"Nothing in the application calls X" was said alone.** When files were left out, had syntax errors, or members
   were called by a name chosen when the program runs, the answer says how many and that a call may be there.

## One bad file or folder no longer stops or hangs the tool

9. A file nested too deeply to read (60,000 chained `+`) ended the read with an error, in JavaScript and in C#. It is
   left out with a gap and the rest is read. A file that cannot be opened is left out with a gap too.
10. A `.ctx` folder that cannot be written made `init` wait for ever; an empty leftover `.ctx/reading.lock` made `index`
    wait for ever. The first is said at once. The second is taken over after three seconds. No wait for another read
    is longer than 20 minutes (`CONTEXUS_LOCK_WAIT_SECONDS`); then the command stops and names the process.
11. Stopping `contexus index` left its second process running. It ends with the first.
12. `.ctx` as a file, a repository folder that cannot be written, and an empty `store.db` gave a stack trace or
    "no such table". Each gives a sentence that says what is wrong and what to do.

## Secrets and forged text

13. **`evidence` and `code` showed lines of code as they are, with keys and personal data.** The lines shown are
    masked the way the pages are, and the reply says how many values were masked. The files are not changed.
14. **A card number in a route or an address was written to the pages and the store.** Card numbers (checked by their
    check digit), e-mail addresses and known key shapes are masked in names too, in both readers.
15. **A route path with line breaks in it could forge part of a tool reply.** A name is always one line.
16. The README said only the names of settings are copied. That is true of `.env` files. For .NET settings files a
    value that is not a secret is shown, and the README now says so.

## The MCP server

17. Wrong input is an error that names the parameter: a number where text is asked for, `budget=abc`, `budget=-5`,
    `format=xml`. A list of requests in one line is answered as a list; `null` and `42` are answered as invalid.
18. `repo` opened any folder on the machine. It opens the server's own repository, the services listed in
    `.ctx/services.txt`, and folders named in `CONTEXUS_ALLOW_REPOS`.
19. An untracked file that had been read made every reply say the code changed, while `status` said it had not. The
    two agree. A new `appsettings.Development.json` (or another settings file) is a change for the .NET reader.
20. When the code changed, a tool's reply says so and the code is read again in the background for the next question.
    The tools themselves stay read-only: they never write while answering.

## Links and locks

27. **A link in place of `.ctx` made `index` write outside the repository** (git keeps links, so a repository can
    carry one): pages were written over the files where the link pointed, and a link in place of `store.db` answered
    from another repository's facts. Nothing is read or written through a link at `.ctx` or inside it; the command
    says which link and stops. A services list that names `/` or `..` no longer opens every store under it: a listed
    service is the one repository at that folder.
28. **A read that took longer than ten minutes could have its lock taken by another command.** A lock whose process
    is running is never taken over, however old. One whose process has ended is taken over at once, and commands that
    find it together remove it one at a time, so the second cannot remove the lock the first has just taken.

## Smaller and cheaper

21. The list of tools is 10.9 KB (was 22.8 KB): shared parameters are described once in the server's instructions, and
    the parameters for documents appear only when `.ctx/sources.json` exists. The instructions are 2,873 characters
    (were 3,482). "Not found" is a reply of about 160 characters (was 640). The closing line is printed only when a
    reply holds handles.
22. The NuGet package carries the shared core once (it was packed for each target framework) and SQLite for the
    platforms the .NET SDK is offered on: Linux x64, arm64, arm and musl x64 and arm64; macOS x64 and arm64; Windows x64,
    arm64 and x86. Its description says it needs Node.js 22.13 or newer.
23. The npm package's built files carry no comments, and its page on npm links to the repository and its README.

## Setup

24. **`init --agent claude-code` run through `npx` wrote `"command": "contexus"`, which could not start.** Run through
    `npx`, `pnpm dlx`, `yarn dlx`, `bunx` or `dnx`, `init` writes and prints the entry for that runner with this
    version (`npx -y contexus@1.0.0-preview.6 mcp`).
25. `link` saved any text to `.ctx/services.txt`. It adds a folder that exists or an https or ssh git address, and
    refuses anything else. A call to a host that names another service is matched as **possible**, with the host.
26. `contexus-dotnet help` says `contexus-dotnet` in its usage and examples.

## Kept as it is, on purpose

- A thing that is not found is a reply, not an error (`isError` is false): the agent asked a valid question and the
  answer is "not in the store". Wrong input is an error.
- The command line keeps its own words (`flow`, `callers`, `show`, `find`, `brief`) beside the tools' words
  (`slice`, `impact`, `neighbours`, `resolve`, `context`): the first are for a person and print prose, the second
  are for an agent. `contexus help retrieve` lists the tools.
- TypeScript is one exact version (6.0.3): the reader's results depend on the compiler, and the same code must read
  the same on every machine.
- The NuGet package keeps both .NET 8 and .NET 10 builds: each reads with the compiler of its SDK.

## Not reproduced

- BullMQ queues and workers: `new Queue('mail')`, `mail.add('welcome')` and `new Worker('mail', …)` are recorded
  without `node_modules` in our test. If you have the file that was not, it is a new case.
- The C# `InsufficientExecutionStackException`: three deep files did not raise it here (one took 45 s). The depth
  guard is in place for C# all the same, and that file now reads in 2 s with a gap.

## Checks

JavaScript: 276 tests of 276. .NET: 251 of 251 on .NET 8 and on .NET 10. Fifteen of the JavaScript tests and two of
the .NET tests are new, from the break test (`js/test/break.test.js`, `test/Ctx.Tests/BreakTests.cs`).

Documents on upgrade: the code that keeps Jira and Confluence documents is the same as in preview.5. A store written
by the earlier versions (13 documents, 23 versions, 47 syncs) was opened and asked by this version, now and at a past
time; every row of every table was the same afterwards.
