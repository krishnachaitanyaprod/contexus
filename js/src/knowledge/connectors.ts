// The readers of each source, over the read-only MCP client, built from the replies recorded on a test site
// (spike/atlassian-mcp/RESULTS.md).
import type { Connector } from './engine.js';
import type { Mcp } from './mcp.js';
import type { Config } from './overlay.js';
import { JiraReader } from './jira.js';
import { ConfluenceReader } from './confluence.js';

export function connectorFor(source: 'jira' | 'confluence', mcp: Mcp, c: Config): Connector | null {
  return source === 'jira' ? new JiraReader(mcp, c) : new ConfluenceReader(mcp, c);
}
