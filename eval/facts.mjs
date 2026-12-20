#!/usr/bin/env node
// Checks of the store itself, apart from any answer made from it. See eval/README.md.
//   node eval/facts.mjs citations <repo>...                  every cited file and line, mechanically
//   node eval/facts.mjs rules <repo>...                      every inferred fact names its rule
//   node eval/facts.mjs sample <repo> --n 40 --seed 7        facts for an independent judge to check against the source
//   node eval/facts.mjs pick <repo> --files 6 --seed 7       files for an independent inventory, chosen without the store
//   node eval/facts.mjs score-sample <verdicts.json>...      verdicts per relation and kind of fact
//   node eval/facts.mjs score-inventory <repo> <inventory.json>   what the store has of an inventory
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name, d) => { const i = rest.indexOf('--' + name); return i >= 0 ? rest.splice(i, 2)[1] : d; };
const Checked = ['serves_http', 'runs_job', 'handles_event', 'consumes', 'writes_table', 'reads_table', 'calls_http', 'publishes', 'enqueues',
  'reads_config', 'guards', 'refuses', 'validates', 'resolves_to', 'calls', 'creates', 'inherits', 'implements', 'relates_to'];
const Meaning = {
  serves_http: 'the subject is the code that answers this route (method and path)', runs_job: 'the subject is the code that runs this job',
  handles_event: 'the subject runs when this event is raised', consumes: 'the subject handles this message',
  writes_table: 'running the subject inserts, updates or deletes rows of this table (detail.op says which, when given)', reads_table: 'running the subject reads rows of this table',
  calls_http: 'the subject sends this HTTP request', publishes: 'the subject raises this event or sends this message', enqueues: 'the subject puts this job on a queue',
  reads_config: 'the subject reads this setting', guards: 'the cited line is a check the subject makes (detail.text is the check)',
  refuses: 'the subject can stop with this error or status at the cited line (detail.when is the condition, when given)', validates: 'the subject validates input with this',
  resolves_to: 'a call of the subject (an interface member) runs the object (the registered implementation)', calls: 'the subject calls the object at the cited line',
  creates: 'the subject creates an instance of the object at the cited line', inherits: 'the subject derives from the object', implements: 'the subject implements the object',
  relates_to: 'the subject table has a foreign key or declared relation to the object table',
};

// What each rule concludes and what it cites, for a judge of an inferred fact (docs/schema-v1.md).
const RuleMeaning = {
  'nest.guard': 'A guard attached to the route or its controller (@UseGuards): Nest runs its canActivate before the handler. Cited: the line that attaches it.',
  'nest.global-guard': 'A guard registered for every route (APP_GUARD, useGlobalGuards). Cited: the registration.',
  'nest.global-interceptor': 'An interceptor registered for every route (APP_INTERCEPTOR, useGlobalInterceptors): Nest runs its intercept around the handler. Cited: the registration.',
  'express.route-middleware': 'Middleware given to the route before its handler. Cited: where it is given.',
  'express.app-middleware': 'Middleware an app or router applies to paths that cover the route. Cited: the use() call.',
  'call.implementation-of-interface': 'A call on an interface or abstract class: each class that implements it may be the one that runs. Cited: the call.',
  'route.partial-path': 'A route whose prefix the reader could not work out in full: the path is the part it read. Cited: the route.',
  'orm.operation-by-method-name': 'The operation is taken from the name of a repository method (deleteBySubscriber deletes). Cited: the call.',
  'call.only-candidate': 'The compiler could not bind the call (a type it needs was not loaded) and it names exactly one method of the repository. Cited: the call.',
  'di.registration': 'A call of the interface member runs this implementation, because the class is registered for the interface. Cited: the implementation; the registration is in attrs.via.',
  'di.only-implementation': 'No registration was found; the class is the only one outside the tests that implements the interface.',
  'ef.saved-with-parent': 'A row added or updated through Entity Framework saves the rows in its collections with it. With attrs.possible, the reader did not see the collection filled. Cited: the line that adds or updates the parent.',
  'ef.changed-then-saved': 'A property of a tracked row is set and SaveChanges is called in the same method. Cited: the assignment.',
  'ef.repository-call': 'A call on a repository of one entity (IRepository<Basket>.AddAsync) reads or writes the table of that entity; the operation is taken from the method name.',
  'ef.generic-repository': 'A call inside an open generic repository, for each entity a subclass closes it with.',
  'ef.table-named-after-class': 'No table mapping was found: the table is named after the class.',
  'identity.default-table': 'The default table of ASP.NET Identity for the user or role class.',
  'identity.manager-call': 'A UserManager, SignInManager or RoleManager call reads or writes the identity table; the operation is taken from the method name.',
  'event.subscription': 'Raising the event runs the method subscribed to it. Cited: where the event is raised; the subscription is in attrs.via.',
  'mediator.handler': 'A request sent through a mediator runs the handler written for its type. Cited: the send.',
  'mediator.pipeline-behaviour': 'A pipeline behaviour runs around every request sent. Cited: the send.',
  'mediator.request-created-not-followed': 'The request is created here and the reader did not follow where it is sent: its handler is taken to run.',
  'bus.wrapper': 'The message is sent through a method of the repository that wraps a bus. Cited: the call of the wrapper.',
  'bus.own-wrapper': 'The bus is one the repository wrote itself.',
  'message.created-not-followed': 'The message is created here and the reader did not follow where it is sent.',
  'config.options-class': 'A property of an options class read here, and the section the class is bound to. Cited: the read; the binding is in attrs.via.',
  'config.settings-class': 'A property of a settings class read here; the key is the class and property name.',
  'http.address-from-config': 'The address of the request comes from a setting whose value was read from a settings file.',
  'host.project-by-name': 'An app host names a project the build did not resolve: taken to be the project of that name.',
  'generic.dispatch-by-type-argument': 'The cited call binds a generic method to a type; that method (or the one registered behind it) calls a member of a generic interface of the repository, and the object is the implementation that closes the interface with the same type. Cited: the call.',
  'validation.nested-type': 'DataAnnotations rules of the class of a property: they apply where the framework validates nested objects. Cited: the property.',
};

function open(repo) {
  const root = resolve(repo);
  const db = new DatabaseSync(join(root, '.ctx', 'store.db'), { readOnly: true });
  const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map(r => [r.key, r.value]));
  return { root, db, meta };
}
const basis = p => (p === 'parsed' ? 'resolved' : 'inferred');
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const table = rows => { const w = rows[0].map((_, i) => Math.max(...rows.map(r => String(r[i]).length))); return rows.map(r => r.map((c, i) => String(c).padEnd(w[i])).join('  ')).join('\n'); };

// Every inferred fact names its rule (docs/schema-v1.md).
if (cmd === 'rules') {
  for (const repo of rest) {
    const { root, db } = open(repo);
    const rows = db.prepare("SELECT rel, json_extract(attrs, '$.rule') rule, count(*) n FROM edges WHERE provenance = 'inferred' GROUP BY 1, 2 ORDER BY 1, 2").all();
    const none = rows.filter(r => r.rule === null).reduce((a, r) => a + r.n, 0), all = rows.reduce((a, r) => a + r.n, 0);
    console.log(`${root}: ${all} inferred facts, ${none} without a rule id`);
    if (rows.length > 0) console.log(table([['relation', 'rule', 'facts'], ...rows.map(r => [r.rel, r.rule ?? '(none)', r.n])]));
    if (none > 0) process.exitCode = 1;
  }
}

if (cmd === 'citations') {
  for (const repo of rest) {
    const { root, db, meta } = open(repo);
    const files = new Map(db.prepare('SELECT path, hash FROM files').all().map(r => [r.path, r.hash]));
    const lines = new Map();
    const len = f => { if (!lines.has(f)) { try { lines.set(f, readFileSync(join(root, f), 'utf8').split('\n')); } catch { lines.set(f, null); } } return lines.get(f); };
    const same = new Map();
    const unchanged = f => { if (!same.has(f)) { try { same.set(f, createHash('sha1').update(readFileSync(join(root, f))).digest('hex') === files.get(f)); } catch { same.set(f, false); } } return same.get(f); };
    const by = new Map();
    const count = (k, f) => { const c = by.get(k) ?? by.set(k, { n: 0, none: 0, missing: 0, changed: 0, past: 0, blank: 0, named: 0 }).get(k); c.n++; c[f]++; };
    const rows = db.prepare("SELECT e.rel, e.provenance, e.evidence_file f, e.evidence_line l, d.name dst, d.kind dk FROM edges e LEFT JOIN entities d ON d.id = e.dst").all();
    for (const r of rows) {
      const k = `${r.rel}\t${basis(r.provenance)}`;
      if (!r.f || !r.l) { count(k, 'none'); continue; }
      const text = len(r.f);
      if (text === null) { count(k, 'missing'); continue; }
      if (files.has(r.f) && !unchanged(r.f)) { count(k, 'changed'); continue; }
      if (r.l > text.length) { count(k, 'past'); continue; }
      if (text[r.l - 1].trim().length === 0) { count(k, 'blank'); continue; }
      // A signal, not a verdict: does the cited line, or the two after it, name the last part of the target?
      const last = String(r.dst ?? '').replace(/\(.*$/, '').split(/[.#/ :]/).filter(Boolean).pop() ?? '';
      const near = text.slice(r.l - 1, r.l + 2).join('\n').toLowerCase();
      count(k, last.length > 1 && near.includes(last.toLowerCase().replace(/[{}]/g, '')) ? 'named' : 'n0');
    }
    const out = [['relation', 'kind', 'facts', 'no citation', 'file gone', 'file changed', 'line past end', 'blank line', 'valid', 'target named nearby']];
    let all = 0, bad = 0;
    for (const [k, c] of [...by].sort()) {
      const [rel, b] = k.split('\t');
      const invalid = c.missing + c.past + c.blank;
      const cited = c.n - c.none - c.changed;
      all += cited; bad += invalid;
      out.push([rel, b, c.n, c.none, c.missing, c.changed, c.past, c.blank, cited ? `${(100 * (cited - invalid) / cited).toFixed(1)}%` : '-', cited ? `${(100 * c.named / cited).toFixed(0)}%` : '-']);
    }
    console.log(`\n${repo}  (${meta.engine} ${meta.pipeline_version}, read at ${(meta.snapshot || 'no commit').slice(0, 10)})\n${table(out)}\nvalid citations: ${all - bad} of ${all} (${(100 * (all - bad) / Math.max(all, 1)).toFixed(2)}%)`);
    db.close();
  }
} else if (cmd === 'sample') {
  const n = Number(opt('n', 40)), seed = Number(opt('seed', 7));
  const { root, db, meta } = open(rest[0]);
  const rand = rng(seed);
  const groups = new Map();
  const q = db.prepare(`SELECT e.id, e.rel, e.provenance, e.evidence_file f, e.evidence_line l, e.attrs, s.name sname, s.kind skind, s.file sfile, s.line_start sline, s.attrs sattrs, d.attrs dattrs, e.src sid, e.dst did, d.name dname, d.kind dkind
    FROM edges e JOIN entities s ON s.id = e.src JOIN entities d ON d.id = e.dst WHERE e.rel IN (${Checked.map(() => '?').join(',')}) AND e.evidence_file IS NOT NULL AND d.kind <> 'external' ORDER BY e.id`);
  for (const r of q.all(...Checked)) {
    if (/(^|\/)(tests?|__tests__|specs?|e2e)\/|\.(test|spec)\.|Tests?\.cs$|Tests?\//i.test(r.f)) continue;
    const k = `${r.rel}\t${basis(r.provenance)}`;
    (groups.get(k) ?? groups.set(k, []).get(k)).push(r);
  }
  // The same number from every relation and kind that has facts, so rare relations are not drowned by calls.
  const keys = [...groups.keys()].sort();
  const picked = [];
  for (let round = 0; picked.length < n && keys.some(k => groups.get(k).length > 0); round++)
    for (const k of keys) { const g = groups.get(k); if (g.length === 0 || picked.length >= n) continue; picked.push(g.splice(Math.floor(rand() * g.length), 1)[0]); }
  const facts = picked.map((r, i) => {
    const a = JSON.parse(r.attrs || '{}');
    const detail = Object.fromEntries(['op', 'when', 'text', 'via', 'how', 'rule', 'possible', 'error', 'cond', 'rules'].filter(k => a[k] !== undefined).map(k => [k, a[k]]));
    if (r.sid !== r.did && r.sname === r.dname) for (const [n, at] of [['sname', r.sattrs], ['dname', r.dattrs]]) { const p = JSON.parse(at || '{}').parameters; if (Array.isArray(p)) r[n] += `(${p.join(', ')})`; }
    return { n: i + 1, id: 'f:' + r.id, subject: `${r.skind} ${r.sname}`, subject_at: r.sfile ? `${r.sfile}:${r.sline}` : null, relation: r.rel, means: Meaning[r.rel], ...(a.rule ? { rule_means: RuleMeaning[a.rule] ?? null } : {}), object: `${r.dkind} ${r.dname}`, detail, cited: `${r.f}:${r.l}`, established: basis(r.provenance) };
  });
  console.log(JSON.stringify({ repo: root, read_at: meta.snapshot, engine: meta.engine, seed, facts }, null, 1));
  db.close();
} else if (cmd === 'pick') {
  const n = Number(opt('files', 6)), seed = Number(opt('seed', 7));
  const root = resolve(rest[0]);
  // Chosen from the code alone: no store is opened here, so the tool cannot steer what it is checked on.
  // Half the files show signs of routes, half of database writes: plain text patterns any reader would look for.
  const Routes = /@(Get|Post|Put|Patch|Delete)\(|\b(app|router|server|fastify)\.(get|post|put|patch|delete)\(\s*['"`]|\[Http(Get|Post|Put|Patch|Delete)|\bMap(Get|Post|Put|Patch|Delete)\(/;
  const Writes = /\.(deleteFrom|insertInto|updateTable)\(|\.(insert|update|destroy|delete)\(\s*[{(\w]|SaveChanges(Async)?\(|Execute(Delete|Update)(Async)?\(|\b(INSERT INTO|UPDATE \w+ SET|DELETE FROM)\b/;
  const all = execFileSync('git', ['-C', root, 'ls-files', '-z'], { maxBuffer: 1 << 28 }).toString().split('\0')
    .filter(f => /\.(cs|ts|tsx|js|mjs)$/.test(f) && !/\.d\.ts$|\.min\.|(^|\/)(tests?|__tests__|specs?|e2e|migrations?|node_modules|dist|wwwroot|generated)\/|\.(test|spec|stories)\.|Tests?\.cs$|Tests?\//i.test(f)).sort();
  const text = f => { try { const s = statSync(join(root, f)); return s.size < 400 || s.size > 30000 ? '' : readFileSync(join(root, f), 'utf8'); } catch { return ''; } };
  const rand = rng(seed);
  const files = [];
  let hit = [];
  for (const [sign, want] of [[Routes, Math.ceil(n / 2)], [Writes, Math.floor(n / 2)]]) {
    const pool = all.filter(f => !files.includes(f) && sign.test(text(f)));
    hit = hit.concat(pool);
    for (let k = 0; k < want && pool.length > 0; k++) files.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  }
  console.log(JSON.stringify({ repo: root, seed, candidates: new Set(hit).size, files: files.sort() }, null, 1));
} else if (cmd === 'score-sample') {
  const by = new Map();
  for (const f of rest) for (const v of JSON.parse(readFileSync(f, 'utf8')).verdicts) {
    const k = `${v.relation}\t${v.established}`;
    const c = by.get(k) ?? by.set(k, { supported: 0, true_elsewhere: 0, false: 0, unclear: 0 }).get(k);
    c[v.verdict] = (c[v.verdict] ?? 0) + 1;
  }
  const out = [['relation', 'kind', 'checked', 'supported by the cited line', 'true, cited line does not show it', 'false', 'unclear']];
  const tot = { resolved: [0, 0, 0, 0], inferred: [0, 0, 0, 0] };
  for (const [k, c] of [...by].sort()) {
    const [rel, b] = k.split('\t');
    out.push([rel, b, c.supported + c.true_elsewhere + c.false + c.unclear, c.supported, c.true_elsewhere, c.false, c.unclear]);
    [c.supported, c.true_elsewhere, c.false, c.unclear].forEach((x, i) => { tot[b][i] += x; });
  }
  for (const b of ['resolved', 'inferred']) out.push(['ALL', b, tot[b].reduce((x, y) => x + y, 0), ...tot[b]]);
  console.log(table(out));
} else if (cmd === 'score-inventory') {
  const { db } = open(rest[0]);
  const inv = JSON.parse(readFileSync(rest[1], 'utf8'));
  const Rel = { route: ['serves_http'], table_write: ['writes_table'], table_read: ['reads_table'], http_call: ['calls_http'], message: ['publishes', 'enqueues'] };
  const norm = (kind, s) => kind === 'route' || kind === 'http_call'
    ? String(s).toLowerCase().replace(/https?:\/\/[^/]+/, '').replace(/\{[^}]*\}|:[a-z_]\w*|\$\{[^}]*\}/gi, '{}').replace(/\?.*$/, '').replace(/\/+$/, '').replace(/\s+/g, ' ').trim()
    : String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(ies)$/, 'y').replace(/s$/, '');
  const out = [['kind', 'in the inventory', 'in the store', 'recall', 'store facts in these files', 'not in the inventory']];
  const misses = [], extras = [];
  for (const [kind, rels] of Object.entries(Rel)) {
    const want = inv.items.filter(i => i.kind === kind);
    const files = [...new Set(inv.files)];
    const have = files.flatMap(f => db.prepare(`SELECT e.rel, e.evidence_file f, e.evidence_line l, d.name FROM edges e JOIN entities d ON d.id = e.dst WHERE e.evidence_file = ? AND e.rel IN (${rels.map(() => '?').join(',')})`).all(f, ...rels));
    const used = new Set();
    let found = 0;
    for (const w of want) {
      // One store fact per place: same file, same name, within two lines (a statement may be cited at its first line).
      const same = (h, i) => !used.has(i) && h.f === w.file && Math.abs(h.l - w.line) <= 2 &&
        (norm(kind, h.name) === norm(kind, w.name) || (kind === 'route' && norm(kind, h.name).replace(/^any /, w.name.toLowerCase().split(' ')[0] + ' ') === norm(kind, w.name)));
      const m = have.findIndex(same);
      if (m >= 0) { found++; used.add(m); }
      else misses.push(`${kind}  ${w.name}  ${w.file}:${w.line}`);
    }
    const extra = have.filter((_, i) => !used.has(i));
    for (const h of extra) extras.push(`${kind}  ${h.name}  ${h.f}:${h.l}`);
    out.push([kind, want.length, found, want.length ? `${(100 * found / want.length).toFixed(0)}%` : '-', have.length, extra.length]);
  }
  console.log(table(out));
  if (misses.length) console.log(`\nIn the inventory, not in the store (missed, or the inventory is wrong):\n  ${misses.join('\n  ')}`);
  if (extras.length) console.log(`\nIn the store, not in the inventory (wrong, or the inventory missed it):\n  ${[...new Set(extras)].join('\n  ')}`);
  db.close();
} else if (cmd !== 'rules') {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 9).join('\n'));
  process.exit(cmd ? 1 : 0);
}
