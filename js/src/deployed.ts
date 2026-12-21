// What is deployed is not in the code. A manifest says what a project asks for (declared) and a lock file what was
// picked (resolved); which commit and which package versions run in an environment is known only from a record made
// where the deployment happens. `.ctx/deployed.json` is that record, written by the repository's own pipeline or
// by hand; Contexus reads it and never writes or infers it:
//   { "production": { "commit": "3f2a…", "recorded_at": "2026-12-20T10:00:00Z", "source": "release pipeline",
//                     "packages": { "express": "4.19.2" } } }
// Without the file nothing is said to be deployed.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const Name = 'deployed.json';
export interface Deployment { environment: string; commit: string | null; recorded_at: string | null; source: string | null; packages: Record<string, string> }

/** Text from the record is data: one line of plain characters. */
const clean = (v: unknown, max = 120): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.replace(/[^\x20-\x7e\u00a0-\uffff]/g, ' ').trim().slice(0, max) : null);

export function read(root: string): Deployment[] {
  const path = join(root, '.ctx', Name);
  try {
    if (!existsSync(path) || statSync(path).size > 4 * 1024 * 1024) return [];
    const j = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return [];
    const out: Deployment[] = [];
    for (const [env, v] of Object.entries(j as Record<string, unknown>)) {
      const name = clean(env, 60);
      if (name === null || v === null || typeof v !== 'object' || Array.isArray(v)) continue;
      const r = v as Record<string, unknown>;
      const packages: Record<string, string> = {};
      if (r.packages !== null && typeof r.packages === 'object' && !Array.isArray(r.packages))
        for (const [p, ver] of Object.entries(r.packages as Record<string, unknown>)) { const c = clean(ver, 60); if (c !== null && Object.keys(packages).length < 5000) packages[p] = c; }
      const commit = clean(r.commit, 64);
      out.push({ environment: name, commit: commit !== null && /^[0-9a-f]{7,64}$/i.test(commit) ? commit.toLowerCase() : null, recorded_at: clean(r.recorded_at, 40), source: clean(r.source), packages });
    }
    return out.sort((a, b) => (a.environment < b.environment ? -1 : a.environment > b.environment ? 1 : 0));
  } catch { return []; }
}

/** How a record says where it comes from: said with every use of it. */
export const basis = (d: Deployment): string => `recorded${d.recorded_at ? ` ${d.recorded_at}` : ''}${d.source ? ` by ${d.source}` : ''} in .ctx/${Name}`;
