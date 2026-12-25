// The Jira and Confluence readers, over a stand-in for the MCP client that answers in the forms Atlassian's server was
// seen to answer in on a test site (spike/atlassian-mcp/RESULTS.md, "Reply formats seen"). The values are made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir, k, engine, JiraReader, ConfluenceReader, text;
const Site = 'https://brightleaf.atlassian.net', Tenant = 'brightleaf.atlassian.net';
const config = { tenant: Tenant, site: Site, scopes: [], sync: { auto: false, freshness_minutes: 60, timeout_seconds: 120 } };
const Acct = '712020:0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-readers-'));
  process.env.CONTEXUS_HOME = dir;
  k = await import('../dist/knowledge/db.js');
  engine = await import('../dist/knowledge/engine.js');
  ({ JiraReader } = await import('../dist/knowledge/jira.js'));
  ({ ConfluenceReader } = await import('../dist/knowledge/confluence.js'));
  text = await import('../dist/knowledge/text.js');
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in MCP client: `answer(tool, args)` gives the parsed JSON of the reply, or { error } for an error reply. */
function client(answer) {
  const calls = [];
  return {
    calls,
    call: async (tool, args) => {
      calls.push([tool, args]);
      const j = answer(tool, args);
      if (j === undefined) throw new Error(`the stand-in has no answer for ${tool} ${JSON.stringify(args)}`);
      const isError = j.error === true;
      return { isError, text: JSON.stringify(j), structured: null, json: j, status: isError ? j.statusCode : undefined };
    },
  };
}
const err = (statusCode, message) => ({ error: true, message, statusCode });
const minute = (ms) => { const d = new Date(ms); d.setUTCSeconds(0, 0); return d.toISOString().replace(/:00\.000Z$/, '+0000'); };

function jiraSite() {
  const s = {
    issues: new Map(),
    project: 'SHOP',
    changelog: new Map(),
    extraComments: new Map(),
  };
  s.answer = (tool, a) => {
    assert.equal(a.cloudId, Tenant);
    if (tool === 'searchJiraIssuesUsingJql') {
      if (!a.jql.includes(`"${s.project}"`)) return err(400, `JQL validation failed: The value 'X' does not exist for the field 'project'.`);
      const all = [...s.issues.values()].sort((x, y) => Number(x.id) - Number(y.id));
      const start = a.nextPageToken ? Number(a.nextPageToken.slice(1)) : 0;
      const page = all.slice(start, start + 2);
      const last = start + 2 >= all.length;
      return { data: { isLast: last, ...(last ? {} : { nextPageToken: `t${start + 2}` }), issues: page.map(i => ({ id: i.id, key: i.key, fields: { updated: i.updated } })) } };
    }
    if (tool === 'getJiraIssue') {
      assert.equal(a.view, 'full'); assert.equal(a.responseContentFormat, 'markdown');
      const i = s.issues.get(a.issueIdOrKey);
      if (!i) return err(404, `Issue "${a.issueIdOrKey}" not found`);
      return { data: { id: i.id, key: i.key, appliedContentFormat: i.html ? 'html' : 'markdown', fields: {
        summary: i.summary, description: i.description, updated: i.updated, created: i.updated, issuetype: { name: 'Story' }, status: { name: 'In Progress' },
        priority: { name: 'High' }, project: { key: 'SHOP' }, labels: ['pricing'], components: [], fixVersions: [],
        reporter: { accountId: Acct, displayName: 'Robin Tester' }, assignee: { displayName: 'Robin Tester' },
        comment: { total: (i.comments ?? []).length + (s.extraComments.get(i.id) ?? []).length, comments: (i.comments ?? []).map(c => ({ ...c, author: { accountId: Acct, displayName: 'Robin Tester' } })) } } } };
    }
    if (tool === 'listJiraIssueComments') {
      const i = s.issues.get(a.issueIdOrKey);
      const all = [...(i.comments ?? []), ...(s.extraComments.get(i.id) ?? [])];
      return { data: { startAt: a.startAt, total: all.length, isLast: true, comments: all.slice(a.startAt).map(c => ({ ...c, author: { displayName: 'Robin Tester' } })) } };
    }
    if (tool === 'listJiraIssueChangelogs') {
      const v = s.changelog.get(a.issueIdOrKey) ?? [];
      return { data: { startAt: a.startAt, total: v.length, isLast: true, values: v.slice(a.startAt) } };
    }
  };
  return s;
}

test('Jira: lists in pages, reads each issue with its comments and change log, keeps no person, and turns HTML into markdown', async () => {
  const db = k.open(join(dir, 'jira1.db'), Tenant, 'acct-r');
  const s = jiraSite();
  const old = minute(Date.now() - 3600_000);
  s.issues.set('10013', { id: '10013', key: 'SHOP-1', summary: 'Raise the bulk discount threshold', updated: old,
    description: 'Finance wants 150. Check word: SHOP1-ALDER\n\n## Rules\n\n\\[J-0001\\] From 1 March, not \\*before\\*.\n\n```ts\nconst re = /\\[x\\]/;\n```' });
  s.issues.set('10014', { id: '10014', key: 'SHOP-2', summary: 'Total doubles', updated: old, html: true,
    description: '<p>Doubles on <strong>tins</strong>.</p><table><tr><th>SKU</th><th>Qty</th></tr><tr><td>TEA-1</td><td>2</td></tr></table>',
    comments: [{ id: '10000', body: `<p><span data-type="mention" data-user-id="${Acct}">@Robin Tester</span> is this intended? SHOP2-C1-WREN</p>`, created: old }] });
  s.extraComments.set('10014', [{ id: '10001', body: '<p>No, left over. SHOP2-C2-LARK</p>', created: old, updated: minute(Date.now() - 1800_000) }]);
  s.issues.set('10015', { id: '10015', key: 'SHOP-3', summary: 'Remove item', updated: old, description: null });
  s.changelog.set('10013', [
    { id: '1', created: '2026-12-23T21:40:54.540-0600', author: { accountId: Acct, displayName: 'Robin Tester' }, items: [{ field: 'summary', fieldId: 'summary', fromString: 'Raise the threshold', toString: 'Raise the bulk discount threshold' }] },
    { id: '2', created: '2026-12-23T21:41:01.520-0600', items: [{ field: 'assignee', fieldId: 'assignee', from: null, to: Acct, fromString: null, toString: 'Robin Tester' }] },
    { id: '3', created: '2026-12-23T21:41:05.000-0600', items: [{ field: 'Product owner', fieldId: 'customfield_10050', from: Acct, to: null, fromString: 'Robin Tester', toString: null }] },
  ]);
  const mcp = client(s.answer);
  const [o] = await engine.syncScopes(db, new JiraReader(mcp, config), ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.deepEqual([o.outcome, o.listed, o.read, o.versions, o.removed], ['complete', 3, 3, 0, 0], o.problems.join('; '));
  assert.deepEqual(mcp.calls.filter(c => c[0] === 'searchJiraIssuesUsingJql').map(c => c[1].nextPageToken ?? null), [null, 't2']);

  const secs = (doc) => db.prepare('SELECT anchor, title, text FROM sections WHERE doc = ? ORDER BY ord').all(doc);
  const one = secs('jira:10013');
  assert.deepEqual(one.map(x => x.anchor), ['issue', 'description', 'description-rules', 'change-1', 'change-2', 'change-3']);
  assert.match(one[0].title, /^SHOP-1: Raise the bulk discount threshold$/);
  assert.match(one[0].text, /Type: Story\. Status: In Progress\. Priority: High\. Labels: pricing\./);
  assert.match(one[2].text, /\[J-0001\] From 1 March, not \*before\*\./, 'markdown escapes taken out');
  assert.match(one[2].text, /\/\\\[x\\\]\//, 'but not inside code');
  assert.match(one[3].text, /summary changed from "Raise the threshold" to "Raise the bulk discount threshold"/);
  assert.equal(one[4].text, 'assignee changed.');
  assert.equal(one[5].text, 'Product owner changed.', 'a field holding a person is known by its account-id value');

  const two = secs('jira:10014');
  assert.deepEqual(two.map(x => x.anchor), ['issue', 'description', 'comment-10000', 'comment-10001']);
  assert.match(two[1].text, /Doubles on \*\*tins\*\*\./);
  assert.match(two[1].text, /\| SKU \| Qty \|\n\| TEA-1 \| 2 \|/);
  assert.equal(two[2].text, '[person] is this intended? SHOP2-C1-WREN');
  assert.match(two[3].title, /^Comment of .*, edited /);
  assert.ok(mcp.calls.some(c => c[0] === 'listJiraIssueComments'), 'comments past those embedded are listed');

  const v = db.prepare("SELECT number, how, held, source_time FROM versions WHERE doc = 'jira:10013'").all();
  assert.deepEqual(v.map(r => [r.number, r.how, r.held]), [[1, 'observed', 1]]);
  const url = db.prepare("SELECT key, url FROM documents WHERE id = 'jira:10014'").get();
  assert.deepEqual([url.key, url.url], ['SHOP-2', `${Site}/browse/SHOP-2`]);
  db.close();
  const bytes = readFileSync(join(dir, 'jira1.db')).toString('latin1');
  for (const p of ['Robin', Acct, 'displayName']) assert.ok(!bytes.includes(p), `${p} is not kept`);
});

test('Jira: an issue is read again only when its updated minute changes or the last read was in that minute; the same text is not a new version', async () => {
  const db = k.open(join(dir, 'jira2.db'), Tenant, 'acct-r');
  const s = jiraSite();
  const old = minute(Date.now() - 3600_000), nowMin = minute(Date.now());
  s.issues.set('20001', { id: '20001', key: 'SHOP-1', summary: 'Old one', updated: old, description: 'A' });
  s.issues.set('20002', { id: '20002', key: 'SHOP-2', summary: 'Changed this minute', updated: nowMin, description: 'B1' });
  const mcp = client(s.answer);
  const c = new JiraReader(mcp, config);
  await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  const reads = () => mcp.calls.filter(x => x[0] === 'getJiraIssue').map(x => x[1].issueIdOrKey);
  assert.deepEqual(reads(), ['20001', '20002']);

  // Edited again within the same minute: Jira shows the same updated time; read again because the last read was in that minute.
  s.issues.get('20002').description = 'B2';
  mcp.calls.length = 0;
  const [o2] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.deepEqual(reads(), ['20002'], 'the issue last changed long ago is not read');
  assert.equal(o2.read, 1);
  assert.deepEqual(db.prepare("SELECT number FROM versions WHERE doc = 'jira:20002' ORDER BY number").all().map(r => r.number), [1, 2]);

  // Read again, nothing changed: no new version.
  mcp.calls.length = 0;
  const [o3] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o3.read, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'jira:20002'").get().n, 2);

  // A later minute: read, and a new version.
  s.issues.get('20001').updated = minute(Date.now() + 120_000); s.issues.get('20001').description = 'A2';
  mcp.calls.length = 0;
  await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.ok(reads().includes('20001'));
  assert.deepEqual(db.prepare("SELECT number FROM versions WHERE doc = 'jira:20001' ORDER BY number").all().map(r => r.number), [1, 2]);

  // Deleted: not found, and removed with its history.
  s.issues.delete('20001');
  const [o5] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o5.removed, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'jira:20001'").get().n, 0);

  // The project can no longer be seen: JQL says it does not exist, and nothing of it is kept.
  s.project = 'OTHER';
  const [o6] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o6.removed, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get().n, 0);
  db.close();
});

test('Jira: a failure that is not a clear "not there" removes nothing', async () => {
  const db = k.open(join(dir, 'jira3.db'), Tenant, 'acct-r');
  const s = jiraSite();
  s.issues.set('30001', { id: '30001', key: 'SHOP-1', summary: 'One', updated: minute(Date.now() - 3600_000), description: 'A' });
  s.issues.set('30002', { id: '30002', key: 'SHOP-2', summary: 'Two', updated: minute(Date.now() - 3600_000), description: 'B' });
  const c = new JiraReader(client(s.answer), config);
  await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  const hidden = s.issues.get('30002'); s.issues.delete('30002');
  const broken = client((tool, a) => (tool === 'getJiraIssue' && a.issueIdOrKey === '30002' ? err(500, 'Internal error') : s.answer(tool, a)));
  const [o] = await engine.syncScopes(db, new JiraReader(broken, config), ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o.outcome, 'partial');
  assert.equal(o.removed, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM documents WHERE id = 'jira:30002'").get().n, 1);
  s.issues.set('30002', hidden);
  db.close();
});

function confluenceSite() {
  const s = {
    spaces: new Map([['BSHOP', '229398']]),
    pages: new Map(),
  };
  s.answer = (tool, a) => {
    assert.equal(a.cloudId, Tenant);
    if (tool === 'listConfluenceSpaces') {
      const id = s.spaces.get(a.keys);
      return { data: { results: id ? [{ id, key: a.keys, name: 'Shop', authorId: Acct }] : [], _links: { base: `${Site}/wiki` } } };
    }
    if (tool === 'listConfluenceContent') {
      assert.equal(a.type, 'page');
      if (![...s.spaces.values()].includes(a.spaceId)) return err(404, 'listConfluenceContent failed: 404. Space not found.');
      const all = [...s.pages.values()].filter(p => p.status === 'current' && p.spaceId === a.spaceId);
      const start = a.cursor ? Number(a.cursor) : 0;
      const page = all.slice(start, start + 2);
      const next = start + 2 < all.length ? `/wiki/api/v2/agentic/content/list?limit=2&space-id=${a.spaceId}&type=page&cursor=${start + 2}` : undefined;
      return { data: { results: page.map(p => ({ id: p.id, type: 'page', title: p.title, status: p.status, spaceId: p.spaceId, snapshotToken: `v:${p.versions.length}` })), _links: { ...(next ? { next } : {}), base: `${Site}/wiki` } } };
    }
    const p = s.pages.get(a.contentId);
    if (!p) return err(404, `${tool} failed: 404. Details: {"errors":[{"status":404,"code":"NOT_FOUND","title":"No content found with id : ${a.contentId}"}]}`);
    if (tool === 'getConfluenceContent') {
      assert.equal(a.detail, 'full'); assert.equal(a.content_format, 'markdown');
      const v = p.versions.at(-1);
      return { data: { id: p.id, type: 'page', title: p.title, status: p.status, spaceId: p.spaceId, snapshotToken: `v:${p.versions.length}`, detail: 'full',
        body: { format: 'markdown', value: v.text, lossyConversion: true, lostFeatures: ['ac:structured-macro'] },
        metadata: { createdAt: p.versions[0].at, authorId: Acct, version: { number: p.versions.length, createdAt: v.at, author: { accountId: Acct, displayName: 'Robin Tester' }, message: '' } } } };
    }
    if (tool === 'listConfluenceContentVersions') {
      return { data: { results: p.versions.map((v, i) => ({ number: i + 1, message: '', createdAt: v.at, authorId: Acct, minorEdit: false })).reverse().slice(0, a.limit ?? 250), _links: {} } };
    }
    if (tool === 'getConfluenceContentVersion') {
      const v = p.versions[a.versionNumber - 1];
      return { data: { ok: true, version: { number: a.versionNumber, createdAt: v.at, authorId: Acct, collaborators: [Acct] }, body: { format: 'markdown', value: v.text } } };
    }
  };
  return s;
}

test('Confluence: lists a space by its cursor, reads the full text and the versions Confluence keeps, and removes a page put in the trash', async () => {
  const db = k.open(join(dir, 'conf1.db'), Tenant, 'acct-r');
  const s = confluenceSite();
  s.pages.set('98514', { id: '98514', title: 'Pricing rules', status: 'current', spaceId: '229398', versions: [
    { at: '2026-12-24T03:45:09.514Z', text: '## Bulk discount\n\nOver 100 get 10. PRICING-V1-OAK' },
    { at: '2026-12-24T03:45:12.000Z', text: '## Bulk discount\n\nOver 120 get 10. PRICING-V2-ASH' },
    { at: '2026-12-24T03:45:14.482Z', text: '## Bulk discount\n\nOver 150 get 10. PRICING-V3-ELM\n\n## Wholesale\n\nTins of twelve.' }] });
  s.pages.set('98544', { id: '98544', title: 'Cart service design', status: 'current', spaceId: '229398', versions: [
    { at: '2026-12-24T03:45:20.000Z', text: 'How the cart works. CARTDESIGN-FIR\n\n| Endpoint | Method |\n| --- | --- |\n| /cart | POST |\n\n## Background notes\n\n\\[C-0001/0300\\] Brightleaf sells tea.' }] });
  s.pages.set('65771', { id: '65771', title: 'Holiday promo 2026', status: 'current', spaceId: '229398', versions: [{ at: '2026-12-24T03:45:40.000Z', text: 'Promo. PROMO-PINE' }] });
  const mcp = client(s.answer);
  const c = new ConfluenceReader(mcp, config);
  const [o] = await engine.syncScopes(db, c, ['confluence:space:BSHOP'], ['confluence:space:BSHOP']);
  assert.deepEqual([o.outcome, o.listed, o.read, o.versions, o.not_held], ['complete', 3, 3, 2, 0], o.problems.join('; '));
  assert.deepEqual(mcp.calls.filter(x => x[0] === 'listConfluenceContent').map(x => x[1].cursor ?? null), [null, '2']);
  assert.ok(mcp.calls.filter(x => x[0] === 'getConfluenceContent').every(x => x[1].detail === 'full'), 'only the full text is asked for');

  const v = db.prepare("SELECT number, how, held FROM versions WHERE doc = 'confluence:98514' ORDER BY number").all().map(r => [r.number, r.how, r.held]);
  assert.deepEqual(v, [[1, 'recovered', 1], [2, 'recovered', 1], [3, 'observed', 1]]);
  const v1 = db.prepare("SELECT text FROM sections WHERE doc = 'confluence:98514' AND version = 1 AND anchor = 'bulk-discount'").get();
  assert.match(v1.text, /PRICING-V1-OAK/, 'version 1 is its own text');
  const d = db.prepare("SELECT title, url FROM documents WHERE id = 'confluence:98514'").get();
  assert.equal(d.title, 'Pricing rules', 'the current title stays after earlier versions are read');
  assert.equal(d.url, `${Site}/wiki/pages/viewpage.action?pageId=98514`);
  const cart = db.prepare("SELECT anchor, title, text FROM sections WHERE doc = 'confluence:98544' ORDER BY ord").all();
  assert.deepEqual(cart.map(x => x.anchor), ['page', 'background-notes']);
  assert.match(cart[0].text, /\| \/cart \| POST \|/);
  assert.match(cart[1].text, /^\[C-0001\/0300\] Brightleaf sells tea\.$/);

  // Nothing changed: only the list is read.
  mcp.calls.length = 0;
  const [o2] = await engine.syncScopes(db, c, ['confluence:space:BSHOP'], ['confluence:space:BSHOP']);
  assert.equal(o2.read, 0);
  assert.deepEqual([...new Set(mcp.calls.map(x => x[0]))], ['listConfluenceContent']);

  // Put in the trash: no longer listed; read, it says trashed; removed with its history. Then purged: not found.
  s.pages.get('98514').status = 'trashed';
  const [o3] = await engine.syncScopes(db, c, ['confluence:space:BSHOP'], ['confluence:space:BSHOP']);
  assert.equal(o3.removed, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'confluence:98514'").get().n, 0);
  s.pages.delete('65771');
  const [o4] = await engine.syncScopes(db, c, ['confluence:space:BSHOP'], ['confluence:space:BSHOP']);
  assert.equal(o4.removed, 1);
  assert.deepEqual(db.prepare('SELECT id FROM documents ORDER BY id').all().map(r => r.id), ['confluence:98544']);
  db.close();
  const bytes = readFileSync(join(dir, 'conf1.db')).toString('latin1');
  for (const p of ['Robin', Acct, 'PRICING-V1-OAK', 'PROMO-PINE']) assert.ok(!bytes.includes(p), `${p} is not in the file`);
});

test('Confluence: one page as a scope, and a space that cannot be seen takes its pages with it', async () => {
  const db = k.open(join(dir, 'conf2.db'), Tenant, 'acct-r');
  const s = confluenceSite();
  s.pages.set('98567', { id: '98567', title: 'Cart API: remove item', status: 'current', spaceId: '229398', versions: [{ at: '2026-12-24T03:45:32.752Z', text: 'DELETE /cart/:sku. CARTAPI-YEW' }] });
  const c = new ConfluenceReader(client(s.answer), config);
  const scopes = ['confluence:page:98567', 'confluence:space:BSHOP'];
  const out = await engine.syncScopes(db, c, ['confluence:page:98567'], scopes);
  assert.deepEqual([out[0].outcome, out[0].listed, out[0].read], ['complete', 1, 1]);
  await engine.syncScopes(db, c, ['confluence:space:BSHOP'], scopes);
  assert.deepEqual(db.prepare("SELECT scope FROM doc_scopes WHERE doc = 'confluence:98567' ORDER BY scope").all().map(r => r.scope), ['confluence:page:98567', 'confluence:space:BSHOP'], 'held by both, kept once');
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'confluence:98567'").get().n, 1);
  s.spaces.clear();
  const c2 = new ConfluenceReader(client(s.answer), config);
  const [o] = await engine.syncScopes(db, c2, ['confluence:space:BSHOP'], ['confluence:space:BSHOP']);
  assert.equal(o.removed, 1);
  assert.match(o.problems[0], /cannot be read by this identity \(not-readable\)/);
  db.close();
});

test('text: HTML from Atlassian becomes markdown, words kept, mentions and tags gone', () => {
  const md = text.htmlToMarkdown('<h2>Steps</h2><ol><li>Add &amp; remove</li><li>See <code>total()</code></li></ol>'
    + '<pre><code class="language-ts">if (a &lt; b) {}</code></pre><div data-type="panel-info"><p>Note this.</p></div>'
    + `<p><a href="${Site}/jira/people/${Acct}">Robin</a> and <a href="https://example.com/x">the doc</a></p>`);
  assert.equal(md, '## Steps\n\n- Add & remove\n- See `total()`\n\n```ts\nif (a < b) {}\n```\n\nNote this.\n\n[person] and the doc (https://example.com/x)');
  assert.deepEqual(text.sections('intro\n## A\none\n## A\ntwo\n```\n## not a heading\n```', 'top', 'T', 'p-').map(s => s.anchor), ['top', 'p-a', 'p-a-2']);
});
