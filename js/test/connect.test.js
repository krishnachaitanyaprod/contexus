// Signing in, renewing, the read-only MCP client and the sync engine, against a stand-in for Atlassian's
// authorization server and MCP server on this machine. No request leaves the machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createTcp } from 'node:net';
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
      if (fake.slowMs) await new Promise(r => setTimeout(r, fake.slowMs));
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
function signIn(port, more = [], typed = null, end = false) {
  return new Promise((done) => {
    const p = spawn(...command(['sources', 'sign-in', '--port', String(port), ...more]), { cwd: repo, env: { ...env(), ...(typed === null ? {} : { CONTEXUS_ASK: '1' }) } });
    if (typed !== null) p.stdin.write(typed);
    if (end) p.stdin.end();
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

// A port for one sign-in to listen on. The operating system hands the ports of one range to connections going out,
// and this file makes hundreds of them to the stand-in: a port taken from that range may be one of theirs, and then
// the sign-in cannot listen (Linux gives out 32768 to 60999). A port is taken from just below the range, where
// nothing is handed out, after this process has listened on it itself on both loopback addresses, and none is
// given twice. Two runs at once start at different places.
const handedOutFrom = () => { try { return Number(readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/)[0]) || 49152; } catch { return 49152; } };
const listens = (n, host) => new Promise((done) => {
  const s = createTcp();
  s.once('error', e => done(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'));   // no such loopback here: nothing holds the port on it
  s.listen({ port: n, host, exclusive: true }, () => s.close(() => done(true)));
});
const Band = 4000;
let given = 0;
async function port() {
  const top = Math.min(handedOutFrom(), 49152);
  for (; given < Band; ) {
    const n = top - Band + (process.pid * 61 + given++) % Band;
    if (await listens(n, '127.0.0.1') && await listens(n, '::1')) return n;
  }
  throw new Error(`no port between ${top - Band} and ${top - 1} is free to listen on`);
}

test('sign-in registers a public client, uses PKCE, asks to read only, and keeps no secret, no name and nothing in the repository', async () => {
  const r = await signIn(await port());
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
  // The site's folder and the file that names the account are for this user only from the sign-in on.
  if (process.platform !== 'win32') { assert.equal(statSync(t).mode & 0o777, 0o700); assert.equal(statSync(join(t, 'identity')).mode & 0o777, 0o600); }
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
  const r = await signIn(await port());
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
  const r = await signIn(await port());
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
  assert.equal((await signIn(await port())).status, 0, 'signs in again');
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
    assert.equal((await signIn(await port())).status, 0, 'signs in again');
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
  assert.equal((await signIn(await port())).status, 0, 'signs in again');
});

test('automatic sync is the person\'s to say at sign-in: only a typed yes turns it on, Enter alone does not, the answer is written, and a file that states it is never asked or changed', async () => {
  const cfg = join(repo, '.ctx', 'sources.json');
  const was = readFileSync(cfg, 'utf8');
  const bare = { atlassian: { site: Site, jira: { projects: ['SHOP'] }, confluence: { spaces: ['BSHOP'] }, sync: { freshness_minutes: 45 } } };
  const put = (j) => { const t = JSON.stringify(j); writeFileSync(cfg, t); return t; };
  const now = () => JSON.parse(readFileSync(cfg, 'utf8'));
  try {
    // A file written for an earlier version says nothing of it: off, as it was, and a sign-in where nobody can be asked changes nothing.
    let text = put(bare);
    assert.match(run('sources', 'status').stdout, /Sync: by hand only/);
    let r = await signIn(await port());
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /Automatic sync is off: nobody could be asked here/);
    assert.equal(readFileSync(cfg, 'utf8'), text, 'the file is as it was');
    assert.match(run('sources', 'status').stdout, /Sync: by hand only/);
    // Asked, and Enter alone, or the input ending: that is not a yes. Nothing is turned on and nothing is written.
    for (const typed of ['\n', '   \n', '']) {
      r = await signIn(await port(), [], typed, typed === '');
      assert.equal(r.status, 0, r.err);
      assert.match(r.err, /Sync these documents by themselves before a question/);
      assert.match(r.out, /Automatic sync is off: the question was not answered with yes or no, and nothing was written/);
      assert.doesNotMatch(r.out, /Automatic sync is on/);
      assert.equal(readFileSync(cfg, 'utf8'), text, `${JSON.stringify(typed)}: the file is as it was`);
      assert.match(run('sources', 'status').stdout, /Sync: by hand only/);
    }
    // Asked, and yes typed: on, with every other setting kept.
    r = await signIn(await port(), [], 'y\n');
    assert.equal(r.status, 0, r.err);
    assert.match(r.err, /Sync these documents by themselves before a question, when they were last read more than 45 minutes ago\?.*Type y for yes or n for no/);
    assert.match(r.out, /Automatic sync is on/);
    assert.deepEqual(now(), { atlassian: { ...bare.atlassian, sync: { freshness_minutes: 45, auto: true } } });
    assert.match(run('sources', 'status').stdout, /Sync: automatic before a question, when a scope is older than 45 minutes/);
    // Asked, something else typed, then no: off, and written, so that it is not asked again.
    put(bare);
    r = await signIn(await port(), [], 'perhaps\nn\n');
    assert.match(r.out, /Automatic sync is off: run contexus sources sync by hand/);
    assert.equal(now().atlassian.sync.auto, false);
    text = readFileSync(cfg, 'utf8');
    r = await signIn(await port(), [], 'y\n');
    assert.doesNotMatch(r.err + r.out, /Sync these documents|Automatic sync/, 'a stated choice is not asked about');
    assert.equal(readFileSync(cfg, 'utf8'), text, 'nor changed');
    // The same for one that says on, written by hand in any layout.
    text = `{ "atlassian": { "site": "${Site}",\n   "jira": { "projects": ["SHOP"] },   "sync": { "auto": true } } }\n`;
    writeFileSync(cfg, text);
    r = await signIn(await port(), [], 'n\n');
    assert.equal(readFileSync(cfg, 'utf8'), text);
    // Said with the command, where nobody can be asked: written as said; both at once is refused before anything is opened.
    put(bare);
    r = await signIn(await port(), ['--auto-sync']);
    assert.equal(now().atlassian.sync.auto, true);
    assert.match(r.out, /Automatic sync is on/);
    r = await signIn(await port(), ['--no-auto-sync']);
    assert.equal(now().atlassian.sync.auto, false, 'the person changes their mind with the other flag');
    const n = fake.authorizations.length;
    const both = run('sources', 'sign-in', '--auto-sync', '--no-auto-sync');
    assert.equal(both.status, 1);
    assert.match(both.stderr, /--auto-sync or --no-auto-sync, not both/);
    assert.equal(fake.authorizations.length, n);
  } finally { writeFileSync(cfg, was); }
});

test('automatic sync keeps to the freshness set, reads once when several ask at once, and what was not compared with the source is never said to be current', async () => {
  const code = mkdtempSync(join(tmpdir(), 'ctx-connect-auto-'));
  const at = (args) => new Promise((done) => {
    const p = spawn(...command(args), { cwd: code, env: env() });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; }); p.stderr.on('data', d => { stderr += d; });
    p.on('close', status => { printed.push(stdout, stderr); done({ status, stdout, stderr }); });
    p.stdin.end('');
  });
  const ask = async (...more) => { const r = await at(['retrieve', 'impact', 'format=json', 'entity=addToCart', ...more]); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
  const config = (sync) => writeFileSync(join(code, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['SHOP'] }, ...(sync ? { sync } : {}) } }));
  const identity = auth.currentIdentity(Tenant);
  /** Makes every sync so far `minutes` older, the oldest first so that no two ever share a time. */
  const age = (minutes) => {
    const db = k.open(home.storePath(Tenant, identity), Tenant, identity);
    const shift = (t) => new Date(Date.parse(t) - minutes * 60_000).toISOString();
    for (const x of db.prepare('SELECT rowid AS r, started_at AS s, finished_at AS f FROM syncs ORDER BY started_at').all())
      db.prepare('UPDATE syncs SET started_at = ?, finished_at = ? WHERE rowid = ?').run(shift(x.s), x.f ? shift(x.f) : null, x.r);
    db.close();
  };
  // One issue at the source, which names addToCart; its text and time change below.
  const minute = (ms) => { const d = new Date(ms); d.setUTCSeconds(0, 0); return d.toISOString().replace(/:00\.000Z$/, '+0000'); };
  const issue = { id: '20001', key: 'SHOP-1', word: 'AUTO-FIRST-4410', updated: minute(Date.now() - 7200_000) };
  let fail = false;
  fake.reply = (tool, a) => {
    if (fail) return { isError: true, body: { error: true, message: 'Service unavailable', statusCode: 503 } };
    if (tool === 'searchJiraIssuesUsingJql') return { body: { data: { isLast: true, issues: [{ id: issue.id, key: issue.key, fields: { updated: issue.updated } }] } } };
    if (tool === 'getJiraIssue') return { body: { data: { id: issue.id, key: issue.key, appliedContentFormat: 'markdown', fields: {
      summary: 'Cart totals', description: `See addToCart in web/src/cart.ts. ${issue.word}`, updated: issue.updated, created: issue.updated, issuetype: { name: 'Story' }, status: { name: 'To Do' },
      priority: { name: 'High' }, project: { key: 'SHOP' }, labels: [], components: [], fixVersions: [], comment: { total: 0, comments: [] } } } } };
    if (tool === 'listJiraIssueComments') return { body: { data: { startAt: 0, total: 0, isLast: true, comments: [] } } };
    if (tool === 'listJiraIssueChangelogs') return { body: { data: { startAt: 0, total: 0, isLast: true, values: [] } } };
    return null;
  };
  const lists = () => fake.tools.filter(t => t === 'searchJiraIssuesUsingJql').length;
  const text = (r) => JSON.stringify(r);
  // What a reply says of its documents: compared with the source just now, or as last read. In words too, once below.
  const current = (r) => r.knowledge.verified === true;
  const words = async () => (await at(['retrieve', 'impact', 'entity=addToCart'])).stdout;
  const Now = /compared with the source just now/, Last = /AS LAST READ, not compared with the source since/;
  try {
    cpSync(join(here, 'fixtures', 'tests'), code, { recursive: true });
    for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one']]) spawnSync('git', a, { cwd: code });
    assert.equal((await at(['index', '.'])).status, 0);

    // A file that does not say: off, as in every earlier version. Atlassian is not asked, and nothing is called current.
    config(null);
    let n = lists();
    let r = await ask();
    assert.equal(lists(), n, 'not stated: no sync by itself');
    assert.ok(!current(r));

    // On, never synced: the question syncs first, and only then is the text said to be compared just now.
    config({ auto: true, freshness_minutes: 60 });
    r = await ask();
    assert.equal(lists(), n + 1, 'one sync');
    assert.ok(r.notes.some(x => /documents: synced now before answering \(1 due, freshness 60 minutes\)/.test(x)), text(r.notes));
    assert.ok(current(r));
    assert.match(await words(), Now);
    assert.ok(r.items.some(i => i.source?.key === 'SHOP-1'), 'the issue is in the answer');
    // Asked again at once: inside the interval, Atlassian is not asked again.
    await ask(); await ask();
    assert.equal(lists(), n + 1);

    // Ten minutes later the source has changed. Inside the 60 minutes set, nothing is read: the answer is what was
    // last read, and says so; it does not say "just now" on the strength of a sync ten minutes old.
    age(10);
    issue.word = 'AUTO-SECOND-5521'; issue.updated = minute(Date.now() - 60_000);
    r = await ask();
    assert.equal(lists(), n + 1, 'inside the freshness interval');
    assert.ok(!current(r));
    const w = await words();
    assert.match(w, Last);
    assert.doesNotMatch(w, Now);
    assert.ok(!r.notes.some(x => /synced now/.test(x)));
    // The interval is the one set: with 5 minutes the same store is due, is synced, and the new text is what is held.
    config({ auto: true, freshness_minutes: 5 });
    r = await ask();
    assert.equal(lists(), n + 2);
    assert.ok(current(r));
    const ev = await at(['retrieve', 'evidence', 'format=json', `id=${r.items.find(i => i.source?.key === 'SHOP-1').id}`]);
    assert.match(ev.stdout, /AUTO-SECOND-5521/);

    // Several questions at once, all past the interval, the source slow: one sync reads; the others do not read the
    // same documents again, say that one is running, and are answered.
    age(10);
    fake.slowMs = 150;
    n = lists();
    const many = await Promise.all([1, 2, 3, 4].map(() => ask()));
    fake.slowMs = 0;
    assert.equal(lists(), n + 1, 'the scope was listed once for the four questions');
    const busy = many.filter(m => m.notes.some(x => /another sync of these documents is running, so none was started; answering from what was synced before/.test(x)));
    const ran = many.filter(m => m.notes.some(x => /synced now before answering/.test(x)));
    assert.equal(busy.length + ran.length, 4, text(many.map(m => m.notes)));
    assert.ok(ran.length >= 1);
    assert.ok(!existsSync(join(home.tenantDir(Tenant), identity, 'sync.lock')));
    // An automatic sync that gets its turn after another has finished finds nothing due and reads nothing.
    const after = await at(['sources', 'sync', '--auto']);
    assert.deepEqual([after.status, lists()], [0, n + 1]);
    // By hand is always read: the person asked.
    assert.equal((await at(['sources', 'sync'])).status, 0);
    assert.equal(lists(), n + 2);

    // Past the interval and Atlassian fails: said, answered from before, and nothing is called current. The failed
    // try is not repeated before every question; the next one is after the interval.
    age(10);
    fail = true;
    n = fake.tools.length;
    r = await ask('include_unconfirmed=true');
    assert.ok(r.notes.some(x => /the automatic sync failed: .*answering from what was synced before/.test(x)), text(r.notes));
    assert.ok(!current(r));
    assert.match(text(r), /NOT CONFIRMED/);
    const tried = fake.tools.length;
    assert.ok(tried > n);
    r = await ask('include_unconfirmed=true');
    assert.equal(fake.tools.length, tried, 'not tried again inside the interval');
    assert.ok(!current(r));
    assert.doesNotMatch(await words(), Now);
  } finally { fake.reply = null; fake.slowMs = 0; rmSync(code, { recursive: true, force: true }); }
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
  assert.deepEqual([held.status, held.stderr], [4, ''], 'it leaves quietly, and its exit says that it read nothing');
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
  const r = await signIn(await port());
  assert.equal(r.status, 0, r.err);
});

test('a sign-in that Atlassian grants less than was asked for says what is missing and what will not work, and status keeps saying it', async () => {
  // What happened on the test site: the person left one box unticked, and preview.4 said only "Signed in".
  fake.grantScope = 'read:jira:agent-interface read:confluence:agent-interface offline_access';
  const r = await signIn(await port());
  fake.grantScope = null;
  assert.equal(r.status, 1, 'not reported as a plain success');
  assert.match(r.err, /Atlassian granted less than was asked for/);
  assert.match(r.err, /search:jira:agent-interface: needed for finding the issues of a Jira project, filter or key: without it no Jira issue is read at all/);
  assert.match(r.err, /search:confluence:agent-interface/);
  assert.doesNotMatch(r.err, /  read:jira:agent-interface/);
  assert.match(r.err, /sign-in again and leave every item/);
  const st = run('sources', 'status');
  assert.match(st.stdout, /NOT GRANTED at sign-in: search:jira:agent-interface/);
  const j = JSON.parse(run('sources', 'status', '--json').stdout);
  assert.deepEqual(j.not_granted.map(m => m.scope), ['search:jira:agent-interface', 'search:confluence:agent-interface']);
  // Signed in again with everything: nothing is said to be missing.
  const again = await signIn(await port());
  assert.equal(again.status, 0, again.err);
  assert.doesNotMatch(run('sources', 'status').stdout, /NOT GRANTED/);
  assert.deepEqual(JSON.parse(run('sources', 'status', '--json').stdout).not_granted, []);
});

test('sign-in warns when the disk is not encrypted, and says when it cannot tell', async () => {
  diskEncryption = 'off';
  const off = await signIn(await port());
  diskEncryption = 'unknown';
  const unknown = await signIn(await port());
  diskEncryption = 'on';
  const on = await signIn(await port());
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
  const r = await signIn(await port());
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

test('two repositories, one account: a sync from one does not remove what the other chose, nor its history; deletion and lost access still remove for both', async () => {
  const db = k.open(join(homeDir, 'engine', 'shared.db'), Tenant, 'acct-e');
  const c = source();
  const A = '/repos/a', B = '/repos/b';
  // What each repository's .ctx/sources.json says now; undefined: its folder is away.
  const chosen = new Map([[A, ['jira:project:SHOP']], [B, ['jira:project:VEND']]]);
  const check = (r) => chosen.get(r);
  c.docs.set('jira:b:1', { scope: 'jira:project:SHOP', key: 'SHOP-1', title: 'One', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'one SHARED-ONE-V1' }] });
  c.docs.set('jira:b:2', { scope: 'jira:project:SHOP', key: 'SHOP-2', title: 'Two', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'two' }] });
  c.docs.set('jira:b:9', { scope: 'jira:project:VEND', key: 'VEND-1', title: 'Nine', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'nine' }] });
  const sync = async (repo) => {
    const mine = chosen.get(repo);
    const live = k.claim(db, repo, mine, check);
    const out = await engine.syncScopes(db, c, mine, live);
    return out.reduce((n, o) => n + o.removed, 0) + engine.dropUnconfigured(db, live);
  };
  const docs = () => db.prepare('SELECT id FROM documents ORDER BY id').all().map(r => r.id);
  assert.equal(await sync(A), 0);
  // The source drops version 1 of SHOP-1 from what it gives (Jira keeps no earlier text): only the store has it now.
  c.docs.get('jira:b:1').versions.push({ number: 2, time: '2026-12-03T10:00:00Z', text: 'one, changed' });
  assert.equal(await sync(A), 0);
  assert.equal(await sync(B), 0, 'the defect of preview.4: this removed everything of A');
  assert.deepEqual(docs(), ['jira:b:1', 'jira:b:2', 'jira:b:9']);
  assert.deepEqual(db.prepare("SELECT number FROM versions WHERE doc = 'jira:b:1' AND held = 1 ORDER BY number").all().map(r => r.number), [1, 2], 'the observed history is kept');
  assert.equal(db.prepare("SELECT count(*) AS n FROM sections WHERE text LIKE '%SHARED-ONE-V1%'").get().n, 1);

  // Both choose SHOP: held once, read once.
  chosen.set(B, ['jira:project:VEND', 'jira:project:SHOP']);
  c.calls.read.length = 0;
  assert.equal(await sync(B), 0);
  assert.deepEqual(c.calls.read, [], 'what A read is not read again for B');
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get().n, 3);
  // A stops choosing SHOP: B still does, nothing goes.
  chosen.set(A, []);
  assert.equal(await sync(A), 0);
  assert.deepEqual(docs(), ['jira:b:1', 'jira:b:2', 'jira:b:9']);
  // Deleted at the source: gone for every repository at the next sync of any that reads it.
  c.docs.get('jira:b:2').gone = 'not-found';
  assert.equal(await sync(B), 1);
  assert.deepEqual(docs(), ['jira:b:1', 'jira:b:9']);
  // B stops choosing SHOP too: now no repository does, and it goes with its history.
  chosen.set(B, ['jira:project:VEND']);
  assert.equal(await sync(B), 1);
  assert.deepEqual(docs(), ['jira:b:9']);
  assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE doc = 'jira:b:1'").get().n, 0);
  // Access to VEND is taken away: removed, whoever chose it.
  chosen.set(A, ['jira:project:VEND']);
  await sync(A);
  c.goneScopes.add('jira:project:VEND');
  assert.equal(await sync(B), 1);
  assert.deepEqual(docs(), []);
  db.close();
  assert.ok(!readFileSync(join(homeDir, 'engine', 'shared.db')).includes('SHARED-ONE-V1'), 'the removed text is not left in the file');
});

test('a repository whose folder is away keeps its choice for the grace time and loses it after; one whose file names the scope no more loses it at once', async () => {
  const db = k.open(join(homeDir, 'engine', 'claims.db'), Tenant, 'acct-e');
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const day = 24 * 3600_000;
  assert.deepEqual(k.claim(db, '/a', ['jira:project:SHOP'], () => undefined, t0), ['jira:project:SHOP']);
  assert.deepEqual(k.claim(db, '/b', ['jira:project:VEND'], () => undefined, t0 + 29 * day), ['jira:project:SHOP', 'jira:project:VEND'], 'away for 29 days: kept');
  assert.deepEqual(k.claim(db, '/b', ['jira:project:VEND'], () => undefined, t0 + 31 * day), ['jira:project:VEND'], 'away for more than the grace time: let go');
  k.claim(db, '/a', ['jira:project:SHOP', 'jira:project:OPS'], () => undefined, t0 + 32 * day);
  assert.deepEqual(k.claim(db, '/b', ['jira:project:VEND'], () => ['jira:project:OPS'], t0 + 32 * day), ['jira:project:OPS', 'jira:project:VEND'], 'its file no longer names SHOP');
  assert.deepEqual(k.claim(db, '/b', ['jira:project:VEND'], () => null, t0 + 32 * day), ['jira:project:VEND'], 'it has no documents configured any more');
  db.close();
});

test('a store written by preview.4 is taken over as it is: every document held by its one scope, and a sync from another repository removes nothing', async () => {
  const path = join(homeDir, 'engine', 'old.db');
  let db = k.open(path, Tenant, 'acct-e');
  const c = source();
  c.docs.set('jira:b:1', { scope: 'jira:project:SHOP', key: 'SHOP-1', title: 'One', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'one' }] });
  await engine.syncScopes(db, c, ['jira:project:SHOP'], ['jira:project:SHOP']);
  db.exec("DROP TABLE doc_scopes; DROP TABLE claims; UPDATE info SET value = '2' WHERE key = 'layout'");
  db.close();
  db = k.open(path, Tenant, 'acct-e');
  assert.deepEqual(db.prepare('SELECT doc, scope FROM doc_scopes').all().map(r => [r.doc, r.scope]), [['jira:b:1', 'jira:project:SHOP']]);
  c.docs.set('jira:b:9', { scope: 'jira:project:VEND', key: 'VEND-1', title: 'Nine', versions: [{ number: 1, time: '2026-12-01T10:00:00Z', text: 'nine' }] });
  const live = k.claim(db, '/repos/b', ['jira:project:VEND'], () => undefined);
  await engine.syncScopes(db, c, ['jira:project:VEND'], live);
  assert.equal(engine.dropUnconfigured(db, live), 0);
  assert.deepEqual(db.prepare('SELECT id FROM documents ORDER BY id').all().map(r => r.id), ['jira:b:1', 'jira:b:9']);
  db.close();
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
