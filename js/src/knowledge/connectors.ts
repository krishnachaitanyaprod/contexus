// The readers of each source, over the read-only MCP client. Built once the spike has the server's real tool list and
// replies (spike/atlassian-mcp/RESULTS.md): until then there is none, and a sync says so and reads nothing.
import type { Connector } from './engine.js';
import type { Mcp } from './mcp.js';
import type { Config } from './overlay.js';

export function connectorFor(_source: 'jira' | 'confluence', _mcp: Mcp, _c: Config): Connector | null {
  return null;
}
