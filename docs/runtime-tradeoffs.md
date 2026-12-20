# Runtime of the shared retrieval and MCP layer

Milestone 1 wrote this layer in TypeScript, inside the JavaScript package (`js/src/serve`). That is a choice
for the milestone, not a fixed part of the architecture. This note says what keeps it replaceable and what
would decide it.

## What the layer depends on

Only files: `.ctx/store.db` (docs/schema-v1.md), `.ctx/links.json`, the working tree, and `git`. It imports no
reader code. From the rest of the package it uses the SQLite opener, the safe git arguments and the word search
over the `search` table. A port to another runtime re-implements about 900 lines against the same files, and
`js/test/serve.test.js` states the behaviour it must keep.

## Options

| | TypeScript on Node (now) | C# in the .NET tool | Both, from one specification | One native binary (Rust or Go) |
|---|---|---|---|---|
| A .NET-only team | Needs Node 22.13 or newer | Nothing extra | Nothing extra | Nothing extra |
| A JavaScript-only team | Nothing extra | Needs the .NET SDK | Nothing extra | Nothing extra |
| How agents start it | `npx contexus mcp`, common for MCP servers | `contexus mcp` after `dotnet tool install` | Either | A download per platform |
| SQLite | Built into Node, no native add-on | Native library per platform, already shipped (package size) | Both | Bundled |
| Start-up time | About 0.3 s per call measured here | Not measured | — | Not measured |
| Cost to maintain | One copy | One copy | Two copies that drift (the present state of `brief`) | One copy, plus a third toolchain and release signing |
| A third language's harvester | Unaffected | Unaffected | A third copy asked for | Unaffected |

## What is not known yet

- Whether .NET teams accept Node as a requirement for the server. This is a question for users, not for a test.
- Start-up time of the .NET tool for a single query, and of both on Windows.
- Whether retrieval needs anything a harvester has in memory (so far it does not).

## Recommendation

Keep one copy. Stay on TypeScript until the agent benchmark says the layer is worth keeping at all, then ask
two or three .NET teams about Node. If it is a blocker, port to C# and retire the TypeScript copy, or move to a
native binary if a third harvester language is planned by then. Do not maintain two copies.

## Decided in Milestone 3

One copy, in TypeScript: the second implementation in C# (linking, pages, questions, diff) is removed and the
.NET tool hands those commands to the core. The .NET tool therefore needs Node.js 22.13 or newer. Whether .NET
teams accept that is still a question for users; the reader stays a program of its own (`contexus harvest`), so
a core in another runtime would need no change to it. docs/one-core.md has the layout and the dependencies.
