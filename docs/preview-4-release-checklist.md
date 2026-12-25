# Preview.4: final release checklist

Frozen on 2026-12-24 on branch `preview-4`, version 1.0.0-preview.4. Nothing is pushed or published. No feature is
added from here: only a fix for a failure found by the checks below.

This page has three lists that are kept apart: what was checked and works, what must be done before a release, and
what the release ships with as a known limit. The rows behind it are in
[preview-4-validation.md](preview-4-validation.md) (120 passed, 0 failed, 15 untested, 18 unsupported); the commands
are in [release-checklist.md](release-checklist.md).

## 1. Verified

Each line was run, not read from the code. "Real site" is a fictional Atlassian Cloud site on the Free plan (7
issues, 5 pages), read with the packaged command.

| Capability | Checked by |
|---|---|
| Sign-in approved by the person in their browser; read and search scopes only; more than reading is refused | tests; real site, twice |
| Only read tools that use no Rovo credits are called | tests; a traced sync on the real site |
| Choosing what is read: a project, single issues, a JQL filter, a space, a page, a page with the pages under it | tests; real site |
| Incremental sync: a second sync reads nothing; what is no longer chosen is removed | tests; real site |
| A deleted, trashed or no longer readable document is removed with its whole history | tests; real site |
| Removal of the app's access: the next sync is refused, signs out and deletes everything kept | tests; real site |
| The same found by an automatic sync: the first question past the freshness limit deletes everything and answers no document | tests, by the command line and by MCP |
| One store per site and account; a copy put in another account's place is refused | tests |
| Earlier page versions as Confluence still has them, marked as recovered; nothing made up for what is missing | tests; real site |
| Ties between documents and code: names, paths, routes, issue keys, page addresses, commits, keys in code | tests; real site (every rule, no false tie in 12 documents) |
| The memory of a thing (intent, knowledge, history), each line with its address, version and basis | tests; real site, through the CLI and MCP with the same reply |
| What is not confirmed is left out and said to be; asked for, it is marked NOT CONFIRMED | tests; real site |
| Automatic sync before a question when turned on and due; it never holds an answer past its time limit | tests; real site |
| No imported text in the repository; personal fields refused, email addresses and mentions replaced | tests; real site |
| Both packages: contents, each alone, both together, upgrade of each from preview.3, `-g` installs | `scripts/install-check.sh` on macOS |
| A machine with only Node.js, and one with only .NET, with no network after the install | `scripts/clean-machine-check.sh` (Linux containers) |
| No known advisory in either package's dependencies | `npm audit --omit=dev`, `dotnet list package --vulnerable` |
| Claude Code calls `status`, `impact` and `memory` through the installed server | by hand, Claude Code 2.1.353 |
| Set up with nothing installed: `npx` (npm package) and `dnx` (NuGet package), `init` then the MCP server, in Claude Code | by hand, from the package files; see section 6 |
| Everything preview.3 did | the preview.3 tests, all still in the suites |

| Platform | JavaScript suite | .NET suite | Install check | Clean-machine check |
|---|---|---|---|---|
| macOS 27.2, Apple silicon (Node.js 24, .NET SDK 10) | 249 of 249 | 249 of 249 for each build; both ran on the .NET 10 runtime, the only one on the Mac | passed, with upgrades from preview.3 | passed |
| Linux, arm64 container (Ubuntu 24.04, Node.js 24, .NET SDKs 8 and 10), from the committed tree | 248 of 248; 1 more skipped by design (a test for disks that do not tell `Load.ts` from `load.ts`) | 249 of 249 on .NET 8, 249 of 249 on .NET 10 | passed, without the upgrade step | the containers above |
| Windows | not run | not run | not run | not built for Windows |

The Linux run was the first on a real .NET 8 runtime: on the Mac the .NET 8 build rolls forward to .NET 10. In a
container that had the .NET 8 runtime but only the .NET 10 SDK, two tests of the .NET 8 build failed, because that
build cannot load a newer SDK's project system; with both SDKs, as in CI, all pass. An installed tool is not in that
position: where the .NET 10 SDK is, the tool runs its .NET 10 build.

## 2. Must be done before a release

None of these is a known defect in the code. Each needs a person, an approval or an answer from outside.

| | Blocker | Who | Done when |
|---|---|---|---|
| B1 | ~~**Windows**~~ **Done (2026-12-24):** all four Windows jobs are green in CI run 51694093730 on commit 61b2339 (2026-12-24), after four fixes ([preview-4-validation.md](preview-4-validation.md), area 9). Not covered by CI there: BitLocker detection, the document tests through the installed programs. Before: nothing of preview.4 had run on Windows: 74 new tests, the token file, the store's deletion while a file is open, BitLocker detection | you approve the push; CI runs | the three CI jobs are green on Windows, or section 5 is run by hand on a Windows machine |
| B2 | ~~**Linux on x64, in CI**~~ **Done (2026-12-24):** all four Linux jobs are green in the same run, and were in the first one. Before: Linux was run locally in an arm64 container only, on Node.js 24 and not 22, and without the upgrade from preview.1 | the same push | the three CI jobs are green on Linux |
| B3 | ~~**The Rovo credit meter**~~ **Passed (2026-12-24):** 0 of 50 credits used, confirmed by the site admin after all syncs and direct read calls. Since 2026-12-03 Atlassian bills credits past the allowance by default, so the reading is worth repeating before public distribution | you, as site admin | done |
| B4 | ~~**Atlassian's terms**~~ **Accepted for the preview (2026-12-24), as documented uncertainties and not as confirmed compliance.** Atlassian's published terms and MCP pages were read against what is built ([preview-4-compliance-review.md](preview-4-compliance-review.md)): no text asks for written approval, a listing or a certification, and no release-blocking deficiency was found. Atlassian has not reviewed or approved Contexus, and no document may say it is approved, certified or compliant | you | accepted for a preview. **Still open before public distribution:** the six points of the review's section 4, listed below |
| B6 | ~~**The registry name**~~ **Done (2026-12-24):** `io.github.krishnachaitanyaprod/contexus`, the name inside both packages, is approved, and `server.json` is valid against the registry's schema ([mcp-registry.md](mcp-registry.md)). Nothing is submitted; the listing follows B5 | you | approved; the packages were not built again |
| B5 | **The release itself:** the tag, the publish to npm (`--tag next`) and NuGet, the package pages | you | you decide to; nothing here does it. `docs/privacy.md` must be on the `main` branch when the packages are published: both READMEs link to it there, and it is the privacy notice |

**Contractual uncertainties to review before public distribution** (a release beyond a preview, or any listing).
None is settled by Atlassian's published texts; each is in the review's section 4:

1. whether the Developer Terms bind a project that never registered as a developer;
2. whether the security requirements (full-disk encryption, tokens stored encrypted) reach a tool that is not a
   Marketplace cloud app;
3. whether a sync that keeps a copy is an accepted use of Atlassian's MCP server;
4. whether personal information inside document text makes Contexus an app "storing personal data", with duties
   to report and erase that it has no means to carry out by account;
5. whether the licence and the privacy page are the end-user terms and the "conspicuous" notice the Terms ask for;
6. how the 48-hour incident duty works with no developer account.

A standing duty once released, not a blocker: a vulnerability found in Contexus that touches Atlassian data is told
to Atlassian within 48 hours, through the link in its
[incident guidelines](https://developer.atlassian.com/platform/marketplace/app-security-incident-management-guidelines/)
(Developer Terms 9.7, taken as if they bind).

Not blockers, by your decisions: encrypting the store (warn only, question 3), a renewal before every answer
(sync by freshness is kept, question 9).

## 3. Ships as a known limit

Written in [release-notes-preview-4.md](release-notes-preview-4.md) for the people who install it.

**By design**
- Atlassian Cloud only. No Data Center, API tokens or webhooks.
- No model is used. Two documents that disagree are both given; Contexus does not say which is right, and does not
  notice a disagreement in meaning.
- Search and ties are by words and names. A requirement that names no code ("the checkout discount rule") is found
  by its words, not tied to code.
- Not read: Confluence comments, attachments, blog posts, whiteboards, databases, live docs; Jira attachments and
  work logs.
- The store is not encrypted by Contexus; sign-in warns when the disk is not.
- A person's name written as plain words is not recognised as personal data.

**From Atlassian**
- Jira times changes to the minute, and keeps no earlier text: a question about a moment inside the minute of a
  change is not answered from that issue, and edits between two syncs are one version.
- A deleted document and one you may no longer read answer alike, so both are removed with their history.
- At most the 25 newest earlier versions of a page are held; older ones are recorded as known, not held.

**Access removed: how soon it takes effect**

A removal of access is noticed only at a sync, never between two. In full:
[privacy.md](privacy.md), "How soon a removal of access is noticed".

| | Sync by hand (default) | `"auto": true` |
|---|---|---|
| Given in replies as confirmed | at most `freshness_minutes` (60 by default) after the last finished sync | the same |
| Given when asked for with `include_unconfirmed=true`, marked NOT CONFIRMED | until the next sync by hand | until the first question after that age |
| Kept on the machine | until the next sync or sign-out by hand; no limit | until the first question after that age, which syncs, is refused and deletes it; no question, no deletion |

A sync that cannot reach Atlassian deletes nothing. The token still working is not a sign of access: Atlassian
accepted one for hours after the app was removed.

**Not checked** (could be; needs something this work could not use)
- A site on a paid plan: a page restricted to another user, a user who is not an admin, an issue moved between
  projects. They need the Standard trial.
- A Jira web link on a real issue (off by default; the empty reply was seen), and reuse of an old refresh token.
- A real project of real size: the real site held 12 fictional documents. Speed was measured on made-up stores
  (2,000 documents: 1 to 4 s a question; 10,000: 3 to 7 s).
- Codex with preview.4 (it ran with preview.3), and disk-encryption detection on Windows and Linux.

## 4. The two packages to validate

Built from 61b2339, the commit with the four Windows fixes that CI passed on every job (the packages built from
30e0a39 are superseded), and checked by `scripts/install-check.sh` on macOS; CI ran the same check on Linux and
Windows from the same commit. On these same files (sums checked first), on 2026-12-24:
`scripts/clean-machine-check.sh` passed on `node:24`, `node:22` and `sdk:10.0`, and `sdk:8.0` by hand as the image's
own user; `init` and then the MCP server (10 tools, `status`, `impact`) ran with nothing installed through `npx` and
through `dnx` (.NET SDK 10.0.401), from the package files. Claude Code 2.1.353 took both `mcp add` commands; a tool
call from inside Claude Code was made on the packages before, and not again on these. They
hold no documentation page, so later changes to `docs/` do not change them.

| File | Size | SHA-256 |
|---|---|---|
| `contexus-1.0.0-preview.4.tgz` (npm) | 437,848 bytes, 71 files | `184fdf3c9c40959b2e30d4a6b2ae1da4ad690f8c3417a887885ca823ae552a21` |
| `Contexus.1.0.0-preview.4.nupkg` (NuGet) | 56,047,779 bytes, 519 files | `56367de823e06d6242c812c6e320373b1aad64dd1f492b1704cc764e0fd5c750` |

Neither file is in the repository. Whoever validates on another machine is given the two files and checks the sums
first. A package built again from the same commit can differ in its bytes (file times); what is published must be
the files that were validated, or the validation is run again on the new ones.

### The same packages with the icon (2026-12-24)

The owner approved an icon after the packages above were validated. It is in `assets/` (`contexus-icon.png`, 512 by
512, and `contexus-icon-128.png`), and is named in four places: the top of both READMEs, the NuGet package's icon
(`icon.png` inside the package), and `icons` in `server.json` (valid against the registry's schema). The npm
registry has no icon of its own: the README carries it. All four name the file on the `main` branch, so the picture
shows only once `preview-4` is merged there. The MCP server does not send an icon itself; that would be a code
change and was not made.

Both READMEs are inside the packages, so a pair with the icon is a different pair of files. It was built from the
commit that added the icon (no code changed since 61b2339) and passed `scripts/install-check.sh` on macOS. Not run
on it: CI, the clean-machine check, and the runs with `npx`, `dnx` and Claude Code.

| File | Size | SHA-256 |
|---|---|---|
| `contexus-1.0.0-preview.4.tgz` (npm), with the icon | 437,895 bytes, 71 files | `b210fcddff9f67155e21d05d2aeb9545a23a5f6f2e106077105035cf9ee4c0d0` |
| `Contexus.1.0.0-preview.4.nupkg` (NuGet), with the icon | 56,056,821 bytes, 520 files | `e75c9fa0382f94cc21a2d45465fcdd439ecdf3d146e2d362ffa80e4fb69fdbef` |

The pair above it is kept unchanged.

### The final pair (2026-12-24)

The owner approved the packages with the icon, and asked for both READMEs to say what Contexus does before how to
set it up. The READMEs are inside the packages, so the pair was built once more, from the content of 38c78f3 (icon
and the READMEs as they are now; no code changed since 61b2339). This is the pair to publish.

| File | Size | SHA-256 |
|---|---|---|
| `contexus-1.0.0-preview.4.tgz` (npm), final | 438,966 bytes, 71 files | `bdfd45d541f113df1160e6d606fc7d7fd3a8e1c9719178f0679df99900a16b50` |
| `Contexus.1.0.0-preview.4.nupkg` (NuGet), final | 56,057,963 bytes, 520 files | `d30d5fa71e2319d21ec9b6e8329975cdecc88d078fe966325f15483bb32d0897` |

Checked on this pair: `scripts/install-check.sh` on macOS; the README in each package is the same file as in the
repository; the NuGet icon is the same file as `assets/contexus-icon-128.png` and the package's metadata names it;
both carry the version and the registry name; both icon addresses and the README's links answer on `main`. Not run
again on this pair: the clean-machine check and the runs with `npx`, `dnx` and Claude Code, which were run on the
61b2339 pair; only README text and the icon differ.

`preview-4` was merged into `main` by fast-forward and both were pushed. CI on 38c78f3 (run 51698214194) passed
seven jobs of eight; the .NET job on Windows failed one test, and a different one when run again, with the same
error both times: the suite runs for .NET 8 and .NET 10 at once, both wrote the one log file that CI turns on, and
Windows refused the second writer. 36d9436 gives each test process its own log file (test helper and workflow
only; nothing inside the packages). CI on 36d9436 (run 51702172846) passed all eight jobs, Linux and Windows.

### Published (2026-12-24)

The owner approved publication and acknowledged the six contractual uncertainties as risks, not as confirmed
compliance. They stay open in [preview-4-compliance-review.md](preview-4-compliance-review.md).

| Where | What | Checked afterwards |
|---|---|---|
| Git | tag `v1.0.0-preview.4` on 4198542 | the tag answers on GitHub |
| npm | `contexus@1.0.0-preview.4`, under the tag `next` (`latest` is still 1.0.0-preview.1, the owner's to move) | the published file has the SHA-256 above; `npx … init` and `npx … mcp` (10 tools) and `npm install` ran from the registry |
| NuGet | `Contexus` 1.0.0-preview.4 | README and icon inside are the repository's; `dnx … init`, `dnx … mcp` (10 tools) and `dotnet tool install` ran from nuget.org. nuget.org signs the file, so its SHA-256 is `92a0cf54d681192f76724cce315bd01806e23e9db42cfa08022b79d1b88e7562`, not the one above |
| MCP Registry | `io.github.krishnachaitanyaprod/contexus` 1.0.0-preview.4, with mcp-publisher 1.8.41 | the registry gives it back as active and latest, with both packages and both icons |
| GitHub | the release for the tag, as a pre-release; the repository's description and topics | |

Preview.4 is closed. What section 3 lists as not checked is still not checked.

## 5. Cross-platform validation

### In CI (one push)

`.github/workflows/ci.yml` runs on any push, on `ubuntu-latest` and `windows-latest`, and publishes nothing:

| Job | Runs | On |
|---|---|---|
| `dotnet` | the .NET suite on .NET 8 and 10 | Linux, Windows |
| `js` | the JavaScript suite with the .NET reader built, on Node.js 22 and 24 | Linux, Windows |
| `install` | `install-check.sh` with an upgrade from 1.0.0-preview.1, the last version published | Linux, Windows |
| | `clean-machine-check.sh` | Linux only |

That is eight jobs, four of them on Windows, where a minute counts twice. It runs once per push: push the branch
once, at the commit to release, and read the result before pushing again.

What CI does not run on Windows: the sign-in, sync and document tests through the *installed* programs (that step
of the install check is skipped there; the same tests run from the checkout in the `js` job), and the clean-machine
check.

### By hand on Windows, with the two files

For a machine with Node.js 22 or 24 and the .NET SDK 8 or 10, in PowerShell, in an empty folder holding the files:

```powershell
Get-FileHash contexus-1.0.0-preview.4.tgz, Contexus.1.0.0-preview.4.nupkg -Algorithm SHA256   # compare with section 4
npm init -y; npm install .\contexus-1.0.0-preview.4.tgz
dotnet tool install --tool-path .\tools --add-source . Contexus --version 1.0.0-preview.4
$env:CONTEXUS_DOTNET = "$PWD\tools\contexus-dotnet.exe"
.\node_modules\.bin\contexus --version; .\tools\contexus-dotnet --version      # both say 1.0.0-preview.4
cd <a small repository with C# and TypeScript>
..\node_modules\.bin\contexus init; ..\node_modules\.bin\contexus status
..\node_modules\.bin\contexus doctor
..\node_modules\.bin\contexus retrieve impact entity=<a function in it>
```

Then, with a test Atlassian site: `contexus sources sign-in`, `sources status` (it names BitLocker and whether the
disk is encrypted), `sources sync`, `retrieve memory about=<an issue key>`, and `sources sign-out`, after which the
account's folder under `%LOCALAPPDATA%\contexus\knowledge` is gone.

### What to look at first when a Windows run fails

- The token file: its mode is not enforced on Windows, and the tests do not assert it there (compliance question 4).
- Deleting a store while a file of it is open: handled after the sync closes it; never run on Windows.
- The sync lock: left by a killed sync, it is taken over by asking whether the process still runs.
- Opening the browser at sign-in (`cmd /c start`), and the BitLocker check.

## 6. Installation paths

"Run" means run on macOS with the final packages, from the package files (preview.4 is on no registry).

| Path | Needs | State |
|---|---|---|
| `npx -y contexus@1.0.0-preview.4 init`, then the agent's `mcp add … -- npx -y contexus@1.0.0-preview.4 mcp` | Node.js 22.13 or later | run, raw and in Claude Code. JavaScript and TypeScript only: .NET code is said to be not read |
| `dnx Contexus@1.0.0-preview.4 -y -- init`, then `mcp add … -- dnx Contexus@1.0.0-preview.4 -y -- mcp` | the .NET 10 SDK and Node.js | run, raw and in Claude Code. Reads C#, Visual Basic, JavaScript and TypeScript in one run |
| `npm install -g contexus@next`, then `contexus init --agent …` | Node.js | run by the install check and in Claude Code |
| `dotnet tool install -g Contexus --prerelease`, then `contexus-dotnet init --agent …` | the .NET SDK 8, 9 or 10, and Node.js | run by the install check, on the .NET 10 SDK; the .NET 8 SDK in a container |
| Both installed, the same version | both | run by the install check: `contexus` reads C# through the tool |
| Any path in Codex | | not run: Codex is not on this machine |
| Any path on Windows | | not run |

Limits of setting up with nothing installed:
- The repository is read once with `init` before the agent can ask; the server does not read a repository that was
  never read, and its message names `contexus init`, not the `npx` or `dnx` form.
- `init --agent` writes an entry that needs an installed command, so the agent's own `mcp add` command is used.
- The version is written into the command. `npx` and `dnx` fetch the package at first use and need the network then.
- `dnx` is part of the .NET 10 SDK. With .NET 8 or 9 the tool is installed first.

What is proposed to remove these is in [preview-5-unified-install.md](preview-5-unified-install.md); what the MCP
Registry asks for and what is prepared, in [mcp-registry.md](mcp-registry.md).
