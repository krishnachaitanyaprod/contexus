# Before a release

Nothing here publishes. Each line is a command to run or a thing to look at; a release is made only when a person
decides to, after all of them.

How a validated version is then sent to npm, nuget.org, the MCP Registry and GitHub is in
[release-automation.md](release-automation.md).

For 1.0.0-preview.4, what is verified, what must still be done and what ships as a known limit are in
[preview-4-release-checklist.md](preview-4-release-checklist.md).

## The same version everywhere

- `js/package.json`, `js/package-lock.json` and `src/Ctx/Ctx.csproj` name one version. `scripts/install-check.sh`
  stops when the two packages differ.
- A reader and a core of different versions are not run together, so the two packages are always released as a pair.

## Checks

| | Command | What it shows |
|---|---|---|
| Core and JavaScript reader | `cd js && npm ci && npm test` | the suite; builds first |
| .NET reader | `dotnet build src/Ctx -c Release && dotnet test test/Ctx.Tests` | the suite on .NET 8 and 10; keep the machine awake |
| The two-reader tests | they run in the JavaScript suite when `src/Ctx/bin/Release` is built | build Release first, or they are skipped |
| Packages as people get them | `OLD_NUPKG=<folder with the last package> OLD_NPM=<last npm version> scripts/install-check.sh <folder>` | contents, each alone, both, init, status, MCP, upgrade of each, both installed with `-g` under a home folder of its own and the reader found there by itself |
| Security scenarios on the installed programs | `scripts/security-check.sh <the same folder>`, after the install check | a repository meant to do harm (planted keys, text that reads as instructions, a file name that is a command, links out of it), a services list that names the disk, a link in place of `.ctx`, and the MCP server with malformed requests and folders outside the repository: 21 checks for each of the two programs. CI runs it on Linux and Windows |
| Paths as on Windows | `js/test/paths.test.js`, in the JavaScript suite | CR LF lines, folders deeper than 260 characters, no drive letter or backslash in the store, an import in another case |
| Machines with one runtime | `scripts/clean-machine-check.sh <the same folder>` (needs docker) | Node.js without .NET, .NET without Node.js, no network after the install |
| The builds in use | `contexus doctor --source .` | the installed builds are the checkout's |
| CI | `.github/workflows/ci.yml` on Linux and Windows; Node.js 22 and 24; .NET 8 and 10 | green on the commit to release |
| macOS | every line above but CI, run by hand on a Mac | not in CI, to save minutes: see "macOS" below |

## What is in the packages

`install-check.sh` fails when a package holds tests, evaluations, the sandbox, reader sources, debug symbols of
the tool, or a file that names the folder it was built in; and when a licence, notice or entry file is missing.
Sizes at 1.0.0-preview.8: npm 393 kB (73 files), NuGet 39.1 MB (324 files). Sizes at 1.0.0-preview.7: npm 378 kB (72 files), NuGet 39.0 MB (323 files). Sizes at 1.0.0-preview.6: npm 370 kB (72 files), NuGet 40.0 MB (the core is packed once, and SQLite for the common
platforms only). Sizes at 1.0.0-preview.4: npm 437 kB (71 files), NuGet 56.0 MB (519 files: two .NET builds, each with the
compiler, and the core with the TypeScript compiler). At 1.0.0-preview.3: npm 370 KB (57 files), NuGet 54.6 MB (491 files).

## macOS

macOS is validated locally, not CI-validated: CI runs Linux and Windows only. For 1.0.0-preview.3 (the commit after
5cda7f6, where only this file, `docs/details.md` and `ci.yml` changed) on one Mac (macOS 27.2, Apple silicon;
Node.js 24.14, .NET SDK 10.0.401, whose runtime ran both the .NET 8 and the .NET 10 build), on 2026-12-23:

| Check | Result |
|---|---|
| `cd js && npm ci && npm test` | 174 of 174 |
| `dotnet build src/Ctx -c Release && dotnet test test/Ctx.Tests -c Release` | 248 of 248 on .NET 8, 248 of 248 on .NET 10 |
| `npm test` again with the Release reader built, so the two-reader tests run | 174 of 174 |
| `OLD_NUPKG=… OLD_NPM=1.0.0-preview.1 scripts/install-check.sh …` | passed: contents, each alone, both, upgrade of each from 1.0.0-preview.1 (the last published), `-g` for both |
| `scripts/clean-machine-check.sh …` (docker through Colima) | passed: Node.js without .NET, .NET without Node.js, no network after the install |
| `npm publish --dry-run --tag next` | 57 files, 379.6 kB packed; nothing sent |

For 1.0.0-preview.4 (branch `preview-4`; CI passed on all eight jobs, Linux and Windows, in run 51694093730 on 61b2339 and again in run 51702172846 on 36d9436, after the merge into `main`) on the same Mac, on 2026-12-24:

| Check | Result |
|---|---|
| `cd js && npm test`, with the reader built | 249 of 249 |
| `dotnet build src/Ctx -c Release && dotnet test test/Ctx.Tests` | 249 of 249 for the .NET 8 build, 249 of 249 for the .NET 10 build; the Mac has the .NET 10 runtime only, so both ran on it |
| The same three checks in a Linux arm64 container holding Node.js 24 and the .NET SDKs 8 and 10, from the committed tree | JavaScript 248 of 248 and 1 more skipped by design; .NET 249 of 249 on each runtime; install check passed without the upgrade step |
| `OLD_NUPKG=<folder> OLD_NPM=<contexus-1.0.0-preview.3.tgz> scripts/install-check.sh …` | passed: contents, each alone, both, the document tests through each installed program, upgrade of each from 1.0.0-preview.3 (built from `milestone-1`; never published), `-g` for both |
| `npm audit --omit=dev`, `dotnet list src/Ctx package --vulnerable --include-transitive` | no known advisory |
| `scripts/clean-machine-check.sh …` | passed on `node:24` and `node:22`, `sdk:10.0`; `sdk:8.0` by hand as the image's own user (that SDK's first run fails for a user with no account in the image). A run started straight after another can find the shared folder empty in the container: run it again |
| `npm publish --dry-run --tag next` | 71 files, 437 kB packed (the size of the file the install check packed; the dry run was made before the last README change); nothing sent |
| `dotnet pack src/Ctx -c Release -o <folder>` | Contexus.1.0.0-preview.4.nupkg, 56.0 MB; not pushed |

For 1.0.0-preview.7 (branch `hardening-p6`, not pushed when this was written, so CI had not run) on the same Mac, on 2026-12-25:

| Check | Result |
|---|---|
| `cd js && npm test`, with the reader built | 292 of 292 |
| `dotnet build src/Ctx -c Release && dotnet test test/Ctx.Tests` | 254 of 254 for the .NET 8 build, 254 of 254 for the .NET 10 build (both on the .NET 10 runtime) |
| The same in a Linux arm64 container holding Node.js 24 and the .NET SDKs 8 and 10, from the tree that was packed | JavaScript 290 of 290 and 2 skipped by design; .NET 254 of 254 on each runtime, each on its own; install check passed without the upgrade step |
| `OLD_NUPKG=<folder> OLD_NPM=1.0.0-preview.6 scripts/install-check.sh …` | passed: contents, each alone, both, the document tests through each installed program, upgrade of each from the published 1.0.0-preview.6, `-g` for both |
| `scripts/clean-machine-check.sh …` | passed on `node:24` and `node:22`, `sdk:10.0`; `sdk:8.0` by hand as the image's own user |
| `scripts/security-check.sh <folder>` (the scenarios of the hardening, now in the repository; first run from the sandbox as `scripts/security-p7.sh`, 18 of 18 for each) | 21 of 21 with the npm package, 21 of 21 with the NuGet package |
| `npm audit --omit=dev`, `dotnet list src/Ctx package --vulnerable --include-transitive` | no known advisory |
| `npm publish --dry-run --tag next` | 72 files, 378.0 kB packed; nothing sent |
| The Windows document store (`js/test/hardening.test.js`, Windows only): the account's folder under a folder every account may read, the store, its journal during a write and the sign-in files | fails without the correction (run 51873746204), passes with it (run 51873745727): this user, the system and the administrators, nobody else |
| CI on Linux and Windows (run 51871026001, commit 238476f; run again on the released commit) | green: .NET 254 of 254 on each runtime on both; JavaScript on Node.js 22 and 24, on Windows 286 pass and 6 skipped by design; install check with the upgrade of each package from 1.0.0-preview.6 on both; `security-check.sh` 21 of 21 for each program on both. The run before it (51869538745) failed on a test that left a store open and on the security script itself; neither was a fault of the product |

For 1.0.0-preview.8 (branch `event-consumer-lookup`; the implementation validated at 6be223c, then the version, the READMEs, the CI upgrade check and the documents) on the same Mac, on 2026-12-27:

| Check | Result |
|---|---|
| `cd js && npm test`, with the reader built | 394 of 395, 1 skipped by design |
| The same under Node.js 22.13.0, from a clean copy of 6be223c | 394 of 395, 1 skipped by design |
| A Linux arm64 container holding Node.js 24 and the .NET SDKs 8 and 10, from a clean copy of the prepared tree, the core built first | JavaScript 392 of 395 and 3 skipped by design; .NET 283 of 283 on each runtime |
| `OLD_NUPKG=<folder> OLD_NPM=1.0.0-preview.7 scripts/install-check.sh …` | passed: contents, each alone, both, the document tests through each installed program, upgrade of each from the published 1.0.0-preview.7, `-g` for both |
| `scripts/security-check.sh <folder>` | 54 of 54 |
| `scripts/clean-machine-check.sh …` | passed on `node:24` and `node:22`, `sdk:10.0` |
| `npm audit --omit=dev`, `dotnet list src/Ctx package --vulnerable --include-transitive` (at 6be223c) | no known advisory |
| `npm publish --dry-run --tag next` | 73 files, 393.1 kB packed; nothing sent |
| CI on Linux and Windows, run 52225704038 on a4c372d | .NET and install check green on both; the four JavaScript jobs red: two tests that held a commit's date to a written offset (the CI machines are in UTC, where git writes Z), and on Windows a line naming an issue dropped in a file with CR LF endings, a test that depended on how git converts endings, a kept revision called stale, and the large store's first question past its 60 s |
| CI, run 52416424222 on 5e7b346, after the first correction (8aa982e) and the tests | six of eight green; both Windows JavaScript jobs red on one test: back on a branch read before, the kept revision was called stale (its files compared as the commit has them, LF, with files written CR LF). In 1.0.0-preview.7 too |
| CI, run 52424428088 on ec51e2b, after the second correction (6491609) and its tests | green on all eight jobs: .NET 283 of 283 on each runtime on both; JavaScript on Node.js 22 and 24 on both; install check with the upgrade of each package from 1.0.0-preview.7 on both; `security-check.sh` on both |
| On ec51e2b on the Mac, 2026-12-28: `npm test` with the reader built, and with `TZ=UTC` | 400 of 401, 1 skipped by design, each time |
| The same in a clone made with `git clone -c core.autocrlf=true`, with `GIT_CONFIG_GLOBAL` naming a file that sets `core.autocrlf=true` | 395 of 401, 6 skipped by design; without 6491609 the Windows failure is there |
| `dotnet test test/Ctx.Tests`, install check with the upgrade from 1.0.0-preview.7, `security-check.sh`, on ec51e2b | 283 of 283; passed; 54 of 54 |
| CI, run 52435980228 on main at 3344612 (documents only after ec51e2b) | seven of eight green; JavaScript on Node.js 22 on Windows red on one test: the large store's first question was stopped at its 60 s (53 s of them in `edges()`); Node.js 24 on Windows passed it at 55 s |
| On fcb279a on the Mac, after the correction for speed (f636fc8) and its test: `npm test` with the reader built; `dotnet test test/Ctx.Tests`; install check with the upgrade from 1.0.0-preview.7; `security-check.sh` | 402 of 403, 1 skipped by design; 283 of 283 on each build; passed; 54 of 54 |
| The same 1,248 questions (impact, slice, context, neighbours; JSON and text) to the stores of ten services and two fixtures, by the build of 3344612 and by fcb279a | the same replies, byte for byte |
| A code store and a document store written by the published 1.0.0-preview.7, asked by the packed 1.0.0-preview.8 before and after a read and by preview.7 again; `tools/list` of both | 21 of 21 held |
| CI, run 52443513784 on main at a97daab (f636fc8, fcb279a and documents after 3344612) | green on all eight jobs; the commit tagged `v1.0.0-preview.8` |
| The packages built from a97daab: install check with the upgrade from 1.0.0-preview.7, `security-check.sh`, the 21 compatibility checks | passed; 54 of 54; 21 of 21 |
| After publication (2026-12-28), from the public registries: `npx -y contexus@latest` and `@1.0.0-preview.8`, `dotnet tool install Contexus` with `--version` and with `--prerelease`, `dnx Contexus@1.0.0-preview.8`; a small repository read and asked `status` and `impact` over MCP by each program; the 21 compatibility checks against the published 1.0.0-preview.7; `install-check.sh` on the files the registries serve, with the upgrade of each from 1.0.0-preview.7 | each gives 1.0.0-preview.8 and answers; 21 of 21; passed. npm serves the file of `SHA256SUMS` unchanged |

The large store's first question took 46 to 60 s on a Windows CI machine against the test's 60 s (14 s on the Mac).
The time was not in reading 210,000 connections but in asking for the same few 210,001 times: `impact` asked the
store what a caller does once for each call into the function, and `edges()` in `js/src/serve/store.ts` made its
statement anew each time (8.4 of the 14 s on the Mac, 53 of 60 s on Windows). Since f636fc8 a reply asks once for
each caller and the store keeps the statement: 14.0 s to 6.1 s for the first question, 12.6 s to 4.7 s for a second,
1,450 MB to 1,320 MB at the peak, on the same fixture. The test's limit and its fixture are as they were. To measure
it again: make the fixture as the test does (a read of the small repository, then 210,000 copies of one row of
`edges` with `disc` changed), copy it for each run, and time `contexus retrieve impact entity=a` with
`/usr/bin/time -l`; `NODE_OPTIONS=--cpu-prof` says where the time goes.

To have git on a Mac behave as on Windows, name a file that sets `core.autocrlf=true` in `GIT_CONFIG_GLOBAL` and
work in a clone made with `-c core.autocrlf=true`, and look that the setting is there before trusting a run
(`git config --global --get core.autocrlf`): a setting given with `GIT_CONFIG_COUNT` is above a repository's own and
hides what a test pins, and a file kept in a temporary folder is gone after a restart, when the run converts nothing
and passes.

Two things this round taught too: the .NET tests need the core built first (`npm run build` in `js/`), or 245 of 283
fail at once with "The core was not found"; and after a change of version the reader must be built again before the
JavaScript suite, or the eight tests that run both readers fail, since a reader and a core of different versions are
not run together.

Two things this round taught about the checks themselves: the Linux container needs the .NET 8 SDK and its reference
packs, not only the .NET 8 runtime (two tests of the .NET 8 build fail without them); and the install check must be
run from a folder whose name is not a common word (`/work` is found inside `/workflows` and reads as "a packaged
file names the folder it was built in").

An earlier version that was never published is checked from package files: build it from its branch in a worktree
(`npm pack`, `dotnet pack`) and give the folder as `OLD_NUPKG` and the `.tgz` as `OLD_NPM`.

Colima shares only the home folder with its containers by default, so the clean-machine check is given a work
folder under the home folder.

## A dry run, sending nothing

```sh
cd js && npm publish --dry-run --tag next          # lists what would be sent
dotnet pack src/Ctx -c Release -o out              # the file that would be pushed; do not run `dotnet nuget push`
```

## Written down for the release

- What changed, for a person upgrading: commands renamed or added, anything a store written before must be read
  again for (the first `index` after an upgrade does that and says so).
- `README.md` (NuGet) and `js/README.md` (npm) say the same install, command name and versions as the packages.
- Known limits stay where they are: `docs/reader-gaps.md`, and "Speed, size and kept revisions" in `docs/details.md`.

## By hand, inside the agents

In a small repository with the installed `contexus` on the path, after `contexus init --agent claude-code --agent codex`:

```sh
claude -p "Call the contexus status tool, then impact for entity=load" --mcp-config .mcp.json --strict-mcp-config \
  --allowedTools "mcp__contexus__status,mcp__contexus__impact"
codex exec -s read-only -c 'mcp_servers.contexus.command="contexus"' -c 'mcp_servers.contexus.args=["mcp"]' \
  "Call the contexus status tool, then impact for entity=load"
```

Done for 1.0.0-preview.4 on macOS with Claude Code 2.1.353 only (`status`, `impact` and the new `memory` tool; Codex
was not installed on the machine).

Done for 1.0.0-preview.3 on macOS (Claude Code 2.1.353, Codex 0.179.0): both started the server from the entry,
listed its tools, called both and quoted the route. Claude Code shows the project's `.mcp.json` entry as waiting for
approval until a person approves it; Codex reads `.codex/config.toml` only in a trusted project, so the Codex run
gave the same entry with `-c` rather than trusting a scratch folder in the person's `~/.codex/config.toml`.

## Not checked by anything here

- The approval of a project's entry inside Claude Code and the trust of a project inside Codex: both are a person's
  step in the agent, by design.

- Publishing ([release-automation.md](release-automation.md)), signing, and the package pages on npm and NuGet.
- Windows and Linux beyond what CI runs.
- macOS in CI: macOS is validated locally, on one Mac, not CI-validated.
- Node.js and .NET versions newer than the ones in the CI matrix.
