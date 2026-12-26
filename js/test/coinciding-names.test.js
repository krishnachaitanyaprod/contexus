// One bare name that one thing in the code has is the same word, not yet the same thing. A tie made from it alone is
// possible: shown beside the code, never followed from the document into the code. It is certain where the document
// points at the same code another way. How the name is written (as code or as prose) is not counted. Made-up values.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
let dir, homeDir, k, text, kh;
const Site = 'https://acme.atlassian.net', Tenant = 'acme.atlassian.net';
const env = () => ({ ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: 'http://127.0.0.1:9/v2/mcp' });
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: env() });
const ask = (tool, ...args) => { const r = run('retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const write = (p, s) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };
const git = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
const commit = (msg) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); };
let n = 9000;
const page = (title, md) => { const id = `confluence:${++n}`; k.putVersion(kh, { id, source: 'confluence', scope: 'confluence:space:ENG', key: null, title, url: `${Site}/wiki/pages/${n}` }, { number: 1, source_time: '2026-02-01T09:00:00Z', how: 'observed' }, text.sections(md, 'page', title, ''), [{ id, kind: 'confluence:page', name: title }], []); return id; };
const issue = (key, summary, md, edges = []) => { const id = `jira:${++n}`; k.putVersion(kh, { id, source: 'jira', scope: 'jira:project:SHOP', key, title: summary, url: `${Site}/browse/${key}` }, { number: 1, source_time: '2026-02-01T09:00:00Z', how: 'observed' }, text.sections(md, 'description', 'Description', 'description-'), [{ id, kind: 'jira:issue', name: summary, attrs: { key, project: 'SHOP' } }], edges.map(e => ({ src: id, provenance: 'stated', ...e }))); return id; };
/** The tie a document makes to a thing in the code by its name, as the reply about that thing gives it. */
const tieOf = (name, doc) => ask('impact', `entity=${name}`).items.find(i => i.rule === 'doc.exact-symbol' && i.source?.doc === doc && i.dst === name);
/** Whether asking about the document leads into the code: the thing itself given as code, with its file. */
const followed = (about, name) => ask('memory', `about=${about}`).items.some(i => !i.source && i.dst === name && i.file !== null);
const docs = {};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-names-'));
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-names-home-'));
  git('init', '-q');
  write('package.json', JSON.stringify({ name: 'shop', dependencies: { express: '^4.19.0' } }));
  write('src/pipeline.ts', 'export class OrderPipeline {\n  run(orderId: string): string { return orderId; }\n}\n');
  write('src/refunds.ts', 'export class RefundPolicy {\n  allowed(days: number): boolean { return days <= 30; }\n}\n');
  write('src/money.ts', 'export function formatMoney(cents: number): string { return (cents / 100).toFixed(2); }\n');
  write('src/tax.ts', '// SHOP-7: rates are per region\nexport function taxFor(region: string): number { return region.length; }\n');
  write('src/stock.ts', 'export function reserveStock(sku: string): boolean { return sku.length > 0; }\n');
  write('src/server.ts', "import express from 'express';\nconst app = express();\napp.get('/api/carts/:id', loadCart);\nfunction loadCart(req: any, res: any) { res.send(req.params.id); }\n");
  write('src/ledger.ts', 'export function postEntry(n: number): number { return n; }\n');
  commit('Initial service');
  write('src/stock.ts', 'export function reserveStock(sku: string): boolean { return sku.length > 1; }\n');
  commit('SHOP-6: one character is not a SKU');
  assert.equal(run('index', '.').status, 0);
  process.env.CONTEXUS_HOME = homeDir;
  k = await import('../dist/knowledge/db.js');
  text = await import('../dist/knowledge/text.js');
  const home = await import('../dist/knowledge/home.js');
  mkdirSync(home.tenantDir(Tenant), { recursive: true });
  writeFileSync(join(home.tenantDir(Tenant), 'identity'), 'acct-1\n');
  kh = k.open(home.storePath(Tenant, 'acct-1'), Tenant, 'acct-1');
  // Other teams' pages: the word is theirs.
  docs.crm = page('CRM dashboards', 'The CRM has an OrderPipeline dashboard that shows deals by stage. It belongs to the sales team.');
  docs.hr = page('Leave handbook', 'The RefundPolicy for unused leave is set by HR: days over 30 are paid out.');
  docs.other = page('Billing service notes', 'In the billing service, `formatMoney` rounds half up. Call `formatMoney(cents)` there.\n\n```\nformatMoney(1999)\n```');
  docs.elsewhere = page('Ledger and pipeline', 'postEntry is described with src/pipeline.ts in mind.');
  // Pages and issues about this code, each pointing at it another way too.
  docs.path = page('Order processing design', '## Design\n\nOrderPipeline runs each order through its stages.\n\n## Where\n\nThe code is in src/pipeline.ts.');
  docs.route = page('Cart API', 'loadCart answers GET /api/carts/{id}.');
  docs.typed = page('Refund rules', 'RefundPolicy.allowed decides it.');
  docs.commit = issue('SHOP-6', 'Reject one-character SKUs', 'reserveStock must refuse them.');
  docs.line = issue('SHOP-7', 'Tax by region', 'taxFor takes the region.');
  docs.held = issue('SHOP-8', 'Ledger entries', 'postEntry writes one.', [{ rel: 'links_to_code', dst: 'js:module:src/ledger.ts' }]);
  const fresh = new Date().toISOString();
  for (const s of ['jira:project:SHOP', 'confluence:space:ENG']) kh.prepare('INSERT OR REPLACE INTO syncs(source, scope, started_at, finished_at, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)').run(s.split(':')[0], s, fresh, fresh, 'complete', '');
  writeFileSync(join(dir, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['SHOP'] }, confluence: { spaces: ['ENG'] } } }));
});
after(() => { kh?.close(); rmSync(dir, { recursive: true, force: true }); rmSync(homeDir, { recursive: true, force: true }); });

test('a name alone ties as possible: shown beside the code with why, and not followed from the document into the code', () => {
  for (const [doc, about, name] of [[docs.crm, 'CRM dashboards', 'OrderPipeline'], [docs.hr, 'Leave handbook', 'RefundPolicy']]) {
    const t = tieOf(name, doc);
    assert.ok(t, `${about} is still listed beside ${name}`);
    assert.equal(t.possible, true);
    assert.match(t.how, new RegExp(`^the text names ${name}; nothing else in the document points at that code, so it may be another thing of that name$`));
    assert.ok(!followed(about, name), `${about} does not lead into the code`);
    assert.ok(!ask('memory', `about=${about}`).items.some(i => /^c:/.test(i.id)), 'no commit of the code is given as the page\'s history');
  }
});

test('written as code it is still a name alone: backticks, a call and a fenced block do not say whose code it is', () => {
  const t = tieOf('formatMoney', docs.other);
  assert.equal(t.possible, true);
  assert.ok(!followed('Billing service notes', 'formatMoney'));
});

test('a path to another file does not make the name certain', () => {
  assert.equal(tieOf('postEntry', docs.elsewhere).possible, true);
});

test('the tie is certain, and followed, where the document points at the same code another way', () => {
  for (const [doc, about, name, why] of [
    [docs.path, 'Order processing design', 'OrderPipeline', 'a path to its file, in another section'],
    [docs.route, 'Cart API', 'loadCart', 'a route declared in its file'],
    [docs.commit, 'SHOP-6', 'reserveStock', 'a commit that names the issue changed its file'],
    [docs.line, 'SHOP-7', 'taxFor', 'a line of its file names the issue'],
    [docs.held, 'SHOP-8', 'postEntry', 'a link the source itself holds'],
  ]) {
    const t = tieOf(name, doc);
    assert.ok(t, why);
    assert.equal(t.possible, undefined, why);
    assert.equal(t.how, `the text names ${name}`);
    assert.ok(followed(about, name), `${about} leads to ${name}: ${why}`);
  }
});

test('a name written with its type is certain on its own', () => {
  const t = ask('impact', 'entity=RefundPolicy.allowed').items.find(i => i.rule === 'doc.exact-symbol' && i.source?.doc === docs.typed);
  assert.equal(t.possible, undefined);
  assert.ok(followed('Refund rules', 'RefundPolicy.allowed'));
});

test('beside one thing, the certain tie and the possible one are told apart', () => {
  const of = ask('impact', 'entity=OrderPipeline').items.filter(i => i.rule === 'doc.exact-symbol');
  assert.deepEqual(of.map(i => [i.source.title, i.possible === true]).sort(), [['CRM dashboards', true], ['Order processing design', false]]);
  const t = run('retrieve', 'impact', 'entity=OrderPipeline').stdout;
  assert.match(t, /"CRM dashboards: CRM dashboards" mentions OrderPipeline .*; possible, inferred by doc\.exact-symbol/);
  assert.match(t, /"Order processing design: Design" mentions OrderPipeline .*; inferred by doc\.exact-symbol: the text names OrderPipeline\]/);
});

test('a question in the words of a page that only shares a name does not start from the code', () => {
  const r = ask('context', 'task=sales team dashboards');
  assert.ok(!r.items.some(i => i.section === 'seeds' && !i.source && i.dst === 'OrderPipeline'));
  const d = ask('context', 'task=order processing design stages');
  assert.ok(d.items.some(i => i.section === 'seeds' && !i.source && i.dst === 'OrderPipeline'), 'the design page still leads to it');
});
