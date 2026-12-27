// What a store says of the readers that wrote it. No imports from the readers: the code after them asks the store.
export type Meta = Record<string, string>;

/** What a file must look like to change a reader's facts: the check before each answer asks this, not the reader. */
export interface Covers { source: string; not_source?: string; source_skip?: string[]; watched: string; skip: string[]; restore?: boolean; any_case?: boolean }
export interface PartInfo { version: string; fingerprint: string; records: string[]; reading: string; read_seconds: number; covers: Covers | null; summary: unknown }

export const JsWatched = '(^|/)(package\\.json|package-lock\\.json|npm-shrinkwrap\\.json|pnpm-lock\\.yaml|yarn\\.lock|project\\.json|tsconfig[^/]*\\.json|jsconfig\\.json|pnpm-workspace\\.yaml|lerna\\.json|nx\\.json|turbo\\.json|rush\\.json|next\\.config\\.(js|mjs|cjs|ts)|nest-cli\\.json|angular\\.json|nswag\\.json|openapitools\\.json|orval\\.config\\.(js|mjs|cjs|ts)|[^/]+\\.prisma|[^/]+\\.sql|\\.env(\\.[^/]+)?)$';
export const JsSkipDirs = ['node_modules', '.git', '.ctx', 'dist', 'build', 'out', '.next', '.nuxt', '.output', '.svelte-kit', 'coverage',
  '.turbo', '.nx', '.cache', '.parcel-cache', 'bower_components', 'vendor', 'storybook-static', '.vercel', '.netlify', '.angular', 'tmp', '.yarn', '.pnpm-store'];
export const JsCovers: Covers = {
  source: '\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte)$', not_source: '(\\.d\\.[mc]?ts|\\.min\\.js)$', source_skip: JsSkipDirs,
  watched: JsWatched, skip: ['node_modules', '.ctx', '.git'],
};
/** What the .NET reader covers, for a store it wrote before it said so itself: the folders it never enters, in any case. */
export const DotnetCovers: Covers = {
  source: '\\.(cs|vb|cshtml|razor|aspx|ascx|master|asmx|svc)$',
  watched: '(^|/)([^/]+\\.(csproj|vbproj|fsproj|sln|slnx|props|targets)|global\\.json|nuget\\.config|packages\\.config|packages\\.lock\\.json|appsettings[^/]*\\.json|local\\.settings\\.json|launchSettings\\.json|(web|app)(\\.[^/]+)?\\.config|[^/]+\\.sql|\\.env(\\.[^/]+)?)$',
  skip: ['.ctx', '.git', '.idea', '.vs', 'TestResults', 'bin', 'node_modules', 'obj', 'packages'], any_case: true,
};

const parse = <T>(s: string | null | undefined, or: T): T => { try { return s ? JSON.parse(s) as T : or; } catch { return or; } };

/** What each reader of a store said of itself: version, build, what it records. From `parts` in a store put together from parts, else from the store's own meta. */
export function partsOf(meta: Meta): Record<string, PartInfo> {
  const kept = parse<Record<string, PartInfo> | null>(meta.parts, null);
  const fill = (engine: string, p: PartInfo): PartInfo => ({ ...p, covers: p.covers ?? (engine === 'dotnet' ? DotnetCovers : engine === 'js' ? JsCovers : null) });
  if (kept !== null && typeof kept === 'object') return Object.fromEntries(Object.entries(kept).map(([e, p]) => [e, fill(e, p)]));
  const engine = meta.engine ?? 'unknown';
  return { [engine]: fill(engine, { version: meta.pipeline_version ?? '', fingerprint: meta.fingerprint ?? '',
    records: meta.records !== undefined ? meta.records.split(',').filter(x => x.length > 0) : engine === 'dotnet' ? ['member_reads', 'hands_on'] : [],
    reading: meta.reading ?? 'source', read_seconds: Number(meta.read_seconds) || 0, covers: parse<Covers | null>(meta.covers, null), summary: parse<unknown>(meta.summary, null) }) };
}

/** A .NET project's restore output, and what the store keeps for one that was not there when the code was read. */
export const RestoreOutput = /(^|\/)obj\/project\.assets\.json$/;
export const Absent = 'absent';

/**
 * What a file is to a reader that says what it covers: code it reads, a file that shapes its facts, or neither.
 * The one test of whether a file counts: the JavaScript reader chooses what it reads with it, and the checks before an
 * answer (status, a question, the tools) ask it of what each reader wrote into the store, so that a file the read left
 * out is never taken for one that is new since the read. `any_case`: the reader skips its folders in any case.
 */
export function covered(c: Covers, path: string): 'source' | 'watched' | null {
  const dirs = path.split('/').slice(0, -1);
  const has = (list: string[], d: string) => c.any_case ? list.some(x => x.toLowerCase() === d.toLowerCase()) : list.includes(d);
  if (dirs.some(d => has(c.skip, d))) return null;
  if (rx(c.source).test(path) && !(c.not_source && rx(c.not_source).test(path)) && !dirs.some(d => has(c.source_skip ?? [], d))) return 'source';
  return rx(c.watched).test(path) ? 'watched' : null;
}

const made = new Map<string, RegExp>();
function rx(source: string): RegExp {
  let r = made.get(source);
  if (!r) made.set(source, r = new RegExp(source, 'i'));
  return r;
}

/** Which reader of a store covers a file, as source or as a file that shapes the facts: the engines, or none. */
export function coveredBy(parts: Record<string, PartInfo>, path: string): string[] {
  const out: string[] = [];
  for (const [engine, p] of Object.entries(parts)) {
    const c = p.covers;
    // The restore output of a .NET project lies under obj, which is skipped: it shapes what the reader can resolve,
    // so a reader that says it reads it (covers.restore) is the one to run again when it appears or changes.
    if (c && RestoreOutput.test(path)) { if (c.restore) out.push(engine); continue; }
    if (c && covered(c, path) !== null) out.push(engine);
  }
  return out;
}

/** How a part of a store names the reader build that wrote it: engine@version+fingerprint. */
export function label(engine: string, version: string, fingerprint: string): string {
  return `${engine}@${version}${fingerprint ? '+' + fingerprint : ''}`;
}
