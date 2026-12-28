// The pages for code the .NET reader read: one per project (and per type, when asked), the database, the settings,
// dependency injection, the user interface files, and how the code is built and run. Written from the facts alone.
import { posix } from 'node:path';
import { Facts, Entity, Edge, ordinal } from './facts.js';
import { PageSet, Sink, cell } from './pages.js';

const TypeKinds = new Set(['class', 'record', 'struct', 'interface', 'enum', 'delegate', 'module']);
const by = <T>(...keys: ((x: T) => string | number | null | undefined)[]) => (a: T, b: T): number => {
  for (const k of keys) {
    const x = k(a), y = k(b);
    const c = typeof x === 'number' || typeof y === 'number' ? ((x as number | null | undefined) ?? -Infinity) - ((y as number | null | undefined) ?? -Infinity) : ordinal(x as string | null | undefined, y as string | null | undefined);
    if (c !== 0) return c;
  }
  return 0;
};
const distinct = <T>(xs: T[]): T[] => [...new Set(xs)];
const groupBy = <T>(xs: T[], key: (x: T) => string): Map<string, T[]> => { const m = new Map<string, T[]>(); for (const x of xs) (m.get(key(x)) ?? m.set(key(x), []).get(key(x))!).push(x); return m; };
const lower = (s: string) => s.toLowerCase();

export class DotnetPages implements PageSet {
  private readonly pages = new Map<string, string>(); // type id -> page path relative to .ctx
  readonly extra: [string, string][] = [];
  readonly projects: Entity[];

  constructor(private readonly facts: Facts, private readonly sink: Sink, private readonly what: Map<string, string>, private readonly typePages: boolean) {
    this.projects = [...facts.entities.values()].filter(e => e.kind === 'project').sort(by(e => e.name));
  }

  private Out(id: string, rel: string): Edge[] { return (this.sink.out.get(id) ?? []).filter(e => e.rel === rel); }
  private In(id: string, rel: string): Edge[] { return (this.sink.into.get(id) ?? []).filter(e => e.rel === rel); }
  private ent(id: string): Entity { return this.facts.entities.get(id)!; }

  write(): number {
    // Pages are assigned first, so every page can link to every other.
    const topTypes: [Entity, Entity][] = [];
    for (const p of this.projects) {
      const folder = this.sink.slug('projects/', p.name);
      this.sink.projectPages.set(p.id, `specs/projects/${folder}.md`);
      for (const t of this.Out(p.id, 'declares').map(e => this.ent(e.dst)).sort(by(t => t.name))) {
        if (!this.typePages) continue;
        this.pages.set(t.id, `specs/types/${folder}/${this.sink.slug(`types/${folder}/`, t.name)}.md`);
        topTypes.push([p, t]);
      }
    }
    for (const p of this.projects) this.sink.save(this.sink.projectPages.get(p.id)!, this.projectPage(p));
    for (const [, t] of topTypes) this.sink.save(this.pages.get(t.id)!, this.typePage(t, this.pages.get(t.id)!));
    this.extraPages();
    return this.projects.length + topTypes.length;
  }

  // ---------------------------------------------------------------- helpers

  private where(e: Entity): string { return e.file === null ? '' : (e.lineEnd ?? 0) > (e.lineStart ?? 0) ? `\`${e.file}:${e.lineStart}-${e.lineEnd}\`` : `\`${e.file}:${e.lineStart ?? ''}\``; }
  private at(e: Edge): string { return e.file === null ? '' : `\`${e.file}:${e.line ?? ''}\``; }
  private text(e: Entity, key: string): string | null { const v = e.attrs[key]; return typeof v === 'string' ? v : null; }
  private list(e: Entity, key: string): string[] { const v = e.attrs[key]; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; }
  private val(e: Edge, key: string): string { const v = e.attrs[key]; return v === undefined || v === null ? '' : String(v); }

  /** The page a type or member lives on: its own, or its outermost containing type's. */
  private pageOf(id: string): string | null {
    for (let cur = id, n = 0; n < 64; n++) {
      const page = this.pages.get(cur);
      if (page) return page;
      const parent = this.In(cur, 'has_member')[0];
      if (!parent) return null;
      cur = parent.src;
    }
    return null;
  }

  /** The name without its namespace: the link or the file next to it says which one is meant. Things from packages keep their full name, because there is no page to look them up on. */
  private shortName(e: Entity): string {
    if (e.kind === 'external') return e.name;
    const parent = this.In(e.id, 'has_member')[0];
    const owner = parent ? this.facts.entities.get(parent.src) : undefined;
    if (owner && e.name.startsWith(owner.name + '.')) return this.shortName(owner) + e.name.slice(owner.name.length);
    const ns = this.text(e, 'namespace');
    return ns !== null && ns.length > 0 && e.name.startsWith(ns + '.') ? e.name.slice(ns.length + 1) : e.name;
  }

  /** A name, linked to its page when it has one. */
  private link(id: string, fromPage: string): string {
    const e = this.facts.entities.get(id);
    if (!e) return `\`${id}\``;
    const page = this.sink.projectPages.get(id) ?? this.pageOf(id);
    if (page === null || page === undefined || page === fromPage) return `\`${this.shortName(e)}\``;
    // A page at the top of .ctx/ (data.md) links with the path as it is.
    const dir = posix.dirname(fromPage);
    const rel = dir !== '.' && dir.length > 0 ? posix.relative(dir, page) : page;
    return `[\`${this.shortName(e)}\`](${rel})`;
  }

  // ---------------------------------------------------------------- pages

  private projectPage(p: Entity): string {
    const page = this.sink.projectPages.get(p.id)!;
    const l: string[] = [`# Project ${p.name}`, ''];
    l.push(`- File: \`${p.file ?? ''}\``);
    l.push(`- Language: ${this.text(p, 'language') ?? ''}`);
    const tfms = this.list(p, 'target_frameworks');
    if (tfms.length > 0) l.push(`- Target frameworks: ${tfms.join(', ')}`);
    if (this.text(p, 'sdk') !== null) l.push(`- SDK: ${this.text(p, 'sdk')}`);
    if (this.text(p, 'output_type') !== null) l.push(`- Output: ${this.text(p, 'output_type')}`);
    if (this.text(p, 'assembly') !== null) l.push(`- Assembly: ${this.text(p, 'assembly')}`);
    const load = this.text(p, 'load');
    l.push(load === 'msbuild' ? '- Read: fully, the way the build sees it'
      : load === 'not read' ? '- Read: **not read** (see [gaps](../../gaps.md))'
      : load === 'loose' ? '- Read: **source files that belong to no project**, read together without any packages, so names from other libraries are unresolved (see [gaps](../../gaps.md))'
      : '- Read: **from the project file and source files**. The build could not load this project on the machine that wrote this page, so it was read without it; what was and was not resolved is in [gaps](../../gaps.md)');
    if (typeof p.attrs.compile_errors === 'number') l.push(`- Compile errors while reading: ${p.attrs.compile_errors}`);

    const section = (title: string, lines: string[]) => { if (lines.length > 0) l.push('', `## ${title}`, '', ...lines); };
    const file = (id: string) => posix.basename(this.sink.projectPages.get(id) ?? '');
    section('References these projects', this.Out(p.id, 'references_project').sort(by(e => this.ent(e.dst).name)).map(e => `- [${this.ent(e.dst).name}](${file(e.dst)}) ${this.at(e)}`));
    section('Referenced by', this.In(p.id, 'references_project').sort(by(e => this.ent(e.src).name)).map(e => `- [${this.ent(e.src).name}](${file(e.src)}) ${this.at(e)}`));
    section('In solutions', this.In(p.id, 'contains_project').sort(by(e => e.src)).map(e => `- \`${this.ent(e.src).file ?? ''}\``));
    section('Packages', this.Out(p.id, 'references_package').sort(by(e => lower(this.ent(e.dst).name), e => this.ent(e.dst).name))
      .map(e => `- ${this.ent(e.dst).name} ${e.attrs.version ?? '(version not stated)'} ${this.at(e)}`));
    const refs = this.list(p, 'assembly_references');
    if (refs.length > 0) section('Assembly references', refs.map(r => `- ${r}`));

    const types = this.Out(p.id, 'declares').map(e => this.ent(e.dst)).sort(by(t => t.name, t => t.id));
    if (types.length > 0) {
      l.push('', `## Types (${types.length})`, '', '| Type | Kind | Where | What it is |', '|---|---|---|---|');
      for (const t of types) l.push(`| ${this.link(t.id, page)} | ${t.kind} | ${this.where(t)} | ${cell(this.what.get(t.id))} |`);
    }
    return l.join('\n') + '\n';
  }

  private typePage(t: Entity, page: string): string {
    const l: string[] = [];
    this.typeBody(l, t, page, '#');
    return l.join('\n') + '\n';
  }

  private typeBody(l: string[], t: Entity, page: string, h: string): void {
    l.push(`${h} ${t.kind} ${t.name}`, '');
    l.push(`- Where: ${this.where(t)}`);
    const files = this.list(t, 'declared_in');
    if (files.length > 1) l.push(`- Declared across: ${files.map(f => `\`${f}\``).join(', ')}`);
    if (this.text(t, 'project') !== null) l.push(`- Project: ${this.text(t, 'project')}`);
    const mods = [this.text(t, 'accessibility'), ...this.list(t, 'modifiers')].filter(m => m !== null && m.length > 0);
    l.push(`- Declared: ${mods.join(' ')}`);
    const base = this.Out(t.id, 'inherits')[0];
    if (base) l.push(`- Inherits: ${this.link(base.dst, page)}`);
    const ifaces = this.Out(t.id, 'implements').sort(by(e => this.ent(e.dst).name));
    if (ifaces.length > 0) l.push(`- Implements: ${ifaces.map(e => this.link(e.dst, page)).join(', ')}`);
    const attrs = this.list(t, 'attributes');
    if (attrs.length > 0) l.push(`- Attributes: ${attrs.map(a => `\`[${a}]\``).join(', ')}`);
    if (this.text(t, 'signature') !== null) l.push(`- Signature: \`${this.text(t, 'signature')}\``);
    if (this.text(t, 'summary') !== null) l.push('', `> ${this.text(t, 'summary')}`);

    for (const r of this.Out(t.id, 'registered_as').sort(by(e => e.file, e => e.line)))
      l.push(`- Registered for dependency injection: ${r.dst === t.id ? 'as itself' : 'as ' + this.link(r.dst, page)}, ${this.val(r, 'lifetime')} (${this.at(r)})`);
    for (const r of this.In(t.id, 'registered_as').filter(e => e.src !== t.id).sort(by(e => e.file, e => e.line)))
      l.push(`- Handed out when asked for: ${this.link(r.src, page)}, ${this.val(r, 'lifetime')} (${this.at(r)})`);
    for (const m of this.Out(t.id, 'maps_to').sort(by(e => e.dst)))
      l.push(`- Stored in table: \`${this.ent(m.dst).name}\` (${this.at(m)}; see [data](../../../data.md))`);
    for (const bound of this.Out(t.id, 'binds_config').sort(by(e => e.dst)))
      l.push(`- Filled from the settings under: \`${this.ent(bound.dst).name}\` (${this.at(bound)})`);
    if (this.text(t, 'migration') !== null) l.push(`- Migration: \`${this.text(t, 'migration')}\``);
    this.refs(l, 'Shown by the views', [...this.In(t.id, 'uses_model'), ...this.In(t.id, 'code_behind')], page);
    this.refs(l, 'Asked for by the views', this.In(t.id, 'injects'), page);
    this.refs(l, 'Inherited by', this.In(t.id, 'inherits'), page);
    this.refs(l, 'Implemented by', this.In(t.id, 'implements'), page);
    this.refs(l, 'Created at', this.In(t.id, 'creates'), page);
    this.refs(l, 'Used as a type by', this.In(t.id, 'uses_type'), page);

    const members = this.Out(t.id, 'has_member').map(e => this.ent(e.dst)).sort(by(m => m.lineStart, m => m.name));
    const own = members.filter(m => !TypeKinds.has(m.kind));
    if (own.length > 0) {
      l.push('', `${h}# Members`, '');
      for (const m of own) this.member(l, m, page);
    }
    for (const nested of members.filter(m => TypeKinds.has(m.kind))) {
      l.push('');
      this.typeBody(l, nested, page, h + '#');
    }
  }

  private member(l: string[], m: Entity, page: string): void {
    const text = m.kind === 'enum_member' ? `${m.name.split('.').pop()} = ${this.text(m, 'value') ?? ''}` : this.text(m, 'signature') ?? m.name;
    const mods = [m.kind, m.kind === 'enum_member' ? null : this.text(m, 'accessibility'), ...this.list(m, 'modifiers')].filter(x => x !== null && x.length > 0);
    l.push(`- \`${text}\` (${mods.join(', ')}) ${this.where(m)}`);
    if (this.text(m, 'summary') !== null) l.push(`  - ${this.text(m, 'summary')}`);
    const attrs = this.list(m, 'attributes');
    if (attrs.length > 0) l.push(`  - attributes: ${attrs.map(a => `\`[${a}]\``).join(', ')}`);
    const sub = (label: string, items: string[]) => { if (items.length > 0) l.push(`  - ${label}: ${items.join('; ')}`); };
    const O = (...rels: string[]) => rels.flatMap(r => this.Out(m.id, r));
    const I = (...rels: string[]) => rels.flatMap(r => this.In(m.id, r));
    // By name: the order the reader met them in is not kept in the store, and says nothing.
    const named = (edges: Edge[], other: (e: Edge) => string) => edges.slice().sort(by(e => this.name(other(e)), e => other(e))).map(e => this.link(other(e), page));
    sub('implements', named(O('implements'), e => e.dst));
    sub('overrides', named(O('overrides'), e => e.dst));
    sub('implemented by', named(I('implements'), e => e.src));
    sub('overridden by', named(I('overrides'), e => e.src));
    sub('serves', this.grouped(O('serves_http', 'serves_grpc', 'serves_wcf'), e => e.dst, page, true));
    sub('consumes', this.grouped(O('consumes'), e => e.dst, page, true));
    sub('calls over the network', this.grouped(O('calls_http', 'calls_grpc', 'calls_wcf'), e => e.dst, page, true));
    sub('publishes', this.grouped(O('publishes'), e => e.dst, page, true));
    sub('reads tables', this.grouped(O('reads_table'), e => e.dst, page, true));
    sub('writes tables', this.grouped(O('writes_table', 'migrates'), e => e.dst, page, true));
    sub('calls stored procedures', this.grouped(O('calls_procedure'), e => e.dst, page, true));
    sub('reads settings', this.grouped(O('reads_config'), e => e.dst, page, true));
    sub('shows the view', this.grouped(O('renders'), e => e.dst, page, true));
    sub('linked from the views', this.grouped(I('links_to'), e => e.src, page, false));
    sub('when called, runs (by the registrations)', O('resolves_to').sort(by(e => e.dst)).map(e => `${this.link(e.dst, page)}: ${this.val(e, 'via')}`));
    sub('calls', this.grouped(O('calls', 'references'), e => e.dst, page, true));
    sub('creates', this.grouped(O('creates'), e => e.dst, page, true));
    sub('reads or writes', this.grouped(O('uses'), e => e.dst, page, true));
    sub('called by', this.grouped(I('calls', 'references'), e => e.src, page, false));
    sub('read or written by', this.grouped(I('uses'), e => e.src, page, false));
    // Code that holds the interface calls the interface's member, not this one: those callers reach here too.
    for (const via of O('implements', 'overrides').sort(by(e => e.dst)))
      sub(`called through ${this.link(via.dst, page)} by`, this.grouped([...this.In(via.dst, 'calls'), ...this.In(via.dst, 'references')], e => e.src, page, false));
  }

  /** One entry per other entity, with every line where the fact holds. */
  private grouped(edges: Edge[], other: (e: Edge) => string, page: string, lineOnly: boolean): string[] {
    const groups = groupBy(edges, other);
    const name = (id: string) => { const e = this.facts.entities.get(id); return e ? this.shortName(e) : id; };
    return [...groups.keys()].sort(by<string>(k => name(k), k => k)).map(k => {
      const sites = groups.get(k)!.slice().sort(by(e => e.file, e => e.line));
      const where = lineOnly ? 'line ' + distinct(sites.map(e => e.line ?? '')).join(', ')
        : [...groupBy(sites, e => e.file ?? '').entries()].map(([f, es]) => `\`${f}:${distinct(es.map(e => e.line ?? '')).join(',')}\``).join(', ');
      return `${this.link(k, page)} (${where})`;
    });
  }

  private refs(l: string[], label: string, edges: Edge[], page: string): void {
    const list = this.grouped(edges, e => e.src, page, false);
    if (list.length > 0) l.push(`- ${label}: ${list.join('; ')}`);
  }

  // ---------------------------------------------------------------- the pages about what surrounds the classes

  private cells(...cells: (string | null)[]): string { return '| ' + cells.map(c => cell(c)).join(' | ') + ' |'; }
  private name(id: string): string { const e = this.facts.entities.get(id); return e ? this.shortName(e) : id; }
  private join(items: string[], max = 12): string { const list = distinct(items); return list.slice(0, max).join(', ') + (list.length > max ? `, … (${list.length} in all)` : ''); }
  private kind(kind: string): Entity[] { return [...this.facts.entities.values()].filter(e => e.kind === kind).sort(by(e => e.name, e => e.id)); }
  private sites(edges: Edge[], page: string, other: (e: Edge) => string): string { return this.join(this.grouped(edges, other, page, false), 8); }

  private extraPages(): void {
    const page = (file: string, holds: string, text: string | null) => { if (text !== null) { this.sink.save(file, text); this.extra.push([file, holds]); } };
    page('data.md', 'Database tables, the classes stored in them, who reads and writes each, migrations', this.dataPage());
    page('config.md', 'Settings: every key, the files that set it, the code that reads it. Secret values are masked', this.configPage());
    page('wiring.md', 'Dependency injection: which class is handed out for which interface, and for how long it lives', this.wiringPage());
    page('ui.md', 'Razor, Blazor and Web Forms files: their routes, models and what they include', this.uiPage());
    page('infra.md', 'How the code is built and run: Dockerfiles, compose, Kubernetes, pipelines, cloud templates', this.infraPage());
  }

  private dataPage(): string | null {
    const tables = this.kind('db_table');
    const procedures = this.kind('db_procedure');
    const migrations = [...this.facts.entities.values()].filter(e => 'migration' in e.attrs).sort(by(e => this.text(e, 'migration'), e => e.id));
    if (tables.length === 0 && procedures.length === 0 && migrations.length === 0) return null;
    const page = 'data.md';
    const l: string[] = ['# Data', ''];
    l.push('The database as the code describes it: tables from the Entity Framework model and its migrations, and from SQL written out in the code (Dapper, commands). Nothing here comes from a database: no connection is made and no rows are read. SQL text itself is not copied, only the tables it names.', '');
    if (tables.length > 0) {
      l.push(`## Tables (${tables.length})`, '');
      for (const t of tables) {
        l.push(`### ${t.name}`, '');
        if (this.text(t, 'schema') !== null) l.push(`- Schema: ${this.text(t, 'schema')}`);
        const maps = this.In(t.id, 'maps_to').sort(by(e => e.src));
        if (maps.length > 0)
          l.push('- Class: ' + maps.map(e => this.link(e.src, page) + (typeof e.attrs.context === 'string' ? ` (\`${e.attrs.context}.${this.val(e, 'property')}\`, ${this.at(e)})` : ` (${this.at(e)})`)).join('; '));
        else l.push(t.provenance === 'inferred' ? '- Class: used as a table, but no mapping was found for it' : '- Class: none found; the table is named in SQL or in a migration');
        const columns = this.list(t, 'columns');
        if (columns.length > 0) l.push('- Columns: ' + columns.map(c => `\`${c}\``).join(', '));
        const relations = maps.flatMap(m => this.Out(m.src, 'relates_to')).sort(by(e => e.dst));
        if (relations.length > 0)
          l.push('- Related to: ' + distinct(relations.map(e => `${e.attrs.kind === 'many' ? 'many' : 'one'} ${this.link(e.dst, page)} (\`${this.val(e, 'property')}\`)`)).join('; '));
        if (this.In(t.id, 'reads_table').length > 0) l.push('- Read by: ' + this.sites(this.In(t.id, 'reads_table'), page, e => e.src));
        if (this.In(t.id, 'writes_table').length > 0) l.push('- Written by: ' + this.sites(this.In(t.id, 'writes_table'), page, e => e.src));
        if (this.In(t.id, 'migrates').length > 0)
          l.push('- Migrations: ' + this.join(this.In(t.id, 'migrates').sort(by(e => e.file, e => e.line)).map(e => `${this.val(e, 'change')} it at ${this.at(e)}`), 10));
        l.push('');
      }
    }
    if (procedures.length > 0) {
      l.push(`## Stored procedures called (${procedures.length})`, '');
      for (const p of procedures) l.push(`- \`${p.name}\`: called by ${this.sites(this.In(p.id, 'calls_procedure'), page, e => e.src)}`);
      l.push('');
    }
    if (migrations.length > 0) {
      l.push(`## Migrations (${migrations.length})`, '', 'In the order of their ids.', '');
      for (const m of migrations) l.push(`- \`${this.text(m, 'migration') ?? ''}\`: ${this.link(m.id, page)} ${this.where(m)}`);
    }
    return l.join('\n') + '\n';
  }

  private setText(e: Edge): string {
    const value = typeof e.attrs.value === 'string' ? e.attrs.value : null;
    const from = typeof e.attrs.from === 'string' ? e.attrs.from : null;
    const what = from !== null ? ` (from ${from})` : value === null ? '' : value.length === 0 ? ' = (empty)' : ` = \`${value.replace(/`/g, "'")}\``;
    return `${this.at(e)}${what}`;
  }

  private configPage(): string | null {
    const keys = this.kind('config_key');
    if (keys.length === 0) return null;
    const page = 'config.md';
    const l: string[] = ['# Settings', ''];
    l.push('Every setting the repository names: where it is set (appsettings, web.config, environment files, launch settings, compose and Kubernetes files) and which code reads it. A value is shown when it is not a secret; passwords, keys, tokens and the secret part of a connection string are replaced by `[masked]`, and what a Kubernetes secret holds is never read.', '');
    const files = this.kind('config_file');
    if (files.length > 0) {
      l.push('## Settings files', '', '| File | Kind | For | Keys |', '|---|---|---|---|');
      for (const f of files) l.push(this.cells(`\`${f.name}\``, this.text(f, 'format'), this.text(f, 'environment') ?? 'every environment', String(new Set(this.Out(f.id, 'sets').map(e => e.dst)).size)));
      l.push('');
    }
    const isSet = new Set(keys.filter(k => this.In(k.id, 'sets').length > 0).map(k => lower(k.name)));
    const read = keys.filter(k => this.In(k.id, 'reads_config').length > 0 || this.In(k.id, 'binds_config').length > 0);
    const setNames = [...isSet];
    const unset = read.filter(k => this.In(k.id, 'sets').length === 0 && !setNames.some(n => n.startsWith(lower(k.name) + ':')));
    l.push(`## Settings the code reads (${read.length})`, '');
    if (read.length === 0) l.push('None found: the code does not read a setting by a name written out in it.', '');
    for (const k of read) {
      l.push(`- \`${k.name}\``);
      if (this.In(k.id, 'reads_config').length > 0) l.push('  - read by: ' + this.sites(this.In(k.id, 'reads_config'), page, e => e.src));
      if (this.In(k.id, 'binds_config').length > 0) l.push('  - fills the class: ' + this.sites(this.In(k.id, 'binds_config'), page, e => e.src));
      const sets = this.In(k.id, 'sets').sort(by(e => e.file, e => e.line));
      if (sets.length > 0) l.push('  - set in: ' + this.join(sets.map(e => this.setText(e)), 8));
    }
    if (unset.length > 0) {
      l.push('', `## Read by the code but set in no file here (${unset.length})`, '');
      l.push('These come from somewhere this repository does not show: the machine\'s environment, a secret store, a deployment system.', '');
      for (const k of unset) l.push(`- \`${k.name}\``);
    }
    const readIds = new Set(read.map(k => k.id));
    const others = keys.filter(k => !readIds.has(k.id) && this.In(k.id, 'sets').length > 0);
    if (others.length > 0) {
      l.push('', `## Other settings in the files (${others.length})`, '');
      l.push('Set in a file; no code here reads them by this exact name (a library may, or a class filled from the section above them).', '');
      for (const k of others.slice(0, 600)) l.push(`- \`${k.name}\`: ${this.join(this.In(k.id, 'sets').sort(by(e => e.file, e => e.line)).map(e => this.setText(e)), 6)}`);
      if (others.length > 600) l.push(`- … and ${others.length - 600} more, all in \`store.db\``);
    }
    return l.join('\n') + '\n';
  }

  private wiringPage(): string | null {
    const edges = [...this.facts.edges.values()].filter(e => e.rel === 'registered_as');
    if (edges.length === 0) return null;
    const page = 'wiring.md';
    const l: string[] = ['# Wiring', ''];
    l.push('Dependency injection as the code registers it: when a class asks for the type on the left, it is handed the class on the right. Registrations made by a library call (`AddControllers`, `AddMediatR`) or by scanning an assembly are not listed; scanning is noted in [gaps](gaps.md).', '');
    l.push('| Asked for | Handed out | Lives | Registered at | In |', '|---|---|---|---|---|');
    for (const e of edges.slice().sort(by(e => this.name(e.dst), e => this.name(e.src), e => e.file, e => e.line)))
      l.push(`| ${this.link(e.dst, page)} | ${e.src === e.dst ? 'itself' : this.link(e.src, page)}${typeof e.attrs.how === 'string' ? ` (${cell(e.attrs.how)})` : ''} | ${this.val(e, 'lifetime')} | ${this.at(e)} | \`${cell(typeof e.attrs.in === 'string' ? e.attrs.in : '')}\` |`);
    const several = [...groupBy(edges.filter(e => e.src !== e.dst && e.attrs.behaviour === undefined), e => e.dst).entries()].filter(([, g]) => new Set(g.map(e => e.src)).size > 1).sort(by(([k]) => this.name(k), ([k]) => k));
    if (several.length > 0) {
      l.push('', '## Asked-for types with more than one class registered', '');
      l.push('Which one is used depends on the order and the conditions of the registrations: read the code at the places named above.', '');
      for (const [k, g] of several) l.push(`- ${this.link(k, page)}: ${distinct(g.slice().sort(by(e => e.file, e => e.line, e => e.src)).map(e => this.link(e.src, page))).join(', ')}`);
    }
    return l.join('\n') + '\n';
  }

  private uiPage(): string | null {
    const views = this.kind('view');
    if (views.length === 0) return null;
    const page = 'ui.md';
    const l: string[] = ['# User interface files', ''];
    l.push('Razor pages and views, Blazor components and Web Forms files, with what ties each to the code: its route, its model, the services it asks for, the files it includes, the actions it links to, the action that shows it. C# written inside these files (a Blazor `@code` block, Razor expressions) is read too: what it calls in this repository is listed as `calls`. The exception is a `.cshtml` file of an old ASP.NET MVC 5 project, which is read for its model and links only.', '');
    const servedIn = groupBy([...this.facts.edges.values()].filter(e => e.rel === 'serves_http' && e.file !== null), e => e.file!);
    const groups = groupBy(views, v => this.text(v, 'type') ?? 'view');
    for (const key of [...groups.keys()].sort(ordinal)) {
      const g = groups.get(key)!;
      l.push(`## ${key} (${g.length})`, '');
      for (const v of g) {
        const parts: string[] = [];
        const routes = distinct((servedIn.get(v.name) ?? []).map(e => (typeof e.attrs.text === 'string' ? e.attrs.text : null)).filter((t): t is string => t !== null)).sort(ordinal);
        if (routes.length > 0) parts.push('route ' + routes.map(r => `\`${r}\``).join(', '));
        const add = (label: string, rel: string, incoming = false, own = false) => {
          const ids = distinct(incoming ? this.In(v.id, rel).map(e => e.src) : this.Out(v.id, rel).map(e => e.dst)).filter(id => !own || this.facts.entities.get(id)?.kind !== 'external');
          if (ids.length > 0) parts.push(`${label} ${this.join(ids.map(id => this.link(id, page)).sort(ordinal), 8)}`);
        };
        add('model', 'uses_model');
        if (this.text(v, 'model') !== null) parts.push(`model \`${this.text(v, 'model')}\``);
        add('code in', 'code_behind');
        add('inherits', 'inherits');
        add('asks for', 'injects');
        add('includes', 'includes');
        add('links to', 'links_to');
        add('calls', 'calls', false, true);
        add('calls over HTTP', 'calls_http');
        add('shown by', 'renders', true);
        add('included by', 'includes', true);
        l.push(`- \`${v.name}\`${parts.length > 0 ? ': ' + parts.join('; ') : ''}`);
      }
      l.push('');
    }
    return l.join('\n') + '\n';
  }

  private infraPage(): string | null {
    const kinds = ['dockerfile', 'compose_service', 'k8s_resource', 'pipeline', 'cloud_resource', 'cloud_template', 'app_part'];
    if (![...this.facts.entities.values()].some(e => kinds.includes(e.kind))) return null;
    const page = 'infra.md';
    const l: string[] = ['# Build and run', ''];
    l.push('How the code is packaged, started and deployed, read from the files in the repository. Images, ports and names are kept; the values of settings are on the [settings page](config.md), with secrets masked.', '');
    const attr = (e: Entity, key: string): string => { const v = e.attrs[key]; return typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : ''; };
    // In the order the file has them.
    const targets = (e: Entity, rel: string) => distinct(this.Out(e.id, rel).sort(by(x => x.file, x => x.line)).map(x => this.link(x.dst, page))).join(', ');
    const settings = (e: Entity) => this.join(this.Out(e.id, 'sets').map(x => `\`${this.name(x.dst)}\``).sort(ordinal), 15);

    const parts = this.kind('app_part');
    if (parts.length > 0) {
      l.push('## Parts of the application, as its app host declares them', '');
      l.push('| Name | Kind | Project | Is given (WithReference) | Only waits for (WaitFor) | Declared at |', '|---|---|---|---|---|---|');
      for (const p of parts)
        l.push(this.cells(`\`${p.name}\``, attr(p, 'type'), targets(p, 'runs'), targets(p, 'uses_resource'),
          distinct(this.Out(p.id, 'waits_for').sort(by(x => x.file, x => x.line)).filter(x => !this.Out(p.id, 'uses_resource').some(u => u.dst === x.dst)).map(x => this.link(x.dst, page))).join(', '), this.where(p)));
      l.push('');
    }
    const dockerfiles = this.kind('dockerfile');
    if (dockerfiles.length > 0) {
      l.push('## Dockerfiles', '', '| File | Runs project | Base images | Ports | Starts with |', '|---|---|---|---|---|');
      for (const d of dockerfiles) l.push(this.cells(`\`${d.name}\``, targets(d, 'packages'), attr(d, 'base_images'), attr(d, 'exposes'), attr(d, 'starts')));
      l.push('');
    }
    const services = this.kind('compose_service');
    if (services.length > 0) {
      l.push('## Compose services', '', '| Service | File | Image or build | Ports | Depends on | Settings given |', '|---|---|---|---|---|---|');
      for (const s of services)
        l.push(this.cells(`\`${s.name}\``, s.file === null ? '' : `\`${s.file}\``,
          [attr(s, 'image').length > 0 ? 'image ' + attr(s, 'image') : '', this.Out(s.id, 'builds').length > 0 ? 'built from ' + targets(s, 'builds') : attr(s, 'build'),
            attr(s, 'build_context').length > 0 ? 'context ' + attr(s, 'build_context') : ''].filter(x => x.length > 0).join('; '),
          attr(s, 'ports'), targets(s, 'depends_on'), settings(s)));
      l.push('');
    }
    const k8s = this.kind('k8s_resource');
    if (k8s.length > 0) {
      l.push('## Kubernetes', '', '| Resource | File | Images | Ports | Settings given |', '|---|---|---|---|---|');
      for (const r of k8s) l.push(this.cells(`\`${r.name}\``, this.where(r), attr(r, 'images'), attr(r, 'ports'), settings(r)));
      l.push('');
    }
    const pipelines = this.kind('pipeline');
    if (pipelines.length > 0) {
      l.push('## Pipelines', '');
      for (const p of pipelines) {
        l.push(`### ${p.name}`, '');
        l.push(`- File: \`${p.file ?? ''}\` (${attr(p, 'type')})`);
        if (attr(p, 'triggers').length > 0) l.push(`- Started by: ${attr(p, 'triggers')}`);
        if (attr(p, 'jobs').length > 0) l.push(`- Jobs: ${attr(p, 'jobs')}`);
        if (attr(p, 'runs_on').length > 0) l.push(`- Runs on: ${attr(p, 'runs_on')}`);
        const uses = this.list(p, 'uses');
        if (uses.length > 0) l.push('- Uses: ' + this.join(uses.map(u => `\`${u}\``), 20));
        const commands = this.list(p, 'dotnet_commands');
        if (commands.length > 0) l.push('- .NET commands: ' + commands.map(c => `\`${c.replace(/`/g, "'")}\``).join('; '));
        l.push('');
      }
    }
    const cloud = this.kind('cloud_resource');
    if (cloud.length > 0) {
      l.push('## Cloud resources (Bicep, Terraform)', '', '| Name | Type | Declared at |', '|---|---|---|');
      for (const c of cloud.slice().sort(by(c => c.file, c => c.lineStart))) l.push(this.cells(`\`${c.name}\``, attr(c, 'type'), this.where(c)));
      for (const t of this.kind('cloud_template')) l.push('', `Parameters of \`${t.name}\`: ${this.join(this.list(t, 'parameters').map(p => `\`${p}\``), 40)}`);
    }
    return l.join('\n') + '\n';
  }

  gapsPage(): string {
    const l = ['# Gaps', '', 'What the reader saw but could not resolve. Where a gap is listed, an answer built from this context may be incomplete, so check the code at that place.', ''];
    if (this.facts.gaps.size === 0) { l.push('None.'); return l.join('\n') + '\n'; }
    const groups = groupBy([...this.facts.gaps.values()], g => g.reason);
    for (const reason of [...groups.keys()].sort(ordinal)) {
      const items = groups.get(reason)!.slice().sort(by(x => x.file, x => x.line));
      l.push(`## ${reason} (${items.length})`, '');
      for (const x of items) l.push(`- \`${x.file ?? ''}:${x.line ?? ''}\`${typeof x.attrs.detail === 'string' ? `: ${x.attrs.detail}` : ''}`);
      l.push('');
    }
    return l.join('\n') + '\n';
  }

  /** What this reader read, for the page that says what is here. */
  readonly reads = 'the .NET compiler (Roslyn)';
  readonly boundaryRow = '| `boundary.md`, `boundary.json` | What the repository offers to other services and what it calls outside itself: HTTP routes, messages, queues, gRPC |';
  readonly connectionsRow = '| `connections.md` | Which project of this repository calls which over the network, and which calls nothing here answers |';

  tableRows(): string[] {
    const rows = ['| `specs/projects/` | One page per project: target framework, project and package references, its types |'];
    if (this.typePages) rows.push('| `specs/types/<project>/` | One page per type: members with signatures, what each calls, who calls it |');
    return rows;
  }

  howRows(): string[] {
    return [
      '| where something is, from what it does ("place order", "send invoice email") | `contexus find <words>` |',
      '| what happens when a route, a method or a message runs: tables, messages, calls to other services, and what picks those up | `contexus flow <route or name>` |',
      '| who calls a method, and from which routes or messages it is reached | `contexus callers <name> [--up]` |',
      '| everything known about one thing, or one part of it | `contexus show <name> [--only "called by"]` |',
      '| anything else | `contexus sql "<select ...>"` on `store.db` |',
    ];
  }

  advice(): string[] {
    const l = [this.typePages ? '- To read about one type without a command, open its page under `specs/types/`.'
      : '- A page per type is not written by default: `contexus show <type>` prints the same. `contexus index --pages full` writes them.',
    '- To see how projects depend on each other and what each holds, open the pages under `specs/projects/`.',
    '- Before changing a route, a message or a queue name, open `boundary.md` to see what is offered to other services, and `neighbours.md` (written by `contexus link`) to see which service depends on it.',
    '- Calls this repository makes that nothing in it answers are listed in `connections.md`. To follow them into the services that answer them, ask the user where each service is (a git address, or a folder on this machine) and run `contexus link <address or folder>`; for one outside the system (a payment provider), `contexus link --external <host>`. `contexus link --open --json` lists what is still open, with suggestions found on this machine.'];
    if (this.extra.some(x => x[0] === 'data.md')) l.push('- Before changing a class that is stored in the database, open `data.md`: its table, its columns, and every method that reads or writes it.');
    if (this.extra.some(x => x[0] === 'wiring.md')) l.push('- To know which class is behind an interface when the program runs, open `wiring.md`.');
    if (this.extra.some(x => x[0] === 'config.md')) l.push('- Before renaming or removing a setting, open `config.md`: the files that set it and the code that reads it.');
    return l;
  }

  coverage(): string[] {
    return [
      'Read from the code: projects, types, members and who calls what; HTTP routes, messages, queues, gRPC and WCF; dependency injection; the Entity Framework model and migrations, tables changed through repositories, LinqToDB and Dapper, SQL written out in the code and `.sql` scripts; settings files and the code that reads them; Razor, Blazor and Web Forms files; Docker, compose, Kubernetes, pipeline, Bicep and Terraform files. Nothing is run and no database is opened. Values that look like secrets or personal data are masked, and each masked place is listed in `gaps.md`.',
      'Not read: F# projects, C# written inside the `.cshtml` files of an old ASP.NET MVC 5 project, and anything decided only when the program runs (reflection, dynamic code, services registered by scanning). Where the reader saw such a place it is in `gaps.md`.',
    ];
  }

  projectTable(): string[] {
    const l = ['| Project | File | Target | Read | Types |', '|---|---|---|---|---|'];
    for (const p of this.projects) {
      const load = this.text(p, 'load');
      const read = load === 'msbuild' ? 'fully' : load === 'not read' ? 'not read' : load === 'loose' ? 'no project' : 'without the build';
      l.push(`| [${cell(p.name)}](${this.sink.projectPages.get(p.id)}) | \`${p.file ?? ''}\` | ${cell(this.list(p, 'target_frameworks').join(', '))} | ${read} | ${this.Out(p.id, 'declares').length} |`);
    }
    return l;
  }
}
