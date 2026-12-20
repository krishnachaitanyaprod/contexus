import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Facts, Entity, Edge, ordinal, sha } from './facts.js';
import * as graph from './graph.js';
import * as redact from './redact.js';
import { IgnoreNeighbours } from './linker.js';
import { DotnetPages } from './pages-dotnet.js';
import { JsPages } from './pages-js.js';

export const cell = (s: string | null | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** What the pages of one reader's code are written through: the facts' edges by end, the page of each project, and the files. */
export interface Sink {
  out: Map<string, Edge[]>;
  into: Map<string, Edge[]>;
  projectPages: Map<string, string>;
  slug(scope: string, name: string): string;
  save(relative: string, text: string): void;
}

/** The pages for the code one reader read, and what the page that says what is here tells about them. */
export interface PageSet {
  projects: Entity[];
  extra: [string, string][];
  reads: string;
  write(): number;
  gapsPage(): string;
  tableRows(): string[];
  boundaryRow: string;
  connectionsRow: string;
  howRows(): string[];
  advice(): string[];
  coverage(): string[];
  projectTable(): string[];
}

/** Pages a reader's code may have something for; removed first, so one that no longer applies does not stay. */
const ExtraPages = ['data.md', 'config.md', 'wiring.md', 'ui.md', 'infra.md'];

/**
 * Markdown pages from the facts of a store, whichever reader wrote them. Nothing in them changes unless the code does
 * (no dates, no commit ids), so they diff cleanly. A repository read by two readers gets each reader's pages for its
 * own code; a page both have (settings, the user interface) holds one part after the other.
 */
export class Pages {
  private readonly used = new Set<string>();
  private readonly projectPages = new Map<string, string>();
  private readonly saved = new Map<string, string>();

  /** `what`: a line on what each thing is, as the store has it (the search table). */
  constructor(private readonly facts: Facts, private readonly outDir: string, private readonly version: string, private readonly what: Map<string, string>,
              private readonly meta: Record<string, string> = {}, private readonly typePages = false) {}

  write(): number {
    const specs = join(this.outDir, 'specs');
    if (existsSync(specs)) rmSync(specs, { recursive: true, force: true });
    for (const name of ExtraPages) rmSync(join(this.outDir, name), { force: true });

    const engines = [...new Set([...this.facts.entities.values()].filter(e => e.kind === 'project').map(e => (e.id.startsWith('dotnet:') ? 'dotnet' : 'js')))].sort();
    if (engines.length === 0) engines.push((this.meta.engine ?? 'js').split('+')[0] === 'dotnet' ? 'dotnet' : 'js');
    const sets: PageSet[] = engines.map(engine => {
      const facts = engines.length === 1 ? this.facts : only(this.facts, engine);
      const g = graph.index(facts);
      const sink: Sink = { out: g.out, into: g.in, projectPages: this.projectPages, slug: (scope, name) => this.slug(scope, name), save: (relative, text) => this.keep(relative, text, engine === 'js' && engines.length > 1) };
      return engine === 'dotnet' ? new DotnetPages(facts, sink, this.what, this.typePages) : new JsPages(facts, sink, this.what);
    });
    let pages = 0;
    for (const s of sets) pages += s.write();
    this.keep('gaps.md', sets.length === 1 ? sets[0].gapsPage() : new JsPages(this.facts, { out: new Map(), into: new Map(), projectPages: this.projectPages, slug: () => '', save: () => {} }, this.what).gapsPage(), false);
    const extra: [string, string][] = [];
    for (const s of sets) for (const x of s.extra) if (!extra.some(e => e[0] === x[0])) extra.push(x);
    extra.sort((a, b) => ExtraPages.indexOf(a[0]) - ExtraPages.indexOf(b[0]));
    this.keep('README.md', this.readme(sets, extra), false);
    for (const [relative, text] of this.saved) {
      const path = join(this.outDir, relative);
      mkdirSync(dirname(path), { recursive: true });
      // The facts are already clean; this is the second lock on the same door.
      writeFileSync(path, redact.text(text, dirname(resolve(this.outDir))).replace(/\r\n/g, '\n'));
    }
    writeFileSync(join(this.outDir, '.gitignore'),
      '# The database is rebuilt from the code by `contexus index`. The Markdown next to it is yours to commit or ignore.\nstore.db\nstore.db-*\nstore.db.tmp*\nparts/\nreading.lock\n' +
      '# Kept on this machine: the states of the code that were read (`contexus revisions`), other services read by `contexus link`.\nversions.db\nversions.db-*\ncache/\n' + IgnoreNeighbours);
    return pages + extra.length;
  }

  /** A page both readers have something for holds the .NET part, then the JavaScript and TypeScript part under its own heading. */
  private keep(relative: string, text: string, second: boolean): void {
    const had = this.saved.get(relative);
    if (had === undefined || !second) { this.saved.set(relative, text); return; }
    this.saved.set(relative, had.replace(/\n*$/, '\n') + '\n---\n\n' + text.replace(/^# (.*)$/m, '# $1: the JavaScript and TypeScript code'));
  }

  /** A file name made only of letters, digits, _ . and -, so a name from the code can never point outside specs/; two names that clean up the same get a short hash to stay apart. */
  private slug(scope: string, name: string): string {
    let s = name.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[_.]+|[_.]+$/g, '');
    if (s.length > 120) s = s.slice(0, 120);
    if (s.length === 0) s = 'unnamed';
    // Names Windows keeps for devices (CON, NUL, COM1...) cannot be file names there.
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s;
    // Compared without case: Windows and macOS would write Order and order to the same file.
    if (this.used.has((scope + s).toLowerCase())) s = `${s}_${sha(name).slice(0, 6)}`;
    this.used.add((scope + s).toLowerCase());
    return s;
  }

  private readme(sets: PageSet[], extra: [string, string][]): string {
    const one = sets.length === 1 ? sets[0] : null;
    const uniq = (xs: string[]) => [...new Set(xs)];
    const l: string[] = ['# Code context', ''];
    l.push(`Facts about this repository, read from the code by ${sets.map(s => s.reads).join(' and ')} and written here so that people and AI coding tools can look things up instead of re-reading the code. Every fact names the file and line it comes from.`, '');
    l.push(`Generated by \`contexus index\` (${one instanceof JsPages ? 'JavaScript and TypeScript, ' : ''}version ${this.version}). Do not edit by hand: run the command again after the code changes.`, '');
    l.push('## What is here', '', '| Path | What it holds |', '|---|---|');
    l.push(...(one ? one.tableRows() : uniq(sets.flatMap(s => s.tableRows())).map((r, i, all) => (all.filter(x => x.startsWith('| `specs/projects/`')).length > 1 && r.startsWith('| `specs/projects/`') ? (i === 0 ? '| `specs/projects/` | One page per project or package: what it references, its types or modules, its routes |' : '') : r)).filter(r => r.length > 0)));
    l.push(sets[0].boundaryRow, sets[0].connectionsRow);
    for (const [file, holds] of extra) l.push(`| \`${file}\` | ${holds} |`);
    if (existsSync(join(this.outDir, 'neighbours.md'))) l.push('| `neighbours.md` | How this repository connects to the other services of the system, and what they offer. Not in git by default |');
    l.push('| `gaps.md` | What could not be resolved, so you know where the context may be incomplete |');
    l.push('| `store.db` | The same facts as a SQLite database (tables `entities`, `edges`, `gaps`), for exact queries. Not in git by default |');
    l.push('', '## How to use it', '', 'The pages are the map; the detail is asked for, one question at a time, so nothing has to be read that was not asked:', '');
    l.push('| To learn | Run |', '|---|---|');
    const how = one ? one.howRows() : sets[0].howRows();
    if (!one) for (const r of sets.slice(1).flatMap(s => s.howRows())) if (!how.some(h => h.split('|')[2] === r.split('|')[2])) how.splice(how.length - 1, 0, r);
    l.push(...how, '');
    l.push('Every command takes `--json`. If `store.db` is not there (it is not kept in git), run `contexus index` once.', '');
    const advice = one ? one.advice() : sets[0].advice();
    if (!one) for (const a of sets.slice(1).flatMap(s => s.advice())) if (!advice.some(x => x.slice(0, 40) === a.slice(0, 40)) && !/^- (Before changing a route|Calls this repository makes)/.test(a)) advice.push(a);
    l.push(...advice, '- Before relying on an answer, check `gaps.md` for the files involved.');
    l.push('', '## Coverage', '');
    for (const s of sets) for (const c of s.coverage()) l.push(c, '');
    const notRead = parse<{ engine: string; why: string }[]>(this.meta.not_read, []);
    for (const n of notRead) l.push(`**Not read: the ${n.engine === 'dotnet' ? 'C# and Visual Basic' : n.engine} code of this repository**, because ${n.why}. Nothing here says anything about that code.`, '');
    l.push('| Kind | Count |', '|---|---|');
    const count = <T,>(xs: T[], key: (x: T) => string) => { const m = new Map<string, number>(); for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1); return [...m.entries()].sort((a, b) => ordinal(a[0], b[0])); };
    for (const [k, n] of count([...this.facts.entities.values()], e => e.kind)) l.push(`| ${k} | ${n} |`);
    l.push('', '| Fact | Count |', '|---|---|');
    for (const [k, n] of count([...this.facts.edges.values()], e => e.rel)) l.push(`| ${k} | ${n} |`);
    l.push('', `Gaps: ${this.facts.gaps.size} (see [gaps.md](gaps.md)).`, '', '## Projects', '');
    sets.forEach((s, i) => { if (i > 0) l.push(''); l.push(...s.projectTable()); });
    return l.join('\n') + '\n';
  }
}

const parse = <T>(s: string | null | undefined, or: T): T => { try { return s ? JSON.parse(s) as T : or; } catch { return or; } };

/** The facts one reader wrote, out of a store put together from several: its rows, and the rows it shares with another reader. */
function only(all: Facts, engine: string): Facts {
  const f = new Facts();
  const has = (e: { engine?: string }) => (e.engine ?? '').split(',').includes(engine);
  for (const e of all.entities.values()) if (has(e)) f.entities.set(e.id, e);
  for (const e of all.edges.values()) if (has(e) && f.entities.has(e.src) && f.entities.has(e.dst)) f.edges.set(e.id, e);
  for (const g of all.gaps.values()) if (has(g)) f.gaps.set(g.id, g);
  for (const [p, h] of all.files) f.files.set(p, h);
  return f;
}
