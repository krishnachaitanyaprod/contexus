// The JavaScript and TypeScript reader as one step: a folder in, a part (one store file) out. Loaded only when there
// is such code to read, because it brings the TypeScript compiler with it; nothing after the readers imports it.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Facts } from './facts.js';
import { environment } from './environment.js';
import * as fingerprint from './fingerprint.js';
import * as fresh from './fresh.js';
import * as gitSafe from './git.js';
import type { JsStats, Options } from './harvest.js';
import { JsCovers } from './parts.js';
import { Reader as JsReader, mark } from './reader.js';
import * as redact from './redact.js';
import * as store from './store.js';
import * as workspace from './workspace.js';

function git(root: string, ...args: string[]): string | null {
  try {
    const out = execFileSync('git', gitSafe.args(root, args), { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim();
    return out.length > 0 ? out : null;
  } catch { return null; }
}

/** The JavaScript and TypeScript code of a folder, read in this process. Null when there is none. */
export function read(root: string, log: (s: string) => void): { facts: Facts; ws: workspace.Workspace; reader: JsReader } | null {
  root = resolve(root);
  const ws = workspace.read(root);
  if (ws.sources.length === 0) return null;
  const facts = new Facts();
  const reader = new JsReader(root, ws, facts, log);
  reader.read();
  mark('rest of read');
  return { facts, ws, reader };
}

export function part(root: string, out: string, o: Options): JsStats | null {
  const started = Date.now();
  const got = read(root, o.log);
  if (!got) return null;
  const { facts, ws, reader } = got;
  const masked = redact.apply(facts, root);
  const commit = o.workTree ? git(root, 'rev-parse', 'HEAD') ?? '' : o.commit ?? '';
  mkdirSync(dirname(out), { recursive: true });
  store.write(out, facts, {
    schema_version: store.SchemaVersion, engine: 'js', pipeline_version: o.version, fingerprint: fingerprint.own(), records: 'sends,takes', snapshot: commit,
    branch: o.workTree ? git(root, 'rev-parse', '--abbrev-ref', 'HEAD') ?? '' : '', reading: 'source',
    // For the check before each answer: how long a read takes, and the files that shape the facts besides the code.
    read_seconds: ((Date.now() - started) / 1000).toFixed(1), watched: JSON.stringify(fresh.watched(root, ws, facts.files)),
    uncommitted: o.workTree ? JSON.stringify(fresh.uncommitted(root, commit)) : '[]', covers: JSON.stringify(JsCovers),
    environment: JSON.stringify(environment(root, ws.projects.map(p => p.file).filter((f): f is string => f !== null))),
    summary: JSON.stringify({ projects: ws.projects.length, files: reader.stats.files, skipped: reader.stats.skipped, masked, workspaces: ws.workspaces }),
  }, commit);
  mark('store');
  return { projects: ws.projects.length, files: reader.stats.files, skipped: reader.stats.skipped, masked, workspaces: ws.workspaces };
}

