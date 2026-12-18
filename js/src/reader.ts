import ts from 'typescript';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, posix, dirname, resolve as resolvePath, relative } from 'node:path';
import { Facts, fileHash } from './facts.js';
import * as routes from './routes.js';
import { Workspace, Project, isTest, WithoutRules } from './workspace.js';

// Reads a repository with the TypeScript compiler, in memory: nothing is run or installed, and dependencies are not
// read (a call into a package is recorded by its name). The whole repository is one program, so a call from one
// package of a monorepo into another is followed to the function it reaches.

const Verbs = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'all'];
const NestVerbs: Record<string, string> = { Get: 'GET', Post: 'POST', Put: 'PUT', Delete: 'DELETE', Patch: 'PATCH', Options: 'OPTIONS', Head: 'HEAD', All: 'ANY' };
const NextVerbs = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const Builtins = new Set(builtinModules);
const MaxBytes = 1_500_000;

interface Import { spec: string; imported: string }
interface RouterInfo { id: string; kind: 'app' | 'router'; file: string; line: number; name: string; project: Project }
interface PendingRoute { router: string; verb: string; paths: string[]; handler: string; handlerText: string | null; middleware: string[]; file: string; line: number; test: boolean }
interface Mount { parent: string; prefixes: string[]; child: string; file: string; line: number }
interface AxiosInstance { base: string | null }
interface NestRoute { method: string; controllerPrefixes: string[]; paths: string[]; verb: string; file: string; line: number; project: Project; version: string | null }

export interface ReadStats { files: number; skipped: number }

export class Reader {
  private readonly sourceOf = new Map<string, string>();          // absolute program file name -> repo-relative file
  private readonly virtual = new Map<string, string>();           // absolute program file name -> text (Vue, Svelte script blocks)
  private readonly declToId = new Map<ts.Node, string>();         // a declaration -> the entity it is
  private readonly bodyToId = new Map<ts.Node, string>();         // a function-like node or class -> the entity code inside it belongs to
  private readonly knownNames = new Set<string>();                // last names of every function, method and class: a call to anything else is not looked up
  private readonly imports = new Map<string, Map<string, Import>>(); // file -> local name -> what it imports
  private readonly routers = new Map<ts.Node, RouterInfo>();
  private readonly routersById = new Map<string, RouterInfo>();
  private readonly returnsRouter = new Map<string, ts.Node>();    // function entity -> the router it returns
  private readonly exportsRouter = new Map<string, ts.Node>();    // file -> the router it exports as a whole
  private readonly axiosInstances = new Map<ts.Node, AxiosInstance>();
  private readonly pending: PendingRoute[] = [];
  private readonly mounts: Mount[] = [];
  private readonly nestRoutes: NestRoute[] = [];
  private readonly nestPrefix = new Map<Project, { prefix: string | null; partial: boolean; versioning: boolean }>();
  private readonly resolved = new Map<string, string | null>();   // containing file + specifier -> resolved absolute file
  private readonly configFor = new Map<string, ts.CompilerOptions>();
  private readonly componentIds = new Set<string>();
  private readonly hintCache = new Map<ts.SourceFile, { axios: boolean; angular: boolean; nestConfig: boolean }>();
  private checker!: ts.TypeChecker;
  private program!: ts.Program;
  readonly stats: ReadStats = { files: 0, skipped: 0 };

  constructor(private readonly root: string, private readonly ws: Workspace, private readonly facts: Facts, private readonly log: (s: string) => void) {}

  read(): void {
    this.projects();
    const roots = this.prepare();
    if (roots.length === 0) return;
    this.log(`  ${roots.length} source files in ${this.ws.projects.length} project${this.ws.projects.length === 1 ? '' : 's'}`);
    this.program = this.createProgram(roots);
    this.checker = this.program.getTypeChecker();
    const files = roots.map(r => this.program.getSourceFile(r)).filter((s): s is ts.SourceFile => !!s);
    for (const sf of files) this.declare(sf);
    for (const sf of files) this.walk(sf);
    this.finishExpress();
    this.finishNest();
    this.nextRoutes(files);
    this.envFiles();
  }

  private projects(): void {
    const f = this.facts;
    const byName = new Map(this.ws.projects.map(p => [p.name, p]));
    for (const p of this.ws.projects) {
      const e = f.entity(p.id, 'project', p.name, p.file, p.file ? 1 : null);
      if (p.frameworks.length > 0) e.attrs.frameworks = p.frameworks;
      if (p.dir.length > 0) e.attrs.folder = p.dir;
      if (p.tests) e.attrs.tests = true;
      if (typeof p.pkg?.version === 'string') e.attrs.version = p.pkg.version;
      if (p.pkg?.type === 'module') e.attrs.module_type = 'module';
      if (p.pkg?.private === true) e.attrs.private = true;
      if (p.file?.endsWith('project.json')) e.attrs.nx_project = true;
      for (const d of p.deps) {
        const target = byName.get(d.name);
        if (target && target !== p) {
          const edge = f.edge(p.id, 'references_project', target.id, p.file, d.line);
          edge.attrs.declared_as = d.version;
          continue;
        }
        const pkg = f.entity(`npm:package:${d.name}`, 'package', d.name);
        void pkg;
        const edge = f.edge(p.id, 'references_package', `npm:package:${d.name}`, p.file, d.line);
        edge.attrs.version = d.version;
        if (d.dev) edge.attrs.dev = true;
      }
      for (const fw of p.frameworks.filter(x => WithoutRules.has(x)))
        f.gap('read as ordinary code: the routes and calls of this framework are not recorded as such yet', p.id, p.file,
              p.deps.find(d => d.name.includes(fw === 'hapi' ? 'hapi' : fw))?.line ?? null, fw);
    }
    for (const w of this.ws.workspaces) {
      const id = `js:workspace:${w.file}`;
      const e = f.entity(id, 'workspace', w.name, w.file, 1);
      e.attrs.tools = w.tools;
      if (w.packageManager) e.attrs.package_manager = w.packageManager;
      for (const m of w.members) {
        const p = this.ws.projects.find(x => x.dir === m);
        if (p) f.edge(id, 'contains_project', p.id, w.file, null);
      }
    }
  }

  private prepare(): string[] {
    const roots: string[] = [];
    const scriptOnly = new Map<Project, number>();
    for (const rel of this.ws.sources) {
      const abs = join(this.root, rel);
      let size = 0;
      try { size = statSync(abs).size; } catch { continue; }
      if (size > MaxBytes) {
        this.facts.gap('file left out: too large to be hand-written code (a bundle or generated file)', null, rel, null, `${Math.round(size / 1024)} KB`);
        this.stats.skipped++;
        continue;
      }
      let text: string;
      try { text = readFileSync(abs, 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      if (lines.length > 3 && text.length / lines.length > 400) {
        this.facts.gap('file left out: it looks minified or bundled', null, rel, null);
        this.stats.skipped++;
        continue;
      }
      this.facts.files.set(rel, fileHash(abs));
      if (/@generated|auto-generated|autogenerated|Code generated by|DO NOT EDIT/i.test(lines.slice(0, 6).join('\n'))) this.facts.generated.add(rel);
      if (isTest(rel) || this.ws.projectOf(rel).tests) this.facts.tests.add(rel);
      const m = /\.(vue|svelte)$/i.exec(rel);
      if (m) {
        const script = scriptBlock(text);
        const name = abs + (script.lang === 'ts' ? '.ts' : '.js');
        this.virtual.set(name, script.text);
        this.sourceOf.set(name, rel);
        roots.push(name);
        const p = this.ws.projectOf(rel);
        scriptOnly.set(p, (scriptOnly.get(p) ?? 0) + 1);
        continue;
      }
      this.sourceOf.set(abs, rel);
      roots.push(abs);
    }
    for (const [p, n] of scriptOnly)
      this.facts.gap('Vue and Svelte files: only the <script> block is read, not the template', p.id, p.file, null, `${n} file${n === 1 ? '' : 's'}`);
    this.stats.files = roots.length;
    return roots;
  }

  private optionsFor(file: string): ts.CompilerOptions {
    let dir = dirname(file);
    const chain: string[] = [];
    while (true) {
      const cached = this.configFor.get(dir);
      if (cached) { for (const d of chain) this.configFor.set(d, cached); return cached; }
      chain.push(dir);
      const config = ['tsconfig.json', 'jsconfig.json'].map(n => join(dir, n)).find(p => existsSync(p));
      if (config) {
        const options = this.parseConfig(config);
        for (const d of chain) this.configFor.set(d, options);
        return options;
      }
      const up = dirname(dir);
      if (up === dir || relative(this.root, dir).startsWith('..') || dir === this.root) break;
      dir = up;
    }
    const fallback = base();
    for (const d of chain) this.configFor.set(d, fallback);
    return fallback;
  }

  private parseConfig(path: string): ts.CompilerOptions {
    const read = ts.readConfigFile(path, p => (existsSync(p) ? readFileSync(p, 'utf8') : undefined));
    const config = (read.config ?? {}) as Record<string, unknown>;
    // Only the options: which files the project lists is decided here, not by the config.
    delete config.include; delete config.exclude; delete config.references;
    config.files = [];
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dirname(path), undefined, path);
    const options = { ...base(), ...parsed.options, allowJs: true, noEmit: true };
    if (options.moduleResolution === undefined || options.moduleResolution === ts.ModuleResolutionKind.Classic) {
      options.moduleResolution = ts.ModuleResolutionKind.Bundler;
      options.module = ts.ModuleKind.ESNext;
    }
    return options;
  }

  private createProgram(roots: string[]): ts.Program {
    const options: ts.CompilerOptions = {
      ...base(), noLib: true, types: [], noEmit: true, skipLibCheck: true, allowNonTsExtensions: true,
      experimentalDecorators: true, jsx: ts.JsxEmit.Preserve,
    };
    const host = ts.createCompilerHost(options, true);
    const outside = (p: string) => p.includes('/node_modules/') || p.includes('\\node_modules\\');
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
      const v = this.virtual.get(fileName);
      if (v !== undefined) return ts.createSourceFile(fileName, v, languageVersion, true, fileName.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
      if (outside(fileName)) return undefined;
      return getSourceFile(fileName, languageVersion, onError, shouldCreate);
    };
    const fileExists = host.fileExists.bind(host);
    host.fileExists = p => this.virtual.has(p) || (!outside(p) && fileExists(p));
    const readFile = host.readFile.bind(host);
    host.readFile = p => this.virtual.get(p) ?? (outside(p) ? undefined : readFile(p));
    host.resolveModuleNameLiterals = (literals, containingFile) =>
      literals.map(l => {
        const file = this.resolve(l.text, containingFile);
        if (!file) return { resolvedModule: undefined };
        const extension = /\.d\.ts$/.test(file) ? ts.Extension.Dts : (/\.[^.]+$/.exec(file)?.[0] ?? '.ts') as ts.Extension;
        return { resolvedModule: { resolvedFileName: file, extension, isExternalLibraryImport: false } };
      });
    return ts.createProgram({ rootNames: roots, options, host });
  }

  /** Resolves only to files of the repository: packages from the registry are not read. */
  resolve(spec: string, containing: string): string | null {
    const key = containing + '\0' + spec;
    if (this.resolved.has(key)) return this.resolved.get(key)!;
    const real = this.sourceOf.has(containing) && this.virtual.has(containing) ? containing.replace(/\.(ts|js)$/, '') : containing;
    let found: string | null = null;
    if (/\.(vue|svelte)$/i.test(spec) && (spec.startsWith('.') || spec.startsWith('/'))) {
      const abs = resolvePath(dirname(real), spec);
      found = [abs + '.ts', abs + '.js'].find(v => this.virtual.has(v)) ?? null;
    }
    if (!found) found = this.workspacePackage(spec);
    if (!found) {
      const options = this.optionsFor(real);
      const host: ts.ModuleResolutionHost = {
        fileExists: p => !p.includes('node_modules') && (this.sourceOf.has(p) || ts.sys.fileExists(p)),
        readFile: p => (p.includes('node_modules') ? undefined : ts.sys.readFile(p)),
        directoryExists: p => !p.includes('node_modules') && (ts.sys.directoryExists?.(p) ?? true),
        realpath: ts.sys.realpath, getCurrentDirectory: () => this.root,
      };
      const r = ts.resolveModuleName(spec, real, options, host).resolvedModule;
      if (r && !r.resolvedFileName.includes('node_modules')) found = r.resolvedFileName;
    }
    if (found && !this.sourceOf.has(found)) found = null;
    this.resolved.set(key, found);
    return found;
  }

  /** A package of this repository imported by name: its source, not its build output. */
  private workspacePackage(spec: string): string | null {
    for (const p of this.ws.projects) {
      if (!p.pkg || typeof p.pkg.name !== 'string') continue;
      const name = p.pkg.name as string;
      if (spec !== name && !spec.startsWith(name + '/')) continue;
      const dir = join(this.root, p.dir);
      const sub = spec.slice(name.length).replace(/^\//, '');
      const candidates: string[] = [];
      const add = (x: unknown) => { if (typeof x === 'string') candidates.push(x); };
      if (sub.length === 0) {
        add(p.pkg.source); add(p.pkg.types); add(p.pkg.typings); add(p.pkg.module); add(p.pkg.main);
        const ex = p.pkg.exports;
        if (typeof ex === 'string') add(ex);
        else if (ex && typeof ex === 'object') {
          const dot = (ex as Record<string, unknown>)['.'] ?? ex;
          if (typeof dot === 'string') add(dot);
          else if (dot && typeof dot === 'object') for (const k of ['source', 'types', 'import', 'module', 'require', 'default']) add((dot as Record<string, unknown>)[k]);
        }
        candidates.push('src/index', 'index', 'lib/index');
      } else candidates.push(sub, `src/${sub}`, `lib/${sub}`);
      for (const c of candidates) {
        const plain = c.replace(/^\.\//, '');
        const tries = [plain, plain.replace(/^(dist|lib|build|out)\//, 'src/')].flatMap(x => {
          const bare = x.replace(/\.d\.[cm]?ts$/, '').replace(/\.[cm]?[jt]sx?$/, '');
          return [x, ...['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'].map(e => bare + e)];
        });
        for (const t of tries) {
          const abs = join(dir, t);
          if (this.sourceOf.has(abs)) return abs;
        }
      }
    }
    return null;
  }

  private rel(sf: ts.SourceFile): string { return this.sourceOf.get(sf.fileName) ?? relative(this.root, sf.fileName).replace(/\\/g, '/'); }
  private line(sf: ts.SourceFile, n: ts.Node): number { return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1; }
  private endLine(sf: ts.SourceFile, n: ts.Node): number { return sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1; }

  private symbol(n: ts.Node): ts.Symbol | undefined {
    try { return this.checker.getSymbolAtLocation(n); } catch { return undefined; }
  }

  private target(sym: ts.Symbol | undefined): ts.Symbol | undefined {
    if (sym && sym.flags & ts.SymbolFlags.Alias) {
      try { const a = this.checker.getAliasedSymbol(sym); if (a && a.declarations?.length) return a; } catch { /* unresolved */ }
    }
    return sym;
  }

  private declarations(n: ts.Node): ts.Declaration[] {
    return this.target(this.symbol(n))?.declarations ?? [];
  }

  private entityOf(n: ts.Node): string | null {
    for (const d of this.declarations(n)) {
      const id = this.declToId.get(d);
      if (id) return id;
      // const f = require('./x').f, or an object property pointing at a function: one step further.
      if (ts.isShorthandPropertyAssignment(d)) {
        const v = this.checker.getShorthandAssignmentValueSymbol(d);
        for (const vd of v?.declarations ?? []) { const vid = this.declToId.get(vd); if (vid) return vid; }
      }
      if ((ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d)) && d.initializer && (ts.isIdentifier(d.initializer) || ts.isPropertyAccessExpression(d.initializer))) {
        for (const vd of this.declarations(ts.isPropertyAccessExpression(d.initializer) ? d.initializer.name : d.initializer)) {
          const vid = this.declToId.get(vd);
          if (vid) return vid;
        }
      }
    }
    return null;
  }

  private add(sf: ts.SourceFile, kind: string, name: string, node: ts.Node, parent: string, body?: ts.Node, known = true): string {
    const file = this.rel(sf);
    let id = `js:${kind}:${file}#${name}`;
    // Two things of one name in one file (an overload aside): the second gets the line.
    const existing = this.facts.entities.get(id);
    if (existing && existing.lineStart !== this.line(sf, node) && !ts.isFunctionLike(node)) id += `@${this.line(sf, node)}`;
    const e = this.facts.entity(id, kind, name, file, this.line(sf, node), this.endLine(sf, node));
    this.facts.edge(parent, 'has_member', id, file, this.line(sf, node));
    this.declToId.set(node, id);
    if (body) this.bodyToId.set(body, id);
    if (known) this.knownNames.add(name.slice(name.lastIndexOf('.') + 1));
    const doc = summary(node);
    if (doc) e.attrs.summary = doc;
    return id;
  }

  private importsOf(sf: ts.SourceFile): Map<string, Import> {
    let map = this.imports.get(sf.fileName);
    if (map) return map;
    map = new Map();
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause) {
        const spec = st.moduleSpecifier.text;
        const c = st.importClause;
        if (c.name) map.set(c.name.text, { spec, imported: 'default' });
        if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) map.set(c.namedBindings.name.text, { spec, imported: '*' });
        if (c.namedBindings && ts.isNamedImports(c.namedBindings))
          for (const s of c.namedBindings.elements) map.set(s.name.text, { spec, imported: (s.propertyName ?? s.name).text });
      } else if (ts.isImportEqualsDeclaration(st) && ts.isExternalModuleReference(st.moduleReference) && ts.isStringLiteral(st.moduleReference.expression)) {
        map.set(st.name.text, { spec: st.moduleReference.expression.text, imported: '*' });
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          const req = d.initializer && requireOf(d.initializer);
          if (!req) continue;
          const member = d.initializer && ts.isPropertyAccessExpression(d.initializer) ? d.initializer.name.text : null;
          if (ts.isIdentifier(d.name)) map.set(d.name.text, { spec: req, imported: member ?? '*' });
          else if (ts.isObjectBindingPattern(d.name))
            for (const b of d.name.elements) if (ts.isIdentifier(b.name)) map.set(b.name.text, { spec: req, imported: b.propertyName && ts.isIdentifier(b.propertyName) ? b.propertyName.text : b.name.text });
        }
      }
    }
    this.imports.set(sf.fileName, map);
    return map;
  }

  private fromPackage(sf: ts.SourceFile, local: string): Import | null {
    const i = this.importsOf(sf).get(local);
    if (!i || i.spec.startsWith('.') || i.spec.startsWith('/')) return null;
    if (this.resolve(i.spec, sf.fileName)) return null;
    return i;
  }

  // ---------------------------------------------------------------- pass 1: what is declared

  private declare(sf: ts.SourceFile): void {
    const file = this.rel(sf);
    const project = this.ws.projectOf(file);
    const moduleId = `js:module:${file}`;
    const m = this.facts.entity(moduleId, 'module', file, file, 1, sf.getLineAndCharacterOfPosition(sf.getEnd()).line + 1);
    m.attrs.language = languageOf(file);
    if (this.facts.tests.has(file)) m.attrs.test = true;
    if (this.facts.generated.has(file)) m.attrs.generated = true;
    this.facts.edge(project.id, 'declares', moduleId, file, 1);
    this.bodyToId.set(sf, moduleId);
    const imports = this.importsOf(sf);
    const isExpress = (name: string) => imports.get(name)?.spec === 'express';

    const exported = (n: ts.Node) => (ts.canHaveModifiers(n) ? ts.getModifiers(n) ?? [] : []).some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    const fnAttrs = (id: string, n: ts.SignatureDeclaration, name: string) => {
      const e = this.facts.entities.get(id)!;
      e.attrs.signature = signature(sf, n, name);
      const mods = modifiers(n);
      if (mods.length > 0) e.attrs.modifiers = mods;
      const decos = decorators(sf, n);
      if (decos.length > 0) e.attrs.decorators = decos;
    };

    const classMembers = (cls: ts.ClassLikeDeclaration, classId: string, className: string) => {
      for (const member of cls.members) {
        const mname = member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) || ts.isPrivateIdentifier(member.name)) ? member.name.text : null;
        if (ts.isConstructorDeclaration(member)) {
          const id = this.add(sf, 'constructor', `${className}.constructor`, member, classId, member);
          fnAttrs(id, member, 'constructor');
          // Parameter properties: constructor(private readonly orders: OrdersService)
          for (const p of member.parameters)
            if (ts.getModifiers(p)?.length && ts.isIdentifier(p.name)) {
              const pid = this.add(sf, 'property', `${className}.${p.name.text}`, p, classId);
              if (p.type) this.facts.entities.get(pid)!.attrs.type = p.type.getText(sf).slice(0, 120);
              this.trackInstance(p, p.type, p.initializer);
            }
        } else if (ts.isMethodDeclaration(member) && mname) {
          if (!member.body) continue;
          const id = this.add(sf, 'method', `${className}.${mname}`, member, classId, member);
          fnAttrs(id, member, mname);
        } else if ((ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) && mname) {
          const id = this.add(sf, 'property', `${className}.${mname}`, member, classId, member);
          void id;
        } else if (ts.isPropertyDeclaration(member) && mname) {
          const init = member.initializer && stripExpr(member.initializer);
          if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
            const id = this.add(sf, 'method', `${className}.${mname}`, member, classId, init);
            fnAttrs(id, init, mname);
          } else {
            const id = this.add(sf, 'property', `${className}.${mname}`, member, classId, member.initializer);
            if (member.type) this.facts.entities.get(id)!.attrs.type = member.type.getText(sf).slice(0, 120);
            this.trackInstance(member, member.type, member.initializer);
          }
        }
      }
    };

    const declareClass = (cls: ts.ClassLikeDeclaration, name: string, parent: string, node: ts.Node) => {
      const id = this.add(sf, 'class', name, node, parent, cls);
      const e = this.facts.entities.get(id)!;
      const decos = decorators(sf, cls);
      if (decos.length > 0) e.attrs.decorators = decos;
      if (exported(cls)) e.attrs.exported = true;
      classMembers(cls, id, name);
      this.nestController(sf, cls, id, project);
      return id;
    };

    const declareObject = (obj: ts.ObjectLiteralExpression, name: string, parent: string, node: ts.Node) => {
      const fns = obj.properties.filter(p => ts.isMethodDeclaration(p) || (ts.isPropertyAssignment(p) && isFunction(p.initializer)));
      if (fns.length === 0) return null;
      const id = this.add(sf, 'object', name, node, parent);
      for (const p of fns) {
        const pname = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
        if (!pname) continue;
        const fn = ts.isMethodDeclaration(p) ? p : stripExpr((p as ts.PropertyAssignment).initializer) as ts.FunctionLikeDeclaration;
        const mid = this.add(sf, 'method', `${name}.${pname}`, p, id, fn);
        fnAttrs(mid, fn, pname);
        this.declToId.set(fn, mid);
      }
      return id;
    };

    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.body) {
        const name = st.name?.text ?? 'default';
        const id = this.add(sf, 'function', name, st, moduleId, st);
        fnAttrs(id, st, name);
        if (exported(st)) this.facts.entities.get(id)!.attrs.exported = true;
      } else if (ts.isClassDeclaration(st)) {
        declareClass(st, st.name?.text ?? 'default', moduleId, st);
      } else if (ts.isInterfaceDeclaration(st)) {
        const id = this.add(sf, 'interface', st.name.text, st, moduleId);
        if (exported(st)) this.facts.entities.get(id)!.attrs.exported = true;
      } else if (ts.isTypeAliasDeclaration(st)) {
        const id = this.add(sf, 'type', st.name.text, st, moduleId);
        if (exported(st)) this.facts.entities.get(id)!.attrs.exported = true;
      } else if (ts.isEnumDeclaration(st)) {
        this.add(sf, 'enum', st.name.text, st, moduleId);
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) continue;
          const name = d.name.text;
          const init = d.initializer && stripExpr(d.initializer);
          if (init && isFunction(init)) {
            const id = this.add(sf, 'function', name, d, moduleId, init);
            fnAttrs(id, init as ts.SignatureDeclaration, name);
            this.declToId.set(init, id);
            if (exported(st)) this.facts.entities.get(id)!.attrs.exported = true;
          } else if (init && wrappedFunction(init)) {
            // const createUser = catchAsync(async (req, res) => ...): the wrapped function is what runs.
            const fn = wrappedFunction(init)!;
            const id = this.add(sf, 'function', name, d, moduleId, fn);
            fnAttrs(id, fn, name);
            this.declToId.set(fn, id);
            this.facts.entities.get(id)!.attrs.wrapped_by = stripExpr((init as ts.CallExpression).expression).getText(sf).slice(0, 60);
            if (exported(st)) this.facts.entities.get(id)!.attrs.exported = true;
          } else if (init && ts.isClassExpression(init)) {
            declareClass(init, name, moduleId, d);
          } else if (init && ts.isObjectLiteralExpression(init)) {
            const id = declareObject(init, name, moduleId, d);
            if (!id && exported(st)) this.add(sf, 'variable', name, d, moduleId);
          } else if (init && this.routerKind(init, isExpress)) {
            this.addRouter(sf, d, name, this.routerKind(init, isExpress)!, moduleId, project);
          } else if (exported(st)) {
            const id = this.add(sf, 'variable', name, d, moduleId, init);
            void id;
          }
          if (init) this.trackInstance(d, d.type, init);
        }
      } else if (ts.isExportAssignment(st)) {
        const e = stripExpr(st.expression);
        if (isFunction(e)) {
          const id = this.add(sf, 'function', 'default', st, moduleId, e);
          fnAttrs(id, e as ts.SignatureDeclaration, 'default');
          this.declToId.set(e, id);
        } else if (ts.isClassExpression(e)) declareClass(e, 'default', moduleId, st);
        else if (ts.isIdentifier(e)) this.exportedRouter(sf, e);
        else if (this.routerKind(e, isExpress)) {
          // export default Router().use('/api', api)
          this.addRouter(sf, st, 'default', this.routerKind(e, isExpress)!, moduleId, project);
          this.exportsRouter.set(file, st);
        }
      } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        // CommonJS: module.exports = ..., exports.name = ..., module.exports.name = ...
        const left = st.expression.left, right = stripExpr(st.expression.right);
        const target = commonJsTarget(left);
        if (target === null) continue;
        if (target === '') {
          if (isFunction(right)) {
            const name = (ts.isFunctionExpression(right) && right.name?.text) || 'default';
            const id = this.add(sf, 'function', name, st, moduleId, right);
            fnAttrs(id, right as ts.SignatureDeclaration, name);
            this.declToId.set(right, id);
            this.declToId.set(left, id);
            this.declToId.set(st.expression, id);   // what a default import of this module resolves to
          } else if (ts.isClassExpression(right)) this.declToId.set(st.expression, declareClass(right, right.name?.text ?? 'default', moduleId, st));
          else if (ts.isIdentifier(right)) this.exportedRouter(sf, right);
          else if (ts.isObjectLiteralExpression(right)) { const o = declareObject(right, 'exports', moduleId, st); if (o) this.declToId.set(st.expression, o); }
          else if (this.routerKind(right, isExpress)) {
            this.addRouter(sf, st, 'exports', this.routerKind(right, isExpress)!, moduleId, project);
            this.exportsRouter.set(file, st);
          }
        } else if (isFunction(right)) {
          const id = this.add(sf, 'function', target, st, moduleId, right);
          fnAttrs(id, right as ts.SignatureDeclaration, target);
          this.declToId.set(right, id);
          this.declToId.set(left, id);
          this.declToId.set(st.expression, id);
        } else if (ts.isClassExpression(right)) declareClass(right, target, moduleId, st);
      }
    }

    // Routers and apps made inside functions (a function that builds and returns a router), parameters typed as
    // an Express app or router, and inline route handlers: found anywhere in the file.
    const visit = (n: ts.Node, owner: string): void => {
      const own = this.bodyToId.get(n) ?? owner;
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !this.routers.has(n)) {
        const kind = this.routerKind(stripExpr(n.initializer), isExpress);
        if (kind) this.addRouter(sf, n, n.name.text, kind, own, project);
        else this.trackInstance(n, n.type, n.initializer);
      }
      if (ts.isParameter(n) && n.type && ts.isIdentifier(n.name) && expressType(n.type.getText(sf), imports))
        this.addRouter(sf, n, n.name.text, expressType(n.type.getText(sf), imports)!, own, project, true);
      if (ts.isReturnStatement(n) && n.expression && ts.isIdentifier(n.expression)) {
        const decl = this.localRouter(n.expression);
        if (decl && own !== moduleId) this.returnsRouter.set(own, decl);
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && (Verbs.includes(n.expression.name.text) || n.expression.name.text === 'use' || n.expression.name.text === 'route')) {
        const first = n.arguments[0];
        const path = first && (ts.isStringLiteralLike(first) || ts.isTemplateExpression(first)) ? first.getText(sf).slice(1, -1) : null;
        if (path !== null && (path.startsWith('/') || path === '*' || path === '')) {
          for (const arg of n.arguments.slice(1)) {
            const fn = handlerFunction(arg);
            if (!fn || this.bodyToId.has(fn)) continue;
            const callee = n.expression.getText(sf).replace(/\s+/g, '');
            const id = this.add(sf, 'function', `${callee.length > 60 ? n.expression.name.text : callee}('${path}')`, fn, moduleId, fn, false);
            this.facts.entities.get(id)!.attrs.anonymous = true;
            this.declToId.set(fn, id);
          }
        }
      }
      ts.forEachChild(n, c => visit(c, own));
    };
    visit(sf, moduleId);
  }

  private routerKind(init: ts.Expression, isExpress: (n: string) => boolean): 'app' | 'router' | null {
    let e = chainBase(stripExpr(init));
    if (ts.isNewExpression(e) || ts.isCallExpression(e)) {
      const callee = stripExpr(e.expression);
      if (ts.isIdentifier(callee)) {
        if (isExpress(callee.text) && ts.isCallExpression(e)) return 'app';
        if (callee.text === 'Router' && (isExpress('Router') || this.importsAny(e, 'express'))) return 'router';
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'Router') {
        const base = stripExpr(callee.expression);
        if (ts.isIdentifier(base) && isExpress(base.text)) return 'router';
        if (ts.isCallExpression(base) && requireOf(base) === 'express') return 'router';
      }
      if (ts.isCallExpression(callee) && requireOf(callee) === 'express' && ts.isCallExpression(e)) return 'app';
    }
    return null;
  }

  private importsAny(n: ts.Node, spec: string): boolean {
    const sf = n.getSourceFile();
    for (const i of this.importsOf(sf).values()) if (i.spec === spec) return true;
    return false;
  }

  private addRouter(sf: ts.SourceFile, decl: ts.Node, name: string, kind: 'app' | 'router', parent: string, project: Project, param = false): void {
    if (this.routers.has(decl)) return;
    const file = this.rel(sf);
    let id: string;
    if (param) id = `js:variable:${file}#${name}@${this.line(sf, decl)}`;
    else id = this.declToId.get(decl) ?? this.add(sf, 'variable', name, decl, parent);
    if (param) {
      this.facts.entity(id, 'variable', name, file, this.line(sf, decl), this.line(sf, decl));
      this.facts.edge(parent, 'has_member', id, file, this.line(sf, decl));
      this.declToId.set(decl, id);
    }
    const e = this.facts.entities.get(id)!;
    e.attrs.express = kind;
    const info: RouterInfo = { id, kind, file, line: this.line(sf, decl), name, project };
    this.routers.set(decl, info);
    this.routersById.set(id, info);
  }

  private exportedRouter(sf: ts.SourceFile, ident: ts.Identifier): void {
    const decl = this.localRouter(ident);
    if (decl) this.exportsRouter.set(this.rel(sf), decl);
  }

  /** The router declaration an identifier in the same file names, found without the checker (pass 1). */
  private localRouter(ident: ts.Identifier): ts.Node | null {
    for (const d of this.declarations(ident)) if (this.routers.has(d)) return d;
    return null;
  }

  private trackInstance(decl: ts.Node, type: ts.TypeNode | undefined, init: ts.Expression | undefined): void {
    void type;
    if (!init) return;
    const e = stripExpr(init);
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'create') {
      const base = stripExpr(e.expression.expression);
      const sf = decl.getSourceFile();
      if (ts.isIdentifier(base) && this.importsOf(sf).get(base.text)?.spec === 'axios') {
        const cfg = e.arguments[0] && stripExpr(e.arguments[0]);
        const baseURL = cfg && ts.isObjectLiteralExpression(cfg) ? prop(cfg, 'baseURL') : undefined;
        this.axiosInstances.set(decl, { base: baseURL ? this.evalString(baseURL) : null });
      }
    }
  }

  private nestController(sf: ts.SourceFile, cls: ts.ClassLikeDeclaration, classId: string, project: Project): void {
    const imports = this.importsOf(sf);
    const nest = (d: ts.Decorator): { name: string; args: readonly ts.Expression[] } | null => {
      const e = d.expression;
      if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression)) return null;
      const i = imports.get(e.expression.text);
      if (!i || i.spec !== '@nestjs/common') return null;
      return { name: i.imported, args: e.arguments };
    };
    const decos = (n: ts.Node) => (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).map(nest).filter((x): x is { name: string; args: readonly ts.Expression[] } => x !== null);
    const controller = decos(cls).find(d => d.name === 'Controller');
    if (!controller) return;
    let prefixes = [''];
    let version: string | null = null;
    const arg = controller.args[0] && stripExpr(controller.args[0]);
    if (arg) {
      if (ts.isObjectLiteralExpression(arg)) {
        const p = prop(arg, 'path');
        prefixes = p ? this.evalStrings(p) ?? [''] : [''];
        const v = prop(arg, 'version');
        version = v ? this.evalString(v) : null;
      } else prefixes = this.evalStrings(arg) ?? [''];
    }
    const file = this.rel(sf);
    for (const member of cls.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const id = this.declToId.get(member);
      if (!id) continue;
      const ds = decos(member);
      const v = ds.find(d => d.name === 'Version');
      for (const d of ds) {
        const verb = NestVerbs[d.name];
        if (!verb) continue;
        const paths = d.args[0] ? this.evalStrings(stripExpr(d.args[0])) ?? ['{}'] : [''];
        this.nestRoutes.push({ method: id, controllerPrefixes: prefixes, paths, verb, file, line: this.line(sf, d.args[0] ?? member), project,
                               version: v?.args[0] ? this.evalString(v.args[0]) : version });
      }
    }
    void classId;
  }

  private finishNest(): void {
    for (const r of this.nestRoutes) {
      const g = this.nestPrefix.get(r.project);
      for (const cp of r.controllerPrefixes)
        for (const p of r.paths) {
          const parts = [g?.prefix ?? null, g?.versioning && r.version ? `v${r.version}` : null, cp, p];
          const path = routes.join(...parts);
          const partial = g?.partial ?? false;
          this.serve(r.method, r.verb, path, r.file, r.line, 'nest controller', partial, this.facts.tests.has(r.file));
        }
    }
  }

  // ---------------------------------------------------------------- pass 2: calls and what they reach

  private walk(sf: ts.SourceFile): void {
    const file = this.rel(sf);
    const test = this.facts.tests.has(file);
    const project = this.ws.projectOf(file);
    const moduleId = `js:module:${file}`;
    const stack: string[] = [];
    const owner = () => stack[stack.length - 1] ?? moduleId;
    const imports = this.importsOf(sf);
    const jsx = /\.(tsx|jsx)$/.test(file) || /\.(vue|svelte)$/.test(file);

    for (const [spec, at] of moduleSpecifiers(sf)) {
      const target = this.resolve(spec, sf.fileName);
      const line = this.line(sf, at);
      if (target) {
        const to = this.sourceOf.get(target)!;
        if (to !== file) this.facts.edge(moduleId, 'imports', `js:module:${to}`, file, line);
      } else if (spec.startsWith('.') || spec.startsWith('/')) {
        if (!/\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json|html|md|txt|graphql|gql|ico|woff2?|ttf)$/i.test(spec))
          this.facts.gap('import of a file the reader did not find', moduleId, file, line, spec);
      } else {
        const pkg = packageName(spec);
        if (!pkg) continue;
        this.facts.entity(`npm:package:${pkg}`, 'package', pkg);
        this.facts.edge(moduleId, 'imports', `npm:package:${pkg}`, file, line);
      }
    }

    const visit = (n: ts.Node): void => {
      const own = this.bodyToId.get(n);
      if (own && n !== sf) stack.push(own);
      try {
        if (ts.isCallExpression(n) && !ts.isDecorator(n.parent)) this.call(sf, n, owner(), test, project);
        else if (ts.isNewExpression(n)) this.created(sf, n, owner());
        else if (ts.isClassLike(n)) this.heritage(sf, n);
        else if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && jsx) this.jsx(sf, n, owner());
        else if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) this.env(sf, n, owner());
        else if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && isProcessEnv(stripExpr(n.initializer)))
          for (const b of n.name.elements) {
            const key = b.propertyName && ts.isIdentifier(b.propertyName) ? b.propertyName.text : ts.isIdentifier(b.name) ? b.name.text : null;
            if (key) this.readsConfig(owner(), key, file, this.line(sf, b));
          }
        else if (ts.isIdentifier(n) && this.knownNames.has(n.text)) this.reference(sf, n, owner());
        ts.forEachChild(n, visit);
      } finally {
        if (own && n !== sf) stack.pop();
      }
    };
    ts.forEachChild(sf, visit);
    void imports;
  }

  private call(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean, project: Project): void {
    const file = this.rel(sf);
    const hints = this.hints(sf, project);
    const line = this.line(sf, n);
    const callee = stripExpr(n.expression);

    // require('x') and import('x') with a name worked out when the program runs.
    if ((ts.isIdentifier(callee) && callee.text === 'require' || n.expression.kind === ts.SyntaxKind.ImportKeyword) && n.arguments.length > 0 && !ts.isStringLiteralLike(n.arguments[0]))
      this.facts.gap('module loaded by a name worked out when the program runs', owner, file, line);

    if (this.httpCall(sf, n, owner, test, hints)) return;
    if (ts.isPropertyAccessExpression(callee)) {
      const name = callee.name.text;
      if (this.routers.size > 0 && (Verbs.includes(name) || name === 'use' || name === 'route') && this.express(sf, n, callee, name, owner, test)) return;
      if (name === 'setGlobalPrefix') {
        const v = n.arguments[0] ? this.evalString(n.arguments[0]) : null;
        this.nestPrefix.set(project, { prefix: v, partial: v === null, versioning: this.nestPrefix.get(project)?.versioning ?? false });
      }
      if (name === 'enableVersioning') {
        const uri = !n.arguments[0] || /URI/.test(n.arguments[0].getText(sf));
        const cur = this.nestPrefix.get(project) ?? { prefix: null, partial: false, versioning: false };
        this.nestPrefix.set(project, { ...cur, versioning: uri });
        if (!uri) this.facts.gap('API versioning by header or media type: the version is not part of these routes', owner, file, line);
      }
      if (name === 'register' && ts.isIdentifier(stripExpr(callee.expression)) && (stripExpr(callee.expression) as ts.Identifier).text === 'RouterModule')
        this.facts.gap('NestJS RouterModule: the path prefixes it gives to modules are not applied to their routes', owner, file, line);
      if (hints.nestConfig && (name === 'get' || name === 'getOrThrow') && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && this.typedAs(callee.expression, 'ConfigService'))
        this.readsConfig(owner, n.arguments[0].text, file, line);
    }

    const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
    if (!nameNode) return;
    const ext = this.external(sf, callee);
    if (ext) { this.facts.edge(owner, 'calls', ext, file, line); return; }
    if (!this.knownNames.has(nameNode.text)) return;
    const target = this.entityOf(nameNode);
    if (!target || target === owner) return;
    const kind = this.facts.entities.get(target)?.kind;
    this.facts.edge(owner, kind === 'class' ? 'creates' : 'calls', target, file, line);
  }

  private external(sf: ts.SourceFile, callee: ts.Expression): string | null {
    const chain: string[] = [];
    let e: ts.Expression = callee;
    while (ts.isPropertyAccessExpression(e)) { chain.unshift(e.name.text); e = stripExpr(e.expression); }
    if (!ts.isIdentifier(e)) return null;
    const i = this.fromPackage(sf, e.text);
    if (!i) return null;
    const pkg = packageName(i.spec) ?? i.spec;
    const head = i.imported === 'default' || i.imported === '*' ? i.spec : i.imported;
    const name = [head, ...chain.slice(0, 2)].join('.');
    const id = `js:external:${i.spec}#${[i.imported, ...chain.slice(0, 2)].join('.')}`;
    const ent = this.facts.entity(id, 'external', name);
    ent.attrs.package = pkg;
    return id;
  }

  private created(sf: ts.SourceFile, n: ts.NewExpression, owner: string): void {
    const callee = stripExpr(n.expression);
    const file = this.rel(sf), line = this.line(sf, n);
    const ext = this.external(sf, callee);
    if (ext) { this.facts.edge(owner, 'creates', ext, file, line); return; }
    const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
    if (!nameNode || !this.knownNames.has(nameNode.text)) return;
    const target = this.entityOf(nameNode);
    if (target && target !== owner) this.facts.edge(owner, 'creates', target, file, line);
  }

  private heritage(sf: ts.SourceFile, cls: ts.ClassLikeDeclaration): void {
    const id = this.declToId.get(cls) ?? this.bodyToId.get(cls);
    if (!id) return;
    for (const h of cls.heritageClauses ?? [])
      for (const t of h.types) {
        const expr = stripExpr(t.expression);
        const nameNode = ts.isPropertyAccessExpression(expr) ? expr.name : ts.isIdentifier(expr) ? expr : null;
        if (!nameNode) continue;
        const rel = h.token === ts.SyntaxKind.ExtendsKeyword ? 'inherits' : 'implements';
        const target = this.entityOf(nameNode) ?? this.external(sf, expr);
        if (target) {
          const edge = this.facts.edge(id, rel, target, this.rel(sf), this.line(sf, t));
          if (t.typeArguments?.length) edge.attrs.type_arguments = t.typeArguments.map(a => a.getText(sf)).join(', ');
        }
      }
  }

  private jsx(sf: ts.SourceFile, n: ts.JsxOpeningElement | ts.JsxSelfClosingElement, owner: string): void {
    const ownerEntity = this.facts.entities.get(owner);
    if (ownerEntity && (ownerEntity.kind === 'function' || ownerEntity.kind === 'method') && /^[A-Z]/.test(ownerEntity.name.split('.').pop()!) && !this.componentIds.has(owner)) {
      ownerEntity.attrs.component = true;
      this.componentIds.add(owner);
    }
    const tag = n.tagName;
    const nameNode = ts.isPropertyAccessExpression(tag) ? tag.name : ts.isIdentifier(tag) ? tag : null;
    if (!nameNode || !/^[A-Z]/.test(nameNode.text)) return;
    const target = (this.knownNames.has(nameNode.text) ? this.entityOf(nameNode) : null) ?? this.external(sf, tag as ts.Expression);
    if (target && target !== owner) {
      this.facts.edge(owner, 'renders', target, this.rel(sf), this.line(sf, n));
      const t = this.facts.entities.get(target);
      if (t && t.kind !== 'external' && !this.componentIds.has(target)) { t.attrs.component = true; this.componentIds.add(target); }
    }
  }

  /** A function named without calling it: handed to a route, an event, a callback. */
  private reference(sf: ts.SourceFile, n: ts.Identifier, owner: string): void {
    const p = n.parent;
    if (!p) return;
    if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === n) return;
    if (ts.isPropertyAccessExpression(p) && p.name === n && p.parent && (ts.isCallExpression(p.parent) || ts.isNewExpression(p.parent)) && p.parent.expression === p) return;
    if (ts.isPropertyAccessExpression(p) && p.expression === n) return; // obj.x: the object is not handed on
    if ((p as { name?: ts.Node }).name === n && !ts.isPropertyAccessExpression(p)) return;
    if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) || ts.isTypeReferenceNode(p) || ts.isExpressionWithTypeArguments(p) || ts.isQualifiedName(p)) return;
    if (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) return;
    if (ts.isTypeQueryNode(p) || ts.isShorthandPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent) && p.parent.parent && ts.isExportAssignment(p.parent.parent)) return;
    const target = this.entityOf(n);
    if (!target || target === owner) return;
    const kind = this.facts.entities.get(target)?.kind;
    if (kind !== 'function' && kind !== 'method') return;
    this.facts.edge(owner, 'references', target, this.rel(sf), this.line(sf, n));
  }

  private env(sf: ts.SourceFile, n: ts.PropertyAccessExpression | ts.ElementAccessExpression, owner: string): void {
    const base = stripExpr(n.expression);
    if (!isProcessEnv(base) && !isImportMetaEnv(base)) return;
    let keys: string[] | null = ts.isPropertyAccessExpression(n) ? [n.name.text]
      : ts.isStringLiteralLike(n.argumentExpression) ? [n.argumentExpression.text] : null;
    if (keys === null && ts.isElementAccessExpression(n)) {
      // process.env[name], name a constant or the item of a loop over names written in the code.
      const arg = stripExpr(n.argumentExpression);
      const loop = ts.isIdentifier(arg) ? this.loopItems(n) : null;
      if (loop && ts.isIdentifier(arg) && loop.param === arg.text) {
        const names = loop.items.map(x => this.evalString(x));
        if (names.length > 0 && names.every(x => x !== null && /^[A-Za-z_][A-Za-z0-9_]*$/.test(x))) keys = names as string[];
      } else {
        const one = this.evalString(arg);
        if (one !== null && /^[A-Za-z_][A-Za-z0-9_]*$/.test(one)) keys = [one];
      }
    }
    if (keys === null) {
      this.facts.gap('setting read by a name worked out when the program runs', owner, this.rel(sf), this.line(sf, n));
      return;
    }
    for (const key of keys) this.readsConfig(owner, key, this.rel(sf), this.line(sf, n));
  }

  private readsConfig(owner: string, key: string, file: string, line: number): void {
    const id = configKey(key);
    this.facts.entity(id, 'config_key', key);
    this.facts.edge(owner, 'reads_config', id, file, line);
  }

  private envFiles(): void {
    for (const { file, ignored } of this.ws.envFiles) {
      let text: string;
      try { text = readFileSync(join(this.root, file), 'utf8'); } catch { continue; }
      const id = `config:file:${file}`;
      const e = this.facts.entity(id, 'config_file', file, file, 1);
      e.attrs.format = 'dotenv';
      if (ignored) e.attrs.local = 'ignored by git: on this machine only';
      const project = this.ws.projectOf(file);
      this.facts.edge(project.id, 'declares', id, file, 1);
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        // Only the name is kept: values in a settings file are left where they are.
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.\-]*)\s*=/.exec(lines[i]);
        if (!m) continue;
        const key = configKey(m[1]);
        this.facts.entity(key, 'config_key', m[1]);
        this.facts.edge(id, 'sets', key, file, i + 1);
      }
    }
  }

  private typedAs(expr: ts.Expression, typeName: string): boolean {
    const e = stripExpr(expr);
    const nameNode = ts.isPropertyAccessExpression(e) ? e.name : ts.isIdentifier(e) ? e : null;
    if (!nameNode) return false;
    for (const d of this.declarations(nameNode)) {
      const t = (d as ts.ParameterDeclaration).type;
      if (t && new RegExp(`(^|\\.)${typeName}(<.*>)?$`).test(t.getText().trim())) return true;
      const init = (d as ts.VariableDeclaration).initializer;
      if (init && new RegExp(`^inject\\(\\s*${typeName}\\s*\\)`).test(init.getText().trim())) return true;
      if (init && new RegExp(`^new\\s+${typeName}\\b`).test(init.getText().trim())) return true;
    }
    return false;
  }

  private axiosOf(expr: ts.Expression, sf: ts.SourceFile): AxiosInstance | null {
    const e = stripExpr(expr);
    if (ts.isIdentifier(e) && this.importsOf(sf).get(e.text)?.spec === 'axios') return { base: null };
    const nameNode = ts.isPropertyAccessExpression(e) ? e.name : ts.isIdentifier(e) ? e : null;
    if (!nameNode) return null;
    for (const d of this.declarations(nameNode)) {
      const inst = this.axiosInstances.get(d);
      if (inst) return inst;
    }
    return null;
  }

  /** Which of the costlier checks can apply in a file: there is no axios call where nothing uses axios. */
  private hints(sf: ts.SourceFile, project: Project): { axios: boolean; angular: boolean; nestConfig: boolean } {
    const cached = this.hintCache.get(sf);
    if (cached) return cached;
    const specs = new Set([...this.importsOf(sf).values()].map(i => i.spec));
    const deps = new Set(project.deps.map(d => d.name));
    const h = {
      axios: specs.has('axios') || this.axiosInstances.size > 0,
      angular: deps.has('@angular/common') || deps.has('@angular/core') || specs.has('@angular/common/http') || specs.has('@angular/core'),
      nestConfig: deps.has('@nestjs/config') || specs.has('@nestjs/config'),
    };
    this.hintCache.set(sf, h);
    return h;
  }

  private httpCall(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean, hints: { axios: boolean; angular: boolean }): boolean {
    const callee = stripExpr(n.expression);
    const args = n.arguments;
    let via: string | null = null, url: ts.Expression | undefined, method: string | null = null, base: string | null = null;

    if ((ts.isIdentifier(callee) && callee.text === 'fetch' && !this.entityOf(callee)) ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === 'fetch' && ts.isIdentifier(callee.expression) && ['window', 'globalThis', 'self'].includes(callee.expression.text))) {
      via = 'fetch';
      let target: ts.Expression | undefined = args[0] && stripExpr(args[0]);
      let init: ts.Expression | undefined = args[1] && stripExpr(args[1]);
      if (target && ts.isNewExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === 'Request') {
        init = target.arguments?.[1] && stripExpr(target.arguments[1]);
        target = target.arguments?.[0] && stripExpr(target.arguments[0]);
      }
      url = target;
      const m = init && ts.isObjectLiteralExpression(init) ? prop(init, 'method') : undefined;
      method = m ? this.evalString(m) ?? '{}' : 'GET';
    } else {
      const inst = !hints.axios ? null : ts.isPropertyAccessExpression(callee) ? this.axiosOf(callee.expression, sf) : this.axiosOf(callee, sf);
      if (inst) {
        via = 'axios';
        base = inst.base;
        const verb = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
        const cfgAt = (i: number) => { const c = args[i] && stripExpr(args[i]); return c && ts.isObjectLiteralExpression(c) ? c : undefined; };
        if (verb === null || verb === 'request') {
          const cfg = cfgAt(0) ?? cfgAt(1);
          url = verb === null && args[0] && !ts.isObjectLiteralExpression(stripExpr(args[0])) ? args[0] : cfg ? prop(cfg, 'url') : undefined;
          const m = cfg ? prop(cfg, 'method') : undefined;
          method = m ? this.evalString(m) ?? '{}' : 'GET';
          const b = cfg ? prop(cfg, 'baseURL') : undefined;
          if (b) base = this.evalString(b);
        } else if (['get', 'delete', 'head', 'options', 'post', 'put', 'patch'].includes(verb)) {
          url = args[0];
          method = verb.toUpperCase();
          const cfg = cfgAt(['post', 'put', 'patch'].includes(verb) ? 2 : 1);
          const b = cfg ? prop(cfg, 'baseURL') : undefined;
          if (b) base = this.evalString(b);
        } else return false;
      } else if (hints.angular && ts.isPropertyAccessExpression(callee) && ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'jsonp', 'request'].includes(callee.name.text) &&
                 this.typedAs(callee.expression, 'HttpClient')) {
        via = 'HttpClient';
        if (callee.name.text === 'request') {
          const m = args[0] && stripExpr(args[0]);
          method = m && ts.isStringLiteralLike(m) ? m.text : this.evalString(m) ?? '{}';
          url = args[1];
        } else {
          method = callee.name.text === 'jsonp' ? 'GET' : callee.name.text.toUpperCase();
          url = args[0];
        }
      }
    }
    if (via === null) return false;
    const file = this.rel(sf), line = this.line(sf, n);
    const all = url ? this.evalVariants(url) : null;
    const variants = all && all.some(v => v !== '') ? all.filter(v => v !== '') : null;
    for (const written of variants ?? [null]) this.recordCall(sf, callee, owner, file, line, via, method, base, written, test);
    return true;
  }

  private recordCall(sf: ts.SourceFile, callee: ts.Expression, owner: string, file: string, line: number, via: string, method: string | null, base: string | null, written: string | null, test: boolean): void {
    let full = written;
    if (written !== null && base !== null && !/^[a-z][a-z0-9+.\-]*:\/\//i.test(written)) full = base.replace(/\/+$/, '') + '/' + written.replace(/^\/+/, '');
    else if (written !== null && base === null && via === 'axios' && !/^[a-z][a-z0-9+.\-]*:\/\//i.test(written) && this.axiosOf(ts.isPropertyAccessExpression(callee) ? callee.expression : callee, sf) !== null
             && !(ts.isIdentifier(stripExpr(ts.isPropertyAccessExpression(callee) ? callee.expression : callee)))) full = '{}' + (written.startsWith('/') ? '' : '/') + written;
    const verb = (method ?? 'GET').toUpperCase();
    const where = full !== null ? routes.callPath(full) : { host: null, path: null };
    if (where.path === null) {
      this.facts.gap('HTTP call whose address is not in the code', owner, file, line, via);
      return;
    }
    const keyVerb = /^[A-Z]+$/.test(verb) ? verb : 'ANY';
    const key = `${keyVerb} ${where.path}`;
    const route = this.facts.entity(`http:route:${key}`, 'http_route', key);
    void route;
    const edge = this.facts.edge(owner, 'calls_http', `http:route:${key}`, file, line);
    edge.attrs.text = `${keyVerb} ${full}`;
    edge.attrs.via = via;
    if (where.host) edge.attrs.host = where.host;
    if (test) edge.attrs.test = true;
  }

  private routerOf(expr: ts.Expression): RouterInfo | null {
    const e = stripExpr(expr);
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      for (const d of this.declarations(ts.isPropertyAccessExpression(e) ? e.name : e)) {
        const r = this.routers.get(d);
        if (r) return r;
        // A router imported from another file, exported there as a whole (module.exports = router).
        if (ts.isSourceFile(d)) { const x = this.exportsRouter.get(this.rel(d)); if (x) return this.routers.get(x) ?? null; }
        if (ts.isVariableDeclaration(d) && d.initializer) {
          const req = requireOf(d.initializer);
          if (req) { const r2 = this.routerOfModule(req, d.getSourceFile()); if (r2) return r2; }
        }
        if (ts.isBinaryExpression(d) || ts.isExpressionStatement(d) || ts.isExportAssignment(d) || ts.isPropertyAccessExpression(d)) {
          const x = this.exportsRouter.get(this.rel(d.getSourceFile()));
          if (x) return this.routers.get(x) ?? null;
        }
      }
      return null;
    }
    if (ts.isCallExpression(e)) {
      const req = requireOf(e);
      if (req) return this.routerOfModule(req, e.getSourceFile());
      // Router().use(a).use(b): the router the whole chain is assigned to or exported as.
      let top: ts.Node = e;
      while (ts.isPropertyAccessExpression(top.parent) && top.parent.expression === top && ts.isCallExpression(top.parent.parent) && top.parent.parent.expression === top.parent) top = top.parent.parent;
      while (ts.isParenthesizedExpression(top.parent) || ts.isAsExpression(top.parent)) top = top.parent;
      const holder = ts.isVariableDeclaration(top.parent) || ts.isExportAssignment(top.parent) ? top.parent
        : ts.isBinaryExpression(top.parent) && top.parent.right === top && ts.isExpressionStatement(top.parent.parent) ? top.parent.parent : null;
      const chained = holder ? this.routers.get(holder) : undefined;
      if (chained) return chained;
      // A function that builds and returns a router.
      const callee = stripExpr(e.expression);
      const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
      const fn = nameNode && this.entityOf(nameNode);
      const decl = fn ? this.returnsRouter.get(fn) : undefined;
      if (decl) return this.routers.get(decl) ?? null;
    }
    return null;
  }

  private routerOfModule(spec: string, sf: ts.SourceFile): RouterInfo | null {
    const target = this.resolve(spec, sf.fileName);
    if (!target) return null;
    const decl = this.exportsRouter.get(this.sourceOf.get(target)!);
    return decl ? this.routers.get(decl) ?? null : null;
  }

  private express(sf: ts.SourceFile, n: ts.CallExpression, callee: ts.PropertyAccessExpression, name: string, owner: string, test: boolean): boolean {
    let routerExpr = callee.expression;
    let paths: string[] | null = null;
    let pathArg: ts.Expression | undefined;
    let rest = [...n.arguments];
    // router.route('/orders/:id').get(h).post(h)
    let inner = stripExpr(routerExpr);
    while (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && (Verbs.includes(inner.expression.name.text) || inner.expression.name.text === 'route')) {
      if (inner.expression.name.text === 'route') { pathArg = inner.arguments[0]; routerExpr = inner.expression.expression; break; }
      inner = stripExpr(inner.expression.expression);
    }
    const viaRoute = pathArg !== undefined;
    const router = this.routerOf(routerExpr);
    if (!router) return false;
    const file = this.rel(sf), line = this.line(sf, n);
    if (name === 'use') {
      // routes.forEach(r => router.use(r.path, r.route)), routes a list written in the code: one mount for each item.
      const loop = this.loopObjects(n);
      const prop = (a: ts.Expression): string | null => {
        const x = stripExpr(a);
        return loop && ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === loop.param ? x.name.text : null;
      };
      if (loop && rest.some(a => prop(a) !== null)) {
        for (const item of loop.items) {
          const value = (k: string): ts.Expression | undefined => {
            const pa = item.properties.find(p => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === k);
            return pa ? (pa as ts.PropertyAssignment).initializer : undefined;
          };
          const args = rest.map(a => { const k = prop(a); return k === null ? a : value(k); });
          if (args.every(a => a !== undefined)) this.mount(router, args as ts.Expression[], file, line);
        }
        return true;
      }
      this.mount(router, rest, file, line);
      return true;
    }
    if (name === 'route') return true;
    if (!Verbs.includes(name)) return false;
    if (!viaRoute) {
      if (name === 'get' && rest.length === 1) return true; // app.get('setting'): a setting, not a route
      pathArg = rest[0];
      rest = rest.slice(1);
    }
    if (!pathArg) return true;
    paths = this.evalStrings(stripExpr(pathArg));
    if (!paths) {
      this.facts.gap(ts.isRegularExpressionLiteral(stripExpr(pathArg)) ? 'route given as a regular expression: not read' : 'route path worked out when the program runs', owner, file, line);
      return true;
    }
    const handlers = rest;
    const last = handlers[handlers.length - 1];
    let handler = owner, handlerText: string | null = null;
    if (last) {
      const fn = handlerFunction(last);
      const id = fn ? this.declToId.get(fn) ?? this.bodyToId.get(fn) : null;
      const named = !fn ? this.handlerEntity(last) : null;
      if (id) handler = id;
      else if (named) handler = named;
      else handlerText = last.getText(sf).slice(0, 80);
    }
    const middleware = handlers.slice(0, -1).map(h => stripExpr(h).getText(sf).replace(/\s+/g, ' ').slice(0, 60));
    this.pending.push({ router: router.id, verb: name, paths, handler, handlerText, middleware, file, line, test });
    return true;
  }

  private mount(router: RouterInfo, args: ts.Expression[], file: string, line: number): void {
    let prefixes = [''];
    let rest = args;
    if (rest[0] && !this.routerOf(rest[0]) && !handlerFunction(rest[0])) {
      const p = this.evalStrings(stripExpr(rest[0]));
      if (p) { prefixes = p; rest = rest.slice(1); }
      else if (ts.isStringLiteralLike(rest[0]) || ts.isTemplateExpression(rest[0])) { prefixes = ['{}']; rest = rest.slice(1); }
    }
    for (const a of rest) {
      const child = this.routerOf(a);
      if (child && child !== router) this.mounts.push({ parent: router.id, prefixes, child: child.id, file, line });
    }
  }

  /** loopItems, when the items are objects written out in the code. */
  private loopObjects(n: ts.Node): { param: string; items: ts.ObjectLiteralExpression[] } | null {
    const loop = this.loopItems(n);
    const items = loop?.items.filter(ts.isObjectLiteralExpression) ?? [];
    return loop && items.length > 0 ? { param: loop.param, items } : null;
  }

  /** For code inside list.forEach(x => ...) or for (const x of list), list written out in the code: x and the items of the list. */
  private loopItems(n: ts.Node): { param: string; items: ts.Expression[] } | null {
    for (let p: ts.Node | undefined = n.parent; p && !ts.isSourceFile(p); p = p.parent) {
      if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer)) {
        const d = p.initializer.declarations[0];
        const items = d && ts.isIdentifier(d.name) ? this.arrayItems(p.expression, 0) : null;
        return items ? { param: (d.name as ts.Identifier).text, items } : null;
      }
      if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
        const call = p.parent;
        const first = p.parameters[0];
        if (!first || !ts.isIdentifier(first.name) || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !['forEach', 'map', 'filter', 'some', 'every'].includes(call.expression.name.text)) return null;
        const items = this.arrayItems(call.expression.expression, 0);
        return items ? { param: first.name.text, items } : null;
      }
      if (ts.isFunctionLike(p)) return null;
    }
    return null;
  }

  private arrayItems(expr: ts.Expression, depth: number): ts.Expression[] | null {
    let e = stripExpr(expr);
    if (depth > 3) return null;
    if (ts.isIdentifier(e)) {
      const d = this.declarations(e).find(ts.isVariableDeclaration);
      if (!d?.initializer || !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return null;
      e = stripExpr(d.initializer);
    }
    if (!ts.isArrayLiteralExpression(e)) return null;
    const out: ts.Expression[] = [];
    for (const el of e.elements) {
      const x = stripExpr(el as ts.Expression);
      if (ts.isSpreadElement(x)) { const inner = this.arrayItems(x.expression, depth + 1); if (!inner) return null; out.push(...inner); }
      else out.push(x);
    }
    return out.length > 0 ? out : null;
  }

  /** The function a handler argument names: an identifier, a method (controller.list), a wrapper call (asyncHandler(list)). */
  private handlerEntity(arg: ts.Expression): string | null {
    const e = stripExpr(arg);
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const id = this.entityOf(ts.isPropertyAccessExpression(e) ? e.name : e);
      const kind = id ? this.facts.entities.get(id)?.kind : null;
      return kind === 'function' || kind === 'method' ? id : null;
    }
    if (ts.isCallExpression(e) && e.arguments.length > 0) {
      // controller.list.bind(controller)
      if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'bind') return this.handlerEntity(e.expression.expression);
      return this.handlerEntity(e.arguments[e.arguments.length - 1]);
    }
    return null;
  }

  private prefixes(router: string, seen: Set<string> = new Set()): { path: string; exact: boolean; viaInferred: boolean }[] {
    const info = this.routersById.get(router);
    if (seen.has(router)) return [{ path: '', exact: false, viaInferred: true }];
    seen.add(router);
    const parents = this.mounts.filter(m => m.child === router);
    if (parents.length === 0) return [{ path: '', exact: info?.kind === 'app', viaInferred: false }];
    const out: { path: string; exact: boolean; viaInferred: boolean }[] = [];
    for (const m of parents)
      for (const p of this.prefixes(m.parent, new Set(seen)))
        for (const x of m.prefixes) out.push({ path: routes.join(p.path, x), exact: p.exact && x !== '{}', viaInferred: p.viaInferred });
    return out;
  }

  private finishExpress(): void {
    const unmounted = new Set<string>();
    for (const r of this.pending) {
      for (const pre of this.prefixes(r.router)) {
        if (!pre.exact) unmounted.add(r.router);
        for (const p of r.paths) {
          const path = routes.join(pre.path, p);
          const edge = this.serve(r.handler, r.verb === 'all' ? 'ANY' : r.verb.toUpperCase(), path, r.file, r.line, 'express', !pre.exact, r.test);
          if (edge && r.middleware.length > 0) edge.attrs.middleware = r.middleware;
          if (edge && r.handlerText) edge.attrs.handler_text = r.handlerText;
        }
      }
    }
    for (const id of unmounted) {
      const info = this.routersById.get(id)!;
      if (info.kind === 'router')
        this.facts.gap('router mounted nowhere the reader could see: a prefix may come in front of its routes', id, info.file, info.line);
    }
  }

  private serve(src: string, verb: string, path: string, file: string, line: number, via: string, partial: boolean, test: boolean) {
    let first = null;
    for (const key of routes.serveKeys(verb, routes.template(path))) {
      this.facts.entity(`http:route:${key}`, 'http_route', key);
      const edge = this.facts.edge(src, 'serves_http', `http:route:${key}`, file, line, partial ? 'inferred' : 'parsed');
      edge.attrs.text = `${verb} ${path}`;
      edge.attrs.via = via;
      if (partial) edge.attrs.partial = true;
      if (test) edge.attrs.test = true;
      first ??= edge;
    }
    return first;
  }

  private nextRoutes(files: ts.SourceFile[]): void {
    const byProject = new Map<Project, ts.SourceFile[]>();
    for (const sf of files) {
      const p = this.ws.projectOf(this.rel(sf));
      if (!p.frameworks.includes('next.js')) continue;
      (byProject.get(p) ?? byProject.set(p, []).get(p)!).push(sf);
    }
    for (const [p, list] of byProject) {
      const basePath = this.nextBasePath(p);
      const at = (d: string) => (p.dir ? `${p.dir}/${d}` : d);
      const appDirs = [at('app'), at('src/app')], pageDirs = [at('pages'), at('src/pages')];
      for (const sf of list) {
        const file = this.rel(sf);
        const app = appDirs.find(d => file.startsWith(d + '/'));
        const pages = pageDirs.find(d => file.startsWith(d + '/'));
        if (app) this.appRoute(sf, file, file.slice(app.length + 1), basePath);
        else if (pages) this.pagesRoute(sf, file, file.slice(pages.length + 1), basePath);
      }
    }
  }

  private nextBasePath(p: Project): string {
    for (const f of this.ws.others.filter(o => /next\.config\.(js|mjs|cjs|ts)$/.test(o) && posix.dirname(o) === (p.dir || '.'))) {
      try {
        const m = /basePath\s*:\s*['"`]([^'"`]*)['"`]/.exec(readFileSync(join(this.root, f), 'utf8'));
        if (m) return m[1];
      } catch { /* not readable */ }
    }
    return '';
  }

  private appRoute(sf: ts.SourceFile, file: string, inside: string, basePath: string): void {
    const parts = inside.split('/');
    const name = parts.pop()!;
    if (parts.some(s => s.startsWith('_') || /^\(\.+\)/.test(s))) return;
    const segments = parts.filter(s => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
    const path = routes.join(basePath, ...segments);
    if (/^route\.[cm]?[jt]sx?$/.test(name)) {
      const exports = this.moduleExports(sf);
      for (const verb of NextVerbs) {
        const id = exports.get(verb);
        if (id === undefined) continue;
        this.serve(id ?? `js:module:${file}`, verb, path, file, this.exportLine(sf, verb), 'next route handler', false, false);
      }
    } else if (/^page\.([cm]?[jt]sx?|mdx)$/.test(name)) {
      const id = this.moduleExports(sf).get('default') ?? `js:module:${file}`;
      const e = this.facts.entities.get(id);
      if (e) e.attrs.page = path;
      this.serve(id, 'GET', path, file, this.exportLine(sf, 'default'), 'next page', false, false);
    } else {
      // Metadata routes: robots.ts serves /robots.txt, sitemap.ts /sitemap.xml, opengraph-image.tsx /opengraph-image, ...
      const m = /^(robots|sitemap|manifest|opengraph-image|twitter-image|icon|apple-icon)\.[cm]?[jt]sx?$/.exec(name);
      if (!m) return;
      const served = { robots: 'robots.txt', sitemap: 'sitemap.xml', manifest: 'manifest.webmanifest' }[m[1] as 'robots'] ?? m[1];
      if ((m[1] === 'robots' || m[1] === 'manifest') && segments.length > 0) return; // only at the root
      const id = this.moduleExports(sf).get('default') ?? `js:module:${file}`;
      this.serve(id, 'GET', routes.join(path, served), file, this.exportLine(sf, 'default'), 'next metadata route', false, false);
    }
  }

  private pagesRoute(sf: ts.SourceFile, file: string, inside: string, basePath: string): void {
    const bare = inside.replace(/\.[cm]?[jt]sx?$|\.mdx$/, '');
    if (/(^|\/)_(app|document|error|middleware)$/.test(bare) || /(^|\/)_/.test(bare)) return;
    const segments = bare.split('/');
    if (segments[segments.length - 1] === 'index') segments.pop();
    const path = routes.join(basePath, ...segments);
    const id = this.moduleExports(sf).get('default') ?? `js:module:${file}`;
    if (segments[0] === 'api') {
      const verbs = new Set<string>();
      const look = (n: ts.Node): void => {
        if (ts.isBinaryExpression(n) && /^(===|==|!==|!=)$/.test(n.operatorToken.getText(sf)) && /\.method$/.test(stripExpr(n.left).getText(sf)) && ts.isStringLiteralLike(n.right)) verbs.add(n.right.text.toUpperCase());
        if (ts.isSwitchStatement(n) && /\.method$/.test(n.expression.getText(sf)))
          for (const c of n.caseBlock.clauses) if (ts.isCaseClause(c) && ts.isStringLiteralLike(c.expression)) verbs.add(c.expression.text.toUpperCase());
        ts.forEachChild(n, look);
      };
      look(sf);
      for (const v of verbs.size > 0 ? [...verbs].filter(v => NextVerbs.includes(v)) : ['ANY'])
        this.serve(id, v, path, file, this.exportLine(sf, 'default'), 'next api route', false, false);
    } else {
      const e = this.facts.entities.get(id);
      if (e) e.attrs.page = path;
      this.serve(id, 'GET', path, file, this.exportLine(sf, 'default'), 'next page', false, false);
    }
  }

  private moduleExports(sf: ts.SourceFile): Map<string, string | null> {
    const out = new Map<string, string | null>();
    const sym = this.checker.getSymbolAtLocation(sf);
    if (!sym) return out;
    for (const ex of this.checker.getExportsOfModule(sym)) {
      let id: string | null = null;
      const t = this.target(ex);
      for (const d of t?.declarations ?? []) {
        id = this.declToId.get(d) ?? (ts.isExportAssignment(d) ? this.declToId.get(d) ?? (ts.isIdentifier(d.expression) ? this.entityOf(d.expression) : null) : null);
        if (!id && ts.isVariableDeclaration(d) && d.initializer) {
          const init = stripExpr(d.initializer);
          id = ts.isIdentifier(init) ? this.entityOf(init) : null;
        }
        if (id) break;
      }
      out.set(ex.escapedName === 'default' ? 'default' : ex.name, id);
    }
    return out;
  }

  private exportLine(sf: ts.SourceFile, name: string): number {
    const sym = this.checker.getSymbolAtLocation(sf);
    const ex = sym ? this.checker.getExportsOfModule(sym).find(e => (e.escapedName === 'default' ? 'default' : e.name) === name) : undefined;
    const d = ex?.declarations?.[0];
    return d && d.getSourceFile() === sf ? this.line(sf, d) : 1;
  }

  /** The text of a string the code builds, as far as the code itself says it: {} for a part known only when it runs. */
  evalString(n: ts.Expression | undefined, depth = 0): string | null {
    if (!n || depth > 8) return null;
    const e = stripExpr(n);
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTemplateExpression(e)) {
      let s = e.head.text;
      for (const span of e.templateSpans) s += (this.evalString(span.expression, depth + 1) ?? '{}') + span.literal.text;
      return s;
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = this.evalString(e.left, depth + 1), r = this.evalString(e.right, depth + 1);
      if (l === null && r === null) return null;
      return (l ?? '{}') + (r ?? '{}');
    }
    if (ts.isNumericLiteral(e)) return e.text;
    if (isProcessEnv(e) || isImportMetaEnv(e)) return null;
    if (ts.isPropertyAccessExpression(e) && (isProcessEnv(stripExpr(e.expression)) || isImportMetaEnv(stripExpr(e.expression)))) return null;
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      for (const d of this.declarations(ts.isPropertyAccessExpression(e) ? e.name : e)) {
        if ((ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d) || ts.isEnumMember(d)) && d.initializer) {
          if (ts.isVariableDeclaration(d) && !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) && !ts.isStringLiteralLike(stripExpr(d.initializer))) continue;
          return this.evalString(d.initializer, depth + 1);
        }
        if (ts.isShorthandPropertyAssignment(d)) {
          const v = this.checker.getShorthandAssignmentValueSymbol(d)?.declarations?.[0];
          if (v && ts.isVariableDeclaration(v) && v.initializer) return this.evalString(v.initializer, depth + 1);
        }
      }
      return null;
    }
    if (ts.isCallExpression(e)) {
      const c = stripExpr(e.expression);
      if (ts.isPropertyAccessExpression(c) && ['toString', 'trim', 'toLowerCase'].includes(c.name.text)) return this.evalString(c.expression, depth + 1);
      if (ts.isIdentifier(c) && c.text === 'String' && e.arguments[0]) return this.evalString(e.arguments[0], depth + 1);
      if (ts.isPropertyAccessExpression(c) && c.name.text === 'join' && ts.isArrayLiteralExpression(stripExpr(c.expression))) {
        const sep = e.arguments[0] ? this.evalString(e.arguments[0], depth + 1) : ',';
        return (stripExpr(c.expression) as ts.ArrayLiteralExpression).elements.map(x => this.evalString(x, depth + 1) ?? '{}').join(sep ?? ',');
      }
      return null;
    }
    if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'URL' && e.arguments?.length) {
      const path = this.evalString(e.arguments[0], depth + 1);
      if (path && /^[a-z][a-z0-9+.\-]*:\/\//i.test(path)) return path;
      const baseUrl = e.arguments[1] ? this.evalString(e.arguments[1], depth + 1) ?? '{}' : '{}';
      return path === null ? null : baseUrl.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
    }
    if (ts.isConditionalExpression(e)) {
      const a = this.evalString(e.whenTrue, depth + 1), b = this.evalString(e.whenFalse, depth + 1);
      return a !== null && a === b ? a : null;
    }
    return null;
  }

  /** The strings an address can be when the code picks between written parts ('/articles' + (feed ? '/feed' : '')): at most 8. */
  evalVariants(n: ts.Expression | undefined, depth = 0): string[] | null {
    if (!n || depth > 8) return null;
    const e = stripExpr(n);
    const cross = (a: string[], b: string[]) => a.flatMap(x => b.map(y => x + y)).slice(0, 8);
    if (ts.isConditionalExpression(e)) {
      const a = this.evalVariants(e.whenTrue, depth + 1), b = this.evalVariants(e.whenFalse, depth + 1);
      if (a === null && b === null) return null;
      return [...new Set([...(a ?? ['{}']), ...(b ?? ['{}'])])].slice(0, 8);
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = this.evalVariants(e.left, depth + 1), r = this.evalVariants(e.right, depth + 1);
      if (l === null && r === null) return null;
      return cross(l ?? ['{}'], r ?? ['{}']);
    }
    if (ts.isTemplateExpression(e)) {
      let out = [e.head.text];
      for (const span of e.templateSpans) out = cross(cross(out, this.evalVariants(span.expression, depth + 1) ?? ['{}']), [span.literal.text]);
      return out;
    }
    if (ts.isIdentifier(e)) {
      for (const d of this.declarations(e))
        if (ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) return this.evalVariants(d.initializer, depth + 1);
    }
    const one = this.evalString(e, depth);
    return one === null ? null : [one];
  }

  /** One string or a list of strings (Express and Nest take both). */
  evalStrings(e: ts.Expression): string[] | null {
    if (ts.isArrayLiteralExpression(e)) {
      const all = e.elements.map(x => this.evalString(x));
      return all.every((x): x is string => x !== null) && all.length > 0 ? all : null;
    }
    const one = this.evalString(e);
    return one === null ? null : [one];
  }
}

function base(): ts.CompilerOptions {
  return {
    allowJs: true, checkJs: false, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: false, jsx: ts.JsxEmit.Preserve,
    allowArbitraryExtensions: true, noEmit: true,
  };
}

export function configKey(name: string): string {
  return `config:key:${name.toLowerCase()}`;
}

function languageOf(file: string): string {
  if (/\.vue$/i.test(file)) return 'vue';
  if (/\.svelte$/i.test(file)) return 'svelte';
  if (/\.[cm]?tsx?$/i.test(file)) return 'typescript';
  return 'javascript';
}

function stripExpr(e: ts.Expression): ts.Expression {
  while (true) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
    else return e;
  }
}

function isFunction(e: ts.Node | undefined): boolean {
  return !!e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));
}

/** What a chain of Router().use(a).get('/x', h) calls starts from: Router(). */
function chainBase(e: ts.Expression): ts.Expression {
  while (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && (e.expression.name.text === 'use' || e.expression.name.text === 'route' || Verbs.includes(e.expression.name.text))) {
    const base = stripExpr(e.expression.expression);
    if (!ts.isCallExpression(base)) return e;
    e = base;
  }
  return e;
}

/** The function in wrapper(fn) or wrapper(options, fn), when the call's last argument is one written in place. */
function wrappedFunction(e: ts.Expression): ts.FunctionLikeDeclaration | null {
  if (!ts.isCallExpression(e) || e.arguments.length === 0) return null;
  const callee = stripExpr(e.expression);
  if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return null;
  const last = stripExpr(e.arguments[e.arguments.length - 1]);
  return ts.isArrowFunction(last) || ts.isFunctionExpression(last) ? last : null;
}

function handlerFunction(arg: ts.Expression): ts.FunctionLikeDeclaration | null {
  const e = stripExpr(arg);
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return e;
  if (ts.isCallExpression(e) && e.arguments.length > 0) {
    const last = stripExpr(e.arguments[e.arguments.length - 1]);
    if (ts.isArrowFunction(last) || ts.isFunctionExpression(last)) return last;
  }
  return null;
}

function requireOf(e: ts.Expression): string | null {
  let x = stripExpr(e);
  if (ts.isPropertyAccessExpression(x)) x = stripExpr(x.expression);
  if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === 'require' && x.arguments.length === 1 && ts.isStringLiteralLike(x.arguments[0]))
    return x.arguments[0].text;
  return null;
}

function isProcessEnv(e: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(e) && e.name.text === 'env' && ts.isIdentifier(e.expression) && e.expression.text === 'process';
}

function isImportMetaEnv(e: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(e) && e.name.text === 'env' && ts.isMetaProperty(e.expression);
}

function prop(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
  }
  return undefined;
}

/** "" for module.exports = ..., the name for exports.name = ... and module.exports.name = ..., null for anything else. */
function commonJsTarget(left: ts.Expression): string | null {
  if (!ts.isPropertyAccessExpression(left)) return null;
  const isModuleExports = (x: ts.Expression) => ts.isPropertyAccessExpression(x) && x.name.text === 'exports' && ts.isIdentifier(x.expression) && x.expression.text === 'module';
  if (isModuleExports(left)) return '';
  if (ts.isIdentifier(left.expression) && left.expression.text === 'exports') return left.name.text;
  if (isModuleExports(left.expression)) return left.name.text;
  return null;
}

function expressType(text: string, imports: Map<string, Import>): 'app' | 'router' | null {
  const t = text.trim();
  const m = /^(?:(\w+)\.)?(Express|Application|Router|IRouter)$/.exec(t);
  if (!m) return null;
  const from = m[1] ? imports.get(m[1]) : imports.get(m[2]);
  if (from?.spec !== 'express') return null;
  return m[2] === 'Router' || m[2] === 'IRouter' ? 'router' : 'app';
}

function moduleSpecifiers(sf: ts.SourceFile): [string, ts.Node][] {
  const out: [string, ts.Node][] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      if (!(ts.isImportDeclaration(n) && n.importClause?.isTypeOnly)) out.push([n.moduleSpecifier.text, n]);
      return;
    }
    if (ts.isCallExpression(n) && n.arguments.length === 1 && ts.isStringLiteralLike(n.arguments[0]) &&
        ((ts.isIdentifier(n.expression) && n.expression.text === 'require') || n.expression.kind === ts.SyntaxKind.ImportKeyword))
      out.push([n.arguments[0].text, n]);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export function packageName(spec: string): string | null {
  if (spec.startsWith('node:')) return spec.split('/')[0];
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (!name || name.startsWith('.') || /[^A-Za-z0-9@/._\-~]/.test(name)) return null;
  return Builtins.has(name) ? `node:${name}` : name;
}

function summary(n: ts.Node): string | null {
  const docs = (n as { jsDoc?: ts.JSDoc[] }).jsDoc;
  const holder = docs?.length ? n : ts.isVariableDeclaration(n) && n.parent?.parent && (n.parent.parent as { jsDoc?: ts.JSDoc[] }).jsDoc?.length ? n.parent.parent : null;
  const doc = (holder as { jsDoc?: ts.JSDoc[] } | null)?.jsDoc?.[0];
  if (!doc?.comment) return null;
  const text = (typeof doc.comment === 'string' ? doc.comment : ts.getTextOfJSDocComment(doc.comment) ?? '').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
  if (text.length === 0) return null;
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

function signature(sf: ts.SourceFile, n: ts.SignatureDeclaration, name: string): string {
  const params = n.parameters.map(p => p.getText(sf)).join(', ').replace(/\s+/g, ' ');
  const ret = n.type ? `: ${n.type.getText(sf).replace(/\s+/g, ' ')}` : '';
  const s = `${name}(${params})${ret}`;
  return s.length > 240 ? s.slice(0, 240) + '…' : s;
}

function modifiers(n: ts.Node): string[] {
  const out: string[] = [];
  for (const m of (ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined) ?? []) {
    if (m.kind === ts.SyntaxKind.AsyncKeyword) out.push('async');
    else if (m.kind === ts.SyntaxKind.StaticKeyword) out.push('static');
    else if (m.kind === ts.SyntaxKind.PrivateKeyword) out.push('private');
    else if (m.kind === ts.SyntaxKind.ProtectedKeyword) out.push('protected');
    else if (m.kind === ts.SyntaxKind.AbstractKeyword) out.push('abstract');
    else if (m.kind === ts.SyntaxKind.ExportKeyword) out.push('export');
  }
  return out;
}

function decorators(sf: ts.SourceFile, n: ts.Node): string[] {
  if (!ts.canHaveDecorators(n)) return [];
  return (ts.getDecorators(n) ?? []).map(d => {
    const t = d.expression.getText(sf).replace(/\s+/g, ' ');
    return t.length > 120 ? t.slice(0, 120) + '…' : t;
  });
}

/** The script block of a Vue or Svelte file, with every other line left empty so line numbers stay the same. */
export function scriptBlock(text: string): { text: string; lang: 'ts' | 'js' } {
  const out = text.split('\n').map(() => '');
  let lang: 'ts' | 'js' = 'js';
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (/lang\s*=\s*["']ts["']/i.test(m[1])) lang = 'ts';
    const start = text.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length - 1;
    const lines = m[2].split('\n');
    const firstOffset = text.slice(0, m.index + m[0].indexOf('>') + 1).length - text.slice(0, m.index + m[0].indexOf('>') + 1).lastIndexOf('\n') - 1;
    lines.forEach((l, i) => { out[start + i] = (i === 0 ? ' '.repeat(Math.max(0, firstOffset)) : '') + l; });
  }
  return { text: out.join('\n'), lang };
}
