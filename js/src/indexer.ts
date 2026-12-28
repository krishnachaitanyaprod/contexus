import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { longPath } from './files.js';
import { Facts } from './facts.js';
import * as boundary from './boundary.js';
import * as connections from './connections.js';
import * as harvest from './harvest.js';
import * as load from './load.js';
import { Pages } from './pages.js';
import { partsOf } from './parts.js';
import { openReadOnly } from './sqlite.js';

export interface IndexResult {
  facts: Facts;
  pages: number;
  outDir: string;
  connections: connections.ConnectionsResult;
  /** What each reader read, and the code that is here and was not read. */
  harvest: harvest.Result;
}

export interface IndexOptions { build?: boolean; noRestore?: boolean; only?: readonly string[]; typePages?: boolean }

/**
 * One indexing run. The readers write the facts (harvest.ts); the ways in and out, the connections and the pages
 * are then made from the store alone, by the same code whatever language was read. Null when there is no code
 * any reader reads.
 */
export async function run(root: string, version: string, log: (s: string) => void, o: IndexOptions = {}): Promise<IndexResult | null> {
  root = longPath(root);
  const outDir = join(root, '.ctx');
  mkdirSync(outDir, { recursive: true });
  const got = await harvest.run(root, join(outDir, 'store.db'), join(outDir, 'parts'), { version, log, workTree: true, build: o.build, noRestore: o.noRestore, only: o.only, packParts: true });
  if (got === null) return null;
  if (got.engines.length === 0) return { facts: new Facts(), pages: 0, outDir, connections: { inside: 0, outside: 0, targets: [] }, harvest: got };
  const made = derive(outDir, version, o.typePages === true);
  return { ...made, outDir, harvest: got };
}

/** Everything written beside the store, from the store: boundary.json and boundary.md, connections.md, the pages. */
export function derive(outDir: string, version: string, typePages = false): { facts: Facts; pages: number; connections: connections.ConnectionsResult } {
  const { facts, meta, lines } = load.facts(join(outDir, 'store.db'));
  boundary.write(outDir, doors(facts, meta));
  const conn = connections.write(outDir, facts);
  const pages = new Pages(facts, outDir, version, lines, meta, typePages).write() + 2;
  return { facts, pages, connections: conn };
}

/** The ways in and out of a store's facts. What the code behind a way in reads of what comes in is said only where the reader that read that code records it. */
export function doors(facts: Facts, meta: load.Meta): boundary.Door[] {
  const parts = partsOf(meta);
  const reads = new Set(Object.entries(parts).filter(([, p]) => p.records.includes('member_reads')).map(([e]) => e));
  const whole = Object.keys(parts).length === 1 ? Object.keys(parts)[0] : null;
  const registrations = new Set(Object.entries(parts).filter(([, p]) => p.records.includes('subscriptions')).map(([e]) => e));
  return boundary.doorsOf(facts, e => (e.engine ?? whole ?? '').split(',').some(x => reads.has(x)), e => (e.engine ?? whole ?? '').split(',').some(x => registrations.has(x)));
}

/** The engines that wrote .ctx/store.db here, or null when there is none. */
export function engines(root: string): string[] | null {
  const path = join(resolve(root), '.ctx', 'store.db');
  if (!existsSync(path)) return null;
  try {
    const db = openReadOnly(path);
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'engine'").get() as { value?: unknown } | undefined;
      return typeof row?.value === 'string' ? row.value.split('+') : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * The facts of a folder as one store file and nothing else: no pages, nothing written into the folder. What the
 * history of a repository is read with: the folder is a commit's files, and `commit` is that commit. `partsDir` is
 * where each reader's own file goes while they are put together.
 */
export function snapshot(root: string, out: string, partsDir: string, version: string, commit: string, log: (s: string) => void): Promise<harvest.Result | null> {
  return harvest.run(resolve(root), out, partsDir, { version, log, workTree: false, commit });
}

/**
 * For link: the ways in and out of a folder with no .ctx of its own, read by every reader that has code there
 * into a temporary store; nothing is written into the folder. Null when no reader found code.
 */
export async function boundaryOf(root: string, log: (s: string) => void, version = ''): Promise<boundary.Door[] | null> {
  const dir = mkdtempSync(join(tmpdir(), 'contexus-link-'));
  try {
    const got = await harvest.run(resolve(root), join(dir, 'store.db'), join(dir, 'parts'), { version, log, workTree: false, commit: '' });
    if (got === null || got.engines.length === 0) return null;
    const { facts, meta } = load.facts(join(dir, 'store.db'));
    return doors(facts, meta);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
