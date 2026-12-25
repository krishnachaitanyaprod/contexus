// What .ctx/sources.json may choose, and that nothing wider is ever read: a Jira project, issues named by key, a JQL
// filter; a Confluence space, a page by id or address, a page with the pages under it. Overlapping choices hold a
// document once; a choice taken out takes its documents with it, except those another choice still holds.
// The stand-in answers in the forms seen on the test site; the two replies never seen there (the pages under a page,
// an issue's web links) are in the form Atlassian's own interfaces give. Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir, k, engine, overlay, JiraReader, ConfluenceReader;
const Site = 'https://brightleaf.atlassian.net', Tenant = 'brightleaf.atlassian.net';
const config = (more = {}) => ({ tenant: Tenant, site: Site, scopes: [], sync: { auto: false, freshness_minutes: 60, timeout_seconds: 120 }, ...more });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-scopes-'));
  process.env.CONTEXUS_HOME = dir;
  k = await import('../dist/knowledge/db.js');
  engine = await import('../dist/knowledge/engine.js');
  overlay = await import('../dist/knowledge/overlay.js');
  ({ JiraReader } = await import('../dist/knowledge/jira.js'));
  ({ ConfluenceReader } = await import('../dist/knowledge/confluence.js'));
});
after(() => rmSync(dir, { recursive: true, force: true }));

function client(answer) {
  const calls = [];
  return { calls, call: async (tool, args) => {
    calls.push([tool, args]);
    const j = answer(tool, args);
    if (j === undefined) throw new Error(`the stand-in has no answer for ${tool} ${JSON.stringify(args)}`);
    const isError = j.error === true;
    return { isError, text: JSON.stringify(j), structured: null, json: j, status: isError ? j.statusCode : undefined };
  } };
}
const err = (statusCode, message) => ({ error: true, message, statusCode });
const Old = '2026-11-01T10:00:00.000+0000';

/** A Jira site with two projects. JQL is answered for the three forms the tests ask; anything else is a JQL error. */
function jira() {
  const s = { issues: new Map(), links: new Map(), jql: [] };
  const add = (id, key, labels = []) => s.issues.set(id, { id, key, project: key.split('-')[0], labels, updated: Old, summary: `Issue ${key}`, description: `Text of ${key}. CHECK-${key}` });
  add('101', 'SHOP-1', ['pricing']); add('102', 'SHOP-2'); add('103', 'SHOP-3', ['pricing']); add('201', 'OPS-1', ['pricing']); add('202', 'OPS-2');
  const find = (jql) => {
    const all = [...s.issues.values()];
    const m = /^\((.*)\) ORDER BY id ASC$/s.exec(jql);
    const q = m ? m[1] : /^(.*) ORDER BY id ASC$/s.exec(jql)?.[1];
    if (q === 'labels = pricing') return all.filter(i => i.labels.includes('pricing'));
    if (q === 'project = SHOP AND labels = pricing') return all.filter(i => i.project === 'SHOP' && i.labels.includes('pricing'));
    const p = /^project = "([A-Z]+)"$/.exec(q ?? '')?.[1];
    if (p) return all.some(i => i.project === p) ? all.filter(i => i.project === p) : err(400, `JQL validation failed: The value '${p}' does not exist for the field 'project'.`);
    return err(400, `JQL validation failed: Error in the JQL Query: Expecting operator but got '${(q ?? '').split(' ')[1]}'.`);
  };
  s.answer = (tool, a) => {
    if (tool === 'searchJiraIssuesUsingJql') {
      s.jql.push(a.jql);
      const found = find(a.jql);
      if (!Array.isArray(found)) return found;
      return { data: { isLast: true, issues: found.sort((x, y) => Number(x.id) - Number(y.id)).map(i => ({ id: i.id, key: i.key, fields: { updated: i.updated } })) } };
    }
    if (tool === 'getJiraIssue') {
      const i = s.issues.get(a.issueIdOrKey) ?? [...s.issues.values()].find(x => x.key === a.issueIdOrKey || x.was === a.issueIdOrKey);
      if (!i) return err(404, `Issue "${a.issueIdOrKey}" not found`);
      return { data: { id: i.id, key: i.key, appliedContentFormat: 'markdown', fields: { summary: i.summary, description: i.description, updated: i.updated, created: Old,
        issuetype: { name: 'Story' }, status: { name: 'To Do' }, project: { key: i.project }, labels: i.labels, components: [], fixVersions: [], comment: { total: 0, comments: [] } } } };
    }
    if (tool === 'listJiraIssueChangelogs') return { data: { startAt: 0, total: 0, isLast: true, values: [] } };
    if (tool === 'listJiraIssueRemoteIssueLinks') return s.links.get(a.issueIdOrKey) ?? { data: [] };
  };
  return s;
}

function confluence() {
  const s = { pages: new Map(), under: new Map(), descendants: null };
  const add = (id, title) => s.pages.set(id, { id, title, text: `Text of ${title}. CHECK-PAGE-${id}`, at: '2026-11-01T10:00:00.000Z' });
  add('500', 'Pricing'); add('501', 'Pricing: bulk'); add('502', 'Pricing: wholesale'); add('503', 'Pricing: wholesale tins'); add('900', 'Unrelated');
  s.under.set('500', [{ id: '501', type: 'page', status: 'current' }, { id: '502', type: 'page', status: 'current' }, { id: '777', type: 'folder', status: 'current' },
    { id: '503', type: 'page', status: 'current' }, { id: '504', type: 'page', status: 'trashed' }]);
  s.answer = (tool, a) => {
    if (tool === 'listConfluenceSpaces') return { data: { results: [{ id: '42', key: 'BSHOP' }] } };
    if (tool === 'listConfluenceContent') return { data: { results: [...s.pages.values()].map(p => ({ id: p.id, title: p.title, status: 'current', spaceId: '42', snapshotToken: 'v:1' })), _links: {} } };
    if (tool === 'listConfluenceContentVersions') { const p = s.pages.get(a.contentId); return p ? { data: { results: [{ number: 1, createdAt: p.at }], _links: {} } } : err(404, 'Not found'); }
    if (tool === 'getConfluenceContent') { const p = s.pages.get(a.contentId); return p ? { data: { id: p.id, title: p.title, status: 'current', body: { format: 'markdown', value: p.text }, metadata: { version: { number: 1, createdAt: p.at } } } } : err(404, 'Not found'); }
    if (tool === 'getConfluenceContentDescendants') {
      if (s.descendants) return s.descendants;
      const all = s.under.get(a.contentId);
      if (!all) return err(404, 'Not found');
      const start = a.cursor ? Number(a.cursor) : 0;
      return { data: { results: all.slice(start, start + 2), _links: start + 2 < all.length ? { next: `/wiki/api/v2/pages/${a.contentId}/descendants?cursor=${start + 2}` } : {} } };
    }
  };
  return s;
}
const ids = (db) => db.prepare("SELECT id, scope FROM documents WHERE state = 'visible' ORDER BY id").all().map(r => `${r.id} in ${r.scope}`);

test('sources.json: every kind of choice becomes one scope, written twice it is one, and an entry that is not a choice is an error', () => {
  const root = mkdtempSync(join(dir, 'repo-'));
  mkdirSync(join(root, '.ctx'));
  const put = (a) => writeFileSync(join(root, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, ...a } }));
  put({ jira: { projects: ['shop'], issues: ['ops-1', 'OPS-1'], jql: ['labels  =  pricing'], web_links: true },
    confluence: { spaces: ['BSHOP'], pages: ['900', 900, `${Site}/wiki/spaces/BSHOP/pages/501/Pricing+bulk`, `${Site}/wiki/pages/viewpage.action?pageId=502`,
      { id: '500', children: true }, '500', { url: `${Site}/wiki/spaces/BSHOP/pages/503/Tins`, children: false }] } });
  const c = overlay.config(root);
  assert.deepEqual(c.scopes, ['jira:project:SHOP', 'jira:jql:labels = pricing', 'jira:issue:OPS-1', 'confluence:space:BSHOP', 'confluence:page:900', 'confluence:page:501', 'confluence:page:502',
    'confluence:tree:500', 'confluence:page:503']);
  assert.equal(c.webLinks, true);
  put({ jira: { projects: ['SHOP'] } });
  assert.equal(overlay.config(root).webLinks, false, 'web links are read only when asked for');
  for (const [a, why] of [
    [{ jira: { issues: ['SHOP'] } }, /"SHOP" is not an issue key/],
    // A setting that is not known was passed over in preview.4: the sync then read nothing and said nothing.
    [{ jira: { project: ['SHOP'] } }, /atlassian\.jira\.project is not a setting \(did you mean "projects"\?\); atlassian\.jira takes: projects, issues, jql, web_links/],
    [{ confluence: { space: ['BSHOP'] } }, /atlassian\.confluence\.space is not a setting \(did you mean "spaces"\?\)/],
    [{ confluense: { spaces: ['BSHOP'] } }, /atlassian\.confluense is not a setting \(did you mean "confluence"\?\)/],
    [{ jira: ['SHOP'] }, /atlassian\.jira is not a group of settings/],
    [{ jira: { projects: ['SHOP', 7] } }, /atlassian\.jira\.projects: 7 is not a project key such as SHOP/],
    [{ jira: { projects: 'SHOP' } }, /atlassian\.jira\.projects is not a list/],
    [{ confluence: { spaces: [''] } }, /atlassian\.confluence\.spaces: "" is not a space key/],
    [{ sync: { auto: 'yes' } }, /atlassian\.sync\.auto is true or false/],
    [{ sync: { freshness_minutes: '5' } }, /atlassian\.sync\.freshness_minutes: "5" is not a number above 0/],
    [{ sync: { freshnes_minutes: 5 } }, /atlassian\.sync\.freshnes_minutes is not a setting \(did you mean "freshness_minutes"\?\)/],
    [{ jira: { issues: 'SHOP-1' } }, /issues is not a list/],
    [{ jira: { jql: ['project = SHOP order by created'] } }, /has an ORDER BY/],
    [{ jira: { jql: [''] } }, /is not a JQL filter/],
    [{ jira: { web_links: 'yes' } }, /web_links is true or false/],
    [{ confluence: { pages: ['https://other.atlassian.net/wiki/spaces/X/pages/5/T'] } }, /is not a page of brightleaf\.atlassian\.net/],
    [{ confluence: { pages: [`${Site}/wiki/x/AbCd`] } }, /does not hold a page id.*not a short link/],
    [{ confluence: { pages: ['Pricing'] } }, /is not a page id or a page's address/],
    [{ confluence: { pages: [{ id: '5', children: 'all' }] } }, /"children" is true or false/],
  ]) { put(a); assert.throws(() => overlay.config(root), why); }
});

test('Jira: issues named by key and a JQL filter read exactly what they name; the filter is sent as written, in brackets', async () => {
  const db = k.open(join(dir, 'j1', 'knowledge.db'), Tenant, 'acct-s');
  const s = jira();
  const mcp = client(s.answer);
  const scopes = ['jira:issue:OPS-2', 'jira:jql:project = SHOP AND labels = pricing'];
  const out = await engine.syncScopes(db, new JiraReader(mcp, config()), scopes, scopes);
  assert.deepEqual(out.map(o => [o.outcome, o.listed, o.read]), [['complete', 1, 1], ['complete', 2, 2]], out.flatMap(o => o.problems).join('; '));
  assert.deepEqual(ids(db), ['jira:101 in jira:jql:project = SHOP AND labels = pricing', 'jira:103 in jira:jql:project = SHOP AND labels = pricing', 'jira:202 in jira:issue:OPS-2']);
  assert.deepEqual(s.jql, ['(project = SHOP AND labels = pricing) ORDER BY id ASC']);
  assert.ok(!mcp.calls.some(c => c[0] === 'listJiraIssueRemoteIssueLinks'), 'web links are not asked for unless configured');
  const read = mcp.calls.filter(c => c[0] === 'getJiraIssue').map(c => c[1].issueIdOrKey);
  assert.deepEqual([...new Set(read)].sort(), ['101', '103', '202', 'OPS-2'], 'no issue outside the choice was asked for');

  // An issue leaves the filter: asked about by itself, it is still there but in no chosen scope, and is removed.
  s.issues.get('103').labels = [];
  const [, o2] = await engine.syncScopes(db, new JiraReader(mcp, config()), scopes, scopes);
  assert.equal(o2.removed, 1);
  assert.ok(!ids(db).some(x => x.startsWith('jira:103')));

  // A filter Jira cannot read is a failed listing: nothing is removed, and the sync says what Jira said.
  const bad = ['jira:issue:OPS-2', 'jira:jql:labels pricing'];
  db.prepare("UPDATE documents SET scope = 'jira:jql:labels pricing' WHERE id = 'jira:101'").run();
  const [, o3] = await engine.syncScopes(db, new JiraReader(mcp, config()), bad, bad);
  assert.equal(o3.outcome, 'partial');
  assert.match(o3.problems.join(), /Atlassian answered 400: JQL validation failed: Error in the JQL Query/);
  assert.ok(ids(db).some(x => x.startsWith('jira:101')), 'kept');

  // The issue named by key is moved to another project: its key now answers with another key, so it is no longer the one chosen.
  Object.assign(s.issues.get('202'), { key: 'SHOP-9', was: 'OPS-2', project: 'SHOP' });
  const [o4] = await engine.syncScopes(db, new JiraReader(mcp, config()), ['jira:issue:OPS-2'], bad);
  assert.equal(o4.removed, 1);
  assert.match(o4.problems.join(), /cannot be read by this identity/);
  // And one deleted: gone with its history.
  db.close();
});

test('overlapping choices hold a document once, under the first that lists it; taking a choice out keeps what another still holds, history included', async () => {
  const db = k.open(join(dir, 'j2', 'knowledge.db'), Tenant, 'acct-s');
  const s = jira();
  const mcp = client(s.answer);
  const all = ['jira:project:SHOP', 'jira:issue:SHOP-2', 'jira:jql:labels = pricing'];
  const reader = () => new JiraReader(mcp, config());
  await engine.syncScopes(db, reader(), all, all);
  assert.deepEqual(ids(db), ['jira:101 in jira:project:SHOP', 'jira:102 in jira:project:SHOP', 'jira:103 in jira:project:SHOP', 'jira:201 in jira:jql:labels = pricing']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM versions').get().n, 4, 'each read once');
  // Again, nothing changed: an overlap is not read again each time.
  mcp.calls.length = 0;
  const again = await engine.syncScopes(db, reader(), all, all);
  assert.deepEqual(again.map(o => o.read), [0, 0, 0]);
  assert.ok(!mcp.calls.some(c => c[0] === 'getJiraIssue' && /^\d+$/.test(c[1].issueIdOrKey)), 'no issue read again');

  // SHOP-2 gets a second version, then the project is taken out of the choices: SHOP-2 (by key) and the pricing issues
  // (by filter) stay, with both versions of SHOP-2; SHOP-3 has lost its label and goes.
  Object.assign(s.issues.get('102'), { updated: '2026-11-02T10:00:00.000+0000', description: 'Second text. CHECK-SHOP-2-B' });
  await engine.syncScopes(db, reader(), all, all);
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'jira:102'").get().n, 2);
  s.issues.get('103').labels = [];
  const left = ['jira:issue:SHOP-2', 'jira:jql:labels = pricing'];
  const after = await engine.syncScopes(db, reader(), left, left);
  assert.equal(after.reduce((n, o) => n + o.removed, 0) + engine.dropUnconfigured(db, left), 1, 'only SHOP-3, which no choice holds any more');
  assert.deepEqual(ids(db), ['jira:101 in jira:jql:labels = pricing', 'jira:102 in jira:issue:SHOP-2', 'jira:201 in jira:jql:labels = pricing']);
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'jira:102' AND held = 1").get().n, 2, 'its history came with it');
  assert.equal(db.prepare("SELECT count(*) AS n FROM sections WHERE text LIKE '%CHECK-SHOP-3%'").get().n, 0);
  db.close();
});

test('Jira web links, when asked for, are kept as the issue\'s own section; a reply with none gives no section', async () => {
  const db = k.open(join(dir, 'j3', 'knowledge.db'), Tenant, 'acct-s');
  const s = jira();
  s.links.set('101', { data: [{ id: 10000, application: { type: 'com.atlassian.confluence', name: 'Confluence' }, relationship: 'Wiki Page', object: { url: `${Site}/wiki/pages/viewpage.action?pageId=500`, title: 'Pricing' } },
    { id: 10001, object: { url: 'https://example.com/spec', title: 'Spec' } }] });
  const mcp = client(s.answer);
  await engine.syncScopes(db, new JiraReader(mcp, config({ webLinks: true })), ['jira:project:SHOP'], ['jira:project:SHOP']);
  const sec = db.prepare("SELECT anchor, text FROM sections WHERE doc = 'jira:101' AND anchor = 'web-links'").get();
  assert.equal(sec.text, `- Pricing: ${Site}/wiki/pages/viewpage.action?pageId=500\n- Spec: https://example.com/spec`, 'in the order of their addresses, so the same links read twice are the same text');
  assert.equal(db.prepare("SELECT count(*) AS n FROM sections WHERE doc = 'jira:102' AND anchor = 'web-links'").get().n, 0);
  assert.ok(db.prepare("SELECT 1 FROM k_refs WHERE doc = 'jira:101' AND kind = 'page' AND ref = 'brightleaf.atlassian.net/500'").get(), 'the linked page is a reference of the issue');
  db.close();
});

test('Confluence: a page with the pages under it reads those pages and nothing else of the space; a reply in another form removes nothing', async () => {
  const db = k.open(join(dir, 'c1', 'knowledge.db'), Tenant, 'acct-s');
  const s = confluence();
  const mcp = client(s.answer);
  const scopes = ['confluence:tree:500'];
  const [o] = await engine.syncScopes(db, new ConfluenceReader(mcp, config()), scopes, scopes);
  assert.deepEqual([o.outcome, o.listed, o.read], ['complete', 4, 4], o.problems.join('; '));
  assert.deepEqual(ids(db).map(x => x.split(' ')[0]), ['confluence:500', 'confluence:501', 'confluence:502', 'confluence:503'], 'the page and the pages under it; not the folder, the trashed page or page 900');
  assert.deepEqual(mcp.calls.filter(c => c[0] === 'getConfluenceContentDescendants').map(c => c[1].cursor ?? null), [null, '2', '4']);
  assert.ok(!mcp.calls.some(c => c[0] === 'listConfluenceContent'), 'the space is never listed');
  assert.ok(!mcp.calls.some(c => c[1].contentId === '900'), 'a page outside the tree is never asked for');

  // A page moved out from under the page: still readable, but in no chosen scope, so removed.
  s.under.set('500', s.under.get('500').filter(p => p.id !== '503'));
  const [o2] = await engine.syncScopes(db, new ConfluenceReader(mcp, config()), scopes, scopes);
  assert.equal(o2.removed, 1);
  assert.ok(!ids(db).some(x => x.startsWith('confluence:503')));

  // The reply comes in a form not expected: the listing fails, and nothing is removed.
  s.descendants = { data: { items: [] } };
  const [o3] = await engine.syncScopes(db, new ConfluenceReader(mcp, config()), scopes, scopes);
  assert.equal(o3.outcome, 'partial');
  assert.match(o3.problems.join(), /was not a list of the pages under the page/);
  assert.equal(ids(db).length, 3);
  s.descendants = null;

  // The page itself can no longer be read: everything kept under the scope goes.
  s.pages.delete('500');
  const [o4] = await engine.syncScopes(db, new ConfluenceReader(mcp, config()), scopes, scopes);
  assert.equal(o4.removed, 3);
  assert.equal(ids(db).length, 0);
  db.close();
});

test('Confluence: a page chosen alone and also inside a chosen space is held once, and stays when the space is taken out', async () => {
  const db = k.open(join(dir, 'c2', 'knowledge.db'), Tenant, 'acct-s');
  const s = confluence();
  const mcp = client(s.answer);
  const all = ['confluence:space:BSHOP', 'confluence:page:900'];
  await engine.syncScopes(db, new ConfluenceReader(mcp, config()), all, all);
  assert.equal(ids(db).length, 5);
  assert.ok(ids(db).includes('confluence:900 in confluence:space:BSHOP'));
  const left = ['confluence:page:900'];
  await engine.syncScopes(db, new ConfluenceReader(mcp, config()), left, left);
  assert.equal(engine.dropUnconfigured(db, left), 4);
  assert.deepEqual(ids(db), ['confluence:900 in confluence:page:900']);
  db.close();
});
