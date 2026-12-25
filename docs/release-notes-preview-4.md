# Contexus 1.0.0-preview.4

> **Superseded by 1.0.0-preview.5. Do not use preview.4 with more than one repository on the same Atlassian site.**
> Preview.4 keeps one document store for the account, but treats it as belonging to the repository that synced
> last. `sources sync` in a second repository that chooses other projects or spaces deletes every document the first
> repository chose, with the history kept for them (the earlier states of Jira issues cannot be read from Jira
> again). Nothing is deleted at Atlassian; the loss is in the local store. Preview.5 fixes it and takes a preview.4
> store over as it is: see [release-notes-preview-5.md](release-notes-preview-5.md). Upgrade with
> `npx -y contexus@1.0.0-preview.5`, `npm install -g contexus@1.0.0-preview.5` or
> `dotnet tool update -g Contexus --version 1.0.0-preview.5`.

Released on 2026-12-24. This page is what a person upgrading needs to know. Both packages (`contexus` on npm,
`Contexus` on NuGet) are 1.0.0-preview.4 and are released as a pair. The last published version was 1.0.0-preview.1:
preview.3 was not published, and its work is in this one. "Changed" below is against preview.3.

## New

- **Set up through MCP, with nothing installed first.** `npx -y contexus@1.0.0-preview.4` (JavaScript and
  TypeScript; Node.js) or `dnx Contexus@1.0.0-preview.4 -y --` (.NET, with or without JavaScript; the .NET 10 SDK and
  Node.js) runs `init` and serves `mcp`. The READMEs start with it; installing a command is still there.

- **Jira and Confluence beside the code** (Atlassian Cloud; optional). `contexus sources sign-in`, `sync`, `status`,
  `sign-out`. Read-only, through Atlassian's MCP server; kept on your machine outside every repository; deleted on
  sign-out or when the access is taken away. See [knowledge-store.md](knowledge-store.md) and [privacy.md](privacy.md).
- **What can be chosen** in `.ctx/sources.json`: Jira projects, single issues, JQL filters; Confluence spaces, pages
  by id or address, and a page with the pages under it.
- **Versions.** Every version Confluence keeps is read; a Jira issue gets a version each time a sync finds it
  changed. `at=<time>` and `rev=<commit>` answer with the versions in force then.
- **Ties between documents and code**, made when a question is asked, by exact matches only: names written as code,
  file paths, routes, issue keys, page addresses, commits that name an issue, and lines of code that name one. They
  work for JavaScript, TypeScript and C#.
- **`contexus retrieve memory about=<…>`** and the MCP tool `memory`: intent, knowledge and history together for an
  issue, a page, a name, a file, a change or a requirement in words. `memory=intent,knowledge,history` filters any
  request.
- **Long documents** are cut into parts of at most 6,000 characters, each found and cited on its own.

## Changed

- Replies from a repository with no `.ctx/sources.json` are byte for byte what preview.3 gave.
- The MCP server lists one more tool, `memory`, and two more arguments on every tool: `memory` and
  `include_unconfirmed`.
- `README.md` no longer says that nothing ever uses the network: `sources` does, when you set it up.
- The first `index` after an upgrade says which version wrote the context it is reading again. From preview.3 it
  read again without saying why.

## Fixed

- **Security:** a YAML file written to do so (a list that holds itself, used as a key) ended the .NET reader's
  process while a repository was read. It came from YamlDotNet before 18.1.2 (GHSA-r5w3-c3gf-w53h) and is in
  preview.3 and earlier too. Nothing was disclosed or changed by it; the read stopped. Now 18.1.2.

## To know before relying on it

- **Documents that were not synced lately are left out.** With the default (`"auto": false`,
  `"freshness_minutes": 60`), documents drop out of replies an hour after a sync by hand, with a note saying so.
  Set `freshness_minutes` to how often your sources change, or `"auto": true`.
- **Removed access is found at the next sync, and only then.** Nothing asks Atlassian between syncs. With sync by
  hand (the default) what was read stays on the machine until you sync or sign out; replies leave it out once the
  last sync is older than `freshness_minutes`, unless it is asked for. With `"auto": true` the first question after
  that age syncs, is refused and deletes it. See "How soon a removal of access is noticed" in
  [privacy.md](privacy.md).
- **Jira times changes to the minute.** A question about a moment inside the minute of a change is not answered from
  that issue.
- No model is used: two documents that disagree are both given, and Contexus does not say which is right.
- Not read: Confluence comments, attachments, blog posts, whiteboards, databases; Jira attachments and work logs.
- Speed: with 2,000 documents a question takes about 1 to 4 s; with 10,000, 3 to 7 s.

## Not yet checked (see [preview-4-validation.md](preview-4-validation.md))

- Windows and Linux (x64) were run in CI: both test suites and the install check. Not run: Windows by hand with an
  agent, and Codex (Claude Code was checked).
- A site on a paid plan: page restrictions, a user who is not an admin.
- `web_links` for an issue that has a link, on a real site (the reply for an issue with none was seen).
- A real project of real size: the real-site check was 12 fictional documents and a small repository.

## Upgrading

Install both packages at the new version. The first `index` after an upgrade reads the code again and says so. A
knowledge store written by an earlier build of preview.4 is brought up to date when it is opened.
