// brief: a few plain sentences about a route or a function, put together from the facts in the index
// (no model, nothing leaves the machine), then the list of the things they come from, each with its place.
import { posix } from 'node:path';
import { ordinal } from './facts.js';
import { Ctx, Row, EdgeRow, attrs, isTest, waysIn } from './query.js';
import { history, day, Range } from './history.js';

interface Item { label: string; name: string; file: string | null; line: number | null }

// Names that say a function checks something: canDeleteWebsite, checkAuth, hasPermission, authorize.
// setPermissions, grantPermission and getPermissions change or fetch permissions: they check nothing.
const CheckName = /^(can|check|verify|authori[sz]e|authenticate|ensure|require|assert|guard|validate)([A-Z_]|$)|^has\w*(Permission|Access|Role)|^(?!(set|add|grant|give|update|delete|remove|get|list|load|save|create|copy|revoke|assign|apply|fetch|find|insert|clear|reset|change|edit|sync|map|to|build|seed|import|export|record|log|track|audit|emit|notify|report|cache|invalidate|send|publish)([A-Z_]|$)).*(Permission|Authori[sz])/;
// Middleware and guards whose name says they check the request: auth(), rateLimiter(...), JwtAuthGuard.
const GuardName = /auth|login|session|token|jwt|permission|role|guard|polic|limit|throttle|valid|csrf|signed|verif|protect|require|admin|access|scope|can[A-Z]|check|ensure|allow/i;
const AccessWord = /Access|Permission|Authori[sz]|Role|Owner|Admin|Polic|Scope|Allowed|Member|Entitle|Licen[cs]e|Tenant/;
const isCheck = (name: string) => CheckName.test(name.slice(name.lastIndexOf('.') + 1));
/** ensureTelegramChannel makes what is missing (sends a POST, writes a table): it is not a check. */
const makes = (c: Ctx, id: string) => /^ensure/i.test(short(c.name(id)).split('.').pop()!) && c.edges("src = ? AND rel IN ('calls_http', 'writes_table')", id).some(e => e.rel === 'writes_table' || /^(POST|PUT|PATCH)\b/.test(c.name(e.dst)));
const callName = (m: string) => m.replace(/\s*\(.*$/s, '');
const Runs = new Set(['function', 'method', 'constructor']);
// Called from this many places or more: shared code, named but not followed.
const SharedCallers = 15;
// A function called from more places than this outside a route is shared, not another way to the same change.
const AlsoMost = 5;
// What a function does of its own, beside calling: the rest of the store's edges from code.
const WorkRels = "'writes_table', 'reads_table', 'reads_config', 'calls_http', 'calls_procedure', 'sets', 'publishes'";
// A long list of tables in "Where it happens" ends with how many more there are; other lists are shown whole.
const MaxItems = 12;

/** Middleware that checks the request: by its name (auth, rateLimiter), or by its options (withApiWrapper({ auth: 'session' })). */
const checksRequest = (m: string) => !/[({,]\s*(auth\w*|requireAuth)\s*:\s*(["'`](none|public)["'`]|false)|[({,]\s*public\s*:\s*true/i.test(m)
  && (GuardName.test(callName(m)) || /[({,]\s*(auth\w*|requireAuth|session|roles?|permissions?|scopes?|access)\s*:/i.test(m));

/** Middleware written here that refuses the request on some path, whatever its name (RestCoreMiddleware answers a failed sign-in itself). */
const stopsIt = (c: Ctx, m: string) => { const n = callName(m); return c.rows("kind IN ('function', 'method') AND name IN (?, ?)", n, `${n}.use`).some(r => !!attrs(r).stops); };

/** What runs before handlers: middleware on the route, NestJS guards, as items; a guard written here is shown where it is. */
function beforeIt(c: Ctx, handlers: EdgeRow[], items: Item[]): { names: string[]; all: string[]; guardRuns: string[] } {
  const guards = handlers.flatMap(h => c.edges("src = ? AND rel = 'calls'", h.src).filter(e => attrs(e).via === 'guard'));
  const guardRuns = guards.map(e => e.dst);
  const before = [...new Map(handlers.flatMap(h => ((attrs(h).middleware as string[] | undefined) ?? []).map(m => [m, h] as const))).entries()];
  for (const [m, h] of before) {
    const cls = c.rows("kind = 'class' AND name = ?", callName(m));
    // AuthGuard('jwt'): the Passport strategy of that name does the check.
    // passport.authenticate('local') in Express: the verify function of the strategy registered under that name.
    const own = guards.filter(e => attrs(e).from === m).map(e => e.dst);
    const strategy = /^AuthGuard\(/.test(m) ? c.row(guardRuns.find(id => /Strategy\.validate$/.test(c.name(id))) ?? '')
      : /^passport\.authenticate\(/.test(m) && own.length > 0 ? c.row(own[0]) : null;
    const at = strategy ?? c.row(own[0] ?? guardRuns.find(id => c.name(id) === callName(m) || c.name(id).startsWith(`${callName(m)}.`)) ?? '') ?? (cls.length === 1 ? cls[0] : null);
    // app.use(limiter): shown where the app takes it on.
    const used = (attrs(h).middleware_at as Record<string, [string, number]> | undefined)?.[m];
    items.push({ label: checksRequest(m) || stopsIt(c, m) ? 'check' : 'before', name: strategy ? `${m}: ${strategy.name}` : m, file: at?.file ?? used?.[0] ?? h.evidence_file, line: at?.line_start ?? used?.[1] ?? h.evidence_line });
  }
  return { names: [...new Set(before.filter(([m]) => checksRequest(m) || stopsIt(c, m)).map(([m]) => callName(m)))], all: before.map(([m]) => callName(m)), guardRuns };
}

export function brief(c: Ctx, target: Row): number {
  if (target.kind === 'db_table' || target.kind === 'db_view') return tableBrief(c, target);
  // A model class (a TypeORM entity, a Sequelize model) is asked about as its table.
  const stored = ['class', 'interface', 'type', 'variable'].includes(target.kind) ? tableOf(c, target) : null;
  if (stored) return tableBrief(c, stored);
  // A class that does one thing (a use case, a command handler): what its execute, or its only method, does.
  if (target.kind === 'class') target = mainMethod(c, target) ?? target;
  // The function behind one route: the route is what a person asks about.
  let route: Row | null = target.kind === 'http_route' ? target : null;
  if (!route && Runs.has(target.kind)) {
    const serves = c.edges("src = ? AND rel = 'serves_http'", target.id).filter(e => !attrs(e).test);
    if (serves.length === 1) route = c.row(serves[0].dst) ?? null;
  }
  if (!route && !Runs.has(target.kind)) {
    c.err(`contexus: brief tells about a route or a function; ${target.name} is a ${target.kind.replace('_', ' ')} (try: contexus show ${target.name})`);
    return 1;
  }
  const items: Item[] = [];
  const text: string[] = [];
  let title: string;
  let starts: string[];
  let changeWord = true;
  let page = false;
  let unknown = false;   // its handler could not be followed: nothing is said about what it does
  // Functions already told about (the guards before a route), left out of the checks and the work.
  let skip = new Set<string>();
  const upTo = <T>(xs: T[], label: string, item: (x: T) => Item) => {
    const max = label === 'table' || label === 'cascade' ? MaxItems : Infinity;
    for (const x of xs.slice(0, max)) items.push(item(x));
    if (xs.length > max) items.push({ label, name: `+ ${xs.length - max} more`, file: null, line: null });
  };

  if (route) {
    changeWord = !route.name.startsWith('GET ') && !route.name.startsWith('HEAD ');
    // An API handler before a page of the same address; a page when that is all there is.
    // Asked about one of several handlers (a SvelteKit action): that one, and the forms that name it.
    const every = c.edges("dst = ? AND rel = 'serves_http'", route.id).filter(e => !attrs(e).test);
    const own = route !== target ? every.filter(e => e.src === target.id) : [];
    const serving = own.length > 0 ? own : every;
    // The address as the code writes it keeps the word breaks the stored key lowercases away: BillingAddress.
    title = titleOf(serving.map(e => String(attrs(e).text ?? '')).find(t => sameRoute(t, route.name)) ?? route.name);
    const actions = new Set(serving.map(e => attrs(e).action));
    // deleteArticle is article.delete, as Slack-style APIs name their methods.
    const act = own.length > 0 && actions.size === 1 ? /^([a-z]+)([A-Z]\w*)$/.exec(String([...actions][0] ?? '')) : null;
    if (act && DotVerbs.test(act[1])) title = titleOf(`POST /${act[2][0].toLowerCase()}${act[2].slice(1)}.${act[1]}`);
    const via = (e: EdgeRow) => String(attrs(e).via ?? '');
    const api = serving.filter(e => !via(e).endsWith('page'));
    // A page whose data load functions get (SvelteKit load, Remix loader): the layouts' first, from the outside in.
    const loads = api.filter(e => /load(er)?$/.test(via(e))).sort((x, y) => Number(via(y).includes('layout')) - Number(via(x).includes('layout')) || (x.evidence_file ?? '').length - (y.evidence_file ?? '').length);
    const loadOnly = loads.length > 0 && loads.length === api.length;
    const handlers = loadOnly ? loads : api.length > 0 ? api : serving;
    const senders = c.edges("dst = ? AND rel = 'calls_http'", route.id).filter(e => !attrs(e).test && !isTestRow(c, e.src) && (!every.some(h => attrs(h).action) || actions.has(attrs(e).action)));
    const pageOf = pages(c);
    // A page first, then the app's own code, then scripts, benchmarks and examples that send the same request.
    const sent = [...new Map(senders.map(e => [e.src, e])).values()].sort((x, y) => aside(x.evidence_file) - aside(y.evidence_file) || ordinal(c.name(x.src), c.name(y.src)));
    const named = sent.map(e => ({ e, page: e.evidence_file ? pageOf(e.evidence_file) : null })).sort((x, y) => Number(x.page === null) - Number(y.page === null));
    const guessed = named.filter(n => guess(n.e)).length;
    // A page that sends it from its own form is the page, not GET /login.
    const itself = (n: { e: EdgeRow; page: string | null }) => n.page !== null && show(c, n.e.src) === `GET ${n.page}`;
    // deleteWorkflow in useWorkflowsListStore: the function the call is written in, when it is inside the one that holds it.
    const sender = (e: EdgeRow) => (attrs(e).within ? `${attrs(e).within} in ${show(c, e.src)}` : attrs(e).for ? `${show(c, e.src)} for ${attrs(e).for}` : show(c, e.src));
    if (named.length === 1) {
      const who = itself(named[0]) ? `The page ${named[0].page}` : named[0].page ? `${sender(named[0].e)}, on the page ${named[0].page},` : sender(named[0].e);
      const how = attrs(named[0].e).via === 'form' ? ' when its form is submitted' : attrs(named[0].e).via === 'link' ? ' when its link is followed' : '';
      text.push(guessed ? `${who} likely sends this request: ${Matched}.` : how ? `${who} sends it${how}.` : `${who} sends this request.`);
    } else if (named.length > 1) {
      text.push(`${named.length} places send this request${named.length === 2 ? ':' : ', among them'} ${list(named.slice(0, 2).map(n => itself(n) ? `the page ${n.page}` : sender(n.e) + (n.page ? ` (page ${n.page})` : '')))}.`);
      if (guessed > 0) text.push(`${guessed === named.length ? 'All' : `${guessed}`} of them ${guessed === 1 ? 'is a likely sender' : 'are likely senders'}: ${Matched}.`);
    }
    upTo(named, 'from', n => ({ label: n.page ? 'page' : 'from', name: likely(n.e, sender(n.e)), file: n.e.evidence_file, line: n.e.evidence_line }));
    // An API client's method is used by the screens people see: Product.delete, from useDeleteProduct, from ProductGeneralSection.
    // asMutation(createSharedLink), executeMutation(createSharedLinkMutation): handed on as a value is used too.
    const callersOf = (id: string) => [...new Map(c.edges("dst = ? AND rel IN ('calls', 'references')", id).filter(e => !attrs(e).test && !isTestRow(c, e.src) && e.src !== id).map(e => [e.src, e])).values()];
    if (named.length > 0 && named.length <= 3 && named.every(n => !n.page)) {
      // Store.delete read for CollectionsStore: only CollectionsStore's own code is known to call it for collections.
      const first = named.flatMap(n => callersOf(n.e.src).filter(e => !attrs(n.e).for || c.name(e.src).startsWith(`${attrs(n.e).for}.`)));
      const second = first.length > 0 && first.length <= 4 ? first.flatMap(e => callersOf(e.src)).filter(e => !first.some(f => f.src === e.src)) : [];
      const names = (xs: EdgeRow[]) => [...new Set(xs.map(e => show(c, e.src)))];
      if (first.length > 0 && first.length <= 4) {
        text.push(`${list(names(first))} ${names(first).length === 1 ? 'calls' : 'call'} it${second.length > 0 && second.length <= 4 ? `, from ${list(names(second))}` : ''}.`);
        upTo([...first, ...(second.length <= 4 ? second : [])], 'from', e => ({ label: 'from', name: show(c, e.src), file: e.evidence_file, line: e.evidence_line }));
      }
    }
    if (handlers.length === 0) {
      text.push('Nothing in this repository answers it: the service that does is elsewhere (contexus link finds it).');
      return print(c, target, title, text, items);
    }
    page = api.length === 0;
    // A form action (Remix, SvelteKit) is sent by the page at the same address when its form is submitted.
    // Only when a page is shown at the same address: an action with no page (a resource route) is an endpoint, not a form.
    const pageHere = c.edges("dst = ? AND rel = 'serves_http'", `http:route:GET ${route.name.slice(route.name.indexOf(' ') + 1)}`).some(p => String(attrs(p).via ?? '').endsWith('page'));
    const form = pageHere && api.some(e => String(attrs(e).via ?? '').endsWith('action'));
    if (page) text.push('A page people open in the browser.');
    else if (loadOnly) {
      const layouts = loads.filter(e => via(e).includes('layout')).length, own = loads.length - layouts;
      const who = layouts === 0 ? list(loads.map(e => `${short(c.name(e.src))} in ${posix.basename(e.evidence_file ?? '')}`))
        : `the load functions of ${layouts === 1 ? 'a layout' : `${layouts} layouts`}${own > 0 ? ' and the page' : ''}`;
      text.push(`A page people open in the browser. When it opens, ${who} ${loads.length === 1 ? 'gets' : 'get'} its data.`);
    }
    else if (named.length === 0 && form) text.push(`The page ${String(attrs(api[0]).text ?? route.name).replace(/^\S+ /, '')} sends it when its form is submitted.`);
    else if (named.length === 0) text.push('The reader found no page or code in this repository that sends it.');
    if (loadOnly) for (const h of serving.filter(e => via(e).endsWith('page'))) items.push({ label: 'page', name: (attrs(h).text as string) ?? route.name, file: h.evidence_file, line: h.evidence_line });
    for (const h of handlers) items.push({ label: loadOnly ? 'load' : api.length > 0 ? 'route' : 'page', name: loadOnly ? `${short(c.name(h.src))} for ${(attrs(h).text as string) ?? route.name}` : (attrs(h).text as string) ?? route.name, file: h.evidence_file, line: h.evidence_line });
    // A handler the reader could not follow (http(api.posts.destroy)) is told as such: the function that registers
    // the route is not what runs for it.
    const lost = handlers.filter(h => attrs(h).handler_text);
    unknown = lost.length > 0 && lost.length === handlers.length;
    if (unknown)
      text.push(`Its handler, ${String(attrs(lost[0]).handler_text)}, is not code the reader could follow, so what it does is not known here.`);
    // An object of handlers (SvelteKit's actions): what runs is its functions.
    starts = handlers.filter(h => !attrs(h).handler_text).flatMap(h => {
      const kind = c.row(h.src)?.kind ?? '';
      const members = kind === 'object' ? c.edges("src = ? AND rel = 'has_member'", h.src).map(e => e.dst).filter(id => Runs.has(c.row(id)?.kind ?? '')) : [];
      return members.length > 0 ? members : [h.src];
    });
    const checking = beforeIt(c, handlers, items);
    if (checking.names.length > 0) text.push(`Before it runs, ${some(checking.names, 4)} ${checking.names.length === 1 ? 'checks' : 'check'} the request.`);
    // Decorators that say who may call it, for a guard to read: @RequirePermissions(PermissionsEnum.SUBSCRIBER_WRITE).
    const marks = [...new Set(handlers.flatMap(h => (attrs(h).marks as string[] | undefined) ?? []))];
    if (marks.length > 0) text.push(`It is marked with ${some(marks, 3)}.`);
    for (const m of marks) { const h = handlers.find(x => ((attrs(x).marks as string[] | undefined) ?? []).includes(m))!; items.push({ label: 'marked', name: m, file: h.evidence_file, line: h.evidence_line }); }
    // The rules a ValidationPipe checks the body against: AuthForgotPasswordDto (email IsEmail).
    const validated = [...new Map(handlers.flatMap(h => (attrs(h).validates as { part: string; dto: string; rules: string[]; file: string; line: number; by?: string }[] | undefined) ?? []).map(v => [`${v.part} ${v.dto}`, v])).values()];
    // Nest's ValidationPipe, or the middleware given the schema: validate(userValidation.createUser), celebrate, express-validator.
    for (const by of [...new Set(validated.map(v => v.by ?? 'The ValidationPipe'))]) {
      const these = validated.filter(v => (v.by ?? 'The ValidationPipe') === by);
      const rules = (v: { rules: string[] }) => `${v.rules.slice(0, 3).join('; ')}${v.rules.length > 3 ? `; ${v.rules.length - 3} more` : ''}`;
      text.push(`${by} checks ${list(these.map(v => v.dto === 'express-validator' ? `the ${v.part} (${rules(v)})` : `the ${v.part} against ${v.dto} (${rules(v)})`))} first.`);
    }
    for (const v of validated) items.push({ label: 'check', name: `${v.dto === 'express-validator' ? `express-validator, ${v.part}` : v.dto}: ${v.rules.join('; ')}`, file: v.file, line: v.line });
    // The wrappers themselves (withAuth(handler)) are told about as what runs before it, not as its work.
    const wrappers = new Set(checking.all.map(m => m.split('.').pop()!));
    skip = new Set([...checking.guardRuns, ...starts.flatMap(s => c.edges("src = ? AND rel = 'calls'", s).map(e => e.dst).filter(id => wrappers.has(short(c.name(id)))))]);
  } else {
    title = `${target.name} (${target.kind})`;
    starts = [target.id];
    const w = waysIn(c, target);
    // Ways in that are not routes: a GraphQL resolver (@Mutation), a method run on a schedule (@Cron).
    const selfAction = !!attrs(c.row(target.id) ?? ({} as Row)).server_action;
    const entries = [...(entryOf(c, target.id) && !selfAction ? [target.id] : []), ...w.looseIds].map(id => ({ id, said: entryOf(c, id) })).filter((x): x is { id: string; said: string } => x.said !== null);
    const timed = entries.filter(x => x.said.includes(', on a schedule')), asked = entries.filter(x => !timed.includes(x));
    const routes = [...new Set(w.paths.map(p => p[0]))];
    const Act = 'the server action ', acts = [...new Set(asked.map(x => x.said).filter(x => x.startsWith(Act)).map(x => x.slice(Act.length)))];
    const said = [...new Set(asked.map(x => x.said).filter(x => !x.startsWith(Act))), ...(acts.length === 1 ? [Act + acts[0]] : acts.length > 1 ? [`the server actions ${some(acts, 3)}`] : [])];
    const all = [...routes, ...said], doors = all.slice(0, 3);
    if (selfAction) {
      const by = [...new Set(c.edges("dst = ? AND rel IN ('calls', 'references')", target.id).filter(e => !isTestRow(c, e.src)).map(e => show(c, e.src)))];
      text.push(`It is a server action: it runs on the server when ${by.length > 0 ? some(by, 3) : 'a page'} ${by.length > 1 ? 'call' : 'calls'} it.`);
      items.push({ label: 'entry', name: `${target.name}, a server action ('use server')`, file: c.row(target.id)?.file ?? null, line: c.row(target.id)?.line_start ?? null });
    }
    if (doors.length > 0) text.push(`It runs when ${some(all, 3, w.cut)} ${all.length === 1 && acts.length < 2 && !w.cut ? 'is' : 'are'} called.`);
    if (timed.length > 0) text.push(`It runs on a schedule: ${some(timed.map(x => x.said.replace(', on a schedule (', ' (')), 2)}.`);
    // A listener: the events it handles and the code that emits them (AlbumService.addUsers emits AlbumInvite).
    for (const h of c.edges("src = ? AND rel = 'handles_event'", target.id).filter(e => !attrs(e).test && !attrs(e).every).slice(0, 2)) {
      const by = [...new Map(c.edges("dst = ? AND rel = 'publishes'", h.dst).filter(e => !attrs(e).test && !isTestRow(c, e.src) && e.src !== target.id).map(e => [e.src, e])).values()].sort((x, y) => ordinal(c.name(x.src), c.name(y.src)));
      text.push(`It runs on the event ${c.name(h.dst)}${by.length > 0 ? `, which ${some([...new Set(by.map(e => short(c.name(e.src))))], 3)} ${by.length === 1 ? 'emits' : 'emit'}` : ''}.`);
      for (const e of by.slice(0, 6)) items.push({ label: 'emitted', name: `${short(c.name(e.src))}: emits ${c.name(h.dst)}`, file: e.evidence_file, line: e.evidence_line });
    }
    // A worker: the jobs it runs and the code that queues them (TrashService.handleEmptyTrash queues AssetDelete).
    for (const r of c.edges("src = ? AND rel = 'runs_job'", target.id).filter(e => !attrs(e).test).slice(0, 2)) {
      const by = [...new Map(c.edges("dst = ? AND rel = 'enqueues'", r.dst).filter(e => !attrs(e).test && !isTestRow(c, e.src) && e.src !== target.id).map(e => [e.src, e])).values()].sort((x, y) => ordinal(c.name(x.src), c.name(y.src)));
      text.push(`It runs the job ${c.name(r.dst)}${by.length > 0 ? `, which ${some([...new Set(by.map(e => short(c.name(e.src))))], 3)} ${by.length === 1 ? 'queues' : 'queue'}` : ''}.`);
      for (const e of by.slice(0, 6)) items.push({ label: 'queued', name: `${short(c.name(e.src))}: queues ${c.name(r.dst)}`, file: e.evidence_file, line: e.evidence_line });
    }
    // The code here that sends those requests: what people use to start this work (deleteWorkflow in the dashboard).
    const sentFrom = [...new Map(w.serves.flatMap(s => c.edges("dst = ? AND rel = 'calls_http'", s.dst)).filter(e => !attrs(e).test && !isTestRow(c, e.src)).map(e => [e.src, e])).values()]
      .sort((x, y) => aside(x.evidence_file) - aside(y.evidence_file) || Number(guess(x)) - Number(guess(y)) || ordinal(c.name(x.src), c.name(y.src)));
    if (sentFrom.length > 0) {
      const sender = (e: EdgeRow) => (attrs(e).within ? `${attrs(e).within} in ${show(c, e.src)}` : attrs(e).for ? `${show(c, e.src)} for ${attrs(e).for}` : show(c, e.src));
      const who = [...new Set(sentFrom.map(sender))], guessed = sentFrom.filter(guess).length;
      text.push(`In this repository, ${some(who, 3)} ${who.length === 1 ? 'sends' : 'send'} ${routes.length === 1 ? 'that request' : 'those requests'}${guessed > 0 ? ` (${guessed === sentFrom.length ? 'all' : guessed} likely: ${Matched})` : ''}.`);
      upTo(sentFrom, 'sender', e => ({ label: 'sender', name: likely(e, sender(e)), file: e.evidence_file, line: e.evidence_line }));
    }
    // The code here that sends those GraphQL operations: DeleteWorkspace sends the mutation deleteCurrentWorkspace.
    // A hook a code generator wrote (useDeleteWorkspaceMutation) is said as the code that calls it.
    const generated = (id: string) => !!attrs(c.row(`js:module:${c.row(id)?.file}`) ?? ({} as Row)).generated;
    const gqlFrom = [...new Map([target.id, ...asked.map(x => x.id)].flatMap(id => c.edges("dst = ? AND rel = 'sends_graphql'", id))
      .filter(e => !attrs(e).test && !isTestRow(c, e.src))
      .flatMap(e => generated(e.src) ? c.edges("dst = ? AND rel = 'calls'", e.src).filter(x => !isTestRow(c, x.src)).map(x => ({ ...x, attrs: e.attrs })) : [e])
      .map(e => [e.src, e])).values()].sort((x, y) => aside(x.evidence_file) - aside(y.evidence_file) || ordinal(c.name(x.src), c.name(y.src)));
    if (gqlFrom.length > 0) {
      const who = [...new Set(gqlFrom.map(e => show(c, e.src)))], ops = [...new Set(gqlFrom.map(e => String(attrs(e).text)))];
      text.push(`In this repository, ${some(who, 3)} ${who.length === 1 ? 'sends' : 'send'} ${ops.length === 1 ? `the ${ops[0]}` : 'those operations'}.`);
      upTo(gqlFrom, 'sender', e => ({ label: 'sender', name: `${show(c, e.src)}: ${attrs(e).text}`, file: e.evidence_file, line: e.evidence_line }));
    }
    const direct = [...new Map(c.edges("dst = ? AND rel IN ('calls', 'references', 'creates')", target.id).filter(e => !isTestRow(c, e.src)).map(e => [e.src, e])).values()];
    const callers = direct.map(e => show(c, e.src));
    for (const d of routes.filter(d => !callers.includes(d))) items.push({ label: 'route', name: d, file: null, line: null });
    for (const x of entries) items.push({ label: 'entry', name: x.said, file: c.row(x.id)?.file ?? null, line: c.row(x.id)?.line_start ?? null });
    // The guards on a resolver, its class's then its own, the order Nest runs them in: @UseGuards(GqlAuthGuard).
    const holderOf = (id: string) => c.edges("dst = ? AND rel = 'has_member'", id)[0]?.src;
    const guardsOf = (id: string) => [holderOf(id), id].filter((x): x is string => !!x).flatMap(x => ((attrs(c.row(x) ?? ({} as Row)).decorators as string[] | undefined) ?? []))
      .flatMap(d => /^UseGuards\(([^)]*)\)/.exec(d)?.[1].split(',').map(g => g.trim().replace(/^new\s+/, '').replace(/\(.*$/, '')).filter(g => g.length > 0) ?? []);
    for (const x of asked.slice(0, 2)) {
      const g = [...new Set(guardsOf(x.id))];
      if (g.length > 0) text.push(`On ${x.said.replace(/ \(.*$/, '')}, ${some(g, 3)} ${g.length === 1 ? 'checks' : 'check'} the request first.`);
    }
    upTo(direct, 'from', e => ({ label: 'from', name: calledFrom(c, e.src), file: e.evidence_file, line: e.evidence_line }));
    // What checks the request on the routes that lead here; said for all of them only when it is on all of them.
    const checking = beforeIt(c, w.serves, items);
    if (checking.names.length > 0) {
      const routeOf = (e: EdgeRow) => (attrs(e).text as string) ?? c.name(e.dst);
      const everywhere = checking.names.filter(n => w.serves.every(s => ((attrs(s).middleware as string[] | undefined) ?? []).some(m => callName(m) === n)));
      const partly = checking.names.filter(n => !everywhere.includes(n));
      if (everywhere.length > 0) text.push(`Before it runs, ${some(everywhere, 4)} ${everywhere.length === 1 ? 'checks' : 'check'} the request.`);
      // Checks on the same routes in one sentence: On DELETE /workflows/:id, A and B check the request first.
      const groups = new Map<string, { on: string[]; names: string[] }>();
      for (const n of partly) {
        const on = [...new Set(w.serves.filter(s => ((attrs(s).middleware as string[] | undefined) ?? []).some(m => callName(m) === n)).map(routeOf))];
        const g = groups.get(on.join('\n')) ?? groups.set(on.join('\n'), { on, names: [] }).get(on.join('\n'))!;
        g.names.push(n);
      }
      for (const { on, names } of [...groups.values()].slice(0, 2))
        text.push(`On ${list([...on.slice(0, 2), ...(on.length > 2 ? [`${on.length - 2} more`] : [])])}, ${some(names, 4)} ${names.length === 1 ? 'checks' : 'check'} the request first.`);
    }
  }

  const depth = reach(c, starts, page);
  const ids = [...depth.keys()];
  const work = workDepth(c, starts, depth, page);
  const inward = (id: string) => work.get(id) ?? depth.get(id)!;

  // Checks: those the handler calls itself, then those one call further in that are not shared by much else.
  // authorize(user, "delete", document): a permission asked about by its action, also through a function kept in a variable.
  const asked = [...new Map(starts.flatMap(s => c.edges("src = ? AND rel = 'calls'", s)).filter(e => typeof attrs(e).text === 'string').map(e => [attrs(e).text as string, e])).values()];
  // A check most of the code calls, further in than a direct call, says little (ensureMaxLength): unless it is about access
  // (requireAccess, checkPermission), or nothing nearer checks anything.
  const checksAt = (d: number, wide: boolean) => ids.filter(id => (d === 1 ? inward(id) <= 1 && !starts.includes(id) : inward(id) === d)
    && (wide || depth.get(id) === 1 || callers(c, id) < SharedCallers || AccessWord.test(short(c.name(id))))
    && !skip.has(id) && isCheck(short(c.name(id))) && !makes(c, id) && !asked.some(e => e.dst === id));
  const nearChecks = checksAt(1, false);
  const checks = [...nearChecks, ...checksAt(2, nearChecks.length === 0 && asked.length === 0)];
  // A helper every handler calls first (parseRequest) is not followed, but a check it runs itself (checkAuth) is said, with it.
  const sharedChecks = [...new Map(ids.filter(id => depth.get(id) === 1 && !starts.includes(id) && callers(c, id) >= SharedCallers)
    .flatMap(h => c.edges("src = ? AND rel = 'calls'", h).filter(e => isCheck(short(c.name(e.dst))) && !makes(c, e.dst) && !checks.includes(e.dst) && !skip.has(e.dst)).map(e => [e.dst, { h, e }] as const))).values()]
    // A guard or interceptor already said to check the request is not said again by what it runs.
    .filter(x => !items.some(i => i.label === 'check' && i.name.split('(')[0] === short(c.name(x.h)).split('.')[0]));
  // A check every call to which, in this work, is made under a condition runs only then: checkPasswordPolicy when 'password' in data.
  const onlyWhen = (id: string): string | null => {
    const into = ids.filter(x => x !== id).flatMap(x => c.edges("src = ? AND rel IN ('calls', 'creates') AND dst = ?", x, id));
    if (into.length === 0 || !into.every(e => typeof attrs(e).when === 'string')) return null;
    const ws = [...new Set(into.map(e => attrs(e).when as string))].sort(ordinal);
    return ws.length === 1 ? `when ${ws[0]}` : ws.length === 2 ? `when ${ws[0]} or ${ws[1]}` : `under one of ${ws.length} conditions`;
  };
  const always = checks.filter(id => !onlyWhen(id)), sometimes = checks.filter(id => onlyWhen(id));
  const checkNames = [...asked.map(e => attrs(e).text as string), ...always.map(id => short(c.name(id))), ...sharedChecks.map(x => `${short(c.name(x.e.dst))} (in ${short(c.name(x.h))})`)];
  const when1 = sometimes.length === 1 ? onlyWhen(sometimes[0])! : null;
  const whenSaid = sometimes.length === 0 ? '' : when1 && when1.length <= 45 ? `${short(c.name(sometimes[0]))} only ${when1}`
    : `${some(sometimes.map(id => short(c.name(id))), 4)}, ${sometimes.length === 1 ? 'only under a condition' : 'each only under a condition'}`;
  if (checkNames.length > 0 || whenSaid)
    text.push(`It runs the check${checkNames.length + sometimes.length === 1 ? '' : 's'} ${[...(checkNames.length > 0 ? [some(checkNames, 4)] : []), ...(whenSaid ? [whenSaid] : [])].join(', and ')}.`);
  upTo(asked, 'check', e => ({ label: 'check', name: attrs(e).text as string, file: e.evidence_file, line: e.evidence_line }));
  upTo(checks, 'check', id => ({ label: 'check', name: `${short(c.name(id))}${onlyWhen(id) ? ` ${onlyWhen(id)}` : ''}`, file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null }));
  upTo(sharedChecks, 'check', x => ({ label: 'check', name: `${short(c.name(x.e.dst))}, in ${short(c.name(x.h))}`, file: x.e.evidence_file, line: x.e.evidence_line }));

  // Where it refuses: in the handler, what it calls, and one call further, but not in code shared by much else.
  if (!page) {
    const inWork = ids.filter(id => inward(id) <= 2 && callers(c, id) < SharedCallers).sort((x, y) => inward(x) - inward(y) || ordinal(c.name(x), c.name(y)));
    const refusals = inWork.flatMap(id => c.edges("src = ? AND rel = 'refuses'", id).sort((x, y) => ordinal(x.evidence_file ?? '', y.evidence_file ?? '') || (x.evidence_line ?? 0) - (y.evidence_line ?? 0)));
    // What it says, with the status or code it gives when that is not just the error's name: "Admins cannot be deleted" (403).
    const why = (e: EdgeRow) => {
      const at = attrs(e), code = c.name(e.dst);
      if (at.message) return `"${at.message}"${code !== at.error ? ` (${code})` : ''}`;
      return at.error === 'status' ? `status ${code}` : /^\d+$/.test(code) && at.error ? `${at.error}(${code})` : code;
    };
    const reasons = [...new Set(refusals.map(why))];
    if (reasons.length > 0) text.push(`${route ? 'It refuses the request' : 'It stops'} with ${some(reasons, 3)}.`);
    const shown = [...new Map(refusals.map(e => [`${why(e)} ${attrs(e).when ?? ''}`, e])).values()];
    upTo(shown, 'refuses', e => ({ label: 'refuses', name: `${why(e)}${attrs(e).when ? ` when ${attrs(e).when}` : ''}`, file: e.evidence_file, line: e.evidence_line }));
  }

  // Values the code checks with a validation library: validator.isEmail(req.body.email), mailChecker.isValid(email).
  const valueChecks = [...new Map(ids.filter(id => (depth.get(id) ?? 9) <= 2).flatMap(id => c.edges("src = ? AND rel = 'guards'", id)).map(e => [String(attrs(e).text), e])).values()];
  // Said as read: a call whose result the request can stop on, one nothing takes, and one whose result was not followed.
  const checkNamed = (es: EdgeRow[]) => some([...new Set(es.map(e => callName(String(attrs(e).text))))].sort(ordinal), 3);
  const stopping = valueChecks.filter(e => attrs(e).stops != null), unused = valueChecks.filter(e => attrs(e).unused === true);
  const unsure = valueChecks.filter(e => attrs(e).stops == null && attrs(e).unused !== true);
  if (stopping.length > 0) text.push(`It checks values with ${checkNamed(stopping)}, and the request can stop on the result.`);
  if (unsure.length > 0) text.push(`It calls ${checkNamed(unsure)} on values; what happens when ${unsure.length === 1 ? 'the check fails' : 'one fails'} was not worked out.`);
  if (unused.length > 0) text.push(`It calls ${checkNamed(unused)}, but does not use the result.`);
  const onFail = (e: EdgeRow) => attrs(e).stops != null ? `, can stop at line ${attrs(e).stops}` : attrs(e).unused === true ? ', result not used' : ', what follows not worked out';
  upTo(valueChecks, 'check', e => ({ label: 'check', name: `${attrs(e).text} in ${show(c, e.src)}${onFail(e)}`, file: e.evidence_file, line: e.evidence_line }));

  // Where the handler stops before its work under a condition: a redirect, or the page shown again.
  // Only before the work: a stop after the call that changes the tables is the end of the work, not a stop.
  const leads = new Set(ids.filter(id => c.edges("src = ? AND rel = 'writes_table'", id).length > 0));
  for (let grew = true; grew;) {
    grew = false;
    for (const id of ids) if (!leads.has(id) && c.edges("src = ? AND rel IN ('calls', 'creates')", id).some(e => leads.has(e.dst))) { leads.add(id); grew = true; }
  }
  const workAt = (s: string) => Math.min(...c.edges("src = ? AND rel IN ('calls', 'creates', 'writes_table')", s).filter(e => e.rel === 'writes_table' || leads.has(e.dst)).map(e => e.evidence_line ?? Infinity));
  const exits = [...new Map(starts.flatMap(s => c.edges("src = ? AND rel = 'exits'", s).filter(e => (e.evidence_line ?? 0) < workAt(s))).map(e => [`${e.evidence_file}:${e.evidence_line}`, e])).values()]
    .sort((x, y) => ordinal(x.evidence_file ?? '', y.evidence_file ?? '') || (x.evidence_line ?? 0) - (y.evidence_line ?? 0));
  const exitWhats = [...new Set(exits.map(e => attrs(e).what as string))];
  if (exitWhats.length > 0) text.push(`It can stop before its work, with ${some(exitWays(exitWhats), 3)}.`);
  upTo(exits, 'stops', e => ({ label: 'stops', name: `${attrs(e).what}: ${attrs(e).text} when ${attrs(e).when}`, file: e.evidence_file, line: e.evidence_line }));

  // The main line of the work: from the start, the call under which most of what it changes happens, while one call
  // has more than half of it. Shared code and the place the work splits end it.
  // Said where it changes a table; where none is known, what the handler hands the work to is said instead.
  const line = ids.some(id => c.edges("src = ? AND rel = 'writes_table'", id).length > 0) ? mainLine(c, starts, depth) : [];
  const lineNames = [...new Set(line.map(id => show(c, id)))];
  if (lineNames.length > 0) {
    text.push(`The work runs through ${lineNames.slice(0, 4).join(', then ')}${lineNames.length > 4 ? `, and ${lineNames.length - 4} more` : ''}.`);
    for (const id of [...new Map(line.map(id => [show(c, id), id])).values()].slice(0, 4))
      items.push({ label: 'through', name: show(c, id), file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null });
  }

  // What it changes in the database, and what it only reads.
  // A change made in a catch, or by code only a catch calls, undoes a failed step (deletes the row it just added): said apart, not as the work.
  // Code only the checks before the handler run (a sign-in strategy that records the session's last use) changes
  // tables while checking the request, not as the work: said apart.
  const checkSide = skip.size > 0 ? new Set(reach(c, [...skip], page).keys()) : new Set<string>();
  const workSide = skip.size > 0 ? new Set(reach(c, starts, page, false, skip).keys()) : null;
  const byChecks = (e: EdgeRow) => workSide !== null && checkSide.has(e.src) && !workSide.has(e.src);
  const checkWrites = ids.flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id)).filter(byChecks);
  const allWrites = ids.flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id)).filter(e => !byChecks(e));
  const mainWork = reach(c, starts, page, true);
  const writes = allWrites.filter(e => !attrs(e).on_failure && (mainWork.has(e.src) || !depth.has(e.src) || mainWork.size >= 400));
  const undo = allWrites.filter(e => !writes.includes(e));
  const reads = ids.flatMap(id => c.edges("src = ? AND rel = 'reads_table'", id));
  const byName = (e: EdgeRow) => e.provenance === 'inferred' && !!attrs(e).by_name;
  const byOp = new Map<string, Set<string>>();
  for (const e of writes) { const w = opWord(attrs(e).op as string | undefined); (byOp.get(w) ?? byOp.set(w, new Set()).get(w)!).add(c.name(e.dst)); }
  // Said as done only when nothing on the way is a condition; the rest it can do.
  const sure = reach(c, starts, page, 'sure');
  const maybeWrites = writes.filter(e => attrs(e).cond || depth.has(e.src) && !sure.has(e.src) && sure.size < 400);
  const surely = new Map<string, Set<string>>(), maybe = new Map<string, Set<string>>();
  for (const e of writes) { const w = opWord(attrs(e).op as string | undefined), to = maybeWrites.includes(e) ? maybe : surely; (to.get(w) ?? to.set(w, new Set()).get(w)!).add(c.name(e.dst)); }
  for (const [w, set] of surely) { const too = maybe.get(w); if (too) { for (const t of set) too.delete(t); if (too.size === 0) maybe.delete(w); } }
  const Ops = ['deletes rows from', 'marks rows as deleted in', 'adds rows to', 'changes rows in', 'writes to'];
  const phrases = Ops.filter(w => surely.has(w)).map(w => `${w} ${tables([...surely.get(w)!])}`);
  const canPhrases = Ops.filter(w => maybe.has(w)).map(w => `${w.replace(/^(\w+?)s /, '$1 ')} ${tables([...maybe.get(w)!])}`);
  const joined = (ps: string[]) => ps.length <= 2 ? ps.join(', and ') : `${ps.slice(0, -1).join(', ')}, and ${ps[ps.length - 1]}`;
  // POST /notes/{} that only deletes is deleting a note, whatever the method says.
  if (/^Changing /.test(title) && byOp.size === 1 && (byOp.has('deletes rows from') || byOp.has('marks rows as deleted in'))) title = title.replace(/^Changing /, 'Deleting ');
  // Soft deletes said as such: the rows stay, marked deleted.
  const softly = writes.filter(e => attrs(e).soft);
  if (phrases.length > 0) text.push(`It ${joined(phrases)}.`);
  else if (reads.length > 0) text.push(`It reads ${tables([...new Set(reads.map(e => c.name(e.dst)))])}${changeWord && canPhrases.length === 0 ? ', and the reader found no table it changes' : ''}.`);
  if (canPhrases.length > 0) text.push(`Depending on conditions in the code (an if, ?: or ?. on the way), it can ${phrases.length > 0 ? 'also ' : ''}${joined(canPhrases)}.`);
  // A change told only by a repository method's name (deleteBySubscriber deletes) is said as worked out; a read so known
  // is marked on the table's line.
  const guessed = writes.filter(e => !writes.some(o => o.dst === e.dst && !byName(o)));
  if (guessed.length > 0) {
    const methods = [...new Set(guessed.map(e => String(attrs(e).by_name)))].sort(ordinal);
    const ts = [...new Set(guessed.map(e => c.name(e.dst)))];
    const whole = ts.length === new Set(writes.map(e => e.dst)).size;
    text.push(`${whole ? (ts.length === 1 && byOp.size === 1 ? 'That change is' : 'Those changes are') : `The ${ts.length === 1 ? 'change' : 'changes'} to ${tables(ts)} ${ts.length === 1 ? 'is' : 'are'}`} worked out from the ${methods.length === 1 ? 'name of the repository method' : 'names of the repository methods'} it calls (${some(methods, 3)}).`);
  }
  if (checkWrites.length > 0) {
    const ops = new Map<string, Set<string>>();
    for (const e of checkWrites) { const w = opWord(attrs(e).op as string | undefined); (ops.get(w) ?? ops.set(w, new Set()).get(w)!).add(c.name(e.dst)); }
    text.push(`While checking the request, it ${list([...ops].map(([w, t]) => `${w} ${tables([...t])}`))} (${some([...new Set(checkWrites.map(e => show(c, e.src)))], 2)}).`);
  }
  if (undo.length > 0) {
    const ops = new Map<string, Set<string>>();
    for (const e of undo) { const w = opWord(attrs(e).op as string | undefined); (ops.get(w) ?? ops.set(w, new Set()).get(w)!).add(c.name(e.dst)); }
    text.push(`If a step fails, it ${list([...ops].map(([w, t]) => `${w} ${tables([...t])}`))}.`);
  }
  // Work started and let go (setTimeout(() => refresh()), void sendMail()): not this work's, said apart.
  const letGo = [...new Map(ids.filter(id => !skip.has(id)).sort((a, b) => depth.get(a)! - depth.get(b)!)
    .flatMap(id => c.edges("src = ? AND rel IN ('calls', 'references', 'creates') ORDER BY evidence_file, evidence_line", id))
    .filter(e => attrs(e).background && c.row(e.dst) && !attrs(e).test).map(e => [e.dst, e] as const)).values()];
  if (letGo.length > 0) {
    const by = [...new Set(letGo.map(e => e.src))];
    const starters = by.map(s => { const es = letGo.filter(e => e.src === s); return `${show(c, s)} starts ${some(es.map(e => show(c, e.dst)), 2)} (${some([...new Set(es.map(e => String(attrs(e).background)))], 2)})`; });
    text.push(`Some work runs in the background, and nothing here waits for it: ${some(starters, 2)}. What that changes is not in this answer (contexus brief ${show(c, letGo[0].dst)} gives it).`);
    for (const e of letGo) items.push({ label: 'later', name: `${show(c, e.dst)}, started by ${show(c, e.src)} (${attrs(e).background})`, file: e.evidence_file, line: e.evidence_line });
  }
  // A table it also deletes from (a permanent delete beside the trash) keeps its rows only on the soft path.
  const hard = new Set(writes.filter(e => opWord(attrs(e).op as string | undefined) === 'deletes rows from').map(e => e.dst));
  const kept = softly.filter(e => !hard.has(e.dst)), both = softly.filter(e => hard.has(e.dst));
  if (kept.length > 0) text.push(`The rows stay in ${tables([...new Set(kept.map(e => c.name(e.dst)))])}: a delete only marks them as deleted (${list([...new Set(kept.map(e => String(attrs(e).soft)))].sort(ordinal))}).`);
  if (both.length > 0) text.push(`Rows in ${tables([...new Set(both.map(e => c.name(e.dst)))])} are marked as deleted on one path (${list([...new Set(both.map(e => String(attrs(e).soft)))].sort(ordinal))}) and deleted on another.`);
  // A change to a table named only when the program runs: trx(this.collection).delete().
  // Not when the service's own table is known: UsersService's deletes are the rows of users.
  const serviceTable = new Set(writes.filter(e => /through a repository/.test(String(attrs(e).via ?? ''))).map(e => opWord(attrs(e).op as string | undefined)));
  const runtime = ids.filter(id => !skip.has(id)).flatMap(id => c.edges("src = ? AND rel = 'writes_runtime_table'", id))
    .filter(e => !attrs(e).on_failure && !serviceTable.has(opWord(attrs(e).op as string | undefined)));
  if (runtime.length > 0) {
    const ops = [...new Set(runtime.map(e => opWord(attrs(e).op as string | undefined)))];
    text.push(`It ${phrases.length > 0 ? 'also ' : ''}${list(ops)} a table named only when it runs (${some([...new Set(runtime.map(e => `${attrs(e).text} in ${show(c, e.src)}`))], 2)}).`);
  }
  upTo(runtime, 'table', e => ({ label: 'table', name: `named when it runs: ${opWord(attrs(e).op as string | undefined).split(' ')[0]}, ${attrs(e).text} in ${show(c, e.src)}`, file: e.evidence_file, line: e.evidence_line }));
  // Code that hands its data to a service outside: the outside calls say where it goes.
  // Client code whose requests this repository answers: the server's tables are told about with those requests.
  const outside = ids.some(id => c.edges("src = ? AND rel = 'calls_http'", id).some(e => !attrs(e).test && (!route || c.edges("dst = ? AND rel = 'serves_http'", e.dst).length === 0))
    || !route && c.edges("src = ? AND rel = 'sends_graphql'", id).some(e => !attrs(e).test));
  const noTable = phrases.length === 0 && reads.length === 0 && runtime.length === 0 && changeWord && !outside && !unknown ? (c.rows("kind = 'db_table'").length > 0 ? 'The reader found no table it reads or changes.'
    : 'The reader found no tables in this repository (it reads Prisma schemas, .sql files, TypeORM, Sequelize, Mongoose, Drizzle, MikroORM, Objection, Knex and Kysely), so what it stores is not known here.') : null;
  // Steps a reader looks for, up to 4 calls in (6 in code few places call), in this repository or a package: sign-in, tokens, passwords, the audit trail, transactions.
  const steps: { kind: string; name: string; file: string | null; line: number | null }[] = [];
  for (const id of ids.filter(id => (depth.get(id)! <= 4 || depth.get(id)! <= 6 && callers(c, id) <= 2) && !isTestRow(c, id) && !skip.has(id))
    .sort((a, b) => depth.get(a)! - depth.get(b)! || ordinal(c.name(a), c.name(b)))) {
    // A check is said as a check, the handler is the action itself; what they call in a package (bcrypt.compare) is still a step.
    const kind = checks.includes(id) || starts.includes(id) ? null : stepOf(short(c.name(id)));
    if (kind) { steps.push({ kind, name: short(c.name(id)), file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null }); continue; }
    // A package's function, unless the function that calls it is a step itself.
    for (const e of c.edges("src = ? AND rel = 'calls'", id).filter(e => e.dst.startsWith('js:external:')).sort((x, y) => (x.evidence_line ?? 0) - (y.evidence_line ?? 0))) {
      const k = stepOf(c.name(e.dst));
      if (k) steps.push({ kind: k, name: `${c.name(e.dst)} in ${short(c.name(id))}`, file: e.evidence_file, line: e.evidence_line });
    }
  }
  // Where no table is known, the functions the handler hands the work to (a step above is said there).
  if (writes.length === 0 && !page) {
    // Not the work: a check asked with what it is asked (can(…)), a helper that writes a refusal (unauthorized()), code many handlers share.
    const askedOf = new Set(asked.map(e => e.dst));
    const refusedAt = new Set(starts.flatMap(s => c.edges("src = ? AND rel = 'refuses'", s)).map(e => `${e.src} ${e.evidence_line}`));
    const answers = new Set(starts.flatMap(s => c.edges("src = ? AND rel = 'calls'", s)).filter(e => refusedAt.has(`${e.src} ${e.evidence_line}`)).map(e => e.dst));
    const work = ids.filter(id => depth.get(id) === 1 && !checks.includes(id) && !skip.has(id) && !askedOf.has(id) && !answers.has(id) && callers(c, id) < SharedCallers
      && !/(Error|Exception)$|(Config|Settings)(Service)?\.\w+$/.test(short(c.name(id))) && !steps.some(x => x.name === short(c.name(id))));
    if (work.length > 0) text.push(`It hands the work to ${some(work.map(id => short(c.name(id))), 3)}.`);
    upTo(work, 'does', id => ({ label: 'does', name: short(c.name(id)), file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null }));
  }
  // Beside the tables: other work the handler hands on, by a name that does something (deleteUserAIAgentData, syncSearchIndex).
  if (writes.length > 0 && !page) {
    const said = new Set(steps.map(x => x.name.split(' in ')[0]));
    // What is said elsewhere: mail and queues, tables, run-time tables, calls to other services.
    const sendsOut = (id: string, k = 0): boolean => c.edges("src = ? AND rel IN ('writes_table', 'writes_runtime_table', 'calls_http')", id).length > 0
      || c.edges("src = ? AND rel IN ('calls', 'creates')", id).some(e => attrs(c.row(e.dst) ?? ({} as Row)).service || k < 2 && depth.has(e.dst) && sendsOut(e.dst, k + 1));
    const side = ids.filter(id => depth.get(id) === 1 && !leads.has(id) && !checks.includes(id) && !skip.has(id) && !starts.includes(id) && callers(c, id) < SharedCallers
      && !isTestRow(c, id) && Runs.has(c.row(id)?.kind ?? '') && SideWork.test(short(c.name(id)).split('.').pop() ?? '') && !NotSideWork.test(short(c.name(id))) && !said.has(short(c.name(id)))
      // sendWelcome, which sends mail: said with the mail it sends.
      && !sendsOut(id));
    if (side.length > 0) text.push(`Beside that it hands work to ${some(side.map(id => short(c.name(id))), 3)}.`);
    upTo(side, 'does', id => ({ label: 'does', name: short(c.name(id)), file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null }));
  }
  if (noTable) text.push(noTable);
  const writers = [...new Set(writes.map(e => e.src))].sort((a, b) => (depth.get(a)! - depth.get(b)!) || ordinal(c.name(a), c.name(b)));
  upTo(writers.filter(w => !starts.includes(w)), 'changes', w => {
    const ops = new Set(writes.filter(e => e.src === w).map(e => opWord(attrs(e).op as string | undefined)));
    return { label: ops.size === 1 && !ops.has('marks rows as deleted in') ? [...ops][0].split(' ')[0] : 'changes', name: short(c.name(w)), file: c.row(w)?.file ?? null, line: c.row(w)?.line_start ?? null };
  });
  // Each table on its own line, at the place the schema declares it.
  const tableOps = new Map<string, Set<string>>();
  for (const e of writes) (tableOps.get(e.dst) ?? tableOps.set(e.dst, new Set()).get(e.dst)!).add(opShort(opWord(attrs(e).op as string | undefined)));
  for (const e of undo) (tableOps.get(e.dst) ?? tableOps.set(e.dst, new Set()).get(e.dst)!).add(`${opShort(opWord(attrs(e).op as string | undefined))} if a step fails`);
  for (const e of checkWrites) (tableOps.get(e.dst) ?? tableOps.set(e.dst, new Set()).get(e.dst)!).add(`${opShort(opWord(attrs(e).op as string | undefined))} while checking`);
  for (const e of reads) if (!tableOps.has(e.dst)) tableOps.set(e.dst, new Set(['reads']));
  // The model and the repository the code names it by, when not the table's own name: messages (Message, through MessageRepository).
  const known = (t: string) => {
    const model = attrs(c.row(t) ?? ({} as Row)).model as string | undefined;
    const forms = (x: string) => { const b = x.toLowerCase().replace(/[^a-z0-9]/g, ''); return [b, b.replace(/s$/, ''), b.replace(/es$/, ''), b.replace(/ies$/, 'y')]; };
    const same = (a: string) => forms(a).some(f => forms(c.name(t)).includes(f));
    const repos = [...new Set([...allWrites, ...reads].filter(e => e.dst === t).map(e => attrs(e).repository as string | undefined).filter((r): r is string => !!r))].sort(ordinal);
    const parts = [...(model && !same(model) ? [model] : []), ...(repos.length > 0 ? [`through ${list(repos.slice(0, 2))}`] : [])];
    return parts.length > 0 ? ` (${parts.join(', ')})` : '';
  };
  // A table it only reads: by what, nearest the handler first (user: reads in UsersRepository.findByEmail).
  const readBy = (t: string) => {
    const by = [...new Set(reads.filter(e => e.dst === t && !starts.includes(e.src)).sort((x, y) => depth.get(x.src)! - depth.get(y.src)! || ordinal(c.name(x.src), c.name(y.src))).map(e => short(c.name(e.src))))];
    return by.length === 0 ? '' : ` in ${list([...by.slice(0, 2), ...(by.length > 2 ? [`${by.length - 2} more`] : [])])}`;
  };
  // An operation known only from a method's name is marked so: deletes (by name).
  const marked = (t: string, op: string) => op === 'reads' ? (reads.some(e => e.dst === t) && reads.filter(e => e.dst === t).every(byName) ? ' (by name)' : '')
    : (() => { const of = writes.filter(e => e.dst === t && opShort(opWord(attrs(e).op as string | undefined)) === op); return of.length > 0 && of.every(byName) ? ' (by name)' : ''; })();
  // Cited where it is declared, unless that is another app's table of the same name: then where this code uses it.
  // Cited where this work does it: the change nearest the handler, else the nearest read. The table's own
  // declaration is what `brief <table>` cites; a migration that renamed it is not where anything happens.
  const cite = (t: string) => {
    const near = (es: EdgeRow[]) => es.filter(e => e.dst === t && e.evidence_file)
      .sort((x, y) => (depth.get(x.src) ?? 99) - (depth.get(y.src) ?? 99) || ordinal(x.evidence_file!, y.evidence_file!) || (x.evidence_line ?? 0) - (y.evidence_line ?? 0))[0];
    const at = near(writes) ?? near(checkWrites) ?? near(undo) ?? near(reads);
    return at ? { file: at.evidence_file, line: at.evidence_line } : { file: c.row(t)?.file ?? null, line: c.row(t)?.line_start ?? null };
  };
  upTo([...tableOps.keys()].sort((x, y) => ordinal(c.name(x), c.name(y))), 'table', t => ({ label: 'table', name: `${c.name(t)}${known(t)}: ${[...tableOps.get(t)!].sort(ordinal).map(op => op + marked(t, op)).join(', ')}${tableOps.get(t)!.size === 1 && tableOps.get(t)!.has('reads') ? readBy(t) : ''}`, ...cite(t) }));

  // Rows the database deletes with a deleted row (onDelete: Cascade in the schema), followed down, and links it empties.
  // The table the action is about first (Deleting a team: Team), then those deleted nearest the handler: their rows come first in a cut list.
  const forms = (x: string) => { const b = x.toLowerCase().replace(/[^a-z0-9]/g, ''); return [b, b.replace(/s$/, ''), b.replace(/es$/, ''), b.replace(/ies$/, 'y')]; };
  const subject = forms(/^\w+ing (?:an? |the )?(.+)$/.exec(title)?.[1] ?? '');
  const about = (t: string) => forms(c.name(t)).some(f => subject.includes(f)) ? 0 : 1;
  const nearest = (t: string) => Math.min(99, ...writes.filter(w => w.dst === t).map(w => depth.get(w.src) ?? 99));
  const deleted = [...tableOps.keys()].filter(t => tableOps.get(t)!.has('deletes')).sort((a, b) => about(a) - about(b) || nearest(a) - nearest(b) || ordinal(c.name(a), c.name(b)));
  const cascade: { e: EdgeRow; parent: string }[] = [];
  const seen = new Set(deleted);
  // A relation counts only in the project that declares the table: two apps of a monorepo can both have a users table.
  const projectOf = projectDirs(c);
  const sameProject = (t: string, file: string | null | undefined) => !c.row(t)?.file || projectOf(c.row(t)?.file) === projectOf(file);
  for (let d = 0, level = deleted; d < 3 && level.length > 0; d++) {
    const next: string[] = [];
    for (const t of level)
      for (const e of c.edges("dst = ? AND rel = 'relates_to'", t).sort((x, y) => ordinal(c.name(x.src), c.name(y.src)))) {
        const how = attrs(e).on_delete;
        if ((how !== 'Cascade' && how !== 'SetNull') || seen.has(e.src) || !sameProject(t, e.evidence_file)) continue;
        seen.add(e.src);
        cascade.push({ e, parent: t });
        if (how === 'Cascade') next.push(e.src);
      }
    level = next;
  }
  const gone = cascade.filter(x => attrs(x.e).on_delete === 'Cascade'), emptied = cascade.filter(x => attrs(x.e).on_delete === 'SetNull');
  if (gone.length > 0) text.push(`With ${deleted.length === 1 ? 'each deleted row' : 'the deleted rows'}, the database also deletes the rows that belong to ${deleted.length === 1 ? 'it' : 'them'} in ${tables(gone.map(x => c.name(x.e.src)))}${emptied.length > 0 ? `, and empties the link to ${deleted.length === 1 ? 'it' : 'them'} in ${tables(emptied.map(x => c.name(x.e.src))).replace(/^the table /, '')}` : ''}.`);
  else if (emptied.length > 0) text.push(`The database empties the link to the deleted ${deleted.length === 1 ? 'row' : 'rows'} in ${tables(emptied.map(x => c.name(x.e.src)))}.`);
  // Where the rule is written: the SQL line, when a model gives the relation and the SQL what happens on a delete.
  const ruleAt = (e: EdgeRow) => /^(.*):(\d+)$/.exec(String(attrs(e).on_delete_at ?? ''));
  upTo(cascade, 'cascade', x => ({ label: attrs(x.e).on_delete === 'Cascade' ? 'cascade' : 'set null', name: `${c.name(x.e.src)}${attrs(x.e).on_delete === 'Cascade' ? ': deleted with' : `.${attrs(x.e).property}: emptied when deleting`} ${c.name(x.parent)}`,
    file: ruleAt(x.e)?.[1] ?? x.e.evidence_file, line: ruleAt(x.e) ? Number(ruleAt(x.e)![2]) : x.e.evidence_line }));

  // Triggers on a changed table: the database runs them with the change, and they change tables of their own.
  const event = (w: string) => w === 'adds' ? 'insert' : w === 'deletes' ? 'delete' : 'update';
  const fired: { trigger: string; on: string; events: string[]; writes: EdgeRow[]; hook: boolean; inherited: boolean; name: string; file: string | null; line: number | null }[] = [];
  // Rows the database deletes with a deleted row fire that table's delete triggers too.
  const changed = new Map(tableOps);
  for (const x of gone) if (!changed.has(x.e.src)) changed.set(x.e.src, new Set(['deletes']));
  // A model's hooks run when the change goes through the model: not for knex('comments').update() or SQL, nor for rows the database deletes.
  const throughModel = new Set(writes.filter(e => !/^(Knex|Kysely|SQL in code)$/.test(String(attrs(e).via ?? ''))).map(e => e.dst));
  for (const [t, ops] of changed) {
    if (ops.has('reads') && ops.size === 1) continue;
    for (const w of c.edges("dst = ? AND rel = 'watches_table'", t)) {
      if (!sameProject(t, w.evidence_file) || attrs(w).hook && !throughModel.has(t)) continue;
      const events = (attrs(w).events as string[] | undefined) ?? [];
      if (events.length > 0 && ![...ops].some(o => o === 'writes' || events.includes(event(o)))) continue;
      // What the hook writes, also through the code it calls (Model.afterDestroyEvent -> insertEvent -> models.event.create).
      const runs = [w.src, ...c.edges("src = ? AND rel = 'calls_procedure'", w.src).map(e => e.dst)];
      for (let i = 0, from = [w.src]; i < 2; i++) {
        from = from.flatMap(id => c.edges("src = ? AND rel = 'calls'", id).map(e => e.dst)).filter(id => !runs.includes(id) && !id.startsWith('js:external:'));
        runs.push(...from);
      }
      fired.push({ trigger: w.src, on: t, events, writes: runs.flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id)).filter(e => !attrs(e).on_failure), hook: !!attrs(w).hook, inherited: !!attrs(w).inherited, name: String(attrs(w).name ?? c.name(w.src)), file: w.evidence_file, line: w.evidence_line });
    }
  }
  // A model's own hooks before those of the base class every model has.
  fired.sort((a, b) => Number(a.inherited) - Number(b.inherited));
  // Events a hook records for the changed table (Model.afterDestroyEvent: users.delete), when the change asks for them.
  // The change must be one the hook runs with, made through that model (a Template is kept in documents too).
  // A save is of a row read before: an update. The change can name the event itself (saveWithCtx(ctx, {}, { name: 'delete' })).
  const opEvents = (op: string) => /insert|create/.test(op) ? ['insert'] : /delete/.test(op) ? ['delete'] : op === 'upsert' ? ['insert', 'update'] : ['update'];
  const hookEmits = [...new Map(fired.flatMap(x => c.edges("src = ? AND rel = 'publishes'", x.trigger).flatMap(e => {
    const a = attrs(e), only = a.only as string | undefined, models = a.models as string[] | undefined;
    if (!((a.tables as string[] | undefined) ?? []).includes(x.on)) return [];
    return writes.filter(w => {
      const wa = attrs(w);
      return w.dst === x.on && (x.events.length === 0 || opEvents(String(wa.op ?? '')).some(v => x.events.includes(v)))
        && (!only || ((wa.sets as string[] | undefined) ?? []).includes(only)) && (!models || !wa.model || models.includes(String(wa.model)));
    }).map(w => {
      const named = a.named && attrs(w).event ? `${e.dst.replace(/\.[^.]*$/, '')}.${attrs(w).event}` : e.dst;
      return named === e.dst ? e : c.row(named) ? { ...e, dst: named } : null;
    }).filter((x): x is EdgeRow => x !== null);
  })).map(e => [e.dst, e])).values()];
  // A trigger is run by the database; a hook (@BeforeRemove, schema.pre('deleteOne')) by the library, in the code.
  const say = (list: typeof fired, what: string, who: string) => {
    if (list.length === 0) return;
    const on = new Set(list.map(x => c.name(x.on)));
    const also = [...new Set(list.flatMap(x => x.writes.map(e => c.name(e.dst))))].filter(t => !on.has(t));
    const names = [...new Set(list.map(x => x.name))];
    text.push(`${who} also runs ${list.length === 1 ? `the ${what} ${names[0]}` : `the ${what}s ${some(names, 3)}`} on ${tables([...new Set(list.map(x => c.name(x.on)))])}${also.length > 0 ? `, which change${list.length === 1 ? 's' : ''} ${tables(also)}` : ''}.`);
  };
  say(fired.filter(x => !x.hook), 'trigger', 'The database');
  say(fired.filter(x => x.hook), 'hook', 'The model');
  // A hook of a base model runs for each table below it: one item, with the tables.
  const groups = new Map<string, typeof fired>();
  for (const x of fired) groups.set(`${x.trigger}|${x.name}`, [...(groups.get(`${x.trigger}|${x.name}`) ?? []), x]);
  const byHook = [...groups.values()].map(g => ({ ...g[0], tables: [...new Set(g.map(x => c.name(x.on)))], writes: g.flatMap(x => x.writes) }));
  upTo(byHook, 'trigger', x => ({ label: x.hook ? 'hook' : 'trigger', name: `${x.name}: runs with changes to ${list(x.tables)}${x.writes.length ? `, ${[...new Set(x.writes.map(e => `${opWord(attrs(e).op as string | undefined).split(' ')[0]} ${c.name(e.dst)}`))].join(', ')}` : ''}`, file: c.row(x.trigger)?.kind === 'module' ? x.file : c.row(x.trigger)?.file ?? null, line: c.row(x.trigger)?.kind === 'module' ? x.line : c.row(x.trigger)?.line_start ?? null }));

  // Settings read where the work is done: by the handler and what it calls, one call further, and by what changes tables.
  // Shared code one call further counts when it reads a setting or two (a switch such as IS_BILLING_ENABLED), not a loader of many.
  const fewSettings = (id: string) => new Set(c.edges("src = ? AND rel = 'reads_config'", id).map(e => e.dst)).size <= 2;
  // Three calls in, code of this work only that reads a setting or two: isEmailSetUp (N8N_EMAIL_MODE), a mail transport's host.
  const near = [...new Set([...starts, ...ids.filter(id => depth.get(id)! === 1 || depth.get(id)! === 2 && (callers(c, id) < SharedCallers || fewSettings(id))
    || depth.get(id)! === 3 && callers(c, id) < SharedCallers && fewSettings(id) && !isTestRow(c, id)), ...writers])];
  // A method's class reads settings when it is made: its constructor, and what the constructor calls (getMailer reads SMTP_HOST).
  const ctors = [...new Set(near.flatMap(id => c.edges("dst = ? AND rel = 'has_member'", id).map(e => e.src)))]
    .flatMap(cls => c.edges("src = ? AND rel = 'has_member'", cls).map(e => e.dst).filter(m => /\.constructor$/.test(c.name(m))))
    .filter(k => callers(c, k) < SharedCallers && !isTestRow(c, k));
  const made = [...new Set([...ctors, ...ctors.flatMap(k => c.edges("src = ? AND rel = 'calls'", k).map(e => e.dst).filter(id => !id.startsWith('js:external:') && callers(c, id) < SharedCallers && fewSettings(id)))])].filter(id => !near.includes(id));
  const settings = [...near, ...made].flatMap(id => c.edges("src = ? AND rel = 'reads_config'", id).map(e => ({ who: id, e })));
  // auth.secret (AUTH_JWT_SECRET): a config key with the environment variables it is read from.
  const settingName = (id: string) => { const env = attrs(c.row(id) ?? ({} as Row)).env as string[] | undefined; return env?.length ? `${c.name(id)} (${env.join(', ')})` : c.name(id); };
  const settingNames = [...new Set(settings.map(s => settingName(s.e.dst)))];
  if (settingNames.length > 0) {
    const who = [...new Set(settings.map(s => s.who))];
    text.push(`${who.length === 1 && !starts.includes(who[0]) ? short(c.name(who[0])).replace(/\.constructor$/, '') : 'It'} also reads the setting${settingNames.length === 1 ? '' : 's'} ${some(settingNames, 4)}.`);
  }
  upTo([...new Map(settings.map(s => [s.e.dst, s])).values()], 'setting', s => ({ label: 'setting', name: settingName(s.e.dst), file: s.e.evidence_file, line: s.e.evidence_line }));

  // Events it emits, and the code in this repository that listens to them.
  // Emitted near the work, not by shared code (a cache every service uses emits its own metrics).
  const emitters = [...new Set([...ids.filter(id => depth.get(id)! <= 2 && callers(c, id) < SharedCallers), ...writers])];
  const emitted = [...new Map([...emitters.flatMap(id => c.edges("src = ? AND rel = 'publishes'", id)).filter(e => !attrs(e).test && !attrs(e).tables && c.row(e.dst)?.kind === 'event'), ...hookEmits].map(e => [e.dst, e])).values()]
    .sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst)));
  const heard = (ev: string) => [...new Set(c.edges("dst = ? AND rel = 'handles_event'", ev).filter(e => !attrs(e).test && !isTestRow(c, e.src)).map(e => e.src))].sort((x, y) => ordinal(c.name(x), c.name(y)));
  if (emitted.length > 0) {
    const events = emitted.map(e => c.name(e.dst)), listeners = [...new Set(emitted.flatMap(e => heard(e.dst)))];
    text.push(`It emits the event${events.length === 1 ? '' : 's'} ${some(events, 3)}${listeners.length === 0 ? `; nothing in this repository listens to ${events.length === 1 ? 'it' : 'them'}` : `, which ${some(listeners.map(l => c.name(l)), 3)} ${listeners.length === 1 ? 'handles' : 'handle'}`}.`);
  }
  upTo(emitted, 'emits', e => ({ label: 'emits', name: c.name(e.dst), file: e.evidence_file, line: e.evidence_line }));
  // A listener of every event once: WebhookProcessor.perform: on every event.
  const every = (h: string) => c.edges("src = ? AND rel = 'handles_event'", h).some(e => attrs(e).every);
  upTo([...new Map(emitted.flatMap(e => heard(e.dst).map(h => ({ h, ev: every(h) ? 'every event' : c.name(e.dst) }))).map(x => [`${x.h}|${x.ev}`, x])).values()],
    'handled', x => ({ label: 'handled', name: `${c.name(x.h)}: on ${x.ev}`, file: c.row(x.h)?.file ?? null, line: c.row(x.h)?.line_start ?? null }));
  // What the listeners change in turn: their tables, through what they call (only the case for the event, in a switch on its name).
  const after: { h: string; ev: string; e: EdgeRow }[] = [];
  for (const ev of emitted)
    for (const l of c.edges("dst = ? AND rel = 'handles_event'", ev.dst).filter(e => !attrs(e).test && !isTestRow(c, e.src))) {
      const lines = attrs(l).lines as [number, number] | null | undefined;
      // A listener of every event (webhooks, sockets) is named, not followed.
      if (lines === null || attrs(l).every || l.src === target.id || ids.includes(l.src)) continue;
      const inCase = (e: EdgeRow) => !lines || (e.evidence_line ?? 0) >= lines[0] && (e.evidence_line ?? 0) <= lines[1];
      const first = c.edges("src = ? AND rel IN ('calls', 'references', 'creates')", l.src).filter(inCase).map(e => e.dst).filter(id => !id.startsWith('js:external:') && callers(c, id) < SharedCallers);
      const deep = reach(c, [...new Set(first)]);
      const by = [l.src, ...[...deep.keys()].filter(id => deep.get(id)! <= 3)];
      for (const e of by.flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id)).filter(e => e.src !== l.src || inCase(e)))
        if (!attrs(e).test && !attrs(e).on_failure) after.push({ h: l.src, ev: c.name(ev.dst), e });
    }
  const byListener = [...new Set(after.map(x => x.h))];
  for (const h of byListener.slice(0, 3)) {
    const mine = after.filter(x => x.h === h), ops = new Map<string, Set<string>>();
    for (const x of mine) { const w = opWord(attrs(x.e).op as string | undefined); (ops.get(w) ?? ops.set(w, new Set()).get(w)!).add(c.name(x.e.dst)); }
    const said = ['deletes rows from', 'marks rows as deleted in', 'adds rows to', 'changes rows in', 'writes to'].filter(w => ops.has(w)).map(w => `${w} ${tables([...ops.get(w)!])}`);
    text.push(`On ${some([...new Set(mine.map(x => x.ev))], 2)}, ${short(c.name(h))} ${said.length <= 2 ? said.join(', and ') : `${said.slice(0, -1).join(', ')}, and ${said[said.length - 1]}`}.`);
  }
  if (byListener.length > 3) text.push(`${byListener.length - 3} more listeners change tables too.`);
  // The jobs the listeners queue, the workers that run them later, and the tables those change:
  // On AlbumInvite, NotificationService.onAlbumInvite queues NotifyAlbumInvite, which NotificationService.handleAlbumInvite runs.
  const workersOf = (job: string) => [...new Set(c.edges("dst = ? AND rel = 'runs_job'", job).filter(e => !attrs(e).test && !isTestRow(c, e.src)).map(e => e.src))].sort((x, y) => ordinal(c.name(x), c.name(y)));
  const queuedBy: { h: string; ev: string; q: EdgeRow }[] = [];
  for (const ev of emitted)
    for (const h of heard(ev.dst).filter(h => !every(h) && h !== target.id && !ids.includes(h)))
      for (const q of [h, ...c.edges("src = ? AND rel = 'calls'", h).map(e => e.dst).filter(id => callers(c, id) < SharedCallers)].flatMap(id => c.edges("src = ? AND rel = 'enqueues'", id)).filter(e => !attrs(e).test))
        if (!queuedBy.some(x => x.h === h && x.q.dst === q.dst)) queuedBy.push({ h, ev: c.name(ev.dst), q });
  for (const x of queuedBy.slice(0, 4)) {
    const ws = workersOf(x.q.dst);
    const deep = reach(c, ws);
    const changed = [...new Set([...deep.keys()].filter(id => deep.get(id)! <= 3).flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id)).filter(e => !attrs(e).test && !attrs(e).on_failure).map(e => c.name(e.dst)))];
    text.push(`On ${x.ev}, ${short(c.name(x.h))} queues the job ${c.name(x.q.dst)}${ws.length > 0 ? `, which ${some(ws.map(w => short(c.name(w))), 2)} ${ws.length === 1 ? 'runs' : 'run'} later${changed.length > 0 ? ` and ${changed.length === 1 ? 'changes the table' : 'changes the tables'} ${some(changed, 3)}` : ''}` : ''}.`);
    items.push({ label: 'then', name: `${short(c.name(x.h))}: queues ${c.name(x.q.dst)}`, file: x.q.evidence_file, line: x.q.evidence_line });
    for (const w of ws.slice(0, 2)) items.push({ label: 'runs', name: `${short(c.name(w))}: runs ${c.name(x.q.dst)}`, file: c.row(w)?.file ?? null, line: c.row(w)?.line_start ?? null });
  }
  upTo([...new Map(after.map(x => [`${x.h}|${x.e.dst}|${opWord(attrs(x.e).op as string | undefined)}`, x])).values()].sort((a, b) => byListener.indexOf(a.h) - byListener.indexOf(b.h) || (a.e.evidence_line ?? 0) - (b.e.evidence_line ?? 0)), 'then', x => ({ label: 'then', name: `${short(c.name(x.h))}: ${opWord(attrs(x.e).op as string | undefined).split(' ')[0]} ${c.name(x.e.dst)}`, file: x.e.evidence_file, line: x.e.evidence_line }));

  // Jobs it queues, and the workers in this repository that run them later.
  const jobs = [...new Map(emitters.flatMap(id => c.edges("src = ? AND rel = 'enqueues'", id)).filter(e => !attrs(e).test).map(e => [e.dst, e])).values()].sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst)));
  const runners = (job: string) => [...new Set(c.edges("dst = ? AND rel = 'runs_job'", job).filter(e => !attrs(e).test && !isTestRow(c, e.src)).map(e => e.src))].sort((x, y) => ordinal(c.name(x), c.name(y)));
  if (jobs.length > 0) {
    const names = jobs.map(e => c.name(e.dst)), workers = [...new Set(jobs.flatMap(e => runners(e.dst)))];
    text.push(`It queues the job${names.length === 1 ? '' : 's'} ${some(names, 3)} to run later${workers.length === 0 ? `; nothing in this repository runs ${names.length === 1 ? 'it' : 'them'}` : `, which ${some(workers.map(w => c.name(w)), 3)} ${workers.length === 1 ? 'runs' : 'run'}`}.`);
  }
  upTo(jobs, 'job', e => ({ label: 'job', name: `${c.name(e.dst)} in ${show(c, e.src)}`, file: e.evidence_file, line: e.evidence_line }));
  upTo(jobs.flatMap(e => runners(e.dst).map(w => ({ w, job: c.name(e.dst) }))), 'runs', x => ({ label: 'runs', name: `${c.name(x.w)}: runs ${x.job}`, file: c.row(x.w)?.file ?? null, line: c.row(x.w)?.line_start ?? null }));

  // A page: the requests its parts send to this repository.
  if (page) {
    const sends = ids.flatMap(id => c.edges("src = ? AND rel = 'calls_http'", id)).filter(e => !attrs(e).test && c.edges("dst = ? AND rel = 'serves_http'", e.dst).length > 0);
    const keys = [...new Map(sends.map(e => [e.dst, e])).values()].sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst)));
    const guessed = keys.filter(guess).length;
    if (keys.length > 0) text.push(`From it people can send ${list([...keys.slice(0, 3).map(e => c.name(e.dst)), ...(keys.length > 3 ? [`${keys.length - 3} more requests`] : [])])}${guessed > 0 ? ` (${guessed === keys.length ? 'all' : guessed} likely: ${Matched})` : ''}.`);
    upTo(keys, 'sends', e => ({ label: 'sends', name: likely(e, c.name(e.dst)), file: e.evidence_file, line: e.evidence_line }));
  } else if (!route) {
    // Client code (a store, an API module): the requests it sends that this repository answers, with what each is.
    const sends = ids.flatMap(id => c.edges("src = ? AND rel = 'calls_http'", id)).filter(e => !attrs(e).test && c.edges("dst = ? AND rel = 'serves_http'", e.dst).length > 0);
    const keys = [...new Map(sends.map(e => [e.dst, e])).values()].sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst)));
    // The address as the server's code writes it (apiKeys.delete), as the stored key is lowercased.
    const written = (e: EdgeRow) => { const t = c.edges("dst = ? AND rel = 'serves_http'", e.dst).map(h => String(attrs(h).text ?? '')).find(x => sameRoute(x, c.name(e.dst))); return t && !t.includes('{}') ? t : c.name(e.dst); };
    const said = (e: EdgeRow) => `${written(e)}${attrs(e).for ? ` for ${attrs(e).for}` : ''} (${titleOf(written(e)).replace(/^./, x => x.toLowerCase())})`;
    if (keys.length > 0) text.push(`It sends ${keys.length === 1 ? 'the request' : 'the requests'} ${some(keys.map(said), 3)}, which this repository answers.`);
    upTo(keys, 'sends', e => ({ label: 'sends', name: likely(e, c.name(e.dst) + (attrs(e).for ? ` for ${attrs(e).for}` : '')), file: e.evidence_file, line: e.evidence_line }));
    // The GraphQL operations it sends, and the resolvers here that answer them.
    const gql = [...new Map(ids.flatMap(id => c.edges("src = ? AND rel = 'sends_graphql'", id)).filter(e => !attrs(e).test).map(e => [e.dst, e])).values()];
    if (gql.length > 0) {
      const ops = [...new Set(gql.map(e => String(attrs(e).text)))];
      text.push(`It sends the GraphQL ${some(ops, 3)}, which ${some([...new Set(gql.map(e => c.name(e.dst)))], 3)} ${gql.length === 1 ? 'answers' : 'answer'} here.`);
      upTo(gql, 'sends', e => ({ label: 'sends', name: `${attrs(e).text}: ${c.name(e.dst)}`, file: e.evidence_file, line: e.evidence_line }));
    }
  }

  // Calls to services outside this repository.
  const out = ids.flatMap(id => c.edges("src = ? AND rel = 'calls_http'", id)).filter(e => !attrs(e).test && c.edges("dst = ? AND rel = 'serves_http'", e.dst).length === 0);
  const outNames = [...new Set(out.map(e => (attrs(e).text as string) ?? c.name(e.dst)))];
  // {}/x: what comes in front is only known when the program runs, so it may go anywhere.
  const somewhere = outNames.filter(n => /^\S+ \{\}/.test(n)), elsewhere = outNames.filter(n => !somewhere.includes(n));
  if (elsewhere.length > 0) text.push(`It calls ${some(elsewhere, 2)} outside this repository.`);
  if (somewhere.length > 0) text.push(`It also calls ${some(somewhere, 2)}: the start of ${somewhere.length === 1 ? 'that address' : 'those addresses'} is only known when it runs.`);
  upTo([...new Map(out.map(e => [(attrs(e).text as string) ?? e.dst, e])).values()], 'calls', e => ({ label: 'calls', name: (attrs(e).text as string) ?? c.name(e.dst), file: e.evidence_file, line: e.evidence_line }));

  // Outside services reached through their packages: payments, storage, mail, caches.
  const sdk = [...new Map(ids.flatMap(id => c.edges("src = ? AND rel IN ('calls', 'creates')", id)).filter(e => attrs(c.row(e.dst) ?? ({} as Row)).service && !attrs(e).test).map(e => [`${e.src}|${e.dst}`, e])).values()];
  const kindOf = (e: EdgeRow) => outsideKind(String(attrs(c.row(e.dst)!).package));
  const named = (k: string) => [...new Set(sdk.filter(e => kindOf(e) === k).map(e => String(attrs(c.row(e.dst)!).package)))].sort(ordinal);
  const [mail, queue, other] = [named('mail'), named('queue'), named('service')];
  // A call made in code other mail goes through too (MailerService.sendMail) is named with the function of this work
  // that calls it (MailService.confirmNewEmail).
  // Every function of this work that calls it: sendPasswordlessLoginLinkIfUserExists and sendPasswordlessSignupLink both send mail.
  const leadsAll = (id: string): string[] => {
    const d = depth.get(id);
    if (d === undefined || d === 0 || callers(c, id) < 2) return [];
    const up = [...new Set(c.edges("dst = ? AND rel IN ('calls', 'references', 'creates')", id).map(e => e.src).filter(s => depth.get(s) === d - 1))].sort(ordinal);
    return up.includes(starts[0]) || up.some(u => starts.includes(u)) ? [] : up;
  };
  const leadsTo = (id: string): string | null => leadsAll(id)[0] ?? null;
  // Shared queue or mail code is named by the service of this work that hands to it: up from the step, through methods of one class
  // and its subclasses, the topmost (WorkflowQueueService.add, which runs QueueBaseService.add, then addToBullMQ).
  const classOf = (id: string) => c.edges("dst = ? AND rel = 'has_member'", id).map(e => e.src)[0];
  const lineage = (cls: string): Set<string> => {
    const out = new Set([cls]);
    for (let at = [cls], k = 0; k < 5 && at.length > 0; k++) at = at.flatMap(x => c.edges("src = ? AND rel = 'inherits'", x).map(e => e.dst)).filter(x => !out.has(x) && out.add(x));
    return out;
  };
  const calledAs = (id: string): string | null => {
    let at = leadsTo(id) ?? id;
    const home = classOf(at);
    if (!home) return null;
    let top: string | null = null;
    for (let k = 0; k < 6; k++) {
      const d = depth.get(at);
      if (d === undefined || d === 0) break;
      const up = c.edges("dst = ? AND rel IN ('calls', 'references', 'creates')", at).map(e => e.src).filter(s => depth.get(s) === d - 1 && !starts.includes(s)).sort(ordinal)[0];
      const cls = up && classOf(up);
      if (!up || !cls || !lineage(cls).has(home)) break;
      top = up;
      at = up;
    }
    return top;
  };
  // The handler itself is not named again.
  const by = (k: string) => {
    const fns = [...new Set(sdk.filter(e => kindOf(e) === k).flatMap(e => { const top = calledAs(e.src); return top ? [top] : leadsAll(e.src).length > 0 ? leadsAll(e.src) : [e.src]; }).filter(id => !starts.includes(id)).map(id => show(c, id)))].sort(ordinal);
    return fns.length > 0 ? ` (${some(fns, 2)})` : '';
  };
  const doing = [...(mail.length > 0 ? [`sends email with ${some(mail, 3)}${by('mail')}`] : []), ...(queue.length > 0 ? [`queues work with ${some(queue, 3)}${by('queue')}`] : []),
    ...(other.length > 0 ? [`calls the outside service${other.length === 1 ? '' : 's'} ${some(other, 3)}`] : [])];
  if (doing.length > 0) text.push(`It ${list(doing)}.`);
  upTo(sdk.sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst))), 'service', e => ({ label: kindOf(e), name: `${c.name(e.dst)} in ${show(c, e.src)}${leadsAll(e.src).length > 0 ? `, from ${list(leadsAll(e.src).map(id => show(c, id)))}` : ''}`, file: e.evidence_file, line: e.evidence_line }));
  const stepKinds = StepOrder.map(k => steps.filter(x => x.kind === k)).filter(g => g.length > 0);
  if (stepKinds.length > 0) text.push(`Along the way it ${list(stepKinds.map(g => `${StepWords[g[0].kind]} (${some([...new Set(g.map(x => x.name.split(' in ')[0]))], 2)})`))}.`);
  for (const g of stepKinds) for (const x of g.filter((x, i) => g.findIndex(y => y.name.split(' in ')[0] === x.name.split(' in ')[0]) === i).slice(0, 3)) items.push({ label: x.kind, name: x.name, file: x.file, line: x.line });

  // Other ways to the same change: code outside this route that runs its work or a function that changes a table. A
  // function many places call (a service every page uses) is left out: what calls it is not another way to this change.
  // Only code that does something: an error helper the handler calls is shared, but does nothing the store records.
  const working = new Set(ids.filter(id => leads.has(id) || sdk.some(e => e.src === id) || c.edges(`src = ? AND rel IN (${WorkRels})`, id).length > 0));
  for (let grew = true; grew;) {
    grew = false;
    for (const id of ids) if (!working.has(id) && c.edges("src = ? AND rel IN ('calls', 'creates')", id).some(e => working.has(e.dst))) { working.add(id); grew = true; }
  }
  const also: EdgeRow[] = [];
  for (const w of [...new Set([...writers, ...ids.filter(id => depth.get(id) === 1 && working.has(id))])].filter(w => w !== target.id && !skip.has(w))) {
    // Only code that runs: a router object that lists the function does not call it.
    const by = c.edges("dst = ? AND rel IN ('calls', 'references', 'creates')", w).filter(e => !depth.has(e.src) && !isTestRow(c, e.src) && Runs.has(c.row(e.src)?.kind ?? ''));
    if (new Set(by.map(e => e.src)).size > AlsoMost) continue;
    for (const e of by) if (!also.some(a => a.src === e.src)) also.push(e);
  }
  if (also.length > 0) {
    const by = [...new Set(also.map(e => show(c, e.src)))];
    const names = by.length <= 2 ? list(by) : `${by[0]} and ${by.length - 1} more`;
    // One function called from elsewhere, or several parts of the work each called from somewhere else.
    text.push(new Set(also.map(e => e.dst)).size === 1 ? `${short(c.name(also[0].dst))} is also called by ${names}.` : `Part of this work also runs from ${names}.`);
  }
  upTo(also, 'also', e => ({ label: 'also', name: `${show(c, e.src)}: runs ${short(c.name(e.dst))}`, file: e.evidence_file, line: e.evidence_line }));

  // What the reader could not work out on this path (an HTTP call's address, a setting's name made at run time): said, as
  // this answer may miss what it leads to. A value left out as a secret is not unknown.
  const lost = ids.filter(id => !isTestRow(c, id)).flatMap(id => (c.db.prepare('SELECT entity, reason, file, line FROM gaps WHERE entity = ?').all(id) as { entity: string; reason: string; file: string | null; line: number | null }[]))
    .filter(g => !g.reason.startsWith('value left out')).sort((x, y) => ordinal(x.file ?? '', y.file ?? '') || (x.line ?? 0) - (y.line ?? 0));
  if (lost.length > 0) {
    const kinds = [...new Map(lost.map(g => [g.reason, lost.filter(x => x.reason === g.reason).length])).entries()].map(([r, n]) => `${r}${n > 1 ? ` (${n})` : ''}`);
    text.push(`Left open on this path: ${list(kinds)}. What ${lost.length === 1 ? 'it leads' : 'they lead'} to is not in this answer.`);
    upTo(lost, 'unknown', g => ({ label: 'unknown', name: `${g.reason}, in ${show(c, g.entity)}`, file: g.file, line: g.line }));
  }

  return print(c, target, title, text, items);
}

const FrameworkNames: Record<string, string> = {
  express: 'Express', nestjs: 'NestJS', 'next.js': 'Next.js', angular: 'Angular', react: 'React', vue: 'Vue', svelte: 'Svelte', fastify: 'Fastify',
  koa: 'Koa', hapi: 'hapi', 'react-native': 'React Native', electron: 'Electron', serverless: 'Serverless', remix: 'Remix', nuxt: 'Nuxt',
  sveltekit: 'SvelteKit', hono: 'Hono', 'react-router': 'React Router',
};
const DbLibraries: [RegExp, string][] = [
  [/^(prisma|@prisma\/client)$/, 'Prisma'], [/^(@n8n\/)?typeorm$/, 'TypeORM'], [/^sequelize$/, 'Sequelize'], [/^mongoose$/, 'Mongoose'], [/^drizzle-orm$/, 'Drizzle'],
  [/^knex$/, 'Knex'], [/^kysely$/, 'Kysely'], [/^@mikro-orm\/core$/, 'MikroORM'], [/^objection$/, 'Objection'], [/^bookshelf$/, 'Bookshelf'],
];
const DbEngines: [RegExp, string][] = [
  [/^(pg|postgres|@neondatabase\/serverless|@vercel\/postgres)$/, 'PostgreSQL'], [/^(mysql2?|@planetscale\/database)$/, 'MySQL'], [/^(better-sqlite3|sqlite3|@libsql\/client)$/, 'SQLite'],
  [/^(mongodb|mongoose)$/, 'MongoDB'], [/^(mssql|tedious)$/, 'SQL Server'],
];
const Fixture = /(^|\/)(src|tests?|__tests__|fixtures?|__fixtures__|scenarios?|suites?|testdata|e2e|examples?|samples?|[\w-]*evals?|demos?|playground)(\/|$)/i;
// Settings of the tools that build and test it (playwright.config.ts, vite.config.ts), not of the app.
const ToolConfig = /(^|\/)[^/]*\.config\.[cm]?[jt]s$|(^|\/)(playwright|cypress|jest|vitest|karma)[^/]*$/i;
const PrismaEngines: Record<string, string> = { postgresql: 'PostgreSQL', postgres: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite', sqlserver: 'SQL Server', mongodb: 'MongoDB', cockroachdb: 'CockroachDB' };
// Settings every program reads: not what this one needs to run.
const CommonSettings = /^(NODE_ENV|CI|DEBUG|TZ|HOME|PATH|PWD|TERM|USER|SHELL|LANG|HOSTNAME|npm_\w+|VERCEL_ENV|NEXT_RUNTIME|NEXT_PHASE|JEST_WORKER_ID|VITEST\w*)$/;

/**
 * The whole repository in a few sentences: its projects and frameworks, the database, the main parts of what it serves,
 * the tables most of the code works with, the outside services it calls, and the settings read in the most places.
 */
export function overview(c: Ctx): number {
  const text: string[] = [], items: Item[] = [];
  const own = (r: Row) => c.inProject(r) && !isTest(r);
  // A package.json of a test's fixture (under src/, scenarios/, an evals folder) is not a project of the app.
  const projects = c.rows("kind = 'project'").filter(r => own(r) && !Fixture.test(posix.dirname(r.file ?? ''))).sort((x, y) => (x.file ?? '').split('/').length - (y.file ?? '').split('/').length || ordinal(x.name, y.name));
  // Named as its root package names itself, unless that is a placeholder (root, monorepo): then by its folder.
  const rootName = c.rows("kind IN ('project', 'workspace') AND file = 'package.json'")[0]?.name;
  const name = c.project ?? (rootName && !/^(root|workspace|monorepo|app)$/i.test(rootName) ? rootName : posix.basename(c.root));
  const fws = (p: Row) => ((attrs(p).frameworks as string[] | undefined) ?? []).map(f => FrameworkNames[f]).filter(f => f);
  // Each route counts for the project whose folder holds it most closely.
  const folderOf = (p: Row) => { const d = String(attrs(p).folder ?? posix.dirname(p.file ?? '')); return d === '.' ? '' : d; };
  const owner = (file: string | null) => projects.filter(p => folderOf(p) === '' || (file ?? '').startsWith(folderOf(p) + '/')).sort((x, y) => folderOf(y).length - folderOf(x).length)[0]?.id;
  const perProject = new Map<string, number>();
  for (const e of c.edges("rel = 'serves_http'")) { const o = owner(e.evidence_file); if (o) perProject.set(o, (perProject.get(o) ?? 0) + 1); }
  const servedIn = (p: Row) => perProject.get(p.id) ?? 0;
  if (projects.length === 1) {
    const f = fws(projects[0]);
    text.push(f.length > 0 ? `It is built with ${list(f)}.` : `It is one project, ${projects[0].name}.`);
  } else if (projects.length > 1) {
    // The apps first: the projects that serve the most routes and pages, then those built on a framework.
    const size = new Map(projects.map(p => [p.id, servedIn(p)]));
    projects.sort((x, y) => size.get(y.id)! - size.get(x.id)! || fws(y).length - fws(x).length || ordinal(x.name, y.name));
    const said = projects.filter(p => size.get(p.id)! > 0 || fws(p).length > 0).map(p => fws(p).length > 0 ? `${p.name} (${fws(p).join(', ')})` : p.name);
    text.push(`It holds ${projects.length} projects${said.length > 0 ? `; the main ones are ${some(said, 4)}` : ''}.`);
  }
  for (const p of projects.slice(0, MaxItems)) items.push({ label: 'project', name: `${p.name}${fws(p).length > 0 ? `: ${fws(p).join(', ')}` : ''}`, file: p.file, line: 1 });

  // The database: the libraries the code uses to reach it and the engines their drivers are for.
  const deps = c.edges("rel = 'references_package'").filter(e => !Fixture.test(posix.dirname(e.evidence_file ?? '')) && (!c.folders || c.folders.some(f => f === '' || (e.evidence_file ?? '').startsWith(f + '/'))));
  const dep = (re: RegExp) => deps.filter(e => re.test(c.name(e.dst).replace(/^npm:package:/, '')));
  const libs = DbLibraries.filter(([re]) => dep(re).length > 0), engines = DbEngines.filter(([re]) => dep(re).length > 0);
  const tablesHere = c.rows("kind IN ('db_table', 'db_view')").filter(own);
  const declared = [...new Set(tablesHere.map(t => PrismaEngines[String(attrs(t).engine ?? '')]).filter(x => x))];
  const use = new Map<string, Set<string>>();
  for (const e of c.edges("rel IN ('reads_table', 'writes_table')")) if (!attrs(e).test && !isTestRow(c, e.src)) { if (!use.has(e.dst)) use.set(e.dst, new Set()); use.get(e.dst)!.add(e.src); }
  const busiest = tablesHere.filter(t => use.has(t.id)).sort((x, y) => use.get(y.id)!.size - use.get(x.id)!.size || ordinal(x.name, y.name));
  if (libs.length > 0 || engines.length > 0 || tablesHere.length > 0) {
    const through = [...new Set(libs.map(([, n]) => n))], on = [...new Set([...declared, ...engines.map(([, n]) => n)])];
    text.push(`It keeps its data${through.length > 0 ? ` through ${list(through)}` : ''}${on.length > 0 ? ` in ${list(on)}` : ''}${tablesHere.length > 0 ? `${through.length + on.length > 0 ? ',' : ''} in ${tablesHere.length} ${tablesHere.length === 1 ? 'table' : 'tables'}` : ''}${busiest.length > 0 ? `; the ones most of the code works with are ${some(busiest.map(t => t.name), 5)}` : ''}.`);
  }
  for (const [re, n] of [...libs, ...engines]) { const e = dep(re)[0]; items.push({ label: 'database', name: `${n} (${c.name(e.dst).replace(/^npm:package:/, '')})`, file: e.evidence_file, line: e.evidence_line }); }
  for (const t of busiest.slice(0, 8)) items.push({ label: 'table', name: `${t.name}: used by ${use.get(t.id)!.size} ${use.get(t.id)!.size === 1 ? 'function' : 'functions'}`, file: t.file, line: t.line_start });

  // What it serves: routes grouped by the first part of the address after what most of them share (/api, /v1).
  const served = [...new Map(c.edges("rel = 'serves_http'").filter(e => !attrs(e).test && !isTestRow(c, e.src) && (!c.folders || c.folders.some(f => f === '' || (e.evidence_file ?? '').startsWith(f + '/')))).map(e => [e.dst, e])).values()];
  const pagesServed = served.filter(e => String(attrs(e).via ?? '').endsWith('page')), api = served.filter(e => !pagesServed.includes(e));
  const segs = (e: EdgeRow) => c.name(e.dst).replace(/^\S+\s+/, '').split('/').filter(x => x && !/^[{:[]/.test(x));
  let shared: string[] = [];
  for (let i = 0; i < 4; i++) {
    const next = new Map<string, number>();
    // A shared part is a namespace (/api, /v1), not a controller: the routes under it go two parts further.
    for (const e of api) { const s = segs(e); if (shared.every((x, k) => s[k] === x) && s.length > i + 2) next.set(s[i], (next.get(s[i]) ?? 0) + 1); }
    const top = [...next.entries()].sort((x, y) => y[1] - x[1])[0];
    if (!top || top[1] < api.length * 0.6) break;
    shared = [...shared, top[0]];
  }
  // A part is named by its first word after what is shared and after /api and a version (/v2/subscribers).
  const Through = /^(api|rest|v\d+(\.\d+)?)$/i;
  const areaOf = (s: string[]) => { let i = shared.every((x, k) => s[k] === x) ? shared.length : 0; while (i < s.length - 1 && Through.test(s[i])) i++; return '/' + s.slice(0, i + 1).join('/'); };
  const areas = new Map<string, EdgeRow[]>();
  for (const e of served) { const k = areaOf(segs(e)); if (!areas.has(k)) areas.set(k, []); areas.get(k)!.push(e); }
  const big = [...areas.entries()].filter(([k]) => k !== '/').sort((x, y) => y[1].length - x[1].length || ordinal(x[0], y[0]));
  if (api.length > 0 || pagesServed.length > 0)
    text.push(`It answers ${api.length} ${api.length === 1 ? 'route' : 'routes'}${pagesServed.length > 0 ? ` and serves ${pagesServed.length} ${pagesServed.length === 1 ? 'page' : 'pages'}` : ''}${big.length > 1 ? `; the largest parts are ${some(big.map(([k, es]) => `${k} (${es.length})`), 5)}` : ''}.`);
  for (const [k, es] of big) { const first = es.sort((x, y) => ordinal(x.evidence_file, y.evidence_file) || (x.evidence_line ?? 0) - (y.evidence_line ?? 0))[0]; items.push({ label: 'area', name: `${k}: ${es.length} ${es.length === 1 ? 'route' : 'routes'}`, file: first.evidence_file, line: first.evidence_line }); }

  // Jobs and events it defines; the outside services and settings it uses most.
  const jobs = new Set(c.edges("rel = 'runs_job'").filter(e => !attrs(e).test && !isTestRow(c, e.src)).map(e => e.dst)).size;
  const events = new Set(c.edges("rel = 'handles_event'").filter(e => !attrs(e).test && !isTestRow(c, e.src) && !attrs(e).every).map(e => e.dst)).size;
  if (jobs + events > 0) text.push(`It runs ${[...(jobs > 0 ? [`${jobs} ${jobs === 1 ? 'job' : 'jobs'}`] : []), ...(events > 0 ? [`handlers for ${events} ${events === 1 ? 'event' : 'events'}`] : [])].join(' and ')} of its own.`);
  const calls = new Map<string, EdgeRow[]>();
  for (const e of c.edges("rel IN ('calls', 'creates') AND dst LIKE 'js:external:%'")) {
    const pkg = attrs(c.row(e.dst) ?? ({} as Row)).service ? String(attrs(c.row(e.dst)!).package) : null;
    if (!pkg || attrs(e).test || isTestRow(c, e.src) || (c.folders && !c.folders.some(f => f === '' || (e.evidence_file ?? '').startsWith(f + '/')))) continue;
    if (!calls.has(pkg)) calls.set(pkg, []);
    calls.get(pkg)!.push(e);
  }
  const outside = [...calls.entries()].sort((x, y) => y[1].length - x[1].length || ordinal(x[0], y[0]));
  if (outside.length > 0) text.push(`It calls the outside ${outside.length === 1 ? 'service' : 'services'} ${some(outside.map(([p]) => p), 5)}.`);
  for (const [p, es] of outside.slice(0, 8)) items.push({ label: outsideKind(p), name: `${p}: ${es.length} ${es.length === 1 ? 'call' : 'calls'}`, file: es[0].evidence_file, line: es[0].evidence_line });
  const readers = new Map<string, EdgeRow[]>();
  for (const e of c.edges("rel = 'reads_config'")) {
    if (attrs(e).test || isTestRow(c, e.src) || aside(e.evidence_file) || ToolConfig.test(e.evidence_file ?? '') || (c.folders && !c.folders.some(f => f === '' || (e.evidence_file ?? '').startsWith(f + '/')))) continue;
    if (!readers.has(e.dst)) readers.set(e.dst, []);
    readers.get(e.dst)!.push(e);
  }
  const all = [...readers.keys()].filter(id => c.row(id)?.kind === 'config_key');
  const settings = [...readers.entries()].filter(([id]) => c.row(id)?.kind === 'config_key' && /^[A-Z][A-Z0-9_]*$/.test(c.name(id)) && !CommonSettings.test(c.name(id))).sort((x, y) => new Set(y[1].map(e => e.src)).size - new Set(x[1].map(e => e.src)).size || ordinal(c.name(x[0]), c.name(y[0])));
  // Settings it will not run without: code that reads one stops with a message that names it ("DATABASE_URL is not set.").
  const stops = new Map<string, string[]>();
  for (const e of c.edges("rel IN ('refuses', 'exits')")) if (!isTestRow(c, e.src)) stops.set(e.src, [...(stops.get(e.src) ?? []), String(attrs(e).text ?? attrs(e).message ?? '')]);
  const needed = settings.filter(([id, es]) => es.some(e => (stops.get(e.src) ?? []).some(m => m.includes(c.name(id)))));
  if (needed.length > 0) text.push(`It stops without the ${needed.length === 1 ? 'setting' : 'settings'} ${some(needed.map(([id]) => c.name(id)), 4)}.`);
  for (const [id, es] of needed.slice(0, 6)) { const e = es.find(x => (stops.get(x.src) ?? []).some(m => m.includes(c.name(id))))!; items.push({ label: 'needs', name: `${c.name(id)}, in ${short(c.name(e.src))}`, file: e.evidence_file, line: e.evidence_line }); }
  const rest = settings.filter(x => !needed.includes(x));
  if (rest.length > 0) text.push(all.length === 1 ? `Its one setting is ${c.name(rest[0][0])}.` : `Of its ${all.length} settings, ${needed.length > 0 ? 'the others' : 'the ones'} read in the most places ${rest.length === 1 ? 'is' : 'are'} ${some(rest.map(([id]) => c.name(id)), 5)}.`);
  for (const [id, es] of rest.slice(0, 6)) items.push({ label: 'setting', name: `${c.name(id)}: read in ${new Set(es.map(e => e.src)).size} places`, file: es[0].evidence_file, line: es[0].evidence_line });
  if (text.length === 0) text.push('The reader found no projects, routes or tables here.');
  const top: Row = { id: '', kind: 'repository', name, file: null, line_start: null, line_end: null, attrs: null, provenance: '' } as unknown as Row;
  return print(c, top, `The repository ${name}`, text, items);
}

/** The table a model class is declared as, in the same file. */
function tableOf(c: Ctx, cls: Row): Row | null {
  if (!cls.file) return null;
  return c.rows("kind IN ('db_table', 'db_view') AND file = ?", cls.file).find(t => attrs(t).model === short(cls.name).split('.').pop()) ?? null;
}

/**
 * A table as a person asks about it: what it holds, the routes, jobs and scripts that add, change and delete its rows,
 * the pages that send those requests, the rows the database deletes with its own, and what reads it.
 */
function tableBrief(c: Ctx, t: Row): number {
  const ta = attrs(t);
  const text: string[] = [], items: Item[] = [];
  const noun = t.kind === 'db_view' ? 'view' : ta.collection ? 'collection' : 'table';
  const model = typeof ta.model === 'string' && ta.model.toLowerCase() !== t.name.toLowerCase() ? ta.model : null;
  const title = `The ${noun} ${t.name}${model ? ` (the model ${model})` : ''}`;
  items.push({ label: noun, name: t.name, file: t.file, line: t.line_start });
  const columns = ((ta.columns as string[] | undefined) ?? []).map(x => x.trim().split(/\s+/)[0]).filter(x => x && /^[\w$]+$/.test(x));
  if (columns.length > 0) text.push(`Its columns are ${some(columns, 6)}.`);

  // What it points to, and what points to it; what the database deletes with a row, and what a row is deleted with.
  const projectOf = projectDirs(c);
  const near = (e: EdgeRow) => !t.file || projectOf(t.file) === projectOf(e.evidence_file);
  const up = c.edges("src = ? AND rel = 'relates_to'", t.id).filter(near).sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst)));
  const parents = [...new Set(up.map(e => c.name(e.dst)).filter(n => n !== t.name))];
  if (parents.length > 0) text.push(`Each row points to ${some(parents.map(p => isPlural(p) ? `a row in ${p}` : a(p)), 4)}.`);
  const withParent = [...new Set(up.filter(e => attrs(e).on_delete === 'Cascade' && e.dst !== t.id).map(e => c.name(e.dst)))];
  if (withParent.length > 0) text.push(`The database deletes a row when the row it points to in ${list(withParent.slice(0, 3))} is deleted.`);
  for (const e of up) items.push({ label: 'points to', name: `${c.name(e.dst)}${attrs(e).property ? ` (${attrs(e).property})` : ''}`, file: e.evidence_file, line: e.evidence_line });
  const cascade: { e: EdgeRow; parent: string }[] = [];
  const seen = new Set([t.id]);
  for (let d = 0, level = [t.id]; d < 3 && level.length > 0; d++) {
    const next: string[] = [];
    for (const p of level)
      for (const e of c.edges("dst = ? AND rel = 'relates_to'", p).filter(near).sort((x, y) => ordinal(c.name(x.src), c.name(y.src)))) {
        const how = attrs(e).on_delete;
        if ((how !== 'Cascade' && how !== 'SetNull') || seen.has(e.src)) continue;
        seen.add(e.src);
        cascade.push({ e, parent: p });
        if (how === 'Cascade') next.push(e.src);
      }
    level = next;
  }
  const gone = cascade.filter(x => attrs(x.e).on_delete === 'Cascade'), emptied = cascade.filter(x => attrs(x.e).on_delete === 'SetNull');
  if (gone.length > 0) text.push(`With each deleted row, the database also deletes the rows that belong to it in ${tables(gone.map(x => c.name(x.e.src)))}${emptied.length > 0 ? `, and empties the link to it in ${tables(emptied.map(x => c.name(x.e.src))).replace(/^the table /, '')}` : ''}.`);
  else if (emptied.length > 0) text.push(`The database empties the link to a deleted row in ${tables(emptied.map(x => c.name(x.e.src)))}.`);
  const ruleAt = (e: EdgeRow) => /^(.*):(\d+)$/.exec(String(attrs(e).on_delete_at ?? ''));
  for (const x of cascade.slice(0, MaxItems)) items.push({ label: attrs(x.e).on_delete === 'Cascade' ? 'cascade' : 'set null', name: `${c.name(x.e.src)}${attrs(x.e).on_delete === 'Cascade' ? ': deleted with' : `.${attrs(x.e).property}: emptied when deleting`} ${c.name(x.parent)}`,
    file: ruleAt(x.e)?.[1] ?? x.e.evidence_file, line: ruleAt(x.e) ? Number(ruleAt(x.e)![2]) : x.e.evidence_line });
  const children = [...new Set(c.edges("dst = ? AND rel = 'relates_to'", t.id).filter(near).map(e => c.name(e.src)).filter(n => n !== t.name && !gone.some(x => c.name(x.e.src) === n)))].sort(ordinal);
  if (children.length > 0) text.push(`Rows in ${tables(children)} point to it.`);

  // The ways in to the code that writes: routes, then jobs, events, schedules and scripts; a function with none is named.
  const ways = new Map<string, { routes: string[]; others: string[]; serves: EdgeRow[]; cut: boolean }>();
  const wayIn = (id: string) => {
    if (ways.has(id)) return ways.get(id)!;
    const row = c.row(id);
    const named = (x: string) => {
      const job = c.edges("src = ? AND rel = 'runs_job'", x)[0], on = c.edges("src = ? AND rel = 'handles_event'", x)[0];
      return entryOf(c, x) ?? (job ? `the job ${c.name(job.dst)}` : on ? `the event ${c.name(on.dst)}` : short(c.name(x)));
    };
    let w = { routes: [] as string[], others: [] as string[], serves: [] as EdgeRow[], cut: false };
    if (row && Runs.has(row.kind)) {
      const found = waysIn(c, row);
      w = { routes: [...new Set(found.paths.map(p => p[0]))], others: [...new Set(found.looseIds.filter(x => !isTestRow(c, x)).map(named))], serves: found.serves, cut: found.cut };
      if (w.routes.length === 0 && w.others.length === 0) w.others.push(named(id));
    } else w.others.push(row?.kind === 'module' ? posix.basename(row.file ?? row.name) : short(c.name(id)));
    ways.set(id, w);
    return w;
  };
  const migration = (e: EdgeRow) => c.row(e.src)?.kind === 'sql_script' || /(^|\/)migrations?\//i.test(e.evidence_file ?? '');
  const allWrites = c.edges("dst = ? AND rel = 'writes_table'", t.id).filter(e => !attrs(e).test && !isTestRow(c, e.src))
    .sort((x, y) => aside(x.evidence_file) - aside(y.evidence_file) || ordinal(c.name(x.src), c.name(y.src)));
  const writes = allWrites.filter(e => declaredFor(c, t.id, e.evidence_file));
  // save and upsert add a row that is not there yet and change one that is.
  const opOf = (e: EdgeRow) => { const op = attrs(e).op as string | undefined, w = opWord(op); return /^(save|upsert|persist|merge)/i.test(op ?? '') ? 'added or changed' : w.startsWith('adds') ? 'added' : w.startsWith('deletes') ? 'deleted' : w.startsWith('marks') ? 'marked as deleted' : 'changed'; };
  const changing: EdgeRow[] = [];
  for (const op of ['added', 'added or changed', 'changed', 'marked as deleted', 'deleted']) {
    const ws = writes.filter(e => opOf(e) === op && !migration(e));
    if (ws.length === 0) continue;
    const doors = [...new Set(ws.flatMap(e => wayIn(e.src).routes)), ...new Set(ws.flatMap(e => wayIn(e.src).others))];
    text.push(`Rows are ${op} by ${some(doors, 4, ws.some(e => wayIn(e.src).cut))}.`);
    for (const e of ws) changing.push(...wayIn(e.src).serves);
    const label = op === 'added' ? 'adds' : op === 'deleted' ? 'deletes' : op === 'changed' ? 'changes' : op === 'added or changed' ? 'saves' : 'marks';
    for (const e of [...new Map(ws.map(e => [e.src, e])).values()]) {
      const from = [...wayIn(e.src).routes, ...wayIn(e.src).others].filter(d => d !== short(c.name(e.src)));
      items.push({ label, name: `${short(c.name(e.src))}${from.length > 0 ? `, from ${list([...from, ...(wayIn(e.src).cut ? ['possibly more'] : [])])}` : ''}`, file: e.evidence_file, line: e.evidence_line });
    }
  }
  // The pages here that send the requests that change it.
  const sent = [...new Map(changing.flatMap(s => c.edges("dst = ? AND rel = 'calls_http'", s.dst)).filter(e => !attrs(e).test && !isTestRow(c, e.src)).map(e => [e.src, e])).values()]
    .sort((x, y) => aside(x.evidence_file) - aside(y.evidence_file) || Number(guess(x)) - Number(guess(y)) || ordinal(c.name(x.src), c.name(y.src)));
  if (sent.length > 0) {
    const who = [...new Set(sent.map(e => show(c, e.src)))], guessed = sent.filter(guess).length;
    text.push(`In this repository, ${some(who, 3)} ${who.length === 1 ? 'sends' : 'send'} those requests${guessed > 0 ? ` (${guessed === sent.length ? 'all' : guessed} likely: ${Matched})` : ''}.`);
    for (const e of sent.slice(0, MaxItems)) items.push({ label: 'sender', name: likely(e, show(c, e.src)), file: e.evidence_file, line: e.evidence_line });
  }
  // Triggers the database runs on it, and hooks the model runs with a change made through it: with what they change.
  const watchers = c.edges("dst = ? AND rel = 'watches_table'", t.id).filter(w => near(w) && !attrs(w).test).sort((x, y) => Number(!!attrs(x).inherited) - Number(!!attrs(y).inherited) || ordinal(c.name(x.src), c.name(y.src)));
  for (const hook of [false, true]) {
    const ws = [...new Map(watchers.filter(w => !!attrs(w).hook === hook).map(w => [String(attrs(w).name ?? c.name(w.src)), w])).values()];
    if (ws.length === 0) continue;
    const said = ws.map(w => { const ev = (attrs(w).events as string[] | undefined) ?? []; return `${attrs(w).name ?? short(c.name(w.src))}${ev.length > 0 ? ` (on ${list(ev)})` : ''}`; });
    const also = [...new Set(ws.flatMap(w => [w.src, ...c.edges("src = ? AND rel IN ('calls', 'calls_procedure')", w.src).map(e => e.dst)]).flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id)).map(e => c.name(e.dst)))].filter(n => n !== t.name);
    text.push(`${hook ? 'The model runs' : 'The database runs'} ${ws.length === 1 ? `the ${hook ? 'hook' : 'trigger'}` : `the ${hook ? 'hooks' : 'triggers'}`} ${some(said, 3)}${hook ? ' with a change made through it' : ' on it'}${also.length > 0 ? `, which change${ws.length === 1 ? 's' : ''} ${tables(also)}` : ''}.`);
    for (const w of ws.slice(0, MaxItems)) items.push({ label: hook ? 'hook' : 'trigger', name: String(attrs(w).name ?? short(c.name(w.src))), file: w.evidence_file, line: w.evidence_line });
  }
  const migrations = new Set(writes.filter(migration).map(e => e.evidence_file));
  if (migrations.size > 0) text.push(`${migrations.size === 1 ? 'A migration changes' : `${migrations.size} migrations change`} it too.`);

  // What reads it: the routes first.
  const allReads = [...new Map(c.edges("dst = ? AND rel = 'reads_table'", t.id).filter(e => !attrs(e).test && !isTestRow(c, e.src) && !migration(e)).map(e => [e.src, e])).values()]
    .sort((x, y) => aside(x.evidence_file) - aside(y.evidence_file) || ordinal(c.name(x.src), c.name(y.src)));
  const reads = allReads.filter(e => declaredFor(c, t.id, e.evidence_file));
  // Another app's code that uses a table of this name, from a project that does not use this declaration: not known to be this table.
  const apart = [...allWrites, ...allReads].filter(e => !declaredFor(c, t.id, e.evidence_file));
  if (apart.length > 0) {
    const where = [...new Set(apart.map(e => projectOf(e.evidence_file)))].sort(ordinal);
    text.push(`Code in ${list(where)} also uses a ${noun} named ${t.name}, but its project does not use this declaration, so it may be another database's ${noun} (${some([...new Set(apart.map(e => short(c.name(e.src))))], 3)}).`);
    for (const e of apart.slice(0, MaxItems)) items.push({ label: 'same name', name: `${short(c.name(e.src))}: ${e.rel === 'reads_table' ? 'reads' : opShort(opWord(attrs(e).op as string | undefined))}`, file: e.evidence_file, line: e.evidence_line });
  }
  if (reads.length > 0) {
    const routes = [...new Set(reads.slice(0, 40).flatMap(e => wayIn(e.src).routes))].sort((x, y) => Number(!/^GET /.test(x)) - Number(!/^GET /.test(y)));
    text.push(`${reads.length === 1 ? `${short(c.name(reads[0].src))} reads it` : `${reads.length} functions read it`}${routes.length > 0 ? `, for ${some(routes, 3, reads.length > 40 || reads.slice(0, 40).some(e => wayIn(e.src).cut))}` : ''}.`);
    for (const e of reads.slice(0, MaxItems)) items.push({ label: 'reads', name: short(c.name(e.src)), file: e.evidence_file, line: e.evidence_line });
    if (reads.length > MaxItems) items.push({ label: 'reads', name: `+ ${reads.length - MaxItems} more`, file: null, line: null });
  }
  if (writes.length === 0 && reads.length === 0) text.push(`Nothing in this repository reads or changes it that the reader could follow.`);
  return print(c, t, title, text, items);
}

function print(c: Ctx, target: Row, title: string, text: string[], items: Item[]): number {
  if (target.kind !== 'project') changed(c, target, text, items);
  if (c.json) {
    c.out(JSON.stringify({ asked: target.name, title, text: text.join(' '), items: items.map(i => ({ what: i.label, name: i.name, file: i.file, line: i.line })) }, null, 2));
    return 0;
  }
  c.out(title);
  for (const l of wrap(text.join(' '), 100)) c.out(l);
  if (items.length > 0) {
    c.out('');
    c.out('Where it happens');
    const width = Math.min(Math.max(...items.map(i => i.name.length)), 40), labels = Math.max(8, ...items.map(i => i.label.length));
    for (const i of items) {
      const at = i.file ? `${i.file}${i.line ? `:${i.line}` : ''}` : '';
      c.out(`  ${i.label.padEnd(labels)} ${at ? i.name.padEnd(width) + '  ' + at : i.name}`);
    }
  }
  return 0;
}

const Spans = "kind IN ('function', 'method', 'constructor', 'class', 'object', 'variable', 'db_table', 'db_view', 'template')";

/** When the code named here last changed, from git: the newest commit with its date and masked subject, never who made it. */
function changed(c: Ctx, target: Row, text: string[], items: Item[]): void {
  const ranges: Range[] = [];
  if (target.file && target.line_start && target.line_end && target.kind !== 'http_route') ranges.push({ file: target.file, start: target.line_start, end: target.line_end, name: short(target.name) });
  for (const i of items) {
    if (!i.file || !i.line || /^\+ \d+ more$/.test(i.name)) continue;
    const r = c.rows(`file = ? AND line_start <= ? AND line_end >= ? AND ${Spans} ORDER BY line_end - line_start LIMIT 1`, i.file, i.line, i.line)[0];
    const range = r ? { file: i.file, start: r.line_start!, end: r.line_end!, name: short(r.name) } : { file: i.file, start: i.line, end: i.line, name: i.name };
    if (!ranges.some(x => x.file === range.file && x.start === range.start)) ranges.push(range);
  }
  const h = history(c.root, ranges);
  if (h === null) return;
  if (h.uncommitted.length > 0) text.push(`${some(h.uncommitted, 3)} ${h.uncommitted.length === 1 ? 'has' : 'have'} changes not committed yet.`);
  const [last] = h.changes;
  if (!last) return;
  // Named by what the changed line is in: the method, not the class around it.
  const at = (p: { file: string; line: number; name: string }) => {
    const r = c.rows(`file = ? AND line_start <= ? AND line_end >= ? AND ${Spans} ORDER BY line_end - line_start LIMIT 1`, p.file, p.line, p.line)[0];
    return r && !/[<>]/.test(r.name) ? short(r.name) : p.name;
  };
  const names = [...new Set(last.places.map(at))];
  text.push(`The code named here last changed on ${day(last.time)}, in commit ${last.sha.slice(0, 7)} ("${last.subject}")${names.length > 0 ? `, which changed ${some(names, 3)}` : ''}.`);
  for (const x of h.changes.slice(0, 3)) items.push({ label: 'changed', name: `${day(x.time)} ${x.sha.slice(0, 7)} ${x.subject.length > 60 ? x.subject.slice(0, 57).trimEnd() + '...' : x.subject}`, file: x.places[0]?.file ?? null, line: x.places[0]?.line ?? null });
}

/**
 * The functions a start reaches, each with the fewest calls it takes to get there. A function called from many
 * places (parseRequest, a logger) is named but not followed: what it does is common to much of the code, not
 * part of this one action.
 */
/** The functions the work runs through: each the call, one level further, under which more than half of what changes happens. */
function mainLine(c: Ctx, starts: string[], depth: Map<string, number>): string[] {
  if (starts.length === 0) return [];
  // Each function under the first one a level above that calls it, as the walk found it.
  const kids = new Map<string, string[]>(), placed = new Set(starts);
  for (const id of [...depth.keys()].sort((a, b) => depth.get(a)! - depth.get(b)!))
    for (const e of c.edges("src = ? AND rel IN ('calls', 'references', 'creates')", id)) {
      // What a catch calls undoes a failed step: not on the main line.
      if (attrs(e).on_failure) continue;
      let to = c.row(e.dst);
      if (to?.kind === 'class') to = c.rows("kind = 'constructor' AND id IN (SELECT dst FROM edges WHERE src = ? AND rel = 'has_member')", to.id)[0];
      if (!to || placed.has(to.id) || depth.get(to.id) !== depth.get(id)! + 1) continue;
      placed.add(to.id);
      (kids.get(id) ?? kids.set(id, []).get(id)!).push(to.id);
    }
  const under = new Map<string, number>();
  const count = (id: string): number => {
    if (under.has(id)) return under.get(id)!;
    under.set(id, 0);
    const own = new Set(c.edges("src = ? AND rel IN ('writes_table', 'publishes', 'calls_http', 'enqueues', 'calls_procedure')", id).filter(e => !attrs(e).test && !attrs(e).on_failure).map(e => `${e.rel} ${e.dst} ${attrs(e).op ?? ''}`)).size;
    const n = own + (kids.get(id) ?? []).reduce((sum, k) => sum + count(k), 0);
    under.set(id, n);
    return n;
  };
  let at = starts.reduce((a, b) => (count(b) > count(a) ? b : a));
  const line: string[] = [];
  for (let guard = 0; guard < 10; guard++) {
    const ks = kids.get(at) ?? [];
    if (ks.length === 0) break;
    const best = ks.reduce((a, b) => (count(b) > count(a) ? b : a));
    if (count(best) === 0 || count(best) * 2 <= count(at)) break;
    at = best;
    if (callers(c, at) >= SharedCallers) break;
    // An interface's member is passed through: the class that does it is named.
    const holder = c.edges("dst = ? AND rel = 'has_member'", at)[0]?.src;
    if (holder && c.row(holder)?.kind === 'interface') continue;
    line.push(at);
  }
  return line;
}

type Given = Record<string, string | null>;
type Case = { on: string; is?: string[]; not?: string[] };

/** The calls followed from the starts, and how far in each one is. A `switch` on a parameter is followed only into
 *  the case the way in gives it (requireAccess({ permission: Permission.AlbumShare }) down to `case AlbumShare`). */
// main: the work's own line, not what a catch calls; 'sure': nor what runs only under a condition (an if, ?.).
function reach(c: Ctx, starts: string[], page = false, main: boolean | 'sure' = false, stop?: Set<string>): Map<string, number> {
  const seen: EdgeRow[] = [];
  const all = walk(c, starts, page, main, stop, null, seen);
  if (!seen.some(e => attrs(e).case)) return all;
  return walk(c, starts, page, main, stop, givenAlong(c, starts, all, seen), []);
}

/** The values given by name on the way to each function from the starts. Two ways that give a name differently, or
 *  one that does not give it, leave it not known (null), so a case is ruled out only when every way rules it out. */
function givenAlong(c: Ctx, starts: string[], reached: Map<string, number>, edges: EdgeRow[]): Map<string, Given> {
  const env = new Map<string, Given>(starts.map(s => [s, {}]));
  for (let round = 0; round < 6; round++) {
    let changed = false;
    for (const e of edges) {
      const here = env.get(e.src), to = (e as EdgeRow & { to?: string }).to ?? e.dst;
      if (!here || !reached.has(to)) continue;
      const next: Given = { ...here, ...((attrs(e).given as Given | undefined) ?? {}) };
      const had = env.get(to);
      if (!had) { env.set(to, next); changed = true; continue; }
      for (const k of new Set([...Object.keys(had), ...Object.keys(next)])) {
        const v = k in had && k in next && had[k] === next[k] ? had[k] : null;
        if (!(k in had) || had[k] !== v) { had[k] = v; changed = true; }
      }
    }
    if (!changed) break;
  }
  return env;
}

function walk(c: Ctx, starts: string[], page: boolean, main: boolean | 'sure', stop: Set<string> | undefined, env: Map<string, Given> | null, seen: EdgeRow[]): Map<string, number> {
  const depth = new Map<string, number>(starts.map(s => [s, 0]));
  // A base method an override replaces without calling it (super.x()) does not run for this receiver.
  const replaced = new Set<string>();
  const serviceOf = new Set<string>();
  let level = starts;
  for (let d = 1; d <= 15 && level.length > 0 && depth.size < 400; d++) {
    const next: string[] = [];
    for (const id of level)
      for (const e of c.edges(`src = ? AND rel IN ('calls', 'references', 'creates'${page ? ", 'renders'" : ''}) ORDER BY CASE WHEN attrs LIKE '%"via":"override"%' THEN 0 ELSE 1 END`, id)) {
        // The main line of the work only: not code a catch calls.
        if (main && attrs(e).on_failure) continue;
        if (main === 'sure' && attrs(e).cond) continue;
        // Started and let go (setTimeout, void): it runs on its own, not as this work.
        if (attrs(e).background) continue;
        const cs = attrs(e).case as Case | undefined, v = cs && env?.get(id)?.[cs.on];
        if (cs && typeof v === 'string' && (cs.is ? !cs.is.includes(v) : (cs.not ?? []).includes(v))) continue;
        const of = attrs(e).via === 'override' ? attrs(e).of as string | undefined : undefined;
        if (of && c.edges("src = ? AND rel = 'calls' AND dst = ?", e.dst, of).length === 0) replaced.add(of);
        if (replaced.has(e.dst)) continue;
        let to = c.row(e.dst);
        if (to?.kind === 'class') to = c.rows("kind = 'constructor' AND id IN (SELECT dst FROM edges WHERE src = ? AND rel = 'has_member')", to.id)[0];
        if (to && Runs.has(to.kind)) seen.push(to.id === e.dst ? e : { ...e, to: to.id } as EdgeRow);
        if (!to || !Runs.has(to.kind) || depth.has(to.id) || stop?.has(to.id)) continue;
        depth.set(to.id, d);
        // A method of a service the handler calls itself is its work, however many others call it
        // (ItemsService.deleteOne, then this.deleteMany in the same class); a shared helper function is not followed.
        const service = to.kind === 'method' && (starts.includes(id) || serviceOf.has(id) && (attrs(e).self === true || attrs(e).via === 'override') && sameChain(c, id, to.id));
        if (service) serviceOf.add(to.id);
        if (service || callers(c, to.id) < SharedCallers) next.push(to.id);
      }
    level = next;
  }
  return depth;
}

/** Two methods of one class, or of a class and the class it extends. */
function sameChain(c: Ctx, a: string, b: string): boolean {
  const holder = (id: string) => c.edges("dst = ? AND rel = 'has_member'", id)[0]?.src ?? null;
  const chain = (cls: string | null) => {
    const out: string[] = [];
    for (let x = cls; x && out.length < 8 && !out.includes(x); x = c.edges("src = ? AND rel = 'inherits'", x)[0]?.dst ?? null) out.push(x);
    return out;
  };
  const ha = holder(a), hb = holder(b);
  if (!ha || !hb) return false;
  return chain(ha).includes(hb) || chain(hb).includes(ha);
}

/** How far into the work: a function that only hands the work to one other, and a private helper of the same class or
 *  module, add no call (deleteUser => toggleStatus, which runs ensureAdmin). */
function workDepth(c: Ctx, starts: string[], depth: Map<string, number>, page = false): Map<string, number> {
  const out = new Map<string, number>(starts.map(s => [s, 0]));
  const queue = [...starts];
  const next = (id: string) => [...new Set(c.edges(`src = ? AND rel IN ('calls', 'references', 'creates'${page ? ", 'renders'" : ''})`, id).map(e => {
    let to = c.row(e.dst);
    if (to?.kind === 'class') to = c.rows("kind = 'constructor' AND id IN (SELECT dst FROM edges WHERE src = ? AND rel = 'has_member')", to.id)[0];
    return to && Runs.has(to.kind) && depth.has(to.id) ? to.id : null;
  }).filter((x): x is string => x !== null))];
  const acts = (id: string) => c.edges("src = ? AND rel NOT IN ('calls', 'references', 'creates', 'renders', 'imports', 'has_member', 'declares', 'reads_config')", id).length > 0;
  const holder = (id: string) => c.edges("dst = ? AND rel = 'has_member'", id)[0]?.src ?? null;
  const own = (from: string, to: string) => {
    const t = c.row(to), f = c.row(from);
    if (!t || !f) return false;
    const at = attrs({ attrs: t.attrs } as EdgeRow);
    if (t.kind === 'method') return (((at.modifiers as string[] | undefined) ?? []).includes('private') || short(t.name).startsWith('#')) && holder(to) !== null && holder(to) === holder(from);
    return t.kind === 'function' && !at.exported && t.file === f.file;
  };
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (callers(c, id) >= SharedCallers && !starts.includes(id)) continue;
    const to = next(id), d = out.get(id)!;
    const passes = to.length === 1 && !acts(id);
    for (const t of to) {
      const n = d + (passes || own(id, t) ? 0 : 1);
      if (out.has(t) && out.get(t)! <= n) continue;
      out.set(t, n);
      if (n === d) queue.unshift(t); else queue.push(t);
    }
  }
  return out;
}

/** How a function no code here calls is run: the GraphQL mutation deleteCollection (TeamCollectionResolver.deleteCollection). */
function entryOf(c: Ctx, id: string): string | null {
  const decos = (attrs(c.row(id) ?? ({} as Row)).decorators as string[] | undefined) ?? [];
  const name = short(c.name(id));
  for (const d of decos) {
    const g = /^(Mutation|Query|Subscription|ResolveField|FieldResolver)\(/.exec(d);
    if (g) {
      const said = /name:\s*['"`]([^'"`]+)/.exec(d)?.[1] ?? name.split('.').pop()!;
      return `the GraphQL ${({ Mutation: 'mutation', Query: 'query', Subscription: 'subscription' } as Record<string, string>)[g[1]] ?? 'field'} ${said} (${name})`;
    }
    if (/^(Cron|Interval|Timeout)\(/.test(d)) return `${name}, on a schedule (@${d.replace(/\s+/g, ' ').slice(0, 50)})`;
  }
  return attrs(c.row(id) ?? ({} as Row)).server_action ? `the server action ${name}` : null;
}

function callers(c: Ctx, id: string): number {
  return (c.db.prepare("SELECT COUNT(DISTINCT src) AS n FROM edges WHERE dst = ? AND rel IN ('calls', 'references', 'creates')").get(id) as { n: number }).n;
}

/** A function that serves a route is shown as the route (POST /api/websites), others by their name. */
function show(c: Ctx, id: string): string {
  const s = c.edges("src = ? AND rel = 'serves_http'", id)[0];
  if (s) return String(attrs(s).text ?? c.name(s.dst));
  // A server template: with the routes whose handler renders it.
  const row = c.row(id);
  if (row?.kind === 'template') {
    const by = [...new Set(c.edges("dst = ? AND rel = 'renders'", id).flatMap(e => c.edges("src = ? AND rel = 'serves_http'", e.src)).map(r => String(attrs(r).text ?? c.name(r.dst))))];
    return by.length > 0 ? `${row.name} (shown by ${list([...by.slice(0, 2), ...(by.length > 2 ? [`${by.length - 2} more`] : [])])})` : row.name;
  }
  return short(c.name(id));
}

/** A caller that serves a route, by its name and the route (PostsController.edit (PUT /posts/:id)); a bare POST is the route. */
function calledFrom(c: Ctx, id: string): string {
  const route = show(c, id), name = short(c.name(id));
  return route === name || /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL)$/i.test(name.split('.').pop()!) ? route : `${name} (${route})`;
}

/** The page a file belongs to: the page served from its folder or the nearest folder above it. */
function pages(c: Ctx): (file: string) => string | null {
  const byDir = new Map<string, string>();
  for (const e of c.edges("rel = 'serves_http'")) {
    const via = String(attrs(e).via ?? '');
    if (!via.endsWith('page') || !e.evidence_file) continue;
    const text = String(attrs(e).text ?? c.name(e.dst)).replace(/^[A-Z]+ /, '');
    byDir.set(posix.dirname(e.evidence_file), text);
  }
  return (file: string) => {
    for (let d = posix.dirname(file); ; d = posix.dirname(d)) {
      const p = byDir.get(d);
      if (p) return p;
      if (d === '.' || d === '/' || d === '') return null;
    }
  };
}

/** delete -> deleting, cancel -> cancelling, log in -> logging in: what is being done. */
function ing(phrase: string): string {
  const [w0, ...rest] = phrase.split(' ');
  const w = Joined[w0.toLowerCase()] ?? w0;
  if (w !== w0) return ing([w, ...rest].join(' '));
  const v = w.toLowerCase();
  if (/^un.{3,}/.test(v) && !/^(under|unit|universe)/.test(v)) return [w.slice(0, 2) + ing(w.slice(2)), ...rest].join(' ');
  const done = /ing$/.test(v) ? w : /ie$/.test(v) ? w.slice(0, -2) + 'ying' : (/[^aeiouy]e$/.test(v) || /ue$/.test(v)) && v !== 'be' ? w.slice(0, -1) + 'ing'
    : /^[^aeiou]*[aeiou][^aeiouwxy]$/.test(v) || /^(cancel|refer|submit|commit|admit|omit|permit|control|patrol|reset|forget|regret|prefer|occur|begin|transfer|upset)$/.test(v) ? w + w.slice(-1) + 'ing' : w + 'ing';
  return [done, ...rest].join(' ');
}

// checkout -> check out: the verb inside a word written as one.
const Joined: Record<string, string> = { checkout: 'check out', login: 'log in', logout: 'log out', signin: 'sign in', signout: 'sign out', signup: 'sign up', setup: 'set up', backup: 'back up', rollback: 'roll back' };
const flat = (seg: string) => words(seg).replace(/ /g, '');
const AuthPlace = /^(auth|authentication|account|accounts|identity|oauth|oauth2|connect|session|sessions|user|users|me|token|tokens|jwt|login)$/;

/** POST /auth/login, /forgot-password, PATCH /auth/me: what a person does, in the words they would use. */
function spoken(verb: string, parts: string[], last: number): string | null {
  const one = flat(parts[last]);
  const prev = last >= 1 && parts[last - 1] !== '{}' ? flat(parts[last - 1]) : '';
  const two = prev + one, page = verb === 'GET';
  const authy = last === 0 || AuthPlace.test(prev);
  if (/^(forgot|forgotten|lost|recover)(password)?$|^password(forgot|forgotten|recover|recovery|resetrequest)$|^(request)?passwordreset(request)?$/.test(one) && one !== 'passwordreset'
    || /^(forgot|forgotten|lost|recover)password$|^password(forgot|forgotten|recover|recovery)$/.test(two))
    return page ? 'The page to ask for a password reset' : 'Asking for a password reset';
  if (/^(resetpassword|passwordreset)$/.test(one) || /^(resetpassword|passwordreset)$/.test(two)) return page ? 'The form to reset a password' : 'Resetting a password';
  if (/^((change|update|set)password|passwordchange)$/.test(one) || /^((change|update|set)password|passwordchange)$/.test(two)) return page ? 'The form to change a password' : 'Changing a password';
  if (/^(login|signin|logon|authenticate)$/.test(one)) return page ? 'The sign-in page' : 'Signing in';
  if (/^(logout|signout|logoff)$/.test(one)) return 'Signing out';
  if (/^(signup|registration)$/.test(one) || one === 'register' && authy) return page ? 'The sign-up page' : 'Signing up';
  if (/^(me|whoami|currentuser)$/.test(one) || /^(current|self)$/.test(one) && /^(user|users|account)$/.test(prev))
    return verb === 'GET' ? 'Getting the signed-in user' : verb === 'DELETE' ? 'Deleting the signed-in user' : 'Changing the signed-in user';
  if (one === 'refresh' && authy || /^(refreshtoken|tokenrefresh)$/.test(one) || /^(refreshtoken|tokenrefresh)$/.test(two)) return 'Refreshing the sign-in token';
  if (/^tokens?$/.test(one) && verb === 'POST' && authy) return 'Issuing a token';
  return null;
}

/** DELETE /api/websites/{} -> Deleting a website. */
export function titleOf(key: string): string {
  const sp = key.indexOf(' ');
  const verb = key.slice(0, sp) === 'ANY' ? 'GET' : key.slice(0, sp);
  // /profile/@[user], /orders/:id: a part with a parameter in it stands for one item.
  const parts = key.slice(sp + 1).split('/').filter(p => p.length > 0).filter((p, i) => !(i === 0 && /^api$/i.test(p)) && !/^v\d+$/.test(p) && !/^trpc$/i.test(p)).map(p => /[{[]|^:/.test(p) ? '{}' : p.replace(PageFile, ''));
  if (parts.length === 0 && verb === 'GET') return 'The home page';
  const lower = parts.map(p => p.toLowerCase());
  let last = parts.length - 1;
  // POST /api/users.delete, /api/trpc/organisationMember.updateRole: the thing, then what is done to it.
  const pieces = last >= 0 && /^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)+$/.test(parts[last]) && !Extension.test(parts[last]) ? parts[last].split('.') : null;
  if (pieces) {
    const things = pieces.slice(0, -1).filter(p => !Generic.test(p));
    const obj = things.length > 0 ? singular(words(things[things.length - 1])) : '';
    const said = spoken(verb, pieces, pieces.length - 1) ?? doing(words(pieces[pieces.length - 1]).split(' '), obj);
    if (said) return said;
    const proc = pieces[pieces.length - 1];
    if (/^[a-z]+ed$/.test(proc) && obj) return `Listing the ${words(proc)} ${plural(obj)}`;
    if (pieces.length > 2 || /trpc/i.test(key)) return `${verb === 'GET' ? 'Getting' : 'Changing'} the ${words(pieces[pieces.length - 1])}${obj ? ` of ${a(obj)}` : ''}`;
  }
  const item = last >= 0 && parts[last] === '{}';
  while (last >= 0 && parts[last] === '{}') last--;
  if (last < 0) return key;
  const said = spoken(verb, parts, last);
  if (said) return said;
  const before = last >= 1 && parts[last - 1] !== '{}' ? words(parts[last - 1]) : null;
  // /notes/new, /notes/{}/edit and MVC's /Note/Edit/{}: the form to make or change a note, and what it sends.
  const making = /^(new|create|add)$/.test(lower[last]);
  const at = making ? (before ? last - 1 : -1) : /^(edit|update)$/.test(lower[last]) ? (before ? last - 1 : last >= 2 && parts[last - 2] !== '{}' ? last - 2 : -1) : -1;
  if (at >= 0) {
    const thing = singular(words(parts[at]));
    if (verb === 'GET') return making ? `The form for ${a('new ' + thing).replace(/^an? /, 'a ')}` : `The form to change ${a(thing)}`;
    return making ? `Creating ${a(thing)}` : `Changing ${a(thing)}`;
  }
  // MVC's /Customer/List and /Customer/Details/{}: the controller, then what is done.
  if (before && /^(list|all)$/.test(lower[last])) return `Listing the ${plural(before)}`;
  if (before && lower[last] === 'search') return `Searching the ${plural(before)}`;
  if (before && item && /^(details?|view|show|get|info)$/.test(lower[last])) return `Getting ${a(singular(before))}`;
  // MVC's /Basket/Index and /Home: the page a controller opens on.
  if (verb === 'GET' && (lower[last] === 'index' || lower[last] === 'home' && last === 0)) return before ? `The ${before} page` : 'The home page';
  if (before && /^(batch|bulk)$/.test(lower[last]) && (isPlural(before) || /^[A-Z]/.test(parts[last - 1]))) return `${verb === 'DELETE' ? 'Deleting' : verb === 'GET' ? 'Getting' : 'Changing'} the ${plural(before)} in bulk`;
  const noun = words(parts[last]);
  const owner = !item && last >= 2 && parts[last - 1] === '{}' && parts[last - 2] !== '{}' ? singular(words(parts[last - 2])) : null;
  const one = singular(noun), many = isPlural(noun);
  const of = owner ? ` of ${a(owner)}` : '';
  // DELETE /access-tokens/revoke, POST /orders/{}/cancel, /Customer/Delete/{}: the last part says what is done to what comes before it.
  const acts = ActionWords.test(lower[last]);
  // /account/invite invites a person; /book/event books one: the verb can come first.
  const target = acts ? owner ?? (before ? (lower[last] === 'invite' && AuthPlace.test(flat(parts[last - 1])) ? 'user' : singular(before)) : null) : null;
  // /users/{}/send-email, /Checkout/GetAddressById: a name that starts with what is done. One an id follows is a thing (DELETE /DownloadClient/{}).
  const named = noun.includes(' ') && (!isPlural(noun) || PlainVerbs.test(noun)) && !(item && verb !== 'POST') ? doing(noun.split(' '), owner ?? (before ? singular(before) : '')) : null;
  if (named) return named;
  if (!target && before && !acts && /^[a-z]/.test(parts[last - 1]) && (ActionWords.test(before) || /^(book|create|add|update|get|find|search)$/.test(before))) return cap(`${ing(before)} ${many ? `the ${noun}` : a(one)}`);
  if (target) return verb === 'GET' && /^(delete|remove)$/.test(lower[last]) ? `The page to delete ${a(target)}`
    : verb === 'DELETE' && Undone.test(lower[last]) ? cap(`un${ing(noun)} ${a(target)}`) : cap(`${ing(noun)} ${a(target)}`);
  switch (verb) {
    case 'DELETE': return item ? `Deleting ${a(one)}` : `Deleting the ${noun}${of}`;
    case 'GET': return item ? `Getting ${a(one)}` : many && !Whole.test(noun) ? `Listing the ${noun}${of}` : `Getting the ${noun}${of}`;
    case 'POST': if (acts && !item) return cap(ing(noun));
      // POST /api/v3/Movie: a controller's name under /api/ is the thing made (a page's POST /Basket is not).
      return item ? `Changing ${a(one)}` : Whole.test(noun) ? `Changing the ${noun}${of}` : many ? owner ? `Adding ${a(one)} to ${a(owner)}` : `Creating ${a(one)}` : owner ? `Changing the ${noun}${of}`
        : /^[A-Z][a-z]/.test(parts[last]) && /\/api\//i.test(key) ? `Creating ${a(one)}` : cap(noun);
    case 'PUT': case 'PATCH': return item ? `Changing ${a(one)}` : `Changing the ${noun}${of}`;
    default: return key;
  }
}

const keyOf = (r: string) => r.toLowerCase().split('/').map(p => (/[{[]|^:/.test(p) ? '{}' : p)).join('/');
const sameRoute = (text: string, key: string) => text.length > 0 && keyOf(text) === keyOf(key);

/** What a name that starts with a verb says: updateRole of an organisation member -> Changing the role of an organisation member. */
function doing(ws: string[], obj: string): string | null {
  const [v, ...more] = ws;
  const rest = more.join(' ');
  const prep = /^(to|from|as|on|for|by|in|into|with|of)$/.test(more[0] ?? '');
  const of = obj ? ` of ${a(obj)}` : '';
  const many = /^(many|bulk|batch|all)$/.test(rest);
  if (/^(get|find|fetch|read|load|retrieve|show|info|view)$/.test(v)) {
    if (!rest) return obj ? (v === 'find' ? `Finding the ${plural(obj)}` : `Getting ${a(obj)}`) : null;
    if (many || rest === 'list') return obj ? `Listing the ${plural(obj)}` : null;
    if (prep) return obj ? `Getting ${a(obj)} ${rest}` : null;
    return `Getting the ${rest}${/ by /.test(` ${rest}`) ? '' : of}`;
  }
  if (/^(list|search|query)$/.test(v)) return rest || obj ? `${v === 'search' ? 'Searching' : 'Listing'} the ${rest || plural(obj)}` : null;
  if (/^(create|add|new|insert)$/.test(v)) {
    if (!rest) return obj ? `Creating ${a(obj)}` : null;
    if (many) return obj ? `Creating ${plural(obj)}` : null;
    if (prep) return obj ? `Adding ${a(obj)} ${rest}` : null;
    return v === 'add' && obj ? `Adding ${a(singular(rest))} to ${a(obj)}` : `Creating ${a(singular(rest))}`;
  }
  if (/^(update|edit|set|change|patch|modify|save|upsert)$/.test(v)) {
    if (!rest) return obj ? `Changing ${a(obj)}` : null;
    if (many) return obj ? `Changing ${plural(obj)}` : null;
    return `Changing the ${rest}${of}`;
  }
  if (/^(delete|remove|destroy|del)$/.test(v)) {
    if (!rest) return obj ? `Deleting ${a(obj)}` : null;
    if (many) return obj ? `Deleting ${plural(obj)}` : null;
    if (prep) return obj ? `Removing ${a(obj)} ${rest}` : null;
    return `Deleting ${a(singular(rest))}${of}`;
  }
  if (!ActionWords.test(v) && !MoreVerbs.test(v)) return null;
  const what = !rest ? (obj ? a(obj) : '') : prep ? `${obj ? `${a(obj)} ` : ''}${rest}` : isPlural(rest) ? `the ${rest}` : a(rest);
  return cap(`${ing(v)}${what ? ` ${what}` : ''}`);
}

const MoreVerbs = /^(dismiss|unresolve|initiate|configure|ask|enroll|unenroll|migrate|sign|approve|recalculate|rebuild|reindex|refresh|retry|reset|close|reopen|book|send|test|check|mark|toggle|count|move|copy|star|unstar|pin|unpin|subscribe|unsubscribe|promote|demote|share|unshare|request|resolve|reopen|select|choose|apply|calculate|estimate|preview|process|run|trigger|notify|connect|disconnect|link|unlink|attach|detach|reorder|sort|filter|redistribute|replace|resend|report|create|update)$/;
// The router names around a tRPC procedure that say nothing about the thing: viewer.bookings.get.
const Generic = /^(viewer|admin|public|protected|private|internal|me|trpc|api)$/i;
// DELETE /profiles/{}/follow undoes the follow.
const Undone = /^(follow|favorite|subscribe|star|pin|like|block|mute|bookmark|watch|lock|archive|publish|assign|link|share)$/;
// Verbs that are not nouns as well: send-emails sends them, refund-reasons are reasons.
const PlainVerbs = /^(get|find|fetch|list|search|create|add|update|edit|set|delete|remove|send|resend|sync|generate|validate|invite|verify|confirm|cancel|enable|disable|activate|deactivate|reset)( |$)/;
// About.aspx, Create.html: a page file's name says what the page is.
const PageFile = /\.(aspx?|html?|php|cshtml|jsp)$/i;
// sitemap.xml and logo.png are files, not methods.
const Extension = /\.(json|xml|txt|pdf|png|jpe?g|gif|svg|ico|js|mjs|css|html?|webmanifest|csv|zip|map|md|ya?ml|php|aspx?)$/i;

// /account/delete, /orders/{}/cancel: the last part says what is done.
const ActionWords = /^(delete|remove|revoke|cancel|close|archive|restore|verify|confirm|approve|reject|publish|unpublish|reset|send|resend|invite|join|leave|follow|unfollow|favorite|unfavorite|lock|unlock|enable|disable|activate|deactivate|reactivate|suspend|resume|pause|import|export|upload|download|refund|pay|checkout|transfer|issue|renew|rotate|regenerate|generate|validate|sync|start|stop|retry|accept|decline|complete|submit|assign|unassign|clone|duplicate|rename|merge|block|unblock|mute|unmute|ban|unban|install|uninstall|deploy|refresh|register|return|lend|borrow|trigger|schedule|reschedule)$/;

const DotVerbs = /^(list|info|get|show|create|add|update|edit|delete|remove|destroy|revoke|cancel|close|archive|restore|verify|confirm|approve|reject|publish|unpublish|reset|send|invite|join|leave|follow|unfollow|lock|unlock|enable|disable|activate|deactivate|suspend|import|export|upload|download|move|duplicate|star|unstar|pin|unpin|subscribe|unsubscribe)$/;

// Words that name one thing although they end in s: GET /websites/{}/stats gets the stats, it does not list them.
const Whole = /(^| )(stats|metrics|settings|details|analytics|values|news|status)$/;

/** The folder of the project a file belongs to ('' for the root), from the projects the index found. */
function projectDirs(c: Ctx): (file: string | null | undefined) => string {
  const dirs = c.rows("kind = 'project'").map(r => String(attrs(r).folder ?? '')).sort((a, b) => b.length - a.length);
  return file => (file ? dirs.find(d => d === '' || file.startsWith(d + '/')) ?? '' : '');
}

/** Whether code in `file` uses the table as declared: from its own project, the repository's root, or a project
 * its project depends on or imports from. Two apps of a monorepo can each have a table of one name. */
const usesOf = new WeakMap<Ctx, { projectOf: (f: string | null | undefined) => string; pairs: Map<string, boolean> }>();
function declaredFor(c: Ctx, t: string, file: string | null | undefined): boolean {
  const decl = c.row(t)?.file;
  if (!decl || !file) return true;
  const memo = usesOf.get(c) ?? usesOf.set(c, { projectOf: projectDirs(c), pairs: new Map() }).get(c)!;
  const a = memo.projectOf(decl), b = memo.projectOf(file);
  if (a === '' || a === b) return true;
  const key = `${b}\n${a}`;
  if (!memo.pairs.has(key)) {
    const of = (folder: string) => c.rows("kind = 'project'").find(r => String(attrs(r).folder ?? '') === folder);
    const declared = of(a), user = of(b);
    memo.pairs.set(key, !declared || !user
      || c.edges("src = ? AND rel = 'references_package' AND dst = ?", user.id, `npm:package:${declared.name}`).length > 0
      || c.edges("rel = 'imports'").some(e => memo.projectOf(e.evidence_file) === b && memo.projectOf(c.row(e.dst)?.file) === a));
  }
  return memo.pairs.get(key)!;
}

const opShort = (phrase: string) => (phrase === 'marks rows as deleted in' ? 'marks deleted' : phrase.split(' ')[0]);

function opWord(op: string | undefined): string {
  if (!op) return 'writes to';
  if (/^soft/i.test(op)) return 'marks rows as deleted in';
  if (/^(delete|truncate|remove|destroy|del$)/i.test(op)) return 'deletes rows from';
  if (/^(create|insert|add)/i.test(op)) return 'adds rows to';
  return 'changes rows in';
}

function tables(names: string[]): string {
  const sorted = [...names].sort(ordinal);
  if (sorted.length === 1) return `the table ${sorted[0]}`;
  if (sorted.length <= 4) return list(sorted);
  return `${sorted.slice(0, 3).join(', ')} and ${sorted.length - 3} more tables`;
}

// A call whose address starts with what is only known when it runs, matched to a route here by the end of the address.
const Matched = 'matched by the end of the address, as its start is only known when it runs';
const guess = (e: EdgeRow) => !!attrs(e).joined;
const Aside = /(^|\/)(scripts?|bench(marks?)?|evals?|evaluations?|e2e|examples?|samples?|demos?|quality|perf|load-?tests?|playground|stories|docs?)\//i;
const aside = (file: string | null | undefined) => Number(Aside.test(file ?? ''));
const likely = (e: EdgeRow, name: string) => (guess(e) ? `${name} (likely)` : name);

/** The first few of a list, then how many more: "a, b and 3 more". */
// open: the list may not be complete (the search for ways in stopped), so the count is a floor.
const some = (xs: string[], first: number, open = false) => list([...xs.slice(0, first), ...(xs.length > first ? [`${open ? 'at least ' : ''}${xs.length - first} more`] : open ? ['possibly more'] : [])]);

function mainMethod(c: Ctx, cls: Row): Row | null {
  const methods = c.rows("kind = 'method' AND id IN (SELECT dst FROM edges WHERE src = ? AND rel = 'has_member')", cls.id);
  const main = methods.filter(m => MainMethod.test(short(m.name).replace(/^.*\./, '')));
  return main.length === 1 ? main[0] : methods.length === 1 ? methods[0] : null;
}
const MainMethod = /^(execute|handle|run|perform|call|invoke|process)(Async)?$/i;

function isTestRow(c: Ctx, id: string): boolean {
  const r = c.row(id);
  return r ? isTest(r) : false;
}

const short = (name: string) => { const bare = name.replace(/\(.*$/, ''); return bare.slice(bare.lastIndexOf('/') + 1); };
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// "a user", "an upload": a u said as "you" takes a.
const a = (w: string) => (/^(u(s|ni|ti|r[aeiou]|k)|eu|one)/i.test(w) ? 'a ' : /^[aeiou]/i.test(w) ? 'an ' : 'a ') + w;
const words = (seg: string) => seg.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').toLowerCase();
const isPlural = (w: string) => /s$/.test(w) && !/(ss|us|is)$/.test(w);

function plural(phrase: string): string {
  const ws = phrase.split(' ');
  const w = ws.pop()!;
  const many = isPlural(w) ? w : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ies' : /(s|x|ch|sh)$/.test(w) ? w + 'es' : w + 's';
  return [...ws, many].join(' ');
}

function singular(phrase: string): string {
  const ws = phrase.split(' ');
  const w = ws.pop()!;
  const one = !isPlural(w) || /(series|species)$/.test(w) || Whole.test(w) ? w : /ies$/.test(w) ? w.slice(0, -3) + 'y' : /(ss|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.slice(0, -1);
  return [...ws, one].join(' ');
}

function wrap(s: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of s.split(' ')) {
    if (line.length > 0 && line.length + 1 + w.length > width) { out.push(line); line = w; }
    else line = line.length > 0 ? `${line} ${w}` : w;
  }
  if (line.length > 0) out.push(line);
  return out;
}

/** Mail and queues are said as what they do; any other outside package as a service it calls. */
const StepOrder = ['sign-in', 'token', 'password', 'audit', 'push', 'cache', 'transaction'];
const StepWords: Record<string, string> = {
  'sign-in': 'signs the user in or out', token: 'makes or revokes a token', password: 'hashes or checks a password',
  audit: 'writes to the audit trail', push: 'pushes a notification to devices', cache: 'clears cached data', transaction: 'runs work in a transaction',
};

/** What kind of step a function is, from its name: AuthService.issueCookie signs the user in, jsonwebtoken.sign makes a token. The same rules as the .NET version. */
function stepOf(name: string): string | null {
  const parts = name.replace(/\(.*$/, '').replace(/<.*$/, '').split('.');
  const m = parts[parts.length - 1], cls = parts.length > 1 ? parts[parts.length - 2] : '';
  // A constructor makes the object; it is not the step.
  if (m === cls || m === 'constructor') return null;
  // req.logIn(user) and req.logout() of Passport, req.session.destroy() of express-session.
  if (/^(req|request)$/.test(cls) && /^log(In|Out)$/i.test(m) || cls === 'session' && /^(destroy|regenerate)$/.test(m)) return 'sign-in';
  if (/^(Password|External|Refresh)?Sign(In|Out)(Async)?$|^SignIn\w*Async$|^(Issue|Clear)Cookies?$|^(Issue|Set|Clear|Append)\w*(Auth|Session|Login|Jwt|Token|Refresh)\w*Cookies?$/i.test(m)) return 'sign-in';
  if (/^(Create|Issue|Generate|Sign|Make|Build|Rotate|Revoke|Refresh|Invalidate)\w*(Token|Jwt|Secret|Otp)s?(Async)?$/i.test(m)
      || /Jwt|TokenGenerator|TokenService|TokenHandler|^jsonwebtoken$|^jose$/i.test(cls) && /^(Create|Issue|Generate|Sign|Write|Rotate|Revoke)/i.test(m)) return 'token';
  if (/^(Hash|Verify|Check|Compare)\w*Password|^(Change|Reset|Set|Add|Update)Password(Async)?$|^VerifyHashedPassword/i.test(m)
      || /PasswordHasher|Hasher$|^bcrypt|^argon/i.test(cls) && /^(Hash|Verify|Compare|Check)/i.test(m)) return 'password';
  if (/Audit/i.test(cls) && !/^(Get|Read|Find|List|Search|Query)/i.test(m) || /^(Log|Record|Write)\w*(Event|Activity|Audit)(Async)?$/i.test(m)) return 'audit';
  if (/^(Begin|Start|Use|Run|With|Execute|In|Create)?(Db|Database)?Transaction(Async)?$|^\$?transaction$/i.test(m)) return 'transaction';
  // pushService.pushLogOut, webpush.sendNotification, expo.sendPushNotificationsAsync, messaging().send.
  if (/Push|^web-?push$|^messaging$|NotificationHub|^expo$/i.test(cls) && /^(push|send|notify)/i.test(m) || /^(send|push)\w*PushNotification/i.test(m)) return 'push';
  // invalidateCache.invalidateByKey, cacheManager.del, CacheService.RemoveAsync, evictUserCache.
  if (/Cache/i.test(cls) && /^(invalidate|evict|clear|del|delete|remove|reset|flush|bust|purge)/i.test(m) || /^(invalidate|evict|clear|bust|purge)\w*Cache/i.test(m)) return 'cache';
  return null;
}

// Not helpers that build an answer, an error or a middleware (createCLIErrorResponse, createBodyKeyedRateLimiter).
const NotSideWork = /(Error|Exception|Response|Limiter|Middleware|Guard|Validator|Schema|Dto|Options|Config|Handler|Factory)$/;
const SideWork = /^(delete|remove|purge|clear|clean|create|send|notify|publish|emit|enqueue|queue|schedule|sync|upload|index|reindex|record|track|invalidate|revoke|cancel|refund|charge|archive|restore|import|export|generate|trigger|dispatch|broadcast)/i;
const MailPackages = /^(nodemailer|resend|postmark|mailgun\.js|@sendgrid\/|@aws-sdk\/client-sesv?2?$|@mailchimp\/|emailjs|node-mailjet|mailersend|@getbrevo\/)/;
const QueuePackages = /^(bullmq|bull|bee-queue|amqplib|kafkajs|inngest|agenda|pg-boss|@trigger\.dev\/|@temporalio\/client|@aws-sdk\/client-sqs|@upstash\/qstash|@google-cloud\/pubsub|@azure\/service-bus)/;
function outsideKind(pkg: string): string {
  return MailPackages.test(pkg) ? 'mail' : QueuePackages.test(pkg) ? 'queue' : 'service';
}

/** Ways a handler stops, with the places it redirects to said once: a redirect to /login or /signup or elsewhere. */
function exitWays(whats: string[]): string[] {
  const to = whats.filter(w => w.startsWith('a redirect to ')).map(w => w.slice('a redirect to '.length));
  const elsewhere = whats.includes('a redirect');
  const places = to.length <= 3 ? to : [...to.slice(0, 3), `${to.length - 3} more places`];
  const redirect = to.length > 0 ? [`a redirect to ${[...places, ...(elsewhere ? ['elsewhere'] : [])].join(' or ')}`] : elsewhere ? ['a redirect'] : [];
  return [...redirect, ...whats.filter(w => !w.startsWith('a redirect'))];
}
