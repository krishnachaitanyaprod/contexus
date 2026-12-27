import ts from 'typescript';
import { PathMap } from './files.js';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, posix, dirname, resolve as resolvePath, relative } from 'node:path';
import { Facts, fileHash, sha, type Edge } from './facts.js';
import * as routes from './routes.js';
import { Workspace, Project, isTest, WithoutRules } from './workspace.js';
import * as locks from './locks.js';
import { value as maskValue, maskCode } from './redact.js';
import { migrationOrder } from './sql.js';
import { Libraries, inCatch, conditional, background, plural } from './libraries.js';

// Reads a repository with the TypeScript compiler, in memory: nothing is run or installed, and dependencies are not
// read (a call into a package is recorded by its name). The whole repository is one program, so a call from one
// package of a monorepo into another is followed to the function it reaches.

const Verbs = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'all'];
const MountLike = /^[a-z]\w*Use$/;   // an app's own way to mount: app.lazyUse('/admin/', require('./admin'))
const HttpVerbs = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const ClientVerbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'del']);
// The name a Passport strategy has when PassportStrategy(Strategy) is given none.
const PassportNames: Record<string, string> = {
  'passport-jwt': 'jwt', 'passport-local': 'local', 'passport-anonymous': 'anonymous', 'passport-http-bearer': 'bearer', 'passport-google-oauth20': 'google',
  'passport-google-oauth2': 'google', 'passport-github2': 'github', 'passport-github': 'github', 'passport-facebook': 'facebook', 'passport-apple': 'apple',
  'passport-headerapikey': 'headerapikey', 'passport-custom': 'custom', 'passport-oauth2': 'oauth2', 'passport-twitter': 'twitter', 'passport-discord': 'discord',
  'passport-microsoft': 'microsoft', 'passport-openidconnect': 'openidconnect', '@node-saml/passport-saml': 'saml', 'passport-saml': 'saml', 'passport-magic-login': 'magiclogin',
};
// Packages called as fetch is: (address, { method, ... }).
const FetchPackages = new Set(['node-fetch', 'cross-fetch', 'isomorphic-fetch', 'isomorphic-unfetch', 'unfetch', 'ofetch', 'ky', 'got', 'undici', 'superagent']);
const FetchNames = new Set(['fetch', 'ofetch', '$fetch', 'request', 'got', 'ky']);
// Packages with a method per verb: ky.get(address), got.post(address), superagent.get(address).
const ClientPackages = new Set(['ky', 'got', 'superagent', 'ofetch']);
const NestVerbs: Record<string, string> = { Get: 'GET', Post: 'POST', Put: 'PUT', Delete: 'DELETE', Patch: 'PATCH', Options: 'OPTIONS', Head: 'HEAD', All: 'ANY' };
const NextVerbs = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
// Route decorators besides NestJS: routing-controllers, tsoa, Ts.ED, overnightjs (@Get), inversify (@httpGet), and a repository's own.
const DecoVerbs: Record<string, string> = { ...NestVerbs, httpGet: 'GET', httpPost: 'POST', httpPut: 'PUT', httpDelete: 'DELETE', httpPatch: 'PATCH', httpHead: 'HEAD', httpOptions: 'OPTIONS' };
const LoopbackVerbs: Record<string, string> = { get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH', del: 'DELETE', head: 'HEAD', options: 'OPTIONS' };
// The class decorator that makes a class a controller: @RestController('/workflows'), @JsonController, @Route('users'), @controller('/x').
const ControllerDeco = /^(\w*Controller|controller|Route|Path)$/;
// Other decorators on a route that check the request first: @ProjectScope('workflow:delete'), @Licensed(...), @Authorized(), @Security('jwt').
const CheckDeco = /scope|role|permission|auth|guard|licen[cs]|polic|access|require|allow|feature|throttle|limit|security|admin|protect|quota|login|token/i;
const CheckOption = /limit|scope|role|permission|licen[cs]|quota|apiKey|^auth|guard/i;
// Where a library is told the prefix of all its controllers: useExpressServer(app, { routePrefix: '/api' }).
const PrefixOption: Record<string, string> = { 'routing-controllers': 'routePrefix', 'inversify-express-utils': 'rootPath' };
// prisma.<model>.<operation>(): the operations of a Prisma model, and whether they change its table.
const PrismaOps: Record<string, boolean> = {
  findUnique: false, findUniqueOrThrow: false, findFirst: false, findFirstOrThrow: false, findMany: false, count: false, aggregate: false, groupBy: false,
  create: true, createMany: true, createManyAndReturn: true, update: true, updateMany: true, updateManyAndReturn: true, upsert: true, delete: true, deleteMany: true,
};
// Wrappers that hand back the function they are given: useCallback(fn, deps), debounce(fn, 300).
const FnWrappers = new Set(['useCallback', 'useEvent', 'useEffectEvent', 'useMemoizedFn', 'useCallbackRef', 'useStableCallback', 'debounce', 'throttle', 'memoize', 'once']);
const Builtins = new Set(builtinModules);
const MaxBytes = 1_500_000;

interface Import { spec: string; imported: string }
interface RouterInfo { id: string; kind: 'app' | 'router'; file: string; line: number; name: string; project: Project; via: string; own: string[] }
const PromiseLib = `interface PromiseLike<T> { then<A = T, B = never>(onfulfilled?: ((value: T) => A | PromiseLike<A>) | null, onrejected?: ((reason: any) => B | PromiseLike<B>) | null): PromiseLike<A | B>; }
interface Promise<T> {
  then<A = T, B = never>(onfulfilled?: ((value: T) => A | PromiseLike<A>) | null, onrejected?: ((reason: any) => B | PromiseLike<B>) | null): Promise<A | B>;
  catch<B = never>(onrejected?: ((reason: any) => B | PromiseLike<B>) | null): Promise<T | B>;
  finally(onfinally?: (() => void) | null): Promise<T>;
}
interface PromiseConstructor {
  new <T>(executor: (resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: any) => void) => void): Promise<T>;
  all<T extends readonly unknown[] | []>(values: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }>;
  allSettled(values: any): Promise<any>;
  race<T>(values: readonly T[]): Promise<Awaited<T>>;
  resolve(): Promise<void>;
  resolve<T>(value: T): Promise<Awaited<T>>;
  reject<T = never>(reason?: any): Promise<T>;
}
declare var Promise: PromiseConstructor;
type Awaited<T> = T extends null | undefined ? T : T extends object & { then(onfulfilled: infer F, ...args: infer _): any } ? F extends ((value: infer V, ...args: infer _) => any) ? Awaited<V> : never : T;
`;

/** The queue of jobs a project runs by itself: @OnJob({ name }) methods, jobRepository.queue({ name }). */
const OwnQueue = 'jobs';
interface AppUse { router: string; prefixes: string[]; mw: ts.Expression; text: string; file: string; line: number }
interface PendingRoute { router: string; verb: string; paths: string[]; handler: string; handlerText: string | null; middleware: string[]; file: string; line: number; test: boolean; mw: ts.Expression[] }
interface Mount { parent: string; prefixes: string[]; child: string; file: string; line: number }
interface AxiosInstance { base: string | null; unknown?: boolean }
interface Hints { axios: boolean; angular: boolean; nestConfig: boolean; nuxt: boolean; openapiClient: boolean }
/** What a parameter stands for at one call: the argument (with the bindings it is read in), all the rest (...args), or nothing passed. */
interface Binding { expr: ts.Expression | null; env: Env | null; rest?: Arg[]; absent?: boolean }
type Env = Map<ts.Node, Binding>;
interface Arg { expr: ts.Expression; env: Env | null }
/** An HTTP call as written: open when its method may come from somewhere else (a spread, an object not written here). */
interface Site { via: string; url: Arg | null; method: string | null; open: boolean; base: string | null; prefixUnknown: boolean; body?: Arg }
/** The names of the fields of a body, a message or an answer, as far as the code shows them. open: more may be there. seen: the code gives or reads one at all. */
interface Fields { names: Set<string>; open: boolean; seen: boolean }
/** What a value is to the code that follows it: the parsed body itself (data), or something the body is reached through (res.json(), response.data, req.body). */
interface Shape { data?: boolean; json?: boolean; props?: Record<string, Shape>; chain?: RegExp }
const BodyShape: Shape = { data: true };
/** Whether a function body holds `<name>.get('/path', …)` (or another verb) with the path written out: the mark of a function that is handed an app to add routes to. */
function registersRoutes(body: ts.Node, name: string, withHandler = false): boolean {
  let found = false;
  const walk = (x: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ts.isIdentifier(x.expression.expression) && x.expression.expression.text === name &&
        Verbs.includes(x.expression.name.text) && x.arguments.length >= 2 && ts.isStringLiteralLike(x.arguments[0]) && x.arguments[0].text.startsWith('/') &&
        (!withHandler || x.arguments.slice(1).some(a => (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) && a.parameters.length >= 2))) { found = true; return; }
    // app.use('/api/tutorials', router): the function is handed the app to mount a router of its own on.
    if (!withHandler && ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ts.isIdentifier(x.expression.expression) && x.expression.expression.text === name &&
        x.expression.name.text === 'use' && x.arguments.length >= 2 && ts.isStringLiteralLike(x.arguments[0]) && x.arguments[0].text.startsWith('/')) { found = true; return; }
    ts.forEachChild(x, walk);
  };
  walk(body);
  return found;
}

/** The request a handler is given: req.body (express, fastify), ctx.request.body (koa), await request.json() (fetch's Request), c.req.json() (hono). */
const RequestShape: Shape = { json: true, props: { body: BodyShape, request: { json: true, props: { body: BodyShape } }, req: { json: true } } };
const TrpcShape: Shape = { props: { input: BodyShape } };
const JobShape: Shape = { props: { data: BodyShape } };
/** The response each client hands back: one whose json() is the body, one that holds it (axios: data, superagent: body), or the body itself (ofetch). */
const ResponseShapes: Record<string, Shape> = {
  axios: { props: { data: BodyShape } }, $fetch: BodyShape, ofetch: BodyShape,
  superagent: { props: { body: BodyShape }, chain: /^(send|set|query|type|accept|auth|timeout|retry|field|attach|withCredentials)$/ },
  ...Object.fromEntries(['fetch', 'node-fetch', 'cross-fetch', 'isomorphic-fetch', 'isomorphic-unfetch', 'unfetch', 'ky', 'got', 'undici'].map(v => [v, { json: true }])),
};
/** Frameworks that send what the handler returns. In the others (express, koa) a returned value answers nothing. */
const ReturnAnswers = /^(fastify|hono|nest controller|decorator controller|trpc|next route handler|sveltekit endpoint|remix action|remix loader|nuxt server route)$/;

function addField(f: Fields, name: string): void {
  // A key is a short word; anything else written as one is not kept.
  if (/^\S{1,64}$/.test(name)) f.names.add(name); else f.open = true;
}

function mergeFields(into: Fields, f: Fields): void {
  for (const n of f.names) into.names.add(n);
  into.open ||= f.open;
  into.seen ||= f.seen;
}
/** A function that makes HTTP calls with an address built from its parameters: the calls inside it that do. */
interface Helper { inners: ts.CallExpression[] }
interface TrpcProc { fn: ts.Expression; owner: string | null; verb: string; checks: string[]; file: string; line: number; test: boolean }
interface NestRoute { method: string; controllerPrefixes: string[]; paths: string[]; verb: string; file: string; line: number; project: Project; version: string | null; guards: ts.Expression[]; cls: ts.ClassLikeDeclaration; validates: Validated[]; marks: string[] }
// A decorator of the repository that says who may call a route (read by a guard): @RequirePermissions(...), @Public(), @Roles('admin').
const MarkName = /auth|permission|role|scope|public|access|throttl|polic|feature|entitle|require|limit|api.?key|admin|plan|skip/i;
/** A request part checked against a class with class-validator rules: @Body() dto: CreateUserDto. */
interface Validated { part: string; dto: string; rules: string[]; file: string; line: number; piped: boolean; by?: string }
type NestTarget = { path: string; verb: string | null } | { cls: ts.ClassLikeDeclaration };
interface DecoShape { kept: string; holder: ts.Symbol | undefined; flags: Map<string, boolean> }
interface DecoRoute { method: string; classPaths: string[]; paths: string[]; verb: string; file: string; line: number; deco: ts.Identifier | null; spec: string | null; checks: string[] }

export interface ReadStats { files: number; skipped: number }

/**
 * Middleware (req, res, next) that, on some path, refuses the request instead of passing it on:
 * it answers 4xx or 5xx, answers from a caught error, or throws an access error, and does not call next there.
 */
function stopsRequest(n: ts.SignatureDeclaration): boolean {
  const ps = n.parameters.map(p => (ts.isIdentifier(p.name) ? p.name.text : ''));
  const last = n.parameters[n.parameters.length - 1];
  if (ps.length < 3 || !(/^_?next$/.test(ps[ps.length - 1]) || /NextFunction/.test(last.type?.getText() ?? ''))) return false;
  const res = ps[1], next = ps[ps.length - 1];
  const body = (n as ts.FunctionLikeDeclaration).body;
  if (!body || !res) return false;
  const callsNext = (b: ts.Node): boolean => {
    let found = false;
    const walk = (x: ts.Node): void => { if (found || (x !== b && ts.isFunctionLike(x))) return; if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === next) { found = true; return; } ts.forEachChild(x, walk); };
    walk(b);
    return found;
  };
  const refuses = (b: ts.Node, caught: boolean): boolean => {
    let found = false;
    const walk = (x: ts.Node): void => {
      if (found || (x !== b && ts.isFunctionLike(x))) return;
      if (ts.isThrowStatement(x) && x.expression && ts.isNewExpression(x.expression) && /Unauthori[sz]ed|Forbidden|Auth\w*(Exception|Error)|Access|Denied|Permission/.test(x.expression.expression.getText())) found = true;
      else if (ts.isCallExpression(x)) {
        const callee = stripExpr(x.expression);
        const status = x.arguments[0] && ts.isNumericLiteral(x.arguments[0]) ? Number(x.arguments[0].text) : null;
        const onRes = (e: ts.Expression): boolean => ts.isIdentifier(e) ? e.text === res : ts.isCallExpression(e) ? onRes(stripExpr(e.expression)) : ts.isPropertyAccessExpression(e) && onRes(stripExpr(e.expression));
        if (ts.isPropertyAccessExpression(callee) && onRes(stripExpr(callee.expression)) && /^(status|sendStatus|writeHead)$/.test(callee.name.text) && status !== null && status >= 400) found = true;
        else if (caught && (ts.isPropertyAccessExpression(callee) && onRes(stripExpr(callee.expression)) || x.arguments.some(a => ts.isIdentifier(a) && a.text === res))) found = true;
      }
      if (!found) ts.forEachChild(x, walk);
    };
    walk(b);
    return found;
  };
  let stops = false;
  const visit = (x: ts.Node): void => {
    if (stops || (x !== body && ts.isFunctionLike(x))) return;
    if (ts.isIfStatement(x)) for (const b of [x.thenStatement, x.elseStatement]) if (b && !callsNext(b) && refuses(b, false)) stops = true;
    if (ts.isCatchClause(x) && !callsNext(x.block) && refuses(x.block, true)) stops = true;
    if (!stops) ts.forEachChild(x, visit);
  };
  visit(body);
  return stops;
}

const timingOn = process.env.CONTEXUS_TIMING === '1';
let lastMark = Date.now();
/** Prints how long a phase of the read took, when CONTEXUS_TIMING=1. */
export function mark(phase: string): void {
  if (!timingOn) return;
  const now = Date.now();
  process.stderr.write(`[timing] ${phase}: ${((now - lastMark) / 1000).toFixed(1)}s\n`);
  lastMark = now;
}

export class Reader {
  private readonly sourceOf = new PathMap<string>();        // absolute program file name -> repo-relative file
  // <form method="post"> in templates (Svelte, Vue, JSX, and server templates: EJS, Pug, Handlebars, Nunjucks, HTML):
  // the page or component sends a request when it is submitted.
  private readonly forms: { file: string; line: number; action: string | null; owner?: string; method?: string; link?: boolean }[] = [];
  // res.render('account/profile'): the function shows that server template.
  private readonly renders: { owner: string; name: string; file: string; line: number }[] = [];
  private readonly svelteLayouts: { id: string; project: Project; path: string; file: string; line: number }[] = [];
  private readonly sveltePages: { project: Project; path: string }[] = [];
  private readonly virtual = new PathMap<string>();         // absolute program file name -> text (Vue, Svelte script blocks)
  private readonly declToId = new Map<ts.Node, string>();         // a declaration -> the entity it is
  private readonly bodyToId = new Map<ts.Node, string>();         // a function-like node or class -> the entity code inside it belongs to
  /** Names of get and set accessors written in the repository: reading or writing such a property runs code. */
  private readonly accessorNames = new Set<string>();
  /** Calls on a value whose type the checker does not know, by the code they are in: said as unresolved, one gap for each. */
  private readonly unboundCalls = new Map<string, { file: string; calls: { text: string; line: number }[] }>();
  /** { provide: TOKEN, useClass: X } and useFactory: what a container is told to hand out for a token. */
  private readonly providers: { key: string; classes: string[]; how: string; file: string; line: number; test: boolean }[] = [];
  /** Calls of an interface's member on an injected value, to be narrowed to what is registered for its token once every file is read. */
  private readonly injectedCalls: { key: string; edges: { id: string; impl: string }[]; test: boolean }[] = [];
  private readonly knownNames = new Set<string>();                // last names of every function, method and class: a call to anything else is not looked up
  private readonly imports = new Map<string, Map<string, Import>>(); // file -> local name -> what it imports
  private readonly routers = new Map<ts.Node, RouterInfo>();
  private readonly routersById = new Map<string, RouterInfo>();
  private readonly returnsRouter = new Map<string, ts.Node>();    // function entity -> the router it returns
  private readonly exportsRouter = new Map<string, ts.Node>();    // file -> the router it exports as a whole
  private readonly exportedFns = new Map<string, Map<string, string>>(); // file -> export name ('default': the module itself) -> function
  private readonly reexports = new Map<string, string>();         // file -> what it exports whole: module.exports = require('./app')
  private readonly madeBy: { sf: ts.SourceFile; decl: ts.VariableDeclaration; spec: string; name: string; owner: string; project: Project }[] = [];
  private readonly returnedNames: { fn: string; ident: ts.Identifier }[] = []; // return app, app not yet known as a router
  private readonly axiosInstances = new Map<ts.Node, AxiosInstance>();
  private readonly pending: PendingRoute[] = [];
  /** Schemas a function checks what it is given against, in its own body: schema.parse(body), parseRequest(request, schema). */
  private readonly bodyChecks = new Map<string, Validated[]>();
  private readonly writtenIn = new Map<string, ts.Node>();        // a runs_job edge -> the worker function written in place
  private siteContent: { sends: Fields | null; reads: Fields | null } = { sends: null, reads: null };   // of the HTTP call being recorded
  private readonly mounts: Mount[] = [];
  private readonly appUses: AppUse[] = [];
  private readonly nestRoutes: NestRoute[] = [];
  private readonly validationPipe = new Set<Project>();    // projects that make a ValidationPipe of their own (app.useGlobalPipes, APP_PIPE)
  private readonly decoRoutes: DecoRoute[] = [];
  private readonly nestMiddleware: { project: Project; names: string[]; targets: NestTarget[]; excludes: NestTarget[] }[] = [];
  // tRPC: procedures and routers found while declaring, client calls while walking, joined into routes at the end.
  private readonly trpcProcs = new Map<ts.Node, TrpcProc>();
  private readonly trpcRouters = new Map<ts.Node, ts.Expression[]>();
  private readonly trpcSends: { owner: string; file: string; line: number; path: string; verb: string; test: boolean }[] = [];
  private readonly trpcEndpoints = new Map<string, number>();
  private readonly trpcClients = new Map<ts.Node, boolean>();
  private readonly serviceClients = new Map<ts.Node, string | null>();   // a variable holding a client of an outside service -> its package
  // ts-rest: contracts (method and path of each endpoint) and the implementations that answer them, key by key.
  private readonly tsContracts = new Map<ts.Node, { obj: ts.ObjectLiteralExpression; prefix: string }>();
  private readonly tsImpls: { contract: ts.Expression; obj: ts.ObjectLiteralExpression; file: string; test: boolean }[] = [];
  private readonly nestPrefix = new Map<Project, { prefix: string | null; partial: boolean; versioning: boolean; versionPrefix?: string; versionPartial?: boolean; defaultVersion?: string | null }>();
  private readonly resolved = new Map<string, string | null>();   // containing file + specifier -> resolved absolute file
  private readonly configFor = new Map<string, ts.CompilerOptions>();
  private readonly componentIds = new Set<string>();
  private readonly hintCache = new Map<ts.SourceFile, Hints>();
  private readonly helpers = new Map<ts.Node, Helper | null>();
  private readonly listens: { handler: string; name: string; file: string; line: number; sure: boolean; test: boolean; lines?: [number, number] | null }[] = [];
  private readonly queued: { owner: string; queue: string; name: string; file: string; line: number; test: boolean; sent?: Fields | null }[] = [];   // queue.add('reset')
  private readonly workers: { handler: string; queue: string; name: string; file: string; line: number; test: boolean; fn?: ts.Node }[] = [];  // @Process('reset')
  private readonly configVars = new Map<string, string[]>();
  private readonly httpFiles = new Map<ts.SourceFile, boolean>();
  private readonly adjusted = new Map<ts.Node, boolean>();
  private readonly handedOut = new Set<string>();                 // functions a function returns in an object: const { del } = useApi()
  private readonly prismaModels = new Map<string, { table: string; file: string; line: number }>(); // client name (websiteEvent) -> its table
  /** The fields of a Prisma model that are other models: posts Post[] of User is posts -> post, a list. `owns`: the other model's rows hold the key. */
  private readonly prismaLinks = new Map<string, Map<string, { to: string; list: boolean; owns: boolean }>>();
  private libs!: Libraries;
  private readonly unresolvedAliases = new Map<string, { prefix: string; file: string; line: number; example: string; count: number; project: string }>();
  private sqlTexts: { file: string; text: string }[] = [];
  private readonly heirs: ts.ClassLikeDeclaration[] = [];        // classes that extend or implement something
  private implementors: Map<ts.Node, ts.ClassLikeDeclaration[]> | null = null; // an interface or class -> the classes declared with it
  private readonly byMemberName = new Map<string, ts.Declaration | null>();  // a member name -> the one interface member of that name
  private methodOwners: Map<string, ts.Node[]> | null = null;                // a method name -> the classes that have one

  private readonly eventWrappers = new Map<ts.Node, { kind: 'emit' | 'on'; name: number; handler: number | null } | null>();
  private envDefaults = false;                                    // while reading a prefix: an environment setting with a default is that default
  private nestConfig: Map<string, ts.ObjectLiteralExpression> | null = null; // registerAs('app', () => ({ ... })): the object for each name
  private gqlDocs = new Map<ts.Node, GqlOperation | null>();
  private gqlSends: { owner: string; file: string; line: number; op: GqlOperation; test: boolean }[] = [];
  private thisClass: ts.ClassLikeDeclaration | null = null;      // while reading an address for one subclass: what this.x is in its objects
  private subclasses: Map<ts.ClassLikeDeclaration, ts.ClassLikeDeclaration[]> | null = null;
  private looseFront = false;                                     // while reading an address: a part the reader cannot work out stands in front of the path
  private checker!: ts.TypeChecker;
  private clientFiles = new Map<ts.SourceFile, boolean>();
  private strategies: Map<string, string[]> | null = null;
  private expressStrategies: Map<string, string[]> | null = null;
  private readonly routeFiles = new Map<string, 'flat' | 'nested'>();
  private readonly passportCalls: { owner: string; names: string[]; file: string; line: number }[] = [];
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
    mark('program');
    // A file nested deeper than any person writes (60,000 chained +, generated data) would run the reader out of stack:
    // it is left out and said, and the rest is read.
    const files = roots.map(r => this.program.getSourceFile(r)).filter((s): s is ts.SourceFile => !!s).filter(sf => {
      if (depthOf(sf, MaxDepth) < MaxDepth) return true;
      this.facts.gap('file left out: its code is nested too deeply to read (generated code or data?)', null, this.rel(sf), null);
      this.facts.files.delete(this.rel(sf));
      this.stats.skipped++;
      return false;
    });
    this.prismaSchema();
    this.sqlFiles();
    for (const sf of files) this.declare(sf);
    mark('declare');
    this.madeRouters();
    this.libs = new Libraries({
      facts: this.facts, checker: () => this.checker, rel: sf => this.rel(sf), line: (sf, n) => this.line(sf, n),
      declarations: n => this.declarations(n), importsOf: sf => this.importsOf(sf), idOf: fn => this.bodyToId.get(fn),
      moduleOf: (spec, from) => { const t = this.resolve(spec, from.fileName); return t ? this.program.getSourceFile(t) ?? null : null; },
    });
    for (const sf of files) this.libs.collect(sf);
    mark('collect');
    for (const sf of files) this.walk(sf);
    mark('walk');
    this.libs.finish(this.sqlTexts);
    for (const u of this.unresolvedAliases.values())
      this.facts.gap(`imports through the path alias ${u.prefix} that the reader could not resolve: what they import is not followed`, u.project, u.file, u.line, `${u.count} import${u.count === 1 ? '' : 's'}, for example ${u.example}`);
    for (const f of this.ws.badManifests)
      this.facts.gap('package file that is not valid JSON: the packages it asks for are not known, so calls into frameworks and libraries may be read as ordinary code', null, f, null);
    if (this.ws.linksOut.length > 0)
      this.facts.gap('files reached through a link that leads outside the repository: not read', null, this.ws.linksOut[0], null,
        `${this.ws.linksOut.length} link${this.ws.linksOut.length === 1 ? '' : 's'}, for example ${this.ws.linksOut[0]}`);
    this.finishCalls();
    this.finishExpress();
    this.finishNest();
    this.finishDecorated();
    this.finishTrpc();
    this.finishTsRest();
    this.nextRoutes(files);
    this.fileRoutes(files);
    this.medusaChecks(files);
    this.medusaSubscribers(files);
    // A handler that checks the request against a schema in its own body (a Next.js route handler): the route's rules, when it has none.
    for (const e of this.facts.edges.values()) {
      const v = e.rel === 'serves_http' && !e.attrs.validates ? this.bodyChecks.get(e.src) : undefined;
      const verb = this.facts.entities.get(e.dst)?.name.split(' ')[0];
      if (v) e.attrs.validates = v.map(({ piped: _, part, ...x }) => ({ part: part || (verb === 'GET' || verb === 'DELETE' ? 'query' : 'body'), ...x }));
    }
    this.finishEvents();
    this.finishJobs();
    // A Nest config key names the environment variables registerAs reads it from.
    for (const e of this.facts.entities.values()) if (e.kind === 'config_key' && this.configVars.has(e.name)) e.attrs.env = this.configVars.get(e.name);
    this.serverTemplates();
    this.formSends();
    mark('finish passes');
    this.joinLooseCalls();
    this.dropUnservedGuesses();
    this.decoratedWaysIn();
    this.joinGraphql();
    this.handlerContent();
    this.envFiles();
    // Values given by name matter only where something switches on that name.
    const switched = new Set<string>();
    for (const e of this.facts.edges.values()) if (e.attrs.case) switched.add((e.attrs.case as { on: string }).on);
    for (const e of this.facts.edges.values()) {
      const g = e.attrs.given as Record<string, string | null> | undefined;
      if (!g) continue;
      for (const k of Object.keys(g)) if (!switched.has(k)) delete g[k];
      if (Object.keys(g).length === 0) delete e.attrs.given;
    }
    // Database files hold rows, not code: they are never opened, only named.
    const data = this.ws.all.filter(f => /\.(sqlite3?|db3?|mdb|accdb|mdf|ldf|realm|duckdb)$/i.test(f));
    if (data.length > 0) this.facts.gap('database files: they hold data, so they are never opened', null, data[0], null, `${data.length} file${data.length === 1 ? '' : 's'}: ${data.slice(0, 5).join(', ')}${data.length > 5 ? ', …' : ''}`);
  }

  /** model Website { ... @@map("website") } in the Prisma schema: the name the client uses for it, and its table. */
  private prismaSchema(): void {
    // The application's schema before those of examples and tests, when both name a model.
    const aside = (f: string) => (/(^|\/)(examples?|samples?|tests?|__tests__|fixtures?|e2e|playground|demo)\//i.test(f) ? 1 : 0);
    const relations: { child: string; parent: string; field: string; onDelete: string | null; file: string; line: number }[] = [];
    const bodies = new Map<string, string>();
    const everyBody: [string, string][] = [];   // a repository of several schemas can declare a model more than once
    // The database the schema is for: datasource db { provider = "postgresql" }, in any .prisma file of the folder.
    const engines = new Map<string, string>();
    for (const file of this.ws.others.filter(f => f.endsWith('.prisma'))) {
      let text = '';
      try { text = readFileSync(join(this.root, file), 'utf8'); } catch { /* unreadable */ }
      const p = /^\s*datasource\s+\w+\s*\{[^}]*?\bprovider\s*=\s*"(\w+)"/m.exec(text);
      if (p) engines.set(posix.dirname(file), p[1]);
    }
    for (const file of this.ws.others.filter(f => f.endsWith('.prisma')).sort((x, y) => aside(x) - aside(y) || x.split('/').length - y.split('/').length || (x < y ? -1 : 1))) {
      let text: string;
      try { text = readFileSync(join(this.root, file), 'utf8'); } catch { continue; }
      const re = /^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm;
      for (let m; (m = re.exec(text)); ) {
        const map = /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(m[2]);
        const client = m[1][0].toLowerCase() + m[1].slice(1);
        const line = text.slice(0, m.index + m[0].indexOf('model')).split('\n').length;
        everyBody.push([client, m[2]]);
        if (this.prismaModels.has(client)) continue;
        this.prismaModels.set(client, { table: map ? map[1] : m[1], file, line });
        bodies.set(client, m[2]);
        // team Team @relation(fields: [teamId], references: [id], onDelete: Cascade): this row points at a Team row.
        m[2].split('\n').forEach((l, i) => {
          const f = /^\s*(\w+)\s+(\w+)\??\s+.*@relation\(([^)]*)\)/.exec(l);
          if (!f || !/\bfields\s*:/.test(f[3])) return;
          const onDelete = /\bonDelete\s*:\s*(\w+)/.exec(f[3]);
          relations.push({ child: client, parent: f[2][0].toLowerCase() + f[2].slice(1), field: f[1], onDelete: onDelete ? onDelete[1] : null, file, line: line + i });
        });
      }
    }
    // A schema the reader got nothing or less from, or none at all where the client is used: every prisma.x.y() is then lost, and that is said.
    const schemas = this.ws.others.filter(f => f.endsWith('.prisma'));
    for (const file of schemas) {
      let text = '';
      try { text = readFileSync(join(this.root, file), 'utf8'); } catch { this.facts.gap('Prisma schema that could not be opened: its tables are not recorded', null, file, null); continue; }
      const heads = (text.match(/^\s*model\s+\w+/gm) ?? []).length;
      const whole = (text.match(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm) ?? []).length;
      const open = (text.match(/\{/g) ?? []).length, close = (text.match(/\}/g) ?? []).length;
      if (heads > whole || open !== close) this.facts.gap('Prisma schema the reader could read only in part: some of its tables, and what the code does to them, may be missing', null, file, null, `${whole} of ${heads} models read`);
    }
    if (this.prismaModels.size === 0) {
      const uses = this.ws.projects.filter(p => p.deps.some(d => d.name === '@prisma/client' || d.name === 'prisma'));
      if (schemas.length > 0) this.facts.gap('Prisma schema with no model the reader could read: what the code reads and writes through the Prisma client is not recorded', null, schemas[0], null);
      else if (uses.length > 0) this.facts.gap('Prisma client used, but no schema.prisma in the repository: what the code reads and writes through it is not recorded', uses[0].id, uses[0].file, null);
    }
    // Every model is a table, used in the code or not; the relations join them.
    const table = (client: string) => {
      const model = this.prismaModels.get(client)!;
      const t = this.facts.entity(`db:table:${model.table.toLowerCase()}`, 'db_table', model.table, model.file, model.line);
      t.attrs.model = client[0].toUpperCase() + client.slice(1);
      const engine = engines.get(posix.dirname(model.file)) ?? engines.get(posix.dirname(posix.dirname(model.file)));
      if (engine) t.attrs.engine = engine;
      return t.id;
    };
    for (const client of this.prismaModels.keys()) table(client);
    // Links: the fields whose type is another model, on either side of a relation.
    for (const [client, body] of everyBody) {
      const links = this.prismaLinks.get(client) ?? new Map<string, { to: string; list: boolean; owns: boolean }>();
      for (const l of body.split('\n')) {
        const fm = /^\s*(\w+)\s+(\w+)(\[\])?\??(\s|$)/.exec(l);
        if (!fm) continue;
        const to = fm[2][0].toLowerCase() + fm[2].slice(1);
        if (!this.prismaModels.has(to) || fm[2][0] !== fm[2][0].toUpperCase()) continue;
        if (!links.has(fm[1])) links.set(fm[1], { to, list: !!fm[3], owns: relations.some(r => r.child === to && r.parent === client) });
      }
      if (links.size) this.prismaLinks.set(client, links);
    }
    // Columns: the fields that are not links to another model.
    const models = new Set([...this.prismaModels.keys()].map(k => k.toLowerCase()));
    for (const [client, body] of bodies) {
      const columns: string[] = [];
      for (const l of body.split('\n')) {
        const fm = /^\s*(\w+)\s+(\w+(?:\([^)]*\))?)(\[\])?(\?)?\s*(.*)$/.exec(l);
        if (!fm || fm[1].startsWith('@@') || models.has(fm[2].toLowerCase())) continue;
        const name = /@map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(fm[5])?.[1] ?? fm[1];
        columns.push([name, fm[2] + (fm[3] ?? ''), /@id\b/.test(fm[5]) ? 'primary key' : '', !fm[4] && !/@id\b/.test(fm[5]) ? 'not null' : '', /@unique\b/.test(fm[5]) ? 'unique' : ''].filter(Boolean).join(' '));
      }
      if (columns.length) this.facts.entities.get(table(client))!.attrs.columns = columns;
    }
    for (const r of relations) {
      if (!this.prismaModels.has(r.parent)) continue;
      const e = this.facts.edge(table(r.child), 'relates_to', table(r.parent), r.file, r.line);
      e.attrs.via = 'Prisma';
      e.attrs.property = r.field;
      e.attrs.kind = 'one';
      if (r.onDelete) e.attrs.on_delete = r.onDelete;
    }
  }

  /**
   * .sql files, read as text in the order migrations run: tables with their columns and relations, and what views,
   * procedures, functions and triggers do to tables. A script's INSERT gives only which table it fills.
   */
  private sqlFiles(): void {
    for (const file of migrationOrder(this.ws.others.filter(x => /\.sql$/i.test(x)))) {
      let size = 0;
      try { size = statSync(join(this.root, file)).size; } catch { continue; }
      if (size > 16_000_000) { this.facts.gap('SQL file left out: too large to read (a data dump?)', null, file, null, `${Math.round(size / 1048576)} MB`); continue; }
      try { this.sqlTexts.push({ file, text: readFileSync(join(this.root, file), 'utf8') }); } catch { continue; }
    }
  }

  /** prisma.website.delete(...), tx.website.deleteMany(...): a read or a write of the model's table. */
  private prismaCall(callee: ts.PropertyAccessExpression, owner: string, file: string, line: number): boolean {
    if (this.prismaModels.size === 0 || !(Object.hasOwn(PrismaOps, callee.name.text))) return false;
    const holder = stripExpr(callee.expression);
    // prisma['refund'].create(...), prisma[tbl].update(...): the model by a name; when the name is not in the code, that is said.
    let client: string | null = null;
    if (ts.isElementAccessExpression(holder)) {
      const base = stripExpr(holder.expression);
      const loop = this.loopItems(callee);
      const names = (loop ? loop.items.map(item => this.evalString(holder.argumentExpression, 0, new Map<ts.Node, Binding>([[loop.decl, { expr: item, env: null }]]))) : [this.evalString(holder.argumentExpression)]);
      const known = names.filter((v): v is string => v !== null && this.prismaModels.has(v));
      if (known.length === names.length && known.length > 1) { for (const k of new Set(known)) this.prismaWrite(k, callee, owner, file, line); return true; }
      if (known.length === 1 && names.length === 1) client = known[0];
      else {
        if (!/prisma|^tx$|^trx$|^db$|client/i.test(base.getText().split('.').pop() ?? '')) return false;
        this.facts.gap('Prisma model chosen by a name worked out when the program runs: the table read or written is not known', owner, file, line, maskCode(callee.getText()).replace(/\s+/g, ' ').slice(0, 60));
        return true;
      }
    } else if (ts.isPropertyAccessExpression(holder)) client = holder.name.text;
    if (client === null || !this.prismaModels.has(client)) return false;
    this.prismaWrite(client, callee, owner, file, line);
    return true;
  }

  private prismaWrite(client: string, callee: ts.PropertyAccessExpression, owner: string, file: string, line: number): boolean {
    const model = this.prismaModels.get(client)!;
    const t = this.facts.entity(`db:table:${model.table.toLowerCase()}`, 'db_table', model.table, model.file, model.line);
    t.attrs.model = client[0].toUpperCase() + client.slice(1);
    const e = this.facts.edge(owner, PrismaOps[callee.name.text] ? 'writes_table' : 'reads_table', t.id, file, line);
    e.attrs.via = 'Prisma';
    e.attrs.op = callee.name.text;
    if (PrismaOps[callee.name.text] && inCatch(callee)) e.attrs.on_failure = true;
    if (PrismaOps[callee.name.text] && conditional(callee.parent)) e.attrs.cond = true;
    const call = callee.parent;
    if (ts.isCallExpression(call) && call.expression === callee && call.arguments[0]) this.prismaRelated(client, call.arguments[0], owner, 0);
    return true;
  }

  /** The object a query is given, when it is written there or is a constant of the code: { include: userInclude }. */
  private prismaObject(e: ts.Expression | undefined): ts.ObjectLiteralExpression | null {
    let x = e;
    for (let i = 0; x && i < 3; i++) {
      while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
      if (ts.isObjectLiteralExpression(x)) return x;
      // Prisma.validator<Prisma.UserInclude>()({ ... }), satisfies helpers: the object handed in.
      if (ts.isCallExpression(x) && x.arguments.length === 1 && ts.isObjectLiteralExpression(x.arguments[0])) return x.arguments[0];
      if (!ts.isIdentifier(x)) return null;
      const d = this.declarations(x).find((v): v is ts.VariableDeclaration => ts.isVariableDeclaration(v) && !!v.initializer);
      x = d?.initializer;
    }
    return null;
  }

  /**
   * The other tables one Prisma query reaches through the model's relations: include and select read them,
   * and data writes them (posts: { create: [...] }, tags: { connectOrCreate: ... }). A relation named in where
   * only narrows the rows and is not recorded. An include, select or data that is not written in the code is said.
   */
  private prismaRelated(client: string, arg: ts.Expression, owner: string, depth: number): void {
    const links = this.prismaLinks.get(client);
    const o = this.prismaObject(arg);
    if (!o || depth > 5) return;
    const sf = o.getSourceFile(), file = this.rel(sf);
    const edge = (to: string, write: boolean, op: string, at: ts.Node, field: string) => {
      const model = this.prismaModels.get(to)!;
      const t = this.facts.entity(`db:table:${model.table.toLowerCase()}`, 'db_table', model.table, model.file, model.line);
      const e = this.facts.edge(owner, write ? 'writes_table' : 'reads_table', t.id, file, this.line(sf, at));
      e.attrs.via = 'Prisma';
      e.attrs.op = op;
      e.attrs.through = field;
    };
    const named = (q: ts.ObjectLiteralElementLike) => q.name && (ts.isIdentifier(q.name) || ts.isStringLiteral(q.name)) ? q.name.text : null;
    for (const p of o.properties) {
      const key = named(p);
      if (!key || !ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
      const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
      if (key === 'include' || key === 'select') {
        const shape = this.prismaObject(value);
        if (!shape) {
          if (links && value.kind !== ts.SyntaxKind.TrueKeyword && value.kind !== ts.SyntaxKind.NullKeyword && value.getText(sf) !== 'undefined')
            this.facts.gap(`Prisma ${key} that is not written in the code (a value built elsewhere): the related tables this query reads are not known`, owner, file, this.line(sf, p), maskCode(value.getText(sf)).replace(/\s+/g, ' ').slice(0, 60));
          continue;
        }
        for (const q of shape.properties) {
          const field = named(q);
          if (!field) continue;
          const v = ts.isPropertyAssignment(q) ? q.initializer : null;
          if (v && v.kind === ts.SyntaxKind.FalseKeyword) continue;
          // _count: { select: { posts: true } } counts the rows of the related tables.
          if (field === '_count' && v) { const inner = this.prismaObject(v); const sel = inner?.properties.find(r => named(r) === 'select'); const c = sel && ts.isPropertyAssignment(sel) ? this.prismaObject(sel.initializer) : null; for (const r of c?.properties ?? []) { const l = links?.get(named(r) ?? ''); if (l) edge(l.to, false, 'count', r, named(r)!); } continue; }
          const link = links?.get(field);
          if (!link) continue;
          edge(link.to, false, key, q, field);
          if (v && v.kind !== ts.SyntaxKind.TrueKeyword) this.prismaRelated(link.to, v, owner, depth + 1);
        }
      } else if (key === 'data' || key === 'create' || key === 'update') {
        // data: { ... } of the call, create/update of an upsert; a createMany's data is a list of rows.
        const rows = ts.isArrayLiteralExpression(value) ? value.elements.map(x => this.prismaObject(x)) : [this.prismaObject(value)];
        for (const row of rows) if (row) this.prismaData(client, row, owner, depth);
      }
    }
  }

  private prismaData(client: string, row: ts.ObjectLiteralExpression, owner: string, depth: number): void {
    const links = this.prismaLinks.get(client);
    if (!links || depth > 5) return;
    const sf = row.getSourceFile(), file = this.rel(sf);
    const Nested: Record<string, string> = { create: 'create', createMany: 'createMany', connectOrCreate: 'connectOrCreate', update: 'update', updateMany: 'updateMany', upsert: 'upsert', delete: 'delete', deleteMany: 'deleteMany' };
    for (const p of row.properties) {
      const field = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
      const link = field ? links.get(field) : undefined;
      if (!link || !ts.isPropertyAssignment(p)) continue;
      const how = this.prismaObject(p.initializer);
      if (!how) continue;
      for (const q of how.properties) {
        const op = q.name && ts.isIdentifier(q.name) ? q.name.text : null;
        if (!op || !ts.isPropertyAssignment(q)) continue;
        // connect, disconnect and set change the key that ties the rows: a change of the other table only when its rows hold that key.
        const write = Object.hasOwn(Nested, op) || (/^(connect|disconnect|set)$/.test(op) && link.owns);
        if (!write) continue;
        const model = this.prismaModels.get(link.to)!;
        const t = this.facts.entity(`db:table:${model.table.toLowerCase()}`, 'db_table', model.table, model.file, model.line);
        const e = this.facts.edge(owner, 'writes_table', t.id, file, this.line(sf, q));
        e.attrs.via = 'Prisma';
        e.attrs.op = Nested[op] ?? 'update';
        e.attrs.through = field;
        if (inCatch(q)) e.attrs.on_failure = true;
        // The rows made or changed there can reach further: posts: { create: { comments: { create: ... } } }.
        const inner = ts.isArrayLiteralExpression(q.initializer) ? q.initializer.elements : [q.initializer];
        for (const x of inner) {
          const io = this.prismaObject(x);
          if (!io) continue;
          if (op === 'create') this.prismaData(link.to, io, owner, depth + 1);
          else this.prismaRelated(link.to, io, owner, depth + 1);   // { where, data }, { create, update, where }
        }
      }
    }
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
        // Said apart: what the manifest asks for, and what a lock file says was picked.
        edge.attrs.declared = d.version;
        const picked = locks.resolved(this.ws.root, p.dir, d.name, d.version);
        if (picked) { edge.attrs.resolved = picked.version; edge.attrs.resolved_from = picked.from; }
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
      try { text = readFileSync(abs, 'utf8'); }
      catch (e) {
        this.facts.gap('file left out: it could not be opened', null, rel, null, (e as NodeJS.ErrnoException).code === 'EACCES' || (e as NodeJS.ErrnoException).code === 'EPERM' ? 'no permission to read it' : (e as NodeJS.ErrnoException).code ?? '');
        this.stats.skipped++;
        continue;
      }
      // Not text at all (an image or archive under a source file's name): never read as code.
      if (text.includes('\u0000') || (text.match(/\uFFFD/g)?.length ?? 0) > 8) {
        this.facts.gap('file left out: it holds binary data, not code', null, rel, null);
        this.stats.skipped++;
        continue;
      }
      const lines = text.split('\n');
      if (lines.length > 3 && text.length / lines.length > 400) {
        this.facts.gap('file left out: it looks minified or bundled', null, rel, null);
        this.stats.skipped++;
        continue;
      }
      this.facts.files.set(rel, fileHash(abs));
      // After a merge that stopped half way: TypeScript reads the first side, so the other side's code is missing.
      if (/^<{7}(?: |$)/m.test(text) && /^>{7}(?: |$)/m.test(text)) this.facts.gap('file with merge conflict markers: only the first side of each conflict is read', null, rel, null);
      if (/@generated|auto-generated|autogenerated|Code generated by|DO NOT EDIT/i.test(lines.slice(0, 6).join('\n'))) this.facts.generated.add(rel);
      if (isTest(rel) || this.ws.projectOf(rel).tests) this.facts.tests.add(rel);
      const m = /\.(vue|svelte)$/i.exec(rel);
      if (m) {
        for (const f of templateForms(text)) this.forms.push({ ...f, file: rel });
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
    // SvelteKit writes its $lib alias into .svelte-kit/tsconfig.json when it runs, and the repository does not hold that file.
    const dir = dirname(path);
    if (['svelte.config.js', 'svelte.config.ts', 'svelte.config.mjs'].some(f => existsSync(join(dir, f))) && !options.paths?.['$lib/*']) {
      options.paths = { ...(options.paths ?? {}), '$lib': ['./src/lib'], '$lib/*': ['./src/lib/*'] };
      if (options.baseUrl === undefined) (options as Record<string, unknown>).pathsBasePath = dir;
    }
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
    // The standard library is not read (noLib, for speed), but a Promise is: without it every awaited value has no type,
    // and the calls made on it (await Collection.findByPk(id) then collection.destroy()) lead nowhere.
    const lib = join(this.root, '.contexus-promise.d.ts');
    this.virtual.set(lib, PromiseLib);
    return ts.createProgram({ rootNames: [lib, ...roots], options, host });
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
    if (!found && /^([@~]\/|#)/.test(spec)) found = this.aliasGuess(spec, real);
    // TypeScript prefers index.d.ts to the index.js beside it: the code is in the .js.
    if (found && !this.sourceOf.has(found) && /\.d\.[cm]?ts$/.test(found)) {
      const bare = found.replace(/\.d\.[cm]?ts$/, '');
      found = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'].map(e => bare + e).find(f => this.sourceOf.has(f)) ?? null;
    }
    if (found && !this.sourceOf.has(found)) found = null;
    this.resolved.set(key, found);
    return found;
  }

  /**
   * An alias no tsconfig names (a bundler's, or package.json "imports"): #x from the nearest package.json's imports,
   * and @/x or ~/x from the src folder of the nearest package, the convention bundlers follow.
   */
  private aliasGuess(spec: string, from: string): string | null {
    const exts = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];
    const pick = (base: string) => {
      const b = base.replace(/\.(js|mjs|cjs)$/, '');
      for (const c of [...exts.map(e => base + e), ...exts.map(e => b + e)]) if (this.sourceOf.has(c)) return c;
      // A .svelte or .vue file is read through its virtual script.
      for (const c of [base + '.ts', base + '.js']) if (this.virtual.has(c)) return c;
      return null;
    };
    for (let dir = dirname(from); dir.length >= this.root.length; dir = dirname(dir)) {
      const pkgPath = join(dir, 'package.json');
      if (existsSync(pkgPath)) {
        if (spec.startsWith('#')) {
          let imports: Record<string, unknown> | undefined;
          try { imports = JSON.parse(readFileSync(pkgPath, 'utf8')).imports; } catch { /* not JSON */ }
          if (imports) for (const [k, v] of Object.entries(imports)) {
            const star = k.indexOf('*');
            const rest = star < 0 ? (k === spec ? '' : null) : spec.startsWith(k.slice(0, star)) && spec.endsWith(k.slice(star + 1)) ? spec.slice(star, spec.length - (k.length - star - 1)) : null;
            if (rest === null) continue;
            let t: unknown = v;
            while (t && typeof t === 'object') t = (t as Record<string, unknown>).source ?? (t as Record<string, unknown>).import ?? (t as Record<string, unknown>).default ?? (t as Record<string, unknown>).node ?? (t as Record<string, unknown>).require ?? Object.values(t as object)[0];
            if (typeof t !== 'string') continue;
            const target = resolvePath(dir, t.replace('*', rest));
            const hit = pick(target) ?? pick(target.replace(/\/(dist|build|lib)\//, '/src/'));
            if (hit) return hit;
          }
        } else {
          const rest = spec.slice(2);
          const hit = pick(join(dir, 'src', rest)) ?? pick(join(dir, 'app', rest)) ?? pick(join(dir, rest));
          if (hit) return hit;
        }
        if (spec.startsWith('#') || existsSync(join(dir, 'src'))) break;
      }
      if (dir === this.root) break;
    }
    return null;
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

  /** The generator settings file (nswag.json, openapitools.json, orval) that writes the file an import names, when it is not committed. */
  private generatedBy(file: string, spec: string): string | null {
    const want = posix.normalize(posix.join(posix.dirname(file), spec)).replace(/\.[cm]?[jt]sx?$/, '');
    for (const g of this.ws.others) {
      if (!/(nswag|openapitools)\.json$|orval\.config/.test(g)) continue;
      const dir = posix.dirname(g);
      if (dir !== '.' && !want.startsWith(dir + '/')) continue;
      let text = '';
      try { text = readFileSync(join(this.root, g), 'utf8'); } catch { continue; }
      for (const m of text.matchAll(/["']?(?:output|target|outputDirectory)["']?\s*:\s*["']([^"']+)["']/g)) {
        const out = posix.normalize(posix.join(dir, m[1])).replace(/\.[cm]?[jt]sx?$/, '');
        if (want === out || want.startsWith(out + '/')) return posix.basename(g);
      }
    }
    return null;
  }

  private rel(sf: ts.SourceFile): string { return this.sourceOf.get(sf.fileName) ?? relative(this.root, sf.fileName).replace(/\\/g, '/'); }
  private line(sf: ts.SourceFile, n: ts.Node): number { return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1; }
  /**
   * Code a framework runs before a route's handler (a guard, an interceptor, middleware). The handler does not call it:
   * the fact is a rule's conclusion, and its evidence is the line that attaches the code, not the route's line.
   */
  private before(handler: string, run: string, attached: ts.Node, rule: string, routeFile: string, routeLine: number): Record<string, unknown> {
    const sf = attached.getSourceFile() as ts.SourceFile | undefined;
    const e = sf ? this.facts.edge(handler, 'calls', run, this.rel(sf), this.line(sf, attached), 'inferred') : this.facts.edge(handler, 'calls', run, routeFile, routeLine, 'inferred');
    return Object.assign(e.attrs, { via: 'guard', rule, how: 'the framework runs it before the handler; the handler does not call it', route_at: `${routeFile}:${routeLine}` });
  }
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
    // { path } in an object literal: the variable of that name, not the property it makes.
    if (ts.isIdentifier(n) && ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n)
      return this.target(this.checker.getShorthandAssignmentValueSymbol(n.parent))?.declarations ?? [];
    const found = this.target(this.symbol(n))?.declarations ?? [];
    if (found.length > 0 || !ts.isIdentifier(n) || !ts.isPropertyAccessExpression(n.parent) || n.parent.name !== n) return found;
    // collection.destroy() where collection is Collection | null (a check before it the compiler could not follow): the member of Collection.
    try {
      const t = this.checker.getTypeAtLocation(n.parent.expression);
      if (t.isUnion()) {
        const own = this.checker.getNonNullableType(t);
        const member = own !== t && !own.isUnion() ? own.getProperty(n.text) : undefined;
        if (member?.declarations?.length) return member.declarations;
      }
    } catch { /* not known */ }
    return this.typedMember(n.parent.expression, n.text);
  }

  /** service.cancel where const service = container.resolve<IOrderModuleService>(...) and the call's own type is not known
   *  (its package is not installed): the member of the type the call was given. */
  private typedMember(e: ts.Expression, name: string): ts.Declaration[] {
    const x = stripExpr(e);
    if (!ts.isIdentifier(x)) return [];
    const v = this.target(this.symbol(x))?.declarations?.find(ts.isVariableDeclaration);
    const init = v && !v.type && v.initializer ? stripExpr(v.initializer) : null;
    const arg = init && ts.isCallExpression(init) && init.typeArguments?.length === 1 ? init.typeArguments[0] : null;
    if (!arg || !ts.isTypeReferenceNode(arg)) return [];
    const out: ts.Declaration[] = [];
    const visit = (t: ts.EntityName, depth: number): void => {
      for (const d of this.declarations(ts.isIdentifier(t) ? t : t.right)) {
        if (!ts.isInterfaceDeclaration(d) && !ts.isClassDeclaration(d)) continue;
        for (const m of d.members) if (m.name && ts.isIdentifier(m.name) && m.name.text === name) out.push(m);
        if (out.length === 0 && depth < 3) for (const h of d.heritageClauses ?? []) for (const ht of h.types) if (ts.isIdentifier(ht.expression) || ts.isPropertyAccessExpression(ht.expression)) visit(ts.isIdentifier(ht.expression) ? ht.expression : (ht.expression as ts.PropertyAccessExpression).name as unknown as ts.EntityName, depth + 1);
      }
    };
    visit(arg.typeName, 0);
    return out;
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
      // const { deleteUser } = await import('./userService'), or the same with require, inside a function.
      if (ts.isBindingElement(d) && !d.dotDotDotToken && ts.isObjectBindingPattern(d.parent) && ts.isVariableDeclaration(d.parent.parent) && d.parent.parent.initializer) {
        const key = d.propertyName && ts.isIdentifier(d.propertyName) ? d.propertyName.text : ts.isIdentifier(d.name) ? d.name.text : null;
        const vid = key ? this.moduleMember(d.parent.parent.initializer, key) : null;
        if (vid) return vid;
      }
    }
    // m.deleteUser, where const m = await import('./userService').
    if (ts.isIdentifier(n) && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) {
      const holder = stripExpr(n.parent.expression);
      const from = requireOf(holder) ? holder : ts.isIdentifier(holder) ? this.declarations(holder).map(d => ts.isVariableDeclaration(d) && d.initializer && !ts.isPropertyAccessExpression(stripExpr(d.initializer)) && requireOf(d.initializer) ? d.initializer : undefined).find(x => x) : undefined;
      // import('./x').then(m => m.deleteUser(id)): the parameter is the module.
      const then = !from && ts.isIdentifier(holder) ? this.declarations(holder).map(d => {
        if (!ts.isParameter(d) || !isFunction(d.parent) || d.parent.parameters[0] !== d) return undefined;
        const c = d.parent.parent;
        return ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === 'then' && c.arguments[0] === d.parent && requireOf(c.expression.expression) && !ts.isPropertyAccessExpression(stripExpr(c.expression.expression)) ? c.expression.expression : undefined;
      }).find(x => x) : undefined;
      const vid = from || then ? this.moduleMember((from ?? then)!, n.text) : null;
      if (vid) return vid;
    }
    return null;
  }

  /** What a module loaded in place (import('./x'), require('./x')) exports under a name: the entity of the repository. */
  private moduleMember(loaded: ts.Expression, name: string): string | null {
    const x = stripExpr(loaded);
    const spec = ts.isPropertyAccessExpression(x) ? null : requireOf(x);
    if (!spec) return null;
    const target = this.resolve(spec, loaded.getSourceFile().fileName);
    const sf = target ? this.program.getSourceFile(target) : undefined;
    const mod = sf ? this.checker.getSymbolAtLocation(sf) : undefined;
    if (!mod) return null;
    try {
      const exp = this.checker.getExportsOfModule(mod).find(e => e.name === name);
      for (const d of this.target(exp)?.declarations ?? []) {
        const id = this.declToId.get(d);
        if (id) return id;
        if ((ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer) { const v = this.declToId.get(stripExpr(d.initializer)) ?? this.bodyToId.get(stripExpr(d.initializer)); if (v) return v; }
        if (ts.isShorthandPropertyAssignment(d)) for (const vd of this.checker.getShorthandAssignmentValueSymbol(d)?.declarations ?? []) { const v = this.declToId.get(vd); if (v) return v; }
      }
    } catch { /* not known */ }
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

  /** A name worth looking up: a function or class of the repository, or a name an import gives one (import cancel from './handler'). */
  private known(sf: ts.SourceFile, nameNode: ts.Node): boolean {
    const text = (nameNode as ts.Identifier).text;
    if (this.knownNames.has(text)) return true;
    const i = ts.isIdentifier(nameNode) && !ts.isPropertyAccessExpression(nameNode.parent) ? this.importsOf(sf).get(text) : undefined;
    return !!i && (i.imported === 'default' || this.knownNames.has(i.imported));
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
    // A file the parser could not read to the end as written: what follows the first error may be missing or wrong.
    const broken = ((sf as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] }).parseDiagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error);
    if (broken.length > 0) {
      const first = broken.reduce((a, b) => (b.start < a.start ? b : a));
      const at = sf.getLineAndCharacterOfPosition(first.start).line + 1;
      const g = this.facts.gap('file with a syntax error: the code after the error may be read wrongly or not at all', moduleId, file, at,
        `${broken.length} error${broken.length === 1 ? '' : 's'}, the first: ${ts.flattenDiagnosticMessageText(first.messageText, ' ').slice(0, 80)}`);
      m.attrs.syntax_errors = broken.length;
      void g;
    }
    const imports = this.importsOf(sf);
    const isExpress = (name: string) => imports.get(name)?.spec === 'express';
    const fastify = project.deps.some(d => d.name === 'fastify') || [...imports.values()].some(i => i.spec === 'fastify');

    const exported = (n: ts.Node) => (ts.canHaveModifiers(n) ? ts.getModifiers(n) ?? [] : []).some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    // 'use server': the file's exported async functions, or one function, run on the server when a page calls them (Next.js server actions).
    const useServer = (stmts: readonly ts.Statement[]) => { for (const s of stmts) { if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) return false; if (s.expression.text === 'use server') return true; } return false; };
    const serverFile = useServer(sf.statements);
    const topLevel = (n: ts.Node) => n.parent === sf && exported(n) || ts.isVariableDeclaration(n.parent) && n.parent.parent?.parent?.parent === sf && exported(n.parent.parent.parent);
    const fnAttrs = (id: string, n: ts.SignatureDeclaration, name: string) => {
      const e = this.facts.entities.get(id)!;
      e.attrs.signature = signature(sf, n, name);
      const mods = modifiers(n);
      if (mods.length > 0) e.attrs.modifiers = mods;
      const decos = decorators(sf, n);
      if (decos.length > 0) e.attrs.decorators = decos;
      if (stopsRequest(n)) e.attrs.stops = true;
      const body = (n as ts.FunctionLikeDeclaration).body;
      if (serverFile && topLevel(n) && mods.includes('async') || body && ts.isBlock(body) && useServer(body.statements)) e.attrs.server_action = true;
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
          // Reading or writing it runs this code: a use of the property is followed into it.
          this.facts.entities.get(id)!.attrs.accessor = true;
          if (modifiers(member).includes('static')) this.facts.entities.get(id)!.attrs.static = true;
          this.accessorNames.add(mname);
        } else if (ts.isClassStaticBlockDeclaration(member)) {
          // static { … }: runs once, when the class is first evaluated, not with every object.
          const id = this.add(sf, 'static_block', `${className}.<static>`, member, classId, member.body, false);
          this.facts.entities.get(id)!.attrs.static = true;
        } else if (ts.isPropertyDeclaration(member) && mname) {
          const init = member.initializer && stripExpr(member.initializer);
          if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
            const id = this.add(sf, 'method', `${className}.${mname}`, member, classId, init);
            fnAttrs(id, init, mname);
          } else {
            const id = this.add(sf, 'property', `${className}.${mname}`, member, classId, member.initializer);
            if (member.type) this.facts.entities.get(id)!.attrs.type = member.type.getText(sf).slice(0, 120);
            // Its initialiser runs when an object is made (once, for a static one), before the constructor's own code.
            if (member.initializer) this.facts.entities.get(id)!.attrs.initialiser = true;
            if ((ts.getModifiers(member) ?? []).some(m => m.kind === ts.SyntaxKind.StaticKeyword)) this.facts.entities.get(id)!.attrs.static = true;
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
      if (cls.heritageClauses) this.heirs.push(cls);
      this.nestController(sf, cls, id, project);
      this.decoratedController(sf, cls);
      return id;
    };

    const declareObject = (obj: ts.ObjectLiteralExpression, name: string, parent: string, node: ts.Node) => {
      const isFn = (p: ts.ObjectLiteralElementLike) => ts.isMethodDeclaration(p) || (ts.isPropertyAssignment(p) && isFunction(p.initializer));
      const nameOf = (p: ts.ObjectLiteralElementLike) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
      // A controller of objects, each with its functions: { destroy: { permissions: true, query(frame) {...} } } (Ghost's API).
      const inner = obj.properties.filter((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(stripExpr(p.initializer))
        && (stripExpr(p.initializer) as ts.ObjectLiteralExpression).properties.some(isFn));
      const fns = obj.properties.filter(isFn);
      if (fns.length === 0 && inner.length === 0) return null;
      // Ghost names a controller by its docName: posts.destroy.query rather than exports.destroy.query.
      const doc = obj.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && nameOf(p) === 'docName' && ts.isStringLiteralLike(p.initializer));
      if (doc) name = (doc.initializer as ts.StringLiteral).text;
      const id = this.add(sf, 'object', name, node, parent);
      const one = (p: ts.ObjectLiteralElementLike, full: string, pname: string) => {
        const fn = ts.isMethodDeclaration(p) ? p : stripExpr((p as ts.PropertyAssignment).initializer) as ts.FunctionLikeDeclaration;
        const mid = this.add(sf, 'method', full, p, id, fn);
        fnAttrs(mid, fn, pname);
        this.declToId.set(fn, mid);
      };
      for (const p of fns) { const pname = nameOf(p); if (pname) one(p, `${name}.${pname}`, pname); }
      for (const p of inner) {
        const outer = nameOf(p);
        if (!outer) continue;
        for (const q of (stripExpr(p.initializer) as ts.ObjectLiteralExpression).properties.filter(isFn)) { const qn = nameOf(q); if (qn) one(q, `${name}.${outer}.${qn}`, qn); }
      }
      return id;
    };

    // namespace HTTP { export function get() {} }: declared as HTTP.get.
    const nsOf = new Map<ts.Statement, string>();
    const flat = (list: readonly ts.Statement[], ns: string): ts.Statement[] => list.flatMap(st => {
      if (!ts.isModuleDeclaration(st) || !ts.isIdentifier(st.name)) { if (ns) nsOf.set(st, ns); return [st]; }
      let body = st.body;
      let name = ns + st.name.text + '.';
      while (body && ts.isModuleDeclaration(body)) { name += body.name.text + '.'; body = body.body; }
      return body && ts.isModuleBlock(body) ? flat(body.statements, name) : [];
    });
    for (const st of flat(sf.statements, '')) {
      const ns = nsOf.get(st) ?? '';
      if (ts.isFunctionDeclaration(st) && st.body) {
        const name = ns + (st.name?.text ?? 'default');
        const id = this.add(sf, 'function', name, st, moduleId, st);
        fnAttrs(id, st, name);
        if (exported(st)) {
          this.facts.entities.get(id)!.attrs.exported = true;
          this.exportFn(file, ts.getModifiers(st)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : name, id);
        }
        for (const h of handedOutNames(st)) this.handedOut.add(h);
      } else if (ts.isClassDeclaration(st)) {
        declareClass(st, ns + (st.name?.text ?? 'default'), moduleId, st);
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
          const name = ns + d.name.text;
          const init = d.initializer && stripExpr(d.initializer);
          if (init && isFunction(init)) {
            const id = this.add(sf, 'function', name, d, moduleId, init);
            fnAttrs(id, init as ts.SignatureDeclaration, name);
            this.declToId.set(init, id);
            if (exported(st)) { this.facts.entities.get(id)!.attrs.exported = true; this.exportFn(file, name, id); }
            for (const h of handedOutNames(init as ts.SignatureDeclaration)) this.handedOut.add(h);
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
          } else if (init && extendArgs(init).length > 0) {
            for (const o of extendArgs(init)) declareObject(o, name, moduleId, o);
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
          this.exportFn(file, 'default', id);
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
        // Post = bookshelf.Model.extend({ onDestroyed() {} }, { destroy() {} }): the methods of the class it makes.
        if (ts.isIdentifier(left) && extendArgs(right).length > 0) { for (const o of extendArgs(right)) declareObject(o, left.text, moduleId, o); continue; }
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
            this.exportFn(file, 'default', id);
          } else if (requireOf(right) && ts.isCallExpression(right)) this.reexports.set(file, requireOf(right)!);
          else if (ts.isClassExpression(right)) this.declToId.set(st.expression, declareClass(right, right.name?.text ?? 'default', moduleId, st));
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
          this.exportFn(file, target, id);
        } else if (wrappedFunction(right)) {
          // exports.index = async(function* (req, res) { … }): the wrapped function is what runs, as for const index = wrap(fn).
          const fn = wrappedFunction(right)!;
          const id = this.add(sf, 'function', target, st, moduleId, fn);
          fnAttrs(id, fn, target);
          this.declToId.set(fn, id);
          this.declToId.set(left, id);
          this.declToId.set(st.expression, id);
          this.facts.entities.get(id)!.attrs.wrapped_by = stripExpr((right as ts.CallExpression).expression).getText(sf).slice(0, 60);
          this.exportFn(file, target, id);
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
        else {
          this.trackInstance(n, n.type, n.initializer);
          // const app = express('api'), express a function of another file that makes an app: settled after pass 1.
          const made = this.importedCallee(sf, stripExpr(n.initializer));
          if (made) this.madeBy.push({ sf, decl: n, ...made, owner: own, project });
        }
      }
      if (ts.isParameter(n) && n.type && ts.isIdentifier(n.name) && expressType(n.type.getText(sf), imports))
        this.addRouter(sf, n, n.name.text, expressType(n.type.getText(sf), imports)!, own, project, true);
      // A Fastify plugin's instance: typed FastifyInstance, named fastify by convention, or given to register() in place.
      else if (ts.isParameter(n) && ts.isIdentifier(n.name) && fastify && n.parent.parameters[0] === n && ts.isFunctionLike(n.parent) &&
               (n.type ? /^(\w+\.)?FastifyInstance\b/.test(n.type.getText(sf)) : n.name.text === 'fastify' ||
                ts.isCallExpression(n.parent.parent) && ts.isPropertyAccessExpression(n.parent.parent.expression) && n.parent.parent.expression.name.text === 'register' && n.parent.parent.arguments[0] === n.parent))
        this.addRouter(sf, n, n.name.text, 'router', own, project, true);
      // module.exports = function (app, passport) { app.get('/login', …) } in JavaScript, where nothing says what
      // app is: in a project that uses Express, a parameter named app or router by convention, on which the function
      // registers a route with a path written out, is the app it is called with.
      // Under another name (server, api) the same holds when a handler of two or more parameters is written there:
      // (req, res) => … is given to a route, never to a client that asks one.
      else if (ts.isParameter(n) && ts.isIdentifier(n.name) && !n.type && !n.initializer && project.deps.some(d => d.name === 'express') &&
               ts.isFunctionLike(n.parent) && (n.parent as ts.FunctionLikeDeclaration).body && registersRoutes((n.parent as ts.FunctionLikeDeclaration).body!, n.name.text, !/^(app|router)$/.test(n.name.text)))
        this.addRouter(sf, n, n.name.text, n.name.text === 'app' ? 'app' : 'router', own, project, true, true);
      // function init(app: Koa = new Koa()): a parameter that is a new app when none is given.
      else if (ts.isParameter(n) && ts.isIdentifier(n.name) && n.initializer) {
        const other = this.otherRouter(n.initializer);
        if (other) this.addRouter(sf, n, n.name.text, other.kind, own, project, true);
      }
      if (ts.isCallExpression(n)) { this.trpcDeclare(sf, n, moduleId); this.tsRestDeclare(sf, n, moduleId); }
      // bus.on('order.shipped', (o) => { … }) at the top of a file: the listener is code of its own, not the module's.
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(on|once|addListener|subscribe)$/.test(n.expression.name.text) && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])
          && n.arguments[1] && ts.isExpressionStatement(n.parent) && n.parent.parent === sf) {
        const fn = stripExpr(n.arguments[1]);
        if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && !this.bodyToId.has(fn)) {
          const id = this.add(sf, 'function', `${n.expression.getText(sf).replace(/\s+/g, '').slice(0, 60)}('${n.arguments[0].text}')`, fn, moduleId, fn, false);
          this.facts.entities.get(id)!.attrs.anonymous = true;
          this.declToId.set(fn, id);
        }
      }
      else if (ts.isStringLiteralLike(n) || ts.isTemplateTail(n)) {
        // '/api/trpc', `${base}/api/trpc`: where the tRPC API is served.
        const m = /^(?:[a-z][a-z0-9+.-]*:\/\/[^/]+)?((?:\/[\w.-]+)*\/trpc)$/i.exec(n.text);
        if (m) this.trpcEndpoints.set(m[1], (this.trpcEndpoints.get(m[1]) ?? 0) + 1);
      }
      if (ts.isReturnStatement(n) && n.expression && ts.isIdentifier(n.expression) && own !== moduleId) {
        const decl = this.localRouter(n.expression);
        if (decl) this.returnsRouter.set(own, decl);
        else this.returnedNames.push({ fn: own, ident: n.expression });
      }
      // new LocalStrategy(opts, (email, password, done) => ...): the verify function passport.authenticate('local') runs.
      if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && /(^|\/)passport/.test(imports.get(n.expression.text)?.spec ?? '') && n.arguments?.length) {
        const fn = handlerFunction(n.arguments[n.arguments.length - 1]);
        if (fn && !this.bodyToId.has(fn) && !this.declToId.has(fn)) this.add(sf, 'function', fn.name && ts.isIdentifier(fn.name) ? fn.name.text : `${n.expression.text}.verify`, fn, moduleId, fn, false);
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && (Verbs.includes(n.expression.name.text) || ['use', 'route', 'on', 'del', 'openapi'].includes(n.expression.name.text))) {
        const verb = n.expression.name.text;
        const text = (a: ts.Expression | undefined) => a && (ts.isStringLiteralLike(a) || ts.isTemplateExpression(a)) ? a.getText(sf).slice(1, -1) : null;
        // app.on(verbs, '/x', h) in Hono, and router.get('name', '/x', h) in koa-router
        const at = verb === 'on' || text(n.arguments[0]) !== null && !text(n.arguments[0])!.startsWith('/') && text(n.arguments[1])?.startsWith('/') ? 1 : 0;
        const cfg = verb === 'openapi' && n.arguments[0] ? this.routeConfig(n.arguments[0], 0) : null;
        const path = cfg ? text(prop(cfg, 'path')) : verb === 'openapi' ? null : text(n.arguments[at]);
        // koa-router takes paths with no leading slash ("documents.delete") on a router it knows.
        const known = ts.isIdentifier(n.expression.expression) && this.localRouter(n.expression.expression) !== null;
        if (path !== null && (path.startsWith('/') || path === '*' || path === '' || known)) {
          // A chain (new Hono().get(...).post(...)) is named after the variable that holds it.
          let top: ts.Node = n;
          while (ts.isPropertyAccessExpression(top.parent) && ts.isCallExpression(top.parent.parent) && top.parent.parent.expression === top.parent) top = top.parent.parent;
          const holder = ts.isVariableDeclaration(top.parent) && ts.isIdentifier(top.parent.name) ? top.parent.name.text : null;
          const base = stripExpr(n.expression.expression);
          const callee = ts.isCallExpression(base) || ts.isNewExpression(base) ? (holder ? `${holder}.${verb}` : verb) : n.expression.getText(sf).replace(/\s+/g, '');
          for (const arg of n.arguments.slice(at + 1)) {
            const fn = handlerFunction(arg);
            if (!fn || this.bodyToId.has(fn)) continue;
            const id = this.add(sf, 'function', `${callee.length > 60 ? verb : callee}('${path}')`, fn, moduleId, fn, false);
            this.facts.entities.get(id)!.attrs.anonymous = true;
            this.declToId.set(fn, id);
          }
        }
      }
      // beforeEach(() => ...), beforeAll(async () => ...): set-up that runs before the test cases of the describe block it
      // is written in (of the file, at the top). Code of its own, so that what it does is said of those cases.
      if (ts.isCallExpression(n) && this.facts.tests.has(this.rel(sf)) && ts.isIdentifier(n.expression) && /^(beforeEach|beforeAll|before|setup|suiteSetup)$/.test(n.expression.text)) {
        const fn = n.arguments.map(a => handlerFunction(a)).find(f => f !== null) ?? null;
        if (fn && !this.bodyToId.has(fn)) {
          const suites: string[] = [];
          for (let p: ts.Node | undefined = n.parent; p; p = p.parent) { const x = ts.isCallExpression(p) ? testCall(p) : null; if (x?.suite) suites.unshift(x.name); }
          let name = `${n.expression.text}(${suites.length > 0 ? `'${suites.join(' > ').slice(0, 160)}'` : ''})`;
          if (this.facts.entities.has(`js:function:${this.rel(sf)}#${name}`)) name += `@${this.line(sf, n)}`;
          const id = this.add(sf, 'function', name, fn, moduleId, fn, false);
          const e = this.facts.entities.get(id)!;
          e.attrs.anonymous = true;
          e.attrs.test_hook = n.expression.text;
          e.attrs.suite = suites;
          this.declToId.set(fn, id);
        }
      }
      // it('adds one', () => ...), test.each(rows)('...', fn), it.todo('...'): a test case, named with the describe
      // blocks it is written in. What it calls is said of it, not of the whole file.
      if (ts.isCallExpression(n) && this.facts.tests.has(this.rel(sf))) {
        const t = testCall(n);
        if (t && !t.suite) {
          const suites: string[] = [];
          for (let p: ts.Node | undefined = n.parent; p; p = p.parent) { const s = ts.isCallExpression(p) ? testCall(p) : null; if (s?.suite) suites.unshift(s.name); }
          const fn = n.arguments[1] ? handlerFunction(n.arguments[1]) : null;
          if (!fn || !this.bodyToId.has(fn)) {
            let name = `test('${[...suites, t.name].join(' > ').slice(0, 160)}')`;
            if (this.facts.entities.has(`js:function:${this.rel(sf)}#${name}`)) name += `@${this.line(sf, n)}`;
            const id = this.add(sf, 'function', name, fn ?? n, moduleId, fn ?? undefined, false);
            const e = this.facts.entities.get(id)!;
            e.attrs.anonymous = true;
            e.attrs.test_case = true;
            e.attrs.test_name = t.name;
            if (suites.length > 0) e.attrs.suite = suites;
            const from = [...imports.values()].map(i => i.spec).find(x => TestFrameworks.has(x));
            if (from) e.attrs.framework = from;
            if (t.mark) e.attrs[t.mark] = true;
            if (fn) this.declToId.set(fn, id);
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
    return this.otherRouter(init)?.kind ?? null;
  }

  /** Koa apps, koa-router routers, Hono apps and Fastify instances, with the prefix they are made with. */
  private otherRouter(init: ts.Expression, depth = 0): { kind: 'app' | 'router'; via: string; own: string[] } | null {
    const top = stripExpr(init);
    let e: ts.Expression = top;
    const base: string[][] = [];
    // new Hono().basePath('/api').get(...): every call in the chain hands the same app on.
    while (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      if (e.expression.name.text === 'basePath' && e.arguments[0]) base.unshift(this.evalStrings(stripExpr(e.arguments[0])) ?? ['{}']);
      e = stripExpr(e.expression.expression);
    }
    if (!ts.isNewExpression(e) && !ts.isCallExpression(e)) return null;
    const callee = stripExpr(e.expression);
    const spec = ts.isIdentifier(callee) ? this.importsOf(e.getSourceFile()).get(callee.text)?.spec
      : ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee) ? requireOf(callee) : null;
    const own = (list: string[][]) => list.reduce((acc, ps) => acc.flatMap(a => ps.map(x => routes.join(a, x))), ['']);
    // createRouter(), a function of the repository's own that returns a new app: each call makes one.
    if (ts.isCallExpression(e) && (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) && depth < 2 && (!spec || spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('~/'))) {
      for (const d of this.declarations(ts.isPropertyAccessExpression(callee) ? callee.name : callee)) {
        const made = madeInReturn(d);
        const r = made && this.otherRouter(made, depth + 1);
        if (r) return { ...r, own: own([r.own, ...base]) };
      }
      return null;
    }
    if (!spec) return null;
    const args = e.arguments ?? [];
    if (spec === 'koa' && ts.isNewExpression(e)) return { kind: 'app', via: 'koa', own: [''] };
    if (spec === 'koa-router' || spec === '@koa/router') {
      const opts = args[0] && stripExpr(args[0]);
      const p = opts && ts.isObjectLiteralExpression(opts) ? prop(opts, 'prefix') : undefined;
      return { kind: 'router', via: 'koa', own: p ? this.evalStrings(stripExpr(p)) ?? ['{}'] : [''] };
    }
    if ((spec === 'hono' || spec.startsWith('hono/') || spec === '@hono/zod-openapi') && ts.isNewExpression(e)) return { kind: 'app', via: 'hono', own: own(base) };
    if (spec === 'fastify' && ts.isCallExpression(e)) return { kind: 'app', via: 'fastify', own: [''] };
    return null;
  }

  /** The object a route is described with: written in place, or made by createRoute({...}) and kept in a variable. */
  private routeConfig(arg: ts.Expression, depth: number): ts.ObjectLiteralExpression | null {
    const e = stripExpr(arg);
    if (ts.isObjectLiteralExpression(e)) return e;
    if (depth > 3) return null;
    if (ts.isCallExpression(e) && e.arguments[0]) return this.routeConfig(e.arguments[0], depth + 1);
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e))
      for (const d of this.declarations(ts.isPropertyAccessExpression(e) ? e.name : e))
        if (ts.isVariableDeclaration(d) && d.initializer) return this.routeConfig(d.initializer, depth + 1);
    return null;
  }

  /** register(autoload, { dir: join(__dirname, 'routes') }): every plugin a file under that folder exports is
   *  mounted at the folder's path, as @fastify/autoload does. */
  private autoload(sf: ts.SourceFile, router: RouterInfo, args: ts.Expression[], file: string, line: number): boolean {
    const plugin = args[0] && stripExpr(args[0]);
    const spec = !plugin ? null : ts.isIdentifier(plugin) ? this.importsOf(sf).get(plugin.text)?.spec : requireOf(plugin);
    if (spec !== '@fastify/autoload' && spec !== 'fastify-autoload') return false;
    const opts = args[1] && stripExpr(args[1]);
    const dirArg = opts && ts.isObjectLiteralExpression(opts) ? prop(opts, 'dir') : undefined;
    const dirCall = dirArg && stripExpr(dirArg);
    // join(__dirname, 'routes') and resolve(import.meta.dirname, 'routes'): the written parts, from this file's folder
    const parts = dirCall && ts.isCallExpression(dirCall) ? dirCall.arguments.map(stripExpr).filter(ts.isStringLiteralLike).map(a => a.text) : [];
    if (parts.length === 0) {
      this.facts.gap('folder loaded by @fastify/autoload not known: the routes in it are not given their prefix', router.id, file, line);
      return true;
    }
    const dir = posix.normalize(posix.join(posix.dirname(file), ...parts));
    const inner = opts && ts.isObjectLiteralExpression(opts) ? prop(opts, 'options') : undefined;
    const innerObj = inner && stripExpr(inner);
    const prefix = innerObj && ts.isObjectLiteralExpression(innerObj) ? prop(innerObj, 'prefix') : undefined;
    const pre = prefix ? this.evalStrings(stripExpr(prefix)) ?? ['{}'] : [''];
    for (const [decl, info] of this.routers) {
      if (info === router || info.via !== 'fastify' || !ts.isParameter(decl) || !info.file.startsWith(dir + '/')) continue;
      if (this.exportedPlugin(decl.getSourceFile()) !== decl) continue;
      const folder = posix.dirname(info.file).slice(dir.length);
      this.mounts.push({ parent: router.id, prefixes: pre.map(p => routes.join(p, folder)), child: info.id, file, line });
    }
    return true;
  }

  /** The instance a Fastify plugin is given: the first parameter of the function written there or named there. */
  private pluginParam(arg: ts.Expression, depth = 0): ts.ParameterDeclaration | null {
    const e = stripExpr(arg);
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isFunctionDeclaration(e)) return e.parameters[0] ?? null;
    if (depth > 3) return null;
    // fp(plugin) from fastify-plugin, and other wrappers that take the plugin first
    if (ts.isCallExpression(e) && e.arguments[0] && !requireOf(e)) return this.pluginParam(e.arguments[0], depth + 1);
    const spec = requireOf(e);
    if (spec) {
      const target = this.resolve(spec, e.getSourceFile().fileName);
      const sf = target ? this.program.getSourceFile(target) : undefined;
      return sf ? this.exportedPlugin(sf) : null;
    }
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      for (const d of this.declarations(ts.isPropertyAccessExpression(e) ? e.name : e)) {
        if (ts.isFunctionDeclaration(d)) return d.parameters[0] ?? null;
        if (ts.isVariableDeclaration(d) && d.initializer) return this.pluginParam(d.initializer, depth + 1);
        if (ts.isExportAssignment(d)) return this.pluginParam(d.expression, depth + 1);
        if (ts.isSourceFile(d)) return this.exportedPlugin(d);
      }
    }
    return null;
  }

  private exportedPlugin(sf: ts.SourceFile): ts.ParameterDeclaration | null {
    for (const st of sf.statements) {
      if (ts.isExportAssignment(st)) return this.pluginParam(st.expression, 1);
      if (ts.isFunctionDeclaration(st) && (ts.getModifiers(st) ?? []).some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) return st.parameters[0] ?? null;
      if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && commonJsTarget(st.expression.left) === '') return this.pluginParam(st.expression.right, 1);
    }
    return null;
  }

  private importsAny(n: ts.Node, spec: string): boolean {
    const sf = n.getSourceFile();
    for (const i of this.importsOf(sf).values()) if (i.spec === spec) return true;
    return false;
  }

  private addRouter(sf: ts.SourceFile, decl: ts.Node, name: string, kind: 'app' | 'router', parent: string, project: Project, param = false, express = false): void {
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
    const init = ts.isVariableDeclaration(decl) || ts.isParameter(decl) ? decl.initializer : ts.isExportAssignment(decl) ? decl.expression
      : ts.isExpressionStatement(decl) && ts.isBinaryExpression(decl.expression) ? decl.expression.right : undefined;
    const other = init ? this.otherRouter(init) : null;
    const via = other?.via ?? (param && !express && !expressType((decl as ts.ParameterDeclaration).type?.getText(sf) ?? '', this.importsOf(sf)) ? 'fastify' : 'express');
    const info: RouterInfo = { id, kind, file, line: this.line(sf, decl), name, project, via, own: other?.own ?? [''] };
    this.routers.set(decl, info);
    this.routersById.set(id, info);
  }

  private exportedRouter(sf: ts.SourceFile, ident: ts.Identifier): void {
    const decl = this.localRouter(ident);
    if (decl) this.exportsRouter.set(this.rel(sf), decl);
  }

  /** The router declaration an identifier in the same file names, found without the checker (pass 1). */
  /** A value the checker types as a string: a path kept in a constant of another module. */
  private isString(e: ts.Expression): boolean {
    try { return (this.checker.getTypeAtLocation(e).flags & ts.TypeFlags.StringLike) !== 0; } catch { return false; }
  }

  private exportFn(file: string, name: string, id: string): void {
    let m = this.exportedFns.get(file);
    if (!m) this.exportedFns.set(file, (m = new Map()));
    if (!m.has(name)) m.set(name, id);
  }

  /** The function a module exports under a name, following module.exports = require('./app'). */
  private exportedFn(spec: string, from: string, name: string, depth = 0): string | null {
    const target = this.resolve(spec, from);
    const file = target ? this.sourceOf.get(target) : undefined;
    if (!target || !file) return null;
    const fn = this.exportedFns.get(file)?.get(name);
    if (fn) return fn;
    const again = this.reexports.get(file);
    return again && depth < 4 ? this.exportedFn(again, target, name, depth + 1) : null;
  }

  /** A call of a function another file exports: makeApp(), express('api'), helpers.makeRouter(), require('./admin')(). */
  private importedCallee(sf: ts.SourceFile, e: ts.Expression): { spec: string; name: string } | null {
    if (!ts.isCallExpression(e)) return null;
    const callee = stripExpr(e.expression);
    const imports = this.importsOf(sf);
    if (ts.isIdentifier(callee)) {
      const i = imports.get(callee.text);
      return i && !i.spec.startsWith('node:') ? { spec: i.spec, name: i.imported === '*' ? 'default' : i.imported } : null;
    }
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const i = imports.get(callee.expression.text);
      return i && (i.imported === '*' || i.imported === 'default') ? { spec: i.spec, name: callee.name.text } : null;
    }
    const req = ts.isCallExpression(callee) ? requireOf(callee) : null;
    return req ? { spec: req, name: 'default' } : null;
  }

  /** Apps and routers made by a function of another file (const app = express('api'), express the repository's own
   *  wrapper): each call makes one of its own when the function makes a new one each time it runs. */
  private madeRouters(): void {
    if (this.returnsRouter.size === 0) return;
    for (let round = 0; round < 4; round++) {
      let more = false;
      for (const m of this.madeBy) {
        if (this.routers.has(m.decl)) continue;
        const fn = this.exportedFn(m.spec, m.sf.fileName, m.name);
        const made = fn ? this.returnsRouter.get(fn) : undefined;
        const info = made ? this.routers.get(made) : undefined;
        if (!info || !this.madeInside(made!, fn!)) continue;
        this.addRouter(m.sf, m.decl, (m.decl.name as ts.Identifier).text, info.kind, m.owner, m.project);
        this.routers.get(m.decl)!.via = info.via;
        more = true;
      }
      for (const r of this.returnedNames) {
        if (this.returnsRouter.has(r.fn)) continue;
        const decl = this.localRouter(r.ident);
        if (decl) { this.returnsRouter.set(r.fn, decl); more = true; }
      }
      if (!more) break;
    }
  }

  /** Whether a router is made inside the function, so each call makes a new one. */
  private madeInside(decl: ts.Node, fn: string): boolean {
    for (let p = decl.parent; p && !ts.isSourceFile(p); p = p.parent) if (ts.isFunctionLike(p)) return this.bodyToId.get(p) === fn || this.declToId.get(p) === fn;
    return false;
  }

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
        const at = baseURL ? this.evalString(baseURL) : null;
        this.axiosInstances.set(decl, { base: at, unknown: !!baseURL && at === null });
      }
    }
  }

  private nestController(sf: ts.SourceFile, cls: ts.ClassLikeDeclaration, classId: string, project: Project): void {
    const imports = this.importsOf(sf);
    const nest = (d: ts.Decorator): { name: string; args: readonly ts.Expression[] } | null => {
      const e = d.expression;
      if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression)) return null;
      const i = imports.get(e.expression.text);
      if (!i || !isNestCommon(i.spec)) return null;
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
        version = v ? this.nestVersion(v) : null;
      } else prefixes = this.evalStrings(arg) ?? [''];
    }
    const file = this.rel(sf);
    // A decorator of the repository that puts guards on: return applyDecorators(UseGuards(AuthGuard), ...).
    const composed = (d: ts.Decorator): ts.Expression[] => {
      const e = d.expression;
      if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression) || isNestCommon(imports.get(e.expression.text)?.spec)) return [];
      const fn = this.declarations(e.expression).map(x => ts.isFunctionDeclaration(x) ? x
        : ts.isVariableDeclaration(x) && x.initializer && isFunction(stripExpr(x.initializer)) ? stripExpr(x.initializer) : null).find(x => x !== null);
      const out: ts.Expression[] = [];
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'UseGuards' && isNestCommon(this.importsOf(n.getSourceFile()).get('UseGuards')?.spec)) out.push(...n.arguments);
        ts.forEachChild(n, visit);
      };
      if (fn) visit(fn);
      return out;
    };
    // @UseGuards on the controller runs before each of its routes, then those on the method.
    const guardsOf = (n: ts.Node) => [...decos(n).filter(d => d.name === 'UseGuards').flatMap(d => [...d.args]),
      ...(ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).flatMap(composed)];
    const classGuards = guardsOf(cls);
    // Decorators of the repository (and @nestjs/throttler's) that mark a route for a guard to read.
    const marksOf = (n: ts.Node) => (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).flatMap(d => {
      const e = stripExpr(d.expression);
      const callee = ts.isCallExpression(e) ? stripExpr(e.expression) : e;
      // One that puts a guard on is said as that guard.
      if (!ts.isIdentifier(callee) || !MarkName.test(callee.text) || callee.text === 'UseGuards' || composed(d).length > 0) return [];
      const spec = imports.get(callee.text)?.spec;
      const ours = this.declarations(callee).some(x => !x.getSourceFile().isDeclarationFile) || !!spec && spec.startsWith('.');
      if (!ours && spec !== '@nestjs/throttler') return [];
      return [e.getText(sf).replace(/\s+/g, ' ').slice(0, 80)];
    });
    const classMarks = marksOf(cls);
    for (const member of cls.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const id = this.declToId.get(member);
      if (!id) continue;
      const ds = decos(member);
      const guards = [...classGuards, ...guardsOf(member)];
      const v = ds.find(d => d.name === 'Version');
      // @Body() dto: CreateUserDto, @Query() q: ListDto: the classes the request parts must match, with their rules.
      const piped = [...decos(cls), ...ds].some(d => d.name === 'UsePipes');
      const validates: Validated[] = [];
      for (const p of member.parameters) {
        const part = decos(p).find(d => d.name === 'Body' || d.name === 'Query');
        if (!part || !p.type || !ts.isTypeReferenceNode(p.type)) continue;
        const dto = this.validatedClass(p.type.typeName);
        if (dto) validates.push({ part: part.name.toLowerCase(), ...dto, piped: piped || part.args.length > 0 && !ts.isStringLiteralLike(stripExpr(part.args[0])) || part.args.length > 1 });
      }
      for (const d of ds) {
        const verb = Object.hasOwn(NestVerbs, d.name) ? NestVerbs[d.name] : undefined;
        if (!verb) continue;
        const paths = d.args[0] ? this.evalStrings(stripExpr(d.args[0])) ?? ['{}'] : [''];
        this.nestRoutes.push({ method: id, controllerPrefixes: prefixes, paths, verb, file, line: this.line(sf, d.args[0] ?? member), project,
                               version: v?.args[0] ? this.nestVersion(v.args[0]) : version, guards, cls, validates, marks: [...new Set([...classMarks, ...marksOf(member)])] });
      }
    }
    void classId;
  }

  /** A class of the repository whose properties carry class-validator rules, with those rules (inherited ones too, PartialType aside). */
  private validatedClass(name: ts.EntityName): { dto: string; rules: string[]; file: string; line: number } | null {
    const cls = this.declarations(ts.isIdentifier(name) ? name : name.right).find(ts.isClassDeclaration);
    if (!cls || !cls.name) return null;
    const rules: string[] = [];
    for (let c: ts.ClassDeclaration | undefined = cls, depth = 0; c && depth < 3; depth++) {
      const sf = c.getSourceFile();
      const imports = this.importsOf(sf);
      for (const m of c.members) {
        if (!ts.isPropertyDeclaration(m) || !m.name) continue;
        const said = (ts.canHaveDecorators(m) ? ts.getDecorators(m) ?? [] : []).map(d => stripExpr(d.expression)).filter(e => {
          const callee = ts.isCallExpression(e) ? stripExpr(e.expression) : e;
          return ts.isIdentifier(callee) && imports.get(callee.text)?.spec === 'class-validator' && !/^(ValidateNested|IsOptional|Allow)$/.test(imports.get(callee.text)!.imported);
        }).map(e => maskCode(e.getText(sf)).replace(/\s+/g, ' ').replace(/,? ?\{ ?message:.*?\}/, '').slice(0, 40));
        if (said.length > 0) rules.push(`${m.name.getText(sf)}: ${said.join(', ')}`);
      }
      const base: ts.Expression | undefined = c.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      c = base && ts.isIdentifier(stripExpr(base)) ? this.declarations(stripExpr(base) as ts.Identifier).find(ts.isClassDeclaration) : undefined;
    }
    if (rules.length === 0) return null;
    return { dto: cls.name.text, rules, file: this.rel(cls.getSourceFile()), line: this.line(cls.getSourceFile(), cls) };
  }

  /**
   * Events: emitted by name (emitter.emit('order.created'), eventBus.emit([{ name }]), emitEventStep({ eventName }),
   * dispatch(new OrderCreated())) and listened to (@OnEvent, @EventsHandler, .on('order.created', handler)).
   */
  private eventCall(sf: ts.SourceFile, n: ts.CallExpression, owner: string, file: string, line: number, test: boolean): boolean {
    const callee = stripExpr(n.expression);
    if (ts.isDecorator(n.parent)) {
      if (!ts.isIdentifier(callee)) return false;
      const i = this.importsOf(sf).get(callee.text);
      const name = i?.imported ?? callee.text;
      const nest = !!i && /^@nestjs\/(event-emitter|microservices|cqrs)$/.test(i.spec) && /^(OnEvent|EventPattern|MessagePattern|EventsHandler)$/.test(name);
      // @OnEvent({ name: 'AlbumInvite' }), @OnJob({ name: JobName.NotifyAlbumInvite }): decorators the project writes itself, by their names.
      const own = !nest && this.declarations(callee).some(d => !d.getSourceFile().isDeclarationFile && !d.getSourceFile().fileName.includes('/node_modules/'));
      if (own && /^On(Job|Queue)$|^(Job|Task)Handler$/.test(name)) {
        for (const a of n.arguments) for (const job of this.eventNames(a)) this.workers.push({ handler: owner, queue: OwnQueue, name: job, file, line, test });
        return true;
      }
      if (!nest && !(own && /^On(Event|Message)$|^(Subscribe|Listen)(To)?Event$|^EventListener$/.test(name))) return false;
      let handler = owner;
      const cls = n.parent.parent;
      if (name === 'EventsHandler' && ts.isClassDeclaration(cls)) {
        const h = cls.members.find(m => ts.isMethodDeclaration(m) && m.name.getText(sf) === 'handle');
        handler = (h && this.declToId.get(h)) ?? owner;
      }
      for (const a of n.arguments) for (const e of this.eventNames(a)) this.listens.push({ handler, name: e, file, line, sure: true, test });
      return true;
    }
    if (ts.isIdentifier(callee) && callee.text === 'emitEventStep' && n.arguments[0]) {
      const o = this.objectOf(n.arguments[0], null);
      const names = o && prop(o.obj, 'eventName') ? this.eventNames(prop(o.obj, 'eventName')!) : [];
      for (const e of names) this.emitEvent(owner, e, file, line, 'emitEventStep', test, o && prop(o.obj, 'data'));
      return names.length > 0;
    }
    // emit('order.placed', data) and on('order.placed', handler), small functions of the repository that hand the name on to an emitter.
    const wrapper = n.arguments[0] && (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) ? this.eventWrapper(ts.isPropertyAccessExpression(callee) ? callee.name : callee) : null;
    if (wrapper && n.arguments[wrapper.name]) {
      const names = this.eventNames(n.arguments[wrapper.name]);
      if (wrapper.kind === 'emit') for (const e of names) this.emitEvent(owner, e, file, line, callee.getText(sf).replace(/^this\./, ''), test, n.arguments[wrapper.name + 1]);
      else if (wrapper.handler !== null && n.arguments[wrapper.handler]) {
        const h = stripExpr(n.arguments[wrapper.handler]);
        const fn = isFunction(h) ? h : this.fnOf(h);
        const handler = (fn && (this.bodyToId.get(fn) ?? this.declToId.get(fn))) ?? owner;
        const lines: [number, number] | undefined = handler === owner && isFunction(h) ? [this.line(sf, h), sf.getLineAndCharacterOfPosition(h.end).line + 1] : undefined;
        for (const e of names) this.listens.push({ handler, name: e, file, line, sure: true, test, lines });
      }
      return false;
    }
    if (!ts.isPropertyAccessExpression(callee) || !n.arguments[0]) return false;
    const m = callee.name.text;
    const holder = callee.expression.getText(sf);
    // Messages to a browser (socket.emit) and Vue's $emit are not events of the application.
    if (/\$emit|socket|\bio\b|\bws\b|stream|\breq\b|\bres\b|process|window|document/i.test(holder)) return false;
    const a0 = stripExpr(n.arguments[0]);
    if (m === 'emit' || m === 'emitAsync' || m === 'publish' && n.arguments.length >= 2 || (m === 'publish' || m === 'dispatch') && ts.isNewExpression(a0)) {
      // The message beside each name: { name, data } in an object, the one argument after a name written by itself.
      const dataOf = (x: ts.Expression) => { const o = this.objectOf(x, null); return o ? prop(o.obj, 'data') : undefined; };
      const after = n.arguments.length === 2 && !ts.isNewExpression(a0) ? n.arguments[1] : undefined;
      const sent: [string, ts.Expression | undefined][] = ts.isArrayLiteralExpression(a0) ? a0.elements.flatMap(x => this.namedEvent(x).map((e): [string, ts.Expression | undefined] => [e, dataOf(x)]))
        : ts.isObjectLiteralExpression(a0) ? this.namedEvent(a0).map(e => [e, dataOf(a0)]) : this.eventNames(a0).map(e => [e, after]);
      for (const [e, body] of sent) this.emitEvent(owner, e, file, line, `${holder.replace(/^this\./, '')}.${m}`, test, body);
      return sent.length > 0;
    }
    if (/^(on|once|addListener|subscribe)$/.test(m) && n.arguments[1]) {
      const h = stripExpr(n.arguments[1]);
      const fn = isFunction(h) ? h : this.fnOf(h);
      const handler = (fn && (this.bodyToId.get(fn) ?? this.declToId.get(fn))) ?? owner;
      // An arrow written in place (init() { bus.on('x', async () => ...) }): only its own lines handle the event.
      const lines: [number, number] | undefined = handler === owner && isFunction(h) ? [this.line(sf, h), sf.getLineAndCharacterOfPosition(h.end).line + 1] : undefined;
      for (const e of this.eventNames(a0)) this.listens.push({ handler, name: e, file, line, sure: false, test, lines });
    }
    return false;
  }

  /** A function of the repository that only hands an event's name on: function emit(name, data) { bus.emit(name, data) }. */
  private eventWrapper(nameNode: ts.Node): { kind: 'emit' | 'on'; name: number; handler: number | null } | null {
    const fn = this.fnOf(nameNode);
    if (!fn || !('body' in fn) || !fn.body || fn.parameters.length === 0) return null;
    const cached = this.eventWrappers.get(fn);
    if (cached !== undefined) return cached;
    this.eventWrappers.set(fn, null);
    const index = (e: ts.Expression | undefined): number => { const x = e && stripExpr(e); return x && ts.isIdentifier(x) ? fn.parameters.findIndex(p => ts.isIdentifier(p.name) && p.name.text === x.text) : -1; };
    let found: { kind: 'emit' | 'on'; name: number; handler: number | null } | null = null;
    const visit = (x: ts.Node): void => {
      if (found || isFunction(x) && x !== fn) return;
      if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && !/\$emit|socket|\bio\b|\bws\b|stream|\breq\b|\bres\b|process|window|document/i.test(x.expression.expression.getText())) {
        const m = x.expression.name.text, i = index(x.arguments[0]);
        if (i >= 0 && /^(emit|emitAsync|publish|dispatch)$/.test(m)) found = { kind: 'emit', name: i, handler: null };
        else if (i >= 0 && /^(on|once|addListener|subscribe)$/.test(m) && index(x.arguments[1]) >= 0) found = { kind: 'on', name: i, handler: index(x.arguments[1]) };
      }
      if (!found) ts.forEachChild(x, visit);
    };
    ts.forEachChild(fn.body as ts.Node, visit);
    this.eventWrappers.set(fn, found);
    return found;
  }

  /** { name: 'product.deleted', data } or { eventName: ... }: the event an object names. */
  private namedEvent(x: ts.Expression): string[] {
    const o = this.objectOf(x, null);
    const v = o && (prop(o.obj, 'name') ?? prop(o.obj, 'eventName'));
    return v ? this.eventNames(v) : [];
  }

  /** 'order.created', OrderEvents.CREATED, [a, b], new OrderCreated() or the class OrderCreated. */
  private eventNames(a: ts.Expression): string[] {
    const x = stripExpr(a);
    if (ts.isArrayLiteralExpression(x)) return x.elements.flatMap(e => this.eventNames(e));
    if (ts.isNewExpression(x)) return ts.isIdentifier(x.expression) ? [x.expression.text] : [];
    if (ts.isIdentifier(x) && /^[A-Z]/.test(x.text) && this.declarations(x).some(d => ts.isClassDeclaration(d))) return [x.text];
    // emit(force ? 'AssetDeleteAll' : 'AssetTrashAll'): either one.
    if (ts.isConditionalExpression(x)) return [...this.eventNames(x.whenTrue), ...this.eventNames(x.whenFalse)];
    // { name: 'AlbumInvite', server: true }: the name in an object of options.
    if (ts.isObjectLiteralExpression(x)) { const v = prop(x, 'name') ?? prop(x, 'event'); return v ? this.eventNames(v) : []; }
    const v = this.evalString(x);
    return v && /^[\w.:\-\/*]+$/.test(v) && /[a-z]/i.test(v) ? [v] : [];
  }

  /** queue.add('reset', data) on a queue the code names: @InjectQueue('mail'), new Queue('mail'). */
  private jobCall(n: ts.CallExpression, owner: string, file: string, line: number, test: boolean): boolean {
    const callee = stripExpr(n.expression);
    // jobRepository.queue({ name: JobName.AssetDelete, data }), queueAll(ids.map(id => ({ name, data }))): a job queue of the
    // project's own, run by the method marked with its name (@OnJob({ name })).
    if (ts.isPropertyAccessExpression(callee) && /^(queue|queueAll|enqueue|enqueueAll)$/.test(callee.name.text) && n.arguments[0]) {
      const first = stripExpr(n.arguments[0]);
      const objs = ts.isArrayLiteralExpression(first) ? [...first.elements]
        : ts.isCallExpression(first) && ts.isPropertyAccessExpression(first.expression) && first.expression.name.text === 'map' && first.arguments[0] && ts.isArrowFunction(first.arguments[0]) ? [first.arguments[0].body as ts.Expression]
        : [first];
      const named = objs.map(o => stripExpr(o)).filter(ts.isObjectLiteralExpression).map(o => ({ o, v: prop(o, 'name') })).filter(x => x.v).map(x => ({ o: x.o, name: this.evalString(x.v!) })).filter((x): x is { o: ts.ObjectLiteralExpression; name: string } => !!x.name);
      // The call itself is kept: what JobRepository.queue does (BullMQ) is part of the work.
      for (const name of new Set(named.map(x => x.name))) this.queued.push({ owner, queue: OwnQueue, name, file, line, test, sent: this.dataIn(named.find(x => x.name === name)!.o) });
      return false;
    }
    if (!ts.isPropertyAccessExpression(callee) || !/^(add|addBulk)$/.test(callee.name.text)) return false;
    const queue = this.queueOf(callee.expression);
    if (!queue) return false;
    const first = n.arguments[0] && stripExpr(n.arguments[0]);
    const names = callee.name.text === 'addBulk'
      ? (first && ts.isArrayLiteralExpression(first) ? first.elements.map(x => { const o = this.objectOf(x, null); const v = o && prop(o.obj, 'name'); return (v && this.evalString(v)) ?? '*'; }) : ['*'])
      : [(first && this.withDefaults(() => this.evalString(first))) ?? '*'];
    // add('reset', data): the job's data comes after its name; addBulk([{ name, data }]): beside it.
    const sent = (name: string): Fields | null => {
      if (callee.name.text === 'add') return name !== '*' && n.arguments[1] ? this.fieldsOf({ expr: n.arguments[1], env: null }) : null;
      const el = first && ts.isArrayLiteralExpression(first) ? first.elements.find(x => { const o = this.objectOf(x, null); const v = o && prop(o.obj, 'name'); return !!v && this.evalString(v) === name; }) : undefined;
      return el ? this.dataIn(el) : null;
    };
    for (const name of new Set(names)) this.queued.push({ owner, queue, name, file, line, test, sent: sent(name) });
    return true;
  }

  /** The fields of the data in { name, data }. */
  private dataIn(x: ts.Expression): Fields | null {
    const o = this.objectOf(x, null);
    const d = o ? prop(o.obj, 'data') : undefined;
    return d ? this.fieldsOf({ expr: d, env: o!.env }) : null;
  }

  /** The queue a field, parameter or variable holds: @InjectQueue('mail') q, new Queue('mail'), Bull('mail'). */
  private queueOf(e: ts.Expression): string | null {
    const x = stripExpr(e);
    const holder = ts.isPropertyAccessExpression(x) && x.expression.kind === ts.SyntaxKind.ThisKeyword ? x.name : ts.isIdentifier(x) ? x : null;
    if (!holder) return null;
    for (const d of this.declarations(holder)) {
      for (const deco of ts.canHaveDecorators(d) ? ts.getDecorators(d) ?? [] : []) {
        const c = stripExpr(deco.expression);
        if (ts.isCallExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === 'InjectQueue' && c.arguments[0]) return this.evalString(c.arguments[0]);
      }
      const init = (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) && d.initializer ? stripExpr(d.initializer) : ts.isPropertyDeclaration(d) ? this.setInConstructor(d) : null;
      if (init && (ts.isNewExpression(init) || ts.isCallExpression(init)) && ts.isIdentifier(stripExpr(init.expression)) && init.arguments?.[0]
          && /^(bullmq|bull|bee-queue)$/.test(this.importsOf(d.getSourceFile()).get((stripExpr(init.expression) as ts.Identifier).text)?.spec ?? '')) return this.evalString(init.arguments[0]);
    }
    return null;
  }

  /** @Processor('mail') class: its @Process('reset') methods, or its process(job) (WorkerHost), run the queue's jobs. */
  private processor(sf: ts.SourceFile, cls: ts.ClassLikeDeclaration, test: boolean): void {
    const imports = this.importsOf(sf);
    const nestBull = (e: ts.Expression, name: string) => ts.isCallExpression(e) && ts.isIdentifier(e.expression) && imports.get(e.expression.text)?.imported === name && /^@nestjs\/(bull|bullmq)$/.test(imports.get(e.expression.text)!.spec);
    const decoOf = (n: ts.Node, name: string) => (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).map(d => stripExpr(d.expression)).find(e => nestBull(e, name)) as ts.CallExpression | undefined;
    const p = decoOf(cls, 'Processor');
    if (!p) return;
    const named = (a: ts.Expression | undefined) => { const x = a && stripExpr(a); return !x ? null : ts.isObjectLiteralExpression(x) ? (prop(x, 'name') ? this.evalString(prop(x, 'name')!) : null) : this.evalString(x); };
    const queue = named(p.arguments[0]);
    if (!queue) return;
    const file = this.rel(sf);
    for (const m of cls.members) {
      if (!ts.isMethodDeclaration(m)) continue;
      const id = this.declToId.get(m);
      if (!id) continue;
      const proc = decoOf(m, 'Process');
      if (proc) this.workers.push({ handler: id, queue, name: named(proc.arguments[0]) ?? '*', file, line: this.line(sf, m), test });
      else if (m.name.getText(sf) === 'process') this.workers.push({ handler: id, queue, name: '*', file, line: this.line(sf, m), test });
    }
  }

  /** class UserDeletedProcessor { static applicableEvents = ['users.delete']; perform(event) }: perform handles those events.
   *  A switch on the event's name in it: for each event, only the code under its case (or the default). */
  private eventList(sf: ts.SourceFile, cls: ts.ClassLikeDeclaration, test: boolean): void {
    const list = cls.members.find((m): m is ts.PropertyDeclaration => ts.isPropertyDeclaration(m) && !!m.initializer && !!m.modifiers?.some(x => x.kind === ts.SyntaxKind.StaticKeyword)
      && /^((applicable|subscribed|handled|supported|listened)Events|events|eventNames|listensTo|subscribesTo)$/.test(m.name.getText(sf)) && ts.isArrayLiteralExpression(stripExpr(m.initializer)));
    if (!list) return;
    const handler = cls.members.find((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && !!m.body && /^(perform|handle|handleEvent|process|onEvent|execute)$/.test(m.name.getText(sf)));
    const id = handler && this.declToId.get(handler);
    if (!handler || !id) return;
    // A plain `events` list says little: its names must look like events ('users.delete', 'user:created').
    // ['*']: every event.
    const names = [...new Set((stripExpr(list.initializer!) as ts.ArrayLiteralExpression).elements.flatMap(e => this.evalString(e) === '*' ? ['*'] : this.eventNames(e)))]
      .filter(n => /Events$/.test(list.name.getText(sf)) || /[.:]/.test(n));
    const sw = this.eventSwitch(sf, handler);
    for (const name of names) this.listens.push({ handler: id, name, file: this.rel(sf), line: this.line(sf, list), sure: true, test, lines: sw ? sw(name) : undefined });
  }

  /** switch (event.name) { case 'users.delete': ... }: the lines that run for an event; null when no case or default takes it. */
  private eventSwitch(sf: ts.SourceFile, fn: ts.MethodDeclaration): ((name: string) => [number, number] | null) | null {
    let sw: ts.SwitchStatement | undefined;
    const visit = (x: ts.Node): void => {
      if (sw || isFunction(x) && x !== fn) return;
      if (ts.isSwitchStatement(x) && /(^|\.)(name|type|event|eventName)$/.test(stripExpr(x.expression).getText(sf))) sw = x;
      else ts.forEachChild(x, visit);
    };
    ts.forEachChild(fn.body!, visit);
    if (!sw) return null;
    const clauses = sw.caseBlock.clauses;
    // Cases with nothing under them fall through to the next one with code.
    const upTo = (i: number): [number, number] => {
      let j = i;
      while (j < clauses.length - 1 && clauses[j].statements.length === 0) j++;
      return [this.line(sf, clauses[i]), sf.getLineAndCharacterOfPosition(clauses[j].end).line + 1];
    };
    return (name: string) => {
      const i = clauses.findIndex(k => ts.isCaseClause(k) && this.evalString(k.expression) === name);
      const d = clauses.findIndex(k => ts.isDefaultClause(k));
      return i >= 0 ? upTo(i) : d >= 0 ? upTo(d) : null;
    };
  }

  /** Each job queued, and the workers that run it: those for its name, or for any job of its queue. */
  private finishJobs(): void {
    const jobId = (q: string, n: string) => `job:${q}:${n}`;
    for (const q of this.queued) {
      // A job of the project's own queue is one only when something runs it.
      if (q.queue === OwnQueue && !this.workers.some(w => w.queue === OwnQueue && w.name === q.name)) continue;
      this.facts.entity(jobId(q.queue, q.name), 'job', q.name === '*' ? q.queue : q.queue === OwnQueue ? q.name : `${q.queue}: ${q.name}`);
      const e = this.facts.edge(q.owner, 'enqueues', jobId(q.queue, q.name), q.file, q.line);
      if (q.test) e.attrs.test = true;
      this.note(e.attrs, 'sends', q.sent ?? null);
    }
    for (const w of this.workers)
      for (const q of this.queued.filter(q => q.queue === w.queue && (w.name === '*' || q.name === '*' || q.name === w.name))) {
        const e = this.facts.edge(w.handler, 'runs_job', jobId(q.queue, q.name), w.file, w.line);
        if (w.test) e.attrs.test = true;
        // new Worker('mail', async job => ...): the function written in place is what takes the job.
        if (w.fn) this.writtenIn.set(e.id, w.fn);
      }
  }

  private emitEvent(owner: string, name: string, file: string, line: number, via: string, test: boolean, body?: ts.Expression | null): void {
    this.facts.entity(`event:${name}`, 'event', name);
    const e = this.facts.edge(owner, 'publishes', `event:${name}`, file, line);
    e.attrs.via = via;
    this.note(e.attrs, 'sends', body ? this.fieldsOf({ expr: body, env: null }) : null);
    if (test) e.attrs.test = true;
  }

  /** Medusa subscribers: export const config = { event: 'product.deleted' } beside the default export that handles it. */
  private medusaSubscribers(files: ts.SourceFile[]): void {
    for (const sf of files) {
      if (!sf.text.includes('@medusajs/') || !/export\s+const\s+config\b/.test(sf.text) || !/export\s+default\b/.test(sf.text)) continue;
      let names: string[] = [], handler: string | null = null, line = 1;
      for (const st of sf.statements) {
        if (ts.isVariableStatement(st) && st.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
          for (const d of st.declarationList.declarations)
            if (ts.isIdentifier(d.name) && d.name.text === 'config' && d.initializer && ts.isObjectLiteralExpression(stripExpr(d.initializer))) {
              const ev = prop(stripExpr(d.initializer) as ts.ObjectLiteralExpression, 'event');
              if (ev) { names = this.eventNames(ev); line = this.line(sf, d); }
            }
        if (ts.isFunctionDeclaration(st) && st.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) handler = this.declToId.get(st) ?? this.bodyToId.get(st) ?? null;
        if (ts.isExportAssignment(st) && ts.isIdentifier(stripExpr(st.expression)))
          for (const d of this.declarations(stripExpr(st.expression))) handler ??= this.declToId.get(d) ?? this.bodyToId.get(d) ?? null;
      }
      if (handler) for (const name of names) this.listens.push({ handler, name, file: this.rel(sf), line, sure: true, test: this.facts.tests.has(this.rel(sf)) });
    }
  }

  /** Listeners: those named by a decorator always; .on('x', fn) only for an event the repository emits. */
  private finishEvents(): void {
    for (const l of this.listens) {
      if (l.name === '*' || !l.sure && !this.facts.entities.has(`event:${l.name}`)) continue;
      this.facts.entity(`event:${l.name}`, 'event', l.name);
      const e = this.facts.edge(l.handler, 'handles_event', `event:${l.name}`, l.file, l.line);
      if (l.test) e.attrs.test = true;
      // Only these lines of the handler run for the event (its case in a switch on the name); null: none do.
      if (l.lines !== undefined) e.attrs.lines = l.lines;
    }
    // A listener of every event (static applicableEvents = ['*']): each event of its project, emitted or listed there.
    const where = new Map<string, Set<Project>>();
    for (const e of this.facts.edges.values())
      if ((e.rel === 'publishes' || e.rel === 'handles_event') && e.dst.startsWith('event:') && e.file) (where.get(e.dst) ?? where.set(e.dst, new Set()).get(e.dst)!).add(this.ws.projectOf(e.file));
    for (const l of this.listens.filter(l => l.name === '*'))
      for (const ev of [...where.keys()].filter(ev => where.get(ev)!.has(this.ws.projectOf(l.file)))) {
        const e = this.facts.edge(l.handler, 'handles_event', ev, l.file, l.line);
        e.attrs.every = true;
        if (l.test) e.attrs.test = true;
      }
  }

  /** A NestJS version: '2', or the first of ['1', '2']; VERSION_NEUTRAL is none (''). */
  private nestVersion(e: ts.Expression): string | null {
    const x = stripExpr(e);
    if (/VERSION_NEUTRAL/.test(x.getText())) return '';
    if (ts.isArrayLiteralExpression(x)) return x.elements[0] ? this.nestVersion(x.elements[0]) : null;
    return this.evalString(x);
  }

  /** Guards and interceptors for every route of a project: { provide: APP_GUARD, useClass: AuthGuard }, app.useGlobalGuards(new X()). */
  private nestGlobals(): Map<Project, { guards: ts.Expression[]; interceptors: ts.Expression[] }> {
    const out = new Map<Project, { guards: ts.Expression[]; interceptors: ts.Expression[] }>();
    for (const sf of this.program.getSourceFiles()) {
      if (sf.isDeclarationFile || !/APP_GUARD|APP_INTERCEPTOR|useGlobalGuards|useGlobalInterceptors/.test(sf.text)) continue;
      const file = this.rel(sf);
      if (this.facts.tests.has(file)) continue;
      const project = this.ws.projectOf(file);
      const imports = this.importsOf(sf);
      const g = out.get(project) ?? { guards: [], interceptors: [] };
      const visit = (n: ts.Node): void => {
        if (ts.isObjectLiteralExpression(n)) {
          const provide = prop(n, 'provide'), use = prop(n, 'useClass') ?? prop(n, 'useExisting');
          const which = provide && ts.isIdentifier(stripExpr(provide)) ? (stripExpr(provide) as ts.Identifier).text : null;
          if (use && (which === 'APP_GUARD' || which === 'APP_INTERCEPTOR') && imports.get(which)?.spec === '@nestjs/core')
            (which === 'APP_GUARD' ? g.guards : g.interceptors).push(use);
        }
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^useGlobal(Guards|Interceptors)$/.test(n.expression.name.text))
          (n.expression.name.text === 'useGlobalGuards' ? g.guards : g.interceptors).push(...n.arguments);
        ts.forEachChild(n, visit);
      };
      visit(sf);
      if (g.guards.length + g.interceptors.length > 0) out.set(project, g);
    }
    return out;
  }

  private finishNest(): void {
    const globals = this.nestRoutes.length > 0 ? this.nestGlobals() : new Map<Project, { guards: ts.Expression[]; interceptors: ts.Expression[] }>();
    const named = (g: ts.Expression) => { let x = stripExpr(g); if (ts.isNewExpression(x)) x = stripExpr(x.expression); return x.getText().replace(/\s+/g, ' ').slice(0, 60); };
    for (const r of this.nestRoutes) {
      const global = globals.get(r.project) ?? { guards: [], interceptors: [] };
      const g = this.nestPrefix.get(r.project);
      for (const cp of r.controllerPrefixes)
        for (const p of r.paths) {
          // The controller's or the method's version, else the default enableVersioning gives; VERSION_NEUTRAL has none.
          const version = r.version ?? g?.defaultVersion ?? null;
          const parts = [g?.prefix ?? null, g?.versioning && version ? `${g.versionPrefix ?? 'v'}${version}` : null, cp, p];
          const path = routes.join(...parts);
          const partial = (g?.partial ?? false) || !!(g?.versioning && version && g.versionPartial);
          const edge = this.serve(r.method, r.verb, path, r.file, r.line, 'nest controller', partial, this.facts.tests.has(r.file));
          // Middleware a module applies to this route runs first, then the guards.
          const local = routes.join(cp, p);
          const hits = (t: NestTarget) => 'cls' in t ? t.cls === r.cls : (t.verb === null || t.verb === r.verb) && nestPathMatch(t.path, local);
          const before = this.nestMiddleware.filter(m => m.project === r.project && m.targets.some(hits) && !m.excludes.some(hits)).flatMap(m => m.names);
          // Global guards run before the route's own; interceptors after the guards.
          const all = [...new Set([...before, ...global.guards.map(named), ...r.guards.map(g => stripExpr(g).getText().replace(/\s+/g, ' ').slice(0, 60)), ...global.interceptors.map(named)])];
          if (edge && all.length > 0) edge.attrs.middleware = all;
          if (edge && r.marks.length > 0) edge.attrs.marks = r.marks;
          // Rules on the body's class are checked only by a ValidationPipe: set for the whole application, or on the route.
          const checked = r.validates.filter(x => x.piped || this.validationPipe.has(r.project));
          if (edge && checked.length > 0) edge.attrs.validates = checked.map(({ piped: _, ...x }) => x);
        }
      // A guard written in the repository: its canActivate runs before the route, so what it reads is part of the route.
      for (const guard of [...global.guards, ...r.guards])
        for (const run of this.guardMethods(guard)) this.before(r.method, run, guard, global.guards.includes(guard) ? 'nest.global-guard' : 'nest.guard', r.file, r.line);
      for (const i of global.interceptors)
        for (const run of this.guardMethods(i, 0, 'intercept')) this.before(r.method, run, i, 'nest.global-interceptor', r.file, r.line);
    }
  }

  /** A controller of another library or of the repository itself: @RestController('/workflows') class { @Delete('/:id') @ProjectScope('workflow:delete') delete() } */
  private decoratedController(sf: ts.SourceFile, cls: ts.ClassLikeDeclaration): void {
    const imports = this.importsOf(sf);
    const parts = (d: ts.Decorator) => {
      const e = stripExpr(d.expression);
      const call = ts.isCallExpression(e) ? e : null;
      const callee = call ? stripExpr(call.expression) : e;
      if (!ts.isIdentifier(callee)) return null;
      const i = imports.get(callee.text);
      return { name: i?.imported ?? callee.text, spec: i?.spec ?? null, callee, args: call ? [...call.arguments] : [], text: e.getText(sf).replace(/\s+/g, ' ').slice(0, 80) };
    };
    type Deco = NonNullable<ReturnType<typeof parts>>;
    const decos = (n: ts.Node) => (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).map(parts).filter((x): x is Deco => x !== null);
    const own = decos(cls);
    if (own.some(d => isNestCommon(d.spec))) return;
    const controller = own.find(d => ControllerDeco.test(d.name)) ?? null;
    const verbOf = (d: Deco) => d.spec === '@loopback/rest' ? (Object.hasOwn(LoopbackVerbs, d.name) ? LoopbackVerbs[d.name] : undefined)
      : controller && Object.hasOwn(DecoVerbs, d.name) ? DecoVerbs[d.name] : undefined;
    const pathsOf = (a: ts.Expression | undefined) => {
      const x = a && stripExpr(a);
      if (!x) return [''];
      const p = ts.isObjectLiteralExpression(x) ? prop(x, 'path') ?? prop(x, 'basePath') ?? prop(x, 'prefix') : x;
      return p ? this.evalStrings(stripExpr(p)) ?? ['{}'] : [''];
    };
    const names = (xs: ts.Expression[]) => xs.map(stripExpr).filter(x => ts.isIdentifier(x) || ts.isCallExpression(x) || ts.isPropertyAccessExpression(x)).map(x => x.getText(sf).replace(/\s+/g, ' ').slice(0, 60));
    // Checks: decorators that say so, middleware they name (@UseBefore(auth), @controller('/x', auth)), and route options ({ ipRateLimit: true }).
    const checksOf = (ds: Deco[]) => ds.flatMap(d => d === controller ? names(d.args.slice(1)) : /^(UseBefore|Middleware)$/.test(d.name) ? names(d.args)
      : verbOf(d) ? optionsOf(d.args[1]) : CheckDeco.test(d.name) ? [d.text] : []);
    const optionsOf = (a: ts.Expression | undefined) => {
      const o = a && stripExpr(a);
      if (!o || !ts.isObjectLiteralExpression(o)) return [];
      return o.properties.flatMap(p => {
        if (!ts.isPropertyAssignment(p) || !p.name || !ts.isIdentifier(p.name)) return [];
        const v = stripExpr(p.initializer);
        if (p.name.text === 'middlewares' && ts.isArrayLiteralExpression(v)) return names([...v.elements]);
        return CheckOption.test(p.name.text) && v.kind !== ts.SyntaxKind.FalseKeyword ? [p.name.text] : [];
      });
    };
    const classPaths = pathsOf(controller?.args[0]);
    const classChecks = checksOf(own);
    const file = this.rel(sf);
    for (const member of cls.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const id = this.declToId.get(member);
      if (!id) continue;
      const ds = decos(member);
      for (const d of ds) {
        const verb = verbOf(d);
        if (!verb) continue;
        this.decoRoutes.push({ method: id, classPaths, paths: pathsOf(d.args[0]), verb, file, line: this.line(sf, d.args[0] ?? member),
                               deco: controller?.callee ?? null, spec: controller?.spec ?? d.spec, checks: [...new Set([...classChecks, ...checksOf(ds)])] });
      }
    }
  }

  private finishDecorated(): void {
    const shapes = new Map<ts.Node, DecoShape | null>();
    const declOf = (r: DecoRoute) => r.deco ? this.declarations(r.deco).find(d => this.sourceOf.has(d.getSourceFile().fileName)) : undefined;
    for (const r of this.decoRoutes) { const d = declOf(r); if (d && !shapes.has(d)) shapes.set(d, this.decoratorShape(d)); }
    // A flag one controller decorator sets is false on the controllers of the others.
    const flags = new Set([...shapes.values()].flatMap(s => s ? [...s.flags.keys()] : []));
    const fronts = new Map<ts.Node | string, { prefix: string; partial: boolean }>();
    for (const r of this.decoRoutes) {
      const decl = declOf(r);
      const key = decl ?? r.spec ?? '';
      let front = fronts.get(key);
      if (!front) {
        const shape = decl ? shapes.get(decl) ?? null : null;
        front = shape ? this.decoratorPrefix(shape, flags) : decl ? { prefix: '', partial: false } : this.libraryPrefix(r.spec);
        fronts.set(key, front);
      }
      for (const cp of r.classPaths)
        for (const p of r.paths) {
          const edge = this.serve(r.method, r.verb, routes.join(front.prefix, cp, p), r.file, r.line, 'decorator controller', front.partial, this.facts.tests.has(r.file));
          if (edge && r.checks.length > 0) edge.attrs.middleware = r.checks;
        }
    }
  }

  /** What a repository's own controller decorator does with its path (metadata.basePath = basePath) and the flags it sets (registerOnRootPath = false). */
  private decoratorShape(decl: ts.Node): DecoShape | null {
    const init = ts.isVariableDeclaration(decl) && decl.initializer ? stripExpr(decl.initializer) : null;
    const fn = ts.isFunctionDeclaration(decl) ? decl : init && isFunction(init) ? init as ts.FunctionLikeDeclaration : null;
    const param = fn?.parameters[0]?.name;
    if (!fn || !param || !ts.isIdentifier(param)) return null;
    const shape: DecoShape = { kept: '', holder: undefined, flags: new Map() };
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left)) {
        const v = stripExpr(n.right);
        if (ts.isIdentifier(v) && v.text === param.text && shape.kept === '') { shape.kept = n.left.name.text; shape.holder = this.typeSymbol(n.left.expression); }
        else if (v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword) shape.flags.set(n.left.name.text, v.kind === ts.SyntaxKind.TrueKeyword);
      }
      ts.forEachChild(n, visit);
    };
    visit(fn);
    return shape.kept === '' ? null : shape;
  }

  private typeSymbol(e: ts.Expression): ts.Symbol | undefined {
    const t = this.checker.getTypeAtLocation(e);
    return t.aliasSymbol ?? t.getSymbol();
  }

  /**
   * Where the controllers of a repository's own decorator are mounted: the code that mounts them joins the path the decorator
   * kept with a prefix, `/${config.endpoints.rest}/${metadata.basePath}`. The flags the decorator sets pick the branch
   * (registerOnRootPath ? metadata.basePath : `/rest/...`), and a file that skips them (if (metadata.isPublicApi) continue) is left out.
   */
  private decoratorPrefix(shape: DecoShape, flags: Set<string>): { prefix: string; partial: boolean } {
    const { kept, holder } = shape;
    // metadata.basePath on the same kind of object the decorator wrote to; any object when its kind is not known.
    const isKept = (e: ts.Expression) => {
      const x = stripExpr(e);
      return ts.isPropertyAccessExpression(x) && x.name.text === kept && (holder === undefined || this.typeSymbol(x.expression) === holder);
    };
    // true or false for a test of one of the flags, as this decorator sets them; null for any other test.
    const test = (e: ts.Expression): boolean | null => {
      let c = stripExpr(e), negated = false;
      if (ts.isPrefixUnaryExpression(c) && c.operator === ts.SyntaxKind.ExclamationToken) { c = stripExpr(c.operand); negated = true; }
      const flag = ts.isPropertyAccessExpression(c) ? c.name.text : null;
      return flag === null || !flags.has(flag) ? null : (shape.flags.get(flag) ?? false) !== negated;
    };
    // The branch of `flag ? a : b` this decorator leads to, or null outside such a branch.
    const branch = (n: ts.Node): boolean | null => {
      let x: ts.Node = n;
      while (ts.isParenthesizedExpression(x.parent)) x = x.parent;
      const c = x.parent;
      if (!ts.isConditionalExpression(c) || c.condition === x) return null;
      const t = test(c.condition);
      return t === null ? null : t === (c.whenTrue === x);
    };
    const found: string[] = [];
    let seen = false;
    for (const sf of this.program.getSourceFiles()) {
      const file = this.sourceOf.get(sf.fileName);
      if (!file || this.facts.tests.has(file) || !sf.text.includes(`.${kept}`)) continue;
      const here: string[] = [];
      let skips = false;
      const look = (n: ts.Node): void => {
        let front: string | null = null;
        if (ts.isIfStatement(n) && test(n.expression) === true) {
          const s = ts.isBlock(n.thenStatement) && n.thenStatement.statements.length === 1 ? n.thenStatement.statements[0] : n.thenStatement;
          if (ts.isContinueStatement(s) || ts.isReturnStatement(s)) skips = true;
        }
        if (ts.isTemplateExpression(n)) {
          const i = n.templateSpans.findIndex(s => isKept(s.expression));
          if (i >= 0) front = n.head.text + n.templateSpans.slice(0, i).map(s => (this.evalString(s.expression) ?? '{}') + s.literal.text).join('');
        } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && isKept(n.right)) front = this.evalString(n.left) ?? '{}';
        else if (ts.isPropertyAccessExpression(n) && branch(n) === true && isKept(n)) here.push('');   // the bare path on the branch the flags lead to
        if (front !== null && branch(n) !== false) here.push(front);
        ts.forEachChild(n, look);
      };
      look(sf);
      if (here.length > 0) seen = true;
      if (!skips) found.push(...here);
    }
    const distinct = [...new Set(found)];
    // Mounted by code the reader did not follow: the routes are known without what comes in front of them.
    if (distinct.length === 0) return { prefix: '', partial: seen };
    return { prefix: distinct[0], partial: distinct.length > 1 };
  }

  /** useExpressServer(app, { routePrefix: '/api' }): the prefix a library puts in front of all its controllers. */
  private libraryPrefix(spec: string | null): { prefix: string; partial: boolean } {
    const option = spec !== null && Object.hasOwn(PrefixOption, spec) ? PrefixOption[spec] : null;
    if (option === null) return { prefix: '', partial: false };
    const found = new Set<string>();
    for (const sf of this.program.getSourceFiles()) {
      const file = this.sourceOf.get(sf.fileName);
      if (!file || this.facts.tests.has(file) || !sf.text.includes(option)) continue;
      const look = (n: ts.Node): void => {
        if (ts.isPropertyAssignment(n) && n.name && ts.isIdentifier(n.name) && n.name.text === option) found.add(this.evalString(n.initializer) ?? '{}');
        ts.forEachChild(n, look);
      };
      look(sf);
    }
    const all = [...found];
    return all.length === 0 ? { prefix: '', partial: false } : { prefix: all[0], partial: all.length > 1 };
  }

  /** consumer.apply(AuthMiddleware).exclude(...).forRoutes({ path: 'articles/:slug', method: RequestMethod.DELETE }, UsersController) */
  private nestApply(n: ts.CallExpression, project: Project): void {
    const names: string[] = [], excludes: NestTarget[] = [];
    let x = stripExpr((n.expression as ts.PropertyAccessExpression).expression);
    while (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) {
      const what = x.expression.name.text;
      if (what === 'apply')
        for (const a of x.arguments) { const t = stripExpr(a), c = ts.isCallExpression(t) ? stripExpr(t.expression) : t; if (ts.isIdentifier(c)) names.push(c.text); }
      if (what === 'exclude') excludes.push(...x.arguments.map(a => this.nestTarget(a)).filter((t): t is NestTarget => t !== null));
      x = stripExpr(x.expression.expression);
    }
    if (names.length === 0) return;
    this.nestMiddleware.push({ project, names, targets: n.arguments.map(a => this.nestTarget(a)).filter((t): t is NestTarget => t !== null), excludes });
  }

  private nestTarget(a: ts.Expression): NestTarget | null {
    const x = stripExpr(a);
    if (ts.isStringLiteralLike(x)) return { path: x.text, verb: null };
    if (ts.isObjectLiteralExpression(x)) {
      const p = prop(x, 'path'), m = prop(x, 'method');
      const path = p ? this.evalString(p) : null;
      const verb = m && ts.isPropertyAccessExpression(stripExpr(m)) ? (stripExpr(m) as ts.PropertyAccessExpression).name.text : null;
      return path === null ? null : { path, verb: verb === 'ALL' ? null : verb };
    }
    if (ts.isIdentifier(x)) for (const d of this.declarations(x)) if (ts.isClassDeclaration(d)) return { cls: d };
    return null;
  }

  private guardMethods(g: ts.Expression, depth = 0, member = 'canActivate'): string[] {
    let x = stripExpr(g);
    if (ts.isNewExpression(x)) x = stripExpr(x.expression);
    // AuthGuard('jwt') of @nestjs/passport: the strategy of that name checks the request.
    if (ts.isCallExpression(x) && ts.isIdentifier(stripExpr(x.expression)) && (stripExpr(x.expression) as ts.Identifier).text === 'AuthGuard'
        && this.importsOf(x.getSourceFile()).get('AuthGuard')?.spec === '@nestjs/passport') {
      const a = x.arguments[0] && stripExpr(x.arguments[0]);
      const names = !a ? [] : ts.isStringLiteralLike(a) ? [a.text] : ts.isArrayLiteralExpression(a) ? a.elements.map(stripExpr).filter(ts.isStringLiteralLike).map(e => e.text) : [];
      return names.flatMap(n => this.passportStrategies().get(n) ?? []);
    }
    if (!ts.isIdentifier(x) || depth > 2) return [];
    for (const d of this.declarations(x)) {
      if (!ts.isClassDeclaration(d)) continue;
      const out: string[] = [];
      const m = d.members.find(m => ts.isMethodDeclaration(m) && m.name.getText() === member);
      const id = m && this.declToId.get(m);
      if (id) out.push(id);
      // class JwtAuthGuard extends AuthGuard('jwt'): the strategy runs too.
      const base = d.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (base) out.push(...this.guardMethods(base, depth + 1, member));
      if (out.length > 0) return out;
    }
    return [];
  }

  /** class JwtStrategy extends PassportStrategy(Strategy, 'jwt'): by its name, its validate and its constructor (which reads its settings). */
  private passportStrategies(): Map<string, string[]> {
    if (this.strategies) return this.strategies;
    const found = new Map<string, string[]>();
    for (const sf of this.program.getSourceFiles()) {
      if (sf.isDeclarationFile || !sf.text.includes('PassportStrategy(')) continue;
      const imports = this.importsOf(sf);
      for (const st of sf.statements) {
        if (!ts.isClassDeclaration(st)) continue;
        const base = st.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
        const call = base && stripExpr(base);
        if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== 'PassportStrategy' || imports.get('PassportStrategy')?.spec !== '@nestjs/passport') continue;
        const given = call.arguments[1] && stripExpr(call.arguments[1]);
        const strategy = call.arguments[0] && stripExpr(call.arguments[0]);
        const pkg = strategy && ts.isIdentifier(strategy) ? imports.get(strategy.text)?.spec : undefined;
        const name = given && ts.isStringLiteralLike(given) ? given.text : pkg ? PassportNames[pkg] : undefined;
        if (!name) continue;
        const runs = st.members.filter(m => ts.isMethodDeclaration(m) && m.name.getText() === 'validate' || ts.isConstructorDeclaration(m)).map(m => this.declToId.get(m)).filter((id): id is string => !!id);
        found.set(name, [...(found.get(name) ?? []), ...runs]);
      }
    }
    return this.strategies = found;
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
        if (!/\.(css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|json|html|md|mdx|txt|graphql|gql|ico|woff2?|ttf|otf|mp3|mp4|wasm|yaml|yml)$/i.test(spec.replace(/[?#].*$/, ''))) {
          const generator = this.generatedBy(file, spec);
          if (generator) this.facts.gap(`client generated from an OpenAPI document by ${generator}, not in the repository: the calls it makes are not known`, moduleId, file, line, spec);
          else this.facts.gap('import of a file the reader did not find', moduleId, file, line, spec);
        }
      } else {
        // @/x, ~/x, $lib/x, #x: an alias of the project's own, not a package. SvelteKit's $app and $env are the framework's.
        if (/^([@~]\/|\$|#)/.test(spec)) {
          if (/^\$(app|env|service-worker)(\/|$)/.test(spec) || /\.(css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|json|html|md|mdx|txt|ico|woff2?|ttf|otf|mp3|mp4|wasm|ya?ml)$/i.test(spec.replace(/[?#].*$/, ''))) continue;
          const prefix = /^([@~]\/|[$#][\w-]*)/.exec(spec)![1];
          const k = `${project.id}\0${prefix}`;
          const u = this.unresolvedAliases.get(k) ?? this.unresolvedAliases.set(k, { prefix, file, line, example: spec, count: 0, project: project.id }).get(k)!;
          u.count++;
          continue;
        }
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
        if (test && (ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isObjectLiteralExpression(n))) this.mocked(sf, n, owner());
        if (ts.isCallExpression(n) && !ts.isDecorator(n.parent)) this.call(sf, n, owner(), test, project);
        // @OnEvent('note.removed'): the only decorator read here.
        else if (ts.isCallExpression(n)) this.eventCall(sf, n, owner(), this.rel(sf), this.line(sf, n), test);
        else if (ts.isNewExpression(n)) {
          this.created(sf, n, owner());
          if (ts.isIdentifier(n.expression) && isNestCommon(this.importsOf(sf).get(n.expression.text)?.spec) && this.importsOf(sf).get(n.expression.text)?.imported === 'ValidationPipe') this.validationPipe.add(project);
        }
        else if (ts.isTaggedTemplateExpression(n)) this.libs.tagged(sf, n, owner());
        else if (ts.isClassLike(n)) { this.heritage(sf, n); this.processor(sf, n, test); this.eventList(sf, n, test); }
        else if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && jsx) this.jsx(sf, n, owner());
        else if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) { this.env(sf, n, owner()); if (ts.isPropertyAccessExpression(n) && this.accessorNames.has(n.name.text)) this.accessorUse(sf, n, owner()); }
        else if (ts.isObjectLiteralExpression(n) && prop(n, 'provide') && (prop(n, 'useClass') || prop(n, 'useFactory') || prop(n, 'useExisting'))) this.provider(sf, n, test);
        else if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && isProcessEnv(stripExpr(n.initializer)))
          for (const b of n.name.elements) {
            const key = b.propertyName && ts.isIdentifier(b.propertyName) ? b.propertyName.text : ts.isIdentifier(b.name) ? b.name.text : null;
            if (key) this.readsConfig(owner(), key, file, this.line(sf, b));
          }
        else if (ts.isIdentifier(n) && this.knownNames.has(n.text)) this.reference(sf, n, owner());
        if (!test && ts.isThrowStatement(n) && n.expression) this.refusal(sf, n, n.expression, owner());
        else if (!test && ts.isCallExpression(n) && n.arguments.length > 0 && !ts.isThrowStatement(n.parent) && this.refusalCall(n, imports)) this.refusal(sf, n, n, owner());
        else if (!test && (ts.isCallExpression(n) || ts.isNewExpression(n))) this.errorAnswer(sf, n, owner());
        if (ts.isCallExpression(n)) { this.rendersTemplate(sf, n, owner()); if (!test) { this.bodySchema(sf, n, owner()); this.earlyExit(sf, n, owner(), imports); this.valueCheck(sf, n, owner(), imports); } this.graphqlSend(sf, n, owner(), test); }
        ts.forEachChild(n, visit);
      } finally {
        if (own && n !== sf) stack.pop();
      }
    };
    ts.forEachChild(sf, visit);
    void imports;
  }

  /**
   * A tRPC procedure, authenticatedProcedure.input(...).mutation(async ({ input, ctx }) => ...): its handler gets a
   * function of its own, and the procedure and the middleware it uses (.use) say what checks the call. A router,
   * router({ team: teamRouter }) or mergeRouters(a, b), is kept to be joined into paths at the end.
   */
  private trpcDeclare(sf: ts.SourceFile, n: ts.CallExpression, moduleId: string): void {
    const callee = stripExpr(n.expression);
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    const verb = Object.hasOwn(TrpcVerbs, name) ? TrpcVerbs[name] : undefined;
    if (verb && ts.isPropertyAccessExpression(callee) && n.arguments.length === 1) {
      const checks: string[] = [];
      let x = stripExpr(callee.expression);
      let base: string | null = null;
      for (let i = 0; i < 30; i++) {
        if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) {
          if (x.expression.name.text === 'use')
            for (const a of x.arguments) {
              const t = stripExpr(a), c = ts.isCallExpression(t) ? stripExpr(t.expression) : t;
              if (ts.isIdentifier(c)) checks.unshift(c.text);
            }
          x = stripExpr(x.expression.expression);
          continue;
        }
        base = ts.isIdentifier(x) ? x.text : ts.isPropertyAccessExpression(x) ? x.name.text : null;
        break;
      }
      if (!base || !/procedure$/i.test(base)) return;
      if (!/^(public|base)?procedure$/i.test(base)) checks.unshift(base);
      const file = this.rel(sf), fn = stripExpr(n.arguments[0]);
      let owner: string | null = null;
      if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) owner = this.bodyToId.get(fn) ?? this.add(sf, 'function', `${holderName(n)}.${name}`, fn, moduleId, fn, false);
      this.trpcProcs.set(n, { fn, owner, verb, checks, file, line: this.line(sf, n), test: this.facts.tests.has(file) });
      return;
    }
    const first = n.arguments[0] && stripExpr(n.arguments[0]);
    if (/^(router|createTRPCRouter|createRouter|mergeRouters)$/.test(name) && first && (name === 'mergeRouters' || ts.isObjectLiteralExpression(first)))
      this.trpcRouters.set(n, [...n.arguments]);
  }

  /** trpc.team.delete.useMutation(), api.post.all.useQuery(): a call to a tRPC procedure, through a client made by createTRPC...(). */
  private trpcSend(n: ts.CallExpression, owner: string, file: string, line: number, test: boolean): boolean {
    const callee = stripExpr(n.expression);
    if (!ts.isPropertyAccessExpression(callee) || !(Object.hasOwn(TrpcClientVerbs, callee.name.text))) return false;
    const names: string[] = [];
    let x = stripExpr(callee.expression);
    while (ts.isPropertyAccessExpression(x)) { names.unshift(x.name.text); x = stripExpr(x.expression); }
    if (names.length === 0 || !ts.isIdentifier(x) || !this.trpcClient(x)) return false;
    this.trpcSends.push({ owner, file, line, path: names.join('.'), verb: TrpcClientVerbs[callee.name.text], test });
    return true;
  }

  private trpcClient(id: ts.Identifier): boolean {
    for (const d of this.declarations(id)) {
      let yes = this.trpcClients.get(d);
      if (yes === undefined) {
        const init = ts.isVariableDeclaration(d) && d.initializer ? stripExpr(d.initializer) : null;
        const c = init && ts.isCallExpression(init) ? stripExpr(init.expression) : null;
        yes = !!c && /^createTRPC/.test(ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '');
        this.trpcClients.set(d, yes);
      }
      if (yes) return true;
    }
    return false;
  }

  /** Each procedure under its path from the top router (team.delete), at the address the API is served at. */
  private finishTrpc(): void {
    if (this.trpcProcs.size === 0 && this.trpcSends.length === 0) return;
    const found = [...this.trpcEndpoints.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const endpoint = found.length > 0 ? found[0][0] : '/api/trpc';
    type Value = { proc: TrpcProc } | { router: ts.Node } | { obj: ts.ObjectLiteralExpression } | null;
    const resolve = (e: ts.Expression, depth = 0): Value => {
      const x = stripExpr(e);
      if (depth > 6) return null;
      if (ts.isCallExpression(x)) {
        const p = this.trpcProcs.get(x);
        return p ? { proc: p } : this.trpcRouters.has(x) ? { router: x } : null;
      }
      if (ts.isObjectLiteralExpression(x)) return { obj: x };
      if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x))
        for (const d of this.declarations(ts.isPropertyAccessExpression(x) ? x.name : x))
          if (ts.isVariableDeclaration(d) && d.initializer) { const v = resolve(d.initializer, depth + 1); if (v) return v; }
      return null;
    };
    const children = new Set<ts.Node>();
    const walk = (parts: ts.Expression[], prefix: string, seen: Set<ts.Node>, out: { path: string; proc: TrpcProc }[]): void => {
      for (const part of parts) {
        const x = stripExpr(part);
        if (!ts.isObjectLiteralExpression(x)) {
          const v = resolve(x);
          if (v && 'router' in v && !seen.has(v.router)) { children.add(v.router); walk(this.trpcRouters.get(v.router)!, prefix, new Set([...seen, v.router]), out); }
          continue;
        }
        for (const p of x.properties) {
          let v: Value = null;
          if (ts.isPropertyAssignment(p)) v = resolve(p.initializer);
          else if (ts.isShorthandPropertyAssignment(p))
            for (const d of this.checker.getShorthandAssignmentValueSymbol(p)?.declarations ?? [])
              if (!v && ts.isVariableDeclaration(d) && d.initializer) v = resolve(d.initializer);
          const key = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) ? p.name.text : null) : null;
          if (!v || key === null) continue;
          const path = prefix ? `${prefix}.${key}` : key;
          if ('proc' in v) out.push({ path, proc: v.proc });
          else if ('router' in v) { children.add(v.router); if (!seen.has(v.router)) walk(this.trpcRouters.get(v.router)!, path, new Set([...seen, v.router]), out); }
          else walk([v.obj], path, seen, out);
        }
      }
    };
    for (const [r, parts] of this.trpcRouters) walk(parts, '', new Set([r]), []);
    for (const [r, parts] of this.trpcRouters) {
      if (children.has(r)) continue;
      const out: { path: string; proc: TrpcProc }[] = [];
      walk(parts, '', new Set([r]), out);
      for (const { path, proc } of out) {
        const handler = proc.owner ?? this.entityOf(proc.fn);
        if (!handler) continue;
        const edge = this.serve(handler, proc.verb, `${endpoint}/${path}`, proc.file, proc.line, 'trpc', found.length === 0, proc.test);
        if (edge && proc.checks.length > 0) edge.attrs.middleware = proc.checks;
      }
    }
    for (const s of this.trpcSends) this.recordCall(s.owner, s.file, s.line, 'trpc', s.verb, null, `${endpoint}/${s.path}`, s.test, false, null);
  }

  /** c.router({ ... }) is a ts-rest contract; tsr.router(contract, { ... }) and createNextRoute(contract, { ... }) answer one. */
  private tsRestDeclare(sf: ts.SourceFile, n: ts.CallExpression, moduleId: string): void {
    const callee = stripExpr(n.expression);
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    if (!/^(router|createNextRoute)$/.test(name) || n.arguments.length === 0) return;
    if (![...this.importsOf(sf).values()].some(i => i.spec.startsWith('@ts-rest/'))) return;
    const [a, b] = n.arguments.map(stripExpr);
    if (ts.isObjectLiteralExpression(a)) {
      const pre = b && ts.isObjectLiteralExpression(b) ? prop(b, 'pathPrefix') : undefined;
      this.tsContracts.set(n, { obj: a, prefix: (pre && this.evalString(pre)) ?? '' });
      return;
    }
    if (!b || !ts.isObjectLiteralExpression(b)) return;
    const file = this.rel(sf), holder = holderName(n);
    this.tsImpls.push({ contract: n.arguments[0], obj: b, file, test: this.facts.tests.has(file) });
    // Each handler written in place gets a function of its own, also inside a wrapper: authenticatedMiddleware(async (...) => ...).
    const each = (o: ts.ObjectLiteralExpression, keys: string[]): void => {
      for (const p of o.properties) {
        if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))) continue;
        const v = stripExpr(p.initializer);
        if (ts.isObjectLiteralExpression(v)) { each(v, [...keys, p.name.text]); continue; }
        const fn = handlerFunction(v);
        if (fn && !this.bodyToId.has(fn)) this.add(sf, 'function', `${holder}.${[...keys, p.name.text].join('.')}`, fn, moduleId, fn, false);
      }
    };
    each(b, []);
  }

  private finishTsRest(): void {
    type C = { endpoint: ts.ObjectLiteralExpression } | { obj: ts.ObjectLiteralExpression; prefix: string } | null;
    const resolve = (e: ts.Expression, depth = 0): C => {
      const x = stripExpr(e);
      if (depth > 6) return null;
      if (ts.isObjectLiteralExpression(x)) return prop(x, 'method') && prop(x, 'path') ? { endpoint: x } : { obj: x, prefix: '' };
      if (ts.isCallExpression(x)) return this.tsContracts.get(x) ?? null;
      if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x))
        for (const d of this.declarations(ts.isPropertyAccessExpression(x) ? x.name : x))
          if ((ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer) { const v = resolve(d.initializer, depth + 1); if (v) return v; }
      return null;
    };
    const walk = (contract: ts.ObjectLiteralExpression, prefix: string, impl: ts.ObjectLiteralExpression, file: string, test: boolean): void => {
      for (const p of impl.properties) {
        if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))) continue;
        const key = p.name.text;
        const at = contract.properties.find(q => ts.isPropertyAssignment(q) && (ts.isIdentifier(q.name) || ts.isStringLiteralLike(q.name)) && q.name.text === key) as ts.PropertyAssignment | undefined;
        const c = at ? resolve(at.initializer) : null;
        const v = stripExpr(p.initializer);
        if (c && 'obj' in c) { if (ts.isObjectLiteralExpression(v)) walk(c.obj, routes.join(prefix, c.prefix), v, file, test); continue; }
        if (!c) continue;
        const method = this.evalString(prop(c.endpoint, 'method')!), paths = this.evalStrings(stripExpr(prop(c.endpoint, 'path')!));
        const fn = handlerFunction(v);
        const handler = (fn && this.bodyToId.get(fn)) ?? this.entityOf(v);
        if (!method || !paths || !handler) continue;
        const wrapper = ts.isCallExpression(v) ? stripExpr(v.expression) : null;
        const sf = p.getSourceFile();
        for (const path of paths) {
          const edge = this.serve(handler, method.toUpperCase(), routes.join(prefix, path), file, this.line(sf, p), 'ts-rest', false, test);
          if (edge && wrapper && (ts.isIdentifier(wrapper) || ts.isPropertyAccessExpression(wrapper))) edge.attrs.middleware = [wrapper.getText(sf)];
        }
      }
    };
    for (const impl of this.tsImpls) {
      const c = resolve(impl.contract);
      if (c && 'obj' in c) walk(c.obj, c.prefix, impl.obj, impl.file, impl.test);
    }
  }

  /** return E.left(USER_IS_ADMIN) (fp-ts), error(401) and fail(400) (SvelteKit): a refusal without throw. */
  private refusalCall(n: ts.CallExpression, imports: Map<string, Import>): boolean {
    const callee = stripExpr(n.expression);
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    const spec = ts.isIdentifier(callee) ? imports.get(callee.text)?.spec
      : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? imports.get(callee.expression.text)?.spec : undefined;
    if (name === 'left' && spec?.startsWith('fp-ts')) return true;
    return (name === 'error' || name === 'fail') && spec === '@sveltejs/kit';
  }

  /**
   * A handler that stops before its work under a condition: if (!user) return res.redirect('/login'), redirect('/sign-in')
   * from Next.js, throw redirect(303, '/') in SvelteKit, or return res.render('signup') to show the form again. Only an
   * if with no else whose branch does at most one thing more (a flash message) counts.
   */
  /** validator.isEmail(req.body.email), mailChecker.isValid(email): a value checked with a validation library, in the code. */
  private valueCheck(sf: ts.SourceFile, n: ts.CallExpression, owner: string, imports: Map<string, Import>): void {
    if (owner.startsWith('js:module:')) return;
    const callee = stripExpr(n.expression);
    const root = ts.isPropertyAccessExpression(callee) ? stripExpr(callee.expression) : callee;
    if (!ts.isIdentifier(root)) return;
    const spec = imports.get(root.text)?.spec ?? '';
    // invariant(user, 'No user'), assert(ok): a condition that stops the work when it does not hold.
    const asserts = /^(tiny-invariant|invariant|ts-invariant|@epic-web\/invariant|(node:)?assert(\/strict)?)$/.test(spec);
    if (!asserts && !/^(validator(\/.*)?|mailchecker|email-validator|is-email|deep-email-validator|libphonenumber-js|class-validator|valid-url|is-url|is-uuid)$/.test(spec)) return;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : imports.get(root.text)?.imported ?? root.text;
    // class-validator's validate(object) checks a whole object against its decorators: said with the class, not here.
    if (asserts ? ts.isPropertyAccessExpression(callee) && !/^(ok|strict|equal|strictEqual|notEqual|notStrictEqual|deepEqual|match)$/.test(name) : !/^(is|validate|matches|equals|contains)/i.test(name) || /^validate(Sync|OrReject|OrRejectSync)?$/.test(name)) return;
    const edge = this.facts.edge(owner, 'guards', owner, this.rel(sf), this.line(sf, n));
    edge.attrs.text = maskCode(n.getText(sf)).replace(/\s+/g, ' ').slice(0, 80);
    // What its result does, as read: the line where the work can stop on it, or that nothing takes it.
    const result = asserts ? n : onResult(n);
    if (result === 'unused') edge.attrs.unused = true;
    else if (result) edge.attrs.stops = this.line(sf, result);
  }

  private earlyExit(sf: ts.SourceFile, n: ts.CallExpression, owner: string, imports: Map<string, Import>): void {
    if (owner.startsWith('js:module:')) return;
    const callee = stripExpr(n.expression);
    const literal = (a: ts.Expression | undefined): string | null => { const x = a ? stripExpr(a) : null; return x && ts.isStringLiteralLike(x) ? x.text : null; };
    const target = () => {
      for (const a of n.arguments) {
        const x = stripExpr(a);
        const to = literal(a) ?? (ts.isTemplateExpression(x) || ts.isBinaryExpression(x) ? this.evalString(x) : null);
        if (to && /^([/.?]|https?:)/.test(to)) return `a redirect to ${maskValue(to)}`;
      }
      return 'a redirect';
    };
    let what: string | null = null;
    let throws = false;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const on = callee.expression.text, name = callee.name.text;
      if (name === 'redirect' && /^(res|response|reply|ctx|c|context|h|NextResponse|Response)$/.test(on)) what = target();
      else if (name === 'render' && /^(res|response|reply|ctx)$/.test(on) && literal(n.arguments[0])) what = `the page ${maskValue(literal(n.arguments[0])!)}`;
    } else if (ts.isIdentifier(callee) && /^(redirect|permanentRedirect)$/.test(callee.text)
      && /^(next\/navigation|@sveltejs\/kit|@remix-run\/|react-router|@react-router\/|@tanstack\/react-router)/.test(imports.get(callee.text)?.spec ?? '')) {
      what = target();
      throws = true;
    }
    if (!what) return;
    let at: ts.Node = n;
    while (at.parent && (ts.isAwaitExpression(at.parent) || ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent))) at = at.parent;
    const stmt = at.parent;
    // res.redirect(...) without a return goes on with the code after it; redirect() of Next.js throws.
    if (!stmt || !(ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt) || ts.isExpressionStatement(stmt) && throws)) return;
    const branch = ts.isBlock(stmt.parent) && stmt.parent.statements.length <= 2 && stmt.parent.statements[stmt.parent.statements.length - 1] === stmt ? stmt.parent : stmt;
    const iff = branch.parent;
    if (!iff || !ts.isIfStatement(iff) || iff.elseStatement || iff.thenStatement !== branch) return;
    // A guard is written at the top of the function (or of a try around its body), not inside another if or a loop.
    const top = iff.parent;
    const body = top && ts.isBlock(top) && top.parent && ts.isTryStatement(top.parent) && top.parent.tryBlock === top ? top.parent.parent : top;
    if (!ts.isBlock(top) || !body || !ts.isBlock(body) || !body.parent || !ts.isFunctionLike(body.parent)) return;
    const edge = this.facts.edge(owner, 'exits', owner, this.rel(sf), this.line(sf, n));
    edge.attrs.what = what;
    const text = maskCode(n.getText(sf)).replace(/\s+/g, ' ');
    edge.attrs.text = text.length > 60 ? text.slice(0, 57) + '...' : text;
    edge.attrs.when = maskCode(iff.expression.getText(sf)).replace(/\s+/g, ' ').slice(0, 80);
  }

  /**
   * Where a function refuses: the error, what says why (a code such as USER_IS_ADMIN or ErrorCode.NOT_FOUND, or a
   * message), and the condition it is under. A caught error thrown on says nothing and is left out.
   */
  private refusal(sf: ts.SourceFile, at: ts.Node, expr: ts.Expression, owner: string): void {
    if (owner.startsWith('js:module:')) return;
    const e = stripExpr(expr);
    let kind: string | null = null;
    let args: readonly ts.Expression[] = [];
    if ((ts.isNewExpression(e) || ts.isCallExpression(e)) && at !== e) {
      const c = stripExpr(e.expression);
      kind = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : null;
      args = e.arguments ?? [];
    } else if (ts.isCallExpression(e)) {
      const c = stripExpr(e.expression);
      if (ts.isIdentifier(c) && c.text !== 'left') kind = c.text;
      args = e.arguments;
    } else if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) args = [e];
    else return;
    const Code = /^[A-Z][A-Z0-9_]{2,}$/;
    let code: string | null = null, message: string | null = null;
    const look = (a: ts.Expression, top: boolean): void => {
      const x = stripExpr(a);
      if (ts.isStringLiteralLike(x)) { if (Code.test(x.text)) code ??= x.text; else if (x.text.trim().length > 0) message ??= x.text; }
      else if (ts.isNumericLiteral(x)) code ??= x.text;
      else if (ts.isIdentifier(x) && Code.test(x.text)) code ??= x.text;
      else if (ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression) && /^[A-Z]/.test(x.expression.text) && /^[A-Z]/.test(x.name.text)) code ??= `${x.expression.text}.${x.name.text}`;
      else if (ts.isObjectLiteralExpression(x) && top)
        for (const p of x.properties) if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && /^(code|message|status|statusCode)$/.test(p.name.text)) look(p.initializer, false);
    };
    for (const a of args.slice(0, 3)) look(a, true);
    // A bare error with nothing that says why (throw new Error(), error(res.status)) is left out.
    if (!code && !(kind && /^[A-Z]|^(error|fail)$/.test(kind)) || !code && !message && (kind === 'Error' || kind === 'error' || kind === 'fail')) return;
    this.refuses(sf, at, owner, code ?? kind!, kind, message);
  }

  /**
   * An answer with an error status: Response.json(body, { status: 403 }), new Response(body, { status }), res.status(404).json(body),
   * res.sendStatus(401), c.json(body, 400) and ctx.throw(400, 'why'). One in a catch is a failure, not a refusal, and is left out.
   */
  private errorAnswer(sf: ts.SourceFile, n: ts.CallExpression | ts.NewExpression, owner: string): void {
    if (owner.startsWith('js:module:')) return;
    const inCatch = () => { for (let up: ts.Node = n; up.parent && !ts.isFunctionLike(up); up = up.parent) if (ts.isCatchClause(up)) return true; return false; };
    const { status, body } = answerParts(n);
    const code = status ? errorStatus(status) : null;
    if (code) {
      // A helper that only returns the answer (badRequest() => Response.json(..., { status: 400 })) refuses where it is called.
      if (onlyReturned(n) || inCatch()) return;
      const why = body ? reasonOf(body) : {};
      this.refuses(sf, n, owner, why.code ?? code, 'status', why.message ?? null);
      return;
    }
    // A call to such a helper: the refusal is here, with what this call says ({ message: 'You cannot delete yourself.' }).
    if (!ts.isCallExpression(n)) return;
    const callee = stripExpr(n.expression);
    const named = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : null;
    const returned = named ? this.declarations(named).map(helperReturn).find(r => r) : undefined;
    if (!returned) return;
    const inner = answerParts(returned);
    const helperCode = inner.status ? errorStatus(inner.status) : null;
    if (!helperCode || inCatch()) return;
    const said = n.arguments[0] ? reasonOf(n.arguments[0]) : {};
    const usual = inner.body ? reasonOf(inner.body) : {};
    this.refuses(sf, n, owner, said.code ?? usual.code ?? helperCode, 'status', said.message ?? usual.message ?? null);
  }

  private refuses(sf: ts.SourceFile, at: ts.Node, owner: string, name: string, kind: string | null, message: string | null): void {
    const id = `js:error:${name}`;
    this.facts.entity(id, 'error', name);
    const edge = this.facts.edge(owner, 'refuses', id, this.rel(sf), this.line(sf, at));
    if (kind) edge.attrs.error = kind;
    if (message) edge.attrs.message = maskValue(message).replace(/\s+/g, ' ').slice(0, 100);
    const when = condition(at);
    if (when) edge.attrs.when = maskCode(when).replace(/\s+/g, ' ').slice(0, 80);
  }

  private call(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean, project: Project): void {
    const file = this.rel(sf);
    const hints = this.hints(sf, project);
    const line = this.line(sf, n);
    const callee = stripExpr(n.expression);
    // super(conn): the base class's constructor runs first.
    if (n.expression.kind === ts.SyntaxKind.SuperKeyword) { this.superCall(n, owner, file, line); return; }

    // require('x') and import('x') with a name worked out when the program runs.
    if ((ts.isIdentifier(callee) && callee.text === 'require' || n.expression.kind === ts.SyntaxKind.ImportKeyword) && n.arguments.length > 0 && !ts.isStringLiteralLike(n.arguments[0]))
      this.facts.gap('module loaded by a name worked out when the program runs', owner, file, line);

    // request(app).post('/cart') with supertest: a request a test sends to the app it is handed, in its own process.
    if (ts.isPropertyAccessExpression(callee) && HttpVerbs.includes(callee.name.text) && n.arguments.length > 0) {
      const base = stripExpr(callee.expression);
      const head = ts.isCallExpression(base) ? stripExpr(base.expression) : base;
      const root = ts.isPropertyAccessExpression(head) ? stripExpr(head.expression) : head;
      if (ts.isIdentifier(root) && this.importsOf(sf).get(root.text)?.spec === 'supertest') {
        const path = this.evalString(n.arguments[0]);
        if (path !== null) { this.recordCall(owner, file, line, 'supertest', callee.name.text, null, path, true, false, null); return; }
      }
    }
    if (this.httpCall(sf, n, owner, test, hints)) return;
    if (this.describedRequest(sf, n, owner, test)) return;
    const passport = this.passportNames(n);
    if (passport && passport.length > 0 && !owner.startsWith('js:module:')) { this.passportCalls.push({ owner, names: passport, file, line }); return; }
    if (this.eventCall(sf, n, owner, file, line, test)) return;
    if (this.jobCall(n, owner, file, line, test)) return;
    if (this.trpcSend(n, owner, file, line, test)) return;
    if (ts.isPropertyAccessExpression(callee) && this.prismaCall(callee, owner, file, line)) return;
    if (this.libs.call(sf, n, owner)) return;
    // app[t.method](t.path, t.h), handlers[kind](payload): the member is chosen by a value.
    if (ts.isElementAccessExpression(callee)) { this.computedCall(sf, n, callee, owner, file, line, test); return; }
    if (ts.isPropertyAccessExpression(callee)) {
      const name = callee.name.text;
      if (this.routers.size > 0 && (Verbs.includes(name) || ['use', 'route', 'register', 'on', 'del', 'openapi', 'param'].includes(name) || MountLike.test(name)) && this.express(sf, n, callee, name, owner, test)) return;
      if (name === 'forRoutes') this.nestApply(n, project);
      if (name === 'setGlobalPrefix') {
        const v = n.arguments[0] ? this.withDefaults(() => this.evalString(n.arguments[0])) : null;
        this.nestPrefix.set(project, { ...this.nestPrefix.get(project), prefix: v, partial: v === null, versioning: this.nestPrefix.get(project)?.versioning ?? false });
      }
      if (name === 'enableVersioning') {
        const uri = !n.arguments[0] || /URI/.test(n.arguments[0].getText(sf));
        const cur = this.nestPrefix.get(project) ?? { prefix: null, partial: false, versioning: false };
        // enableVersioning({ type: VersioningType.URI, prefix: 'v', defaultVersion: '1' })
        const o = n.arguments[0] && ts.isObjectLiteralExpression(stripExpr(n.arguments[0])) ? stripExpr(n.arguments[0]) as ts.ObjectLiteralExpression : null;
        const pre = o ? prop(o, 'prefix') : undefined;
        const said = !pre ? 'v' : pre.kind === ts.SyntaxKind.FalseKeyword ? '' : this.withDefaults(() => this.evalString(pre)) ?? '{}v';
        // `${CONTEXT_PATH}v`: a part only known when it runs comes in front, as a prefix the reader cannot see.
        const versionPrefix = said.replace(/\{\}\/?/g, '');
        const dv = o ? prop(o, 'defaultVersion') : undefined;
        this.nestPrefix.set(project, { ...cur, versioning: uri, versionPrefix, versionPartial: versionPrefix !== said, defaultVersion: dv ? this.nestVersion(dv) : null });
        if (!uri) this.facts.gap('API versioning by header or media type: the version is not part of these routes', owner, file, line);
      }
      if (name === 'register' && ts.isIdentifier(stripExpr(callee.expression)) && (stripExpr(callee.expression) as ts.Identifier).text === 'RouterModule')
        this.facts.gap('NestJS RouterModule: the path prefixes it gives to modules are not applied to their routes', owner, file, line);
      // ConfigService of @nestjs/config, or a config service of the repository's own (TwentyConfigService) asked for an environment variable.
      if ((name === 'get' || name === 'getOrThrow') && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])
          && (hints.nestConfig && this.typedAs(callee.expression, 'ConfigService') || /^[A-Z][A-Z0-9_]{2,}$/.test(n.arguments[0].text) && this.typedAs(callee.expression, '\\w+ConfigService')))
        this.readsConfig(owner, n.arguments[0].text, file, line);
      // config.get('mail:transport'): the config package, nconf, or the repository's own config module.
      const holder = stripExpr(callee.expression);
      if ((name === 'get' || name === 'has') && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && ts.isIdentifier(holder) && /^(config|nconf|conf|appConfig|configuration)$/i.test(holder.text)
          && /^(config|nconf)$|(^|\/)config(\/index)?(\.[cm]?[jt]s)?$/.test(this.importsOf(sf).get(holder.text)?.spec ?? '') && /^[A-Za-z][\w.:-]*$/.test(n.arguments[0].text))
        this.readsConfig(owner, n.arguments[0].text, file, line);
    }
    // registerAs('auth', () => ({ secret: process.env.AUTH_JWT_SECRET })): auth.secret is that variable.
    if (ts.isIdentifier(callee) && callee.text === 'registerAs' && this.importsOf(sf).get('registerAs')?.spec === '@nestjs/config' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && n.arguments[1]) {
      const fn = stripExpr(n.arguments[1]);
      const objs: ts.ObjectLiteralExpression[] = [];
      if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body) && ts.isObjectLiteralExpression(stripExpr(fn.body))) objs.push(stripExpr(fn.body) as ts.ObjectLiteralExpression);
      else if (isFunction(fn)) { const look = (x: ts.Node): void => { if (ts.isReturnStatement(x) && x.expression && ts.isObjectLiteralExpression(stripExpr(x.expression))) objs.push(stripExpr(x.expression) as ts.ObjectLiteralExpression); else if (!isFunction(x)) ts.forEachChild(x, look); }; ts.forEachChild(fn, look); }
      for (const o of objs)
        for (const p of o.properties) {
          if (!ts.isPropertyAssignment(p) || !p.name || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) continue;
          const vars: string[] = [];
          const find = (x: ts.Node): void => { const k = envName(x); if (k) vars.push(k); ts.forEachChild(x, find); };
          find(p.initializer);
          if (vars.length > 0) this.configVars.set(`${n.arguments[0].text}.${p.name.text}`, [...new Set(vars)]);
        }
    }

    // deleteInventoryItemWorkflow.runAsStep({ input }): running a value a wrapper made runs the function it wraps.
    if (ts.isPropertyAccessExpression(callee) && /^(run|runAsStep|execute|invoke)$/.test(callee.name.text) && ts.isIdentifier(stripExpr(callee.expression))) {
      const made = this.entityOf(stripExpr(callee.expression) as ts.Identifier);
      if (made && made !== owner && this.facts.entities.get(made)?.attrs.wrapped_by) { this.facts.edge(owner, 'calls', made, file, line); return; }
    }
    const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
    if (!nameNode) return;
    // env('STRIPE_WEBHOOK_SECRET'), getEnv('X'): a helper that reads a setting by its name.
    const first = n.arguments[0] && stripExpr(n.arguments[0]);
    if (EnvHelper.test(nameNode.text) && first && ts.isStringLiteralLike(first) && /^[A-Z][A-Z0-9_]*$/.test(first.text)) this.readsConfig(owner, first.text, file, line);
    const ext = this.external(sf, callee) ?? this.serviceCall(callee) ?? this.sessionCall(callee);
    if (ext) { this.facts.edge(owner, 'calls', ext, file, line); return; }
    const known = this.known(sf, nameNode);
    if (!known && !this.handedOut.has(nameNode.text)) return;
    this.throughHelper(sf, n, nameNode, owner, test);
    if (!known) return;
    // usersRepository.remove(id) on an interface or abstract class: the classes that implement it do the work.
    const how = { ...(conditional(n) ? { cond: true } : {}), ...(background(n) ? { background: background(n) } : {}) };
    // Several classes implement it and nothing here says which the object is: each is possible, none is said to run.
    const impls = this.implementationsOf(nameNode).filter(impl => impl !== owner);
    const made: { id: string; impl: string }[] = [];
    for (const impl of impls) {
      const e = this.facts.edge(owner, 'calls', impl, file, line, 'inferred');
      this.markCase(n, Object.assign(e.attrs, { via: 'implementation', rule: 'call.implementation-of-interface', ...(impls.length > 1 ? { possible: true } : {}), ...(inCatch(n) ? { on_failure: true } : {}), ...how }));
      made.push({ id: e.id, impl });
    }
    // this.gateway.charge(…), gateway injected for a token: narrowed to the class registered for the token, once every file is read.
    if (made.length > 0 && ts.isPropertyAccessExpression(callee)) { const key = this.injectionToken(callee.expression); if (key) this.injectedCalls.push({ key, edges: made, test }); }
    let target = this.entityOf(nameNode);
    if (!target && ts.isPropertyAccessExpression(callee) && this.declarations(nameNode).length === 0) {
      const m = this.libs.methodOfRow(callee.expression, nameNode.text);
      target = (m && this.declToId.get(m)) ?? null;
    }
    if (!target && impls.length === 0 && ts.isPropertyAccessExpression(callee)) this.unbound(sf, n, callee, owner, file, line, how);
    if (!target || target === owner) return;
    const kind = this.facts.entities.get(target)?.kind;
    const edge = this.facts.edge(owner, kind === 'class' ? 'creates' : 'calls', target, file, line);
    // A call made in a catch: what it changes undoes a failed step.
    if (inCatch(n)) edge.attrs.on_failure = true;
    // Under a condition (an if, ?.), or let go (setTimeout, void): what it leads to may not happen, or not as part of this.
    Object.assign(edge.attrs, how);
    this.markCase(n, edge.attrs);
    if (kind === 'method' && ts.isPropertyAccessExpression(callee)) {
      // this.deleteMany(), super.deleteMany(): the same object goes on with its work.
      if (callee.expression.kind === ts.SyntaxKind.ThisKeyword || callee.expression.kind === ts.SyntaxKind.SuperKeyword) edge.attrs.self = true;
      this.overridesReached(callee, nameNode, owner, file, line, inCatch(n));
    }
    // authorize(user, "delete", document): the action a permission check is asked about.
    // can(apiKey, getWorkspaceAuthorizationActionForMethod("DELETE"), workspace): the action asked can come from a helper given a word.
    const worded = (a: ts.Expression): boolean => { const x = stripExpr(a); return ts.isStringLiteralLike(x) || ts.isCallExpression(x) && x.arguments.some(y => ts.isStringLiteralLike(stripExpr(y))); };
    if (PermissionCall.test(nameNode.text) && n.arguments.some(worded)) {
      // Each argument kept short: a long object is {…}, so the action asked stays in view.
      const arg = (a: ts.Expression) => { const t = maskCode(a.getText(sf)).replace(/\s+/g, ' '); return t.length <= 60 ? t : ts.isObjectLiteralExpression(stripExpr(a)) ? '{…}' : `${t.slice(0, 57)}…`; };
      edge.attrs.text = `${maskCode(callee.getText(sf)).replace(/\s+/g, ' ')}(${n.arguments.map(arg).join(', ')})`.slice(0, 160);
    }
  }

  /**
   * checkAccess({ permission: Permission.AlbumShare }) and, further on, `switch (permission) { case Permission.AlbumShare: … }`:
   * the constants a call is given, by name, and the case of a parameter a call is made in, so that `brief` follows a
   * switch only into the case it is given. Values are the literal types the checker sees, so an alias names the same one.
   */
  private markCase(n: ts.CallExpression, a: Record<string, unknown>): void {
    const given = this.givenConstants(n);
    if (given) a.given = given;
    const inCase = this.caseOf(n);
    if (inCase) a.case = inCase;
    // if ('password' in data) await this.checkPasswordPolicy(…): the call runs only then.
    const when = condition(n);
    if (when) a.when = maskCode(when).replace(/\s+/g, ' ').slice(0, 80);
  }

  /** A value the checker knows exactly: a string, number or boolean literal, an enum member, a const of one. */
  private literalOf(e: ts.Expression): string | null {
    try {
      const t = this.checker.getTypeAtLocation(stripExpr(e));
      if (t.isStringLiteral()) return JSON.stringify(t.value);
      if (t.isNumberLiteral()) return String(t.value);
      if (t.flags & ts.TypeFlags.BooleanLiteral) return (t as unknown as { intrinsicName: string }).intrinsicName;
    } catch { /* no type */ }
    return null;
  }

  /** A name bound to a parameter of its function: the parameter, or a part of one taken apart (`const { permission } = request`). */
  private fromParameter(id: ts.Identifier, depth = 0): boolean {
    const sym = ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? this.checker.getShorthandAssignmentValueSymbol(id.parent) : this.checker.getSymbolAtLocation(id);
    const d = sym?.valueDeclaration ?? sym?.declarations?.[0];
    if (!d || depth > 3) return false;
    if (ts.isParameter(d)) return true;
    if (!ts.isBindingElement(d)) return false;
    let p: ts.Node = d;
    while (ts.isBindingElement(p) || ts.isObjectBindingPattern(p) || ts.isArrayBindingPattern(p)) p = p.parent;
    if (ts.isParameter(p)) return true;
    const init = ts.isVariableDeclaration(p) && p.initializer ? stripExpr(p.initializer) : null;
    return !!init && ts.isIdentifier(init) && this.fromParameter(init, depth + 1);
  }

  /** The values a call gives by name: the properties of an object it is given, and arguments by the parameter's name.
   *  A value passed on unchanged (`{ permission }` from a parameter) is not said again; one not known is null. */
  private givenConstants(n: ts.CallExpression): Record<string, string | null> | null {
    const out: Record<string, string | null> = {};
    let params: readonly ts.Symbol[] = [];
    try { params = this.checker.getResolvedSignature(n)?.parameters ?? []; } catch { /* none */ }
    n.arguments.forEach((arg, i) => {
      const x = stripExpr(arg);
      if (ts.isObjectLiteralExpression(x)) {
        for (const p of x.properties) {
          if (ts.isShorthandPropertyAssignment(p)) { if (!this.fromParameter(p.name)) out[p.name.text] = this.literalOf(p.name); continue; }
          if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) continue;
          const v = stripExpr(p.initializer);
          if (ts.isIdentifier(v) && v.text === p.name.text && this.fromParameter(v)) continue;
          out[p.name.text] = this.literalOf(v);
        }
        return;
      }
      const name = params[i]?.getName();
      if (!name || name.startsWith('__') || ts.isIdentifier(x) && x.text === name && this.fromParameter(x)) return;
      out[name] = this.literalOf(x);
    });
    return Object.keys(out).length > 0 ? out : null;
  }

  /** The case of `switch (x)` a call is made in, x a parameter of the function the switch is in: the values it is
   *  for (with the cases that fall into it), or for default, the values it is not for. Null if a value is not known. */
  private caseOf(n: ts.Node): { on: string; is?: string[]; not?: string[] } | null {
    for (let x: ts.Node = n; x.parent && !ts.isFunctionLike(x) && !ts.isSourceFile(x); x = x.parent) {
      const clause = x.parent;
      if (!(ts.isCaseClause(clause) || ts.isDefaultClause(clause)) || !clause.statements.includes(x as ts.Statement)) continue;
      const sw = clause.parent.parent;
      const on = stripExpr(sw.expression);
      if (!ts.isIdentifier(on) || !this.fromParameter(on)) return null;
      const clauses = clause.parent.clauses;
      const k = clauses.indexOf(clause);
      if (ts.isDefaultClause(clause)) {
        const all = clauses.filter(ts.isCaseClause).map(c => this.literalOf(c.expression));
        return all.every(v => v !== null) ? { on: on.text, not: all as string[] } : null;
      }
      // case A: case B: { … }: the call runs for A and for B.
      const is: (string | null)[] = [this.literalOf(clause.expression)];
      for (let j = k - 1; j >= 0 && clauses[j].statements.length === 0; j--) {
        const before = clauses[j];
        if (ts.isDefaultClause(before)) return null;
        is.push(this.literalOf(before.expression));
      }
      return is.every(v => v !== null) ? { on: on.text, is: is as string[] } : null;
    }
    return null;
  }

  /**
   * usersService.deleteOne(pk), where deleteOne is inherited from ItemsService and calls this.deleteMany(): for a
   * UsersService, UsersService.deleteMany runs. Each method of the receiver's class that overrides one the inherited
   * method reaches through this.x() (a few calls down) is called from here too, marked with the method it replaces.
   */
  private overridesReached(callee: ts.PropertyAccessExpression, nameNode: ts.MemberName, owner: string, file: string, line: number, failing: boolean): void {
    let cls: ts.ClassLikeDeclaration | undefined;
    try {
      const t = this.checker.getTypeAtLocation(callee.expression);
      cls = (t.getSymbol()?.declarations ?? []).find((d): d is ts.ClassLikeDeclaration => ts.isClassLike(d) && this.sourceOf.has(d.getSourceFile().fileName));
    } catch { return; }
    const decl = this.declarations(nameNode).find(d => ts.isMethodDeclaration(d) && d.body);
    if (!cls || !decl || !ts.isClassLike(decl.parent) || decl.parent === cls) return;
    // The receiver's class, then each base class down to (not including) the one that holds the method.
    const chain: ts.ClassLikeDeclaration[] = [];
    for (let c: ts.ClassLikeDeclaration | null = cls; c && c !== decl.parent && chain.length < 8; c = this.baseClassOf(c)) chain.push(c);
    if (chain.length === 0 || chain.length >= 8) return;
    const memberOf = (c: ts.ClassLikeDeclaration, name: string) => c.members.find((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && !!m.body && !!m.name && ts.isIdentifier(m.name) && m.name.text === name);
    const seen = new Set<ts.Node>();
    const walk = (fn: ts.MethodDeclaration, depth: number): void => {
      if (seen.has(fn) || depth > 3) return;
      seen.add(fn);
      const visit = (x: ts.Node): void => {
        if (x !== fn.body && ts.isFunctionLike(x) && !ts.isArrowFunction(x)) return;
        if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
          const name = x.expression.name.text;
          const base = this.declarations(x.expression.name).find(d => ts.isMethodDeclaration(d) && d.body) as ts.MethodDeclaration | undefined;
          const over = chain.map(c => memberOf(c, name)).find(m => m !== undefined);
          const overId = over && this.declToId.get(over), baseId = base && this.declToId.get(base);
          if (over && overId && overId !== owner && base && over !== base) {
            const e = this.facts.edge(owner, 'calls', overId, file, line);
            Object.assign(e.attrs, { via: 'override', ...(baseId ? { of: baseId } : {}), ...(failing ? { on_failure: true } : {}) });
          } else if (base) walk(base, depth + 1);
        }
        ts.forEachChild(x, visit);
      };
      if (fn.body) visit(fn.body);
    };
    if (ts.isMethodDeclaration(decl)) walk(decl, 0);
  }

  /** The methods that answer a call to a method with no body (of an interface or abstract class): the same method of each class implementing it, at most 4. */
  private implementationsOf(nameNode: ts.MemberName): string[] {
    const decls = this.declarations(nameNode);
    let decl = decls.find(d => ts.isMethodSignature(d) || ts.isPropertySignature(d) || (ts.isMethodDeclaration(d) && !d.body));
    this.buildImplementors();
    // handler.onUserDelete(user), with handler's type lost in a library that is not installed: the one interface
    // in the repository with a member of that name, when no other class has a method of that name.
    if (!decl && decls.length === 0 && ts.isPropertyAccessExpression(nameNode.parent) && !this.globalObject(nameNode.parent.expression)) decl = this.onlyInterfaceMember(nameNode.text);
    if (!decl || !(ts.isInterfaceDeclaration(decl.parent) || ts.isClassLike(decl.parent))) return [];
    const name = nameNode.text;
    const out: string[] = [];
    const seen = new Set<ts.Node>();
    const visit = (owner: ts.Node, depth: number): void => {
      for (const cls of this.implementors!.get(owner) ?? []) {
        if (seen.has(cls)) continue;
        seen.add(cls);
        const m = cls.members.find(m => ts.isMethodDeclaration(m) && m.body && m.name.getText() === name);
        const id = m && this.declToId.get(m);
        if (id) out.push(id);
        else if (depth < 3) visit(cls, depth + 1);   // an abstract class between them: its subclasses
      }
    };
    visit(decl.parent, 0);
    return out.length <= 4 ? out : [];
  }

  private onlyInterfaceMember(name: string): ts.Declaration | undefined {
    if (this.byMemberName.has(name)) return this.byMemberName.get(name) ?? undefined;
    const found: ts.Declaration[] = [];
    for (const d of this.implementors!.keys())
      if (ts.isInterfaceDeclaration(d)) for (const m of d.members) if ((ts.isMethodSignature(m) || ts.isPropertySignature(m)) && m.name.getText() === name) found.push(m);
    let only = found.length === 1 ? found[0] : undefined;
    if (only) {
      if (!this.methodOwners) {
        this.methodOwners = new Map();
        for (const d of this.declToId.keys()) if (ts.isMethodDeclaration(d)) { const k = d.name.getText(); (this.methodOwners.get(k) ?? this.methodOwners.set(k, []).get(k)!).push(d.parent); }
      }
      const impl = new Set<ts.Node>(this.implementors!.get(only.parent) ?? []);
      if ((this.methodOwners.get(name) ?? []).some(p => !impl.has(p))) only = undefined;
    }
    this.byMemberName.set(name, only ?? null);
    return only;
  }

  private buildImplementors(): void {
    if (this.implementors === null) {
      this.implementors = new Map();
      for (const cls of this.heirs)
        for (const h of cls.heritageClauses ?? [])
          for (const t of h.types) {
            const x = stripExpr(t.expression);
            for (const d of this.declarations(ts.isPropertyAccessExpression(x) ? x.name : x))
              if (ts.isInterfaceDeclaration(d) || ts.isClassLike(d)) (this.implementors.get(d) ?? this.implementors.set(d, []).get(d)!).push(cls);
          }
    }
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
    if (isService(pkg)) ent.attrs.service = true;
    return id;
  }

  /** req.logIn(user), req.logout(), req.session.destroy(): Passport and express-session sign the user in or out on the request. */
  private sessionCall(callee: ts.Expression): string | null {
    const chain: string[] = [];
    let e: ts.Expression = callee;
    while (ts.isPropertyAccessExpression(e)) { chain.unshift(e.name.text); e = stripExpr(e.expression); }
    if (!ts.isIdentifier(e) || !/^(req|request)$/.test(e.text)) return null;
    const how = chain.length === 1 && /^(logIn|login|logOut|logout)$/.test(chain[0]) ? 'passport'
      : chain.length === 2 && chain[0] === 'session' && /^(destroy|regenerate)$/.test(chain[1]) ? 'express-session' : null;
    if (!how) return null;
    const ent = this.facts.entity(`js:external:${how}#req.${chain.join('.')}`, 'external', `req.${chain.join('.')}`);
    ent.attrs.package = how;
    return ent.id;
  }

  /** stripe.subscriptions.list(), s3.send(...): a call through a client of an outside service the code made from its package. */
  private serviceCall(callee: ts.Expression): string | null {
    const chain: string[] = [];
    let e: ts.Expression = callee;
    while (ts.isPropertyAccessExpression(e)) { chain.unshift(e.name.text); e = stripExpr(e.expression); }
    // this.stripe.customers.create(): a field holding the client.
    let holder: ts.Node | null = ts.isIdentifier(e) ? e : null;
    if (e.kind === ts.SyntaxKind.ThisKeyword && chain.length >= 2) { holder = (callee as ts.PropertyAccessExpression); for (let i = 0; i < chain.length - 1; i++) holder = (holder as ts.PropertyAccessExpression).expression; holder = (holder as ts.PropertyAccessExpression).name; chain.shift(); }
    if (!holder || chain.length === 0) return null;
    const pkg = this.serviceOf(holder);
    if (!pkg) return null;
    const name = [(holder as ts.Identifier).text, ...chain.slice(0, 3)].join('.');
    // Named by the field or variable that holds the client: mailer.sendMail and transporter.sendMail are told apart.
    const ent = this.facts.entity(`js:external:${pkg}#${name}`, 'external', name);
    ent.attrs.package = pkg;
    ent.attrs.service = true;
    return ent.id;
  }

  /** The service package a variable, field or parameter holds a client of: new Stripe(key), createClient(...), a parameter typed S3Client. */
  private serviceOf(n: ts.Node): string | null {
    for (const d of this.declarations(n)) {
      if (this.serviceClients.has(d)) { const k = this.serviceClients.get(d)!; if (k) return k; continue; }
      this.serviceClients.set(d, null);
      let root: ts.Identifier | null = null;
      // this.transporter = nodemailer.createTransport(...) in the constructor counts as the field's initializer.
      // In JavaScript the field is declared by its assignment: this.mailer = getMailer().
      const assigned = ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(d.left) ? stripExpr(d.right) : null;
      let init = (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) && d.initializer ? stripExpr(d.initializer)
        : ts.isPropertyDeclaration(d) ? this.setInConstructor(d) : assigned;
      // this.mailer = getMailer(), a function of the project that returns the client: what it returns.
      if (init && ts.isCallExpression(init) && ts.isIdentifier(stripExpr(init.expression)) && !this.fromPackage(d.getSourceFile(), (stripExpr(init.expression) as ts.Identifier).text)) {
        const fn = this.declarations(stripExpr(init.expression)).map(x => ts.isFunctionDeclaration(x) ? x : ts.isVariableDeclaration(x) && x.initializer && isFunction(stripExpr(x.initializer)) ? stripExpr(x.initializer) as ts.FunctionLikeDeclaration : null).find(x => x);
        const body = fn && (fn as ts.FunctionLikeDeclaration).body;
        let back: ts.Expression | null = body && !ts.isBlock(body) ? stripExpr(body as ts.Expression) : null;
        if (body && ts.isBlock(body)) {
          const look = (x: ts.Node): void => { if (back) return; if (ts.isReturnStatement(x) && x.expression) back = stripExpr(x.expression); else if (!isFunction(x)) ts.forEachChild(x, look); };
          ts.forEachChild(body, look);
        }
        if (back) init = back;
      }
      if (init && (ts.isNewExpression(init) || ts.isCallExpression(init))) {
        let x = stripExpr(init.expression);
        while (ts.isPropertyAccessExpression(x)) x = stripExpr(x.expression);
        if (ts.isIdentifier(x)) root = x;
      }
      // A type written as stripe.Stripe or nodemailer.Transporter names its package by its first part.
      // So does a variable declared first and made later (let redis: Redis | undefined; redis = new Redis(...)).
      const typed = !root && (ts.isParameter(d) || ts.isPropertyDeclaration(d) || ts.isVariableDeclaration(d)) && d.type ? d.type : null;
      const refs = typed && ts.isUnionTypeNode(typed) ? typed.types.filter(t => !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword) && t.kind !== ts.SyntaxKind.UndefinedKeyword) : typed ? [typed] : [];
      if (refs.length === 1 && ts.isTypeReferenceNode(refs[0])) {
        let t: ts.EntityName = refs[0].typeName;
        while (ts.isQualifiedName(t)) t = t.left;
        root = t;
      }
      const i = root ? this.fromPackage(d.getSourceFile(), root.text) : null;
      const pkg = i ? packageName(i.spec) : null;
      if (pkg && isService(pkg)) { this.serviceClients.set(d, pkg); return pkg; }
    }
    return null;
  }

  /** What the constructor of a field's class assigns to it: this.x = <expression>. */
  private setInConstructor(d: ts.PropertyDeclaration): ts.Expression | null {
    const ctor = ts.isClassLike(d.parent) ? d.parent.members.find(ts.isConstructorDeclaration) : undefined;
    const name = d.name.getText();
    let found: ts.Expression | null = null;
    const look = (n: ts.Node): void => {
      if (found) return;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left)
          && n.left.expression.kind === ts.SyntaxKind.ThisKeyword && n.left.name.text === name) found = stripExpr(n.right);
      else if (!isFunction(n)) ts.forEachChild(n, look);
    };
    if (ctor?.body) ts.forEachChild(ctor.body, look);
    return found;
  }

  /**
   * What a test puts a stand-in in place of, so that its code does not run in that test: a file (jest.mock, vi.mock), a
   * class a container hands out ({ provide: X, useValue }, overrideProvider(X)), a method (jest.spyOn(x, 'm') given
   * another implementation), or a class whose place in a constructor is taken by a value that is not one.
   */
  private mocked(sf: ts.SourceFile, n: ts.CallExpression | ts.NewExpression | ts.ObjectLiteralExpression, owner: string): void {
    const file = this.rel(sf), line = this.line(sf, n);
    const put = (target: string | null, how: string) => { if (target && target !== owner) this.facts.edge(owner, 'mocks', target, file, line).attrs.via = how; };
    const classId = (x: ts.Expression): string | null => { const e = stripExpr(x); const id = ts.isIdentifier(e) && this.known(sf, e) ? this.entityOf(e) : null; return id && this.facts.entities.get(id)?.kind === 'class' ? id : null; };
    if (ts.isObjectLiteralExpression(n)) {
      const token = prop(n, 'provide');
      if (token && (prop(n, 'useValue') || prop(n, 'useFactory'))) put(classId(token), prop(n, 'useValue') ? 'useValue' : 'useFactory');
      return;
    }
    if (ts.isNewExpression(n)) {
      // new OrderService(fakeRepo as any, { find: jest.fn() }): the class each such parameter is typed with is stood in for.
      const callee = stripExpr(n.expression);
      const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
      const cls = nameNode ? this.declarations(nameNode).find(ts.isClassDeclaration) : undefined;
      const ctor = cls?.members.find(ts.isConstructorDeclaration);
      if (!ctor || !n.arguments) return;
      n.arguments.forEach((arg, i) => {
        const p = ctor.parameters[i];
        if (!p?.type || !ts.isTypeReferenceNode(p.type) || !ts.isIdentifier(p.type.typeName)) return;
        const want = this.declarations(p.type.typeName).find(ts.isClassDeclaration);
        const id = want ? this.declToId.get(want) : undefined;
        if (!id) return;
        const a = stripExpr(arg);
        let t: ts.Type | null = null;
        try { t = this.checker.getTypeAtLocation(a); } catch { /* no type */ }
        // The class itself, or one that extends it, is the real thing; anything else (an object written in place, a value
        // of no type, a mock, another class) stands in for it.
        const real = (d: ts.Declaration | undefined, depth = 0): boolean => {
          if (!d || !ts.isClassDeclaration(d) || depth > 8) return false;
          if (d === want) return true;
          const base = d.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
          return base ? this.declarations(base).some(b => real(b, depth + 1)) : false;
        };
        const standIn = ts.isObjectLiteralExpression(a) || (t !== null && ((t.flags & ts.TypeFlags.Any) !== 0 || !(t.symbol?.declarations ?? []).some(d => real(d))));
        if (standIn) put(id, `handed to the constructor of ${cls!.name?.text ?? 'the class'} in its place`);
      });
      return;
    }
    const callee = stripExpr(n.expression);
    if (!ts.isPropertyAccessExpression(callee)) return;
    const on = stripExpr(callee.expression), name = callee.name.text;
    if (ts.isIdentifier(on) && /^(jest|vi|vitest)$/.test(on.text) && /^(mock|doMock|unstable_mockModule)$/.test(name) && n.arguments[0]) {
      const spec = this.evalString(n.arguments[0]);
      const to = spec ? this.resolve(spec, sf.fileName) : null;
      if (to && this.sourceOf.has(to)) put(`js:module:${this.sourceOf.get(to)!}`, `${on.text}.${name}`);
      return;
    }
    if (name === 'overrideProvider' && n.arguments[0]) { put(classId(n.arguments[0]), 'overrideProvider'); return; }
    // jest.spyOn(service, 'find').mockResolvedValue(...): the method is replaced. A spy alone lets the method run.
    if (/^mock(Implementation|ReturnValue|ResolvedValue|RejectedValue)(Once)?$/.test(name) && ts.isCallExpression(on)) {
      const spy = stripExpr(on.expression);
      if (ts.isPropertyAccessExpression(spy) && spy.name.text === 'spyOn' && on.arguments[0] && on.arguments[1]) {
        const method = this.evalString(on.arguments[1]);
        const target = stripExpr(on.arguments[0]);
        const classes = ts.isPropertyAccessExpression(target) && target.name.text === 'prototype' ? this.declarations(target.expression).filter(ts.isClassDeclaration) : this.classOf(target);
        for (const c of classes) {
          const m = c.members.find(x => x.name !== undefined && ts.isIdentifier(x.name) && x.name.text === method);
          if (m) put(this.declToId.get(m) ?? null, `spyOn with ${name}`);
        }
      }
    }
  }

  private created(sf: ts.SourceFile, n: ts.NewExpression, owner: string): void {
    const callee = stripExpr(n.expression);
    const file = this.rel(sf), line = this.line(sf, n);
    // new Worker('mail', async job => ...): the function runs the jobs of that queue.
    if (ts.isIdentifier(callee) && this.importsOf(sf).get(callee.text)?.spec === 'bullmq' && this.importsOf(sf).get(callee.text)?.imported === 'Worker' && n.arguments?.[0] && n.arguments[1]) {
      const queue = this.evalString(n.arguments[0]);
      const h = stripExpr(n.arguments[1]);
      const fn = isFunction(h) ? h : this.fnOf(h);
      const handler = (fn && (this.bodyToId.get(fn) ?? this.declToId.get(fn))) ?? owner;
      if (queue) this.workers.push({ handler, queue, name: '*', file, line, test: this.facts.tests.has(file), fn: handler === owner && isFunction(h) ? h : undefined });
    }
    const ext = this.external(sf, callee);
    if (ext) { this.facts.edge(owner, 'creates', ext, file, line); return; }
    const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
    if (!nameNode || !this.known(sf, nameNode)) return;
    const target = this.entityOf(nameNode);
    if (target && target !== owner) {
      const e = this.facts.edge(owner, 'creates', target, file, line);
      if (conditional(n)) e.attrs.cond = true;
      const how = background(n);
      if (how) e.attrs.background = how;
    }
  }

  /** Date, Math, JSON, console…: an object of the language or the runtime, where nothing in the repository declares the name. */
  private globalObject(e: ts.Expression): boolean {
    const x = stripExpr(e);
    return ts.isIdentifier(x) && /^(Date|Math|JSON|Object|Array|Promise|Number|String|Boolean|Symbol|Reflect|Intl|console|process|window|document|globalThis|performance|Buffer|crypto|navigator|localStorage|sessionStorage|URL|Error)$/.test(x.text)
      && this.declarations(x).every(d => d.getSourceFile().isDeclarationFile || !this.sourceOf.has(d.getSourceFile().fileName));
  }

  /** super(…) in a constructor: the constructor of the nearest base class that writes one. */
  private superCall(n: ts.CallExpression, owner: string, file: string, line: number): void {
    let cls: ts.Node | undefined = n;
    while (cls && !ts.isClassLike(cls)) cls = cls.parent;
    let base = cls ? this.baseClassOf(cls as ts.ClassLikeDeclaration) : null;
    for (let i = 0; base && i < 6; i++, base = this.baseClassOf(base)) {
      const ctor = base.members.find(m => ts.isConstructorDeclaration(m) && !!m.body);
      const id = ctor && this.declToId.get(ctor);
      if (id && id !== owner) { this.facts.edge(owner, 'calls', id, file, line).attrs.base = true; return; }
      if (ctor) return;
    }
  }

  /** box.value, box.value = 3, where value is a get or set accessor written in the repository: its code runs. */
  private accessorUse(sf: ts.SourceFile, n: ts.PropertyAccessExpression, owner: string): void {
    const d = this.declarations(n.name).find(x => (ts.isGetAccessorDeclaration(x) || ts.isSetAccessorDeclaration(x)) && this.sourceOf.has(x.getSourceFile().fileName));
    const id = d && this.declToId.get(d);
    if (!id || id === owner) return;
    const e = this.facts.edge(owner, 'uses', id, this.rel(sf), this.line(sf, n));
    if (n.expression.kind === ts.SyntaxKind.ThisKeyword) e.attrs.self = true;
    if (conditional(n)) e.attrs.cond = true;
  }

  /** { provide: PAYMENT_GATEWAY, useClass: StripeGateway }, { provide: 'CLOCK', useFactory: clockFactory }: what is handed out for the token. */
  private provider(sf: ts.SourceFile, o: ts.ObjectLiteralExpression, test: boolean): void {
    const key = this.tokenKey(prop(o, 'provide')!);
    if (!key) return;
    const classes: string[] = [];
    const cls = prop(o, 'useClass') ?? prop(o, 'useExisting');
    let how = prop(o, 'useClass') ? 'useClass' : 'useExisting';
    if (cls) { const x = stripExpr(cls); const id = ts.isIdentifier(x) ? this.entityOf(x) : null; if (id && this.facts.entities.get(id)?.kind === 'class') classes.push(id); }
    else {
      // The classes the factory makes: more than one, and which it hands out is decided when it runs.
      how = 'useFactory';
      const f = stripExpr(prop(o, 'useFactory')!);
      const fn = isFunction(f) ? f : ts.isIdentifier(f) ? this.fnOf(f) : null;
      const look = (x: ts.Node): void => {
        if (ts.isNewExpression(x)) { const c = stripExpr(x.expression); const id = ts.isIdentifier(c) ? this.entityOf(c) : null; if (id && this.facts.entities.get(id)?.kind === 'class' && !classes.includes(id)) classes.push(id); }
        ts.forEachChild(x, look);
      };
      if (fn) look(fn);
    }
    if (classes.length > 0) this.providers.push({ key, classes, how, file: this.rel(sf), line: this.line(sf, o), test });
  }

  /** A token as text: the string it is ('CLOCK', or the value of a constant), else the name written (a class, a symbol). */
  private tokenKey(e: ts.Expression): string | null {
    const x = stripExpr(e);
    const v = this.withDefaults(() => this.evalString(x));
    if (v !== null && !v.includes('{}')) return v;
    return ts.isIdentifier(x) ? x.text : null;
  }

  /** The token a value was injected for: `this.gateway`, gateway a constructor parameter with @Inject(TOKEN), or its declared type's name. */
  private injectionToken(receiver: ts.Expression): string | null {
    const r = stripExpr(receiver);
    const name = ts.isPropertyAccessExpression(r) && r.expression.kind === ts.SyntaxKind.ThisKeyword ? r.name : ts.isIdentifier(r) ? r : null;
    if (!name) return null;
    const d = this.declarations(name).find(x => (ts.isParameter(x) || ts.isPropertyDeclaration(x)) && this.sourceOf.has(x.getSourceFile().fileName)) as ts.ParameterDeclaration | ts.PropertyDeclaration | undefined;
    if (!d) return null;
    for (const deco of (ts.canHaveDecorators(d) ? ts.getDecorators(d) ?? [] : [])) {
      const c = deco.expression;
      if (ts.isCallExpression(c) && ts.isIdentifier(c.expression) && /^(Inject|inject|InjectToken)$/.test(c.expression.text) && c.arguments[0]) return this.tokenKey(c.arguments[0]);
    }
    return d.type && ts.isTypeReferenceNode(d.type) && ts.isIdentifier(d.type.typeName) ? d.type.typeName.text : null;
  }

  /**
   * A call on a value the checker has no type for (an untyped parameter, something a container hands out), whose name
   * is a method of the repository: the call may run that method, and the reader cannot say. `container.resolve(Welcome).go()`
   * names the class asked for, so that one is followed, as inferred. Every other is kept as unresolved, never dropped silently.
   */
  private unbound(sf: ts.SourceFile, n: ts.CallExpression, callee: ts.PropertyAccessExpression, owner: string, file: string, line: number, how: Record<string, unknown>): void {
    const name = callee.name.text;
    const recv = stripExpr(callee.expression);
    let untyped = false;
    try { const t = this.checker.getTypeAtLocation(recv); untyped = (t.flags & ts.TypeFlags.Any) !== 0; } catch { untyped = true; }
    if (!untyped || this.globalObject(recv)) return;
    // tsy.resolve(Welcome).go(), container.get(Welcome).go(): the class asked for is written.
    if (ts.isCallExpression(recv) && ts.isPropertyAccessExpression(recv.expression) && /^(resolve|get|getInstance|make)$/.test(recv.expression.name.text) && recv.arguments[0]) {
      const asked = stripExpr(recv.arguments[0]);
      const cls = ts.isIdentifier(asked) ? this.entityOf(asked) : null;
      const method = cls && this.facts.entities.get(cls)?.kind === 'class' ? [...this.facts.edges.values()].find(e => e.src === cls && e.rel === 'has_member' && this.facts.entities.get(e.dst)?.kind === 'method' && this.facts.entities.get(e.dst)!.name.endsWith(`.${name}`))?.dst : undefined;
      if (cls && method && method !== owner) {
        const via = `${recv.expression.getText(sf).replace(/\s+/g, '')}(${(asked as ts.Identifier).text}) asks a container for the class by name: the object it hands out is taken to be one`;
        Object.assign(this.facts.edge(owner, 'creates', cls, file, line, 'inferred').attrs, { rule: 'di.container-resolve', via, ...how });
        Object.assign(this.facts.edge(owner, 'calls', method, file, line, 'inferred').attrs, { rule: 'di.container-resolve', via, ...how });
        return;
      }
    }
    if (!this.knownNames.has(name)) return;
    const u = this.unboundCalls.get(owner) ?? this.unboundCalls.set(owner, { file, calls: [] }).get(owner)!;
    u.calls.push({ text: maskCode(callee.getText(sf)).replace(/\s+/g, ' ').slice(0, 60), line });
  }

  /** After every file is read: the calls narrowed by a registration, and the calls that stayed unresolved, said. */
  private finishCalls(): void {
    for (const c of this.injectedCalls) {
      const regs = this.providers.filter(p => p.key === c.key && (c.test || !p.test));
      if (regs.length === 0) continue;
      const classOf = (method: string) => [...regs].find(r => r.classes.some(cls => this.facts.edges.has(sha(cls, 'has_member', method, '', 'parsed')) || method.startsWith(cls.replace('js:class:', 'js:method:') + '.')));
      const chosen = c.edges.filter(x => classOf(x.impl));
      if (chosen.length === 0) continue;
      const several = new Set(chosen.map(x => x.impl)).size > 1;
      for (const x of c.edges) {
        const e = this.facts.edges.get(x.id);
        if (!e) continue;
        const reg = classOf(x.impl);
        // Not the class registered for the token: this call does not run it.
        if (!reg) { this.facts.edges.delete(x.id); continue; }
        Object.assign(e.attrs, { rule: 'di.registration', via: `registered for ${c.key} (${reg.how}) at ${reg.file}:${reg.line}${reg.how === 'useFactory' && reg.classes.length > 1 ? `; the factory makes ${reg.classes.length} classes, and which it hands out is decided when it runs` : ''}` });
        if (several) e.attrs.possible = true; else delete e.attrs.possible;
      }
    }
    for (const [owner, u] of this.unboundCalls) {
      const lines = [...new Set(u.calls.map(c => c.line))].sort((a, b) => a - b);
      const texts = [...new Set(u.calls.map(c => c.text))];
      const g = this.facts.gap('calls on a value whose type the reader does not know (an untyped parameter, something a container hands out): what they run is not followed', owner, u.file, lines[0],
        `${u.calls.length} call${u.calls.length === 1 ? '' : 's'}: ${texts.slice(0, 6).join(', ')}${texts.length > 6 ? `, and ${texts.length - 6} more` : ''}`);
      g.attrs.lines = lines;
    }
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
    if (nameNode && (nameNode.text === 'form' || nameNode.text === 'Form' && /^(@remix-run\/react|react-router(-dom)?)$/.test(this.importsOf(sf).get('Form')?.spec ?? ''))) this.jsxForm(sf, n, owner);
    if (!nameNode || !/^[A-Z]/.test(nameNode.text)) return;
    const target = (this.known(sf, nameNode) ? this.entityOf(nameNode) : null) ?? this.external(sf, tag as ts.Expression);
    if (target && target !== owner) {
      this.facts.edge(owner, 'renders', target, this.rel(sf), this.line(sf, n));
      const t = this.facts.entities.get(target);
      if (t && t.kind !== 'external' && !this.componentIds.has(target)) { t.attrs.component = true; this.componentIds.add(target); }
    }
  }

  /** <form method="post" action="/x">, and Remix's <Form method="post"> that posts to its own route. */
  private jsxForm(sf: ts.SourceFile, n: ts.JsxOpeningElement | ts.JsxSelfClosingElement, owner: string): void {
    const attr = (name: string) => {
      const a = n.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(sf) === name) as ts.JsxAttribute | undefined;
      if (!a) return undefined;
      const v = a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression ? stripExpr(a.initializer.expression) : a.initializer;
      return v && ts.isStringLiteralLike(v) ? v.text : null;
    };
    const action = attr('action');
    if (attr('method')?.toLowerCase() !== 'post' || action === null) return;
    this.forms.push({ file: this.rel(sf), line: this.line(sf, n), action: action ?? null, owner });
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
    const e = this.facts.edge(owner, 'references', target, this.rel(sf), this.line(sf, n));
    const how = background(n);
    if (how) e.attrs.background = how;
    if (conditional(n)) e.attrs.cond = true;
    // promise.catch(onError), promise.then(ok, onError): the handler runs only when the work before it fails.
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && (p.expression.name.text === 'catch' && p.arguments[0] === n || p.expression.name.text === 'then' && p.arguments[1] === n)) { e.attrs.cond = true; e.attrs.on_failure = true; }
  }

  private env(sf: ts.SourceFile, n: ts.PropertyAccessExpression | ts.ElementAccessExpression, owner: string): void {
    const base = stripExpr(n.expression);
    if (!isProcessEnv(base) && !isImportMetaEnv(base)) { if (ts.isPropertyAccessExpression(n)) this.settingThrough(sf, n, owner); return; }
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

  /**
   * A setting read through an object made from the environment: env.DATABASE_URL of createEnv or cleanEnv, and
   * config.smtp.host where the config module wrote host: process.env.SMTP_HOST. Said where the value is used.
   */
  private settingThrough(sf: ts.SourceFile, n: ts.PropertyAccessExpression, owner: string): void {
    if (owner.startsWith('js:module:') || ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n) return;
    const chain = n.getText(sf);
    if (chain.length > 80 || !/(^|\.)(env|\w*Env|ENV|environment|config|\w*Config|settings)\b/i.test(chain.replace(/\.[^.]*$/, ''))) return;
    const key = n.name.text;
    // env.DATABASE_URL: an environment variable by its own name.
    if (/^[A-Z][A-Z0-9_]{2,}$/.test(key) && /(^|\.)(env|\w*Env|ENV|environment)$/i.test(n.expression.getText(sf))) { this.readsConfig(owner, key, this.rel(sf), this.line(sf, n)); return; }
    // config.smtp.host: the property the config module set from process.env.
    for (const d of this.declarations(n.name).slice(0, 2)) {
      const init = ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) ? d.initializer : undefined;
      if (!init || init.getText().length > 200) continue;
      const found: string[] = [];
      const look = (x: ts.Node, depth: number): void => {
        if (depth > 4 || found.length >= 2) return;
        if ((ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) && isProcessEnv(stripExpr(x.expression))) {
          const k = ts.isPropertyAccessExpression(x) ? x.name.text : ts.isStringLiteralLike(x.argumentExpression) ? x.argumentExpression.text : null;
          if (k) found.push(k);
          return;
        }
        ts.forEachChild(x, y => look(y, depth + 1));
      };
      look(init, 0);
      for (const k of found) this.readsConfig(owner, k, this.rel(sf), this.line(sf, n));
      if (found.length > 0) return;
    }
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
      // app.get(ConfigService<AllConfigType>), container.resolve(ConfigService)
      if (init && new RegExp(`\\.(get|resolve)\\(\\s*${typeName}\\b`).test(init.getText().trim())) return true;
    }
    const t = this.checker.getTypeAtLocation(e);
    return (t.aliasSymbol ?? t.getSymbol())?.name === typeName;
  }

  private axiosOf(expr: ts.Expression, sf: ts.SourceFile): AxiosInstance | null {
    const e = stripExpr(expr);
    // The client itself, not a helper beside it (isAxiosError, isCancel, AxiosError).
    const imp = ts.isIdentifier(e) ? this.importsOf(sf).get(e.text) : undefined;
    if (imp?.spec === 'axios' && /^(default|\*|axios|Axios)$/.test(imp.imported)) return { base: null };
    const nameNode = ts.isPropertyAccessExpression(e) ? e.name : ts.isIdentifier(e) ? e : null;
    if (!nameNode) return null;
    for (const d of this.declarations(nameNode)) {
      const inst = this.axiosInstances.get(d);
      if (inst) return inst;
    }
    return null;
  }

  /** Which of the costlier checks can apply in a file: there is no axios call where nothing uses axios. */
  private hints(sf: ts.SourceFile, project: Project): Hints {
    const cached = this.hintCache.get(sf);
    if (cached) return cached;
    const specs = new Set([...this.importsOf(sf).values()].map(i => i.spec));
    const deps = new Set(project.deps.map(d => d.name));
    const h = {
      axios: specs.has('axios') || this.axiosInstances.size > 0,
      angular: deps.has('@angular/common') || deps.has('@angular/core') || specs.has('@angular/common/http') || specs.has('@angular/core'),
      nestConfig: deps.has('@nestjs/config') || specs.has('@nestjs/config'),
      nuxt: deps.has('nuxt') || deps.has('nuxt3'),
      // Clients generated by @hey-api/openapi-ts, and openapi-fetch
      openapiClient: [...deps].some(d => d.startsWith('@hey-api/') || d === 'openapi-fetch') || sf.text.includes('@hey-api/') || specs.has('openapi-fetch'),
    };
    this.hintCache.set(sf, h);
    return h;
  }

  private httpCall(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean, hints: Hints): boolean {
    const site = this.httpSite(sf, n, null, hints);
    if (!site) return false;
    // In an HTTP helper the address comes from its callers: the calls are recorded where it is called.
    for (let f = enclosingFunction(n); f; f = enclosingFunction(f)) if (this.helperOf(f)?.inners.includes(n)) return true;
    this.recordSite(sf, n, owner, test, site, null, null);
    return true;
  }

  /** An HTTP call made with fetch, axios, Angular's HttpClient or a client package, read with the bindings of one call of the function it is in. */
  private httpSite(sf: ts.SourceFile, n: ts.CallExpression, env: Env | null, hints: Hints): Site | null {
    const callee = stripExpr(n.expression);
    const args = this.expandArgs(n.arguments, env);
    let via: string | null = null, url: Arg | undefined, method: string | null = null, open = false, base: string | null = null, prefixUnknown = false, body: Arg | undefined;
    // The body as the options name it: body (fetch), json (ky, got), data (axios).
    const bodyIn = (o: { obj: ts.ObjectLiteralExpression; env: Env | null } | null | undefined, ...keys: string[]): Arg | undefined => {
      const v = o ? keys.map(k => prop(o.obj, k)).find(x => x) : undefined;
      return v ? { expr: v, env: o!.env } : undefined;
    };
    const options = (a: Arg | undefined, fallback: string) => {
      if (!a) return { method: fallback, open: false, obj: null };
      // oazapfts.json({ ...opts, method: 'PUT', body }): the options inside.
      const w = stripExpr(a.expr);
      if (ts.isCallExpression(w) && ts.isPropertyAccessExpression(w.expression) && /^(json|form|multipart)$/.test(w.expression.name.text) && w.arguments.length === 1) a = { expr: w.arguments[0], env: a.env };
      const o = this.objectOf(a.expr, a.env);
      if (!o) return { method: fallback, open: true, obj: null };
      const m = prop(o.obj, 'method');
      return m ? { method: this.evalString(m, 0, o.env) ?? '{}', open: false, obj: o }
        : { method: fallback, open: o.obj.properties.some(ts.isSpreadAssignment), obj: o };
    };
    // A base address given but only known when it runs (baseURL: context.baseUrl): something comes in front of the path.
    let baseGiven = false;
    const baseOf = (o: { obj: ts.ObjectLiteralExpression; env: Env | null } | null) => {
      const b = o && (prop(o.obj, 'baseURL') ?? prop(o.obj, 'prefixUrl') ?? prop(o.obj, 'baseUrl'));
      if (b) baseGiven = true;
      return b ? this.evalString(b, 0, o!.env) : null;
    };
    const client = this.fetchLike(sf, callee, hints);
    const pkgVerb = !client && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(stripExpr(callee.expression))
      ? this.fromPackage(sf, (stripExpr(callee.expression) as ts.Identifier).text) : null;
    if (client) {
      via = client;
      let target: Arg | undefined = args[0], init: Arg | undefined = args[1];
      const t = target && stripExpr(target.expr);
      if (t && ts.isNewExpression(t) && ts.isIdentifier(t.expression) && t.expression.text === 'Request') {
        init = t.arguments?.[1] ? { expr: t.arguments[1], env: target!.env } : undefined;
        target = t.arguments?.[0] ? { expr: t.arguments[0], env: target!.env } : undefined;
      }
      // superagent('POST', '/x') and undici's request take the method first when it is written as a verb.
      const first = target && this.evalString(target.expr, 0, target.env);
      if (first && /^(get|post|put|patch|delete|head|options)$/i.test(first) && args[1]) { method = first.toUpperCase(); target = args[1]; init = args[2]; }
      url = target;
      const o = options(init, method ?? 'GET');
      if (method === null) { method = o.method; open = o.open; }
      base = baseOf(o.obj);
      body = client === 'ky' || client === 'got' ? bodyIn(o.obj, 'json', 'body') : bodyIn(o.obj, 'body');
      if (client === 'oazapfts') { base = this.oazapftsBase((callee as ts.PropertyAccessExpression).expression) ?? null; open = false; }
    } else if (pkgVerb && ClientPackages.has(packageName(pkgVerb.spec) ?? '') && HttpVerbs.includes((callee as ts.PropertyAccessExpression).name.text)) {
      // ky.get('/x'), got.post('/x'), superagent.get('/x')
      via = packageName(pkgVerb.spec)!;
      method = (callee as ts.PropertyAccessExpression).name.text.toUpperCase();
      url = args[0];
      const o = options(args[1], method).obj;
      base = baseOf(o);
      body = bodyIn(o, 'json', 'body');
    } else {
      const inst = !hints.axios ? null : ts.isPropertyAccessExpression(callee) ? this.axiosOf(callee.expression, sf) : this.axiosOf(callee, sf);
      if (inst) {
        via = 'axios';
        base = inst.base;
        const verb = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
        const cfgAt = (i: number) => (args[i] && this.objectOf(args[i].expr, args[i].env)) ?? undefined;
        if (verb === null || verb === 'request') {
          const cfg = cfgAt(0) ?? cfgAt(1);
          url = verb === null && args[0] && !ts.isObjectLiteralExpression(stripExpr(args[0].expr)) ? args[0] : cfg && prop(cfg.obj, 'url') ? { expr: prop(cfg.obj, 'url')!, env: cfg.env } : undefined;
          const m = cfg ? prop(cfg.obj, 'method') : undefined;
          method = m ? this.evalString(m, 0, cfg!.env) ?? '{}' : 'GET';
          open = !m && (!cfg || cfg.obj.properties.some(ts.isSpreadAssignment));
          const b = cfg ? baseOf(cfg) : null;
          if (b) base = b;
          body = bodyIn(cfg, 'data');
        } else if (HttpVerbs.includes(verb)) {
          url = args[0];
          method = verb.toUpperCase();
          if (['post', 'put', 'patch'].includes(verb)) body = args[1];
          const cfg = cfgAt(['post', 'put', 'patch'].includes(verb) ? 2 : 1);
          const b = cfg ? baseOf(cfg) : null;
          if (b) base = b;
        } else return null;
        const holder = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
        prefixUnknown = base === null && (baseGiven || !!inst.unknown || !ts.isIdentifier(stripExpr(holder)));
      } else if (hints.angular && ts.isPropertyAccessExpression(callee) && ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'jsonp', 'request'].includes(callee.name.text) &&
                 this.typedAs(callee.expression, 'HttpClient')) {
        via = 'HttpClient';
        if (callee.name.text === 'request') {
          method = args[0] ? this.evalString(args[0].expr, 0, args[0].env) ?? '{}' : '{}';
          url = args[1];
        } else {
          method = callee.name.text === 'jsonp' ? 'GET' : callee.name.text.toUpperCase();
          url = args[0];
          if (['post', 'put', 'patch'].includes(callee.name.text)) body = args[1];
        }
      }
    }
    // client.get({ url: '/users/{id}', ...options }) in an SDK generated by @hey-api/openapi-ts, and client.GET('/users/{id}') with openapi-fetch
    if (via === null && hints.openapiClient && ts.isPropertyAccessExpression(callee) && args[0]) {
      const verb = callee.name.text;
      const o = HttpVerbs.includes(verb) ? this.objectOf(args[0].expr, args[0].env) : null;
      const u = o && prop(o.obj, 'url');
      if (u && ts.isStringLiteralLike(stripExpr(u)) && (stripExpr(u) as ts.StringLiteral).text.startsWith('/')) {
        via = 'openapi client';
        method = verb.toUpperCase();
        url = { expr: u, env: o!.env };
        prefixUnknown = true;
      } else if (HttpVerbs.includes(verb.toLowerCase()) && verb === verb.toUpperCase() && ts.isStringLiteralLike(stripExpr(args[0].expr))) {
        via = 'openapi-fetch';
        method = verb;
        url = args[0];
        // const api = createClient({ baseUrl: 'https://audit.internal' })
        const holder = stripExpr(callee.expression);
        const made = ts.isIdentifier(holder) ? this.declarations(holder).find(ts.isVariableDeclaration)?.initializer : undefined;
        const cfg = made && ts.isCallExpression(stripExpr(made)) ? (stripExpr(made) as ts.CallExpression).arguments[0] : undefined;
        const o = cfg && this.objectOf(cfg, null);
        base = o ? baseOf(o) : null;
        prefixUnknown = base === null;
      }
    }
    // jQuery: $.ajax(url, settings), $.ajax({ url, method }), $.get(url), $.post(url), $.getJSON(url)
    if (via === null && ts.isPropertyAccessExpression(callee) && ['ajax', 'get', 'post', 'getJSON'].includes(callee.name.text) && this.isJQuery(sf, callee.expression)) {
      const verb = callee.name.text;
      via = 'jQuery';
      const fallback = verb === 'post' ? 'POST' : 'GET';
      const first = args[0] && this.objectOf(args[0].expr, args[0].env);
      const settings = first ?? (verb === 'ajax' && args[1] ? this.objectOf(args[1].expr, args[1].env) : null);
      const u = first ? this.field(first, 'url', 0) : null;
      url = first ? u?.value ?? undefined : args[0];
      // ajaxOptions handed to addRootUrl(ajaxOptions) first: something may come in front of the address.
      prefixUnknown = !!u?.changed;
      const byMethod = settings ? this.field(settings, 'method', 0) : null;
      const m = byMethod?.value ? byMethod : settings ? this.field(settings, 'type', 0) : null;
      method = m?.value ? this.evalString(m.value.expr, 0, m.value.env) ?? '{}' : fallback;
      open = !m?.value && (settings ? this.field(settings, 'method', 0)?.open ?? true : false);
    }
    // client.post('/users.delete', data): the repository's own API client, whose get, post, … send the address they are given.
    if (via === null && ts.isPropertyAccessExpression(callee) && ClientVerbs.has(callee.name.text) && args[0] && this.startsWithSlash(args[0].expr)) {
      const cls = this.repoClient(callee);
      if (cls) { via = `${cls}.${callee.name.text}`; method = callee.name.text === 'del' ? 'DELETE' : callee.name.text.toUpperCase(); url = args[0]; prefixUnknown = true; }
    }
    if (via === null) return null;
    // superagent.post('/x').send({ ... }): the body is given further along the chain.
    if (!body && via === 'superagent')
      for (let c: ts.Node = n; ts.isPropertyAccessExpression(c.parent) && ts.isCallExpression(c.parent.parent) && c.parent.parent.expression === c.parent; c = c.parent.parent)
        if (c.parent.name.text === 'send' && c.parent.parent.arguments[0]) body = { expr: c.parent.parent.arguments[0], env };
    return { via, url: url ?? null, method, open, base, prefixUnknown, body };
  }

  /** A request written as an object for a helper to send: createMutation({ method: 'DELETE', path: ({ id }) => `/posts/${id}/` }),
   *  or RTK Query's builder.mutation({ query: (id) => ({ url: `posts/${id}`, method: 'DELETE' }) }). */
  private describedRequest(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean): boolean {
    const callee = stripExpr(n.expression);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
    if (!/mutation|query|request|fetch|api|endpoint/i.test(name) || /route|handler|register|listen|server/i.test(name)) return false;
    const first = n.arguments[0] && stripExpr(n.arguments[0]);
    if (!first || !ts.isObjectLiteralExpression(first)) return false;
    let o: ts.ObjectLiteralExpression = first;
    let rtk = false;
    const q = prop(o, 'query');
    if (q && isFunction(stripExpr(q))) {
      const body = (stripExpr(q) as ts.ArrowFunction).body;
      const made = body && !ts.isBlock(body) ? stripExpr(body) : null;
      if (made && (ts.isStringLiteralLike(made) || ts.isTemplateExpression(made))) {
        this.recordSite(sf, n, owner, test, { via: 'RTK Query', url: { expr: made, env: null }, method: 'GET', open: false, base: null, prefixUnknown: true }, null, null);
        return true;
      }
      if (!made || !ts.isObjectLiteralExpression(made)) return false;
      o = made; rtk = true;
    }
    if (['handler', 'handlers', 'controller', 'action', 'resolve', 'middleware', 'preHandler'].some(k => prop(o, k))) return false;
    const m = prop(o, 'method'), at = prop(o, 'path') ?? prop(o, 'url');
    // No method: a query reads (RTK Query's query, createQuery({ path })).
    const verb = m && ts.isStringLiteralLike(stripExpr(m)) ? (stripExpr(m) as ts.StringLiteral).text.toUpperCase() : !m && (rtk || /query/i.test(name)) ? 'GET' : null;
    if (!verb || !HttpVerbs.includes(verb.toLowerCase()) || !at) return false;
    let addr = stripExpr(at);
    if (isFunction(addr)) { const b = (addr as ts.ArrowFunction).body; if (!b || ts.isBlock(b)) return false; addr = stripExpr(b); }
    if (!ts.isStringLiteralLike(addr) && !ts.isTemplateExpression(addr)) return false;
    if (!rtk && !this.startsWithSlash(addr)) return false;
    // Not one of this repository's helpers: a package's own route table (hapi, fastify) is not a request.
    if (!rtk && !this.declarations(ts.isPropertyAccessExpression(callee) ? callee.name : callee).some(d => !d.getSourceFile().isDeclarationFile)) return false;
    this.recordSite(sf, n, owner, test, { via: rtk ? 'RTK Query' : name, url: { expr: addr, env: null }, method: verb, open: false, base: null, prefixUnknown: true }, null, null);
    return true;
  }

  private startsWithSlash(e: ts.Expression): boolean {
    const x = stripExpr(e);
    return (ts.isStringLiteralLike(x) && x.text.startsWith('/')) || (ts.isTemplateExpression(x) && x.head.text.startsWith('/'));
  }

  /** The class (or object) of this repository that a get, post, … is a member of, when its code sends requests itself. */
  private repoClient(callee: ts.PropertyAccessExpression): string | null {
    const decls = this.declarations(callee.name).filter(d => !d.getSourceFile().isDeclarationFile && (ts.isMethodDeclaration(d) || ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d)));
    if (decls.length !== 1) return null;
    const d = decls[0];
    // One that hands the address to another helper is followed through that helper already.
    const fn = ts.isMethodDeclaration(d) ? d : (d as ts.PropertyDeclaration).initializer && isFunction(stripExpr((d as ts.PropertyDeclaration).initializer!)) ? stripExpr((d as ts.PropertyDeclaration).initializer!) as ts.SignatureDeclaration : null;
    if (!fn || this.helperOf(fn)) return null;
    const holder = d.parent;
    const name = ts.isClassLike(holder) ? holder.name?.text : ts.isObjectLiteralExpression(holder) && ts.isVariableDeclaration(holder.parent) && ts.isIdentifier(holder.parent.name) ? holder.parent.name.text : null;
    if (!name) return null;
    const sf = d.getSourceFile();
    const known = this.clientFiles.get(sf);
    if (known !== undefined) return known ? name : null;
    const specs = [...this.importsOf(sf).values()].map(i => packageName(i.spec) ?? '');
    const sends = specs.some(p => p === 'axios' || FetchPackages.has(p)) || /\bfetch\s*\(|XMLHttpRequest/.test(sf.text);
    this.clientFiles.set(sf, sends);
    return sends ? name : null;
  }

  /** `$` or `jQuery`: imported from jquery, or the global one. */
  private isJQuery(sf: ts.SourceFile, e: ts.Expression): boolean {
    const x = stripExpr(e);
    if (!ts.isIdentifier(x) || (x.text !== '$' && x.text !== 'jQuery')) return false;
    const i = this.importsOf(sf).get(x.text);
    if (i) return i.spec === 'jquery';
    return this.declarations(x).every(d => d.getSourceFile().isDeclarationFile);
  }

  /** A property of an object literal, looked for in the objects spread into it too. open: a spread that could not be read may hold it. */
  private field(o: { obj: ts.ObjectLiteralExpression; env: Env | null }, name: string, depth: number): { value: Arg | null; open: boolean; changed?: boolean } | null {
    let open = false;
    for (let i = o.obj.properties.length - 1; i >= 0; i--) {
      const p = o.obj.properties[i];
      if (ts.isSpreadAssignment(p)) {
        const inner = depth < 4 ? this.objectOf(p.expression, o.env) : null;
        const f = inner ? this.field(inner, name, depth + 1) : null;
        if (f?.value) return { ...f, changed: f.changed || this.handedOn(p.expression) };
        if (!inner || f?.open) open = true;
        continue;
      }
      if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) {
        if (ts.isPropertyAssignment(p)) return { value: { expr: p.initializer, env: o.env }, open };
        if (ts.isShorthandPropertyAssignment(p)) return { value: { expr: p.name, env: o.env }, open };
      }
    }
    return { value: null, open };
  }

  /** Whether a local object is given to another function in the function it is made in, which may change it. */
  private handedOn(e: ts.Expression): boolean {
    const x = stripExpr(e);
    if (!ts.isIdentifier(x)) return false;
    const d = this.declarations(x).find(ts.isVariableDeclaration);
    const scope = d && enclosingFunction(d);
    if (!d || !scope) return false;
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (ts.isCallExpression(n) && n.arguments.some(a => { const y = stripExpr(a); return ts.isIdentifier(y) && this.declarations(y).includes(d); })) { found = true; return; }
      ts.forEachChild(n, visit);
    };
    visit(scope);
    return found;
  }

  /** The client a call goes straight to when it takes (address, options): fetch, and packages that work the same way. */
  /** The runtime oazapfts made: const oazapfts = Oazapfts.runtime(defaults). Its base address (defaults.baseUrl), null when not
   *  written; undefined when the value is not such a runtime. */
  private oazapftsBase(e: ts.Expression): string | null | undefined {
    const x = stripExpr(e);
    if (!ts.isIdentifier(x)) return undefined;
    for (const d of this.declarations(x)) {
      const init = ts.isVariableDeclaration(d) && d.initializer ? stripExpr(d.initializer) : null;
      if (!init || !ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression) || init.expression.name.text !== 'runtime') continue;
      const root = stripExpr(init.expression.expression);
      const spec = ts.isIdentifier(root) ? this.fromPackage(d.getSourceFile(), root.text)?.spec ?? '' : '';
      if (!/^(@oazapfts\/runtime|oazapfts\/(lib\/)?runtime)$/.test(spec)) continue;
      const o = init.arguments[0] ? this.objectOf(init.arguments[0], null) : null;
      const b = o ? prop(o.obj, 'baseUrl') : undefined;
      return b ? this.evalString(b, 0, o!.env) : null;
    }
    return undefined;
  }

  private fetchLike(sf: ts.SourceFile, callee: ts.Expression, hints: Hints): string | null {
    if (ts.isIdentifier(callee)) {
      const i = this.fromPackage(sf, callee.text);
      if (i) { const pkg = packageName(i.spec) ?? ''; return FetchPackages.has(pkg) && (i.imported === 'default' || i.imported === '*' || FetchNames.has(i.imported)) ? pkg : null; }
      if (this.entityOf(callee)) return null;
      if (callee.text === 'fetch') return 'fetch';
      if (callee.text === '$fetch' || callee.text === 'ofetch') return '$fetch';
      if (hints.nuxt && (callee.text === 'useFetch' || callee.text === 'useLazyFetch')) return callee.text;
      return null;
    }
    // oazapfts.fetchJson('/shared-links', oazapfts.json({ ...opts, method: 'POST' })): an OpenAPI client oazapfts generated.
    if (ts.isPropertyAccessExpression(callee) && /^fetch(Json|Text|Blob)$/.test(callee.name.text) && this.oazapftsBase(callee.expression) !== undefined) return 'oazapfts';
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'fetch') {
      const on = stripExpr(callee.expression);
      if (ts.isIdentifier(on) && ['window', 'globalThis', 'self'].includes(on.text)) return 'fetch';
      // An object given the fetch function, typed as such: this.http.fetch(url, init) in NSwag clients.
      // Also through a type of its own: init?: FetchArgs, where FetchArgs = Omit<RequestInit, 'body'> & {...} (Medusa's SDK).
      const fetchy = (t: ts.TypeNode | undefined, depth: number): boolean => {
        if (!t) return false;
        if (/\bRequest(Info|Init)\b/.test(t.getText())) return true;
        if (depth > 1 || !ts.isTypeReferenceNode(t)) return false;
        const name = ts.isIdentifier(t.typeName) ? t.typeName : t.typeName.right;
        return this.declarations(name).some(a => ts.isTypeAliasDeclaration(a) && fetchy(a.type, depth + 1)
          || ts.isInterfaceDeclaration(a) && !!a.heritageClauses?.some(h => /\bRequestInit\b/.test(h.getText())));
      };
      for (const d of this.declarations(callee.name)) {
        const ps = (d as ts.SignatureDeclaration).parameters;
        if (ps?.some(p => fetchy(p.type, 0))) return 'fetch';
      }
    }
    return null;
  }

  private recordSite(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean, site: Site, verb: string | null, through: string | null, inner?: ts.CallExpression): void {
    const file = this.rel(sf), line = this.line(sf, n);
    // What is sent is read with the bindings of this call; what is read of the response only where the call itself is written
    // (what a helper hands back to its callers is not followed).
    this.siteContent = { sends: this.fieldsOf(site.body), reads: through === null && !inner ? this.responseReads(n, site.via) : null };
    let all = site.url ? this.evalVariants(site.url.expr, 0, site.url.env) : null;
    if (!all && site.url) {
      this.looseFront = true;
      try { all = this.evalVariants(site.url.expr, 0, site.url.env); } finally { this.looseFront = false; }
    }
    const variants = all && all.some(v => v !== '') ? all.filter(v => v !== '') : null;
    const method = verb && (site.open || site.method === '{}' || site.method === null) ? verb : site.method;
    // A named function inside the owner (deleteWorkflow in a setup store, handleDelete in a component): said with the owner.
    let within: string | null = null;
    for (let f = enclosingFunction(n); f && !this.bodyToId.has(f) && !within; f = enclosingFunction(f)) within = functionLabel(f);
    // `/${this.apiEndpoint}.delete` in a base class: read once for each subclass, with what this.apiEndpoint is in its objects.
    const unknowns = (v: string) => v.split('{}').length - 1;
    if (site.url && this.thisClass === null && (!variants || variants.every(v => unknowns(v) > 0))) {
      const at = methodOf(n), most = variants ? Math.min(...variants.map(unknowns)) : Infinity;
      let read = 0;
      for (const sub of at ? this.subclassesOf(at.cls) : []) {
        // A subclass whose own method of that name does not call super's sends nothing from here.
        let own = false;
        for (let c: ts.ClassLikeDeclaration | null = sub; c && c !== at!.cls; c = this.baseClassOf(c))
          if (c.members.some(m => ts.isMethodDeclaration(m) && m.name.getText() === at!.name && !(m.body?.getText().includes(`super.${at!.name}(`)))) own = true;
        if (own || !sub.name || this.notOffered(at!.fn, n, sub)) continue;
        this.thisClass = sub;
        let vs: string[] | null;
        try { vs = this.evalVariants(site.url.expr, 0, site.url.env); } finally { this.thisClass = null; }
        const keep = (vs ?? []).filter(v => v !== '' && !v.startsWith('{}') && unknowns(v) < most);
        for (const v of keep) this.recordCall(owner, file, line, site.via, method, site.base, v, test, site.prefixUnknown, through, within, sub.name.text);
        if (keep.length > 0) read++;
      }
      if (read > 0) return;
    }
    if (!variants && inner) {
      // Not known through a helper: one gap where the helper makes the call, not one at each caller.
      const isf = inner.getSourceFile(), fn = enclosingFunction(inner);
      this.facts.gap('HTTP call whose address is not in the code', (fn && this.bodyToId.get(fn)) ?? null, this.rel(isf), this.line(isf, inner), `${site.via}, with the address its callers pass`);
      return;
    }
    for (const written of variants ?? [null]) this.recordCall(owner, file, line, site.via, method, site.base, written, test, site.prefixUnknown, through, within);
  }

  private recordCall(owner: string, file: string, line: number, via: string, method: string | null, base: string | null, written: string | null, test: boolean, prefixUnknown: boolean, through: string | null, within: string | null = null, forClass: string | null = null): void {
    let full = written;
    const absolute = written !== null && /^[a-z][a-z0-9+.\-]*:\/\//i.test(written);
    if (written !== null && base !== null && !absolute) full = base.replace(/\/+$/, '') + '/' + written.replace(/^\/+/, '');
    else if (written !== null && base === null && prefixUnknown && !absolute) full = '{}' + (written.startsWith('/') ? '' : '/') + written;
    const verb = (method ?? 'GET').toUpperCase();
    const where = full !== null ? routes.callPath(full) : { host: null, path: null };
    if (where.path === null) {
      // http://localhost:3000 is an address the code has, of a host and nothing after it: said as that, not as an address that is not there.
      const root = full !== null ? routes.rootHost(full) : null;
      if (root !== null) this.facts.gap(routes.RootCall, owner, file, line, `${through ? `${via} through ${through}` : via}, to ${root}`);
      else this.facts.gap('HTTP call whose address is not in the code', owner, file, line, through ? `${via} through ${through}` : via);
      return;
    }
    const keyVerb = /^[A-Z]+$/.test(verb) ? verb : 'ANY';
    const key = `${keyVerb} ${where.path}`;
    this.facts.entity(`http:route:${key}`, 'http_route', key);
    const edge = this.facts.edge(owner, 'calls_http', `http:route:${key}`, file, line);
    edge.attrs.text = `${keyVerb} ${full}`;
    edge.attrs.via = via;
    if (through) edge.attrs.through = through;
    if (where.host) edge.attrs.host = where.host;
    if (test) edge.attrs.test = true;
    if (within) edge.attrs.within = within;
    if (forClass) edge.attrs.for = forClass;
    this.note(edge.attrs, 'sends', this.siteContent.sends);
    this.note(edge.attrs, 'reads', this.siteContent.reads);
  }

  /**
   * A call whose address has an unknown front ({}/websites/{}, from getApiUrl(path)) reaches the route of this repository
   * that its path ends, when one fits with only fixed parts in front (/api/websites/{}) and fewer than any other.
   */
  private joinLooseCalls(): void {
    // Not a page: code that sends a request is asking an API, and /websites/{} may be both a page and the end of /api/websites/{}.
    const served = new Map<string, string>();
    // A route whose own prefix is set where the reader could not see it: a call with an unknown start may as well be for another.
    const partial = new Map<string, boolean>();
    for (const e of this.facts.edges.values())
      if (e.rel === 'serves_http' && !String(e.attrs.via ?? '').endsWith('page')) {
        const r = this.facts.entities.get(e.dst);
        if (r) { served.set(r.name, r.id); partial.set(r.name, (partial.get(r.name) ?? true) && e.attrs.partial === true); }
      }
    if (served.size === 0) return;
    const moved = new Set<string>();
    const loose: { e: Edge; best: { k: string; front: number; same: number }[]; client: string }[] = [];
    for (const e of [...this.facts.edges.values()]) {
      if (e.rel !== 'calls_http' || typeof e.attrs.text !== 'string' || !/^\S+ \{\}\//.test(e.attrs.text)) continue;
      const key = this.facts.entities.get(e.dst)?.name;
      if (!key || served.has(key) && !partial.get(key)) continue;
      const call = key.split('/');
      // The fewest parts in front, then the most parts the same as the call's ({} against {} before {} against charts).
      const fits = [...served.keys()].filter(k => k !== key && !(served.has(key) && partial.get(k))).map(k => k.split('/')).filter(s => routes.endsWith(key, s.join('/')) && !s.slice(1, s.length - call.length + 1).some(x => x.startsWith('{')))
        .map(s => ({ k: s.join('/'), front: s.length - call.length, same: call.slice(1).filter((x, i) => x === s[s.length - call.length + 1 + i]).length }));
      const least = Math.min(...fits.map(f => f.front));
      const most = Math.max(...fits.filter(f => f.front === least).map(f => f.same));
      const best = fits.filter(f => f.front === least && f.same === most);
      if (best.length > 0) loose.push({ e, best, client: `${this.ws.projectOf(e.file ?? '').dir}|${e.attrs.via}` });
    }
    // What comes in front of the address, for a client whose other calls each fit one route: /ghost/api/admin for all of them.
    const frontOf = (k: string, call: string) => k.split(' ')[1].split('/').slice(0, k.split('/').length - call.split('/').length + 1).join('/');
    const fronts = new Map<string, Map<string, number>>();
    for (const l of loose) if (l.best.length === 1) {
      const m = fronts.get(l.client) ?? new Map<string, number>();
      const f = frontOf(l.best[0].k, this.facts.entities.get(l.e.dst)!.name);
      m.set(f, (m.get(f) ?? 0) + 1);
      fronts.set(l.client, m);
    }
    for (const { e, best, client } of loose) {
      let pick = best.length === 1 ? best[0] : null;
      if (!pick) {
        const m = fronts.get(client);
        const total = m ? [...m.values()].reduce((a, b) => a + b, 0) : 0;
        const [usual, count] = m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0] : ['', 0];
        const same = count >= 3 && count >= 0.8 * total ? best.filter(b => frontOf(b.k, this.facts.entities.get(e.dst)!.name) === usual) : [];
        if (same.length === 1) pick = same[0];
      }
      if (!pick) continue;
      const to = this.facts.edge(e.src, 'calls_http', served.get(pick.k)!, e.file, e.line, e.provenance, e.origin);
      Object.assign(to.attrs, e.attrs, { joined: best.length === 1 ? 'by the end of its address' : 'by the end of its address and the start its client\'s other calls have' });
      this.facts.edges.delete(e.id);
      moved.add(e.dst);
    }
    if (moved.size === 0) return;
    const used = new Set<string>();
    for (const e of this.facts.edges.values()) { used.add(e.src); used.add(e.dst); }
    for (const id of moved) if (!used.has(id)) this.facts.entities.delete(id);
  }

  /** Adds to the names an edge already holds: two sites recorded as one edge say what either shows. Sorted, at most 40; more than that is left open. */
  private note(attrs: Record<string, unknown>, key: 'sends' | 'reads' | 'takes' | 'answers', f: Fields | null): void {
    if (!f || !f.seen && !f.open) return;
    const all = [...new Set([...((attrs[key] as string[] | undefined) ?? []), ...f.names])].sort();
    attrs[key] = all.slice(0, 40);
    if (f.open || all.length > 40) attrs[`${key}_open`] = true;
    // Keys of an object literal go on the wire as they are written.
    if (key === 'sends') attrs.sends_named = 'wire';
  }

  /**
   * The fields of an object given as a body, a message or an answer: the keys of the object literal, through JSON.stringify,
   * a spread and a variable set once to a literal. Only keys, never values. Null when what is given has no fields (text, nothing);
   * open when not all of it is written where the reader can see (a variable of unknown shape, a spread of one, a computed key).
   */
  private fieldsOf(a: Arg | null | undefined, depth = 0): Fields | null {
    if (!a) return null;
    let e = stripExpr(a.expr);
    if (ts.isCallExpression(e) && e.arguments.length > 0 && e.expression.getText() === 'JSON.stringify') e = stripExpr(e.arguments[0]);
    const f: Fields = { names: new Set(), open: false, seen: true };
    if (ts.isObjectLiteralExpression(e)) {
      for (const p of e.properties) {
        if (ts.isSpreadAssignment(p)) {
          const inner = depth < 4 ? this.fieldsOf({ expr: p.expression, env: a.env }, depth + 1) : null;
          if (inner) mergeFields(f, inner); else f.open = true;
        } else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) || ts.isNumericLiteral(p.name))) addField(f, p.name.text);
        else f.open = true;
      }
      return f;
    }
    if (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e) || ts.isNumericLiteral(e) || e.kind === ts.SyntaxKind.NullKeyword || ts.isIdentifier(e) && e.text === 'undefined') return null;
    // data ? JSON.stringify(data) : undefined: what is sent when something is.
    if (ts.isConditionalExpression(e)) {
      const yes = this.fieldsOf({ expr: e.whenTrue, env: a.env }, depth + 1), no = this.fieldsOf({ expr: e.whenFalse, env: a.env }, depth + 1);
      if (yes && no) mergeFields(yes, no);
      return yes ?? no;
    }
    f.open = true;
    if (!ts.isIdentifier(e) || depth >= 4) return f;
    if (this.absent(e, a.env)) return null;
    const b = this.bound(e, a.env);
    if (b) return this.fieldsOf(b, depth + 1);
    if (b === null) return f;
    for (const d of this.declarations(e)) {
      const init = ts.isVariableDeclaration(d) && d.initializer ? stripExpr(d.initializer) : null;
      if (!init || !ts.isObjectLiteralExpression(init) && !(ts.isCallExpression(init) && init.expression.getText() === 'JSON.stringify')) continue;
      const made = this.fieldsOf({ expr: init, env: a.env }, depth + 1);
      // Named anywhere else, it may be given more fields there.
      if (made && this.namings(d, (d as ts.VariableDeclaration).name).some(x => x !== e)) made.open = true;
      return made ?? f;
    }
    return f;
  }

  /** Each place a variable or parameter is named, in the function it belongs to (or its file). */
  private namings(d: ts.Node, name: ts.BindingName): ts.Identifier[] {
    if (!ts.isIdentifier(name)) return [];
    const out: ts.Identifier[] = [];
    const visit = (x: ts.Node): void => {
      if (ts.isIdentifier(x) && x !== name && x.text === name.text && this.declarations(x).includes(d as ts.Declaration)) out.push(x);
      ts.forEachChild(x, visit);
    };
    visit(enclosingFunction(d) ?? d.getSourceFile());
    return out;
  }

  /** What the code around an HTTP call reads of the response: const data = await res.json(); data.total, response.data.id,
   *  .then(r => r.json()).then(d => d.x). Null for a client whose response the reader does not know the form of. */
  private responseReads(n: ts.CallExpression, via: string): Fields | null {
    const shape = Object.hasOwn(ResponseShapes, via) ? ResponseShapes[via] : null;
    if (!shape) return null;
    const out: Fields = { names: new Set(), open: false, seen: false };
    this.follow(n, shape, out, new Set());
    return out;
  }

  /**
   * What is done with a value where it is written: a member read of the body is a name; the body (or what holds it) returned,
   * stored, spread or given whole to other code leaves the names open, since what that code reads is not followed.
   */
  private follow(e: ts.Node, s: Shape, out: Fields, done: Set<ts.Node>): void {
    if (s.data) out.seen = true;
    let p = e.parent;
    while (ts.isParenthesizedExpression(p) || ts.isAwaitExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression(p)) { e = p; p = p.parent; }
    if (ts.isPropertyAccessExpression(p) && p.expression === e) {
      const name = p.name.text, called = ts.isCallExpression(p.parent) && p.parent.expression === p ? p.parent : null;
      if (called && name === 'then') {
        // The function given to then takes the value; what it returns is followed from its return, below.
        const cb = called.arguments[0] && stripExpr(called.arguments[0]);
        if (cb && isFunction(cb)) { const first = (cb as ts.FunctionLikeDeclaration).parameters[0]; if (first) this.followName(first.name, s, out, done); }
        else if (cb) out.open = true;
      } else if (called && (name === 'catch' || name === 'finally')) this.follow(called, s, out, done);
      // A method called on the body (data.map(...)) and its length say it is used whole, not which fields.
      else if (s.data) { if (called || name === 'length') out.open = true; else addField(out, name); }
      else if (called && s.json && name === 'json') this.follow(called, BodyShape, out, done);
      else if (s.props && Object.hasOwn(s.props, name)) this.follow(p, s.props[name], out, done);
      else if (called && s.chain?.test(name)) this.follow(called, s, out, done);
      return;
    }
    if (ts.isElementAccessExpression(p) && p.expression === e) {
      const k = stripExpr(p.argumentExpression);
      if (!ts.isStringLiteralLike(k)) out.open = true;
      else if (s.data) addField(out, k.text);
      else if (s.props && Object.hasOwn(s.props, k.text)) this.follow(p, s.props[k.text], out, done);
      return;
    }
    if (ts.isVariableDeclaration(p) && p.initializer === e) { this.followName(p.name, s, out, done); return; }
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsToken && p.right === e) {
        // Set to a variable of the function: followed there. Set to anything else (this.order = data): stored.
        const l = stripExpr(p.left);
        const d = ts.isIdentifier(l) ? this.declarations(l).find((x): x is ts.VariableDeclaration | ts.ParameterDeclaration => ts.isVariableDeclaration(x) || ts.isParameter(x)) : undefined;
        if (d && ts.isIdentifier(d.name)) this.followName(d.name, s, out, done); else out.open = true;
      } else if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.AmpersandAmpersandToken) this.follow(p, s, out, done);
      return;
    }
    if (ts.isConditionalExpression(p)) { if (p.condition !== e) this.follow(p, s, out, done); return; }
    if (ts.isReturnStatement(p) || ts.isArrowFunction(p) && p.body === e) {
      // Returned from the function given to then: the value of that then. Returned from anything else: handed to the callers.
      const fn = ts.isArrowFunction(p) ? p : enclosingFunction(p);
      const then = fn && ts.isCallExpression(fn.parent) && ts.isPropertyAccessExpression(fn.parent.expression) && fn.parent.expression.name.text === 'then' ? fn.parent : null;
      if (then) this.follow(then, s, out, done); else out.open = true;
      return;
    }
    // Only looked at (if (!data), typeof data, a statement by itself): nothing read, nothing handed on.
    if (ts.isExpressionStatement(p) || ts.isIfStatement(p) || ts.isPrefixUnaryExpression(p) || ts.isTypeOfExpression(p) || ts.isVoidExpression(p) || ts.isWhileStatement(p) || ts.isDoStatement(p) || ts.isForStatement(p)) return;
    out.open = true;
  }

  /** A name the value is given: each place it is named is followed; destructured, the names taken are the fields read. */
  private followName(name: ts.BindingName, s: Shape, out: Fields, done: Set<ts.Node>): void {
    if (s.data) out.seen = true;
    if (ts.isArrayBindingPattern(name)) { out.open = true; return; }
    if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        const key = el.dotDotDotToken ? null : el.propertyName ? (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName) ? el.propertyName.text : null) : ts.isIdentifier(el.name) ? el.name.text : null;
        if (key === null) out.open = true;
        else if (s.data) addField(out, key);
        else if (s.props && Object.hasOwn(s.props, key)) this.followName(el.name, s.props[key], out, done);
      }
      return;
    }
    const d = name.parent;
    if (done.has(d)) return;
    done.add(d);
    for (const x of this.namings(d, name)) this.follow(x, s, out, done);
  }

  /** What each way in takes and answers, read from its handler's own code once every route, listener and worker is known. */
  private handlerContent(): void {
    const fns = new Map<string, ts.Node>();
    for (const [node, id] of this.bodyToId) if (!fns.has(id) && (ts.isSourceFile(node) || ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body)) fns.set(id, node);
    const read = new Map<ts.Node, Map<string, { takes: Fields; answers: Fields | null }>>();
    for (const e of this.facts.edges.values()) {
      if (e.rel !== 'serves_http' && e.rel !== 'handles_event' && e.rel !== 'runs_job') continue;
      const via = e.rel === 'serves_http' ? String(e.attrs.via ?? '') : '';
      // A page or its loader is not asked with a body.
      if (/(page|load|metadata route)$/.test(via)) continue;
      let fn = this.writtenIn.get(e.id) ?? fns.get(e.src);
      const lines = e.attrs.lines as [number, number] | null | undefined;
      if (!fn || lines === null) continue;
      // A listener written in place (bus.on('x', msg => ...)): the function on those lines, not the one it is written in.
      if (lines) fn = this.writtenAt(fn, lines) ?? undefined;
      if (!fn || !ts.isFunctionLike(fn)) continue;
      const known = read.get(fn) ?? read.set(fn, new Map()).get(fn)!;
      const got = known.get(`${e.rel} ${via}`) ?? known.set(`${e.rel} ${via}`, this.handlerFields(fn as ts.FunctionLikeDeclaration, e.rel, via)).get(`${e.rel} ${via}`)!;
      this.note(e.attrs, 'takes', got.takes);
      this.note(e.attrs, 'answers', got.answers);
    }
  }

  private writtenAt(root: ts.Node, lines: [number, number]): ts.Node | null {
    const sf = root.getSourceFile();
    let hit: ts.Node | null = null;
    const visit = (x: ts.Node): void => {
      if (hit) return;
      if (isFunction(x) && this.line(sf, x) === lines[0] && sf.getLineAndCharacterOfPosition(x.end).line + 1 === lines[1]) { hit = x; return; }
      ts.forEachChild(x, visit);
    };
    visit(root);
    return hit;
  }

  /**
   * takes: the fields a handler reads of the body or message it is given (req.body.x, const { a } = req.body, await request.json(),
   * ctx.request.body, @Body() dto, a listener's first parameter, job.data). answers: the keys of the object it answers with
   * (res.json({...}), res.status(201).send({...}), ctx.body = {...}, Response.json({...}), and what it returns where the framework
   * sends that).
   */
  private handlerFields(fn: ts.FunctionLikeDeclaration, rel: string, via: string): { takes: Fields; answers: Fields | null } {
    const takes: Fields = { names: new Set(), open: false, seen: false }, done = new Set<ts.Node>();
    const first = rel === 'handles_event' ? BodyShape : rel === 'runs_job' ? JobShape : via === 'trpc' ? TrpcShape : RequestShape;
    // Nest and routing-controllers say what each parameter is with a decorator: @Body() dto, @Body('email') email, @Req() req, @Res() res.
    const said = (p: ts.ParameterDeclaration) => (ts.getDecorators(p) ?? []).map(d => stripExpr(d.expression)).filter(ts.isCallExpression).map(c => ({ name: ts.isIdentifier(c.expression) ? c.expression.text : '', arg: c.arguments[0] }))[0];
    const marked = fn.parameters.some(p => said(p));
    let res: ts.ParameterDeclaration | undefined = marked ? undefined : fn.parameters[1];
    if (!marked && fn.parameters[0]) this.followName(fn.parameters[0].name, first, takes, done);
    for (const p of marked ? fn.parameters : []) {
      const d = said(p);
      if (!d) continue;
      if (/^(Body|Payload|MessageBody)$/.test(d.name)) {
        const k = d.arg && stripExpr(d.arg);
        if (k && ts.isStringLiteralLike(k)) { addField(takes, k.text); takes.seen = true; } else this.followName(p.name, BodyShape, takes, done);
      } else if (/^(Req|Request)$/.test(d.name)) this.followName(p.name, RequestShape, takes, done);
      else if (/^(Res|Response)$/.test(d.name)) res = p;
    }
    if (rel !== 'serves_http' || !fn.body) return { takes, answers: null };
    const answers: Fields = { names: new Set(), open: false, seen: false };
    const give = (x: ts.Expression | undefined) => { const f = x ? this.fieldsOf({ expr: x, env: null }) : null; if (f) mergeFields(answers, f); };
    const is = (x: ts.Expression, p: ts.ParameterDeclaration | undefined) => !!p && ts.isIdentifier(x) && this.declarations(x).includes(p);
    const jsonHelper = /^(@remix-run\/|@sveltejs\/kit$|react-router)/.test(this.importsOf(fn.getSourceFile()).get('json')?.spec ?? '');
    const answered = new Set<ts.Node>(), returned: ts.Expression[] = [];
    const visit = (x: ts.Node): void => {
      if (ts.isCallExpression(x) || ts.isNewExpression(x)) {
        const callee = stripExpr(x.expression), arg = x.arguments?.[0];
        if (arg && ts.isCallExpression(x) && ts.isPropertyAccessExpression(callee) && /^(json|jsonp|send)$/.test(callee.name.text)) {
          // res.status(201).json({...}): the response at the start of the chain.
          const on = stripExpr(callee.expression);
          let root = on;
          while (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root)) root = stripExpr(root.expression);
          if (is(root, res) || callee.name.text === 'json' && ts.isIdentifier(on) && (/^(Next)?Response$/.test(on.text) || via === 'hono' && is(on, fn.parameters[0]))) { answered.add(x); give(arg); }
        } else if (arg && ts.isIdentifier(callee) && (ts.isNewExpression(x) ? /^(Next)?Response$/.test(callee.text) : callee.text === 'json' && jsonHelper)) { answered.add(x); give(arg); }
        // The response given whole to other code: what that code answers with is not seen here.
        if (x.arguments?.some(a => is(stripExpr(a), res))) answers.open = true;
      }
      if (via === 'koa' && ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        // ctx.body = {...}, ctx.response.body = {...}
        const l = stripExpr(x.left);
        let on = ts.isPropertyAccessExpression(l) && l.name.text === 'body' ? stripExpr(l.expression) : null;
        if (on && ts.isPropertyAccessExpression(on) && on.name.text === 'response') on = stripExpr(on.expression);
        if (on && is(on, fn.parameters[0])) give(x.right);
      }
      if (ReturnAnswers.test(via) && (ts.isReturnStatement(x) ? !!x.expression && enclosingFunction(x) === fn : x === fn.body && !ts.isBlock(x)))
        returned.push(stripExpr(ts.isReturnStatement(x) ? x.expression! : x as ts.Expression));
      ts.forEachChild(x, visit);
    };
    visit(fn.body);
    for (const r of returned) if (!answered.has(r) && !is(r, res)) give(r);
    return { takes, answers };
  }

  /** A call read for one subclass is kept only when this repository answers it: the subclass may never send it (an action it does not offer). */
  private dropUnservedGuesses(): void {
    const served = new Set<string>();
    for (const e of this.facts.edges.values()) if (e.rel === 'serves_http') served.add(e.dst);
    const dropped = new Set<string>();
    for (const e of [...this.facts.edges.values()]) if (e.rel === 'calls_http' && e.attrs.for && !served.has(e.dst)) { this.facts.edges.delete(e.id); dropped.add(e.dst); }
    const used = new Set<string>();
    for (const e of this.facts.edges.values()) { used.add(e.src); used.add(e.dst); }
    for (const id of dropped) if (!used.has(id)) this.facts.entities.delete(id);
  }

  /** A call of a function that makes HTTP calls with an address from its parameters: those calls, read with these arguments. */
  private throughHelper(sf: ts.SourceFile, n: ts.CallExpression, nameNode: ts.Node, owner: string, test: boolean): void {
    const fn = this.fnOf(nameNode);
    const h = fn && this.helperOf(fn);
    if (!fn || !h) return;
    // Inside a helper that hands on an address of its own (post(path) calling send({ path })): recorded where that helper is called.
    for (let f = enclosingFunction(n); f; f = enclosingFunction(f))
      if (this.helperOf(f)?.inners.includes(n) && n.arguments.some(a => this.fromParams(f!, a, 0, AddressName))) return;
    for (const r of this.viaHelper(n, null, fn, h, 0)) this.recordSite(sf, n, owner, test, r.site, r.verb, (nameNode as ts.Identifier).text, r.inner);
  }

  private viaHelper(call: ts.CallExpression, env: Env | null, fn: ts.SignatureDeclaration, h: Helper, depth: number): { site: Site; verb: string | null; inner: ts.CallExpression }[] {
    if (depth > 4) return [];
    const inner = this.bind(fn, this.expandArgs(call.arguments, env));
    const verb = this.verbAt(call, env);
    const out: { site: Site; verb: string | null; inner: ts.CallExpression }[] = [];
    for (const c of h.inners) {
      const isf = c.getSourceFile();
      const site = this.httpSite(isf, c, inner, this.hints(isf, this.ws.projectOf(this.rel(isf))));
      if (site) { out.push({ site, verb, inner: c }); continue; }
      const nn = nameOf(c.expression);
      const f2 = nn ? this.fnOf(nn) : null;
      const h2 = f2 ? this.helperOf(f2) : null;
      if (f2 && h2) for (const r of this.viaHelper(c, inner, f2, h2, depth + 1)) out.push({ ...r, verb: r.verb ?? verb });
    }
    return out;
  }

  private helperOf(fn: ts.SignatureDeclaration): Helper | null {
    const known = this.helpers.get(fn);
    if (known !== undefined) return known;
    this.helpers.set(fn, null);
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (!body || fn.parameters.length === 0 || servesRequests(fn)) return null;
    const sf = fn.getSourceFile();
    if (!this.mayCallHttp(sf, 0)) return null;
    const hints = this.hints(sf, this.ws.projectOf(this.rel(sf)));
    const inners: ts.CallExpression[] = [];
    const visit = (x: ts.Node): void => {
      if (ts.isCallExpression(x)) {
        const site = this.httpSite(sf, x, null, hints);
        // Only an address with no fixed part of its own: '/users/' + id is a call made here, base + path is not.
        // Or no address found here, with options that come from the parameters ($.ajax({ ...options })).
        // `${base}/${path}`: a parameter named for an address makes a helper, whatever fixed part comes before it.
        // `${url}/System/Info` is a call made here, on a base address it is given.
        if (site) { if (site.url ? this.fromParams(fn, site.url.expr, 0) && (!this.hasPath(site.url.expr) || laterPieces(site.url.expr).some(p => this.fromParams(fn, p, 0, AddressName))) : x.arguments.some(a => this.fromParams(fn, a, 0))) inners.push(x); }
        else {
          const nn = nameOf(x.expression);
          const f2 = nn && (this.knownNames.has(nn.text) || this.handedOut.has(nn.text)) ? this.fnOf(nn) : null;
          if (f2 && f2 !== fn && x.arguments.some(a => this.fromParams(fn, a, 0)) && this.helperOf(f2)) inners.push(x);
        }
      }
      ts.forEachChild(x, visit);
    };
    visit(body);
    const h = inners.length > 0 ? { inners } : null;
    this.helpers.set(fn, h);
    return h;
  }

  /** Whether a file can hold an HTTP call, or calls one in a file it imports: a cheap test before a function is looked into. */
  private mayCallHttp(sf: ts.SourceFile, depth: number): boolean {
    const known = this.httpFiles.get(sf);
    if (known !== undefined) return known;
    this.httpFiles.set(sf, false);
    let may = /\bfetch\b|\baxios\b|HttpClient|\$fetch|\bky\b|\bgot\b|superagent|undici|useFetch|\$\.(ajax|get|post|getJSON)\b|jQuery\./.test(sf.text);
    if (!may && depth < 2)
      for (const { spec } of this.importsOf(sf).values()) {
        const to = spec.startsWith('.') || spec.startsWith('/') || this.resolve(spec, sf.fileName) ? this.resolve(spec, sf.fileName) : null;
        const tsf = to ? this.program.getSourceFile(to) : undefined;
        if (tsf && this.mayCallHttp(tsf, depth + 1)) { may = true; break; }
      }
    this.httpFiles.set(sf, may);
    return may;
  }

  private hasPath(url: ts.Expression): boolean {
    const v = this.evalVariants(url);
    return !!v && v.some(x => routes.callPath(x).path !== null);
  }

  /** Whether an expression is built from the parameters of a function, directly or through its local constants. */
  private fromParams(fn: ts.SignatureDeclaration, expr: ts.Node, depth: number, named?: RegExp): boolean {
    let found = false;
    const visit = (x: ts.Node): void => {
      if (found) return;
      // const created = await create({ name }): what comes back from a call is data, not an address built from the parameters.
      if (depth > 0 && ts.isAwaitExpression(x)) return;
      if (ts.isIdentifier(x)) {
        for (const d of this.declarations(x)) {
          if ((ts.isParameter(d) || ts.isBindingElement(d)) && paramOwner(d) === fn && (!named || ts.isIdentifier(d.name) && named.test(d.name.text))) { found = true; return; }
          if (depth < 3 && ts.isVariableDeclaration(d) && d.initializer && isInside(d, fn) && this.fromParams(fn, d.initializer, depth + 1, named)) { found = true; return; }
          // const { method, endpoint } = config: taken apart from a parameter.
          if (depth < 3 && ts.isBindingElement(d) && !paramOwner(d) && (!named || ts.isIdentifier(d.name) && named.test(d.name.text))) {
            let v: ts.Node = d;
            while (ts.isBindingElement(v) || ts.isObjectBindingPattern(v) || ts.isArrayBindingPattern(v)) v = v.parent;
            if (ts.isVariableDeclaration(v) && v.initializer && isInside(v, fn) && this.fromParams(fn, v.initializer, depth + 1)) { found = true; return; }
          }
        }
      }
      ts.forEachChild(x, visit);
    };
    visit(expr);
    return found;
  }

  /** The function a name stands for, when it is written in the repository. */
  private fnOf(nameNode: ts.Node): ts.SignatureDeclaration | null {
    const decls = [...this.declarations(nameNode)];
    // this.api.build(...) when the holder's type is not known to the checker (inject(X) with no packages installed).
    if (decls.length === 0 && ts.isIdentifier(nameNode) && ts.isPropertyAccessExpression(nameNode.parent) && nameNode.parent.name === nameNode)
      decls.push(...this.classOf(nameNode.parent.expression).flatMap(c => c.members.filter(m => m.name && ts.isIdentifier(m.name) && m.name.text === nameNode.text)));
    for (let i = 0; i < decls.length && i < 8; i++) {
      const d = decls[i];
      if ((ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) && d.body) return d;
      // const { del } = useApi(): the property of what useApi returns.
      if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && !d.dotDotDotToken) {
        const key = d.propertyName ?? d.name;
        if (ts.isIdentifier(key) || ts.isStringLiteral(key)) {
          try { decls.push(...(this.checker.getTypeAtLocation(d.parent).getProperty(key.text)?.declarations ?? [])); } catch { /* unresolved */ }
        }
        continue;
      }
      // return { del }: the local it names.
      if (ts.isShorthandPropertyAssignment(d)) { decls.push(...(this.checker.getShorthandAssignmentValueSymbol(d)?.declarations ?? [])); continue; }
      const init = (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer ? stripExpr(d.initializer) : null;
      const f = init && fnIn(init);
      if (f) return f;
    }
    return null;
  }

  /** The classes of the repository an object is made from: written as its type, new X(...) or inject(X). */
  private classOf(holder: ts.Expression): ts.ClassDeclaration[] {
    const e = stripExpr(holder);
    const nameNode = ts.isPropertyAccessExpression(e) ? e.name : ts.isIdentifier(e) ? e : null;
    const out: ts.ClassDeclaration[] = [];
    for (const d of nameNode ? this.declarations(nameNode) : []) {
      const type = (d as ts.ParameterDeclaration).type;
      const init = (d as ts.VariableDeclaration).initializer && stripExpr((d as ts.VariableDeclaration).initializer!);
      const made = type && ts.isTypeReferenceNode(type) ? type.typeName
        : init && ts.isNewExpression(init) ? init.expression
        : init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'inject' && init.arguments[0] ? init.arguments[0] : null;
      if (made) for (const c of this.declarations(made)) if (ts.isClassDeclaration(c)) out.push(c);
    }
    return out;
  }

  /** The parameters of a function for one call: positional, destructured from an object written at the call, or ...rest. */
  private bind(fn: ts.SignatureDeclaration, args: Arg[]): Env {
    const env: Env = new Map();
    fn.parameters.forEach((p, i) => {
      if (p.dotDotDotToken) { env.set(p, { expr: null, env: null, rest: args.slice(i) }); return; }
      const a = args[i];
      if (!ts.isObjectBindingPattern(p.name)) { env.set(p, a ? { expr: a.expr, env: a.env } : { expr: null, env: null, absent: true }); return; }
      const o = a ? this.objectOf(a.expr, a.env) : null;
      for (const el of p.name.elements) {
        if (el.dotDotDotToken) { env.set(el, o ? { expr: o.obj, env: o.env } : { expr: null, env: null }); continue; }
        const key = el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : null;
        const v = o && key ? prop(o.obj, key) : undefined;
        env.set(el, v ? { expr: v, env: o!.env } : { expr: null, env: null, absent: !a || (!!o && !o.obj.properties.some(ts.isSpreadAssignment)) });
      }
    });
    return env;
  }

  private expandArgs(args: readonly ts.Expression[], env: Env | null): Arg[] {
    const out: Arg[] = [];
    for (const a of args) {
      if (env && ts.isSpreadElement(a) && ts.isIdentifier(stripExpr(a.expression))) {
        const rest = this.declarations(stripExpr(a.expression)).map(d => env.get(d)?.rest).find(r => r);
        if (rest) { out.push(...rest); continue; }
      }
      out.push({ expr: a, env });
    }
    return out;
  }

  /** The method a call of a helper names: { method: 'POST' } or a verb given as a string. */
  private verbAt(call: ts.CallExpression, env: Env | null): string | null {
    for (const a of this.expandArgs(call.arguments, env)) {
      const o = this.objectOf(a.expr, a.env);
      if (o) {
        const m = prop(o.obj, 'method');
        const v = m ? this.evalString(m, 0, o.env) : null;
        if (v && /^[a-z]+$/i.test(v)) return v.toUpperCase();
        continue;
      }
      const s = this.evalString(a.expr, 0, a.env);
      if (s && /^(get|post|put|patch|delete|head|options)$/i.test(s)) return s.toUpperCase();
    }
    return null;
  }

  /** An object written out in the code that an expression stands for, with the bindings it is read in. */
  private objectOf(expr: ts.Expression, env: Env | null, depth = 0): { obj: ts.ObjectLiteralExpression; env: Env | null } | null {
    const e = stripExpr(expr);
    if (ts.isObjectLiteralExpression(e)) return { obj: e, env };
    if (depth > 4 || !ts.isIdentifier(e)) return null;
    const b = this.bound(e, env);
    if (b) return this.objectOf(b.expr, b.env, depth + 1);
    if (b === null) return null;
    for (const d of this.declarations(e))
      if (ts.isVariableDeclaration(d) && d.initializer && ts.isObjectLiteralExpression(stripExpr(d.initializer)))
        return { obj: stripExpr(d.initializer) as ts.ObjectLiteralExpression, env };
    return null;
  }

  /** What a name means in the bindings of a call: undefined when it is not bound, null when bound to nothing known. */
  private bound(e: ts.Expression, env: Env | null): { expr: ts.Expression; env: Env | null } | null | undefined {
    if (!env) return undefined;
    if (ts.isIdentifier(e)) {
      for (const d of this.declarations(e)) {
        const b = env.get(d);
        if (!b) continue;
        if (b.expr) return { expr: b.expr, env: b.env };
        if (b.absent && (ts.isParameter(d) || ts.isBindingElement(d)) && d.initializer) return { expr: d.initializer, env };
        return null;
      }
      // const { method = 'GET', version = 'v1' } = options || {}: options given by the caller, its value or the default.
      for (const d of this.declarations(e)) {
        if (!ts.isBindingElement(d) || d.dotDotDotToken || !ts.isObjectBindingPattern(d.parent) || !ts.isVariableDeclaration(d.parent.parent) || !d.parent.parent.initializer) continue;
        let from = stripExpr(d.parent.parent.initializer);
        if (ts.isBinaryExpression(from) && (from.operatorToken.kind === ts.SyntaxKind.BarBarToken || from.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) from = stripExpr(from.left);
        if (!ts.isIdentifier(from) || this.bound(from, env) === undefined) continue;
        const o = this.objectOf(from, env);
        const key = d.propertyName && ts.isIdentifier(d.propertyName) ? d.propertyName.text : ts.isIdentifier(d.name) ? d.name.text : null;
        const v = o && key ? prop(o.obj, key) : undefined;
        if (v) return { expr: v, env: o!.env };
        return d.initializer ? { expr: d.initializer, env } : null;
      }
      return undefined;
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(stripExpr(e.expression)) && this.bound(stripExpr(e.expression), env) !== undefined) {
      const o = this.objectOf(e.expression, env);
      if (!o) return this.staticOf(this.bound(stripExpr(e.expression), env), e.name.text);
      const v = prop(o.obj, e.name.text);
      return v ? { expr: v, env: o.env } : null;
    }
    return undefined;
  }

  /** A name the caller left out, with no default: undefined when the program runs. */
  private absent(e: ts.Expression, env: Env | null): boolean {
    const x = stripExpr(e);
    if (!env || !ts.isIdentifier(x)) return false;
    for (const d of this.declarations(x)) { const b = env.get(d); if (b) return !!b.absent && !(d as ts.ParameterDeclaration).initializer; }
    return false;
  }

  /** A let whose later writes only adjust it (url_ = url_.replace(...), url_ += query): its first value is the address. */
  private onlyAdjusted(d: ts.VariableDeclaration): boolean {
    if (!ts.isIdentifier(d.name) || !d.initializer) return false;
    const known = this.adjusted.get(d);
    if (known !== undefined) return known;
    const name = d.name.text;
    let scope: ts.Node = d;
    while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
    let ok = true;
    const visit = (x: ts.Node): void => {
      if (!ok) return;
      if (ts.isBinaryExpression(x) && ts.isIdentifier(x.left) && x.left.text === name && x.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && x.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          && this.declarations(x.left).includes(d)) {
        const r = stripExpr(x.right);
        const replace = ts.isCallExpression(r) && ts.isPropertyAccessExpression(r.expression) && r.expression.name.text === 'replace'
          && ts.isIdentifier(stripExpr(r.expression.expression)) && (stripExpr(r.expression.expression) as ts.Identifier).text === name;
        if (!(x.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken || (x.operatorToken.kind === ts.SyntaxKind.EqualsToken && replace))) ok = false;
      }
      ts.forEachChild(x, visit);
    };
    visit(scope);
    this.adjusted.set(d, ok);
    return ok;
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
          // const app = createApp(), createApp building the app and returning it
          const init = stripExpr(d.initializer);
          if (ts.isCallExpression(init)) {
            const callee = stripExpr(init.expression);
            const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
            const fn = nameNode && this.entityOf(nameNode);
            const built = fn ? this.returnsRouter.get(fn) : undefined;
            if (built) return this.routers.get(built) ?? null;
          }
        }
        if (ts.isBinaryExpression(d) || ts.isExpressionStatement(d) || ts.isExportAssignment(d) || ts.isPropertyAccessExpression(d)) {
          const x = this.exportsRouter.get(this.rel(d.getSourceFile()));
          if (x) return this.routers.get(x) ?? null;
        }
      }
      return null;
    }
    if (ts.isNewExpression(e) || ts.isCallExpression(e)) {
      const req = ts.isCallExpression(e) ? requireOf(e) : null;
      if (req) return this.routerOfModule(req, e.getSourceFile());
      // app.use(router.routes()) in Koa
      if (ts.isPropertyAccessExpression(e.expression) && (e.expression.name.text === 'routes' || e.expression.name.text === 'middleware') && (e.arguments?.length ?? 0) === 0)
        return this.routerOf(e.expression.expression);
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
      // apiApp.use(routes()), routes = require('./routes') exporting the function that makes the router.
      const imported = ts.isCallExpression(e) ? this.importedCallee(e.getSourceFile(), e) : null;
      const made = imported && this.exportedFn(imported.spec, e.getSourceFile().fileName, imported.name);
      const routerDecl = made ? this.returnsRouter.get(made) : undefined;
      if (routerDecl) return this.routers.get(routerDecl) ?? null;
    }
    return null;
  }

  private routerOfModule(spec: string, sf: ts.SourceFile | string, depth = 0): RouterInfo | null {
    const from = typeof sf === 'string' ? sf : sf.fileName;
    const target = this.resolve(spec, from);
    if (!target) return null;
    const decl = this.exportsRouter.get(this.sourceOf.get(target)!);
    if (decl) return this.routers.get(decl) ?? null;
    // A module that exports a function making the router: app.lazyUse('/admin/', require('./admin/app')).
    const fn = this.exportedFns.get(this.sourceOf.get(target)!)?.get('default');
    const made = fn ? this.returnsRouter.get(fn) : undefined;
    if (made) return this.routers.get(made) ?? null;
    const again = this.reexports.get(this.sourceOf.get(target)!);
    return again && depth < 4 ? this.routerOfModule(again, target, depth + 1) : null;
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
    // In a chain (new Hono().get(...).post(...)) each route is on the line of its own call.
    const file = this.rel(sf), line = this.line(sf, callee.name);
    // app.lazyUse('/admin/', require('./admin')): the app's own way to mount, counted only when what it mounts is a router.
    if (MountLike.test(name)) {
      if (!rest.some(a => this.routerOf(a))) return false;
      this.mount(router, rest, file, line, n);
      return true;
    }
    // app.param('id', load): Express runs it before every route whose path has :id. It is not laid on those routes, and that is said.
    if (name === 'param' && n.arguments.length >= 2 && ts.isStringLiteralLike(n.arguments[0]) && router.via === 'express') {
      this.facts.gap(`Express app.param('${n.arguments[0].text}', …): runs before every route with :${n.arguments[0].text} in its path; what it reads or checks is not added to those routes`, router.id, file, line);
      return false;
    }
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
      this.mount(router, rest, file, line, n);
      return true;
    }
    let verbs = [name];
    if (router.via === 'hono' && name === 'route' && rest.length >= 2) { this.mount(router, rest, file, line, n); return true; }
    if (router.via === 'fastify' && name === 'register' && this.autoload(sf, router, rest, file, line)) return true;
    if (router.via === 'fastify' && name === 'register') {
      const child = rest[0] && this.pluginParam(rest[0]);
      const info = child && this.routers.get(child);
      const opts = rest[1] && stripExpr(rest[1]);
      const prefix = opts && ts.isObjectLiteralExpression(opts) ? prop(opts, 'prefix') : undefined;
      if (info && info !== router) this.mounts.push({ parent: router.id, prefixes: prefix ? this.evalStrings(stripExpr(prefix)) ?? ['{}'] : [''], child: info.id, file, line });
      return true;
    }
    // fastify.route({ method: 'GET', url: '/orders', handler })
    if (router.via === 'fastify' && name === 'route' && rest[0] && ts.isObjectLiteralExpression(stripExpr(rest[0]))) {
      const o = stripExpr(rest[0]) as ts.ObjectLiteralExpression;
      const method = prop(o, 'method'), url = prop(o, 'url') ?? prop(o, 'path'), h = prop(o, 'handler');
      if (!method || !url) return true;
      verbs = (this.evalStrings(stripExpr(method)) ?? ['all']).map(v => v.toLowerCase());
      pathArg = url;
      rest = h ? [h] : [];
    } else if (router.via === 'hono' && name === 'openapi' && rest.length >= 2) {
      // app.openapi(createRoute({ method: 'get', path: '/tasks/{id}' }), handler), @hono/zod-openapi
      const cfg = this.routeConfig(rest[0], 0);
      const method = cfg && prop(cfg, 'method'), url = cfg && prop(cfg, 'path');
      if (!method || !url) { this.facts.gap('route path worked out when the program runs', owner, file, line); return true; }
      verbs = (this.evalStrings(stripExpr(method)) ?? ['all']).map(v => v.toLowerCase());
      pathArg = url;
      rest = rest.slice(1);
    } else if (router.via === 'hono' && name === 'on' && rest.length >= 3) {
      // app.on('PURGE', '/cache', h) and app.on(['GET', 'POST'], '/x', h)
      verbs = (this.evalStrings(stripExpr(rest[0])) ?? ['all']).map(v => v.toLowerCase());
      pathArg = rest[1];
      rest = rest.slice(2);
    } else {
      if (name === 'route' || name === 'on' || name === 'register' || name === 'openapi') return true;
      if (!Verbs.includes(name) && !(name === 'del' && router.via === 'koa')) return false;
      if (!viaRoute) {
        if (name === 'get' && rest.length === 1) return true; // app.get('setting'): a setting, not a route
        // router.get('user', '/users/:id', h): a koa-router route with a name
        const named = router.via === 'koa' && rest.length >= 3 && (ts.isStringLiteralLike(stripExpr(rest[1])) || ts.isTemplateExpression(stripExpr(rest[1])));
        pathArg = rest[named ? 1 : 0];
        rest = rest.slice(named ? 2 : 1);
      }
    }
    if (!pathArg) return true;
    paths = this.evalStrings(stripExpr(pathArg));
    if (!paths) {
      this.facts.gap(ts.isRegularExpressionLiteral(stripExpr(pathArg)) ? 'route given as a regular expression: not read' : 'route path worked out when the program runs', owner, file, line);
      return true;
    }
    // The handler is the last function, unless that is a named step that only sends what the route's own inline code
    // made before it (router.delete('/:pk', asyncHandler(async (req, res, next) => { ...; next(); }), respond)).
    let end = rest.length;
    if (end > 1 && !handlerFunction(rest[end - 1])) {
      const own = rest.slice(0, end - 1).map(h => handlerFunction(h)).map((fn, i) => fn && passesOn(fn) ? i : -1).filter(i => i >= 0);
      if (own.length > 0) end = own[own.length - 1] + 1;
    }
    const handlers = rest.slice(0, end);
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
    // Fastify takes route options before the handler: they are not middleware.
    const mw = handlers.slice(0, -1).filter(h => !ts.isObjectLiteralExpression(stripExpr(h)));
    const middleware = mw.map(h => stripExpr(h).getText(sf).replace(/\s+/g, ' ').slice(0, 60));
    for (const verb of verbs) this.pending.push({ router: router.id, verb, paths, handler, handlerText, middleware, file, line, test, mw });
    return true;
  }

  /**
   * A call of a member chosen by a value. On a router it registers a route: app[t.method](t.path, t.h) in a loop over
   * a list written in the code gives one route for each item. On an object written in the code it may run any of
   * the functions the object holds. What cannot be worked out is said as a gap, never left out in silence.
   */
  private computedCall(sf: ts.SourceFile, n: ts.CallExpression, callee: ts.ElementAccessExpression, owner: string, file: string, line: number, test: boolean): void {
    const key = callee.argumentExpression;
    const loop = this.loopItems(n);
    const envs: (Env | null)[] = loop ? loop.items.map(item => new Map<ts.Node, Binding>([[loop.decl, { expr: item, env: null }]])) : [null];
    const router = this.routers.size > 0 ? this.routerOf(callee.expression) : null;
    if (router) {
      let missed = false, mounts = false;
      for (const env of envs) {
        const verb = this.evalString(key, 0, env)?.toLowerCase() ?? null;
        if (verb === null || verb.includes('{}')) { missed = true; continue; }
        if (verb === 'use' || MountLike.test(verb)) { mounts = true; continue; }
        if (!Verbs.includes(verb) && !(verb === 'del' && router.via === 'koa')) continue;
        if (verb === 'get' && n.arguments.length === 1) continue;
        const path = n.arguments[0] ? this.evalString(n.arguments[0], 0, env) : null;
        if (path === null) { missed = true; continue; }
        const rest = [...n.arguments].slice(1);
        let last: ts.Expression | undefined = rest[rest.length - 1];
        const lx = last && stripExpr(last);
        const b = lx && env && (ts.isIdentifier(lx) || ts.isPropertyAccessExpression(lx)) ? this.bound(lx, env) : undefined;
        if (b) last = b.expr;
        let handler = owner, handlerText: string | null = null;
        if (last) {
          const fn = handlerFunction(last);
          const id = fn ? this.declToId.get(fn) ?? this.bodyToId.get(fn) : this.handlerEntity(last);
          if (id) handler = id; else handlerText = last.getText(last.getSourceFile()).slice(0, 80);
        }
        const mw = rest.slice(0, -1).filter(h => !ts.isObjectLiteralExpression(stripExpr(h)));
        this.pending.push({ router: router.id, verb, paths: [path], handler, handlerText, middleware: mw.map(h => stripExpr(h).getText(sf).replace(/\s+/g, ' ').slice(0, 60)), file, line, test, mw });
      }
      if (missed) this.facts.gap('route registered under a method or path worked out when the program runs: not listed', owner, file, line, maskCode(n.getText(sf)).replace(/\s+/g, ' ').slice(0, 80));
      if (mounts) this.facts.gap('router mounted by a member name worked out when the program runs: what it mounts is not followed', owner, file, line);
      return;
    }
    // handlers[kind](payload), handlers an object written in the code: the function under that name, or any of them.
    const o = this.objectOf(callee.expression, null);
    if (!o) {
      // A member of something of the repository, by a name only known when it runs: said, since a "nothing calls it" would be wrong.
      const recv = stripExpr(callee.expression);
      const k = stripExpr(key);
      if (ts.isNumericLiteral(k) || this.globalObject(recv)) return;
      let own = recv.kind === ts.SyntaxKind.ThisKeyword;
      try { own ||= (this.checker.getTypeAtLocation(recv).getSymbol()?.declarations ?? []).some(d => this.declToId.has(d) || this.sourceOf.has(d.getSourceFile().fileName) && (ts.isClassLike(d) || ts.isInterfaceDeclaration(d) || ts.isObjectLiteralExpression(d))); } catch { /* not known */ }
      if (own) this.facts.gap('call of a member chosen by a name worked out when the program runs: what it runs is not followed', owner, file, line, maskCode(callee.getText(sf)).replace(/\s+/g, ' ').slice(0, 60));
      return;
    }
    const names = new Set(envs.map(env => this.evalString(key, 0, env)).filter((v): v is string => v !== null && !v.includes('{}')));
    const exact = names.size > 0 && names.size === envs.length;
    let made = 0;
    for (const p of o.obj.properties) {
      const pn = (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isShorthandPropertyAssignment(p)) && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null;
      if (pn === null || exact && !names.has(pn)) continue;
      const v = ts.isPropertyAssignment(p) ? stripExpr(p.initializer) : null;
      const id = ts.isMethodDeclaration(p) ? this.declToId.get(p) ?? this.bodyToId.get(p)
        : ts.isShorthandPropertyAssignment(p) ? this.entityOf(p.name)
        : v && isFunction(v) ? this.declToId.get(v) ?? this.bodyToId.get(v) ?? this.declToId.get(p)
        : v && (ts.isIdentifier(v) || ts.isPropertyAccessExpression(v)) ? this.entityOf(ts.isPropertyAccessExpression(v) ? v.name : v) : null;
      const kind = id ? this.facts.entities.get(id)?.kind : null;
      if (!id || id === owner || kind !== 'function' && kind !== 'method') continue;
      const one = exact && names.size === 1;
      const e = this.facts.edge(owner, 'calls', id, file, line, one ? 'parsed' : 'inferred');
      if (!one) Object.assign(e.attrs, { possible: true, rule: 'call.member-by-name', via: `${maskCode(callee.getText(sf)).replace(/\s+/g, ' ').slice(0, 60)}: the member is chosen when the program runs, and this is one it can be` });
      made++;
    }
    if (made === 0 && !exact) this.facts.gap('call of a member chosen by a name worked out when the program runs: what it runs is not followed', owner, file, line, maskCode(callee.getText(sf)).replace(/\s+/g, ' ').slice(0, 60));
  }

  private mount(router: RouterInfo, args: ts.Expression[], file: string, line: number, at?: ts.Node): void {
    // app.use(mount('/api', api)): koa-mount hands on the prefix and the app.
    const only = args.length === 1 ? stripExpr(args[0]) : null;
    if (only && ts.isCallExpression(only) && ts.isIdentifier(only.expression) && this.importsOf(only.getSourceFile()).get(only.expression.text)?.spec === 'koa-mount') {
      this.mount(router, [...only.arguments], file, line, at);
      return;
    }
    let prefixes = [''];
    let rest = args;
    if (rest[0] && !this.routerOf(rest[0]) && !handlerFunction(rest[0])) {
      const p = this.evalStrings(stripExpr(rest[0]));
      if (p) { prefixes = p; rest = rest.slice(1); }
      else if (ts.isStringLiteralLike(rest[0]) || ts.isTemplateExpression(rest[0]) || this.isString(rest[0])) { prefixes = ['{}']; rest = rest.slice(1); }
    }
    for (const a of rest) {
      // app.use(lusca.csrf()), app.use(limiter): a check every route registered after it goes through.
      const check = !this.routerOf(a) ? this.appCheck(a) : null;
      if (check) this.appUses.push({ router: router.id, prefixes, mw: a, text: check, file, line });
      // for (const r of routers) app.route('/', r), routers a list written in the code: each one is mounted.
      const x = stripExpr(a);
      const loop = at && ts.isIdentifier(x) ? this.loopItems(at) : null;
      for (const c of loop && loop.param === (x as ts.Identifier).text ? loop.items : [a]) {
        const child = this.routerOf(c);
        if (child && child !== router) this.mounts.push({ parent: router.id, prefixes, child: child.id, file, line });
      }
    }
  }

  /**
   * Middleware given to app.use that checks requests: CSRF tokens, rate limits, authentication. Its name as written
   * (lusca.csrf(), limiter); an inline function by the check it calls, said to skip some paths when it has an if.
   */
  private appCheck(a: ts.Expression): string | null {
    const Check = /csrf|xsrf|rate.?limit|limiter|slow.?down|throttl|auth|jwt|guard|protect|require|verif|permission|acl|captcha|api.?key/i;
    const x = stripExpr(a);
    // Headers set on the answer (helmet, lusca.xssProtection, cors) do not check the request.
    if (/xss|helmet|cors|hsts|nosniff|frameguard/i.test(x.getText())) return null;
    const fn = ts.isArrowFunction(x) || ts.isFunctionExpression(x) ? x : null;
    if (fn) {
      let found: string | null = null, branches = false;
      const visit = (n: ts.Node): void => {
        if (ts.isIfStatement(n) || ts.isConditionalExpression(n)) branches = true;
        if (!found && ts.isCallExpression(n)) { const t = stripExpr(n.expression).getText().replace(/\s+/g, ' '); if (Check.test(t) && !/^(req|res|next)\b/.test(t)) found = t.endsWith(')') ? t : `${t}()`; }
        ts.forEachChild(n, visit);
      };
      visit(fn.body);
      return found ? `${(found as string).slice(0, 60)}${branches ? ' (not on every path)' : ''}` : null;
    }
    // const limiter = rateLimit({ ... }): named by the variable and by what made it.
    if (ts.isIdentifier(x)) {
      const init = this.declarations(x).map(d => ts.isVariableDeclaration(d) ? d.initializer : undefined).find(i => i);
      const made = init && stripExpr(init);
      const by = made && ts.isCallExpression(made) ? stripExpr(made.expression).getText() : '';
      if (by && !/^require$/.test(by) && Check.test(by)) return `${x.text} (${by})`.slice(0, 60);
    }
    const text = x.getText().replace(/\s+/g, ' ');
    return Check.test(text) && !/^require\(/.test(text) ? text.slice(0, 60) : null;
  }

  /** loopItems, when the items are objects written out in the code. */
  private loopObjects(n: ts.Node): { param: string; decl: ts.Node; items: ts.ObjectLiteralExpression[] } | null {
    const loop = this.loopItems(n);
    const items = loop?.items.filter(ts.isObjectLiteralExpression) ?? [];
    return loop && items.length > 0 ? { param: loop.param, decl: loop.decl, items } : null;
  }

  /** For code inside list.forEach(x => ...) or for (const x of list), list written out in the code: x and the items of the list. */
  private loopItems(n: ts.Node): { param: string; decl: ts.Node; items: ts.Expression[] } | null {
    for (let p: ts.Node | undefined = n.parent; p && !ts.isSourceFile(p); p = p.parent) {
      if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer)) {
        const d = p.initializer.declarations[0];
        const items = d && ts.isIdentifier(d.name) ? this.arrayItems(p.expression, 0) : null;
        return items ? { param: (d.name as ts.Identifier).text, decl: d, items } : null;
      }
      if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
        const call = p.parent;
        const first = p.parameters[0];
        if (!first || !ts.isIdentifier(first.name) || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !['forEach', 'map', 'filter', 'some', 'every'].includes(call.expression.name.text)) return null;
        const items = this.arrayItems(call.expression.expression, 0);
        return items ? { param: first.name.text, decl: first, items } : null;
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
      if (kind === 'function' || kind === 'method') return id;
      return ts.isPropertyAccessExpression(e) ? this.controllerMethod(e) : null;
    }
    if (ts.isCallExpression(e) && e.arguments.length > 0) {
      // controller.list.bind(controller)
      if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'bind') return this.handlerEntity(e.expression.expression);
      return this.handlerEntity(e.arguments[e.arguments.length - 1]);
    }
    return null;
  }

  /** api.posts.destroy, where api.posts is a getter returning pipeline(require('./posts')) of a package that is not installed:
   *  the member of the controller object, or the query function of an object it holds ({ permissions, query(frame) {} }). */
  private controllerMethod(e: ts.PropertyAccessExpression): string | null {
    const obj = this.objectFollow(e.expression, 0);
    let v = obj ? this.memberOf(obj, e.name.text) : null;
    if (v && ts.isObjectLiteralExpression(v)) v = this.memberOf(v, 'query') ?? this.memberOf(v, 'handler') ?? this.memberOf(v, 'handle');
    if (!v || !(isFunction(v) || ts.isMethodDeclaration(v))) return null;
    const id = this.declToId.get(v) ?? this.bodyToId.get(v);
    const kind = id ? this.facts.entities.get(id)?.kind : null;
    return kind === 'function' || kind === 'method' ? id! : null;
  }

  /** A property of an object literal: a method, a function or value it holds, or what its getter returns. */
  private memberOf(o: ts.ObjectLiteralExpression, name: string): ts.Node | null {
    for (const p of o.properties) {
      if (!p.name || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || p.name.text !== name) continue;
      if (ts.isMethodDeclaration(p)) return p;
      if (ts.isPropertyAssignment(p)) return stripExpr(p.initializer);
      if (ts.isGetAccessorDeclaration(p)) { const r = p.body?.statements.find(ts.isReturnStatement); return r?.expression ? stripExpr(r.expression) : null; }
    }
    return null;
  }

  /** The object literal an expression stands for: through names, properties, getters, require() and module.exports, and a call
   *  of a package that is not installed which is handed the object (apiFramework.pipeline(require('./posts'), utils)). */
  private objectFollow(e: ts.Node, depth: number): ts.ObjectLiteralExpression | null {
    if (depth > 8 || !ts.isExpression(e as ts.Node)) return null;
    const x = stripExpr(e as ts.Expression);
    if (ts.isObjectLiteralExpression(x)) return x;
    if (ts.isCallExpression(x)) {
      const callee = stripExpr(x.expression);
      if (ts.isIdentifier(callee) && callee.text === 'require' && x.arguments[0] && ts.isStringLiteralLike(x.arguments[0])) {
        const file = this.resolve(x.arguments[0].text, x.getSourceFile().fileName);
        const sf = file ? this.program.getSourceFile(file) : undefined;
        for (const st of sf?.statements ?? [])
          if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^module\.exports$/.test(st.expression.left.getText()))
            return this.objectFollow(st.expression.right, depth + 1);
        return null;
      }
      const root = ts.isPropertyAccessExpression(callee) ? stripExpr(callee.expression) : callee;
      const spec = ts.isIdentifier(root) ? this.importsOf(x.getSourceFile()).get(root.text)?.spec : undefined;
      return spec && !spec.startsWith('.') && x.arguments[0] ? this.objectFollow(x.arguments[0], depth + 1) : null;
    }
    if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x)) {
      for (const d of this.declarations(ts.isPropertyAccessExpression(x) ? x.name : x)) {
        const init = ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) ? d.initializer
          : ts.isGetAccessorDeclaration(d) ? d.body?.statements.find(ts.isReturnStatement)?.expression
          : ts.isPropertyAccessExpression(d) && ts.isBinaryExpression(d.parent) && d.parent.left === d ? d.parent.right
          : ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && ts.isVariableDeclaration(d.parent.parent) && d.parent.parent.initializer ? d.parent.parent.initializer : undefined;
        if (!init) continue;
        if (ts.isBindingElement(d)) {
          const from = this.objectFollow(init, depth + 1);
          const key = d.propertyName && ts.isIdentifier(d.propertyName) ? d.propertyName.text : ts.isIdentifier(d.name) ? d.name.text : '';
          const m = from ? this.memberOf(from, key) : null;
          if (m) return this.objectFollow(m, depth + 1);
          continue;
        }
        const o = this.objectFollow(init, depth + 1);
        if (o) return o;
      }
      if (ts.isPropertyAccessExpression(x)) {
        // require('./api').endpoints, where the module sets module.exports.endpoints = ...
        const req = stripExpr(x.expression);
        if (ts.isCallExpression(req) && ts.isIdentifier(req.expression) && req.expression.text === 'require' && req.arguments[0] && ts.isStringLiteralLike(req.arguments[0])) {
          const file = this.resolve(req.arguments[0].text, req.getSourceFile().fileName);
          for (const st of (file ? this.program.getSourceFile(file) : undefined)?.statements ?? [])
            if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
                && new RegExp(`^(module\\.)?exports\\.${x.name.text}$`).test(st.expression.left.getText()))
              return this.objectFollow(st.expression.right, depth + 1);
        }
        const from = this.objectFollow(x.expression, depth + 1);
        const m = from ? this.memberOf(from, x.name.text) : null;
        return m ? this.objectFollow(m, depth + 1) : null;
      }
    }
    return null;
  }

  private prefixes(router: string, seen: Set<string> = new Set()): { path: string; exact: boolean; viaInferred: boolean }[] {
    const info = this.routersById.get(router);
    if (seen.has(router)) return [{ path: '', exact: false, viaInferred: true }];
    seen.add(router);
    const own = info?.own ?? [''];
    const parents = this.mounts.filter(m => m.child === router);
    if (parents.length === 0) return own.map(o => ({ path: o, exact: info?.kind === 'app' && !o.includes('{}'), viaInferred: false }));
    const out: { path: string; exact: boolean; viaInferred: boolean }[] = [];
    for (const m of parents)
      for (const p of this.prefixes(m.parent, new Set(seen)))
        for (const x of m.prefixes)
          for (const o of own) out.push({ path: routes.join(p.path, x, o), exact: p.exact && x !== '{}' && !o.includes('{}'), viaInferred: p.viaInferred });
    return out;
  }

  /** The code a route's middleware runs: a function of the repository, what a factory of it makes (auth('manageUsers')), or a Passport strategy. */
  private middlewareRuns(m: ts.Expression, depth = 0): string[] {
    const x = stripExpr(m);
    if (depth > 2) return [];
    if (ts.isArrayLiteralExpression(x)) return x.elements.flatMap(e => this.middlewareRuns(e, depth + 1));
    if (ts.isCallExpression(x)) {
      const names = this.passportNames(x);
      if (names) return this.passportStrategy(names);
      const callee = stripExpr(x.expression);
      const nn = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
      const id = nn ? this.entityOf(nn) : null;
      return id && this.facts.entities.get(id)?.kind !== 'external' ? [id] : [];
    }
    const nn = ts.isPropertyAccessExpression(x) ? x.name : ts.isIdentifier(x) ? x : null;
    const id = nn ? this.entityOf(nn) : null;
    return id ? [id] : [];
  }

  /** passport.authenticate('jwt', ...) or (['jwt', 'anonymous']): the strategy names, when passport is the package's. */
  private passportNames(n: ts.CallExpression): string[] | null {
    const callee = stripExpr(n.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'authenticate' || !ts.isIdentifier(stripExpr(callee.expression))) return null;
    const holder = stripExpr(callee.expression) as ts.Identifier;
    if (this.importsOf(n.getSourceFile()).get(holder.text)?.spec !== 'passport') return null;
    const a = n.arguments[0] && stripExpr(n.arguments[0]);
    return !a ? [] : ts.isStringLiteralLike(a) ? [a.text] : ts.isArrayLiteralExpression(a) ? a.elements.map(stripExpr).filter(ts.isStringLiteralLike).map(e => e.text) : [];
  }

  /** passport.use('local', new LocalStrategy(opts, verify)) or passport.use(jwtStrategy): the verify functions by strategy name. */
  private passportStrategy(names: string[]): string[] {
    if (!this.expressStrategies) {
      const found = new Map<string, string[]>();
      for (const sf of this.program.getSourceFiles()) {
        if (sf.isDeclarationFile || !/\.use\s*\(/.test(sf.text) || !/passport/.test(sf.text)) continue;
        const imports = this.importsOf(sf);
        const visit = (n: ts.Node): void => {
          ts.forEachChild(n, visit);
          if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || n.expression.name.text !== 'use' || !ts.isIdentifier(stripExpr(n.expression.expression))) return;
          if (imports.get((stripExpr(n.expression.expression) as ts.Identifier).text)?.spec !== 'passport') return;
          const given = n.arguments.length > 1 && ts.isStringLiteralLike(stripExpr(n.arguments[0])) ? (stripExpr(n.arguments[0]) as ts.StringLiteral).text : null;
          let made = n.arguments[n.arguments.length - 1] && stripExpr(n.arguments[n.arguments.length - 1]);
          if (made && ts.isIdentifier(made)) { const d = this.declarations(made).find(ts.isVariableDeclaration); made = d?.initializer ? stripExpr(d.initializer) : made; }
          if (!made || !ts.isNewExpression(made) || !ts.isIdentifier(stripExpr(made.expression))) return;
          const cls = stripExpr(made.expression) as ts.Identifier;
          const spec = this.importsOf(made.getSourceFile()).get(cls.text)?.spec;
          const name = given ?? (spec ? PassportNames[spec] : undefined);
          const verify = made.arguments?.length ? stripExpr(made.arguments[made.arguments.length - 1]) : null;
          if (!name || !verify) return;
          const fn = isFunction(verify) ? verify : ts.isIdentifier(verify) ? this.fnOf(verify) : null;
          const id = fn ? this.declToId.get(fn) ?? this.bodyToId.get(fn) ?? (ts.isIdentifier(verify) ? this.entityOf(verify) : null) : null;
          if (!id) return;
          found.set(name, [...new Set([...(found.get(name) ?? []), id])]);
          // { secretOrKey: process.env.JWT_SECRET }: the settings the strategy is made with are read for its check.
          const msf = made.getSourceFile(), file = this.rel(msf);
          for (const o of made.arguments!.slice(0, -1)) {
            const from = this.line(msf, o), to = this.endLine(msf, o);
            for (const e of [...this.facts.edges.values()])
              if (e.rel === 'reads_config' && e.file === file && e.line !== null && e.line >= from && e.line <= to && e.src !== id) this.facts.edge(id, 'reads_config', e.dst, file, e.line);
          }
        };
        visit(sf);
      }
      this.expressStrategies = found;
    }
    return names.flatMap(n => this.expressStrategies!.get(n) ?? []);
  }

  /** The rules a route's middleware checks the request against: validate(userValidation.createUser) with Joi, zod or yup
   *  schemas, celebrate({ [Segments.BODY]: ... }), or express-validator's body('email').isEmail(). */
  private validationOf(m: ts.Expression): Validated[] {
    const x = stripExpr(m);
    const sf = x.getSourceFile();
    if (ts.isArrayLiteralExpression(x)) {
      const byPart = new Map<string, string[]>();
      for (const e of x.elements) for (const [part, rule] of this.expressValidator(stripExpr(e))) byPart.set(part, [...(byPart.get(part) ?? []), rule]);
      return [...byPart].map(([part, rules]) => ({ part, dto: 'express-validator', rules, file: this.rel(sf), line: this.line(sf, x), piped: true, by: 'express-validator' }));
    }
    const ev = this.expressValidator(x);
    if (ev.length > 0) return [{ part: ev[0][0], dto: 'express-validator', rules: ev.map(r => r[1]), file: this.rel(sf), line: this.line(sf, x), piped: true, by: 'express-validator' }];
    if (!ts.isCallExpression(x) || x.arguments.length !== 1) return [];
    const arg = stripExpr(x.arguments[0]);
    const named = arg.getText(sf).replace(/\s+/g, ' ').slice(0, 60);
    const by = stripExpr(x.expression).getText(sf).replace(/\s+/g, ' ').slice(0, 40);
    const root = this.schemaRules(arg);
    if (root) return [{ part: 'body', dto: named, rules: root.rules, file: root.file, line: root.line, piped: true, by }];
    const o = this.objectAt(arg);
    if (!o) return [];
    const out: Validated[] = [];
    for (const p of o.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const key = ts.isComputedPropertyName(p.name) ? p.name.expression.getText().replace(/^Segments\./, '').toLowerCase() : p.name.getText().replace(/['"]/g, '');
      if (!/^(body|query|params|headers|cookies)$/.test(key)) continue;
      const r = this.schemaRules(p.initializer);
      if (r) out.push({ part: key === 'params' ? 'path' : key, dto: named, rules: r.rules, file: r.file, line: r.line, piped: true, by });
    }
    return out;
  }

  /** schema.parse(req.body), schema.safeParse(body), or a schema handed to a helper that checks it: parseRequest(request, createWebsiteRequestSchema). */
  private bodySchema(sf: ts.SourceFile, n: ts.CallExpression, owner: string): void {
    if (owner.startsWith('js:module:') || n.arguments.length === 0) return;
    const callee = stripExpr(n.expression);
    const add = (schema: ts.Expression, by: string, from: ts.Expression | null) => {
      const r = this.schemaRules(schema);
      if (!r) return;
      const said = from ? stripExpr(from).getText(sf) : '';
      const part = /\b(params|param)\b/.test(said) ? 'path' : /\b(query|searchParams)\b/.test(said) ? 'query' : /\bbody\b|\bjson\(\)/.test(said) ? 'body' : '';
      const list = this.bodyChecks.get(owner) ?? [];
      const dto = stripExpr(schema).getText(sf).replace(/\s+/g, ' ').slice(0, 60);
      if (!list.some(v => v.dto === dto)) list.push({ part, dto, rules: r.rules, file: r.file, line: r.line, piped: true, by });
      this.bodyChecks.set(owner, list);
    };
    if (ts.isPropertyAccessExpression(callee) && /^(parse|safeParse|parseAsync|safeParseAsync|validate|validateSync|validateAsync)$/.test(callee.name.text)) {
      const on = stripExpr(callee.expression);
      if (ts.isIdentifier(on) || ts.isPropertyAccessExpression(on)) add(on, `${on.getText(sf).slice(0, 40)}.${callee.name.text}`, n.arguments[0]);
      return;
    }
    const by = callee.getText(sf).replace(/\s+/g, ' ').slice(0, 40);
    for (const a of n.arguments) {
      const x = stripExpr(a);
      if ((ts.isIdentifier(x) || ts.isPropertyAccessExpression(x)) && /schema/i.test(x.getText(sf))) add(x, by, null);
    }
  }

  /** An object literal a name or a property leads to: userValidation.createUser, through modules and module.exports. */
  private objectAt(e: ts.Expression, depth = 0): ts.ObjectLiteralExpression | null {
    const x = stripExpr(e);
    if (ts.isObjectLiteralExpression(x)) return x;
    if (depth > 4) return null;
    const nn = ts.isPropertyAccessExpression(x) ? x.name : ts.isIdentifier(x) ? x : null;
    if (!nn) return null;
    for (const d of this.declarations(nn)) {
      const init = ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) ? d.initializer : ts.isShorthandPropertyAssignment(d) ? d.name : ts.isBinaryExpression(d) ? d.right : ts.isPropertyAccessExpression(d) && ts.isBinaryExpression(d.parent) ? d.parent.right : undefined;
      if (init && init !== x) { const o = this.objectAt(init, depth + 1); if (o) return o; }
    }
    return null;
  }

  /** Joi.object().keys({ email: Joi.string().required().email() }), z.object({...}), yup.object().shape({...}): each field's rules. */
  private schemaRules(e: ts.Expression, depth = 0): { rules: string[]; file: string; line: number } | null {
    let x = stripExpr(e);
    if (depth > 4) return null;
    if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x) && !ts.isCallExpression(x.parent)) {
      for (const d of this.declarations(ts.isPropertyAccessExpression(x) ? x.name : x))
        if (ts.isVariableDeclaration(d) && d.initializer) { const r = this.schemaRules(d.initializer, depth + 1); if (r) return r; }
      return null;
    }
    // Walk the chain down to its first call: Joi.object().keys({...}).unknown() -> the object given to keys or object.
    let fields: ts.ObjectLiteralExpression | null = null;
    while (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) {
      const name = x.expression.name.text;
      const a = x.arguments[0] && stripExpr(x.arguments[0]);
      if (/^(object|keys|shape|strictObject|extend)$/.test(name) && a && ts.isObjectLiteralExpression(a)) fields = a;
      const below = stripExpr(x.expression.expression);
      if (!ts.isCallExpression(below)) {
        const lib = ts.isIdentifier(below) ? below.text : '';
        const spec = this.importsOf(x.getSourceFile()).get(lib)?.spec ?? '';
        if (!fields || !(/^(joi|@hapi\/joi|zod|yup|celebrate)$/.test(spec) || /^(Joi|z|yup)$/.test(lib))) return null;
        break;
      }
      x = below;
    }
    if (!fields) return null;
    const rules: string[] = [];
    for (const p of fields.properties) {
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
      const words = ts.isPropertyAssignment(p) ? chainWords(p.initializer) : [];
      rules.push(`${p.name.getText().replace(/['"]/g, '')}${words.length > 0 ? `: ${words.join(', ')}` : ''}`);
    }
    const sf = fields.getSourceFile();
    return rules.length > 0 ? { rules, file: this.rel(sf), line: this.line(sf, fields) } : null;
  }

  /** body('email').isEmail().normalizeEmail() of express-validator: [part, 'email: isEmail, normalizeEmail']. */
  private expressValidator(x: ts.Expression): [string, string][] {
    const words: string[] = [];
    let c = x;
    while (ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression)) { words.unshift(c.expression.name.text); c = stripExpr(c.expression.expression); }
    if (!ts.isCallExpression(c) || !ts.isIdentifier(c.expression) || !/^(body|query|param|check|header|cookie)$/.test(c.expression.text)) return [];
    if (this.importsOf(c.getSourceFile()).get(c.expression.text)?.spec !== 'express-validator') return [];
    const field = c.arguments[0] && ts.isStringLiteralLike(stripExpr(c.arguments[0])) ? (stripExpr(c.arguments[0]) as ts.StringLiteral).text : '?';
    const part = c.expression.text === 'param' ? 'path' : c.expression.text === 'check' ? 'request' : c.expression.text;
    const kept = words.filter(w => !/^(withMessage|bail|optional|trim|escape|if|custom)$/.test(w) || w === 'custom');
    return [[part, `${field}: ${kept.join(', ')}`]];
  }

  private finishExpress(): void {
    const unmounted = new Set<string>();
    for (const r of this.pending) {
      for (const pre of this.prefixes(r.router)) {
        if (!pre.exact) unmounted.add(r.router);
        for (const p of r.paths) {
          const path = routes.join(pre.path, p);
          const verb = r.verb === 'all' ? 'ANY' : r.verb === 'del' ? 'DELETE' : r.verb.toUpperCase();
          const edge = this.serve(r.handler, verb, path, r.file, r.line, this.routersById.get(r.router)?.via ?? 'express', !pre.exact, r.test);
          // express-validator's chains are said as the rules they check, not as middleware.
          const app = this.appChecks(r, path);
          const shown = [...app.map(u => u.text), ...r.middleware.filter((_, i) => !this.validationOf(r.mw[i]).some(v => v.by === 'express-validator'))];
          if (edge && shown.length > 0) edge.attrs.middleware = shown;
          if (edge && app.length > 0) edge.attrs.middleware_at = Object.fromEntries(app.map(u => [u.text, [u.file, u.line]]));
          if (edge && r.handlerText) edge.attrs.handler_text = r.handlerText;
          const checked = r.mw.flatMap(m => this.validationOf(m));
          if (edge && checked.length > 0) edge.attrs.validates = checked;
        }
      }
      // The middleware's own code runs before the handler: what it reads and refuses is part of the route.
      if (!r.handlerText) for (const u of new Set(r.paths.flatMap(p => this.prefixes(r.router).flatMap(pre => this.appChecks(r, routes.join(pre.path, p))))))
        for (const run of this.middlewareRuns(u.mw)) if (run !== r.handler) this.before(r.handler, run, u.mw, 'express.app-middleware', r.file, r.line).from = u.text;
      if (!r.handlerText) r.mw.forEach((m, i) => {
        for (const run of this.middlewareRuns(m)) if (run !== r.handler) this.before(r.handler, run, m, 'express.route-middleware', r.file, r.line).from = r.middleware[i];
      });
    }
    // passport.authenticate('jwt') inside a function: the strategy's verify function runs.
    for (const a of this.passportCalls) for (const run of this.passportStrategy(a.names)) this.facts.edge(a.owner, 'calls', run, a.file, a.line).attrs.via = 'passport';
    for (const id of unmounted) {
      const info = this.routersById.get(id)!;
      if (info.kind === 'router')
        this.facts.gap('router mounted nowhere the reader could see: a prefix may come in front of its routes', id, info.file, info.line);
    }
  }

  /** The app.use checks a route goes through: on its router before it, or on a router above before the router was mounted. */
  private appChecks(r: PendingRoute, path: string): AppUse[] {
    if (this.appUses.length === 0) return [];
    const out: AppUse[] = [];
    const visit = (router: string, file: string, line: number, seen: Set<string>): void => {
      if (seen.has(router)) return;
      seen.add(router);
      for (const u of this.appUses)
        if (u.router === router && (u.file !== file || u.line < line)
          && this.prefixes(router).some(pre => u.prefixes.some(x => { const at = routes.join(pre.path, x); return at === '' || at === '/' || path === at || path.startsWith(at.endsWith('/') ? at : at + '/'); })))
          out.push(u);
      for (const m of this.mounts) if (m.child === router) visit(m.parent, m.file, m.line, seen);
    };
    visit(r.router, r.file, r.line, new Set());
    return [...new Set(out)];
  }

  private serve(src: string, verb: string, path: string, file: string, line: number, via: string, partial: boolean, test: boolean) {
    let first = null;
    for (const key of routes.serveKeys(verb, routes.template(path))) {
      this.facts.entity(`http:route:${key}`, 'http_route', key);
      const edge = this.facts.edge(src, 'serves_http', `http:route:${key}`, file, line, partial ? 'inferred' : 'parsed');
      edge.attrs.text = `${verb} ${path}`;
      edge.attrs.via = via;
      if (partial) { edge.attrs.partial = true; edge.attrs.rule = 'route.partial-path'; }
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

  /** Routes that files serve by where they are: SvelteKit, Nuxt server routes and pages, Remix and React Router, Medusa. */
  private fileRoutes(files: ts.SourceFile[]): void {
    for (const sf of files) {
      const file = this.rel(sf);
      const p = this.ws.projectOf(file);
      const at = (d: string) => (p.dir ? `${p.dir}/${d}` : d) + '/';
      const under = (d: string) => file.startsWith(at(d)) ? file.slice(at(d).length) : null;
      const deps = new Set(p.deps.map(d => d.name));
      let inside: string | null;
      if (p.frameworks.includes('sveltekit') && (inside = under('src/routes')) !== null) this.svelteKitRoute(sf, file, inside);
      else if (p.frameworks.includes('nuxt') && (inside = under('server/api')) !== null) this.nuxtRoute(sf, file, inside, '/api');
      else if (p.frameworks.includes('nuxt') && (inside = under('server/routes')) !== null) this.nuxtRoute(sf, file, inside, '');
      else if (p.frameworks.includes('nuxt') && (inside = under('pages') ?? under('app/pages')) !== null) {
        const path = nuxtPath(inside.replace(/\.vue$/, ''));
        if (path !== null && /\.vue$/.test(file)) this.serve(`js:module:${file}`, 'GET', path, file, 1, 'nuxt page', false, false);
      } else if ((p.frameworks.includes('remix') || p.frameworks.includes('react-router')) && (inside = under('app/routes')) !== null) this.remixRoute(sf, file, inside, this.routeFilesOf(p));
      else if ((deps.has('@medusajs/framework') || deps.has('@medusajs/medusa') || p.name === '@medusajs/medusa') && (inside = under('src/api')) !== null) {
        const parts = inside.split('/');
        if (!/^route\.[cm]?[jt]s$/.test(parts.pop()!)) continue;
        const exports = this.moduleExports(sf);
        for (const verb of NextVerbs) {
          const id = exports.get(verb);
          if (id !== undefined) this.serve(id ?? `js:module:${file}`, verb, routes.join(...parts), file, this.exportLine(sf, verb), 'medusa api route', false, false);
        }
      }
    }
  }

  /** Medusa's middleware lists, { matcher: '/admin/products/:id', method: ['DELETE'], middlewares: [authorize(...)] }, and the
   *  sign-in its router asks for: /admin needs a user, /store/customers/me a customer, unless the route exports AUTHENTICATE = false. */
  private medusaChecks(files: ts.SourceFile[]): void {
    const served = [...this.facts.edges.values()].filter(e => e.rel === 'serves_http' && e.attrs.via === 'medusa api route');
    if (served.length === 0) return;
    const lists: { re: RegExp; methods: string[] | null; names: string[] }[] = [];
    const byFile = new Map(files.map(f => [this.rel(f), f]));
    for (const sf of files) {
      if (!sf.text.includes('matcher') || !sf.text.includes('@medusajs/')) continue;
      const visit = (n: ts.Node): void => {
        if (ts.isObjectLiteralExpression(n)) {
          const m = prop(n, 'matcher'), mw = prop(n, 'middlewares'), verbs = prop(n, 'method');
          const matcher = m && ts.isStringLiteralLike(stripExpr(m)) ? (stripExpr(m) as ts.StringLiteralLike).text : null;
          const list = mw && stripExpr(mw);
          if (matcher && list && ts.isArrayLiteralExpression(list)) {
            const v = verbs && stripExpr(verbs);
            const methods = !v ? null : ts.isArrayLiteralExpression(v) ? v.elements.filter(ts.isStringLiteralLike).map(x => x.text.toUpperCase()) : ts.isStringLiteralLike(v) ? [v.text.toUpperCase()] : null;
            const names = list.elements.filter(x => !ts.isSpreadElement(x)).map(x => maskCode(x.getText(sf)).replace(/\s+/g, ' ').slice(0, 120));
            const re = new RegExp('^' + matcher.replace(/\{\*\w+\}|\*\w*/g, '\u0001').replace(/:\w+/g, '\u0002').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\u0001/g, '.*').replace(/\u0002/g, '[^/]+') + '/?$');
            lists.push({ re, methods, names });
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    for (const e of served) {
      const key = e.dst.slice('http:route:'.length);
      const verb = key.slice(0, key.indexOf(' ')), path = key.slice(key.indexOf(' ') + 1), sample = path.replace(/\{\}/g, 'x');
      const sf = byFile.get(e.file ?? '');
      const open = !!sf && /export\s+const\s+AUTHENTICATE\s*=\s*false/.test(sf.text);
      const signIn = open ? [] : /^\/admin(\/|$)/.test(path) ? ["authenticate('user', ['session', 'bearer', 'api-key'])"] : /^\/store\/customers\/me(\/|$)/.test(path) ? ["authenticate('customer', ['session', 'bearer'])"] : [];
      const names = [...signIn, ...lists.filter(l => l.re.test(sample) && (!l.methods || l.methods.includes(verb))).flatMap(l => l.names)];
      if (names.length > 0) e.attrs.middleware = [...new Set([...((e.attrs.middleware as string[] | undefined) ?? []), ...names])];
    }
  }

  private svelteKitRoute(sf: ts.SourceFile, file: string, inside: string): void {
    const parts = inside.split('/');
    const name = parts.pop()!;
    // (group) folders add nothing to the path; [id=integer] is [id] with a matcher.
    const path = routes.join(...parts.filter(s => !/^\(.*\)$/.test(s)).map(s => s.replace(/=[\w-]+\]/, ']')));
    if (/^\+server\.[jt]s$/.test(name)) {
      const exports = this.moduleExports(sf);
      for (const verb of [...NextVerbs, 'fallback']) {
        const id = exports.get(verb);
        if (id !== undefined) this.wrapped(sf, verb, this.serve(id ?? `js:module:${file}`, verb === 'fallback' ? 'ANY' : verb, path, file, this.exportLine(sf, verb), 'sveltekit endpoint', false, false));
      }
    } else if (/^\+page(\.server)?\.[jt]s$/.test(name)) {
      const exports = this.moduleExports(sf);
      // load gets the page's data when it is opened.
      if (exports.has('load')) this.serve(exports.get('load') ?? `js:module:${file}`, 'GET', path, file, this.exportLine(sf, 'load'), 'sveltekit load', false, false);
      // Form actions answer a POST to the page: each named one on its own, reached by POST /page?/name.
      if (!name.includes('.server.') || !exports.has('actions')) return;
      const named = this.actionMembers(sf);
      if (named.length === 0) this.serve(exports.get('actions') ?? `js:module:${file}`, 'POST', path, file, this.exportLine(sf, 'actions'), 'sveltekit form action', false, false);
      for (const a of named) {
        const edge = this.serve(a.id, 'POST', path, file, a.line, 'sveltekit form action', false, false);
        if (edge && a.name !== 'default') { edge.attrs.text = `POST ${path}?/${a.name}`; edge.attrs.action = a.name; }
      }
    } else if (/^\+layout(\.server)?\.[jt]s$/.test(name)) {
      // A layout's load runs for every page under it; which pages those are is known once all files are read.
      const exports = this.moduleExports(sf);
      if (exports.has('load')) this.svelteLayouts.push({ id: exports.get('load') ?? `js:module:${file}`, project: this.ws.projectOf(file), path, file, line: this.exportLine(sf, 'load') });
    } else if (name === '+page.svelte') {
      const e = this.facts.entities.get(`js:module:${file}`);
      if (e) e.attrs.page = path;
      this.serve(`js:module:${file}`, 'GET', path, file, 1, 'sveltekit page', false, false);
      this.sveltePages.push({ project: this.ws.projectOf(file), path });
    }
  }

  /** export const actions = { default: ..., deleteArticle: async () => ... }: each action with its function. */
  private actionMembers(sf: ts.SourceFile): { id: string; name: string; line: number }[] {
    const out: { id: string; name: string; line: number }[] = [];
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st) || !st.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      for (const d of st.declarationList.declarations) {
        const o = ts.isIdentifier(d.name) && d.name.text === 'actions' && d.initializer ? stripExpr(d.initializer) : null;
        if (!o || !ts.isObjectLiteralExpression(o)) continue;
        for (const p of o.properties) {
          const v = ts.isPropertyAssignment(p) ? stripExpr(p.initializer) : null;
          const fn = ts.isMethodDeclaration(p) ? p : v && (ts.isArrowFunction(v) || ts.isFunctionExpression(v)) ? v : null;
          const id = fn && this.bodyToId.get(fn);
          if (id && p.name) out.push({ id, name: p.name.getText(sf).replace(/^['"]|['"]$/g, ''), line: this.line(sf, p) });
        }
      }
    }
    return out;
  }

  /** res.render('account/profile', ...), ctx.render(...), reply.view(...): the template a handler shows. */
  private rendersTemplate(sf: ts.SourceFile, n: ts.CallExpression, owner: string): void {
    const callee = stripExpr(n.expression);
    if (!ts.isPropertyAccessExpression(callee) || !/^(render|view)$/.test(callee.name.text) || n.arguments.length === 0) return;
    const holder = stripExpr(callee.expression);
    if (!ts.isIdentifier(holder) || !/^(res|response|ctx|context|reply|h)$/.test(holder.text)) return;
    const name = stripExpr(n.arguments[0]);
    if (!ts.isStringLiteralLike(name) || name.text.length === 0) return;
    this.renders.push({ owner, name: name.text, file: this.rel(sf), line: this.line(sf, n) });
  }

  /**
   * Server templates: the forms in them send requests (method-override's _method gives the verb a form cannot), and
   * the handler that renders one shows it. They are read as text, for forms only.
   */
  private serverTemplates(): void {
    const files = this.ws.others.filter(f => /\.(ejs|hbs|handlebars|pug|jade|njk|nunjucks|eta|mustache|html?)$/i.test(f) && !/(^|\/)(coverage|dist|build|out|\.next)\//.test(f));
    const shown = new Set<string>();
    for (const file of files) {
      let text = '';
      try { if (statSync(join(this.root, file)).size > 2_000_000) continue; text = readFileSync(join(this.root, file), 'utf8'); } catch { continue; }
      const found = /\.(pug|jade)$/i.test(file) ? pugForms(text) : serverForms(text);
      const links = templateLinks(text);
      if (found.length === 0 && links.length === 0) continue;
      const id = `js:template:${file}`;
      this.facts.entity(id, 'template', file, file, 1);
      shown.add(file);
      for (const f of found) this.forms.push({ file, line: f.line, action: f.action, method: f.method, owner: id });
      for (const l of links) this.forms.push({ file, line: l.line, action: l.href, method: 'GET', owner: id, link: true });
    }
    // The template a handler renders: by its name, the one nearest the handler's file, then one under a views folder.
    const shared = (a: string, b: string) => { const x = a.split('/'), y = b.split('/'); let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++; return i; };
    for (const r of this.renders) {
      const want = r.name.replace(/^\.?\//, '').replace(/\.(ejs|hbs|handlebars|pug|jade|njk|nunjucks|eta|mustache|html?)$/i, '');
      const fits = [...shown].filter(f => f.replace(/\.[a-z]+$/i, '').endsWith('/' + want) || f.replace(/\.[a-z]+$/i, '') === want);
      const dir = posix.dirname(r.file);
      const one = fits.sort((x, y) => shared(posix.dirname(y), dir) - shared(posix.dirname(x), dir)
        || Number(/(^|\/)views\//.test(y)) - Number(/(^|\/)views\//.test(x)) || x.length - y.length)[0];
      if (one) this.facts.edge(r.owner, 'renders', `js:template:${one}`, r.file, r.line);
    }
  }

  /** Layout loads (SvelteKit) serve each page under them; forms in templates send to their action. */
  private formSends(): void {
    const served = new Set([...this.facts.edges.values()].filter(e => e.rel === 'serves_http').map(e => e.dst.slice('http:route:'.length)));
    for (const l of this.svelteLayouts)
      for (const p of this.sveltePages)
        if (p.project === l.project && (l.path === '/' || p.path === l.path || p.path.startsWith(l.path + '/'))) this.serve(l.id, 'GET', p.path, l.file, l.line, 'sveltekit layout load', false, false);
    for (const f of this.forms) {
      const p = this.ws.projectOf(f.file);
      const [where, query] = (f.action ?? '').split(/\?(.*)/s);
      // ?/deleteArticle names a SvelteKit action; with no address the form posts to the page it is on.
      const action = query ? /^\/([\w-]+)/.exec(query)?.[1] ?? null : null;
      let path: string | null = where.startsWith('/') ? where.replace(/\{[^}]*\}/g, '[x]') : null;
      const routesAt = (p.dir ? `${p.dir}/` : '') + (p.frameworks.includes('sveltekit') ? 'src/routes/' : 'app/routes/');
      if (path === null && where === '' && f.file.startsWith(routesAt)) {
        if (p.frameworks.includes('sveltekit')) path = routes.join(...posix.dirname(f.file.slice(routesAt.length)).split('/').filter(s => s !== '.' && !/^\(.*\)$/.test(s)).map(s => s.replace(/=[\w-]+\]/, ']')));
        else if (p.frameworks.includes('remix') || p.frameworks.includes('react-router')) path = remixPath(f.file.slice(routesAt.length));
      }
      // A server template's form with no address posts to the page that shows it: the GET routes whose handler renders it.
      if (path === null && where === '' && f.owner?.startsWith('js:template:')) {
        const verb = (f.method ?? 'POST').toUpperCase();
        const pages = [...this.facts.edges.values()].filter(e => e.rel === 'renders' && e.dst === f.owner)
          .flatMap(r => [...this.facts.edges.values()].filter(e => e.rel === 'serves_http' && e.src === r.src && e.dst.startsWith('http:route:GET ')));
        for (const page of new Set(pages.map(e => e.dst.slice('http:route:GET '.length)))) {
          const key = `${verb} ${page}`;
          this.facts.entity(`http:route:${key}`, 'http_route', key);
          const edge = this.facts.edge(f.owner, 'calls_http', `http:route:${key}`, f.file, f.line);
          edge.attrs.text = `${verb} ${page} (the page it is on)`;
          edge.attrs.via = 'form';
          if (this.facts.tests.has(f.file)) edge.attrs.test = true;
        }
        continue;
      }
      if (path === null) continue;
      const verb = (f.method ?? 'POST').toUpperCase();
      let key = routes.serveKeys(verb, routes.template(path))[0];
      // A link to /account/unlink/github goes to GET /account/unlink/{} when no route has that address itself.
      if (f.link && !served.has(key)) {
        const want = key.split(' ')[1].split('/');
        const fit = [...served].filter(k => k.startsWith('GET ')).map(k => k.slice(4).split('/'))
          .filter(x => x.length === want.length && x.every((seg, i) => seg === want[i] || seg === '{}'))
          .sort((x, y) => x.filter(seg => seg === '{}').length - y.filter(seg => seg === '{}').length)[0];
        if (!fit || fit.every(seg => seg === '' || seg === '{}')) continue;
        key = `GET ${fit.join('/')}`;
      }
      this.facts.entity(`http:route:${key}`, 'http_route', key);
      const edge = this.facts.edge(f.owner ?? `js:module:${f.file}`, 'calls_http', `http:route:${key}`, f.file, f.line);
      edge.attrs.text = `${verb} ${f.action ?? path}`;
      edge.attrs.via = f.link ? 'link' : 'form';
      if (action) edge.attrs.action = action;
      if (this.facts.tests.has(f.file)) edge.attrs.test = true;
    }
  }

  private nuxtRoute(sf: ts.SourceFile, file: string, inside: string, prefix: string): void {
    // users/[id].get.ts answers GET /api/users/{id}; index.ts answers its folder.
    const bare = inside.replace(/\.[cm]?[jt]s$/, '');
    const m = /\.(get|post|put|patch|delete|head|options)$/.exec(bare);
    const path = nuxtPath(m ? bare.slice(0, -m[0].length) : bare);
    if (path === null) return;
    const id = this.moduleExports(sf).get('default') ?? `js:module:${file}`;
    this.serve(id, m ? m[1].toUpperCase() : 'ANY', routes.join(prefix, path), file, this.exportLine(sf, 'default'), 'nuxt server route', false, false);
  }

  /**
   * How the files under app/routes become routes in a React Router project, from its app/routes.ts: 'nested' for
   * react-router-auto-routes (plain folders nest), 'flat' for the flat-routes conventions and for a project with no
   * such file. A routes file that sets the routes some other way is a gap: the file names are then not the routes.
   */
  private routeFilesOf(p: Project): 'flat' | 'nested' {
    const known = this.routeFiles.get(p.dir);
    if (known) return known;
    let mode: 'flat' | 'nested' = 'flat';
    const base = (p.dir ? `${p.dir}/` : '') + 'app/routes';
    for (const ext of ['.ts', '.js', '.mts', '.mjs']) {
      const sf = this.program.getSourceFile(join(this.root, base + ext));
      if (!sf) continue;
      const text = sf.text;
      if (/['"]react-router-auto-routes['"]/.test(text)) mode = 'nested';
      else if (!/flatRoutes|remix-flat-routes|@react-router\/fs-routes/.test(text))
        this.facts.gap('routes set in app/routes by code the reader does not follow: the files under app/routes are read by their names, which may not be the routes', `js:module:${base + ext}`, base + ext, 1);
      break;
    }
    this.routeFiles.set(p.dir, mode);
    return mode;
  }

  private remixRoute(sf: ts.SourceFile, file: string, inside: string, mode: 'flat' | 'nested' = 'flat'): void {
    const path = remixPath(inside, mode === 'nested');
    if (path === null) return;
    const exports = this.moduleExports(sf);
    const has = (n: string) => exports.has(n);
    // loader answers GET, action the other verbs (a form posts); a module with neither is a page only.
    if (has('loader') || has('default')) {
      const id = exports.get('loader') ?? exports.get('default') ?? `js:module:${file}`;
      this.wrapped(sf, has('loader') ? 'loader' : 'default', this.serve(id, 'GET', path, file, this.exportLine(sf, has('loader') ? 'loader' : 'default'), has('loader') ? 'remix loader' : 'remix page', false, false));
    }
    if (has('action')) this.wrapped(sf, 'action', this.serve(exports.get('action') ?? `js:module:${file}`, 'POST', path, file, this.exportLine(sf, 'action'), 'remix action', false, false));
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
        this.wrapped(sf, verb, this.serve(id ?? `js:module:${file}`, verb, path, file, this.exportLine(sf, verb), 'next route handler', false, false));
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
        this.wrapped(sf, 'default', this.serve(id, v, path, file, this.exportLine(sf, 'default'), 'next api route', false, false));
    } else {
      const e = this.facts.entities.get(id);
      if (e) e.attrs.page = path;
      this.serve(id, 'GET', path, file, this.exportLine(sf, 'default'), 'next page', false, false);
    }
  }

  /**
   * export const DELETE = withAuth(withRateLimit(handler)), or withApiWrapper({ auth: 'session', handler }): the wrappers
   * that run before the handler, with what their options say about who may call it.
   */
  private wrapped(sf: ts.SourceFile, name: string, edge: ReturnType<Reader['serve']>): void {
    if (!edge) return;
    const sym = this.checker.getSymbolAtLocation(sf);
    const ex = sym ? this.checker.getExportsOfModule(sym).find(e => (e.escapedName === 'default' ? 'default' : e.name) === name) : undefined;
    const d = ex?.declarations?.[0];
    if (!d || d.getSourceFile() !== sf) return;
    const init = ts.isVariableDeclaration(d) ? d.initializer : ts.isExportAssignment(d) ? d.expression : undefined;
    const out: string[] = [];
    const isFn = (a: ts.Expression) => ts.isArrowFunction(a) || ts.isFunctionExpression(a) || ts.isIdentifier(a) && ['function', 'method'].includes(this.facts.entities.get(this.entityOf(a) ?? '')?.kind ?? '');
    for (let v = init && stripExpr(init); v && ts.isCallExpression(v); ) {
      const callee = stripExpr(v.expression);
      if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) break;
      const args = v.arguments.map(stripExpr);
      const opts = args.find(ts.isObjectLiteralExpression);
      const handlerIn = args.some(isFn) || args.some(ts.isCallExpression) || !!opts?.properties.some(p => ts.isPropertyAssignment(p) && isFn(stripExpr(p.initializer)) || ts.isMethodDeclaration(p));
      if (!handlerIn) break;
      const said: string[] = [];
      for (const p of opts?.properties ?? [])
        if (ts.isPropertyAssignment(p) && WrapperOption.test(p.name.getText(sf)) && isLiteral(stripExpr(p.initializer))) said.push(`${p.name.getText(sf)}: ${p.initializer.getText(sf)}`);
      out.push(`${callee.getText(sf)}${said.length > 0 ? `({ ${said.join(', ')} })` : ''}`);
      v = args.find(ts.isCallExpression);
    }
    if (out.length > 0) edge.attrs.middleware = out.map(m => maskCode(m).replace(/\s+/g, ' ').slice(0, 100));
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

  /** useMutation(DeleteWorkspaceDocument), client.query({ query: GET_ITEMS }): a GraphQL operation this code sends, kept to be joined to its resolver. */
  private graphqlSend(sf: ts.SourceFile, n: ts.CallExpression, owner: string, test: boolean): void {
    const callee = stripExpr(n.expression);
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    if (!/^(use(Lazy|Suspense|Background)?(Query|Mutation|Subscription)|mutate|query|watchQuery|subscribe|request|rawRequest|execute(Query|Mutation)?|fetchQuery|commitMutation|mutation)$/.test(name)) return;
    const given: ts.Expression[] = [];
    for (const a of n.arguments) {
      const x = stripExpr(a);
      if (ts.isObjectLiteralExpression(x)) for (const k of ['mutation', 'query', 'document', 'subscription']) { const v = prop(x, k); if (v) given.push(stripExpr(v)); }
      else given.push(x);
    }
    for (const g of given) {
      const op = this.gqlDocOf(g);
      if (op) this.gqlSends.push({ owner, file: this.rel(sf), line: this.line(sf, n), op, test });
    }
  }

  /** A GraphQL document written here: gql`mutation X { a b }`, graphql(`...`), or the JSON one code generators write. */
  private gqlDocOf(x: ts.Expression): GqlOperation | null {
    let init: ts.Expression | undefined = x;
    if (ts.isIdentifier(x)) {
      const d = this.declarations(x).find(ts.isVariableDeclaration);
      if (!d?.initializer) return null;
      if (this.gqlDocs.has(d)) return this.gqlDocs.get(d)!;
      init = stripExpr(d.initializer);
      const found = this.gqlDocText(init);
      this.gqlDocs.set(d, found);
      return found;
    }
    return this.gqlDocText(init);
  }

  private gqlDocText(e: ts.Expression): GqlOperation | null {
    const text = (t: ts.TemplateLiteral) => ts.isNoSubstitutionTemplateLiteral(t) ? t.text : t.head.text + t.templateSpans.map(s => ' ' + s.literal.text).join('');
    if (ts.isTaggedTemplateExpression(e) && /^(gql|graphql)$/.test(e.tag.getText())) return gqlOperation(text(e.template));
    if (ts.isCallExpression(e) && /^(gql|graphql|parse)$/.test(e.expression.getText()) && e.arguments[0]) {
      const a = stripExpr(e.arguments[0]);
      return ts.isTemplateLiteral(a) ? gqlOperation(text(a)) : ts.isStringLiteral(a) ? gqlOperation(a.text) : null;
    }
    if (ts.isObjectLiteralExpression(e) && /^\{\s*"?kind"?\s*:\s*"Document"/.test(e.getText())) {
      try {
        const doc = JSON.parse(e.getText()) as { definitions?: { kind: string; operation?: string; name?: { value: string }; selectionSet?: { selections?: { kind: string; name?: { value: string } }[] } }[] };
        const def = doc.definitions?.find(d => d.kind === 'OperationDefinition');
        if (!def?.operation) return null;
        const fields = (def.selectionSet?.selections ?? []).filter(s => s.kind === 'Field' && s.name).map(s => s.name!.value);
        return fields.length > 0 ? { op: def.operation, name: def.name?.value ?? null, fields } : null;
      } catch { return null; }
    }
    return null;
  }

  /**
   * Ways in that are neither a route nor a message, written as decorators: a method a schedule runs (@Cron, @Interval,
   * @Timeout of @nestjs/schedule) and a method that answers a GraphQL field (@Query, @Mutation, @Subscription), with
   * the guards written on it and on its class, which run before it as they do before a route.
   */
  private decoratedWaysIn(): void {
    const classOf = new Map<string, string>();
    for (const e of this.facts.edges.values()) if (e.rel === 'has_member') classOf.set(e.dst, e.src);
    const byName = new Map<string, string[]>();
    for (const e of this.facts.entities.values()) if (e.kind === 'class') byName.set(e.name, [...(byName.get(e.name) ?? []), e.id]);
    for (const e of [...this.facts.entities.values()]) {
      if (e.kind !== 'method' || e.file === null) continue;
      const decos = (e.attrs.decorators as string[] | undefined) ?? [];
      for (const d of decos) {
        const timed = /^(Cron|Interval|Timeout)\((.*)\)$/s.exec(d);
        if (timed) {
          const job = this.facts.entity(`job:schedule:${e.name}`, 'job', `schedule ${e.name}`);
          const edge = this.facts.edge(e.id, 'runs_job', job.id, e.file, e.lineStart);
          Object.assign(edge.attrs, { via: `@${timed[1]}`, schedule: timed[2].replace(/\s+/g, ' ').slice(0, 80), text: d.slice(0, 100) });
          if (this.facts.tests.has(e.file)) edge.attrs.test = true;
        }
        const g = /^(Mutation|Query|Subscription)\(/.exec(d);
        if (g) {
          const field = /name:\s*['"`]([^'"`]+)/.exec(d)?.[1] ?? e.name.split('.').pop()!;
          const op = this.facts.entity(`graphql:${g[1].toLowerCase()}:${field}`, 'graphql_operation', `${g[1].toLowerCase()} ${field}`);
          const edge = this.facts.edge(e.id, 'serves_graphql', op.id, e.file, e.lineStart);
          Object.assign(edge.attrs, { via: 'a resolver', text: d.slice(0, 100) });
          if (this.facts.tests.has(e.file)) edge.attrs.test = true;
          // The class's guards first, then the method's own.
          const cls = classOf.get(e.id);
          const written = [...((cls ? this.facts.entities.get(cls)?.attrs.decorators : undefined) as string[] | undefined ?? []), ...decos].flatMap(x => /^UseGuards\((.*)\)$/s.exec(x)?.[1].split(',').map(n => n.trim()) ?? []);
          const guards = [...new Set(written)].filter(n => /^[A-Za-z_$][\w$]*$/.test(n));
          if (guards.length > 0) edge.attrs.middleware = guards;
          for (const name of guards) {
            const ids = byName.get(name) ?? [];
            if (ids.length !== 1) continue;
            const run = `${ids[0]}.canActivate`;
            if (!this.facts.entities.has(run)) continue;
            const c = this.facts.edge(e.id, 'calls', run, e.file, e.lineStart, 'inferred');
            Object.assign(c.attrs, { via: 'guard', from: name, rule: 'nest.guard', how: 'the framework runs it before the resolver; the resolver does not call it', route_at: `${e.file}:${e.lineStart}` });
          }
        }
      }
    }
  }

  /** The functions that send an operation, joined to the resolvers here that answer its fields: @Mutation() deleteCurrentWorkspace. */
  private joinGraphql(): void {
    if (this.gqlSends.length === 0) return;
    const resolvers = new Map<string, string[]>();
    for (const e of this.facts.entities.values()) {
      for (const d of (e.attrs.decorators as string[] | undefined) ?? []) {
        const g = /^(Mutation|Query|Subscription)\(/.exec(d);
        if (!g) continue;
        const key = `${g[1].toLowerCase()} ${/name:\s*['"`]([^'"`]+)/.exec(d)?.[1] ?? e.name.split('.').pop()}`;
        resolvers.set(key, [...(resolvers.get(key) ?? []), e.id]);
      }
    }
    // A field two resolvers answer (two schemas, an old and a new one) is not joined: which one gets it is not known here.
    for (const s of this.gqlSends)
      for (const f of s.op.fields)
        for (const r of (resolvers.get(`${s.op.op} ${f}`) ?? []).filter((_, i, all) => all.length === 1)) {
          const edge = this.facts.edge(s.owner, 'sends_graphql', r, s.file, s.line);
          edge.attrs.text = `${s.op.op} ${f}`;
          if (s.op.name) edge.attrs.operation = s.op.name;
          if (s.test) edge.attrs.test = true;
        }
  }

  /** The class a class extends, when it is written here. */
  private baseClassOf(cls: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration | null {
    const h = cls.heritageClauses?.find(x => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    if (!h) return null;
    for (const d of this.declarations(h.expression)) if (ts.isClassLike(d) && this.sourceOf.has(d.getSourceFile().fileName)) return d;
    return null;
  }

  /** The classes here (not tests) that extend this one, however far down. */
  private subclassesOf(base: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration[] {
    if (!this.subclasses) {
      const m = this.subclasses = new Map();
      for (const sf of this.program.getSourceFiles()) {
        if (!this.sourceOf.has(sf.fileName) || this.facts.tests.has(this.rel(sf))) continue;
        for (const st of sf.statements) if (ts.isClassDeclaration(st)) { const b = this.baseClassOf(st); if (b) (m.get(b) ?? m.set(b, []).get(b)!).push(st); }
      }
    }
    const out: ts.ClassLikeDeclaration[] = [], queue = [base];
    while (queue.length > 0 && out.length < 200) for (const x of this.subclasses.get(queue.shift()!) ?? []) if (!out.includes(x)) { out.push(x); queue.push(x); }
    return out;
  }

  /** What this.name is in an object of the class: its field or getter (the nearest), else what a constructor sets it to from what super(...) was given. */
  private thisMember(cls: ts.ClassLikeDeclaration, name: string): Arg | null {
    const named = (m: ts.ClassElement) => !!m.name && ts.isIdentifier(m.name) && m.name.text === name && !(ts.getCombinedModifierFlags(m as ts.Declaration) & ts.ModifierFlags.Static);
    for (let c: ts.ClassLikeDeclaration | null = cls; c; c = this.baseClassOf(c))
      for (const m of c.members) {
        if (!named(m)) continue;
        if (ts.isPropertyDeclaration(m) && m.initializer) return { expr: m.initializer, env: null };
        if (ts.isGetAccessorDeclaration(m)) { const r = returned(m); if (r) return { expr: r, env: null }; }
      }
    let args: Arg[] | null = null;
    for (let c: ts.ClassLikeDeclaration | null = cls; c; c = this.baseClassOf(c)) {
      const ctor = c.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && !!m.body);
      if (!ctor) continue;
      const env = args ? this.bind(ctor, args) : null;
      const own = ctor.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === name && ts.isParameterPropertyDeclaration(p, ctor));
      if (own) return env ? { expr: own.name as ts.Identifier, env } : null;
      let set: ts.Expression | null = null, sup: ts.CallExpression | null = null;
      const visit = (x: ts.Node): void => {
        if (set || ts.isFunctionLike(x)) return;
        if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(x.left)
            && x.left.expression.kind === ts.SyntaxKind.ThisKeyword && x.left.name.text === name) set = x.right;
        else if (ts.isCallExpression(x) && x.expression.kind === ts.SyntaxKind.SuperKeyword) sup = x;
        ts.forEachChild(x, visit);
      };
      ts.forEachChild(ctor.body!, visit);
      if (set) return { expr: set, env };
      if (!sup) return null;
      args = this.expandArgs((sup as ts.CallExpression).arguments, env);
    }
    return null;
  }

  /** `this` written in the class or one it extends: not in a helper class the call goes through (ApiClient's this.baseUrl). */
  private inChainOf(n: ts.Node, cls: ts.ClassLikeDeclaration): boolean {
    let at: ts.ClassLikeDeclaration | null = null;
    for (let p = n.parent; p && !at; p = p.parent) {
      if (ts.isClassLike(p)) at = p;
      else if (ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) return false;
    }
    for (let c: ts.ClassLikeDeclaration | null = cls; c; c = this.baseClassOf(c)) if (c === at) return true;
    return false;
  }

  /** if (!this.actions.includes(RPCAction.Delete)) throw ...: before the call, and the subclass's list is written without it. */
  private notOffered(fn: ts.FunctionLikeDeclaration, call: ts.Node, sub: ts.ClassLikeDeclaration): boolean {
    if (!fn.body || !ts.isBlock(fn.body)) return false;
    for (const st of fn.body.statements) {
      if (st.pos >= call.pos) break;
      if (!ts.isIfStatement(st) || !/\b(throw|return)\b/.test(st.thenStatement.getText())) continue;
      const cond = stripExpr(st.expression);
      const has = ts.isPrefixUnaryExpression(cond) && cond.operator === ts.SyntaxKind.ExclamationToken ? stripExpr(cond.operand) : null;
      if (!has || !ts.isCallExpression(has) || !ts.isPropertyAccessExpression(has.expression) || has.expression.name.text !== 'includes' || !has.arguments[0]) continue;
      const list = stripExpr(has.expression.expression);
      if (!ts.isPropertyAccessExpression(list) || list.expression.kind !== ts.SyntaxKind.ThisKeyword) continue;
      const m = this.thisMember(sub, list.name.text), arr = m && stripExpr(m.expr);
      if (!arr || !ts.isArrayLiteralExpression(arr) || arr.elements.some(ts.isSpreadElement)) continue;
      const want = has.arguments[0].getText().replace(/\s+/g, '');
      if (!arr.elements.some(x => x.getText().replace(/\s+/g, '') === want)) return true;
    }
    return false;
  }

  /** model.modelName where model is a class handed in (super(rootStore, Collection)): its static field. */
  private staticOf(b: { expr: ts.Expression; env: Env | null } | null | undefined, name: string): Arg | null {
    const x = b && stripExpr(b.expr);
    if (!x || !ts.isIdentifier(x)) return null;
    for (const d of this.declarations(x)) {
      if (!ts.isClassLike(d)) continue;
      for (let c: ts.ClassLikeDeclaration | null = d; c; c = this.baseClassOf(c))
        for (const m of c.members)
          if (ts.isPropertyDeclaration(m) && m.initializer && ts.isIdentifier(m.name) && m.name.text === name && ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) return { expr: m.initializer, env: null };
    }
    return null;
  }

  /** lowerFirst, kebabCase, pluralize and the like, from lodash, es-toolkit, pluralize or change-case. */
  private stringHelper(c: ts.Expression, sf: ts.SourceFile): ((s: string) => string) | null {
    const head = ts.isIdentifier(c) ? c : ts.isPropertyAccessExpression(c) && ts.isIdentifier(stripExpr(c.expression)) ? stripExpr(c.expression) as ts.Identifier : null;
    const i = head && this.importsOf(sf).get(head.text);
    if (!i || !/^(lodash(-es)?|lodash\/\w+|es-toolkit(\/\w+)?|pluralize|change-case)$/.test(i.spec)) return null;
    const name = ts.isPropertyAccessExpression(c) ? c.name.text : i.imported === 'default' || i.imported === '*' ? (i.spec === 'pluralize' ? 'pluralize' : i.spec.split('/').pop()!) : i.imported;
    const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(w => w.length > 0);
    const helpers: Record<string, (s: string) => string> = {
      lowerFirst: s => s.charAt(0).toLowerCase() + s.slice(1), upperFirst: s => s.charAt(0).toUpperCase() + s.slice(1),
      toLower: s => s.toLowerCase(), toUpper: s => s.toUpperCase(),
      kebabCase: s => words(s).join('-').toLowerCase(), paramCase: s => words(s).join('-').toLowerCase(), snakeCase: s => words(s).join('_').toLowerCase(),
      camelCase: s => words(s).map((w, k) => k === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(''),
      pluralize: s => plural(s, false), plural: s => plural(s, false),
    };
    return helpers[i.spec === 'pluralize' && name === 'plural' ? 'pluralize' : name] ?? null;
  }

  /** The text of a string the code builds, as far as the code itself says it: {} for a part known only when it runs. */
  evalString(n: ts.Expression | undefined, depth = 0, env: Env | null = null): string | null {
    if (!n || depth > 8) return null;
    const e = stripExpr(n);
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTemplateExpression(e)) {
      let s = e.head.text;
      for (const span of e.templateSpans) s += (this.evalString(span.expression, depth + 1, env) ?? '{}') + span.literal.text;
      return s;
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = this.evalString(e.left, depth + 1, env), r = this.evalString(e.right, depth + 1, env);
      if (l === null && r === null) return null;
      return (l ?? '{}') + (r ?? '{}');
    }
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.BarBarToken || e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
      // base || this.baseUrl: the second when the caller left the first out.
      if (this.absent(e.left, env)) return this.evalString(e.right, depth + 1, env);
      // process.env.API_PREFIX || 'api', where the default is what is wanted: the value when the setting is not given.
      const left = stripExpr(e.left);
      if (this.envDefaults && (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) && (isProcessEnv(stripExpr(left.expression)) || isImportMetaEnv(stripExpr(left.expression))))
        return this.evalString(e.right, depth + 1, env);
      const l = this.evalString(e.left, depth + 1, env);
      return l === '' && e.operatorToken.kind === ts.SyntaxKind.BarBarToken ? this.evalString(e.right, depth + 1, env) : l;
    }
    if (ts.isNumericLiteral(e)) return e.text;
    if (isProcessEnv(e) || isImportMetaEnv(e)) return null;
    if (ts.isPropertyAccessExpression(e) && (isProcessEnv(stripExpr(e.expression)) || isImportMetaEnv(stripExpr(e.expression)))) return null;
    if (this.thisClass && ts.isPropertyAccessExpression(e) && stripExpr(e.expression).kind === ts.SyntaxKind.ThisKeyword && this.inChainOf(e, this.thisClass)) {
      const m = this.thisMember(this.thisClass, e.name.text);
      return m ? this.evalString(m.expr, depth + 1, m.env) : null;
    }
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const b = this.bound(e, env);
      if (b !== undefined) return b === null ? null : this.evalString(b.expr, depth + 1, b.env);
      for (const d of this.declarations(ts.isPropertyAccessExpression(e) ? e.name : e)) {
        if ((ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d) || ts.isEnumMember(d)) && d.initializer) {
          if (ts.isVariableDeclaration(d) && !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) && !ts.isStringLiteralLike(stripExpr(d.initializer)) && !this.onlyAdjusted(d)) continue;
          return this.evalString(d.initializer, depth + 1, env);
        }
        if (ts.isShorthandPropertyAssignment(d)) {
          const v = this.checker.getShorthandAssignmentValueSymbol(d)?.declarations?.[0];
          if (v && ts.isVariableDeclaration(v) && v.initializer) return this.evalString(v.initializer, depth + 1, env);
        }
      }
      return null;
    }
    if (ts.isCallExpression(e)) {
      const c = stripExpr(e.expression);
      if (ts.isPropertyAccessExpression(c) && ['toString', 'trim', 'toLowerCase'].includes(c.name.text)) return this.evalString(c.expression, depth + 1, env);
      // pluralize(lowerFirst(name)): a string library's helper, done here.
      const helper = e.arguments[0] ? this.stringHelper(c, e.getSourceFile()) : null;
      if (helper) { const v = this.evalString(e.arguments[0], depth + 1, env); return v === null || v.includes('{}') ? null : helper(v); }
      if (ts.isIdentifier(c) && c.text === 'String' && e.arguments[0]) return this.evalString(e.arguments[0], depth + 1, env);
      if (ts.isPropertyAccessExpression(c) && c.name.text === 'join' && ts.isArrayLiteralExpression(stripExpr(c.expression))) {
        const sep = e.arguments[0] ? this.evalString(e.arguments[0], depth + 1, env) : ',';
        return (stripExpr(c.expression) as ts.ArrayLiteralExpression).elements.map(x => this.evalString(x, depth + 1, env) ?? '{}').join(sep ?? ',');
      }
      // configService.get('app.apiPrefix'): what registerAs('app', ...) gives it; configService.get('API_PREFIX', 'api'): the default.
      if (ts.isPropertyAccessExpression(c) && (c.name.text === 'get' || c.name.text === 'getOrThrow') && e.arguments[0] && ts.isStringLiteralLike(stripExpr(e.arguments[0]))
          && this.typedAs(c.expression, 'ConfigService')) {
        const v = this.nestConfigValue((stripExpr(e.arguments[0]) as ts.StringLiteralLike).text, depth);
        return v ?? (e.arguments[1] && !ts.isObjectLiteralExpression(stripExpr(e.arguments[1])) ? this.evalString(e.arguments[1], depth + 1, env) : null);
      }
      // A function of the repository that returns one string: read with the call's arguments.
      const fn = depth < 6 && (ts.isIdentifier(c) || ts.isPropertyAccessExpression(c)) ? this.fnOf(ts.isPropertyAccessExpression(c) ? c.name : c) : null;
      const ret = fn ? returned(fn) : null;
      const v = ret && fn ? this.evalString(ret, depth + 1, this.bind(fn, this.expandArgs(e.arguments, env))) : null;
      if (v !== null || !fn || !this.looseFront) return v;
      // getApiUrl(path), a function the reader cannot follow: the path it is given, with an unknown part in front.
      for (let i = 0; i < e.arguments.length && i < fn.parameters.length; i++) {
        const s = this.evalString(e.arguments[i], depth + 1, env);
        if (s !== null && /^(\{\})?\/[^/]/.test(s) && returnsParam(fn, fn.parameters[i])) return s.startsWith('{}') ? s : '{}' + s;
      }
      return null;
    }
    if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'URL' && e.arguments?.length) {
      const path = this.evalString(e.arguments[0], depth + 1, env);
      if (path && /^[a-z][a-z0-9+.\-]*:\/\//i.test(path)) return path;
      const baseUrl = e.arguments[1] ? this.evalString(e.arguments[1], depth + 1, env) ?? '{}' : '{}';
      return path === null ? null : baseUrl.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
    }
    if (ts.isConditionalExpression(e)) {
      const a = this.evalString(e.whenTrue, depth + 1, env), b = this.evalString(e.whenFalse, depth + 1, env);
      if (a !== null && a === b) return a;
      // query ? `${path}?${query}` : path: the same address either way.
      const bare = (s: string) => s.replace(/[?#].*$/s, '');
      return this.looseFront && a !== null && b !== null && bare(a) === bare(b) ? bare(a) : null;
    }
    return null;
  }

  private withDefaults<T>(f: () => T): T {
    const was = this.envDefaults;
    this.envDefaults = true;
    try { return f(); } finally { this.envDefaults = was; }
  }

  /** configService.get('app.apiPrefix'): the value in the object registerAs('app', ...) returns, with the defaults of its settings. */
  private nestConfigValue(key: string, depth: number): string | null {
    if (this.nestConfig === null) {
      const all = this.nestConfig = new Map<string, ts.ObjectLiteralExpression>();
      for (const sf of this.program.getSourceFiles()) {
        if (!this.sourceOf.has(sf.fileName) || !sf.text.includes('registerAs')) continue;
        const look = (n: ts.Node): void => {
          const callee = ts.isCallExpression(n) ? stripExpr(n.expression) : null;
          if (callee && ts.isCallExpression(n) && ts.isIdentifier(callee) && callee.text === 'registerAs' && n.arguments.length >= 2 && ts.isStringLiteralLike(n.arguments[0])) {
            const fn = stripExpr(n.arguments[1]);
            const obj = isFunction(fn) ? returned(fn as ts.FunctionLikeDeclaration) : null;
            if (obj && ts.isObjectLiteralExpression(stripExpr(obj)) && !all.has(n.arguments[0].text)) all.set(n.arguments[0].text, stripExpr(obj) as ts.ObjectLiteralExpression);
          }
          ts.forEachChild(n, look);
        };
        look(sf);
      }
    }
    const [name, ...path] = key.split('.');
    let at: ts.Expression | undefined = this.nestConfig.get(name);
    for (const part of path) { const v = at && ts.isObjectLiteralExpression(at) ? prop(at, part) : undefined; at = v && stripExpr(v); }
    return at && path.length > 0 ? this.withDefaults(() => this.evalString(at, depth + 1)) : null;
  }

  /** The strings an address can be when the code picks between written parts ('/articles' + (feed ? '/feed' : '')): at most 8. */
  evalVariants(n: ts.Expression | undefined, depth = 0, env: Env | null = null): string[] | null {
    if (!n || depth > 8) return null;
    const e = stripExpr(n);
    const cross = (a: string[], b: string[]) => a.flatMap(x => b.map(y => x + y)).slice(0, 8);
    if (ts.isConditionalExpression(e)) {
      const a = this.evalVariants(e.whenTrue, depth + 1, env), b = this.evalVariants(e.whenFalse, depth + 1, env);
      if (a === null && b === null) return null;
      return [...new Set([...(a ?? ['{}']), ...(b ?? ['{}'])])].slice(0, 8);
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = this.evalVariants(e.left, depth + 1, env), r = this.evalVariants(e.right, depth + 1, env);
      if (l === null && r === null) return null;
      return cross(l ?? ['{}'], r ?? ['{}']);
    }
    if (ts.isTemplateExpression(e)) {
      let out = [e.head.text];
      for (const span of e.templateSpans) out = cross(cross(out, this.evalVariants(span.expression, depth + 1, env) ?? ['{}']), [span.literal.text]);
      return out;
    }
    if (ts.isIdentifier(e)) {
      const b = this.bound(e, env);
      if (b !== undefined) return b === null ? null : this.evalVariants(b.expr, depth + 1, b.env);
      for (const d of this.declarations(e))
        if (ts.isVariableDeclaration(d) && d.initializer && (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const || this.onlyAdjusted(d))) return this.evalVariants(d.initializer, depth + 1, env);
    }
    const one = this.evalString(e, depth, env);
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

/** Deepest nesting the reader follows: far past hand-written code, well inside the stack Node.js gives. */
const MaxDepth = 1500;

/** How deep a file's syntax tree goes, counted without recursion and no further than the limit. */
function depthOf(sf: ts.SourceFile, limit: number): number {
  let deepest = 0;
  const stack: [ts.Node, number][] = [[sf, 0]];
  while (stack.length > 0) {
    const [n, d] = stack.pop()!;
    if (d > deepest) deepest = d;
    if (d >= limit) return d;
    ts.forEachChild(n, c => { stack.push([c, d + 1]); });
  }
  return deepest;
}

function stripExpr(e: ts.Expression): ts.Expression {
  while (true) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
    else return e;
  }
}

/** The one expression a function returns, when it has a single return. */
function returned(fn: ts.SignatureDeclaration): ts.Expression | null {
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body) return null;
  if (!ts.isBlock(body)) return body;
  const found: (ts.Expression | undefined)[] = [];
  const visit = (x: ts.Node): void => {
    if (ts.isFunctionLike(x)) return;
    if (ts.isReturnStatement(x)) found.push(x.expression);
    else ts.forEachChild(x, visit);
  };
  ts.forEachChild(body, visit);
  return found.length === 1 ? found[0] ?? null : null;
}

/** @nestjs/common, also through a path inside it (@nestjs/common/decorators). */
const isNestCommon = (spec: string | null | undefined) => !!spec && (spec === '@nestjs/common' || spec.startsWith('@nestjs/common/'));

/** The name a function is written with: function f, const f = () =>, { f: () => }, { f() {} }. */
function functionLabel(f: ts.SignatureDeclaration): string | null {
  if ((ts.isFunctionDeclaration(f) || ts.isFunctionExpression(f) || ts.isMethodDeclaration(f)) && f.name && ts.isIdentifier(f.name)) return f.name.text;
  let p = f.parent;
  // const linkProvider = useCallback(async () => ...): the name the wrapped function is kept under.
  if (ts.isCallExpression(p) && p.arguments[0] === f) p = p.parent;
  if ((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && ts.isIdentifier(p.name)) return p.name.text;
  return null;
}

interface GqlOperation { op: string; name: string | null; fields: string[] }

/** The kind of a GraphQL operation, its name and the fields it asks at the top: mutation DeleteWorkspace { deleteCurrentWorkspace { id } }. */
function gqlOperation(source: string): GqlOperation | null {
  const t = source.replace(/#[^\n]*/g, '');
  const m = /\b(query|mutation|subscription)\b\s*([A-Za-z_]\w*)?/.exec(t);
  if (!m && !/^\s*\{/.test(t)) return null;
  let i = m ? m.index + m[0].length : t.indexOf('{');
  const skip = (open: string, close: string) => { let d = 0; for (; i < t.length; i++) { if (t[i] === open) d++; else if (t[i] === close && --d === 0) { i++; return; } } };
  while (i < t.length && t[i] !== '{') { if (t[i] === '(') skip('(', ')'); else i++; }
  if (i >= t.length) return null;
  const fields: string[] = [];
  let depth = 0, spread = false;
  while (i < t.length) {
    const ch = t[i];
    if (ch === '{') { depth++; i++; continue; }
    if (ch === '}') { if (--depth === 0) break; i++; continue; }
    if (ch === '(') { skip('(', ')'); continue; }
    if (ch === '"') { i = t.indexOf('"', i + 1) + 1 || t.length; continue; }
    if (ch === '@') { i++; while (i < t.length && /\w/.test(t[i])) i++; continue; }
    if (t.startsWith('...', i)) { spread = true; i += 3; continue; }
    if (/[A-Za-z_]/.test(ch)) {
      const w = /^[A-Za-z_]\w*/.exec(t.slice(i))![0];
      i += w.length;
      if (depth !== 1) continue;
      if (spread) { if (w !== 'on') spread = false; continue; }
      const rest = /^\s*:\s*([A-Za-z_]\w*)/.exec(t.slice(i));
      if (rest) { i += rest[0].length; fields.push(rest[1]); } else fields.push(w);
      continue;
    }
    i++;
  }
  return fields.length > 0 ? { op: m ? m[1] : 'query', name: m?.[2] ?? null, fields: [...new Set(fields)] } : null;
}

/** The instance method of a class a node is in, where `this` is the object (not inside a function of its own). */
function methodOf(n: ts.Node): { cls: ts.ClassLikeDeclaration; name: string; fn: ts.MethodDeclaration | ts.GetAccessorDeclaration } | null {
  for (let p = n.parent; p; p = p.parent) {
    if ((ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p)) && ts.isClassLike(p.parent))
      return ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Static ? null : { cls: p.parent, name: p.name.getText(), fn: p };
    if (ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassLike(p) || ts.isConstructorDeclaration(p)) return null;
  }
  return null;
}

function enclosingFunction(n: ts.Node): ts.SignatureDeclaration | null {
  for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p) && (p as ts.FunctionLikeDeclaration).body) return p as ts.SignatureDeclaration;
  return null;
}

function nameOf(e: ts.Expression): ts.Identifier | null {
  const x = stripExpr(e);
  return ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.name) ? x.name : ts.isIdentifier(x) ? x : null;
}

/** The function a parameter, or a name destructured in one, belongs to. */
function paramOwner(d: ts.ParameterDeclaration | ts.BindingElement): ts.Node | null {
  let p: ts.Node = d;
  while (p && !ts.isParameter(p)) p = p.parent;
  return p ? p.parent : null;
}

function isInside(n: ts.Node, outer: ts.Node): boolean {
  for (let p: ts.Node | undefined = n; p; p = p.parent) if (p === outer) return true;
  return false;
}

function isFunction(e: ts.Node | undefined): boolean {
  return !!e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));
}

/** The function a value is: written in place, or given to a wrapper that hands it back (useCallback(fn, deps)). */
function fnIn(e: ts.Expression): ts.FunctionLikeDeclaration | null {
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return e;
  if (!ts.isCallExpression(e) || !e.arguments[0]) return null;
  const c = stripExpr(e.expression);
  const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : null;
  const a = stripExpr(e.arguments[0]);
  return name && FnWrappers.has(name) && (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) ? a : null;
}

/** Whether what a function returns is built from one of its parameters. */
function returnsParam(fn: ts.SignatureDeclaration, p: ts.ParameterDeclaration): boolean {
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body || !ts.isIdentifier(p.name)) return false;
  const name = p.name.text;
  const outs: ts.Node[] = [];
  if (!ts.isBlock(body)) outs.push(body);
  else {
    const visit = (x: ts.Node): void => { if (ts.isFunctionLike(x)) return; if (ts.isReturnStatement(x) && x.expression) outs.push(x.expression); else ts.forEachChild(x, visit); };
    ts.forEachChild(body, visit);
  }
  let found = false;
  const look = (x: ts.Node): void => { if (found) return; if (ts.isIdentifier(x) && x.text === name) { found = true; return; } ts.forEachChild(x, look); };
  outs.forEach(look);
  return found;
}

/** The names of the functions a function returns in an object literal: return { get, del: useCallback(...) }. */
function handedOutNames(fn: ts.SignatureDeclaration): string[] {
  const r = returned(fn);
  const o = r && stripExpr(r);
  if (!o || !ts.isObjectLiteralExpression(o)) return [];
  return o.properties.filter(p => ts.isMethodDeclaration(p) || ts.isShorthandPropertyAssignment(p) || (ts.isPropertyAssignment(p) && fnIn(stripExpr(p.initializer))))
    .map(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '').filter(n => n !== '');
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

/** pages/users/[id].vue, server/api/users/index.ts: the path of a Nuxt file, null for one that is not a route. */
function nuxtPath(bare: string): string | null {
  const segs = bare.split('/');
  if (segs[segs.length - 1] === 'index') segs.pop();
  if (segs.some(s => s.startsWith('_') || s.startsWith('.'))) return null;
  return routes.join(...segs.filter(s => !/^\(.*\)$/.test(s)));
}

/**
 * The path of a Remix or React Router route module, from where it is under app/routes: notes.$noteId.tsx,
 * notes._index.tsx, a folder with route.tsx, and remix-flat-routes folders ending in + (_auth+/settings+/profile.tsx).
 * Null for a file that is not a route.
 */
function remixPath(inside: string, nested = false): string | null {
  // react-router-auto-routes: every folder is part of the path; a name that starts with + is kept beside the routes
  // and is not one, as are .server and .client modules and tests.
  if (nested && (inside.split('/').some(s => s.startsWith('+') || s.startsWith('__')) || /\.(server|client|test|spec)\.[cm]?[jt]sx?$/.test(inside))) return null;
  const parts = inside.replace(/\.(md|mdx|[cm]?[jt]sx?)$/, '').split('/');
  const last = parts.pop()!;
  const names: string[] = [];
  for (const folder of parts) {
    if (nested) names.push(folder);
    else if (folder.endsWith('+')) names.push(folder.slice(0, -1));
    else if (parts[parts.length - 1] === folder && ['route', 'index', '_index', '_layout', 'layout', 'page'].includes(last)) names.push(folder);
    else return null; // a module kept next to a folder route, not a route itself
  }
  if (!['route', 'index', '_layout', 'layout', 'page'].includes(last)) names.push(last);
  else if (last === 'index' && parts.length > 0 && (nested || parts[parts.length - 1].endsWith('+'))) names.push('_index');
  const segs: string[] = [];
  for (const raw of names.join('.').replace(/\[\.\]/g, '\u0000').split('.')) {
    const seg = raw.replace(/\u0000/g, '.').replace(/^\[(.*)\]$/, '$1');
    if (seg === '' || seg === '_index' || seg === 'route' || (seg.startsWith('_') && !seg.startsWith('__'))) continue;
    const s2 = seg.endsWith('_') ? seg.slice(0, -1) : seg;
    if (s2 === '$') segs.push('[...splat]');
    else if (/^\(\$\w+\)$/.test(s2)) segs.push(`[[${s2.slice(2, -1)}]]`);
    else if (s2.startsWith('$')) segs.push(`[${s2.slice(1)}]`);
    else if (/^\(.*\)$/.test(s2)) segs.push(s2.slice(1, -1));
    else segs.push(s2);
  }
  return routes.join(...segs);
}

/** What a function returns when it is one new object: `() => new Hono()`, `function f() { return new Hono() }`. */
function madeInReturn(d: ts.Node): ts.Expression | null {
  let fn: ts.Node | undefined = d;
  if (ts.isVariableDeclaration(d) && d.initializer) fn = stripExpr(d.initializer);
  if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body) return null;
  if (!ts.isBlock(fn.body)) return stripExpr(fn.body);
  const last = fn.body.statements[fn.body.statements.length - 1];
  if (fn.body.statements.length !== 1 || !last || !ts.isReturnStatement(last) || !last.expression) return null;
  const e = stripExpr(last.expression);
  return ts.isNewExpression(e) || ts.isCallExpression(e) ? e : null;
}

/** The function in wrapper(fn) or wrapper(options, fn), when the call's last argument is one written in place. */
function wrappedFunction(e: ts.Expression): ts.FunctionLikeDeclaration | null {
  if (!ts.isCallExpression(e) || e.arguments.length === 0) return null;
  const callee = stripExpr(e.expression);
  // Effect.fn("poll.schedule")(function* (...) {...}): the wrapper is made by a call, then given the function.
  if (ts.isCallExpression(callee)) {
    const maker = stripExpr(callee.expression);
    if (!ts.isIdentifier(maker) && !ts.isPropertyAccessExpression(maker)) return null;
    return e.arguments.map(stripExpr).find((a): a is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) ?? null;
  }
  if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return null;
  // router.get('/x', fn) registers fn as a route handler: the result is the router, not a wrapped fn.
  if (ts.isPropertyAccessExpression(callee) && (Verbs.includes(callee.name.text) || ['use', 'route', 'on', 'del'].includes(callee.name.text)) && ts.isStringLiteralLike(stripExpr(e.arguments[0]))) return null;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'openapi') return null;
  const last = stripExpr(e.arguments[e.arguments.length - 1]);
  if (!ts.isArrowFunction(last) && !ts.isFunctionExpression(last)) return null;
  // createStep(id, work, undo): the first function is the work, the second what undoes it.
  const fns = e.arguments.map(stripExpr).filter((a): a is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
  return fns.length > 1 ? fns[0] : last;
}

/**
 * What a check's result does, as read in the code: the throw or return the work stops at under it (if (!isEmail(x))
 * return ...), also under a later test of what it records (if (!isEmail(x)) errors.push(...); if (errors.length)
 * return ...); 'unused' when nothing takes the result; null when that was not worked out.
 */
function onResult(n: ts.CallExpression): ts.Node | 'unused' | null {
  let e: ts.Node = n;
  const joins = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken];
  const equal = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken], unequal = [ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken];
  const against = (b: ts.BinaryExpression, word: ts.SyntaxKind) => b.left.kind === word || b.right.kind === word;
  // Whether the condition is true when the check fails: !ok, ok === false, ok !== true; isEmpty(x) is true when it fails.
  const called = ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : ts.isIdentifier(n.expression) ? n.expression.text : '';
  let negated = /^(is|has)(Empty|Blank|Null|Nil|Invalid|Missing|Errors?)$/.test(called);
  while (e.parent && (ts.isPrefixUnaryExpression(e.parent) && e.parent.operator === ts.SyntaxKind.ExclamationToken || ts.isParenthesizedExpression(e.parent) || ts.isAwaitExpression(e.parent)
    || ts.isBinaryExpression(e.parent) && (joins.includes(e.parent.operatorToken.kind) || [...equal, ...unequal].includes(e.parent.operatorToken.kind) && (against(e.parent, ts.SyntaxKind.TrueKeyword) || against(e.parent, ts.SyntaxKind.FalseKeyword))))) {
    e = e.parent;
    if (ts.isPrefixUnaryExpression(e)) negated = !negated;
    else if (ts.isBinaryExpression(e) && (equal.includes(e.operatorToken.kind) && against(e, ts.SyntaxKind.FalseKeyword) || unequal.includes(e.operatorToken.kind) && against(e, ts.SyntaxKind.TrueKeyword))) negated = !negated;
  }
  if (ts.isExpressionStatement(e.parent)) return 'unused';
  if (!ts.isIfStatement(e.parent) || e.parent.expression !== e) return null;
  const test = e.parent;
  // The branch taken when the check fails; when the other one returns (if (isValid(x)) { ...; return ok; }), a failed
  // check goes on to the next exit after the if.
  const failing = negated ? test.thenStatement : test.elseStatement;
  const stop = failing ? stopIn(failing) : null;
  if (stop) return stop;
  if (!negated && !test.elseStatement && stopIn(test.thenStatement) && (ts.isBlock(test.parent) || ts.isSourceFile(test.parent)))
    for (const st of test.parent.statements.slice(test.parent.statements.indexOf(test) + 1)) { const after = stopIn(st); if (after) return after; }
  const branches = failing ? [failing] : [];
  // What a branch records: errors.push(...), errors.add(...), failed = true.
  const kept = new Set<string>();
  const record = (x: ts.Node): void => {
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && /^(push|add|set|unshift)$/.test(x.expression.name.text) && ts.isIdentifier(stripExpr(x.expression.expression)))
      kept.add((stripExpr(x.expression.expression) as ts.Identifier).text);
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const to = stripExpr(x.left);
      const root = ts.isIdentifier(to) ? to : (ts.isPropertyAccessExpression(to) || ts.isElementAccessExpression(to)) && ts.isIdentifier(stripExpr(to.expression)) ? stripExpr(to.expression) as ts.Identifier : null;
      if (root) kept.add(root.text);
    }
    if (!ts.isFunctionLike(x)) ts.forEachChild(x, record);
  };
  branches.forEach(record);
  if (kept.size === 0) return null;
  let body: ts.Node | undefined = test.parent;
  while (body && !ts.isFunctionLike(body) && !ts.isSourceFile(body)) body = body.parent;
  let found: ts.Node | null = null;
  const later = (x: ts.Node): void => {
    if (found || ts.isFunctionLike(x) && x !== body) return;
    if (ts.isIfStatement(x) && x.pos >= test.end) {
      const names = new Set<string>();
      const idents = (y: ts.Node): void => { if (ts.isIdentifier(y)) names.add(y.text); ts.forEachChild(y, idents); };
      idents(x.expression);
      if ([...kept].some(k => names.has(k))) found = stopIn(x.thenStatement) ?? (x.elseStatement ? stopIn(x.elseStatement) : null);
    }
    ts.forEachChild(x, later);
  };
  if (body) ts.forEachChild(body, later);
  return found;
}

/** The first throw or return in a branch, not in a function inside it. */
function stopIn(b: ts.Node): ts.Node | null {
  if (ts.isThrowStatement(b) || ts.isReturnStatement(b)) return b;
  if (ts.isFunctionLike(b)) return null;
  let found: ts.Node | null = null;
  ts.forEachChild(b, x => { found ??= stopIn(x); });
  return found;
}

/**
 * A function that answers requests: given to app.post('/x', ...), a @Post() method, or an exported GET/POST of a route
 * file. Its parameters are the request, which no code passes, so a call it makes with an address from them is its own.
 */
function servesRequests(fn: ts.SignatureDeclaration): boolean {
  const p = fn.parent;
  if (p && ts.isCallExpression(p) && p.arguments.includes(fn as unknown as ts.Expression) && ts.isPropertyAccessExpression(p.expression)
    && [...Verbs, 'all', 'use'].includes(p.expression.name.text) && p.arguments[0] && ts.isStringLiteralLike(stripExpr(p.arguments[0]))) return true;
  if (ts.isMethodDeclaration(fn) && (ts.getDecorators(fn) ?? []).some(d => ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression) && /^(Get|Post|Put|Patch|Delete|All|Head|Options)$/.test(d.expression.expression.text))) return true;
  return ts.isFunctionDeclaration(fn) && !!fn.name && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(fn.name.text);
}

/** X.extend({ ...methods }, { ...statics }) in Bookshelf and Backbone style: the objects that hold the methods. */
function extendArgs(e: ts.Expression): ts.ObjectLiteralExpression[] {
  const x = stripExpr(e);
  if (!ts.isCallExpression(x) || !ts.isPropertyAccessExpression(x.expression) || x.expression.name.text !== 'extend') return [];
  return x.arguments.map(stripExpr).filter(ts.isObjectLiteralExpression);
}

/** A route function that hands on to the next one when it is done: (req, res, next) => { ...; return next(); }. */
function passesOn(fn: ts.FunctionLikeDeclaration): boolean {
  const next = fn.parameters[2]?.name;
  if (!next || !ts.isIdentifier(next) || !fn.body) return false;
  let found = false;
  const visit = (x: ts.Node): void => {
    if (found || x !== fn.body && ts.isFunctionLike(x)) return;
    if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === next.text && x.arguments.length === 0) found = true;
    else ts.forEachChild(x, visit);
  };
  visit(fn.body);
  return found;
}

const TestFrameworks = new Set(['vitest', '@jest/globals', 'mocha', 'node:test', '@playwright/test', 'bun:test', 'ava', 'tap']);
/** it('name', fn), test.skip('name', fn), it.each(rows)('name', fn), describe('name', fn): the call that declares a test case or a block of them. */
function testCall(n: ts.CallExpression): { suite: boolean; name: string; mark: 'skipped' | 'todo' | null } | null {
  let c = stripExpr(n.expression);
  // it.each(rows)('name', fn)
  if (ts.isCallExpression(c)) c = stripExpr(c.expression);
  const parts: string[] = [];
  while (ts.isPropertyAccessExpression(c)) { parts.unshift(c.name.text); c = stripExpr(c.expression); }
  if (!ts.isIdentifier(c)) return null;
  const head = c.text;
  const suite = /^(describe|context|suite|xdescribe|fdescribe)$/.test(head);
  if (!suite && !/^(it|test|specify|xit|xtest|fit)$/.test(head)) return null;
  if (!parts.every(p => /^(skip|only|todo|each|concurrent|sequential|failing|fails|serial|parallel|skipIf|runIf|fixme)$/.test(p))) return null;
  const first = n.arguments[0];
  if (!first || !(ts.isStringLiteralLike(first) || ts.isTemplateExpression(first))) return null;
  const name = first.getText().slice(1, -1).replace(/\s+/g, ' ');
  const mark = parts.includes('todo') ? 'todo' : parts.includes('skip') || parts.includes('fixme') || /^x/.test(head) ? 'skipped' : null;
  return { suite, name, mark };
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
  if (ts.isCallExpression(x) && (ts.isIdentifier(x.expression) && x.expression.text === 'require' || x.expression.kind === ts.SyntaxKind.ImportKeyword) && x.arguments.length >= 1 && ts.isStringLiteralLike(x.arguments[0]))
    return x.arguments[0].text;
  return null;
}

/** X in process.env.X or process.env['X']. */
function envName(x: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(x) && isProcessEnv(stripExpr(x.expression))) return x.name.text;
  if (ts.isElementAccessExpression(x) && isProcessEnv(stripExpr(x.expression)) && ts.isStringLiteralLike(x.argumentExpression)) return x.argumentExpression.text;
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

/** Whether a path given to forRoutes ('articles/:slug', 'users/*', '*') covers a route's path. */
function nestPathMatch(pattern: string, path: string): boolean {
  const trim = (s: string) => s.replace(/^\/+|\/+$/g, '');
  const p = trim(pattern);
  // '*', '(.*)', and the named wildcards of path-to-regexp 8 ('*path', '{*path}'): the rest of the path.
  const rest = (seg: string) => seg === '*' || seg === '(.*)' || /^\*\w+$/.test(seg) || /^\{\*\w+\}$/.test(seg);
  if (rest(p) || p === '') return p !== '' || trim(path) === '';
  const re = p.split('/').map(seg => rest(seg) ? '.*' : seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*')).join('/');
  return new RegExp(`^${re}$`).test(trim(path));
}

// Packages that talk to a service outside the program: payments, storage, mail, queues, caches, search, AI, chat.
const ServicePackages = new Set([
  'stripe', 'braintree', 'aws-sdk', 'googleapis', 'firebase-admin', 'firebase', 'nodemailer', 'resend', 'postmark', 'mailgun.js', 'twilio',
  'ioredis', 'redis', 'openai', 'cohere-ai', 'discord.js', 'octokit', 'algoliasearch', 'meilisearch', 'typesense', 'kafkajs', 'amqplib', 'bullmq', 'bull',
  'cloudinary', 'minio', 'posthog-node', 'mixpanel', 'inngest', 'pusher', 'ably', 'livekit-server-sdk', 'auth0', 'agenda', 'pg-boss', 'bee-queue', 'emailjs',
  'web-push', 'expo-server-sdk', 'apn', '@parse/node-apn', 'onesignal-node', '@onesignal/node-onesignal', 'node-pushnotifications',
  'svix', 'node-mailjet', 'mailersend', '@getbrevo/brevo',
]);
const ServicePrefixes = ['@aws-sdk/', '@google-cloud/', '@azure/', '@upstash/', '@vercel/kv', '@vercel/blob', '@octokit/', '@slack/', '@sendgrid/', '@mailchimp/',
  '@hubspot/', '@trigger.dev/', '@livekit/', '@pusher/', '@authzed/', '@anthropic-ai/', '@google/generative-ai', '@elastic/', '@opensearch-project/', '@supabase/',
  '@notionhq/', '@linear/', '@paypal/', '@clerk/backend', '@segment/', '@novu/node', '@temporalio/client'];
const isService = (pkg: string) => ServicePackages.has(pkg) || ServicePrefixes.some(p => pkg.startsWith(p));

const PermissionCall = /^(authorize|authorise|can|cannot|checkPermissions?|assertPermissions?|hasPermissions?|requirePermissions?|assertCan|ensureCan|permit)$/i;
const EnvHelper = /^(env|getEnv|getEnvVar|getEnvVariable|getEnvironmentVariable|requireEnv|readEnv|mustGetEnv|envVar|envOrThrow)$/;

// A parameter that holds an address: path, url, endpoint, apiPath.
const AddressName = /^(path|url|uri|endpoint|route|resource|address|pathname|input)$|(Path|Url|URL|Uri|Endpoint|Route)$/;
/** The parts of an address after its first: `${base}/${path}` -> [path], base + '/x/' + id -> ['/x/', id]. */
function laterPieces(e: ts.Expression): ts.Node[] {
  const x = stripExpr(e);
  if (ts.isTemplateExpression(x)) return x.head.text.length > 0 ? x.templateSpans.map(s => s.expression) : x.templateSpans.slice(1).map(s => s.expression);
  if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const out: ts.Node[] = [];
    let l: ts.Expression = x;
    while (ts.isBinaryExpression(l) && l.operatorToken.kind === ts.SyntaxKind.PlusToken) { out.unshift(l.right); l = stripExpr(l.left); }
    return out;
  }
  return [];
}

const TrpcVerbs: Record<string, string> = { query: 'GET', mutation: 'POST', subscription: 'GET' };
const TrpcClientVerbs: Record<string, string> = {
  useMutation: 'POST', mutate: 'POST', mutateAsync: 'POST', mutationOptions: 'POST',
  useQuery: 'GET', useSuspenseQuery: 'GET', useInfiniteQuery: 'GET', useSuspenseInfiniteQuery: 'GET', query: 'GET', queryOptions: 'GET', infiniteQueryOptions: 'GET',
};

/** What holds a procedure: the variable, then the keys down to it (teamRouter.email.delete). */
function holderName(n: ts.Node): string {
  const keys: string[] = [];
  for (let p: ts.Node = n; p.parent; p = p.parent) {
    const up = p.parent;
    if (ts.isPropertyAssignment(up) && up.initializer === p) keys.unshift(up.name.getText().replace(/^['"]|['"]$/g, ''));
    else if (ts.isVariableDeclaration(up) && ts.isIdentifier(up.name)) return [up.name.text, ...keys].join('.');
    else if (!ts.isObjectLiteralExpression(up) && !ts.isCallExpression(up) && !ts.isParenthesizedExpression(up) && !ts.isAsExpression(up) && !ts.isSatisfiesExpression(up)) break;
  }
  return keys.length > 0 ? keys.join('.') : 'procedure';
}

/** The condition of the if a statement sits in, within the same function: !user, or not (a) for the else side. */
const ErrorStatus = /^(BAD_REQUEST|UNAUTHORI[SZ]ED|PAYMENT_REQUIRED|FORBIDDEN|NOT_FOUND|METHOD_NOT_ALLOWED|NOT_ACCEPTABLE|CONFLICT|GONE|PRECONDITION_FAILED|PAYLOAD_TOO_LARGE|REQUEST_TOO_LONG|UNSUPPORTED_MEDIA_TYPE|UNPROCESSABLE_ENTITY|LOCKED|TOO_MANY_REQUESTS|INTERNAL_SERVER_ERROR|NOT_IMPLEMENTED|BAD_GATEWAY|SERVICE_UNAVAILABLE|GATEWAY_TIMEOUT)$/;

/**
 * The status and body of an answer: Response.json(body, { status: 403 }), new Response(body, { status }), res.status(404).json(body),
 * res.sendStatus(401), c.json(body, 400) and ctx.throw(400, 'why').
 */
function answerParts(n: ts.CallExpression | ts.NewExpression): { status?: ts.Expression; body?: ts.Expression } {
  const callee = stripExpr(n.expression);
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
  const args = n.arguments ?? [];
  if (!name || args.length === 0 && name !== 'end') return {};
  const init = (a: ts.Expression | undefined) => {
    const o = a && stripExpr(a);
    if (!o) return undefined;
    if (!ts.isObjectLiteralExpression(o)) return o;
    const p = o.properties.find(p => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'status');
    return p && ts.isPropertyAssignment(p) ? p.initializer : undefined;
  };
  const inner = ts.isPropertyAccessExpression(callee) ? stripExpr(callee.expression) : null;
  if (ts.isNewExpression(n)) return /Response$/.test(name) ? { status: init(args[1]), body: args[0] } : {};
  if (/^(json|send|end|jsonp)$/.test(name) && inner && ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && /^(status|code)$/.test(inner.expression.name.text))
    return { status: inner.arguments[0], body: args[0] };
  if (/^(json|data|text|html|body)$/.test(name) && args.length >= 2) {
    const second = stripExpr(args[1]);
    if (ts.isObjectLiteralExpression(second) ? /^(json|data)$/.test(name) : inner && ts.isIdentifier(inner) && /^(c|ctx|context)$/.test(inner.text)) return { status: init(args[1]), body: args[0] };
    return {};
  }
  if (name === 'sendStatus') return { status: args[0] };
  if (name === 'throw' && inner && ts.isIdentifier(inner) && /^(ctx|context)$/.test(inner.text))
    return { status: args.find(a => ts.isNumericLiteral(stripExpr(a))), body: args.find(a => ts.isStringLiteralLike(stripExpr(a))) };
  return {};
}

/**
 * A helper an answer is all of: `return Response.json(...)` as its one statement, or an arrow that is only that, kept under a name
 * other code calls it by. A route's own handler (export function GET, an arrow handed to router.get) is not one.
 */
function onlyReturned(n: ts.Node): boolean {
  let at: ts.Node = n;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent) || ts.isAwaitExpression(at.parent)) at = at.parent;
  const fn = ts.isArrowFunction(at.parent) && at.parent.body === at ? at.parent
    : ts.isReturnStatement(at.parent) && ts.isBlock(at.parent.parent) && at.parent.parent.statements.length === 1 && ts.isFunctionLike(at.parent.parent.parent) ? at.parent.parent.parent : undefined;
  const name = !fn ? undefined : ts.isFunctionDeclaration(fn) ? fn.name?.text
    : (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : undefined;
  return !!name && !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL|handler|default)$/.test(name);
}

/** The answer a helper returns, when returning it is all the helper does: function badRequest(e) { return Response.json(...) }. */
function helperReturn(d: ts.Declaration): ts.CallExpression | ts.NewExpression | undefined {
  const fn = ts.isFunctionDeclaration(d) ? d : ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) ? d.initializer : undefined;
  if (!fn?.body || fn.getSourceFile().isDeclarationFile) return undefined;
  const e = ts.isBlock(fn.body) ? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]) ? fn.body.statements[0].expression : undefined : fn.body;
  const x = e && stripExpr(e);
  return x && (ts.isCallExpression(x) || ts.isNewExpression(x)) ? x : undefined;
}

/** 403, or HttpStatus.FORBIDDEN: an error status written in the code. */
function errorStatus(e: ts.Expression): string | null {
  const x = stripExpr(e);
  if (ts.isNumericLiteral(x)) return Number(x.text) >= 400 && Number(x.text) < 600 ? x.text : null;
  return ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression) && ErrorStatus.test(x.name.text) ? `${x.expression.text}.${x.name.text}` : null;
}

/** What an error answer's body says: 'Not found', { message: 'Not found' }, { error: { code: 'NOT_FOUND' } }. */
function reasonOf(e: ts.Expression, depth = 0): { code?: string; message?: string } {
  const x = stripExpr(e);
  if (ts.isStringLiteralLike(x)) return /^[A-Z][A-Z0-9_]{2,}$/.test(x.text) ? { code: x.text } : x.text.trim() ? { message: x.text } : {};
  if (!ts.isObjectLiteralExpression(x) || depth > 1) return {};
  const out: { code?: string; message?: string } = {};
  for (const p of x.properties)
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && /^(message|error|errors|msg|detail|reason|title|code)$/.test(p.name.text)) {
      const r = reasonOf(p.initializer, depth + 1);
      out.code ??= r.code; out.message ??= r.message;
    }
  return out;
}

/** <form method="post"> tags in a template, with their line and action. A form that only reads (GET) is left out. */
function templateForms(text: string): { line: number; action: string | null }[] {
  const out: { line: number; action: string | null }[] = [];
  const re = /<form\b/gi;
  for (let m; (m = re.exec(text)); ) {
    // The tag ends at the first > outside quotes and {...}, so use:enhance={() => ...} does not end it.
    let i = m.index + 5, depth = 0, q: string | null = null;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === q) q = null; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth <= 0) break;
    }
    const tag = text.slice(m.index, i);
    const attr = (n: string) => { const a = new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag); return a ? a[1] ?? a[2] : null; };
    if (attr('method')?.toLowerCase() !== 'post') continue;
    out.push({ line: text.slice(0, m.index).split('\n').length, action: attr('action') });
  }
  return out;
}

/** A template's holes (<%= id %>, {{id}}, #{id}, ${id}) become a parameter; method-override's _method gives the verb. */
function formAddress(action: string | null): { action: string | null; method: string | null } {
  if (action === null) return { action, method: null };
  const over = /[?&]_method=(\w+)/i.exec(action)?.[1] ?? null;
  const bare = action.replace(/[?&]_method=\w+/i, '').replace(/<%[^%]*%>|\{\{[^}]*\}\}|\{%[^%]*%\}|#\{[^}]*\}|\$\{[^}]*\}/g, '{x}').trim();
  return { action: bare, method: over };
}

/** <form method="post" action="/x"> in EJS, Handlebars, Nunjucks or HTML; GET forms count when they name where they go. */
function serverForms(text: string): { line: number; action: string | null; method: string }[] {
  const out: { line: number; action: string | null; method: string }[] = [];
  const re = /<form\b((?:<%[\s\S]*?%>|[^>])*)>/gi;
  for (let m; (m = re.exec(text)); ) {
    const attr = (n: string) => { const a = new RegExp(`(?:^|\\s)${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(m![1]); return a ? a[1] ?? a[2] ?? a[3] : null; };
    const end = text.indexOf('</form', m.index);
    const body = text.slice(m.index, end < 0 ? undefined : end);
    const hidden = /<input\b[^>]*name\s*=\s*["']_method["'][^>]*value\s*=\s*["'](\w+)["']|<input\b[^>]*value\s*=\s*["'](\w+)["'][^>]*name\s*=\s*["']_method["']/i.exec(body);
    const { action, method: over } = formAddress(attr('action'));
    let method = (hidden?.[1] ?? hidden?.[2] ?? over ?? attr('method') ?? 'GET').toUpperCase();
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) method = 'POST';
    // No address: the form posts to the page it is on.
    if (!action && method !== 'GET' && !/(^|\s)action\s*=\s*["']?[^\s"'>]/i.test(m[1])) { out.push({ line: text.slice(0, m.index).split('\n').length, action: null, method }); continue; }
    if (!action || !action.startsWith('/')) continue;
    out.push({ line: text.slice(0, m.index).split('\n').length, action, method });
  }
  return out;
}

/** a(href='/account/unlink/github') in Pug, <a href="/orders/new"> in HTML templates: a page's own links, not files or anchors. */
function templateLinks(text: string): { line: number; href: string }[] {
  const out: { line: number; href: string }[] = [];
  const seen = new Set<string>();
  const re = /\ba\b[^\n]*?\bhref\s*=\s*["'](\/(?!\/)[^"'#?\s<>{}]*)["']/gi;
  for (let m; (m = re.exec(text)); ) {
    const href = m[1].replace(/\/$/, '') || '/';
    if (/\.[a-z0-9]{1,5}$/i.test(href) || seen.has(href)) continue;
    seen.add(href);
    out.push({ line: text.slice(0, m.index).split('\n').length, href });
  }
  return out;
}

/** form(action='/account/delete', method='POST') in Pug, its attributes over several lines too, and the inputs under it. */
function pugForms(text: string): { line: number; action: string | null; method: string }[] {
  const out: { line: number; action: string | null; method: string }[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)form\b(?:[.#][\w.#-]*)?\(/.exec(lines[i]);
    if (!m) continue;
    const rest = lines.slice(i).join('\n').slice(m[0].length);
    let depth = 1, q: string | null = null, j = 0;
    for (; j < rest.length && depth > 0; j++) {
      const ch = rest[j];
      if (q) { if (ch === '\\') j++; else if (ch === q) q = null; }
      else if (ch === '"' || ch === "'" || ch === '`') q = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    const attrs = rest.slice(0, Math.max(0, j - 1));
    const indent = m[1].length;
    const body: string[] = [];
    for (let k = i + 1 + (attrs.match(/\n/g)?.length ?? 0); k < lines.length; k++) {
      if (lines[k].trim() === '') continue;
      if (lines[k].length - lines[k].trimStart().length <= indent) break;
      body.push(lines[k]);
    }
    const under = body.join('\n');
    const hidden = /input\b[^\n]*name\s*=\s*['"]_method['"][^\n]*value\s*=\s*['"](\w+)['"]|input\b[^\n]*value\s*=\s*['"](\w+)['"][^\n]*name\s*=\s*['"]_method['"]/i.exec(under);
    const { action, method: over } = formAddress(pugValue(attrs, 'action'));
    let method = (hidden?.[1] ?? hidden?.[2] ?? over ?? pugValue(attrs, 'method') ?? 'GET').toUpperCase();
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) method = 'POST';
    // No address: the form posts to the page it is on.
    if (!action && method !== 'GET' && !/(^|[\s,(])action\s*=/i.test(attrs)) { out.push({ line: i + 1, action: null, method }); continue; }
    if (!action || !action.startsWith('/')) continue;
    out.push({ line: i + 1, action, method });
  }
  return out;
}

/** A Pug attribute's value: quoted text, joined with + to code, which becomes a parameter ('/articles/' + article.id). */
function pugValue(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|[\\s,(])${name}\\s*=\\s*`, 'i').exec(attrs);
  if (!m) return null;
  let i = m.index + m[0].length, out = '';
  while (i < attrs.length) {
    const ch = attrs[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = attrs.indexOf(ch, i + 1);
      if (end < 0) break;
      out += attrs.slice(i + 1, end).replace(/\$\{[^}]*\}|#\{[^}]*\}/g, '{x}');
      i = end + 1;
    } else if (ch === '+' || ch === ' ' || ch === '\t') i++;
    else if (ch === ',' || ch === '\n' || ch === ')') break;
    else {
      // Code: up to the next + or the end of the value.
      let k = i, d = 0;
      while (k < attrs.length && !(d === 0 && /[+,\n)\s]/.test(attrs[k]))) { if (attrs[k] === '(') d++; else if (attrs[k] === ')') d--; k++; }
      if (/^[A-Za-z_$][\w$]*\s*=/.test(attrs.slice(i))) break;
      out += '{x}'; i = k;
    }
  }
  return out.length > 0 ? out : null;
}

// Options of a handler wrapper that say who may call it and how often.
const WrapperOption = /^(auth|authentication|authenticated|requireAuth|session|roles?|permissions?|scopes?|access|public|rateLimit|limit)$/i;

/** A value written out in full: a string, number, true or false, or a list of them. */
function isLiteral(e: ts.Expression): boolean {
  return ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword
    || ts.isPropertyAccessExpression(e) && /^[A-Z]/.test(e.name.text) || ts.isArrayLiteralExpression(e) && e.elements.every(x => isLiteral(stripExpr(x)));
}

/** The condition the code at a node runs under, in its own function: an `if`, `a && b()`, `a || b()`, `a ? b() : c()`. */
function condition(at: ts.Node): string | null {
  for (let n: ts.Node = at; n.parent && !ts.isFunctionLike(n); n = n.parent) {
    const p = n.parent;
    const text = (e: ts.Expression) => e.getText().replace(/\s+/g, ' ');
    if (ts.isIfStatement(p) && n !== p.expression) return n === p.thenStatement ? text(p.expression) : `not (${text(p.expression)})`;
    if (ts.isConditionalExpression(p) && n !== p.condition) return n === p.whenTrue ? text(p.condition) : `not (${text(p.condition)})`;
    if (ts.isBinaryExpression(p) && n === p.right && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return text(p.left);
    if (ts.isBinaryExpression(p) && n === p.right && p.operatorToken.kind === ts.SyntaxKind.BarBarToken) return `not (${text(p.left)})`;
  }
  return null;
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

/** The rules a schema's chain says: Joi.string().required().min(8).custom(password) -> string, required, min(8), custom(password). */
function chainWords(e: ts.Expression): string[] {
  const words: string[] = [];
  let x = stripExpr(e);
  while (ts.isCallExpression(x)) {
    const callee = stripExpr(x.expression);
    if (!ts.isPropertyAccessExpression(callee)) break;
    const name = callee.name.text;
    if (!/^(messages?|label|description|error|meta|example|notes|tags|describe|errorMap)$/.test(name)) {
      const args = x.arguments.map(a => stripExpr(a)).filter(a => ts.isNumericLiteral(a) || ts.isIdentifier(a) || ts.isStringLiteralLike(a) && a.text.length <= 20 || ts.isPropertyAccessExpression(a) && a.getText().length <= 30)
        .map(a => ts.isStringLiteralLike(a) ? `'${a.text}'` : a.getText());
      words.unshift(name === 'object' && x.arguments.length > 0 ? 'object' : args.length > 0 && args.length === x.arguments.length ? `${name}(${args.join(', ')})` : name);
    }
    x = stripExpr(callee.expression);
  }
  return words;
}
