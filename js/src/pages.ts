import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { Facts, Entity, Edge, ordinal, sha } from './facts.js';
import * as graph from './graph.js';
import * as redact from './redact.js';
import { IgnoreNeighbours } from './linker.js';

/** Markdown pages from the facts. Nothing in them changes unless the code does (no dates, no commit ids), so they diff cleanly. */
export class Pages {
  private readonly out: Map<string, Edge[]>;
  private readonly into: Map<string, Edge[]>;
  private readonly what: Map<string, string>;
  private readonly projectPages = new Map<string, string>();
  private readonly used = new Set<string>();
  private readonly extra: [string, string][] = [];

  /** `what`: a line on what each thing is, as the store has it (the search table). */
  constructor(private readonly facts: Facts, private readonly outDir: string, private readonly version: string, what: Map<string, string>,
              private readonly meta: Record<string, string> = {}, private readonly typePages = false) {
    const g = graph.index(facts);
    this.out = g.out;
    this.into = g.in;
    this.what = what;
  }

  write(): number {
    const specs = join(this.outDir, 'specs');
    if (existsSync(specs)) rmSync(specs, { recursive: true, force: true });
    const projects = [...this.facts.entities.values()].filter(e => e.kind === 'project').sort((a, b) => ordinal(a.name, b.name));
    for (const p of projects) this.projectPages.set(p.id, `specs/projects/${this.slug('projects/', p.name)}.md`);
    for (const p of projects) this.save(this.projectPages.get(p.id)!, this.projectPage(p));
    this.save('gaps.md', this.gapsPage());
    if (this.configPage()) this.extra.push(['config.md', 'Settings: every name set in a .env file or read from the environment, the files that set it, the code that reads it. Values are never copied']);
    if (this.uiPage()) this.extra.push(['ui.md', 'Pages and the routes they answer, and the components each shows']);
    this.save('README.md', this.readme(projects));
    writeFileSync(join(this.outDir, '.gitignore'),
      '# The database is rebuilt from the code by `contexus index`. The Markdown next to it is yours to commit or ignore.\nstore.db\nstore.db-*\nstore.db.tmp*\nreading.lock\n# Kept on this machine: other services read by `contexus link`.\ncache/\n' + IgnoreNeighbours);
    return projects.length + 2 + this.extra.length;
  }

  private Out(id: string, ...rels: string[]): Edge[] { return (this.out.get(id) ?? []).filter(e => rels.includes(e.rel)); }
  private In(id: string, ...rels: string[]): Edge[] { return (this.into.get(id) ?? []).filter(e => rels.includes(e.rel)); }
  private name(id: string): string { return this.facts.entities.get(id)?.name ?? id; }

  private save(relative: string, text: string): void {
    const path = join(this.outDir, relative);
    mkdirSync(dirname(path), { recursive: true });
    // The facts are already clean; this is the second lock on the same door.
    writeFileSync(path, redact.text(text, dirname(resolve(this.outDir))).replace(/\r\n/g, '\n'));
  }

  /** A file name made only of letters, digits, _ . and -, so a name from the code can never point outside specs/. */
  private slug(scope: string, name: string): string {
    let s = name.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[_.]+|[_.]+$/g, '');
    if (s.length > 120) s = s.slice(0, 120);
    if (s.length === 0) s = 'unnamed';
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s;
    if (this.used.has((scope + s).toLowerCase())) s = `${s}_${sha(name).slice(0, 6)}`;
    this.used.add((scope + s).toLowerCase());
    return s;
  }

  private projectPage(p: Entity): string {
    const lines: string[] = [`# Project ${p.name}`, ''];
    if (p.file) lines.push(`- File: \`${p.file}\``);
    if (typeof p.attrs.folder === 'string') lines.push(`- Folder: \`${p.attrs.folder}\``);
    const modules = this.Out(p.id, 'declares').map(e => this.facts.entities.get(e.dst)!).filter(m => m.kind === 'module').sort((a, b) => ordinal(a.name, b.name));
    const langs = [...new Set(modules.map(m => m.attrs.language as string))].sort();
    if (langs.length > 0) lines.push(`- Language: ${langs.join(', ')}`);
    if (Array.isArray(p.attrs.frameworks)) lines.push(`- Frameworks: ${(p.attrs.frameworks as string[]).join(', ')}`);
    if (typeof p.attrs.version === 'string') lines.push(`- Version: ${p.attrs.version}`);
    if (p.attrs.tests === true) lines.push('- Tests: this package holds tests');
    const section = (title: string, list: string[]) => { if (list.length > 0) lines.push('', `## ${title}`, '', ...list); };
    const link = (id: string) => `[${this.name(id)}](${posix.basename(this.projectPages.get(id) ?? '')})`;
    section('Uses these packages of the repository', this.Out(p.id, 'references_project').sort((a, b) => ordinal(this.name(a.dst), this.name(b.dst))).map(e => `- ${link(e.dst)} ${at(e)}`));
    section('Used by', this.In(p.id, 'references_project').sort((a, b) => ordinal(this.name(a.src), this.name(b.src))).map(e => `- ${link(e.src)} ${at(e)}`));
    section('In workspaces', this.In(p.id, 'contains_project').map(e => `- \`${this.facts.entities.get(e.src)?.file}\``));
    section('Dependencies', this.Out(p.id, 'references_package').sort((a, b) => ordinal(this.name(a.dst).toLowerCase(), this.name(b.dst).toLowerCase()))
      .map(e => `- ${this.name(e.dst)} ${e.attrs.version ?? ''}${e.attrs.dev ? ' (development only)' : ''} ${at(e)}`));
    const ways = modules.flatMap(m => this.Out(m.id, 'has_member').map(h => h.dst)).flatMap(id => this.Out(id, 'serves_http').map(e => ({ e, id })));
    if (ways.length > 0) {
      lines.push('', `## Routes served (${new Set(ways.map(w => w.e.attrs.text)).size})`, '', '| Route | Handled by | Where |', '|---|---|---|');
      for (const l of [...new Set(ways.sort((a, b) => ordinal(a.e.file, b.e.file) || (a.e.line ?? 0) - (b.e.line ?? 0))
        .map(w => `| \`${cell(w.e.attrs.text as string)}\` | \`${cell(this.name(w.id))}\` | ${at(w.e)} |`))]) lines.push(l);
    }
    const settings = [...new Set(modules.flatMap(m => [m.id, ...this.Out(m.id, 'has_member').map(h => h.dst), ...this.Out(m.id, 'has_member').flatMap(h => this.Out(h.dst, 'has_member').map(x => x.dst))])
      .flatMap(id => this.Out(id, 'reads_config').map(e => this.name(e.dst))))].sort(ordinal);
    if (settings.length > 0) lines.push('', `## Settings read (${settings.length})`, '', settings.map(s => `\`${s}\``).join(', '));
    if (modules.length > 0) {
      lines.push('', `## Modules (${modules.length})`, '', '| Module | Holds | What it is |', '|---|---|---|');
      for (const m of modules) {
        const members = this.Out(m.id, 'has_member').map(e => this.facts.entities.get(e.dst)!).filter(x => x && !x.attrs.anonymous).sort((a, b) => (a.lineStart ?? 0) - (b.lineStart ?? 0));
        const holds = members.slice(0, 8).map(x => `${x.name}${x.kind === 'function' || x.kind === 'method' ? '()' : ''}`).join(', ') + (members.length > 8 ? `, … (${members.length - 8} more)` : '');
        const said = members.map(x => this.what.get(x.id)).find(w => w && w.length > 0) ?? '';
        lines.push(`| \`${cell(m.name)}\` | ${cell(holds)} | ${cell(said)} |`);
      }
    }
    return lines.join('\n') + '\n';
  }

  private gapsPage(): string {
    const lines = ['# Gaps', '', 'What the reader saw but could not resolve. Where a gap is listed, an answer built from this context may be incomplete, so check the code at that place.', ''];
    if (this.facts.gaps.size === 0) { lines.push('None.'); return lines.join('\n') + '\n'; }
    const groups = new Map<string, typeof list>();
    const list = [...this.facts.gaps.values()];
    for (const g of list) (groups.get(g.reason) ?? groups.set(g.reason, []).get(g.reason)!).push(g);
    for (const reason of [...groups.keys()].sort(ordinal)) {
      const items = groups.get(reason)!.sort((a, b) => ordinal(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
      lines.push(`## ${reason} (${items.length})`, '');
      for (const x of items) {
        const detail = typeof x.attrs.detail === 'string' ? x.attrs.detail : null;
        lines.push(`- \`${x.file ?? ''}${x.line !== null ? ':' + x.line : ''}\`${detail !== null ? `: ${detail}` : ''}`);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  private configPage(): boolean {
    const keys = [...this.facts.entities.values()].filter(e => e.kind === 'config_key').sort((a, b) => ordinal(a.name, b.name));
    if (keys.length === 0) return false;
    const lines = ['# Settings', '', 'Every setting a `.env` file sets or the code reads from the environment (`process.env`, `import.meta.env`, NestJS `ConfigService`). Only names are copied, never values. Before renaming or removing one, check the files that set it and the code that reads it.', ''];
    const files = [...this.facts.entities.values()].filter(e => e.kind === 'config_file').sort((a, b) => ordinal(a.name, b.name));
    if (files.length > 0) {
      lines.push('## Files', '', '| File | Settings | Note |', '|---|---|---|');
      for (const f of files) lines.push(`| \`${f.name}\` | ${this.Out(f.id, 'sets').length} | ${typeof f.attrs.local === 'string' ? f.attrs.local : ''} |`);
      lines.push('');
    }
    lines.push('## Settings', '', '| Setting | Set in | Read by |', '|---|---|---|');
    const sites = (edges: Edge[], other: (e: Edge) => string) => {
      const by = new Map<string, Edge[]>();
      for (const e of edges) (by.get(other(e)) ?? by.set(other(e), []).get(other(e))!).push(e);
      return [...by.keys()].sort((a, b) => ordinal(this.name(a), this.name(b))).slice(0, 6).map(id => `\`${this.name(id)}\` (${[...new Set(by.get(id)!.map(e => `${e.file}:${e.line}`))].slice(0, 3).join(', ')})`).join('; ') + (by.size > 6 ? `; … ${by.size - 6} more` : '');
    };
    for (const k of keys) {
      const set = this.In(k.id, 'sets'), read = this.In(k.id, 'reads_config');
      lines.push(`| \`${cell(k.name)}\` | ${set.length > 0 ? cell(set.map(e => `\`${e.file}:${e.line}\``).join(', ')) : '**no file here sets it**'} | ${read.length > 0 ? cell(sites(read, e => e.src)) : 'nothing reads it'} |`);
    }
    this.save('config.md', lines.join('\n') + '\n');
    return true;
  }

  private uiPage(): boolean {
    const pages = [...this.facts.edges.values()].filter(e => e.rel === 'serves_http' && typeof e.attrs.via === 'string' && (e.attrs.via as string).endsWith('page'));
    const components = [...this.facts.entities.values()].filter(e => e.attrs.component === true);
    if (pages.length === 0 && components.length === 0) return false;
    const lines = ['# UI', '', 'Pages and the routes they answer, and the components of the repository with what shows each. Read from the files and from the JSX.', ''];
    if (pages.length > 0) {
      lines.push('## Pages', '', '| Route | Component | File |', '|---|---|---|');
      for (const l of [...new Set(pages.sort((a, b) => ordinal(a.attrs.text as string, b.attrs.text as string)).map(e => `| \`${cell(e.attrs.text as string)}\` | \`${cell(this.name(e.src))}\` | ${at(e)} |`))]) lines.push(l);
      lines.push('');
    }
    if (components.length > 0) {
      lines.push(`## Components (${components.length})`, '', '| Component | Where | Shown by | Shows |', '|---|---|---|---|');
      for (const c of components.sort((a, b) => ordinal(a.file, b.file) || ordinal(a.name, b.name)).slice(0, 2000)) {
        const by = [...new Set(this.In(c.id, 'renders').map(e => this.name(e.src)))].sort(ordinal);
        const shows = [...new Set(this.Out(c.id, 'renders').map(e => this.name(e.dst)))].sort(ordinal);
        const list = (xs: string[]) => cell(xs.slice(0, 5).map(x => `\`${x}\``).join(', ') + (xs.length > 5 ? `, … ${xs.length - 5} more` : ''));
        lines.push(`| \`${cell(c.name)}\` | \`${c.file}:${c.lineStart}\` | ${list(by)} | ${list(shows)} |`);
      }
    }
    this.save('ui.md', lines.join('\n') + '\n');
    return true;
  }

  private readme(projects: Entity[]): string {
    const l: string[] = ['# Code context', ''];
    l.push('Facts about this repository, read from the code by the TypeScript compiler and written here so that people and AI coding tools can look things up instead of re-reading the code. Every fact names the file and line it comes from.', '');
    l.push(`Generated by \`contexus index\` (JavaScript and TypeScript, version ${this.version}). Do not edit by hand: run the command again after the code changes.`, '');
    l.push('## What is here', '', '| Path | What it holds |', '|---|---|');
    l.push('| `specs/projects/` | One page per package: dependencies, the packages of the repository it uses, its routes, settings and modules |');
    l.push('| `boundary.md`, `boundary.json` | What the repository offers to other services and what it calls outside itself: HTTP routes and calls |');
    l.push('| `connections.md` | Which package of this repository calls which over the network, and which calls nothing here answers |');
    for (const [file, holds] of this.extra) l.push(`| \`${file}\` | ${holds} |`);
    if (existsSync(join(this.outDir, 'neighbours.md'))) l.push('| `neighbours.md` | How this repository connects to the other services of the system, and what they offer. Not in git by default |');
    l.push('| `gaps.md` | What could not be resolved, so you know where the context may be incomplete |');
    l.push('| `store.db` | The same facts as a SQLite database (tables `entities`, `edges`, `gaps`), for exact queries. Not in git by default |');
    l.push('', '## How to use it', '', 'The pages are the map; the detail is asked for, one question at a time, so nothing has to be read that was not asked:', '');
    l.push('| To learn | Run |', '|---|---|');
    l.push('| where something is, from what it does ("place order", "send invoice email") | `contexus find <words>` |');
    l.push('| what happens when a route or a function runs: the calls it makes, the services it calls, the settings it reads, and what picks those up | `contexus flow <route or name>` |');
    l.push('| who calls a function, and from which routes or pages it is reached | `contexus callers <name> [--up]` |');
    l.push('| everything known about one thing, or one part of it | `contexus show <name> [--only "called by"]` |');
    l.push('| the lines of one function | `contexus code <name>` |');
    l.push('| anything else | `contexus sql "<select ...>"` on `store.db` |', '');
    l.push('Every command takes `--json`. If `store.db` is not there (it is not kept in git), run `contexus index` once.', '');
    l.push('- To see how the packages depend on each other and what each holds, open the pages under `specs/projects/`.');
    l.push('- Before changing a route, open `boundary.md` to see what is offered to other services, and `neighbours.md` (written by `contexus link`) to see which service depends on it.');
    l.push('- Calls this repository makes that nothing in it answers are listed in `connections.md`. To follow them into the services that answer them, ask the user where each service is (a git address, or a folder on this machine) and run `contexus link <address or folder>`; for one outside the system (a payment provider), `contexus link --external <host>`. `contexus link --open --json` lists what is still open, with suggestions found on this machine.');
    if (this.extra.some(x => x[0] === 'config.md')) l.push('- Before renaming or removing a setting, open `config.md`: the files that set it and the code that reads it.');
    l.push('- Before relying on an answer, check `gaps.md` for the files involved.');
    l.push('', '## Coverage', '');
    l.push('Read from the code: packages and workspaces (npm, yarn and pnpm workspaces, Nx, Turborepo, Lerna, Rush), modules, classes, functions, methods, imports and who calls what, in TypeScript and JavaScript (ES modules and CommonJS); routes served by Express, Koa (koa-router), Hono, Fastify, NestJS, Next.js (app router and pages router), SvelteKit, Nuxt, Remix, React Router and Medusa; calls out with fetch, axios, Angular HttpClient, jQuery, ky, got, superagent and ofetch, also through the repository\'s own helpers; settings named in `.env` files and read through `process.env`, `import.meta.env` and NestJS `ConfigService`; components and what each shows. Nothing is run, nothing is installed, and the code of the packages the repository depends on is not read: a call into a package is recorded by the package\'s name. Values that look like secrets or personal data are masked, and each masked place is listed in `gaps.md`.', '');
    l.push('Read as ordinary code, without their own rules (listed in `gaps.md` where found): Hapi, React Native, Electron, serverless functions, and the templates of Vue and Svelte files (their `<script>` block is read). Also read: tables from Prisma, TypeORM, Sequelize, Mongoose, Drizzle, Knex, Objection and MikroORM, and from `.sql` scripts and migrations, with the code that changes them (the database itself is never opened); jobs put on BullMQ and Bull queues; events sent and handled; tRPC and ts-rest procedures, NestJS GraphQL resolvers and Next.js server actions. Not read: gRPC and WebSockets, Dockerfiles and other deployment files, and anything decided only when the program runs.', '');
    l.push('| Kind | Count |', '|---|---|');
    const count = <T,>(xs: T[], key: (x: T) => string) => { const m = new Map<string, number>(); for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1); return [...m.entries()].sort((a, b) => ordinal(a[0], b[0])); };
    for (const [k, n] of count([...this.facts.entities.values()], e => e.kind)) l.push(`| ${k} | ${n} |`);
    l.push('', '| Fact | Count |', '|---|---|');
    for (const [k, n] of count([...this.facts.edges.values()], e => e.rel)) l.push(`| ${k} | ${n} |`);
    l.push('', `Gaps: ${this.facts.gaps.size} (see [gaps.md](gaps.md)).`, '', '## Projects', '', '| Project | File | Frameworks | Modules |', '|---|---|---|---|');
    for (const p of projects)
      l.push(`| [${cell(p.name)}](${this.projectPages.get(p.id)}) | ${p.file ? `\`${p.file}\`` : ''} | ${cell(((p.attrs.frameworks as string[] | undefined) ?? []).join(', '))} | ${this.Out(p.id, 'declares').filter(e => this.facts.entities.get(e.dst)?.kind === 'module').length} |`);
    return l.join('\n') + '\n';
  }
}

function at(e: Edge): string { return e.file === null ? '' : `\`${e.file}${e.line !== null ? ':' + e.line : ''}\``; }
function cell(s: string | null | undefined): string { return (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '); }
