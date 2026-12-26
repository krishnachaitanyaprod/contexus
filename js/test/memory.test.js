// The project's memory as one request: intent, knowledge and history together for an issue, a page, a requirement in
// its own words, a name, a file, a proposed change, a question about the past, and code another repository depends on.
// Each fact keeps its source, version and basis; nothing is put under intent that no issue or heading states.
// Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
// CONTEXUS_TEST_COMMAND=<an installed contexus or contexus-dotnet> asks through that program instead of this checkout's.
const command = (args) => process.env.CONTEXUS_TEST_COMMAND ? [process.env.CONTEXUS_TEST_COMMAND, args] : [process.execPath, [bin, ...args]];
let dir, other, homeDir, k, text, kh, home, first;
const Site = 'https://acme.atlassian.net', Tenant = 'acme.atlassian.net';
const env = () => ({ ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: 'http://127.0.0.1:9/v2/mcp' });
const run = (cwd, ...args) => spawnSync(...command(args), { cwd, encoding: 'utf8', env: env() });
const ask = (...args) => { const r = run(dir, 'retrieve', 'memory', 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const said = (...args) => { const r = run(dir, 'retrieve', 'memory', ...args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
let when = Date.parse('2026-03-01T10:00:00Z');
const git = (cwd, ...a) => { when += 86400_000; const d = new Date(when).toISOString(); const r = spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const commit = (cwd, msg) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return git(cwd, 'rev-parse', 'HEAD'); };
const write = (cwd, p, s) => { mkdirSync(dirname(join(cwd, p)), { recursive: true }); writeFileSync(join(cwd, p), s); };

function issue(n, key, summary, secs, version, time) {
  const id = `jira:${n}`;
  return k.putVersion(kh, { id, source: 'jira', scope: 'jira:project:KAN', key, title: summary, url: `${Site}/browse/${key}` }, { number: version, source_time: time, how: 'observed' },
    secs.flatMap(text.split), [{ id, kind: 'jira:issue', name: summary, attrs: { key, project: 'KAN' } }], []);
}
function page(n, title, md, version, time, how = 'observed') {
  const id = `confluence:${n}`;
  return k.putVersion(kh, { id, source: 'confluence', scope: 'confluence:space:ENG', key: null, title, url: `${Site}/wiki/spaces/ENG/pages/${n}` }, { number: version, source_time: time, how },
    text.sections(md, 'page', title, ''), [{ id, kind: 'confluence:page', name: title }], []);
}
const part = (r, m) => r.items.filter(i => i.memory.includes(m));

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-memory-'));
  other = mkdtempSync(join(tmpdir(), 'ctx-memory-web-'));
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-memory-home-'));
  git(dir, 'init', '-q');
  write(dir, 'package.json', JSON.stringify({ name: 'shop', dependencies: { express: '^4.19.0' } }));
  write(dir, 'src/cart.ts', 'export function cartTotal(items: number[]): number {\n  return items.reduce((a, b) => a + b, 0);\n}\n');
  write(dir, 'src/server.ts', "import express from 'express';\nimport { cartTotal } from './cart';\nconst app = express();\napp.get('/api/cart/total', (req: any, res: any) => { res.json({ total: cartTotal([1, 2]) }); });\n");
  first = commit(dir, 'Cart total');
  write(dir, 'src/cart.ts', readFileSync(join(dir, 'src/cart.ts'), 'utf8') + '// KAN-1: free shipping over the threshold\nexport const FREE_SHIPPING_OVER = 50;\n');
  commit(dir, 'KAN-1: free shipping threshold');
  assert.equal(run(dir, 'index', '.').status, 0);
  // Another repository that calls this one's route.
  git(other, 'init', '-q');
  write(other, 'package.json', JSON.stringify({ name: 'web' }));
  write(other, 'src/api.ts', "export async function loadTotal(): Promise<number> {\n  const r = await fetch('http://shop.internal/api/cart/total', { method: 'GET' });\n  return (await r.json()).total;\n}\n");
  assert.equal(run(other, 'index', '.').status, 0);
  commit(other, 'Web');
  const linked = run(dir, 'link', other);
  assert.equal(linked.status, 0, linked.stderr + linked.stdout);

  process.env.CONTEXUS_HOME = homeDir;
  k = await import('../dist/knowledge/db.js');
  text = await import('../dist/knowledge/text.js');
  home = await import('../dist/knowledge/home.js');
  mkdirSync(home.tenantDir(Tenant), { recursive: true });
  writeFileSync(join(home.tenantDir(Tenant), 'identity'), 'acct-1\n');
  kh = k.open(home.storePath(Tenant, 'acct-1'), Tenant, 'acct-1');
  const d1 = [{ anchor: 'issue', title: 'KAN-1: Free shipping threshold', text: 'Type: Story. Status: Done.' },
    { anchor: 'description', title: 'Description', text: 'As a shopper I want free shipping on large orders. Orders over 40 ship free; `cartTotal` decides it.' },
    { anchor: 'description-acceptance-criteria', title: 'Acceptance criteria', text: 'An order of 41 ships free. An order of 40 does not.' }];
  issue(10001, 'KAN-1', 'Free shipping threshold', d1, 1, '2026-02-20T09:00:00Z');
  issue(10001, 'KAN-1', 'Free shipping threshold', [d1[0], { ...d1[1], text: d1[1].text.replace('over 40', 'over 50') }, { ...d1[2], text: 'An order of 51 ships free. An order of 50 does not.' },
    { anchor: 'change-7', title: 'Change of 2026-03-10T08:00:00.000Z', text: 'description changed from "Orders over 40 ship free" to "Orders over 50 ship free".' }], 2, '2026-03-10T08:00:00Z');
  page(555, 'Shipping rules', `How shipping is priced. See ${Site}/browse/KAN-1.\n\n## Requirements\n\nFree shipping must apply before tax.\n\n## Implementation\n\nThe total comes from \`cartTotal\` in src/cart.ts, served at GET /api/cart/total.`, 1, '2026-02-01T09:00:00Z', 'recovered');
  page(555, 'Shipping rules', `How shipping is priced. See ${Site}/browse/KAN-1.\n\n## Requirements\n\nFree shipping must apply after discounts and before tax.\n\n## Implementation\n\nThe total comes from \`cartTotal\` in src/cart.ts, served at GET /api/cart/total.`, 2, '2026-03-11T09:00:00Z');
  const fresh = new Date().toISOString();
  for (const s of ['jira:project:KAN', 'confluence:space:ENG']) k.noteSync(kh, s.split(':')[0], s, fresh, 'complete');
  writeFileSync(join(dir, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['KAN'] }, confluence: { spaces: ['ENG'] } } }));
});
after(() => { kh?.close(); for (const d of [dir, other, homeDir]) rmSync(d, { recursive: true, force: true }); });


const keys = (items) => [...new Set(items.filter(i => i.source).map(i => i.source.key ?? i.source.title))].sort();
const sections = (items, name) => items.filter(i => i.section === name);

test('an issue by its key: what it asks for, the code it is tied to, and how both came to be, each fact with its source and basis', () => {
  const r = ask('about=KAN-1');
  assert.equal(r.outcome, 'answered');
  const intent = part(r, 'intent'), knowledge = part(r, 'knowledge'), history = part(r, 'history');
  assert.ok(intent.some(i => i.section === 'seeds' && i.dst === 'Free shipping threshold' && i.basis === 'stated' && i.source.key === 'KAN-1' && i.source.version === 2 && i.source.url === `${Site}/browse/KAN-1`));
  assert.deepEqual(sections(intent, 'sections of documents').filter(i => i.source.key === 'KAN-1').map(i => i.source.anchor).sort(), ['description', 'description-acceptance-criteria', 'issue']);
  // The code the issue names is knowledge, resolved by the reader; the tie from the issue to it is inferred, by a rule that is named.
  assert.ok(knowledge.some(i => i.section === 'seeds' && i.dst === 'cartTotal' && !i.source && i.basis === 'resolved'), JSON.stringify(knowledge.map(i => [i.section, i.dst, i.basis])));
  const tie = intent.find(i => i.rule === 'doc.exact-symbol' && i.dst === 'cartTotal');
  assert.equal(tie.basis, 'inferred');
  assert.ok(knowledge.some(i => i.section === 'entry points' && /GET \/api\/cart\/total/.test(i.dst)), 'the route that reaches the code');
  // History: both versions of the issue, the change Jira recorded, the commit that named it, and the last commits of the code.
  assert.deepEqual(sections(history, 'versions of documents').filter(i => i.source.key === 'KAN-1').map(i => i.source.version), [2, 1]);
  assert.equal(sections(history, 'changes the source recorded').length, 1);
  assert.ok(sections(history, 'changed lately').some(i => /"Cart total"|free shipping threshold/.test(i.dst)));
  const byCommit = r.items.find(i => i.rule === 'git.issue-key');
  assert.deepEqual(byCommit.memory, ['intent', 'history'], 'an issue tied to the commit that did it is both, and held once');
  assert.deepEqual(r.items.find(i => i.rule === 'code.issue-key').memory, ['intent', 'knowledge']);
  assert.equal(r.items.filter(i => i.id === byCommit.id).length, 1);
  assert.deepEqual(r.memory, { intent: intent.length, knowledge: knowledge.length, history: history.length });
  // Every fact is in a part; one from a document says which, at which version.
  assert.ok(r.items.every(i => i.memory.length > 0 && (!i.source || (Number.isInteger(i.source.version) && i.source.doc))));

  const t = said('about=KAN-1');
  const at = (h) => t.indexOf(h);
  assert.ok(at('INTENT:') > 0 && at('INTENT:') < at('KNOWLEDGE:') && at('KNOWLEDGE:') < at('HISTORY:'));
  assert.match(t, /"Free shipping threshold" changed_in src\/cart\.ts \(also history\)/);
  assert.doesNotMatch(t, /"kind":"address"|registered with the key/, 'a document is cited, not dumped');
  // What the section says is under its line, so that reading the requirement does not take a call for each section.
  assert.match(t, /says:\n +\| [^]*An order of 51 ships free/, 'the words of the acceptance criteria are in the reply that names them');
  // The text of the acceptance criteria, from its evidence, word for word, with its address.
  const ac = sections(intent, 'sections of documents').find(i => i.source.anchor === 'description-acceptance-criteria');
  const ev = JSON.parse(run(dir, 'retrieve', 'evidence', `id=${ac.id}`, 'format=json').stdout);
  assert.match(JSON.stringify(ev), /An order of 51 ships free\. An order of 50 does not\./);
  // The key as an address is the same issue.
  assert.ok(ask(`about=${Site}/browse/KAN-1`).items.some(i => i.section === 'seeds' && i.source?.key === 'KAN-1' && i.dst === 'Free shipping threshold'));
});

test('a page by its title, its id or its address: knowledge, with the section headed Requirements also intent', () => {
  for (const about of ['Shipping rules', 'shipping rules', '555', 'confluence:555', `${Site}/wiki/spaces/ENG/pages/555/Shipping+rules`]) {
    const r = ask(`about=${about}`);
    const page = r.items.find(i => i.section === 'seeds' && i.dst === 'Shipping rules');
    assert.ok(page, `${about}: ${JSON.stringify(r.items.slice(0, 5).map(i => [i.section, i.dst]))}`);
    assert.deepEqual(page.memory, ['knowledge'], about);
    const req = r.items.find(i => i.section === 'sections of documents' && i.source.anchor === 'requirements');
    assert.deepEqual(req.memory, ['intent', 'knowledge'], 'by its heading, not by what it says');
    assert.deepEqual(r.items.find(i => i.section === 'sections of documents' && i.source.anchor === 'implementation').memory, ['knowledge']);
    assert.deepEqual(sections(r.items, 'versions of documents').filter(i => i.source.doc === 'confluence:555').map(i => [i.source.version, /read later from the source's own history/.test(i.dst)]), [[2, false], [1, true]]);
    assert.ok(part(r, 'knowledge').some(i => i.dst === 'cartTotal' && !i.source), 'the code the page names');
    // The page gives the issue's address: the two documents are tied, and the issue is intent.
    assert.ok(r.items.some(i => i.rule === 'doc.issue-key' && i.dst === 'Free shipping threshold'), JSON.stringify(r.items.filter(i => i.rule).map(i => [i.rule, i.dst])));
  }
});

test('a requirement in its own words finds where it is stated and the code that names; a name or a file finds what is wanted of it', () => {
  const words = ask('about=free shipping apply before tax');
  assert.ok(part(words, 'intent').some(i => i.source?.anchor === 'requirements'), JSON.stringify(words.items.map(i => [i.section, i.dst])));
  assert.ok(words.notes.some(n => /matches of names, not of meaning/.test(n)), 'found by words: said to be so');
  assert.ok(part(words, 'knowledge').some(i => i.dst === 'cartTotal' && !i.source));

  for (const about of ['cartTotal', 'src/cart.ts', 'src/cart.ts:1', 'GET /api/cart/total']) {
    const r = ask(`about=${about}`);
    assert.ok(part(r, 'knowledge').some(i => i.section === 'seeds' && !i.source), about);
    assert.deepEqual(keys(part(r, 'intent')), ['KAN-1', 'Shipping rules'], `${about}: the issue that names it, and the page's section of requirements`);
    assert.ok(part(r, 'knowledge').some(i => i.source?.title === 'Shipping rules'), `${about}: the page that names it`);
    if (about !== 'GET /api/cart/total') assert.ok(sections(part(r, 'history'), 'changed lately').length > 0, `${about}: its last commits`);
  }
  // A name no document names: knowledge only, and the intent is said to be none, not made up.
  const none = said('about=express');
  assert.match(none, /INTENT: what is wanted[^\n]*: nothing found \(no issue or section of requirements names what was asked; none is assumed\)/);
  const missing = ask('about=NoSuchThingAnywhere');
  assert.equal(missing.items.length, 0);
});

test('a proposed change: the code changed, what is wanted of it and its history', () => {
  const was = readFileSync(join(dir, 'src/cart.ts'), 'utf8');
  write(dir, 'src/cart.ts', was.replace('a + b, 0', 'a + b, 0.0'));
  try {
    const r = ask('diff=working');
    assert.ok(part(r, 'knowledge').some(i => i.section === 'seeds' && i.dst === 'cartTotal'), JSON.stringify(r.items.map(i => [i.section, i.dst])));
    assert.deepEqual(keys(part(r, 'intent')), ['KAN-1', 'Shipping rules']);
    assert.ok(part(r, 'knowledge').some(i => i.section === 'entry points'), 'what the change reaches');
    assert.ok(part(r, 'history').length > 0);
  } finally { write(dir, 'src/cart.ts', was); }
});

test('a question about the past: the versions in force then, said to be history, and the code of a commit as it was', () => {
  const then = ask('about=KAN-1', 'at=2026-02-25');
  const issue = then.items.find(i => i.section === 'seeds' && i.dst === 'Free shipping threshold');
  assert.equal(issue.source.version, 1);
  assert.deepEqual(issue.memory, ['intent', 'history'], 'a version that is no longer the newest is how it was');
  const ac = then.items.find(i => i.section === 'sections of documents' && i.source.anchor === 'description-acceptance-criteria');
  assert.match(JSON.stringify(JSON.parse(run(dir, 'retrieve', 'evidence', `id=${ac.id}`, 'at=2026-02-25', 'format=json').stdout)), /An order of 41 ships free/);
  assert.equal(sections(then.items, 'changes the source recorded').length, 0, 'the change of March is not yet there');
  assert.match(said('about=KAN-1', 'at=2026-02-25'), /documents: 2 from acme\.atlassian\.net, as of 2026-02-25T00:00:00\.000Z \(by date\)/);
  // Before either document existed: nothing of them, and nothing in their place.
  const before = ask('about=cartTotal', 'at=2026-01-01');
  assert.ok(!before.items.some(i => i.source));
  // At the first commit: the code as it was, documents at that commit's date and said to be by date.
  const rev = ask('about=cartTotal', `rev=${first}`);
  assert.ok(rev.items.some(i => i.section === 'seeds' && i.dst === 'cartTotal'));
  assert.ok(!rev.items.some(i => i.rule === 'code.issue-key'), 'the line that names the issue was not written yet');
  assert.match(said('about=cartTotal', `rev=${first}`), /\(the commit's date: by date, not by commit\)/);
});

test('code another repository depends on: the dependency is part of what is known', () => {
  const r = ask('about=GET /api/cart/total');
  const outside = r.items.filter(i => i.other_repository);
  assert.ok(outside.length > 0, JSON.stringify(r.items.map(i => [i.section, i.dst])) + r.notes.join('|'));
  assert.ok(outside.every(i => i.memory.includes('knowledge')));
  assert.match(said('about=GET /api/cart/total'), /KNOWLEDGE:[\s\S]*other repositories[\s\S]*HISTORY:/);
});

test('within the budget each part keeps its share, and what is left out is counted; memory= gives only the parts asked for', () => {
  const small = run(dir, 'retrieve', 'memory', 'about=KAN-1', 'budget=500');
  assert.ok(small.stdout.length / 4 < 500 * 2.2, `about ${Math.round(small.stdout.length / 4)} tokens for a budget of 500`);
  assert.match(small.stdout, /INTENT:[^\n]*\(\d+ of \d+ shown\)\n\s+\S/);
  assert.match(small.stdout, /HISTORY:[^\n]*\(\d+ of \d+ shown\)\n\s+\S/, 'the history is not pushed out by the code');
  assert.match(small.stdout, /Not shown, to stay within 500 tokens:/);
  const j = JSON.parse(run(dir, 'retrieve', 'memory', 'about=KAN-1', 'budget=500', 'format=json').stdout);
  for (const m of ['intent', 'knowledge', 'history']) assert.ok(j.items.some(i => i.memory[0] === m), m);
  assert.ok(Object.values(j.not_shown).reduce((a, b) => a + b, 0) > 0);

  const only = ask('about=KAN-1', 'memory=intent,history');
  assert.ok(only.items.length > 0 && only.items.every(i => i.memory.includes('intent') || i.memory.includes('history')));
  assert.ok(!only.items.some(i => i.section === 'entry points'));
  // The same filter on any other request.
  const ctx = JSON.parse(run(dir, 'retrieve', 'context', 'symbols=cartTotal', 'memory=intent', 'format=json').stdout);
  assert.ok(ctx.items.length > 0 && ctx.items.every(i => i.memory.includes('intent')));
  const bad = run(dir, 'retrieve', 'memory', 'about=KAN-1', 'memory=plans');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /memory=plans is not a part of the memory: give intent, knowledge or history/);
});

test('what is not confirmed is left out of every part, and the MCP server gives the same memory as the command line', () => {
  const call = (args) => {
    const r = spawnSync(...command(['mcp']), { cwd: dir, encoding: 'utf8', env: env(), input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory', arguments: args } }) + '\n' });
    return JSON.parse(r.stdout.trim().split('\n').pop()).result.content[0].text;
  };
  // The two replies are made a moment apart, and a sync's age is given in whole minutes: the age is left out of the
  // comparison, which once fell on each side of the half minute on a slow machine.
  const ageless = (t) => t.trim().replace(/\((under a minute|\d+ min) ago\)/g, '(age)');
  assert.equal(ageless(call({ about: 'KAN-1' })), ageless(said('about=KAN-1')));
  const list = spawnSync(...command(['mcp']), { cwd: dir, encoding: 'utf8', env: env(), input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n' });
  const tool = JSON.parse(list.stdout.trim().split('\n').pop()).result.tools.find(t => t.name === 'memory');
  assert.ok(tool && /intent/.test(tool.description) && tool.inputSchema.properties.about && tool.inputSchema.properties.include_unconfirmed && tool.inputSchema.properties.memory);

  kh.prepare("DELETE FROM syncs WHERE scope = 'jira:project:KAN'").run();
  k.noteSync(kh, 'jira', 'jira:project:KAN', '2026-01-01T00:00:00.000Z', 'complete');
  kh.prepare("UPDATE syncs SET finished_at = '2026-01-01T00:00:00.000Z' WHERE scope = 'jira:project:KAN'").run();
  try {
    const r = ask('about=cartTotal');
    assert.ok(!r.items.some(i => i.source?.doc.startsWith('jira:')), 'no intent from a scope that is not current');
    assert.deepEqual(r.unconfirmed_left_out.documents, ['KAN-1']);
    assert.ok(r.items.some(i => i.source?.title === 'Shipping rules'), 'the page, whose scope is current, is still given');
    const byKey = ask('about=KAN-1');
    assert.ok(!byKey.items.some(i => i.source?.doc.startsWith('jira:')) && byKey.unconfirmed_left_out.documents.includes('KAN-1'));
    assert.ok(!sections(byKey.items, 'versions of documents').some(i => i.source.key === 'KAN-1'), 'nor its versions');
    const asked = ask('about=KAN-1', 'include_unconfirmed=true');
    assert.ok(asked.items.filter(i => i.source?.key === 'KAN-1').every(i => /last synced 2026-01-01/.test(i.source.unconfirmed)));
    assert.match(call({ about: 'KAN-1', include_unconfirmed: true }), /NOT CONFIRMED: jira:project:KAN: last synced 2026-01-01/);
  } finally {
    kh.prepare("DELETE FROM syncs WHERE scope = 'jira:project:KAN'").run();
    k.noteSync(kh, 'jira', 'jira:project:KAN', new Date().toISOString(), 'complete');
  }
});
