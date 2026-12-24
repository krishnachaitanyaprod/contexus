// Reads Jira issues through Atlassian's MCP server: a project, issues named by key, or what a JQL filter finds, from the replies recorded on a test site
// (spike/atlassian-mcp/RESULTS.md, "Reply formats seen").
//
// What is kept of an issue: its key, summary, type, status, priority, labels, components and fix versions; its
// description; every comment's text and when it was written or edited; and every change Jira's change log records,
// with the value before and after and when. No person is named: reporter, assignee and comment and change authors are
// not read into the store, and a mention becomes [person].
//
// Jira gives an issue no version number, and its "updated" time comes only to the minute. A version here is one state
// of the issue as Contexus read it: numbered by Contexus in the order read, timed by Jira's "updated". The engine reads
// an issue again when its "updated" differs from the one held, or when the last read was within that same minute, so an
// edit made in the minute of a read is not missed. Jira keeps no earlier text of a comment or of most fields, so no
// earlier version is put together: what the change log says of earlier values is kept as the change log, under the
// version read.
import type { Connector, Gone, Listed, Read } from './engine.js';
import type { Mcp, Reply } from './mcp.js';
import type { Config } from './overlay.js';
import type { KEntity, Section } from './db.js';
import { asMarkdown, sections, split } from './text.js';

export class ReadError extends Error {}

/** A reply that is an error: Gone when Atlassian says the item is not there or not allowed, else a ReadError (kept, tried next time). */
export function goneOrThrow(r: Reply, what: string): Gone {
  const msg = String((r.json as { message?: unknown } | undefined)?.message ?? r.text).slice(0, 300);
  if (r.status === 404) return { gone: 'not-readable', detail: msg };
  if (r.status === 403) return { gone: 'forbidden', detail: msg };
  throw new ReadError(`${what}: ${r.status ? `Atlassian answered ${r.status}: ` : ''}${msg}`);
}

export function data<T>(r: Reply, what: string): T {
  const d = (r.json as { data?: unknown } | undefined)?.data;
  if (d === undefined || d === null || typeof d !== 'object') throw new ReadError(`${what}: the reply was not in the form expected (${r.text.slice(0, 120)})`);
  return d as T;
}

interface Issue {
  id: string; key: string;
  fields: {
    summary?: string; description?: string | null; updated?: string; created?: string;
    issuetype?: { name?: string }; status?: { name?: string }; priority?: { name?: string } | null; project?: { key?: string };
    labels?: string[]; components?: { name?: string }[]; fixVersions?: { name?: string }[];
    comment?: { total?: number; comments?: Comment[] };
  };
  appliedContentFormat?: string;
}
interface Comment { id: string; body?: string; created?: string; updated?: string }
interface Change { id: string; created: string; items: { field?: string; fieldId?: string; from?: string | null; to?: string | null; fromString?: string | null; toString?: string | null }[] }
/** Fields whose values are people. */
const PersonFields = /^(assignee|reporter|creator|watchers?|voters?|approvers?|request participants|participants|team members|mentioned|user|owner)$/i;
/** A raw value that is an Atlassian account id: the field holds a person, whatever it is called. */
const AccountId = /^(?:\d{6}:[0-9a-f-]{36}|[0-9a-f]{24}|qm:[0-9a-f-]+:[0-9a-f-]+)(?:,|$)/i;
const holdsPerson = (it: Change['items'][number]) => PersonFields.test(it.field ?? '') || PersonFields.test(it.fieldId ?? '') || AccountId.test(it.from ?? '') || AccountId.test(it.to ?? '');

export class JiraReader implements Connector {
  readonly source = 'jira' as const;
  readonly numbering = 'observed' as const;
  readonly precisionMs = 60_000;

  constructor(private readonly mcp: Mcp, private readonly c: Config) {}

  private ask(tool: string, args: Record<string, unknown>) { return this.mcp.call(tool, { cloudId: this.c.tenant, ...args }); }

  async list(scope: string, cursor: string | null): Promise<{ items: Listed[]; next: string | null } | Gone> {
    const one = /^jira:issue:([A-Z][A-Z0-9_]*-\d+)$/.exec(scope)?.[1];
    if (one) {
      // One issue named by its key: asked for by that key, never searched for, so nothing else can come back.
      const r = await this.ask('getJiraIssue', { issueIdOrKey: one, view: 'full', responseContentFormat: 'markdown' });
      if (r.isError) return goneOrThrow(r, `listing ${scope}`);
      const i = data<Issue>(r, `listing ${scope}`);
      if (!i.id || !i.fields?.updated) throw new ReadError(`listing ${scope}: the issue came without its id or updated time`);
      // A key Jira answers with another issue's key was moved to another project: it is no longer the issue chosen.
      if (i.key !== one) return { gone: 'not-readable', detail: `${one} is now ${i.key}` };
      return { items: [{ id: `jira:${i.id}`, version: 0, updated: iso(i.fields.updated) }], next: null };
    }
    const key = /^jira:project:([A-Z][A-Z0-9_]*)$/.exec(scope)?.[1];
    const filter = /^jira:jql:(.+)$/s.exec(scope)?.[1];
    if (!key && !filter) throw new ReadError(`${scope} is not a Jira scope`);
    // A filter is asked for as it is written, in brackets, with only the order added: it finds what it says and no more.
    const jql = key ? `project = "${key}" ORDER BY id ASC` : `(${filter}) ORDER BY id ASC`;
    const r = await this.ask('searchJiraIssuesUsingJql', { jql, maxResults: 100, fields: ['updated'], ...(cursor ? { nextPageToken: cursor } : {}) });
    if (r.isError) {
      // JQL naming a project the identity cannot see says the project does not exist, whether it was deleted or the
      // access was taken away: either way nothing of it may be kept. Any other fault in a filter (a word it does not
      // know, a missing bracket) is a failed listing: nothing is removed, and the sync says what Jira said.
      const msg = String((r.json as { message?: unknown } | undefined)?.message ?? '');
      if (r.status === 400 && /does not exist for the field 'project'/i.test(msg)) return { gone: 'not-readable', detail: msg.slice(0, 200) };
      return goneOrThrow(r, `listing ${scope}`);
    }
    const d = data<{ issues?: Issue[]; nextPageToken?: string; isLast?: boolean }>(r, `listing ${scope}`);
    const items = (d.issues ?? []).map(i => {
      if (!i.id || !i.fields?.updated) throw new ReadError(`listing ${scope}: an issue came without its id or updated time`);
      return { id: `jira:${i.id}`, version: 0, updated: iso(i.fields.updated) };
    });
    return { items, next: d.isLast === false && d.nextPageToken ? d.nextPageToken : null };
  }

  async read(id: string): Promise<Read | Gone> {
    const num = idOf(id);
    const r = await this.ask('getJiraIssue', { issueIdOrKey: num, view: 'full', responseContentFormat: 'markdown' });
    if (r.isError) return goneOrThrow(r, `reading ${id}`);
    const issue = data<Issue>(r, `reading ${id}`);
    if (String(issue.id) !== num || !issue.key) throw new ReadError(`reading ${id}: the reply was for another issue`);
    const f = issue.fields ?? {};
    if (!f.updated) throw new ReadError(`reading ${id}: no updated time`);
    let comments = f.comment?.comments ?? [];
    if ((f.comment?.total ?? 0) > comments.length) comments = await this.comments(num);
    const changes = await this.changes(num);
    const links = this.c.webLinks ? await this.webLinks(num) : [];

    const summary = f.summary ?? '';
    const facts = [
      ['Type', f.issuetype?.name], ['Status', f.status?.name], ['Priority', f.priority?.name ?? undefined],
      ['Labels', f.labels?.join(', ')], ['Components', f.components?.map(c => c.name).filter(Boolean).join(', ')],
      ['Fix versions', f.fixVersions?.map(v => v.name).filter(Boolean).join(', ')],
    ].filter(([, v]) => v) as [string, string][];
    const secs: Section[] = [{ anchor: 'issue', title: `${issue.key}: ${summary}`, text: facts.map(([k, v]) => `${k}: ${v}.`).join(' ') }];
    if (f.description) secs.push(...sections(asMarkdown(f.description, issue.appliedContentFormat), 'description', 'Description', 'description-'));
    for (const c of [...comments].sort((a, b) => Number(a.id) - Number(b.id))) {
      const when = c.created ? iso(c.created) : null;
      const edited = c.updated && c.created && c.updated !== c.created ? `, edited ${iso(c.updated)}` : '';
      secs.push({ anchor: `comment-${c.id}`, title: `Comment${when ? ` of ${when}` : ''}${edited}`, text: asMarkdown(c.body ?? '', issue.appliedContentFormat) });
    }
    for (const ch of changes) {
      // A change of who an issue is assigned to or reported by would name the people: only that it changed is kept.
      const lines = ch.items.map(it => (holdsPerson(it) ? `${it.field} changed.`
        : `${it.field ?? 'a field'} changed from ${quote(it.fromString)} to ${quote(it.toString)}.`));
      secs.push({ anchor: `change-${ch.id}`, title: `Change of ${iso(ch.created)}`, text: lines.join('\n') });
    }
    // What the issue links to under "Web links", as Jira lists it: the address and the title given to the link.
    if (links.length) secs.push({ anchor: 'web-links', title: 'Web links', text: links.map(l => `- ${l.title ? `${l.title}: ` : ''}${l.url}`).join('\n') });
    const entities: KEntity[] = [{ id, kind: 'jira:issue', name: summary || issue.key, attrs: { key: issue.key, project: f.project?.key ?? null } }];
    return {
      doc: { id, source: 'jira', key: issue.key, title: summary || null, url: `${this.c.site}/browse/${issue.key}` },
      version: { number: 0, source_time: iso(f.updated), how: 'observed' },
      sections: secs.flatMap(split), entities, edges: [],
    };
  }

  /** Jira keeps no earlier version of an issue to read. */
  async history(): Promise<{ number: number; time: string }[]> { return []; }
  async readVersion(): Promise<null> { return null; }

  private async comments(num: string): Promise<Comment[]> {
    const out: Comment[] = [];
    for (let start = 0; ; ) {
      const r = await this.ask('listJiraIssueComments', { issueIdOrKey: num, startAt: start, maxResults: 100, orderBy: 'created', responseContentFormat: 'markdown' });
      if (r.isError) { goneOrThrow(r, `reading the comments of jira:${num}`); throw new ReadError(`the comments of jira:${num} could not be read`); }
      const d = data<{ comments?: Comment[]; total?: number; isLast?: boolean }>(r, `reading the comments of jira:${num}`);
      const page = d.comments ?? [];
      out.push(...page);
      start += page.length;
      if (page.length === 0 || d.isLast === true || (d.total !== undefined && start >= d.total)) return out;
    }
  }

  /**
   * The links under an issue's "Web links": Confluence pages and other addresses. The form of this reply was not seen
   * on the test site (the tool was added after access to it ended), so it is read for what Jira's own interface gives,
   * `object.url` and `object.title` of each link, wherever the list sits in the reply; a reply with no such link gives
   * none. A refusal for the issue is the issue's own; any other failure fails the read, to be tried at the next sync.
   */
  private async webLinks(num: string): Promise<{ url: string; title: string | null }[]> {
    const r = await this.ask('listJiraIssueRemoteIssueLinks', { issueIdOrKey: num });
    if (r.isError) { goneOrThrow(r, `reading the web links of jira:${num}`); return []; }
    const out = new Map<string, string | null>();
    const walk = (x: unknown, depth: number): void => {
      if (depth > 6 || x === null || typeof x !== 'object') return;
      if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
      const o = (x as { object?: { url?: unknown; title?: unknown } }).object;
      if (o && typeof o.url === 'string' && /^https?:\/\//.test(o.url)) out.set(o.url, typeof o.title === 'string' ? o.title : null);
      else for (const y of Object.values(x)) walk(y, depth + 1);
    };
    walk(r.json, 0);
    return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([url, title]) => ({ url, title }));
  }

  private async changes(num: string): Promise<Change[]> {
    const out: Change[] = [];
    for (let start = 0; ; ) {
      const r = await this.ask('listJiraIssueChangelogs', { issueIdOrKey: num, startAt: start, maxResults: 50 });
      if (r.isError) { goneOrThrow(r, `reading the change log of jira:${num}`); throw new ReadError(`the change log of jira:${num} could not be read`); }
      const d = data<{ values?: Change[]; total?: number; isLast?: boolean }>(r, `reading the change log of jira:${num}`);
      const page = d.values ?? [];
      out.push(...page);
      start += page.length;
      if (page.length === 0 || d.isLast === true || (d.total !== undefined && start >= d.total)) return out;
    }
  }
}

const idOf = (id: string) => { const m = /^jira:(\d+)$/.exec(id); if (!m) throw new ReadError(`${id} is not a Jira issue id`); return m[1]; };
const quote = (s: string | null | undefined) => (s === null || s === undefined || s === '' ? 'nothing' : `"${s}"`);

/** Jira writes "2026-12-23T21:41-0600" (to the minute) or with seconds and milliseconds; kept as ISO UTC. */
export function iso(s: string): string {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new ReadError(`"${s}" is not a time`);
  return new Date(t).toISOString();
}
