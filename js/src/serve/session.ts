// What one session with the server has been told so far. The MCP server is one process for one session, so this is
// kept in the process; a question on the command line is a process of its own and is told everything, every time.
// Only wording depends on it: a thing said in full once is said shorter after, never left out.
const said = new Set<string>();
let live = false;

/** Called by the MCP server when it starts, and when a client initializes again: nothing has been said yet. */
export function begin(): void { live = true; said.clear(); }

/** True when this is to be said in full: outside a session always, in a session the first time. */
export function first(key: string): boolean {
  if (!live) return true;
  if (said.has(key)) return false;
  said.add(key);
  return true;
}
