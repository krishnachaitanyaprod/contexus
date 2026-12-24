// A client for Atlassian's MCP server over streamable HTTP, that can only read. Every tool it calls must be on the list
// below: tools that read or search Jira and Confluence and are not marked by Atlassian as using Rovo credits. A tool
// that writes, deletes, manages, or uses credits cannot be called from here, whatever the token would allow.
import * as auth from './auth.js';

/** Read and search tools only, none of them "Enriched" (Atlassian's mark for tools that use Rovo credits). */
export const ReadTools = new Set([
  'getAccessibleAtlassianResources',
  'listJiraProjects', 'searchJiraIssuesUsingJql', 'getJiraIssue', 'listJiraIssueComments', 'listJiraIssueChangelogs',
  'listConfluenceSpaces', 'getConfluenceSpace', 'searchConfluence', 'listConfluenceContent', 'getConfluenceContent',
  'listConfluenceContentVersions', 'getConfluenceContentVersion',
]);
/** v2 reaches most tools through these two; the tool they name is held to the same list. */
const Discovery = new Set(['discover', 'executeRead']);

export class McpError extends Error {
  constructor(message: string, readonly kind: 'transient' | 'refused' | 'protocol' | 'not-allowed', readonly status?: number) { super(message); }
}

export interface Reply { isError: boolean; text: string; structured: unknown }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const Protocol = '2025-06-18';

export class Mcp {
  private session: string | null = null;
  private ready = false;
  private id = 1;
  /** Every request's outcome, for the sync's own record: tool, status, milliseconds. Never a body or a token. */
  readonly calls: { tool: string; status: number; ms: number; retried: number }[] = [];

  constructor(private readonly tenant: string, private readonly timeoutMs = 60_000, private readonly tries = 5) {}

  private async post(body: Record<string, unknown>, tool: string): Promise<Record<string, unknown> | null> {
    let { token } = await auth.access(this.tenant);
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`, 'mcp-protocol-version': Protocol };
      if (this.session) headers['mcp-session-id'] = this.session;
      let res: Response;
      try { res = await fetch(auth.resource(), { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) }); }
      catch (e) {
        this.calls.push({ tool, status: 0, ms: Date.now() - started, retried: attempt });
        if (attempt + 1 >= this.tries) throw new McpError(`${tool}: no reply from Atlassian (${(e as Error).message})`, 'transient');
        await sleep(backoff(attempt)); continue;
      }
      this.calls.push({ tool, status: res.status, ms: Date.now() - started, retried: attempt });
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.session = sid;
      if (res.status === 401 && !renewed) { renewed = true; ({ token } = await auth.access(this.tenant, true)); continue; }
      if (res.status === 404 && this.session && body.method !== 'initialize') { this.session = null; this.ready = false; await this.start(); continue; }
      if (res.status === 429 || res.status >= 500) {
        const text = await res.text();
        if (attempt + 1 >= this.tries) throw new McpError(`${tool}: Atlassian answered ${res.status} ${text.slice(0, 120)}`, 'transient', res.status);
        const after = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 120_000) : backoff(attempt)); continue;
      }
      const text = await res.text();
      if (res.status === 401 || res.status === 403) throw new McpError(`${tool}: Atlassian refused the request (${res.status})`, 'refused', res.status);
      if (!res.ok && res.status !== 202) throw new McpError(`${tool}: Atlassian answered ${res.status} ${text.slice(0, 200)}`, 'protocol', res.status);
      if (!('id' in body)) return null;
      return parse(text, res.headers.get('content-type') ?? '', body.id as number, tool);
    }
  }

  private async start(): Promise<void> {
    const r = await this.post({ jsonrpc: '2.0', id: this.id++, method: 'initialize',
      params: { protocolVersion: Protocol, capabilities: {}, clientInfo: { name: 'contexus', version: '1' } } }, 'initialize');
    if (!r?.result) throw new McpError(`initialize: ${JSON.stringify(r?.error ?? r).slice(0, 200)}`, 'protocol');
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, 'initialized');
    this.ready = true;
  }

  /** Calls a read tool. `via` names the v2 discovery tool that reaches it, when it is not exposed directly. */
  async call(tool: string, args: Record<string, unknown>, via?: 'executeRead'): Promise<Reply> {
    if (!ReadTools.has(tool)) throw new McpError(`${tool} is not a read tool Contexus may call`, 'not-allowed');
    if (via && !Discovery.has(via)) throw new McpError(`${via} is not a way to reach a tool`, 'not-allowed');
    if (!this.ready) await this.start();
    const params = via ? { name: via, arguments: { tool, arguments: args } } : { name: tool, arguments: args };
    const r = await this.post({ jsonrpc: '2.0', id: this.id++, method: 'tools/call', params }, tool);
    if (r?.error) throw new McpError(`${tool}: ${JSON.stringify(r.error).slice(0, 300)}`, 'protocol');
    const result = (r?.result ?? {}) as { content?: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
    return { isError: result.isError === true, text: (result.content ?? []).filter(c => c.type === 'text').map(c => c.text ?? '').join('\n'), structured: result.structuredContent ?? null };
  }

  /** The tools the server offers this identity: names and annotations only. */
  async tools(): Promise<{ name: string; annotations?: unknown }[]> {
    if (!this.ready) await this.start();
    const all: { name: string; annotations?: unknown }[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.post({ jsonrpc: '2.0', id: this.id++, method: 'tools/list', params: cursor ? { cursor } : {} }, 'tools/list');
      const res = (r?.result ?? {}) as { tools?: { name: string; annotations?: unknown }[]; nextCursor?: string };
      all.push(...(res.tools ?? []).map(t => ({ name: t.name, annotations: t.annotations })));
      cursor = res.nextCursor;
    } while (cursor);
    return all;
  }
}

const backoff = (attempt: number) => Math.min(500 * 2 ** attempt, 30_000) * (0.75 + Math.random() / 2);

function parse(text: string, type: string, id: number, tool: string): Record<string, unknown> {
  if (type.includes('text/event-stream')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
      if (!data) continue;
      try { const m = JSON.parse(data) as Record<string, unknown>; if (m.id === id) return m; } catch { /* not a message */ }
    }
    throw new McpError(`${tool}: the event stream held no reply`, 'protocol');
  }
  try { return JSON.parse(text) as Record<string, unknown>; } catch { throw new McpError(`${tool}: the reply was not JSON`, 'protocol'); }
}
