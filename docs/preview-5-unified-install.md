# Preview.5 proposal: one installation

A proposal, not a plan agreed. Nothing of it is in preview.4, which keeps its two packages as they are.

## What is awkward today

Found while checking the setup for preview.4 (2026-12-24):

- **Two commands to choose between.** A person has to know whether their repository holds .NET code before they
  can pick `npx contexus` or `dnx Contexus`, and a repository with both languages needs the second.
- **The npm package does not read C# by itself.** Started with `npx` in a repository that holds C#, it answers for
  the JavaScript and says the .NET code was not read. It reads it only when the NuGet tool was installed with
  `dotnet tool install -g`, at the same version.
- **`init --agent` writes an entry that needs an installed command.** It writes `"command": "contexus"` (or
  `contexus-dotnet`). Run through `npx` or `dnx` with nothing installed, that entry does not start; the README
  therefore gives the agent's own `mcp add` command for that case.
- **The server tells a person to run `contexus init`** when the repository was never read, whatever command they
  started it with.
- **Two versions to keep the same.** The reader and the core refuse to work across versions, so both packages are
  always upgraded together.
- **`dnx` needs the .NET 10 SDK.** With .NET 8 or 9 the tool has to be installed first.

## What is proposed

1. **One installation experience.** One command to set up, the same for every repository, and one entry for the
   agent. The candidate: the npm package is the one a person names (`npx contexus …`), because Node.js is needed
   in every case and the .NET SDK only for .NET code.
2. **Languages found, readers discovered.** `init` and the server look at what the repository holds and say which
   readers it needs. A reader already on the machine is found wherever it is: installed for the account, in a
   project's tool manifest, or reachable through `dnx` at the version of the core.
3. **Language dependencies managed inside.** The core runs the .NET reader at its own version (through `dnx`, or a
   `dotnet tool` kept in Contexus's own folder), so nobody has to keep two versions the same by hand.
4. **No runtime is ever installed silently.** Contexus does not download or install Node.js, the .NET SDK or any
   other runtime. When one is missing it says which, why and how to install it, as it does today. Fetching its own
   reader package is said before it happens and can be refused; with it refused, that language is said to be unread.

Also to settle: an entry written by `init --agent` that starts however `init` itself was started, and a first
answer that reads the repository when it was never read (or says the exact command for the way it was started).

## What stays as it is

- Both packages keep being published; each still works alone as it does now.
- Nothing is run from the repository being read, and nothing is sent anywhere.
- The store, the tools and their replies do not change.

## To decide before any of it is built

- Whether fetching the reader package without a separate install step is acceptable to people who audit what a tool
  downloads, and what the question to the person looks like when the server is started by an agent, with no terminal.
- Whether `dnx` is required (the .NET 10 SDK), or .NET 8 and 9 are served by a tool kept in Contexus's own folder.
- Whether nuget.org's own marking of MCP servers (a package type, a `.mcp/server.json` in the package) is added.
