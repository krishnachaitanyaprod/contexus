# Question to Atlassian: keeping a local copy of content read through the Rovo MCP server

Send to: Atlassian developer support (https://developer.atlassian.com/support). If they redirect you, use the ECOSYSTEM service desk.

---

**Subject:** Rules for a local, customer-run client that keeps a copy of content read through the Rovo MCP server

Hello,

We build a developer tool that runs on a user's own machine as a command-line program and a local MCP server. It is not a Marketplace app, and it has no hosted backend.

It would connect to `https://mcp.atlassian.com/v2/mcp` with OAuth 2.1, registering itself dynamically as a public client with PKCE and a localhost redirect. It would request only these scopes: `read:jira:agent-interface`, `search:jira:agent-interface`, `read:confluence:agent-interface`, `search:confluence:agent-interface` and `offline_access`. It calls only tools that don't consume Rovo credits.

It would read issues (with their comments and change history) and pages (with their version history) from projects and spaces the user chooses. It would keep a copy on the user's machine, so the user's coding assistant can answer questions about the code with the related business documents alongside. The copy stays outside every source-code repository, separate for each site and signed-in account. When the user loses access to a document, or the document is deleted, its copy and history are removed. Names, emails and avatars are not stored.

Our questions:

1. Does Atlassian permit a client like this to keep a local copy of Jira and Confluence content retrieved through the Rovo MCP server? If so, is there a maximum retention period, or a required re-check interval?
2. Do the Atlassian Developer Terms (section 9, End User Data) and the app security requirements apply to such a client? Those requirements include full-disk encryption at rest, tokens stored securely, and no personal data in logs.
3. If the copy contains personal data only as account IDs and @mentions inside text, must the client use the Personal data reporting API? That API is described for 3LO apps. If it must, which token does it use, since there is no app owner account?
4. Does section 6(d) of the Developer Terms allow a sync the user starts, and an optional automatic re-sync when the user next runs the tool?
5. Is a localhost redirect supported for dynamically registered clients, and must a site admin add it on the Rovo MCP server's Domains tab?
6. Is using the Rovo MCP server for this kind of read and sync use permitted, or should such a tool be a Forge app instead?

Thank you.
