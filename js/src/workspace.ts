import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import * as gitSafe from './git.js';

// Files are the ones git would show (tracked, or new and not ignored), so build output and installed packages stay out.

export interface Dependency { name: string; version: string; dev: boolean; line: number | null }

export interface Project {
  id: string;
  name: string;
  /** Folder from the repository root, '' for the root itself. */
  dir: string;
  /** package.json or project.json from the repository root, or null for code that belongs to no package. */
  file: string | null;
  pkg: Record<string, unknown> | null;
  deps: Dependency[];
  frameworks: string[];
  tests: boolean;
}

export interface WorkspaceInfo {
  file: string;
  name: string;
  tools: string[];
  packageManager: string | null;
  members: string[];
}

export interface Workspace {
  root: string;
  sources: string[];
  /** Every file there, code or not, as git lists them (or as found when there is no git). */
  all: string[];
  envFiles: { file: string; ignored: boolean }[];
  others: string[];
  projects: Project[];
  workspaces: WorkspaceInfo[];
  projectOf(file: string): Project;
  ignoredByGit: boolean;
  /** Links in the repository that lead outside it: never followed. */
  linksOut: string[];
  /** package.json and project.json files that are not JSON: the packages they ask for are not known. */
  badManifests: string[];
}

export const SourceExt = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte)$/i;
export const SkipDirs = new Set(['node_modules', '.git', '.ctx', 'dist', 'build', 'out', '.next', '.nuxt', '.output', '.svelte-kit', 'coverage',
  '.turbo', '.nx', '.cache', '.parcel-cache', 'bower_components', 'vendor', 'storybook-static', '.vercel', '.netlify', '.angular', 'tmp', '.yarn', '.pnpm-store']);

const Frameworks: [string, string][] = [
  ['express', 'express'], ['@nestjs/core', 'nestjs'], ['next', 'next.js'], ['@angular/core', 'angular'], ['react', 'react'],
  ['vue', 'vue'], ['svelte', 'svelte'], ['fastify', 'fastify'], ['koa', 'koa'], ['@hapi/hapi', 'hapi'], ['react-native', 'react-native'],
  ['electron', 'electron'], ['serverless', 'serverless'], ['axios', 'axios'], ['@remix-run/node', 'remix'], ['nuxt', 'nuxt'],
  ['@sveltejs/kit', 'sveltekit'], ['hono', 'hono'], ['@react-router/dev', 'react-router'],
];

/** Frameworks read as ordinary code in this version: their routes and calls are not recorded as such. */
export const WithoutRules = new Set(['hapi', 'react-native', 'electron', 'serverless']);

function readJson(path: string): Record<string, unknown> | null {
  try {
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    const v = JSON.parse(text) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function lineOf(text: string, needle: string): number | null {
  const at = text.indexOf(needle);
  return at < 0 ? null : text.slice(0, at).split('\n').length;
}

function gitFiles(root: string): string[] | null {
  try {
    const out = execFileSync('git', gitSafe.args(root, ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard']),
      { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
    // A folder inside a bigger checkout: git answers for the folder only, paths relative to it.
    return out.split('\0').filter(f => f.length > 0);
  } catch {
    return null;
  }
}

export function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, rel: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SkipDirs.has(e.name) || (e.name.startsWith('.') && e.name !== '.github')) continue;
        visit(join(dir, e.name), r);
      } else if (e.isFile()) out.push(r);
    }
  };
  visit(root, '');
  return out;
}

function glob(pattern: string): RegExp {
  let p = pattern.trim().replace(/^\.\//, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') { re += '.*'; i++; if (p[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = p.indexOf('}', i);
      if (end < 0) { re += '\\{'; continue; }
      re += '(' + p.slice(i + 1, end).split(',').map(x => x.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')';
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

function patternsIn(pkg: Record<string, unknown> | null): string[] {
  const w = pkg?.workspaces;
  if (Array.isArray(w)) return w.filter((x): x is string => typeof x === 'string');
  if (w && typeof w === 'object' && Array.isArray((w as Record<string, unknown>).packages))
    return ((w as Record<string, unknown>).packages as unknown[]).filter((x): x is string => typeof x === 'string');
  return [];
}

function pnpmPatterns(text: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '');
    if (/^packages\s*:/.test(line)) { inside = true; continue; }
    if (inside && /^\S/.test(line)) inside = false;
    const m = inside ? /^\s*-\s*['"]?([^'"]+?)['"]?\s*$/.exec(line) : null;
    if (m) out.push(m[1]);
  }
  return out;
}

export function read(root: string): Workspace {
  const listed = gitFiles(root);
  const all = (listed ?? walk(root)).filter(f => !f.split('/').some(part => part === 'node_modules' || part === '.ctx'));
  // A link is followed only when it leads to a file inside the repository: what is outside is not the repository's.
  const realRoot = (() => { try { return realpathSync(root); } catch { return root; } })();
  const linksOut: string[] = [];
  const exists = all.filter(f => {
    try {
      const p = join(root, f);
      if (!lstatSync(p).isSymbolicLink()) return statSync(p).isFile();
      const real = realpathSync(p);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) { linksOut.push(f); return false; }
      return statSync(real).isFile();
    } catch { return false; }
  });
  const sources = exists.filter(f => SourceExt.test(f) && !/\.d\.(m|c)?ts$/i.test(f) && !/\.min\.js$/i.test(f) &&
    !f.split('/').slice(0, -1).some(part => SkipDirs.has(part)));

  // Settings files beside the code, git-ignored or not: only the names in them are read, never the values.
  const envFiles: { file: string; ignored: boolean }[] = [];
  const listedSet = new Set(exists);
  const envNames = (dir: string) => {
    try { return readdirSync(join(root, dir)).filter(n => /^\.env(\..+)?$/.test(n) && statSync(join(root, dir, n)).isFile()); } catch { return []; }
  };

  // Projects: every package.json, and every Nx project.json without one beside it.
  const packageFiles = exists.filter(f => posix.basename(f) === 'package.json');
  const nxFiles = exists.filter(f => posix.basename(f) === 'project.json' && !listedSet.has(posix.join(posix.dirname(f), 'package.json')));
  const projects: Project[] = [];
  const badManifests: string[] = [];
  for (const f of [...packageFiles, ...nxFiles].sort()) {
    const dir = posix.dirname(f) === '.' ? '' : posix.dirname(f);
    const json = readJson(join(root, f));
    if (json === null) { badManifests.push(f); continue; }
    const text = readFileSync(join(root, f), 'utf8');
    const deps: Dependency[] = [];
    for (const [field, dev] of [['dependencies', false], ['devDependencies', true], ['peerDependencies', false], ['optionalDependencies', false]] as const) {
      const block = json[field];
      if (!block || typeof block !== 'object') continue;
      for (const [name, version] of Object.entries(block as Record<string, unknown>))
        if (typeof version === 'string' && !deps.some(d => d.name === name))
          deps.push({ name, version, dev, line: lineOf(text, `"${name}"`) });
    }
    const name = typeof json.name === 'string' && json.name.length > 0 ? json.name : dir.length > 0 ? posix.basename(dir) : posix.basename(root);
    const frameworks = Frameworks.filter(([pkg]) => deps.some(d => d.name === pkg)).map(([, fw]) => fw);
    const tests = /(^|[-_/])(e2e|tests?|cypress|playwright)$/i.test(name) || /(^|\/)(e2e|tests?|cypress)$/i.test(dir);
    projects.push({ id: `js:project:${f}`, name, dir, file: f, pkg: json, deps, frameworks, tests });
  }

  const workspaces: WorkspaceInfo[] = [];
  const dirs = new Set(projects.map(p => p.dir));
  for (const p of projects) {
    const patterns = [...patternsIn(p.pkg)];
    const tools: string[] = [];
    if (patterns.length > 0) tools.push('workspaces');
    const at = (n: string) => join(root, p.dir, n);
    if (existsSync(at('pnpm-workspace.yaml'))) { patterns.push(...pnpmPatterns(readFileSync(at('pnpm-workspace.yaml'), 'utf8'))); tools.push('pnpm workspaces'); }
    const lerna = existsSync(at('lerna.json')) ? readJson(at('lerna.json')) : null;
    if (lerna) { tools.push('lerna'); if (Array.isArray(lerna.packages)) patterns.push(...lerna.packages.filter((x): x is string => typeof x === 'string')); }
    if (existsSync(at('nx.json'))) tools.push('nx');
    if (existsSync(at('turbo.json'))) tools.push('turborepo');
    const rush = existsSync(at('rush.json')) ? readJson(at('rush.json')) : null;
    const rushDirs: string[] = [];
    if (rush) {
      tools.push('rush');
      for (const r of Array.isArray(rush.projects) ? rush.projects : [])
        if (r && typeof r === 'object' && typeof (r as Record<string, unknown>).projectFolder === 'string') rushDirs.push((r as Record<string, string>).projectFolder);
    }
    if (tools.length === 0) continue;
    const include = patterns.filter(x => !x.startsWith('!')).map(glob);
    const exclude = patterns.filter(x => x.startsWith('!')).map(x => glob(x.slice(1)));
    const rel = (d: string) => (p.dir === '' ? d : d.startsWith(p.dir + '/') ? d.slice(p.dir.length + 1) : null);
    const members = [...dirs].filter(d => {
      const r = d === p.dir ? null : rel(d);
      if (r === null) return false;
      // Nx and Turborepo without a list: every project below the root is a member.
      if (include.length === 0 && rushDirs.length === 0) return tools.includes('nx') || tools.includes('turborepo');
      return (include.some(g => g.test(r)) || rushDirs.includes(r)) && !exclude.some(g => g.test(r));
    }).sort();
    const pm = typeof p.pkg?.packageManager === 'string' ? (p.pkg.packageManager as string).split('@')[0]
      : existsSync(at('pnpm-lock.yaml')) ? 'pnpm' : existsSync(at('yarn.lock')) ? 'yarn' : existsSync(at('bun.lockb')) || existsSync(at('bun.lock')) ? 'bun'
      : existsSync(at('package-lock.json')) ? 'npm' : null;
    workspaces.push({ file: p.file!, name: p.name, tools, packageManager: pm, members });
  }

  // Code that is in no package at all (a folder of scripts) is one project named after the folder.
  const byDepth = [...projects].sort((a, b) => b.dir.length - a.dir.length);
  let loose: Project | null = null;
  const projectOf = (file: string): Project => {
    for (const p of byDepth) if (p.dir === '' || file.startsWith(p.dir + '/')) return p;
    loose ??= { id: 'js:project:.', name: posix.basename(root.replace(/\\/g, '/')), dir: '', file: null, pkg: null, deps: [], frameworks: [], tests: false };
    if (!projects.includes(loose)) projects.push(loose);
    return loose;
  };
  for (const s of sources) projectOf(s);

  for (const dir of new Set(['', ...projects.map(p => p.dir)]))
    for (const n of envNames(dir)) {
      const file = dir ? `${dir}/${n}` : n;
      envFiles.push({ file, ignored: listed !== null && !listedSet.has(file) });
    }
  for (const f of exists.filter(f => /(^|\/)\.env(\.[^/]+)?$/.test(f))) if (!envFiles.some(e => e.file === f)) envFiles.push({ file: f, ignored: false });
  envFiles.sort((a, b) => (a.file < b.file ? -1 : 1));

  const others = exists.filter(f => /(^|\/)(next\.config\.(js|mjs|cjs|ts)|nest-cli\.json|angular\.json|nswag\.json|openapitools\.json|orval\.config\.(js|mjs|cjs|ts)|[^/]+\.prisma|[^/]+\.sql|[^/]+\.(?:ejs|hbs|handlebars|pug|jade|njk|nunjucks|eta|mustache|html?))$/i.test(f));
  return { root, sources: sources.sort(), all: exists, envFiles, others, projects, workspaces, projectOf, ignoredByGit: listed !== null, linksOut, badManifests };
}

export function isTest(file: string): boolean {
  return /\.(test|spec|e2e-spec|cy)\.[cm]?[jt]sx?$/i.test(file) || /(^|\/)(__tests__|__mocks__|test|tests|e2e|cypress|playwright)\//i.test(file);
}
