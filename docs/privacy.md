# Privacy: what Contexus reads, keeps and sends

Short version: reading code sends nothing anywhere. Reading Jira and Confluence is optional, starts only when you
sign in, only reads, and keeps what it read on your machine, outside every repository, until you sign out or lose
the access. The text of issues, comments and pages is kept as written, so it can hold personal information that
people wrote into it.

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
- **The text itself can hold personal information.** Contexus removes what it can recognise by its form: the fields
  that name people, email addresses, mentions and account ids. It does not understand what a text says. Whatever a
  person wrote into an issue, a comment or a page is kept as written: a name in plain words ("ask Dana"), a phone
  number, a postal address, a customer's details, anything about someone's health, pay or conduct. Treat the store
  as holding whatever the documents you chose hold, and choose in `sources.json` with that in mind.
- A person named that way cannot be found or removed by account: Contexus keeps no account id to find them by. Their
  text goes when the document is edited at Atlassian and synced again, when it goes out of scope or can no longer be
  read, or when you sign out.
- The account that signed in is kept as a hash of its id (the folder name), not as the id, a name or an address.
- The tokens are in a file only your user can read (0600). **Limit:** on Windows that mode is not enforced by the
  file system; the file is protected by your profile folder's own permissions.
- The store is not encrypted by Contexus. Sign-in warns when the disk is not encrypted (FileVault, BitLocker, LUKS)
  or when it cannot tell, and `sources status` shows it. Atlassian requires full-disk encryption of
  Marketplace cloud apps that keep its data outside its products; whether that rule reaches a tool on your own
  machine is not settled, so an encrypted disk is the safe choice.

### When it is deleted

| When | What is deleted |
|---|---|
| `sources sign-out` | the tokens and every document kept for the account, with their history; the access is taken back at Atlassian when it answers |
| Atlassian refuses to renew the access (you removed the app, an admin did, the grant ran out) | the same, at the next sync and not before: see "How soon a removal of access is noticed" below |
| a document is deleted, trashed or no longer readable by you | that document and its whole history, at the next sync |
| a choice is taken out of `sources.json` | its documents, at the next sync (and not answered from the moment it is taken out) |
| another account signs in for the same site | everything of the earlier account |

Deleted text is overwritten in the store file, not only unlinked (`secure_delete`, then the file is rewritten). What
a backup or a file-system snapshot kept is outside the file.

### How soon a removal of access is noticed

Contexus learns that access was removed only when it syncs. Every sync first asks Atlassian to renew the access; a
refusal signs the account out and deletes its tokens and every document kept, before anything is read. Between syncs
nothing asks Atlassian, and a question is answered from the store on the machine. That the token still works says
nothing: Atlassian went on accepting a token it had already given after the app was removed (it had eight hours left
on the test site), which is why the renewal is asked for and not the token tried.

So the time between the removal and its effect is set by when the next sync runs:

| Setting | Given in replies as confirmed | Kept on the machine |
|---|---|---|
| `"auto": false` (the default) | until the last finished sync is older than `freshness_minutes` (60 by default). After that documents are left out and the reply says so; `include_unconfirmed=true` still gives them, marked NOT CONFIRMED | until the next `contexus sources sync` or `sources sign-out` by hand. There is no limit: a store that is never synced again is never deleted |
| `"auto": true` | the same, until `freshness_minutes` after the last finished sync | until the first question asked after that age: it syncs first, the renewal is refused, and everything is deleted. With no question asked, nothing syncs and the store stays |

- The longest that removed content is given as confirmed is therefore `freshness_minutes`, in both settings. Lower
  it to shorten that time; each minute less means more syncs.
- A sync that cannot reach Atlassian (no network, an error, the time limit of an automatic sync) deletes nothing
  and signs nobody out: only Atlassian's refusal does. Until a sync gets through, the content stays, unconfirmed.
- The same holds for one document you can no longer read while the app keeps its access: it is removed, with its
  history, at the next sync of its scope.
- To have it gone at once, run `contexus sources sign-out` (or `sources sync`) after removing the app.

### Who answers for the copy, who gets it, and where it is

- Contexus is not an Atlassian product. What it reads from Jira and Confluence and keeps on your machine is in the
  care of Contexus and of that machine, not of Atlassian: Atlassian is not responsible for its privacy, security or
  integrity once it is read.
- It is shared with no one. The project that makes Contexus never receives it, and has no service that could.
- It is stored only on the machine where you run Contexus, so in the country where that machine is, and nowhere
  else. A backup or a synced folder you set up yourself is yours to judge.

### Isolation

One store per site and account. A store is opened only for the site and account it was written for; a copy put in
another account's place is refused. With no one signed in, no document is answered at all.

## What stays open

Listed in [preview-4-compliance.md](preview-4-compliance.md), and read against Atlassian's published terms in
[preview-4-compliance-review.md](preview-4-compliance-review.md). Atlassian has not reviewed or approved Contexus, and
nothing here says it complies with Atlassian's terms: some of what those terms ask of a tool like this is not
settled by their text, and is listed there.
