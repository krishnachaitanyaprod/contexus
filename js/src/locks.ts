// The version of a package a lock file says was picked, for a project of the repository. Read as text: nothing is
// installed or run. What a manifest asks for is "declared"; what a lock file records is "resolved". Neither says
// what is deployed.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

export interface Resolved { version: string; from: string }
const MaxLock = 64 * 1024 * 1024;

interface Lock { file: string; dir: string; find: (project: string, name: string, declared: string) => string | null }
const cache = new Map<string, Lock | null>();

/** The lock file that holds for a project: in its own folder, or the nearest above it inside the repository. */
function lockFor(root: string, projectDir: string): Lock | null {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    const abs = join(root, dir === '.' ? '' : dir);
    if (!cache.has(abs)) cache.set(abs, read(root, abs));
    const found = cache.get(abs)!;
    if (found) return found;
    if (dir === '.' || dir === '' || dir === '/') return null;
  }
}

function text(path: string): string | null {
  try { return existsSync(path) && statSync(path).size <= MaxLock ? readFileSync(path, 'utf8') : null; } catch { return null; }
}

function read(root: string, dir: string): Lock | null {
  const rel = (f: string) => relative(root, join(dir, f)).replace(/\\/g, '/');
  const npm = text(join(dir, 'package-lock.json')) ?? text(join(dir, 'npm-shrinkwrap.json'));
  if (npm !== null) {
    try {
      const j = JSON.parse(npm) as { packages?: Record<string, { version?: string; link?: boolean }>; dependencies?: Record<string, { version?: string }> };
      return { file: rel(existsSync(join(dir, 'package-lock.json')) ? 'package-lock.json' : 'npm-shrinkwrap.json'), dir, find: (project, name) => {
        // The copy nearest the project wins, as Node resolves it: the project's own node_modules, then each folder above.
        for (let at = project; ; at = dirname(at)) {
          const key = `${at === '.' || at === '' ? '' : at + '/'}node_modules/${name}`;
          const hit = j.packages?.[key];
          if (hit && !hit.link && typeof hit.version === 'string') return hit.version;
          if (at === '.' || at === '') break;
        }
        const old = j.dependencies?.[name]?.version;
        return typeof old === 'string' ? old : null;
      } };
    } catch { return null; }
  }
  const pnpm = text(join(dir, 'pnpm-lock.yaml'));
  if (pnpm !== null) {
    // importers:\n  <folder>:\n    dependencies:\n      <name>:\n        specifier: ^1\n        version: 1.2.3(peer@2)   (or, in older files, "<name>: 1.2.3")
    const lines = pnpm.split('\n');
    const byImporter = new Map<string, Map<string, string>>();
    let importer: string | null = lines.some(l => /^importers:\s*$/.test(l)) ? null : '.', inImporters = importer !== null, inDeps = false, name: string | null = null;
    const unq = (s: string) => s.trim().replace(/^['"]|['"]$/g, '');
    const clean = (v: string) => unq(v).replace(/\(.*$/, '').replace(/_.*$/, '');
    for (const l of lines) {
      if (/^\S/.test(l)) { inImporters = /^importers:\s*$/.test(l) || (importer === '.' && /^(dependencies|devDependencies|optionalDependencies):\s*$/.test(l)); inDeps = importer === '.' && /^(dependencies|devDependencies|optionalDependencies):\s*$/.test(l); name = null; continue; }
      if (!inImporters) continue;
      const top = importer === '.' && !lines.some(x => /^importers:\s*$/.test(x));
      const indent = l.length - l.trimStart().length;
      if (!top && indent === 2 && /:\s*$/.test(l)) { importer = unq(l.trim().slice(0, -1)); inDeps = false; name = null; continue; }
      if (!top && indent === 4) { inDeps = /^(dependencies|devDependencies|optionalDependencies):\s*$/.test(l.trim()); name = null; continue; }
      if (!inDeps || importer === null) continue;
      const depIndent = top ? 2 : 6;
      const m = /^(\S.*?):\s*(.*)$/.exec(l.trim());
      if (!m) continue;
      const deps = byImporter.get(importer) ?? byImporter.set(importer, new Map()).get(importer)!;
      if (indent === depIndent) { name = unq(m[1]); if (m[2] !== '') { deps.set(name, clean(m[2])); name = null; } }
      else if (indent === depIndent + 2 && name !== null && m[1] === 'version') deps.set(name, clean(m[2]));
    }
    return { file: rel('pnpm-lock.yaml'), dir, find: (project, name) => {
      const v = byImporter.get(relative(dir, join(root, project)).replace(/\\/g, '/') || '.')?.get(name) ?? null;
      return v !== null && /^\d/.test(v) ? v : null;
    } };
  }
  const yarn = text(join(dir, 'yarn.lock'));
  if (yarn !== null) {
    // "name@^1.0.0", name@~1.2:\n  version "1.2.3"      (berry: "name@npm:^1.0.0":\n  version: 1.2.3)
    const byAsk = new Map<string, string>();
    let asks: string[] = [];
    for (const l of yarn.split('\n')) {
      if (/^\S.*:\s*$/.test(l) && !l.startsWith('#')) asks = l.replace(/:\s*$/, '').split(',').map(s => s.trim().replace(/^"|"$/g, ''));
      else { const v = /^\s+version:?\s+"?([^"\s]+)"?\s*$/.exec(l); if (v) { for (const a of asks) byAsk.set(a, v[1]); asks = []; } }
    }
    return { file: rel('yarn.lock'), dir, find: (_project, name, declared) => byAsk.get(`${name}@${declared}`) ?? byAsk.get(`${name}@npm:${declared}`) ?? null };
  }
  return null;
}

/** What the lock file that holds for the project says was picked for a package it declares, or null when no lock file says. */
export function resolved(root: string, projectDir: string, name: string, declared: string): Resolved | null {
  const lock = lockFor(root, projectDir === '' ? '.' : projectDir);
  if (!lock) return null;
  const version = lock.find(projectDir === '' ? '.' : projectDir, name, declared);
  return version === null ? null : { version, from: lock.file };
}

export function forget(): void { cache.clear(); }
