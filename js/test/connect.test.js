// Signing in, renewing, the read-only MCP client and the sync engine, against a stand-in for Atlassian's
// authorization server and MCP server on this machine. No request leaves the machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, statSync, existsSync, readdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
// CONTEXUS_TEST_COMMAND=<an installed contexus or contexus-dotnet> runs every command of this file through that
// program instead of this checkout's: the install check uses it for the NuGet tool.
const command = (args) => process.env.CONTEXUS_TEST_COMMAND ? [process.env.CONTEXUS_TEST_COMMAND, args] : [process.execPath, [bin, ...args]];
const Site = 'https://brightleaf.atlassian.net', Tenant = 'brightleaf.atlassian.net';
const Account = '712020:robin-tester-account';
let homeDir, repo, base, srv, auth, mcpMod, engine, k, home;

// --- the stand-in ---------------------------------------------------------------
const fake = {
  registrations: [], authorizations: [], codes: new Map(), refresh: new Map(), access: new Map(), refreshes: 0, revoked: [],
  expiresIn: 3600, grantScope: null, tools: [], args: [], lists: [], notReadOnly: new Set(), reply: null, fail429: new Set(), sub: Account,
};
const jwt = (sub) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub, iat: 1 })).toString('base64url')}.${randomBytes(8).toString('base64url')}`;
function issue(scope) {
  const a = jwt(fake.sub), r = randomBytes(16).toString('hex');
  fake.access.set(a, Date.now() + fake.expiresIn * 1000);
  fake.refresh.set(r, true);
  return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: fake.expiresIn, scope: fake.grantScope ?? scope };
}
const body = (req) => new Promise(r => { let s = ''; req.on('data', d => { s += d; }); req.on('end', () => r(s)); });
const send = (res, status, j, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(j)); };

async function handle(req, res) {
  const u = new URL(req.url, base);
  if (u.pathname === '/.well-known/oauth-protected-resource/v2/mcp') return send(res, 200, { resource: `${base}/v2/mcp`, authorization_servers: [`${base}/as`] });
  if (u.pathname === '/.well-known/oauth-authorization-server/as') return send(res, 200, {
    issuer: `${base}/as`, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
    revocation_endpoint: `${base}/revoke`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post'] });
  if (u.pathname === '/register') { const j = JSON.parse(await body(req)); fake.registrations.push(j); return send(res, 201, { ...j, client_id: `client-${fake.registrations.length}`, client_secret: 'SECRET-THAT-MUST-NOT-BE-KEPT' }); }
  if (u.pathname === '/authorize') {
    const p = Object.fromEntries(u.searchParams);
    fake.authorizations.push(p);
    const code = randomBytes(8).toString('hex');
    fake.codes.set(code, p);
    res.writeHead(302, { location: `${p.redirect_uri}?code=${code}&state=${p.state}` }); return res.end();
  }
  if (u.pathname === '/token') {
    const p = Object.fromEntries(new URLSearchParams(await body(req)));
    if (p.grant_type === 'authorization_code') {
      const a = fake.codes.get(p.code);
      if (!a || createHash('sha256').update(p.code_verifier).digest('base64url') !== a.code_challenge) return send(res, 400, { error: 'invalid_grant' });
      fake.codes.delete(p.code);
      return send(res, 200, issue(a.scope));
    }
    if (p.grant_type === 'refresh_token') {
      fake.refreshes++;
      if (fake.refreshFail?.length) { const f = fake.refreshFail.shift(); return f.html ? (res.writeHead(f.status, { 'content-type': 'text/html' }), res.end('<html>Bad gateway</html>')) : send(res, f.status, { error: f.error }); }
      if (fake.refreshError) return send(res, 400, { error: fake.refreshError, error_description: 'Incorrect request parameters' });
      if (!fake.refresh.get(p.refresh_token)) return send(res, 400, { error: 'invalid_grant', error_description: 'refresh token is not valid' });
      fake.refresh.set(p.refresh_token, false); // rotation: each refresh token is good once
      return send(res, 200, issue('read:jira:agent-interface offline_access'));
    }
  }
  if (u.pathname === '/revoke') { const p = Object.fromEntries(new URLSearchParams(await body(req))); fake.revoked.push(p.token); fake.refresh.set(p.token, false); res.writeHead(200); return res.end(); }
  if (u.pathname === '/v2/mcp') {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!fake.access.has(token) || fake.access.get(token) < Date.now()) return send(res, 401, { error: 'invalid_token' });
    const m = JSON.parse(await body(req));
    if (!('id' in m)) { res.writeHead(202); return res.end(); }
    if (m.method === 'initialize') return send(res, 200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'stand-in' }, capabilities: {} } }, { 'mcp-session-id': 's1' });
    if (m.method === 'tools/list') {
      fake.lists.push(u.search);
      const names = ['searchJiraIssuesUsingJql', 'getJiraIssue', 'listJiraIssueComments', 'listJiraIssueChangelogs', 'listConfluenceSpaces', 'listConfluenceContent',
        'getConfluenceContent', 'listConfluenceContentVersions', 'getConfluenceContentVersion', 'createJiraIssue'];
      return send(res, 200, { jsonrpc: '2.0', id: m.id, result: { tools: names.map(name => ({ name, annotations: { readOnlyHint: !name.startsWith('create') && !fake.notReadOnly.has(name) } })) } });
    }
    if (m.method === 'tools/call') {
      fake.tools.push(m.params.name);
      fake.args.push(m.params.arguments);
      if (fake.reply) { const r = fake.reply(m.params.name, m.params.arguments); if (r) return send(res, 200, { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(r.body) }], isError: r.isError === true } }); }
      if (fake.fail429.has(m.params.name)) { fake.fail429.delete(m.params.name); return send(res, 429, { error: 'slow down' }, { 'retry-after': '0' }); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `called ${m.params.name}` }] } })}\n\n`);
    }
  }
  send(res, 404, { error: 'not here' });
}

let diskEncryption = 'on';
const env = () => ({ ...process.env, CONTEXUS_DISK_ENCRYPTION: diskEncryption, CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: `${base}/v2/mcp`, CONTEXUS_NO_BROWSER: '1', CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', CONTEXUS_RENEW_PAUSE_MS: '20' });
/** Everything any command of this file printed, to be searched for tokens at the end. */
const printed = [];
const run = (...args) => { const r = spawnSync(...command(args), { cwd: repo, encoding: 'utf8', env: env() }); printed.push(r.stdout, r.stderr); return r; };

/** Runs `sources sign-in` and plays the person: opens the address it prints, which the stand-in sends back to localhost. */
function runAsync(...args) {
  return new Promise((done) => {
    const p = spawn(...command(args), { cwd: repo, env: env() });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; }); p.stderr.on('data', d => { stderr += d; });
    p.on('close', status => { printed.push(stdout, stderr); done({ status, stdout, stderr }); });
  });
}
function signIn(port) {
  return new Promise((done) => {
    const p = spawn(...command(['sources', 'sign-in', '--port', String(port)]), { cwd: repo, env: env() });
    let out = '', err = '', opened = false;
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => {
      err += d;
      const m = err.match(/(http:\/\/127\.0\.0\.1:\d+\/authorize\?\S+)/);
      if (m && !opened) { opened = true; fetch(m[1]).catch(() => {}); }
    });
    p.on('close', status => { printed.push(out, err); done({ status, out, err }); });
  });
}

before(async () => {
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-connect-home-'));
  repo = mkdtempSync(join(tmpdir(), 'ctx-connect-repo-'));
  spawnSync('git', ['init', '-q'], { cwd: repo });
  mkdirSync(join(repo, '.ctx'));
  writeFileSync(join(repo, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['SHOP'] }, confluence: { spaces: ['BSHOP'] } } }));
  srv = createServer((q, s) => { handle(q, s).catch(e => send(s, 500, { error: String(e) })); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(process.env, { CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: `${base}/v2/mcp`, CONTEXUS_NO_BROWSER: '1' });
  auth = await import('../dist/knowledge/auth.js');
  mcpMod = await import('../dist/knowledge/mcp.js');
  engine = await import('../dist/knowledge/engine.js');
  k = await import('../dist/knowledge/db.js');
  home = await import('../dist/knowledge/home.js');
});
after(() => { srv?.close(); rmSync(homeDir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); });

const port = () => 34000 + Math.floor(Math.random() * 2000);

test('sign-in registers a public client, uses PKCE, asks to read only, and keeps no secret, no name and nothing in the repository', async () => {
  const r = await signIn(port());
  assert.equal(r.status, 0, r.err + r.out);
  const reg = fake.registrations.at(-1);
  assert.equal(reg.token_endpoint_auth_method, 'none');
  assert.match(reg.redirect_uris[0], /^http:\/\/localhost:\d+\/callback$/);
  const a = fake.authorizations.at(-1);
  assert.equal(a.code_challenge_method, 'S256');
  assert.deepEqual(a.scope.split(' ').sort(), ['offline_access', 'read:confluence:agent-interface', 'read:jira:agent-interface', 'search:confluence:agent-interface', 'search:jira:agent-interface']);
  assert.ok(!/write|delete|manage|twg|rovo/.test(a.scope));
  const t = home.tenantDir(Tenant);
  const identity = readFileSync(join(t, 'identity'), 'utf8').trim();
  assert.match(identity, /^acct-[0-9a-f]{20}$/);
  assert.ok(!identity.includes('robin'), 'the identity is not the account id or a name');
  assert.ok(!readFileSync(join(t, 'client.json'), 'utf8').includes('SECRET'), 'a secret sent back is not kept');
  const tokens = join(t, identity, 'tokens.json');
  if (process.platform !== 'win32') assert.equal(statSync(tokens).mode & 0o777, 0o600);
  assert.ok(!r.out.includes(JSON.parse(readFileSync(tokens, 'utf8')).access_token) && !r.err.includes('refresh_token'), 'no token is printed');
  assert.deepEqual(readdirSync(repo).sort(), ['.ctx', '.git']);
  assert.deepEqual(readdirSync(join(repo, '.ctx')), ['sources.json']);
  const s = JSON.parse(run('sources', 'status', '--json').stdout);
  assert.equal(s.identity, identity);
});

test('renewal: a token near its end is renewed once, the rotated refresh token is kept, and two callers at once renew once', async () => {
  const identity = auth.currentIdentity(Tenant);
  const p = auth.tokensPath(Tenant, identity);
  const t = JSON.parse(readFileSync(p, 'utf8'));
  writeFileSync(p, JSON.stringify({ ...t, expires_at: new Date(Date.now() + 5000).toISOString() }));
  const before = fake.refreshes;
  const [a, b] = await Promise.all([auth.access(Tenant), auth.access(Tenant)]);
  assert.equal(fake.refreshes - before, 1, 'renewed once');
  assert.equal(a.token, b.token);
  const after = JSON.parse(readFileSync(p, 'utf8'));
  assert.notEqual(after.refresh_token, t.refresh_token, 'the rotated refresh token replaced the old one');
  assert.equal((await auth.access(Tenant)).token, a.token, 'a fresh token is not renewed again');
});

test('the MCP client calls only read tools, renews once on 401, waits out 429, and reads event streams', async () => {
  const m = new mcpMod.Mcp(Tenant, 10_000, 3);
  const n = fake.tools.length;
  await assert.rejects(m.call('createJiraIssue', {}), /not a read tool/);
  await assert.rejects(m.call('deleteJiraIssue', {}), /not a read tool/);
  await assert.rejects(m.call('getTeamworkGraphContext', {}), /not a read tool/, 'a tool that uses Rovo credits is refused');
  await assert.rejects(m.call('executeRead', {}), /not a read tool/);
  await assert.rejects(m.call('getConfluenceContent', { contentId: '1', detail: 'ai_summary' }), /only the full text/, 'an AI summary is never asked for');
  await assert.rejects(m.call('getConfluenceContent', { contentId: '1' }), /detail "full" must be asked for/);
  await assert.rejects(m.call('getConfluenceContent', { contentId: '1', detail: 'full', content_format: 'url' }), /refused/);
  fake.notReadOnly.add('listJiraIssueChangelogs');
  await assert.rejects(m.call('listJiraIssueChangelogs', { issueIdOrKey: '1' }), /not marked read-only by the server/);
  fake.notReadOnly.clear();
  assert.equal(fake.tools.length, n, 'nothing refused reached the server');
  assert.ok(fake.lists.length > 0 && fake.lists.every(q => q === '?tools=all'), 'every tool is reached by its own name');
  // The server no longer takes the token: renewed once, then the call goes through.
  fake.access.clear();
  const r = await m.call('getJiraIssue', { issueIdOrKey: 'SHOP-1' });
  assert.equal(r.text, 'called getJiraIssue');
  fake.fail429.add('searchJiraIssuesUsingJql');
  assert.equal((await m.call('searchJiraIssuesUsingJql', { jql: 'project = SHOP' })).text, 'called searchJiraIssuesUsingJql');
  fake.reply = () => ({ isError: true, body: { error: true, message: 'Issue "9" not found', statusCode: 404 } });
  const gone = await m.call('getJiraIssue', { issueIdOrKey: '9' });
  assert.deepEqual([gone.isError, gone.status], [true, 404], 'the status inside an error reply is read');
  fake.reply = null;
  assert.ok(m.calls.some(c => c.status === 429) && m.calls.some(c => c.status === 401));
});

test('more than reading granted: refused, and nothing kept', async () => {
  fake.grantScope = 'read:jira:agent-interface write:jira:agent-interface offline_access';
  const was = auth.currentIdentity(Tenant);
  const r = await signIn(port());
  fake.grantScope = null;
  assert.notEqual(r.status, 0);
  assert.match(r.err, /more than reading: write:jira:agent-interface/);
  assert.equal(auth.currentIdentity(Tenant), was);
});

test('renewal refused by Atlassian signs the identity out at once and deletes everything kept for it', async () => {
  const identity = auth.currentIdentity(Tenant);
  const p = auth.tokensPath(Tenant, identity);
  const store = k.open(home.storePath(Tenant, identity), Tenant, identity);
  store.close();
  assert.ok(existsSync(home.storePath(Tenant, identity)));
  const t = JSON.parse(readFileSync(p, 'utf8'));
  fake.refresh.set(t.refresh_token, false); // the person removed the app's access
  writeFileSync(p, JSON.stringify({ ...t, expires_at: new Date(0).toISOString() }));
  await assert.rejects(auth.access(Tenant), e => e instanceof auth.SignedOut);
  assert.equal(auth.currentIdentity(Tenant), null);
  assert.ok(!existsSync(join(home.tenantDir(Tenant), identity)), 'the tokens and the store are deleted at once');
  const s = JSON.parse(run('sources', 'status', '--json').stdout);
  assert.equal(s.identity_signed_in, false);
  assert.match(s.signed_out, /refused to renew.*deleted/);
  assert.equal(run('sources', 'sync').status, 3);
  const r = await signIn(port());
  assert.equal(r.status, 0, r.err);
  assert.equal(auth.currentIdentity(Tenant), identity, 'the same account signs in again');
  assert.ok(!existsSync(home.storePath(Tenant, identity)), 'and starts from nothing');
});

test('access removed while its token still works: the next sync renews first, is refused, signs out and deletes the store', async () => {
  const identity = auth.currentIdentity(Tenant);
  const store = k.open(home.storePath(Tenant, identity), Tenant, identity);
  store.close();
  const fresh = JSON.parse(readFileSync(auth.tokensPath(Tenant, identity), 'utf8'));
  assert.ok(Date.parse(fresh.expires_at) - Date.now() > 600_000, 'the access token has hours left');
  // As on the test site after the app was removed: the token is still taken, the renewal answers invalid_request.
  fake.refreshError = 'invalid_request';
  const before = fake.tools.length;
  let r;
  try { r = await runAsync('sources', 'sync'); } finally { fake.refreshError = null; }
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /no longer allows this access \(invalid_request\)/);
  assert.equal(fake.tools.length, before, 'nothing was read with the old token');
  assert.equal(auth.currentIdentity(Tenant), null);
  assert.ok(!existsSync(join(home.tenantDir(Tenant), identity)), 'the tokens and the store are deleted');
  assert.match(JSON.parse(run('sources', 'status', '--json').stdout).signed_out, /invalid_request/);
  assert.equal((await signIn(port())).status, 0, 'signs in again');
});

test('access removed, automatic sync on: the first question past the freshness limit signs out, deletes everything and answers no document, by the command line and by MCP', async () => {
  // A repository with code, so that a question has something to answer; the stand-in answers while the command runs.
  const code = mkdtempSync(join(tmpdir(), 'ctx-connect-code-'));
  const at = (args, input) => new Promise((done) => {
    const p = spawn(...command(args), { cwd: code, env: env() });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; }); p.stderr.on('data', d => { stderr += d; });
    p.on('close', status => { printed.push(stdout, stderr); done({ status, stdout, stderr }); });
    p.stdin.end(input ?? '');
  });
  const ask = async (...more) => { const r = await at(['retrieve', 'impact', 'format=json', 'entity=addToCart', ...more]); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
  const config = (sync) => writeFileSync(join(code, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['ORD'] }, sync } }));
  const docs = (r) => r.items.filter(i => i.source);
  const Issue = 'jira:brightleaf:10001', sec = `${Issue}#description`;
  /** One issue held that names addToCart, and its scope's last finished sync ten minutes old. */
  const held = () => {
    const identity = auth.currentIdentity(Tenant);
    const db = k.open(home.storePath(Tenant, identity), Tenant, identity);
    k.putVersion(db, { id: Issue, source: 'jira', scope: 'jira:project:ORD', key: 'ORD-1', title: 'Cart totals', url: `${Site}/browse/ORD-1` }, { number: 1, source_time: '2026-07-01T09:00:00Z', how: 'observed' },
      [{ anchor: 'description', title: 'Description', text: 'A cart total is tripled now. See addToCart in web/src/cart.ts. KEPT-MARKER-7731' }],
      [{ id: Issue, kind: 'jira:issue', name: 'Cart totals', attrs: { key: 'ORD-1' } }, { id: sec, kind: 'doc:section', name: 'ORD-1 Description', attrs: { anchor: 'description', key: 'ORD-1' } }],
      [{ src: Issue, rel: 'has_section', dst: sec, provenance: 'stated' }, { src: sec, rel: 'mentions', dst: 'js:function:web/src/cart.ts#addToCart', provenance: 'inferred', attrs: { rule: 'doc.exact-symbol' } }]);
    k.noteSync(db, 'jira', 'jira:project:ORD', new Date().toISOString(), 'complete');
    const old = new Date(Date.now() - 600_000).toISOString();
    db.prepare('UPDATE syncs SET started_at = ?, finished_at = ?').run(old, old);
    db.close();
    return identity;
  };
  try {
    cpSync(join(here, 'fixtures', 'tests'), code, { recursive: true });
    for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one']]) spawnSync('git', a, { cwd: code });
    assert.equal((await at(['index', '.'])).status, 0);
    let identity = held();

    // Within the limit: answered as confirmed, and Atlassian is not asked.
    config({ auto: true, freshness_minutes: 60 });
    const renewals = fake.refreshes;
    assert.ok(docs(await ask()).length > 0, 'answered while the sync is fresh');
    assert.equal(fake.refreshes, renewals, 'nothing asks Atlassian within the limit');
    // Past the limit with sync by hand: left out and said so, given marked when asked for, still kept, Atlassian not asked.
    config({ auto: false, freshness_minutes: 1 });
    let r = await ask();
    assert.equal(docs(r).length, 0);
    assert.ok(r.unconfirmed_left_out !== undefined || /unconfirmed_left_out/.test(JSON.stringify(r)), 'said to be left out');
    r = await ask('include_unconfirmed=true');
    assert.ok(docs(r).length > 0 && /NOT CONFIRMED/.test(JSON.stringify(r)), JSON.stringify(r.notes));
    assert.equal(fake.refreshes, renewals);
    assert.ok(existsSync(home.storePath(Tenant, identity)), 'kept until a sync');

    // The app's access is removed: the token is still taken, the renewal is refused. Automatic sync is on.
    config({ auto: true, freshness_minutes: 1 });
    const tools = fake.tools.length;
    fake.refreshError = 'invalid_request';
    try { r = await ask(); } finally { fake.refreshError = null; }
    assert.ok(fake.refreshes > renewals, 'the automatic sync asked for a renewal');
    assert.equal(fake.tools.length, tools, 'nothing was read with the old token');
    assert.equal(docs(r).length, 0, 'no document in the reply');
    assert.ok(!/KEPT-MARKER-7731|Cart totals/.test(JSON.stringify(r)), 'nothing of the document is in the reply');
    const said = r.notes.find(n => /automatic sync/.test(n));
    assert.match(said, /no longer allows this access \(invalid_request\).*everything kept for the account was deleted$/);
    assert.ok(!r.notes.some(n => /answering from what was synced before/.test(n)), 'nothing is said to be answered from what was deleted');
    assert.ok(r.notes.some(n => /no identity is signed in|signed out/.test(n)), JSON.stringify(r.notes));
    assert.equal(auth.currentIdentity(Tenant), null);
    assert.ok(!existsSync(join(home.tenantDir(Tenant), identity)), 'the tokens and the store are deleted');
    assert.equal(docs(await ask('include_unconfirmed=true')).length, 0, 'asked for, there is nothing left to give');

    // The same through the server a coding agent starts.
    assert.equal((await signIn(port())).status, 0, 'signs in again');
    identity = held();
    fake.refreshError = 'invalid_request';
    let m;
    try { m = await at(['mcp'], `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'impact', arguments: { entity: 'addToCart', include_unconfirmed: true } } })}\n`); } finally { fake.refreshError = null; }
    assert.match(m.stdout, /addToCart/, 'the code is still answered');
    assert.ok(!/KEPT-MARKER-7731|Cart totals|answering from what was synced before/.test(m.stdout), 'no document text, and no word of answering from it');
    assert.match(m.stdout, /everything kept for the account was deleted/);
    assert.equal(auth.currentIdentity(Tenant), null);
    assert.ok(!existsSync(join(home.tenantDir(Tenant), identity)));
  } finally { fake.refreshError = null; rmSync(code, { recursive: true, force: true }); }
  assert.equal((await signIn(port())).status, 0, 'signs in again');
});

test('a renewal that fails for a while is not lost access: no reply, 429, 5xx, a page that is not an answer, or one refusal not repeated', async () => {
  const identity = auth.currentIdentity(Tenant);
  const store = k.open(home.storePath(Tenant, identity), Tenant, identity);
  store.close();
  const kept = (why) => {
    assert.equal(auth.currentIdentity(Tenant), identity, `${why}: still signed in`);
    assert.ok(existsSync(home.storePath(Tenant, identity)), `${why}: the store is kept`);
    assert.ok(existsSync(auth.tokensPath(Tenant, identity)), `${why}: the tokens are kept`);
  };
  for (const f of [{ status: 503, error: 'temporarily_unavailable' }, { status: 429, error: 'slow_down' }, { status: 500, error: 'server_error' },
    { status: 400, html: true }, { status: 502, html: true }, { status: 400, error: 'something_new' }, { status: 403, error: 'invalid_request' }]) {
    fake.refreshFail = [f];
    const r = await runAsync('sources', 'sync');
    assert.equal(r.status, 1, `${JSON.stringify(f)}: ${r.stderr}`);
    assert.match(r.stderr, /renewing the access: .*nothing was read or removed/);
    kept(JSON.stringify(f));
  }
  // Refused once with invalid_request, then renewed when asked again: a fault on the way, not lost access.
  fake.refreshFail = [{ status: 400, error: 'invalid_request' }];
  const n = fake.refreshes;
  const once = await runAsync('sources', 'sync');
  assert.equal(fake.refreshes, n + 2, 'asked again once');
  assert.doesNotMatch(once.stderr, /no longer allows|renewing the access/);
  kept('one invalid_request');
  // Refused, then no answer at all: not known, so nothing is removed.
  fake.refreshFail = [{ status: 400, error: 'invalid_request' }, { status: 503, error: 'temporarily_unavailable' }];
  assert.equal((await runAsync('sources', 'sync')).status, 1);
  kept('invalid_request then 503');
  assert.equal(fake.refreshFail.length, 0);
});

test('several syncs at once renew one after another: each rotated refresh token is used once, and nobody is signed out', async () => {
  const identity = auth.currentIdentity(Tenant);
  const store = k.open(home.storePath(Tenant, identity), Tenant, identity);
  store.close();
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => runAsync('sources', 'sync')));
  for (const r of all) assert.doesNotMatch(r.stderr, /no longer allows|refused|signed out/, r.stderr);
  // One sync of a store at a time: the others say that one is running and leave, or run after it.
  const left = all.filter(r => /another sync of these documents is running \(process \d+\); this one was not started/.test(r.stderr));
  assert.ok(left.length < all.length, 'one of them ran');
  assert.ok(left.every(r => r.status === 1));
  const lock = join(home.tenantDir(Tenant), identity, 'sync.lock');
  assert.ok(!existsSync(lock), 'the lock is taken away at the end');
  // A lock left by a sync that was killed is taken over; one held by a process that runs is respected, quietly for an automatic sync.
  writeFileSync(lock, '2147483646');
  assert.doesNotMatch((await runAsync('sources', 'sync')).stderr, /another sync/);
  writeFileSync(lock, String(process.pid));
  const held = await runAsync('sources', 'sync', '--auto');
  assert.deepEqual([held.status, held.stderr], [0, '']);
  rmSync(lock);
  assert.equal(auth.currentIdentity(Tenant), identity);
  assert.ok(existsSync(home.storePath(Tenant, identity)));
  assert.equal((await auth.access(Tenant, true)).identity, identity, 'the refresh token kept at the end still renews');
});

test('a renewal for another account is not kept, and the identity is signed out', async () => {
  const identity = auth.currentIdentity(Tenant);
  const p = auth.tokensPath(Tenant, identity);
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, 'utf8')), expires_at: new Date(0).toISOString() }));
  fake.sub = '712020:not-the-same';
  await assert.rejects(auth.access(Tenant), e => e instanceof auth.SignedOut && /another account/.test(e.message));
  fake.sub = Account;
  assert.equal(auth.currentIdentity(Tenant), null);
  assert.ok(!existsSync(join(home.tenantDir(Tenant), identity)));
  const r = await signIn(port());
  assert.equal(r.status, 0, r.err);
});

test('sign-in warns when the disk is not encrypted, and says when it cannot tell', async () => {
  diskEncryption = 'off';
  const off = await signIn(port());
  diskEncryption = 'unknown';
  const unknown = await signIn(port());
  diskEncryption = 'on';
  const on = await signIn(port());
  assert.equal(off.status, 0, off.err);
  assert.match(off.err, /Warning: this disk is not encrypted/);
  assert.match(unknown.err, /could not tell whether this disk is encrypted/);
  assert.doesNotMatch(on.err, /encrypt/);
  diskEncryption = 'off';
  assert.match(run('sources', 'status').stdout, /disk encryption OFF/);
  diskEncryption = 'on';
});

test('another account signing in signs the earlier one out; signing out takes the access back and deletes everything kept for it', async () => {
  const first = auth.currentIdentity(Tenant);
  fake.sub = '712020:someone-else';
  const r = await signIn(port());
  fake.sub = Account;
  assert.equal(r.status, 0, r.err);
  const second = auth.currentIdentity(Tenant);
  assert.notEqual(second, first);
  assert.match(r.out, /signed out: its access was taken back at Atlassian, and every document kept for it was deleted/);
  assert.ok(!existsSync(join(home.tenantDir(Tenant), first)), 'the account no longer answered for is not left on disk');
  assert.ok(fake.revoked.length > 0);
  const out = await runAsync('sources', 'sign-out');
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /taken back at Atlassian/);
  assert.ok(!existsSync(join(home.tenantDir(Tenant), second)));
  assert.equal(auth.currentIdentity(Tenant), null);
});

// --- the sync engine, with a connector written here ---------------------------------

function source() {
  const docs = new Map(); // id -> { scope, versions: [{ number, time, text }], gone, trashed }
  const calls = { list: [], read: [], readVersion: [] };
  const c = {
    source: 'jira', calls, docs, failListOnce: undefined, failRead: new Set(), goneScopes: new Set(),
    async list(scope, cursor) {
      calls.list.push([scope, cursor]);
      if (c.goneScopes.has(scope)) return { gone: 'forbidden' };
      if (c.failListOnce === cursor) { c.failListOnce = undefined; throw new Error('socket hang up'); }
      const items = [...docs.entries()].filter(([, d]) => d.scope === scope && !d.gone).map(([id, d]) => ({ id, version: d.versions.at(-1).number, updated: d.versions.at(-1).time }));
      const start = cursor ? Number(cursor) : 0;
      return { items: items.slice(start, start + 2), next: start + 2 < items.length ? String(start + 2) : null };
    },
    read: async (id) => { calls.read.push(id); if (c.failRead.has(id)) throw new Error('no reply'); const d = docs.get(id); return !d || d.gone ? { gone: d?.gone ?? 'not-found' } : view(id, d, d.versions.at(-1)); },
    history: async (id) => [...docs.get(id).versions].reverse().map(v => ({ number: v.number, time: v.time })),
    readVersion: async (id, n) => { calls.readVersion.push([id, n]); const v = docs.get(id).versions.find(x => x.number === n); return v.text === null ? null : view(id, docs.get(id), v); },
  };
  return c;
}
function view(id, d, v) {
  return { doc: { id, source: 'jira', key: d.key, title: d.title, url: `${Site}/browse/${d.key}` }, version: { number: v.number, source_time: v.time, how: 'observed' }, trashed: d.trashed,
    sections: [{ anchor: 'description', title: 'Description', text: v.text }], entities: [{ id, kind: 'jira:issue', name: d.title }], edges: [] };
}

test('sync: lists everything, reads what is new, keeps the history the source has, and says which versions it could not read', async () => {
  const db = k.open(join(homeDir, 'engine', 'one.db'), Tenant, 'acct-e');
  const c = source();
  c.docs.set('jira:b:1', { scope: 'jira:project:SHOP', key: 'SHOP-1', title: 'Raise the threshold', versions: [
    { number: 1, time: '2026-12-01T10:00:00Z', text: 'From 1 February. SHOP1-ALDER' }, { number: 2, time: '2026-12-02T10:00:00Z', text: null },
    { number: 3, time: '2026-12-03T10:00:00Z', text: 'From 1 March. SHOP1-BIRCH. Ask robin@example.com' }] });
  for (const n of [2, 3, 4]) c.docs.set(`jira:b:${n}`, { scope: 'jira:project:SHOP', key: `SHOP-${n}`, title: `Issue ${n}`, versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: `Text ${n}` }] });
  const [o] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.deepEqual([o.outcome, o.listed, o.read, o.versions, o.not_held, o.removed], ['complete', 4, 4, 1, 1, 0]);
  assert.deepEqual(c.calls.list.map(x => x[1]), [null, '2'], 'two pages');
  const v = db.prepare("SELECT number, how, held FROM versions WHERE doc = 'jira:b:1' ORDER BY number").all().map(r => [r.number, r.how, r.held]);
  assert.deepEqual(v, [[1, 'recovered', 1], [2, 'recovered', 0], [3, 'observed', 1]]);
  const text = db.prepare("SELECT text FROM sections WHERE doc = 'jira:b:1' AND version = 3").get().text;
  assert.ok(text.includes('[email]') && !text.includes('robin@'), 'an email address is not kept');
  assert.equal(engine.scrub('Ask [~accountid:712020:0f3c] or <ri:user ri:account-id="557058:1b2c3d4e-0000-4000-8000-123456789abc" /> or 557058:1b2c3d4e-0000-4000-8000-123456789abc or 5b10ac8d82e05b22cc7d4ef5; commit 0123456789abcdef0123456789abcdef01234567 stays'),
    'Ask [person] or [person] or [person] or [person]; commit 0123456789abcdef0123456789abcdef01234567 stays');
  // Nothing changed: listed again, nothing read.
  c.calls.read.length = 0;
  const [o2] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.deepEqual([o2.outcome, o2.read], ['complete', 0]);
  assert.deepEqual(c.calls.read, []);
  // One changed: only it is read.
  c.docs.get('jira:b:2').versions.push({ number: 2, time: '2026-12-05T10:00:00Z', text: 'Text 2, edited' });
  const [o3] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.deepEqual([o3.read, c.calls.read], [1, ['jira:b:2']]);
  db.close();
});

test('sync: a stopped list is carried on from its place, and a failed request removes nothing', async () => {
  const db = k.open(join(homeDir, 'engine', 'two.db'), Tenant, 'acct-e');
  const c = source();
  for (const n of [1, 2, 3, 4, 5]) c.docs.set(`jira:b:${n}`, { scope: 'jira:project:SHOP', key: `SHOP-${n}`, title: `Issue ${n}`, versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: `Text ${n}` }] });
  await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  c.docs.get('jira:b:5').versions.push({ number: 2, time: '2026-12-06T10:00:00Z', text: 'Text 5 again' });
  c.calls.list.length = 0;
  c.failListOnce = '2';
  const [o] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o.outcome, 'partial');
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get().n, 5, 'nothing removed on a failed list');
  c.calls.list.length = 0;
  const [o2] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o2.outcome, 'complete');
  assert.deepEqual(c.calls.list.map(x => x[1]), ['2', '4', null, '2', '4'], 'carried on from the page it stopped at, then listed again: the list carried on is as old as the sync that stopped');
  assert.equal(db.prepare("SELECT max(number) AS n FROM versions WHERE doc = 'jira:b:5'").get().n, 2);
  // Not listed any more, and the source gives no clear answer: kept, and the sync says so.
  c.docs.get('jira:b:4').gone = 'forbidden';
  c.failRead.add('jira:b:4');
  const [o3] = await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  assert.equal(o3.outcome, 'partial');
  assert.match(o3.problems.join(), /no clear answer.*kept for now/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM documents WHERE id = 'jira:b:4'").get().n, 1);
  db.close();
});

test('sync: deleted, refused, moved out of scope, moved between scopes, and a whole scope refused', async () => {
  const db = k.open(join(homeDir, 'engine', 'three.db'), Tenant, 'acct-e');
  const c = source();
  const scopes = ['jira:project:SHOP', 'jira:project:VEND'];
  for (const n of [1, 2, 3, 4, 5]) c.docs.set(`jira:b:${n}`, { scope: 'jira:project:SHOP', key: `SHOP-${n}`, title: `Issue ${n}`, versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: `Text ${n} MARK-${n}` }] });
  c.docs.set('jira:b:9', { scope: 'jira:project:VEND', key: 'VEND-1', title: 'Supplier terms', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'VEND1-SPRUCE' }, { number: 2, time: '2026-12-02T10:00:00Z', text: 'VEND1-SPRUCE v2' }] });
  await engine.syncScopes(db, c, scopes, scopes);
  c.docs.get('jira:b:1').gone = 'not-found';     // deleted
  c.docs.get('jira:b:2').gone = 'forbidden';     // restricted
  c.docs.get('jira:b:4').trashed = '2026-12-07T09:00:00Z'; // in the trash, still listed with a new version
  c.docs.get('jira:b:4').versions.push({ number: 2, time: '2026-12-07T09:00:00Z', text: 'Text 4 trashed MARK-4' });
  c.docs.get('jira:b:3').scope = 'jira:project:OTHER'; // moved to a project not configured
  const moved = c.docs.get('jira:b:5');            // moved to VEND: new key, same id
  moved.scope = 'jira:project:VEND'; moved.key = 'VEND-2'; moved.versions.push({ number: 2, time: '2026-12-07T10:00:00Z', text: 'Text 5 moved' });
  const out = await engine.syncScopes(db, c, scopes, scopes);
  assert.deepEqual(out.map(o => o.outcome), ['complete', 'complete']);
  const ids = db.prepare('SELECT id, scope, key FROM documents ORDER BY id').all().map(r => [r.id, r.scope, r.key]);
  assert.deepEqual(ids, [['jira:b:5', 'jira:project:VEND', 'VEND-2'], ['jira:b:9', 'jira:project:VEND', 'VEND-1']]);
  assert.deepEqual(db.prepare("SELECT number FROM versions WHERE doc = 'jira:b:5' ORDER BY number").all().map(r => r.number), [1, 2], 'a moved document keeps its history');
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc IN ('jira:b:1', 'jira:b:2', 'jira:b:3', 'jira:b:4')").get().n, 0, 'no history kept of what went');
  assert.equal(db.prepare('SELECT count(*) AS n FROM removed').get().n, 4);
  // The identity is taken out of VEND: nothing of it is kept.
  c.goneScopes.add('jira:project:VEND');
  const out2 = await engine.syncScopes(db, c, scopes, scopes);
  assert.equal(out2[1].removed, 2);
  assert.deepEqual(db.prepare('SELECT id FROM documents').all().map(r => r.id), []);
  db.close();
  const bytes = readFileSync(join(homeDir, 'engine', 'three.db'));
  for (const w of ['MARK-1', 'MARK-2', 'MARK-3', 'MARK-4', 'VEND1-SPRUCE', 'Text 5 moved']) assert.ok(!bytes.includes(w), `${w} is not left in the file`);
});

test('sync: a scope taken out of sources.json takes its documents with it', async () => {
  const db = k.open(join(homeDir, 'engine', 'four.db'), Tenant, 'acct-e');
  const c = source();
  c.docs.set('jira:b:1', { scope: 'jira:project:SHOP', key: 'SHOP-1', title: 'One', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'one' }] });
  c.docs.set('jira:b:2', { scope: 'jira:project:VEND', key: 'VEND-1', title: 'Two', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'two' }] });
  await engine.syncScopes(db, c, ['jira:project:SHOP', 'jira:project:VEND'], ['jira:project:SHOP', 'jira:project:VEND']);
  assert.equal(engine.dropUnconfigured(db, ['jira:project:SHOP']), 1);
  assert.deepEqual(db.prepare('SELECT id FROM documents').all().map(r => r.id), ['jira:b:1']);
  db.close();
});

test('no command printed a token, and no token is anywhere but the identity\'s own token file', () => {
  const tokens = [...fake.access.keys(), ...fake.refresh.keys(), 'SECRET-THAT-MUST-NOT-BE-KEPT'];
  assert.ok(tokens.length > 20 && printed.length > 40, `${tokens.length} tokens were issued and ${printed.length} outputs kept`);
  const all = printed.join('\n');
  for (const t of tokens) assert.ok(!all.includes(t), 'a token was printed');
  // The middle of an access token names the account: not printed either.
  assert.ok(!all.includes(Account) && !all.includes(Buffer.from(JSON.stringify({ sub: Account, iat: 1 })).toString('base64url')));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  for (const f of [...walk(homeDir), ...walk(repo)]) {
    if (/tokens\.json$/.test(f)) { if (process.platform !== 'win32') assert.equal(statSync(f).mode & 0o777, 0o600, f); continue; }
    const bytes = readFileSync(f).toString('latin1');
    for (const t of tokens) assert.ok(!bytes.includes(t), `${f} holds a token`);
  }
});
