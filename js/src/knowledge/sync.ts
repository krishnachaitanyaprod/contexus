// When documents are synced. A person runs `contexus sources sync`; or, only when .ctx/sources.json says
// "sync": { "auto": true }, a question asked through the CLI or MCP first syncs any scope last synced longer ago than
// "freshness_minutes", in a separate process that is stopped after "timeout_seconds". A sync that fails or is stopped
// never blocks the answer: it is said, and the question is answered from what was synced before.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as home from './home.js';
import * as overlay from './overlay.js';
import { openForReading } from './db.js';

/** Each configured scope's last finished sync, or null for one never synced; null when nothing is configured or no one is signed in. */
export function lastSyncs(root: string): { scope: string; at: string | null; outcome: string | null }[] | null {
  const c = overlay.config(root);
  if (!c) return null;
  const identity = home.identityOf(c.tenant);
  if (identity === null) return null;
  const db = openForReading(home.storePath(c.tenant, identity));
  try {
    return c.scopes.map(scope => {
      const r = db?.prepare('SELECT finished_at, outcome FROM syncs WHERE scope = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1').get(scope) as { finished_at: string; outcome: string } | undefined;
      return { scope, at: r?.finished_at ?? null, outcome: r?.outcome ?? null };
    });
  } finally { db?.close(); }
}

/** The scopes due for a sync at `now`: never synced, or last synced longer ago than the freshness interval. */
export function due(root: string, now = Date.now()): string[] {
  let c: overlay.Config | null;
  try { c = overlay.config(root); } catch { return []; }
  if (!c) return [];
  const last = lastSyncs(root) ?? [];
  return last.filter(s => s.at === null || now - Date.parse(s.at) > c!.sync.freshness_minutes * 60_000).map(s => s.scope);
}

/**
 * Before a question: syncs what is due, when automatic sync is turned on. Returns a line for the reply when a sync was
 * tried, else null. The sync runs as `contexus sources sync --auto` so that a hung network call cannot hold the answer.
 */
export function autoSync(root: string): string | null {
  let c: overlay.Config | null;
  try { c = overlay.config(root); } catch { return null; }
  if (!c || !c.sync.auto || home.identityOf(c.tenant) === null) return null;
  const scopes = due(root);
  if (scopes.length === 0) return null;
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'contexus.js');
  const r = spawnSync(process.execPath, [bin, 'sources', 'sync', '--auto'], { cwd: root, encoding: 'utf8', timeout: c.sync.timeout_seconds * 1000,
    env: { ...process.env, CONTEXUS_NO_BACKGROUND: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status === 0) return `documents: synced now before answering (${scopes.length} due, freshness ${c.sync.freshness_minutes} minutes)`;
  const why = r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? `did not finish within ${c.sync.timeout_seconds} s and was stopped`
    : `failed: ${((r.stderr || r.stdout || '').trim().split('\n').pop() ?? '').slice(0, 200) || `exit ${r.status}`}`;
  // Exit 4: another sync of these documents is running, so this one read nothing; what it reads is used by the next question.
  if (r.status === 4) return 'documents: another sync of these documents is running, so none was started; answering from what was synced before';
  // Exit 3: the sync found the access gone and deleted what was kept, so there is nothing synced before to answer from.
  if (r.status === 3) return `documents: the automatic sync ${why}`;
  return `documents: the automatic sync ${why}; answering from what was synced before`;
}
