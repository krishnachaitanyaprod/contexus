import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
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

/** The entries about what is installed beside the code, without those about this machine's shared package folder. */
export function beside(env: string[]): string[] { return env.filter(e => !e.startsWith('package@')); }

/**
 * Whether the packages a .NET read took from the folder this machine shares between projects (`package@id/version`),
 * and those it did not find there (`package@id/-`), are still as they were. When they are not, the same code read
 * now could resolve more or fewer names, so a kept revision is not what a read now would give.
 */
export function machineStill(env: string[]): boolean {
  const root = process.env.NUGET_PACKAGES || join(homedir(), '.nuget', 'packages');
  for (const e of env) {
    if (!e.startsWith('package@')) continue;
    const at = e.lastIndexOf('/'), id = e.slice(8, at), version = e.slice(at + 1);
    if (id.includes('..') || version.includes('..')) return false;
    if (existsSync(version === '-' ? join(root, id) : join(root, id, version)) === (version === '-')) return false;
  }
  return true;
}
