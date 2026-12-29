# Contexus 1.0.0-preview.7

Superseded by 1.0.0-preview.8 ([release-notes-preview-8.md](release-notes-preview-8.md)), which is the current
version. Preview.7 is not deprecated and keeps working; what it wrote is read by preview.8 as it is.

Released on 2026-12-26. Both packages (`contexus` on npm, `Contexus` on NuGet) are
1.0.0-preview.7 and are released as a pair. It supersedes 1.0.0-preview.6.

A hardening release. The published preview.6 packages were tested in a sandbox as a stranger would use them:
install and upgrade, large repositories, stopped reads, hostile content, and 19 public repositories read against
answer keys written from their source. What that found is corrected here. No new language, integration or tool.
The whole account is in [hardening-preview-6.md](hardening-preview-6.md).

## Upgrade if you use preview.6

Two of the corrections are security corrections (1 and 2). A store written by preview.6 is read again by the first
`index` after the upgrade, which says so.

## Security

1. **A private key written over several lines was shown in answers.** Only its first line was masked in the lines
   of code an answer shows. The whole key is masked.
2. **`link` read any folder named in `.ctx/services.txt` as code.** That file can be committed, so a repository
   could name `/` or `..` and make `link` walk the disk for minutes. A listed folder is read only when it is one
   service; anything else is refused with a sentence.
3. **The store of Jira and Confluence documents could be read by other accounts of the machine** (the sign-in itself
   could not). The store and its folder are for the user only; an existing store is corrected when it is next opened.
   On Windows the folder relied on the user's profile being private, which a folder set with `CONTEXUS_HOME` outside
   the profile is not: there, other accounts could open the store, its history and the sign-in. The folder now has
   an access list of its own (this user, the system, the administrators) and takes nothing from the folder above.

## Large repositories

4. **The first question about a very large store ended with "out of memory"** (n8n, 31,302 files, a 2.6 GB store).
   A question about a store over 512 MB gets the memory a read gets, and keeping the first revision of a large store
   builds its indexes once: 99 seconds for that store, then about 5 seconds a question.

## Code that was read wrongly or not at all

5. **Express routes on an app handed to a function** (`module.exports = app => { app.get(...) }`), under any
   parameter name, also when the app is handed over only to mount a router, and with handlers exported through a
   wrapper. One repository went from 1 of 8 routes to 8 of 8.
6. **React Router routes in nested folders** (`react-router-auto-routes`) were not routes. They are; a routes file
   written another way is a gap.
7. **Prisma: only the first table of a query was recorded.** Tables reached through `include`, `select`, `_count`
   and nested writes in `data` are recorded. An `include` that is not written in the code is a gap.
8. **Mongoose: models behind an index file or made by a function, schema statics and methods, and rows a helper
   gives back** were not tied to their collection. They are. A static whose code is not in the repository (a
   plugin's) is a gap.
9. **ASP.NET: `MapHealthChecks` and YARP `MapForwarder` were not routes.** They are.
10. **ASP.NET minimal APIs: a row changed and saved in one route was not a write when another route of the same
    file called `Update` on that table.** Each route's lambda is now taken by itself.
11. **A `dotnet restore` made after a read was not seen as a change**, so a thin read of an unrestored clone was
    kept as up to date. It is seen; the read also says when packages could not be found.

## Saying what is not known

12. **An answer with nothing unresolved read as the whole truth.** It is not: code written in a way the reader
    does not follow leaves no gap. Every `slice`, `impact` and `context` reply, and `show`, now says that it is what
    the reader found and not everything the code does. The server's instructions to the agent say the same.
13. `flow` and `slice` say when a route's handler could not be followed, and no longer give the code that registers
    the route as what the route does.
14. Express `app.param(...)` is a gap: what it checks is not added to the routes.
15. A reply made from a store that another build wrote says so, as `status` does. A damaged history store and a
    store missing a table are said in a sentence with what to do.
16. The READMEs and [details.md](details.md) give the measured accuracy and the limits the product was tested
    within. [reader-gaps.md](reader-gaps.md) was run again line by line for the sections it names, and corrected.

## Measured, not promised

Against keys written from the source of 19 public repositories: 80% of routes and about two thirds of table reads
and writes on the ten repositories used for corrections; 91% of routes, 90% of table reads and 95% of table writes
on the nine read afterwards. Per repository the result runs from nothing to everything. See "Measured accuracy and
tested limits" in [details.md](details.md).

## Known and not corrected

- Not read, and not said: Mongoose `populate`, TypeORM eager relations and joins, rows saved through `req.user`,
  an EF Core child collection changed through its parent and saved without `Update`, routes `MapIdentityApi`
  generates, a `Map` of functions called by name.
- A missing git submodule or an unrestored clone leaves .NET routes without prefix and tables. The read says so; the
  routes do not.
- The first question after reading a repository of tens of thousands of files takes over a minute and several GB.
- Nothing is printed while a long read runs.
- Changes made on the Atlassian side (a new or closed story, a deleted page, access removed) were tested against a
  stand-in server only.

## Checks

On macOS 27 (Apple silicon), in a Linux arm64 container, and in CI on Linux and Windows (run 51871026001); see
[preview-7-readiness.md](preview-7-readiness.md):

- JavaScript: 292 tests of 292 on macOS, and one more that runs on Windows only; on Linux 290 pass and 2 are skipped by design (one needs a user that is not
  root, one a disk that takes `Load.ts` for `load.ts`). Sixteen are from the hardening (`js/test/hardening.test.js`).
- .NET: 254 of 254 on .NET 8 and on .NET 10, on macOS and on Linux.
- `scripts/install-check.sh` with an upgrade of each package from the published 1.0.0-preview.6: passed.
- `scripts/clean-machine-check.sh`: Node.js 24 and 22 without .NET, the .NET SDK 10 and 8 without Node.js.
- Windows, in CI: JavaScript 286 pass and 6 are skipped by design, .NET 254 of 254 on each runtime, the install check
  with the upgrade of each package from 1.0.0-preview.6.
- Windows, the document store: in a folder every account may read, the account's folder, the store with its history,
  the file SQLite writes beside it during a write and the sign-in files name this user, the system and the
  administrators and nobody else. The test fails without the correction.
- `scripts/security-check.sh`, the security scenarios of the hardening, 21 checks with each installed package, on
  macOS, Linux and Windows: all pass.
- `npm audit --omit=dev` and `dotnet list package --vulnerable --include-transitive`: no known advisory.
