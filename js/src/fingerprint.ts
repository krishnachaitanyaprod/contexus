// Which build of this package is running. The build writes the hash of every source file it compiled into
// dist/build.json; the fingerprint is the hash of that list. A store says which fingerprint wrote it, and
// `contexus doctor --source` compares the list with a checkout: a dist/ built from older source is seen before its
// results are used.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
let built: Record<string, string> | null = null;

/** The source files this build was made from, with the hash each had. Empty when the build did not record them. */
export function sources(): Record<string, string> {
  if (built === null) {
    try {
      const doc = JSON.parse(readFileSync(join(here, 'build.json'), 'utf8')) as { files?: Record<string, string> };
      built = typeof doc.files === 'object' && doc.files !== null ? doc.files : {};
    } catch { built = {}; }
  }
  return built;
}

/** Sixteen hex digits that change when any source file of this package does. Empty when the build did not record its sources. */
export function own(): string {
  const files = sources();
  const keys = Object.keys(files).sort();
  if (keys.length === 0) return '';
  return createHash('sha256').update(keys.map(k => `${k}=${files[k]}`).join('\n')).digest('hex').slice(0, 16);
}

export function version(): string {
  try { return (JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

/** The source files in a checkout of this package (the folder that holds its package.json) that differ from the ones this build was made from. */
export function differs(sourceDir: string): string[] {
  const walk = (d: string): string[] => readdirSync(d).flatMap(n => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const now: Record<string, string> = {};
  const src = join(sourceDir, 'src');
  for (const f of [...(existsSync(src) ? walk(src).filter(x => x.endsWith('.ts')) : []), join(sourceDir, 'tsconfig.json'), join(sourceDir, 'package.json')])
    if (existsSync(f)) now[relative(sourceDir, f).replace(/\\/g, '/')] = createHash('sha256').update(readFileSync(f)).digest('hex');
  const was = sources();
  return [...new Set([...Object.keys(now), ...Object.keys(was)])].filter(k => now[k] !== was[k]).sort();
}

export { label } from './parts.js';
