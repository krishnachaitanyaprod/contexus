// A Model Context Protocol server over stdin and stdout: JSON-RPC 2.0, one message per line. Read-only.
import { createInterface } from 'node:readline';
import { Instructions, Tools, call } from './tools.js';

interface Request { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> }
const Protocols = ['2025-06-18', '2025-03-26', '2024-11-05'];

export function handle(req: Request, root: string, version: string): object | null {
  const ok = (result: object) => ({ jsonrpc: '2.0', id: req.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: req.id ?? null, error: { code, message } });
  if (req.id === undefined || req.id === null) return null; // a notification: nothing to answer
  switch (req.method) {
    case 'initialize': {
      const asked = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '';
      return ok({ protocolVersion: Protocols.includes(asked) ? asked : Protocols[0], capabilities: { tools: {} }, serverInfo: { name: 'contexus', version }, instructions: Instructions });
    }
    case 'ping': return ok({});
    case 'tools/list':
      return ok({ tools: Tools.map(t => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.properties, required: t.required }, annotations: { readOnlyHint: true } })) });
    case 'tools/call': {
      const name = typeof req.params?.name === 'string' ? req.params.name : '';
      const args = (typeof req.params?.arguments === 'object' && req.params.arguments !== null ? req.params.arguments : {}) as Record<string, unknown>;
      const r = call(name, args, root);
      // Text only: some clients show the model the structured content alone when both are given.
      return ok({ content: [{ type: 'text', text: r.text }], isError: r.failed });
    }
    default: return fail(-32601, `unknown method ${req.method ?? ''}`);
  }
}

export function serve(root: string, version: string): Promise<number> {
  return new Promise(done => {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', line => {
      if (line.trim().length === 0) return;
      let answer: object | null;
      try { answer = handle(JSON.parse(line) as Request, root, version); }
      catch { answer = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } }; }
      if (answer) process.stdout.write(JSON.stringify(answer) + '\n');
    });
    rl.on('close', () => done(0));
  });
}
