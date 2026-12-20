// `contexus doctor`: which builds of the tools are on this machine, whether they are the builds of a source checkout,
// and whether the store and the kept revisions of a repository were written by them. A result made with a build
// older than its source, or read from a store another build wrote, is found here before it is relied on.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as fingerprint from './fingerprint.js';
import * as harvest from './harvest.js';
import { label, partsOf } from './parts.js';
import * as versions from './versions/db.js';

export interface Report {
  tools: { engine: string; version: string | null; build: string | null; program: string | null; problem?: string; differs_from_source?: string[] }[];
  source?: string;
  store?: { root: string; written_by: string[]; other_build: string[]; not_read: { engine: string; why: string }[]; schema: string };
  revisions?: { kept: number; by_these_builds: number; by_other_builds: number };
  ok: boolean;
}

export function run(root: string, source: string | null): Report {
  const tools: Report['tools'] = [];
  const core = { engine: 'core and JavaScript reader', version: fingerprint.version(), build: fingerprint.own() || null, program: harvest.program('js')!.args[0] } as Report['tools'][0];
  if (source !== null) core.differs_from_source = fingerprint.differs(join(source, 'js'));
  if (core.build === null) core.problem = 'this build did not record its sources (build it with `npm run build`)';
  tools.push(core);
  const dn = harvest.program('dotnet');
  if (dn === null) tools.push({ engine: '.NET reader', version: null, build: null, program: null, problem: harvest.dotnetMissing() });
  else {
    const t = { engine: '.NET reader', version: dn.version, build: dn.fingerprint || null, program: [dn.command, ...dn.args].join(' ') } as Report['tools'][0];
    if (t.build === null) t.problem = 'this build did not record its sources';
    if (source !== null) {
      const r = spawnSync(dn.command, [...dn.args, 'fingerprint', '--source', join(source, 'src', 'Ctx'), '--json'], { encoding: 'utf8', timeout: 120_000 });
      try { t.differs_from_source = (JSON.parse(r.stdout) as { differs_from_source?: string[] }).differs_from_source ?? []; } catch { t.problem = 'it could not compare itself with the source'; }
    }
    tools.push(t);
  }
  const report: Report = { tools, ok: tools.every(t => (t.differs_from_source ?? []).length === 0 && (t.problem === undefined || t.version === null)) };
  if (source !== null) report.source = source;

  const path = join(root, '.ctx', 'store.db');
  if (existsSync(path)) {
    const meta = harvest.metaOf(path);
    const parts = partsOf(meta);
    const written = Object.entries(parts).map(([e, p]) => label(e, p.version, p.fingerprint));
    const other = Object.keys(parts).filter(e => label(e, parts[e].version, parts[e].fingerprint) !== harvest.pipelineNow([e]));
    let notRead: { engine: string; why: string }[] = [];
    try { notRead = JSON.parse(meta.not_read ?? '[]') as { engine: string; why: string }[]; } catch { /* none */ }
    report.store = { root, written_by: written, other_build: other.map(e => `${label(e, parts[e].version, parts[e].fingerprint)} (now ${harvest.pipelineNow([e])})`), not_read: notRead, schema: meta.schema_version ?? 'unknown' };
    if (other.length > 0 || meta.schema_version !== harvest.MergedSchema) report.ok = false;
    try {
      const db = versions.openForReading(root);
      if (db) {
        try {
          const all = versions.revisions(db);
          const now = harvest.pipelineNow((meta.engine ?? '').split('+'));
          const same = all.filter(r => r.pipeline === now).length;
          report.revisions = { kept: all.length, by_these_builds: same, by_other_builds: all.length - same };
        } finally { db.close(); }
      }
    } catch { /* no versioned store that can be read */ }
  }
  return report;
}

export function text(r: Report): string {
  const out: string[] = ['Tools on this machine'];
  for (const t of r.tools) {
    out.push(`  ${t.engine}: ${t.version === null ? 'not found' : `${t.version}, build ${t.build ?? 'not recorded'}`}${t.program ? `  (${t.program})` : ''}`);
    if (t.problem) out.push(`    ${t.version === null ? 'Note' : 'PROBLEM'}: ${t.problem}`);
    if (t.differs_from_source !== undefined)
      out.push(t.differs_from_source.length === 0 ? `    Built from the source in ${r.source}: every source file is the one it was built from.`
        : `    NOT BUILT FROM THE SOURCE in ${r.source}: ${t.differs_from_source.length} source file${t.differs_from_source.length === 1 ? ' differs' : 's differ'} (${t.differs_from_source.slice(0, 6).join(', ')}${t.differs_from_source.length > 6 ? ', …' : ''}). Build it again before using its results.`);
  }
  if (r.store) {
    out.push('', `Store in ${r.store.root}`);
    out.push(`  Written by: ${r.store.written_by.join(', ')}`);
    if (r.store.schema !== harvest.MergedSchema) out.push(`  WRITTEN IN AN OLDER LAYOUT (schema ${r.store.schema}): \`contexus index\` reads the code again.`);
    else if (r.store.other_build.length === 0) out.push('  The same builds as the tools here: what it holds is what these tools would write.');
    else out.push(`  WRITTEN BY ANOTHER BUILD: ${r.store.other_build.join('; ')}. \`contexus index\` reads that part again.`);
    for (const n of r.store.not_read) out.push(`  Not read: the ${n.engine} code, because ${n.why}.`);
    if (r.revisions) out.push(`  Kept revisions: ${r.revisions.kept}; ${r.revisions.by_these_builds} written by the builds here${r.revisions.by_other_builds > 0 ? `, ${r.revisions.by_other_builds} by other builds (still there to look at; never used in place of a read by the builds here)` : ''}.`);
  }
  out.push('', r.ok ? 'Nothing found that would make results unreliable.' : 'PROBLEMS FOUND: see the lines in capitals above.');
  return out.join('\n');
}
