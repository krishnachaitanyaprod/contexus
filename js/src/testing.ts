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
export function derive(db: DatabaseSync): { direct: number; inferred: number; cases: number } {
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
  // What each test case touches, itself or through helpers written with the tests.
  const touched = new Map<string, Set<string>>();
  for (const t of all.values()) {
    const seen = new Set<string>([t.id]), mine = new Set<string>();
    let level: { id: string; through: string[] }[] = [{ id: t.id, through: [] }];
    for (let depth = 0; depth <= HelperDepth && level.length > 0; depth++) {
      const next: typeof level = [];
      for (const at of level) for (const e of from(at.id)) {
        const d = ent(e.dst);
        if (!d || d.kind === 'external' || d.kind === 'package') continue;
        if (isTestCode(d)) {
          // A helper of the tests (a factory, a fixture's method): what it touches is touched for the test.
          if (e.rel === 'calls' && !all.has(d.id) && !seen.has(d.id)) { seen.add(d.id); next.push({ id: d.id, through: [...at.through, d.name] }); }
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
        const attrs: Record<string, unknown> = { relationship: 'direct', by, ...(at.through.length > 0 ? { through: at.through } : {}), ...(t.framework ? { framework: t.framework } : {}), ...(t.skipped ? { skipped: true } : {}),
          ...(t.byName ? { case_by: 'the name of its attribute: the test framework\'s package was not resolved on this machine' } : {}),
          ...(shaped ? { rule: 'route.shape', how: 'the request fits the shape of this route, and of no other served here as well' } : typeof a.rule === 'string' ? { rule: a.rule } : {}), ...(a.possible === true ? { possible: true } : {}), ...(typeof a.text === 'string' && e.rel === 'calls_http' ? { text: a.text } : {}) };
        direct += Number(write(t.id, target.id, attrs, shaped ? 'inferred' : e.provenance, e.evidence_file, e.evidence_line, e.commit_sha));
        mine.add(target.id);
      }
      level = next;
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
    inferred += Number(write(h, target.id, { relationship: 'inferred', rule, how: `${holder.kind === 'module' ? 'the file' : 'the type'} is named after it; no call of it was found in its test cases`,
      cases: quiet.length }, 'inferred', row?.file ?? null, row?.line_start ?? null, row?.commit_sha ?? commit));
  }
  return { direct, inferred, cases: all.size };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
