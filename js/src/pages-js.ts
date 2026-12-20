// The pages for code the JavaScript and TypeScript reader read: one per package, the settings and the pages and components.
import { posix } from 'node:path';
import { Facts, Entity, Edge, ordinal } from './facts.js';
import { PageSet, Sink, cell } from './pages.js';

function at(e: Edge): string { return e.file === null ? '' : `\`${e.file}${e.line !== null ? ':' + e.line : ''}\``; }

export class JsPages implements PageSet {
  readonly extra: [string, string][] = [];
  readonly projects: Entity[];
  readonly reads = 'the TypeScript compiler';

  constructor(private readonly facts: Facts, private readonly sink: Sink, private readonly what: Map<string, string>) {
    this.projects = [...facts.entities.values()].filter(e => e.kind === 'project').sort((a, b) => ordinal(a.name, b.name));
  }

  private Out(id: string, ...rels: string[]): Edge[] { return (this.sink.out.get(id) ?? []).filter(e => rels.includes(e.rel)); }
  private In(id: string, ...rels: string[]): Edge[] { return (this.sink.into.get(id) ?? []).filter(e => rels.includes(e.rel)); }
  private name(id: string): string { return this.facts.entities.get(id)?.name ?? id; }
  private get projectPages(): Map<string, string> { return this.sink.projectPages; }

  write(): number {
    for (const p of this.projects) this.sink.projectPages.set(p.id, `specs/projects/${this.sink.slug('projects/', p.name)}.md`);
    for (const p of this.projects) this.sink.save(this.sink.projectPages.get(p.id)!, this.projectPage(p));
    const config = this.configPage();
    if (config !== null) { this.sink.save('config.md', config); this.extra.push(['config.md', 'Settings: every name set in a .env file or read from the environment, the files that set it, the code that reads it. Values are never copied']); }
    const ui = this.uiPage();
    if (ui !== null) { this.sink.save('ui.md', ui); this.extra.push(['ui.md', 'Pages and the routes they answer, and the components each shows']); }
    return this.projects.length;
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

  gapsPage(): string {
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

  private configPage(): string | null {
    const keys = [...this.facts.entities.values()].filter(e => e.kind === 'config_key').sort((a, b) => ordinal(a.name, b.name));
    if (keys.length === 0) return null;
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
    return lines.join('\n') + '\n';
  }

  private uiPage(): string | null {
    const pages = [...this.facts.edges.values()].filter(e => e.rel === 'serves_http' && typeof e.attrs.via === 'string' && (e.attrs.via as string).endsWith('page'));
    const components = [...this.facts.entities.values()].filter(e => e.attrs.component === true);
    if (pages.length === 0 && components.length === 0) return null;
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
    return lines.join('\n') + '\n';
  }

  tableRows(): string[] {
    return ['| `specs/projects/` | One page per package: dependencies, the packages of the repository it uses, its routes, settings and modules |'];
  }
  readonly boundaryRow = '| `boundary.md`, `boundary.json` | What the repository offers to other services and what it calls outside itself: HTTP routes and calls |';
  readonly connectionsRow = '| `connections.md` | Which package of this repository calls which over the network, and which calls nothing here answers |';

  howRows(): string[] {
    return [
      '| where something is, from what it does ("place order", "send invoice email") | `contexus find <words>` |',
      '| what happens when a route or a function runs: the calls it makes, the services it calls, the settings it reads, and what picks those up | `contexus flow <route or name>` |',
      '| who calls a function, and from which routes or pages it is reached | `contexus callers <name> [--up]` |',
      '| everything known about one thing, or one part of it | `contexus show <name> [--only "called by"]` |',
      '| the lines of one function | `contexus code <name>` |',
      '| anything else | `contexus sql "<select ...>"` on `store.db` |',
    ];
  }

  advice(): string[] {
    const l: string[] = [];
    l.push('- To see how the packages depend on each other and what each holds, open the pages under `specs/projects/`.');
    l.push('- Before changing a route, open `boundary.md` to see what is offered to other services, and `neighbours.md` (written by `contexus link`) to see which service depends on it.');
    l.push('- Calls this repository makes that nothing in it answers are listed in `connections.md`. To follow them into the services that answer them, ask the user where each service is (a git address, or a folder on this machine) and run `contexus link <address or folder>`; for one outside the system (a payment provider), `contexus link --external <host>`. `contexus link --open --json` lists what is still open, with suggestions found on this machine.');
    if (this.extra.some(x => x[0] === 'config.md')) l.push('- Before renaming or removing a setting, open `config.md`: the files that set it and the code that reads it.');
    return l;
  }

  coverage(): string[] {
    return [
      'Read from the code: packages and workspaces (npm, yarn and pnpm workspaces, Nx, Turborepo, Lerna, Rush), modules, classes, functions, methods, imports and who calls what, in TypeScript and JavaScript (ES modules and CommonJS); routes served by Express, Koa (koa-router), Hono, Fastify, NestJS, Next.js (app router and pages router), SvelteKit, Nuxt, Remix, React Router and Medusa; calls out with fetch, axios, Angular HttpClient, jQuery, ky, got, superagent and ofetch, also through the repository\'s own helpers; settings named in `.env` files and read through `process.env`, `import.meta.env` and NestJS `ConfigService`; components and what each shows. Nothing is run, nothing is installed, and the code of the packages the repository depends on is not read: a call into a package is recorded by the package\'s name. Values that look like secrets or personal data are masked, and each masked place is listed in `gaps.md`.',
      'Read as ordinary code, without their own rules (listed in `gaps.md` where found): Hapi, React Native, Electron, serverless functions, and the templates of Vue and Svelte files (their `<script>` block is read). Also read: tables from Prisma, TypeORM, Sequelize, Mongoose, Drizzle, Knex, Objection and MikroORM, and from `.sql` scripts and migrations, with the code that changes them (the database itself is never opened); jobs put on BullMQ and Bull queues; events sent and handled; tRPC and ts-rest procedures, NestJS GraphQL resolvers and Next.js server actions. Not read: gRPC and WebSockets, Dockerfiles and other deployment files, and anything decided only when the program runs.',
    ];
  }

  projectTable(): string[] {
    const l = ['| Project | File | Frameworks | Modules |', '|---|---|---|---|'];
    for (const p of this.projects)
      l.push(`| [${cell(p.name)}](${this.projectPages.get(p.id)}) | ${p.file ? `\`${p.file}\`` : ''} | ${cell(((p.attrs.frameworks as string[] | undefined) ?? []).join(', '))} | ${this.Out(p.id, 'declares').filter(e => this.facts.entities.get(e.dst)?.kind === 'module').length} |`);
    return l;
  }
}
