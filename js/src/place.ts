// Where the context is kept: .ctx at the top of the repository, a folder of this tool's own making. A repository can
// carry a link in its place (git keeps links), and a tool that followed it would read another repository's store or
// write its pages over files outside this one. Nothing is read or written through a link at .ctx or inside it.
import { lstatSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

/** .ctx, or something inside it, is a link. */
export class PlaceError extends Error {}

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/**
 * Throws when .ctx under `root` is a link or, for a read, when its store is one. Before writing, when anything inside
 * it is: the tool makes no link there, so one that is there came with the repository.
 */
export function check(root: string, mode: 'read' | 'write'): void {
  const ctx = join(root, '.ctx');
  if (isLink(ctx)) throw new PlaceError(`${ctx} is a link to another place, not a folder of this repository: nothing is read or written through it. Remove the link and run \`contexus index\`.`);
  if (mode === 'read') {
    for (const f of ['store.db', 'store.db-wal', 'store.db-shm', 'services.txt', 'sources.json'])
      if (isLink(join(ctx, f))) throw new PlaceError(`${join(ctx, f)} is a link to another place: it is not read. Remove the link and run \`contexus index\`.`);
    return;
  }
  let inside: { name: string; parentPath?: string; path?: string; isSymbolicLink(): boolean }[];
  try { inside = readdirSync(ctx, { recursive: true, withFileTypes: true }) as never; } catch { return; }
  const link = inside.find(d => d.isSymbolicLink());
  if (link) throw new PlaceError(`${join(link.parentPath ?? link.path ?? ctx, link.name)} is a link to another place: nothing is written through it. Remove the link and run the command again.`);
}

/** The same for one file about to be opened as a store: no part of its path from .ctx down is a link. */
export function checkFile(path: string): void {
  const parts = path.split(sep);
  const at = parts.lastIndexOf('.ctx');
  if (at < 0) return;
  for (let i = at; i < parts.length; i++) {
    const p = parts.slice(0, i + 1).join(sep);
    if (isLink(p)) throw new PlaceError(`${p} is a link to another place: nothing is read or written through it. Remove the link and run \`contexus index\`.`);
  }
}
