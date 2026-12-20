import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Facts } from './facts.js';
import * as boundary from './boundary.js';
import * as connections from './connections.js';
import { environment } from './environment.js';
import * as fresh from './fresh.js';
import { Pages } from './pages.js';
import { Reader, mark } from './reader.js';
import * as redact from './redact.js';
import { openReadOnly } from './sqlite.js';
import * as store from './store.js';
import * as workspace from './workspace.js';
import * as gitSafe from './git.js';

export interface IndexResult {
  facts: Facts;
  pages: number;
  projects: number;
  files: number;
  skipped: number;
  outDir: string;
  masked: number;
  connections: connections.ConnectionsResult;
  workspaces: workspace.WorkspaceInfo[];
}

export function read(root: string, log: (s: string) => void): { facts: Facts; ws: workspace.Workspace; reader: Reader } | null {
  root = resolve(root);
  const ws = workspace.read(root);
  if (ws.sources.length === 0) return null;
  const facts = new Facts();
  const reader = new Reader(root, ws, facts, log);
  reader.read();
  mark('rest of read');
  return { facts, ws, reader };
}

/** When .ctx/ here was written by the .NET version: the JavaScript package folders to index on their own instead, else null. */
export function heldByDotnet(root: string): string[] | null {
  root = resolve(root);
  if (writtenBy(root) !== 'dotnet') return null;
  const ws = workspace.read(root);
  if (ws.sources.length === 0) return null;
  const dirs = ws.projects.filter(p => p.file !== null && p.dir !== '').map(p => p.dir).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  return dirs.filter((d, i) => !dirs.slice(0, i).some(o => d.startsWith(o + '/'))).slice(0, 3);
}

export function writtenBy(root: string): string | null {
  const path = join(resolve(root), '.ctx', 'store.db');
  if (!existsSync(path)) return null;
  try {
    const db = openReadOnly(path);
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'engine'").get() as { value?: unknown } | undefined;
      return typeof row?.value === 'string' ? row.value : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export function run(root: string, version: string, log: (s: string) => void): IndexResult | null {
  root = resolve(root);
  const started = Date.now();
  const got = read(root, log);
  if (!got) return null;
  const { facts, ws, reader } = got;
  const masked = redact.apply(facts, root);
  const outDir = join(root, '.ctx');
  mkdirSync(outDir, { recursive: true });
  const commit = git(root, 'rev-parse', 'HEAD') ?? '';
  store.write(join(outDir, 'store.db'), facts, {
    schema_version: store.SchemaVersion, engine: 'js', pipeline_version: version, snapshot: commit,
    branch: git(root, 'rev-parse', '--abbrev-ref', 'HEAD') ?? '',
    // For the check before each answer: how long a read takes, and the files that shape the facts besides the code.
    read_seconds: ((Date.now() - started) / 1000).toFixed(1), watched: JSON.stringify(fresh.watched(root, ws, facts.files)),
    uncommitted: JSON.stringify(fresh.uncommitted(root, commit)),
    environment: JSON.stringify(environment(root, ws.projects.map(p => p.file).filter((f): f is string => f !== null))),
  }, commit);
  mark('store');
  boundary.write(outDir, boundary.doorsOf(facts));
  const conn = connections.write(outDir, facts);
  const pages = new Pages(facts, outDir, version).write() + 2;
  return { facts, pages, projects: ws.projects.length, files: reader.stats.files, skipped: reader.stats.skipped, outDir, masked, connections: conn, workspaces: ws.workspaces };
}

/**
 * The facts of a folder as one store file and nothing else: no pages, nothing written into the folder. What the
 * history of a repository is read with: the folder is a commit's files, and `commit` is that commit.
 */
export function snapshot(root: string, out: string, version: string, commit: string, log: (s: string) => void): boolean {
  root = resolve(root);
  const started = Date.now();
  const got = read(root, log);
  if (!got) return false;
  redact.apply(got.facts, root);
  store.write(out, got.facts, {
    schema_version: store.SchemaVersion, engine: 'js', pipeline_version: version, snapshot: commit, branch: '',
    read_seconds: ((Date.now() - started) / 1000).toFixed(1), watched: JSON.stringify(fresh.watched(root, got.ws, got.facts.files)),
    uncommitted: '[]', environment: JSON.stringify(environment(root, got.ws.projects.map(p => p.file).filter((f): f is string => f !== null))),
  }, commit);
  return true;
}

/** For link: the ways in and out of a folder with no .ctx of its own, read without writing into it. */
export async function boundaryOf(root: string, log: (s: string) => void): Promise<boundary.Door[] | null> {
  const got = read(root, log);
  if (!got) return null;
  redact.apply(got.facts, resolve(root));
  return boundary.doorsOf(got.facts);
}

function git(root: string, ...args: string[]): string | null {
  try {
    const out = execFileSync('git', gitSafe.args(root, args), { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}
