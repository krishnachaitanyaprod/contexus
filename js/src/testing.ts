// What the store says a test has to do with code: `tests` facts, worked out by the core from what the readers
// wrote, the same way for every language.
//
// A `tests` fact is a relationship read from the text of the code. It does not say that the test runs the code,
// that it passes, or that the code is covered: nothing is run. Each fact says which relationship it is:
//   direct    the test case's own code (or a helper in the test code it calls) calls, creates or sends a request to it
//   inferred  only a name says so: OrderServiceTests and OrderService, cart.test.ts and cart.ts. No call was found.
// A test that reaches code through other code (indirect) is not stored: retrieval works it out from the calls,
// and says through what.
import { attrsJson, sha } from './facts.js';
import * as routes from './routes.js';
import type { Database as DatabaseSync } from './sqlite.js';

/** Attributes that declare a test case in .NET, by their full name. */
const TestAttribute = /^(Xunit\.(Fact|Theory)|NUnit\.Framework\.(Test|TestCase|TestCaseSource|Theory)|Microsoft\.VisualStudio\.TestTools\.UnitTesting\.(TestMethod|DataTestMethod))Attribute$/;
const Framework: [RegExp, string][] = [[/^Xunit\./, 'xunit'], [/^NUnit\./, 'nunit'], [/^Microsoft\.VisualStudio\.TestTools\./, 'mstest']];
/** What a test does to code that makes it a test of it. */
const Touches = ['calls', 'creates', 'calls_http', 'renders', 'publishes', 'enqueues'];
const TestFile = /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright)\/|\.(test|spec|e2e|e2e-spec|cy)\.[a-z]+$|Tests?\.(cs|vb)$|(^|\/)[^/]*Tests?\//i;
const HelperDepth = 3;

interface Row { id: string; kind: string; name: string; file: string | null; attrs: string | null }
interface EdgeRow { id: string; src: string; rel: string; dst: string; attrs: string | null; provenance: string; evidence_file: string | null; evidence_line: number | null; commit_sha: string }
const parse = (s: string | null): Record<string, unknown> => { try { return s ? JSON.parse(s) as Record<string, unknown> : {}; } catch { return {}; } };

export interface TestCase { id: string; framework: string | null; skipped: boolean; /** Known by the name of its attribute only: the test framework's package was not resolved. */ byName?: boolean }
/** A test attribute as the code writes it, where its package did not resolve and the reader kept only the text. */
const TestAttributeText = /^(Fact|Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)(\(|$)/;

/** The test cases of a store: a .NET method with a test attribute, a JavaScript `it`/`test` call the reader made an entity of. */
export function cases(db: DatabaseSync): Map<string, TestCase> {
  const out = new Map<string, TestCase>();
  for (const r of db.prepare(`SELECT e.src AS id, d.name AS attr, e.attrs AS attrs FROM edges e JOIN entities d ON d.id = e.dst WHERE e.rel = 'annotated_with'`).all() as { id: string; attr: string; attrs: string | null }[]) {
    if (!TestAttribute.test(r.attr)) continue;
    const text = String(parse(r.attrs).text ?? '');
    const was = out.get(r.id);
    out.set(r.id, { id: r.id, framework: Framework.find(([re]) => re.test(r.attr))?.[1] ?? null, skipped: (was?.skipped ?? false) || /\b(Skip|Ignore)\s*=/.test(text) });
  }
  // [Ignore] of NUnit and MSTest is an attribute of its own.
  for (const r of db.prepare(`SELECT e.src AS id FROM edges e JOIN entities d ON d.id = e.dst WHERE e.rel = 'annotated_with' AND d.name LIKE '%.IgnoreAttribute'`).all() as { id: string }[]) { const c = out.get(r.id); if (c) c.skipped = true; }
  // The test framework's package was not found on this machine, so the attribute resolved to nothing: the method is
  // taken for a test case by the attribute's name as written, and says so. Not where an attribute of that name did
  // resolve, to something that is not a test framework.
  const resolved = new Set((db.prepare(`SELECT e.src AS id FROM edges e JOIN entities d ON d.id = e.dst WHERE e.rel = 'annotated_with' AND d.name GLOB '*[.]*Attribute'
      AND (d.name LIKE '%.FactAttribute' OR d.name LIKE '%.TheoryAttribute' OR d.name LIKE '%.TestAttribute' OR d.name LIKE '%.TestCaseAttribute' OR d.name LIKE '%.TestCaseSourceAttribute' OR d.name LIKE '%.TestMethodAttribute' OR d.name LIKE '%.DataTestMethodAttribute')`).all() as { id: string }[]).map(r => r.id));
  for (const r of db.prepare(`SELECT id, attrs FROM entities WHERE kind = 'method' AND id LIKE 'dotnet:%' AND attrs LIKE '%"attributes"%'`).all() as { id: string; attrs: string | null }[]) {
    if (out.has(r.id) || resolved.has(r.id)) continue;
    const written = parse(r.attrs).attributes;
    if (!Array.isArray(written) || !written.some(w => typeof w === 'string' && TestAttributeText.test(w))) continue;
    out.set(r.id, { id: r.id, framework: null, skipped: written.some(w => typeof w === 'string' && (/\b(Skip|Ignore)\s*=/.test(w) || /^Ignore(\(|$)/.test(w))), byName: true });
  }
  for (const r of db.prepare(`SELECT id, attrs FROM entities WHERE attrs LIKE '%"test_case":true%'`).all() as { id: string; attrs: string | null }[]) {
    const a = parse(r.attrs);
    if (a.test_case === true) out.set(r.id, { id: r.id, framework: typeof a.framework === 'string' ? a.framework : null, skipped: a.skipped === true || a.todo === true });
  }
  return out;
}

/** Writes the `tests` facts into a store that has the readers' facts. Returns how many of each. */
export function derive(db: DatabaseSync): { direct: number; inferred: number; cases: number; mocked: number } {
  const all = cases(db);
  const entity = db.prepare('SELECT id, kind, name, file, attrs FROM entities WHERE id = ?');
  const ent = (id: string) => entity.get(id) as unknown as Row | undefined;
  const outOf = db.prepare(`SELECT id, src, rel, dst, attrs, provenance, evidence_file, evidence_line, commit_sha FROM edges WHERE src = ? AND rel IN (${Touches.map(() => '?').join(',')})`);
  const from = (id: string) => outOf.all(id, ...Touches) as unknown as EdgeRow[];
  const put = db.prepare(`INSERT OR IGNORE INTO edges(id, src, rel, dst, disc, attrs, provenance, origin, review, evidence_file, evidence_line, commit_sha, stale, content_hash, engine)
                          VALUES (?, ?, 'tests', ?, ?, ?, ?, 'derived', 0, ?, ?, ?, 0, ?, 'core')`);
  const isTestCode = (r: Row | undefined) => !!r && r.file !== null && TestFile.test(r.file);
  const write = (src: string, dst: string, attrs: Record<string, unknown>, provenance: string, file: string | null, line: number | null, commit: string) => {
    const text = attrsJson(attrs);
    return put.run(sha(src, 'tests', dst, String(attrs.relationship), String(attrs.by ?? attrs.rule ?? '')), src, dst, String(attrs.by ?? attrs.rule ?? ''), text, provenance, file, line, commit, sha(file ?? '', line?.toString() ?? '', text)).changes;
  };
  let routesServed: Map<string, string> | null = null;
  const served = () => routesServed ??= new Map((db.prepare("SELECT DISTINCT d.id AS id, d.name AS name FROM edges e JOIN entities d ON d.id = e.dst WHERE e.rel = 'serves_http'").all() as { id: string; name: string }[]).map(r => [r.id, r.name]));
  let direct = 0, inferred = 0;
  const commit = (db.prepare("SELECT value FROM meta WHERE key = 'snapshot'").get() as { value: string } | undefined)?.value ?? '';
  // What runs before a test case, by how its framework is written: the code of it is the test's too.
  const membersAll = db.prepare("SELECT d.id AS id, d.kind AS kind, d.name AS name, d.file AS file, d.attrs AS attrs FROM edges e JOIN entities d ON d.id = e.dst WHERE e.src = ? AND e.rel = 'has_member'");
  const holderFirst = db.prepare("SELECT src FROM edges WHERE dst = ? AND rel IN ('has_member', 'declares') LIMIT 1");
  const basesOf = db.prepare("SELECT dst FROM edges WHERE src = ? AND rel = 'inherits'");
  const typesUsed = db.prepare("SELECT dst FROM edges WHERE src = ? AND rel = 'uses_type'");
  const hooksIn = db.prepare("SELECT id, attrs FROM entities WHERE file = ? AND attrs LIKE '%\"test_hook\"%'");
  const mocksOf = db.prepare("SELECT dst, evidence_file AS file, evidence_line AS line, commit_sha, attrs FROM edges WHERE src = ? AND rel = 'mocks' AND origin <> 'derived'");
  const SetUpAttribute = /^(SetUp|OneTimeSetUp|TestInitialize|ClassInitialize|AssemblyInitialize)(\(|$)/;
  const last = (name: string) => name.replace(/\(.*$/, '').split('.').pop() ?? name;
  type SetUp = { id: string; setup: string; app?: { file: string | null; line: number | null; fixture: string } };
  const setUpOfClass = new Map<string, SetUp[]>();
  const classSetUp = (cls: string, fixture: boolean, depth = 0): SetUp[] => {
    const key = `${cls}\n${fixture}`;
    const had = setUpOfClass.get(key);
    if (had) return had;
    const out: SetUp[] = [];
    setUpOfClass.set(key, out);
    const c = ent(cls);
    if (!c || !isTestCode(c)) return out;
    const name = last(c.name);
    // A fixture that is a WebApplicationFactory<T> starts the application T is in, for every case given it: what the
    // application does as it starts is then the test's, through its entry point.
    const app = appOf(cls);
    if (app) out.push({ id: app.main, setup: `the fixture ${name}, a WebApplicationFactory`, app: { file: app.file, line: app.line, fixture: name } });
    for (const m of membersAll.all(cls) as unknown as Row[]) {
      const a = parse(m.attrs);
      const written = Array.isArray(a.attributes) ? a.attributes as unknown[] : [];
      const modifiers = Array.isArray(a.modifiers) ? a.modifiers as unknown[] : [];
      if (m.kind === 'constructor') out.push({ id: m.id, setup: fixture ? `the constructor of the fixture ${name}` : `the constructor of ${name}` });
      else if (m.kind === 'field' || (m.kind === 'property' && !all.has(m.id))) out.push({ id: m.id, setup: `a field of ${fixture ? 'the fixture ' : ''}${name}` });
      else if (m.kind === 'method' && !all.has(m.id) && (written.some(w => typeof w === 'string' && SetUpAttribute.test(w)) || /\.InitializeAsync(\(|$)/.test(m.id) || (fixture && modifiers.includes('override'))))
        out.push({ id: m.id, setup: `${last(m.name)} of ${fixture ? 'the fixture ' : ''}${name}, which runs before its test cases` });
      // A fixture the constructor is given (xunit's IClassFixture and collection fixtures): made before the cases run.
      if (m.kind === 'constructor' && depth < 2) for (const u of typesUsed.all(m.id) as { dst: string }[]) if (u.dst !== cls) out.push(...classSetUp(u.dst, true, depth + 1));
    }
    if (depth < 4) for (const b of basesOf.all(cls) as { dst: string }[]) out.push(...classSetUp(b.dst, fixture, depth + 1));
    return out;
  };
  const baseWith = db.prepare("SELECT d.name AS name, e.attrs AS attrs FROM edges e JOIN entities d ON d.id = e.dst WHERE e.src = ? AND e.rel = 'inherits'");
  const entryOf = db.prepare("SELECT id, name FROM entities WHERE kind = 'method' AND id LIKE ? AND name LIKE '%Main%'");
  /** The entry point of the application a class starts: a class written with the tests that derives from WebApplicationFactory<T>. */
  const appOf = (cls: string): { main: string; file: string | null; line: number | null } | null => {
    for (const b of baseWith.all(cls) as { name: string; attrs: string | null }[]) {
      if (!/(^|\.)WebApplicationFactory</.test(b.name)) continue;
      const of = parse(b.attrs).type_argument_ids;
      const project = Array.isArray(of) && typeof of[0] === 'string' ? /^dotnet:[a-z_]+:([^/]+)\//.exec(of[0])?.[1] : undefined;
      if (!project) continue;
      const main = (entryOf.all(`dotnet:method:${project}/%`) as { id: string; name: string }[]).find(r => /(^|\.)Program\.(<Main>\$|Main)$/.test(r.name));
      const row = db.prepare('SELECT file, line_start FROM entities WHERE id = ?').get(cls) as { file: string | null; line_start: number | null } | undefined;
      if (main) return { main: main.id, file: row?.file ?? null, line: row?.line_start ?? null };
    }
    return null;
  };
  const hooksOfFile = new Map<string, { id: string; hook: string; suite: string[] }[]>();
  const setUpOf = (t: TestCase): SetUp[] => {
    const me = ent(t.id);
    if (!me) return [];
    if (t.id.startsWith('dotnet:')) { const h = (holderFirst.get(t.id) as { src: string } | undefined)?.src; return h ? classSetUp(h, false) : []; }
    if (!me.file) return [];
    const hooks = hooksOfFile.get(me.file) ?? hooksOfFile.set(me.file, (hooksIn.all(me.file) as { id: string; attrs: string | null }[]).map(r => { const a = parse(r.attrs); return { id: r.id, hook: String(a.test_hook), suite: Array.isArray(a.suite) ? a.suite.map(String) : [] }; })).get(me.file)!;
    const suite = Array.isArray(parse(me.attrs).suite) ? (parse(me.attrs).suite as unknown[]).map(String) : [];
    const out = hooks.filter(h => h.suite.length <= suite.length && h.suite.every((x, i) => x === suite[i])).map(h => ({ id: h.id, setup: `${h.hook}${h.suite.length > 0 ? ` of ${h.suite[h.suite.length - 1]}` : ''}` }));
    // What the file does as it is loaded (a service made at the top, jest.mock): before every case in it.
    const module = (holderFirst.get(t.id) as { src: string } | undefined)?.src;
    if (module && ent(module)?.kind === 'module') out.push({ id: module, setup: 'the top of its file' });
    return out;
  };
  // What holds a piece of code: its class, and the file of that.
  const heldBy = (id: string): string[] => { const out: string[] = []; for (let at = id, n = 0; n < 3; n++) { const h = (holderFirst.get(at) as { src: string } | undefined)?.src; if (!h) break; out.push(h); at = h; } return out; };
  const standsFor = db.prepare("SELECT dst FROM edges WHERE src = ? AND rel = 'implements'");
  const putMock = db.prepare(`INSERT OR IGNORE INTO edges(id, src, rel, dst, disc, attrs, provenance, origin, review, evidence_file, evidence_line, commit_sha, stale, content_hash, engine)
                          VALUES (?, ?, 'mocks', ?, 'derived', ?, 'parsed', 'derived', 0, ?, ?, ?, 0, ?, 'core')`);

  // What each test case touches: itself, through helpers written with the tests, or in the set-up that runs before it.
  const touched = new Map<string, Set<string>>();
  let mocked = 0;
  for (const t of all.values()) {
    const seen = new Set<string>([t.id]), mine = new Set<string>();
    const before = setUpOf(t);
    const starts = [{ id: t.id, through: [] as string[], setup: null as string | null }, ...before.filter(x => !x.app && x.id !== t.id && !all.has(x.id)).map(x => ({ id: x.id, through: [] as string[], setup: x.setup }))];
    for (const x of starts) seen.add(x.id);
    let level = starts;
    const found: { target: Row; attrs: Record<string, unknown>; provenance: string; e: Pick<EdgeRow, 'evidence_file' | 'evidence_line' | 'commit_sha'> }[] = [];
    const started = new Set<string>();
    for (const x of before) {
      const main = x.app ? ent(x.id) : undefined;
      if (main && !started.has(main.id)) started.add(main.id);
      if (main) found.push({ target: main, provenance: 'inferred', e: { evidence_file: x.app!.file, evidence_line: x.app!.line, commit_sha: commit },
        attrs: { relationship: 'direct', certainty: 'inferred', by: 'starting the application', setup: x.setup, rule: 'test.starts-application', how: `its class is given ${x.app!.fixture}, which starts the application this is the entry point of`, ...(t.framework ? { framework: t.framework } : {}), ...(t.skipped ? { skipped: true } : {}) } });
    }
    // What the test puts a stand-in in place of, in its own code, its helpers or its set-up: that code does not run for it.
    const stood = new Map<string, { file: string | null; line: number | null; commit: string; via: unknown; setup: string | null; own: boolean }>();
    for (let depth = 0; depth <= HelperDepth && level.length > 0; depth++) {
      const next: typeof level = [];
      for (const at of level) {
        for (const m of mocksOf.all(at.id) as { dst: string; file: string | null; line: number | null; commit_sha: string; attrs: string | null }[])
          if (!stood.has(m.dst)) stood.set(m.dst, { file: m.file, line: m.line, commit: m.commit_sha, via: parse(m.attrs).via, setup: at.setup, own: at.id === t.id });
        for (const e of from(at.id)) {
          const d = ent(e.dst);
          if (!d || d.kind === 'external' || d.kind === 'package') continue;
          if (isTestCode(d)) {
            // A helper of the tests (a factory, a fixture's method): what it touches is touched for the test.
            if (e.rel === 'calls' && !all.has(d.id) && !seen.has(d.id)) { seen.add(d.id); next.push({ id: d.id, through: [...at.through, d.name], setup: at.setup }); }
            // A fake written with the tests, made by the test: it stands in for the application's interface or class it
            // implements or derives from, whose other implementations then do not run for this test.
            // The test makes the factory itself (new WebAppFactory()): the application starts for it too.
            const app = e.rel === 'creates' ? appOf(d.id) : null;
            const main = app ? ent(app.main) : undefined;
            if (main && !started.has(main.id)) {
              started.add(main.id);
              const fixture = d.name.split('.').pop()!;
              found.push({ target: main, provenance: 'inferred', e: { evidence_file: e.evidence_file, evidence_line: e.evidence_line, commit_sha: e.commit_sha },
                attrs: { relationship: 'direct', certainty: 'inferred', by: 'starting the application', ...(at.setup ? { setup: at.setup } : {}), rule: 'test.starts-application', how: `it makes ${fixture}, a WebApplicationFactory, which starts the application this is the entry point of`, ...(t.framework ? { framework: t.framework } : {}), ...(t.skipped ? { skipped: true } : {}) } });
            }
            if (e.rel === 'creates') for (const i of standsFor.all(d.id) as { dst: string }[]) {
              const real = ent(i.dst);
              if (real && real.kind !== 'external' && !isTestCode(real) && !stood.has(real.id))
                stood.set(real.id, { file: e.evidence_file, line: e.evidence_line, commit: e.commit_sha, via: `the fake ${d.name.split('.').pop()}, written with the tests`, setup: at.setup, own: false });
            }
            continue;
          }
          const a = parse(e.attrs);
          // A request written with its values (DELETE /orders/3): the one route served here whose shape it fits.
          let target = d, shaped = false;
          if (e.rel === 'calls_http' && !served().has(d.id)) {
            const fits = [...served().entries()].map(([id, name]) => ({ id, score: routes.match(d.name, name, false) })).filter(x => x.score >= 0).sort((x, y) => y.score - x.score);
            if (fits.length > 0 && (fits.length === 1 || fits[0].score > fits[1].score)) { target = ent(fits[0].id) ?? d; shaped = target !== d; }
          }
          const by = e.rel === 'calls_http' ? 'a request it sends' : e.rel === 'creates' ? 'creating it' : e.rel === 'calls' ? 'a call' : e.rel.replace(/_/g, ' ');
          // How sure the text makes it: read as written (observed), worked out by a rule (inferred), or one of several things that may run (possible).
          const certainty = a.possible === true ? 'possible' : shaped || e.provenance === 'inferred' ? 'inferred' : 'observed';
          const attrs: Record<string, unknown> = { relationship: 'direct', certainty, by, ...(at.setup ? { setup: at.setup } : {}), ...(at.through.length > 0 ? { through: at.through } : {}), ...(t.framework ? { framework: t.framework } : {}), ...(t.skipped ? { skipped: true } : {}),
            ...(t.byName ? { case_by: 'the name of its attribute: the test framework\'s package was not resolved on this machine' } : {}),
            ...(shaped ? { rule: 'route.shape', how: 'the request fits the shape of this route, and of no other served here as well' } : typeof a.rule === 'string' ? { rule: a.rule } : {}), ...(a.possible === true ? { possible: true } : {}), ...(typeof a.text === 'string' && e.rel === 'calls_http' ? { text: a.text } : {}) };
          found.push({ target, attrs, provenance: shaped ? 'inferred' : e.provenance, e });
        }
      }
      level = next;
    }
    const replaced = (id: string) => stood.has(id) || heldBy(id).some(h => stood.has(h));
    for (const f of found) {
      // A call of something the test replaced reaches the stand-in, not the code: no relationship is said.
      if (replaced(f.target.id)) continue;
      direct += Number(write(t.id, f.target.id, f.attrs, f.provenance, f.e.evidence_file, f.e.evidence_line, f.e.commit_sha));
      mine.add(f.target.id);
    }
    // Said of the case itself, wherever the stand-in was made, so that a reply can leave out what the test does not run.
    for (const [dst, m] of stood) {
      if (m.own) continue;
      const text = attrsJson({ ...(typeof m.via === 'string' ? { via: m.via } : {}), ...(m.setup ? { setup: m.setup } : {}) });
      mocked += Number(putMock.run(sha(t.id, 'mocks', dst, 'derived'), t.id, dst, text, m.file, m.line, m.commit || commit, sha(m.file ?? '', m.line?.toString() ?? '', text)).changes);
    }
    touched.set(t.id, mine);
  }

  // Only a name says so. The class or file that holds the cases, and the one thing of the name it is called after.
  const holders = new Map<string, string[]>();
  const holderOf = db.prepare("SELECT src FROM edges WHERE dst = ? AND rel IN ('has_member', 'declares') LIMIT 1");
  for (const t of all.values()) { const h = (holderOf.get(t.id) as { src: string } | undefined)?.src; if (h) holders.set(h, [...(holders.get(h) ?? []), t.id]); }
  const byName = db.prepare("SELECT id, kind, name, file, attrs FROM entities WHERE (name = ? OR name LIKE ?) AND kind IN ('class', 'record', 'struct', 'interface', 'module') LIMIT 50");
  const membersOf = db.prepare("SELECT dst FROM edges WHERE src = ? AND rel IN ('has_member', 'declares')");
  for (const [h, tests] of holders) {
    const holder = ent(h);
    if (!holder) continue;
    let targets: Row[] = [], rule = '';
    if (holder.kind === 'module' && holder.file) {
      // cart.test.ts, cart.spec.js, __tests__/cart.ts: the file of that name beside it or one folder up.
      const m = /^(.*\/)?(?:__tests__\/)?([^/]+?)(?:\.(?:test|spec|e2e|e2e-spec|cy))?\.([cm]?[jt]sx?)$/.exec(holder.file);
      if (!m) continue;
      const dir = (m[1] ?? '').replace(/(^|\/)(__tests__|tests?)\/$/, '$1');
      const files = (db.prepare("SELECT id, kind, name, file, attrs FROM entities WHERE kind = 'module' AND file LIKE ?").all(`%/${m[2]}.%`) as unknown as Row[])
        .concat(db.prepare("SELECT id, kind, name, file, attrs FROM entities WHERE kind = 'module' AND file LIKE ?").all(`${m[2]}.%`) as unknown as Row[]);
      targets = files.filter(f => f.file !== holder.file && !isTestCode(f) && new RegExp(`^${esc(m[1] ?? '')}${esc(m[2])}\\.[cm]?[jt]sx?$|^${esc(dir)}${esc(m[2])}\\.[cm]?[jt]sx?$`).test(f.file ?? ''));
      rule = 'test.file-name';
    } else {
      // OrderServiceTests, OrderServiceTest, OrderServiceSpec, OrderServiceShould: the one type named OrderService.
      const short = holder.name.slice(holder.name.lastIndexOf('.') + 1);
      const m = /^(.+?)(Tests?|Specs?|Should|Fixture)$/.exec(short);
      if (!m) continue;
      targets = (byName.all(m[1], `%.${m[1]}`) as unknown as Row[]).filter(r => r.kind !== 'module' && !isTestCode(r));
      rule = 'test.type-name';
    }
    if (targets.length !== 1) continue;
    const target = targets[0];
    // Said only when no case of the holder touches the thing or a member of it: then the calls say it, and better.
    const inside = new Set<string>([target.id, ...(membersOf.all(target.id) as { dst: string }[]).map(r => r.dst)]);
    const quiet = tests.filter(t => ![...(touched.get(t) ?? [])].some(d => inside.has(d)));
    if (quiet.length < tests.length) continue;
    const row = db.prepare('SELECT file, line_start, commit_sha FROM entities WHERE id = ?').get(h) as { file: string | null; line_start: number | null; commit_sha: string } | undefined;
    inferred += Number(write(h, target.id, { relationship: 'inferred', certainty: 'inferred', rule, how: `${holder.kind === 'module' ? 'the file' : 'the type'} is named after it; no call of it was found in its test cases`,
      cases: quiet.length }, 'inferred', row?.file ?? null, row?.line_start ?? null, row?.commit_sha ?? commit));
  }
  return { direct, inferred, cases: all.size, mocked };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
