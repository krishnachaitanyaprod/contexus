// A Model Context Protocol server over stdin and stdout: JSON-RPC 2.0, one message per line. Read-only.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DocumentParams, instructions, Tools, call } from './tools.js';
import * as session from './session.js';

interface Request { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> }
const Protocols = ['2025-06-18', '2025-03-26', '2024-11-05'];

export function handle(req: Request, root: string, version: string): object | null {
  const ok = (result: object) => ({ jsonrpc: '2.0', id: req.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: req.id ?? null, error: { code, message } });
  if (req.id === undefined || req.id === null) return null; // a notification: nothing to answer
  if (typeof req.method !== 'string') return fail(-32600, 'not a request: it has no method');
  switch (req.method) {
    case 'initialize': {
      const asked = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '';
      return ok({ protocolVersion: Protocols.includes(asked) ? asked : Protocols[0], capabilities: { tools: {} }, serverInfo: { name: 'contexus', version }, instructions: instructions(existsSync(join(root, '.ctx', 'sources.json'))) });
    }
    case 'ping': return ok({});
    case 'tools/list': {
      // The parameters about documents are listed only where the repository configures documents: elsewhere they would be read by every session for nothing. A call that gives one is answered all the same.
      const documents = existsSync(join(root, '.ctx', 'sources.json'));
      const shown = (t: typeof Tools[number]) => documents ? t.properties : Object.fromEntries(Object.entries(t.properties).filter(([k]) => !DocumentParams.includes(k)));
      return ok({ tools: Tools.map(t => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: shown(t), required: t.required }, annotations: { readOnlyHint: true } })) });
    }
    case 'tools/call': {
      const name = typeof req.params?.name === 'string' ? req.params.name : '';
      const given = req.params?.arguments;
      if (given !== undefined && given !== null && (typeof given !== 'object' || Array.isArray(given))) return ok({ content: [{ type: 'text', text: `The arguments of ${name || 'a tool'} are an object of name: value, and this was ${Array.isArray(given) ? 'a list' : typeof given}.` }], isError: true });
      const args = (given ?? {}) as Record<string, unknown>;
      // Asked by an agent: only this repository, the folders in it and the services it lists are opened.
      const r = call(name, args, root, true);
      // Text only: some clients show the model the structured content alone when both are given.
      return ok({ content: [{ type: 'text', text: r.text }], isError: r.failed });
    }
    default: return fail(-32601, `unknown method ${req.method}`);
  }
}

/** One line of input: a request, a notification, or (as older versions of the protocol allow) a list of them. Never throws. */
export function answerLine(line: string, root: string, version: string): object | null {
  let msg: unknown;
  try { msg = JSON.parse(line); }
  catch { return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } }; }
  const one = (m: unknown): object | null => {
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'not a request: a request is an object with jsonrpc, id and method' } };
    try { return handle(m as Request, root, version); }
    catch (e) { return { jsonrpc: '2.0', id: (m as Request).id ?? null, error: { code: -32603, message: `the server failed on this request: ${(e as Error).message}` } }; }
  };
  if (Array.isArray(msg)) {
    if (msg.length === 0) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'an empty list of requests' } };
    const out = msg.map(one).filter((x): x is object => x !== null);
    return out.length > 0 ? out : null;
  }
  return one(msg);
}

export function serve(root: string, version: string): Promise<number> {
  session.begin();
  return new Promise(done => {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', line => {
      if (line.trim().length === 0) return;
      // A client that initializes again starts a session that has been told nothing.
      if (/"method"\s*:\s*"initialize"/.test(line)) session.begin();
      const answer = answerLine(line, root, version);
      if (answer) process.stdout.write(JSON.stringify(answer) + '\n');
    });
    rl.on('close', () => done(0));
  });
}
