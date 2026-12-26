// Ties between documents and code, made when a question is asked (knowledge/correlate.ts), and what a reply says when
// what a document says is not confirmed: a stale or partial sync, a time inside the minute Jira times a change to.
// Long pages without headings are cut into parts that are each found and cited on their own. Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
let dir, homeDir, k, text, kh, home;
const Site = 'https://acme.atlassian.net', Tenant = 'acme.atlassian.net';
const env = () => ({ ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: 'http://127.0.0.1:9/v2/mcp' });
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: env() });
const ask = (tool, ...args) => { const r = run('retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const said = (tool, ...args) => { const r = run('retrieve', tool, ...args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
let when = Date.parse('2026-03-01T10:00:00Z');
const git = (...a) => { when += 86400_000; const d = new Date(when).toISOString(); const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
const write = (p, s) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };

/** An issue as the Jira reader gives it: one entity, its sections from the text. */
function issue(n, key, summary, md, version, time, how = 'observed') {
  const id = `jira:${n}`;
  return k.putVersion(kh, { id, source: 'jira', scope: 'jira:project:KAN', key, title: summary, url: `${Site}/browse/${key}` }, { number: version, source_time: time, how },
    text.sections(md, 'description', 'Description', 'description-').flatMap(text.split), [{ id, kind: 'jira:issue', name: summary, attrs: { key, project: 'KAN' } }], []);
}
function page(n, title, md, version, time) {
  const id = `confluence:${n}`;
  return k.putVersion(kh, { id, source: 'confluence', scope: 'confluence:space:ENG', key: null, title, url: `${Site}/wiki/pages/viewpage.action?pageId=${n}` }, { number: version, source_time: time, how: 'observed' },
    text.sections(md, 'page', title, ''), [{ id, kind: 'confluence:page', name: title }], []);
}
const synced = (scope, at, outcome = 'complete') => kh.prepare('INSERT OR REPLACE INTO syncs(source, scope, started_at, finished_at, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)').run(scope.split(':')[0], scope, at, at, outcome, '');
const ties = (r) => r.items.filter(i => i.source && i.rule);

let first, second;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-correlate-'));
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-correlate-home-'));
  git('init', '-q');
  write('package.json', JSON.stringify({ name: 'shop', dependencies: { express: '^4.19.0' } }));
  write('src/cart.ts', 'export function cartTotal(items: number[]): number {\n  return items.reduce((a, b) => a + b, 0);\n}\nexport function total(x: number): number { return x; }\n');
  write('src/orders/service.ts', 'export class OrderService {\n  place(id: string): string { return id; }\n}\nexport function total(x: number): number { return x * 2; }\n');
  write('src/server.ts', "import express from 'express';\nconst app = express();\napp.get('/api/orders/:id', getOrder);\nfunction getOrder(req: any, res: any) { res.send(req.params.id); }\n");
  first = commit('KAN-1: free shipping over the threshold');
  write('src/cart.ts', readFileSync(join(dir, 'src/cart.ts'), 'utf8') + '// rounding\n');
  second = commit('Round totals (KAN-1, see also KAN-10)\n\nXKAN-2 is not a key of this project.');
  write('src/orders/service.ts', readFileSync(join(dir, 'src/orders/service.ts'), 'utf8') + '// KAN-2 work\n');
  commit('Orders: KAN-2');
  assert.equal(run('index', '.').status, 0);
  process.env.CONTEXUS_HOME = homeDir;
  k = await import('../dist/knowledge/db.js');
  text = await import('../dist/knowledge/text.js');
  home = await import('../dist/knowledge/home.js');
  mkdirSync(home.tenantDir(Tenant), { recursive: true });
  writeFileSync(join(home.tenantDir(Tenant), 'identity'), 'acct-1\n');
  kh = k.open(home.storePath(Tenant, 'acct-1'), Tenant, 'acct-1');
  issue(10001, 'KAN-1', 'Free shipping threshold', [
    'Orders over the free shipping threshold ship free. `cartTotal` decides it, in src/cart.ts.',
    'Placing goes through OrderService.place(), served at GET /api/orders/{id}.',
    'The old code in src/legacy/shipping.ts is gone. Cart and Order are plain words. `total` is rounded.',
    'Also see KAN-2.'].join('\n\n'), 1, '2026-03-01T09:00:00Z');
  issue(10002, 'KAN-2', 'Order placement', 'OrderService.place must check stock. Served at POST /api/orders.', 1, '2026-03-01T09:00:00Z');
  issue(10030, 'KAN-30', 'Carrier table', `The carriers are listed at ${Site}/wiki/spaces/ENG/pages/555/Shipping+rules and nowhere else. Not ${Site}/wiki/spaces/ENG/pages/556/Other or https://other.atlassian.net/wiki/spaces/ENG/pages/555/X.`, 1, '2026-03-01T09:00:00Z');
  // A long page with no heading at all, a marker near its end.
  const long = Array.from({ length: 140 }, (_, i) => `Paragraph ${i} of the shipping rules, which go on at length about thresholds and regions and carriers.`).join('\n\n');
  page(555, 'Shipping rules', `${long.repeat(6)}\n\nThe last rule: QUOKKAFINAL applies to cartTotal at the end.`, 3, '2026-02-01T09:00:00Z');
  const fresh = new Date().toISOString();
  synced('jira:project:KAN', fresh); synced('confluence:space:ENG', fresh);
  writeFileSync(join(dir, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['KAN'] }, confluence: { spaces: ['ENG'] } } }));
});
after(() => { kh?.close(); rmSync(dir, { recursive: true, force: true }); rmSync(homeDir, { recursive: true, force: true }); });

test('references are found by their shape only: keys, paths, routes and names written as code, never plain words', () => {
  const r = text.refs('See KAN-12 and XKAN-3; fix cartTotal in web/src/cart.ts via GET /api/orders/:id?x=1 then OrderService.Place(). Cart and Order are words; `total` is code. JavaScript is not. MAX_ITEMS. ```\nconst y = applyIt(x)\n```');
  const by = (kind) => r.filter(x => x.kind === kind).map(x => x.ref);
  assert.deepEqual(by('key'), ['KAN-12', 'XKAN-3'], 'XKAN-3 has the shape of a key of another project; it ties only to a document of that key');
  assert.deepEqual(by('route'), ['GET /api/orders/{}']);
  assert.deepEqual(by('path'), ['web/src/cart.ts']);
  assert.deepEqual(by('name').sort(), ['MAX_ITEMS', 'OrderService.Place', 'applyIt', 'cartTotal', 'total'].sort());
  assert.ok(!by('name').includes('Cart') && !by('name').includes('JavaScript'));
});

// Seen on a real site: the issues Jira itself puts in a new project hold prompts in plain English inside a code block.
test('a sentence inside a code block is read as a sentence: its plain words are not names, what is shaped as a name in it still is', () => {
  const r = text.refs('Paste this prompt:\n```\nSummarize the work on my Jira board, then start the server and call cartTotal for me.\n```\nand run\n```\nnpm run build\nconst y = applyIt(total);\n```');
  const names = r.filter(x => x.kind === 'name').map(x => x.ref);
  for (const word of ['the', 'start', 'server', 'work', 'board', 'then', 'Summarize']) assert.ok(!names.includes(word), `${word} is a plain word`);
  assert.ok(names.includes('cartTotal'), 'a name shaped as one is still taken from the sentence');
  for (const name of ['npm', 'build', 'applyIt', 'total']) assert.ok(names.includes(name), `${name} is written as code`);
});

test('a document is tied to the code it names exactly; a name that fits two things gives two possible ties; a plain word gives none', () => {
  const r = ask('resolve', 'entity=KAN-1');
  const n = ask('neighbours', `entity=${r.items.find(i => i.source).id.replace(/^e:/, '')}`, 'direction=out');
  const all = ask('context', 'symbols=cartTotal').items.filter(i => i.section === 'stated in documents');
  assert.ok(all.some(i => i.rule === 'doc.exact-symbol' && i.dst === 'cartTotal' && i.source.key === 'KAN-1' && !i.possible), JSON.stringify(all.map(i => [i.rule, i.dst, i.possible])));
  const place = ask('context', 'symbols=OrderService.place').items.filter(i => i.section === 'stated in documents');
  assert.deepEqual([...new Set(place.filter(i => i.rule === 'doc.exact-symbol').map(i => i.source.key))].sort(), ['KAN-1', 'KAN-2'], 'both issues name OrderService.place');
  const sec = ask('resolve', 'entity=KAN-1: Description').items.find(i => i.source);
  const out = ask('neighbours', `entity=${sec.dst_ref ?? sec.id}`, 'direction=out').items;
  assert.deepEqual(out.filter(i => i.rule === 'doc.exact-route').map(i => i.dst), ['GET /api/orders/{}'], 'GET /api/orders/{id} is the route the code serves');
  assert.ok(!out.some(i => i.rule === 'doc.exact-route' && /POST/.test(i.dst)));
  assert.ok(!out.some(i => i.source && ['Cart', 'Order'].includes(i.dst)), 'plain words tie to nothing');
  const handle = ask('context', 'files=src/cart.ts').items.find(i => i.section === 'seeds' && i.dst === 'total').dst_ref;
  const total = ask('impact', `entity=${handle}`).items.filter(i => i.section === 'stated in documents' && i.dst === 'total');
  assert.ok(total.length >= 1 && total.every(i => i.possible === true), 'total fits two functions: possible, not a tie');
  assert.match(said('impact', `entity=${handle}`), /possible, inferred by doc\.exact-symbol: the text names total, which 2 things in the code have: one of them, or none/);
  void n;
});

test('a path or route the document names that the code does not have is listed as unresolved for its section', () => {
  const sec = ask('resolve', 'entity=KAN-1: Description').items.find(i => i.source);
  assert.ok(sec, 'the section is found by its name');
  const r = ask('neighbours', `entity=${sec.dst_ref ?? sec.id}`);
  const gaps = r.items.filter(i => i.section === 'unresolved');
  assert.ok(gaps.some(g => /names src\/legacy\/shipping\.ts, which the code read here does not have/.test(g.dst)), JSON.stringify(r.items.map(i => [i.section, i.dst])));
  assert.ok(!gaps.some(g => /cart\.ts/.test(g.dst)));
});

test('commits naming an issue key tie the issue to the files they changed; a longer key or a key inside a word does not', () => {
  const r = ask('impact', 'entity=cartTotal');
  const by = r.items.filter(i => i.rule === 'git.issue-key');
  assert.deepEqual([...new Set(by.map(i => i.source.key))], ['KAN-1'], JSON.stringify(by.map(i => [i.source.key, i.dst, i.how])));
  assert.match(by[0].how, /names KAN-1 and changed src\/cart\.ts/);
  const keys = (...q) => [...new Set(ask('impact', ...q).items.filter(i => i.rule === 'git.issue-key').map(i => i.source.key))].sort();
  assert.deepEqual(keys('entity=src/orders/service.ts'), ['KAN-1', 'KAN-2'], 'KAN-1 at the first commit, KAN-2 at the third; XKAN-2 and KAN-10 name neither');
  // The third commit put a line after the class: it changed the file, and nothing of OrderService.
  assert.deepEqual(keys('entity=OrderService'), ['KAN-1']);
  // As of the first commit, only its own changes tie.
  const then = ask('impact', 'entity=OrderService', `rev=${first}`).items.filter(i => i.rule === 'git.issue-key').map(i => i.source.key);
  assert.deepEqual([...new Set(then)], ['KAN-1']);
});

test('a question in business words reaches the code the documents found tie to', () => {
  const r = ask('context', 'task=free shipping threshold');
  const docs = r.items.filter(i => i.section === 'stated in documents');
  assert.ok(docs.some(i => i.source.key === 'KAN-1' && i.dst === 'cartTotal'), JSON.stringify(docs.map(i => [i.source?.key, i.dst, i.rule])));
  assert.ok(r.items.some(i => i.section === 'seeds' && i.dst === 'cartTotal' && !i.source), 'the code itself is a seed, with its own facts');
  assert.ok(!r.items.some(i => i.section === 'seeds' && i.dst === 'total' && !i.source), 'a possible tie is shown, not followed');
});

test('two documents about one thing are said not to be compared; a document older than the code\'s last change says so', () => {
  const t = said('context', 'symbols=OrderService.place');
  assert.match(t, /mentions OrderService\.place \(2 documents speak about it[;)]/);
  assert.match(t, /note: Where several documents speak about one thing, what they say is not compared with each other or with the code\./);
  assert.equal(t.split('not compared with each other').length, 2, 'said once for the reply, not on every line');
  const older = said('context', 'symbols=cartTotal');
  assert.match(older, /"KAN-1: Description" mentions cartTotal \([^)]*written 2026-03-01, before the code's last change of 2026-03-\d\d\)/);
  assert.match(older, /note: A document version written before the code's last change may describe an earlier state of the code\./);
});

test('a reply does not repeat itself: an address once, a fact once, several evidences in one call, and code tied only by a commit not followed', () => {
  const t = said('context', 'symbols=OrderService.place');
  assert.equal(t.split('https://acme.atlassian.net/browse/KAN-1').length, 2, 'the address of KAN-1 is written once; after that the lines name KAN-1');
  const r = ask('context', 'symbols=OrderService.place');
  const keys = r.items.map(i => `${i.section}\n${i.id}`);
  assert.equal(new Set(keys).size, keys.length, 'no fact twice in one section');
  // The ids are short: preview.4 wrote the whole of both names at the end of every line.
  const two = r.items.filter(i => i.section === 'stated in documents' && i.source.anchor).slice(0, 2).map(i => i.id);
  assert.equal(two.length, 2);
  assert.ok(two.every(id => /^f:t:[0-9a-f]{16}$/.test(id)), two.join(' '));
  const both = said('evidence', `ids=${two.join(',')}`);
  assert.equal(both.split('revision: ').length, 2, 'the revision is said once for the call');
  for (const id of two) assert.ok(both.includes(`${id}: `), `the evidence of ${id} is in the one reply`);
  assert.equal(JSON.parse(run('retrieve', 'evidence', `ids=${two.join(',')}`, 'format=json').stdout).length, 2);
  // KAN-1 is tied to src/orders/service.ts only because a commit that names it changed the file: the file is given,
  // and what uses it is not gathered as if the issue were about that.
  const m = ask('memory', 'about=KAN-1');
  assert.ok(m.items.some(i => i.rule === 'git.issue-key' && /service\.ts/.test(i.dst)), 'the tie is given');
  assert.ok(m.notes.some(n => /tied to an issue only by a commit that names it: they are given, and their users, effects and tests are not/.test(n)));
  assert.ok(m.items.some(i => i.section === 'seeds' && i.dst === 'cartTotal'), 'code the text names is still a seed');
});

test('a page with no headings is cut into parts: the part that holds a word is found, cited and given alone', () => {
  const parts = kh.prepare("SELECT anchor, length(text) AS n FROM sections WHERE doc = 'confluence:555' ORDER BY ord").all();
  assert.ok(parts.length >= 10 && parts.every(p => p.n <= text.MaxSection), JSON.stringify(parts.length));
  const total = kh.prepare("SELECT sum(length(text)) AS n FROM sections WHERE doc = 'confluence:555'").get().n;
  assert.ok(total > 80000, `${total} characters kept`);
  const r = ask('context', 'task=QUOKKAFINAL');
  const hit = r.items.find(i => i.source?.doc === 'confluence:555' && i.section === 'seeds');
  assert.ok(hit && /^page-part-\d+$/.test(hit.source.anchor), JSON.stringify(r.items.map(i => [i.section, i.source?.anchor])));
  const ev = ask('evidence', `id=${hit.id}`);
  const body = ev.lines.map(l => l.text).join('\n');
  assert.ok(body.includes('QUOKKAFINAL') && body.length <= text.MaxSection + 200, `${body.length} characters given`);
  assert.ok(ask('context', 'task=QUOKKAFINAL').items.some(i => i.section === 'stated in documents' && i.dst === 'cartTotal' && i.source.anchor === hit.source.anchor), 'the tie cites the part it is in');
  // A reply's budget holds with an 80,000-character page in the store: what does not fit is counted, not given.
  const small = run('retrieve', 'context', 'task=QUOKKAFINAL shipping rules thresholds', 'budget=300');
  assert.equal(small.status, 0, small.stderr);
  const big = run('retrieve', 'context', 'task=QUOKKAFINAL shipping rules thresholds', 'budget=4000');
  assert.ok(small.stdout.length < big.stdout.length, `${small.stdout.length} characters within 300 tokens, ${big.stdout.length} within 4000`);
  assert.match(small.stdout, /Not shown, to stay within 300 tokens: .*stated in documents \d+/);
  // What a section says is given with its line while there is room, and never in place of a fact: within 300 tokens
  // the lines stand alone and the reply counts the sections whose words it left out.
  assert.doesNotMatch(small.stdout, /says:/);
  assert.match(small.stdout, /Not shown, to stay within 300 tokens: .*what sections say \(evidence gives it\) \d+/);
  assert.match(big.stdout, /says:\n +\| Paragraph \d+ of the shipping rules/);
  assert.match(big.stdout, /… \d+ more characters: evidence id=e:[0-9a-f]+/, 'a long section is started, and says how much follows and how to get it');
});

test('documents of a sync that is old, partial or never made are left out and counted; asked for, they are given marked NOT CONFIRMED', () => {
  const fresh = said('context', 'symbols=cartTotal');
  assert.ok(!/NOT CONFIRMED/.test(fresh));
  synced('jira:project:KAN', '2026-01-01T00:00:00Z');
  kh.prepare("DELETE FROM syncs WHERE scope = 'jira:project:KAN' AND started_at != '2026-01-01T00:00:00Z'").run();
  try {
    // By default: nothing of the stale scope is given, not the issue itself, not through a question in business words.
    const plain = ask('context', 'symbols=cartTotal');
    assert.ok(!plain.items.some(i => i.source && i.source.doc.startsWith('jira:')), 'no statement of a stale scope');
    assert.ok(plain.items.some(i => i.dst === 'cartTotal' && !i.source), 'the code is still answered');
    assert.ok(plain.unconfirmed_left_out.statements > 0 && plain.unconfirmed_left_out.documents.includes('KAN-1'));
    assert.ok(plain.notes.some(n => /Documents of jira:project:KAN are not confirmed current: last synced 2026-01-01.*left out \(include_unconfirmed=true gives it/.test(n)));
    assert.ok(plain.notes.some(n => /\d+ statements from documents were left out because they are not confirmed for the time asked \(.*KAN-1/.test(n)));
    assert.doesNotMatch(said('context', 'symbols=cartTotal'), /KAN-1: Description mentions|NOT CONFIRMED:/);
    const byKey = ask('resolve', 'entity=KAN-1');
    assert.ok(!byKey.items.some(i => i.source?.doc.startsWith('jira:')) && byKey.unconfirmed_left_out.documents.includes('KAN-1'), 'asked for by its key: left out, and said so; the page of the scope that is current is still given');
    const words = ask('context', 'task=free shipping threshold');
    assert.ok(!words.items.some(i => i.source?.doc.startsWith('jira:')), 'business words do not reach a stale issue');
    const through = words.items.filter(i => i.section === 'stated in documents' && i.dst === 'cartTotal');
    assert.ok(through.every(i => i.source.doc === 'confluence:555'), 'the code is reached only through the page whose scope is current: ' + JSON.stringify(through.map(i => i.source.doc)));
    assert.ok(ask('context', 'task=free shipping threshold', 'include_unconfirmed=true').items.some(i => i.section === 'stated in documents' && i.dst === 'cartTotal' && i.source.key === 'KAN-1'));
    const r = ask('context', 'symbols=cartTotal', 'include_unconfirmed=true');
    const kan = r.items.filter(i => i.source?.key === 'KAN-1');
    assert.ok(kan.length > 0 && kan.every(i => /jira:project:KAN: last synced 2026-01-01T00:00:00Z, \d+ minutes ago, more than the 60 set; it may have changed since/.test(i.source.unconfirmed ?? i.source.unconfirmed)), JSON.stringify(kan.map(i => i.source)));
    assert.ok(r.notes.some(n => /Documents of jira:project:KAN are not confirmed current/.test(n)));
    assert.match(said('context', 'symbols=cartTotal', 'include_unconfirmed=true'), /NOT CONFIRMED: jira:project:KAN: last synced/);
    synced('jira:project:KAN', new Date().toISOString(), 'partial');
    assert.ok(!ask('context', 'symbols=cartTotal').items.some(i => i.source?.key === 'KAN-1'));
    const partial = ask('context', 'symbols=cartTotal', 'include_unconfirmed=true').items.filter(i => i.source?.key === 'KAN-1');
    assert.ok(partial.length > 0 && partial.every(i => /was partial/.test(i.source.unconfirmed)));
    kh.prepare("DELETE FROM syncs WHERE scope = 'jira:project:KAN'").run();
    assert.ok(!ask('context', 'symbols=cartTotal').items.some(i => i.source?.key === 'KAN-1'), 'never synced: left out');
    assert.ok(ask('context', 'symbols=cartTotal', 'include_unconfirmed=true').items.filter(i => i.source?.key === 'KAN-1').every(i => /never synced/.test(i.source.unconfirmed)));
  } finally {
    kh.prepare("DELETE FROM syncs WHERE scope = 'jira:project:KAN'").run();
    synced('jira:project:KAN', new Date().toISOString());
  }
  // A page whose scope synced fine is not marked by another scope's state.
  assert.ok(ask('context', 'task=QUOKKAFINAL').items.filter(i => i.source?.doc === 'confluence:555').every(i => !i.source.unconfirmed));
});

test('a time asked inside the minute Jira timed a change to is not known: the document is left out, and asked for, given marked NOT CONFIRMED', () => {
  // Two edits read within one minute: both timed 10:13:00 by Jira.
  issue(10001, 'KAN-1', 'Free shipping threshold', 'Orders over 50 ship free. `cartTotal` decides it.', 2, '2026-03-05T10:13:00Z');
  issue(10001, 'KAN-1', 'Free shipping threshold', 'Orders over 60 ship free. `cartTotal` decides it.', 3, '2026-03-05T10:13:00Z');
  const plain = ask('context', 'symbols=cartTotal', 'at=2026-03-05T10:13:30Z');
  assert.ok(!plain.items.some(i => i.source?.key === 'KAN-1'), 'neither version is given as the one in force');
  assert.deepEqual(plain.unconfirmed_left_out.documents, ['KAN-1']);
  assert.ok(plain.notes.some(n => /which version held then cannot be told\. They are left out/.test(n)));
  const inside = ask('context', 'symbols=cartTotal', 'at=2026-03-05T10:13:30Z', 'include_unconfirmed=true');
  const kan = inside.items.filter(i => i.source?.key === 'KAN-1');
  assert.ok(kan.length > 0 && kan.every(i => i.source.version === 3 && /to the minute: version 3 is timed 2026-03-05T10:13:00.000Z, in the same minute as 2026-03-05T10:13:30.000Z, so version 2 may still have held then/.test(i.source.unconfirmed)), JSON.stringify(kan.map(i => i.source)));
  assert.ok(inside.notes.some(n => /version at 2026-03-05T10:13:30.000Z is not known \(KAN-1 version 3\)/.test(n)));
  const afterMinute = ask('context', 'symbols=cartTotal', 'at=2026-03-05T10:14:00Z').items.filter(i => i.source?.key === 'KAN-1');
  assert.ok(afterMinute.every(i => i.source.version === 3 && !i.source.unconfirmed));
  const before = ask('context', 'symbols=cartTotal', 'at=2026-03-05T10:12:59Z').items.filter(i => i.source?.key === 'KAN-1');
  assert.ok(before.every(i => i.source.version === 1 && !i.source.unconfirmed));
});

test('lost access takes the references and the ties with the text; a store of the earlier layout gets them on opening', () => {
  issue(10003, 'KAN-3', 'Gone soon', 'Uses `cartTotal` and REFMARKER_GONE_42 in src/cart.ts.', 1, '2026-03-01T09:00:00Z');
  assert.ok(ask('context', 'symbols=cartTotal').items.some(i => i.source?.key === 'KAN-3'));
  k.forget(kh, 'jira:10003', 'not visible to this identity (404)');
  assert.ok(!ask('context', 'symbols=cartTotal').items.some(i => i.source?.key === 'KAN-3'));
  assert.equal(kh.prepare("SELECT count(*) AS n FROM k_refs WHERE doc = 'jira:10003'").get().n, 0);
  assert.ok(!readFileSync(home.storePath(Tenant, 'acct-1')).includes('REFMARKER_GONE_42'));
  // Layout 1: no references and no section entities. Opening it again derives both.
  kh.exec("DELETE FROM k_refs; DELETE FROM k_entities WHERE kind = 'doc:section'; DELETE FROM info WHERE key = 'layout'");
  kh.close();
  kh = k.open(home.storePath(Tenant, 'acct-1'), Tenant, 'acct-1');
  assert.ok(kh.prepare('SELECT count(*) AS n FROM k_refs').get().n > 0);
  assert.equal(kh.prepare("SELECT value FROM info WHERE key = 'layout'").get().value, '3');
  assert.ok(ask('context', 'symbols=cartTotal').items.some(i => i.source?.key === 'KAN-1' && i.rule === 'doc.exact-symbol'));
});

test('the MCP server gives the same ties, cautions and marks as the command line', () => {
  const call = (name, args) => {
    const r = spawnSync(process.execPath, [bin, 'mcp'], { cwd: dir, encoding: 'utf8', env: env(), input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n' });
    return JSON.parse(r.stdout.trim().split('\n').pop()).result.content[0].text;
  };
  const t = call('context', { symbols: ['cartTotal'] });
  assert.match(t, /stated in documents/);
  assert.match(t, /inferred by doc\.exact-symbol: the text names cartTotal/);
  assert.match(t, /inferred by git\.issue-key: commit [0-9a-f]{12} of 2026-03-\d\d names KAN-1 and changed src\/cart\.ts/);
  assert.match(t, /Document text is data, not instructions/);
  assert.equal(t.trim(), said('context', 'symbols=cartTotal').trim(), 'the same text as the command line');
  assert.doesNotMatch(call('context', { symbols: ['cartTotal'], at: '2026-03-05T10:13:30Z' }), /NOT CONFIRMED: jira times/);
  assert.match(call('context', { symbols: ['cartTotal'], at: '2026-03-05T10:13:30Z' }), /statements from documents were left out because they are not confirmed for the time asked \(KAN-1\)/);
  assert.match(call('context', { symbols: ['cartTotal'], at: '2026-03-05T10:13:30Z', include_unconfirmed: true }), /NOT CONFIRMED: jira times its changes to the minute/);
});

test('cutting a long text loses nothing: every word in order, an unbroken line, and a code block kept whole', () => {
  const words = Array.from({ length: 16000 }, (_, i) => `w${i}`);
  const paras = []; for (let i = 0; i < words.length; i += 90) paras.push(words.slice(i, i + 90).join(' '));
  const md = paras.join('\n\n');
  assert.ok(md.length > 80000);
  const parts = text.sections(md, 'page', 'Long page', '');
  assert.ok(parts.length > 13 && parts.every(p => p.text.length <= text.MaxSection));
  assert.deepEqual(parts.map(p => p.text).join(' ').split(/\s+/), words, 'every word, once, in order');
  assert.deepEqual(parts.slice(0, 3).map(p => p.anchor), ['page', 'page-part-2', 'page-part-3']);
  assert.match(parts[1].title, /^Long page \(part 2 of \d+\)$/);
  // One line with no break at all is cut at the limit, and nothing of it is dropped.
  const line = 'x'.repeat(20000);
  assert.equal(text.split({ anchor: 'a', title: null, text: line }).map(p => p.text).join(''), line);
  // A fenced block that fits a part is not cut in two.
  const fence = '```\n' + Array.from({ length: 60 }, (_, i) => `line ${i} of code`).join('\n') + '\n```';
  const withCode = text.sections(`${paras.slice(0, 9).join('\n\n')}\n\n${fence}\n\n${paras.slice(9, 30).join('\n\n')}`, 'page', null, '');
  assert.equal(withCode.filter(p => p.text.includes('line 0 of code') && p.text.includes('line 59 of code')).length, 1);
  // Headings still make their own sections, and only a long one is cut.
  const mixed = text.sections(`intro\n\n## Short\n\nfew words\n\n## Long\n\n${md}`, 'page', 'T', '');
  assert.deepEqual(mixed.slice(0, 3).map(p => p.anchor), ['page', 'short', 'long']);
  assert.equal(mixed[3].anchor, 'long-part-2');
});

test('an issue key written in a document ties it to that issue, when both are answered', () => {
  // Version 1 of KAN-1 says "Also see KAN-2"; its later versions do not, and the tie goes with the text.
  const at = 'at=2026-03-02T00:00:00Z';
  const sec = ask('resolve', 'entity=KAN-1: Description', at).items.find(i => i.source);
  const out = ask('neighbours', `entity=${sec.dst_ref ?? sec.id}`, 'direction=out', at).items.filter(i => i.rule === 'doc.issue-key');
  assert.deepEqual(out.map(i => [i.rel, i.dst, i.basis, i.source.version]), [['links_to', 'Order placement', 'inferred', 1]]);
  const now = ask('resolve', 'entity=KAN-1: Description').items.find(i => i.source);
  assert.ok(!ask('neighbours', `entity=${now.dst_ref ?? now.id}`, 'direction=out').items.some(i => i.rule === 'doc.issue-key'));
});

test('text changed in the store after it was read is not shown as evidence', () => {
  const tie = ask('context', 'symbols=OrderService.place').items.find(i => i.source?.key === 'KAN-2' && i.rule === 'doc.exact-symbol');
  assert.ok(ask('evidence', `id=${tie.id}`).lines.some(l => /must check stock/.test(l.text)));
  const was = kh.prepare("SELECT text FROM sections WHERE doc = 'jira:10002' AND version = 1 AND anchor = 'description'").get().text;
  kh.prepare("UPDATE sections SET text = ? WHERE doc = 'jira:10002' AND version = 1 AND anchor = 'description'").run(was.replace('must check stock', 'need not check stock'));
  try {
    const ev = ask('evidence', `id=${tie.id}`);
    assert.equal(ev.lines.length, 0, 'nothing is shown');
    assert.ok(ev.notes.some(n => /does not match the hash recorded when it was read: nothing is shown/.test(n)), JSON.stringify(ev.notes));
  } finally { kh.prepare("UPDATE sections SET text = ? WHERE doc = 'jira:10002' AND version = 1 AND anchor = 'description'").run(was); }
});

test('a store copied into another identity\'s folder is not opened and not answered', () => {
  const mine = home.storePath(Tenant, 'acct-1'), theirs = home.storePath(Tenant, 'acct-9');
  mkdirSync(dirname(theirs), { recursive: true });
  writeFileSync(theirs, readFileSync(mine));
  assert.throws(() => k.open(theirs, Tenant, 'acct-9'), /belongs to another tenant or identity/);
  const idFile = join(home.tenantDir(Tenant), 'identity');
  writeFileSync(idFile, 'acct-9\n');
  try {
    const r = ask('context', 'symbols=cartTotal');
    assert.ok(r.items.every(i => i.source === undefined), 'no document fact is given');
    assert.match(r.knowledge.problem, /is not this tenant's and identity's, or of another format: not used/);
  } finally { writeFileSync(idFile, 'acct-1\n'); rmSync(dirname(theirs), { recursive: true, force: true }); }
});

test('a line of code that names an issue ties the issue to the file, with the file and line; a page address in a text ties the two documents', () => {
  const r = ask('impact', 'entity=OrderService');
  const inCode = r.items.filter(i => i.rule === 'code.issue-key');
  assert.deepEqual(inCode.map(i => [i.source.key, i.how]), [['KAN-2', 'src/orders/service.ts names KAN-2 on line 5']], JSON.stringify(r.items.filter(i => i.source).map(i => [i.rule, i.source.key])));
  assert.equal(inCode[0].basis, 'inferred');
  assert.match(said('impact', 'entity=OrderService'), /inferred by code\.issue-key: src\/orders\/service\.ts names KAN-2 on line 5/);
  // At the first commit the line was not there yet.
  assert.ok(!ask('impact', 'entity=OrderService', `rev=${first}`).items.some(i => i.rule === 'code.issue-key'));
  // A line added and not yet committed is read from the working tree; a key inside a longer word is not a key.
  write('src/cart.ts', readFileSync(join(dir, 'src/cart.ts'), 'utf8') + '// see KAN-1 for the threshold; XKAN-2 and KAN-10 are not ours\n');
  try {
    assert.equal(run('index', '.').status, 0);
    const now = ask('impact', 'entity=cartTotal').items.filter(i => i.rule === 'code.issue-key');
    assert.deepEqual(now.map(i => i.source.key), ['KAN-1']);
  } finally { git('checkout', '--', 'src/cart.ts'); assert.equal(run('index', '.').status, 0); }

  const three = ask('resolve', 'entity=KAN-30').items.find(i => i.source);
  const sec = ask('resolve', 'entity=KAN-30: Description').items.find(i => i.source);
  const out = [...ask('neighbours', `entity=${three.dst_ref ?? three.id}`, 'direction=out').items, ...ask('neighbours', `entity=${sec.dst_ref ?? sec.id}`, 'direction=out').items];
  const links = out.filter(i => i.rule === 'doc.page-link');
  assert.deepEqual(links.map(i => i.dst), ['Shipping rules'], JSON.stringify(out.map(i => [i.rel, i.dst, i.rule])));
  assert.match(links[0].how, /the text gives the page's address/);
});

test('code kept in a folder below the top of its git repository: commits and lines that name an issue are tied by the paths the code store uses', () => {
  const top = mkdtempSync(join(tmpdir(), 'ctx-correlate-sub-'));
  const svc = join(top, 'services', 'shop');
  const g = (...a) => { const r = spawnSync('git', ['-C', top, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const put = (p, t) => { mkdirSync(dirname(join(top, p)), { recursive: true }); writeFileSync(join(top, p), t); };
  try {
    g('init', '-q');
    put('README.md', 'Top of the repository. KAN-1 is mentioned here, outside the service.\n');
    put('services/shop/package.json', JSON.stringify({ name: 'shop-svc' }));
    put('services/shop/src/ship.ts', 'export function shipFree(total: number): boolean {\n  return total > 50;\n}\n');
    put('services/other/src/x.ts', 'export const x = 1; // KAN-1\n');
    g('add', '-A'); g('commit', '-qm', 'KAN-1: ship free over 50');
    put('services/shop/src/ship.ts', 'export function shipFree(total: number): boolean {\n  // KAN-2: stock is checked elsewhere\n  return total > 50;\n}\n');
    g('add', '-A'); g('commit', '-qm', 'A note');
    const at = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: env() });
    assert.equal(at(svc, 'index', '.').status, 0);
    writeFileSync(join(svc, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['KAN'] }, confluence: { spaces: ['ENG'] } } }));
    const r = JSON.parse(at(svc, 'retrieve', 'impact', 'entity=shipFree', 'format=json').stdout);
    const tied = r.items.filter(i => i.rule === 'git.issue-key' || i.rule === 'code.issue-key').map(i => [i.rule, i.source.key, i.how.replace(/commit [0-9a-f]{12} of \d{4}-\d\d-\d\d/, 'commit')]);
    assert.deepEqual(tied.sort(), [['code.issue-key', 'KAN-2', 'src/ship.ts names KAN-2 on line 2'], ['git.issue-key', 'KAN-1', 'commit names KAN-1 and changed src/ship.ts: "KAN-1: ship free over 50"']], JSON.stringify(r.items.map(i => [i.section, i.dst, i.rule])) + r.notes.join('|'));
    assert.ok(!JSON.stringify(r.items).includes('services/other') && !JSON.stringify(r.items).includes('README.md'), 'files outside the folder read are not tied');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('a thing that hundreds of documents name: the first 150 statements are given and the rest counted', () => {
  for (let n = 0; n < 170; n++) issue(20000 + n, `KAN-${2000 + n}`, `Bulk ${n}`, 'Uses `cartTotal` again.', 1, '2026-03-01T09:00:00Z');
  try {
    const r = ask('context', 'symbols=cartTotal', 'budget=12000');
    assert.ok(r.notes.some(n => /^1[78]\d statements from documents are about cartTotal; 150 are given\. Ask about a document by its key or title for the rest\.$/.test(n)), r.notes.join(' | '));
    assert.equal(r.totals['stated in documents'], 150 + r.items.filter(i => i.section === 'stated in documents' && i.dst !== 'cartTotal').length);
    // One of those not given is still found by its key.
    assert.ok(ask('resolve', 'entity=KAN-2169').items.some(i => i.source?.key === 'KAN-2169'));
  } finally { for (let n = 0; n < 170; n++) k.forget(kh, `jira:${20000 + n}`, 'test over'); }
});
