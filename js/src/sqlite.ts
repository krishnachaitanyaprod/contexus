// node:sqlite needs no native add-on. Its "experimental" warning is about the API, not the files written, so it is hidden.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const message = typeof warning === 'string' ? warning : warning?.message;
  if (typeof message === 'string' && message.includes('SQLite is an experimental feature')) return;
  return (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

import * as place from './place.js';

const sqlite = await import('node:sqlite');
export const DatabaseSync = sqlite.DatabaseSync;
export type Database = InstanceType<typeof sqlite.DatabaseSync>;

export function openReadOnly(path: string): Database {
  place.checkFile(path);
  return new DatabaseSync(path, { readOnly: true });
}

/**
 * A store being written, with its links checked once at the end rather than row by row: `checkLinks` then names each
 * link to something the store does not hold, where a row-by-row check would only say that one failed.
 */
export function openForWriting(path: string): Database {
  place.checkFile(path);
  return new DatabaseSync(path, { enableForeignKeyConstraints: false });
}

/** Stops the write, naming up to five links to something not in the store (the check SQLite would make row by row). */
export function checkLinks(db: Database, where: string): void {
  const bad = db.prepare('PRAGMA foreign_key_check').all() as { table: string; rowid: number; parent: string }[];
  if (bad.length === 0) return;
  const named = bad.slice(0, 5).map(b => {
    if (b.table !== 'edges') return `${b.table} row ${b.rowid} -> ${b.parent}`;
    const e = db.prepare('SELECT src, rel, dst, evidence_file AS file, evidence_line AS line FROM edges WHERE rowid = ?').get(b.rowid) as Record<string, unknown> | undefined;
    return e ? `${e.src} ${e.rel} ${e.dst} (${e.file ?? 'no file'}:${e.line ?? ''}): ${String(e.src)} is not in the store` : `edges row ${b.rowid}`;
  });
  throw new Error(`FOREIGN KEY constraint failed in ${where}: ${bad.length} link(s) to something not in the store; ${named.join('; ')}`);
}
