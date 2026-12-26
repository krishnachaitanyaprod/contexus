# 1.0.0-preview.7: release readiness

2026-12-25, with the CI results added on 2026-12-26. Branch `hardening-p6`, pushed with the owner's approval; CI ran on
Linux and Windows (run 51871026001, commit 238476f, all eight jobs green). Nothing is published.

## Verdict

Ready for a controlled pilot. Every required check passes on macOS, on Linux and on Windows, the security scenarios
included, with both installed packages on each. No defect of the product was found by CI. The first CI run
(51869538745) failed on two faults of the checks themselves, which were corrected: a hardening test left a store
open, which Windows does not delete, and the new security script ran out of stack building one request.

**The final security check, the Windows document store, failed and is corrected.** On Windows the product set no
access list: it relied on the user's profile, where the store is kept by default, being private. A store in a folder
set with `CONTEXUS_HOME` outside the profile took that folder's list, and in a folder every account may read, other
accounts could open the store (documents and their history), the journal SQLite writes beside it, and the sign-in
files. The account's folder now gets a list of its own: this user, the system and the administrators, nothing taken
from the folder above; every file in it takes that list. A new test, on Windows only, makes the folder under
`C:\Users\Public` as an earlier version would have, opens the store, writes history inside a transaction so that
the journal exists, and reads the access list of the folder and of each file. Without the correction it fails (run
51873746204); with it, it passes (run 51873745727). What it checks is the list Windows keeps, by SID; no second
account was signed in to try a read. The system and administrators cannot be kept out of a file on Windows.

Still not checked on Windows, because the tests are written for POSIX and are skipped there: a folder that cannot be
written, a lock taken over from an ended process, and the test of links inside `.ctx` (the security check does test
a link in place of `.ctx` on Windows, and it is refused).

## What changed since preview.6

Three rounds, all on this branch. No new language, integration, tool or store layout.

| Round | Commit | What |
|---|---|---|
| 1 | 90dd2c7 | Eleven defects found with the published packages: two security, one out-of-memory, routes of two project shapes, a restore not seen, replies that did not say what they could not follow |
| 2 | 9254d13 | Table reads and writes for common Prisma and Mongoose patterns, two more Express shapes, two ASP.NET routes, three new gaps, the first question on a large store 173 s → 99 s |
| 3 | this one | Release preparation: the note every answer carries, one more correction, the documents, the version |

Round 3 in full:

1. **Every answer about what code does says it is not everything.** `slice`, `impact` and `context` (and `show` and
   `brief` on the command line) end with one sentence: this is what the reader found; something written in a way
   the reader does not follow can be missing with no "unresolved" line. The instructions the server gives the agent
   say the same. Before, an answer with nothing unresolved read as complete.
2. **One correction, found while checking the limits page.** In a `Program.cs` of minimal-API routes, a row changed
   and saved in one route was not recorded as a write when another route of the file called `Update` on the same
   table. Each route's lambda is now taken by itself. The test fails on the earlier code. The six .NET repositories
   of the evaluation were read again: no score changed.
3. **One test corrected, not weakened.** A hardening test passed a 200,000-character argument, which Linux and
   Windows refuse before the program starts. It now passes 60,000, still above the limit the test is about, and
   checks the sentence the product answers.
4. **`reader-gaps.md` reconciled.** About fifty of its statements were run on small projects. Ten were wrong or imprecise
   and are corrected; five of them understated what is read (`exports.a = helper`, calls through an object of
   functions, a route's middleware as a caller, MediatR notifications and domain events, a prefix written as text
   with a value in it). The sections on tests, package versions, review and paths were not run again, and the page
   says so.
5. **Accuracy and limits written down** in both READMEs and in "Measured accuracy and tested limits" in
   `details.md`. The sentence "What it cannot work out is listed in `.ctx/gaps.md`, so nobody has to guess" was
   an overstatement and is replaced.

## Validation of the final packages

The tree was copied, packed from the copy, and the packed files were installed and used. Hashes of what was tested:
npm `8b5108c4…101ba0`, NuGet `817c17ad…0329a1` (SHA-256). The files to publish are packed again from the
commit that is tagged and checked the same way before they are attached to the release; the release workflow
publishes those files and builds nothing.

| Check | macOS 27, Apple silicon | Linux arm64 container | Windows |
|---|---|---|---|
| JavaScript suite | 292 of 292 | 290 pass, 2 skipped by design (container); CI, Node.js 22 and 24: green | CI, Node.js 22 and 24: 286 pass, 6 skipped by design, 0 fail |
| .NET suite, .NET 8 build | 254 of 254 | 254 of 254 (container and CI) | CI: 254 of 254 |
| .NET suite, .NET 10 build | 254 of 254 | 254 of 254 (container and CI) | CI: 254 of 254 |
| Install check: contents, each package alone, both, documents through the installed programs, `-g` | passed | passed (container and CI) | CI: passed (the document tests through the installed programs are not run on Windows) |
| Upgrade of each package from the published preview.6, a store written by it read again | passed | CI: passed | CI: passed |
| Clean machines: Node.js 24 and 22 without .NET; .NET SDK 10 and 8 without Node.js; network off after install | | passed (SDK 8 by hand) | |
| Security scenarios with the installed npm package and with the installed NuGet package (`scripts/security-check.sh`, 21 checks each) | 21 of 21, twice | CI: 21 of 21, twice | CI: 21 of 21, twice |
| Known advisories in dependencies | none | | |
| `npm publish --dry-run` | 72 files, 378 kB; nothing sent | | |

The security scenarios were first run from the sandbox (18 checks) and are now `scripts/security-check.sh` in the
repository, so that CI runs them on Linux and Windows; the script adds two planted values and three checks. Each
is run with the installed programs: 17 planted values (keys, a private key over several
lines, a card number, passwords, a `.env` file) are in no file under `.ctx` and in no reply; forged tool output and
instructions written in code appear only as quoted data; a file name that is a shell command runs nothing; `link`
refuses `/` and `..` at once; a link in place of `.ctx` is refused and nothing is written through it; 59 malformed
or hostile MCP requests each get a JSON reply and the server ends by itself; a folder outside the repository is
not opened.

Not repeated in this round, and unchanged code since they were run in rounds 1 and 2: reads stopped at early, middle
and late moments; two commands at once; the four large repositories; Jira and Confluence on the real test site.

## Measured accuracy

Keys written from the source of 19 public repositories before the product was asked.

| | The 10 used for corrections | The 9 read afterwards |
|---|---|---|
| Routes found | 182 of 227 (80%) | 209 of 229 (91%) |
| Table reads found, per route | 145 of 215 (67%) | 168 of 186 (90%) |
| Table writes found, per route | 91 of 143 (64%) | 97 of 102 (95%) |
| Callers of a named function (15 repositories) | 147 of 170 | 98 of 99 |

How to read it: a found route cites the right file and line (179 of 182). Wrong table claims are rare (1 in the
first two sets; in the third, 2 marked `possible`). What is missing is the weak side: four of the first ten
repositories give almost no tables, because their handlers are reached in a way the reader does not follow. The
frameworks in the sample are named in `details.md`; for the others the READMEs list, nothing was measured on real
repositories.

## Limits the pilot should be told

- Repositories under about 10,000 source files, on a machine with 16 GB. Larger ones are read (up to 45,547 files
  tried), slowly: 18 to 30 minutes, and the first question after it over a minute and up to 7.5 GB.
- .NET repositories restored, and git submodules present, before the first read.
- An answer is what the reader found. The answer says so; `reader-gaps.md` lists what is known to be missing.
- Jira and Confluence Cloud only. Changes on the Atlassian side were tested against a stand-in server only.
- Nothing is printed while a long read runs.

## Known and not corrected

Absent with nothing said: Mongoose `populate`; TypeORM eager relations and joins; rows saved through `req.user`;
an EF Core child collection changed through its parent and saved without `Update`; routes `MapIdentityApi`
generates; a `Map` of functions called by name; React Router routes listed by hand with their files outside
`app/routes`; handlers given by name on an Express app under an unusual parameter name. None is a security,
data-loss, crash or hang defect. Each would be a reader change of its own and was left for after the pilot.

Low severity, from round 1 and unchanged: a repository deleted from disk keeps its claim on documents until
sign-out; no progress output; a line of a route's middleware can be listed twice.

## Before publication, in order

1. Done: `hardening-p6` pushed with approval. 2. Done: CI green on 238476f (run 51871026001), and again on the
   commit with the Windows correction, which is the one released.
3. Merge to `main` with the same tree, tag.
4. The release workflow, as for preview.6 (`release-automation.md`): NuGet, npm, then the MCP Registry.
5. After it: installs checked from the public feeds, preview.6 marked superseded. Changes on npm are typed by
   the owner.

## Published on 2026-12-26

- CI on the released source: run 51874208886 on `ff1c6f9`, all eight jobs green. The Linux install job passed on its
  fourth attempt: three attempts stopped in the document tests run through the installed `contexus-dotnet`, each time
  with "could not listen on localhost:<port>: address already in use". The tests take a port between 34000 and 36000
  at random, which on Linux is inside the range the system gives to outgoing connections. A weakness of the test, on
  Linux only; the code it tests is unchanged since the run that passed before it. Not corrected in this release.
- `main` is the merge `47ce336`, whose tree is the tree of `ff1c6f9` (`c98a9756`); the tag `v1.0.0-preview.7` is on it.
  The two files were packed from that commit, passed the install check with the upgrade of each package from
  1.0.0-preview.6 and the security check (42 of 42) on macOS, and are attached to the GitHub release with `SHA256SUMS`:
  npm `2542ae2e…512f03`, NuGet `047732c0…92540a`. The merge and the tag started no CI run.
- Release workflow: run 51876803638 (nuget.org and npm, through Trusted Publishing, npm tag `latest`), run 51877621254
  (MCP Registry: 1.0.0-preview.7 active and latest). The file npm serves has the SHA-256 written above; nuget.org
  signs its file, so that one differs by the signature.
- From the public registries, in an empty folder: `contexus@latest` is 1.0.0-preview.7 and `Contexus` 1.0.0-preview.7
  installs as `contexus-dotnet`; each read a small repository and answered `initialize`, `tools/list`, `status` and
  `impact` over MCP.
- 1.0.0-preview.6 is marked: deprecated in the MCP Registry with the reasons (run 51877702409), its GitHub release
  titled superseded with the reasons first, its release notes the same. Left for the owner: the deprecation on
  nuget.org (in the browser) and on npm, and the npm tag `next`, which still names 1.0.0-preview.6.
