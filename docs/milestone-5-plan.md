# Milestone 5: plan

Written and approved 2026-12-21, with the order below and the three decisions at the end. It follows the audit of 2026-12-20 and packages B, A and C
(`docs/audit-2026-12-20.md`).

**Goal.** A person or a coding agent can install Contexus from npm or NuGet, set up a repository, keep its
context fresh across sessions, ask through the CLI or MCP, connect repositories, and upgrade, on Windows, macOS
and Linux, and each of these is shown by a check that runs in CI.

**Bounds.** The architecture stays: two readers (`src/Ctx`, `js/src/reader.ts`), one core in `js/`, one store.
No new languages, no narrative answers, no cloud service, no account, nothing sent anywhere. No change of the
store's layout and no read of only changed files (both put off on 2026-12-21). No push and no publish: the
milestone ends with packages built and checked, and publishing is a separate decision.

## Where it stands today

- Two packages at `1.0.0-preview.2`: `contexus` on npm (core and JavaScript reader) and `Contexus` on NuGet
  (the .NET reader, carrying a copy of the core and of the TypeScript compiler). Both install a command named
  `contexus`.
- CI on Linux, macOS and Windows: both suites, and each package packed, installed and asked for help and one
  read. Node 22 and 24; .NET 8 and 10.
- A store written by another build is read again by `index`; `contexus doctor` names the builds installed.
- Freshness is checked before every answer; revisions are kept in `.ctx/versions.db`; pruning is by hand.
- MCP server (`contexus mcp`) with eight tools; the same tools through `contexus retrieve`.
- Cross-repository: `.ctx/services.txt` and `contexus link`.
- There is no `init`: set-up is `index`, then editing files by hand, and the MCP server is registered by hand.

## Work, in six parts

Each part ends with its check. A check is a test or a CI step, never a reading of the code.

### 1. Installing and upgrading from npm and NuGet

1. **One command, two packages.** Decide and test what happens when both are installed and both put
   `contexus` on the path: whichever runs must find the other reader and say which builds answer
   (`doctor`). Proposed rule: either command works alone for its language, and with both installed the two
   must be the same version or `index` says so and names the command that fixes it.
2. **Version agreement.** The NuGet package carries a core; the npm package is a core. A reader and a core of
   different versions are refused with one sentence and the fix, not run together.
3. **Upgrade.** After an upgrade the first `index` reads again (it does today) and says why; a store or
   `versions.db` from an older version is either read, or left untouched and named, never half used.
   Downgrade is said as not supported, and the store is left as it is.
4. **Prerequisites said at the first run.** Node below 22.13, no .NET SDK, an SDK too old: one sentence each,
   with the fix.
5. **Uninstall.** What is left on the machine is `.ctx/` in each repository and nothing else; said in the docs.

Check: CI installs the previous preview, reads a fixture, upgrades to the packed build, and asserts the read
again and the answers; installs npm-only, NuGet-only and both, in both orders, on the three systems.

### 2. Setting up a repository

1. **`contexus init`** (new command, small): reads once, writes `.ctx/` with its `.gitignore`, says what was
   read and what was not (languages, projects not loaded, packages missing), and prints the next steps. It
   asks nothing and changes no file outside `.ctx/` unless a flag says so.
2. **Registering with a coding agent.** `contexus init --agent <name>` writes the MCP entry for the agent
   named (the project-level file only, shown before it is written, never a file in the home folder without
   `--global`). Without the flag it prints the entry to paste.
3. **One configuration file.** What is set today in several places (services, revision settings, what to skip)
   is listed, and a single documented place is proposed for the settings a person edits. Existing files keep
   working.
4. **What to commit.** `init` says which files are meant for git and which are not, as `details.md` does.

Check: tests for `init` on a JavaScript, a .NET and a mixed fixture; run twice gives the same files; the MCP
entry written is the one the server starts with.

### 3. Freshness and revisions across sessions

1. **One sentence of state.** `contexus status` (new, read-only): which commit and branch the store is of,
   what changed since, which builds wrote it, how many revisions are kept and their size, and what the next
   answer will do (answer, read first, or answer with a note). The same through MCP.
2. **Sessions.** Check and document the cases a working week has: branch switch, pull, rebase, stash,
   uncommitted edits, two terminals, a read in the background while a question is asked, a machine that
   slept mid-read. Each has a test or a written limit.
3. **Revisions.** No change in behaviour: nothing is dropped unless asked. `status` and `revisions` say when
   the kept revisions are over the setting and name the command. The full read's cost is said, as now.
4. **A stale answer is always marked** (package B): extended to every command a person reads, with one test
   per command.

Check: a scripted session over a fixture repository with git (switch, pull, edit, ask at each step) whose
replies are asserted; two processes asking and reading at once.

### 4. CLI and MCP, for people and for agents

1. **The same thing by both ways.** Every MCP tool has a CLI form and the reverse where it makes sense; one
   table in the docs; a test that the two give the same items for the same question.
2. **Output an agent can rely on.** `--json` on every command with a written shape (`docs/`); exit codes as
   they are; what the retrieval came to as a field of the reply; errors as one sentence with the fix.
3. **Help.** `contexus help` checked against the commands that exist (a test), with `init`, `status`,
   `revisions`, `compare` and `mcp` listed; examples that run.
4. **MCP start-up.** The server starts in a repository with no store, an old store, or code not read, and
   says which; tool descriptions say what a reply's marks mean (observed, inferred, possible, stale,
   degraded) in a line each.
5. **A terminal without colour or width, piped output, Windows consoles**: checked.

Check: a contract test over the JSON of every command and tool; the help test; an MCP session test from
start-up to an answer on a fresh fixture.

### 5. Configuration across repositories

1. **`services.txt` as it is**, documented in one place, with `init` creating it empty and commented.
2. **`contexus link` states** what it fetched, from where, at which commit, and what it could not reach;
   nothing but the git addresses listed is contacted (as today), and that is tested with the network off.
3. **A system of several repositories on one machine**: folders as neighbours, each with its own `.ctx/`;
   which side is stale is said in every cross-repository reply.
4. **Private repositories**: credentials are git's own; Contexus stores none. Said in the docs and tested by
   a neighbour that cannot be reached.

Check: the two-repository fixtures already in the tests, run through `init`, `link`, `status` and `impact`;
one run with the network off.

### 6. Clean installation, platforms, CI and release readiness

1. **Clean machine.** A container with only Node, one with only the .NET SDK, one with both: install from the
   packed packages, `init`, one question. No network after the install.
2. **Platforms.** The matrix as now (Linux, macOS, Windows; Node 22 and 24; .NET 8 and 10) plus the paths
   that break first: spaces and non-ASCII in paths, long paths and drive letters on Windows, a repository on
   a case-insensitive disk, CRLF sources.
3. **What is in the packages.** A test of the file list of each package: nothing from `eval/`, `bench/`,
   `sandbox/`, tests or a home folder; licences and notices present; size written down.
4. **Release checklist** in the repository: versions agree in the two packages and the docs, changelog,
   the suites, the install checks, a dry run of `npm publish` and `dotnet nuget push` that sends nothing.
   Publishing itself is not part of the milestone.
5. **Docs for a first user**: one page from install to a first answer for each of npm and NuGet, checked by
   running its commands in CI.

Check: the CI workflow extended with these jobs, green on the three systems.

## Order

1, then 2, then 4, then 3, then 5, then 6. Installing and set-up come first because every later check starts
from them; 6 gathers the CI steps the others add. Each part is reported with its check's result before the
next begins.

## Not in this milestone

- A smaller store or a faster read after a change (put off; the cost is documented).
- New readers or frameworks; the gaps in `docs/reader-gaps.md` stay as written unless a part above needs one.
- Agent benchmarks, narrative answers, hosted services, telemetry.
- Publishing to npm or NuGet, and pushing.

## Decided, 2026-12-21

1. **Command names.** `contexus` stays the command, and is the npm package's. The .NET tool installs a command
   of its own, `contexus-dotnet`, so the two never meet on the path. Each works alone; a reader and a core of
   different versions are not run together.
2. **Agents.** Claude Code and Codex first; for any other agent the MCP entry is printed to paste. A change to
   a configuration file is asked for by a flag, leaves what is there, and gives the same file when run again.
3. **Exit codes stay as they are** (0 and 1). What a retrieval came to (answered, nothing found, not read,
   ambiguous) is a field of the JSON reply.

Also held: harvesting is local, with no build, restore or code run unless asked for, and nothing about a
repository sent anywhere. The JavaScript validation and its written limits are accepted; earlier corrections
are not reopened.

## Results, 2026-12-21

Done in the order planned. Checked on macOS by hand; the Linux and Windows jobs are written and have not run,
because nothing was pushed.

| Part | What was built | Check, and its result |
|---|---|---|
| 1. Install and upgrade | The .NET tool's command is `contexus-dotnet`; both packages are 1.0.0-preview.3; a reader and a core of different versions are not run together, and the reply names both versions and the fix; a read after an upgrade says why | `scripts/install-check.sh`: each alone, both, upgrade from 1.0.0-preview.1: passed. A test for a reader of another version |
| 2. Set-up | `contexus init`, with `--agent claude-code` and `--agent codex` writing only their own entry, non-destructively and the same when run again; one table of where each setting lives | `js/test/init.test.js`, 4 tests |
| 4. CLI and MCP | `outcome` in every retrieval's JSON, exit codes unchanged; help pages for every command; `status` as a tool; the marks explained to the agent at start-up | `js/test/cli.test.js`: help for 17 commands, outcomes, the same reply by both ways, server with no store |
| 3. Freshness and revisions | `contexus status`, read-only; pruning unchanged and said as it is | a session over git: commit, branch switch, edit, a read and a question at once |
| 5. Across repositories | `init` makes the list; `status` says what is listed, what was not read and when to link again | two repositories linked by folder, one neighbour missing, asked across |
| 6. Clean install, platforms, release | package contents check; folders with spaces and letters outside ASCII; containers with one runtime and no network after the install; CI jobs; `docs/release-checklist.md` | `install-check.sh` and `clean-machine-check.sh`: passed. `npm publish --dry-run`: 56 files, 376 KB, nothing sent |

Suites at the end: JavaScript 163 of 163, C# 248 of 248 on .NET 8 and 10.

Found by the checks and fixed: the NuGet package carried the tool's debug symbols, which hold paths of the
machine that built it (removed; the check now fails on them and on any packaged file that names the build
folder); a store from 1.0.0-preview.1 was read again without saying why; `status` said "linked" when a listed
service had not been read.

Not done, and why:

- CI has not run: the workflow is changed for these checks and needs a push to run. Linux and Windows are
  therefore unchecked for everything new here, including the bash scripts on Windows.
- Long paths and drive letters on Windows, a case-insensitive disk and CRLF sources (part 6.2) have no check of
  their own: only spaces and letters outside ASCII are checked.
- The upgrade check in CI fetches 1.0.0-preview.1 from nuget.org and is left out of a run when that fails. There
  is no upgrade check for the npm package: no earlier npm package was at hand.
- With both packages installed globally, `contexus` finds the reader at `~/.dotnet/tools/contexus-dotnet`. The
  check sets the reader by `CONTEXUS_DOTNET` so that nothing global is touched; the global path is not exercised.
- Whether Claude Code and Codex start the server from the entry `init` writes was checked against their
  documentation and by starting the server with that entry, not inside either agent.

## Release validation, 2026-12-21

After Milestone 5 was approved, the items above that could be checked without publishing were:

| Item | Check | Result |
|---|---|---|
| Windows paths | `js/test/paths.test.js` (runs in CI on Windows, Linux, macOS) | macOS: CR LF gives the same facts at the same lines; folders deeper than 260 characters are read and answered from; the store holds no drive letter, backslash or machine folder; an import in another case is a recorded gap, not followed (`docs/reader-gaps.md`) |
| npm upgrade | `OLD_NPM=1.0.0-preview.1 scripts/install-check.sh` (also in CI) | passed on macOS: preview.1 from the registry, upgraded in place, the read after says why, answers and status as before |
| Global install and reader discovery | `install-check.sh`, under a home folder of its own: `npm install -g`, `dotnet tool install -g`, nothing named | passed on macOS: both commands on the path, each its own program; `contexus` found `~/.dotnet/tools/contexus-dotnet` by itself and read the C# |
| Inside Claude Code and Codex | `docs/release-checklist.md`, "By hand, inside the agents" | passed on macOS: both started the server from the entry `init` wrote, called `status` and `impact` and quoted the route |
| CI | `.github/workflows/ci.yml` now runs on every branch push | pushed; results in the report |
| The version on the registries | `npm view`, the NuGet flat container | 1.0.0-preview.3 is on neither; the names `contexus` (npm) and `Contexus` (NuGet) already carry 1.0.0-preview.1 |

Correction, found by CI: "C# 248 of 248 on .NET 8 and 10" above was run on a Mac with only the .NET 10 runtime, so
both runs were on .NET 10. On .NET 8 three tests failed because they wrote `net10.0` where the repository they read
names the running .NET's version; they now use it, and the suite passes 248 of 248 on each in a Linux machine set up
as CI's (both SDKs). The install checks failed on CI for two reasons of the scripts, not the packages: no `unzip` in
Git Bash on Windows, and containers that could not write into the runner's folder on Linux. Both are fixed.
