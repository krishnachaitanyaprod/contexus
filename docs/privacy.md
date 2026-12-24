# Privacy: what Contexus reads, keeps and sends

Short version: reading code sends nothing anywhere. Reading Jira and Confluence is optional, starts only when you
sign in, only reads, and keeps what it read on your machine, outside every repository, until you sign out or lose
the access.

## Code

- The code is read on your machine and is never run. Nothing about it is sent over the network.
- What is written goes into `.ctx/` in the repository: names and structure, not values. Anything that looks like a
  secret or personal data is written as `[masked]`. `.env` files give the names of their settings, never the values.
- Who made a commit is never read out. Commit subjects are masked like values in code.

## Jira and Confluence (optional, since preview.4)

Nothing here happens until a repository has `.ctx/sources.json` and a person runs `contexus sources sign-in`.

### What uses the network

| Command | Talks to | Sends |
|---|---|---|
| `sources sign-in` | Atlassian's MCP server (`mcp.atlassian.com`) and the authorization server it names; your browser | a registration as a public client (no secret), and the OAuth request you approve in the browser |
| `sources sync` | the same | a token renewal; then read requests naming your site and what `sources.json` chooses: project keys, issue keys, your JQL, space keys, page ids |
| `sources sign-out` | the same | a request to take the access back |
| a question, with `"auto": true` only | the same | the same as `sync`, in a separate process, stopped after `timeout_seconds` |

Nothing else uses the network: not `index`, not a question, not the MCP server of Contexus. Nothing of your code,
your questions or your documents is sent to anyone. There is no hosted service, no telemetry and no model.

### What is asked for and what is read

- Read-only scopes only. A grant of more than reading is refused and not kept.
- Only tools on a fixed read list are called, and only when Atlassian's server itself marks them read-only. Tools
  that write, delete or use Rovo credits cannot be called, whatever the token would allow.
- Only the full text of a page is asked for: Atlassian's summaries and AI summaries are refused, so nothing a model
  wrote is taken for what a page says.
- Only what `sources.json` chooses is read. Confluence comments and attachments are not read.

### What is kept, and where

- Under your own data folder, per site and per account, never inside a repository or a git working tree (a folder
  there is refused): see [every file and where](knowledge-store.md#every-file-and-where).
- Kept: the text of issues, comments and pages, their titles, keys, addresses, versions and times; the change log of
  issues.
- Not kept: who reported, was assigned, wrote, commented or edited. An email address in a text becomes `[email]`; a
  mention or an account id becomes `[person]`. A change of a field that holds people says only that it changed.
- **Limit:** a person's name written as plain words in a text is not recognised and stays in the text.
- The account that signed in is kept as a hash of its id (the folder name), not as the id, a name or an address.
- The tokens are in a file only your user can read (0600). **Limit:** on Windows that mode is not enforced by the
  file system; the file is protected by your profile folder's own permissions.
- The store is not encrypted by Contexus. Sign-in warns when the disk is not encrypted (FileVault, BitLocker, LUKS)
  or when it cannot tell, and `sources status` shows it. Atlassian requires full-disk encryption for its data kept
  outside its products.

### When it is deleted

| When | What is deleted |
|---|---|
| `sources sign-out` | the tokens and every document kept for the account, with their history; the access is taken back at Atlassian when it answers |
| Atlassian refuses to renew the access (you removed the app, an admin did, the grant ran out) | the same, at the next sync: every sync renews first. Until that sync, what was read before is still on the machine but is left out of replies once it is older than `freshness_minutes` |
| a document is deleted, trashed or no longer readable by you | that document and its whole history, at the next sync |
| a choice is taken out of `sources.json` | its documents, at the next sync (and not answered from the moment it is taken out) |
| another account signs in for the same site | everything of the earlier account |

Deleted text is overwritten in the store file, not only unlinked (`secure_delete`, then the file is rewritten). What
a backup or a file-system snapshot kept is outside the file.

### Isolation

One store per site and account. A store is opened only for the site and account it was written for; a copy put in
another account's place is refused. With no one signed in, no document is answered at all.

## What stays open

Listed for review before a public release in [preview-4-compliance.md](preview-4-compliance.md).
