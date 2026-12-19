# Sandbox

Runs both Contexus packages, npm (JavaScript and TypeScript) and NuGet (.NET), over the public
repositories in `projects.json` and reports what went wrong. Repositories, tools and results are kept in
`~/Downloads/contexus-sandbox` (or `$CONTEXUS_SANDBOX`), never in this repository.

```sh
node sandbox/run.mjs setup --tools published     # install contexus from npm and NuGet
node sandbox/run.mjs setup --tools local         # or build js/ and src/Ctx from this checkout
node sandbox/run.mjs clone --tier S,M            # shallow clones; tiers S, M, L, XL
node sandbox/run.mjs run --tools local --tier S,M --label fix-1
node sandbox/run.mjs report --label fix-1 --compare baseline-sm
```

`run` takes `--only name,name`, `--engine js|dotnet`, `--jobs n` and `--twice`. A mixed repository is
indexed by the .NET version at its top and by the JavaScript version in each JavaScript folder; then the
JavaScript version is run at the top again, where it must stop instead of replacing the .NET results.

For every run the report gives:

- the exit code, crashes and timeouts, time and peak memory
- how many source files were read, and what was found: routes served, HTTP calls, settings, gaps
- privacy: the home folder, tokens, private keys, passwords in connection strings, emails, and the values of
  secret-sounding settings from tracked `.env` and `appsettings` files, anywhere in `.ctx/`
- whether a second index gives the same files (always for tier S)
- `find`, `flow`, `callers`, `show`, `code` and `sql` on what was found, with their time
- route keys that look wrong, and file paths that are absolute or leave the repository
- `link` between the front ends and back ends listed under `links`

The .NET version loads each project with MSBuild, which runs the project's own build logic and restores
its packages from NuGet: keep the list to well-known public repositories.
