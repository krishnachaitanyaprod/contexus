import { Facts, Attrs } from './facts.js';
import { Database, openReadOnly } from './sqlite.js';

/** What a store says about itself and the reader that wrote it. */
export type Meta = Record<string, string>;

/**
 * The facts of a store, as the code after the readers works with them. Everything after harvesting starts here:
 * it knows the store and nothing of the reader that wrote it. An edge keeps the id it is stored under.
 */
export function facts(path: string): { facts: Facts; meta: Meta; lines: Map<string, string> } {
  const db = openReadOnly(path);
  try { return factsIn(db); } finally { db.close(); }
}

/** The same from tables that are open already: a store, or the views of a kept revision. */
export function factsIn(db: Database): { facts: Facts; meta: Meta; lines: Map<string, string> } {
  {
    const f = new Facts();
    const meta: Meta = {};
    for (const r of db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string | null }[]) meta[r.key] = r.value ?? '';
    const attrs = (s: unknown): Attrs => {
      if (typeof s !== 'string' || s.length === 0) return {};
      try { const v = JSON.parse(s) as unknown; return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Attrs) : {}; } catch { return {}; }
    };
    // Schema 5 says which reader each row came from; before it, one reader wrote the whole store.
    const col = meta.schema_version === '5' ? ', engine' : '';
    const eng = (r: Record<string, unknown>) => (typeof r.engine === 'string' ? r.engine : undefined);
    for (const r of db.prepare('SELECT path, hash FROM files').all() as { path: string; hash: string }[]) f.files.set(r.path, r.hash);
    for (const r of db.prepare(`SELECT id, kind, name, file, line_start, line_end, provenance, attrs${col} FROM entities`).all() as Record<string, unknown>[])
      f.entities.set(r.id as string, { id: r.id as string, kind: r.kind as string, name: r.name as string, file: (r.file as string | null) ?? null,
        lineStart: (r.line_start as number | null) ?? null, lineEnd: (r.line_end as number | null) ?? null, provenance: r.provenance as string, attrs: attrs(r.attrs), engine: eng(r) });
    for (const r of db.prepare(`SELECT id, src, rel, dst, disc, attrs, provenance, origin, evidence_file, evidence_line${col} FROM edges`).all() as Record<string, unknown>[])
      f.edges.set(r.id as string, { id: r.id as string, src: r.src as string, rel: r.rel as string, dst: r.dst as string, disc: (r.disc as string | null) ?? '',
        provenance: r.provenance as string, origin: (r.origin as string | null) ?? null, file: (r.evidence_file as string | null) ?? null,
        line: (r.evidence_line as number | null) ?? null, attrs: attrs(r.attrs), engine: eng(r) });
    for (const r of db.prepare(`SELECT id, entity, reason, file, line, attrs${col} FROM gaps`).all() as Record<string, unknown>[])
      f.gaps.set(r.id as string, { id: r.id as string, entity: (r.entity as string | null) ?? null, reason: (r.reason as string | null) ?? '',
        file: (r.file as string | null) ?? null, line: (r.line as number | null) ?? null, attrs: attrs(r.attrs), engine: eng(r) });
    // What each thing is, in a line: written by the reader with the words it is found by.
    const lines = new Map<string, string>();
    for (const r of db.prepare("SELECT id, line FROM search WHERE line <> ''").all() as { id: string; line: string }[]) lines.set(r.id, r.line);
    return { facts: f, meta, lines };
  }
}
