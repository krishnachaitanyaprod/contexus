import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * What a read found installed beside the code, which shapes how much of the code resolves: the package folders
 * (node_modules) and restore results (obj/project.assets.json) of the repository's projects. The same code read
 * with and without them gives different facts, so this is part of which revision a store is (docs/schema-v2.md).
 * `manifests` are the repo-relative project files (package.json, *.csproj); the root folder is always looked at.
 */
export function environment(root: string, manifests: Iterable<string>): string[] {
  const dirs = new Set<string>(['']);
  for (const m of manifests) dirs.add(dirname(m) === '.' ? '' : dirname(m).replace(/\\/g, '/'));
  const out: string[] = [];
  for (const d of [...dirs].sort()) {
    try { if (statSync(join(root, d, 'node_modules')).isDirectory()) out.push(`node_modules@${d}`); } catch { /* not installed */ }
    const assets = join(root, d, 'obj', 'project.assets.json');
    if (existsSync(assets)) { try { out.push(`assets@${d}:${createHash('sha1').update(readFileSync(assets)).digest('hex')}`); } catch { /* unreadable: as if absent */ } }
  }
  return out;
}
