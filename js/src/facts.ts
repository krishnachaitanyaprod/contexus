import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export type Attrs = Record<string, unknown>;

export interface Entity {
  id: string;
  kind: string;
  name: string;
  file: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  /** parsed: the compiler resolved it. inferred: worked out, not written in the code as such. */
  provenance: string;
  attrs: Attrs;
  /** In a store put together from parts: the reader, or readers, this row came from. */
  engine?: string;
}

export interface Edge {
  id: string;
  src: string;
  rel: string;
  dst: string;
  disc: string;
  provenance: string;
  origin: string | null;
  file: string | null;
  line: number | null;
  attrs: Attrs;
  engine?: string;
}

export interface Gap {
  id: string;
  entity: string | null;
  reason: string;
  file: string | null;
  line: number | null;
  attrs: Attrs;
  engine?: string;
}

/** Same hash as the other engines: SHA1 of the parts joined by NUL, first 16 hex digits. */
export function sha(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\0'), 'utf8').digest('hex').slice(0, 16);
}

export function fileHash(path: string): string {
  return createHash('sha1').update(readFileSync(path)).digest('hex');
}

/** Relations that hold at most once per (src, dst): their identity ignores the line. */
const Single = new Set([
  'inherits', 'implements', 'overrides', 'declares', 'has_member', 'references_project',
  'references_package', 'uses_type', 'contains_project', 'imports',
]);

/** Ids are hashes of a fact's identity, so two runs over the same code produce the same store. */
export class Facts {
  readonly entities = new Map<string, Entity>();
  readonly edges = new Map<string, Edge>();
  readonly gaps = new Map<string, Gap>();
  readonly generated = new Set<string>();
  /** Test files: what they call is not a way in or out of the application. */
  readonly tests = new Set<string>();
  /** Indexed files: repo-relative path to content hash. */
  readonly files = new Map<string, string>();

  entity(id: string, kind: string, name: string, file: string | null = null, lineStart: number | null = null,
         lineEnd: number | null = null, provenance = 'parsed'): Entity {
    const e = this.entities.get(id);
    if (e) {
      e.file ??= file;
      e.lineStart ??= lineStart;
      e.lineEnd ??= lineEnd ?? lineStart;
      return e;
    }
    const created: Entity = { id, kind, name, file, lineStart, lineEnd: lineEnd ?? lineStart, provenance, attrs: {} };
    this.entities.set(id, created);
    return created;
  }

  edge(src: string, rel: string, dst: string, file: string | null = null, line: number | null = null,
       provenance = 'parsed', origin: string | null = 'source'): Edge {
    const disc = Single.has(rel) ? '' : `${file ?? ''}:${line ?? ''}`;
    const id = sha(src, rel, dst, disc, provenance);
    const e = this.edges.get(id);
    if (e) return e;
    const created: Edge = { id, src, rel, dst, disc, provenance, origin, file, line, attrs: {} };
    this.edges.set(id, created);
    return created;
  }

  gap(reason: string, entity: string | null, file: string | null, line: number | null, detail?: string): Gap {
    const id = sha(file ?? '', line?.toString() ?? '', reason, entity ?? '', detail ?? '');
    const g = this.gaps.get(id);
    if (g) return g;
    const created: Gap = { id, entity, reason, file, line, attrs: {} };
    if (detail !== undefined) created.attrs.detail = detail;
    this.gaps.set(id, created);
    return created;
  }
}

/**
 * The ids edges are stored under. A relation that can hold in several places (a method calls another on three lines)
 * is told apart by its order among the same source, relation and target, never by its line: a line added above
 * moves every line below it, and the facts are still the same facts. Returns in-memory id -> [stored id, disc].
 */
export function storedEdgeIds(facts: Facts): Map<string, [string, string]> {
  const groups = new Map<string, Edge[]>();
  const out = new Map<string, [string, string]>();
  for (const e of facts.edges.values()) {
    if (e.disc === '') { out.set(e.id, [e.id, '']); continue; }
    const k = [e.src, e.rel, e.dst, e.provenance].join('\0');
    const g = groups.get(k);
    if (g) g.push(e); else groups.set(k, [e]);
  }
  for (const g of groups.values()) {
    g.sort((a, b) => ordinal(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || ordinal(a.id, b.id));
    g.forEach((e, n) => out.set(e.id, [sha(e.src, e.rel, e.dst, String(n), e.provenance), String(n)]));
  }
  return out;
}

export function ordinal(a: string | null | undefined, b: string | null | undefined): number {
  const x = a ?? '', y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

export function attrsJson(attrs: Attrs): string {
  const out: Attrs = {};
  for (const k of Object.keys(attrs).sort(ordinal)) {
    const v = attrs[k];
    if (v !== null && v !== undefined) out[k] = v;
  }
  return JSON.stringify(out);
}

export function plural(n: number, word: string, many = word + 's'): string {
  return n === 1 ? `1 ${word}` : `${n} ${many}`;
}
