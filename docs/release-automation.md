# Publishing a release

How a validated version gets from this repository to npm, nuget.org, the MCP Registry and GitHub. What must be
true before that is in [release-checklist.md](release-checklist.md); this page starts where that one ends.

No key or token for npm, nuget.org or the registry is stored in the repository, in GitHub or on a machine. One
workflow, [`.github/workflows/release.yml`](../.github/workflows/release.yml), is trusted by each of them
(Trusted Publishing): GitHub gives the job an identity that lasts for that job, and each service accepts it for
this repository and this file name only.

The workflow builds nothing. It sends the two files a person validated and attached to the GitHub release, after
checking each against the release's `SHA256SUMS`. It runs only when a person starts it, for one tag.

## State (2026-12-25)

| Service | Trusts the workflow | Used for a release |
|---|---|---|
| nuget.org | yes: policy "contexus release workflow" on the owner's account | 1.0.0-preview.5 |
| MCP Registry | yes: the `io.github.krishnachaitanyaprod/` name needs no setting | 1.0.0-preview.5, and the deprecation of 1.0.0-preview.4 |
| npm | set by the owner on 2026-12-25, and shown by npm as **pending validation**: npm asks for one publication through it before 2026-12-27, 05:50 UTC | never; the step is written and untested |

## Set up once

| Where | What | Done |
|---|---|---|
| nuget.org, the account's Trusted Publishing page | a policy for the owner `krishnachaitanyaprod`, the repository `contexus`, the workflow file `release.yml`, no environment; allowed to push new versions of `Contexus` only | yes |
| GitHub, the repository's variables | `NUGET_USER`: the nuget.org user name the policy belongs to (a name, not a secret) | yes |
| `js/package.json` | `repository` names this repository; npm compares it with the workflow's repository | yes, from the version after 1.0.0-preview.5 |
| npmjs.com, the `contexus` package: Settings, Trusted publishing, GitHub Actions | user `krishnachaitanyaprod`, repository `contexus`, workflow file `release.yml`, no environment; allow `npm publish` and `npm dist-tag` | yes, label "contexus release workflow"; pending validation (below) |

**npm's validation.** npm shows a new connection as "Pending validation" and says to publish once through it
before a date two days after it was made (here 2026-12-27, 05:50 UTC). No version was due in that time, a
published version is not sent again, and the owner decided on 2026-12-25 that no version is made only to validate
the connection: it is looked at again at the next release that has something to ship, so the date may pass. What npm does with the connection then is not written
on the page and was not tried. Before the next release, look at the package's Settings: if the connection is gone
or refused, the owner deletes it and makes it again with the same values, then starts the workflow.

When a policy and the workflow do not agree (the file is renamed, the repository moves, an environment is added
on one side only), the service refuses the job and nothing is sent. Change both together.

## A release, step by step

1. **Validate.** Every line of [release-checklist.md](release-checklist.md) on the commit to release, with CI
   green on it. Build the two files from that commit and run the install check on them:

   ```sh
   (cd js && npm pack --pack-destination <folder>)
   dotnet pack src/Ctx -c Release -o <folder>
   OLD_NUPKG=<folder with the last package> OLD_NPM=<last npm version> scripts/install-check.sh <folder>
   ```

2. **Write down the sums**, in the folder with the two files:

   ```sh
   shasum -a 256 contexus-<version>.tgz Contexus.<version>.nupkg > SHA256SUMS
   ```

3. **Tag and make the GitHub release**, with the three files attached. The files are never built again after
   this: what was validated is what is sent.

   ```sh
   git tag v<version> <commit> && git push origin v<version>
   gh release create v<version> --prerelease --title "Contexus <version>" --notes-file docs/release-notes-<name>.md \
     <folder>/contexus-<version>.tgz <folder>/Contexus.<version>.nupkg <folder>/SHA256SUMS
   ```

4. **Send the packages.** `npm_tag` is `next` unless the version is to become what `npm install contexus` gives.

   ```sh
   gh workflow run release.yml -f tag=v<version> -f nuget=true -f npm=true -f npm_tag=next
   ```

   If npm refuses the workflow, publish the same file by hand, as the owner:
   `npm publish <folder>/contexus-<version>.tgz --tag next`.

5. **List the version in the MCP Registry**, once both packages answer on their registries (nuget.org can take
   some minutes). The entry is `server.json` as it is at the tag; the registry checks that both packages are
   public and carry the name.

   ```sh
   gh workflow run release.yml -f tag=v<version> -f registry=true
   ```

6. **Check from the public registries**, in an empty folder, not from the checkout:

   ```sh
   npx -y contexus@<version> --version
   dotnet tool install Contexus --version <version> --tool-path <folder> && <folder>/contexus-dotnet --version
   curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=contexus"
   ```

   Then `index` and `mcp` in a small repository with each, as in the checklist. nuget.org signs the package, so
   the file it serves does not have the SHA-256 written in `SHA256SUMS`; npm serves the file unchanged.

## What the workflow takes

| Input | Meaning |
|---|---|
| `tag` | the release's tag, `v<version>`; the version is read from it |
| `nuget` | send `Contexus.<version>.nupkg` to nuget.org |
| `npm` | send `contexus-<version>.tgz` to npm, under `npm_tag` |
| `npm_tag` | `next` (the default) or `latest` |
| `registry` | list the version in the MCP Registry |
| `registry_deprecate` | a message: instead of listing, mark the tag's version as deprecated in the MCP Registry |

It stops before sending anything when the tag is not a version, when a file is missing from the release, or when a
file does not match `SHA256SUMS`. The registry's publisher tool is taken at a fixed version and checked by its
SHA-256, which is written in the workflow; a newer tool means changing both lines.

## When a version is superseded

| Where | How |
|---|---|
| MCP Registry | `gh workflow run release.yml -f tag=v<old version> -f registry_deprecate="<the reason, and the version to use>"` |
| nuget.org | the package's page, Manage package, Deprecation; by the owner, in the browser |
| npm | `npm deprecate contexus@<old version> "<the reason>"`; by the owner. Trusted Publishing does not cover this command |
| npm tags | `npm dist-tag add contexus@<version> latest` (or `next`); by the owner, or by the workflow's `npm_tag` at publication |
| GitHub | the old release's title and notes say which version replaces it and why |
| The repository | the old version's release notes say the same at the top |

A published version is never changed or removed: a correction is a new version.

## Not covered

- The npm step has never run. Its first use is the first real check of it.
- The workflow does not build, test, tag or write release notes; those stay a person's, on purpose.
- Signing beyond what the registries do themselves.
