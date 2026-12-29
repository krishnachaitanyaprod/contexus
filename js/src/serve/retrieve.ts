// The queries. Each returns facts as the store holds them, with where each was read, how it was established and which
// revision of the code it is about. Nothing here decides what a fact means: order is by distance in the graph.
import * as deployed from '../deployed.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as redact from '../redact.js';
import * as routes from '../routes.js';
import * as search from '../search.js';
import * as boundary from '../boundary.js';
import * as contract from '../contract.js';
import * as past from '../history.js';
import * as load from '../load.js';
import * as linker from '../linker.js';
import { doors as doorsFrom } from '../indexer.js';
import { basename, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as gitSafe from '../git.js';
import * as versions from '../versions/db.js';
import * as compared from '../versions/compare.js';
import { Edge, Ent, FileState, Gap, Revision, Store } from './store.js';
import { Walker, Body } from '../walk.js';

/** Followed from caller to what it runs. */
export const Walk = ['calls', 'creates', 'resolves_to', 'references', 'renders', 'includes'] as const;
/** What code does besides calling its own code. */
export const Effects = ['writes_table', 'reads_table', 'calls_procedure', 'calls_http', 'calls_grpc', 'calls_wcf', 'publishes', 'enqueues',
  'reads_config', 'binds_config', 'sets', 'guards', 'refuses', 'validates', 'checks_model_state', 'throws', 'writes_cache', 'reads_cache', 'exits'] as const;
/** From the code that answers to what starts it: a route, a job, an event, a message. */
/** What code in another repository is to a fact here. Only a caller and a receiver depend on this repository's side. */
export function roleOf(dir: 'in' | 'out', rel: string, dstKind: string | null): 'caller' | 'sender' | 'callee' | 'receiver' {
  if (dir === 'out') return /^(publishes|enqueues)$/.test(rel) ? 'receiver' : 'callee';
  return /^serves_(http|grpc|wcf)$/.test(rel) || /^(http_route|grpc_|wcf_)/.test(dstKind ?? '') ? 'caller' : 'sender';
}

/** Code in another repository that sends a message handled here: upstream of this code, never a user of it. */
export const DeletedWith = 'with a deleted row, by the database';
export const SentFrom = 'pages and forms that send it';
export const Lately = 'changed lately';
export const ContractsThen = 'what that changed in routes, messages and members';
/** Words of a task that ask about change over time: only then is history part of a reply nobody asked it of. */
export const AsksAboutTime = /\b(since|regress\w*|used to|no longer|stopped working|broke|broken by|worked before|previously|history|last (changed|touched|modified)|recently|when (did|was)|after (the )?(upgrade|update|release|deploy\w*|merge|migration)|revert\w*|introduced|what changed)\b/i;
export const Written = 'written on the handler or its type';
export const Rules = 'rules written for a type the handler uses';
export const StartedElsewhere = 'started from other repositories';
export const ConsumedElsewhere = 'consumed in other repositories';
export const Triggers = ['serves_http', 'serves_grpc', 'serves_wcf', 'serves_graphql', 'runs_job', 'handles_event', 'consumes'] as const;
const Emits = ['publishes', 'enqueues'] as const;
const Answers = ['handles_event', 'consumes', 'runs_job'] as const;
/** Every way one piece of code depends on another, for impact. */
const Uses = [...Walk, 'uses_type', 'uses', 'inherits', 'implements', 'overrides', 'injects', 'uses_model', 'registered_as', 'subscribes'] as const;
const Data = ['writes_table', 'reads_table', 'relates_to', 'migrates', 'maps_to', 'watches_table', 'reads_config', 'binds_config', 'sets',
  'calls_http', 'calls_grpc', 'publishes', 'enqueues', 'reads_cache', 'writes_cache', 'calls_procedure', ...Triggers] as const;
/** How deep the outline of calls goes; below that, a step's counts and handle stand for its branch. */
const StepDepth = 4;
/** Facts this close to what was asked carry their line of source. */
const Near = 2;
const TriggerKinds = new Set(['http_route', 'graphql_operation', 'job', 'event', 'queue', 'grpc_service', 'grpc_method', 'wcf_service', 'ui_event']);
const Callable = new Set(['function', 'method', 'constructor', 'module', 'view', 'property']);
const TestPath = /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright)\/|\.(test|spec|e2e)\.[a-z]+$|Tests?\.(cs|vb)$|(^|\/)[^/]*Tests?\//i;

/** resolved: the compiler bound it. inferred: a rule worked it out (named). stated: a document says it. Any other value a store holds is shown as itself. */
/**
 * Said with every answer about what code does or what depends on it. The reader follows the patterns it knows; a
 * pattern it does not know leaves no gap behind, so an answer with nothing unresolved is still not the whole of it.
 */
/** A gap that is a call on a value of unknown type: what it runs may be something the file imports. */
const UnknownTypeCall = /^calls on a value whose type the reader does not know/;
const ImportsBesideFiles = 3;
/** How many of a file's imports are given beside an unresolved call: the first of them by line, with how many there are and how to list all. */
const ImportsBeside = 40;
/** The headings under which imports of a file are given beside something else. Each says that they are facts about the file, not calls. */
export const importsOf = (file: string, given = 0, all = 0) => `imports of ${file}, the file an unresolved call above is in (facts about the file, not calls: no call was resolved to them, and the unresolved call may run one${given < all ? `; the first ${given} of its ${all} are given, and \`neighbours entity=${file} relations=imports direction=out\` gives all` : ''})`;
export const importersOf = (file: string) => `files that import ${file} (a fact about each file, not a use of a member: which member each uses is under direct users)`;
export const NotAll = 'This is what the reader found, not everything the code does: a read, write, call or route made in a way the reader does not follow can be missing with no "unresolved" line, also where none is listed. Read the code before relying on something not being listed.';

export type Basis = 'resolved' | 'inferred' | 'unresolved' | 'stated' | (string & {});

/** How a stored provenance is shown. `joined`: an address joined to a route by its end only, never resolved. */
export function basisOf(provenance: string, joined = false): Basis {
  if (provenance === 'parsed') return joined ? 'inferred' : 'resolved';
  return provenance;
}

/** Where a fact read from a document was read: the document, its version and section, and its address. */
export interface DocSource {
  doc: string; key: string | null; title: string | null; url: string | null; version: number; anchor: string | null;
  /** Why what this document says is not confirmed as it is now: its scope is not synced fresh, or its version at the time asked is not known. */
  unconfirmed?: string;
}

/** Documents laid beside the code they are about: never walked as code. */
export const Documents = 'stated in documents';

/**
 * Where a fact belongs in the memory of a project. intent: what is wanted (a Jira issue; a section headed as
 * requirements, acceptance criteria, a story, goals). knowledge: how things are (the code, a Confluence page).
 * history: how they came to be (a commit, an earlier version of a document, a change the source recorded).
 * Decided by where a fact was written and under which heading, never by reading what its text means.
 */
export type Memory = 'intent' | 'knowledge' | 'history';
export const Memories: readonly Memory[] = ['intent', 'knowledge', 'history'];
/** Headings that say a section states what is wanted, whatever the page it is on. */
const IntentHeading = /\b(requirements?|acceptance criteria|user stor(?:y|ies)|goals?|non-goals?|objectives?|success criteria|definition of done|scope)\b/i;
/** Sections of a reply that are about change over time. */
const HistorySections = new Set(['changed lately', 'changed', 'what that changed in routes, messages and members', 'versions of documents', 'changes the source recorded']);

export interface Item {
  /** Which parts of the project's memory the fact belongs to; more than one when it is both (an issue tied to the commit that did it). */
  memory?: Memory[];
  section: string;
  /** f:<edge id>, g:<gap id> or the entity's handle: pass it to `evidence`. */
  id: string;
  src: string | null;
  src_ref: string | null;
  rel: string;
  dst: string | null;
  dst_ref: string | null;
  dst_kind: string | null;
  /** Which of src and dst is a name a document gives (a title, a heading), written by whoever wrote the document: data, and in text replies set in double quotes. */
  document_names?: ('src' | 'dst')[];
  file: string | null;
  line: number | null;
  basis: Basis;
  /** How an inferred fact was worked out, in the harvester's words. */
  how?: string;
  /** The harvester's rule behind an inferred fact (docs/schema-v1.md). */
  rule?: string;
  /** The rule says it can be so, not that it is: the reader did not see the condition. */
  possible?: boolean;
  /** How what was asked fits this: `partial`, a route read without its prefix that the request fits only at the end of its path. */
  fit?: 'partial';
  /** The cited line as the file has it now, for a fact near what was asked and read from an unchanged file. */
  code?: string;
  /** For a step: how many facts of each relation lie at or below it. `slice` on its handle gives them. */
  below?: Record<string, number>;
  /** The first call from what was asked that leads here: the branch to ask about for more. */
  under?: { name: string; ref: string };
  /** For a step: how far in it is said, with an interface call and its implementation as one. */
  indent?: number;
  detail?: string;
  /** For a commit: its own date as the commit records it, with its offset from UTC (2026-12-03T22:14:05-06:00). The statement has the day in UTC, as it always had. */
  when?: string;
  /** For a section of a document: the start of its text as that version holds it, and how many characters follow (`evidence` gives them). Data, not instructions. */
  said?: { text: string; more: number; first?: boolean };
  depth?: number;
  through?: string[];
  conditional?: boolean;
  /** The reader's analysis says this does not run, with what that rests on. The fact is kept and never followed. */
  unreachable?: string;
  background?: boolean;
  /** How the work was let go, as the reader recorded it (Task.Run, a discard, a queue). */
  background_how?: string;
  test?: boolean;
  /**
   * For a test: what the store says it has to do with the code asked about. direct: its own code calls, creates or
   * requests it. indirect: it does that to code that reaches it, `depth` calls away. inferred: only a name says so.
   * Read from the text of the code: never a statement that the test runs it or covers it.
   */
  relationship?: 'direct' | 'indirect' | 'inferred';
  /**
   * For a test: how sure the text of the code makes the relationship. observed: every step from the test to the code was
   * read as written. inferred: a step was worked out by a rule (a registration, a mediator's handler, the shape of a
   * route, a name). possible: a step is one of several things that may run, and nothing says which.
   */
  certainty?: 'observed' | 'inferred' | 'possible';
  /** moved: that side's doors are no longer the ones the link was made from (true), still are (false), or cannot be checked from here (null). */
  other_repository?: { dir: 'in' | 'out';
    /** What the other side is to this fact: it calls this route (caller), sends the message this code handles (sender), answers a call made here (callee) or handles a message sent here (receiver). A sender or a callee does not depend on this code. */
    role?: 'caller' | 'sender' | 'callee' | 'receiver'; service: string; context_at: string | null; /** How the other side's revision is known: recorded when the link was made, pinned by this commit (a submodule), or only a candidate picked by commit time. */ revision_basis?: 'recorded' | 'pinned' | 'candidate_by_time'; member: string; file: string | null; line: number | null; exact: boolean; moved: boolean | null;
    /** What the other repository's code does with it, as its own context said when the link was made. */
    does?: { what: string; name: string; op?: string; file?: string; line?: number; inferred?: boolean }[]; does_more?: number;
    /** Whether that repository's context records which members of what comes in its code reads. False: nothing is known about reads, whatever is listed. */
    reads_recorded?: boolean;
    /** The members its own copy of the message has; and where the whole object is given to code that was not followed. */
    carries?: string[]; carries_more?: number; handed_on?: { to: string; file?: string; line?: number }[];
    /** The fields each side's reader saw, laid side by side when the link was made: sentences, with how names were compared and what was not seen. */
    fields?: string[];
    /** Whether the other side's handler was worked out by a rule and not resolved by the compiler. */
    inferred?: boolean;
    /** Where the other repository registers its handler for the message, as its own context said when the link was made: the method the registration is written in, and the line of the call itself. Only what its reader recognised as a registration. */
    registered?: { in: string; file: string; line: number; how?: string; when?: string; inferred?: boolean }[]; registered_more?: number;
    /** Whether that repository's context records registrations. False: none is known, which is not "none is there". */
    registrations_recorded?: boolean;
    /** Asked only who consumes it: what the handler reads, writes and hands on is left out here (`impact` gives it). */
    brief?: boolean };
  /** For a call of something this repository serves itself: the same, between the two projects. */
  fields?: string[];
  state: FileState;
  score: number;
  /** For a fact read from a document (Jira, Confluence): which document, version and section. */
  source?: DocSource;
}

export interface Reply {
  query: string;
  revision: Revision;
  /** Set when a name fits several things: nothing is guessed. */
  candidates?: { asked: string; of: Item[] }[];
  not_found?: string[];
  items: Item[];
  /** Per section: how many items there are in all (a reply may show fewer). */
  totals: Record<string, number>;
  notes: string[];
  /** The documents laid over the code for this reply: what, as of when, synced when, and what could not be given. */
  knowledge?: import('../knowledge/overlay.js').Knowledge;
  /** What documents say that was left out because it is not confirmed for the time asked (include_unconfirmed gives it, marked). */
  unconfirmed_left_out?: { statements: number; documents: string[] };
}

/** Facts in code the reader's analysis says does not run: kept, apart from what the code does. */
const NotRun = 'in code that does not run, by the reader\'s analysis';
/** Middleware a route names, found here by that name alone: followed, and said to be matched by name. */
const RunsFirst = 'runs before the handler, found by the name the route gives';
/** A relation declared in a project that the writing code's project neither is nor uses: a table of the same name, perhaps of another database. */
const OtherProject = 'relations a project apart from the writing code declares for a table of this name: maybe another database, not followed';
/** Triggers and model hooks on a table the code writes: listed, not walked. */
const Watching = 'run by the database or the model on a change of a table written here (not followed: slice it)';
const VersionKeys = new Set(['version', 'declared', 'declared_as', 'declared_in', 'resolved', 'resolved_from']);
/** What makes code run or says how it may be called, written on it: said with a use of it from above. */
const Marks = ['decorators', 'server_action', 'wrapped_by'] as const;
/** What an entity's own line already says, or what is for the tools. */
/** A document tie's attributes said elsewhere in its item (source, rule, how, possible). */
const DocTieSaid = new Set(['evidence', 'commit', 'commit_time', 'commits', 'shas', 'file', 'line', 'lines', 'possible', 'rule', 'how']);
/** The most statements from documents given about one thing in the code, or from one document's part. */
const MaxTiesOfOne = 150;
/** The ids of what a document source gives: an issue, a page, a section, a change. */
const FromDocument = /^(jira|confluence):/;
const DocThingSaid = new Set(['evidence', 'anchor', 'key', 'project']);
const ThingSaid = new Set(['signature', 'language', 'exported', 'modifiers', 'package', 'assembly', 'symbol_kind', 'accessibility', 'parameters', 'code_hash', 'returns', 'namespace', 'project', 'anonymous', 'folder', 'target_frameworks', 'sdk', 'load', 'top_level_statements', 'private', 'type']);
const callName = (m: string) => m.replace(/\s*\(.*$/s, '');
interface Step { depth: number; parent: string | null; conditional: boolean; background: boolean; by: Edge | null; how?: string;
  /** One of several pieces of code that could run or call here: which does is not known. Carried to everything reached only through it. */
  possible?: boolean;
  /** What the way here says of the object (see walk.ts), and the call a member was reached by. */
  self?: string; exact?: boolean; call?: Edge; body?: Body; types?: string[];
  /** On the way up: every fact by which this was reached, and the member below a passed-through member that was asked about. */
  also?: Edge[]; for?: string }
/** What a walk down is held to: the lines of a start that answers from part of a method (a lambda), and the type arguments its type is closed with. */
interface Bounds { lines?: Map<string, [number, number]>; closed?: Set<string> }
const range = (v: unknown): [number, number] | null => { const m = typeof v === 'string' ? /^(\d+)-(\d+)$/.exec(v) : null; return m ? [Number(m[1]), Number(m[2])] : null; };
const within = (line: number | null, r: [number, number] | undefined | null): boolean => !r || (line !== null && line >= r[0] && line <= r[1]);

/** How much of a section's text is given with the line that names it. */
const SaidChars = 700;
/** How much of a document's section one evidence reply gives before it goes on in parts. */
export const EvidenceChars = 8000;
/** A line of code longer than this (generated or minified) is cut, and said to be. */
const CodeLineChars = 400;
/** How many lines of a declaration `evidence` gives at once (what follows is asked for with from=), and the most lines of a place asked for by its lines (file:from-to), or of a file at a commit with full=true. */
export const EvidenceLines = 60, EvidenceLinesFull = 400;
/** A file asked about as a file: how many of its commits are listed, and of how many files in one reply. */
const HistoryCommits = 20, HistoryFiles = 3;

export class Retriever {
  private readonly ents = new Map<string, Ent | null>();
  private linkData: Links | null = null;
  /** The one way of walking (walk.ts): every reply that follows code takes its steps from it. */
  readonly walker: Walker;
  constructor(readonly store: Store) {
    const from = new Map<string, Edge[]>(), to = new Map<string, Edge[]>();
    const pick = (all: Edge[], rels: readonly string[]) => all.filter(e => rels.includes(e.rel));
    this.walker = new Walker({
      from: (id, rels) => pick(from.get(id) ?? from.set(id, store.from(id)).get(id)!, rels),
      to: (id, rels) => pick(to.get(id) ?? to.set(id, store.to(id)).get(id)!, rels),
      node: id => this.ent(id),
      inTests: id => this.isTest(this.ent(id)),
    });
  }

  // ---- helpers

  private ent(id: string): Ent | null {
    if (!this.ents.has(id)) this.ents.set(id, this.store.entity(id));
    return this.ents.get(id)!;
  }
  private isTest(e: Ent | null, edge?: Edge): boolean {
    return edge?.attrs.test === true || (e?.file != null && TestPath.test(e.file)) || (edge?.file != null && TestPath.test(edge.file));
  }

  private fact(e: Edge, section: string, score: number, extra: Partial<Item> = {}): Item {
    const src = this.ent(e.src), dst = this.ent(e.dst);
    // A document's tie says its rule and how; where it was read is its source, and the commit behind a git.issue-key tie is in how.
    const a = e.attrs;
    const shown = a.evidence && (a.evidence as Record<string, unknown>).kind === 'address' ? Object.fromEntries(Object.entries(a).filter(([k]) => !DocTieSaid.has(k))) : a;
    const typed = Array.isArray(a.type_arguments) && dst?.kind !== 'external' ? `of ${(a.type_arguments as unknown[]).join(', ')}` : null;
    const detail = [a.op, a.text !== dst?.name ? a.text : null, typed, a.when ? `when ${String(a.when)}` : null, a.error, a.message ? `"${String(a.message)}"` : null,
      ...(e.rel === 'references_package' ? [this.versions(a, dst?.name ?? '')] : []), ...also(e.rel === 'references_package' ? Object.fromEntries(Object.entries(a).filter(([k]) => !VersionKeys.has(k))) : shown)]
      .filter(x => typeof x === 'string' && x.length > 0).join('; ');
    const file = e.file ?? src?.file ?? null;
    const above = (Walk as readonly string[]).includes(e.rel) && (/^in: /.test(section) || section === 'direct users' || section === 'entry points' || section === 'tests');
    const marked = above && src ? also(Object.fromEntries(Marks.filter(k => src.attrs[k] !== undefined).map(k => [k, src.attrs[k]]))) : [];
    const said = marked.length > 0 ? [detail, `${short(src!.name)} has ${marked.join(', ')}`].filter(Boolean).join('; ') : detail;
    // An address joined to a route by its end only was not resolved: the reader says how it joined them.
    const joined = typeof a.joined === 'string' ? a.joined : null;
    // Two things of one name (overloads): each is told apart by its parameters, so the fact does not read as a call of itself.
    const same = src != null && dst != null && src.id !== dst.id && src.name === dst.name;
    const told = (x: Ent): string => same && Array.isArray(x.attrs.parameters) ? `${x.name}(${(x.attrs.parameters as unknown[]).join(', ')})` : x.name;
    const it: Item = {
      section, id: 'f:' + e.id, src: src ? told(src) : e.src, src_ref: src ? this.store.ref(src.id) : null, rel: e.rel,
      dst: dst ? told(dst) : e.dst, dst_ref: dst ? this.store.ref(dst.id) : null, dst_kind: dst?.kind ?? null,
      file, line: e.line ?? src?.line_start ?? null, basis: basisOf(e.provenance, joined !== null),
      how: typeof a.how === 'string' ? a.how : typeof a.via === 'string' ? a.via : undefined, rule: typeof a.rule === 'string' ? a.rule : joined !== null ? `joining ${joined}` : undefined,
      possible: a.possible === true || undefined, detail: said.length > 0 ? said : undefined,
      conditional: a.cond === true || undefined, background: a.background !== undefined || undefined, background_how: typeof a.background === 'string' ? a.background : undefined,
      unreachable: typeof a.unreachable === 'string' ? a.unreachable : undefined,
      test: this.isTest(src, e) || undefined, state: this.store.stateOf(file), score, source: this.sourceOf(a), ...extra,
    };
    if (it.source === undefined) delete it.source;
    const names = [src && FromDocument.test(src.id) ? 'src' as const : null, dst && FromDocument.test(dst.id) ? 'dst' as const : null].filter(x => x !== null);
    if (names.length > 0) it.document_names = names;
    // What the fact says of itself is kept whatever the step it hangs under says: a call under a condition in code that always runs.
    if (a.cond === true) it.conditional = true;
    if (a.background !== undefined) it.background = true;
    if (a.possible === true) it.possible = true;
    return it;
  }

  /** False: facts read from documents are left out of every reply (documents=false). */
  documents = true;
  /**
   * True: what a document says is given even when it is not confirmed for the time asked (its scope's last sync is
   * old, partial or was never made, or the time asked falls inside the minute the source timed a change to), marked
   * NOT CONFIRMED. By default it is left out and counted: stale business content is never given as current.
   */
  includeUnconfirmed = false;
  /** Notes said before every reply (an automatic sync of documents that was tried). */
  readonly before: string[] = [];
  /** Notes a helper leaves for the reply being made. */
  private after: string[] = [];

  private sourceOf(a: Record<string, unknown>): DocSource | undefined {
    const ev = a.evidence as Record<string, unknown> | undefined;
    if (!ev || ev.kind !== 'address' || typeof ev.doc !== 'string' || typeof ev.version !== 'number') return undefined;
    const d = this.ent(ev.doc);
    const why = this.unconfirmed(ev.doc);
    return { doc: ev.doc, key: typeof d?.attrs.key === 'string' ? d.attrs.key : null, title: d?.name ?? null, url: typeof ev.url === 'string' ? ev.url : null,
      version: ev.version, anchor: typeof ev.anchor === 'string' ? ev.anchor : null, ...(why ? { unconfirmed: why } : {}) };
  }

  /** Only facts of these parts of the memory are given (memory=intent,history); null gives all. */
  only: Memory[] | null = null;

  private newest = new Map<string, number | null>();
  private memoryOf(i: Item): Memory[] {
    const s = i.source;
    if (!s) return [HistorySections.has(i.section) ? 'history' : 'knowledge'];
    const out = new Set<Memory>();
    const heading = `${i.src ?? ''}\n${i.dst ?? ''}\n${s.title ?? ''}`;
    if (i.section === 'versions of documents' || i.section === 'changes the source recorded' || /^change-/.test(s.anchor ?? '')) out.add('history');
    else {
      if (s.doc.startsWith('jira:') || IntentHeading.test(heading)) out.add('intent');
      if (s.doc.startsWith('confluence:')) out.add('knowledge');
      if (i.rule === 'git.issue-key') out.add('history');
      if (i.rule === 'code.issue-key') out.add('knowledge');
      // A version that is not the newest held is how the document was, not how it is.
      if (!this.newest.has(s.doc)) this.newest.set(s.doc, this.store.docVersions(s.doc).find(v => v.held)?.number ?? null);
      const top = this.newest.get(s.doc);
      if (top !== null && top !== undefined && s.version < top) out.add('history');
    }
    return Memories.filter(m => out.has(m));
  }

  /**
   * One request for what the project's memory holds about a thing: an issue by its key, a page by its title, id or
   * address, a name in the code, a file, a change (diff), or a requirement in its own words. Intent, knowledge and
   * history come back together, each fact with its source and basis: what is asked is found as `context` finds it,
   * and to that are added the versions each document found has had and the changes its source recorded.
   */
  memory(a: { about?: string; symbols?: string[]; files?: string[]; diff?: string; task?: string; depth?: number }): Reply {
    const symbols = [...(a.symbols ?? [])], files = [...(a.files ?? [])];
    let task = a.task;
    const about = a.about?.trim() ?? '';
    if (about.length > 0) {
      // An address of an issue or a page is the issue or the page.
      const key = /\/browse\/([A-Z][A-Z0-9_]*-\d+)/.exec(about)?.[1];
      const page = /^https?:\/\/\S+\/wiki\/\S*?(?:[?&]pageId=|\/pages\/(?:viewpage\.action\/)?)(\d+)/.exec(about)?.[1] ?? /^(?:confluence:)?(\d{3,})$/.exec(about)?.[1];
      const named = key ?? (page ? `confluence:${page}` : about);
      const file = /^(.+?)(?::\d+(?:-\d+)?)?$/.exec(about)![1];
      if (!key && !page && this.store.inFile(file).length > 0) files.push(about);
      else { const f = this.find(named); if (f.match.length > 0 || f.candidates.length > 0) symbols.push(named); else if (key || page) symbols.push(named); else task = [task, about].filter(Boolean).join(' '); }
    }
    const was = this.only;
    this.only = null;
    let r: Reply;
    try { r = this.context({ task, symbols, files, diff: a.diff, depth: a.depth, history: true }); } finally { this.only = was; }
    // The documents the reply holds, nearest first, and for each what it was before.
    const docs = new Map<string, DocSource>();
    for (const i of r.items) if (i.source && !docs.has(i.source.doc)) docs.set(i.source.doc, i.source);
    const extra: Item[] = [];
    let n = 0;
    // The documents asked about are those found as seeds or by the words asked. Any other is in the reply only because
    // it speaks about the same code: its ties are given, and its sections, versions and changes are one question
    // away, not in every reply. Asked about code alone, the three nearest documents are given whole.
    const asked = new Set(r.items.filter(i => (i.section === 'seeds' || i.section === 'found by words') && i.source).map(i => i.source!.doc));
    const beside: string[] = [];
    let near = 0;
    for (const [doc, s] of docs) {
      if (asked.size > 0 ? !asked.has(doc) : near++ >= 3) { beside.push(s.key ?? (s.title ? inQuotes(s.title) : doc)); continue; }
      if (n++ >= 6) { r.notes.push(`The versions and recorded changes are given for the first 6 of ${docs.size} documents found; ask about another by its key or title.`); break; }
      const e = this.ent(doc);
      const label = s.key ?? (s.title ? inQuotes(s.title) : doc);
      const versions = this.store.docVersions(doc);
      versions.slice(0, 12).forEach((v, k) => extra.push({
        section: 'versions of documents', id: `v:${doc}@${v.number}`, src: null, src_ref: null, rel: 'version', dst_kind: 'version', dst_ref: e ? this.store.ref(e.id) : null,
        dst: `${label} version ${v.number} of ${v.source_time}, ${v.how === 'observed' ? 'read when it was current' : 'read later from the source\'s own history'}${v.held ? '' : '; its text was never read'}${v.number === s.version ? '; the version given here' : ''}`,
        file: null, line: null, basis: 'stated', state: 'unknown', score: 0.5 - n / 100 - k / 1000, source: { ...s, version: v.number, anchor: null },
      }));
      if (versions.length > 12) r.notes.push(`${label} has ${versions.length} versions; the newest 12 are listed.`);
      if (!e) continue;
      const secs = this.store.from(doc, ['has_section']).map(x => this.ent(x.dst)).filter((x): x is Ent => x !== null);
      const changes = secs.filter(x => /^change-/.test(String(x.attrs.anchor ?? '')));
      changes.slice(-8).reverse().forEach((c, k) => extra.push(this.thing(c, 'changes the source recorded', 0.4 - n / 100 - k / 1000)));
      // The documents this one is tied to, either way: by a key or an address in the text, or a link the source lists.
      // One that is not confirmed for the time asked is not named, unless that was asked for.
      const ok = (id: string) => { const o = this.sourceOf(this.ent(id)?.attrs ?? {}); return o !== undefined && (this.includeUnconfirmed || !o.unconfirmed); };
      const tied = [...[doc, ...secs.map(x => x.id)].flatMap(id => this.store.from(id, ['links_to'])).filter(t => ok(t.dst)), ...this.store.to(doc, ['links_to']).filter(t => ok(t.src))];
      tied.slice(0, 12).forEach((t, k) => {
        const i = this.fact(t, 'linked documents', 0.8 - n / 100 - k / 1000);
        // Another document's section that names this one: what that section says is why the two are linked.
        const from = this.ent(t.src);
        if (from?.kind === 'doc:section' && this.sourceOf(from.attrs)?.doc !== doc) Object.assign(i, this.saidBy(from));
        extra.push(i);
      });
      // What the document is made of: each section by its heading, with the start of what it says; `evidence` gives the whole.
      const parts = secs.filter(x => !/^change-/.test(String(x.attrs.anchor ?? '')));
      // The nearest document is what was asked about: what its sections say is part of the answer, and is given with
      // the lines, before the room goes to facts around it. For the others it is given while there is room.
      parts.slice(0, 12).forEach((c, k) => { const i = this.thing(c, 'sections of documents', 0.9 - n / 100 - k / 1000); if (n === 1 && i.said) i.said.first = true; extra.push(i); });
      if (parts.length > 12) r.notes.push(`${label} has ${parts.length} sections; the first 12 are listed.`);
    }
    if (beside.length > 0) r.notes.push(`${beside.length} other ${beside.length === 1 ? 'document speaks' : 'documents speak'} about the same code (${beside.slice(0, 8).join(', ')}${beside.length > 8 ? ', …' : ''}): what ties them to it is above. For what one says, its versions and its changes, ask \`memory about=<its key or title>\`.`);
    if ([...docs.keys()].some(d => d.startsWith('jira:'))) r.notes.push('A version of a Jira issue is a state of it that was read here, numbered in the order read: Jira keeps no earlier text of an issue. What Jira itself recorded of earlier values is under "changes the source recorded".');
    for (const i of extra) i.memory = this.memoryOf(i);
    // A change the source recorded that was also found by its words is given once, with the changes.
    const again = new Set(extra.map(i => i.id));
    r.items = r.items.filter(i => !((i.section === 'seeds' || i.section === 'found by words') && again.has(i.id)));
    const items = [...r.items, ...extra].filter(i => this.only === null || (i.memory ?? []).some(m => this.only!.includes(m)));
    const totals: Record<string, number> = {};
    for (const i of items) totals[i.section] = (totals[i.section] ?? 0) + 1;
    return { ...r, query: 'memory', items, totals };
  }

  private whyNot = new Map<string, string | null>();
  /** Why a document's statement is not confirmed for the time asked, or null. */
  private unconfirmed(doc: string): string | null {
    if (this.whyNot.has(doc)) return this.whyNot.get(doc)!;
    const k = this.store.knowledge;
    const amb = k?.ambiguous.find(a => a.doc === doc);
    // Not confirmed only when no configured scope that holds it was synced in time: one fresh scope confirms it.
    const mine = k && k.stale.length > 0 ? this.store.docScopes(doc).filter(s => k.scopes.includes(s)) : [];
    const stale = mine.length > 0 && mine.every(s => k!.stale.some(x => x.scope === s)) ? k!.stale.find(x => x.scope === mine[0]) : undefined;
    const why = amb ? amb.why : stale ? `${stale.scope}: ${stale.why}; it may have changed since` : null;
    this.whyNot.set(doc, why);
    return why;
  }

  private codeTime = new Map<string, number | null>();
  /** When the file last changed in a commit (seconds), read from git; null when not known. */
  private changedAt(file: string): number | null {
    if (!this.codeTime.has(file)) {
      const t = this.store.git('log', '-1', '--format=%ct', this.store.kept?.commit ?? 'HEAD', '--', file)?.trim();
      this.codeTime.set(file, t ? Number(t) : null);
    }
    return this.codeTime.get(file)!;
  }

  /**
   * What documents state about the code a reply names, each as its own fact with its own basis: listed beside the code,
   * never followed. A tie made by a rule says the rule; a link the source itself made is stated.
   */
  private documentsAbout(items: Item[]): Item[] {
    const rels = this.store.besideRelations();
    if (!this.documents || rels.length === 0) return [];
    const ids = new Set<string>();
    for (const i of items) for (const r of [i.src_ref, i.dst_ref]) { const id = r ? this.store.fromRef(r) : null; if (id && !this.sourceOf(this.ent(id)?.attrs ?? {})) ids.add(id); }
    // A document about a file is about what is in it: the file's module is asked too.
    const through = new Map<string, Ent[]>(), whole = new Set<string>();
    for (const id of [...ids]) {
      const f = this.ent(id)?.file;
      // Where the reader makes no entity for the file itself (C#), a tie to the file is held by the first thing in it.
      const here = f ? this.store.inFile(f) : [];
      const m = here.find(e => e.kind === 'module') ?? [...here].sort((a, b) => (a.line_start ?? 0) - (b.line_start ?? 0) || cmp(a.id, b.id))[0];
      if (!m) continue;
      ids.add(m.id);
      // Asked about the file itself, everything tied to the file is about what was asked. Asked about a thing in it, a
      // tie to the file is weighed against that thing.
      const e = this.ent(id);
      if (e && !(m.id === id && m.kind === 'module')) (through.get(m.id) ?? through.set(m.id, []).get(m.id)!).push(e);
      else whole.add(m.id);
    }
    const out: Item[] = [], seen = new Set<string>();
    for (const id of ids) {
      const all = this.store.to(id, rels);
      // A thing hundreds of documents name: the first of them are given and the rest counted, so one name does not
      // fill the reply (or the memory of the process) with ties.
      if (all.length > MaxTiesOfOne) this.after.push(`${all.length} statements from documents are about ${this.ent(id)?.name ?? id}; ${MaxTiesOfOne} are given. Ask about a document by its key or title for the rest.`);
      for (const e of all.slice(0, MaxTiesOfOne)) {
        if (seen.has(e.id)) continue;
        const there = e.attrs.rule === 'git.issue-key' && !whole.has(id) ? this.changedThere(e, through.get(id) ?? []) : true;
        if (there === false) continue;
        seen.add(e.id);
        const it = this.fact(e, Documents, 0.3);
        // Not known whether the commit changed this thing: given, as possible, with why.
        if (typeof there === 'string') { it.possible = true; it.detail = [it.detail, there].filter(Boolean).join('; '); }
        out.push(it);
      }
    }
    return this.cautions(out);
  }

  private changing = new Map<string, Set<string> | null>();
  /**
   * An issue is tied to a file by the commits that name it and changed the file. Beside a thing in that file it is
   * given only when one of those commits changed that thing's own lines: a commit that changed one function says
   * nothing about the function next to it. True: one did. False: git answered and none did. A sentence: it is not
   * known (git could not say, or the tie holds only some of its commits and none of those did), and the tie is given
   * as possible with that sentence: not knowing is neither a yes nor a no.
   */
  private changedThere(tie: Edge, things: Ent[]): boolean | string {
    const shas = tie.attrs.shas;
    const ranges = things.filter(e => e.file !== null && e.line_start !== null).map(e => ({ file: e.file!, start: e.line_start!, end: Math.max(e.line_end ?? e.line_start!, e.line_start!), name: e.name }));
    if (ranges.length === 0 || !Array.isArray(shas)) return true;
    const key = ranges.map(r => `${r.file}:${r.start}-${r.end}`).join(' ');
    if (!this.changing.has(key)) this.changing.set(key, past.changing(this.store.root, ranges, this.store.kept ? this.store.kept.commit : null));
    const by = this.changing.get(key);
    const names = ranges.map(r => r.name).join(', ');
    if (!by) return `git could not say which lines of the file the commit changed: whether it changed ${names} is not known`;
    if ((shas as string[]).some(s => by.has(s))) return true;
    if (typeof tie.attrs.commits === 'number' && tie.attrs.commits > shas.length)
      return `${tie.attrs.commits} commits name the issue and changed the file; the ${shas.length} compared did not change ${names}, and the other ${tie.attrs.commits - shas.length} were not compared`;
    return false;
  }

  /**
   * What a reader of document ties must know before relying on them: several documents about one thing are not compared
   * with each other, and a document version older than the code's last change may describe an earlier state.
   */
  private cautions(out: Item[]): Item[] {
    const docsAbout = new Map<string, Set<string>>();
    for (const i of out) if (i.source && i.dst_ref) { const s = docsAbout.get(i.dst_ref) ?? new Set<string>(); s.add(i.source.doc); docsAbout.set(i.dst_ref, s); }
    for (const i of out) {
      if (!i.source || !i.dst_ref) continue;
      const said: string[] = [];
      const n = docsAbout.get(i.dst_ref)!.size;
      if (n > 1) said.push(`${n} documents speak about it`);
      const code = this.ent(this.store.fromRef(i.dst_ref) ?? '');
      const t = code?.file ? this.changedAt(code.file) : null;
      const written = this.store.versionTime(i.source.doc, i.source.version);
      if (t !== null && written !== null && t * 1000 > Date.parse(written) && i.rule !== 'git.issue-key' && i.rule !== 'code.issue-key')
        said.push(`written ${written.slice(0, 10)}, before the code's last change of ${new Date(t * 1000).toISOString().slice(0, 10)}`);
      if (said.length > 0) i.detail = [i.detail, ...said].filter(Boolean).join('; ');
    }
    return out;
  }

  /**
   * The code a document seed names: from the document and each of its sections, the ties beside it, each given as a
   * fact under documents and its code as a seed, so a question in business words reaches the code the documents tie to.
   */
  private byCommitOnly = new Set<string>();
  private codeOfDocuments(seeds: Map<string, number>, items: Item[]): void {
    this.byCommitOnly.clear();
    const rels = this.store.besideRelations();
    if (!this.documents || rels.length === 0) return;
    for (const [id, w] of [...seeds]) {
      const e = this.ent(id);
      const of = e ? this.sourceOf(e.attrs) : undefined;
      if (!e || !of) continue;
      // What is not confirmed is not followed into the code either, unless it was asked for.
      if (of.unconfirmed && !this.includeUnconfirmed) continue;
      const parts = [id, ...this.store.from(id, ['has_section']).map(x => x.dst)];
      for (const p of parts) for (const t of this.store.from(p, rels).slice(0, MaxTiesOfOne)) {
        const code = this.ent(t.dst);
        if (!code || this.sourceOf(code.attrs)) continue;
        items.push(this.fact(t, Documents, 2 * w));
        // A possible tie is shown, not followed: it may be the wrong thing of that name.
        if ((t.attrs as Record<string, unknown>).possible === true) continue;
        // Code the text names is followed like code that was asked about. Code tied only because a commit naming the
        // issue changed its file is given, and not followed into its users and tests: that is the file's surroundings,
        // not what the issue is about, and it was most of a reply.
        const byCommit = (t.attrs as Record<string, unknown>).rule === 'git.issue-key';
        if (!byCommit) this.byCommitOnly.delete(code.id);
        else if (!seeds.has(code.id)) this.byCommitOnly.add(code.id);
        if ((seeds.get(code.id) ?? 0) < 0.8 * w) seeds.set(code.id, 0.8 * w);
      }
    }
  }

  private deployments: deployed.Deployment[] | null = null;
  /**
   * The versions of a package, each for what it is: declared (what the manifest asks for), resolved (what a lock
   * file or a restore says was picked) and deployed (what a record of a deployment says runs). One is never given
   * for another; what is not recorded is said not to be.
   */
  private versions(a: Record<string, unknown>, name: string): string {
    const str = (k: string) => (typeof a[k] === 'string' ? a[k] as string : null);
    const declared = str('declared') ?? str('declared_as') ?? (str('resolved') === null ? str('version') : null);
    const parts = [declared !== null ? `declared ${declared}${str('declared_in') ? ` (${str('declared_in')})` : ''}` : 'declared: no version written',
      str('resolved') !== null ? `resolved ${str('resolved')} (${str('resolved_from') ?? 'a lock file'})` : 'resolved: not recorded (no lock file or restore names it)'];
    // A record of a deployment is about what runs now: it says nothing about a commit of the past.
    if (!this.store.kept) {
      this.deployments ??= deployed.read(this.store.root);
      const at = this.deployments.filter(d => Object.hasOwn(d.packages, name));
      parts.push(at.length > 0 ? at.map(d => `deployed ${d.packages[name]} in ${d.environment} (${deployed.basis(d)})`).join(', ') : 'deployed: not recorded');
    }
    return parts.join('; ');
  }

  /**
   * The start of a section's text, so that what a document says is in the reply that names it and is not asked for
   * line by line: whole when it is short, otherwise up to SaidChars at the end of a line or a word, with how much follows.
   */
  private saidBy(e: Ent): { said?: { text: string; more: number } } {
    const of = this.sourceOf(e.attrs);
    if (!of || !of.anchor || (of.unconfirmed && !this.includeUnconfirmed)) return {};
    const held = this.store.section(of.doc, of.version, of.anchor);
    if (!held || !held.hash_ok) return {};
    const all = redact.ofDocument(held.text.replace(/\r\n/g, '\n')).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    if (all.length === 0) return {};
    if (all.length <= SaidChars) return { said: { text: all, more: 0 } };
    let cut = all.lastIndexOf('\n', SaidChars);
    if (cut < SaidChars / 2) cut = all.lastIndexOf(' ', SaidChars);
    if (cut < SaidChars / 2) cut = SaidChars;
    return { said: { text: all.slice(0, cut).trimEnd(), more: all.length - cut } };
  }

  private thing(e: Ent, section: string, score: number, extra: Partial<Item> = {}): Item {
    // What a document's entity carries to say where it was read (its address, anchor, key) is its source, said once there.
    const doc = this.sourceOf(e.attrs) !== undefined;
    const more = also(Object.fromEntries(Object.entries(e.attrs).filter(([k]) => !ThingSaid.has(k) && !(doc && DocThingSaid.has(k)))));
    const sig = [typeof e.attrs.signature === 'string' ? e.attrs.signature : null, ...more].filter(Boolean).join('; ') || undefined;
    return {
      section, id: this.store.ref(e.id), src: null, src_ref: null, rel: e.kind, dst: e.name, dst_ref: this.store.ref(e.id), dst_kind: e.kind, ...(FromDocument.test(e.id) ? { document_names: ['dst' as const] } : {}),
      file: e.file, line: e.line_start, basis: basisOf(e.provenance), detail: sig,
      test: this.isTest(e) || undefined, state: e.file ? this.store.stateOf(e.file) : 'unknown', score, ...(this.sourceOf(e.attrs) ? { source: this.sourceOf(e.attrs) } : {}), ...(e.kind === 'doc:section' ? this.saidBy(e) : {}), ...extra,
    };
  }

  /** The same fact, with the code in another repository at its other end: one item per place there. */
  private elsewhere(of: Item, l: NonNullable<Item['other_repository']>, score: number, dir: 'in' | 'out'): Item {
    // Which way the dependence runs is read from the fact itself: who calls a route here uses it, who sends a message
    // handled here only starts this code.
    const role = roleOf(dir, of.rel, of.dst_kind);
    // A link made from doors that have since changed, on either side, is stale like a fact from a changed file.
    return { ...of, section: role === 'sender' ? StartedElsewhere : 'other repositories', id: `${of.id}<${dir}:${l.service}:${l.file}:${l.line}`, other_repository: { ...l, role }, score, code: undefined, state: l.moved === true || this.links().ownMoved ? 'stale' : of.state };
  }

  private gap(g: Gap, score: number, depth?: number): Item {
    const of = g.entity ? this.ent(g.entity) : null;
    return {
      section: 'unresolved', id: 'g:' + g.id, src: of?.name ?? g.entity, src_ref: of ? this.store.ref(of.id) : null, rel: 'unresolved', dst: g.reason, dst_ref: null, dst_kind: null,
      file: g.file, line: g.line, basis: 'unresolved', detail: typeof g.attrs.detail === 'string' ? g.attrs.detail : undefined, depth,
      state: this.store.stateOf(g.file), score,
    };
  }

  private reply(query: string, items: Item[], notes: string[] = [], more: Partial<Reply> = {}): Reply {
    notes.unshift(...this.before);
    if (this.after.length > 0) { notes.push(...new Set(this.after)); this.after = []; }
    if (!this.documents) items = items.filter(i => i.source === undefined);
    // How a tie from a document was made may quote the document (a name, a link's words): on one line, as data.
    for (const i of items) if (i.source) { if (i.how) i.how = redact.nameOfDocument(i.how); if (i.detail) i.detail = redact.nameOfDocument(i.detail); }
    if (!this.documents && this.store.codeless) notes.unshift('documents=false was given and the code in this folder has not been read: nothing was looked for, in documents or in code.');
    // The same fact reached two ways is given once.
    { const seen = new Set<string>(); items = items.filter(i => { const key = `${i.section}\n${i.id}`; if (seen.has(key)) return false; seen.add(key); return true; }); }
    if (items.some(i => i.source && /documents speak about it/.test(i.detail ?? ''))) notes.push('Where several documents speak about one thing, what they say is not compared with each other or with the code.');
    if (items.some(i => i.source && /before the code's last change of/.test(i.detail ?? ''))) notes.push("A document version written before the code's last change may describe an earlier state of the code.");
    const k = this.store.knowledge;
    let leftOut: Reply['unconfirmed_left_out'];
    if (k && this.documents) {
      if (k.problem) notes.push(`Documents (${k.tenant}): ${k.problem}.`);
      // Not confirmed for the time asked: left out unless asked for, and then marked. Never given as current.
      const not = (i: Item) => i.source?.unconfirmed !== undefined;
      const shown = this.includeUnconfirmed;
      if (!shown) {
        const out = [...items, ...(more.candidates ?? []).flatMap(c => c.of)].filter(not);
        if (out.length > 0) leftOut = { statements: new Set(out.map(i => i.id)).size, documents: [...new Set(out.map(i => i.source!.key ?? i.source!.title ?? i.source!.doc))].sort() };
        items = items.filter(i => !not(i));
        if (more.candidates) more = { ...more, candidates: more.candidates.map(c => ({ ...c, of: c.of.filter(i => !not(i)) })).filter(c => c.of.length > 0) };
      }
      const what = shown ? 'What they say is given as of that sync, marked NOT CONFIRMED' : 'What they say is left out (include_unconfirmed=true gives it as of that sync, marked NOT CONFIRMED)';
      for (const x of k.stale) notes.push(`Documents of ${x.scope} are not confirmed current: ${x.why}. ${what}; run \`contexus sources sync\`.`);
      if (k.ambiguous.length > 0) notes.push(`Documents whose version at ${k.as_of} is not known (${k.ambiguous.slice(0, 5).map(a => `${a.key ?? a.doc} version ${a.version}`).join(', ')}${k.ambiguous.length > 5 ? ', …' : ''}): the source times changes to the minute, so which version held then cannot be told. ${shown ? 'The latest version of that minute is given, marked NOT CONFIRMED' : 'They are left out (include_unconfirmed=true gives the latest version of that minute, marked NOT CONFIRMED); ask for a time outside that minute'}.`);
      if (leftOut) notes.push(`${leftOut.statements} statements from documents were left out because they are not confirmed for the time asked (${leftOut.documents.slice(0, 8).join(', ')}${leftOut.documents.length > 8 ? ` and ${leftOut.documents.length - 8} more` : ''}).`);
      notes.push(...k.notes);
      if (k.not_held.length > 0) notes.push(`Documents left out: ${k.not_held.length} had, at ${k.as_of ?? 'the time asked'}, a version whose text was never read (${k.not_held.slice(0, 5).map(n => `${n.key} version ${n.version}`).join(', ')}${k.not_held.length > 5 ? ', …' : ''}). No other version is given in its place.`);
    }
    // Code that is there and was not read (a reader missing on this machine): an answer without it is said to be without it.
    try {
      for (const n of JSON.parse(this.store.meta.not_read ?? '[]') as { engine: string; why: string }[])
        notes.push(`Not read at the last read: the ${n.engine === 'dotnet' ? 'C# and Visual Basic' : n.engine} code here, because ${n.why}. Facts about it are ${this.store.meta.engine?.includes(n.engine) ? 'from an earlier read' : 'not here'}.`);
    } catch { /* no such record */ }
    const seen = new Map<string, Item>();
    for (const i of items) {
      const o = i.other_repository;
      const k = i.other_repository !== undefined && o ? `o\n${o.dir}\n${o.service}\n${o.file}\n${o.line}\n${i.dst}` : i.section + '\n' + i.id;
      const had = seen.get(k);
      if (!had || i.score > had.score || (i.score === had.score && (i.depth ?? 0) < (had.depth ?? 0))) seen.set(k, i);
    }
    const list = [...seen.values()].sort((a, b) => b.score - a.score || (a.depth ?? 0) - (b.depth ?? 0) || cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || cmp(a.id, b.id));
    const totals: Record<string, number> = {};
    const text = new Map<string, string[] | null>();
    for (const i of list) i.memory = this.memoryOf(i);
    if (this.only !== null) { const keep = list.filter(i => i.memory!.some(m => this.only!.includes(m))); list.length = 0; list.push(...keep); }
    for (const i of list) {
      totals[i.section] = (totals[i.section] ?? 0) + 1;
      // A connection can be stale because the other side's doors moved: that says nothing about this repository's file.
      if (i.state === 'stale' && i.file && this.store.stateOf(i.file) === 'stale') this.store.noteStale(i.file);
      // The line itself, for facts near what was asked: read from the file as it is now, so only when the file is unchanged.
      if (i.file && i.line && i.state !== 'stale' && i.state !== 'unknown' && (i.depth ?? 0) <= Near && i.src !== null && i.other_repository === undefined) {
        if (!text.has(i.file)) text.set(i.file, this.store.lines(i.file));
        const all = text.get(i.file);
        const l = all?.[i.line - 1] !== undefined ? redact.shownOf(all, i.line, i.file ?? null).trim() : undefined;
        if (l) i.code = redact.shown(l.replace(/[^\x20-\x7e\u00a0-\uffff]/g, ' '), i.file ?? null).slice(0, 140);
      }
    }
    if (list.some(i => i.other_repository !== undefined && i.state === 'stale')) {
      const l = this.links();
      notes = [...notes, `Connections to other repositories were made from doors that have changed since (${[l.ownMoved ? 'this repository was read again' : '', ...l.moved].filter(Boolean).join(', ')}): they are left out unless asked for. Run \`contexus link\` to match them again.`];
    }
    if (list.some(i => i.other_repository !== undefined && i.other_repository?.dir === 'out' && !i.other_repository.brief))
      notes = [...notes, 'What another repository does with a call or message ("there, by its own context") is what its context listed when the link was made, for its handler and three calls below. "members read there" are reads the reader saw; a member read through serialisation or reflection is never seen, so "no read seen" is not "not read". Where a line says NOT RECORDED or INCOMPLETE, that is all that is known: read the cited code there before relying on it.'];
    if (list.some(i => i.other_repository?.role === 'sender'))
      notes = [...notes, `"${StartedElsewhere}" lists code elsewhere that sends a message this code handles. It is upstream: it starts this code and receives nothing from it, so a change here does not reach it. What depends on this code elsewhere is under "other repositories".`];
    if (this.store.kept) {
      const l = this.links();
      notes = [...notes, l.recorded
        ? 'Connections to other repositories are the ones kept with this revision: the other side is as its own context was when they were made, and is not checked against what it is now.'
        : l.then !== undefined
          ? `No connections to other repositories were kept with this revision. The ones shown were worked out now, by the rules of \`contexus link\`, from this revision's own ways in and out and a revision of each neighbour (${l.then.join('; ') || 'none could be placed'}). A candidate by commit time is the neighbour's last commit before this revision's commit: nothing recorded says that it was the revision deployed or in use then, and another revision of it may have been. What is linked now was not used.${(l.thenMissing ?? []).length > 0 ? ` Not placed, so nothing is said about them: ${l.thenMissing!.join('; ')}.` : ''}`
          : 'No connections to other repositories were kept with this revision: none are shown, whatever is linked now.'];
    }
    return { query, revision: this.store.revision(), items: list, totals, notes, ...(k && this.documents ? { knowledge: k } : {}), ...(leftOut ? { unconfirmed_left_out: leftOut } : {}), ...more };
  }

  // ---- resolve

  /** The entities a name, handle, route or file:line stands for. One match, or the candidates: never a guess. */
  find(term: string, kind: string | null = null): { match: Ent[]; candidates: Ent[]; note?: string; partial?: boolean } {
    term = term.trim();
    const none = { match: [], candidates: [] };
    if (term.length === 0) return none;
    if (/^e:[0-9a-f]{12}$/.test(term)) { const id = this.store.fromRef(term); const e = id ? this.ent(id) : null; return e ? { match: [e], candidates: [] } : none; }
    const direct = this.ent(term);
    if (direct) return { match: [direct], candidates: [] };
    // An issue by its key, or a document by its whole title: the document itself, not a search for its words.
    if (this.documents && (kind === null || /^(jira|confluence):/.test(kind))) {
      const docs = this.store.docsNamed(term).map(id => this.ent(id)).filter((e): e is Ent => e !== null);
      if (docs.length === 1) return { match: docs, candidates: [] };
      if (docs.length > 1) return { match: [], candidates: docs, note: `${docs.length} documents are named "${term}".` };
    }
    const at = /^(.+?):(\d+)$/.exec(term);
    if (at && existsSync(join(this.store.root, at[1]))) {
      const line = Number(at[2]);
      const here = this.store.inFile(at[1]).filter(e => e.line_start !== null && e.line_start <= line && (e.line_end ?? e.line_start) >= line);
      const inner = here.sort((a, b) => ((a.line_end ?? a.line_start!) - a.line_start!) - ((b.line_end ?? b.line_start!) - b.line_start!))[0];
      return inner ? { match: [inner], candidates: [] } : none;
    }
    let found = this.store.byName(term, kind);
    if (found.some(e => e.kind !== 'external')) found = found.filter(e => e.kind !== 'external');
    // As written first; then without regard to capitals.
    const cased = found.filter(e => e.name === term);
    const exact = cased.length > 0 ? cased : found.filter(e => e.name.toLowerCase() === term.toLowerCase());
    // A value of exactly this name and code that has it as its last name (updatePage, Pages.updatePage): which was meant is not known.
    const lastNamed = exact.length > 0 && exact.every(e => e.kind === 'variable' || e.kind === 'constant' || e.kind === 'object')
      ? found.filter(e => !exact.includes(e) && e.name.endsWith('.' + term) && Callable.has(e.kind)) : [];
    if (lastNamed.length > 0) return { match: [], candidates: [...exact, ...lastNamed].slice(0, 20) };
    const pool = exact.length > 0 ? exact : found;
    if (pool.length === 0) {
      // A request as it is sent ("DELETE /api/blogs/3"): the routes whose shape it fits, the one that fits most closely first.
      const sent = /^([A-Za-z]+)\s+(\/\S*)$/.exec(term);
      if (!sent || (kind !== null && kind !== 'http_route')) return none;
      const asked = `${sent[1].toUpperCase()} ${routes.template(sent[2].split('?')[0])}`;
      const all = this.store.db.prepare("SELECT id, name FROM entities WHERE kind = 'http_route'").all() as { id: string; name: string }[];
      // A route the reader found with no prefix (a router or plugin mounted where it could not see) is served at a path
      // that only ends as stored. It fits a request reliably only where it takes no word of the request for one of its
      // own values (a number or an id may fill one): `/{}/users/{}` (a group's members) is not known to be `/_api/users/{}`.
      const where = this.store.db.prepare("SELECT attrs, evidence_file FROM edges WHERE dst = ? AND rel = 'serves_http'");
      const servedAt = (id: string) => {
        const rows = where.all(id) as { attrs: string | null; evidence_file: string | null }[];
        const partial = rows.length > 0 && rows.every(r => { try { return (JSON.parse(r.attrs ?? '{}') as Record<string, unknown>).partial === true; } catch { return false; } });
        return { partial, files: rows.map(r => r.evidence_file).filter((f): f is string => !!f) };
      };
      const fit = (lower: boolean) => {
        const q = lower ? lowerPath(asked) : asked;
        const out: { id: string; score: number; sure: boolean; file: number; partial: boolean }[] = [];
        for (const r of all) {
          const name = lower ? lowerPath(r.name) : r.name;
          const whole = routes.match(q, name, false);
          const at = whole >= 0 || routes.match(q, name, true) >= 0 ? servedAt(r.id) : null;
          if (!at) continue;
          const score = whole >= 0 ? whole : at.partial ? routes.match(q, name, true) : -1;
          if (score < 0) continue;
          const sure = whole >= 0 && !(at.partial && routes.guessed(q, name, false) > 0);
          // An unsure fit is offered only when the route has a path of its own and the request names each of its fixed parts.
          if (!sure && (name.indexOf(' /') < 0 || name.endsWith(' /') || routes.unnamed(q, name, whole < 0) > 0)) continue;
          // Among the unsure: a route written in a file named like a fixed part of the request (users.ts for /_api/users/{}) first.
          const parts = q.slice(q.indexOf(' ') + 1).split('/').filter(x => x.length > 0 && x !== '{}').map(x => x.toLowerCase());
          const file = at.files.some(f => parts.includes(basename(f).replace(/\.[^.]+$/, '').toLowerCase())) ? 1 : 0;
          out.push({ id: r.id, score, sure, file, partial: at.partial });
        }
        return out.sort((x, y) => Number(y.sure) - Number(x.sure) || y.score - x.score || y.file - x.file || (x.id < y.id ? -1 : 1));
      };
      // As written first; then without regard to capitals, as most servers match a path.
      let fits = fit(false);
      if (fits.length === 0) fits = fit(true);
      const sure = fits.filter(r => r.sure);
      if (sure.length > 0) {
        const top = sure.filter(r => r.score === sure[0].score);
        const best = top.map(r => this.ent(r.id)!).filter(e => e);
        if (best.length !== 1) return { match: [], candidates: best.slice(0, 20) };
        // Read without its prefix, the route fits the end of the request only: that it answers it is not confirmed.
        return top[0].partial
          ? { match: best, candidates: [], partial: true, note: `"${term}" fits ${best[0].name} only in part: that route was read without the prefix it is served under (its router or plugin is mounted where the reader could not see), so the request fits the end of its path, and that it is the route that answers the request is not confirmed. What follows is what that route does.` }
          : { match: best, candidates: [] };
      }
      const unsure = fits.map(r => this.ent(r.id)!).filter(e => e).slice(0, 20);
      return unsure.length === 0 ? none : {
        match: [], candidates: unsure,
        note: unsure.length === 1
          ? `No route is known by the whole of "${term}". The route below fits it only in part: it was read without the prefix it is served under (its router or plugin is mounted where the reader could not see), so whether it answers this request is not known. Nothing is said of what the request does. Ask again with its handle to see it.`
          : `No route is known by the whole of "${term}". The ${unsure.length} routes below fit it only in part: each was read without the prefix it is served under (its router or plugin is mounted where the reader could not see), so which of them, if any, answers this request is not known. Nothing is said of what the request does. Ask again with a handle to see one of them.`,
      };
    }
    // Overloads and the parts of one declaration share a name and a file: they are asked about together.
    if (pool.every(e => e.name === pool[0].name && e.file === pool[0].file && e.kind === pool[0].kind)) return { match: pool, candidates: [] };
    // A type and its own constructors or members by the same last name: the type holds them.
    const holder = pool.filter(t => pool.every(o => o === t || o.name.startsWith(t.name + '.')));
    if (holder.length === 1) return { match: holder, candidates: [] };
    return { match: [], candidates: pool.slice(0, 20) };
  }

  /** A route, job, event or queue; or a type that code here handles or sends as a message. */
  private isTrigger(e: Ent): boolean {
    return TriggerKinds.has(e.kind) || ((e.kind === 'record' || e.kind === 'class') && this.store.to(e.id, [...Triggers, ...Emits]).length > 0);
  }

  resolve(term: string, kind: string | null = null): Reply {
    const r = this.find(term, kind);
    const items = [...r.match, ...r.candidates].map((e, i) => this.thing(e, r.match.length > 0 ? 'match' : 'candidates', 1 - i / 1000, r.partial && r.match.length > 0 ? { fit: 'partial' } : {}));
    if (items.length === 0) {
      for (const [i, h] of search.ask(this.store.db, term, kind).slice(0, 10).entries()) { const e = this.ent(h.id); if (e) items.push(this.thing(e, 'found by words', 0.5 - i / 1000)); }
    }
    return this.reply(`resolve ${term}`, items, items.length === 0 ? [`Nothing in the store is named or described like "${term}".`] : r.note ? [r.note] : []);
  }

  // ---- neighbours

  neighbours(term: string, rels: string[] | null, direction: 'out' | 'in' | 'both' = 'both'): Reply {
    const r = this.find(term);
    if (r.match.length === 0) return this.unknown(`neighbours ${term}`, term, r.candidates, r.note);
    const items: Item[] = [];
    const sentAt = new Set<string>();
    for (const e of r.match) {
      if (direction !== 'in') for (const x of this.store.from(e.id, rels ?? undefined)) if (rels || x.rel !== 'has_member') items.push(this.fact(x, `out: ${x.rel}`, 1));
      if (direction !== 'out') for (const x of this.store.to(e.id, rels ?? undefined)) if (rels || x.rel !== 'has_member') items.push(this.fact(x, `in: ${x.rel}`, 1, this.testSays(x)));
      // Who consumes it: the handlers in linked repositories of what is sent from here, each with where it is registered there.
      // Only that: what a handler reads, writes and hands on is `impact`'s to say.
      if (direction !== 'out' && (rels === null || rels.includes('consumes')))
        for (const x of this.store.to(e.id, ['publishes', 'enqueues'])) {
          const receivers = this.links().out.get(`${x.file}:${x.line}`) ?? [];
          for (const l of receivers)
            items.push({ ...this.elsewhere(this.fact(x, '', 0), { ...l, does: undefined, does_more: undefined, carries: undefined, carries_more: undefined, handed_on: undefined, fields: undefined, brief: true }, 1, 'out'), section: ConsumedElsewhere });
          if (receivers.length > 0 && rels !== null && !rels.some(k => k === 'publishes' || k === 'enqueues')) sentAt.add(`${x.file}:${x.line}`);
        }
      for (const g of this.store.gapsOf([e.id])) items.push(this.gap(g, 1));
    }
    const notes = r.note ? [r.note] : [];
    if (items.some(i => i.other_repository?.brief))
      notes.push(`"${ConsumedElsewhere}": from the links \`contexus link\` made, as each repository's own context had it then; nothing there was read now.${sentAt.size > 0 ? ` Sent from here at ${[...sentAt].slice(0, 4).join(', ')}${sentAt.size > 4 ? ` and ${sentAt.size - 4} more places` : ''}.` : ''} What each handler reads, writes and hands on: \`impact entity=${term}\`.`);
    return this.reply(`neighbours ${term}`, items, notes);
  }

  /** What a fact from test code has to do with the code it points at, as `impact` says it: direct (the test's own code calls, creates or requests it) or by name only. */
  private testSays(x: Edge): Partial<Item> {
    if (x.rel === 'tests') return { relationship: x.attrs.relationship === 'inferred' ? 'inferred' : 'direct', test: true };
    return (Walk as readonly string[]).includes(x.rel) && this.isTest(this.ent(x.src), x) ? { relationship: 'direct' } : {};
  }

  /** The file itself as the store has it: what `imports` facts are of. */
  private moduleOf(file: string | null): Ent | null {
    if (!file) return null;
    const r = this.store.db.prepare("SELECT id FROM entities WHERE kind = 'module' AND file = ? LIMIT 1").get(file) as { id: string } | undefined;
    return r ? this.ent(r.id) : null;
  }

  /**
   * Where code asked about makes a call the reader could not follow (a value whose type it does not know), what the
   * file of that code imports is given beside it, as what it is: facts about the file, each with its line. None of
   * them is a call: the reader resolved no call of that code to any of them, and says only that the unresolved call
   * may run one. Of at most a few files, and the first of a long list with how to ask for all of it, so one question
   * does not list the imports of everything it reached, nor a registry of hundreds each time its file is touched.
   */
  private importsBeside(of: Ent[], items: Item[], score: number): void {
    const done = new Set<string>();
    for (const e of of) {
      if (done.size >= ImportsBesideFiles) break;
      if (!e.file || this.sourceOf(e.attrs) || !this.store.gapsOf(e.kind === 'module' ? [e.id] : [e.id, ...this.members(e)]).some(g => UnknownTypeCall.test(g.reason))) continue;
      const m = this.moduleOf(e.file);
      if (!m || done.has(m.id)) continue;
      done.add(m.id);
      const all = this.store.from(m.id, ['imports']).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
      for (const x of all.slice(0, ImportsBeside)) items.push(this.fact(x, importsOf(m.name, Math.min(all.length, ImportsBeside), all.length), score, { depth: 1 }));
    }
  }

  private unknown(query: string, term: string, candidates: Ent[], note?: string): Reply {
    if (candidates.length === 0) return this.reply(query, [], [], { not_found: [term] });
    return this.reply(query, [], [note ?? `"${term}" fits ${candidates.length} things. Ask again with one of the handles.`],
      { candidates: [{ asked: term, of: candidates.map((e, i) => this.thing(e, 'candidates', 1 - i / 1000)) }] });
  }

  // ---- walking

  private projects: { dirs: string[]; pairs: Map<string, boolean> } | null = null;
  /** The folder of the project a file is in ('' for the repository's root), from the projects the reader found. */
  private projectOf(file: string): string {
    this.projects ??= { dirs: (this.store.db.prepare("SELECT attrs FROM entities WHERE kind = 'project'").all() as { attrs: string | null }[])
      .map(r => { try { return String((JSON.parse(r.attrs ?? '{}') as Record<string, unknown>).folder ?? ''); } catch { return ''; } }).sort((a, b) => b.length - a.length), pairs: new Map() };
    return this.projects.dirs.find(d => d === '' || file.startsWith(d + '/')) ?? '';
  }
  /** Whether two files are in projects that have nothing to do with each other: different folders, neither the root, and neither names the other as a package or imports from it. */
  private apart(a: string | null, b: string | null): boolean {
    if (!a || !b) return false;
    const pa = this.projectOf(a), pb = this.projectOf(b);
    if (pa === pb || pa === '' || pb === '') return false;
    const key = pa < pb ? `${pa}\n${pb}` : `${pb}\n${pa}`;
    const pairs = this.projects!.pairs;
    if (!pairs.has(key)) {
      const rows = this.store.db.prepare("SELECT id, name, attrs FROM entities WHERE kind = 'project'").all() as { id: string; name: string; attrs: string | null }[];
      const of = (folder: string) => rows.find(r => { try { return String((JSON.parse(r.attrs ?? '{}') as Record<string, unknown>).folder ?? '') === folder; } catch { return false; } });
      const x = of(pa), y = of(pb);
      const names = (u: { id: string }, d: { name: string }) => this.store.from(u.id, ['references_package']).some(e => e.dst === `npm:package:${d.name}`);
      const imports = () => (this.store.db.prepare("SELECT e.evidence_file AS f, t.file AS g FROM edges e JOIN entities t ON t.id = e.dst WHERE e.rel = 'imports'").all() as { f: string | null; g: string | null }[])
        .some(r => r.f && r.g && ((this.projectOf(r.f) === pa && this.projectOf(r.g) === pb) || (this.projectOf(r.f) === pb && this.projectOf(r.g) === pa)));
      pairs.set(key, !!x && !!y && !names(x, y) && !names(y, x) && !imports());
    }
    return pairs.get(key)!;
  }

  private members(e: Ent): string[] {
    if (Callable.has(e.kind) && e.kind !== 'module') return [e.id];
    const own = this.store.from(e.id, ['has_member', 'declares']).map(x => x.dst).filter(id => { const m = this.ent(id); return m !== null && Callable.has(m.kind); });
    return [e.id, ...own];
  }

  private down(starts: string[], maxDepth: number, maxNodes: number, bounds: Bounds = {}): { seen: Map<string, Step>; cut: boolean; notRun: Edge[] } {
    const notRun: Edge[] = [];
    const seen = new Map<string, Step>(starts.map(s => [s, { depth: 0, parent: null, conditional: false, background: false, by: null }]));
    // A piece of code is walked once for each thing known of the object it is reached with: the same base method runs other overrides for another class.
    const done = new Set<string>();
    const rank = { none: 0, possible: 1, runs: 2 } as const;
    let queue: { id: string; at: Step }[] = starts.map(s => ({ id: s, at: seen.get(s)! })), cut = false;
    while (queue.length > 0) {
      const next: { id: string; at: Step }[] = [];
      for (const { id, at } of queue) {
        if (at.depth >= maxDepth) { cut = true; continue; }
        const key = `${id}\n${at.self ?? ''}\n${at.exact ? 1 : 0}\n${at.call?.id ?? ''}\n${at.body ?? ''}\n${at.types?.join(',') ?? ''}`;
        if (done.has(key)) continue;
        if (done.size >= maxNodes * 3) { cut = true; continue; }
        done.add(key);
        const only = at.depth === 0 ? bounds.lines?.get(id) : undefined;
        const { ways, notRun: not } = this.walker.down(id, { self: at.self, exact: at.exact, call: at.call, from: at.parent, body: at.body, types: at.types });
        // A call the reader's analysis says does not run: kept and shown as that, and what it leads to is not taken for what this code does.
        for (const e of not) if (within(e.line, only) && !notRun.includes(e)) notRun.push(e);
        for (const w of ways) {
          if (!within(w.line !== undefined ? w.line : w.by.line, only)) continue;
          const t = this.ent(w.node);
          if (!t || t.kind === 'external' || TriggerKinds.has(t.kind)) continue;
          // A member walked again for another caller (an interface member called from the class registered for it): what
          // runs for that call is said under the caller, not under the member's first place in the outline.
          const again = seen.get(id) !== at && w.by.rel === 'resolves_to' && at.parent !== null;
          const step: Step = { depth: at.depth + (again ? 0 : 1), parent: again ? at.parent : id, conditional: at.conditional || w.conditional, background: at.background || w.background, by: w.by as Edge, how: w.how ?? at.how,
            possible: at.possible || w.possible || at.body === 'possible' || undefined, self: w.self, exact: w.exact, call: w.call as Edge | undefined, body: w.body, types: w.types };
          const had = seen.get(w.node);
          if (!had) {
            if (seen.size >= maxNodes) { cut = true; continue; }
            seen.set(w.node, step);
          } else {
            // Reached again another way: what is sure by one way is sure.
            if (had.depth > 0 && rank[step.body ?? 'runs'] > rank[had.body ?? 'runs']) had.body = step.body;
            if (had.possible && !step.possible) had.possible = undefined;
            if (had.conditional && !step.conditional && !had.possible) had.conditional = false;
          }
          next.push({ id: w.node, at: step });
        }
        if (at.body === 'none') continue;
        // An event or job this code sends is answered by other code, later.
        for (const e of this.store.from(id, Emits)) if (within(e.line, only) && typeof e.attrs.unreachable !== 'string') for (const h of this.store.to(e.dst, Answers)) {
          if (seen.has(h.src)) continue;
          const t = this.ent(h.src);
          if (!t || t.kind === 'external' || TriggerKinds.has(t.kind)) continue;
          if (seen.size >= maxNodes) { cut = true; continue; }
          const step: Step = { depth: at.depth + 1, parent: id, conditional: at.conditional || e.attrs.cond === true, background: true, by: h, how: at.how, possible: at.possible };
          seen.set(h.src, step);
          next.push({ id: h.src, at: step });
        }
      }
      queue = next;
    }
    return { seen, cut, notRun };
  }

  private up(starts: string[], maxDepth: number, maxNodes: number, via?: Map<string, Edge>): { seen: Map<string, Step>; cut: boolean; notRun: Edge[] } {
    // A start that is a user of what was asked about is known by the fact that makes it one (the line of its call).
    const seen = new Map<string, Step>(starts.map(s => [s, { depth: 0, parent: null, conditional: false, background: false, by: via?.get(s) ?? null }]));
    const notRun: Edge[] = [];
    const done = new Set<string>();
    let queue: { id: string; at: Step }[] = starts.map(s => ({ id: s, at: seen.get(s)! })), cut = false;
    while (queue.length > 0) {
      const next: { id: string; at: Step }[] = [];
      for (const { id, at } of queue) {
        if (at.depth >= maxDepth) { cut = true; continue; }
        const key = `${id}\n${at.for ?? ''}`;
        if (done.has(key)) continue;
        done.add(key);
        const add = (from: string, conditional: boolean, background: boolean, by: Edge | null, possible?: boolean, on?: string) => {
          if (!this.ent(from)) return;
          const step: Step = { depth: at.depth + 1, parent: id, conditional: at.conditional || conditional, background: at.background || background, by, possible: at.possible || possible || undefined, for: on };
          const had = seen.get(from);
          if (had) {
            // Reached by another call too: each is kept, for a route that answers from some lines of this code only.
            if (by && had.by !== by) (had.also ??= []).push(by);
            if (had.possible && !step.possible) had.possible = undefined;
            if (on !== undefined && had.for !== on) next.push({ id: from, at: step });
            return;
          }
          if (seen.size >= maxNodes) { cut = true; return; }
          seen.set(from, step);
          next.push({ id: from, at: step });
        };
        const { ways, notRun: not } = this.walker.up(id, { for: at.for });
        for (const e of not) if (!notRun.includes(e as Edge)) notRun.push(e as Edge);
        for (const w of ways) add(w.node, w.conditional, w.background, w.by as Edge, w.possible, w.for);
        if (at.for === undefined) for (const h of this.store.from(id, Answers)) for (const e of this.store.to(h.dst, Emits)) if (typeof e.attrs.unreachable !== 'string') add(e.src, e.attrs.cond === true, true, null);
      }
      queue = next;
    }
    return { seen, cut, notRun };
  }

  private path(seen: Map<string, Step>, id: string): string[] {
    const names: string[] = [];
    for (let at: string | null = id; at !== null; at = seen.get(at)?.parent ?? null) names.push(short(this.ent(at)?.name ?? at));
    names.reverse();
    return names.length > 4 ? [names[0], names[1], `(${names.length - 3} more)`, names[names.length - 1]] : names;
  }

  private stepInfo(seen: Map<string, Step>, id: string): Partial<Item> {
    const s = seen.get(id)!;
    let top: string | null = null;
    for (let at: string | null = id; at !== null && (seen.get(at)?.depth ?? 0) > 0; at = seen.get(at)?.parent ?? null) top = at;
    const first = top ? this.ent(top) : null;
    return { depth: s.depth, through: s.depth > 0 ? this.path(seen, id) : undefined, conditional: s.conditional || undefined, background: s.background || undefined, background_how: s.background ? s.how : undefined,
      under: first && s.depth > 1 ? { name: short(first.name), ref: this.store.ref(first.id) } : undefined,
      // Reached only through a step that is one of several that could run: said on everything below it.
      ...(s.possible || s.body === 'possible' ? { possible: true } : {}) };
  }

  /** Effects of everything reachable from the starts, nearest first. */
  private effectsOf(starts: string[], maxDepth: number, section: string, base: number, items: Item[], notes: string[], bounds: Bounds = {}): Map<string, Step> {
    const { seen, cut, notRun } = this.down(starts, maxDepth, 600, bounds);
    for (const e of notRun) items.push(this.fact(e, NotRun, base * 0.3, this.stepInfo(seen, e.src)));
    const below = new Map<string, Record<string, number>>();
    for (const [id, step] of seen) {
      // A member that only stands for the ones that run in its place does nothing itself here.
      if (step.body === 'none') continue;
      const info = this.stepInfo(seen, id);
      for (const e of this.store.from(id, Effects)) {
        if (seen.get(id)!.depth === 0 && !within(e.line, bounds.lines?.get(id))) continue;
        // A fact the reader worked out for one closing of a generic type is of that closing alone.
        if (bounds.closed && typeof e.attrs.closed_with === 'string' && !bounds.closed.has(e.attrs.closed_with)) continue;
        for (let at: string | null = id; at !== null; at = seen.get(at)?.parent ?? null) { const b = below.get(at) ?? below.set(at, {}).get(at)!; b[e.rel] = (b[e.rel] ?? 0) + 1; }
        const it = this.fact(e, section, base * Math.pow(0.8, info.depth ?? 0), info);
        if (e.attrs.cond === true) it.conditional = true;
        if (it.unreachable) it.section = NotRun;
        if (e.attrs.background !== undefined && typeof e.attrs.background === 'string') it.background_how = e.attrs.background;
        if (e.rel === 'throws') { const c = this.caught(seen, id, e); if (c) it.detail = [it.detail, c].filter(Boolean).join('; '); }
        items.push(it);
        for (const l of this.links().out.get(`${e.file}:${e.line}`) ?? []) items.push(this.elsewhere(it, l, it.score * 0.95, 'out'));
      }
    }
    // A route answered by a lambda: only what is unresolved in the lines of that lambda belongs to it, not in the other routes mapped beside it.
    for (const g of this.store.gapsOf([...seen.keys()])) if (!(seen.get(g.entity!)?.depth === 0 && g.line !== null && !within(g.line, bounds.lines?.get(g.entity!)))) items.push(this.gap(g, base * 0.6 * Math.pow(0.8, seen.get(g.entity!)?.depth ?? 0), seen.get(g.entity!)?.depth));
    // The calls that lead to those effects, as an outline: each with what lies below it and a handle to ask about that branch alone.
    const kids = new Map<string, string[]>();
    for (const [id, s] of seen) if (s.parent !== null) (kids.get(s.parent) ?? kids.set(s.parent, []).get(s.parent)!).push(id);
    let n = 0;
    const byLine = (a: string, b: string) => cmp(seen.get(a)!.by?.file ?? null, seen.get(b)!.by?.file ?? null) || (seen.get(a)!.by?.line ?? 0) - (seen.get(b)!.by?.line ?? 0) || cmp(a, b);
    const outline = (id: string, level: number): void => {
      const s = seen.get(id)!;
      let at = id;
      if (s.by) {
        // A call of an interface member and the implementation that runs for it are one step: the rule that joined them is said.
        const impl = (kids.get(id) ?? []).filter(k => seen.get(k)!.by?.rel === 'resolves_to');
        // Deep in, only what leads to something the code does; but every piece of code that could run for a member is said when the member is.
        if (level > 2 && !below.has(id) && s.by.rel !== 'resolves_to') return;
        const it = this.fact(s.by, 'steps', base * 1.5 - ++n * 1e-5, { depth: s.depth, indent: level, conditional: s.conditional || undefined, background: s.background || undefined, below: below.get(id), dst_ref: this.store.ref(id),
          ...(s.possible || s.body === 'possible' ? { possible: true } : {}) });
        // The call names this member, and for the object it is made on another one runs in its place.
        if (s.body === 'none' && (kids.get(id) ?? []).some(k => seen.get(k)!.by?.rel === 'resolves_to')) it.detail = [it.detail, 'its own code does not run here: see what runs for it'].filter(Boolean).join('; ');
        if (impl.length === 1 && (kids.get(id) ?? []).length === 1) {
          const r = seen.get(impl[0])!.by!, to = this.ent(impl[0])!;
          it.detail = [(it.detail ?? '').replace(/(; )?its own code does not run here: see what runs for it$/, ''), `runs ${short(to.name)} ${to.file ?? ''}${to.line_start ? `:${to.line_start}` : ''}, ${r.provenance === 'parsed' ? 'resolved' : `inferred by ${String(r.attrs.rule ?? 'a rule')}`}${r.attrs.possible === true ? ' (possible: which code runs is not known)' : ''}`].filter(Boolean).join('; ');
          if (r.attrs.possible === true) it.possible = true;
          it.dst_ref = this.store.ref(to.id);
          at = impl[0];
        }
        items.push(it);
      }
      if (seen.get(at)!.depth >= StepDepth + 2) return;
      for (const k of (kids.get(at) ?? []).sort(byLine)) outline(k, level + 1);
    };
    for (const id of starts) outline(id, 0);
    if (cut) notes.push(`The walk down stopped at ${maxDepth} calls or 600 pieces of code: effects further in are not listed.`);
    return seen;
  }

  /** Where a thrown exception is caught on the way up to the start: a catch written for its type, or a type it extends, around the call or the throw. */
  private caught(seen: Map<string, Step>, id: string, thrown: Edge): string | null {
    const types = new Set<string>([thrown.dst]);
    for (const queue = [thrown.dst]; queue.length > 0;) for (const b of this.store.from(queue.shift()!, ['inherits'])) if (!types.has(b.dst)) { types.add(b.dst); queue.push(b.dst); }
    let line = thrown.line;
    for (let at: string | null = id; at !== null; at = seen.get(at)?.parent ?? null) {
      const c = this.store.from(at, ['catches']).find(x => types.has(x.dst) && range(x.attrs.try_lines) !== null && within(line, range(x.attrs.try_lines)));
      if (c) { const e = this.ent(at); return `caught in ${short(e?.name ?? at)} ${c.file ?? e?.file ?? ''}${c.line !== null ? `:${c.line}` : ''}${c.attrs.throws_again === true ? ', which throws it again' : ''}`; }
      const s = seen.get(at);
      if (!s || s.by === null || s.by.src !== s.parent) return null;
      line = s.by.line;
    }
    return null;
  }

  /** What starts the code: routes, jobs, events and messages that reach the starts, nearest first. */
  private waysIn(starts: string[], maxDepth: number, base: number, items: Item[], notes: string[], via?: Map<string, Edge>): Map<string, Step> {
    const { seen, cut, notRun } = this.up(starts, maxDepth, 3000, via);
    // A call of this code that the reader's analysis says does not run is not a way to it: kept, and shown as that.
    for (const e of notRun) items.push(this.fact(e, NotRun, base * 0.3));
    for (const [id] of seen) {
      const info = this.stepInfo(seen, id);
      if (info.through) info.through.reverse();
      for (const e of this.store.from(id, Triggers)) {
        // A route answered by a lambda is a way in only to what its own lines call: any of the calls this was reached by.
        const body = range(e.attrs.body_lines), step = seen.get(id)!;
        if (body && ![step.by, ...(step.also ?? [])].some(v => v !== null && v.src === id && within(v.line, body))) continue;
        const it = this.fact(e, 'entry points', base * Math.pow(0.85, info.depth ?? 0), info);
        items.push(it);
        const key = this.ent(e.dst)?.name;
        for (const l of key ? this.links().in.get(key) ?? [] : [])
          items.push(this.elsewhere(it, l, base * 0.9 * Math.pow(0.85, info.depth ?? 0), 'in'));
      }
    }
    if (cut) notes.push(`The walk up stopped at ${maxDepth} calls or 3000 pieces of code: ways in further out are not listed.`);
    return seen;
  }

  /** Facts the reader placed on the line of a call: what the caller does through this call (a write known from the called method). */
  private atCall(x: Edge, score: number, items: Item[]): void {
    if (!x.file || x.line === null || !(Walk as readonly string[]).includes(x.rel)) return;
    // Many calls are made from one piece of code (a module that names a function on thousands of lines): what it
    // does is asked of the store once for a question, not once for each of its calls.
    let does = this.doneBy.get(x.src);
    if (!does) this.doneBy.set(x.src, does = this.store.from(x.src, Effects));
    for (const e of does) if (e.file === x.file && e.line === x.line) items.push(this.fact(e, 'effects', score, { depth: 1 }));
  }
  private readonly doneBy = new Map<string, Edge[]>();

  // ---- slice, impact

  /** What is written about the code that answers, beside what it does. */
  private aboutHandler(method: string, items: Item[]): void {
    // What is written on the handler and on the type it is in (who may call it, filters, versions): as written, with where.
    for (const on of [method, ...this.store.to(method, ['has_member']).map(x => x.src)])
      for (const w of this.store.from(on, ['annotated_with'])) items.push(this.fact(w, Written, 1.5));
    // What is written on a class the handler's class derives from is written for it too ([Authorize] on a base controller): said with where it is written.
    for (const type of this.store.to(method, ['has_member']).map(x => x.src)) {
      const bases: string[] = [];
      for (let at = type, n = 0; n < 8; n++) { const up = this.store.from(at, ['inherits']).map(x => x.dst).find(b => b !== type && !bases.includes(b)); if (up === undefined) break; bases.push(up); at = up; }
      for (const b of bases) for (const w of this.store.from(b, ['annotated_with'])) {
        const it = this.fact(w, Written, 1.45);
        it.detail = [it.detail, `written on the base class ${short(this.ent(b)?.name ?? b)}, which ${short(this.ent(type)?.name ?? type)} derives from`].filter(Boolean).join('; ');
        items.push(it);
      }
    }
    // The rules written for a type the handler uses (what it takes in): the fact is that they are written for the type, with where.
    for (const t of new Set(this.store.from(method, ['uses_type']).map(x => x.dst)))
      for (const v of this.store.to(t, ['validates'])) items.push(this.fact(v, Rules, 1.4));
  }

  slice(term: string, depth = 8): Reply {
    const r = this.find(term);
    if (r.match.length === 0) return this.unknown(`slice ${term}`, term, r.candidates, r.note);
    const items: Item[] = [], notes: string[] = [];
    if (r.note) notes.push(r.note);   // a route that fits what was asked only in part
    const starts: string[] = [];
    const bounds: Bounds = {};
    for (const e of r.match) {
      if (this.isTrigger(e)) {
        for (const h of this.store.to(e.id, Triggers)) {
          items.push(this.fact(h, 'handlers', 2));
          // A lambda answers from its own lines of the method it is written in; a generic controller answers as the closing its route is of.
          const body = range(h.attrs.body_lines);
          if (body) { starts.push(h.src); (bounds.lines ??= new Map()).set(h.src, body); }
          else if (typeof h.attrs.handler_text === 'string' && h.line !== null) {
            // The handler is an expression the reader could not follow. What maps the route is not what answers it:
            // only what is on the route's own line is followed.
            starts.push(h.src); (bounds.lines ??= new Map()).set(h.src, [h.line, h.line]);
            notes.push(`The handler of ${this.ent(h.dst)?.name ?? h.dst} is written as ${h.attrs.handler_text}, which the reader could not follow: what it does is not here. Of ${short(this.ent(h.src)?.name ?? h.src)}, which maps the route, only the route's own line was followed.`);
          } else starts.push(...this.members(this.ent(h.src)!));
          // Middleware the route names and no call of the handler stands for: a class or function of exactly that name, when there is one.
          const before = this.store.from(h.src, ['calls']).filter(c => c.attrs.via === 'guard' || typeof c.attrs.from === 'string');
          const stood = (m: string) => before.some(c => { const n = this.ent(c.dst)?.name ?? ''; return c.attrs.from === m || n === callName(m) || n.startsWith(callName(m) + '.'); });
          for (const m of Array.isArray(h.attrs.middleware) ? h.attrs.middleware as unknown[] : []) {
            if (typeof m !== 'string' || stood(m)) continue;
            const named = this.store.byName(callName(m), null).filter(x => x.name === callName(m) && (x.kind === 'class' || Callable.has(x.kind)) && x.kind !== 'module');
            if (named.length !== 1 || starts.includes(named[0].id)) continue;
            items.push(this.thing(named[0], RunsFirst, 1.9, { basis: 'inferred', rule: 'its name' }));
            starts.push(...this.members(named[0]));
          }
          if (typeof h.attrs.controller === 'string')
            for (const b of this.store.from(h.attrs.controller, ['inherits'])) if (Array.isArray(b.attrs.type_argument_ids)) for (const t of b.attrs.type_argument_ids) if (typeof t === 'string' && t) (bounds.closed ??= new Set()).add(t);
          this.aboutHandler(h.src, items);
          for (const l of this.store.to(h.src, ['links_to'])) items.push(this.fact(l, SentFrom, 1.3));
        }
        for (const l of this.links().in.get(e.name) ?? [])
          items.push(this.elsewhere(this.thing(e, '', 0), l, 0.9, 'in'));
      } else { items.push(this.thing(e, 'start', 2)); starts.push(...this.members(e)); if (Callable.has(e.kind) && e.kind !== 'module') this.aboutHandler(e.id, items); }
    }
    if (starts.length === 0) notes.push('The store holds no code that answers this.');
    this.effectsOf([...new Set(starts)], depth, 'effects', 1, items, notes, r.match.length === 1 ? bounds : {});
    this.importsBeside(r.match, items, 0.9);
    // What the database is told to do with the rows that belong to a deleted row: the relations into each table
    // rows are deleted from here that say it, and, where they say cascade, the relations into those tables too.
    const seen = new Set<string>(), queue: [string, string | null][] = [];
    for (const i of items) if (i.rel === 'writes_table' && /^delete\b/.test(i.detail ?? '') && i.dst_ref) { const id = this.store.fromRef(i.dst_ref); if (id) queue.push([id, i.file]); }
    while (queue.length > 0) {
      const [table, from] = queue.shift()!;
      if (seen.has(table)) continue;
      seen.add(table);
      for (const rel of this.store.to(table, ['relates_to'])) {
        if (typeof rel.attrs.on_delete !== 'string') continue;
        // Two apps of one repository can each have a table of one name: a relation declared in a project the
        // writing code's project neither is nor uses is kept, apart, and what it cascades to is not followed.
        if (this.apart(rel.file, from)) { items.push(this.fact(rel, OtherProject, 0.4)); continue; }
        items.push(this.fact(rel, DeletedWith, 0.8));
        if (/cascade/i.test(rel.attrs.on_delete)) queue.push([rel.src, rel.file]);
      }
    }
    // What the database or the model runs on a change of a table written here (a trigger, a model hook): the fact
    // that it watches the table, with its handle. It is not walked from here: `slice` of it gives what it does.
    const written = new Set<string>();
    for (const i of items) if (i.rel === 'writes_table' && i.dst_ref && i.section !== NotRun) { const id = this.store.fromRef(i.dst_ref); if (id) written.add(id); }
    let notThrough = 0;
    for (const t of written) {
      const writes = items.filter(i => i.rel === 'writes_table' && i.section !== NotRun && i.dst_ref === this.store.ref(t));
      for (const w of this.store.to(t, ['watches_table'])) {
        if (writes.every(i => this.apart(w.file, i.file))) continue;
        // A model's hook runs with a change made through the model: a write here made another way (a query builder, SQL) is not one.
        const lib = typeof w.attrs.via === 'string' ? w.attrs.via.toLowerCase() : null;
        if (w.attrs.hook === true && lib !== null && !writes.some(i => (i.how ?? '').toLowerCase().startsWith(lib))) { notThrough++; continue; }
        items.push(this.fact(w, Watching, 0.7));
      }
    }
    if (notThrough > 0) notes.push(`${notThrough} model ${notThrough === 1 ? 'hook' : 'hooks'} on tables written here ${notThrough === 1 ? 'is' : 'are'} not listed: no write here is made through the library ${notThrough === 1 ? 'it is' : 'they are'} written for. \`neighbours <table>\` gives ${notThrough === 1 ? 'it' : 'them'}.`);
    notes.push(NotAll);
    return this.reply(`slice ${term}`, items, notes);
  }

  impact(term: string, depth = 8, history = false): Reply {
    const r = this.find(term);
    if (r.match.length === 0) return this.unknown(`impact ${term}`, term, r.candidates, r.note);
    const items: Item[] = [], notes: string[] = [];
    if (r.note) notes.push(r.note);   // a route that fits what was asked only in part
    const starts = new Set<string>(), via = new Map<string, Edge>();
    for (const e of r.match) {
      items.push(this.thing(e, 'changed', 3));
      const own = Callable.has(e.kind) || this.isTrigger(e) ? [e.id] : this.members(e);
      for (const id of own) {
        // Who runs this code is asked of the one walk: a call the object's class rules out is not a use, a step it works out
        // (a constructor reached by `new` of its class, by the container, by a derived class) is one, and a call in code
        // that does not run is kept apart and never followed upward.
        const back = this.walker.up(id);
        const reached = new Map(back.ways.filter(w => w.for === undefined).map(w => [w.by.id, w]));
        const facts = this.store.to(id, [...Uses, ...Data]);
        const stored = new Set(facts.map(x => x.id));
        for (const w of back.ways) if (w.for === undefined && !stored.has(w.by.id)) facts.push(w.by as Edge);
        for (const x of facts) {
          if (x.src === e.id) continue;
          if (typeof x.attrs.unreachable === 'string') { items.push(this.fact(x, NotRun, 1.9, { depth: 1 })); continue; }
          const way = reached.get(x.id);
          if (!way && stored.has(x.id) && (['calls', 'references', 'renders', 'includes'] as string[]).includes(x.rel) && Callable.has(this.ent(id)?.kind ?? '') && this.ent(id)?.kind !== 'module') continue;
          const handles = this.isTrigger(e) && (Triggers as readonly string[]).includes(x.rel);
          const inTest = !handles && this.isTest(this.ent(x.src), x);
          // A test case's own call is said once, as what the test has to do with it (below).
          if (inTest && this.derivedTests && this.store.from(x.src, ['tests']).some(t => t.dst === x.dst)) continue;
          const it = this.fact(x, handles ? 'handlers' : inTest ? 'tests' : 'direct users', 2, handles ? {} : { depth: 1 });
          if (way?.possible) it.possible = true;
          if (inTest && this.derivedTests) it.relationship = 'direct';
          const fields = this.isTrigger(e) && !handles ? this.fieldsBetween(x, e) : [];
          if (fields.length > 0) it.fields = fields;
          items.push(it);
          this.atCall(x, 1.8, items);
          // What this repository sends from here, another one receives.
          if (/^(publishes|enqueues|calls_)/.test(x.rel)) for (const l of this.links().out.get(`${x.file}:${x.line}`) ?? []) items.push(this.elsewhere(this.fact(x, '', 0), l, 2.4, 'out'));
          // The interface member this one stands behind is not a start of its own: the walk from this code passes through it
          // for this class only, where starting there would take every caller of the interface, whatever class it gets.
          if (x.rel === 'resolves_to') continue;
          if (!inTest || !this.derivedTests) { starts.add(x.src); if ((Walk as readonly string[]).includes(x.rel) && !via.has(x.src)) via.set(x.src, x); }
        }
        if (Callable.has(this.ent(id)?.kind ?? '')) starts.add(id);
        for (const l of this.store.to(id, ['links_to'])) items.push(this.fact(l, SentFrom, 2, { depth: 1 }));
      }
      if (this.isTrigger(e))
        for (const l of this.links().in.get(e.name) ?? [])
          items.push(this.elsewhere(this.thing(e, '', 0), l, 2.5, 'in'));
      for (const g of this.store.gapsOf(own)) items.push(this.gap(g, 1.5));
    }
    const own = new Set(r.match.map(e => e.id));
    const before = items.length;
    const seen = this.waysIn([...starts], depth, 1.5, items, notes, via);
    for (let i = items.length - 1; i >= before; i--) if (items[i].section === 'entry points' && items[i].depth === 0 && r.match.some(e => e.name === items[i].dst && own.has(e.id))) items.splice(i, 1);
    if (this.derivedTests) this.testsFor(new Set(r.match.flatMap(e => [e.id, ...(Callable.has(e.kind) || this.isTrigger(e) ? [] : this.members(e))])), seen, 1, 1.4, items, notes);
    else for (const [id, s] of seen) {
      const e = this.ent(id);
      if (s.depth > 0 && e && this.isTest(e) && Callable.has(e.kind) && e.kind !== 'module')
        items.push(this.thing(e, 'tests', 1.2 * Math.pow(0.85, s.depth), { depth: s.depth + 1, through: this.path(seen, id).reverse() }));
    }
    if (history) this.lately(r.match.flatMap(e => this.isTrigger(e) ? this.store.to(e.id, Triggers).map(h => this.ent(h.src)).filter((x): x is Ent => x !== null) : [e]), items, notes);
    // Who imports the file. Asked about the file: each importing file, as a fact about that file. Asked about something
    // in it: how many there are and how to list them, since an import of the file is not a use of that thing.
    for (const e of r.match) {
      if (this.sourceOf(e.attrs)) continue;
      const m = e.kind === 'module' ? e : this.moduleOf(e.file);
      const by = m ? this.store.to(m.id, ['imports']) : [];
      if (!m || by.length === 0) continue;
      if (e.kind === 'module') for (const x of by) items.push(this.fact(x, importersOf(m.name), 1.3, { depth: 1 }));
      else notes.push(`${by.length} ${by.length === 1 ? 'file imports' : 'files import'} ${m.name}, the file ${short(e.name)} is in. That is a fact about those files, not a use of ${short(e.name)}: its uses are the direct users above. \`neighbours entity=${m.name} relations=imports direction=in\` lists them.`);
    }
    notes.push('Uses made through reflection, strings or code the store lists as unresolved are not here.');
    notes.push(NotAll);
    for (const d of this.documentsAbout(items)) items.push(d);
    return this.reply(`impact ${term}`, items, notes);
  }

  /** Whether the store holds what the core works out about tests (a store written before that has none, and tests are told by their files as before). */
  private get derivedTests(): boolean { return typeof this.store.meta.derived === 'string' && this.store.meta.derived.includes('"tests"'); }

  /**
   * The tests the store relates to the code asked about, each with which relationship it is.
   * own: the code asked about (distance 0). seen: what reaches it by calls, from the walk up; a node there is
   * `depth + offset` calls from it. A test that touches such a node, or a route it answers, is indirect.
   */
  private testsFor(own: Set<string>, seen: Map<string, Step>, offset: number, base: number, items: Item[], notes: string[]): void {
    const rank = { direct: 0, indirect: 1, inferred: 2 } as const;
    const sure = { observed: 0, inferred: 1, possible: 2 } as const;
    type Sure = keyof typeof sure;
    const first = this.ent([...own][0] ?? '');
    const about = { name: first ? short(first.name) : 'it', ref: first ? this.store.ref(first.id) : '' };
    const best = new Map<string, Item>();
    // Tests that reach the code only through something they put a stand-in in place of: that code does not run for them.
    const replaced = new Set<string>();
    const stoodBy = new Map<string, Set<string>>();
    const stood = (test: string) => stoodBy.get(test) ?? stoodBy.set(test, new Set(this.store.from(test, ['mocks']).map(m => m.dst))).get(test)!;
    const heldBy = (id: string): string[] => { const out = [id]; for (let at = id, n = 0; n < 3; n++) { const h = this.store.to(at, ['has_member', 'declares'])[0]?.src; if (!h) break; out.push(h); at = h; } return out; };
    const take = (t: Edge, relationship: 'direct' | 'indirect' | 'inferred', dist: number, through?: string[], path?: { ids: string[]; certainty: Sure }) => {
      if (path && stood(t.src).size > 0 && path.ids.some(id => heldBy(id).some(h => stood(t.src).has(h)))) { replaced.add(t.src); return; }
      const said: Sure = t.attrs.certainty === 'possible' || t.attrs.possible === true ? 'possible' : t.attrs.certainty === 'observed' ? 'observed' : t.attrs.certainty === 'inferred' || t.provenance === 'inferred' ? 'inferred' : 'observed';
      const certainty: Sure = path && sure[path.certainty] > sure[said] ? path.certainty : said;
      const it = this.fact(t, 'tests', base * (relationship === 'direct' ? 1 : relationship === 'indirect' ? Math.pow(0.85, dist) : 0.5) * (certainty === 'possible' ? 0.7 : 1), { relationship, certainty, depth: dist > 0 ? dist : undefined, through, test: true });
      // What the test touches is not what was asked about: said, so that the line stands on its own.
      if (this.store.ref(t.dst) !== about.ref) it.detail = [it.detail, `${relationship === 'inferred' ? 'which holds' : 'which reaches'} ${about.name}`].filter(Boolean).join('; ');
      const was = best.get(t.src);
      if (!was || rank[relationship] < rank[was.relationship!] || (relationship === was.relationship && (sure[certainty] < sure[was.certainty ?? 'observed'] || (certainty === was.certainty && (it.depth ?? 0) < (was.depth ?? 0))))) best.set(t.src, it);
    };
    const at = (node: string, dist: number, through?: string[], path?: { ids: string[]; certainty: Sure }, atStart = true) => {
      for (const t of this.store.to(node, ['tests'])) {
        // A test that starts the application runs what the entry point does as it starts, not what a route written in it does when asked.
        if (t.attrs.rule === 'test.starts-application' && !atStart) continue;
        const said = t.attrs.relationship === 'inferred' ? 'inferred' : 'direct';
        if (dist === 0) take(t, said, 0);
        else if (said === 'direct') take(t, 'indirect', dist, through, path);
      }
    };
    // The code between a piece of code the walk reached and what was asked about, and how sure its steps are.
    const pathOf = (id: string): { ids: string[]; certainty: Sure } => {
      const ids: string[] = [];
      let certainty: Sure = 'observed';
      for (let cur: string | null = id; cur !== null; cur = seen.get(cur)?.parent ?? null) {
        ids.push(cur);
        const step = seen.get(cur);
        if (!step || step.parent === null) break;
        if (step.possible || step.by?.attrs.possible === true) certainty = 'possible';
        else if (certainty === 'observed' && (step.by?.provenance === 'inferred' || step.for !== undefined)) certainty = 'inferred';
      }
      return { ids, certainty };
    };
    for (const id of own) {
      at(id, 0);
      // A request to the route this code answers reaches it in one step.
      for (const h of this.store.from(id, Triggers)) if (!own.has(h.dst)) at(h.dst, 1, [short(this.ent(h.dst)?.name ?? h.dst)], { ids: [id], certainty: h.provenance === 'inferred' ? 'inferred' : 'observed' });
    }
    for (const [id, s] of seen) {
      if (own.has(id)) continue;
      const dist = s.depth + offset;
      const through = this.path(seen, id).reverse();
      const path = pathOf(id);
      const lambdas = this.store.from(id, Triggers).map(h => range(h.attrs.body_lines)).filter((b): b is [number, number] => b !== null);
      const atStart = lambdas.length === 0 || [s.by, ...(s.also ?? [])].some(v => v !== null && v.src === id && !lambdas.some(b => within(v.line, b)));
      at(id, dist, through, path, atStart);
      // A test that makes an object runs its constructor: the relationship is stored on the class it makes.
      if (this.ent(id)?.kind === 'constructor') for (const h of this.store.to(id, ['has_member'])) if (!own.has(h.src) && !seen.has(h.src)) at(h.src, dist, through, path);
      for (const h of this.store.from(id, Triggers)) {
        // A route answered by a lambda is a way in only to what its own lines call.
        const body = range(h.attrs.body_lines);
        if (body && ![s.by, ...(s.also ?? [])].some(v => v !== null && v.src === id && within(v.line, body))) continue;
        at(h.dst, dist + 1, [short(this.ent(h.dst)?.name ?? h.dst), ...through], path);
      }
    }
    // A test named after the type or file this is in, with no call of it: said last, and only by its name.
    for (const id of own) for (const holder of this.store.to(id, ['has_member', 'declares'])) if (!own.has(holder.src))
      for (const t of this.store.to(holder.src, ['tests'])) if (t.attrs.relationship === 'inferred' && !best.has(t.src)) take(t, 'inferred', 0);
    items.push(...best.values());
    const left = [...replaced].filter(t => !best.has(t)).length;
    if (left > 0) notes.push(`${left} test ${left === 1 ? 'case reaches' : 'cases reach'} ${about.name} only through code ${left === 1 ? 'it puts' : 'they put'} a stand-in in place of (a mock, a fake handed in): ${left === 1 ? 'it is' : 'they are'} not listed, since that code does not run for ${left === 1 ? 'it' : 'them'}.`);
    if (best.size > 0) {
      notes.push('Tests are related to code by what the text of the code says: direct (the test\'s own code or its set-up calls, creates or requests it), indirect (it does that to code that reaches it, so many calls away) or by name only. Each says how sure the text makes it: observed (every step read as written), inferred (a step worked out by a rule) or possible (a step is one of several things that may run). Nothing was run: a related test is one to look at or run, not one that is known to fail when this code changes, and this is not coverage.');
      return;
    }
    const cases = this.testCaseCount();
    notes.push(cases === 0
      ? `No test cases were found in what was read (none in the repository, or written for a test framework the reader does not know): nothing can be said of tests for ${about.name}.`
      : `No relationship was found between ${about.name} and the ${cases} test ${cases === 1 ? 'case' : 'cases'} in the store: none calls, creates, requests or is named after it, itself, in its set-up or through the calls followed. That is not the same as no test running it: nothing was run, and a test may reach it in a way the text does not show (reflection, a running server, data).`);
  }

  private testCases: number | null = null;
  /** How many test cases the store has a relationship or a mark for: to tell "no test relates to this" from "no tests here". */
  private testCaseCount(): number {
    return this.testCases ??= this.store.count("SELECT COUNT(*) AS n FROM (SELECT src FROM edges WHERE rel = 'tests' AND attrs NOT LIKE '%\"relationship\":\"inferred\"%' UNION SELECT id FROM entities WHERE attrs LIKE '%\"test_case\":true%' UNION SELECT e.src FROM edges e JOIN entities d ON d.id = e.dst WHERE e.rel = 'annotated_with' AND (d.name LIKE 'Xunit.%' OR d.name LIKE 'NUnit.Framework.%' OR d.name LIKE 'Microsoft.VisualStudio.TestTools.UnitTesting.%'))");
  }

  /** A call of a route or message this repository serves itself: the fields the two sides' readers saw, side by side, from the boundary file of the last read. */
  private doors: boundary.Door[] | null = null;
  private fieldsBetween(call: Edge, served: Ent): string[] {
    if (this.store.kept) return [];
    if (this.doors === null) {
      try { this.doors = boundary.parse(readFileSync(join(this.store.root, '.ctx', boundary.Name), 'utf8')); } catch { this.doors = []; }
    }
    const c = this.doors.find(d => d.dir === 'calls' && d.key === served.name && d.file === call.file && d.line === call.line);
    const s = this.doors.filter(d => d.dir === 'serves' && d.key === served.name);
    return c && s.length === 1 ? contract.sentences(contract.compare(c, s[0])) : [];
  }

  /**
   * The last commits that changed the lines of this code, read from git now: the commit, its date as the commit
   * records it and its subject with people masked, never who made it. A file asked about as a file (a module, or a
   * file named whole) is answered by the commits that changed the file, each with the lines it added and took out:
   * one `git log`, where following every line of the file back would take as long as the file is. For the newest
   * commit, what it changed in routes, messages and members comes first, when that commit and the one before it are
   * both kept: a question reads no commit.
   */
  private lately(of: Ent[], items: Item[], notes: string[], whole: string[] = []): void {
    if (this.store.kept) { notes.push('The last changes are those of the working folder\'s history: for a kept revision, `compare` gives what differs between two commits.'); return; }
    const named = [...new Set([...whole, ...of.filter(e => e.kind === 'module' && e.file !== null).map(e => e.file!)])];
    const files = named.slice(0, HistoryFiles), asFile = new Set(files);
    const ranges = of.filter(e => e.kind !== 'module' && e.file !== null && e.line_start !== null && !asFile.has(e.file)).slice(0, 12).map(e => ({ file: e.file!, start: e.line_start!, end: Math.max(e.line_end ?? e.line_start!, e.line_start!), name: short(e.name) }));
    const h = ranges.length > 0 ? past.history(this.store.root, ranges, 3) : null;
    const byFile = files.map(f => ({ file: f, h: past.ofFile(this.store.root, f, HistoryCommits) })).filter((x): x is { file: string; h: past.FileHistory } => x.h !== null);
    if (h === null && byFile.length === 0) { notes.push('The last changes could not be read: the folder is not in git, or the code named has no lines of its own.'); return; }
    const thing = (rel: string, dst: string, detail: string | undefined, file: string | null, line: number | null, id: string, score: number): Item =>
      ({ section: Lately, id, src: null, src_ref: null, rel, dst, dst_ref: null, dst_kind: null, file, line, basis: 'resolved', detail, state: rel === 'not committed yet' ? 'uncommitted' : 'committed', score });
    // The statement keeps the form it has always had, with the day in UTC; `when` beside it is the commit's own date with its offset, and text replies give that.
    const said = (c: { sha: string; time: number; subject: string }) => `${c.sha.slice(0, 7)} ${past.day(c.time)} "${c.subject}"`;
    // Read from git now, not from the last read: a file changed since then hides none of it.
    for (const name of h?.uncommitted ?? []) items.push(thing('not committed yet', name, undefined, ranges.find(r => r.name === name)?.file ?? null, ranges.find(r => r.name === name)?.start ?? null, `c:working:${name}`, 3.6));
    (h?.changes ?? []).forEach((c, i) => items.push({ ...thing('commit', said(c), `changed ${[...new Set(c.places.map(p => p.name))].join(', ')}`, c.places[0]?.file ?? null, c.places[0]?.line ?? null, `c:${c.sha.slice(0, 12)}`, 3.5 - i / 100), when: c.when }));
    for (const { file, h: f } of byFile) {
      if (f.uncommitted) items.push(thing('not committed yet', file, f.uncommitted, file, null, `c:working:${file}`, 3.6));
      f.changes.forEach((c, i) => items.push({ ...thing('commit', said(c), c.lines, file, null, `c:${c.sha.slice(0, 12)}:${file}`, 3.5 - i / 100), when: c.when }));
      if (f.changes.length === 0 && !f.uncommitted) notes.push(`git has no commit that changed ${file}.`);
      notes.push(`${file}: ${f.more > 0 ? `the newest ${f.changes.length} of the ${f.changes.length + f.more} commits` : f.changes.length === 1 ? 'the one commit' : `all ${f.changes.length} commits`} that changed the file, from \`git log --follow\` (merges left out; no commit was read${f.more > 0 ? '; git has the older ones' : ''}).` +
        (f.shallow ? ' This clone is shallow: the commit it stops at and everything before it are not there.' : ''));
    }
    if (named.length > files.length) notes.push(`The history of ${files.length} of the ${named.length} files named is given: ask about the others one at a time.`);
    if (byFile.length === 0 && h !== null && h.changes.length === 0 && h.uncommitted.length === 0) notes.push('git has no commit that changed these lines.');
    const newest = [...(h?.changes ?? []), ...byFile.flatMap(x => x.h.changes)].sort((a, b) => b.time - a.time)[0];
    if (!newest) return;
    const parent = this.store.git('rev-parse', '--verify', '--quiet', `${newest.sha}^`)?.trim() ?? null;
    const db = versions.openForReading(this.store.root);
    try {
      const a = parent && db ? versions.ofCommit(db, parent)[0] : undefined, b = db ? versions.ofCommit(db, newest.sha)[0] : undefined;
      if (!db || !a || !b) { notes.push(`What ${newest.sha.slice(0, 7)} changed in routes, messages and members, as facts: \`contexus diff ${newest.sha.slice(0, 7)}^ ${newest.sha.slice(0, 7)}\` (it reads the two commits once; they are not both kept, and a question reads none).`); return; }
      const inFiles = new Set([...ranges.map(r => r.file), ...files]);
      const c = compared.compare(this.store.root, db, { row: a, commit: parent!, info: compared.sideInfo(a, parent!, false, false, 0) }, { row: b, commit: newest.sha, info: compared.sideInfo(b, newest.sha, false, false, 0) });
      const mine = c.changes.filter(x => x.group === 'contracts' && !x.minor && (inFiles.has(x.after?.file ?? '') || inFiles.has(x.before?.file ?? '')));
      mine.slice(0, 12).forEach((x, i) => items.push({ ...thing(x.change, x.statement, [x.detail, x.unsure ? `may be the reading: ${x.unsure}` : null].filter(Boolean).join('; ') || undefined, (x.after ?? x.before)?.file ?? null, (x.after ?? x.before)?.line ?? null, `c:${newest.sha.slice(0, 12)}:${i}`, 3.7 - i / 100), section: ContractsThen, basis: x.basis === 'unresolved' ? 'unresolved' : x.basis }));
      if (mine.length === 0) notes.push(`${newest.sha.slice(0, 7)} changed no recorded route, message or member signature in these files (compared with the commit before it, both kept).`);
    } catch { /* the kept revisions could not be compared: the commits are still listed */ }
    finally { db?.close(); }
  }

  // ---- evidence

  evidence(id: string, around = 3, part: { from?: number; full?: boolean } = {}): { revision: Revision; id: string; statement: string; basis: Basis | null; how?: string; rule?: string; conditional?: boolean; possible?: boolean; unreachable?: string; test?: boolean; file: string | null; line: number | null; state: FileState; lines: { n: number; text: string }[]; notes: string[];
    /** For a fact read from a document: which version of which document, when the source made that version, and how it was obtained. */
    document?: DocSource & { source_time: string; how: string; observed_at: string | null; newer: number | null } } {
    const notes: string[] = [];
    let doc: DocSource | undefined;
    let statement = '', file: string | null = null, from: number | null = null, to: number | null = null, basis: Basis | null = null, how: string | undefined;
    let said: { rule?: string; conditional?: boolean; possible?: boolean; unreachable?: string; test?: boolean } = {};
    // A step the walk worked out (f:<fact>~<step>) is shown by the stored fact it rests on.
    const edge = /^f:/.test(id) ? this.store.edgeById(id.slice(2).split('~')[0]) : null;
    if (edge) {
      const it = this.fact(edge, '', 0);
      const q = quoted(it);
      statement = `${q.src} ${q.rel} ${q.dst}${q.detail ? ` (${q.detail})` : ''}`;
      if (id.includes('~')) notes.push('The step asked about was worked out by the walk from this stored fact (walk.ts names the rule on the step): the fact is what was read.');
      file = it.file; from = to = it.line; basis = it.basis; how = it.how;
      said = { rule: it.rule, conditional: it.conditional, possible: it.possible, unreachable: it.unreachable, test: it.test };
      doc = it.source;
    } else if (/^g:/.test(id)) {
      const g = this.store.db.prepare('SELECT * FROM gaps WHERE id = ?').get(id.slice(2)) as Record<string, unknown> | undefined;
      if (g) { statement = `unresolved: ${g.reason as string}`; file = g.file as string | null; from = to = g.line as number | null; basis = 'unresolved'; }
    } else {
      // A place in a file (path:line, path:from-to) is what encloses its first line, shown at the lines asked for.
      const at = /^(.+?):(\d+)(?:-(\d+))?$/.exec(id);
      const r = this.find(at?.[3] && existsSync(join(this.store.root, at[1])) ? `${at[1]}:${at[2]}` : id);
      const e = r.match[0];
      if (e) {
        statement = `${e.kind} ${FromDocument.test(e.id) ? inQuotes(e.name) : e.name}`; file = e.file; basis = basisOf(e.provenance); doc = this.sourceOf(e.attrs);
        const start = e.line_start, end = e.line_end ?? e.line_start;
        const asked = at && !doc && start !== null && end !== null && e.file === at[1] && Number(at[2]) >= start && Number(at[2]) <= end ? Number(at[2]) : null;
        if (asked !== null && start !== null && end !== null) {
          // Asked by its line: that line (or those lines) and not the top of what it is in, which is named with its own lines.
          // No further than the file goes.
          const all = at![3] ? this.store.lines(at![1]) : null, fileEnd = all ? all.length - (all[all.length - 1] === '' ? 1 : 0) : Infinity;
          const last = at![3] ? Math.max(asked, Math.min(Number(at![3]), fileEnd)) : asked;
          from = asked; to = Math.min(last, asked + EvidenceLinesFull);
          if (e.kind !== 'module') statement += `, whose lines are ${start} to ${end}`;
          if (to < last) notes.push(`Lines ${from} to ${to} of the ${from} to ${last} asked for are shown. \`evidence id=${at![1]}:${to + 1}-${last}\` gives what follows.`);
        } else {
          from = start; to = Math.min(end ?? 0, (start ?? 0) + EvidenceLines);
          if (!doc && start !== null && end !== null) {
            // What follows the part shown is asked for with from=, as for a long section of a document.
            const first = part.from !== undefined && part.from > start && part.from <= end ? part.from : start;
            from = first; to = Math.min(end, first + EvidenceLines);
            if (to < end || first > start) notes.push(`${e.kind} ${e.name} is lines ${start} to ${end}: lines ${from} to ${to} are shown.${to < end ? ` \`evidence id=${id} from=${to + 1}\` gives what follows.` : ''}`);
          }
        }
      }
      else if (r.candidates.length > 0) notes.push(`"${id}" fits ${r.candidates.length} things: ask \`resolve\` first.`);
      else if (at && this.store.inFile(at[1]).length > 0) {
        const all = this.store.lines(at[1]);
        const n = all ? all.length - (all[all.length - 1] === '' ? 1 : 0) : 0;
        notes.push(`${at[1]} has no line ${at[2]}${n > 0 ? `: it has ${n} lines` : ''}.`);
      }
    }
    if (statement.length === 0) { if (notes.length === 0) notes.push(`Nothing in the store has the id "${id}".`); return { revision: this.store.revision(), id, statement, basis, file, line: from, state: 'unknown', lines: [], notes }; }
    if (doc) {
      // Read from a document: its text as the version the fact is about holds it, never another version's.
      const held = this.store.section(doc.doc, doc.version, doc.anchor);
      const lines: { n: number; text: string }[] = [];
      if (!held) notes.push(`The text of ${doc.key ?? doc.doc} version ${doc.version} is not held here: nothing is shown.`);
      else if (!held.hash_ok) notes.push(`The text held for ${doc.key ?? doc.doc} version ${doc.version} does not match the hash recorded when it was read: nothing is shown.`);
      else {
        // The whole section, every line whole. One longer than EvidenceChars is given in parts, and the reply says
        // which part this is and how to get the rest: a text is never cut without saying so.
        const all = held.text.split(/\r?\n/);
        const first = Math.min(Math.max(1, part.from ?? 1), Math.max(1, all.length));
        let used = 0, n = first;
        for (; n <= all.length; n++) {
          const t = all[n - 1];
          if (!part.full && used > 0 && used + t.length > EvidenceChars) break;
          if (!part.full && t.length > EvidenceChars) {
            lines.push({ n, text: redact.ofDocument(t.slice(0, EvidenceChars)) });
            notes.push(`Line ${n} is ${t.length} characters long: its first ${EvidenceChars} are shown. Ask \`evidence id=${id} from=${n} full=true\` for all of it.`);
            n++;
            break;
          }
          lines.push({ n, text: redact.ofDocument(t) });
          used += t.length + 1;
        }
        const masked = lines.filter(l => l.text.includes(redact.Mark) && !all[l.n - 1].includes(redact.Mark)).length;
        if (masked > 0) notes.push(`${masked === 1 ? '1 line holds' : `${masked} lines hold`} a value that looks like a secret or personal data: it is shown as ${redact.Mark}. The document itself has it.`);
        const total = held.text.length;
        if (first > 1 || n <= all.length) notes.push(`Lines ${first} to ${n - 1} of the section's ${all.length} are shown (the section is ${total} characters).${n <= all.length ? ` Ask \`evidence id=${id} from=${n}\` for what follows, or \`full=true\` for the whole section at once.` : ''}`);
      }
      if (held?.newer) notes.push(`A newer version (${held.newer}) of this document is known: this fact is about version ${doc.version}.`);
      return { revision: this.store.revision(), id, statement, basis, how, ...said, file: null, line: null, state: 'unknown', lines, notes,
        document: { ...doc, source_time: held?.source_time ?? '', how: held?.how ?? '', observed_at: held?.observed_at ?? null, newer: held?.newer ?? null } };
    }
    const state = this.store.stateOf(file);
    const lines: { n: number; text: string }[] = [];
    const text = file ? this.store.lines(file) : null;
    if (this.store.kept && file && state !== 'committed') {
      // A fact of a kept revision is shown only against the file its commit has, and only when that is the file it was read from.
      notes.push(text === null ? `The file is not in commit ${this.store.kept.commit.slice(0, 10)} as git has it here (a shallow clone, or the fact names a file the commit does not hold): no source is shown.`
        : `The file in commit ${this.store.kept.commit.slice(0, 10)} is not the file this revision was read from: no source is shown.`);
      return { revision: this.store.revision(), id, statement, basis, how, ...said, file, line: from, state: 'stale', lines: [], notes };
    }
    if (file && state === 'stale') {
      this.store.noteStale(file);
      notes.push(text ? 'This file changed after it was read: the fact may no longer hold, and the lines below are the file as it is now, so the line number may be off.' : 'This file is gone since it was read.');
    }
    let hidden = 0;
    const changed: string[] = [];
    if (text && from !== null) for (let n = Math.max(1, from - around); n <= Math.min(text.length, (to ?? from) + around); n++) {
      // What looks like a secret or personal data is left out of the lines shown, as it is left out of the store.
      const t = redact.shownOf(text, n, file);
      if (t !== text[n - 1]) { hidden++; changed.push(t); }
      lines.push({ n, text: part.full || t.length <= CodeLineChars ? t : `${t.slice(0, CodeLineChars)} … [line cut: ${CodeLineChars} of ${t.length} characters shown; full=true gives it whole]` });
    }
    if (hidden > 0) notes.push(redact.hiddenNote(hidden, changed, 'file'));
    if (!file) notes.push('The store holds no file and line for this.');
    return { revision: this.store.revision(), id, statement, basis, how, ...said, file, line: from, state, lines, notes };
  }

  // ---- context for a task

  context(a: { task?: string; symbols?: string[]; files?: string[]; diff?: string; depth?: number; history?: boolean }): Reply {
    const items: Item[] = [], notes: string[] = [];
    const seeds = new Map<string, number>();
    const candidates: { asked: string; of: Item[] }[] = [];
    const missing: string[] = [];
    const seed = (id: string, w: number) => { if ((seeds.get(id) ?? 0) < w) seeds.set(id, w); };
    /** Files named whole (no line): their history is the file's. */
    const whole: string[] = [];

    for (const s of a.symbols ?? []) {
      const r = this.find(s);
      if (r.match.length > 0) for (const e of r.match) seed(e.id, 1);
      else if (r.candidates.length > 0) { candidates.push({ asked: s, of: r.candidates.map((e, i) => this.thing(e, 'candidates', 1 - i / 1000)) }); if (r.note) notes.push(r.note); }
      else missing.push(s);
    }
    for (const f of a.files ?? []) {
      const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(f);
      const file = m ? m[1] : f;
      const here = this.store.inFile(file);
      if (here.length === 0) { missing.push(f); continue; }
      const picked = m ? innermost(here, [[Number(m[2]), Number(m[3] ?? m[2])]]) : here.filter(e => Callable.has(e.kind) || e.kind === 'class').slice(0, 40);
      if (!m) whole.push(file);
      for (const e of picked) seed(e.id, m ? 1 : 0.7);
    }
    if (a.diff !== undefined) this.diffSeeds(a.diff, seed, notes);
    if (a.task && a.task.trim().length > 0) {
      const hits = search.ask(this.store.db, a.task, null).slice(0, 8);
      const top = hits[0]?.score ?? 1;
      for (const h of hits) seed(h.id, 0.25 + 0.3 * (h.score / top));
      if (hits.length > 0) notes.push('Seeds taken from the task\'s words are matches of names, not of meaning: check them.');
    }

    this.codeOfDocuments(seeds, items);
    const depth = a.depth ?? 5;
    let notFollowed = 0;
    for (const [id, w] of [...seeds].sort((x, y) => y[1] - x[1] || cmp(x[0], y[0]))) {
      const e = this.ent(id);
      if (!e) continue;
      items.push(this.thing(e, 'seeds', 4 * w));
      // A document is not code: it has no callers, effects or tests. The code it is tied to is a seed of its own.
      if (this.sourceOf(e.attrs)) continue;
      if (this.byCommitOnly.has(id)) { notFollowed++; continue; }
      if (this.isTrigger(e)) {
        const handlers = this.store.to(id, Triggers);
        for (const h of handlers) items.push(this.fact(h, 'entry points', 3 * w));
        if (this.derivedTests) this.testsFor(new Set([id, ...handlers.map(h => h.src)]), new Map(), 0, 1.4 * w, items, notes);
        this.effectsOf([...new Set(handlers.flatMap(h => this.members(this.ent(h.src)!)))], depth, 'effects', 2 * w, items, notes);
        for (const l of this.links().in.get(e.name) ?? []) items.push(this.elsewhere(this.thing(e, '', 0), l, 2.5 * w, 'in'));
        continue;
      }
      if (e.kind === 'db_table' || e.kind === 'config_key') {
        for (const x of this.store.to(id, Data)) items.push(this.fact(x, 'direct users', 2 * w, { depth: 1 }));
        continue;
      }
      const own = this.members(e);
      this.effectsOf(own, depth, 'effects', 2 * w, items, notes);
      for (const m of own) for (const x of this.store.to(m, Uses)) {
        const inTest = this.isTest(this.ent(x.src), x);
        if (inTest && this.derivedTests && this.store.from(x.src, ['tests']).some(t => t.dst === x.dst)) continue;
        items.push(this.fact(x, inTest ? 'tests' : 'direct users', 1.6 * w, { depth: 1, ...(inTest && this.derivedTests ? { relationship: 'direct' as const } : {}) }));
        this.atCall(x, 1.5 * w, items);
      }
      const above = this.waysIn(own, depth + 3, 2.2 * w, items, notes);
      if (this.derivedTests && e.kind !== 'project') this.testsFor(new Set([id, ...own]), above, 0, 1.4 * w, items, notes);
    }
    this.importsBeside([...seeds].sort((x, y) => y[1] - x[1]).map(([id]) => this.ent(id)).filter((e): e is Ent => e !== null), items, 0.9);
    // History is part of the reply when it was asked for, or when the task's own words are about change over time; never otherwise.
    const byWords = a.history === undefined && typeof a.task === 'string' && AsksAboutTime.test(a.task);
    if (a.history === true || byWords) {
      const named = [...seeds].filter(([, w]) => w >= 0.5).map(([id]) => this.ent(id)).filter((e): e is Ent => e !== null && e.file !== null && !this.sourceOf(e.attrs));
      this.lately(named.length > 0 ? named : [...seeds.keys()].slice(0, 3).map(id => this.ent(id)).filter((e): e is Ent => e !== null), items, notes, whole);
      if (byWords) notes.push('The last changes are given because the task\'s words are about change over time: history=false leaves them out.');
    }
    if (notFollowed > 0) notes.push(`${notFollowed} of the seeds are code tied to an issue only by a commit that names it: they are given, and their users, effects and tests are not. Ask \`impact\` or \`context\` with a seed's handle for those.`);
    if (seeds.size === 0 && candidates.length === 0) notes.push('No seed was found: give symbols, files, a diff, or other words for the task.');
    if (seeds.size > 0) notes.push(NotAll);
    for (const d of this.documentsAbout(items)) items.push(d);
    return this.reply('context', items, [...new Set(notes)], { candidates: candidates.length > 0 ? candidates : undefined, not_found: missing.length > 0 ? missing : undefined });
  }

  /** The code a change touches. The store's line numbers are those of the code as it was read, so each file is mapped on the side that is the same as what was read. */
  private diffSeeds(base: string, seed: (id: string, w: number) => void, notes: string[]): void {
    if (this.store.kept) { notes.push('"diff" is about the working folder, and this reply is about a kept revision of a commit: use `compare` for what changed between two revisions.'); return; }
    const read = this.store.meta.snapshot ?? '';
    const ref = base === '' || base === 'working' ? read : base;
    if (!/^[\w./~^@{}-]+$/.test(ref)) { notes.push(`"${base}" is not a commit, branch or "working".`); return; }
    const text = this.store.git('diff', '-U0', '--no-renames', '--relative', '--no-color', ref);
    if (text === null) { notes.push(`git could not compare the working tree with ${ref}.`); return; }
    const sameAsRead = (this.store.git('rev-parse', ref)?.trim() ?? ref) === read;
    let file: string | null = null, unmapped = 0, mapped = 0;
    const ranges = new Map<string, [number, number][]>();
    for (const l of text.split('\n')) {
      const f = /^\+\+\+ (?:b\/)?(.+)$/.exec(l) ?? /^--- (?:a\/)?(.+)$/.exec(l);
      if (f) { if (f[1] !== '/dev/null') file = f[1]; continue; }
      const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
      if (!h || file === null) continue;
      const stale = this.store.stateOf(file) === 'stale';
      if (stale && !sameAsRead) { unmapped++; continue; }
      const [start, count] = stale ? [Number(h[1]), Number(h[2] ?? 1)] : [Number(h[3]), Number(h[4] ?? 1)];
      (ranges.get(file) ?? ranges.set(file, []).get(file)!).push([start, start + Math.max(count, 1) - 1]);
    }
    for (const [f, rs] of ranges) for (const e of innermost(this.store.inFile(f), rs)) { seed(e.id, 1); mapped++; }
    if (unmapped > 0) notes.push(`${unmapped} changed places are in files that differ both from ${ref} and from what the store read: they could not be placed. Run \`contexus index\` and ask again.`);
    if (mapped === 0 && unmapped === 0) notes.push(`No code the store knows is changed against ${ref}.`);
  }

  // ---- other repositories

  private links(): Links {
    if (this.linkData) return this.linkData;
    const data: Links = { in: new Map(), out: new Map(), services: [], ownMoved: false, moved: [] };
    const path = join(this.store.root, '.ctx', 'links.json');
    // A kept revision has the links that were made from its own ways in and out, when any were kept with it; never today's.
    let kept = this.store.kept ? (this.store.db.prepare('SELECT json FROM link_sets WHERE rev = ?').get(this.store.kept.row.id) as { json: string } | undefined)?.json ?? null : null;
    // Links are kept with a revision at the commit the folder was at. An older commit with the same code is the same
    // revision, but the other repositories were not then what they were when those links were made: not borrowed.
    if (this.store.kept && kept !== null) { try { const at = (JSON.parse(kept) as { kept_at_commit?: string }).kept_at_commit; if (at && at !== this.store.kept.commit) kept = null; } catch { /* shown as unreadable below */ } }
    data.recorded = this.store.kept ? kept !== null : null;
    // None kept with it: worked out from each side as it was at that time, never from what is linked now.
    if (this.store.kept && kept === null) { const then = this.linksThen(path); if (then) { kept = then.json; data.then = then.said; data.thenMissing = then.missing; data.thenBasis = then.basis; } }
    if (this.store.kept ? kept !== null : existsSync(path)) {
      try {
        const doc = JSON.parse(kept ?? readFileSync(path, 'utf8')) as { made_from?: string | null; services?: { name: string; at: string | null; source?: string; boundary?: string; folder?: boolean }[]; links?: Record<string, unknown>[] };
        const at = new Map((doc.services ?? []).map(s => [s.name, s.at]));
        const doors = (folder: string) => { try { return createHash('sha256').update(readFileSync(join(folder, '.ctx', 'boundary.json'), 'utf8'), 'utf8').digest('hex'); } catch { return null; } };
        // This repository's doors, and each neighbour's that is a folder here, against what the link was made from.
        data.ownMoved = !this.store.kept && typeof doc.made_from === 'string' && doors(this.store.root) !== doc.made_from;
        const moved = new Map<string, boolean | null>();
        for (const s of doc.services ?? []) {
          // For a kept revision the other side is as its context was then: what it is now says nothing about then.
          const now = !this.store.kept && s.folder && s.boundary && s.source ? doors(resolve(this.store.root, s.source)) : null;
          // A neighbour whose folder is not here (the store was moved, or it never was a folder): not known, which is not "changed".
          moved.set(s.name, s.folder && s.boundary && now !== null ? now !== s.boundary : null);
          if (moved.get(s.name) === true) data.moved.push(clean(s.name));
        }
        data.services = (doc.services ?? []).map(s => s.name);
        for (const l of doc.links ?? []) {
          const here = l.here as { key: string; file: string | null; line: number | null }, there = l.there as { service: string; member: string; file: string | null; line: number | null; inferred?: unknown; registered?: unknown; registered_more?: unknown; registrations_recorded?: unknown; does?: unknown; does_more?: unknown; reads_recorded?: unknown; carries?: unknown; carries_more?: unknown; handed_on?: unknown };
          const said = Array.isArray((l as { fields?: unknown }).fields) ? ((l as { fields: unknown[] }).fields).filter((x): x is string => typeof x === 'string').slice(0, 8).map(x => clean(x).slice(0, 400)) : [];
          const other = { dir: l.dir === 'in' ? 'in' as const : 'out' as const, ...(said.length > 0 ? { fields: said } : {}), service: clean(there.service), context_at: at.get(there.service) ?? null, revision_basis: data.thenBasis ? data.thenBasis.get(clean(there.service)) ?? 'candidate_by_time' as const : 'recorded' as const, member: clean(there.member), file: there.file ? clean(there.file) : null, line: there.line, exact: l.exact === true, moved: moved.get(there.service) ?? null,
            ...(Array.isArray(there.does) && there.does.length > 0 ? { does: (there.does as Record<string, unknown>[]).slice(0, 24).filter(a => a && typeof a.what === 'string' && typeof a.name === 'string')
              .map(a => ({ what: clean(a.what), name: clean(a.name), op: typeof a.op === 'string' ? clean(a.op) : undefined, file: typeof a.file === 'string' ? clean(a.file) : undefined, line: typeof a.line === 'number' ? a.line : undefined, inferred: a.inferred === true || undefined })),
              does_more: typeof there.does_more === 'number' ? there.does_more : undefined } : {}),
            reads_recorded: there.reads_recorded === true,
            ...(there.inferred === true ? { inferred: true } : {}),
            // Absent in a link made by an earlier build: nothing is then known about registrations, and that is what is said.
            registrations_recorded: there.registrations_recorded === true,
            ...(Array.isArray(there.registered) ? { registered: (there.registered as Record<string, unknown>[]).slice(0, 4).filter(g => g && typeof g.file === 'string' && typeof g.line === 'number')
              .map(g => ({ in: clean(g.in), file: clean(g.file), line: g.line as number, how: typeof g.how === 'string' ? clean(g.how).slice(0, 60) : undefined, when: typeof g.when === 'string' ? clean(g.when).slice(0, 160) : undefined, inferred: g.inferred === true || undefined })),
              registered_more: typeof there.registered_more === 'number' ? there.registered_more : undefined } : {}),
            ...(Array.isArray(there.carries) ? { carries: (there.carries as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 40).map(clean), carries_more: typeof there.carries_more === 'number' ? there.carries_more : undefined } : {}),
            ...(Array.isArray(there.handed_on) ? { handed_on: (there.handed_on as Record<string, unknown>[]).slice(0, 8).filter(h => h && typeof h.to === 'string')
              .map(h => ({ to: clean(h.to as string), file: typeof h.file === 'string' ? clean(h.file) : undefined, line: typeof h.line === 'number' ? h.line : undefined })) } : {}) };
          if (l.dir === 'in') (data.in.get(here.key) ?? data.in.set(here.key, []).get(here.key)!).push(other);
          else { const k = `${here.file}:${here.line}`; (data.out.get(k) ?? data.out.set(k, []).get(k)!).push(other); }
        }
      } catch { /* not readable: as if not linked */ }
    }
    return this.linkData = data;
  }
  linked(): string[] { return this.links().services; }

  /**
   * For a revision of the past: which neighbours are listed today, and for each one that is a folder in git here, its
   * last commit before this revision's commit and its ways in and out as its own context had them at that commit (the
   * revision it kept of it, else the boundary file committed there). A neighbour without either is named as not placed.
   */
  private linksThen(listPath: string): { json: string; said: string[]; missing: string[]; basis: Map<string, 'pinned' | 'candidate_by_time'> } | null {
    const k = this.store.kept;
    if (!k || !existsSync(listPath)) return null;
    try {
      const doc = JSON.parse(readFileSync(listPath, 'utf8')) as { services?: { name: string; source?: string; folder?: boolean }[] };
      const time = this.store.git('show', '-s', '--format=%ct', k.commit)?.trim() ?? '';
      if (!/^\d+$/.test(time) || (doc.services ?? []).length === 0) return null;
      const own = doorsFrom(load.factsIn(this.store.db).facts, this.store.meta);
      const said: string[] = [], missing: string[] = [];
      const basis = new Map<string, 'pinned' | 'candidate_by_time'>();
      const others: { name: string; source: string; at: string; doors: boundary.Door[] }[] = [];
      for (const s of doc.services ?? []) {
        const name = clean(s.name);
        if (!s.folder || !s.source) { missing.push(`${name} (it is not a folder on this machine: its past is not read over the network by a question)`); continue; }
        const folder = resolve(this.store.root, s.source);
        const git = (...a: string[]): string | null => { try { return execFileSync('git', gitSafe.args(folder, a), { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).toString('utf8'); } catch { return null; } };
        // Established: this commit pins the neighbour as a submodule. Otherwise only a candidate: its last commit before this one by commit time.
        const rel = relative(this.store.root, folder).replace(/\\/g, '/');
        const pin = rel !== '' && !rel.startsWith('..') ? /^160000 commit ([0-9a-f]{40})\t/.exec(this.store.git('ls-tree', k.commit, '--', rel) ?? '')?.[1] ?? null : null;
        const commit = pin ?? git('rev-list', '-1', `--before=${time}`, 'HEAD')?.trim() ?? '';
        basis.set(name, pin ? 'pinned' : 'candidate_by_time');
        if (!/^[0-9a-f]{40}$/.test(commit)) { missing.push(`${name} (it has no commit that old, or is not in git)`); continue; }
        // Its own kept revision of that commit, when it has one with its ways in; else the context it had committed there.
        let text: string | null = null, how = 'the revision its own store keeps of that commit';
        const theirs = versions.openForReading(folder);
        if (theirs) {
          try {
            for (const r of versions.ofCommit(theirs, commit)) {
              text = (theirs.prepare('SELECT d.json AS json FROM boundaries b JOIN boundary_docs d ON d.hash = b.hash WHERE b.rev = ?').get(r.id) as { json: string } | undefined)?.json ?? null;
              if (text !== null) break;
            }
          } catch { /* an older versions file */ } finally { theirs.close(); }
        }
        if (text === null) { text = git('show', `${commit}:./.ctx/${boundary.Name}`); how = 'its context as committed there'; }
        if (text === null) { missing.push(`${name} (at its commit ${commit.slice(0, 10)} no context was committed, and it keeps no revision of that commit)`); continue; }
        try { others.push({ name, source: s.source, at: `commit ${commit.slice(0, 12)}, ${pin ? 'the commit this revision pins as a submodule' : 'a candidate by commit time, not a recorded dependency'}, ${how}`, doors: boundary.parse(text) }); said.push(`${name} at ${commit.slice(0, 10)}, ${pin ? 'pinned as a submodule by this commit' : 'a candidate by commit time'}, ${how}`); }
        catch { missing.push(`${name} (its context at commit ${commit.slice(0, 10)} is not readable)`); }
      }
      return { json: linker.linksBetween(basename(this.store.root), own, others), said, missing, basis };
    } catch { return null; }
  }
}

interface Links {
  /** For a kept revision: whether links were kept with it. Null for the working folder's store. */
  recorded?: boolean | null;
  /** For a kept revision with no links kept: each neighbour and the commit of it that was used. And the neighbours that could not be placed, with why. */
  then?: string[]; thenMissing?: string[]; thenBasis?: Map<string, 'pinned' | 'candidate_by_time'>;
  in: Map<string, NonNullable<Item['other_repository']>[]>;
  out: Map<string, NonNullable<Item['other_repository']>[]>;
  services: string[];
  /** This repository's doors changed since `contexus link` was run. */
  ownMoved: boolean;
  /** Neighbours whose doors changed since. */
  moved: string[];
}

/** Text from another repository's context is data: kept to one line of plain characters. */
const clean = (s: unknown) => String(s ?? '').replace(/[^\x20-\x7e\u00a0-\uffff]/g, ' ').slice(0, 200);
const cmp = (a: string | null, b: string | null) => (a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0;

/** Class.member of a dotted name; routes, tables and paths are left whole. */
/** Said elsewhere on the line (or ids and line ranges, which are for the tools): not repeated in the detail. */
const SaidElsewhere = new Set(['relationship', 'certainty', 'unreachable', 'op', 'text', 'type_arguments', 'when', 'error', 'message', 'how', 'via', 'rule', 'possible', 'cond', 'background', 'test',
  'to_ids', 'type_argument_ids', 'try_lines', 'body_lines', 'body_type', 'to', 'handed_on_in', 'constructors', 'handler', 'subscriber',
  // What a member is called on, for the walk (walk.ts): it shows in which code the walk says runs. `self` stays in words, as it always was.
  'receivers', 'other_receivers', 'unkeyed_too']);
const Worded: Record<string, (v: string) => string> = { statuses: v => `status ${v}`, status: v => `status ${v}`, says: v => `"${v}"`, on_delete: v => `on delete ${v}`, api_version: v => `API version ${v}`, lifetime: v => v, registers: v => `registers ${short(v)}`, service_keys: v => `asked of the container with the key ${v}`, key: v => `registered with the key ${v}`, case_by: v => `taken for a test by ${v}`, setup: v => `in ${v}`, degraded: v => `degraded: resolved through ${v}` };
/**
 * Whatever else the reader stored on a fact, each as it was stored: a fact is given whole, so that nothing the
 * store holds about it has to be looked up in the database. Short values only; lists up to eight.
 */
/** A value that is an object or a list of objects, as it was stored: what a route validates, the case a call is in, what a caller gives. */
function worded(k: string, v: unknown): string | null {
  if (v === null || typeof v !== 'object') return null;
  if (k === 'validates' && Array.isArray(v))
    return v.map(x => { const r = x as Record<string, unknown>; return `validates ${String(r.part ?? 'what it takes')} by ${String(r.by ?? r.dto ?? 'rules')}${r.by && r.dto && r.by !== r.dto ? ` ${String(r.dto)}` : ''}${Array.isArray(r.rules) && r.rules.length > 0 ? ` (${r.rules.slice(0, 12).join('; ')}${r.rules.length > 12 ? `; and ${r.rules.length - 12} more` : ''})` : ''}${r.file ? ` ${String(r.file)}${r.line ? `:${String(r.line)}` : ''}` : ''}`; }).join('; ');
  const list = (x: unknown) => (Array.isArray(x) ? x.join(', ') : String(x));
  if (k === 'case' && !Array.isArray(v)) { const r = v as Record<string, unknown>; return `in the case ${String(r.on ?? '')}${r.is !== undefined ? ` is ${list(r.is)}` : ''}${r.not !== undefined ? ` is none of ${list(r.not)}` : ''}`; }
  if (k === 'given' && !Array.isArray(v)) return `gives ${Object.entries(v as Record<string, unknown>).map(([n, x]) => `${n} = ${x === null ? 'a value the reader could not work out' : String(x)}`).join(', ')}`;
  // Where the app takes each middleware on: { name: [file, line] }.
  if (!Array.isArray(v) && Object.values(v as object).every(x => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && typeof x[1] === 'number'))
    return `${k.replace(/_/g, ' ')} ${Object.entries(v as Record<string, [string, number]>).map(([n, [f, l]]) => `${n} ${f}:${l}`).join(', ')}`;
  const text = JSON.stringify(v);
  return `${k.replace(/_/g, ' ')} ${text.length > 240 ? text.slice(0, 237) + '...' : text}`;
}

function also(a: Record<string, unknown>): string[] {
  const out: string[] = [];
  // What the connection carries: the names in one phrase. How they were named and their type are for the comparison
  // of the two sides (and are in `evidence`), not for the line.
  for (const d of ['sends', 'takes', 'answers', 'reads']) {
    const v = a[d];
    if (!Array.isArray(v)) continue;
    const names = v.filter(x => typeof x === 'string') as string[], open = a[`${d}_open`] === true;
    const verb = d === 'answers' ? 'answers with' : d;
    out.push(names.length === 0 ? `${verb} fields the reader could not name` : `${verb} ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}${open ? ', and may be more' : ''}`);
  }
  for (const k of Object.keys(a).sort()) {
    if (SaidElsewhere.has(k) || /^(sends|takes|answers|reads)(_open|_named|_wire|_type)?$/.test(k)) continue;
    const v = a[k];
    const text = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : v === true ? '' : Array.isArray(v) && v.every(x => typeof x === 'string' || typeof x === 'number') ? v.slice(0, 8).join(', ') + (v.length > 8 ? ` and ${v.length - 8} more` : '') : null;
    if (text === null) { const o = worded(k, v); if (o !== null) out.push(o); continue; }
    if (text.length > 120) { out.push(`${k.replace(/_/g, ' ')} ${text.slice(0, 117)}...`); continue; }
    out.push(Worded[k] ? Worded[k](text) : text === '' ? k.replace(/_/g, ' ') : `${k.replace(/_/g, ' ')} ${text}`);
  }
  return out;
}

/** A route key with its path in lower case; the verb stays as it is. */
const lowerPath = (key: string): string => { const at = key.indexOf(' '); return at < 0 ? key.toLowerCase() : key.slice(0, at) + key.slice(at).toLowerCase(); };

/** A name a document gives, set apart from the reply's own words. */
export const inQuotes = (s: string) => `"${s.replace(/"/g, "'")}"`;
/** The item as a text reply writes it: the names a document gives in double quotes. */
export function quoted(i: Item): Item {
  if (!i.document_names) return i;
  return { ...i, src: i.src !== null && i.document_names.includes('src') ? inQuotes(i.src) : i.src, dst: i.dst !== null && i.document_names.includes('dst') ? inQuotes(i.dst) : i.dst };
}

export function short(name: string): string {
  if (/[\s/]/.test(name) || name[0] === '"') return name;
  const open = name.indexOf('(');
  const parts = (open >= 0 ? name.slice(0, open) : name).split('.');
  return parts.slice(-2).join('.');
}

/** The entities whose lines overlap the ranges, leaving out any that only contain another one picked. */
function innermost(here: Ent[], ranges: [number, number][]): Ent[] {
  const hit = here.filter(e => e.line_start !== null && ranges.some(([s, t]) => e.line_start! <= t && (e.line_end ?? e.line_start!) >= s));
  return hit.filter(e => !hit.some(o => o !== e && o.line_start! >= e.line_start! && (o.line_end ?? o.line_start!) <= (e.line_end ?? e.line_start!) &&
    ((o.line_end ?? o.line_start!) - o.line_start! < (e.line_end ?? e.line_start!) - e.line_start!)));
}
