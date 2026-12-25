// A client for Atlassian's MCP server over streamable HTTP, that can only read. Every tool it calls must be on the list
// below: tools that read or search Jira and Confluence and are not marked by Atlassian as using Rovo credits. A tool
// that writes, deletes, manages, or uses credits cannot be called from here, whatever the token would allow.
//
// The server's default tool list reaches most tools only through a generic "executeRead"; asked with ?tools=all it
// lists each tool by name with its own annotations, and those are what this client calls. Before the first call it
// reads that list, and refuses a tool the server does not mark readOnlyHint.
import * as auth from './auth.js';

/** Read and search tools only, none of them "Enriched" (Atlassian's mark for tools that use Rovo credits). */
export const ReadTools = new Set([
  'searchJiraIssuesUsingJql', 'getJiraIssue', 'listJiraIssueComments', 'listJiraIssueChangelogs',
  'listConfluenceSpaces', 'listConfluenceContent', 'getConfluenceContent',
  'listConfluenceContentVersions', 'getConfluenceContentVersion',
  // Called only when .ctx/sources.json asks for them: the pages under a page ("children": true), and the pages and
  // addresses an issue links to under "Web links" ("web_links": true).
  'getConfluenceContentDescendants', 'listJiraIssueRemoteIssueLinks',
]);

/**
 * Arguments a tool may not be given. getConfluenceContent can return an AI summary of a page (detail: ai_summary) or
 * an excerpt; only the full text is ever asked for, so nothing written by a model is taken for what a page says.
 */
function checkArgs(tool: string, args: Record<string, unknown>): void {
  if ('detail' in args && args.detail !== 'full') throw new McpError(`${tool}: only the full text is read (detail "${String(args.detail)}" is refused)`, 'not-allowed');
  if (tool === 'getConfluenceContent' && args.detail !== 'full') throw new McpError(`${tool}: detail "full" must be asked for`, 'not-allowed');
  for (const k of ['content_format', 'responseContentFormat']) if (k in args && args[k] !== 'markdown' && args[k] !== 'html') throw new McpError(`${tool}: ${k} "${String(args[k])}" is refused`, 'not-allowed');
  for (const k of ['includeEditableFields', 'draft', 'reactionDetail']) if (k in args && args[k] !== false && args[k] !== 'none') throw new McpError(`${tool}: ${k} is not asked for`, 'not-allowed');
}

export class McpError extends Error {
  constructor(message: string, readonly kind: 'transient' | 'refused' | 'protocol' | 'not-allowed', readonly status?: number) { super(message); }
}

/** A tool's reply. `status` is the HTTP status Atlassian's tool reports for an error ({"error":true,"statusCode":404}). */
export interface Reply { isError: boolean; text: string; structured: unknown; status?: number; json?: unknown }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const Protocol = '2025-06-18';

export class Mcp {
  private session: string | null = null;
  private ready = false;
  private id = 1;
  private readOnly: Map<string, boolean> | null = null;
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
      try { res = await fetch(endpoint(), { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) }); }
      catch (e) {
        this.calls.push({ tool, status: 0, ms: Date.now() - started, retried: attempt });
        if (attempt + 1 >= this.tries) throw new McpError(`${tool}: no reply from Atlassian (${(e as Error).message})`, 'transient');
        await sleep(backoff(attempt)); continue;
      }
      this.calls.push({ tool, status: res.status, ms: Date.now() - started, retried: attempt });
      await pace(res.headers);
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

  /** Calls a read tool by name. An error Atlassian's tool says is passing (429, 5xx) is tried again, like a failed request. */
  async call(tool: string, args: Record<string, unknown>): Promise<Reply> {
    if (!ReadTools.has(tool)) throw new McpError(`${tool} is not a read tool Contexus may call`, 'not-allowed');
    checkArgs(tool, args);
    if (!this.ready) await this.start();
    if (!this.readOnly) this.readOnly = new Map((await this.tools()).map(t => [t.name, (t.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint === true]));
    if (this.readOnly.get(tool) !== true) throw new McpError(this.readOnly.has(tool) ? `${tool} is not marked read-only by the server; not called` : `${tool} is not offered by the server to this sign-in, so it was not called: the permission for it was most likely not granted (\`contexus sources status\` says which); run \`contexus sources sign-in\` again and leave every item ticked`, 'not-allowed');
    for (let attempt = 0; ; attempt++) {
      const r = await this.post({ jsonrpc: '2.0', id: this.id++, method: 'tools/call', params: { name: tool, arguments: args } }, tool);
      if (r?.error) throw new McpError(`${tool}: ${JSON.stringify(r.error).slice(0, 300)}`, 'protocol');
      const result = (r?.result ?? {}) as { content?: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
      const text = (result.content ?? []).filter(c => c.type === 'text').map(c => c.text ?? '').join('\n');
      let json: unknown;
      try { json = JSON.parse(text); } catch { json = undefined; }
      const code = (json as { statusCode?: unknown } | undefined)?.statusCode;
      const status = result.isError === true && typeof code === 'number' ? code : undefined;
      if (status !== undefined && (status === 429 || status >= 500) && attempt + 1 < this.tries) { await sleep(backoff(attempt)); continue; }
      return { isError: result.isError === true, text, structured: result.structuredContent ?? null, status, json };
    }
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

/** Every tool the server has, each by its own name: the default list hides most of them behind executeRead. */
const endpoint = () => { const u = new URL(auth.resource()); u.searchParams.set('tools', 'all'); return u.toString(); };

/** Atlassian allows a number of calls a minute (x-ratelimit-*): when almost none are left, waits for the next minute. */
async function pace(h: Headers): Promise<void> {
  const left = Number(h.get('x-ratelimit-remaining')), reset = Number(h.get('x-ratelimit-reset'));
  if (!h.has('x-ratelimit-remaining') || !Number.isFinite(left) || left > 2 || !Number.isFinite(reset)) return;
  const wait = (reset > 1e12 ? reset : reset * 1000) - Date.now();
  if (wait > 0) await sleep(Math.min(wait + 250, 65_000));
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
