# Before a release

Nothing here publishes. Each line is a command to run or a thing to look at; a release is made only when a person
decides to, after all of them.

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
| Paths as on Windows | `js/test/paths.test.js`, in the JavaScript suite | CR LF lines, folders deeper than 260 characters, no drive letter or backslash in the store, an import in another case |
| Machines with one runtime | `scripts/clean-machine-check.sh <the same folder>` (needs docker) | Node.js without .NET, .NET without Node.js, no network after the install |
| The builds in use | `contexus doctor --source .` | the installed builds are the checkout's |
| CI | `.github/workflows/ci.yml` on Linux, macOS, Windows; Node.js 22 and 24; .NET 8 and 10 | green on the commit to release |

## What is in the packages

`install-check.sh` fails when a package holds tests, evaluations, the sandbox, reader sources, debug symbols of
the tool, or a file that names the folder it was built in; and when a licence, notice or entry file is missing.
Sizes at 1.0.0-preview.3: npm 367 KB (56 files), NuGet 54.6 MB (489 files: two .NET builds, each with the
compiler, and the core with the TypeScript compiler).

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

Done for 1.0.0-preview.3 on macOS (Claude Code 2.1.353, Codex 0.179.0): both started the server from the entry,
listed its tools, called both and quoted the route. Claude Code shows the project's `.mcp.json` entry as waiting for
approval until a person approves it; Codex reads `.codex/config.toml` only in a trusted project, so the Codex run
gave the same entry with `-c` rather than trusting a scratch folder in the person's `~/.codex/config.toml`.

## Not checked by anything here

- The approval of a project's entry inside Claude Code and the trust of a project inside Codex: both are a person's
  step in the agent, by design.

- Publishing, signing, and the package pages on npm and NuGet.
- Windows and Linux beyond what CI runs; the checks above were run by hand on macOS only.
- Node.js and .NET versions newer than the ones in the CI matrix.
