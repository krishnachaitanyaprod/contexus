// Reads Confluence pages through Atlassian's MCP server, from the replies recorded on a test site
// (spike/atlassian-mcp/RESULTS.md, "Reply formats seen").
//
// A scope is a space (every current page in it), one page, or one page with every page under it. What is kept of a page: its title and its full text, as
// markdown, split at its headings; and each earlier version Confluence keeps, read from Confluence itself. Comments and
// attachments are not read: the page's full text does not include them, and no tool that reads them is called. The
// text is always asked for in full (detail "full"), never as Atlassian's summary or AI summary. Who wrote or edited a
// page is not kept.
//
// Blog posts, whiteboards, databases and live docs are not read in this version.
import type { Connector, Gone, Listed, Read } from './engine.js';
import type { Mcp } from './mcp.js';
import type { Config } from './overlay.js';
import { ReadError, goneOrThrow, data } from './jira.js';
import { asMarkdown, sections } from './text.js';

interface Page {
  id: string; title?: string; status?: string; spaceId?: string; snapshotToken?: string;
  body?: { format?: string; value?: string };
  metadata?: { version?: { number?: number; createdAt?: string } };
}

export class ConfluenceReader implements Connector {
  readonly source = 'confluence' as const;
  private readonly spaces = new Map<string, string | null>();

  constructor(private readonly mcp: Mcp, private readonly c: Config) {}

  private ask(tool: string, args: Record<string, unknown>) { return this.mcp.call(tool, { cloudId: this.c.tenant, ...args }); }

  /** A space key's id, or null when no space with that key can be seen. */
  private async spaceId(key: string): Promise<string | null> {
    if (this.spaces.has(key)) return this.spaces.get(key)!;
    const r = await this.ask('listConfluenceSpaces', { keys: key, limit: 1 });
    if (r.isError) { goneOrThrow(r, `finding the space ${key}`); this.spaces.set(key, null); return null; }
    const found = (data<{ results?: { id?: string; key?: string }[] }>(r, `finding the space ${key}`).results ?? []).find(s => s.key === key);
    const id = found?.id ? String(found.id) : null;
    this.spaces.set(key, id);
    return id;
  }

  async list(scope: string, cursor: string | null): Promise<{ items: Listed[]; next: string | null } | Gone> {
    const page = /^confluence:page:(\d+)$/.exec(scope)?.[1];
    if (page) {
      const v = await this.current(page);
      return 'gone' in v ? v : { items: [{ id: `confluence:${page}`, version: v.number, updated: v.time }], next: null };
    }
    const tree = /^confluence:tree:(\d+)$/.exec(scope)?.[1];
    if (tree) return this.under(tree, scope, cursor);
    const key = /^confluence:space:(.+)$/.exec(scope)?.[1];
    if (!key) throw new ReadError(`${scope} is not a Confluence scope`);
    const space = await this.spaceId(key);
    if (space === null) return { gone: 'not-readable', detail: `no space with the key ${key} can be seen` };
    const r = await this.ask('listConfluenceContent', { type: 'page', spaceId: space, limit: 100, ...(cursor ? { cursor } : {}) });
    if (r.isError) return goneOrThrow(r, `listing ${scope}`);
    const d = data<{ results?: Page[]; _links?: { next?: string } }>(r, `listing ${scope}`);
    const items = (d.results ?? []).map(p => {
      const n = /^v:(\d+)$/.exec(p.snapshotToken ?? '')?.[1];
      if (!p.id || !n) throw new ReadError(`listing ${scope}: a page came without its id or version`);
      return { id: `confluence:${p.id}`, version: Number(n), updated: '' };
    });
    const next = d._links?.next ? new URL(d._links.next, 'https://x.invalid').searchParams.get('cursor') : null;
    return { items, next };
  }

  /**
   * A page and the pages under it, to any depth Confluence gives (10 levels). The form of the descendants reply was
   * not seen on the test site (the tool was added after access to it ended): it is read as Confluence's other lists
   * are, `results[{id, type, status}]` with the cursor in `_links.next`, and a reply in another form fails the
   * listing, which removes nothing. Only pages are taken; folders, whiteboards and databases under the page are not.
   * The first page of the list is the page itself.
   */
  private async under(root: string, scope: string, cursor: string | null): Promise<{ items: Listed[]; next: string | null } | Gone> {
    const items: Listed[] = [];
    if (cursor === null) {
      const v = await this.current(root);
      if ('gone' in v) return v;
      items.push({ id: `confluence:${root}`, version: v.number, updated: v.time });
    }
    const r = await this.ask('getConfluenceContentDescendants', { contentId: root, depth: 10, limit: 100, ...(cursor ? { cursor } : {}) });
    if (r.isError) return goneOrThrow(r, `listing ${scope}`);
    const d = data<{ results?: { id?: string | number; type?: string; status?: string }[]; _links?: { next?: string } }>(r, `listing ${scope}`);
    if (!Array.isArray(d.results)) throw new ReadError(`listing ${scope}: the reply was not a list of the pages under the page`);
    for (const p of d.results) {
      if (p.id === undefined || !/^\d+$/.test(String(p.id))) throw new ReadError(`listing ${scope}: an entry came without its id`);
      if ((p.type !== undefined && p.type !== 'page') || (p.status !== undefined && p.status !== 'current')) continue;
      const v = await this.current(String(p.id));
      // Listed under the page but refused when asked for: not readable by this identity, so not listed here.
      if (!('gone' in v)) items.push({ id: `confluence:${p.id}`, version: v.number, updated: v.time });
    }
    const next = d._links?.next ? new URL(d._links.next, 'https://x.invalid').searchParams.get('cursor') : null;
    return { items, next };
  }

  /** The newest version of one page, from its version list. */
  private async current(page: string): Promise<{ number: number; time: string } | Gone> {
    const r = await this.ask('listConfluenceContentVersions', { contentId: page, limit: 1 });
    if (r.isError) return goneOrThrow(r, `reading the versions of confluence:${page}`);
    const v = (data<{ results?: { number?: number; createdAt?: string }[] }>(r, `reading the versions of confluence:${page}`).results ?? [])[0];
    if (typeof v?.number !== 'number' || !v.createdAt) throw new ReadError(`confluence:${page} lists no version`);
    return { number: v.number, time: v.createdAt };
  }

  async read(id: string): Promise<Read | Gone> {
    const num = idOf(id);
    const r = await this.ask('getConfluenceContent', { contentId: num, detail: 'full', content_format: 'markdown' });
    if (r.isError) return goneOrThrow(r, `reading ${id}`);
    const p = data<Page>(r, `reading ${id}`);
    if (String(p.id) !== num) throw new ReadError(`reading ${id}: the reply was for other content`);
    const number = p.metadata?.version?.number ?? Number(/^v:(\d+)$/.exec(p.snapshotToken ?? '')?.[1]);
    const time = p.metadata?.version?.createdAt;
    if (!Number.isInteger(number) || !time) throw new ReadError(`reading ${id}: no version number or time`);
    if (typeof p.body?.value !== 'string') throw new ReadError(`reading ${id}: no text came with the page`);
    const out = this.view(id, p.title ?? null, number, time, p.body.value, p.body.format);
    if (p.status === 'trashed') out.trashed = 'it was put in the trash';
    return out;
  }

  async history(id: string): Promise<{ number: number; time: string }[]> {
    const num = idOf(id);
    const out: { number: number; time: string }[] = [];
    let cursor: string | null = null;
    do {
      const r = await this.ask('listConfluenceContentVersions', { contentId: num, limit: 250, ...(cursor ? { cursor } : {}) });
      if (r.isError) { goneOrThrow(r, `reading the versions of ${id}`); throw new ReadError(`the versions of ${id} could not be read`); }
      const d = data<{ results?: { number?: number; createdAt?: string }[]; _links?: { next?: string } }>(r, `reading the versions of ${id}`);
      for (const v of d.results ?? []) if (typeof v.number === 'number' && v.createdAt) out.push({ number: v.number, time: v.createdAt });
      cursor = d._links?.next ? new URL(d._links.next, 'https://x.invalid').searchParams.get('cursor') : null;
    } while (cursor);
    return out.sort((a, b) => b.number - a.number);
  }

  async readVersion(id: string, number: number): Promise<Read | Gone | null> {
    const num = idOf(id);
    const r = await this.ask('getConfluenceContentVersion', { contentId: num, versionNumber: number, content_format: 'markdown' });
    if (r.isError) return r.status === 404 ? null : goneOrThrow(r, `reading version ${number} of ${id}`);
    const d = data<{ version?: { number?: number; createdAt?: string }; body?: { format?: string; value?: string } }>(r, `reading version ${number} of ${id}`);
    if (d.version?.number !== number || !d.version.createdAt || typeof d.body?.value !== 'string') return null;
    // Confluence gives no title for an earlier version: the document's title stays the current one.
    return this.view(id, null, number, d.version.createdAt, d.body.value, d.body.format);
  }

  private view(id: string, title: string | null, number: number, time: string, body: string, format: string | undefined): Read {
    const secs = sections(asMarkdown(body, format), 'page', title, '');
    return {
      doc: { id, source: 'confluence', key: null, title, url: `${this.c.site}/wiki/pages/viewpage.action?pageId=${idOf(id)}` },
      version: { number, source_time: new Date(Date.parse(time)).toISOString(), how: 'observed' },
      sections: secs.length ? secs : [{ anchor: 'page', title, text: '' }],
      entities: [{ id, kind: 'confluence:page', name: title ?? `page ${idOf(id)}` }], edges: [],
    };
  }
}

const idOf = (id: string) => { const m = /^confluence:(\d+)$/.exec(id); if (!m) throw new ReadError(`${id} is not a Confluence page id`); return m[1]; };
