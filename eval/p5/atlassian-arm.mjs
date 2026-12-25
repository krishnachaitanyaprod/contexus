// The "atlassian" arm of the preview.5 comparison: Atlassian's remote MCP server, passed through to a coding agent
// over stdin and stdout. The agent sees Atlassian's own tool definitions and replies. Only the read tools the product
// may call are offered (ReadTools: read-only, none uses Rovo credits), and each call goes through the product's own
// client and this machine's existing read-only sign-in. Not part of any package.
import { createInterface } from 'node:readline';
import { Mcp, ReadTools } from '../../js/dist/knowledge/mcp.js';

const tenant = process.env.ARM_TENANT;
if (!tenant) { console.error('ARM_TENANT is not set'); process.exit(1); }
const mcp = new Mcp(tenant);
let offered = null;
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');

async function handle(req) {
  const ok = (result) => send({ jsonrpc: '2.0', id: req.id, result });
  if (req.id === undefined || req.id === null) return;
  if (req.method === 'initialize') return ok({ protocolVersion: req.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'atlassian', version: '1' } });
  if (req.method === 'ping') return ok({});
  if (req.method === 'tools/list') {
    if (!offered) {
      // The product's client keeps only a tool's name and marks; the agent is given Atlassian's whole definition
      // (description and parameters), asked for here through the same session.
      await mcp.tools();
      const all = []; let cursor;
      do {
        const r = await mcp.post({ jsonrpc: '2.0', id: mcp.id++, method: 'tools/list', params: cursor ? { cursor } : {} }, 'tools/list');
        all.push(...(r?.result?.tools ?? [])); cursor = r?.result?.nextCursor;
      } while (cursor);
      offered = all.filter(t => ReadTools.has(t.name) && t.annotations?.readOnlyHint === true);
    }
    return ok({ tools: offered });
  }
  if (req.method === 'tools/call') {
    const name = req.params?.name ?? '';
    const args = { ...(req.params?.arguments ?? {}) };
    // Set for the agent: the site, whatever it wrote (the tool that lists the sites an account can reach is not among
    // the approved read tools, so an agent can only guess the id, and Atlassian refuses a guess), and the full text
    // of a page (the product's client refuses a call without).
    args.cloudId = tenant;
    if (name === 'getConfluenceContent' && args.detail === undefined) args.detail = 'full';
    try {
      const r = await mcp.call(name, args);
      return ok({ content: [{ type: 'text', text: r.text }], isError: r.isError });
    } catch (e) { return ok({ content: [{ type: 'text', text: `error: ${e.message}` }], isError: true }); }
  }
  send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `unknown method ${req.method}` } });
}

let chain = Promise.resolve();
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return;
  let req; try { req = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } }); }
  chain = chain.then(() => handle(req)).catch(e => send({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32000, message: String(e.message ?? e) } }));
});
