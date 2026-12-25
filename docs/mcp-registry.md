# Listing Contexus in the MCP Registry

**Listed since 1.0.0-preview.4.** Versions are now listed by the release workflow, with the job's own identity and
no sign-in on a machine: see [release-automation.md](release-automation.md). 1.0.0-preview.5 is the latest;
1.0.0-preview.4 is marked deprecated there. The rest of this page is as it was written before the first listing.

This page says what the official registry (registry.modelcontextprotocol.io) asks for,
what is prepared in the repository, and what a person does when they decide to list it. The requirements were read
from the registry's own documentation on 2026-12-24; the registry calls itself a preview and says its rules and data
may still change.

## What the registry asks for

| Requirement | For Contexus |
|---|---|
| A `server.json` with `name`, `description` (100 characters at most) and `version` | [`server.json`](../server.json) at the top of the repository |
| A name in a namespace the publisher can prove: `io.github.<user>/…` by signing in to GitHub | `io.github.krishnachaitanyaprod/contexus`, from the repository's address. **Approved** by the owner on 2026-12-24. It is permanent once used |
| npm: `package.json` holds `"mcpName"` equal to that name | in `js/package.json` |
| NuGet: the package's README holds `mcp-name: <that name>`; a comment is enough | a comment at the top of `README.md`, which is the NuGet package's README |
| The packages are already on npmjs.org and nuget.org at the versions named | **not yet**: preview.4 is not published. The registry keeps only the description, never the packages |
| An exact version for each package: no range, no tag such as `next` | `1.0.0-preview.4` for both. Versions before a release (`1.0.0-beta.1` and the like) are accepted |
| One entry may name several packages | one entry, the npm and the NuGet package |

Each listed version can never be changed afterwards: a correction is a new version.

## What is prepared

- `server.json`: the name, a title, a 100-character description (the most allowed), the repository, and the two packages, each started
  with the one argument `mcp` over standard input and output. A client that follows it runs
  `npx contexus@1.0.0-preview.4 mcp` or `dnx Contexus@1.0.0-preview.4 -- mcp`.
- `mcpName` in the npm package and the `mcp-name` comment in the NuGet README. Both are inside the packages, so they
  had to be there before the packages are published; this is why they were added now.
- The descriptions and search words of both packages say what the server is.

An icon, added on 2026-12-24: `icons` in `server.json` names the two PNG files under `assets/` on the `main` branch
(512 by 512 and 128 by 128). The registry only keeps the addresses; they answer once the branch is merged.

## Checked

- `server.json` against the registry's schema (2025-12-11, fetched on 2026-12-24) with a general JSON Schema
  validator (ajv 6.14.0): valid. Five copies broken on purpose were all refused: a description of 101 characters, no
  version, a wrong transport, a name without a namespace, a wrong argument type.
- The name is the same in `server.json`, in the npm package's `package.json` and in the NuGet package's README.

## Not checked

- `server.json` with the registry's own tool (`mcp-publisher validate`): the tool is not installed here. At
  submission the registry also checks that the published packages carry the name, which can only run after
  publishing.
- Whether a client that starts the NuGet entry adds `-y` to `dnx`. Without it `dnx` asks before the first download.
  If clients do not, the entry needs `runtimeArguments` for it; the documentation read does not say.
- nuget.org has its own way to mark a package as an MCP server (a package type and a `.mcp/server.json` inside the
  package). It is not needed for this registry and would change how the package is built, so it is left for later.

## When a person decides to list it

After both packages are published, and not before:

```sh
brew install mcp-publisher        # or the release file from the registry's repository
mcp-publisher validate            # in the repository's top folder: checks server.json, publishes nothing
mcp-publisher login github        # as the owner of the namespace
mcp-publisher publish
```

With every later release: the two versions and the top-level `version` in `server.json` are raised with the packages.
